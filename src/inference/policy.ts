/**
 * Shared server-first / on-device fallback policy (issue #3).
 *
 * The app always prefers STB server inference, but overload, high latency or
 * an unavailable server must never hang or silently swap engines. This module
 * classifies inference outcomes into a small signal, decides whether a consent
 * prompt is warranted, and rate-limits prompts with a per-operation cooldown.
 * It is framework-free so it can be shared by bots, voice and tests.
 */

export type InferenceOperation = 'voice' | 'bot';
export type InferenceSource = 'server' | 'on-device';
/** Remembered user choice. `server-first` still prompts before falling back. */
export type InferencePreference = 'server-first' | 'on-device';

export const INFERENCE_POLICY = {
  voice: {
    /** BFF total timeout (STB baseline ~2.4 s). */
    timeoutMs: 4_000,
    /** Wall time above this prompts the user to consider on-device processing. */
    latencyPromptMs: 3_500,
    /** Gateway queue wait above this prompts even when total latency looks fine. */
    queuePromptMs: 750,
  },
  bot: {
    timeoutMs: 1_500,
    latencyPromptMs: 1_500,
    queuePromptMs: 750,
  },
  /** Minimum gap between fallback prompts for the same operation. */
  promptCooldownMs: 5 * 60_000,
} as const;

export type InferenceSignalKind =
  | 'ok'
  | 'busy'
  | 'rate_limited'
  | 'timeout'
  | 'unavailable'
  | 'server_unavailable'
  | 'slow'
  | 'invalid'
  | 'aborted';

export type InferenceSignalReason =
  | 'ok'
  | 'busy'
  | 'rate_limited'
  | 'timeout'
  | 'network'
  | 'slow'
  | 'disabled'
  | 'invalid'
  | 'aborted';

export type InferenceOutcomeInput = {
  operation: InferenceOperation;
  ok?: boolean;
  /** Error code from the BFF/client (`overloaded`, `rate_limited`, ...). */
  code?: string | null;
  status?: number | null;
  latencyMs?: number | null;
  queueWaitMs?: number | null;
  /** Gateway load hint from response meta (`ok`, `high`, `overloaded`, ...). */
  load?: string | null;
  timedOut?: boolean;
  network?: boolean;
  abortedByUser?: boolean;
};

export type InferenceSignal = {
  kind: InferenceSignalKind;
  reason: InferenceSignalReason;
  /** Normalised machine code suitable for logs/UI mapping. */
  code: string;
  /** True when a consent prompt would be appropriate (before cooldown/preference). */
  prompt: boolean;
  /** On-device processing can be offered as an explicit choice. */
  offerOnDevice: boolean;
  /**
   * Server is disabled/unconfigured: existing on-device flow may continue
   * without a noisy modal, but the source must be labelled clearly.
   */
  autoOnDevice: boolean;
  retryable: boolean;
  retryAfterMs: number | null;
  latencyMs: number | null;
  queueWaitMs: number | null;
  /** True when the outcome was acceptable but slower than the prompt threshold. */
  throttled: boolean;
};

const DEGRADED_LOAD_VALUES = new Set(['high', 'degraded', 'busy', 'slow', 'saturated']);
const OVERLOADED_LOAD_VALUES = new Set(['overloaded', 'critical', 'unavailable']);

