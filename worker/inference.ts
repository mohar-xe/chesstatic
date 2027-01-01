import type { Context, Hono } from 'hono';
import type { Bindings, InferenceEnv } from './env';

type AppContext = Context<{ Bindings: Bindings }>;

export const VOICE_TRANSCRIBE_PATH = '/api/voice/transcribe';
export const BOT_MOVE_PATH = '/api/bots/move';

export const MAX_VOICE_BYTES = 2 * 1024 * 1024;
export const MAX_BOT_BYTES = 1024;
/** 10 ms of 16 kHz 16-bit mono PCM: shorter clips are too brief to transcribe. */
export const MIN_VOICE_PCM_BYTES = 320;

const DEFAULT_VOICE_TIMEOUT_MS = 4_000;
const DEFAULT_BOT_TIMEOUT_MS = 1_500;
const DEFAULT_VOICE_RATE_PER_MIN = 6;
const DEFAULT_VOICE_BURST = 2;
const DEFAULT_BOT_RATE_PER_MIN = 60;
const DEFAULT_BOT_BURST = 10;
const DEFAULT_GLOBAL_VOICE_RATE_PER_MIN = 20;
const DEFAULT_GLOBAL_VOICE_BURST = 4;
const DEFAULT_GLOBAL_BOT_RATE_PER_MIN = 120;
const DEFAULT_GLOBAL_BOT_BURST = 20;

const MAX_GATEWAY_RESPONSE_CHARS = 128 * 1024;
const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;
const UCI_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const ENGINE_VALUES = ['maia', 'stockfish'] as const;
const MAIA_BOT_IDS = new Set(['chesstatic-800', 'rohit']);
const ALLOWED_BOT_KEYS = new Set(['fen', 'engine', 'botId', 'skill', 'movetimeMs', 'seed']);

const DEFAULT_ALLOWED_ORIGINS = new Set(['https://chesstatic.mohar7.workers.dev']);
const LOCAL_DEV_ORIGINS = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'http://localhost:8787',
  'http://127.0.0.1:8787',
]);

export type InferenceErrorCode =
  | 'forbidden'
  | 'invalid_request'
  | 'too_large'
  | 'unsupported_media_type'
  | 'rate_limited'
  | 'overloaded'
  | 'timeout'
  | 'unavailable'
  | 'server_unavailable';

type UpstreamMeta = {
  inferenceMs: number | null;
  queueWaitMs: number | null;
  load: 'ok' | 'busy' | 'overloaded' | null;
  model: string | null;
};

type LoadState = UpstreamMeta['load'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function mediaType(header: string | null): string {
  return (header ?? '').split(';', 1)[0].trim().toLowerCase();
}

function requestIdFor(request: Request): string {
  const supplied = request.headers.get('x-request-id')?.trim() ?? '';
  return REQUEST_ID_RE.test(supplied) ? supplied : crypto.randomUUID();
}

function parsePositiveInt(value: string | number | undefined, fallback: number, max: number): number {
  const parsed = typeof value === 'number' ? value : value === undefined ? NaN : Number(value.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.floor(parsed), max);
}

function clientKey(request: Request): string {
  // CF-Connecting-IP is set by Cloudflare and cannot be spoofed by the client.
  // Never fall back to X-Forwarded-For; local requests share one bucket.
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp && cfIp.length <= 64) return cfIp;
  return 'local';
}

export function isAllowedOrigin(
  origin: string | null,
  requestUrl: string,
  env: Pick<InferenceEnv, 'ALLOWED_ORIGINS'>,
): boolean {
  if (!origin) return true; // non-browser clients (curl/tests); no cookie auth on these routes
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  const normalized = parsed.origin;
  try {
    if (normalized === new URL(requestUrl).origin) return true;
  } catch {
    // ignore malformed request URL
  }
  if (DEFAULT_ALLOWED_ORIGINS.has(normalized) || LOCAL_DEV_ORIGINS.has(normalized)) return true;
  for (const item of (env.ALLOWED_ORIGINS ?? '').split(',')) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    try {
      if (new URL(trimmed).origin === normalized) return true;
    } catch {
      // ignore malformed config entries
    }
  }
  return false;
}

type GatewayConfig = {
  baseUrl: string;
  key: string;
  accessClientId: string | null;
  accessClientSecret: string | null;
};

function isLocalHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}

export function gatewayConfig(env: InferenceEnv): GatewayConfig | null {
  const raw = env.STB_GATEWAY_URL?.trim();
  const key = env.STB_GATEWAY_KEY?.trim();
  if (!raw || !key) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.protocol === 'http:') {
    if (!isLocalHostname(parsed.hostname)) return null;
  } else if (parsed.protocol !== 'https:') {
    return null;
  }
  const baseUrl = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  return {
    baseUrl,
    key,
    accessClientId: env.STB_ACCESS_CLIENT_ID?.trim() || null,
    accessClientSecret: env.STB_ACCESS_CLIENT_SECRET?.trim() || null,
  };
}

type SpeedRule = { ratePerMin: number; burst: number };
type RouteLimits = { client: SpeedRule; global: SpeedRule };

export function limitsFor(env: InferenceEnv, route: 'voice' | 'bot'): RouteLimits {
  if (route === 'voice') {
    return {
      client: {
        ratePerMin: parsePositiveInt(env.STB_VOICE_RATE_PER_MIN, DEFAULT_VOICE_RATE_PER_MIN, 10_000),
        burst: parsePositiveInt(env.STB_VOICE_BURST, DEFAULT_VOICE_BURST, 1_000),
      },
      global: {
        ratePerMin: parsePositiveInt(
          env.STB_GLOBAL_VOICE_RATE_PER_MIN,
          DEFAULT_GLOBAL_VOICE_RATE_PER_MIN,
          100_000,
        ),
        burst: parsePositiveInt(env.STB_GLOBAL_VOICE_BURST, DEFAULT_GLOBAL_VOICE_BURST, 10_000),
      },
    };
  }
  return {
    client: {
      ratePerMin: parsePositiveInt(env.STB_BOT_RATE_PER_MIN, DEFAULT_BOT_RATE_PER_MIN, 10_000),
      burst: parsePositiveInt(env.STB_BOT_BURST, DEFAULT_BOT_BURST, 1_000),
    },
    global: {
      ratePerMin: parsePositiveInt(env.STB_GLOBAL_BOT_RATE_PER_MIN, DEFAULT_GLOBAL_BOT_RATE_PER_MIN, 100_000),
      burst: parsePositiveInt(env.STB_GLOBAL_BOT_BURST, DEFAULT_GLOBAL_BOT_BURST, 10_000),
    },
  };
}

type LimitResult =
  | { allowed: true }
  | { allowed: false; scope: 'client' | 'global'; retryAfterMs: number; failed?: boolean };

async function checkRateLimit(
  env: InferenceEnv,
  route: 'voice' | 'bot',
  client: string,
): Promise<LimitResult> {
  const limits = limitsFor(env, route);
  const buckets = [
    {
      key: `c:${route}:${client}`,
      capacity: limits.client.burst,
      refillPerMs: limits.client.ratePerMin / 60_000,
    },
    {
      key: `g:${route}`,
      capacity: limits.global.burst,
      refillPerMs: limits.global.ratePerMin / 60_000,
    },
  ];
  try {
    const namespace = env.INFERENCE_LIMITER;
    const stub = namespace.get(namespace.idFromName('global'));
    const response = await stub.fetch('https://inference-limiter/consume', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ buckets }),
    });
    if (!response.ok) return { allowed: false, scope: 'global', retryAfterMs: 1_000, failed: true };
    const data = (await response.json()) as {
      allowed?: unknown;
      retryAfterMs?: unknown;
      deniedKey?: unknown;
    };
    if (data.allowed === true) return { allowed: true };
    const deniedKey = typeof data.deniedKey === 'string' ? data.deniedKey : '';
    const scope = deniedKey.startsWith('g:') ? 'global' : 'client';
    const retryAfterMs =
      typeof data.retryAfterMs === 'number' && Number.isFinite(data.retryAfterMs) && data.retryAfterMs > 0
        ? Math.min(Math.ceil(data.retryAfterMs), 86_400_000)
        : 1_000;
    return { allowed: false, scope, retryAfterMs };
  } catch (error) {
    // Never log request details (IP included) from inside the limiter failure.
    console.error('inference limiter failed', error instanceof Error ? error.name : 'unknown');
    return { allowed: false, scope: 'global', retryAfterMs: 1_000, failed: true };
  }
}

