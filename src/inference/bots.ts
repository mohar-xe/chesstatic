/**
 * Client for the same-origin Worker bot inference BFF (issue #6).
 *
 * Requests carry only the public position and engine selection; the Worker
 * holds gateway credentials and enforces limits/timeouts. Responses are
 * validated defensively before any move reaches chess.js.
 */
import { INFERENCE_POLICY } from './policy';

export const BOT_MOVE_URL = '/api/bots/move';
export const BOT_MOVE_TIMEOUT_MS = INFERENCE_POLICY.bot.timeoutMs;

/** BFF bounds: movetimeMs 50..2000, skill 0..20. */
export const MIN_BOT_MOVETIME_MS = 50;
export const MAX_BOT_MOVETIME_MS = 2_000;
export const MIN_BOT_SKILL = 0;
export const MAX_BOT_SKILL = 20;

export const UCI_MOVE_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

export type BotMoveEngine = 'stockfish' | 'maia';

export type BotMoveRequest = {
  fen: string;
  engine: BotMoveEngine;
  botId?: string;
  skill?: number;
  movetimeMs?: number;
  seed?: number;
};

export type BotMove = {
  uci: string;
  san?: string;
  p?: number;
  winProb?: number;
  bot?: string;
};

export type BotMoveMeta = {
  requestId?: string;
  engine?: string;
  model?: string;
  latencyMs?: number;
  queueWaitMs?: number | null;
  load?: string | null;
};

export type BotMovePayload = {
  move: BotMove;
  meta: BotMoveMeta;
};

export type BotMoveErrorCode =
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

export class BotMoveError extends Error {
  readonly code: BotMoveErrorCode;
  readonly status: number;
  readonly retryAfterMs: number | null;
  /** True when the failure is the kind that may prompt for on-device fallback. */
  readonly fallback: boolean;
  readonly timedOut: boolean;
  readonly network: boolean;
  readonly aborted: boolean;

  constructor(
    message: string,
    code: BotMoveErrorCode,
    options: {
      status?: number;
      retryAfterMs?: number | null;
      fallback?: boolean;
      timedOut?: boolean;
      network?: boolean;
      aborted?: boolean;
    } = {},
  ) {
    super(message);
    this.name = 'BotMoveError';
    this.code = code;
    this.status = options.status ?? 0;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.fallback = options.fallback ?? false;
    this.timedOut = options.timedOut ?? false;
    this.network = options.network ?? false;
    this.aborted = options.aborted ?? false;
  }
}

export type BotMoveRequestInput = {
  fen: string;
  engine: BotMoveEngine;
  botId?: string | null;
  skill?: number | null;
  movetimeMs?: number | null;
  seed?: number | null;
};

/** Map the existing Stockfish skill pacing into a bounded BFF movetime. */
export function botMovetimeForSkill(skill: number): number {
  const raw = skill <= 3 ? 250 : skill <= 10 ? 450 : 800;
  return clampInteger(raw, MIN_BOT_MOVETIME_MS, MAX_BOT_MOVETIME_MS);
}

