/**
 * Push-to-talk voice move foundation tests (issue #4).
 * Run with: npm run test:voice-ptt
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolveVoiceTranscript, resampleLinear } from '../src/chess/voice';
import type { MoveOption } from '../src/chess/blind';
import { VoiceConfirmDialog, VoiceFeedback, VoiceMoveButton } from '../src/voice/VoiceMoveButton';
import { VoiceMoveSession, type VoiceMoveSnapshot } from '../src/voice/session';
import { encodeVoiceClip, encodeWavPcm16, trimSilence } from '../src/voice/wav';
import {
  VoiceTranscribeError,
  transcribeVoiceWav,
  type VoiceTranscribeResult,
} from '../src/voice/transcribe';
import { microphoneErrorMessage, type RecordedAudio, type VoiceRecorder } from '../src/voice/recorder';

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
const CASTLE_FEN = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
const PROMO_FEN = '4k3/P7/8/8/8/8/8/4K3 w - - 0 1';

function speech(seconds: number, amplitude = 0.25, sampleRate = 16000): Float32Array {
  const samples = new Float32Array(Math.max(1, Math.round(seconds * sampleRate)));
  for (let i = 0; i < samples.length; i++) samples[i] = amplitude * Math.sin((i / sampleRate) * 2 * Math.PI * 220);
  return samples;
}

type FakeRecorder = VoiceRecorder & {
  starts: number;
  stops: number;
  cancels: number;
};

function makeRecorder(
  audio: RecordedAudio = { samples: speech(0.6), sampleRate: 16000 },
  options: { startError?: Error } = {},
): FakeRecorder {
  let starts = 0;
  let stops = 0;
  let cancels = 0;
  const recorder: FakeRecorder = {
    get starts() {
      return starts;
    },
    get stops() {
      return stops;
    },
    get cancels() {
      return cancels;
    },
    async start() {
      starts += 1;
      if (options.startError) throw options.startError;
    },
    async stop() {
      stops += 1;
      return audio;
    },
    cancel() {
      cancels += 1;
    },
  };
  return recorder;
}

function makeSession(options: {
  snapshot?: () => VoiceMoveSnapshot | null;
  transcribe?: (wav: Uint8Array, opts: { signal: AbortSignal }) => Promise<VoiceTranscribeResult>;
  apply?: (move: MoveOption) => boolean | Promise<boolean>;
  recorder?: VoiceRecorder;
}) {
  let snap: VoiceMoveSnapshot | null = {
    fen: START_FEN,
    turn: 'w',
    ply: 0,
    gameId: 'game-1',
    surface: 'test',
  };
  const applied: MoveOption[] = [];
  const session = new VoiceMoveSession({
    getSnapshot: options.snapshot ?? (() => snap),
    applyMove: (move) => {
      applied.push(move);
      return options.apply ? options.apply(move) : true;
    },
    transcribe:
      options.transcribe ??
      (async () => ({
        text: 'e4',
        meta: { requestId: 'req', model: 'chess-asr-v1', latencyMs: 100, queueWaitMs: 0, load: 'ok' },
      })),
    createRecorder: () => options.recorder ?? makeRecorder(),
  });
  return {
    session,
    applied,
    getSnapshot: () => snap,
    setSnapshot: (next: VoiceMoveSnapshot | null) => {
      snap = next;
    },
  };
}

// ---------------------------------------------------------------- pure helpers

console.log('WAV helpers');
{
  const wav = encodeWavPcm16(new Float32Array([0, 0.5, -0.5, 1, -1]), 16000);
  equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF', 'WAV magic RIFF');
  equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE', 'WAV magic WAVE');
  equal(String.fromCharCode(...wav.slice(12, 16)), 'fmt ', 'WAV fmt chunk');
  equal(String.fromCharCode(...wav.slice(36, 40)), 'data', 'WAV data chunk');
  const view = new DataView(wav.buffer);
  equal(view.getUint32(24, true), 16000, 'sample rate written');
  equal(view.getUint16(22, true), 1, 'mono written');
  equal(view.getUint16(34, true), 16, '16-bit written');
  equal(view.getUint32(40, true), 10, 'data byte length written');
  equal(view.getInt16(44, true), 0, 'zero sample');
  equal(view.getInt16(46, true), 16384, 'positive sample scaled');
  equal(view.getInt16(48, true), -16384, 'negative sample scaled');
  equal(view.getInt16(50, true), 32767, 'clamped positive sample');
  equal(view.getInt16(52, true), -32768, 'clamped negative sample');

  const trimmed = trimSilence(new Float32Array([0, 0, 0.2, 0.3, 0]), 16000, { padMs: 0 });
  equal(trimmed.length, 2, 'trimSilence removes leading/trailing silence');
  check(Math.abs((trimmed[0] ?? 0) - 0.2) < 1e-6, 'trimSilence keeps speech samples');
  equal(trimSilence(new Float32Array(2000), 16000).length, 0, 'all-silence clip trims to empty');

  const clip = encodeVoiceClip(new Float32Array(1600).fill(0.2));
  equal(clip.speechDurationMs, 100, 'encodeVoiceClip reports speech duration');
  equal(clip.wav.byteLength, 44 + 1600 * 2, 'encodeVoiceClip writes PCM payload');
  const resampled = resampleLinear(new Float32Array(4800).fill(0.4), 48000, 16000);
  equal(resampled.length, 1600, '48 kHz samples resample to 16 kHz');
}

console.log('transcript -> legal candidates');
{
  const e4 = resolveVoiceTranscript(START_FEN, '  e4" ', 5);
  check(e4.hasMatches, 'compact e4 resolves');
  equal(e4.options[0]?.san, 'e4', 'e4 SAN selected');
  equal(e4.options[0]?.uci, 'e2e4', 'e4 UCI selected');
  equal(e4.requiresConfirmation, true, 'resolution always requires confirmation');

  const nf3 = resolveVoiceTranscript(START_FEN, 'NF3', 5);
  equal(nf3.options[0]?.san, 'Nf3', 'case-insensitive nf3 resolves');
  equal(nf3.options[0]?.uci, 'g1f3', 'nf3 UCI selected');

  const castle = resolveVoiceTranscript(CASTLE_FEN, 'oo', 5);
  equal(castle.options[0]?.uci, 'e1g1', 'oo resolves to kingside castling');
  const longCastle = resolveVoiceTranscript(CASTLE_FEN, 'ooo', 5);
  equal(longCastle.options[0]?.uci, 'e1c1', 'ooo resolves to queenside castling');

  const promo = resolveVoiceTranscript(PROMO_FEN, 'a8q', 5);
  check(promo.hasMatches, 'promotion transcript resolves');
  equal(promo.options[0]?.uci, 'a7a8q', 'promotion UCI includes queen suffix');

  const noMatch = resolveVoiceTranscript(START_FEN, 'zz9', 5);
  equal(noMatch.hasMatches, false, 'illegal transcript yields no candidates');
  equal(noMatch.top, null, 'no top candidate for illegal transcript');
}

console.log('transcription client');
{
  const wav = encodeVoiceClip(speech(0.5)).wav;
  let capturedUrl = '';
  let capturedContentType: string | null = null;
  let capturedBodyLength = 0;
  const result = await transcribeVoiceWav(wav, {
    fetcher: (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedContentType = new Headers(init?.headers).get('Content-Type');
      capturedBodyLength = init?.body instanceof Uint8Array ? init.body.byteLength : -1;
      return new Response(
        JSON.stringify({ text: 'e4', meta: { requestId: 'r1', latencyMs: 50, queueWaitMs: 0, load: 'ok' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch,
  });
  equal(capturedUrl, '/api/voice/transcribe', 'client posts to same-origin BFF');
  equal(capturedContentType, 'audio/wav', 'client sends audio/wav');
  equal(capturedBodyLength, wav.byteLength, 'client sends encoded WAV bytes');
  equal(result.text, 'e4', 'client returns transcript');
  equal(result.meta.requestId, 'r1', 'client returns metadata');

  let error: unknown;
  try {
    await transcribeVoiceWav(wav, {
      fetcher: (async () =>
        new Response(
          JSON.stringify({ error: { code: 'overloaded', message: 'busy', retryAfterMs: 2000 } }),
          { status: 503, headers: { 'Retry-After': '2' } },
        )) as typeof fetch,
    });
  } catch (caught) {
    error = caught;
  }
  check(error instanceof VoiceTranscribeError, '503 produces typed error');
  if (error instanceof VoiceTranscribeError) {
    equal(error.code, 'overloaded', '503 error code');
    equal(error.fallback, true, 'overload marks fallback eligible');
    equal(error.retryAfterMs, 2000, 'retryAfterMs preserved');
  }

  let timeoutError: unknown;
  try {
    await transcribeVoiceWav(wav, {
      timeoutMs: 10,
      fetcher: ((_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        })) as typeof fetch,
    });
  } catch (caught) {
    timeoutError = caught;
  }
  check(timeoutError instanceof VoiceTranscribeError, 'timeout produces typed error');
  if (timeoutError instanceof VoiceTranscribeError) {
    equal(timeoutError.code, 'timeout', 'timeout code');
    equal(timeoutError.fallback, true, 'timeout marks fallback eligible');
  }

  let unavailableError: unknown;
  try {
    await transcribeVoiceWav(wav, {
      fetcher: (async () =>
        new Response(JSON.stringify({ error: { code: 'server_unavailable', message: 'off' } }), {
          status: 503,
        })) as typeof fetch,
    });
  } catch (caught) {
    unavailableError = caught;
  }
  check(unavailableError instanceof VoiceTranscribeError, 'server_unavailable produces typed error');
  if (unavailableError instanceof VoiceTranscribeError) {
    equal(unavailableError.code, 'server_unavailable', 'server_unavailable code');
    equal(unavailableError.fallback, false, 'server_unavailable does not open fallback prompt');
  }
}

console.log('capture error messages');
{
  const denied = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
  check(microphoneErrorMessage(denied).includes('permission'), 'permission error message is actionable');
  const insecure = Object.assign(new Error('insecure'), { name: 'SecurityError' });
  check(microphoneErrorMessage(insecure).includes('denied'), 'security error mapped');
  const busy = Object.assign(new Error('busy'), { name: 'NotReadableError' });
  check(microphoneErrorMessage(busy).includes('busy'), 'busy device message is actionable');
  check(microphoneErrorMessage(new Error('other')).includes('microphone'), 'fallback microphone message');
}

console.log('state machine: capture -> transcribe -> confirm');
{
  const recorder = makeRecorder();
  const { session, applied } = makeSession({ recorder });
  equal(session.getState().status, 'idle', 'session starts idle');
  await session.pressStart();
  equal(session.getState().status, 'recording', 'press starts recording after permission');
  equal(recorder.starts, 1, 'recorder started once');
  await session.stop();
  equal(session.getState().status, 'confirming', 'release transcribes and opens confirmation');
  equal(session.getState().candidates[0]?.uci, 'e2e4', 'candidate resolved from transcript');
  equal(applied.length, 0, 'transcript alone never applies a move');
  equal(await session.confirmSelected(), true, 'explicit confirm applies selected move');
  equal(applied.length, 1, 'apply callback called once');
  equal(applied[0]?.uci, 'e2e4', 'applied move matches confirmed candidate');
  equal(session.getState().status, 'idle', 'session returns to idle after apply');
}

console.log('state machine: alternate candidate selection');
{
  const recorder = makeRecorder();
  const { session, applied } = makeSession({
    recorder,
    transcribe: async () => ({ text: 'n', meta: {} }),
  });
  await session.pressStart();
  await session.stop();
  equal(session.getState().status, 'confirming', 'ambiguous transcript still confirms');
  check(session.getState().candidates.length > 1, 'multiple candidates offered');
  const second = session.getState().candidates[1];
  session.selectCandidate(1);
  equal(session.getState().selectedIndex, 1, 'candidate selection updates');
  equal(applied.length, 0, 'selecting candidate does not apply');
  await session.confirmSelected();
  equal(applied[0]?.uci, second?.uci, 'confirmed alternate candidate is applied');
}

console.log('state machine: too-short, silence and no-match');
{
  const tooShort = makeRecorder({ samples: speech(0.1), sampleRate: 16000 });
  let transcribeCalls = 0;
  const { session: shortSession, applied } = makeSession({
    recorder: tooShort,
    transcribe: async () => {
      transcribeCalls += 1;
      return { text: 'e4', meta: {} };
    },
  });
  await shortSession.pressStart();
  await shortSession.stop();
  equal(shortSession.getState().errorCode, 'too_short', 'short tap reports too_short');
  equal(transcribeCalls, 0, 'short tap never transcribes');
  equal(applied.length, 0, 'short tap never applies');

  const silent = makeRecorder({ samples: new Float32Array(32000), sampleRate: 16000 });
  const { session: silentSession } = makeSession({ recorder: silent });
  await silentSession.pressStart();
  await silentSession.stop();
  equal(silentSession.getState().errorCode, 'silence', 'silent clip reports silence');

  const { session: noMatchSession, applied: noMatchApplied } = makeSession({
    recorder: makeRecorder(),
    transcribe: async () => ({ text: 'zz9', meta: {} }),
  });
  await noMatchSession.pressStart();
  await noMatchSession.stop();
  equal(noMatchSession.getState().status, 'error', 'no-match is an error state');
  equal(noMatchSession.getState().errorCode, 'no_match', 'no-match error code');
  equal(noMatchSession.getState().heard, 'zz9', 'heard transcript preserved for UI');
  equal(noMatchSession.getState().candidates.length, 0, 'no candidates for no-match');
  equal(noMatchApplied.length, 0, 'no-match never applies');
  equal(await noMatchSession.confirmSelected(), false, 'confirm is rejected in error state');
}

console.log('state machine: permissions and release-before-start');
{
  const deniedRecorder = makeRecorder(undefined, {
    startError: Object.assign(new Error('denied'), { name: 'NotAllowedError' }),
  });
  const { session } = makeSession({ recorder: deniedRecorder });
  await session.pressStart();
  equal(session.getState().status, 'error', 'permission denial enters error state');
  equal(session.getState().errorCode, 'microphone', 'denial mapped to microphone error');

  let resolveStart!: () => void;
  let cancelled = 0;
  const slowRecorder: VoiceRecorder = {
    start: () =>
      new Promise<void>((resolve) => {
        resolveStart = resolve;
      }),
    stop: async () => ({ samples: speech(0.5), sampleRate: 16000 }),
    cancel: () => {
      cancelled += 1;
    },
  };
  const { session: releaseSession } = makeSession({ recorder: slowRecorder });
  const startPromise = releaseSession.pressStart();
  await releaseSession.stop();
  resolveStart();
  await startPromise;
  equal(releaseSession.getState().status, 'idle', 'release during permission request cancels cleanly');
  equal(cancelled, 1, 'late microphone stream is released');
}

console.log('state machine: stale position guards');
{
  const { session, setSnapshot, applied } = makeSession({});
  await session.pressStart();
  setSnapshot({ fen: CASTLE_FEN, turn: 'w', ply: 1, gameId: 'game-1', surface: 'test' });
  session.invalidate('Position changed — move not applied.');
  equal(session.getState().status, 'error', 'invalidate moves to error');
  equal(session.getState().errorCode, 'position_changed', 'position_changed code');
  equal(session.getState().error, 'Position changed — move not applied.', 'position changed message');
  equal(applied.length, 0, 'invalidated session never applies');

  let resolveTranscribe!: (result: VoiceTranscribeResult) => void;
  const { session: staleSession, setSnapshot: setStale, applied: staleApplied } = makeSession({
    recorder: makeRecorder(),
    transcribe: () =>
      new Promise<VoiceTranscribeResult>((resolve) => {
        resolveTranscribe = resolve;
      }),
  });
  await staleSession.pressStart();
  const stopPromise = staleSession.stop();
  for (let i = 0; i < 10 && typeof resolveTranscribe !== 'function'; i++) await Promise.resolve();
  check(typeof resolveTranscribe === 'function', 'stale transcribe request started');
  setStale({ fen: CASTLE_FEN, turn: 'w', ply: 1, gameId: 'game-1', surface: 'test' });
  resolveTranscribe({ text: 'e4', meta: {} });
  await stopPromise;
  equal(staleSession.getState().errorCode, 'position_changed', 'stale transcribe result discarded');
  equal(staleApplied.length, 0, 'stale transcribe result never applies');

  const { session: confirmSession, setSnapshot: setConfirmSnap, applied: confirmApplied } = makeSession({});
  await confirmSession.pressStart();
  await confirmSession.stop();
  equal(confirmSession.getState().status, 'confirming', 'reached confirmation');
  setConfirmSnap({ fen: CASTLE_FEN, turn: 'w', ply: 1, gameId: 'game-1', surface: 'test' });
  equal(await confirmSession.confirmSelected(), false, 'stale confirm rejected');
  equal(confirmSession.getState().errorCode, 'position_changed', 'stale confirm surfaces position change');
  equal(confirmApplied.length, 0, 'stale confirm never applies');
}

console.log('state machine: fallback prompt, retry and cancel');
{
  let attempts = 0;
  const { session, applied } = makeSession({
    recorder: makeRecorder(),
    transcribe: async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new VoiceTranscribeError('Server voice is busy.', 'overloaded', {
          status: 503,
          retryAfterMs: 1500,
          fallback: true,
        });
      }
      return { text: 'e4', meta: {} };
    },
  });
  await session.pressStart();
  await session.stop();
  equal(session.getState().status, 'fallback-prompt', 'overload opens fallback-prompt state');
  equal(session.getState().errorCode, 'overloaded', 'fallback prompt keeps error code');
  equal(session.getState().retryAfterMs, 1500, 'fallback prompt exposes retryAfterMs');
  equal(applied.length, 0, 'fallback prompt never applies');
  await session.retry();
  equal(attempts, 2, 'retry re-sends the same clip to the server');
  equal(session.getState().status, 'confirming', 'successful retry opens confirmation');
  equal(applied.length, 0, 'successful retry still requires confirmation');
}

console.log('state machine: in-flight cancel aborts and ignores late results');
{
  let capturedSignal: AbortSignal | null = null;
  let resolveTranscribe!: (result: VoiceTranscribeResult) => void;
  const { session, applied } = makeSession({
    recorder: makeRecorder(),
    transcribe: (_wav, { signal }) => {
      capturedSignal = signal;
      return new Promise<VoiceTranscribeResult>((resolve) => {
        resolveTranscribe = resolve;
      });
    },
  });
  await session.pressStart();
  const stopPromise = session.stop();
  for (let i = 0; i < 5 && !capturedSignal; i++) await Promise.resolve();
  check(capturedSignal !== null, 'transcription request started');
  session.cancel();
  check((capturedSignal as AbortSignal | null)?.aborted === true, 'cancel aborts in-flight request');
  resolveTranscribe({ text: 'e4', meta: {} });
  await stopPromise;
  equal(session.getState().status, 'idle', 'cancel returns to idle');
  equal(applied.length, 0, 'late result after cancel is ignored');
}

console.log('state machine: apply failure stays safe');
{
  const { session } = makeSession({
    recorder: makeRecorder(),
    apply: () => false,
  });
  await session.pressStart();
  await session.stop();
  equal(await session.confirmSelected(), false, 'failed apply returns false');
  equal(session.getState().status, 'error', 'failed apply enters error');
  equal(session.getState().errorCode, 'apply_failed', 'failed apply error code');
}

console.log('confirmation dialog / feedback / PTT markup');
{
  const candidates: MoveOption[] = [
    { san: 'e4', uci: 'e2e4', from: 'e2', to: 'e4' },
    { san: 'd4', uci: 'd2d4', from: 'd2', to: 'd4' },
  ];
  const dialog = renderToStaticMarkup(
    <VoiceConfirmDialog
      side="w"
      heard="e4"
      candidates={candidates}
      selectedIndex={0}
      onSelect={() => undefined}
      onConfirm={() => undefined}
      onRetry={() => undefined}
      onCancel={() => undefined}
    />,
  );
  check(dialog.includes('role="dialog"'), 'confirmation uses dialog role');
  check(dialog.includes('aria-modal="true"'), 'confirmation is modal');
  check(dialog.includes('White to move'), 'confirmation names side to move');
  check(dialog.includes('Heard “e4”'), 'confirmation shows heard transcript');
  check(dialog.includes('Confirm e4'), 'confirmation has explicit confirm button');
  check(dialog.includes('Try again') && dialog.includes('Cancel'), 'confirmation has retry/cancel');
  check(dialog.includes('aria-pressed="true"'), 'selected candidate exposes aria-pressed');
  check(dialog.includes('No move is played or sent until you confirm.'), 'confirmation states no auto-apply');

  const feedback = renderToStaticMarkup(
    <VoiceFeedback
      status="error"
      error="No legal move matches “zz9”."
      heard="zz9"
      errorCode="no_match"
      hasAudioRetry={false}
      onRetry={() => undefined}
      onCancel={() => undefined}
      onTypeMove={() => undefined}
    />,
  );
  check(feedback.includes('Heard: “zz9”'), 'no-match feedback shows heard text');
  check(feedback.includes('Retry') && feedback.includes('Cancel'), 'no-match offers retry/cancel');
  check(feedback.includes('Type move'), 'no-match offers type-move path when available');

  const idle = renderToStaticMarkup(
    <VoiceMoveButton
      fen={START_FEN}
      turn="w"
      ply={0}
      active
      onConfirmMove={() => true}
    />,
  );
  check(idle.includes('aria-label="Dictate move"'), 'PTT button has accessible label');
  check(idle.includes('role="status"') && idle.includes('aria-live="polite"'), 'PTT exposes live status');
  check(idle.includes('Hold to talk, release to transcribe, then confirm the move.'), 'PTT explains gesture');

  const inactive = renderToStaticMarkup(
    <VoiceMoveButton
      fen={START_FEN}
      turn="w"
      ply={0}
      active={false}
      inactiveHint="Waiting for opponent"
      onConfirmMove={() => true}
    />,
  );
  check(inactive.includes('disabled'), 'PTT disabled when inactive');
  check(inactive.includes('Waiting for opponent'), 'inactive hint rendered');
}

console.log(`\nvoice PTT tests passed (${checks} checks)`);
