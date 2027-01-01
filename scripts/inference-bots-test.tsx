/**
 * Server-first bot inference tests (issue #6).
 * Run with: npm run test:inference-bots
 */
import { Chess } from 'chess.js';
import {
  BOT_MOVE_URL,
  BotMoveError,
  MAX_BOT_MOVETIME_MS,
  botMovetimeForSkill,
  buildBotMoveRequest,
  requestBotMove,
  type BotMovePayload,
  type BotMoveRequest,
} from '../src/inference/bots';
import {
  BOT_SERVER_UNAVAILABLE_NOTICE,
  applyBotUciMove,
  chooseBotTurnMode,
  evaluateBotServerError,
  evaluateBotServerSuccess,
  isCurrentBotRequest,
} from '../src/inference/botTurn';
import { InferencePromptGate } from '../src/inference/policy';

let checks = 0;
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
  checks += 1;
  console.log('  ok -', message);
}
function equal<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`FAILED: ${message} (expected ${String(expected)}, got ${String(actual)})`);
  }
  checks += 1;
  console.log('  ok -', message);
}

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const AFTER_E4_FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

type FetchCall = { url: string; init?: RequestInit; body?: unknown; headers?: Record<string, string> };

function mockFetch(
  handler: (call: FetchCall) => Response | Promise<Response>,
): { fetcher: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const call: FetchCall = { url, init, body, headers };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { fetcher, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fastPayload(uci = 'e7e5'): BotMovePayload {
  return {
    move: { uci, san: 'e5' },
    meta: { requestId: 'req-12345678', latencyMs: 180, queueWaitMs: 20, load: 'ok' },
  };
}

console.log('request building: engine-specific fields and bounds');
{
  const maia = buildBotMoveRequest({
    fen: `  ${START_FEN}  `,
    engine: 'maia',
    botId: 'chesstatic-800',
    seed: 42,
    skill: 12,
    movetimeMs: 999,
  });
  equal(maia.fen, START_FEN, 'FEN is trimmed');
  equal(maia.engine, 'maia', 'engine preserved');
  equal(maia.botId, 'chesstatic-800', 'Maia request passes botId');
  equal(maia.seed, 42, 'Maia request passes valid seed');
  check(!('skill' in maia), 'Maia request omits stockfish skill');
  check(!('movetimeMs' in maia), 'Maia request omits stockfish movetime');

  const maiaNoExtras = buildBotMoveRequest({
    fen: START_FEN,
    engine: 'maia',
    botId: '  ',
    seed: -1,
  });
  check(!('botId' in maiaNoExtras), 'empty botId is omitted');
  check(!('seed' in maiaNoExtras), 'negative seed is omitted');
  const fractionalSeed = buildBotMoveRequest({ fen: START_FEN, engine: 'maia', seed: 1.5 });
  check(!('seed' in fractionalSeed), 'non-integer seed is omitted');

  const stockfish = buildBotMoveRequest({
    fen: START_FEN,
    engine: 'stockfish',
    skill: 99,
    movetimeMs: 99_999,
    botId: 'rohit',
    seed: 42,
  });
  equal(stockfish.skill, 20, 'stockfish skill clamps to 20');
  equal(stockfish.movetimeMs, MAX_BOT_MOVETIME_MS, 'stockfish movetime clamps to 2000');
  check(!('botId' in stockfish), 'stockfish request omits botId');
  check(!('seed' in stockfish), 'stockfish request omits seed');

  const low = buildBotMoveRequest({ fen: START_FEN, engine: 'stockfish', skill: -5, movetimeMs: 1 });
  equal(low.skill, 0, 'stockfish skill clamps to 0');
  equal(low.movetimeMs, 50, 'stockfish movetime clamps to 50');

  let threw = false;
  try {
    buildBotMoveRequest({ fen: '   ', engine: 'stockfish' });
  } catch {
    threw = true;
  }
  check(threw, 'empty FEN is rejected');
  threw = false;
  try {
    buildBotMoveRequest({ fen: START_FEN, engine: 'nonsense' as 'maia' });
  } catch {
    threw = true;
  }
  check(threw, 'unknown engine is rejected');

  equal(botMovetimeForSkill(0), 250, 'beginner movetime 250');
  equal(botMovetimeForSkill(3), 250, 'skill 3 movetime 250');
  equal(botMovetimeForSkill(4), 450, 'skill 4 movetime 450');
  equal(botMovetimeForSkill(10), 450, 'skill 10 movetime 450');
  equal(botMovetimeForSkill(11), 800, 'skill 11 movetime 800');
  equal(botMovetimeForSkill(20), 800, 'skill 20 movetime 800');
}

console.log('requestBotMove: success, validation and abort/timeout');
{
  const request: BotMoveRequest = {
    fen: AFTER_E4_FEN,
    engine: 'maia',
    botId: 'chesstatic-800',
    seed: 7,
  };
  const okMock = mockFetch(() =>
    jsonResponse({
      move: { uci: 'E7E5', san: 'e5', p: 0.42, winProb: 0.51, bot: 'chesstatic-800' },
      meta: {
        requestId: 'req-12345678',
        engine: 'maia',
        latencyMs: 640,
        queueWaitMs: 120,
        load: 'busy',
      },
    }),
  );
  const payload = await requestBotMove(request, { fetcher: okMock.fetcher });
  equal(okMock.calls.length, 1, 'one fetch issued');
  equal(okMock.calls[0].url, BOT_MOVE_URL, 'default URL is /api/bots/move');
  equal(okMock.calls[0].init?.method, 'POST', 'request uses POST');
  equal(okMock.calls[0].headers?.['Content-Type'], 'application/json', 'request sends JSON content type');
  equal(
    JSON.stringify(okMock.calls[0].body),
    JSON.stringify(request),
    'request body matches built request',
  );
  equal(payload.move.uci, 'e7e5', 'UCI normalized to lower case');
  equal(payload.move.san, 'e5', 'SAN preserved');
  equal(payload.move.p, 0.42, 'policy p preserved');
  equal(payload.move.winProb, 0.51, 'win probability preserved');
  equal(payload.meta.requestId, 'req-12345678', 'meta requestId parsed');
  equal(payload.meta.latencyMs, 640, 'meta latency parsed');
  equal(payload.meta.queueWaitMs, 120, 'meta queue wait parsed');
  equal(payload.meta.load, 'busy', 'meta load parsed');

  const topLevel = mockFetch(() => jsonResponse({ uci: 'e7e5' }));
  const topPayload = await requestBotMove(request, { fetcher: topLevel.fetcher, url: '/custom' });
  equal(topLevel.calls[0].url, '/custom', 'custom URL override');
  equal(topPayload.move.uci, 'e7e5', 'top-level move shape accepted');
  equal(topPayload.meta.queueWaitMs, null, 'missing queueWait defaults null');

  const cases: Array<{ name: string; response: Response; code: BotMoveError['code']; status: number; fallback: boolean; retryAfterMs: number | null }> = [
    {
      name: '429 rate limited',
      response: jsonResponse({ error: { code: 'rate_limited', retryAfterMs: 2300 } }, 429),
      code: 'rate_limited',
      status: 429,
      fallback: true,
      retryAfterMs: 2300,
    },
    {
      name: '503 overloaded',
      response: jsonResponse({ error: { code: 'overloaded' } }, 503),
      code: 'overloaded',
      status: 503,
      fallback: true,
      retryAfterMs: null,
    },
    {
      name: '503 server unavailable',
      response: jsonResponse({ error: { code: 'server_unavailable' } }, 503),
      code: 'server_unavailable',
      status: 503,
      fallback: false,
      retryAfterMs: null,
    },
    {
      name: '504 timeout',
      response: jsonResponse({ error: { code: 'timeout' } }, 504),
      code: 'timeout',
      status: 504,
      fallback: true,
      retryAfterMs: null,
    },
    {
      name: '500 unavailable',
      response: jsonResponse({ error: { code: 'unavailable' } }, 500),
      code: 'unavailable',
      status: 500,
      fallback: true,
      retryAfterMs: null,
    },
    {
      name: '400 invalid request',
      response: jsonResponse({ error: { code: 'invalid_request' } }, 400),
      code: 'invalid_request',
      status: 400,
      fallback: false,
      retryAfterMs: null,
    },
    {
      name: '413 too large',
      response: jsonResponse({ error: { code: 'too_large' } }, 413),
      code: 'too_large',
      status: 413,
      fallback: false,
      retryAfterMs: null,
    },
    {
      name: '415 unsupported media',
      response: jsonResponse({}, 415),
      code: 'invalid_request',
      status: 415,
      fallback: false,
      retryAfterMs: null,
    },
    {
      name: '403 forbidden',
      response: jsonResponse({ error: { code: 'forbidden' } }, 403),
      code: 'http_error',
      status: 403,
      fallback: false,
      retryAfterMs: null,
    },
  ];

  for (const testCase of cases) {
    const mock = mockFetch(() => testCase.response);
    let caught: unknown;
    try {
      await requestBotMove(request, { fetcher: mock.fetcher });
    } catch (error) {
      caught = error;
    }
    check(caught instanceof BotMoveError, `${testCase.name} throws BotMoveError`);
    if (caught instanceof BotMoveError) {
      equal(caught.code, testCase.code, `${testCase.name} code`);
      equal(caught.status, testCase.status, `${testCase.name} status`);
      equal(caught.fallback, testCase.fallback, `${testCase.name} fallback flag`);
      if (testCase.retryAfterMs !== null) {
        equal(caught.retryAfterMs, testCase.retryAfterMs, `${testCase.name} retryAfterMs`);
      }
      check(!caught.message.includes('forbidden'), `${testCase.name} does not leak raw body`);
    }
  }

  const headerRetry = mockFetch(
    () =>
      new Response(JSON.stringify({ error: { code: 'rate_limited' } }), {
        status: 429,
        headers: { 'Retry-After': '2', 'Content-Type': 'application/json' },
      }),
  );
  try {
    await requestBotMove(request, { fetcher: headerRetry.fetcher });
    check(false, 'header retry should reject');
  } catch (error) {
    check(error instanceof BotMoveError && error.retryAfterMs === 2000, 'Retry-After header parsed');
  }

  const invalidBodies: unknown[] = [
    {},
    { move: {} },
    { move: { uci: 'not-a-move' } },
    { move: { uci: 'e7e5', p: 'bad' } },
    [],
  ];
  for (const body of invalidBodies) {
    const mock = mockFetch(() => jsonResponse(body));
    let caught: unknown;
    try {
      await requestBotMove(request, { fetcher: mock.fetcher });
    } catch (error) {
      caught = error;
    }
    if (body && typeof body === 'object' && 'move' in body && (body as { move: { uci?: string } }).move?.uci === 'e7e5') {
      // Response shape is valid (defensive parsing ignores bad optional fields).
      check(caught === undefined, 'bad optional fields are ignored, not fatal');
      continue;
    }
    check(
      caught instanceof BotMoveError && caught.code === 'invalid_response',
      `invalid success body ${JSON.stringify(body)} maps to invalid_response`,
    );
  }

  const nonJson = mockFetch(() => new Response('<html>oops</html>', { status: 200 }));
  try {
    await requestBotMove(request, { fetcher: nonJson.fetcher });
    check(false, 'non-JSON 200 should reject');
  } catch (error) {
    check(error instanceof BotMoveError && error.code === 'invalid_response', 'non-JSON 200 is invalid_response');
  }

  // Network error
  const networkDown = mockFetch(() => {
    throw new TypeError('Failed to fetch');
  });
  try {
    await requestBotMove(request, { fetcher: networkDown.fetcher });
    check(false, 'network failure should reject');
  } catch (error) {
    check(
      error instanceof BotMoveError && error.code === 'network' && error.network && error.fallback,
      'network failure maps to network error with fallback flag',
    );
  }

  // Pre-aborted request never calls fetch
  let fetchCalls = 0;
  const preAborted = new AbortController();
  preAborted.abort();
  try {
    await requestBotMove(request, {
      signal: preAborted.signal,
      fetcher: (async () => {
        fetchCalls += 1;
        return jsonResponse({ move: { uci: 'e7e5' } });
      }) as typeof fetch,
    });
    check(false, 'pre-aborted should reject');
  } catch (error) {
    check(error instanceof BotMoveError && error.code === 'aborted' && error.aborted, 'pre-aborted request is aborted');
  }
  equal(fetchCalls, 0, 'pre-aborted request does not fetch');

  // Abort during fetch
  const external = new AbortController();
  const pendingFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'));
      });
    });
  }) as typeof fetch;
  const abortPromise = requestBotMove(request, { fetcher: pendingFetch, signal: external.signal });
  external.abort();
  let abortError: unknown;
  try {
    await abortPromise;
  } catch (error) {
    abortError = error;
  }
  check(
    abortError instanceof BotMoveError && abortError.code === 'aborted' && abortError.aborted,
    'external abort maps to aborted error',
  );

  // Timeout aborts the fetch
  let sawTimeout = false;
  const neverFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        sawTimeout = true;
        reject(new DOMException('Aborted', 'AbortError'));
      });
    });
  }) as typeof fetch;
  let timeoutError: unknown;
  try {
    await requestBotMove(request, { fetcher: neverFetch, timeoutMs: 25 });
  } catch (error) {
    timeoutError = error;
  }
  check(
    timeoutError instanceof BotMoveError &&
      timeoutError.code === 'timeout' &&
      timeoutError.timedOut &&
      timeoutError.fallback,
    'timeout maps to timeout error with fallback flag',
  );
  check(sawTimeout, 'timeout aborts the underlying fetch signal');
}

