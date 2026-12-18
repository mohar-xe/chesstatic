import type { CSSProperties } from 'react';
import type { PieceRenderObject } from 'react-chessboard';

/**
 * Custom rounded piece set (matches the Material 3 redesign). Symbols are
 * rendered once by <PieceDefs /> and referenced with <use>. Colours come from
 * CSS custom properties on `.board-piece.w` / `.board-piece.b`.
 */
export function PieceDefs() {
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true" focusable="false">
      <defs>
        <symbol id="cs-p-p" viewBox="0 0 48 48">
          <g fill="var(--fill)" stroke="var(--stroke)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
            <circle cx="24" cy="14.5" r="5.8" />
            <path d="M24 19.5c-4.6 2.6-7.4 7.2-8 13.5h16c-.6-6.3-3.4-10.9-8-13.5Z" />
            <rect x="12.5" y="33" width="23" height="6" rx="3" />
          </g>
        </symbol>
        <symbol id="cs-p-r" viewBox="0 0 48 48">
          <g fill="var(--fill)" stroke="var(--stroke)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
            <path d="M13.5 8h5.2v4.2h3.6V8h3.4v4.2h3.6V8h5.2v8.2l-3.2 3.2v9.4l3.2 4.2v3H13.5v-3l3.2-4.2v-9.4l-3.2-3.2Z" />
            <rect x="11.5" y="36" width="25" height="5.5" rx="2.75" />
            <path d="M16.7 28.8h14.6M16.7 19.4h14.6" fill="none" strokeWidth="1.5" opacity=".5" />
          </g>
        </symbol>
        <symbol id="cs-p-n" viewBox="0 0 48 48">
          <g fill="var(--fill)" stroke="var(--stroke)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
            <path d="M34.5 39V25.5C34.5 16 29.8 9.6 22.3 9.1L20.6 5.4l-2.5 4.2c-2 1.6-3.5 4-4.5 6.5-1.4 3-3.9 5.5-5.4 7.5-1.2 1.7-.7 3.5 1 4 2 .6 3.5-.5 5-1 2.5-.9 4.5-.5 5.5 1 1 1.5 0 3-2 4.5-2.5 2-3.5 4-3.5 6.9Z" />
            <rect x="11.5" y="38.5" width="25" height="5.5" rx="2.75" />
            <circle cx="15.8" cy="16.8" r="1.5" fill="var(--detail)" stroke="none" />
            <path d="M28 12.5c3.4 2.6 5.3 7 5.3 12.5" fill="none" stroke="var(--detail)" strokeWidth="1.5" opacity=".45" />
          </g>
        </symbol>
        <symbol id="cs-p-b" viewBox="0 0 48 48">
          <g fill="var(--fill)" stroke="var(--stroke)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
            <circle cx="24" cy="6.5" r="2.3" />
            <path d="M24 9.5c4.8 4.6 7.6 8.8 7.6 12.9a7.6 7.6 0 0 1-15.2 0c0-4.1 2.8-8.3 7.6-12.9Z" />
            <path d="M21.5 20.5l5-5" fill="none" stroke="var(--detail)" strokeWidth="1.8" />
            <rect x="16.5" y="29.5" width="15" height="3.6" rx="1.8" />
            <path d="M18.5 33.1 16.5 36.5h15l-2-3.4Z" />
            <rect x="12" y="36.5" width="24" height="5" rx="2.5" />
          </g>
        </symbol>
        <symbol id="cs-p-q" viewBox="0 0 48 48">
          <g fill="var(--fill)" stroke="var(--stroke)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
            <path d="M13.8 23 11.4 11 15 19 17.4 8 20.8 17 24 6.8 27.2 17 30.6 8 33 19 36.6 11 34.2 23 32.4 31.5H15.6Z" />
            <circle cx="11.4" cy="9.4" r="2.1" />
            <circle cx="17.4" cy="6.4" r="2.1" />
            <circle cx="24" cy="5" r="2.1" />
            <circle cx="30.6" cy="6.4" r="2.1" />
            <circle cx="36.6" cy="9.4" r="2.1" />
            <rect x="15" y="31.5" width="18" height="3.4" rx="1.7" />
            <path d="M16.5 34.9 15 37.5h18l-1.5-2.6Z" />
            <rect x="12" y="37.5" width="24" height="4.8" rx="2.4" />
          </g>
        </symbol>
        <symbol id="cs-p-k" viewBox="0 0 48 48">
          <g fill="var(--fill)" stroke="var(--stroke)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
            <path d="M22.6 4h2.8v3h3v2.8h-3v3h-2.8v-3h-3V7h3Z" strokeWidth="1.6" />
            <path d="M17.2 31.5c-4.2-4.6-5.7-9.6-3.1-13.1 2.2-3 6.6-3.3 9.9-.5 3.3-2.8 7.7-2.5 9.9.5 2.6 3.5 1.1 8.5-3.1 13.1Z" />
            <path d="M24 18.5v12.5" fill="none" stroke="var(--detail)" strokeWidth="1.5" opacity=".45" />
            <rect x="15.4" y="31.5" width="17.2" height="3.4" rx="1.7" />
            <path d="M16.8 34.9 15.4 37.5h17.2l-1.4-2.6Z" />
            <rect x="12" y="37.5" width="24" height="4.8" rx="2.4" />
          </g>
        </symbol>
      </defs>
    </svg>
  );
}

type PieceProps = { fill?: string; square?: string; svgStyle?: CSSProperties };

function makePiece(color: 'w' | 'b', type: string) {
  return function BoardPiece({ svgStyle }: PieceProps = {}) {
    return (
      <svg
        viewBox="0 0 48 48"
        width="100%"
        height="100%"
        className={`board-piece ${color}`}
        style={svgStyle}
        aria-hidden="true"
        focusable="false"
      >
        <use href={`#cs-p-${type}`} />
      </svg>
    );
  };
}

export const CUSTOM_PIECES: PieceRenderObject = {
  wP: makePiece('w', 'p'),
  wR: makePiece('w', 'r'),
  wN: makePiece('w', 'n'),
  wB: makePiece('w', 'b'),
  wQ: makePiece('w', 'q'),
  wK: makePiece('w', 'k'),
  bP: makePiece('b', 'p'),
  bR: makePiece('b', 'r'),
  bN: makePiece('b', 'n'),
  bB: makePiece('b', 'b'),
  bQ: makePiece('b', 'q'),
  bK: makePiece('b', 'k'),
};

/** Small decorative piece used in player strips (king of the given side). */
export function MiniPiece({ color, type = 'k' }: { color: 'w' | 'b'; type?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={`mini-piece ${color}`} aria-hidden="true" focusable="false">
      <use href={`#cs-p-${type}`} />
    </svg>
  );
}
