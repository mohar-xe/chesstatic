/**
 * Worker BFF tests for the STB inference routes (issue #2).
 * Run with: npm run test:bff
 */
import { Hono } from 'hono';
import { TokenBuckets } from '../worker/rateLimit';
import {
  MAX_BOT_BYTES,
  MAX_VOICE_BYTES,
  gatewayConfig,
  isAllowedOrigin,
  isValidFen,
  limitsFor,
  parseBotRequest,
  registerInferenceRoutes,
  validateVoiceWav,
} from '../worker/inference';
import type { Bindings } from '../worker/env';

const ORIGIN = 'https://chesstatic.mohar7.workers.dev';
const URL_BASE = `${ORIGIN}/api`;

let passed = 0;
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
  passed += 1;
  console.log('  ok -', message);
}
function equal<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`FAILED: ${message} (expected ${String(expected)}, got ${String(actual)})`);
  }
  passed += 1;
  console.log('  ok -', message);
}

function ascii(bytes: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i);
}

function makeWav(options: { rate?: number; channels?: number; bits?: number; format?: number; dataBytes?: number } = {}) {
  const rate = options.rate ?? 16000;
  const channels = options.channels ?? 1;
  const bits = options.bits ?? 16;
  const format = options.format ?? 1;
  const dataBytes = options.dataBytes ?? 640;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  ascii(bytes, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  ascii(bytes, 8, 'WAVE');
  ascii(bytes, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, format, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, (rate * channels * bits) / 8, true);
  view.setUint16(32, (channels * bits) / 8, true);
  view.setUint16(34, bits, true);
  ascii(bytes, 36, 'data');
  view.setUint32(40, dataBytes, true);
  return bytes;
}

type LimiterReply = { allowed: boolean; retryAfterMs?: number; deniedKey?: string | null };

function makeLimiter(reply: LimiterReply | ((body: { buckets: { key: string }[] }) => LimiterReply) = { allowed: true }) {
  let lastBody: { buckets: { key: string }[] } | null = null;
  let calls = 0;
  const namespace = {
    idFromName(name: string) {
      return name;
    },
    get() {
      return {
        async fetch(_url: string, init: RequestInit) {
          calls += 1;
          lastBody = JSON.parse(String(init.body)) as { buckets: { key: string }[] };
          const resolved = typeof reply === 'function' ? reply(lastBody) : reply;
          return new Response(JSON.stringify(resolved), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      };
    },
  };
  return {
    namespace,
    calls: () => calls,
    lastBody: () => lastBody,
  };
}

function makeEnv(overrides: Partial<Bindings> = {}) {
  const limiter = makeLimiter();
  const env = {
    STB_GATEWAY_URL: 'https://stb-gateway.example',
    STB_GATEWAY_KEY: 'gw-secret-key',
    STB_ACCESS_CLIENT_ID: 'access-id',
    STB_ACCESS_CLIENT_SECRET: 'access-secret',
    INFERENCE_LIMITER: limiter.namespace,
    ...overrides,
  } as unknown as Bindings;
  return { env, limiter };
}

function makeApp() {
  const app = new Hono<{ Bindings: Bindings }>();
  registerInferenceRoutes(app);
  return app;
}

function jsonRequest(path: string, body: unknown, extraHeaders: Record<string, string> = {}) {
  return new Request(`${URL_BASE}${path}`, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...extraHeaders },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function voiceRequest(bytes: Uint8Array, extraHeaders: Record<string, string> = {}) {
  return new Request(`${URL_BASE}/voice/transcribe`, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'audio/wav', 'CF-Connecting-IP': '203.0.113.9', ...extraHeaders },
    body: bytes as unknown as BodyInit,
  });
}

async function withFetch<T>(fn: (request: Request, init: RequestInit) => Promise<Response>, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    fn(input instanceof Request ? input : new Request(input), init ?? {})) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

// ---------------------------------------------------------------- pure helpers

console.log('pure helpers');

{
  const buckets = new TokenBuckets();
  const specs = [
    { key: 'c:voice:1', capacity: 2, refillPerMs: 1 / 60_000 },
    { key: 'g:voice', capacity: 2, refillPerMs: 1 / 60_000 },
  ];
  equal(buckets.consume(specs, 0).allowed, true, 'first token allowed');
  equal(buckets.consume(specs, 0).allowed, true, 'second token allowed');
  const denied = buckets.consume(specs, 0);
  check(!denied.allowed, 'third immediate request is denied');
  check(!denied.allowed && denied.retryAfterMs > 0, 'denied request returns retryAfterMs');
  equal(buckets.consume(specs, 60_000).allowed, true, 'bucket refills over time');

  const allOrNothing = new TokenBuckets();
  allOrNothing.consume([{ key: 'g:a', capacity: 1, refillPerMs: 1 / 60_000 }], 0);
  allOrNothing.consume([{ key: 'c:b', capacity: 2, refillPerMs: 1 / 60_000 }], 0);
  const blocked = allOrNothing.consume(
    [
      { key: 'c:b', capacity: 2, refillPerMs: 1 / 60_000 },
      { key: 'g:a', capacity: 1, refillPerMs: 1 / 60_000 },
    ],
    0,
  );
  check(!blocked.allowed && blocked.deniedKey === 'g:a', 'global bucket denial identifies global scope');
  equal(
    allOrNothing.consume([{ key: 'c:b', capacity: 2, refillPerMs: 1 / 60_000 }], 0).allowed,
    true,
    'rejected global consume did not debit the client bucket',
  );
  equal(
    allOrNothing.consume([{ key: 'c:b', capacity: 2, refillPerMs: 1 / 60_000 }], 0).allowed,
    false,
    'client bucket debit happens only on allowed requests',
  );
}

{
  const good = validateVoiceWav(makeWav());
  check(good.ok, 'valid 16 kHz mono 16-bit WAV passes');
  check(!validateVoiceWav(makeWav({ rate: 44100 })).ok, 'wrong sample rate rejected');
  check(!validateVoiceWav(makeWav({ channels: 2 })).ok, 'stereo WAV rejected');
  check(!validateVoiceWav(makeWav({ bits: 8 })).ok, '8-bit WAV rejected');
  check(!validateVoiceWav(makeWav({ format: 3 })).ok, 'non-PCM WAV rejected');
  check(!validateVoiceWav(makeWav({ dataBytes: 100 })).ok, 'too-short WAV rejected');
  check(!validateVoiceWav(new Uint8Array(20)).ok, 'truncated WAV rejected');
  const badMagic = makeWav();
  badMagic[0] = 0;
  check(!validateVoiceWav(badMagic).ok, 'bad RIFF magic rejected');
  const truncated = makeWav();
  check(!validateVoiceWav(truncated.slice(0, truncated.length - 20)).ok, 'data shorter than declared rejected');
}

{
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  check(isValidFen(start), 'start FEN accepted');
  check(!isValidFen('nope'), 'garbage FEN rejected');
  check(!isValidFen(start.replace('w KQkq', 'x KQkq')), 'bad side-to-move rejected');
  check(!isValidFen(start.replace('8/8/8/8', '8/8/9/8')), 'bad rank width rejected');
  check(!isValidFen(' '.repeat(200)), 'long FEN rejected');

  const ok = parseBotRequest(
    new TextEncoder().encode(
      JSON.stringify({ fen: start, engine: 'maia', botId: 'rohit', seed: 42, temperature: undefined }),
    ),
  );
  check(ok.ok, 'valid Maia request parses');
  if (ok.ok) {
    equal(ok.value.botId, 'rohit', 'botId preserved');
    equal(ok.value.seed, 42, 'seed preserved');
  }
  check(!parseBotRequest(new TextEncoder().encode(JSON.stringify({ fen: start, engine: 'maia', extra: 1 }))).ok, 'unknown field rejected');
  check(!parseBotRequest(new TextEncoder().encode(JSON.stringify({ fen: start, engine: 'maia', botId: 'evil' }))).ok, 'unknown bot rejected');
  check(!parseBotRequest(new TextEncoder().encode(JSON.stringify({ fen: start, engine: 'stockfish', skill: 21 }))).ok, 'skill > 20 rejected');
  check(!parseBotRequest(new TextEncoder().encode(JSON.stringify({ fen: start, engine: 'stockfish', skill: 1.5 }))).ok, 'non-integer skill rejected');
  check(!parseBotRequest(new TextEncoder().encode(JSON.stringify({ fen: start, engine: 'stockfish', movetimeMs: 10 }))).ok, 'movetime below range rejected');
  check(!parseBotRequest(new TextEncoder().encode(JSON.stringify({ fen: start, engine: 'stockfish', movetimeMs: 5000 }))).ok, 'movetime above range rejected');
  check(!parseBotRequest(new TextEncoder().encode(JSON.stringify({ fen: start, engine: 'other' }))).ok, 'unknown engine rejected');
  check(!parseBotRequest(new TextEncoder().encode('[]')).ok, 'non-object JSON rejected');
  check(!parseBotRequest(new TextEncoder().encode('{oops')).ok, 'invalid JSON rejected');
}

{
  const env = { ALLOWED_ORIGINS: 'https://custom.example, not-a-url' };
  check(isAllowedOrigin(null, `${ORIGIN}/api`, env), 'missing Origin allowed');
  check(isAllowedOrigin(ORIGIN, `${ORIGIN}/api`, env), 'same origin allowed');
  check(isAllowedOrigin('http://localhost:5173', `${ORIGIN}/api`, env), 'localhost dev origin allowed');
  check(isAllowedOrigin('https://custom.example', `${ORIGIN}/api`, env), 'configured origin allowed');
  check(!isAllowedOrigin('https://evil.example', `${ORIGIN}/api`, env), 'cross-site origin rejected');
  check(!isAllowedOrigin('null', `${ORIGIN}/api`, env), 'null origin rejected');

  check(gatewayConfig({ STB_GATEWAY_KEY: 'k' }) === null, 'missing gateway URL disables server inference');
  check(gatewayConfig({ STB_GATEWAY_URL: 'https://gw.example' }) === null, 'missing gateway key disables server inference');
  check(gatewayConfig({ STB_GATEWAY_URL: 'http://gw.example', STB_GATEWAY_KEY: 'k' }) === null, 'non-local plain http rejected');
  check(gatewayConfig({ STB_GATEWAY_URL: 'http://127.0.0.1:8082', STB_GATEWAY_KEY: 'k' }) !== null, 'local http gateway allowed');

  const voiceLimits = limitsFor({ STB_VOICE_RATE_PER_MIN: '12', STB_VOICE_BURST: '3' }, 'voice');
  equal(voiceLimits.client.ratePerMin, 12, 'voice rate override parsed');
  equal(voiceLimits.client.burst, 3, 'voice burst override parsed');
  equal(voiceLimits.global.ratePerMin, 20, 'global voice default applies');
}

// ---------------------------------------------------------------- route tests

const app = makeApp();
app.onError((error) => new Response(`test handler error: ${error.message}`, { status: 599 }));

console.log('voice route');

{
  const { env, limiter } = makeEnv();
  const wav = makeWav();
  let captured: { url: string; init: RequestInit } | null = null;
  const response = await withFetch(
    async (request, init) => {
      captured = { url: request.url, init };
      return new Response(JSON.stringify({ text: 'qb4' }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-Stb-Model': 'chess-asr-v1',
          'X-Stb-Inference-Ms': '2410',
          'X-Stb-Queue-Wait-Ms': '35',
          'X-Stb-Load': 'ok',
        },
      });
    },
    async () => app.fetch(voiceRequest(wav, { 'X-Request-Id': 'req-12345678' }), env),
  );
  equal(response.status, 200, 'voice success returns 200');
  equal(response.headers.get('Cache-Control'), 'no-store', 'voice response is not cached');
  equal(response.headers.get('X-Request-Id'), 'req-12345678', 'valid request id echoed');
  const body = (await response.json()) as {
    text: string;
    meta: { requestId: string; model: string; latencyMs: number; queueWaitMs: number; load: string };
  };
  equal(body.text, 'qb4', 'transcript passed through');
  equal(body.meta.requestId, 'req-12345678', 'meta requestId');
  equal(body.meta.model, 'chess-asr-v1', 'meta model');
  equal(body.meta.latencyMs, 2410, 'meta latency from gateway header');
  equal(body.meta.queueWaitMs, 35, 'meta queue wait from gateway header');
  equal(body.meta.load, 'ok', 'meta load from gateway header');
  check(captured !== null, 'gateway was called');
  if (captured) {
    const { url, init } = captured as { url: string; init: RequestInit };
    equal(url, 'https://stb-gateway.example/v1/audio/transcriptions', 'voice upstream URL');
    const headers = new Headers(init.headers);
    equal(headers.get('Authorization'), 'Bearer gw-secret-key', 'bearer secret sent server-side');
    equal(headers.get('CF-Access-Client-Id'), 'access-id', 'Access client id sent');
    equal(headers.get('CF-Access-Client-Secret'), 'access-secret', 'Access client secret sent');
    equal(headers.get('X-Request-Id'), 'req-12345678', 'request id forwarded');
    check(init.body instanceof FormData, 'upstream body is multipart FormData');
    if (init.body instanceof FormData) {
      equal(init.body.get('language'), 'en', 'multipart language field');
      equal(init.body.get('response_format'), 'json', 'multipart response_format field');
      equal(init.body.get('model'), 'chess-asr-v1', 'multipart model field');
      const file = init.body.get('file');
      check(file instanceof Blob, 'multipart file present');
      if (file instanceof Blob) {
        const sent = new Uint8Array(await file.arrayBuffer());
        equal(sent.byteLength, wav.byteLength, 'multipart file preserves WAV bytes');
      }
    }
  }
  const buckets = limiter.lastBody()?.buckets ?? [];
  check(
    buckets.some((bucket) => bucket.key === 'c:voice:203.0.113.9') && buckets.some((bucket) => bucket.key === 'g:voice'),
    'rate limiter receives CF-Connecting-IP client key and global voice key',
  );
  equal(limiter.calls(), 1, 'rate limiter called once');
}

{
  const { env, limiter } = makeEnv();
  const response = await app.fetch(
    new Request(`${URL_BASE}/voice/transcribe`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'audio/wav' },
      body: makeWav() as unknown as BodyInit,
    }),
    env,
  );
  equal(response.status, 403, 'cross-site origin gets 403');
  equal(((await response.json()) as { error: { code: string } }).error.code, 'forbidden', 'origin error code');
  equal(limiter.calls(), 0, 'origin check happens before rate limiting');
}