console.log('fallback branching: shared policy + prompt gate');
{
  let now = 1_000;
  const gate = new InferencePromptGate({ cooldownMs: 5_000, now: () => now });

  const fast = evaluateBotServerSuccess(fastPayload(), gate, 'server-first');
  equal(fast.action, 'apply', 'normal latency applies directly');
  check(fast.signal.kind === 'ok', 'fast signal is ok');

  const slowPayload: BotMovePayload = {
    move: { uci: 'd7d5' },
    meta: { latencyMs: 1_650, queueWaitMs: 100, load: 'ok' },
  };
  const slow = evaluateBotServerSuccess(slowPayload, gate, 'server-first');
  equal(slow.action, 'prompt', 'slow successful response opens consent prompt');
  check(slow.signal.kind === 'slow', 'slow signal kind');
  check(slow.signal.throttled, 'slow signal is throttled');

  const slowAgain = evaluateBotServerSuccess(slowPayload, gate, 'server-first');
  equal(slowAgain.action, 'apply', 'slow response within prompt cooldown applies without modal');

  const queueSlow = evaluateBotServerSuccess(
    { move: { uci: 'e7e5' }, meta: { latencyMs: 200, queueWaitMs: 900 } },
    new InferencePromptGate({ now: () => 50_000 }),
    'server-first',
  );
  equal(queueSlow.action, 'prompt', 'queue wait over threshold prompts');

  const highLoad = evaluateBotServerSuccess(
    { move: { uci: 'e7e5' }, meta: { latencyMs: 200, queueWaitMs: 10, load: 'high' } },
    new InferencePromptGate({ now: () => 60_000 }),
    'server-first',
  );
  equal(highLoad.action, 'prompt', 'high gateway load prompts');

  const onDevicePref = evaluateBotServerSuccess(
    slowPayload,
    new InferencePromptGate({ now: () => 70_000 }),
    'on-device',
  );
  equal(onDevicePref.action, 'apply', 'remembered on-device preference suppresses prompt (never reached server)');

  equal(chooseBotTurnMode('server-first'), 'server', 'default preference chooses server path');
  equal(chooseBotTurnMode('on-device'), 'on-device', 'on-device preference chooses browser path');
}