function finiteNonNegative(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function codeFromStatus(status: number | null | undefined): string {
  if (status === 429) return 'rate_limited';
  if (status === 504 || status === 408) return 'timeout';
  if (status === 503) return 'overloaded';
  if (typeof status === 'number' && status >= 500) return 'unavailable';
  return '';
}

function okSignal(input: InferenceOutcomeInput): InferenceSignal {
  const policy = INFERENCE_POLICY[input.operation];
  const latencyMs = finiteNonNegative(input.latencyMs);
  const queueWaitMs = finiteNonNegative(input.queueWaitMs);
  const load = typeof input.load === 'string' ? input.load.toLowerCase() : '';
  const slowLatency = latencyMs !== null && latencyMs >= policy.latencyPromptMs;
  const slowQueue = queueWaitMs !== null && queueWaitMs >= policy.queuePromptMs;
  const overlLoaded = OVERLOADED_LOAD_VALUES.has(load);
  const degradedLoad = DEGRADED_LOAD_VALUES.has(load);
  const slow = slowLatency || slowQueue || degradedLoad || overlLoaded;

  return {
    kind: slow ? 'slow' : 'ok',
    reason: slow ? 'slow' : 'ok',
    code: slow ? 'slow' : 'ok',
    prompt: slow,
    offerOnDevice: true,
    autoOnDevice: false,
    retryable: slow,
    retryAfterMs: null,
    latencyMs,
    queueWaitMs,
    throttled: slow,
  };
}

/**
 * Classify a server inference outcome. Failures take priority over latency;
 * `server_unavailable` is special because it means the server is disabled
 * (local dev/unset STB) rather than busy, so on-device use is allowed without
 * the noisy consent modal.
 */
export function classifyInferenceOutcome(input: InferenceOutcomeInput): InferenceSignal {
  if (input.abortedByUser) {
    return {
      kind: 'aborted',
      reason: 'aborted',
      code: 'aborted',
      prompt: false,
      offerOnDevice: false,
      autoOnDevice: false,
      retryable: false,
      retryAfterMs: null,
      latencyMs: null,
      queueWaitMs: null,
      throttled: false,
    };
  }

  const latencyMs = finiteNonNegative(input.latencyMs);
  const queueWaitMs = finiteNonNegative(input.queueWaitMs);

  if (input.ok && !input.timedOut && !input.network) {
    return okSignal(input);
  }

  let rawCode = typeof input.code === 'string' ? input.code.trim().toLowerCase() : '';
  if (input.timedOut) rawCode = 'timeout';
  if (input.network && !rawCode) rawCode = 'network';
  if (!rawCode) rawCode = codeFromStatus(input.status);

  const base = {
    latencyMs,
    queueWaitMs,
  };

  switch (rawCode) {
    case 'overloaded':
      return {
        ...base,
        kind: 'busy',
        reason: 'busy',
        code: 'overloaded',
        prompt: true,
        offerOnDevice: true,
        autoOnDevice: false,
        retryable: true,
        retryAfterMs: null,
        throttled: false,
      };
    case 'rate_limited':
      return {
        ...base,
        kind: 'rate_limited',
        reason: 'rate_limited',
        code: 'rate_limited',
        prompt: true,
        offerOnDevice: true,
        autoOnDevice: false,
        retryable: true,
        retryAfterMs: null,
        throttled: false,
      };
    case 'timeout':
      return {
        ...base,
        kind: 'timeout',
        reason: 'timeout',
        code: 'timeout',
        prompt: true,
        offerOnDevice: true,
        autoOnDevice: false,
        retryable: true,
        retryAfterMs: null,
        throttled: false,
      };
    case 'unavailable':
    case 'network':
    case 'http_error':
      return {
        ...base,
        kind: 'unavailable',
        reason: 'network',
        code: rawCode === 'unavailable' ? 'unavailable' : 'network',
        prompt: true,
        offerOnDevice: true,
        autoOnDevice: false,
        retryable: true,
        retryAfterMs: null,
        throttled: false,
      };
    case 'server_unavailable':
      return {
        ...base,
        kind: 'server_unavailable',
        reason: 'disabled',
        code: 'server_unavailable',
        prompt: false,
        offerOnDevice: true,
        autoOnDevice: true,
        retryable: false,
        retryAfterMs: null,
        throttled: false,
      };
    case 'invalid_request':
    case 'too_large':
    case 'invalid_response':
      return {
        ...base,
        kind: 'invalid',
        reason: 'invalid',
        code: rawCode,
        prompt: false,
        offerOnDevice: false,
        autoOnDevice: false,
        retryable: false,
        retryAfterMs: null,
        throttled: false,
      };
    default:
      return {
        ...base,
        kind: rawCode ? 'unavailable' : 'invalid',
        reason: rawCode ? 'network' : 'invalid',
        code: rawCode || 'invalid',
        prompt: Boolean(rawCode),
        offerOnDevice: Boolean(rawCode),
        autoOnDevice: false,
        retryable: Boolean(rawCode),
        retryAfterMs: null,
        throttled: false,
      };
  }
}

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0 ms';
  if (ms >= 1_000) return `${(ms / 1_000).toFixed(ms % 1_000 === 0 ? 0 : 1)} s`;
  return `${Math.round(ms)} ms`;
}

export type InferencePromptCopy = {
  title: string;
  body: string;
  detail: string | null;
  retryLabel: string;
  privacyNote: string;
};