{
  const { env } = makeEnv({ STB_GATEWAY_URL: undefined });
  let called = false;
  const response = await withFetch(
    async () => {
      called = true;
      return new Response('{}');
    },
    async () => app.fetch(voiceRequest(makeWav()), env),
  );
  equal(response.status, 503, 'unset gateway returns 503');
  equal(((await response.json()) as { error: { code: string } }).error.code, 'server_unavailable', 'dev-unset code');
  equal(called, false, 'dev-unset does not call upstream');
}

{
  const { env, limiter } = makeEnv();
  const wrongType = await app.fetch(
    new Request(`${URL_BASE}/voice/transcribe`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: '{}',
    }),
    env,
  );
  equal(wrongType.status, 415, 'wrong content type gets 415');
  equal(((await wrongType.json()) as { error: { code: string } }).error.code, 'unsupported_media_type', '415 code');

  const badWav = await app.fetch(voiceRequest(new Uint8Array(60)), env);
  equal(badWav.status, 400, 'invalid WAV gets 400');
  equal(((await badWav.json()) as { error: { code: string } }).error.code, 'invalid_request', '400 code');

  const oversized = await app.fetch(
    new Request(`${URL_BASE}/voice/transcribe`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'audio/wav',
        'Content-Length': String(MAX_VOICE_BYTES + 1),
      },
      body: makeWav() as unknown as BodyInit,
    }),
    env,
  );
  equal(oversized.status, 413, 'oversized body gets 413');
  equal(((await oversized.json()) as { error: { code: string } }).error.code, 'too_large', '413 code');
  equal(oversized.headers.get('Cache-Control'), 'no-store', 'error response no-store');
  equal(limiter.calls(), 3, 'validation failures still pass through limiter');
}