console.log('fallback branching: errors, cooldown, unavailable and abort');
{
  let now = 10_000;
  const gate = new InferencePromptGate({ cooldownMs: 5_000, now: () => now });

  const overloaded = new BotMoveError('busy', 'overloaded', { status: 503, fallback: true });
  const first = evaluateBotServerError(overloaded, gate, 'server-first');
  equal(first.action, 'prompt', 'overload opens prompt');
  check(first.signal.kind === 'busy', 'overload signal is busy');
  check(first.signal.offerOnDevice, 'overload offers on-device');
  equal(first.signal.autoOnDevice, false, 'overload never auto-switches');

  const second = evaluateBotServerError(overloaded, gate, 'server-first');
  equal(second.action, 'stalled', 'repeat overload during cooldown leaves inline stalled state');
  check(second.signal.kind === 'busy', 'stalled keeps classification');

  now += 5_000;
  const third = evaluateBotServerError(overloaded, gate, 'server-first');
  equal(third.action, 'prompt', 'prompt allowed again after cooldown');

  const rateLimited = new BotMoveError('slow down', 'rate_limited', {
    status: 429,
    retryAfterMs: 2_500,
    fallback: true,
  });
  const limited = evaluateBotServerError(rateLimited, new InferencePromptGate({ now: () => 1 }), 'server-first');
  equal(limited.action, 'prompt', '429 opens prompt');
  equal(limited.retryAfterMs, 2_500, 'retryAfterMs carried into prompt');
  check(limited.signal.kind === 'rate_limited', 'rate limited signal kind');

  const timedOut = new BotMoveError('timeout', 'timeout', {
    status: 504,
    fallback: true,
    timedOut: true,
  });
  const timeoutOutcome = evaluateBotServerError(timedOut, new InferencePromptGate({ now: () => 2 }), 'server-first');
  equal(timeoutOutcome.action, 'prompt', 'timeout opens prompt');
  check(timeoutOutcome.signal.kind === 'timeout', 'timeout signal kind');

  const network = new BotMoveError('network', 'network', { fallback: true, network: true });
  const networkOutcome = evaluateBotServerError(network, new InferencePromptGate({ now: () => 3 }), 'server-first');
  equal(networkOutcome.action, 'prompt', 'network error opens prompt');
  check(networkOutcome.signal.kind === 'unavailable', 'network signal is unavailable');

  const unknown = evaluateBotServerError(new Error('boom'), new InferencePromptGate({ now: () => 4 }), 'server-first');
  equal(unknown.action, 'prompt', 'unknown error opens prompt instead of silent switch');
  check(unknown.signal.offerOnDevice, 'unknown error still offers on-device');

  const invalid = new BotMoveError('bad', 'invalid_request', { status: 400, fallback: false });
  const invalidGate = new InferencePromptGate({ now: () => 5 });
  const invalidOutcome = evaluateBotServerError(invalid, invalidGate, 'server-first');
  equal(invalidOutcome.action, 'stalled', 'invalid request stays inline, no modal');
  check(invalidOutcome.signal.kind === 'invalid', 'invalid signal kind');
  equal(invalidOutcome.signal.prompt, false, 'invalid request never prompts');
  equal(
    chooseBotTurnMode('server-first'),
    'server',
    'preference remains untouched by invalid response',
  );

  const httpError = new BotMoveError('forbidden', 'http_error', { status: 403, fallback: false });
  equal(
    evaluateBotServerError(httpError, new InferencePromptGate({ now: () => 6 }), 'server-first').action,
    'stalled',
    'non-fallback HTTP error stays inline',
  );

  const unavailable = new BotMoveError('disabled', 'server_unavailable', { status: 503, fallback: false });
  const unavailableGate = new InferencePromptGate({ now: () => 7 });
  const auto = evaluateBotServerError(unavailable, unavailableGate, 'server-first');
  equal(auto.action, 'on-device', 'server_unavailable auto-continues on-device');
  check(auto.signal.autoOnDevice, 'server_unavailable signal allows auto on-device');
  equal(auto.signal.prompt, false, 'server_unavailable uses no noisy modal');
  if (auto.action === 'on-device') {
    equal(auto.notice, BOT_SERVER_UNAVAILABLE_NOTICE, 'one-time notice text provided');
    check(auto.notice.includes('unavailable'), 'notice explains server unavailable');
  }
  const afterAuto = evaluateBotServerError(overloaded, unavailableGate, 'server-first');
  equal(afterAuto.action, 'prompt', 'server_unavailable does not consume prompt cooldown');

  const aborted = new BotMoveError('cancelled', 'aborted', { aborted: true });
  const ignored = evaluateBotServerError(aborted, new InferencePromptGate({ now: () => 8 }), 'server-first');
  equal(ignored.action, 'ignore', 'aborted request is ignored');
  equal(ignored.signal.kind, 'aborted', 'aborted signal kind');
}

