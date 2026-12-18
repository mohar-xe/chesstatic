/**
 * Review history stored locally in the browser (no account, no server).
 * Holds a compact snapshot per reviewed game — enough to list recent reviews
 * and re-open one (re-analysis runs again from the saved PGN, usually fast
 * because the engine's position cache is warm for the same depth).
 */

export type ReviewHistoryEntry = {
  id: string;
  /** PGN text of the reviewed game. */
  pgn: string;
  label: string;
  depth: number;
  /** Epoch milliseconds when the review finished. */
  date: number;
  plies: number;
  accuracy: { w: number; b: number };
  opening: string | null;
};

const STORAGE_KEY = 'chesstatic.reviewHistory.v1';
export const MAX_HISTORY = 12;

function getStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const probe = 'chesstatic.storageProbe';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    return null; // private mode / disabled storage
  }
}

function isEntry(value: unknown): value is ReviewHistoryEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.pgn === 'string' &&
    typeof v.label === 'string' &&
    typeof v.depth === 'number' &&
    typeof v.date === 'number' &&
    typeof v.plies === 'number' &&
    typeof v.accuracy === 'object' &&
    v.accuracy !== null &&
    typeof (v.accuracy as Record<string, unknown>).w === 'number' &&
    typeof (v.accuracy as Record<string, unknown>).b === 'number' &&
    (v.opening === null || typeof v.opening === 'string')
  );
}

export function loadReviewHistory(): ReviewHistoryEntry[] {
  const store = getStorage();
  if (!store) return [];
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isEntry).slice(0, MAX_HISTORY);
  } catch {
    return [];
  }
}

function persist(entries: ReviewHistoryEntry[]): void {
  const store = getStorage();
  if (!store) return;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_HISTORY)));
  } catch {
    // Quota exceeded: drop the oldest half and retry once.
    try {
      store.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, Math.max(1, Math.floor(entries.length / 2)))));
    } catch {
      // Give up silently — history is a convenience, not core data.
    }
  }
}

function newId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {
    // fall through
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Save a completed review. Reviews of the same PGN replace the older entry
 * (so re-analysing a game at a new depth doesn't clutter the list).
 */
export function addReviewHistory(input: Omit<ReviewHistoryEntry, 'id'>): ReviewHistoryEntry[] {
  const entry: ReviewHistoryEntry = { ...input, id: newId() };
  const existing = loadReviewHistory().filter((e) => e.pgn.trim() !== input.pgn.trim());
  const next = [entry, ...existing].slice(0, MAX_HISTORY);
  persist(next);
  return next;
}

export function removeReviewHistory(id: string): ReviewHistoryEntry[] {
  const next = loadReviewHistory().filter((e) => e.id !== id);
  persist(next);
  return next;
}

export function clearReviewHistory(): ReviewHistoryEntry[] {
  persist([]);
  return [];
}