console.log('bot route');

{
  const { env } = makeEnv();
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  let capturedBody: Record<string, unknown> | null = null;
  let capturedUrl = '';
  let capturedHeaders: Headers | null = null;
  const response = await withFetch(
    async (request, init) => {
      capturedUrl = request.url;
      capturedHeaders = new Headers(init.headers);
      capturedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          uci: 'e2e4',
          san: 'e4',
          bot: 'chesstatic-800',
          extra: 'drop me',
          meta: { queueWaitMs: 12, load: 'busy' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json', 'X-Stb-Inference-Ms': '310' } },
      );
    },
    async () =>
      app.fetch(
        jsonRequest('/bots/move', {
          fen: start,
          engine: 'maia',
          botId: 'chesstatic-800',
          seed: 7,
          skill: 3,
        }),
        env,
      ),
  );
  equal(response.status, 200, 'bot success returns 200');
  const body = (await response.json()) as {
    move: Record<string, unknown>;
    meta: { engine: string; latencyMs: number; queueWaitMs: number; load: string; requestId: string };
  };
  equal(body.move.uci, 'e2e4', 'move uci returned');
  equal(body.move.san, 'e4', 'move san returned');
  equal(body.move.extra, undefined, 'unknown upstream move fields stripped');
  equal(body.meta.engine, 'maia', 'meta engine');
  equal(body.meta.latencyMs, 310, 'meta latency from header');
  equal(body.meta.queueWaitMs, 12, 'meta queue wait from body meta fallback');
  equal(body.meta.load, 'busy', 'meta load from body meta fallback');
  equal(capturedUrl, 'https://stb-gateway.example/v1/chess/maia/move', 'Maia upstream route');
  equal(capturedBody?.bot, 'chesstatic-800', 'botId mapped to upstream bot');
  equal(capturedBody?.seed, 7, 'seed forwarded');
  equal(capturedBody?.skill, undefined, 'stockfish skill not forwarded to Maia');
  check(capturedHeaders !== null, 'upstream headers captured');
  if (capturedHeaders) {
    const headers = capturedHeaders as Headers;
    equal(headers.get('Content-Type'), 'application/json', 'bot upstream content type');
    check(!headers.has('Origin'), 'client Origin not forwarded');
  }
}

