/**
 * Client for the same-origin Worker transcription BFF.
 * Returns compact transcript text plus safe metadata; never logs audio/text.
 */

export const VOICE_TRANSCRIBE_URL = '/api/voice/transcribe';
export const VOICE_TRANSCRIBE_TIMEOUT_MS = 4_000;

export type VoiceTranscribeMeta = {
  requestId?: string;
  model?: string;
  latencyMs?: number;
  queueWaitMs?: number | null;
  load?: string | null;
};

export type VoiceTranscribeResult = {
  text: string;
  meta: VoiceTranscribeMeta;
};

export type VoiceTranscribeErrorCode =
  | 'aborted'
  | 'network'
  | 'timeout'
  | 'rate_limited'
  | 'overloaded'
  | 'unavailable'
  | 'server_unavailable'
  | 'invalid_request'
  | 'too_large'
  | 'invalid_response'
  | 'http_error';

export class VoiceTranscribeError extends Error {
  readonly code: VoiceTranscribeErrorCode;
  readonly status: number;
  readonly retryAfterMs: number | null;
  /** True when the failure is the kind that should offer a fallback prompt. */
  readonly fallback: boolean;

  constructor(
    message: string,
    code: VoiceTranscribeErrorCode,
    options: { status?: number; retryAfterMs?: number | null; fallback?: boolean } = {},
  ) {
    super(message);
    this.name = 'VoiceTranscribeError';
    this.code = code;
    this.status = options.status ?? 0;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.fallback = options.fallback ?? false;
  }
}

export type TranscribeOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  fetcher?: typeof fetch;
  url?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function retryAfterFromHeader(response: Response): number | null {
  const raw = response.headers.get('retry-after')?.trim();
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(raw);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return null;
}

function messageForCode(code: string): string {
  switch (code) {
    case 'rate_limited':
    case 'overloaded':
      return 'Server voice is busy. Try again or type your move.';
    case 'timeout':
      return 'Voice transcription timed out. Try again or type your move.';
    case 'unavailable':
    case 'network':
      return 'Voice service is unreachable. Try again or type your move.';
    case 'server_unavailable':
      return 'Server voice is not available. Type your move instead.';
    default:
      return 'Voice transcription failed. Try again or type your move.';
  }
}

export async function transcribeVoiceWav(
  wav: Uint8Array,
  options: TranscribeOptions = {},
): Promise<VoiceTranscribeResult> {
  if (options.signal?.aborted) {
    throw new VoiceTranscribeError('Voice input cancelled.', 'aborted');
  }

  const fetcher = options.fetcher ?? fetch;
  const url = options.url ?? VOICE_TRANSCRIBE_URL;
  const timeoutMs = options.timeoutMs ?? VOICE_TRANSCRIBE_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response: Response;
  try {
    response = await fetcher(url, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/wav' },
      body: wav as unknown as BodyInit,
      signal: controller.signal,
    });
  } catch {
    if (options.signal?.aborted) {
      throw new VoiceTranscribeError('Voice input cancelled.', 'aborted');
    }
    if (timedOut) {
      throw new VoiceTranscribeError(messageForCode('timeout'), 'timeout', {
        retryAfterMs: 1_000,
        fallback: true,
      });
    }
    throw new VoiceTranscribeError(messageForCode('network'), 'network', {
      retryAfterMs: 1_000,
      fallback: true,
    });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }

  let rawText = '';
  try {
    rawText = await response.text();
  } catch {
    rawText = '';
  }
  let payload: unknown = null;
  try {
    payload = rawText ? (JSON.parse(rawText) as unknown) : null;
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
    const rawCode = typeof error?.code === 'string' ? error.code : '';
    const code: VoiceTranscribeErrorCode =
      rawCode === 'rate_limited' ||
      rawCode === 'overloaded' ||
      rawCode === 'timeout' ||
      rawCode === 'unavailable' ||
      rawCode === 'server_unavailable' ||
      rawCode === 'invalid_request' ||
      rawCode === 'too_large'
        ? rawCode
        : response.status === 429
          ? 'rate_limited'
          : response.status === 504
            ? 'timeout'
            : response.status >= 500
              ? 'unavailable'
              : 'http_error';
    const bodyRetry =
      typeof error?.retryAfterMs === 'number' && Number.isFinite(error.retryAfterMs)
        ? Math.max(0, Math.round(error.retryAfterMs))
        : null;
    const retryAfterMs = bodyRetry ?? retryAfterFromHeader(response);
    const fallback = code !== 'server_unavailable' && code !== 'invalid_request' && code !== 'too_large' && code !== 'http_error';
    throw new VoiceTranscribeError(messageForCode(code), code, {
      status: response.status,
      retryAfterMs,
      fallback,
    });
  }

  if (!isRecord(payload) || typeof payload.text !== 'string') {
    throw new VoiceTranscribeError('Voice transcription returned an invalid response.', 'invalid_response');
  }
  const meta = isRecord(payload.meta) ? payload.meta : {};
  return {
    text: payload.text,
    meta: {
      requestId: typeof meta.requestId === 'string' ? meta.requestId : undefined,
      model: typeof meta.model === 'string' ? meta.model : undefined,
      latencyMs: typeof meta.latencyMs === 'number' ? meta.latencyMs : undefined,
      queueWaitMs: typeof meta.queueWaitMs === 'number' ? meta.queueWaitMs : null,
      load: typeof meta.load === 'string' ? meta.load : null,
    },
  };
}
