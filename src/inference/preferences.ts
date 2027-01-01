import { useCallback, useSyncExternalStore } from 'react';
import type { InferenceOperation, InferencePreference } from './policy';

export type InferencePreferences = Record<InferenceOperation, InferencePreference>;

export const INFERENCE_PREFERENCES_KEY = 'chesstatic.inference.preferences.v1';

export const DEFAULT_INFERENCE_PREFERENCES: InferencePreferences = Object.freeze({
  voice: 'server-first',
  bot: 'server-first',
});

export type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function isPreference(value: unknown): value is InferencePreference {
  return value === 'server-first' || value === 'on-device';
}

export function parseInferencePreferences(raw: string | null | undefined): InferencePreferences {
  if (!raw) return { ...DEFAULT_INFERENCE_PREFERENCES };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_INFERENCE_PREFERENCES };
    }
    const record = parsed as Record<string, unknown>;
    return {
      voice: isPreference(record.voice) ? record.voice : DEFAULT_INFERENCE_PREFERENCES.voice,
      bot: isPreference(record.bot) ? record.bot : DEFAULT_INFERENCE_PREFERENCES.bot,
    };
  } catch {
    return { ...DEFAULT_INFERENCE_PREFERENCES };
  }
}

function defaultStorage(): PreferenceStorage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export type InferencePreferencesStore = {
  getSnapshot: () => InferencePreferences;
  getPreference: (operation: InferenceOperation) => InferencePreference;
  setPreference: (operation: InferenceOperation, preference: InferencePreference) => void;
  reset: () => void;
  subscribe: (listener: () => void) => () => void;
};

/**
 * Small persisted preference store. Defaults are server-first for both voice
 * and bots. In-memory when storage is unavailable (SSR, private mode, tests).
 */
export function createInferencePreferences(storage: PreferenceStorage | null = defaultStorage()): InferencePreferencesStore {
  let snapshot: InferencePreferences = parseInferencePreferences(
    (() => {
      try {
        return storage?.getItem(INFERENCE_PREFERENCES_KEY) ?? null;
      } catch {
        return null;
      }
    })(),
  );
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const persist = () => {
    try {
      storage?.setItem(INFERENCE_PREFERENCES_KEY, JSON.stringify(snapshot));
    } catch {
      // Storage failures (quota/private mode) keep the in-memory preference.
    }
  };

  return {
    getSnapshot: () => snapshot,
    getPreference: (operation) => snapshot[operation],
    setPreference: (operation, preference) => {
      if (!isPreference(preference) || snapshot[operation] === preference) return;
      snapshot = { ...snapshot, [operation]: preference };
      persist();
      emit();
    },
    reset: () => {
      snapshot = { ...DEFAULT_INFERENCE_PREFERENCES };
      try {
        storage?.removeItem(INFERENCE_PREFERENCES_KEY);
      } catch {
        // ignore storage failures
      }
      emit();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const inferencePreferences = createInferencePreferences();

/** React binding for the persisted inference preference of one operation. */
export function useInferencePreference(
  operation: InferenceOperation,
): [InferencePreference, (preference: InferencePreference) => void] {
  const snapshot = useSyncExternalStore(
    inferencePreferences.subscribe,
    inferencePreferences.getSnapshot,
    inferencePreferences.getSnapshot,
  );
  const set = useCallback(
    (preference: InferencePreference) => inferencePreferences.setPreference(operation, preference),
    [operation],
  );
  return [snapshot[operation], set];
}
