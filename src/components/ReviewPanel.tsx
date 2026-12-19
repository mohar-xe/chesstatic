import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import type { Arrow } from 'react-chessboard';
import { BoardArea } from './BoardArea';
import { SquareBadge } from './SquareBadge';
import { EvalBar } from './EvalBar';
import { EvalGraph } from './EvalGraph';
import { MoveList } from './MoveList';
import { ClassificationBadge } from './ClassificationBadge';
import { ClassificationGlyph } from './ClassificationGlyph';
import { MiniPiece } from './pieces';
import { CLASSIFICATION_META, CLASSIFICATION_ORDER, formatRelativeDate } from './classification';
import {
  createEngineAnalyzer,
  evalLabel,
  findKeyMoments,
  runReview,
  type PositionAnalysis,
  type ReviewSummary,
  type WhiteEval,
} from '../chess/review';
import {
  SAMPLE_PGN,
  START_FEN,
  describePgn,
  importPgn,
  pvToSan,
  runToPgn,
  uciToSan,
  type GameImport,
} from '../chess/game';
import {
  addReviewHistory,
  clearReviewHistory,
  loadReviewHistory,
  removeReviewHistory,
  type ReviewHistoryEntry,
} from '../lib/reviewHistory';
import type { AppUser } from '../lib/authClient';
import { clearCloudReviews, deleteCloudReview, fetchCloudReviews, saveCloudReview } from '../lib/cloud';
import { loadAnalysisCache, saveAnalysisCache } from '../lib/analysisCache';
import { getEngine } from '../engine/client';
import { snack } from '../lib/toast';

export type ReviewJob = {
  id: number;
  run: GameImport;
  label: string;
};

type Props = {
  job: ReviewJob | null;
  user: AppUser | null;
};

type Phase = 'idle' | 'analyzing' | 'done';

type VariationMove = {
  san: string;
  from: string;
  to: string;
  fen: string;
};

type StartOptions = {
  /** PGN to save with the history entry. Defaults to a PGN built from the run. */
  pgn?: string;
  /** Override the depth selector (used when re-opening a saved review). */
  depth?: number;
};

function moveNumber(ply: number): string {
  return `${Math.floor(ply / 2) + 1}${ply % 2 === 0 ? '.' : '…'}`;
}

function AccuracyRing({ color, value }: { color: 'w' | 'b'; value: number | null }) {
  const pct = value === null ? 0 : Math.max(0, Math.min(100, value));
  // r = 34 → circumference 2πr ≈ 213.6
  const offset = 213.6 * (1 - pct / 100);
  return (
    <div
      className={`ring ring-${color}`}
      role="img"
      aria-label={`${color === 'w' ? 'White' : 'Black'} accuracy ${value === null ? 'unknown' : `${value.toFixed(1)}%`}`}
    >
      <svg viewBox="0 0 80 80" aria-hidden="true">
        <circle className="track" cx="40" cy="40" r="34" />
        <circle className="prog" cx="40" cy="40" r="34" style={{ strokeDashoffset: offset }} />
      </svg>
      <span className="ring-val acc-value">{value === null ? '—' : `${value.toFixed(1)}%`}</span>
    </div>
  );
}

function ReviewStrip({
  side,
  accuracy,
  avgLoss,
  phase,
}: {
  side: 'w' | 'b';
  accuracy: number | null;
  avgLoss: number | null;
  phase: Phase;
}) {
  return (
    <div className="strip">
      <div className="strip-avatar">
        <MiniPiece color={side} />
      </div>
      <div className="strip-id">
        <div className="strip-name">{side === 'w' ? 'White' : 'Black'}</div>
        <div className="strip-sub">
          {avgLoss !== null ? `avg loss ${avgLoss} cp` : phase === 'analyzing' ? 'analyzing…' : '—'}
        </div>
      </div>
      <div className={`acc-pill acc-${side}`}>
        <b>{accuracy !== null ? `${accuracy.toFixed(1)}%` : '—'}</b>
        <small>accuracy</small>
      </div>
    </div>
  );
}

