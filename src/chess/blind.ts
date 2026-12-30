import { Chess } from 'chess.js';

/** A legal move in the current position, in both chess notations. */
export type MoveOption = {
  /** Standard algebraic notation, e.g. "Nf3", "exd5", "O-O", "e8=Q+". */
  san: string;
  /** Long algebraic (UCI) notation, e.g. "g1f3", "e7e8q". */
  uci: string;
  from: string;
  to: string;
  promotion?: string;
};

/** All legal moves in a position, or none for an invalid FEN. */
export function legalMoveOptions(fen: string): MoveOption[] {
  try {
    const chess = new Chess(fen);
    return chess.moves({ verbose: true }).map((move) => ({
      san: move.san,
      uci: move.lan,
      from: move.from,
      to: move.to,
      promotion: move.promotion,
    }));
  } catch {
    return [];
  }
}

/**
 * Normalise text for comparison: case, spaces, dashes, "=", check/mate marks and
 * annotation marks are ignored; "0-0" castling becomes "O-O". UCI coordinates
 * stay as they are otherwise.
 */
function normalize(input: string): string {
  return input
    .toLowerCase()
    .replace(/[–—−]/g, '-')
    .replace(/0/g, 'o')
    .replace(/[+#!?]/g, '')
    .replace(/[=\s_-]/g, '')
    .trim();
}

/** Edit distance between two short strings. */
function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      next.push(Math.min(prev[j] + 1, next[j - 1] + 1, prev[j - 1] + cost));
    }
    prev = next;
  }
  return prev[b.length];
}

/** True when every character of `query` appears in `target` in order. */
function isSubsequence(query: string, target: string): boolean {
  let j = 0;
  for (let i = 0; i < target.length && j < query.length; i++) {
    if (target[i] === query[j]) j += 1;
  }
  return j === query.length;
}

/** Lower is a closer match; null means the target does not match at all. */
function score(query: string, target: string): number | null {
  if (!query) return null;
  if (target === query) return 0;
  if (target.startsWith(query)) return 1 + (target.length - query.length) / 100;
  const inside = target.indexOf(query);
  if (inside >= 0) return 2 + inside / 100;
  if (query.length >= 2 && isSubsequence(query, target)) return 3;
  const distance = editDistance(query, target);
  // Allow small typos only, and only for queries long enough to be meaningful.
  if (distance <= 2 && query.length >= 3) return 4 + distance + Math.abs(target.length - query.length) / 100;
  return null;
}

function bestScore(query: string, option: MoveOption): number | null {
  const san = score(query, normalize(option.san));
  const uci = score(query, normalize(option.uci));
  if (san === null) return uci;
  if (uci === null) return san;
  return Math.min(san, uci);
}

/**
 * Legal moves that best match what the player typed so far. Exact SAN or UCI
 * matches come first, then prefix and substring matches, then fuzzy matches.
 * Voice input (TinyASR) can feed its transcript into this same function.
 */
export function closestMoves(fen: string, query: string, limit = 8): MoveOption[] {
  const q = normalize(query);
  if (!q) return [];
  const scored: { option: MoveOption; score: number }[] = [];
  for (const option of legalMoveOptions(fen)) {
    const value = bestScore(q, option);
    if (value !== null) scored.push({ option, score: value });
  }
  if (scored.length === 0) return [];
  // Keep the list clean like a search box: an exact match hides weaker matches,
  // and real prefix/substring matches hide fuzzy typo matches.
  const exact = scored.filter((entry) => entry.score === 0);
  const strong = scored.filter((entry) => entry.score < 4);
  const pool = exact.length > 0 ? exact : strong.length > 0 ? strong : scored;
  pool.sort((a, b) => a.score - b.score || a.option.san.localeCompare(b.option.san));
  return pool.slice(0, limit).map((entry) => entry.option);
}

/** The single closest legal move for the typed text, or null. */
export function resolveMove(fen: string, query: string): MoveOption | null {
  return closestMoves(fen, query, 1)[0] ?? null;
}
