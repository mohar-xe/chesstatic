import { Chess } from 'chess.js';
import type { UciEngine } from '../engine/engine';
import type { Score } from '../engine/protocol';

/** Centipawn value that saturates normal evaluations (±20 pawns). */
export const CP_CLAMP = 2000;

export type WhiteEval = {
  /** Evaluation in centipawns from White's point of view (clamped). */
  cp: number;
  /** Signed mate distance from White's point of view: +3 = White mates in 3. */
  mate: number | null;
  /** True for a finished game (checkmate / stalemate) with no move left to play. */
  over?: boolean;
};

export type PositionAnalysis = {
  eval: WhiteEval;
  bestMove: string | null;
  pv: string[];
};

export type Classification =
  | 'brilliant'
  | 'great'
  | 'best'
  | 'excellent'
  | 'good'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder'
  | 'forced'
  | 'book';

export type ReviewedMoveInput = {
  san: string;
  uci: string;
  from: string;
  to: string;
  promotion?: string;
  color: 'w' | 'b';
  fenBefore: string;
  fenAfter: string;
  /** True when the mover had exactly one legal move. */
  onlyMove?: boolean;
};

export type ReviewedMove = ReviewedMoveInput & {
  ply: number;
  classification: Classification;
  /** Per-move accuracy, 0..100 (Lichess-style win% delta formula). */
  accuracy: number;
  cpLoss: number;
  winDrop: number;
  bestMove: string | null;
  pv: string[];
  evalBefore: WhiteEval;
  evalAfter: WhiteEval;
};

export type ReviewSummary = {
  moves: ReviewedMove[];
  /** One entry per position: index 0 is before the first move. */
  positions: PositionAnalysis[];
  accuracy: Record<'w' | 'b', number>;
  avgCpLoss: Record<'w' | 'b', number>;
  counts: Record<'w' | 'b', Record<Classification, number>>;
};

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Convert an engine score (side-to-move POV) into a White-POV evaluation. */
export function scoreToWhiteEval(score: Score | null, turn: 'w' | 'b'): WhiteEval {
  if (!score) return { cp: 0, mate: null };
  const sign = turn === 'w' ? 1 : -1;
  if (score.type === 'mate') {
    const mate = score.value * sign;
    return { cp: mate > 0 ? CP_CLAMP : -CP_CLAMP, mate };
  }
  return { cp: clamp(score.value * sign, -CP_CLAMP, CP_CLAMP), mate: null };
}

/** White's expected score in percent (0..100) for an evaluation. */
export function winProbabilityWhite(ev: WhiteEval): number {
  if (ev.mate !== null) return ev.mate > 0 ? 100 : 0;
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * ev.cp)) - 1);
}

export function classifyMove(input: {
  playedBest: boolean;
  onlyMove: boolean;
  cpLoss: number;
  winDrop: number;
}): Classification {
  const { playedBest, onlyMove, cpLoss, winDrop } = input;
  if (onlyMove) return 'forced';
  if (playedBest) return 'best';
  if (cpLoss >= 300 || winDrop >= 22) return 'blunder';
  if (cpLoss >= 120 || winDrop >= 12) return 'mistake';
  if (cpLoss >= 50 || winDrop >= 5) return 'inaccuracy';
  if (cpLoss >= 25 || winDrop >= 2) return 'good';
  return 'excellent';
}

/** Per-move accuracy from the mover's drop in win probability. */
export function moveAccuracy(winDrop: number): number {
  return clamp(103.1668 * Math.exp(-0.04354 * Math.max(0, winDrop)) - 3.1669, 0, 100);
}

/** Read the terminal evaluation of a finished position without an engine. */
export function evaluateTerminalFen(fen: string): PositionAnalysis | null {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return null;
  }
  if (chess.isCheckmate()) {
    const loser = chess.turn();
    const winnerIsWhite = loser === 'b';
    return {
      eval: { cp: winnerIsWhite ? CP_CLAMP : -CP_CLAMP, mate: winnerIsWhite ? 1 : -1, over: true },
      bestMove: null,
      pv: [],
    };
  }
  if (chess.isStalemate() || chess.isInsufficientMaterial() || chess.isDraw()) {
    return { eval: { cp: 0, mate: null, over: true }, bestMove: null, pv: [] };
  }
  return null;
}

