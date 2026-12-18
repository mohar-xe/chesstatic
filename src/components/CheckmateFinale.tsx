import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

type Props = {
  /** Square of the mated king, e.g. "e1". */
  kingSquare: string;
  orientation: 'white' | 'black';
  /** SAN of the mating move, without the move number. */
  san: string;
  /** Zero-based ply index of the mating move. */
  ply: number;
  winner: 'White' | 'Black';
  result: string;
  onDismiss: () => void;
  /** Optional action shown in Play to analyse the finished game. */
  onReviewGame?: () => void;
};

const COLORS = [
  'var(--primary)',
  'var(--c-brilliant)',
  'var(--c-great)',
  'var(--c-inacc)',
  'var(--c-blunder)',
  'var(--c-best)',
];

function squareCenter(square: string, orientation: 'white' | 'black') {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  if (orientation === 'white') {
    return { x: ((file + 0.5) / 8) * 100, y: ((7 - rank + 0.5) / 8) * 100 };
  }
  return { x: ((7 - file + 0.5) / 8) * 100, y: ((rank + 0.5) / 8) * 100 };
}

/** Small deterministic PRNG so confetti stays stable across re-renders. */
function makeRandom(seed: number) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) | 0;
    let t = Math.imul(value ^ (value >>> 15), 1 | value);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Checkmate celebration: dims the board around the mated king, topples it,
 * fires rings + confetti and shows a result banner. Purely presentational —
 * the parent decides when it is mounted.
 */
export function CheckmateFinale({
  kingSquare,
  orientation,
  san,
  ply,
  winner,
  result,
  onDismiss,
  onReviewGame,
}: Props) {
  const [run, setRun] = useState(0);
  const [shownToken, setShownToken] = useState('');
  const layerRef = useRef<HTMLDivElement>(null);
  const king = squareCenter(kingSquare, orientation);
  const token = `${run}|${kingSquare}|${orientation}`;
  const banner = shownToken === token;

  // Reveal the banner after the opening beat; a new run/token hides it
  // immediately and re-pops it once the timer fires.
  useEffect(() => {
    const timer = setTimeout(() => setShownToken(token), 380);
    return () => clearTimeout(timer);
  }, [token]);

  // If the board is scrolled out of view (e.g. navigating from the move list
  // or key moments), bring it back so the celebration is actually visible.
  useEffect(() => {
    const frame = layerRef.current?.closest<HTMLElement>('.board-frame');
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    if (rect.top < 72 || rect.top + rect.height > window.innerHeight - 12) {
      frame.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, []);

  const rings = useMemo(
    () => Array.from({ length: 3 }, (_, index) => ({ id: `${run}-${index}`, delay: index * 0.18 })),
    [run],
  );

  const confetti = useMemo(() => {
    const rand = makeRandom(run * 7919 + Math.round(king.x * 100) * 31 + Math.round(king.y * 100));
    const rnd = (min: number, max: number) => min + rand() * (max - min);
    return Array.from({ length: 38 }, (_, index) => {
      const size = rnd(5, 10);
      return {
        id: `${run}-${index}`,
        style: {
          left: `${king.x}%`,
          top: `${king.y}%`,
          width: `${size}px`,
          height: `${size * (rand() < 0.5 ? 1 : 0.55)}px`,
          background: COLORS[index % COLORS.length],
          borderRadius: rand() < 0.4 ? '50%' : '2px',
          '--dx': `${rnd(-150, 150)}px`,
          '--up': `${rnd(-160, -60)}px`,
          '--fall': `${rnd(140, 300)}px`,
          '--rot': `${rnd(-540, 540)}deg`,
          '--dur': `${rnd(1.1, 1.7)}s`,
          '--cd': `${rnd(0, 0.15)}s`,
        } as CSSProperties,
      };
    });
  }, [run, king.x, king.y]);

  const moveLabel = `${Math.floor(ply / 2) + 1}${ply % 2 === 0 ? '.' : '...'} ${san}`;

  return (
    <div
      ref={layerRef}
      className="mate-layer"
      style={{ '--kx': `${king.x}%`, '--ky': `${king.y}%` } as CSSProperties}
    >
      <div className="mate-scrim" />
      <div
        className="mate-sq"
        style={{
          left: `${king.x - 6.25}%`,
          top: `${king.y - 6.25}%`,
          width: '12.5%',
          height: '12.5%',
        }}
      />
      {rings.map((ring) => (
        <span
          key={ring.id}
          className="mate-ring"
          style={{ left: `${king.x}%`, top: `${king.y}%`, animationDelay: `${ring.delay}s` }}
        />
      ))}
      {confetti.map((piece) => (
        <span key={piece.id} className="confetto" style={piece.style} />
      ))}
      <div
        className={`mate-banner${banner ? ' show' : ''}`}
        role="alertdialog"
        aria-label={`Checkmate — ${winner} wins`}
      >
        <button
          type="button"
          className="icon-btn ripple mate-close"
          aria-label="Dismiss checkmate"
          onClick={onDismiss}
        >
          <span className="msr" aria-hidden="true">
            close
          </span>
        </button>
        <div className="mate-icon">
          <span className="msr fill" aria-hidden="true">
            emoji_events
          </span>
        </div>
        <div className="mate-title">Checkmate</div>
        <div className="mate-result">
          <span className="mate-score mono">{result.replace('-', '–')}</span>
          {winner} wins
        </div>
        <div className="mate-move mono">{moveLabel}</div>
        <div className="mate-actions">
          <button type="button" className="btn-text ripple" onClick={() => setRun((value) => value + 1)}>
            <span className="msr" aria-hidden="true">
              replay
            </span>
            Replay
          </button>
          {onReviewGame && (
            <button type="button" className="btn-text ripple" onClick={onReviewGame}>
              <span className="msr" aria-hidden="true">
                query_stats
              </span>
              Review game
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