{
  const { env } = makeEnv();
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  let capturedBody: Record<string, unknown> | null = null;
  let capturedUrl = '';
  const response = await withFetch(
    async (request, init) => {
      capturedUrl = request.url;
      capturedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ move: { uci: 'e2e4', san: 'e4', p: 0.5, winProb: 0.52 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    async () =>
      app.fetch(
        jsonRequest('/bots/move', {
          fen: start,
          engine: 'stockfish',
          skill: 5,
          movetimeMs: 600,
        }),
        env,
      ),
  );
  equal(response.status, 200, 'Stockfish bot success returns 200');
  const body = (await response.json()) as { move: Record<string, unknown> };
  equal(body.move.p, 0.5, 'numeric probability preserved');
  equal(body.move.winProb, 0.52, 'winProb preserved');
  equal(capturedUrl, 'https://stb-gateway.example/v1/chess/stockfish/move', 'Stockfish upstream route');
  equal(capturedBody?.skill, 5, 'skill forwarded');
  equal(capturedBody?.movetime_ms, 600, 'movetimeMs mapped to movetime_ms');
  equal(capturedBody?.bot, undefined, 'bot id not sent to Stockfish');
}

{
  const { env } = makeEnv();
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const unknown = await app.fetch(jsonRequest('/bots/move', { fen: start, engine: 'maia', nope: true }), env);
  equal(unknown.status, 400, 'unknown bot request field rejected');
  const badFen = await app.fetch(jsonRequest('/bots/move', { fen: 'bad', engine: 'maia' }), env);
  equal(badFen.status, 400, 'invalid FEN rejected');
  const wrongType = await app.fetch(
    new Request(`${URL_BASE}/bots/move`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' },
      body: JSON.stringify({ fen: start, engine: 'maia' }),
    }),
    env,
  );
  equal(wrongType.status, 415, 'bot wrong content type gets 415');
  const huge = 'x'.repeat(MAX_BOT_BYTES + 10);
  const tooLarge = await app.fetch(jsonRequest('/bots/move', huge), env);
  equal(tooLarge.status, 413, 'bot body over 1 KiB rejected');
}

console.log('error mapping, limits and no-retry');

{
  const cases: Array<{ name: string; upstream: () => Response; status: number; code: string; retry: string | null }> = [
    {
      name: '429 rate limit',
      upstream: () => new Response(JSON.stringify({ error: { code: 'rate_limited', retry_after_ms: 2500 } }), { status: 429 }),
      status: 429,
      code: 'rate_limited',
      retry: '3',
    },
    {
      name: '503 overloaded',
      upstream: () => new Response(JSON.stringify({ error: { code: 'overloaded' } }), { status: 503, headers: { 'Retry-After': '2' } }),
      status: 503,
      code: 'overloaded',
      retry: '2',
    },
    {
      name: '504 timeout',
      upstream: () => new Response(JSON.stringify({ error: { code: 'timeout' } }), { status: 504 }),
      status: 504,
      code: 'timeout',
      retry: '1',
    },
    {
      name: '500 upstream',
      upstream: () => new Response('meltdown', { status: 500 }),
      status: 503,
      code: 'unavailable',
      retry: '1',
    },
    {
      name: '503 unavailable',
      upstream: () => new Response(JSON.stringify({ error: { code: 'unavailable' } }), { status: 503 }),
      status: 503,
      code: 'unavailable',
      retry: '1',
    },
  ];
  for (const entry of cases) {
    const { env } = makeEnv();
    let calls = 0;
    const response = await withFetch(
      async () => {
        calls += 1;
        return entry.upstream();
      },
      async () => app.fetch(voiceRequest(makeWav()), env),
    );
    equal(response.status, entry.status, `${entry.name} status`);
    const body = (await response.json()) as { error: { code: string; retryAfterMs: number | null } };
    equal(body.error.code, entry.code, `${entry.name} error code`);
    equal(response.headers.get('Retry-After'), entry.retry, `${entry.name} Retry-After`);
    equal(calls, 1, `${entry.name} is never retried`);
  }
}

{
  const { env } = makeEnv({ STB_BOT_TIMEOUT_MS: 15 });
  const response = await withFetch(
    async (_request, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      }),
    async () =>
      app.fetch(
        jsonRequest('/bots/move', {
          fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
          engine: 'maia',
        }),
        env,
      ),
  );
  equal(response.status, 504, 'gateway timeout maps to 504');
  equal(((await response.json()) as { error: { code: string } }).error.code, 'timeout', 'timeout error code');
}

