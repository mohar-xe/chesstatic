/**
 * Pure helpers for the server-first bot turn flow (issue #6).
 *
 * Keeping outcome evaluation and move application out of React makes stale /
 * illegal / fallback branching testable without a DOM. The hook only owns
 * aborts, generations and state transitions.
 */
import type { Chess, Move } from 'chess.js';
import { BotMoveError, UCI_MOVE_RE, type BotMovePayload } from './bots';
import {
  classifyInferenceOutcome,
  type InferencePreference,
  type InferencePromptGate,
  type InferenceSignal,
} from './policy';

/** Pick the turn path from the remembered preference (server is always first by default). */
export function chooseBotTurnMode(preference: InferencePreference): 'server' | 'on-device' {
  return preference === 'on-device' ? 'on-device' : 'server';
}

export type BotServerEvaluation =
  | { action: 'apply'; signal: InferenceSignal }
  | { action: 'prompt'; signal: InferenceSignal; retryAfterMs: number | null }
  | { action: 'stalled'; signal: InferenceSignal; retryAfterMs: number | null }
  | { action: 'on-device'; signal: InferenceSignal; notice: string }
  | { action: 'ignore'; signal: InferenceSignal };

export const BOT_SERVER_UNAVAILABLE_NOTICE =
  'STB server inference is unavailable, so this bot is using this device’s engine.';

/**
 * Evaluate a successful server response. A response over the shared latency /
 * queue / load thresholds asks for consent instead of silently applying; a
 * remembered on-device choice or active cooldown deadline skips the prompt.
 */
export function evaluateBotServerSuccess(
  payload: BotMovePayload,
  gate: Pick<InferencePromptGate, 'shouldPrompt'>,
  preference: InferencePreference = 'server-first',
): BotServerEvaluation {
  const signal = classifyInferenceOutcome({
    operation: 'bot',
    ok: true,
    latencyMs: payload.meta.latencyMs ?? null,
    queueWaitMs: payload.meta.queueWaitMs ?? null,
    load: payload.meta.load ?? null,
  });
  if (!signal.prompt) return { action: 'apply', signal };
  if (gate.shouldPrompt('bot', signal, preference)) {
    return { action: 'prompt', signal, retryAfterMs: null };
  }
  return { action: 'apply', signal };
}

/**
 * Evaluate a failed server bot request using the shared policy. Aborted
 * requests are ignored (undo/newGame/remount), `server_unavailable` may
 * continue on the existing on-device path with a one-time notice, and
 * prompt-worthy failures open the consent prompt subject to the cooldown.
 * If the cooldown suppresses a prompt, the turn is `stalled` so the UI can
 * offer inline retry / on-device actions without deadlocking the game.
 */
export function evaluateBotServerError(
  error: unknown,
  gate: Pick<InferencePromptGate, 'shouldPrompt'>,
  preference: InferencePreference = 'server-first',
): BotServerEvaluation {
  if (error instanceof BotMoveError) {
    if (error.aborted || error.code === 'aborted') {
      return {
        action: 'ignore',
        signal: classifyInferenceOutcome({ operation: 'bot', ok: false, abortedByUser: true }),
      };
    }
    const retryAfterMs = error.retryAfterMs;
    if (error.code === 'server_unavailable') {
      const signal = classifyInferenceOutcome({
        operation: 'bot',
        ok: false,
        code: 'server_unavailable',
        status: error.status,
      });
      return { action: 'on-device', signal, notice: BOT_SERVER_UNAVAILABLE_NOTICE };
    }
    if (!error.fallback) {
      const signal = classifyInferenceOutcome({
        operation: 'bot',
        ok: false,
        code: 'invalid_request',
        status: error.status,
      });
      return { action: 'stalled', signal, retryAfterMs };
    }
    const signal = classifyInferenceOutcome({
      operation: 'bot',
      ok: false,
      code: error.code === 'unavailable' ? 'unavailable' : error.code,
      status: error.status,
      timedOut: error.timedOut,
      network: error.network,
    });
    if (gate.shouldPrompt('bot', signal, preference)) {
      return { action: 'prompt', signal, retryAfterMs };
    }
    return { action: 'stalled', signal, retryAfterMs };
  }

  // Unknown exceptions (e.g. a throwing fetch test seam) are treated as a
  // network-class failure, never as a reason to silently switch engines.
  const signal = classifyInferenceOutcome({
    operation: 'bot',
    ok: false,
    code: 'network',
    network: true,
  });
  if (gate.shouldPrompt('bot', signal, preference)) {
    return { action: 'prompt', signal, retryAfterMs: 1_000 };
  }
  return { action: 'stalled', signal, retryAfterMs: 1_000 };
}

export type ApplyBotMoveResult =
  | { ok: true; move: Move }
  | { ok: false; reason: 'stale' | 'illegal' };

/**
 * Re-validate a server/browser UCI move against the latest chess.js position.
 * The expected FEN is the snapshot the request started from; if the position
 * changed the result is stale and discarded. Illegal or malformed engine
 * output never mutates the board.
 */
export function applyBotUciMove(chess: Chess, expectedFen: string, uci: string): ApplyBotMoveResult {
  if (chess.fen() !== expectedFen) return { ok: false, reason: 'stale' };
  const normalized = typeof uci === 'string' ? uci.trim().toLowerCase() : '';
  if (!UCI_MOVE_RE.test(normalized)) return { ok: false, reason: 'illegal' };
  try {
    const move = chess.move({
      from: normalized.slice(0, 2),
      to: normalized.slice(2, 4),
      promotion: normalized[4] || undefined,
    });
    if (!move) return { ok: false, reason: 'illegal' };
    return { ok: true, move };
  } catch {
    return { ok: false, reason: 'illegal' };
  }
}

export type BotRequestGeneration = {
  generation: number;
  runId: number;
};

/** True only when a response belongs to the active generation and run. */
export function isCurrentBotRequest(
  response: BotRequestGeneration,
  current: BotRequestGeneration,
): boolean {
  return response.generation === current.generation && response.runId === current.runId;
}
