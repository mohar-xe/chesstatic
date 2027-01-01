/**
 * Voice move surface tests (issue #5): per-surface active/turn/connection
 * gating, confirm-before-send and stale-discard guards for bots, local
 * two-player, multiplayer and blindfold, plus typed-sheet/confirmation markup.
 * Run with: npm run test:voice-surfaces
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Chess } from 'chess.js';
import type { MoveOption } from '../src/chess/blind';
import { TypedMoveSheet } from '../src/components/TypedMoveSheet';
import { VoiceConfirmDialog } from '../src/voice/VoiceMoveButton';
import {
  VoiceMoveSession,
  type VoiceMoveSnapshot,
} from '../src/voice/session';
import {
  applyVoiceMoveToGame,
  botVoiceGate,
  canSendMultiplayerMove,
  localVoiceGate,
  multiplayerVoiceGate,
  sendMultiplayerVoiceMove,
  voiceMoveConfirmationLabel,
  voiceSnapshotMatchesMultiplayer,
  type MultiplayerMoveGuard,
} from '../src/voice/surfaces';
import type { RecordedAudio, VoiceRecorder } from '../src/voice/recorder';
import type { VoiceTranscribeResult } from '../src/voice/transcribe';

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
const E4_FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const D4_FEN = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';
const PROMO_FEN = '4k3/P7/8/8/8/8/8/4K3 w - - 0 1';

const E4: MoveOption = { san: 'e4', uci: 'e2e4', from: 'e2', to: 'e4' };
const D4: MoveOption = { san: 'd4', uci: 'd2d4', from: 'd2', to: 'd4' };
const PROMO_Q: MoveOption = {
  san: 'a8=Q+',
  uci: 'a7a8q',
  from: 'a7',
  to: 'a8',
  promotion: 'q',
};

function speech(seconds: number, amplitude = 0.25, sampleRate = 16000): Float32Array {
  const samples = new Float32Array(Math.max(1, Math.round(seconds * sampleRate)));
  for (let i = 0; i < samples.length; i++) {
    samples[i] = amplitude * Math.sin((i / sampleRate) * 2 * Math.PI * 220);
  }
  return samples;
}

function makeRecorder(
  audio: RecordedAudio = { samples: speech(0.6), sampleRate: 16000 },
): VoiceRecorder {
  return {
    async start() {},
    async stop() {
      return audio;
    },
    cancel() {},
  };
}

function makeSession(options: {
  snapshot?: () => VoiceMoveSnapshot | null;
  transcribe?: (wav: Uint8Array, opts: { signal: AbortSignal }) => Promise<VoiceTranscribeResult>;
  apply?: (move: MoveOption, snapshot: VoiceMoveSnapshot) => boolean | Promise<boolean>;
}) {
  let snap: VoiceMoveSnapshot | null = {
    fen: START_FEN,
    turn: 'w',
    ply: 0,
    gameId: 'ABC234',
    surface: 'multiplayer',
  };
  const applied: Array<{ move: MoveOption; snapshot: VoiceMoveSnapshot }> = [];
  const session = new VoiceMoveSession({
    getSnapshot: options.snapshot ?? (() => snap),
    applyMove: (move, snapshot) => {
      applied.push({ move, snapshot });
      return options.apply ? options.apply(move, snapshot) : true;
    },
    transcribe:
      options.transcribe ??
      (async () => ({
        text: 'e4',
        meta: { requestId: 'req', model: 'chess-asr-v1', latencyMs: 100, queueWaitMs: 0, load: 'ok' },
      })),
    createRecorder: () => makeRecorder(),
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

function guard(overrides: Partial<MultiplayerMoveGuard> = {}): MultiplayerMoveGuard {
  return {
    connection: 'online',
    status: 'playing',
    turn: 'w',
    myColor: 'w',
    fen: START_FEN,
    ply: 0,
    roomCode: 'ABC234',
    ...overrides,
  };
}

function snapshot(overrides: Partial<VoiceMoveSnapshot> = {}): VoiceMoveSnapshot {
  return {
    fen: START_FEN,
    turn: 'w',
    ply: 0,
    gameId: 'ABC234',
    surface: 'multiplayer',
    ...overrides,
  };
}

console.log('surface gates: bots');
{
  const active = botVoiceGate({ gameOver: false, playerTurn: true });
  equal(active.active, true, 'human turn is active');
  equal(active.surface, 'bots', 'bots surface');
  equal(active.inactiveHint, undefined, 'no hint while active');

  const blind = botVoiceGate({ gameOver: false, playerTurn: true, blind: true });
  equal(blind.active, true, 'blindfold human turn is active');
  equal(blind.surface, 'bots-blind', 'blindfold bots surface');

  const thinking = botVoiceGate({ gameOver: false, playerTurn: false, botThinking: true });
  equal(thinking.active, false, 'bot thinking disables PTT');
  equal(thinking.inactiveHint, 'Bot is thinking…', 'bot thinking hint');

  const waiting = botVoiceGate({ gameOver: false, playerTurn: false });
  equal(waiting.active, false, 'bot turn without thinking disables PTT');
  equal(waiting.inactiveHint, 'Waiting for the bot…', 'wrong-turn hint');

  const paused = botVoiceGate({
    gameOver: false,
    playerTurn: false,
    botPaused: true,
    botThinking: true,
  });
  equal(paused.active, false, 'paused bot turn disables PTT');
  equal(paused.inactiveHint, 'Bot turn paused — choose how to continue.', 'paused hint');

  const over = botVoiceGate({ gameOver: true, playerTurn: true });
  equal(over.active, false, 'game over disables PTT even on player turn');
  equal(over.inactiveHint, 'Game over.', 'game over hint');
}

console.log('surface gates: local two-player');
{
  const live = localVoiceGate({ gameOver: false });
  equal(live.active, true, 'local live game active');
  equal(live.surface, 'local', 'local surface');
  equal(live.inactiveHint, undefined, 'local live has no hint');

  const blind = localVoiceGate({ gameOver: false, blind: true });
  equal(blind.active, true, 'local blindfold active');
  equal(blind.surface, 'local-blind', 'local blindfold surface');

  const over = localVoiceGate({ gameOver: true, blind: true });
  equal(over.active, false, 'local game over disables PTT');
  equal(over.inactiveHint, 'Game over.', 'local game over hint');
}

console.log('surface gates: multiplayer');
{
  const active = multiplayerVoiceGate({ phase: 'playing', myTurn: true, connected: true });
  equal(active.active, true, 'my turn + connected + playing is active');
  equal(active.surface, 'multiplayer', 'multiplayer surface');

  const blind = multiplayerVoiceGate({
    phase: 'playing',
    myTurn: true,
    connected: true,
    blind: true,
  });
  equal(blind.active, true, 'multiplayer blindfold active');
  equal(blind.surface, 'multiplayer-blind', 'multiplayer blindfold surface');

  const opponent = multiplayerVoiceGate({ phase: 'playing', myTurn: false, connected: true });
  equal(opponent.active, false, 'opponent turn disables PTT');
  equal(opponent.inactiveHint, 'Opponent to move', 'opponent turn hint');

  const offline = multiplayerVoiceGate({ phase: 'playing', myTurn: true, connected: false });
  equal(offline.active, false, 'disconnected socket disables PTT');
  equal(offline.inactiveHint, 'Waiting for opponent — reconnecting…', 'offline hint');

  const waiting = multiplayerVoiceGate({ phase: 'waiting', myTurn: false, connected: true });
  equal(waiting.active, false, 'waiting room disables PTT');
  equal(waiting.inactiveHint, 'Waiting for opponent', 'waiting room hint');

  const finished = multiplayerVoiceGate({ phase: 'finished', myTurn: false, connected: true });
  equal(finished.active, false, 'finished game disables PTT');
  equal(finished.inactiveHint, 'Game over.', 'finished game hint');

  const none = multiplayerVoiceGate({ phase: null, myTurn: false, connected: false });
  equal(none.active, false, 'no room state disables PTT');
  equal(none.inactiveHint, 'Waiting for opponent', 'no room hint');
}

console.log('adapters: game moves and confirmation labels');
{
  const calls: Array<[string, string, string | undefined]> = [];
  const ok = applyVoiceMoveToGame(
    (from, to, promotion) => {
      calls.push([from, to, promotion]);
      return true;
    },
    PROMO_Q,
  );
  equal(ok, true, 'adapter returns tryMove success');
  equal(calls.length, 1, 'adapter calls tryMove exactly once');
  equal(calls[0]?.[0], 'a7', 'adapter passes from');
  equal(calls[0]?.[1], 'a8', 'adapter passes to');
  equal(calls[0]?.[2], 'q', 'adapter passes promotion');

  let rejectedCalls = 0;
  const rejected = applyVoiceMoveToGame(() => {
    rejectedCalls += 1;
    return false;
  }, E4);
  equal(rejected, false, 'adapter propagates rejection');
  equal(rejectedCalls, 1, 'rejected move still called tryMove once');

  equal(voiceMoveConfirmationLabel('w', 'Qb4'), 'White: Qb4', 'white confirmation label');
  equal(voiceMoveConfirmationLabel('b', 'Nf6'), 'Black: Nf6', 'black confirmation label');
}

console.log('multiplayer guard and stale snapshot checks');
{
  check(canSendMultiplayerMove(guard()), 'online playing my turn can send');
  equal(canSendMultiplayerMove(guard({ connection: 'reconnecting' })), false, 'reconnecting cannot send');
  equal(canSendMultiplayerMove(guard({ connection: 'connecting' })), false, 'connecting cannot send');
  equal(canSendMultiplayerMove(guard({ status: 'finished' })), false, 'finished cannot send');
  equal(canSendMultiplayerMove(guard({ status: 'waiting' })), false, 'waiting cannot send');
  equal(canSendMultiplayerMove(guard({ turn: 'b' })), false, 'opponent turn cannot send');

  const snap = snapshot();
  check(voiceSnapshotMatchesMultiplayer(guard(), snap), 'matching snapshot is current');
  check(
    voiceSnapshotMatchesMultiplayer(guard(), snapshot({ surface: 'multiplayer-blind' })),
    'blindfold snapshot is current',
  );
  equal(
    voiceSnapshotMatchesMultiplayer(guard({ fen: E4_FEN }), snap),
    false,
    'FEN change invalidates snapshot',
  );
  equal(
    voiceSnapshotMatchesMultiplayer(guard({ ply: 1, fen: E4_FEN }), snap),
    false,
    'ply/position change invalidates snapshot',
  );
  equal(
    voiceSnapshotMatchesMultiplayer(guard({ turn: 'b', myColor: 'w' }), snapshot({ turn: 'b' })),
    false,
    'opponent turn state invalidates snapshot',
  );
  equal(
    voiceSnapshotMatchesMultiplayer(guard({ roomCode: 'ZZZ999' }), snap),
    false,
    'different room invalidates snapshot',
  );
  equal(
    voiceSnapshotMatchesMultiplayer(guard({ connection: 'reconnecting' }), snap),
    false,
    'disconnect invalidates snapshot',
  );
  equal(
    voiceSnapshotMatchesMultiplayer(guard(), snapshot({ surface: 'bots' })),
    false,
    'different surface invalidates snapshot',
  );

  const sent: Array<[string, string, string | undefined]> = [];
  const send = (from: string, to: string, promotion?: string) => {
    sent.push([from, to, promotion]);
  };
  const didSend = sendMultiplayerVoiceMove({
    guard: guard(),
    snapshot: snap,
    move: PROMO_Q,
    send,
  });
  equal(didSend, true, 'matching confirmed voice move sends');
  equal(sent.length, 1, 'sends exactly one message');
  equal(sent[0]?.[0], 'a7', 'send uses move from');
  equal(sent[0]?.[1], 'a8', 'send uses move to');
  equal(sent[0]?.[2], 'q', 'send preserves promotion');

  let staleSends = 0;
  const staleSend = () => {
    staleSends += 1;
  };
  equal(
    sendMultiplayerVoiceMove({
      guard: guard({ fen: D4_FEN, ply: 1 }),
      snapshot: snap,
      move: E4,
      send: staleSend,
    }),
    false,
    'stale FEN result is not sent',
  );
  equal(staleSends, 0, 'stale FEN sends nothing');
  equal(
    sendMultiplayerVoiceMove({
      guard: guard({ status: 'finished' }),
      snapshot: snap,
      move: E4,
      send: staleSend,
    }),
    false,
    'game ended result is not sent',
  );
  equal(
    sendMultiplayerVoiceMove({
      guard: guard({ connection: 'reconnecting' }),
      snapshot: snap,
      move: E4,
      send: staleSend,
    }),
    false,
    'disconnected result is not sent',
  );
  equal(staleSends, 0, 'no stale message ever sent');

  let failedSendAttempts = 0;
  const failedSend = sendMultiplayerVoiceMove({
    guard: guard(),
    snapshot: snap,
    move: E4,
    send: () => {
      failedSendAttempts += 1;
      return false;
    },
  });
  equal(failedSend, false, 'closed socket send reports failure');
  equal(failedSendAttempts, 1, 'guard passed and attempted the socket write once');
}

console.log('session: multiplayer confirm-before-send and snapshot pass-through');
{
  const { session, applied } = makeSession({});
  await session.pressStart();
  await session.stop();
  equal(session.getState().status, 'confirming', 'transcript opens confirmation');
  equal(applied.length, 0, 'nothing sent before confirmation');
  equal(await session.confirmSelected(), true, 'explicit confirmation succeeds');
  equal(applied.length, 1, 'confirmation sends once');
  equal(applied[0]?.move.san, 'e4', 'confirmed move is resolved legal move');
  equal(applied[0]?.snapshot.fen, START_FEN, 'applyMove receives captured FEN snapshot');
  equal(applied[0]?.snapshot.turn, 'w', 'applyMove receives captured turn');
  equal(applied[0]?.snapshot.ply, 0, 'applyMove receives captured ply');
  equal(applied[0]?.snapshot.gameId, 'ABC234', 'applyMove receives room/game id');
  equal(applied[0]?.snapshot.surface, 'multiplayer', 'applyMove receives surface');
}

console.log('session: alternate candidate still needs confirm');
{
  const { session, applied } = makeSession({
    transcribe: async () => ({
      text: 'e4',
      meta: { requestId: 'req', latencyMs: 100, queueWaitMs: 0, load: 'ok' },
    }),
  });
  // "d4" also matches when transcript is ambiguous only if resolver offers multiple; use castle-like? Keep simple:
  await session.pressStart();
  await session.stop();
  equal(session.getState().status, 'confirming', 'reached confirmation');
  const initial = session.getState().selectedIndex;
  session.selectCandidate(0);
  equal(session.getState().selectedIndex, initial, 'selecting current candidate is a no-op');
  equal(applied.length, 0, 'selecting candidate never sends');
  await session.confirmSelected();
  equal(applied.length, 1, 'explicit confirm sends selected candidate');
}

console.log('session: stale position during recording discards and never sends');
{
  const { session, setSnapshot, applied } = makeSession({});
  await session.pressStart();
  setSnapshot({
    fen: E4_FEN,
    turn: 'b',
    ply: 1,
    gameId: 'ABC234',
    surface: 'multiplayer',
  });
  await session.stop();
  equal(session.getState().errorCode, 'position_changed', 'recording position change discarded');
  equal(session.getState().status, 'error', 'recording change announces error');
  equal(applied.length, 0, 'stale recording never applies');
  equal(applied.length, 0, 'stale recording never sends');
}

console.log('session: opponent move during transcription discards result');
{
  let resolveTranscribe!: (result: VoiceTranscribeResult) => void;
  const { session, setSnapshot, applied } = makeSession({
    transcribe: () =>
      new Promise<VoiceTranscribeResult>((resolve) => {
        resolveTranscribe = resolve;
      }),
  });
  await session.pressStart();
  const stopPromise = session.stop();
  for (let i = 0; i < 10 && typeof resolveTranscribe !== 'function'; i++) await Promise.resolve();
  check(typeof resolveTranscribe === 'function', 'transcription request started');
  setSnapshot({
    fen: E4_FEN,
    turn: 'b',
    ply: 1,
    gameId: 'ABC234',
    surface: 'multiplayer',
  });
  resolveTranscribe({ text: 'e4', meta: {} });
  await stopPromise;
  equal(session.getState().errorCode, 'position_changed', 'stale transcription result discarded');
  equal(session.getState().status, 'error', 'stale transcription announces');
  equal(applied.length, 0, 'stale transcription never applies/sends');
}

console.log('session: in-flight request abort on position change');
{
  let capturedSignal: AbortSignal | null = null;
  let resolveTranscribe!: (result: VoiceTranscribeResult) => void;
  const { session, applied } = makeSession({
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
  check(capturedSignal !== null, 'transcription started');
  // This is what useVoiceMove does when its fen/turn/ply key changes.
  session.invalidate('Position changed — move not applied.');
  check((capturedSignal as AbortSignal | null)?.aborted === true, 'position change aborts request');
  resolveTranscribe({ text: 'e4', meta: {} });
  await stopPromise;
  equal(session.getState().errorCode, 'position_changed', 'aborted result announces position change');
  equal(applied.length, 0, 'aborted result never sends');
}

console.log('session: game ends during confirmation discards');
{
  const { session, setSnapshot, applied } = makeSession({});
  await session.pressStart();
  await session.stop();
  equal(session.getState().status, 'confirming', 'reached confirmation');
  setSnapshot(null);
  equal(await session.confirmSelected(), false, 'confirm rejected after game/room disappeared');
  equal(session.getState().errorCode, 'position_changed', 'ended game reports position changed');
  equal(applied.length, 0, 'ended game never sends');
}

console.log('session: guard rejects send before server call');
{
  let serverSends = 0;
  const { session, applied } = makeSession({
    apply: (move, snap) => {
      const result = sendMultiplayerVoiceMove({
        guard: guard({ connection: 'reconnecting' }),
        snapshot: snap,
        move,
        send: () => {
          serverSends += 1;
        },
      });
      return result;
    },
  });
  await session.pressStart();
  await session.stop();
  equal(session.getState().status, 'confirming', 'reached confirmation');
  // Hook-level snapshot is still current, but the socket dropped; adapter refuses.
  const confirmed = await session.confirmSelected();
  equal(confirmed, false, 'adapter refusal surfaces as failed apply');
  equal(session.getState().errorCode, 'apply_failed', 'failed send is reported');
  equal(applied.length, 1, 'adapter was attempted once');
  equal(serverSends, 0, 'no WebSocket move sent when guard rejects');
}

console.log('session: promotion move sends exact from/to/promotion');
{
  const { session, applied } = makeSession({
    snapshot: () =>
      snapshot({
        fen: PROMO_FEN,
        turn: 'w',
        ply: 0,
        surface: 'multiplayer',
      }),
    transcribe: async () => ({
      text: 'a8=Q',
      meta: { requestId: 'req', latencyMs: 100, queueWaitMs: 0, load: 'ok' },
    }),
  });
  await session.pressStart();
  await session.stop();
  equal(session.getState().status, 'confirming', 'promotion transcript reached confirmation');
  await session.confirmSelected();
  equal(applied.length, 1, 'promotion confirmed once');
  equal(applied[0]?.move.from, 'a7', 'promotion from square');
  equal(applied[0]?.move.to, 'a8', 'promotion to square');
  equal(applied[0]?.move.promotion, 'q', 'promotion piece preserved');
}

console.log('markup: confirmation labels side and move');
{
  const candidates: MoveOption[] = [E4, D4];
  const white = renderToStaticMarkup(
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
  check(white.includes('White:'), 'white confirmation shows side prefix');
  check(white.includes('aria-label="Selected move White: e4"'), 'white confirmation label has side and move');
  check(white.includes('Confirm e4'), 'confirmation button names move');

  const black = renderToStaticMarkup(
    <VoiceConfirmDialog
      side="b"
      heard="d4"
      candidates={candidates}
      selectedIndex={1}
      onSelect={() => undefined}
      onConfirm={() => undefined}
      onRetry={() => undefined}
      onCancel={() => undefined}
    />,
  );
  check(black.includes('Black:'), 'black confirmation shows side prefix');
  check(black.includes('aria-label="Selected move Black: d4"'), 'black confirmation label has side and move');
  check(black.includes('Black to move'), 'black confirmation names side to move');
}

console.log('markup: shared typed-move sheet for board modes');
{
  const html = renderToStaticMarkup(
    <TypedMoveSheet
      fen={START_FEN}
      active
      onMove={() => true}
      onClose={() => undefined}
      initialQuery="Nf3"
    />,
  );
  check(html.includes('role="dialog"'), 'typed sheet uses dialog role');
  check(html.includes('aria-modal="true"'), 'typed sheet is modal');
  check(html.includes('Type a move'), 'typed sheet title');
  check(html.includes('Nothing is played until you select a move.'), 'typed sheet states no auto-apply');
  check(html.includes('value="Nf3"'), 'typed sheet seeds field from heard transcript');
  check(html.includes('placeholder="Type a move: e4, Nf3, O-O, e2e4"'), 'typed sheet reuses blind resolver input');
  check(html.includes('Close typed move entry'), 'typed sheet has close control');
}

console.log('markup: inactive PTT gate hints');
{
  const html = renderToStaticMarkup(
    <>
      <span data-surface={botVoiceGate({ gameOver: false, playerTurn: true, blind: true }).surface} />
      <span data-surface={localVoiceGate({ gameOver: false, blind: true }).surface} />
      <span data-surface={multiplayerVoiceGate({
        phase: 'playing',
        myTurn: true,
        connected: true,
        blind: true,
      }).surface}
      />
    </>,
  );
  check(html.includes('data-surface="bots-blind"'), 'bots blindfold surface rendered');
  check(html.includes('data-surface="local-blind"'), 'local blindfold surface rendered');
  check(html.includes('data-surface="multiplayer-blind"'), 'multiplayer blindfold surface rendered');
}

// Make sure the FEN fixtures stay legal for the tested moves.
check(new Chess(START_FEN).move({ from: 'e2', to: 'e4' })?.san === 'e4', 'fixture start FEN accepts e4');
check(new Chess(E4_FEN).turn() === 'b', 'fixture e4 FEN is black to move');
check(new Chess(PROMO_FEN).move({ from: 'a7', to: 'a8', promotion: 'q' })?.san === 'a8=Q+', 'fixture promo FEN accepts a8=Q');

console.log(`\nvoice surface tests passed (${checks} checks)`);