type BodyRead =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: 'too_large' | 'invalid' };

export async function readBoundedBody(request: Request, maxBytes: number): Promise<BodyRead> {
  const declared = request.headers.get('content-length');
  if (declared) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > maxBytes) return { ok: false, reason: 'too_large' };
  }
  if (!request.body) return { ok: true, bytes: new Uint8Array(0) };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancel failures
        }
        return { ok: false, reason: 'too_large' };
      }
      chunks.push(value);
    }
  } catch {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
    return { ok: false, reason: 'invalid' };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i] ?? 0);
  return out;
}

export type WavValidation = { ok: true; dataBytes: number } | { ok: false; message: string };

/**
 * Validate the small WAV subset the voice recorder emits: RIFF/WAVE, PCM
 * (format 1), 16-bit, mono, 16 kHz, with a non-trivial PCM data payload.
 */
export function validateVoiceWav(bytes: Uint8Array): WavValidation {
  if (bytes.byteLength < 44) return { ok: false, message: 'Audio clip is too short.' };
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') {
    return { ok: false, message: 'Audio must be a RIFF/WAVE file.' };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  let fmtValid = false;
  let dataBytes = 0;
  let sawData = false;

  while (offset + 8 <= bytes.byteLength) {
    const id = ascii(bytes, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;
    const bodyEnd = bodyStart + size;
    if (bodyEnd > bytes.byteLength) {
      return { ok: false, message: 'Audio file is truncated or has an invalid header.' };
    }
    if (id === 'fmt ') {
      if (size < 16) return { ok: false, message: 'Audio format chunk is invalid.' };
      const format = view.getUint16(bodyStart, true);
      const channels = view.getUint16(bodyStart + 2, true);
      const sampleRate = view.getUint32(bodyStart + 4, true);
      const bits = view.getUint16(bodyStart + 14, true);
      if (format !== 1 || channels !== 1 || sampleRate !== 16_000 || bits !== 16) {
        return { ok: false, message: 'Audio must be 16 kHz mono 16-bit PCM WAV.' };
      }
      fmtValid = true;
    } else if (id === 'data') {
      sawData = true;
      dataBytes = size;
    }
    offset = bodyEnd + (size % 2);
  }

  if (!fmtValid) return { ok: false, message: 'Audio format chunk is missing.' };
  if (!sawData || dataBytes < MIN_VOICE_PCM_BYTES) {
    return { ok: false, message: 'Audio clip is too short.' };
  }
  return { ok: true, dataBytes };
}

export function isValidFen(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const fen = value.trim();
  if (!fen || fen.length > 128) return false;
  const parts = fen.split(/\s+/);
  if (parts.length !== 6) return false;
  const [board, turn, castling, ep, halfmove, fullmove] = parts as [string, string, string, string, string, string];
  const ranks = board.split('/');
  if (ranks.length !== 8) return false;
  const rankRe = /^[prnbqkPRNBQK1-8]+$/;
  for (const rank of ranks) {
    if (!rankRe.test(rank)) return false;
    let squares = 0;
    let lastDigit = false;
    for (const ch of rank) {
      if (ch >= '1' && ch <= '8') {
        if (lastDigit) return false;
        squares += Number(ch);
        lastDigit = true;
      } else {
        squares += 1;
        lastDigit = false;
      }
    }
    if (squares !== 8) return false;
  }
  if (turn !== 'w' && turn !== 'b') return false;
  if (!/^(-|[KQkq]{1,4})$/.test(castling)) return false;
  if (new Set(castling === '-' ? '' : castling).size !== (castling === '-' ? 0 : castling.length)) return false;
  if (!/^(-|[a-h][36])$/.test(ep)) return false;
  if (!/^\d+$/.test(halfmove)) return false;
  if (!/^[1-9]\d*$/.test(fullmove)) return false;
  return true;
}

export type BotRequest = {
  fen: string;
  engine: 'maia' | 'stockfish';
  botId: string | null;
  skill: number | null;
  movetimeMs: number | null;
  seed: number | null;
};

export type BotParse = { ok: true; value: BotRequest } | { ok: false; message: string };

export function parseBotRequest(bytes: Uint8Array): BotParse {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return { ok: false, message: 'Request body must be valid JSON.' };
  }
  if (!isRecord(raw)) return { ok: false, message: 'Request body must be a JSON object.' };

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_BOT_KEYS.has(key)) return { ok: false, message: `Unknown field: ${key}` };
  }

  const fen = typeof raw.fen === 'string' ? raw.fen.trim() : '';
  if (!isValidFen(fen)) return { ok: false, message: 'A valid FEN is required.' };

  if (typeof raw.engine !== 'string' || !(ENGINE_VALUES as readonly string[]).includes(raw.engine)) {
    return { ok: false, message: 'engine must be "maia" or "stockfish".' };
  }
  const engine = raw.engine as 'maia' | 'stockfish';

  let botId: string | null = null;
  if (raw.botId !== undefined) {
    if (typeof raw.botId !== 'string' || !MAIA_BOT_IDS.has(raw.botId)) {
      return { ok: false, message: 'botId is not an allowed bot.' };
    }
    botId = raw.botId;
  }

  let skill: number | null = null;
  if (raw.skill !== undefined) {
    if (typeof raw.skill !== 'number' || !Number.isInteger(raw.skill) || raw.skill < 0 || raw.skill > 20) {
      return { ok: false, message: 'skill must be an integer from 0 to 20.' };
    }
    skill = raw.skill;
  }

  let movetimeMs: number | null = null;
  if (raw.movetimeMs !== undefined) {
    if (
      typeof raw.movetimeMs !== 'number' ||
      !Number.isInteger(raw.movetimeMs) ||
      raw.movetimeMs < 50 ||
      raw.movetimeMs > 2000
    ) {
      return { ok: false, message: 'movetimeMs must be an integer from 50 to 2000.' };
    }
    movetimeMs = raw.movetimeMs;
  }

  let seed: number | null = null;
  if (raw.seed !== undefined) {
    if (
      typeof raw.seed !== 'number' ||
      !Number.isInteger(raw.seed) ||
      raw.seed < 0 ||
      raw.seed > 0xffff_ffff
    ) {
      return { ok: false, message: 'seed must be an unsigned 32-bit integer.' };
    }
    seed = raw.seed;
  }

  return { ok: true, value: { fen, engine, botId, skill, movetimeMs, seed } };
}

