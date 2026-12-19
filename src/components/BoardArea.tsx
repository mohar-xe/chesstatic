import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  Chessboard,
  type Arrow,
  type PieceDropHandlerArgs,
  type SquareHandlerArgs,
} from 'react-chessboard';
import { Chess, type Square } from 'chess.js';
import { makePieceSet } from './pieceSet';
import { MiniPiece } from './pieces';
import { CheckmateFinale } from './CheckmateFinale';

export type BoardMoveHandler = (from: string, to: string, promotion?: string) => boolean;

type Props = {
  fen: string;
  orientation: 'white' | 'black';
  interactive?: boolean;
  /** Which side may be moved. Defaults to the side to move. */
  movableColor?: 'w' | 'b';
  onMove?: BoardMoveHandler;
  lastMove?: { from: string; to: string } | null;
  /** SAN of the last move, used by the checkmate finale. */
  lastMoveSan?: string;
  /** Zero-based ply of the last move, used by the checkmate finale. */
  lastMovePly?: number;
  arrows?: Arrow[];
  /** When set, the checkmate banner offers a "Review game" action. */
  onReviewFinish?: () => void;
};

// Board palette comes from the active accent's CSS tokens.
const LIGHT_SQUARE = 'var(--board-light)';
const DARK_SQUARE = 'var(--board-dark)';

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

/** True for light board squares (a1 is dark, e4 is light). */
function isLightSquare(square: string): boolean {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  return (file + rank) % 2 === 1;
}

export function BoardArea({
  fen,
  orientation,
  interactive = false,
  movableColor,
  onMove,
  lastMove = null,
  lastMoveSan,
  lastMovePly = 0,
  arrows,
  onReviewFinish,
}: Props) {
  const [selected, setSelected] = useState<string | null>(null);
  const [targets, setTargets] = useState<string[]>([]);
  const [pendingPromotion, setPendingPromotion] = useState<{ from: string; to: string } | null>(null);
  const [mateDismissed, setMateDismissed] = useState(false);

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
    setMateDismissed(false);
  }, [fen]);

  const turn = chess?.turn() ?? 'w';
  const movable: 'w' | 'b' = movableColor ?? turn;

  const squareStyles = useMemo(() => {
    const styles: Record<string, CSSProperties> = {};
    if (!chess) return styles;

    if (lastMove) {
      styles[lastMove.from] = { backgroundColor: 'color-mix(in srgb, var(--board-hl) 46%, transparent)' };
      styles[lastMove.to] = { backgroundColor: 'color-mix(in srgb, var(--board-hl) 46%, transparent)' };
    }
    if (chess.inCheck()) {
      const kingSquare = findKingSquare(chess, chess.turn());
      if (kingSquare) {
        styles[kingSquare] = {
          backgroundImage:
            'radial-gradient(circle, color-mix(in srgb, var(--error) 88%, transparent) 0%, color-mix(in srgb, var(--error) 45%, transparent) 42%, transparent 72%)',
        };
      }
    }
    if (selected) {
      styles[selected] = {
        backgroundColor: 'color-mix(in srgb, var(--board-hl) 68%, transparent)',
        boxShadow: 'inset 0 0 0 3px color-mix(in srgb, var(--board-hl) 95%, transparent)',
      };
    }
    for (const target of targets) {
      const isCapture = Boolean(chess.get(target as Square));
      // Board squares are always the same blue tones, independent of UI theme,
      // so pick a dark hint on light squares and a light hint on dark squares.
      const light = isLightSquare(target);
      if (isCapture) {
        styles[target] = {
          boxShadow: `inset 0 0 0 4px ${light ? 'rgba(10, 38, 58, 0.55)' : 'rgba(240, 248, 253, 0.68)'}`,
        };
      } else {
        const dot = light ? 'rgba(10, 38, 58, 0.42)' : 'rgba(240, 248, 253, 0.55)';
        styles[target] = {
          backgroundImage: `radial-gradient(circle, ${dot} 0%, ${dot} 16%, transparent 18%)`,
        };
      }
    }
    return styles;
  }, [chess, lastMove, selected, targets]);

  // Checkmate finale: only once the mating move is known (never on a loaded FEN).
  const matedKingSquare = chess && chess.isCheckmate() ? findKingSquare(chess, chess.turn()) : null;
  const showFinale = Boolean(matedKingSquare && lastMove && lastMoveSan && !mateDismissed);
  const kingFile = matedKingSquare ? matedKingSquare.charCodeAt(0) - 97 : 0;
  const kingDisplayFile = orientation === 'white' ? kingFile : 7 - kingFile;
  // Topple toward the middle so a king on an edge file never clips off the board.
  const toppleLeft = Boolean(showFinale && matedKingSquare && kingDisplayFile >= 4);
  const pieces = useMemo(
    () => makePieceSet(showFinale ? matedKingSquare : null, toppleLeft),
    [showFinale, matedKingSquare, toppleLeft],
  );

  if (!chess) {
    return (
      <div className="board-frame board-frame-error">
        <p className="muted">Invalid position.</p>
      </div>
    );
  }

  const winner = chess.turn() === 'w' ? 'Black' : 'White';
  const result = winner === 'White' ? '1-0' : '0-1';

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
    <div className={`board-frame${orientation === 'black' ? ' flipped' : ''}`}>
      <Chessboard
        options={{
          position: fen,
          boardOrientation: orientation,
          pieces,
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
          darkSquareNotationStyle: { color: 'rgba(226, 237, 244, 0.85)' },
          lightSquareNotationStyle: { color: 'rgba(27, 62, 86, 0.85)' },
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
      {showFinale && matedKingSquare && lastMoveSan && (
        <CheckmateFinale
          kingSquare={matedKingSquare}
          orientation={orientation}
          san={lastMoveSan}
          ply={lastMovePly}
          winner={winner}
          result={result}
          onDismiss={() => setMateDismissed(true)}
          onReviewGame={onReviewFinish}
        />
      )}
    </div>
  );
}
