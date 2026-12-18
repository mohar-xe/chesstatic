import { useCallback, useEffect, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { getEngine } from '../engine/client';
import { recordFromMove, type MoveRecord } from '../chess/game';

export type GameStatus = 'playing' | 'checkmate' | 'stalemate' | 'draw' | 'resigned';
export type PlayerColor = 'w' | 'b';
export type Orientation = 'white' | 'black';

export type GameConfig = {
  botEnabled: boolean;
  playerColor: PlayerColor;
  /** UCI skill level 0..20 */
  botSkill: number;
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

const DEFAULT_CONFIG: GameConfig = { botEnabled: true, playerColor: 'w', botSkill: 3 };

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

function botMovetime(skill: number): number {
  if (skill <= 3) return 250;
  if (skill <= 10) return 450;
  return 800;
}

export function useChessGame(initial?: Partial<GameConfig>) {
  const chessRef = useRef<Chess>(new Chess());
  /** Bumped whenever a game is reset/undone so stale bot results are dropped. */
  const generationRef = useRef(0);
  const [config, setConfig] = useState<GameConfig>({ ...DEFAULT_CONFIG, ...initial });
  const [snapshot, setSnapshot] = useState<GameSnapshot>(() => snapshotOf(chessRef.current));
  const [thinking, setThinking] = useState(false);
  const [orientation, setOrientation] = useState<Orientation>(
    (initial?.playerColor ?? DEFAULT_CONFIG.playerColor) === 'w' ? 'white' : 'black',
  );

  const newGame = useCallback(
    (next?: Partial<GameConfig>) => {
      const merged: GameConfig = { ...config, ...next };
      generationRef.current += 1;
      chessRef.current = new Chess();
      setConfig(merged);
      setThinking(false);
      setOrientation(merged.playerColor === 'w' ? 'white' : 'black');
      setSnapshot(snapshotOf(chessRef.current));
    },
    [config],
  );

  const tryMove = useCallback(
    (from: string, to: string, promotion?: string): boolean => {
      const chess = chessRef.current;
      if (statusOf(chess).status !== 'playing') return false;
      if (config.botEnabled && chess.turn() !== config.playerColor) return false;
      try {
        const move = chess.move({ from, to, promotion });
        if (!move) return false;
      } catch {
        return false;
      }
      setSnapshot(snapshotOf(chess));
      return true;
    },
    [config.botEnabled, config.playerColor],
  );

  const undo = useCallback(() => {
    const chess = chessRef.current;
    if (chess.history().length === 0) return;
    generationRef.current += 1;
    setThinking(false);
    chess.undo();
    if (config.botEnabled && chess.turn() !== config.playerColor && chess.history().length > 0) {
      chess.undo();
    }
    setSnapshot(snapshotOf(chess));
  }, [config.botEnabled, config.playerColor]);

  const resign = useCallback(() => {
    const chess = chessRef.current;
    if (statusOf(chess).status !== 'playing') return;
    generationRef.current += 1;
    setThinking(false);
    const loser = config.botEnabled ? config.playerColor : chess.turn();
    setSnapshot({
      ...snapshotOf(chess),
      status: 'resigned',
      result: loser === 'w' ? '0-1' : '1-0',
      resultReason: 'Resignation',
    });
  }, [config.botEnabled, config.playerColor]);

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
    generationRef.current += 1;
    chessRef.current = next;
    setThinking(false);
    setSnapshot(snapshotOf(next));
    return true;
  }, []);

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
        const engine = getEngine();
        const result = await engine.search(snapshot.fen, {
          movetime: botMovetime(config.botSkill),
          skill: config.botSkill,
        });
        if (cancelled || generation !== generationRef.current) return;
        const uci = result.bestMove;
        if (!uci) return;
        const chess = chessRef.current;
        if (chess.fen() !== snapshot.fen) return;
        const move = chess.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci[4] || 'q',
        });
        if (move) setSnapshot(snapshotOf(chess));
      } catch (error) {
        console.error('Bot move failed', error);
      } finally {
        if (!cancelled && generation === generationRef.current) setThinking(false);
      }
    };

    void play();
    return () => {
      cancelled = true;
    };
  }, [snapshot, config.botEnabled, config.playerColor, config.botSkill]);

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
  };
}
