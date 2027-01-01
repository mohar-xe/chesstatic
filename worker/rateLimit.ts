/**
 * In-memory token buckets used by the STB inference Durable Object.
 * Kept dependency-free so it can be unit tested outside the Workers runtime.
 */

export type BucketSpec = {
  /** Stable bucket key, e.g. `c:voice:<ip>` or `g:bot`. */
  key: string;
  /** Maximum number of tokens (burst size). */
  capacity: number;
  /** Tokens replenished per millisecond. */
  refillPerMs: number;
};

type BucketState = {
  tokens: number;
  updatedAt: number;
};

export type ConsumeResult =
  | { allowed: true; retryAfterMs: 0; deniedKey: null }
  | { allowed: false; retryAfterMs: number; deniedKey: string };

/**
 * Atomic all-or-nothing consumption over a set of buckets. A request must be
 * allowed by every bucket (per-client and global) before any bucket is debited,
 * so a rejected global limit does not also burn the client's tokens.
 */
export class TokenBuckets {
  private readonly buckets = new Map<string, BucketState>();
  private readonly maxKeys: number;

  constructor(maxKeys = 4096) {
    this.maxKeys = maxKeys;
  }

  consume(specs: readonly BucketSpec[], now = Date.now()): ConsumeResult {
    if (specs.length === 0) return { allowed: true, retryAfterMs: 0, deniedKey: null };

    let deniedKey: string | null = null;
    let retryAfterMs = 0;
    const touched: Array<{ state: BucketState; spec: BucketSpec }> = [];

    for (const spec of specs) {
      let state = this.buckets.get(spec.key);
      if (!state) {
        state = { tokens: spec.capacity, updatedAt: now };
        this.buckets.set(spec.key, state);
      }
      const elapsed = Math.max(0, now - state.updatedAt);
      state.tokens = Math.min(spec.capacity, state.tokens + elapsed * spec.refillPerMs);
      state.updatedAt = now;
      touched.push({ state, spec });

      if (state.tokens < 1) {
        const wait = Math.max(1, Math.ceil((1 - state.tokens) / spec.refillPerMs));
        retryAfterMs = Math.max(retryAfterMs, wait);
        if (deniedKey === null) deniedKey = spec.key;
      }
    }

    if (deniedKey !== null) {
      return { allowed: false, retryAfterMs, deniedKey };
    }

    for (const { state } of touched) state.tokens -= 1;
    this.prune(now);
    return { allowed: true, retryAfterMs: 0, deniedKey: null };
  }

  private prune(now: number): void {
    if (this.buckets.size <= this.maxKeys) return;
    // Drop the least recently touched quarter of the map. Active buckets are
    // refreshed on every consume call, so idle per-IP buckets go first.
    let remove = Math.ceil(this.maxKeys / 4);
    const entries = [...this.buckets.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt);
    for (const [key, state] of entries) {
      if (remove <= 0) break;
      if (state.updatedAt === now) continue;
      this.buckets.delete(key);
      remove -= 1;
    }
  }
}
