import type { CSSProperties } from 'react';
import type { PieceRenderObject } from 'react-chessboard';

type PieceProps = { fill?: string; square?: string; svgStyle?: CSSProperties };

function makePiece(color: 'w' | 'b', type: string, toppledSquare: string | null) {
  return function BoardPiece({ square }: PieceProps = {}) {
    return (
      <svg
        viewBox="0 0 48 48"
        width="100%"
        height="100%"
        className={`board-piece ${color}${square && square === toppledSquare ? ' toppled' : ''}`}
        aria-hidden="true"
        focusable="false"
      >
        <use href={`#cs-p-${type}`} />
      </svg>
    );
  };
}

/** Custom piece set factory with an optional toppled king (checkmate finale). */
export function makePieceSet(toppledSquare: string | null = null): PieceRenderObject {
  return {
    wP: makePiece('w', 'p', toppledSquare),
    wR: makePiece('w', 'r', toppledSquare),
    wN: makePiece('w', 'n', toppledSquare),
    wB: makePiece('w', 'b', toppledSquare),
    wQ: makePiece('w', 'q', toppledSquare),
    wK: makePiece('w', 'k', toppledSquare),
    bP: makePiece('b', 'p', toppledSquare),
    bR: makePiece('b', 'r', toppledSquare),
    bN: makePiece('b', 'n', toppledSquare),
    bB: makePiece('b', 'b', toppledSquare),
    bQ: makePiece('b', 'q', toppledSquare),
    bK: makePiece('b', 'k', toppledSquare),
  };
}