type GatewayCall =
  | { ok: true; response: Response; text: string; wallMs: number }
  | { ok: false; reason: 'timeout' | 'network'; wallMs: number };

type GatewayFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Workers cannot fetch another Worker in the same account by its public
 * workers.dev URL (Cloudflare error 1042). When a service binding is set,
 * send the request through it instead; the public URL stays protected by
 * Cloudflare Access for other clients.
 */
function gatewayFetchFor(env: InferenceEnv): GatewayFetch {
  const binding = env.STB_GATEWAY;
  if (binding) return (url, init) => binding.fetch(url, init);
  return (url, init) => fetch(url, init);
}

async function callGateway(
  fetcher: GatewayFetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<GatewayCall> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const response = await fetcher(url, { ...init, signal: controller.signal });
    const text = await response.text();
    return { ok: true, response, text, wallMs: Date.now() - started };
  } catch {
    return {
      ok: false,
      reason: controller.signal.aborted ? 'timeout' : 'network',
      wallMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

function gatewayHeaders(cfg: GatewayConfig, requestId: string, contentType?: string): Headers {
  const headers = new Headers();
  headers.set('Authorization', `Bearer ${cfg.key}`);
  headers.set('X-Request-Id', requestId);
  headers.set('Accept', 'application/json');
  if (contentType) headers.set('Content-Type', contentType);
  if (cfg.accessClientId && cfg.accessClientSecret) {
    headers.set('CF-Access-Client-Id', cfg.accessClientId);
    headers.set('CF-Access-Client-Secret', cfg.accessClientSecret);
  }
  return headers;
}

function safeJson(text: string): unknown {
  if (!text || text.length > MAX_GATEWAY_RESPONSE_CHARS) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function nonNegativeNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

function loadState(value: unknown): LoadState {
  return value === 'ok' || value === 'busy' || value === 'overloaded' ? value : null;
}

function headerNumber(response: Response, name: string): number | null {
  const raw = response.headers.get(name);
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  return nonNegativeNumber(value);
}

function readUpstreamMeta(
  response: Response,
  parsedBody: unknown,
  wallMs: number,
): UpstreamMeta {
  const bodyMeta = isRecord(parsedBody) && isRecord(parsedBody.meta) ? parsedBody.meta : {};
  const headerInference = headerNumber(response, 'x-stb-inference-ms');
  const headerQueue = headerNumber(response, 'x-stb-queue-wait-ms');
  const headerModel = response.headers.get('x-stb-model')?.trim() || null;
  const headerLoad = loadState(response.headers.get('x-stb-load'));

  const bodyInference = nonNegativeNumber(bodyMeta.latencyMs ?? bodyMeta.inferenceMs);
  const bodyQueue = nonNegativeNumber(bodyMeta.queueWaitMs);
  const bodyModelRaw = typeof bodyMeta.model === 'string' ? bodyMeta.model.trim().slice(0, 64) : null;
  const bodyLoad = loadState(bodyMeta.load);

  return {
    inferenceMs: headerInference ?? bodyInference ?? Math.round(wallMs),
    queueWaitMs: headerQueue ?? bodyQueue,
    load: headerLoad ?? bodyLoad,
    model: headerModel ?? (bodyModelRaw || null),
  };
}

function parseRetryAfterMs(response: Response, parsedBody: unknown): number | null {
  const bodyError =
    isRecord(parsedBody) && isRecord(parsedBody.error) ? parsedBody.error : null;
  const fromBody = nonNegativeNumber(bodyError?.retry_after_ms ?? bodyError?.retryAfterMs);
  if (fromBody !== null) return fromBody;
  const header = response.headers.get('retry-after')?.trim();
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return null;
}

function errorResponse(
  status: number,
  code: InferenceErrorCode,
  message: string,
  requestId: string,
  options: { retryAfterMs?: number | null; meta?: Record<string, unknown> } = {},
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Request-Id': requestId,
  });
  const retryAfterMs = options.retryAfterMs ?? null;
  if (retryAfterMs !== null) {
    headers.set('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
  }
  return new Response(
    JSON.stringify({
      error: { code, message, retryAfterMs },
      meta: { requestId, ...(options.meta ?? {}) },
    }),
    { status, headers },
  );
}

function successResponse(
  body: Record<string, unknown>,
  requestId: string,
  status = 200,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Request-Id': requestId,
    },
  });
}

