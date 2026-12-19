import { Chess } from 'chess.js';
import type { UciEngine } from '../engine/engine';
import type { Score } from '../engine/protocol';
import { findOpening, type OpeningMatch } from './openings';

/** Centipawn value that saturates normal evaluations (±20 pawns). */
export const CP_CLAMP = 2000;

/** Approximate piece values for sacrifice detection (centipawns). */
export const PIECE_VALUES: Record<string, number> = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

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
  /**
   * Engine's second-best line (MultiPV 2), when available. Used to tell a
   * genuinely "only good move" (Great) apart from a routine best move.
   */
  alt?: { move: string | null; eval: WhiteEval } | null;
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
  /** Opening name and book depth detected from the SAN move list. */
  opening: OpeningMatch | null;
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

/** Material balance (White minus Black) in approximate centipawns. */
export function materialBalance(fen: string): number {
  const placement = fen.split(' ')[0] ?? '';
  let balance = 0;
  for (const ch of placement) {
    const value = PIECE_VALUES[ch.toLowerCase()];
    if (value === undefined) continue;
    balance += ch === ch.toLowerCase() ? -value : value;
  }
  return balance;
}

/** Play one UCI move on a FEN and return the resulting FEN (null if illegal). */
export function applyUciToFen(fen: string, uci: string): string | null {
  if (uci.length < 4) return null;
  try {
    const chess = new Chess(fen);
    const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    return move ? chess.fen() : null;
  } catch {
    return null;
  }
}

export type ClassifyInput = {
  playedBest: boolean;
  onlyMove: boolean;
  cpLoss: number;
  winDrop: number;
  /** Move is inside the opening book. */
  book?: boolean;
  /** The move gives up at least a piece's worth of material and stays good. */
  sacrifice?: boolean;
  /** Engine's second-best move is clearly worse (mover's win% gap). */
  onlyGood?: boolean;
  /** Mover's win probability after the move (0..100). */
  moverWinAfter?: number;
};

/**
 * Move classification, roughly in the spirit of chess.com's labels:
 *
 *   book → forced → brilliant → great → best → blunder/mistake/inaccuracy/good/excellent
 *
 * `brilliant` and `great` are heuristics, not ground truth:
 *  - Brilliant: a sound material sacrifice (≥ 2 pawns given up after the
 *    opponent's best reply, or a mating sacrifice) that keeps at least an
 *    equal game for the mover and loses almost nothing (≤ 50 cp).
 *  - Great: the best move, played accurately (≤ 30 cp), when the engine's
 *    second choice is at least 8 win% worse, the mover is not lost and not
 *    already coasting (win% after between 50 and 90).
 *  - Book: within the known opening line (and not a blunder in the engine's eyes).
 */
