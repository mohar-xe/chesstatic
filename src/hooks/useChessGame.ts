import { useCallback, useEffect, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { getEngine, stopEngine } from '../engine/client';
import { recordFromMove, type MoveRecord } from '../chess/game';
import { chooseMaiaMove } from '../bots/maia/client';
import { getMaiaBot, loadBotAdapter } from '../bots/registry';
import { playMoveSound, type MoveSound } from '../lib/sounds';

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

function botMovetime(skill: number): number {
  if (skill <= 3) return 250;
  if (skill <= 10) return 450;
  return 800;
}

export function useChessGame(initial?: Partial<GameConfig>) {
  const chessRef = useRef<Chess>(new Chess());
  /** Bumped whenever a game is reset/undone so stale bot results are dropped. */
  const generationRef = useRef(0);
  /** True only while this hook owns the active Stockfish search. */
  const botSearchingRef = useRef(false);
  const [config, setConfig] = useState<GameConfig>({ ...DEFAULT_CONFIG, ...initial });
  const [snapshot, setSnapshot] = useState<GameSnapshot>(() => snapshotOf(chessRef.current));
  const [thinking, setThinking] = useState(false);
  const [orientation, setOrientation] = useState<Orientation>(
    (initial?.playerColor ?? DEFAULT_CONFIG.playerColor) === 'w' ? 'white' : 'black',
  );

  /** Drop any pending bot move and stop an active Stockfish search. */
  const abandon = useCallback(() => {
    generationRef.current += 1;
    setThinking(false);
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

  const loadPgn = useCallback((pgn: string): boolean => {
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
    return true;
  }, [abandon]);

  // Bot reply: runs whenever it is the engine's turn in a live game.
  useEffect(() => {
    if (!config.botEnabled) return;
    if (snapshot.status !== 'playing') return;
    if (snapshot.turn === config.playerColor) return;

    const generation = generationRef.current;
    let cancelled = false;
    setThinking(true);

    const play = async () => {
      try {
        if (config.botEngine === 'maia') {
          try {
            const started = performance.now();
            const bot = getMaiaBot(config.maiaBotId);
            const adapter = await loadBotAdapter(bot);
            const prediction = await chooseMaiaMove(snapshot.fen, adapter.embedding, {
              temperature: adapter.temperature,
              seed: Math.floor(Math.random() * 2 ** 32),
            });
            const uci = prediction.uci;
            // Let the bot take a natural beat even when inference is fast.
            const minThinkMs = 320 + Math.random() * 280;
            const remaining = minThinkMs - (performance.now() - started);
            if (remaining > 0) {
              await new Promise<void>((resolve) => setTimeout(resolve, remaining));
            }
            if (cancelled || generation !== generationRef.current) return;
            const chess = chessRef.current;
            if (chess.fen() !== snapshot.fen) return;
            const move = chess.move({
              from: uci.slice(0, 2),
              to: uci.slice(2, 4),
              promotion: uci[4] || 'q',
            });
            if (move) {
              setSnapshot(snapshotOf(chess));
              playMoveSound(soundForMove(move, chess));
              return;
            }
          } catch (error) {
            // Keep the game playable if the Maia model cannot load in this browser.
            console.warn('Maia move failed; falling back to Stockfish', error);
            if (cancelled || generation !== generationRef.current) return;
          }
        }
        const engine = getEngine();
        botSearchingRef.current = true;
        const result = await engine.search(snapshot.fen, {
          movetime: botMovetime(config.botSkill),
          skill: config.botSkill,
        });
        botSearchingRef.current = false;
        const uci = result.bestMove;
        if (!uci) return;
        if (cancelled || generation !== generationRef.current) return;
        const chess = chessRef.current;
        if (chess.fen() !== snapshot.fen) return;
        const move = chess.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci[4] || 'q',
        });
        if (move) {
          setSnapshot(snapshotOf(chess));
          playMoveSound(soundForMove(move, chess));
        }
      } catch (error) {
        console.error('Bot move failed', error);
      } finally {
        botSearchingRef.current = false;
        if (!cancelled && generation === generationRef.current) setThinking(false);
      }
    };

    void play();
    return () => {
      cancelled = true;
    };
  }, [
    snapshot,
    config.botEnabled,
    config.playerColor,
    config.botSkill,
    config.botEngine,
    config.maiaBotId,
  ]);

  return {
    snapshot,
    config,
    thinking,
    orientation,
    newGame,
    tryMove,
    undo,
    resign,
    flip,
    getPgn,
    loadPgn,
    abandon,
  };
}
