import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Arrow } from 'react-chessboard';
import { BoardArea } from './BoardArea';
import { EvalBar } from './EvalBar';
import { EvalGraph } from './EvalGraph';
import { MoveList } from './MoveList';
import { ClassificationBadge } from './ClassificationBadge';
import { CLASSIFICATION_META, CLASSIFICATION_ORDER, accuracyColor, formatRelativeDate } from './classification';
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
import { loadAnalysisCache, saveAnalysisCache } from '../lib/analysisCache';
import { getEngine } from '../engine/client';

export type ReviewJob = {
  id: number;
  run: GameImport;
  label: string;
};

type Props = {
  job: ReviewJob | null;
};

type Phase = 'idle' | 'analyzing' | 'done';

type StartOptions = {
  /** PGN to save with the history entry. Defaults to a PGN built from the run. */
  pgn?: string;
  /** Override the depth selector (used when re-opening a saved review). */
  depth?: number;
};

type IconProps = { name: 'first' | 'prev' | 'next' | 'last' };

/** Inline SVG transport icons — emoji-style glyphs render as tofu on many systems. */
function NavIcon({ name }: IconProps) {
  const paths: Record<IconProps['name'], string> = {
    first: 'M3 2h2v12H3zM13 2v12L6 8z',
    prev: 'M11 2v12L4 8z',
    next: 'M5 2v12l7-6z',
    last: 'M11 2h2v12h-2zM3 2v12l7-6z',
  };
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
      <path d={paths[name]} fill="currentColor" />
    </svg>
  );
}

function moveNumber(ply: number): string {
  return `${Math.floor(ply / 2) + 1}${ply % 2 === 0 ? '.' : '…'}`;
}