export function classifyMove(input: ClassifyInput): Classification {
  const { playedBest, onlyMove, cpLoss, winDrop, book, sacrifice, onlyGood } = input;
  const moverWinAfter = input.moverWinAfter ?? 50;
  if (book && cpLoss < 120) return 'book';
  if (onlyMove) return 'forced';
  if (sacrifice && cpLoss <= 50 && moverWinAfter >= 50) return 'brilliant';
  if (playedBest && onlyGood && cpLoss <= 30 && moverWinAfter >= 50 && moverWinAfter < 90) return 'great';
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

/** Mover's win probability in percent (0..100) for a White-POV evaluation. */
function moverWinPct(ev: WhiteEval, color: 'w' | 'b'): number {
  const white = winProbabilityWhite(ev);
  return color === 'w' ? white : 100 - white;
}

/**
 * Sound sacrifice heuristic: after the played move and the opponent's best
 * reply (or right away if the move mates), the mover is down at least 150 cp
 * of material compared with before the move.
 */
function isSacrifice(move: ReviewedMoveInput, after: PositionAnalysis): boolean {
  const sign = move.color === 'w' ? 1 : -1;
  const before = materialBalance(move.fenBefore) * sign;
  if (after.bestMove) {
    const replyFen = applyUciToFen(move.fenAfter, after.bestMove);
    if (!replyFen) return false;
    return before - materialBalance(replyFen) * sign >= 150;
  }
  // Terminal position (usually mate): a mate-in-1 sacrifice leaves no reply.
  if (after.eval.over && moverWinPct(after.eval, move.color) >= 100) {
    return before - materialBalance(move.fenAfter) * sign >= 150;
  }
  return false;
}

export function computeReview(moves: ReviewedMoveInput[], positions: PositionAnalysis[]): ReviewSummary {
  if (positions.length !== moves.length + 1) {
    throw new Error('computeReview: expected one more position than moves.');
  }
  const opening = findOpening(moves.map((move) => move.san));
  const bookCount = opening?.plies ?? 0;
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
    const inBook = ply < bookCount;
    const sacrifice = !inBook && cpLoss <= 50 ? isSacrifice(move, after) : false;
    const alt = before.alt;
    const onlyGood = (() => {
      if (!playedBest || !alt || !alt.move || alt.move === before.bestMove) return false;
      return moverWinPct(before.eval, move.color) - moverWinPct(alt.eval, move.color) >= 8;
    })();
    const classification = classifyMove({
      playedBest,
      onlyMove: Boolean(move.onlyMove),
      cpLoss,
      winDrop,
      book: inBook,
      sacrifice,
      onlyGood,
      moverWinAfter,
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
  return { moves: reviewed, positions, accuracy, avgCpLoss, counts, opening };
}

export type KeyMoment = {
  ply: number;
  title: string;
  detail: string;
  classification: Classification;
};

/**
 * Pick the handful of moves that decided the game: sacrifices, only-moves,
 * blunders, and big evaluation swings. Adjacent plies are collapsed so one
 * exchange is not reported twice.
 */
export function findKeyMoments(summary: ReviewSummary, max = 3): KeyMoment[] {
  const candidates: (KeyMoment & { impact: number })[] = [];
  for (const move of summary.moves) {
    const beforeWhite = winProbabilityWhite(move.evalBefore);
    const afterWhite = winProbabilityWhite(move.evalAfter);
    const moverBefore = move.color === 'w' ? beforeWhite : 100 - beforeWhite;
    const moverAfter = move.color === 'w' ? afterWhite : 100 - afterWhite;
    const swing = moverAfter - moverBefore;
    const side = move.color === 'w' ? 'White' : 'Black';
    const evals = `${evalLabel(move.evalBefore)} → ${evalLabel(move.evalAfter)}`;
    let title = '';
    let detail = '';
    let impact = 0;

    // Errors outrank brilliancies slightly, so a mixed game shows both the
    // moves that won it and the moves that threw it.
    if (move.classification === 'brilliant') {
      title = 'Brilliant sacrifice';
      detail = `${side} gives up material and stays on top (${evalLabel(move.evalAfter)}).`;
      impact = 55 + Math.min(20, Math.max(0, swing));
    } else if (move.classification === 'great') {
      title = 'Only move';
      detail = `${side} finds the one move that keeps the advantage (${evalLabel(move.evalAfter)}).`;
      impact = 50 + Math.min(20, Math.max(0, swing));
    } else if (move.classification === 'blunder' || move.classification === 'mistake') {
      title = move.classification === 'blunder' ? 'Blunder' : 'Mistake';
      detail =
        moverBefore >= 65 && moverAfter <= 50
          ? `${side} lets the win slip (${evals}).`
          : `${side} slips: ${evals}.`;
      impact = (move.classification === 'blunder' ? 60 : 40) + move.winDrop;
    } else if (moverBefore >= 70 && moverAfter <= 50) {
      title = 'The win slips away';
      detail = `${side} goes from winning to level (${evals}).`;
      impact = 50 + move.winDrop;
    } else if (Math.abs(swing) >= 20) {
      title = swing > 0 ? 'Decisive blow' : 'Turning point';
      detail = `${side} swings the evaluation (${evals}).`;
      impact = 20 + Math.abs(swing);
    }

    if (impact > 0) {
      candidates.push({ ply: move.ply, title, detail, classification: move.classification, impact });
    }
  }

  candidates.sort((a, b) => b.impact - a.impact);
  const chosen: KeyMoment[] = [];
  for (const candidate of candidates) {
    if (chosen.length >= max) break;
    if (chosen.some((moment) => Math.abs(moment.ply - candidate.ply) <= 1)) continue;
    chosen.push({
      ply: candidate.ply,
      title: candidate.title,
      detail: candidate.detail,
      classification: candidate.classification,
    });
  }
  return chosen.sort((a, b) => a.ply - b.ply);
}

export function fenTurn(fen: string): 'w' | 'b' {
  return fen.split(' ')[1] === 'b' ? 'b' : 'w';
}

/** Wrap an engine into a cached position analyzer for game review. */
export function createEngineAnalyzer(
  engine: Pick<UciEngine, 'search'>,
  depth: number,
  cache: Map<string, PositionAnalysis> = new Map(),
  signal?: AbortSignal,
): (fen: string) => Promise<PositionAnalysis> {
  return async (fen) => {
    const terminal = evaluateTerminalFen(fen);
    if (terminal) return terminal;
    // Depth is part of the key so a Quick review never serves a Deep position.
    const cacheKey = `${depth}|${fen}`;
    const cached = cache.get(cacheKey);
    if (cached) return cached;
    const turn = fenTurn(fen);
    // MultiPV 2 gives the engine's second choice as a yardstick for "Great".
    const result = await engine.search(fen, { depth, multipv: 2, skill: 20, timeoutMs: 120_000, signal });
    const top = result.lines[0];
    const second = result.lines[1];
    const alt =
      second && second.score && second.pv[0]
        ? { move: second.pv[0], eval: scoreToWhiteEval(second.score, turn) }
        : null;
    const analysis: PositionAnalysis = {
      eval: scoreToWhiteEval(top?.score ?? null, turn),
      bestMove: result.bestMove,
      pv: top?.pv ?? [],
      alt,
    };
    cache.set(cacheKey, analysis);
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
