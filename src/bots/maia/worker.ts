/// <reference lib="webworker" />
/**
 * Web Worker that runs the Maia4All backbone through ONNX Runtime Web (WASM).
 *
 * The model is one shared graph (int8 + fp16 storage, ~27 MB) split into two
 * files below the 25 MiB static-asset limit. Conditioning embeddings (base bot
 * or a friend adapter) are passed at inference time; only the 128 floats travel
 * per bot, so no per-friend model file is needed.
 */
import * as ort from 'onnxruntime-web/wasm';
import {
  decodeMoves,
  decodeValue,
  encodePosition,
  mulberry32,
  sampleMove,
} from '@indiefoundry/maia2-onnx';

const CACHE_NAME = 'chesstatic-maia-v1';
const MANIFEST_FILE = 'models/maia-backbone.v1.json';

type InitRequest = { type: 'init'; baseUrl: string };
type PredictRequest = {
  type: 'predict';
  id: number;
  fen: string;
  embedding: number[];
  temperature?: number;
  seed?: number;
};
type Request = InitRequest | PredictRequest;

type PartInfo = { file: string; bytes: number };
type Manifest = { version: string; totalBytes: number; parts: PartInfo[] };

ort.env.wasm.numThreads = 1;
ort.env.wasm.simd = true;

let sessionPromise: Promise<ort.InferenceSession> | null = null;

function post(message: unknown): void {
  self.postMessage(message);
}

async function openCache(): Promise<Cache | null> {
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null; // Cache API unavailable (private mode, insecure origin, tests)
  }
}

async function readPart(
  response: Response,
  expectedBytes: number,
  offset: number,
  total: number,
): Promise<Uint8Array> {
  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    post({ type: 'progress', loaded: offset + buffer.byteLength, total });
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  let lastReport = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.byteLength;
      const now = performance.now();
      if (now - lastReport > 120) {
        lastReport = now;
        post({ type: 'progress', loaded: offset + received, total });
      }
    }
  }
  if (chunks.length === 1) {
    const chunk = chunks[0]!;
    post({ type: 'progress', loaded: offset + chunk.byteLength, total });
    return chunk;
  }
  const combined = new Uint8Array(received || expectedBytes);
  let written = 0;
  for (const chunk of chunks) {
    combined.set(chunk, written);
    written += chunk.byteLength;
  }
  post({ type: 'progress', loaded: offset + written, total });
  return combined.subarray(0, written);
}

async function downloadModel(baseUrl: string): Promise<Uint8Array> {
  const manifestUrl = new URL(MANIFEST_FILE, baseUrl).href;
  const manifestResponse = await fetch(manifestUrl);
  if (!manifestResponse.ok) {
    throw new Error(`Could not read the Maia model manifest (${manifestResponse.status})`);
  }
  const manifest = (await manifestResponse.json()) as Manifest;
  const cache = await openCache();
  const chunks: Uint8Array[] = [];
  let offset = 0;

  post({ type: 'progress', loaded: 0, total: manifest.totalBytes });
  for (const part of manifest.parts) {
    const url = new URL(`models/${part.file}`, baseUrl).href;
    let response: Response | undefined = cache ? await cache.match(url) : undefined;
    if (response) {
      // Cached parts are read straight from the Cache API.
      post({ type: 'cached', bytes: part.bytes });
    } else {
      response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Maia model part ${part.file} failed to download (${response.status})`);
      }
      if (cache) {
        try {
          await cache.put(url, response.clone());
        } catch {
          // Ignore quota/cache failures; the model still loads from memory.
        }
      }
    }
    const bytes = await readPart(response, part.bytes, offset, manifest.totalBytes);
    chunks.push(bytes);
    offset += bytes.byteLength;
  }

  const combined = new Uint8Array(offset);
  let written = 0;
  for (const chunk of chunks) {
    combined.set(chunk, written);
    written += chunk.byteLength;
  }
  post({ type: 'progress', loaded: offset, total: manifest.totalBytes });
  return combined;
}

function initSession(baseUrl: string): Promise<ort.InferenceSession> {
  if (sessionPromise) return sessionPromise;
  sessionPromise = (async () => {
    try {
      const bytes = await downloadModel(baseUrl);
      ort.env.wasm.wasmPaths = new URL('ort/', baseUrl).href;
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      post({ type: 'ready' });
      return session;
    } catch (error) {
      sessionPromise = null;
      throw error;
    }
  })();
  return sessionPromise;
}

async function predict(request: PredictRequest): Promise<void> {
  const session = await sessionPromise;
  if (!session) throw new Error('Maia model is not loaded');
  if (!Array.isArray(request.embedding) || request.embedding.length !== 128) {
    throw new Error('Expected a 128-dimensional bot embedding');
  }
  const encoded = encodePosition(request.fen);
  const embeddingA = new Float32Array(request.embedding);
  const embeddingB = new Float32Array(request.embedding);
  const feeds: Record<string, ort.Tensor> = {
    boards: new ort.Tensor('float32', encoded.planes, [1, 18, 8, 8]),
    active_embedding: new ort.Tensor('float32', embeddingA, [1, 128]),
    opponent_embedding: new ort.Tensor('float32', embeddingB, [1, 128]),
  };
  const outputs = await session.run(feeds);
  const logits = outputs['logits_move']?.data as Float32Array | undefined;
  const value = outputs['logits_value']?.data as Float32Array | undefined;
  if (!logits || logits.length !== 1880) {
    throw new Error('Unexpected Maia model output');
  }
  const moves = decodeMoves(logits, request.fen);
  const rng =
    request.seed === undefined ? Math.random : mulberry32(Math.floor(request.seed));
  const chosen = sampleMove(
    { moves },
    { temperature: request.temperature ?? 1, rng },
  );
  const win =
    value && value.length > 0 ? decodeValue(value[0]!, request.fen) : undefined;
  post({
    type: 'result',
    id: request.id,
    uci: chosen.uci,
    san: chosen.san,
    p: chosen.p,
    winProb: win?.winProb,
  });
}

self.onmessage = (event: MessageEvent<Request>) => {
  const request = event.data;
  if (request.type === 'init') {
    initSession(request.baseUrl).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      post({ type: 'error', message });
    });
    return;
  }
  if (request.type === 'predict') {
    predict(request).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      post({ type: 'error', id: request.id, message });
    });
    return;
  }
};

self.onerror = (event) => {
  const message =
    typeof event === 'string'
      ? event
      : 'message' in event && typeof event.message === 'string' && event.message
        ? event.message
        : 'Maia worker crashed';
  post({ type: 'error', message });
};