console.log('move application: stale generation and illegal output guards');
{
  const chess = new Chess(START_FEN);
  const legal = applyBotUciMove(chess, START_FEN, 'e2e4');
  check(legal.ok, 'legal move applies');
  if (legal.ok) equal(legal.move.san, 'e4', 'legal move SAN');
  equal(chess.fen(), AFTER_E4_FEN, 'chess position updated');

  const staleChess = new Chess(START_FEN);
  staleChess.move('e2e4');
  const beforeStale = staleChess.fen();
  const stale = applyBotUciMove(staleChess, START_FEN, 'e7e5');
  check(!stale.ok && stale.reason === 'stale', 'result for old FEN is discarded as stale');
  equal(staleChess.fen(), beforeStale, 'stale result does not mutate board');

  const illegalChess = new Chess(START_FEN);
  const illegal = applyBotUciMove(illegalChess, START_FEN, 'e2e5');
  check(!illegal.ok && illegal.reason === 'illegal', 'illegal UCI is rejected');
  equal(illegalChess.fen(), START_FEN, 'illegal move does not mutate board');
  const malformed = applyBotUciMove(illegalChess, START_FEN, 'hello');
  check(!malformed.ok && malformed.reason === 'illegal', 'malformed UCI is rejected');
  equal(illegalChess.fen(), START_FEN, 'malformed move does not mutate board');

  const castleChess = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  const castle = applyBotUciMove(castleChess, castleChess.fen(), 'e1g1');
  check(castle.ok, 'castling UCI accepted');

  const promoChess = new Chess('8/4P3/8/8/8/8/k6K/8 w - - 0 1');
  const promo = applyBotUciMove(promoChess, promoChess.fen(), 'e7e8q');
  check(promo.ok, 'promotion UCI accepted');
  if (promo.ok) equal(promo.move.promotion, 'q', 'promotion piece applied');

  check(
    isCurrentBotRequest({ generation: 2, runId: 5 }, { generation: 2, runId: 5 }),
    'matching generation and run is current',
  );
  check(
    !isCurrentBotRequest({ generation: 1, runId: 5 }, { generation: 2, runId: 5 }),
    'old generation is rejected',
  );
  check(
    !isCurrentBotRequest({ generation: 2, runId: 4 }, { generation: 2, runId: 5 }),
    'old run is rejected',
  );
}