{
  const { env } = makeEnv();
  const response = await withFetch(
    async () => {
      throw new Error('network down');
    },
    async () => app.fetch(voiceRequest(makeWav()), env),
  );
  equal(response.status, 503, 'network failure maps to 503');
  equal(((await response.json()) as { error: { code: string } }).error.code, 'unavailable', 'network error code');
}

{
  const limiter = makeLimiter({ allowed: false, retryAfterMs: 4000, deniedKey: 'c:voice:203.0.113.9' });
  const env = makeEnv({ STB_GATEWAY_URL: undefined }).env;
  (env as unknown as { INFERENCE_LIMITER: unknown }).INFERENCE_LIMITER = limiter.namespace;
  (env as unknown as { STB_GATEWAY_URL: string }).STB_GATEWAY_URL = 'https://stb-gateway.example';
  const response = await app.fetch(voiceRequest(makeWav()), env);
  equal(response.status, 429, 'per-client limiter denial maps to 429');
  equal(((await response.json()) as { error: { code: string } }).error.code, 'rate_limited', 'client limiter code');
  equal(response.headers.get('Retry-After'), '4', 'client limiter Retry-After');

  const globalLimiter = makeLimiter({ allowed: false, retryAfterMs: 1000, deniedKey: 'g:voice' });
  (env as unknown as { INFERENCE_LIMITER: unknown }).INFERENCE_LIMITER = globalLimiter.namespace;
  const globalResponse = await app.fetch(voiceRequest(makeWav()), env);
  equal(globalResponse.status, 503, 'global limiter denial maps to 503');
  equal(((await globalResponse.json()) as { error: { code: string } }).error.code, 'overloaded', 'global limiter code');
}

{
  const { env } = makeEnv();
  const logs: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  };
  try {
    await withFetch(
      async () =>
        new Response(JSON.stringify({ text: 'secret-transcript' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      async () => {
        await app.fetch(voiceRequest(makeWav()), env);
        await app.fetch(
          jsonRequest('/bots/move', {
            fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
            engine: 'maia',
          }),
          env,
        );
      },
    );
  } finally {
    console.log = original;
  }
  const joined = logs.join('\n');
  check(logs.length >= 2, 'inference requests emit metadata logs');
  check(!joined.includes('gw-secret-key'), 'logs do not contain gateway secret');
  check(!joined.includes('access-secret'), 'logs do not contain Access secret');
  check(!joined.includes('secret-transcript'), 'logs do not contain transcript');
  check(!joined.includes('rnbqkbnr'), 'logs do not contain FEN');
  check(!joined.includes('203.0.113.9'), 'logs do not contain client IP');
}

console.log(`\nbff tests passed (${passed} checks)`);
