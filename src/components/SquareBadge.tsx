import { useEffect, useRef, type CSSProperties } from 'react';
import type { Classification } from '../chess/review';
import { CLASSIFICATION_META } from './classification';

type Props = {
  /** Destination square of the selected move ("d3"); null hides the badge. */
  square: string | null;
  classification: Classification | null;
  orientation: 'white' | 'black';
  /** Selected ply — changing it replays the landing pop. */
  ply: number;
};

/**
 * Anchor on the destination square's top-right corner vertex (rotated 180°
 * when the board is flipped, just like the physical corner would be), clamped
 * so the coin never spills off the board edge.
 */
function badgePosition(square: string, orientation: 'white' | 'black') {
  if (!/^[a-h][1-8]$/.test(square)) return null;
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]);
  let x = ((file + 1) / 8) * 100;
  let y = ((8 - rank) / 8) * 100;
  if (orientation === 'black') {
    x = 100 - x;
    y = 100 - y;
  }
  return {
    x: Math.max(3.6, Math.min(96.4, x)),
    y: Math.max(3.6, Math.min(96.4, y)),
  };
}

/**
 * On-board move coin (review): follows the selected move's destination square
 * with a spring slide, vivid classification colour, glyph and landing pop.
 * Rendered as a child of `.board-wrap` (position: relative).
 */
export function SquareBadge({ square, classification, orientation, ply }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const lastKey = useRef('');
  const pos = square ? badgePosition(square, orientation) : null;

  // Keep the coin proportional to the square at any viewport size.
  useEffect(() => {
    const badge = ref.current;
    const wrap = badge?.parentElement;
    if (!badge || !wrap) return;
    const apply = (width: number) => {
      if (!width) return;
      const sq = width / 8;
      badge.style.setProperty('--bw', `${sq * 0.56}px`);
      badge.style.setProperty('--bf', `${sq * 0.34}px`);
    };
    apply(wrap.clientWidth);
    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width) apply(width);
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  // Landing pop on every newly selected move (and when the board flips).
  useEffect(() => {
    const badge = ref.current;
    if (!badge) return;
    if (!square) {
      lastKey.current = '';
      return;
    }
    const key = `${ply}|${square}|${orientation}|${classification ?? ''}`;
    if (lastKey.current === key) return;
    lastKey.current = key;
    badge.classList.remove('land');
    void badge.offsetWidth;
    badge.classList.add('land');
  }, [square, ply, orientation, classification]);

  const style: CSSProperties = {
    display: pos ? 'grid' : 'none',
    left: pos ? `${pos.x}%` : undefined,
    top: pos ? `${pos.y}%` : undefined,
  };

  return (
    <div
      ref={ref}
      className={`sq-badge ${classification ?? 'forced'}`}
      style={style}
      aria-hidden="true"
    >
      {classification ? CLASSIFICATION_META[classification].symbol : ''}
    </div>
  );
}
