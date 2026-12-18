import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  Chessboard,
  type Arrow,
  type PieceDropHandlerArgs,
  type SquareHandlerArgs,
} from 'react-chessboard';
import { Chess, type Square } from 'chess.js';
import { CUSTOM_PIECES, MiniPiece } from './pieces';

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

// Material 3 "chess green" board palette (matches src/index.css tokens).
const LIGHT_SQUARE = '#EAEED2';
const DARK_SQUARE = '#7E9A62';

const PROMO_NAMES: Record<string, string> = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight' };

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
      styles[lastMove.from] = { backgroundColor: 'color-mix(in srgb, var(--board-hl) 58%, transparent)' };
      styles[lastMove.to] = { backgroundColor: 'color-mix(in srgb, var(--board-hl) 58%, transparent)' };
    }
    if (chess.inCheck()) {
      const kingSquare = findKingSquare(chess, chess.turn());
      if (kingSquare) {
        styles[kingSquare] = {
          background:
            'radial-gradient(circle, color-mix(in srgb, var(--error) 88%, transparent) 0%, color-mix(in srgb, var(--error) 45%, transparent) 42%, transparent 72%)',
        };
      }
    }
    if (selected) {
      styles[selected] = { backgroundColor: 'color-mix(in srgb, var(--primary) 50%, transparent)' };
    }
    for (const target of targets) {
      const isCapture = Boolean(chess.get(target as Square));
      styles[target] = isCapture
        ? { boxShadow: 'inset 0 0 0 4px color-mix(in srgb, var(--on-surface) 42%, transparent)' }
        : {
            backgroundImage:
              'radial-gradient(circle, color-mix(in srgb, var(--on-surface) 36%, transparent) 0%, color-mix(in srgb, var(--on-surface) 36%, transparent) 16%, transparent 18%)',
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
          pieces: CUSTOM_PIECES,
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
          darkSquareNotationStyle: { color: 'rgba(234, 238, 210, 0.82)' },
          lightSquareNotationStyle: { color: 'rgba(55, 74, 38, 0.82)' },
          animationDurationInMs: 180,
          boardStyle: { width: '100%', height: '100%', borderRadius: '12px', overflow: 'hidden' },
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
                  className="promo-button ripple"
                  onClick={() => choosePromotion(piece)}
                  aria-label={`Promote to ${PROMO_NAMES[piece]}`}
                >
                  <MiniPiece color={movable} type={piece} />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