export function ReviewPanel({ job }: Props) {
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
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');
  const [history, setHistory] = useState<ReviewHistoryEntry[]>(() => loadReviewHistory());

  const runIdRef = useRef(0);
  const cancelRef = useRef(false);
  const depthRef = useRef(depth);
  // Lazy-initialised once from localStorage so past reviews re-open instantly.
  const [cache] = useState<Map<string, PositionAnalysis>>(loadAnalysisCache);
  const [runningDepth, setRunningDepth] = useState(depth);

  useEffect(() => {
    depthRef.current = depth;
  }, [depth]);

  const startAnalysis = useCallback(async (nextRun: GameImport, nextLabel: string, options: StartOptions = {}) => {
    const runId = ++runIdRef.current;
    cancelRef.current = false;
    const depthForRun = options.depth ?? depthRef.current;
    if (options.depth !== undefined && options.depth !== depthRef.current) {
      depthRef.current = options.depth;
      setDepth(options.depth);
    }
    const pgnForHistory = (options.pgn ?? runToPgn(nextRun, nextLabel)).trim();
    setRunningDepth(depthForRun);
    setError(null);
    setSummary(null);
    setRun(nextRun);
    setLabel(nextLabel);
    setPhase('analyzing');
    setSelectedPly(-1);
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
      // remember the review locally (no account): latest first, same PGN replaces.
      saveAnalysisCache(cache);
      setHistory(
        addReviewHistory({
          pgn: pgnForHistory,
          label: nextLabel,
          depth: depthForRun,
          date: Date.now(),
          plies: result.moves.length,
          accuracy: result.accuracy,
          opening: result.opening?.name ?? null,
        }),
      );
    } catch (err) {
      if (runIdRef.current !== runId) return;
      setError(err instanceof Error ? err.message : String(err));
      setPhase('idle');
    }
  }, [cache]);

  // A new job arrives when "Analyze this game" is pressed in the Play tab.
  useEffect(() => {
    if (!job) return;
    void startAnalysis(job.run, job.label);
  }, [job, startAnalysis]);

  const cancelAnalysis = () => {
    cancelRef.current = true;
    runIdRef.current += 1;
    getEngine().stop();
    setSummary(null);
    setPhase('idle');
  };

  const analyzePgn = () => {
    try {
      const imported = importPgn(pgnText);
      const nextLabel = describePgn(pgnText) || 'Imported PGN';
      void startAnalysis(imported, nextLabel, { pgn: pgnText });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const analyzeSample = () => {
    setPgnText(SAMPLE_PGN);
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

  const resetToIdle = () => {
    cancelRef.current = true;
    runIdRef.current += 1;
    setSummary(null);
    setRun(null);
    setPartialEvals([]);
    setSelectedPly(-1);
    setError(null);
    setPhase('idle');
  };

  const totalMoves = run?.moves.length ?? 0;
  const viewPly = Math.max(-1, Math.min(selectedPly, totalMoves - 1));
  const fens = run?.fens;
  const displayFen = fens && fens.length > 0 ? fens[viewPly + 1] ?? fens[0] ?? START_FEN : START_FEN;
  const positionIndex = fens && fens.length > 0 ? viewPly + 1 : -1;

  const graphEvals = useMemo<(WhiteEval | null)[]>(() => {
    if (summary) return summary.positions.map((position) => position.eval);
    return partialEvals;
  }, [summary, partialEvals]);

  const barEval = positionIndex >= 0 ? graphEvals[positionIndex] ?? null : null;

  const lastMove = run && viewPly >= 0 ? { from: run.moves[viewPly].from, to: run.moves[viewPly].to } : null;

  const arrows = useMemo<Arrow[]>(() => {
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
  }, [summary, viewPly]);

  const keyMoments = useMemo(() => (summary ? findKeyMoments(summary, 3) : []), [summary]);

  // Arrow keys navigate the game while a review is loaded.
  useEffect(() => {
    if (!run || phase === 'idle') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && ['TEXTAREA', 'INPUT', 'SELECT'].includes(target.tagName)) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setSelectedPly((ply) => Math.max(-1, ply - 1));
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setSelectedPly((ply) => Math.min(totalMoves - 1, ply + 1));
      } else if (event.key === 'Home') {
        event.preventDefault();
        setSelectedPly(-1);
      } else if (event.key === 'End') {
        event.preventDefault();
        setSelectedPly(totalMoves - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [run, phase, totalMoves]);

  const moveIndicator = (() => {
    if (!run) return 'No game loaded';
    if (viewPly < 0) return 'Starting position';
    const move = run.moves[viewPly];
    return `${moveNumber(viewPly)} ${move.san}`;
  })();

  const reviewedMove = summary && viewPly >= 0 ? summary.moves[viewPly] : null;
  const graphVisible = Boolean(run) && phase !== 'idle' && (fens?.length ?? 0) > 1;
  const progressPct = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  const bestLineSan = useMemo(() => {
    if (!reviewedMove) return [];
    return pvToSan(reviewedMove.fenBefore, reviewedMove.pv, 6);
  }, [reviewedMove]);

  return (
    <div className="review-layout">
      <section className="board-column">
        <div className="board-row">
          <EvalBar evaluation={barEval} orientation={orientation} />
          <div className="board-wrap">
            <BoardArea fen={displayFen} orientation={orientation} lastMove={lastMove} arrows={arrows} />
          </div>
        </div>

        <div className="nav-row">
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => setSelectedPly(-1)}
            disabled={!run || phase === 'idle' || viewPly <= -1}
            aria-label="First position"
          >
            <NavIcon name="first" />
          </button>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => setSelectedPly(Math.max(-1, viewPly - 1))}
            disabled={!run || phase === 'idle' || viewPly <= -1}
            aria-label="Previous move"
          >
            <NavIcon name="prev" />
          </button>
          <span className="nav-label">{moveIndicator}</span>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => setSelectedPly(Math.min(totalMoves - 1, viewPly + 1))}
            disabled={!run || phase === 'idle' || viewPly >= totalMoves - 1}
            aria-label="Next move"
          >
            <NavIcon name="next" />
          </button>
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => setSelectedPly(totalMoves - 1)}
            disabled={!run || phase === 'idle' || viewPly >= totalMoves - 1}
            aria-label="Last position"
          >
            <NavIcon name="last" />
          </button>
          <button
            type="button"
            className="btn btn-sm nav-flip"
            onClick={() => setOrientation((current) => (current === 'white' ? 'black' : 'white'))}
          >
            Flip
          </button>
        </div>

        {graphVisible && (
          <div className="graph-card">
            <EvalGraph
              evals={graphEvals}
              selectedPosition={positionIndex >= 0 ? positionIndex : null}
              onSelectPosition={(position) => setSelectedPly(position - 1)}
            />
            <div className="graph-caption">
              <span className="muted small">{label}</span>
              <span className="muted small">White advantage ↑ · click to jump</span>
            </div>
          </div>
        )}
      </section>

      <aside className="side-column">
        {error && (
          <div className="card card-error" role="alert">
            <p className="error-text">{error}</p>
          </div>
        )}

        {phase === 'analyzing' && (
          <div className="card">
            <h2 className="card-title">
              Analyzing <span className="spinner" aria-hidden="true" />
            </h2>
            <p className="muted small">{label}</p>
            <div className="progress" role="progressbar" aria-valuenow={progressPct} aria-valuemin={0} aria-valuemax={100}>
              <div className="progress-bar" style={{ width: `${progressPct}%` }} />
            </div>
            <p className="small progress-text">
              Position {progress.done} / {progress.total || '…'} · depth {runningDepth}
            </p>
            <button type="button" className="btn btn-block" onClick={cancelAnalysis}>
              Cancel
            </button>
          </div>
        )}

        {phase === 'done' && summary && run && (
          <>
            <div className="card">
              <div className="card-header-row">
                <h2 className="card-title">Game review</h2>
                <span className="muted small">depth {runningDepth}</span>
              </div>
              <p className="muted small review-label">{label}</p>
              {summary.opening && (
                <p className="opening-line">
                  <span className="muted small">Opening</span>
                  <span className="opening-name">
                    {summary.opening.name}
                    {summary.opening.namePlies > 0 && (
                      <span className="muted small"> · {Math.ceil(summary.opening.namePlies / 2)} moves of theory</span>
                    )}
                  </span>
                </p>
              )}
              <div className="acc-grid">
                {(['w', 'b'] as const).map((color) => (
                  <div className="acc-col" key={color}>
                    <span className="acc-side">{color === 'w' ? 'White' : 'Black'}</span>
                    <span className="acc-value" style={{ color: accuracyColor(summary.accuracy[color]) }}>
                      {summary.accuracy[color].toFixed(1)}%
                    </span>
                    <span className="muted small">avg loss {Math.round(summary.avgCpLoss[color])} cp</span>
                  </div>
                ))}
              </div>
              <div className="counts">
                {(['w', 'b'] as const).map((color) => {
                  const present = CLASSIFICATION_ORDER.filter((c) => summary.counts[color][c] > 0);
                  return (
                    <div className="counts-row" key={color}>
                      <span className="counts-side">{color === 'w' ? 'White' : 'Black'}</span>
                      <div className="counts-badges">
                        {present.length === 0 && <span className="muted small">—</span>}
                        {present.map((c) => (
                          <span className="count-chip" key={c}>
                            <ClassificationBadge classification={c} />
                            <span>{summary.counts[color][c]}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {keyMoments.length > 0 && (
              <div className="card">
                <div className="card-header-row">
                  <h2 className="card-title">Key moments</h2>
                  <span className="muted small">click to jump</span>
                </div>
                <div className="keymoments">
                  {keyMoments.map((moment) => (
                    <button
                      type="button"
                      key={moment.ply}
                      className={`keymoment ${viewPly === moment.ply ? 'active' : ''}`}
                      onClick={() => setSelectedPly(moment.ply)}
                    >
                      <span className="keymoment-head">
                        <span className="keymoment-move">
                          {moveNumber(moment.ply)} {run.moves[moment.ply]?.san}
                        </span>
                        <ClassificationBadge classification={moment.classification} />
                      </span>
                      <span className="keymoment-title">{moment.title}</span>
                      <span className="keymoment-detail">{moment.detail}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {reviewedMove && (
              <div className="card move-detail">
                <div className="move-detail-head">
                  <span className="move-detail-title">
                    {moveNumber(viewPly)} {reviewedMove.san}
                  </span>
                  <ClassificationBadge classification={reviewedMove.classification} size="md" withLabel />
                </div>
                <p className="muted small move-detail-desc">
                  {CLASSIFICATION_META[reviewedMove.classification].description}
                </p>
                <div className="detail-grid">
                  <div>
                    <span className="muted small">Move accuracy</span>
                    <strong>{reviewedMove.accuracy.toFixed(1)}%</strong>
                  </div>
                  <div>
                    <span className="muted small">Centipawn loss</span>
                    <strong>{Math.round(reviewedMove.cpLoss)}</strong>
                  </div>
                  <div>
                    <span className="muted small">Eval before</span>
                    <strong>{evalLabel(reviewedMove.evalBefore)}</strong>
                  </div>
                  <div>
                    <span className="muted small">Eval after</span>
                    <strong>{evalLabel(reviewedMove.evalAfter)}</strong>
                  </div>
                </div>
                {reviewedMove.bestMove && reviewedMove.bestMove !== reviewedMove.uci && (
                  <p className="engine-line">
                    <span className="muted small">Best was</span>{' '}
                    <strong>{uciToSan(reviewedMove.fenBefore, reviewedMove.bestMove) ?? reviewedMove.bestMove}</strong>
                    {bestLineSan.length > 0 && (
                      <span className="engine-pv">
                        {' '}
                        · line: {bestLineSan.join(' ')}
                      </span>
                    )}
                  </p>
                )}
                {reviewedMove.bestMove === reviewedMove.uci && bestLineSan.length > 1 && (
                  <p className="engine-line">
                    <span className="muted small">Line</span>{' '}
                    <span className="engine-pv">{bestLineSan.join(' ')}</span>
                  </p>
                )}
              </div>
            )}

            <div className="card">
              <div className="card-header-row">
                <h2 className="card-title">Moves</h2>
                <span className="muted small">← → to browse</span>
              </div>
              <MoveList
                moves={summary.moves.map((move) => ({ san: move.san, classification: move.classification }))}
                selected={viewPly >= 0 ? viewPly : null}
                onSelect={(ply) => setSelectedPly(ply)}
                maxHeight={300}
              />
              <button type="button" className="btn btn-block" onClick={resetToIdle}>
                Analyze another game
              </button>
            </div>
          </>
        )}

        {phase === 'analyzing' && run && (
          <div className="card">
            <div className="card-header-row">
              <h2 className="card-title">Moves</h2>
              <span className="muted small">browse while it runs</span>
            </div>
            <MoveList
              moves={run.moves.map((move) => ({ san: move.san }))}
              selected={viewPly >= 0 ? viewPly : null}
              onSelect={(ply) => setSelectedPly(ply)}
              maxHeight={300}
            />
          </div>
        )}

        {phase === 'idle' && (
          <>
            <div className="card">
              <h2 className="card-title">Review a game</h2>
              <p className="muted small">
                Paste a PGN, or play a game in the Play tab and press “Analyze this game”. Stockfish runs entirely in
                your browser, so reviews are unlimited and free.
              </p>
              <textarea
                className="pgn-input"
                value={pgnText}
                onChange={(event) => setPgnText(event.target.value)}
                placeholder={'1. e4 e5 2. Nf3 Nc6 3. Bb5 …'}
                rows={6}
                spellCheck={false}
                aria-label="PGN"
              />
              <div className="field-row">
                <label className="field">
                  <span className="field-label">Depth</span>
                  <select value={depth} onChange={(event) => setDepth(Number(event.target.value))}>
                    <option value={10}>Quick (10)</option>
                    <option value={13}>Standard (13)</option>
                    <option value={16}>Deep (16)</option>
                  </select>
                </label>
                <button type="button" className="btn btn-primary" onClick={analyzePgn}>
                  Analyze PGN
                </button>
              </div>
              <button type="button" className="btn btn-ghost btn-block" onClick={analyzeSample}>
                Try the sample game
              </button>
              <p className="hint">
                The engine (~7 MB) downloads once on first use, then is cached by your browser.
              </p>
            </div>

            {history.length > 0 && (
              <div className="card">
                <div className="card-header-row">
                  <h2 className="card-title">Recent reviews</h2>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setHistory(clearReviewHistory())}>
                    Clear
                  </button>
                </div>
                <ul className="history-list">
                  {history.map((entry) => (
                    <li className="history-item" key={entry.id}>
                      <button
                        type="button"
                        className="history-main"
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
                        className="history-remove"
                        aria-label={`Remove ${entry.label}`}
                        onClick={() => setHistory(removeReviewHistory(entry.id))}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="hint">Saved in this browser only — no account needed.</p>
              </div>
            )}
          </>
        )}
      </aside>
    </div>
  );
}
