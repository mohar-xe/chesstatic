/**
 * Minimal UCI protocol parsing helpers, shared by the browser worker client
 * and the Node smoke test. Kept free of DOM / React imports on purpose.
 */

export type Score = { type: 'cp' | 'mate'; value: number };

export type InfoLine = {
  depth?: number;
  multipv?: number;
  score?: Score;
  /** true when the score is flagged lowerbound/upperbound */
  bound?: boolean;
  pv?: string[];
};

export type PvLine = {
  multipv: number;
  depth: number;
  score: Score | null;
  pv: string[];
};

export type SearchResult = {
  bestMove: string | null;
  ponder: string | null;
  lines: PvLine[];
  depth: number;
};

export function parseInfoLine(raw: string): InfoLine | null {
  const line = raw.trim();
  if (line === 'info' || !line.startsWith('info ')) return null;
  const tokens = line.split(/\s+/);
  if (tokens[1] === 'string') return null;

  const info: InfoLine = {};
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === 'depth' && tokens[i + 1] !== undefined) {
      info.depth = Number(tokens[++i]);
    } else if (token === 'multipv' && tokens[i + 1] !== undefined) {
      info.multipv = Number(tokens[++i]);
    } else if (token === 'score' && (tokens[i + 1] === 'cp' || tokens[i + 1] === 'mate')) {
      const type = tokens[i + 1] as 'cp' | 'mate';
      const value = Number(tokens[i + 2]);
      i += 2;
      if (Number.isFinite(value)) info.score = { type, value };
      const next = tokens[i + 1];
      if (next === 'lowerbound' || next === 'upperbound') {
        info.bound = true;
        i += 1;
      }
    } else if (token === 'pv') {
      info.pv = tokens.slice(i + 1);
      break;
    }
  }
  if (info.score === undefined && info.pv === undefined) return null;
  return info;
}

export function parseBestMoveLine(raw: string): { bestMove: string | null; ponder: string | null } | null {
  const line = raw.trim();
  if (!line.startsWith('bestmove')) return null;
  const tokens = line.split(/\s+/);
  const rawMove = tokens[1];
  const bestMove = !rawMove || rawMove === '(none)' || rawMove === '0000' ? null : rawMove;
  const ponderIndex = tokens.indexOf('ponder');
  const ponder = ponderIndex >= 0 ? (tokens[ponderIndex + 1] ?? null) : null;
  return { bestMove, ponder };
}
