import { DurableObject } from 'cloudflare:workers';
import { TokenBuckets, type BucketSpec } from './rateLimit';

type ConsumeRequest = {
  buckets?: unknown;
};

type LimiterEnv = Record<string, never>;

const MAX_BUCKETS_PER_CALL = 8;
const MAX_KEY_LENGTH = 256;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseBuckets(value: unknown): BucketSpec[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_BUCKETS_PER_CALL) {
    return null;
  }
  const specs: BucketSpec[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const key = typeof entry.key === 'string' ? entry.key.trim() : '';
    const capacity = entry.capacity;
    const refillPerMs = entry.refillPerMs;
    if (
      !key ||
      key.length > MAX_KEY_LENGTH ||
      typeof capacity !== 'number' ||
      !Number.isFinite(capacity) ||
      capacity < 1 ||
      capacity > 100_000 ||
      typeof refillPerMs !== 'number' ||
      !Number.isFinite(refillPerMs) ||
      refillPerMs <= 0 ||
      refillPerMs > 100
    ) {
      return null;
    }
    specs.push({ key, capacity, refillPerMs });
  }
  return specs;
}

/**
 * Single Durable Object instance (`global`) that atomically applies per-client
 * and global STB inference token buckets. Keeping this in a DO gives us a
 * consistent budget across Worker isolates without adding a D1 table to the
 * hot path.
 */
export class InferenceLimiter extends DurableObject<LimiterEnv> {
  private readonly buckets = new TokenBuckets();

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/consume') {
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    let body: ConsumeRequest;
    try {
      body = (await request.json()) as ConsumeRequest;
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const specs = parseBuckets(isRecord(body) ? body.buckets : null);
    if (!specs) {
      return new Response(JSON.stringify({ error: 'Invalid buckets' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const result = this.buckets.consume(specs);
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }
}