export function ReviewPanel({ job, user }: Props) {
  const [pgnText, setPgnText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [depth, setDepth] = useState(13);
  const [phase, setPhase] = useState<Phase>('idle');
  const [run, setRun] = useState<GameImport | null>(null);
  const [label, setLabel] = useState('');
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [partialEvals, setPartialEvals] = useState<(WhiteEval | null)[]>([]);
  const [summary, setSummary] = useState<ReviewSummary | null>(null);
  const [selectedPly, setSelectedPly] = useState(-1);
  const [variation, setVariation] = useState<VariationMove[]>([]);
  const [variationBase, setVariationBase] = useState(-1);
  const [variationAnalysis, setVariationAnalysis] = useState<PositionAnalysis | null>(null);
  const [variationLoading, setVariationLoading] = useState(false);
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');
  const [history, setHistory] = useState<ReviewHistoryEntry[]>(() => loadReviewHistory());
  const [playing, setPlaying] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  const runIdRef = useRef(0);
  const cancelRef = useRef(false);
  const depthRef = useRef(depth);
  const userRef = useRef<AppUser | null>(user);
  // Lazy-initialised once from localStorage so past reviews re-open instantly.
  const [cache] = useState<Map<string, PositionAnalysis>>(loadAnalysisCache);
  const [runningDepth, setRunningDepth] = useState(depth);

  useEffect(() => {
    depthRef.current = depth;
  }, [depth]);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  // Signed-out users keep local history; on sign-in we migrate local entries
  // to the account once, then use the cloud list as the source of truth.
  const userId = user?.id ?? null;
  useEffect(() => {
    let cancelled = false;
    if (!userId) {
      setHistory(loadReviewHistory());
      return;
    }

    void (async () => {
      try {
        const local = loadReviewHistory();
        if (local.length > 0) {
          for (const entry of local) {
            await saveCloudReview({
              pgn: entry.pgn,
              label: entry.label,
              depth: entry.depth,
              date: entry.date,
              plies: entry.plies,
              accuracy: entry.accuracy,
              opening: entry.opening,
            });
          }
          clearReviewHistory();
        }
        const remote = await fetchCloudReviews();
        if (!cancelled) setHistory(remote);
      } catch (err) {
        if (!cancelled) {
          snack(err instanceof Error ? `Could not sync reviews: ${err.message}` : 'Could not sync reviews');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [userId]);

  const startAnalysis = useCallback(
    async (nextRun: GameImport, nextLabel: string, options: StartOptions = {}) => {
      const runId = ++runIdRef.current;
      cancelRef.current = false;
      const depthForRun = options.depth ?? depthRef.current;
      if (options.depth !== undefined && options.depth !== depthRef.current) {
        depthRef.current = options.depth;
        setDepth(options.depth);
      }
      const pgnForHistory = (options.pgn ?? runToPgn(nextRun, nextLabel)).trim();
      setPlaying(false);
      setDialogOpen(false);
      setRunningDepth(depthForRun);
      setError(null);
      setSummary(null);
      setRun(nextRun);
      setLabel(nextLabel);
      setPhase('analyzing');
      setSelectedPly(-1);
      setVariation([]);
      setVariationBase(-1);
      setPartialEvals(new Array(nextRun.fens.length).fill(null));
      setProgress({ done: 0, total: nextRun.fens.length });

      try {
        const analyzer = createEngineAnalyzer(getEngine(), depthForRun, cache);
        const result = await runReview(nextRun, {
          analyze: analyzer,
          onProgress: (positions, done, total) => {
            if (runIdRef.current !== runId) return;
            setPartialEvals(positions.map((position) => (position ? position.eval : null)));
            setProgress({ done, total });
          },
          isCancelled: () => cancelRef.current || runIdRef.current !== runId,
        });
        if (runIdRef.current !== runId) return;
        if (!result) {
          setPhase('idle');
          return;
        }
        setSummary(result);
        setPartialEvals(result.positions.map((position) => position.eval));
        setPhase('done');
        // Persist positions so re-opening this game later is instant, and
        // remember the review locally (guest) or in the signed-in account.
        saveAnalysisCache(cache);
        const historyInput = {
          pgn: pgnForHistory,
          label: nextLabel,
          depth: depthForRun,
          date: Date.now(),
          plies: result.moves.length,
          accuracy: result.accuracy,
          opening: result.opening?.name ?? null,
        };
        if (userRef.current) {
          setHistory((current) => [
            { ...historyInput, id: `pending-${Date.now()}` },
            ...current.filter((entry) => entry.pgn.trim() !== historyInput.pgn.trim()),
          ]);
          try {
            await saveCloudReview(historyInput);
            const remote = await fetchCloudReviews();
            if (runIdRef.current === runId && userRef.current) setHistory(remote);
          } catch (err) {
            if (runIdRef.current === runId && userRef.current) {
              snack(err instanceof Error ? `Could not sync review: ${err.message}` : 'Could not sync review');
            }
          }
        } else {
          setHistory(addReviewHistory(historyInput));
        }
      } catch (err) {
        if (runIdRef.current !== runId) return;
        setError(err instanceof Error ? err.message : String(err));
        setPhase('idle');
      }
    },
    [cache],
  );

  // A new job arrives when "Analyze this game" is pressed in the Play tab.
  useEffect(() => {
    if (!job) return;
    void startAnalysis(job.run, job.label);
  }, [job, startAnalysis]);

  const cancelAnalysis = () => {
    cancelRef.current = true;
    runIdRef.current += 1;
    getEngine().stop();
    setPlaying(false);
    setSummary(null);
    setVariation([]);
    setVariationBase(-1);
    setPhase('idle');
  };

  const analyzePgn = () => {
    try {
      const imported = importPgn(pgnText);
      const nextLabel = describePgn(pgnText) || 'Imported PGN';
      setDialogOpen(false);
      setError(null);
      void startAnalysis(imported, nextLabel, { pgn: pgnText });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const analyzeSample = () => {
    setPgnText(SAMPLE_PGN);
    setError(null);
    setDialogOpen(false);
    try {
      void startAnalysis(importPgn(SAMPLE_PGN), 'Morphy — Opera Game, Paris 1858', { pgn: SAMPLE_PGN });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const openHistoryEntry = (entry: ReviewHistoryEntry) => {
    setPgnText(entry.pgn);
    setError(null);
    try {
      void startAnalysis(importPgn(entry.pgn), entry.label, { pgn: entry.pgn, depth: entry.depth });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const removeHistoryEntry = async (id: string) => {
    if (!userRef.current) {
      setHistory(removeReviewHistory(id));
      return;
    }
    const previous = history;
    setHistory((current) => current.filter((entry) => entry.id !== id));
    try {
      await deleteCloudReview(id);
    } catch (err) {
      setHistory(previous);
      snack(err instanceof Error ? `Could not remove review: ${err.message}` : 'Could not remove review');
    }
  };

  const clearHistory = async () => {
    if (!userRef.current) {
      setHistory(clearReviewHistory());
      return;
    }
    const previous = history;
    setHistory([]);
    try {
      await clearCloudReviews();
    } catch (err) {
      setHistory(previous);
      snack(err instanceof Error ? `Could not clear reviews: ${err.message}` : 'Could not clear reviews');
    }
  };

  const resetToIdle = () => {
    cancelRef.current = true;
    runIdRef.current += 1;
    setPlaying(false);
    setSummary(null);
    setRun(null);
    setPartialEvals([]);
    setSelectedPly(-1);
    setVariation([]);
    setVariationBase(-1);
    setError(null);
    setDialogOpen(false);
    setPhase('idle');
  };

  const totalMoves = run?.moves.length ?? 0;
  const viewPly = Math.max(-1, Math.min(selectedPly, totalMoves - 1));
  const fens = run?.fens;
  const displayFen = fens && fens.length > 0 ? fens[viewPly + 1] ?? fens[0] ?? START_FEN : START_FEN;
  const positionIndex = fens && fens.length > 0 ? viewPly + 1 : -1;
  const canNav = Boolean(run) && phase !== 'idle';
  const variationActive = variation.length > 0;
  const variationLast = variationActive ? variation[variation.length - 1] : null;
  const boardFen = variationLast ? variationLast.fen : displayFen;

  const graphEvals = useMemo<(WhiteEval | null)[]>(() => {
    if (summary) return summary.positions.map((position) => position.eval);
    return partialEvals;
  }, [summary, partialEvals]);

  const barEval = variationActive
    ? variationAnalysis?.eval ?? null
    : positionIndex >= 0
      ? graphEvals[positionIndex] ?? null
      : null;

  const lastMove = run && viewPly >= 0 ? { from: run.moves[viewPly].from, to: run.moves[viewPly].to } : null;
  const boardLastMove = variationLast ? { from: variationLast.from, to: variationLast.to } : lastMove;

  // Evaluate the current variation position with the same depth as the review.
  useEffect(() => {
    if (!variationActive || phase !== 'done') {
      setVariationAnalysis(null);
      setVariationLoading(false);
      return;
    }
    const key = `${runningDepth}|${boardFen}`;
    const cached = cache.get(key);
    if (cached) {
      setVariationAnalysis(cached);
      setVariationLoading(false);
      return;
    }
    const controller = new AbortController();
    let active = true;
    setVariationLoading(true);
    setVariationAnalysis(null);
    const analyzer = createEngineAnalyzer(getEngine(), runningDepth, cache, controller.signal);
    analyzer(boardFen)
      .then((result) => {
        if (!active) return;
        setVariationAnalysis(result);
        setVariationLoading(false);
        saveAnalysisCache(cache);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof Error && error.message === 'Search aborted') return;
        setVariationLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [variationActive, phase, boardFen, runningDepth, cache]);

  const arrows = useMemo<Arrow[]>(() => {
    if (variationActive) {
      if (!variationAnalysis?.bestMove || variationAnalysis.bestMove.length < 4) return [];
      return [
        {
          startSquare: variationAnalysis.bestMove.slice(0, 2),
          endSquare: variationAnalysis.bestMove.slice(2, 4),
          color: CLASSIFICATION_META.best.color,
        },
      ];
    }
    if (!summary || viewPly < 0) return [];
    const reviewed = summary.moves[viewPly];
    if (!reviewed) return [];
    const result: Arrow[] = [];
    if (reviewed.bestMove) {
      result.push({
        startSquare: reviewed.bestMove.slice(0, 2),
        endSquare: reviewed.bestMove.slice(2, 4),
        color: CLASSIFICATION_META.best.color,
      });
    }
    if (reviewed.bestMove !== reviewed.uci) {
      result.push({
        startSquare: reviewed.from,
        endSquare: reviewed.to,
        color: CLASSIFICATION_META[reviewed.classification].color,
      });
    }
    return result;
  }, [summary, viewPly, variationActive, variationAnalysis]);

  const keyMoments = useMemo(() => (summary ? findKeyMoments(summary, 3) : []), [summary]);

  const clearVariation = useCallback(() => {
    setVariation([]);
    setVariationBase(-1);
  }, []);

  const undoVariation = useCallback(() => {
    if (variation.length <= 1) setVariationBase(-1);
    setVariation((current) => current.slice(0, -1));
    saveAnalysisCache(cache);
  }, [variation.length, cache]);

  // Free exploration: move any legal piece from the displayed position to
  // start a variation branch. The reviewed main line is never changed.
  const handleBoardMove = useCallback(
    (from: string, to: string, promotion?: string): boolean => {
      if (!run || phase === 'idle') return false;
      try {
        const chess = new Chess(boardFen);
        const move = chess.move({ from, to, promotion: promotion ?? 'q' });
        if (!move) return false;
        setPlaying(false);
        if (variation.length === 0) setVariationBase(viewPly);
        setVariation((current) => [
          ...current,
          { san: move.san, from: move.from, to: move.to, fen: chess.fen() },
        ]);
        return true;
      } catch {
        return false;
      }
    },
    [boardFen, phase, run, variation.length, viewPly],
  );

  const variationPvSan = useMemo(() => {
    if (!variationActive || !variationAnalysis) return [];
    return pvToSan(boardFen, variationAnalysis.pv, 6);
  }, [variationActive, variationAnalysis, boardFen]);

  const variationLine = useMemo(() => {
    if (variation.length === 0) return [];
    return variation.map((move, index) => {
      const ply = variationBase + 1 + index;
      const prefix = ply % 2 === 0 ? `${Math.floor(ply / 2) + 1}.` : index === 0 ? `${Math.floor(ply / 2) + 1}...` : '';
      return `${prefix ? `${prefix} ` : ''}${move.san}`;
    });
  }, [variation, variationBase]);

  const goPly = useCallback(
    (next: number | ((current: number) => number)) => {
      setPlaying(false);
      setVariation([]);
      setVariationBase(-1);
      setSelectedPly(next);
    },
    [],
  );

  const flipBoard = useCallback(() => {
    setPlaying(false);
    setOrientation((current) => (current === 'white' ? 'black' : 'white'));
  }, []);

  const togglePlay = useCallback(() => {
    if (!run || phase === 'idle' || totalMoves === 0) return;
    if (playing) {
      setPlaying(false);
      return;
    }
    setVariation([]);
    setVariationBase(-1);
    if (selectedPly >= totalMoves - 1) setSelectedPly(-1);
    setPlaying(true);
  }, [run, phase, totalMoves, playing, selectedPly]);

  // Autoplay: step through the moves at ~1 move per second.
  useEffect(() => {
    if (!playing || phase === 'idle' || !run) return;
    const timer = setInterval(() => {
      setSelectedPly((ply) => Math.min(totalMoves - 1, ply + 1));
    }, 950);
    return () => clearInterval(timer);
  }, [playing, phase, run, totalMoves]);

  useEffect(() => {
    if (playing && phase !== 'idle' && totalMoves > 0 && selectedPly >= totalMoves - 1) setPlaying(false);
  }, [playing, phase, selectedPly, totalMoves]);

  // Arrow keys / Space / F navigate the game while a review is loaded.
  useEffect(() => {
    if (!run || phase === 'idle') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || dialogOpen) return;
      const target = event.target as HTMLElement | null;
      if (target && ['TEXTAREA', 'INPUT', 'SELECT'].includes(target.tagName)) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        goPly((ply) => Math.max(-1, ply - 1));
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        goPly((ply) => Math.min(totalMoves - 1, ply + 1));
      } else if (event.key === 'Home') {
        event.preventDefault();
        goPly(-1);
      } else if (event.key === 'End') {
        event.preventDefault();
        goPly(totalMoves - 1);
      } else if (event.key === ' ') {
        event.preventDefault();
        togglePlay();
      } else if (event.key.toLowerCase() === 'f') {
        flipBoard();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [run, phase, totalMoves, goPly, togglePlay, flipBoard, dialogOpen]);

  // Escape closes the PGN dialog.
  useEffect(() => {
    if (!dialogOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDialogOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dialogOpen]);

  const moveIndicator = (() => {
    if (!run) return 'No game loaded';
    if (variationActive && variationLast) return `Variation · ${variationLast.san}`;
    if (viewPly < 0) return 'Starting position';
    const move = run.moves[viewPly];
    return `${moveNumber(viewPly)} ${move.san}`;
  })();

  const moveSub = (() => {
    if (!run || totalMoves === 0) return phase === 'analyzing' ? 'Loading…' : 'Open a game to begin';
    if (variationActive) {
      return variationBase < 0
        ? 'Exploring from the starting position'
        : `Exploring from ${moveNumber(variationBase)} ${run.moves[variationBase]?.san ?? ''}`;
    }
    if (viewPly < 0) {
      return `${Math.ceil(totalMoves / 2)} move${Math.ceil(totalMoves / 2) === 1 ? '' : 's'} · starting position`;
    }
    const color = run.moves[viewPly].color === 'w' ? 'White' : 'Black';
    return `Move ${Math.floor(viewPly / 2) + 1} of ${Math.ceil(totalMoves / 2)} · ${color}`;
  })();

  const reviewedMove = !variationActive && summary && viewPly >= 0 ? summary.moves[viewPly] : null;
  const graphVisible = Boolean(run) && phase !== 'idle' && (fens?.length ?? 0) > 1;
  const progressPct = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  const bestLineSan = useMemo(() => {
    if (!reviewedMove) return [];
    return pvToSan(reviewedMove.fenBefore, reviewedMove.pv, 6);
  }, [reviewedMove]);

  const copyPgn = async () => {
    if (!run) return;
    const pgn = pgnText.trim() || runToPgn(run, label);
    try {
      await navigator.clipboard.writeText(pgn);
      snack('PGN copied to clipboard');
    } catch {
      snack('Clipboard unavailable in this browser');
    }
  };

  const shareReview = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      snack('Review link copied');
    } catch {
      snack('Clipboard unavailable in this browser');
    }
  };

  const topSide: 'w' | 'b' = orientation === 'white' ? 'b' : 'w';
  const bottomSide: 'w' | 'b' = orientation === 'white' ? 'w' : 'b';
  const stripProps = (side: 'w' | 'b') => ({
    side,
    accuracy: summary ? summary.accuracy[side] : null,
    avgLoss: summary ? Math.round(summary.avgCpLoss[side]) : null,
    phase,
  });

  const lastSan = summary?.moves[summary.moves.length - 1]?.san ?? '';

  return (
    <div className="review-layout">
      <section className="board-col" aria-label="Board">
        <div className="stack">
          <ReviewStrip {...stripProps(topSide)} />
          <div className="board-row">
            <EvalBar evaluation={barEval} orientation={orientation} />
            <div className="board-wrap">
              <BoardArea
                fen={boardFen}
                orientation={orientation}
                interactive={Boolean(run) && phase !== 'idle'}
                onMove={handleBoardMove}
                lastMove={boardLastMove}
                lastMoveSan={!variationActive && run && viewPly >= 0 ? run.moves[viewPly]?.san : undefined}
                lastMovePly={viewPly}
                arrows={arrows}
              />
              <SquareBadge
                square={reviewedMove ? reviewedMove.to : null}
                classification={reviewedMove ? reviewedMove.classification : null}
                orientation={orientation}
                ply={viewPly}
              />
            </div>
          </div>
          <ReviewStrip {...stripProps(bottomSide)} />
        </div>

        <div className="card transport">
          <div className="t-group">
            <button
              type="button"
              className="icon-btn t-btn ripple"
              onClick={() => goPly(-1)}
              disabled={!canNav || viewPly <= -1}
              aria-label="First position"
            >
              <span className="msr" aria-hidden="true">
                keyboard_double_arrow_left
              </span>
            </button>
            <button
              type="button"
              className="icon-btn t-btn ripple"
              onClick={() => goPly((ply) => Math.max(-1, ply - 1))}
              disabled={!canNav || viewPly <= -1}
              aria-label="Previous move"
            >
              <span className="msr" aria-hidden="true">
                chevron_left
              </span>
            </button>
            <button
              type="button"
              className="icon-btn t-btn play ripple"
              onClick={togglePlay}
              disabled={!canNav}
              aria-label={playing ? 'Pause autoplay' : 'Autoplay'}
              aria-pressed={playing}
            >
              <span className="msr fill" aria-hidden="true">
                {playing ? 'pause' : 'play_arrow'}
              </span>
            </button>
            <button
              type="button"
              className="icon-btn t-btn ripple"
              onClick={() => goPly((ply) => Math.min(totalMoves - 1, ply + 1))}
              disabled={!canNav || viewPly >= totalMoves - 1}
              aria-label="Next move"
            >
              <span className="msr" aria-hidden="true">
                chevron_right
              </span>
            </button>
            <button
              type="button"
              className="icon-btn t-btn ripple"
              onClick={() => goPly(totalMoves - 1)}
              disabled={!canNav || viewPly >= totalMoves - 1}
              aria-label="Last position"
            >
              <span className="msr" aria-hidden="true">
                keyboard_double_arrow_right
              </span>
            </button>
          </div>
          <div className="readout" key={`${viewPly}-${run?.moves.length ?? 0}`}>
            <div className="readout-san nav-label">{moveIndicator}</div>
            <div className="readout-sub">{moveSub}</div>
          </div>
          <button
            type="button"
            className="icon-btn t-btn ripple"
            onClick={flipBoard}
            aria-label="Flip board"
            aria-pressed={orientation === 'black'}
          >
            <span className="msr" aria-hidden="true">
              swap_vert
            </span>
          </button>
        </div>

        {variationActive && (
          <div className="card variation-card">
            <div className="card-head">
              <span className="card-title">
                <span className="msr" aria-hidden="true">
                  route
                </span>
                Variation
              </span>
              <div className="spacer" />
              <button
                type="button"
                className="icon-btn ripple compact"
                onClick={undoVariation}
                aria-label="Undo variation move"
                title="Undo variation move"
              >
                <span className="msr" aria-hidden="true">
                  undo
                </span>
              </button>
              <button type="button" className="btn-text ripple" onClick={clearVariation}>
                Back to game
              </button>
            </div>
            <div className="pv-chips">
              {variationLine.map((text, index) => (
                <span key={`${index}-${text}`} className={`pv-chip${index === 0 ? ' head' : ''}`}>
                  {text}
                </span>
              ))}
            </div>
            <div className="pv variation-pv">
              <div className="pv-label">
                <span className="msr" aria-hidden="true">
                  route
                </span>
                Engine line
                {variationLoading && <span className="spinner" aria-hidden="true" />}
              </div>
              {variationAnalysis ? (
                <>
                  <div className="variation-eval">
                    <b>{evalLabel(variationAnalysis.eval)}</b>
                    <span>
                      {' · '}
                      {variationAnalysis.bestMove
                        ? (uciToSan(boardFen, variationAnalysis.bestMove) ?? variationAnalysis.bestMove)
                        : 'End of line'}
                    </span>
                  </div>
                  {variationPvSan.length > 0 && (
                    <div className="pv-chips">
                      {variationPvSan.map((san, index) => (
                        <span key={`${index}-${san}`} className={`pv-chip${index === 0 ? ' head' : ''}`}>
                          {san}
                        </span>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <p className="muted small">
                  {variationLoading
                    ? `Analyzing at depth ${runningDepth}…`
                    : phase === 'done'
                      ? 'No engine line for this position.'
                      : 'Finish the review to evaluate variations.'}
                </p>
              )}
            </div>
            <p className="hint">Move pieces on the board to explore. These moves do not change the review.</p>
          </div>
        )}

        {graphVisible && (
          <div className="card graph-card">
            <div className="card-head">
              <span className="card-title">Evaluation</span>
              <div className="spacer" />
              <span className="mini-chip">
                <span className="msr" aria-hidden="true">
                  touch_app
                </span>
                click to jump
              </span>
            </div>
            <EvalGraph
              evals={graphEvals}
              selectedPosition={positionIndex >= 0 ? positionIndex : null}
              onSelectPosition={(position) => goPly(position - 1)}
            />
            <div className="g-caption">
              <span className="msr" aria-hidden="true">
                swap_vert
              </span>
              White advantage ↑ · Black advantage ↓ · {label}
            </div>
          </div>
        )}
      </section>

      <aside className="review-col" aria-label="Review">
        {error && !dialogOpen && (
          <div className="card card-error" role="alert">
            <div className="card-head">
              <span className="card-title">
                <span className="msr" aria-hidden="true">
                  error
                </span>
                Something went wrong
              </span>
            </div>
            <p className="error-text">{error}</p>
          </div>
        )}

        {phase === 'analyzing' && (
          <div className="card analyzing-card">
            <div className="card-head">
              <span className="card-title">
                Analyzing <span className="spinner" aria-hidden="true" />
              </span>
              <div className="spacer" />
              <span className="mini-chip">
                <span className="msr" aria-hidden="true">
                  memory
                </span>
                depth {runningDepth}
              </span>
            </div>
            <p className="muted small review-label">{label}</p>
            <div
              className="progress"
              role="progressbar"
              aria-valuenow={progressPct}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div className="progress-bar" style={{ width: `${progressPct}%` }} />
            </div>
            <p className="small muted progress-text">
              Position {progress.done} / {progress.total || '…'} · depth {runningDepth}
            </p>
            <button type="button" className="btn-tonal btn-block ripple" onClick={cancelAnalysis}>
              <span className="msr" aria-hidden="true">
                close
              </span>
              Cancel
            </button>
          </div>
        )}

        {phase === 'done' && summary && run && (
          <>
            <div className="card summary">
              <div className="card-head">
                <span className="card-title">Game review</span>
                <div className="spacer" />
                <span className="mini-chip">
                  <span className="msr" aria-hidden="true">
                    memory
                  </span>
                  depth {runningDepth}
                </span>
              </div>
              <div className="opening">
                <div className="opening-icon">
                  <span className="msr" aria-hidden="true">
                    menu_book
                  </span>
                </div>
                <div className="opening-text">
                  <b className="opening-name">{summary.opening?.name ?? 'Unknown opening'}</b>
                  <small className="review-label">
                    {summary.opening && summary.opening.namePlies > 0
                      ? `${Math.ceil(summary.opening.namePlies / 2)} move${Math.ceil(summary.opening.namePlies / 2) === 1 ? '' : 's'} of theory · `
                      : ''}
                    {label}
                  </small>
                </div>
              </div>
              <div className="rings">
                {(['w', 'b'] as const).map((color) => (
                  <div className="ring-box" key={color}>
                    <AccuracyRing color={color} value={summary.accuracy[color]} />
                    <div className="ring-meta">
                      <b>{color === 'w' ? 'White' : 'Black'}</b>
                      <small>{Math.round(summary.avgCpLoss[color])} cp avg loss</small>
                    </div>
                  </div>
                ))}
              </div>
              <div className="counts">
                {(['w', 'b'] as const).map((color) => {
                  const movesCount = summary.moves.filter((move) => move.color === color).length;
                  const present = CLASSIFICATION_ORDER.filter((c) => summary.counts[color][c] > 0);
                  return (
                    <div className="breakdown" key={color}>
                      <div className="bd-label">
                        {color === 'w' ? 'White' : 'Black'} — {movesCount} move{movesCount === 1 ? '' : 's'}
                      </div>
                      <div className="bd-bar">
                        {present.map((c) => (
                          <i
                            key={c}
                            className={`seg ${c}`}
                            style={{ width: `${(summary.counts[color][c] / Math.max(1, movesCount)) * 100}%` }}
                            title={`${CLASSIFICATION_META[c].label} · ${summary.counts[color][c]}`}
                          />
                        ))}
                      </div>
                      <div className="bd-chips">
                        {present.map((c) => (
                          <span className="cls-chip" key={c} title={CLASSIFICATION_META[c].label}>
                            <ClassificationBadge classification={c} />
                            {summary.counts[color][c]}
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="card moves-card">
              <div className="card-head">
                <span className="card-title">Moves</span>
                <div className="spacer" />
                <span className="kbd-hint">
                  <kbd>←</kbd>
                  <kbd>→</kbd> browse
                </span>
                <button
                  type="button"
                  className="icon-btn ripple compact"
                  aria-label="Copy PGN"
                  title="Copy PGN"
                  onClick={copyPgn}
                >
                  <span className="msr" aria-hidden="true">
                    content_copy
                  </span>
                </button>
                <button
                  type="button"
                  className="icon-btn ripple compact"
                  aria-label="Share"
                  title="Copy review link"
                  onClick={shareReview}
                >
                  <span className="msr" aria-hidden="true">
                    share
                  </span>
                </button>
              </div>
              <MoveList
                moves={summary.moves.map((move) => ({ san: move.san, classification: move.classification }))}
                selected={viewPly >= 0 ? viewPly : null}
                onSelect={(ply) => goPly(ply)}
                maxHeight={300}
              />
              <div className="divider" />
              <div className={`detail move-detail${reviewedMove ? ` mc-${reviewedMove.classification}` : ''}`}>
                {reviewedMove && (
                  <span className="detail-corner" key={viewPly} aria-hidden="true">
                    <ClassificationGlyph classification={reviewedMove.classification} />
                  </span>
                )}
                {variationActive ? (
                  <p className="detail-empty muted small">
                    Exploring a variation. Moves on the board are not part of the reviewed game — press
                    “Back to game” to return to the main line.
                  </p>
                ) : reviewedMove ? (
                  <>
                    <div className="detail-head">
                      <span className="detail-san">
                        {moveNumber(viewPly)} {reviewedMove.san}
                      </span>
                      <ClassificationBadge
                        classification={reviewedMove.classification}
                        size="md"
                        withLabel
                      />
                    </div>
                    <div className="detail-caption">
                      {CLASSIFICATION_META[reviewedMove.classification].description}
                    </div>
                    <div className="stats">
                      <div className="stat">
                        <small>Move accuracy</small>
                        <b>{reviewedMove.accuracy.toFixed(1)}%</b>
                      </div>
                      <div className="stat">
                        <small>Centipawn loss</small>
                        <b>{Math.round(reviewedMove.cpLoss)}</b>
                      </div>
                      <div className="stat">
                        <small>Eval before</small>
                        <b>{evalLabel(reviewedMove.evalBefore)}</b>
                      </div>
                      <div className="stat">
                        <small>Eval after</small>
                        <b>{evalLabel(reviewedMove.evalAfter)}</b>
                      </div>
                    </div>
                    {reviewedMove.bestMove && reviewedMove.bestMove !== reviewedMove.uci && (
                      <p className="best-was">
                        <span className="muted small">Best was</span>{' '}
                        <strong>
                          {uciToSan(reviewedMove.fenBefore, reviewedMove.bestMove) ?? reviewedMove.bestMove}
                        </strong>
                      </p>
                    )}
                    {bestLineSan.length > 0 && (
                      <div className="pv">
                        <div className="pv-label">
                          <span className="msr" aria-hidden="true">
                            route
                          </span>
                          Engine line
                        </div>
                        <div className="pv-chips">
                          {bestLineSan.map((san, index) => (
                            <span key={`${index}-${san}`} className={`pv-chip${index === 0 ? ' head' : ''}`}>
                              {san}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="detail-empty muted small">
                    Starting position — press <kbd>→</kbd> or pick a move to see the engine’s take.
                  </p>
                )}
              </div>
              <div className="result-row">
                <span className="msr" aria-hidden="true">
                  flag
                </span>
                {lastSan.endsWith('#') ? 'Checkmate' : 'Review complete'} · {summary.moves.length} plies · depth{' '}
                {runningDepth}
              </div>
              <button type="button" className="btn-filled ripple" onClick={resetToIdle}>
                <span className="msr" aria-hidden="true">
                  upload_file
                </span>
                Analyze another game
              </button>
            </div>

            {keyMoments.length > 0 && (
              <div className="card moments">
                <div className="card-head">
                  <span className="card-title">Key moments</span>
                  <div className="spacer" />
                  <span className="mini-chip">
                    {keyMoments.length} swing{keyMoments.length === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="keymoments">
                  {keyMoments.map((moment) => (
                    <button
                      type="button"
                      key={moment.ply}
                      className={`moment keymoment ripple mc-${moment.classification}${viewPly === moment.ply ? ' active' : ''}`}
                      onClick={() => goPly(moment.ply)}
                    >
                      <ClassificationBadge classification={moment.classification} />
                      <span className="moment-body">
                        <span className="m-san">
                          {moveNumber(moment.ply)} {run.moves[moment.ply]?.san}
                        </span>
                        <span className="m-swing">
                          {moment.title} · {moment.detail}
                        </span>
                      </span>
                      <span className="msr" aria-hidden="true">
                        chevron_right
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {phase === 'analyzing' && run && (
          <div className="card moves-card">
            <div className="card-head">
              <span className="card-title">Moves</span>
              <div className="spacer" />
              <span className="mini-chip">browse while it runs</span>
            </div>
            <MoveList
              moves={run.moves.map((move) => ({ san: move.san }))}
              selected={viewPly >= 0 ? viewPly : null}
              onSelect={(ply) => goPly(ply)}
              maxHeight={300}
            />
          </div>
        )}

        {phase === 'idle' && (
          <>
            <div className="card review-start">
              <div className="card-head">
                <span className="card-title">Review a game</span>
                <div className="spacer" />
                <span className="mini-chip">
                  <span className="msr" aria-hidden="true">
                    bolt
                  </span>
                  unlimited
                </span>
              </div>
              <p className="muted small">
                Paste a PGN, or play a game in the Play tab and press “Analyze this game”. Stockfish runs entirely in
                your browser, so reviews are unlimited and free.
              </p>
              <button
                type="button"
                className="btn-filled ripple"
                onClick={() => {
                  setError(null);
                  setDialogOpen(true);
                }}
              >
                <span className="msr" aria-hidden="true">
                  upload_file
                </span>
                Analyze a PGN
              </button>
              <button type="button" className="btn-tonal btn-block ripple" onClick={analyzeSample}>
                <span className="msr" aria-hidden="true">
                  auto_awesome
                </span>
                Try the sample game
              </button>
              <label className="field-stack">
                <span className="field-label">Depth</span>
                <select value={depth} onChange={(event) => setDepth(Number(event.target.value))}>
                  <option value={10}>Quick (10)</option>
                  <option value={13}>Standard (13)</option>
                  <option value={16}>Deep (16)</option>
                </select>
              </label>
              <p className="hint">
                The engine (~7 MB) downloads once on first use, then is cached by your browser.
              </p>
            </div>

            {history.length > 0 && (
              <div className="card history-card">
                <div className="card-head">
                  <span className="card-title">Recent reviews</span>
                  <div className="spacer" />
                  {user && (
                    <span className="mini-chip" title="Synced to your account">
                      <span className="msr" aria-hidden="true">
                        cloud_done
                      </span>
                      synced
                    </span>
                  )}
                  <button type="button" className="btn-text ripple" onClick={() => void clearHistory()}>
                    Clear
                  </button>
                </div>
                <ul className="history-list">
                  {history.map((entry) => (
                    <li className="history-item" key={entry.id}>
                      <button
                        type="button"
                        className="history-main ripple"
                        onClick={() => openHistoryEntry(entry)}
                        disabled={!entry.pgn.trim()}
                      >
                        <span className="history-label">{entry.label}</span>
                        <span className="history-meta">
                          {entry.opening ? `${entry.opening} · ` : ''}W {entry.accuracy.w.toFixed(0)}% / B{' '}
                          {entry.accuracy.b.toFixed(0)}% · {entry.plies} plies · {formatRelativeDate(entry.date)}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="history-remove ripple"
                        aria-label={`Remove ${entry.label}`}
                        onClick={() => void removeHistoryEntry(entry.id)}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="hint">
                  {user
                    ? 'Synced to your account — available on any device you sign in from.'
                    : 'Saved in this browser only — sign in to sync across devices.'}
                </p>
              </div>
            )}
          </>
        )}
      </aside>

      {dialogOpen && (
        <div
          className="scrim open"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dlgTitle"
          onClick={(event) => {
            if (event.target === event.currentTarget) setDialogOpen(false);
          }}
        >
          <div className="dialog">
            <h2 id="dlgTitle">
              <span className="msr fill" aria-hidden="true">
                auto_awesome
              </span>
              Analyze another game
            </h2>
            <p>
              Paste a PGN below and the engine will review every move, flag the turning points, and score your
              accuracy.
            </p>
            {error && (
              <p className="error-text dialog-error" role="alert">
                {error}
              </p>
            )}
            <div className="field">
              <textarea
                id="pgnInput"
                className="pgn-input"
                value={pgnText}
                onChange={(event) => setPgnText(event.target.value)}
                placeholder={'[Event "Casual game"]\n1. e4 e5 2. Nf3 Nc6 3. Bb5 ...'}
                rows={6}
                spellCheck={false}
                aria-label="PGN"
                autoFocus
              />
              <label htmlFor="pgnInput">PGN notation</label>
            </div>
            <div className="dialog-actions">
              <button type="button" className="btn-text ripple" onClick={() => setDialogOpen(false)}>
                Cancel
              </button>
              <button type="button" className="btn-tonal ripple" onClick={analyzePgn}>
                Start review
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