function logInference(entry: {
  route: 'voice' | 'bot';
  requestId: string;
  status: number;
  startedAt: number;
  meta?: UpstreamMeta;
  errorCode?: InferenceErrorCode;
}): void {
  // Metadata only: never log audio, transcripts, FEN, secrets, or auth headers.
  console.log(
    JSON.stringify({
      event: 'inference',
      method: 'POST',
      route: entry.route,
      status: entry.status,
      latencyMs: Date.now() - entry.startedAt,
      requestId: entry.requestId,
      queueWaitMs: entry.meta?.queueWaitMs ?? null,
      load: entry.meta?.load ?? null,
      ...(entry.errorCode ? { errorCode: entry.errorCode } : {}),
    }),
  );
}

function gatewayFailure(
  call: Extract<GatewayCall, { ok: false }>,
  requestId: string,
  meta: Record<string, unknown>,
): { response: Response; errorCode: InferenceErrorCode; status: number } {
  if (call.reason === 'timeout') {
    return {
      status: 504,
      errorCode: 'timeout',
      response: errorResponse(504, 'timeout', 'Inference request timed out.', requestId, {
        retryAfterMs: 1_000,
        meta,
      }),
    };
  }
  return {
    status: 503,
    errorCode: 'unavailable',
    response: errorResponse(503, 'unavailable', 'Inference gateway is unreachable.', requestId, {
      retryAfterMs: 1_000,
      meta,
    }),
  };
}

