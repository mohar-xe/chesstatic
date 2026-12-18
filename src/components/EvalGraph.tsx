import { useMemo, useRef } from 'react';
import { clamp, winProbabilityWhite, type WhiteEval } from '../chess/review';
import { useElementWidth } from '../hooks/useElementWidth';

type Props = {
  /** One entry per position (null = not evaluated yet). */
  evals: (WhiteEval | null)[];
  /** Position index to highlight, or null for none. */
  selectedPosition: number | null;
  onSelectPosition?: (position: number) => void;
  height?: number;
};

/**
 * White's win probability across the game (white area = White is winning).
 * Click a point to jump to that position.
 */
export function EvalGraph({ evals, selectedPosition, onSelectPosition, height = 120 }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(containerRef, 520);
  const padY = 8;
  const n = evals.length;

  const geometry = useMemo(() => {
    const x = (index: number) => (n <= 1 ? width / 2 : (index / (n - 1)) * width);
    const y = (winPct: number) => padY + (1 - winPct / 100) * (height - padY * 2);
    const points: { index: number; px: number; py: number }[] = [];
    for (let i = 0; i < n; i++) {
      const ev = evals[i];
      if (!ev) break; // analysis fills strictly left to right
      points.push({ index: i, px: x(i), py: y(winProbabilityWhite(ev)) });
    }
    return { x, y, points };
  }, [evals, n, width, height]);

  const { points, y } = geometry;
  const last = points[points.length - 1];
  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.px.toFixed(1)} ${p.py.toFixed(1)}`).join(' ');
  const areaPath =
    points.length > 0 && last
      ? `${linePath} L ${last.px.toFixed(1)} ${height} L ${points[0].px.toFixed(1)} ${height} Z`
      : '';
  const gradientId = 'eval-graph-grad';

  const handleClick = (event: React.MouseEvent<SVGSVGElement>) => {
    if (!onSelectPosition || n === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (event.clientX - rect.left) / rect.width;
    onSelectPosition(clamp(Math.round(ratio * (n - 1)), 0, n - 1));
  };

  const selectedPoint =
    selectedPosition !== null && selectedPosition >= 0 && selectedPosition < n && evals[selectedPosition]
      ? { px: geometry.x(selectedPosition), py: y(winProbabilityWhite(evals[selectedPosition] as WhiteEval)) }
      : null;

  return (
    <div className="evalgraph" ref={containerRef} style={{ height }}>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        onClick={handleClick}
        className={onSelectPosition ? 'clickable' : undefined}
        role="img"
        aria-label="Evaluation graph"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#e2e8f0" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#e2e8f0" stopOpacity="0.04" />
          </linearGradient>
        </defs>
        <rect x={0} y={0} width={width} height={height} fill="#0b1222" />
        <line x1={0} x2={width} y1={y(50)} y2={y(50)} stroke="#334155" strokeDasharray="4 4" strokeWidth={1} />
        {areaPath && <path d={areaPath} fill={`url(#${gradientId})`} />}
        {linePath && <path d={linePath} fill="none" stroke="#e2e8f0" strokeWidth={1.75} strokeLinejoin="round" />}
        {selectedPoint && (
          <>
            <line
              x1={selectedPoint.px}
              x2={selectedPoint.px}
              y1={0}
              y2={height}
              stroke="#a78bfa"
              strokeWidth={1.5}
              strokeOpacity={0.85}
            />
            <circle cx={selectedPoint.px} cy={selectedPoint.py} r={4.5} fill="#a78bfa" stroke="#0b1222" strokeWidth={2} />
          </>
        )}
      </svg>
    </div>
  );
}
