import { useCallback, useEffect, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { getEngine, stopEngine } from '../engine/client';
import { recordFromMove, type MoveRecord } from '../chess/game';
import { chooseMaiaMove } from '../bots/maia/client';
import { getMaiaBot, loadBotAdapter } from '../bots/registry';
import { playMoveSound, type MoveSound } from '../lib/sounds';
import {
  BotMoveError,
  botMovetimeForSkill,
  buildBotMoveRequest,
  requestBotMove,
} from '../inference/bots';
import {
  applyBotUciMove,
  chooseBotTurnMode,
  evaluateBotServerError,
  evaluateBotServerSuccess,
} from '../inference/botTurn';
import {
  INFERENCE_POLICY,
  inferencePromptGate,
  type InferenceSignal,
  type InferenceSource,
} from '../inference/policy';
import { inferencePreferences } from '../inference/preferences';

export type GameStatus = 'playing' | 'checkmate' | 'stalemate' | 'draw' | 'resigned';
export type PlayerColor = 'w' | 'b';
export type Orientation = 'white' | 'black';
export type BotEngineKind = 'stockfish' | 'maia';
/** Professional: no takebacks. Friendly: takebacks (undo) allowed. */
export type GameMode = 'professional' | 'friendly';

export type GameConfig = {
  botEnabled: boolean;
  playerColor: PlayerColor;
  /** UCI skill level 0..20 (Stockfish only) */
  botSkill: number;
  /** Which engine plays the bot side. */
  botEngine: BotEngineKind;
  /** Selected Maia bot id when botEngine === 'maia'. */
  maiaBotId: string | null;
  gameMode: GameMode;
  /** Casual aid: show the evaluation bar during a Friendly game. */
  showEval: boolean;
  /** Blindfold: hide the board and enter moves by typing chess notation. */
  blind: boolean;
};

export type GameSnapshot = {
  fen: string;
  moves: MoveRecord[];
  turn: PlayerColor;
  status: GameStatus;
  /** "1-0" | "0-1" | "1/2-1/2" | null while playing */
  result: string | null;
  resultReason: string | null;
  inCheck: boolean;
  lastMove: { from: string; to: string } | null;
};

export type BotFallbackInfo = {
  signal: InferenceSignal;
  retryAfterMs: number | null;
};

const DEFAULT_CONFIG: GameConfig = {
  botEnabled: true,
  playerColor: 'w',
  botSkill: 3,
  botEngine: 'stockfish',
  maiaBotId: 'chesstatic-800',
  gameMode: 'professional',
  showEval: false,
  blind: false,
};

function statusOf(chess: Chess): Pick<GameSnapshot, 'status' | 'result' | 'resultReason'> {
  if (chess.isCheckmate()) {
    const whiteWon = chess.turn() === 'b';
    return { status: 'checkmate', result: whiteWon ? '1-0' : '0-1', resultReason: 'Checkmate' };
  }
  if (chess.isStalemate()) return { status: 'stalemate', result: '1/2-1/2', resultReason: 'Stalemate' };
  if (chess.isInsufficientMaterial()) {
    return { status: 'draw', result: '1/2-1/2', resultReason: 'Insufficient material' };
  }
  if (chess.isThreefoldRepetition()) {
    return { status: 'draw', result: '1/2-1/2', resultReason: 'Threefold repetition' };
  }
  if (chess.isDraw()) return { status: 'draw', result: '1/2-1/2', resultReason: 'Fifty-move rule' };
  return { status: 'playing', result: null, resultReason: null };
}

function snapshotOf(chess: Chess): GameSnapshot {
  const moves = chess.history({ verbose: true }).map(recordFromMove);
  const last = moves[moves.length - 1];
  return {
    fen: chess.fen(),
    moves,
    turn: chess.turn(),
    ...statusOf(chess),
    inCheck: chess.inCheck(),
    lastMove: last ? { from: last.from, to: last.to } : null,
  };
}

function soundForMove(move: { san: string; promotion?: string; captured?: string }, chess: Chess): MoveSound {
  if (statusOf(chess).status !== 'playing') return 'end';
  if (move.promotion) return 'promote';
  if (move.san.startsWith('O-O')) return 'castle';
  if (chess.inCheck()) return 'check';
  if (move.captured) return 'capture';
  return 'move';
}

export function useChessGame(initial?: Partial<GameConfig>) {
  const chessRef = useRef<Chess>(new Chess());
  /** Bumped whenever a game is reset/undone so stale bot results are dropped. */
  const generationRef = useRef(0);
  /** Bumped per bot turn/abandon so slow async paths cannot overwrite newer state. */
  const botRunIdRef = useRef(0);
  const botAbortRef = useRef<AbortController | null>(null);
  const serverUnavailableNoticedRef = useRef(false);
  /** True only while this hook owns the active Stockfish search. */
  const botSearchingRef = useRef(false);
  const [config, setConfig] = useState<GameConfig>({ ...DEFAULT_CONFIG, ...initial });
  const [gameId, setGameId] = useState(1);
  const [snapshot, setSnapshot] = useState<GameSnapshot>(() => snapshotOf(chessRef.current));
  const [thinking, setThinking] = useState(false);
  const [botSource, setBotSource] = useState<InferenceSource | null>(null);
  const [botFallback, setBotFallback] = useState<BotFallbackInfo | null>(null);
  const [botStalled, setBotStalled] = useState<BotFallbackInfo | null>(null);
  const [botNotice, setBotNotice] = useState<string | null>(null);
  const [orientation, setOrientation] = useState<Orientation>(
    (initial?.playerColor ?? DEFAULT_CONFIG.playerColor) === 'w' ? 'white' : 'black',
  );

  const snapshotRef = useRef(snapshot);
  const configRef = useRef(config);
  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);
  useEffect(() => {
    configRef.current = config;
  }, [config]);

  /** Drop any pending bot move and stop an active Stockfish search. */
  const abandon = useCallback(() => {
    generationRef.current += 1;
    botRunIdRef.current += 1;
    if (botAbortRef.current) {
      botAbortRef.current.abort();
      botAbortRef.current = null;
    }
    setThinking(false);
    setBotFallback(null);
    setBotStalled(null);
    setBotSource(null);
    if (botSearchingRef.current) {
      botSearchingRef.current = false;
      stopEngine();
    }
  }, []);

  const newGame = useCallback(
    (next?: Partial<GameConfig>) => {
      const merged: GameConfig = { ...config, ...next };
      abandon();
      chessRef.current = new Chess();
      setConfig(merged);
      setOrientation(merged.playerColor === 'w' ? 'white' : 'black');
      setSnapshot(snapshotOf(chessRef.current));
      setGameId((current) => current + 1);
      setBotNotice(null);
      serverUnavailableNoticedRef.current = false;
    },
    [abandon, config],
  );

  const tryMove = useCallback(
    (from: string, to: string, promotion?: string): boolean => {
      const chess = chessRef.current;
      if (statusOf(chess).status !== 'playing') return false;
      if (config.botEnabled && chess.turn() !== config.playerColor) return false;
      try {
        const move = chess.move({ from, to, promotion });
        if (!move) return false;
        setSnapshot(snapshotOf(chess));
        playMoveSound(soundForMove(move, chess));
        return true;
      } catch {
        return false;
      }
    },
    [config.botEnabled, config.playerColor],
  );

  const undo = useCallback(() => {
    if (config.gameMode !== 'friendly') return;
    const chess = chessRef.current;
    if (chess.history().length === 0) return;
    abandon();
    chess.undo();
    if (config.botEnabled && chess.turn() !== config.playerColor && chess.history().length > 0) {
      chess.undo();
    }
    setSnapshot(snapshotOf(chess));
  }, [abandon, config.botEnabled, config.gameMode, config.playerColor]);

  const resign = useCallback(() => {
    const chess = chessRef.current;
    if (statusOf(chess).status !== 'playing') return;
    abandon();
    const loser = config.botEnabled ? config.playerColor : chess.turn();
    setSnapshot({
      ...snapshotOf(chess),
      status: 'resigned',
      result: loser === 'w' ? '0-1' : '1-0',
      resultReason: 'Resignation',
    });
  }, [abandon, config.botEnabled, config.playerColor]);

  const flip = useCallback(() => {
    setOrientation((current) => (current === 'white' ? 'black' : 'white'));
  }, []);

  const getPgn = useCallback(() => chessRef.current.pgn(), []);

  const loadPgn = useCallback(
    (pgn: string): boolean => {
      const next = new Chess();
      try {
        next.loadPgn(pgn);
      } catch {
        return false;
      }
      if (next.history().length === 0) return false;
      abandon();
      chessRef.current = next;
      setSnapshot(snapshotOf(next));
      setGameId((current) => current + 1);
      return true;
    },
    [abandon],
  );

  /**
   * Run one bot turn. `server` tries STB first and never switches silently:
   * overload/timeout/slowness either prompts or leaves an inline stalled
   * state; `server_unavailable` (local dev without STB) may continue on the
   * existing on-device path with a one-time notice. `on-device` is the
   * existing browser Stockfish/Maia path, only used after an explicit choice.
   */
  const runBotTurn = useCallback(async (requestedMode: 'server' | 'on-device') => {
    const config = configRef.current;
    const snapshot = snapshotRef.current;
    if (!config.botEnabled) return;
    if (snapshot.status !== 'playing') return;
    if (snapshot.turn === config.playerColor) return;
    const chess = chessRef.current;
    if (chess.fen() !== snapshot.fen) return;

    if (botAbortRef.current) botAbortRef.current.abort();
    const controller = new AbortController();
    botAbortRef.current = controller;
    const runId = botRunIdRef.current + 1;
    botRunIdRef.current = runId;
    const generation = generationRef.current;
    setBotFallback(null);
    setBotStalled(null);
    setThinking(true);
    setBotSource(requestedMode === 'server' ? 'server' : 'on-device');

    const isCurrent = () =>
      runId === botRunIdRef.current && generation === generationRef.current && !controller.signal.aborted;
    const finish = () => {
      if (runId === botRunIdRef.current) {
        setThinking(false);
        if (botAbortRef.current === controller) botAbortRef.current = null;
      }
    };

    const applyUci = (uci: string): boolean => {
      if (!isCurrent()) return false;
      if (chessRef.current.fen() !== snapshot.fen) return false;
      const applied = applyBotUciMove(chessRef.current, snapshot.fen, uci);
      if (!applied.ok) return false;
      setSnapshot(snapshotOf(chessRef.current));
      playMoveSound(soundForMove(applied.move, chessRef.current));
      return true;
    };

    const runOnDevice = async (): Promise<void> => {
      if (!isCurrent()) return;
      setBotSource('on-device');
      let uci: string | null = null;
      if (config.botEngine === 'maia') {
        try {
          const started = performance.now();
          const bot = getMaiaBot(config.maiaBotId);
          const adapter = await loadBotAdapter(bot);
          const prediction = await chooseMaiaMove(snapshot.fen, adapter.embedding, {
            temperature: adapter.temperature,
            seed: Math.floor(Math.random() * 2 ** 32),
          });
          uci = prediction.uci;
          // Let the bot take a natural beat even when inference is fast.
          const minThinkMs = 320 + Math.random() * 280;
          const remaining = minThinkMs - (performance.now() - started);
          if (remaining > 0) {
            await new Promise<void>((resolve) => setTimeout(resolve, remaining));
          }
        } catch (error) {
          // Keep the game playable if the Maia model cannot load in this browser.
          console.warn('Maia move failed; falling back to Stockfish', error);
          if (!isCurrent()) return;
        }
      }
      if (!isCurrent()) return;
      if (!uci) {
        const engine = getEngine();
        botSearchingRef.current = true;
        try {
          const result = await engine.search(snapshot.fen, {
            movetime: botMovetimeForSkill(config.botSkill),
            skill: config.botSkill,
          });
          uci = result.bestMove;
        } finally {
          if (runId === botRunIdRef.current) botSearchingRef.current = false;
        }
      }
      if (!isCurrent()) return;
      if (!uci || !applyUci(uci)) {
        finish();
        return;
      }
      finish();
    };

    if (requestedMode === 'on-device') {
      await runOnDevice();
      return;
    }

    try {
      const isMaia = config.botEngine === 'maia';
      const request = buildBotMoveRequest({
        fen: snapshot.fen,
        engine: config.botEngine,
        botId: isMaia ? config.maiaBotId : null,
        skill: isMaia ? null : config.botSkill,
        movetimeMs: isMaia ? null : botMovetimeForSkill(config.botSkill),
        seed: isMaia ? Math.floor(Math.random() * 2 ** 32) : null,
      });
      const payload = await requestBotMove(request, {
        signal: controller.signal,
        timeoutMs: INFERENCE_POLICY.bot.timeoutMs,
      });
      if (!isCurrent()) return;
      const preference = inferencePreferences.getPreference('bot');
      const outcome = evaluateBotServerSuccess(payload, inferencePromptGate, preference);
      if (outcome.action === 'apply') {
        if (applyUci(payload.move.uci)) {
          finish();
          return;
        }
        if (!isCurrent()) return;
        const illegal = new BotMoveError('Server bot returned an illegal move.', 'invalid_response', {
          status: 200,
        });
        const rejected = evaluateBotServerError(illegal, inferencePromptGate, preference);
        if (rejected.action === 'stalled') {
          setBotStalled({ signal: rejected.signal, retryAfterMs: rejected.retryAfterMs });
        }
        finish();
        return;
      }
      if (outcome.action === 'prompt') {
        setBotFallback({ signal: outcome.signal, retryAfterMs: outcome.retryAfterMs });
      }
      finish();
    } catch (error) {
      if (!isCurrent()) return;
      const preference = inferencePreferences.getPreference('bot');
      const outcome = evaluateBotServerError(error, inferencePromptGate, preference);
      if (outcome.action === 'ignore') {
        finish();
        return;
      }
      if (outcome.action === 'on-device') {
        if (!serverUnavailableNoticedRef.current) {
          serverUnavailableNoticedRef.current = true;
          setBotNotice(outcome.notice);
        }
        await runOnDevice();
        return;
      }
      if (outcome.action === 'prompt') {
        setBotFallback({ signal: outcome.signal, retryAfterMs: outcome.retryAfterMs });
      } else if (outcome.action === 'stalled') {
        setBotStalled({ signal: outcome.signal, retryAfterMs: outcome.retryAfterMs });
      }
      finish();
    }
  }, []);

  // Bot reply: server-first (unless the player explicitly chose on-device).
  useEffect(() => {
    if (!config.botEnabled) return;
    if (snapshot.status !== 'playing') return;
    if (snapshot.turn === config.playerColor) return;

    const mode = chooseBotTurnMode(inferencePreferences.getPreference('bot'));
    void runBotTurn(mode);
    return () => {
      // Position/config change or unmount: invalidate in-flight work.
      botRunIdRef.current += 1;
      if (botAbortRef.current) {
        botAbortRef.current.abort();
        botAbortRef.current = null;
      }
      if (botSearchingRef.current) {
        botSearchingRef.current = false;
        stopEngine();
      }
      setThinking(false);
    };
  }, [
    snapshot.fen,
    snapshot.status,
    snapshot.turn,
    config.botEnabled,
    config.playerColor,
    config.botSkill,
    config.botEngine,
    config.maiaBotId,
    runBotTurn,
  ]);

  /** Explicit consent from the fallback prompt/inline card: remember + run browser engine. */
  const useOnDeviceBot = useCallback(() => {
    inferencePreferences.setPreference('bot', 'on-device');
    inferencePromptGate.noteChoice('bot');
    setBotFallback(null);
    setBotStalled(null);
    void runBotTurn('on-device');
  }, [runBotTurn]);

  /** Retry the server from the prompt or inline stalled controls. */
  const retryBotServer = useCallback(() => {
    inferencePreferences.setPreference('bot', 'server-first');
    setBotFallback(null);
    setBotStalled(null);
    void runBotTurn('server');
  }, [runBotTurn]);

  /** Dismiss the modal but keep the bot turn pending with inline retry/on-device actions. */
  const dismissBotFallback = useCallback(() => {
    inferencePromptGate.noteChoice('bot');
    if (botFallback) setBotStalled(botFallback);
    setBotFallback(null);
  }, [botFallback]);

  return {
    snapshot,
    config,
    gameId,
    thinking,
    orientation,
    botSource,
    botFallback,
    botStalled,
    botNotice,
    newGame,
    tryMove,
    undo,
    resign,
    flip,
    getPgn,
    loadPgn,
    abandon,
    useOnDeviceBot,
    retryBotServer,
    dismissBotFallback,
  };
}
