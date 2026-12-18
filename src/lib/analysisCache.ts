/**
 * Persisted copy of the review engine's position cache.
 *
 * Reviews are cached by `depth|fen`. Keeping the cache in localStorage means
 * re-opening a saved review (or re-running a game you already analysed in an
 * earlier session) is near-instant instead of re-searching every position.
 * Entries are small (a score + up to a few PV moves) and capped.
 */

import type { PositionAnalysis } from '../chess/review';

const STORAGE_KEY = 'chesstatic.analysisCache.v1';
const MAX_ENTRIES = 400;

function getStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function isAnalysis(value: unknown): value is PositionAnalysis {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const ev = v.eval as Record<string, unknown> | undefined;
  return Boolean(
    ev &&
      typeof ev.cp === 'number' &&
      (ev.mate === null || typeof ev.mate === 'number') &&
      Array.isArray(v.pv) &&
      (v.bestMove === null || typeof v.bestMove === 'string'),
  );
}

export function loadAnalysisCache(): Map<string, PositionAnalysis> {
  const cache = new Map<string, PositionAnalysis>();
  const store = getStorage();
  if (!store) return cache;
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return cache;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return cache;
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isAnalysis(value)) cache.set(key, value);
    }
  } catch {
    // Corrupt or unreadable storage — start fresh.
  }
  return cache;
}

export function saveAnalysisCache(cache: Map<string, PositionAnalysis>): void {
  const store = getStorage();
  if (!store) return;
  try {
    const keys = [...cache.keys()];
    const kept = keys.length > MAX_ENTRIES ? keys.slice(keys.length - MAX_ENTRIES) : keys;
    const payload: Record<string, PositionAnalysis> = {};
    for (const key of kept) {
      const value = cache.get(key);
      if (value) payload[key] = value;
    }
    store.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Quota exceeded / storage disabled: in-memory caching still works.
  }
}
