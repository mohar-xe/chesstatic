import type { CSSProperties } from 'react';
import type { PieceRenderObject } from 'react-chessboard';

type PieceProps = { fill?: string; square?: string; svgStyle?: CSSProperties };

function makePiece(color: 'w' | 'b', type: string, toppledSquare: string | null, toppleLeft: boolean) {
  return function BoardPiece({ square }: PieceProps = {}) {
    const isToppled = Boolean(square && square === toppledSquare);
    return (
      <svg
        viewBox="0 0 48 48"
        width="100%"
        height="100%"
        className={`board-piece ${color}${isToppled ? ` toppled${toppleLeft ? ' topple-left' : ''}` : ''}`}
        aria-hidden="true"
        focusable="false"
      >
        <use href={`#cs-p-${type}`} />
      </svg>
    );
  };
}

/** Custom piece set factory with an optional toppled king (checkmate finale). */
export function makePieceSet(toppledSquare: string | null = null, toppleLeft = false): PieceRenderObject {
  return {
    wP: makePiece('w', 'p', toppledSquare, toppleLeft),
    wR: makePiece('w', 'r', toppledSquare, toppleLeft),
    wN: makePiece('w', 'n', toppledSquare, toppleLeft),
    wB: makePiece('w', 'b', toppledSquare, toppleLeft),
    wQ: makePiece('w', 'q', toppledSquare, toppleLeft),
    wK: makePiece('w', 'k', toppledSquare, toppleLeft),
    bP: makePiece('b', 'p', toppledSquare, toppleLeft),
    bR: makePiece('b', 'r', toppledSquare, toppleLeft),
    bN: makePiece('b', 'n', toppledSquare, toppleLeft),
    bB: makePiece('b', 'b', toppledSquare, toppleLeft),
    bQ: makePiece('b', 'q', toppledSquare, toppleLeft),
    bK: makePiece('b', 'k', toppledSquare, toppleLeft),
  };
}
