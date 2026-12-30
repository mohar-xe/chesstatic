import {
  parseBestMoveLine,
  parseInfoLine,
  type PvLine,
  type SearchResult,
} from './protocol';

/**
 * Transport abstraction so the engine can run inside a Web Worker in the
 * browser and inside the main thread when smoke-tested with Node.
 */
export interface EngineTransport {
  send(command: string): void;
  onLine(handler: (line: string) => void): void;
  /** Report a fatal transport error (worker failed to load or crashed). */
  onError?(handler: (error: Error) => void): void;
  terminate(): void;
}

export interface SearchOptions {
  /** Fixed search depth (plies). */
  depth?: number;
  /** Search for this many milliseconds. */
  movetime?: number;
  /** UCI skill level, 0 (weakest) .. 20 (full strength). */
  skill?: number;
  /** Number of principal variations. */
  multipv?: number;
  /** Hard timeout in ms; defaults to something sane for the chosen limit. */
  timeoutMs?: number;
  /** Called with partial results while the engine is thinking. */
  onUpdate?: (partial: SearchResult) => void;
  /** Abort this search (stops the engine; the promise rejects). */
  signal?: AbortSignal;
}

type Waiter = {
  test: (line: string) => boolean;
  resolve: (line: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type ActiveSearch = {
  lines: Map<number, PvLine>;
  onUpdate?: (partial: SearchResult) => void;
  resolve: (result: SearchResult) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  aborted?: boolean;
  signal?: AbortSignal;
  onAbort?: () => void;
};

function detachAbort(active: ActiveSearch): void {
  if (active.signal && active.onAbort) {
    active.signal.removeEventListener('abort', active.onAbort);
  }
  active.signal = undefined;
  active.onAbort = undefined;
}

function snapshot(lines: Map<number, PvLine>): SearchResult {
  const sorted = [...lines.values()].sort((a, b) => a.multipv - b.multipv);
  const depth = sorted.reduce((max, line) => Math.max(max, line.depth), 0);
  return {
    bestMove: null,
    ponder: null,
    lines: sorted,
    depth,
  };
}

/**
 * Serialized UCI client. Every public `search()` call waits for the previous
 * one to finish, so callers never have to think about engine concurrency.
 */
export class UciEngine {
  readonly ready: Promise<void>;
  private readonly transport: EngineTransport;
  private readonly waiters: Waiter[] = [];
  private activeSearch: ActiveSearch | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;
  private options = { skill: 20, multipv: 1 };
  private initError: Error | null = null;
  private failure: Error | null = null;

  constructor(transport: EngineTransport) {
    this.transport = transport;
    transport.onLine((line) => this.handleLine(line));
    transport.onError?.((error) => this.handleFailure(error));
    this.ready = this.init();
    // Avoid unhandled rejection warnings if nobody awaits `ready` directly.
    this.ready.catch(() => undefined);
  }

  get skill(): number {
    return this.options.skill;
  }

  /** True after a fatal worker error; the client should create a new engine. */
  get failed(): boolean {
    return this.failure !== null;
  }

  private async init(): Promise<void> {
    try {
      // First start downloads the ~7 MB WASM file, which can take a while on slow
      // mobile connections. A worker error rejects this wait immediately.
      await this.sendAndWait('uci', (line) => line.trim() === 'uciok', 60_000, 'Engine did not answer "uci".');
      this.transport.send('setoption name Threads value 1');
      this.transport.send('setoption name Hash value 32');
      this.transport.send('setoption name Skill Level value 20');
      this.transport.send('setoption name MultiPV value 1');
      await this.sendAndWait('isready', (line) => line.trim() === 'readyok', 30_000, 'Engine failed to become ready.');
    } catch (error) {
      this.initError = error instanceof Error ? error : new Error(String(error));
      throw this.initError;
    }
  }

  private sendAndWait(
    command: string,
    test: (line: string) => boolean,
    timeoutMs: number,
    errorMessage: string,
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.findIndex((w) => w.timer === timer);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error(errorMessage));
      }, timeoutMs);
      this.waiters.push({ test, resolve, reject, timer });
      this.transport.send(command);
    });
  }

  /** Reject everything in flight when the worker dies, so callers do not hang. */
  private handleFailure(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    if (!this.initError) this.initError = error;
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    const active = this.activeSearch;
    if (active) {
      clearTimeout(active.timer);
      detachAbort(active);
      this.activeSearch = null;
      active.reject(error);
    }
  }

  private handleLine(raw: string): void {
    const line = String(raw).trim();
    if (!line) return;

    for (let i = 0; i < this.waiters.length; i++) {
      const waiter = this.waiters[i];
      if (waiter.test(line)) {
        clearTimeout(waiter.timer);
        this.waiters.splice(i, 1);
        waiter.resolve(line);
        return;
      }
    }

    const active = this.activeSearch;
    if (!active) return;

    const best = parseBestMoveLine(line);
    if (best) {
      clearTimeout(active.timer);
      this.activeSearch = null;
      detachAbort(active);
      if (active.aborted) {
        active.reject(new Error('Search aborted'));
        return;
      }
      active.resolve({
        bestMove: best.bestMove,
        ponder: best.ponder,
        lines: [...active.lines.values()].sort((a, b) => a.multipv - b.multipv),
        depth: [...active.lines.values()].reduce((max, l) => Math.max(max, l.depth), 0),
      });
      return;
    }

    const info = parseInfoLine(line);
    if (!info) return;
    const multipv = info.multipv ?? 1;
    const previous = active.lines.get(multipv);
    const depth = info.depth ?? previous?.depth ?? 0;
    const score = info.bound ? previous?.score ?? null : info.score ?? previous?.score ?? null;
    const pv = info.pv ?? previous?.pv ?? [];
    // Never let a shallow line overwrite a deeper one unless it is the same depth.
    if (previous && depth < previous.depth) return;
    active.lines.set(multipv, { multipv, depth, score, pv });
    if (active.onUpdate) active.onUpdate(snapshot(active.lines));
  }

  /**
   * Run a search on `fen`. Resolves when the engine emits `bestmove`.
   * Calls are queued; the returned promise settles even if a prior search fails.
   */
  search(fen: string, opts: SearchOptions = {}): Promise<SearchResult> {
    const run = () => {
      if (opts.signal?.aborted) throw new Error('Search aborted');
      return this.runSearch(fen, opts);
    };
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async runSearch(fen: string, opts: SearchOptions): Promise<SearchResult> {
    await this.ready;
    if (this.failure) throw this.failure;
    if (this.disposed) throw new Error('Engine has been disposed.');
    if (opts.signal?.aborted) throw new Error('Search aborted');

    const skill = opts.skill ?? 20;
    const multipv = opts.multipv ?? 1;
    if (skill !== this.options.skill) {
      this.transport.send(`setoption name Skill Level value ${skill}`);
      this.options.skill = skill;
    }
    if (multipv !== this.options.multipv) {
      this.transport.send(`setoption name MultiPV value ${multipv}`);
      this.options.multipv = multipv;
    }

    const limit = opts.depth
      ? `depth ${opts.depth}`
      : opts.movetime
        ? `movetime ${opts.movetime}`
        : 'depth 12';
    const timeoutMs = opts.timeoutMs ?? (opts.movetime ? opts.movetime + 20_000 : 90_000);

    return new Promise<SearchResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.activeSearch?.timer !== timer) return;
        const active = this.activeSearch;
        this.activeSearch = null;
        if (active) detachAbort(active);
        this.transport.send('stop');
        reject(new Error('Engine search timed out.'));
      }, timeoutMs);

      const active: ActiveSearch = {
        lines: new Map(),
        onUpdate: opts.onUpdate,
        resolve,
        reject,
        timer,
      };
      const signal = opts.signal;
      if (signal) {
        active.signal = signal;
        active.onAbort = () => {
          if (this.activeSearch !== active || active.aborted) return;
          active.aborted = true;
          this.transport.send('stop');
        };
        if (signal.aborted) {
          clearTimeout(timer);
          this.activeSearch = null;
          reject(new Error('Search aborted'));
          return;
        }
        signal.addEventListener('abort', active.onAbort, { once: true });
      }
      this.activeSearch = active;
      this.transport.send(`position fen ${fen}`);
      this.transport.send(`go ${limit}`);
    });
  }

  /** Ask the engine to stop the current search; it will still emit `bestmove`. */
  stop(): void {
    if (this.activeSearch) this.transport.send('stop');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Engine disposed.'));
    }
    if (this.activeSearch) {
      clearTimeout(this.activeSearch.timer);
      this.activeSearch.reject(new Error('Engine disposed.'));
      this.activeSearch = null;
    }
    this.transport.terminate();
  }
}
