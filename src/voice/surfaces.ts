/**
 * Per-surface voice move gating and move adapters (issue #5).
 *
 * Framework-free helpers shared by PlayPanel (bots + local two-player) and
 * MultiplayerPanel (private rooms + quick match). Keeping the rules here makes
 * active-turn, connection, blindfold and stale-move guards testable without a
 * browser or a live WebSocket.
 */
import type { MoveOption } from '../chess/blind';
import type { VoiceMoveSnapshot } from './session';

export type VoiceSurfaceGate = {
  /** True only when dictation is allowed right now. */
  active: boolean;
  /** Stable surface name carried in the voice snapshot. */
  surface: string;
  /** Helpful reason shown next to the disabled PTT control. */
  inactiveHint?: string;
};

export function voiceSideLabel(side: 'w' | 'b'): string {
  return side === 'w' ? 'White' : 'Black';
}

/** e.g. "White: Qb4" — names the side that must confirm its own move. */
export function voiceMoveConfirmationLabel(side: 'w' | 'b', san: string): string {
  return `${voiceSideLabel(side)}: ${san}`;
}

export type BotVoiceGateInput = {
  gameOver: boolean;
  /** True when the human player owns the side to move. */
  playerTurn: boolean;
  botThinking?: boolean;
  /** Bot fallback prompt dismissed / waiting for an explicit retry or on-device choice. */
  botPaused?: boolean;
  blind?: boolean;
};

/** Play vs bots: the human can dictate only on their turn in a live game. */
export function botVoiceGate(input: BotVoiceGateInput): VoiceSurfaceGate {
  const surface = input.blind ? 'bots-blind' : 'bots';
  if (input.gameOver) return { active: false, surface, inactiveHint: 'Game over.' };
  if (!input.playerTurn) {
    const inactiveHint = input.botPaused
      ? 'Bot turn paused — choose how to continue.'
      : input.botThinking
        ? 'Bot is thinking…'
        : 'Waiting for the bot…';
    return { active: false, surface, inactiveHint };
  }
  return { active: true, surface };
}

export type LocalVoiceGateInput = {
  gameOver: boolean;
  blind?: boolean;
};

/** Local pass-and-play: whichever side is to move may dictate. */
export function localVoiceGate(input: LocalVoiceGateInput): VoiceSurfaceGate {
  const surface = input.blind ? 'local-blind' : 'local';
  if (input.gameOver) return { active: false, surface, inactiveHint: 'Game over.' };
  return { active: true, surface };
}

export type MultiplayerPhase = 'waiting' | 'playing' | 'finished' | null | undefined;

export type MultiplayerVoiceGateInput = {
  phase: MultiplayerPhase;
  myTurn: boolean;
  /** WebSocket connection status (`mp.connection === 'online'`). */
  connected: boolean;
  blind?: boolean;
};

/**
 * Online multiplayer: dictation requires a live game, the player's own turn
 * and an online socket. Clocks are never touched from the client.
 */
export function multiplayerVoiceGate(input: MultiplayerVoiceGateInput): VoiceSurfaceGate {
  const surface = input.blind ? 'multiplayer-blind' : 'multiplayer';
  if (input.phase === 'finished') return { active: false, surface, inactiveHint: 'Game over.' };
  if (input.phase !== 'playing') {
    return { active: false, surface, inactiveHint: 'Waiting for opponent' };
  }
  if (!input.myTurn) return { active: false, surface, inactiveHint: 'Opponent to move' };
  if (!input.connected) {
    return { active: false, surface, inactiveHint: 'Waiting for opponent — reconnecting…' };
  }
  return { active: true, surface };
}

/** Confirmed bot/local move: routes through the same tryMove as board/typed input. */
export function applyVoiceMoveToGame(
  tryMove: (from: string, to: string, promotion?: string) => boolean,
  move: MoveOption,
): boolean {
  return tryMove(move.from, move.to, move.promotion);
}

export type MultiplayerMoveGuard = {
  connection: string;
  status: MultiplayerPhase;
  turn: 'w' | 'b' | null;
  myColor: 'w' | 'b';
  fen: string | null;
  /** Number of plies already accepted by the server. */
  ply: number;
  roomCode: string | null;
};

export function canSendMultiplayerMove(guard: MultiplayerMoveGuard): boolean {
  return (
    guard.connection === 'online' &&
    guard.status === 'playing' &&
    guard.turn === guard.myColor
  );
}

/** Verifies the confirmed voice snapshot still matches the authoritative room. */
export function voiceSnapshotMatchesMultiplayer(
  guard: MultiplayerMoveGuard,
  snapshot: VoiceMoveSnapshot,
): boolean {
  if (!canSendMultiplayerMove(guard)) return false;
  if (guard.turn !== snapshot.turn) return false;
  if (guard.fen !== snapshot.fen || guard.ply !== snapshot.ply) return false;
  if ((guard.roomCode ?? null) !== (snapshot.gameId ?? null)) return false;
  const surface = snapshot.surface ?? '';
  return surface === 'multiplayer' || surface === 'multiplayer-blind';
}

export type SendMultiplayerVoiceMoveInput = {
  guard: MultiplayerMoveGuard;
  snapshot: VoiceMoveSnapshot;
  move: MoveOption;
  /** Returns false when the socket is not open and the move could not be sent. */
  send: (from: string, to: string, promotion?: string) => boolean | void;
};

/**
 * Sends a confirmed voice move only if the player's turn, socket, room and
 * exact FEN/ply snapshot are still current. Returns false without sending
 * otherwise (stale, game ended, opponent moved or disconnected).
 */
export function sendMultiplayerVoiceMove({
  guard,
  snapshot,
  move,
  send,
}: SendMultiplayerVoiceMoveInput): boolean {
  if (!voiceSnapshotMatchesMultiplayer(guard, snapshot)) return false;
  return send(move.from, move.to, move.promotion) !== false;
}
