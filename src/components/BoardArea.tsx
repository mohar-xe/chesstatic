import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  Chessboard,
  type Arrow,
  type PieceDropHandlerArgs,
  type SquareHandlerArgs,
} from 'react-chessboard';
import { Chess, type Square } from 'chess.js';

export type BoardMoveHandler = (from: string, to: string, promotion?: string) => boolean;

type Props = {
  fen: string;
  orientation: 'white' | 'black';
  interactive?: boolean;
  /** Which side may be moved. Defaults to the side to move. */
  movableColor?: 'w' | 'b';
  onMove?: BoardMoveHandler;
  lastMove?: { from: string; to: string } | null;
  arrows?: Arrow[];
};

const LIGHT_SQUARE = '#e8edf8';
const DARK_SQUARE = '#7285b8';

const PROMOTION_GLYPHS: Record<'w' | 'b', Record<string, string>> = {
  w: { q: '♕', r: '♖', b: '♗', n: '♘' },
  b: { q: '♛', r: '♜', b: '♝', n: '♞' },
};

function findKingSquare(chess: Chess, color: 'w' | 'b'): string | null {
  for (const row of chess.board()) {
    for (const cell of row) {
      if (cell && cell.type === 'k' && cell.color === color) return cell.square;
    }
  }
  return null;
}

function pieceColor(pieceType: string | undefined): 'w' | 'b' | null {
  const first = pieceType?.[0];
  return first === 'w' || first === 'b' ? first : null;
}

export function BoardArea({
  fen,
  orientation,
  interactive = false,
  movableColor,
  onMove,
  lastMove = null,
  arrows,
}: Props) {
  const [selected, setSelected] = useState<string | null>(null);
  const [targets, setTargets] = useState<string[]>([]);
  const [pendingPromotion, setPendingPromotion] = useState<{ from: string; to: string } | null>(null);

  const chess = useMemo(() => {
    try {
      return new Chess(fen);
    } catch {
      return null;
    }
  }, [fen]);

  useEffect(() => {
    setSelected(null);
    setTargets([]);
    setPendingPromotion(null);
  }, [fen]);

  const turn = chess?.turn() ?? 'w';
  const movable: 'w' | 'b' = movableColor ?? turn;

  const squareStyles = useMemo(() => {
    const styles: Record<string, CSSProperties> = {};
    if (!chess) return styles;

    if (lastMove) {
      styles[lastMove.from] = { backgroundColor: 'rgba(250, 204, 21, 0.36)' };
      styles[lastMove.to] = { backgroundColor: 'rgba(250, 204, 21, 0.36)' };
    }
    if (chess.inCheck()) {
      const kingSquare = findKingSquare(chess, chess.turn());
      if (kingSquare) {
        styles[kingSquare] = {
          background:
            'radial-gradient(circle, rgba(248,113,113,0.95) 0%, rgba(248,113,113,0.5) 42%, rgba(248,113,113,0) 72%)',
        };
      }
    }
    if (selected) {
      styles[selected] = { backgroundColor: 'rgba(139, 92, 246, 0.55)' };
    }
    for (const target of targets) {
      const isCapture = Boolean(chess.get(target as Square));
      styles[target] = isCapture
        ? { boxShadow: 'inset 0 0 0 4px rgba(15, 23, 42, 0.45)' }
        : {
            backgroundImage:
              'radial-gradient(circle, rgba(15,23,42,0.42) 0%, rgba(15,23,42,0.42) 17%, rgba(15,23,42,0) 19%)',
          };
    }
    return styles;
  }, [chess, lastMove, selected, targets]);

  if (!chess) {
    return (
      <div className="board-frame board-frame-error">
        <p className="muted">Invalid position.</p>
      </div>
    );
  }

  const canMovePiece = (square: string): boolean => {
    if (!interactive) return false;
    const piece = chess.get(square as Square);
    if (!piece || piece.color !== movable) return false;
    if (onMove) return true;
    return false;
  };

  const selectedSquares = (square: string): string[] =>
    chess.moves({ square: square as Square, verbose: true }).map((move) => move.to);

  const attemptMove = (from: string, to: string, promotion?: string): boolean => {
    if (!onMove) return false;
    const piece = chess.get(from as Square);
    if (!piece || piece.color !== movable) return false;
    const legal = chess.moves({ square: from as Square, verbose: true }).some((move) => move.to === to);
    if (!legal) return false;

    const isPromotion = piece.type === 'p' && (to[1] === '8' || to[1] === '1');
    if (isPromotion && !promotion) {
      // Ask the player which piece to promote to; the board snaps back until then.
      setPendingPromotion({ from, to });
      return false;
    }
    const moved = onMove(from, to, promotion);
    if (moved) {
      setSelected(null);
      setTargets([]);
    }
    return moved;
  };

  const handleSquareClick = ({ square, piece }: SquareHandlerArgs) => {
    if (!interactive || pendingPromotion) return;
    if (selected && targets.includes(square)) {
      attemptMove(selected, square);
      return;
    }
    if (piece && pieceColor(piece.pieceType) === movable) {
      setSelected(square);
      setTargets(selectedSquares(square));
    } else {
      setSelected(null);
      setTargets([]);
    }
  };

  const handlePieceDrop = ({ sourceSquare, targetSquare }: PieceDropHandlerArgs): boolean => {
    if (!targetSquare || !interactive || pendingPromotion) return false;
    if (!canMovePiece(sourceSquare)) return false;
    return attemptMove(sourceSquare, targetSquare);
  };

  const choosePromotion = (piece: string) => {
    if (!pendingPromotion) return;
    const { from, to } = pendingPromotion;
    setPendingPromotion(null);
    const moved = onMove?.(from, to, piece) ?? false;
    if (moved) {
      setSelected(null);
      setTargets([]);
    }
  };

  return (
    <div className="board-frame">
      <Chessboard
        options={{
          position: fen,
          boardOrientation: orientation,
          onPieceDrop: handlePieceDrop,
          onSquareClick: handleSquareClick,
          canDragPiece: ({ piece, square }) =>
            interactive && square !== null && pieceColor(piece.pieceType) === movable,
          allowDragging: interactive,
          allowDrawingArrows: false,
          squareStyles,
          arrows: arrows ?? [],
          darkSquareStyle: { backgroundColor: DARK_SQUARE },
          lightSquareStyle: { backgroundColor: LIGHT_SQUARE },
          darkSquareNotationStyle: { color: 'rgba(232, 237, 248, 0.82)' },
          lightSquareNotationStyle: { color: 'rgba(46, 58, 92, 0.82)' },
          animationDurationInMs: 180,
          boardStyle: { width: '100%', height: '100%', borderRadius: '10px', overflow: 'hidden' },
        }}
      />
      {pendingPromotion && (
        <div className="promo-overlay" onClick={() => setPendingPromotion(null)}>
          <div className="promo-card" onClick={(event) => event.stopPropagation()}>
            <p className="promo-title">Promote to</p>
            <div className="promo-options">
              {(['q', 'r', 'b', 'n'] as const).map((piece) => (
                <button
                  key={piece}
                  type="button"
                  className={`promo-button promo-${movable}`}
                  onClick={() => choosePromotion(piece)}
                  aria-label={`Promote to ${piece}`}
                >
                  {PROMOTION_GLYPHS[movable][piece]}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
