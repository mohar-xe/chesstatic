import { useEffect, useState } from 'react';
import { getEngine } from '../engine/client';
import {
  evaluateTerminalFen,
  fenTurn,
  scoreToWhiteEval,
  type WhiteEval,
} from '../chess/review';

/** Shallow depth keeps the live bar fast and leaves the engine free for bot moves. */
const LIVE_EVAL_DEPTH = 12;

/**
 * Evaluate the live board position for the casual evaluation bar.
 * Returns null while disabled, paused, or before the first score arrives.
 */
export function useLiveEval(enabled: boolean, fen: string, paused = false): WhiteEval | null {
  const [evaluation, setEvaluation] = useState<WhiteEval | null>(null);

  useEffect(() => {
    if (!enabled) {
      setEvaluation(null);
      return;
    }
    const terminal = evaluateTerminalFen(fen);
    if (terminal) {
      setEvaluation(terminal.eval);
      return;
    }
    if (paused) {
      setEvaluation(null);
      return;
    }
    const turn = fenTurn(fen);
    const controller = new AbortController();
    let cancelled = false;
    void getEngine()
      .search(fen, {
        depth: LIVE_EVAL_DEPTH,
        skill: 20,
        signal: controller.signal,
        onUpdate: (partial) => {
          const top = partial.lines[0];
          if (top?.score && !cancelled) setEvaluation(scoreToWhiteEval(top.score, turn));
        },
      })
      .then((result) => {
        if (cancelled) return;
        const top = result.lines[0];
        setEvaluation(scoreToWhiteEval(top?.score ?? null, turn));
      })
      .catch(() => {
        // Aborted searches and engine errors keep the current value.
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [enabled, fen, paused]);

  return evaluation;
}
