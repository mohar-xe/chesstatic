import { useMemo } from 'react';
import { clamp, winProbabilityWhite, type WhiteEval } from '../chess/review';

type Props = {
  /** One entry per position (null = not evaluated yet). */
  evals: (WhiteEval | null)[];
  /** Position index to highlight, or null for none. */
  selectedPosition: number | null;
  onSelectPosition?: (position: number) => void;
};

const W = 640;
const H = 160;
const PAD = 8;

/**
 * White's win probability across the game (line rises when White is winning).
 * Reference-style chart: gradient area, dashed mid-line, move ticks and a
 * movable marker. Click or drag anywhere to jump to that position.
 */
export function EvalGraph({ evals, selectedPosition, onSelectPosition }: Props) {
  const n = evals.length;

  const geometry = useMemo(() => {
    const x = (index: number) => (n <= 1 ? W / 2 : (index / (n - 1)) * W);
    const y = (winPct: number) => PAD + (1 - winPct / 100) * (H - PAD * 2);
    const points: { index: number; px: number; py: number }[] = [];
    for (let i = 0; i < n; i++) {
      const ev = evals[i];
      if (!ev) break; // analysis fills strictly left to right
      points.push({ index: i, px: x(i), py: y(winProbabilityWhite(ev)) });
    }
    return { x, y, points };
  }, [evals, n]);

  const { points, y } = geometry;

  // Smooth cubic path through the evaluated points.
  let linePath = '';
  if (points.length > 0) {
    linePath = `M${points[0].px.toFixed(1)},${points[0].py.toFixed(1)}`;
    if (points.length === 1) {
      // A single point: draw a flat stub so something is visible.
      linePath += `L${(points[0].px + 1).toFixed(1)},${points[0].py.toFixed(1)}`;
    }
    for (let i = 0; i < points.length - 1; i++) {
      const p0 = points[Math.max(0, i - 1)];
      const p1 = points[i];
      const p2 = points[i + 1];
      const p3 = points[Math.min(points.length - 1, i + 2)];
      const c1x = p1.px + (p2.px - p0.px) / 6;
      const c1y = p1.py + (p2.py - p0.py) / 6;
      const c2x = p2.px - (p3.px - p1.px) / 6;
      const c2y = p2.py - (p3.py - p1.py) / 6;
      linePath += `C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2.px.toFixed(1)},${p2.py.toFixed(1)}`;
    }
  }

  const last = points[points.length - 1];
  const first = points[0];
  const areaPath =
    points.length > 1 && last && first
      ? `${linePath}L${last.px.toFixed(1)},${H}L${first.px.toFixed(1)},${H}Z`
      : '';

  const selectedEval =
    selectedPosition !== null && selectedPosition >= 0 && selectedPosition < n ? evals[selectedPosition] : null;
  const selectedPoint =
    selectedEval && n > 0
      ? {
          xPct: (geometry.x(selectedPosition as number) / W) * 100,
          yPct: (y(winProbabilityWhite(selectedEval)) / H) * 100,
        }
      : null;

  const indexFromClientX = (clientX: number, rect: DOMRect): number => {
    if (rect.width <= 0 || n <= 1) return 0;
    return clamp(Math.round(((clientX - rect.left) / rect.width) * (n - 1)), 0, n - 1);
  };

  const handlePointer = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!onSelectPosition || n === 0) return;
    onSelectPosition(indexFromClientX(event.clientX, event.currentTarget.getBoundingClientRect()));
  };

  // Move-number ticks every 4 full moves.
  const ticks: { index: number; label: number }[] = [];
  for (let i = 1; i < n; i += 2) {
    const moveNo = Math.ceil(i / 2);
    if ((moveNo - 1) % 4 === 0 || i === n - 1) {
      if (ticks.length === 0 || moveNo !== ticks[ticks.length - 1].label) ticks.push({ index: i, label: moveNo });
    }
  }

  return (
    <div className="graph-wrap">
      <div
        className={`chart evalgraph${onSelectPosition ? ' clickable' : ''}`}
        onPointerDown={(event) => {
          if (!onSelectPosition) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          handlePointer(event);
        }}
        onPointerMove={(event) => {
          if (onSelectPosition && event.buttons) handlePointer(event);
        }}
      >
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Evaluation graph">
          <defs>
            <linearGradient id="eval-graph-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.3" />
              <stop offset="100%" stopColor="var(--primary)" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <line className="g-grid" x1="0" y1={PAD + 0.25 * (H - PAD * 2)} x2={W} y2={PAD + 0.25 * (H - PAD * 2)} />
          <line className="g-grid" x1="0" y1={PAD + 0.75 * (H - PAD * 2)} x2={W} y2={PAD + 0.75 * (H - PAD * 2)} />
          <line className="g-mid" x1="0" y1={y(50)} x2={W} y2={y(50)} vectorEffect="non-scaling-stroke" />
          {areaPath && <path className="g-area" d={areaPath} fill="url(#eval-graph-grad)" />}
          {linePath && (
            <path className="g-line" d={linePath} fill="none" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
          )}
        </svg>
        {selectedPoint && (
          <>
            <div className="g-guide" style={{ left: `${selectedPoint.xPct}%` }} />
            <div className="g-marker" style={{ left: `${selectedPoint.xPct}%`, top: `${selectedPoint.yPct}%` }} />
          </>
        )}
      </div>
      <div className="g-ticks" aria-hidden="true">
        {ticks.map((tick) => (
          <span key={tick.index} style={{ left: `${(tick.index / Math.max(1, n - 1)) * 100}%` }}>
            {tick.label}
          </span>
        ))}
      </div>
    </div>
  );
}