export function computeReview(moves: ReviewedMoveInput[], positions: PositionAnalysis[]): ReviewSummary {
  if (positions.length !== moves.length + 1) {
    throw new Error('computeReview: expected one more position than moves.');
  }
  const emptyCounts = (): Record<Classification, number> => ({
    brilliant: 0,
    great: 0,
    best: 0,
    excellent: 0,
    good: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
    forced: 0,
    book: 0,
  });
  const counts: Record<'w' | 'b', Record<Classification, number>> = {
    w: emptyCounts(),
    b: emptyCounts(),
  };
  const accuracySum = { w: 0, b: 0 };
  const accuracyCount = { w: 0, b: 0 };
  const cpLossSum = { w: 0, b: 0 };

  const reviewed: ReviewedMove[] = moves.map((move, ply) => {
    const before = positions[ply];
    const after = positions[ply + 1];
    const beforeWhite = winProbabilityWhite(before.eval);
    const afterWhite = winProbabilityWhite(after.eval);
    const moverWinBefore = move.color === 'w' ? beforeWhite : 100 - beforeWhite;
    const moverWinAfter = move.color === 'w' ? afterWhite : 100 - afterWhite;
    const winDrop = Math.max(0, moverWinBefore - moverWinAfter);

    const sign = move.color === 'w' ? 1 : -1;
    const cpBefore = before.eval.cp * sign;
    const cpAfter = after.eval.cp * sign;
    const cpLoss = Math.max(0, cpBefore - cpAfter);

    const playedBest = before.bestMove !== null && before.bestMove === move.uci;
    const classification = classifyMove({
      playedBest,
      onlyMove: Boolean(move.onlyMove),
      cpLoss,
      winDrop,
    });
    const accuracy = moveAccuracy(winDrop);

    counts[move.color][classification] += 1;
    accuracySum[move.color] += accuracy;
    accuracyCount[move.color] += 1;
    cpLossSum[move.color] += cpLoss;

    return {
      ...move,
      ply,
      classification,
      accuracy,
      cpLoss,
      winDrop,
      bestMove: before.bestMove,
      pv: before.pv,
      evalBefore: before.eval,
      evalAfter: after.eval,
    };
  });

  const accuracy = {
    w: accuracyCount.w ? accuracySum.w / accuracyCount.w : 0,
    b: accuracyCount.b ? accuracySum.b / accuracyCount.b : 0,
  };
  const avgCpLoss = {
    w: accuracyCount.w ? cpLossSum.w / accuracyCount.w : 0,
    b: accuracyCount.b ? cpLossSum.b / accuracyCount.b : 0,
  };
  return { moves: reviewed, positions, accuracy, avgCpLoss, counts };
}

export function fenTurn(fen: string): 'w' | 'b' {
  return fen.split(' ')[1] === 'b' ? 'b' : 'w';
}

/** Wrap an engine into a cached position analyzer for game review. */
export function createEngineAnalyzer(
  engine: Pick<UciEngine, 'search'>,
  depth: number,
  cache: Map<string, PositionAnalysis> = new Map(),
): (fen: string) => Promise<PositionAnalysis> {
  return async (fen) => {
    const terminal = evaluateTerminalFen(fen);
    if (terminal) return terminal;
    const cached = cache.get(fen);
    if (cached) return cached;
    const result = await engine.search(fen, { depth, multipv: 1, skill: 20, timeoutMs: 120_000 });
    const top = result.lines[0];
    const analysis: PositionAnalysis = {
      eval: scoreToWhiteEval(top?.score ?? null, fenTurn(fen)),
      bestMove: result.bestMove,
      pv: top?.pv ?? [],
    };
    cache.set(fen, analysis);
    return analysis;
  };
}

export type ReviewRun = {
  moves: ReviewedMoveInput[];
  /** fens.length === moves.length + 1 */
  fens: string[];
};

export type RunReviewOptions = {
  analyze: (fen: string) => Promise<PositionAnalysis>;
  onProgress?: (positions: (PositionAnalysis | null)[], done: number, total: number) => void;
  isCancelled?: () => boolean;
};

/**
 * Evaluate every position of a game (cached by FEN) and return the review.
 * Returns null when cancelled.
 */
export async function runReview(run: ReviewRun, options: RunReviewOptions): Promise<ReviewSummary | null> {
  const { moves, fens } = run;
  if (fens.length !== moves.length + 1) throw new Error('runReview: fens must contain moves.length + 1 entries.');
  const total = fens.length;
  const positions: (PositionAnalysis | null)[] = new Array(total).fill(null);
  let done = 0;

  for (let i = 0; i < total; i++) {
    if (options.isCancelled?.()) return null;
    positions[i] = await options.analyze(fens[i]);
    if (options.isCancelled?.()) return null;
    done += 1;
    options.onProgress?.([...positions], done, total);
  }
  return computeReview(moves, positions as PositionAnalysis[]);
}

export function evalLabel(ev: WhiteEval | null | undefined): string {
  if (!ev) return '–';
  if (ev.mate !== null) {
    if (ev.over) return '#';
    return `${ev.mate > 0 ? '+' : '-'}M${Math.abs(ev.mate)}`;
  }
  const pawns = ev.cp / 100;
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)}`;
}
