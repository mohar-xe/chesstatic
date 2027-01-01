/**
 * Lazy on-device ChessASR boundary (issue #3).
 *
 * The actual TinyASR WASM package/model is produced by mohar-xe/chess_speech#3
 * and served under `public/models/chess-asr-v1.*`. This module never loads it
 * until the user explicitly picks on-device voice, validates the versioned
 * manifest, and degrades cleanly to a typed error (so callers can offer retry
 * or type-move) when the assets are absent or unsupported.
 */
import type { VoiceTranscribeResult } from '../voice/transcribe';

export const CHESS_ASR_MANIFEST_URL = '/models/chess-asr-v1.json';
export const CHESS_ASR_MODEL_ID = 'chess-asr-v1';
export const CHESS_ASR_DOWNLOAD_LABEL = 'ChessASR model (~32 MB) + runtime';

export type ChessAsrManifestPart = {
  url: string;
  bytes: number;
  sha256: string;
};

export type ChessAsrManifest = {
  id: string;
  version: string;
  /** Same-origin ES module exporting `createChessAsrEngine`. */
  moduleUrl: string;
  totalBytes: number;
  sha256: string;
  /** Versioned model/runtime/VAD parts; Cloudflare caps each asset at 25 MiB. */
  parts: ChessAsrManifestPart[];
};

export type OnDeviceVoiceProgressPhase = 'manifest' | 'loading' | 'ready' | 'transcribing';

export type OnDeviceVoiceProgress = {
  phase: OnDeviceVoiceProgressPhase;
  loadedBytes?: number;
  totalBytes?: number;
  ratio?: number;
};

export type OnDeviceVoiceErrorCode =
  | 'unsupported'
  | 'missing_assets'
  | 'invalid_manifest'
  | 'download_failed'
  | 'load_failed'
  | 'transcribe_failed'
  | 'cancelled';

export class OnDeviceVoiceError extends Error {
  readonly code: OnDeviceVoiceErrorCode;

  constructor(code: OnDeviceVoiceErrorCode, message: string) {
    super(message);
    this.name = 'OnDeviceVoiceError';
    this.code = code;
  }
}

export type ChessAsrEngine = {
  transcribeWav(
    wav: Uint8Array,
    options?: { signal?: AbortSignal },
  ): Promise<string | { text: string }>;
  dispose?: () => void;
};

export type ChessAsrModule = {
  createChessAsrEngine?: (options: {
    manifest: ChessAsrManifest;
    fetcher: typeof fetch;
    signal?: AbortSignal;
    onProgress?: (progress: OnDeviceVoiceProgress) => void;
  }) => Promise<ChessAsrEngine> | ChessAsrEngine;
  default?: unknown;
};

export type OnDeviceVoiceOptions = {
  fetcher?: typeof fetch;
  manifestUrl?: string;
  onProgress?: (progress: OnDeviceVoiceProgress) => void;
  /** Test seam: replace the dynamic module import. */
  importModule?: (url: string) => Promise<ChessAsrModule>;
  /** Test seam: bypass browser capability detection. */
  assumeSupported?: boolean;
};

export type OnDeviceVoiceTranscriber = {
  (wav: Uint8Array, options: { signal: AbortSignal }): Promise<VoiceTranscribeResult>;
  dispose: () => void;
  /** For UI labels: whether the browser can plausibly run WASM voice. */
  supported: boolean;
};

async function defaultImportModule(url: string): Promise<ChessAsrModule> {
  return (await import(/* @vite-ignore */ url)) as ChessAsrModule;
}

export function isOnDeviceVoiceSupported(): boolean {
  return (
    typeof WebAssembly === 'object' &&
    typeof fetch === 'function' &&
    typeof Promise === 'function'
  );
}