function mapUpstreamFailure(
  response: Response,
  parsedBody: unknown,
  requestId: string,
  meta: Record<string, unknown>,
): { response: Response; errorCode: InferenceErrorCode; status: number } {
  const upstreamError =
    isRecord(parsedBody) && isRecord(parsedBody.error) ? parsedBody.error : null;
  const code = typeof upstreamError?.code === 'string' ? upstreamError.code : '';
  const retryAfterMs = parseRetryAfterMs(response, parsedBody) ?? 1_000;
  const status = response.status;

  if (status === 429 || code === 'rate_limited') {
    return {
      status: 429,
      errorCode: 'rate_limited',
      response: errorResponse(429, 'rate_limited', 'Inference rate limit reached.', requestId, {
        retryAfterMs,
        meta,
      }),
    };
  }
  if (code === 'overloaded') {
    return {
      status: 503,
      errorCode: 'overloaded',
      response: errorResponse(503, 'overloaded', 'Inference server is busy.', requestId, {
        retryAfterMs,
        meta,
      }),
    };
  }
  if (status === 504 || code === 'timeout') {
    return {
      status: 504,
      errorCode: 'timeout',
      response: errorResponse(504, 'timeout', 'Inference request timed out.', requestId, {
        retryAfterMs,
        meta,
      }),
    };
  }
  if (status === 400 || code === 'invalid_request') {
    return {
      status: 400,
      errorCode: 'invalid_request',
      response: errorResponse(400, 'invalid_request', 'Inference gateway rejected the request.', requestId, {
        meta,
      }),
    };
  }
  if (status === 413 || code === 'too_large') {
    return {
      status: 413,
      errorCode: 'too_large',
      response: errorResponse(413, 'too_large', 'Inference request is too large.', requestId, {
        meta,
      }),
    };
  }
  return {
    status: 503,
    errorCode: 'unavailable',
    response: errorResponse(503, 'unavailable', 'Inference server is unavailable.', requestId, {
      retryAfterMs,
      meta,
    }),
  };
}

function sanitizeMove(value: unknown): Record<string, unknown> | null {
  const raw = isRecord(value) && isRecord(value.move) ? value.move : value;
  if (!isRecord(raw)) return null;
  const uci = typeof raw.uci === 'string' ? raw.uci.trim().toLowerCase() : '';
  if (!UCI_RE.test(uci)) return null;
  const move: Record<string, unknown> = { uci };
  if (typeof raw.san === 'string') move.san = raw.san.trim().slice(0, 16);
  if (typeof raw.p === 'number' && Number.isFinite(raw.p)) move.p = raw.p;
  if (typeof raw.winProb === 'number' && Number.isFinite(raw.winProb)) move.winProb = raw.winProb;
  if (typeof raw.bot === 'string') move.bot = raw.bot.trim().slice(0, 64);
  return move;
}

async function enableRateLimit(
  c: AppContext,
  route: 'voice' | 'bot',
  requestId: string,
  startedAt: number,
): Promise<Response | null> {
  const result = await checkRateLimit(c.env, route, clientKey(c.req.raw));
  if (result.allowed) return null;
  if (result.failed) {
    logInference({ route, requestId, status: 503, startedAt, errorCode: 'unavailable' });
    return errorResponse(503, 'unavailable', 'Rate limiter is unavailable.', requestId, {
      retryAfterMs: result.retryAfterMs,
    });
  }
  if (result.scope === 'global') {
    logInference({ route, requestId, status: 503, startedAt, errorCode: 'overloaded' });
    return errorResponse(503, 'overloaded', 'Inference server is busy. Try again shortly.', requestId, {
      retryAfterMs: result.retryAfterMs,
    });
  }
  logInference({ route, requestId, status: 429, startedAt, errorCode: 'rate_limited' });
  return errorResponse(429, 'rate_limited', 'Too many inference requests. Try again shortly.', requestId, {
    retryAfterMs: result.retryAfterMs,
  });
}