function clampInteger(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function sanitizeSeed(seed: number | null | undefined): number | undefined {
  if (typeof seed !== 'number' || !Number.isInteger(seed)) return undefined;
  if (seed < 0 || seed > 0xffff_ffff) return undefined;
  return seed;
}

/**
 * Build the exact JSON body accepted by `POST /api/bots/move`. The Worker only
 * allows `fen`, `engine`, `botId`, `skill`, `movetimeMs` and `seed`, so only
 * fields relevant to the chosen engine are emitted.
 */
export function buildBotMoveRequest(input: BotMoveRequestInput): BotMoveRequest {
  if (input.engine !== 'stockfish' && input.engine !== 'maia') {
    throw new Error('Unsupported bot engine.');
  }
  const fen = typeof input.fen === 'string' ? input.fen.trim() : '';
  if (!fen) throw new Error('A FEN is required.');
  const request: BotMoveRequest = { fen, engine: input.engine };

  if (input.engine === 'maia') {
    const botId = typeof input.botId === 'string' ? input.botId.trim() : '';
    if (botId) request.botId = botId;
    const seed = sanitizeSeed(input.seed);
    if (seed !== undefined) request.seed = seed;
    return request;
  }

  if (typeof input.skill === 'number' && Number.isFinite(input.skill)) {
    request.skill = clampInteger(input.skill, MIN_BOT_SKILL, MAX_BOT_SKILL);
  }
  if (typeof input.movetimeMs === 'number' && Number.isFinite(input.movetimeMs)) {
    request.movetimeMs = clampInteger(input.movetimeMs, MIN_BOT_MOVETIME_MS, MAX_BOT_MOVETIME_MS);
  }
  return request;
}

export type BotMoveRequestOptions = {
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

function messageForCode(code: BotMoveErrorCode): string {
  switch (code) {
    case 'rate_limited':
      return 'Server bot is busy (rate limited).';
    case 'overloaded':
      return 'Server bot is overloaded.';
    case 'timeout':
      return 'Server bot timed out.';
    case 'unavailable':
    case 'network':
      return 'Server bot is unreachable.';
    case 'server_unavailable':
      return 'Server bot is not available.';
    case 'invalid_request':
    case 'too_large':
      return 'The bot request was rejected.';
    case 'invalid_response':
      return 'Server bot returned an invalid move.';
    case 'aborted':
      return 'Bot request cancelled.';
    default:
      return 'Server bot failed.';
  }
}

function mapErrorCode(response: Response, rawCode: string): BotMoveErrorCode {
  if (
    rawCode === 'rate_limited' ||
    rawCode === 'overloaded' ||
    rawCode === 'timeout' ||
    rawCode === 'unavailable' ||
    rawCode === 'server_unavailable' ||
    rawCode === 'invalid_request' ||
    rawCode === 'too_large'
  ) {
    return rawCode;
  }
  if (response.status === 429) return 'rate_limited';
  if (response.status === 503) return 'overloaded';
  if (response.status === 504 || response.status === 408) return 'timeout';
  if (response.status === 400 || response.status === 415) return 'invalid_request';
  if (response.status === 413) return 'too_large';
  if (response.status >= 500) return 'unavailable';
  return 'http_error';
}

function fallbackFor(code: BotMoveErrorCode): boolean {
  return (
    code === 'rate_limited' ||
    code === 'overloaded' ||
    code === 'timeout' ||
    code === 'unavailable' ||
    code === 'network'
  );
}

function parseMeta(raw: unknown): BotMoveMeta {
  if (!isRecord(raw)) return { queueWaitMs: null, load: null };
  return {
    requestId: typeof raw.requestId === 'string' ? raw.requestId : undefined,
    engine: typeof raw.engine === 'string' ? raw.engine : undefined,
    model: typeof raw.model === 'string' ? raw.model : undefined,
    latencyMs:
      typeof raw.latencyMs === 'number' && Number.isFinite(raw.latencyMs) && raw.latencyMs >= 0
        ? raw.latencyMs
        : undefined,
    queueWaitMs:
      typeof raw.queueWaitMs === 'number' && Number.isFinite(raw.queueWaitMs) && raw.queueWaitMs >= 0
        ? raw.queueWaitMs
        : null,
    load: typeof raw.load === 'string' ? raw.load : null,
  };
}

function parseMove(raw: unknown): BotMove | null {
  if (!isRecord(raw)) return null;
  const uci = typeof raw.uci === 'string' ? raw.uci.trim().toLowerCase() : '';
  if (!UCI_MOVE_RE.test(uci)) return null;
  const move: BotMove = { uci };
  if (typeof raw.san === 'string' && raw.san.trim()) move.san = raw.san.trim().slice(0, 16);
  if (typeof raw.p === 'number' && Number.isFinite(raw.p)) move.p = raw.p;
  if (typeof raw.winProb === 'number' && Number.isFinite(raw.winProb)) move.winProb = raw.winProb;
  if (typeof raw.bot === 'string' && raw.bot.trim()) move.bot = raw.bot.trim().slice(0, 64);
  return move;
}

export async function requestBotMove(
  request: BotMoveRequest,
  options: BotMoveRequestOptions = {},
): Promise<BotMovePayload> {
  if (options.signal?.aborted) {
    throw new BotMoveError(messageForCode('aborted'), 'aborted', { aborted: true });
  }

  const fetcher = options.fetcher ?? fetch;
  const url = options.url ?? BOT_MOVE_URL;
  const timeoutMs = options.timeoutMs ?? BOT_MOVE_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  let externalAborted = false;
  const onExternalAbort = () => {
    externalAborted = true;
    controller.abort();
  };
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response: Response;
  try {
    response = await fetcher(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: controller.signal,
    });
  } catch {
    if (externalAborted || options.signal?.aborted) {
      throw new BotMoveError(messageForCode('aborted'), 'aborted', { aborted: true });
    }
    if (timedOut) {
      throw new BotMoveError(messageForCode('timeout'), 'timeout', {
        retryAfterMs: 1_000,
        fallback: true,
        timedOut: true,
      });
    }
    throw new BotMoveError(messageForCode('network'), 'network', {
      retryAfterMs: 1_000,
      fallback: true,
      network: true,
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
    const errorRecord = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
    const rawCode = typeof errorRecord?.code === 'string' ? errorRecord.code.trim().toLowerCase() : '';
    const code = mapErrorCode(response, rawCode);
    const bodyRetry =
      typeof errorRecord?.retryAfterMs === 'number' && Number.isFinite(errorRecord.retryAfterMs)
        ? Math.max(0, Math.round(errorRecord.retryAfterMs))
        : null;
    const retryAfterMs = bodyRetry ?? retryAfterFromHeader(response);
    throw new BotMoveError(messageForCode(code), code, {
      status: response.status,
      retryAfterMs,
      fallback: fallbackFor(code),
    });
  }

  if (!isRecord(payload)) {
    throw new BotMoveError(messageForCode('invalid_response'), 'invalid_response', {
      status: response.status,
    });
  }
  const rawMove = isRecord(payload.move) ? payload.move : payload;
  const move = parseMove(rawMove);
  if (!move) {
    throw new BotMoveError(messageForCode('invalid_response'), 'invalid_response', {
      status: response.status,
    });
  }
  return { move, meta: parseMeta(payload.meta) };
}