const SHA256_RE = /^[a-f0-9]{64}$/i;

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function validateManifest(value: unknown): ChessAsrManifest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.id !== CHESS_ASR_MODEL_ID) return null;
  if (typeof record.version !== 'string' || !record.version.trim()) return null;
  if (typeof record.moduleUrl !== 'string' || !record.moduleUrl.startsWith('/')) return null;
  if (record.manifestVersion !== undefined && record.manifestVersion !== 1) return null;
  if (!isPositiveFinite(record.totalBytes)) return null;
  if (typeof record.sha256 !== 'string' || !SHA256_RE.test(record.sha256)) return null;
  if (!Array.isArray(record.parts) || record.parts.length === 0) return null;
  const parts: ChessAsrManifestPart[] = [];
  for (const part of record.parts) {
    if (!part || typeof part !== 'object') return null;
    const p = part as Record<string, unknown>;
    if (typeof p.url !== 'string' || !p.url.startsWith('/')) return null;
    if (!isPositiveFinite(p.bytes)) return null;
    if (typeof p.sha256 !== 'string' || !SHA256_RE.test(p.sha256)) return null;
    parts.push({ url: p.url, bytes: p.bytes, sha256: p.sha256.toLowerCase() });
  }
  return {
    id: record.id,
    version: record.version,
    moduleUrl: record.moduleUrl,
    totalBytes: record.totalBytes,
    sha256: record.sha256.toLowerCase(),
    parts,
  };
}

/** Lower-case hex SHA-256 for manifest/part integrity checks. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new OnDeviceVoiceError('unsupported', 'SHA-256 verification is not available in this browser.');
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** Verify a downloaded model/runtime part against its manifest checksum. */
export async function verifyChessAsrPart(
  bytes: Uint8Array,
  part: Pick<ChessAsrManifestPart, 'sha256'>,
): Promise<boolean> {
  const actual = await sha256Hex(bytes);
  return actual === part.sha256.toLowerCase();
}