console.log('mocked end-to-end branching: server fetch + browser engine');
{
  // Helper mirroring the hook's server-first decision without React.
  async function tryServerTurn(options: {
    chess: Chess;
    fen: string;
    fetcher: typeof fetch;
    gate: InferencePromptGate;
    preference?: 'server-first' | 'on-device';
  }) {
    try {
      const payload = await requestBotMove(
        buildBotMoveRequest({ fen: options.fen, engine: 'stockfish', skill: 3, movetimeMs: 250 }),
        { fetcher: options.fetcher },
      );
      const outcome = evaluateBotServerSuccess(payload, options.gate, options.preference ?? 'server-first');
      return { payload, outcome };
    } catch (error) {
      const outcome = evaluateBotServerError(error, options.gate, options.preference ?? 'server-first');
      return { error, outcome };
    }
  }

  // Overload -> consent prompt -> no move until explicit on-device choice.
  const overloadChess = new Chess(AFTER_E4_FEN);
  const overloadMock = mockFetch(() =>
    jsonResponse({ error: { code: 'overloaded', retryAfterMs: 1500 } }, 503),
  );
  let browserCalls = 0;
  const browserEngine = async () => {
    browserCalls += 1;
    return 'e7e5';
  };
  const overloadTurn = await tryServerTurn({
    chess: overloadChess,
    fen: AFTER_E4_FEN,
    fetcher: overloadMock.fetcher,
    gate: new InferencePromptGate({ now: () => 100 }),
  });
  equal(overloadTurn.outcome.action, 'prompt', '503 overload returns prompt action');
  equal(overloadChess.fen(), AFTER_E4_FEN, 'no move applied while prompt is open');
  equal(browserCalls, 0, 'browser engine not called while prompt is open');
  equal(
    overloadMock.calls[0].body &&
      (overloadMock.calls[0].body as { engine: string }).engine,
    'stockfish',
    'server request used stockfish engine',
  );
  // Explicit user choice: on-device.
  const onDeviceUci = await browserEngine();
  const appliedOnDevice = applyBotUciMove(overloadChess, AFTER_E4_FEN, onDeviceUci);
  check(appliedOnDevice.ok, 'on-device move applies after consent');
  equal(browserCalls, 1, 'browser engine called once after consent');
  equal(overloadChess.turn(), 'w', 'turn passes back after on-device reply');

  // Slow server move -> prompt holds the move; retry server success applies.
  const slowChess = new Chess(AFTER_E4_FEN);
  const slowMock = mockFetch(() =>
    jsonResponse({
      move: { uci: 'd7d5' },
      meta: { latencyMs: 1_900, queueWaitMs: 120, load: 'ok' },
    }),
  );
  const slowGate = new InferencePromptGate({ now: () => 200 });
  const slowTurn = await tryServerTurn({
    chess: slowChess,
    fen: AFTER_E4_FEN,
    fetcher: slowMock.fetcher,
    gate: slowGate,
  });
  equal(slowTurn.outcome.action, 'prompt', 'slow server move opens prompt');
  equal(slowChess.fen(), AFTER_E4_FEN, 'slow server move is not applied while prompt is open');
  browserCalls = 0;
  const slowChoice = await browserEngine();
  equal(browserCalls, 1, 'slow prompt on-device choice calls browser engine');
  const slowApplied = applyBotUciMove(slowChess, AFTER_E4_FEN, slowChoice);
  check(slowApplied.ok, 'slow prompt on-device move applies only after explicit choice');
  void slowGate;

  const retryChess = new Chess(AFTER_E4_FEN);
  let retryAttempts = 0;
  const retryMock = mockFetch(() => {
    if (retryAttempts === 0) {
      retryAttempts += 1;
      return jsonResponse({ error: { code: 'timeout' } }, 504);
    }
    retryAttempts += 1;
    return jsonResponse({ move: { uci: 'c7c5' }, meta: { latencyMs: 150, queueWaitMs: 10, load: 'ok' } });
  });
  const retryGate = new InferencePromptGate({ now: () => 300 });
  const firstTry = await tryServerTurn({
    chess: retryChess,
    fen: AFTER_E4_FEN,
    fetcher: retryMock.fetcher,
    gate: retryGate,
  });
  equal(firstTry.outcome.action, 'prompt', 'timeout opens prompt');
  equal(retryChess.fen(), AFTER_E4_FEN, 'timeout leaves board unchanged');
  const retryTry = await tryServerTurn({
    chess: retryChess,
    fen: AFTER_E4_FEN,
    fetcher: retryMock.fetcher,
    gate: retryGate,
  });
  equal(retryTry.outcome.action, 'apply', 'retry server success applies');
  if ('payload' in retryTry) {
    const retryApplied = applyBotUciMove(retryChess, AFTER_E4_FEN, retryTry.payload.move.uci);
    check(retryApplied.ok, 'retried server move applies');
    equal(
      retryChess.fen(),
      'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
      'retry applied c5',
    );
  }
  void retryChess;

  // server_unavailable -> automatic on-device with notice (local dev path).
  const devChess = new Chess(AFTER_E4_FEN);
  const devMock = mockFetch(() => jsonResponse({ error: { code: 'server_unavailable' } }, 503));
  const devTurn = await tryServerTurn({
    chess: devChess,
    fen: AFTER_E4_FEN,
    fetcher: devMock.fetcher,
    gate: new InferencePromptGate({ now: () => 400 }),
  });
  equal(devTurn.outcome.action, 'on-device', 'server_unavailable auto-continues on-device');
  equal(devChess.fen(), AFTER_E4_FEN, 'auto path does not apply before browser engine');
  const devUci = await browserEngine();
  const devApplied = applyBotUciMove(devChess, AFTER_E4_FEN, devUci);
  check(devApplied.ok, 'auto on-device move applies via browser engine');

  // Server returns syntactically valid but illegal move -> rejected, inline stalled.
  const illegalChess = new Chess(AFTER_E4_FEN);
  const illegalMock = mockFetch(() =>
    jsonResponse({ move: { uci: 'e8e7' }, meta: { latencyMs: 100, queueWaitMs: 0, load: 'ok' } }),
  );
  const illegalPayload = await requestBotMove(
    buildBotMoveRequest({ fen: AFTER_E4_FEN, engine: 'stockfish', skill: 3, movetimeMs: 250 }),
    { fetcher: illegalMock.fetcher },
  );
  const illegalApply = applyBotUciMove(illegalChess, AFTER_E4_FEN, illegalPayload.move.uci);
  check(!illegalApply.ok && illegalApply.reason === 'illegal', 'server illegal move rejected by chess.js');
  equal(illegalChess.fen(), AFTER_E4_FEN, 'rejected server move leaves board untouched');
  const illegalRejected = evaluateBotServerError(
    new BotMoveError('Server bot returned an illegal move.', 'invalid_response', { status: 200 }),
    new InferencePromptGate({ now: () => 500 }),
    'server-first',
  );
  equal(illegalRejected.action, 'stalled', 'invalid server move leaves inline retry/on-device controls');

  // Stale result: position changes while request is in flight -> discard.
  const staleChess = new Chess();
  staleChess.move('e2e4');
  equal(staleChess.fen(), AFTER_E4_FEN, 'stale test starts after 1.e4');
  let resolveNetwork!: (response: Response) => void;
  const delayedFetch = (async () =>
    new Promise<Response>((resolve) => {
      resolveNetwork = resolve;
    })) as typeof fetch;
  const delayedPromise = requestBotMove(
    buildBotMoveRequest({ fen: AFTER_E4_FEN, engine: 'stockfish', skill: 3, movetimeMs: 250 }),
    { fetcher: delayedFetch },
  );
  // Simulate undo happening before the response lands.
  const staleFenBeforeUndo = staleChess.fen();
  staleChess.undo();
  const afterUndoFen = staleChess.fen();
  resolveNetwork(jsonResponse({ move: { uci: 'e7e5' }, meta: { latencyMs: 100 } }));
  const delayedPayload = await delayedPromise;
  const staleApply = applyBotUciMove(staleChess, staleFenBeforeUndo, delayedPayload.move.uci);
  check(!staleApply.ok && staleApply.reason === 'stale', 'in-flight result after undo is discarded');
  equal(staleChess.fen(), afterUndoFen, 'stale result does not change board after undo');
}

console.log(`\ninference bots tests passed (${checks} checks)`);
