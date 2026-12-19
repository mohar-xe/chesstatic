import { useSyncExternalStore } from 'react';

export type MaiaStatus = 'idle' | 'loading' | 'ready' | 'error';

export type MaiaState = {
  status: MaiaStatus;
  /** Bytes downloaded so far (model parts). */
  loaded: number;
  /** Total model bytes, 0 until the manifest arrives. */
  total: number;
  error: string | null;
  /** True when all model parts were found in the Cache API. */
  cached: boolean;
};

export type MaiaMoveResult = {
  uci: string;
  san: string;
  p: number;
  winProb?: number;
};

const CACHE_NAME = 'chesstatic-maia-v1';
const MANIFEST_FILE = 'models/maia-backbone.v1.json';

let state: MaiaState = { status: 'idle', loaded: 0, total: 0, error: null, cached: false };
const listeners = new Set<() => void>();

function setState(patch: Partial<MaiaState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMaiaState(): MaiaState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
}

function appBaseUrl(): string {
  return new URL(import.meta.env.BASE_URL || '/', window.location.origin).href;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

let worker: Worker | null = null;
let loadPromise: Promise<void> | null = null;
let loadResolve: (() => void) | null = null;
let loadReject: ((error: Error) => void) | null = null;
let nextRequestId = 1;
const pending = new Map<
  number,
  { resolve: (result: MaiaMoveResult) => void; reject: (error: Error) => void }
>();

function rejectPending(message: string): void {
  for (const [id, waiter] of pending) {
    pending.delete(id);
    waiter.reject(new Error(message));
  }
}

function failLoad(message: string): void {
  setState({ status: 'error', error: message });
  const reject = loadReject;
  loadReject = null;
  loadResolve = null;
  loadPromise = null;
  reject?.(new Error(message));
}

function handleMessage(event: MessageEvent): void {
  const message = event.data as
    | { type: 'progress'; loaded: number; total: number }
    | { type: 'cached'; bytes: number }
    | { type: 'ready' }
    | { type: 'error'; id?: number; message: string }
    | ({ type: 'result'; id: number } & MaiaMoveResult);
  if (!message || typeof message !== 'object') return;

  switch (message.type) {
    case 'progress':
      if (state.status === 'loading') {
        setState({ loaded: message.loaded, total: message.total });
      }
      break;
    case 'ready': {
      const total = state.total;
      setState({ status: 'ready', loaded: total, total, error: null, cached: true });
      const resolve = loadResolve;
      loadResolve = null;
      loadReject = null;
      loadPromise = null;
      resolve?.();
      break;
    }
    case 'error': {
      const error = new Error(message.message || 'Maia worker error');
      if (message.id !== undefined) {
        const waiter = pending.get(message.id);
        pending.delete(message.id);
        waiter?.reject(error);
      } else if (state.status === 'loading' || loadPromise) {
        failLoad(error.message);
      } else {
        setState({ status: 'error', error: error.message });
      }
      break;
    }
    case 'result': {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      waiter?.resolve({
        uci: message.uci,
        san: message.san,
        p: message.p,
        winProb: message.winProb,
      });
      break;
    }
  }
}

function ensureWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = handleMessage;
    worker.onerror = (event) => {
      const message = event.message || 'Maia worker failed to start';
      try {
        worker?.terminate();
      } catch {
        // Ignore termination errors.
      }
      worker = null;
      rejectPending(message);
      failLoad(message);
    };
  }
  return worker;
}

/** Start downloading + creating the shared Maia model (idempotent). */
export function ensureMaiaModel(): Promise<void> {
  if (state.status === 'ready') return Promise.resolve();
  if (loadPromise) return loadPromise;
  const activeWorker = ensureWorker();
  setState({ status: 'loading', loaded: 0, total: 0, error: null });
  loadPromise = new Promise<void>((resolve, reject) => {
    loadResolve = resolve;
    loadReject = reject;
  });
  activeWorker.postMessage({ type: 'init', baseUrl: appBaseUrl() });
  return loadPromise;
}

/** Ask the worker for one sampled move using a 128-float bot embedding. */
export async function chooseMaiaMove(
  fen: string,
  embedding: readonly number[],
  options: { temperature?: number; seed?: number } = {},
): Promise<MaiaMoveResult> {
  if (embedding.length !== 128) {
    throw new Error(`Bot embedding must have 128 values, got ${embedding.length}`);
  }
  await ensureMaiaModel();
  const activeWorker = ensureWorker();
  const id = nextRequestId++;
  const promise = new Promise<MaiaMoveResult>((resolve, reject) => {
    pending.set(id, { resolve, reject });
  });
  activeWorker.postMessage({
    type: 'predict',
    id,
    fen,
    embedding: Array.from(embedding),
    temperature: options.temperature,
    seed: options.seed,
  });
  return promise;
}

/** Check the Cache API for previously downloaded model parts (for UI hints). */
export async function probeMaiaCache(): Promise<boolean> {
  try {
    const base = appBaseUrl();
    const response = await fetch(new URL(MANIFEST_FILE, base));
    if (!response.ok) return false;
    const manifest = (await response.json()) as { parts: { file: string }[] };
    const cache = await caches.open(CACHE_NAME);
    for (const part of manifest.parts) {
      const hit = await cache.match(new URL(`models/${part.file}`, base).href);
      if (!hit) {
        if (state.cached) setState({ cached: false });
        return false;
      }
    }
    if (!state.cached) setState({ cached: true });
    return true;
  } catch {
    return false;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export function maiaErrorMessage(error: unknown): string {
  return errorMessage(error);
}
