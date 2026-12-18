import { useEffect, useMemo, useRef, type CSSProperties } from 'react';
import type { Classification } from '../chess/review';
import { CLASSIFICATION_META } from './classification';

export type MoveListItem = {
  san: string;
  classification?: Classification;
};

type Props = {
  moves: MoveListItem[];
  /** Selected ply (0-based within this list), or null. */
  selected?: number | null;
  onSelect?: (ply: number) => void;
  maxHeight?: number;
  emptyMessage?: string;
};

export function MoveList({ moves, selected = null, onSelect, maxHeight = 320, emptyMessage = 'No moves yet.' }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => {
    const result: { number: number; white?: { item: MoveListItem; ply: number }; black?: { item: MoveListItem; ply: number } }[] = [];
    for (let i = 0; i < moves.length; i += 2) {
      result.push({
        number: i / 2 + 1,
        white: { item: moves[i], ply: i },
        black: i + 1 < moves.length ? { item: moves[i + 1], ply: i + 1 } : undefined,
      });
    }
    return result;
  }, [moves]);

  useEffect(() => {
    if (selected === null) return;
    const container = scrollRef.current;
    if (!container) return;
    const active = container.querySelector<HTMLElement>('[data-selected="true"]');
    if (!active) return;
    // Scroll only the move list, not the page.
    const top = active.offsetTop;
    const height = active.offsetHeight;
    if (top < container.scrollTop + 8) container.scrollTop = Math.max(0, top - 8);
    else if (top + height > container.scrollTop + container.clientHeight - 8) {
      container.scrollTop = top + height - container.clientHeight + 8;
    }
  }, [selected, moves.length]);

  if (moves.length === 0) {
    return <p className="muted small move-list-empty">{emptyMessage}</p>;
  }

  const renderMove = (entry: { item: MoveListItem; ply: number } | undefined) => {
    if (!entry) return <span className="move-cell" />;
    const isSelected = selected === entry.ply;
    const classification = entry.item.classification;
    const meta = classification ? CLASSIFICATION_META[classification] : null;
    const content = <span className="san">{entry.item.san}</span>;
    const cell = onSelect ? (
      <button
        type="button"
        className={`move move-button ripple${isSelected ? ' sel selected' : ''}`}
        data-selected={isSelected}
        onClick={() => onSelect(entry.ply)}
      >
        {content}
      </button>
    ) : (
      <span className={`move move-static${isSelected ? ' sel' : ''}`} data-selected={isSelected}>
        {content}
      </span>
    );

    if (!classification || !meta) return cell;

    return (
      <span
        className={`move-box mc-${classification}${isSelected ? ' sel-box' : ''}`}
        data-ply={entry.ply}
      >
        {cell}
        <span
          className="corner-badge"
          style={{ '--bi': entry.ply } as CSSProperties}
          aria-hidden="true"
        >
          {meta.symbol}
        </span>
      </span>
    );
  };

  return (
    <div className="move-list" ref={scrollRef} style={{ maxHeight }}>
      {rows.map((row) => (
        <div className="mrow" key={row.number}>
          <span className="mnum">{row.number}.</span>
          {renderMove(row.white)}
          {renderMove(row.black)}
        </div>
      ))}
    </div>
  );
}