function isAbortError(error: unknown): boolean {
  if (error instanceof OnDeviceVoiceError && error.code === 'cancelled') return true;
  return (
    error !== null &&
    typeof error === 'object' &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

/**
 * Create a lazy transcriber compatible with `VoiceMoveSession`'s
 * `transcribeOnDevice` option. The engine is loaded/created once on first use
 * and disposed via `dispose()`.
 */
export function createOnDeviceVoiceTranscriber(
  options: OnDeviceVoiceOptions = {},
): OnDeviceVoiceTranscriber {
  const fetcher = options.fetcher ?? fetch;
  const manifestUrl = options.manifestUrl ?? CHESS_ASR_MANIFEST_URL;
  const importModule = options.importModule ?? defaultImportModule;
  const supported = options.assumeSupported ?? isOnDeviceVoiceSupported();

  let enginePromise: Promise<{ engine: ChessAsrEngine; manifest: ChessAsrManifest }> | null = null;
  let disposed = false;

  const loadManifest = async (signal?: AbortSignal): Promise<ChessAsrManifest> => {
    options.onProgress?.({ phase: 'manifest' });
    let response: Response;
    try {
      response = await fetcher(manifestUrl, { method: 'GET', signal });
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) {
        throw new OnDeviceVoiceError('cancelled', 'On-device voice load cancelled.');
      }
      throw new OnDeviceVoiceError(
        'download_failed',
        'Could not download the on-device voice manifest.',
      );
    }
    if (response.status === 404) {
      throw new OnDeviceVoiceError(
        'missing_assets',
        'On-device voice assets are not available in this build. Try the server again or type the move.',
      );
    }
    if (!response.ok) {
      throw new OnDeviceVoiceError(
        'download_failed',
        'Could not download the on-device voice manifest.',
      );
    }
    let body: string;
    try {
      body = await response.text();
    } catch {
      throw new OnDeviceVoiceError('invalid_manifest', 'The on-device voice manifest is invalid.');
    }
    // A missing asset under the SPA fallback returns index.html with status 200.
    const contentType = response.headers.get('content-type') ?? '';
    if (/text\/html/i.test(contentType) || /^\s*</.test(body)) {
      throw new OnDeviceVoiceError(
        'missing_assets',
        'On-device voice assets are not available in this build. Try the server again or type the move.',
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new OnDeviceVoiceError('invalid_manifest', 'The on-device voice manifest is invalid.');
    }
    const manifest = validateManifest(parsed);
    if (!manifest) {
      throw new OnDeviceVoiceError('invalid_manifest', 'The on-device voice manifest is invalid.');
    }
    return manifest;
  };

  const loadEngine = async (signal?: AbortSignal) => {
    if (!supported) {
      throw new OnDeviceVoiceError(
        'unsupported',
        'On-device voice is not supported in this browser. Try the server again or type the move.',
      );
    }
    const manifest = await loadManifest(signal);
    if (signal?.aborted) {
      throw new OnDeviceVoiceError('cancelled', 'On-device voice load cancelled.');
    }
    options.onProgress?.({
      phase: 'loading',
      loadedBytes: 0,
      totalBytes: manifest.totalBytes,
      ratio: manifest.totalBytes ? 0 : undefined,
    });

    let mod: ChessAsrModule;
    try {
      mod = await importModule(manifest.moduleUrl);
    } catch {
      throw new OnDeviceVoiceError(
        'missing_assets',
        'On-device voice assets are not available in this build. Try the server again or type the move.',
      );
    }
    if (signal?.aborted) {
      throw new OnDeviceVoiceError('cancelled', 'On-device voice load cancelled.');
    }
    if (typeof mod.createChessAsrEngine !== 'function') {
      throw new OnDeviceVoiceError('load_failed', 'The on-device voice runtime could not be loaded.');
    }

    let engine: ChessAsrEngine;
    try {
      engine = await mod.createChessAsrEngine({
        manifest,
        fetcher,
        signal,
        onProgress: (progress) => {
          if (progress.phase === 'ready') options.onProgress?.({ ...progress, phase: 'ready' });
          else options.onProgress?.(progress);
        },
      });
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) {
        throw new OnDeviceVoiceError('cancelled', 'On-device voice load cancelled.');
      }
      if (error instanceof OnDeviceVoiceError) throw error;
      throw new OnDeviceVoiceError('load_failed', 'The on-device voice runtime could not be loaded.');
    }
    if (signal?.aborted) {
      try {
        engine.dispose?.();
      } catch {
        // ignore
      }
      throw new OnDeviceVoiceError('cancelled', 'On-device voice load cancelled.');
    }
    options.onProgress?.({
      phase: 'ready',
      loadedBytes: manifest.totalBytes,
      totalBytes: manifest.totalBytes,
      ratio: 1,
    });
    return { engine, manifest };
  };

  const transcribe = async (
    wav: Uint8Array,
    clipOptions: { signal: AbortSignal },
  ): Promise<VoiceTranscribeResult> => {
    const signal = clipOptions.signal;
    if (disposed) {
      throw new OnDeviceVoiceError('load_failed', 'On-device voice has been disposed.');
    }
    if (signal.aborted) {
      throw new OnDeviceVoiceError('cancelled', 'On-device voice cancelled.');
    }
    if (!enginePromise) {
      const pending = loadEngine(signal);
      enginePromise = pending;
      // Allow a retry after a failed load instead of caching the rejection.
      pending.catch(() => {
        if (enginePromise === pending) enginePromise = null;
      });
    }

    let loaded: { engine: ChessAsrEngine; manifest: ChessAsrManifest };
    try {
      loaded = await enginePromise;
    } catch (error) {
      if (signal.aborted || isAbortError(error)) {
        throw new OnDeviceVoiceError('cancelled', 'On-device voice cancelled.');
      }
      if (error instanceof OnDeviceVoiceError) throw error;
      throw new OnDeviceVoiceError('load_failed', 'The on-device voice runtime could not be loaded.');
    }
    if (signal.aborted) {
      throw new OnDeviceVoiceError('cancelled', 'On-device voice cancelled.');
    }

    options.onProgress?.({ phase: 'transcribing' });
    const startedAt = Date.now();
    try {
      const raw = await loaded.engine.transcribeWav(wav, { signal });
      if (signal.aborted) {
        throw new OnDeviceVoiceError('cancelled', 'On-device voice cancelled.');
      }
      const text = typeof raw === 'string' ? raw : raw && typeof raw.text === 'string' ? raw.text : '';
      return {
        text,
        meta: {
          model: `${loaded.manifest.id}@${loaded.manifest.version}`,
          latencyMs: Math.max(0, Date.now() - startedAt),
          queueWaitMs: null,
          load: 'on-device',
        },
      };
    } catch (error) {
      if (signal.aborted || isAbortError(error)) {
        throw new OnDeviceVoiceError('cancelled', 'On-device voice cancelled.');
      }
      if (error instanceof OnDeviceVoiceError) throw error;
      throw new OnDeviceVoiceError(
        'transcribe_failed',
        'On-device voice could not transcribe that clip. Try the server again or type the move.',
      );
    }
  };

  const transcriber = transcribe as OnDeviceVoiceTranscriber;
  transcriber.supported = supported;
  transcriber.dispose = () => {
    disposed = true;
    const pending = enginePromise;
    enginePromise = null;
    if (pending) {
      void pending
        .then(({ engine }) => {
          try {
            engine.dispose?.();
          } catch {
            // ignore dispose failures
          }
        })
        .catch(() => undefined);
    }
  };
  return transcriber;
}
