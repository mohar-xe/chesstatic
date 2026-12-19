import { useSyncExternalStore } from 'react';
import { UciEngine, type EngineTransport } from './engine';

/** Runs Stockfish inside a dedicated Web Worker. */
class WorkerTransport implements EngineTransport {
  private readonly worker: Worker;

  constructor(url: string) {
    this.worker = new Worker(url);
  }

  send(command: string): void {
    this.worker.postMessage(command);
  }

  onLine(handler: (line: string) => void): void {
    this.worker.onmessage = (event: MessageEvent) => {
      handler(typeof event.data === 'string' ? event.data : String(event.data));
    };
    this.worker.onerror = (event: ErrorEvent) => {
      console.error('[stockfish worker]', event.message);
    };
  }

  terminate(): void {
    this.worker.terminate();
  }
}

export type EngineStatus = 'idle' | 'loading' | 'ready' | 'error';

let engine: UciEngine | null = null;
let status: EngineStatus = 'idle';
const listeners = new Set<() => void>();

function setStatus(next: EngineStatus): void {
  if (status === next) return;
  status = next;
  for (const listener of listeners) listener();
}

/**
 * Lazily created singleton. The ~7 MB engine is only downloaded once the user
 * actually needs it (first bot move or first analysis).
 */
export function getEngine(): UciEngine {
  if (!engine) {
    const base = import.meta.env.BASE_URL || '/';
    engine = new UciEngine(new WorkerTransport(`${base}engine/stockfish-lite-single.js`));
    setStatus('loading');
    engine.ready.then(
      () => setStatus('ready'),
      () => setStatus('error'),
    );
  }
  return engine;
}

/** Stop an active Stockfish search without creating the engine if it is not loaded. */
export function stopEngine(): void {
  engine?.stop();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useEngineStatus(): EngineStatus {
  return useSyncExternalStore(
    subscribe,
    () => status,
    () => status,
  );
}
