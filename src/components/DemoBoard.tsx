import { useEffect, useMemo, useState } from 'react';
import { BoardArea } from './BoardArea';
import { SquareBadge } from './SquareBadge';
import { SAMPLE_PGN, importPgn } from '../chess/game';
import type { Classification } from '../chess/review';

type DemoMove = {
  ply: number;
  san: string;
  from: string;
  to: string;
  classification: Classification;
};

type DemoAnalysis = {
  label?: string;
  moves: DemoMove[];
};

const STEP_MS = 1000;
const START_MS = 700;
const RESTART_MS = 2600;

function isClassification(value: unknown): value is Classification {
  return typeof value === 'string';
}

function parseAnalysis(value: unknown): DemoAnalysis | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as { label?: unknown; moves?: unknown };
  if (!Array.isArray(raw.moves)) return null;
  const moves: DemoMove[] = [];
  for (const entry of raw.moves) {
    if (!entry || typeof entry !== 'object') continue;
    const move = entry as Record<string, unknown>;
    if (
      typeof move.ply !== 'number' ||
      typeof move.san !== 'string' ||
      typeof move.from !== 'string' ||
      typeof move.to !== 'string' ||
      !isClassification(move.classification)
    ) {
      continue;
    }
    moves.push({
      ply: move.ply,
      san: move.san,
      from: move.from,
      to: move.to,
      classification: move.classification,
    });
  }
  if (moves.length === 0) return null;
  return { label: typeof raw.label === 'string' ? raw.label : undefined, moves };
}

/**
 * Decorative lobby board that replays the pre-analysed Morphy Opera Game and
 * shows the same classification coin as Game Review. The analysis JSON is
 * precomputed at build time (npm run demo:analysis), so no engine runs here.
 */
export function DemoBoard() {
  const run = useMemo(() => {
    try {
      return importPgn(SAMPLE_PGN);
    } catch {
      return null;
    }
  }, []);
  const [analysis, setAnalysis] = useState<DemoAnalysis | null>(null);
  const [ply, setPly] = useState(-1);

  useEffect(() => {
    let cancelled = false;
    const base = import.meta.env.BASE_URL || '/';
    void fetch(`${base}demo/opera-analysis.json`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data: unknown) => {
        if (cancelled) return;
        const parsed = parseAnalysis(data);
        if (parsed) setAnalysis(parsed);
      })
      .catch(() => {
        // The board still replays the moves, just without classification coins.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const total = run?.moves.length ?? 0;

  useEffect(() => {
    if (total === 0) return;
    const atEnd = ply >= total - 1;
    const delay = ply < 0 ? START_MS : atEnd ? RESTART_MS : STEP_MS;
    const timer = setTimeout(() => setPly(atEnd ? -1 : ply + 1), delay);
    return () => clearTimeout(timer);
  }, [ply, total]);

  if (!run) return null;

  const move = ply >= 0 ? run.moves[ply] : null;
  const fen = move ? run.fens[ply + 1] : run.fens[0];
  const badge = move ? analysis?.moves.find((entry) => entry.ply === ply) ?? null : null;
  const moveText = move
    ? `${Math.floor(ply / 2) + 1}${ply % 2 === 0 ? '.' : '…'} ${move.san}`
    : '';

  return (
    <figure className="demo-board">
      <div className="board-wrap">
        <BoardArea
          fen={fen}
          orientation="white"
          lastMove={move ? { from: move.from, to: move.to } : null}
        />
        <SquareBadge
          square={badge ? badge.to : null}
          classification={badge ? badge.classification : null}
          orientation="white"
          ply={ply}
        />
      </div>
      <figcaption className="demo-caption">
        <span className="msr" aria-hidden="true">
          auto_awesome
        </span>
        <span className="demo-caption-title">
          {analysis?.label ?? 'Morphy — Opera Game, Paris 1858'}
        </span>
        <span className="spacer" />
        {moveText && <span className="demo-caption-move">{moveText}</span>}
      </figcaption>
    </figure>
  );
}
