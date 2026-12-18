import { Chess, type Move } from 'chess.js';
import type { ReviewedMoveInput } from './review';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export type MoveRecord = {
  san: string;
  /** UCI long algebraic notation, e.g. "e2e4" or "e7e8q". */
  uci: string;
  from: string;
  to: string;
  promotion?: string;
  captured?: string;
  color: 'w' | 'b';
  fenBefore: string;
  fenAfter: string;
};

export type GameImport = {
  moves: ReviewedMoveInput[];
  /** One FEN per position; index 0 is the start position. */
  fens: string[];
  startFen: string;
};

export function recordFromMove(move: Move): MoveRecord {
  return {
    san: move.san,
    uci: move.lan,
    from: move.from,
    to: move.to,
    promotion: move.promotion,
    captured: move.captured,
    color: move.color,
    fenBefore: move.before,
    fenAfter: move.after,
  };
}

export function legalMoveCount(fen: string): number {
  try {
    return new Chess(fen).moves().length;
  } catch {
    return 0;
  }
}

export function annotateOnlyMoves(moves: ReviewedMoveInput[], fens: string[]): ReviewedMoveInput[] {
  return moves.map((move, i) => ({ ...move, onlyMove: legalMoveCount(fens[i]) === 1 }));
}

function toInput(move: MoveRecord): ReviewedMoveInput {
  return {
    san: move.san,
    uci: move.uci,
    from: move.from,
    to: move.to,
    promotion: move.promotion,
    color: move.color,
    fenBefore: move.fenBefore,
    fenAfter: move.fenAfter,
  };
}

/** Turn a finished local game into a review run. */
export function importPlayedMoves(records: MoveRecord[]): GameImport {
  if (records.length === 0) throw new Error('Play at least one move before requesting a review.');
  const moves = records.map(toInput);
  const fens = [records[0].fenBefore, ...records.map((m) => m.fenAfter)];
  return {
    moves: annotateOnlyMoves(moves, fens),
    fens,
    startFen: records[0].fenBefore,
  };
}

/** Parse a PGN (moves only, or full PGN with headers/comments). */
export function importPgn(pgn: string): GameImport {
  const text = pgn.trim();
  if (!text) throw new Error('Paste a PGN first.');
  const chess = new Chess();
  try {
    chess.loadPgn(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not parse that PGN (${detail}).`);
  }
  const history = chess.history({ verbose: true });
  if (history.length === 0) throw new Error('No moves found in that PGN.');
  const moves: ReviewedMoveInput[] = history.map((m) => ({
    san: m.san,
    uci: m.lan,
    from: m.from,
    to: m.to,
    promotion: m.promotion,
    color: m.color,
    fenBefore: m.before,
    fenAfter: m.after,
  }));
  const fens = [moves[0].fenBefore, ...moves.map((m) => m.fenAfter)];
  return {
    moves: annotateOnlyMoves(moves, fens),
    fens,
    startFen: moves[0].fenBefore,
  };
}

/** Human-readable label for a PGN taken from its headers (empty if none). */
export function describePgn(pgn: string): string {
  const tag = (name: string) => new RegExp(`\\[${name}\\s+"([^"]*)"\\]`).exec(pgn)?.[1]?.trim() ?? '';
  const white = tag('White');
  const black = tag('Black');
  const event = tag('Event');
  const date = tag('Date').match(/\d{4}/)?.[0] ?? '';
  const players = white && black ? `${white} vs ${black}` : '';
  return [event && event !== '?' ? event : '', players, date].filter(Boolean).join(', ').slice(0, 100);
}

/** Build a PGN string from a review run (used to save reviews in history). */
export function runToPgn(run: GameImport, label = 'Chesstatic game'): string {
  try {
    const chess = new Chess(run.startFen);
    for (const move of run.moves) chess.move(move.san);
    chess.setHeader('Event', label);
    return chess.pgn();
  } catch {
    // Fallback: movetext only — still valid PGN.
    const parts: string[] = [];
    run.moves.forEach((move, i) => {
      if (move.color === 'w') parts.push(`${Math.floor(i / 2) + 1}.`);
      parts.push(move.san);
    });
    return parts.join(' ');
  }
}

/** Convert a UCI move into SAN for the given position (null if illegal). */
export function uciToSan(fen: string, uci: string | null): string | null {
  if (!uci || uci.length < 4) return null;
  try {
    const chess = new Chess(fen);
    const move = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci[4],
    });
    return move?.san ?? null;
  } catch {
    return null;
  }
}

/** Convert the start of a UCI principal variation into SAN. */
export function pvToSan(fen: string, pv: string[], maxPlies = 8): string[] {
  const chess = new Chess(fen);
  const san: string[] = [];
  for (const uci of pv.slice(0, maxPlies)) {
    try {
      const move = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci[4],
      });
      if (!move) break;
      san.push(move.san);
    } catch {
      break;
    }
  }
  return san;
}

export const SAMPLE_PGN = `[Event "Paris Opera"]
[Site "Paris FRA"]
[Date "1858.??.??"]
[White "Morphy, Paul"]
[Black "Duke of Brunswick and Count Isouard"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7
8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7
14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`;