export function registerInferenceRoutes(app: Hono<{ Bindings: Bindings }>): void {
  app.post(VOICE_TRANSCRIBE_PATH, async (c) => {
    const requestId = requestIdFor(c.req.raw);
    const startedAt = Date.now();

    if (!isAllowedOrigin(c.req.header('Origin') ?? null, c.req.url, c.env)) {
      logInference({ route: 'voice', requestId, status: 403, startedAt, errorCode: 'forbidden' });
      return errorResponse(403, 'forbidden', 'Origin is not allowed.', requestId);
    }

    const cfg = gatewayConfig(c.env);
    if (!cfg) {
      logInference({ route: 'voice', requestId, status: 503, startedAt, errorCode: 'server_unavailable' });
      return errorResponse(
        503,
        'server_unavailable',
        'Server inference is not configured; use on-device processing.',
        requestId,
      );
    }

    const limited = await enableRateLimit(c, 'voice', requestId, startedAt);
    if (limited) return limited;

    if (mediaType(c.req.header('Content-Type') ?? null) !== 'audio/wav') {
      logInference({ route: 'voice', requestId, status: 415, startedAt, errorCode: 'unsupported_media_type' });
      return errorResponse(415, 'unsupported_media_type', 'Content-Type must be audio/wav.', requestId);
    }

    const body = await readBoundedBody(c.req.raw, MAX_VOICE_BYTES);
    if (!body.ok) {
      if (body.reason === 'too_large') {
        logInference({ route: 'voice', requestId, status: 413, startedAt, errorCode: 'too_large' });
        return errorResponse(413, 'too_large', 'Audio clip exceeds the 2 MiB limit.', requestId);
      }
      logInference({ route: 'voice', requestId, status: 400, startedAt, errorCode: 'invalid_request' });
      return errorResponse(400, 'invalid_request', 'Could not read audio body.', requestId);
    }

    const wav = validateVoiceWav(body.bytes);
    if (!wav.ok) {
      logInference({ route: 'voice', requestId, status: 400, startedAt, errorCode: 'invalid_request' });
      return errorResponse(400, 'invalid_request', wav.message, requestId);
    }

    const form = new FormData();
    const audio = new Uint8Array(body.bytes.byteLength);
    audio.set(body.bytes);
    form.append('file', new Blob([audio], { type: 'audio/wav' }), 'audio.wav');
    form.append('language', 'en');
    form.append('response_format', 'json');
    form.append('model', 'chess-asr-v1');

    const timeoutMs = parsePositiveInt(c.env.STB_VOICE_TIMEOUT_MS, DEFAULT_VOICE_TIMEOUT_MS, 60_000);
    const call = await callGateway(
      gatewayFetchFor(c.env),
      `${cfg.baseUrl}/v1/audio/transcriptions`,
      {
        method: 'POST',
        headers: gatewayHeaders(cfg, requestId),
        body: form,
      },
      timeoutMs,
    );

    if (!call.ok) {
      const failure = gatewayFailure(call, requestId, { model: 'chess-asr-v1' });
      logInference({
        route: 'voice',
        requestId,
        status: failure.status,
        startedAt,
        errorCode: failure.errorCode,
      });
      return failure.response;
    }

    if (!call.response.ok) {
      const failure = mapUpstreamFailure(
        call.response,
        safeJson(call.text),
        requestId,
        { model: 'chess-asr-v1' },
      );
      logInference({
        route: 'voice',
        requestId,
        status: failure.status,
        startedAt,
        errorCode: failure.errorCode,
      });
      return failure.response;
    }

    const parsed = safeJson(call.text);
    const text = isRecord(parsed) && typeof parsed.text === 'string' ? parsed.text.trim() : null;
    if (text === null) {
      logInference({ route: 'voice', requestId, status: 503, startedAt, errorCode: 'unavailable' });
      return errorResponse(503, 'unavailable', 'Inference gateway returned an invalid response.', requestId, {
        retryAfterMs: 1_000,
      });
    }

    const upstream = readUpstreamMeta(call.response, parsed, call.wallMs);
    const meta = {
      requestId,
      model: upstream.model ?? 'chess-asr-v1',
      latencyMs: upstream.inferenceMs ?? Math.round(call.wallMs),
      queueWaitMs: upstream.queueWaitMs,
      load: upstream.load,
    };
    logInference({
      route: 'voice',
      requestId,
      status: 200,
      startedAt,
      meta: upstream,
    });
    return successResponse({ text, meta }, requestId);
  });

  app.post(BOT_MOVE_PATH, async (c) => {
    const requestId = requestIdFor(c.req.raw);
    const startedAt = Date.now();

    if (!isAllowedOrigin(c.req.header('Origin') ?? null, c.req.url, c.env)) {
      logInference({ route: 'bot', requestId, status: 403, startedAt, errorCode: 'forbidden' });
      return errorResponse(403, 'forbidden', 'Origin is not allowed.', requestId);
    }

    const cfg = gatewayConfig(c.env);
    if (!cfg) {
      logInference({ route: 'bot', requestId, status: 503, startedAt, errorCode: 'server_unavailable' });
      return errorResponse(
        503,
        'server_unavailable',
        'Server inference is not configured; use on-device processing.',
        requestId,
      );
    }

    const limited = await enableRateLimit(c, 'bot', requestId, startedAt);
    if (limited) return limited;

    if (mediaType(c.req.header('Content-Type') ?? null) !== 'application/json') {
      logInference({ route: 'bot', requestId, status: 415, startedAt, errorCode: 'unsupported_media_type' });
      return errorResponse(415, 'unsupported_media_type', 'Content-Type must be application/json.', requestId);
    }

    const body = await readBoundedBody(c.req.raw, MAX_BOT_BYTES);
    if (!body.ok) {
      if (body.reason === 'too_large') {
        logInference({ route: 'bot', requestId, status: 413, startedAt, errorCode: 'too_large' });
        return errorResponse(413, 'too_large', 'Request body exceeds the 1 KiB limit.', requestId);
      }
      logInference({ route: 'bot', requestId, status: 400, startedAt, errorCode: 'invalid_request' });
      return errorResponse(400, 'invalid_request', 'Could not read request body.', requestId);
    }

    const parsedRequest = parseBotRequest(body.bytes);
    if (!parsedRequest.ok) {
      logInference({ route: 'bot', requestId, status: 400, startedAt, errorCode: 'invalid_request' });
      return errorResponse(400, 'invalid_request', parsedRequest.message, requestId);
    }

    const bot = parsedRequest.value;
    const upstreamBody: Record<string, unknown> = { fen: bot.fen };
    if (bot.engine === 'maia') {
      upstreamBody.bot = bot.botId ?? 'chesstatic-800';
      if (bot.seed !== null) upstreamBody.seed = bot.seed;
    } else {
      if (bot.skill !== null) upstreamBody.skill = bot.skill;
      if (bot.movetimeMs !== null) upstreamBody.movetime_ms = bot.movetimeMs;
    }
    const upstreamPath =
      bot.engine === 'maia' ? '/v1/chess/maia/move' : '/v1/chess/stockfish/move';
    const timeoutMs = parsePositiveInt(c.env.STB_BOT_TIMEOUT_MS, DEFAULT_BOT_TIMEOUT_MS, 30_000);

    const call = await callGateway(
      gatewayFetchFor(c.env),
      `${cfg.baseUrl}${upstreamPath}`,
      {
        method: 'POST',
        headers: gatewayHeaders(cfg, requestId, 'application/json'),
        body: JSON.stringify(upstreamBody),
      },
      timeoutMs,
    );

    if (!call.ok) {
      const failure = gatewayFailure(call, requestId, { engine: bot.engine });
      logInference({
        route: 'bot',
        requestId,
        status: failure.status,
        startedAt,
        errorCode: failure.errorCode,
      });
      return failure.response;
    }

    if (!call.response.ok) {
      const failure = mapUpstreamFailure(
        call.response,
        safeJson(call.text),
        requestId,
        { engine: bot.engine },
      );
      logInference({
        route: 'bot',
        requestId,
        status: failure.status,
        startedAt,
        errorCode: failure.errorCode,
      });
      return failure.response;
    }

    const parsed = safeJson(call.text);
    const move = sanitizeMove(parsed);
    if (!move) {
      logInference({ route: 'bot', requestId, status: 503, startedAt, errorCode: 'unavailable' });
      return errorResponse(503, 'unavailable', 'Inference gateway returned an invalid move.', requestId, {
        retryAfterMs: 1_000,
      });
    }

    const upstream = readUpstreamMeta(call.response, parsed, call.wallMs);
    const meta = {
      engine: bot.engine,
      latencyMs: upstream.inferenceMs ?? Math.round(call.wallMs),
      queueWaitMs: upstream.queueWaitMs,
      load: upstream.load,
      requestId,
    };
    logInference({ route: 'bot', requestId, status: 200, startedAt, meta: upstream });
    return successResponse({ move, meta }, requestId);
  });
}
