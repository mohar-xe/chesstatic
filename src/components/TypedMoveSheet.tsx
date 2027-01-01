import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { BlindMoveInput } from './BlindMoveInput';

export type TypedMoveSheetProps = {
  fen: string;
  active: boolean;
  onMove: (from: string, to: string, promotion?: string) => boolean;
  onClose: () => void;
  /** Optional transcript to seed the field (e.g. after "Type move instead"). */
  initialQuery?: string;
  inactiveHint?: string;
  title?: string;
};

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Shared typed-move sheet for board-visible modes. Reuses the blindfold
 * resolver/input so typing and voice share the same legal-move matching, and
 * only plays a move when the player chooses a suggestion or presses Enter.
 */
export function TypedMoveSheet({
  fen,
  active,
  onMove,
  onClose,
  initialQuery,
  inactiveHint,
  title = 'Type a move',
}: TypedMoveSheetProps) {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      const target = previousFocusRef.current;
      if (target && document.contains(target)) target.focus();
    };
  }, []);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const root = dialogRef.current;
    if (!root) return;
    const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === root)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="scrim open typed-move-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="dialog typed-move-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div className="dialog-head">
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="icon-btn compact ripple"
            onClick={onClose}
            aria-label="Close typed move entry"
          >
            <span className="msr" aria-hidden="true">
              close
            </span>
          </button>
        </div>
        <p id={descId} className="typed-move-desc">
          Choose a legal suggestion, or type SAN/UCI notation and press Enter. Nothing is played until you
          select a move.
        </p>
        <BlindMoveInput
          key={`${fen}:${initialQuery ?? ''}`}
          fen={fen}
          active={active}
          onMove={(from, to, promotion) => {
            const applied = onMove(from, to, promotion);
            if (applied) onClose();
            return applied;
          }}
          inactiveHint={inactiveHint}
          initialQuery={initialQuery}
        />
      </div>
    </div>
  );
}