/**
 * Human copy for the fallback prompt. Keeps timings factual and avoids
 * leaking raw error payloads or audio/transcript text.
 */
export function inferencePromptCopy(
  signal: InferenceSignal,
  operation: InferenceOperation,
  options: { retryAfterMs?: number | null } = {},
): InferencePromptCopy {
  const retryAfterMs = options.retryAfterMs ?? signal.retryAfterMs;
  const timings: string[] = [];
  if (signal.queueWaitMs !== null) timings.push(`queue ~${formatMs(signal.queueWaitMs)}`);
  if (signal.latencyMs !== null) timings.push(`latency ~${formatMs(signal.latencyMs)}`);
  const detail = timings.length > 0 ? timings.join(', ') : null;

  let title: string;
  let body: string;
  let retryLabel = 'Try again';

  switch (signal.kind) {
    case 'busy':
      title = 'STB inference is busy right now';
      body =
        operation === 'voice'
          ? 'The server is overloaded. You can try the on-device voice model instead.'
          : 'The server is overloaded. You can use this device’s engine instead.';
      retryLabel = 'Wait and retry server';
      break;
    case 'rate_limited':
      title = 'STB inference is rate-limited';
      body =
        retryAfterMs !== null && retryAfterMs > 0
          ? `The server asked us to wait about ${formatMs(retryAfterMs)} before retrying.`
          : 'The server asked us to slow down for a moment.';
      retryLabel = 'Wait and retry server';
      break;
    case 'timeout':
      title = 'STB inference timed out';
      body =
        operation === 'voice'
          ? 'The server took too long to transcribe this clip.'
          : 'The server took too long to choose a move.';
      retryLabel = 'Retry server';
      break;
    case 'unavailable':
      title = 'STB inference is unreachable';
      body = 'The server could not be reached right now.';
      retryLabel = 'Retry server';
      break;
    case 'server_unavailable':
      title = 'STB inference is not available';
      body = 'Server inference is not configured here.';
      retryLabel = 'Retry server';
      break;
    case 'slow':
      title = 'STB inference is slow';
      body =
        operation === 'voice'
          ? 'The server response was slower than usual. You can use on-device voice instead.'
          : 'The server response was slower than usual. You can use this device’s engine instead.';
      retryLabel = 'Keep waiting on server';
      break;
    default:
      title = 'STB inference is unavailable';
      body = 'The server could not complete this request.';
      break;
  }

  return {
    title,
    body,
    detail,
    retryLabel,
    privacyNote:
      operation === 'voice'
        ? 'On-device voice keeps your audio on this device.'
        : 'On-device engines run in this browser; no position leaves your device.',
  };
}

export type PromptGateOptions = {
  cooldownMs?: number;
  now?: () => number;
};

/**
 * Cooldown gate for fallback prompts. It records when a prompt was shown per
 * operation so repeated overloads do not spam the player. A remembered
 * `on-device` preference suppresses prompts entirely (that path is explicit).
 */
export class InferencePromptGate {
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly lastPromptAt: Partial<Record<InferenceOperation, number>> = {};

  constructor(options: PromptGateOptions = {}) {
    this.cooldownMs = options.cooldownMs ?? INFERENCE_POLICY.promptCooldownMs;
    this.now = options.now ?? (() => Date.now());
  }

  /** Returns true once per cooldown window for a prompt-worthy signal. */
  shouldPrompt(
    operation: InferenceOperation,
    signal: InferenceSignal,
    preference: InferencePreference = 'server-first',
  ): boolean {
    if (preference === 'on-device') return false;
    if (!signal.prompt) return false;
    const last = this.lastPromptAt[operation];
    if (last !== undefined && this.now() - last < this.cooldownMs) return false;
    this.lastPromptAt[operation] = this.now();
    return true;
  }

  /** Explicit user choices also suppress prompts during the cooldown window. */
  noteChoice(operation: InferenceOperation): void {
    this.lastPromptAt[operation] = this.now();
  }

  reset(operation?: InferenceOperation): void {
    if (operation) delete this.lastPromptAt[operation];
    else {
      delete this.lastPromptAt.voice;
      delete this.lastPromptAt.bot;
    }
  }
}

/** Process-wide gate used by UI surfaces. Tests can construct their own. */
export const inferencePromptGate = new InferencePromptGate();
