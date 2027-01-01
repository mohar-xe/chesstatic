# On-device ChessASR contract (chesstatic#3)

`src/inference/onDeviceVoice.ts` is the lazy boundary between the voice PTT flow and the browser ChessASR package
produced by `mohar-xe/chess_speech#3`. Nothing is downloaded or loaded until the player explicitly chooses
**Use on-device voice** in the fallback prompt (or selects **On-device** for voice in Settings).

## Manifest: `/models/chess-asr-v1.json`

Served from `public/models/`, which `public/_headers` already marks immutable for one year. Because Cloudflare caps a
single static asset at 25 MiB, the 31.8 MiB model is split into versioned parts.

```json
{
  "id": "chess-asr-v1",
  "version": "1.0.0",
  "manifestVersion": 1,
  "moduleUrl": "/models/chess-asr-v1/engine.js",
  "totalBytes": 33314634,
  "sha256": "<64-hex sha256 of the assembled model>",
  "parts": [
    {
      "url": "/models/chess-asr-v1/model.part1.bin",
      "bytes": 20000000,
      "sha256": "<64-hex sha256>"
    },
    {
      "url": "/models/chess-asr-v1/model.part2.bin",
      "bytes": 13314634,
      "sha256": "<64-hex sha256>"
    }
  ]
}
```

The loader validates every field (`id`, non-empty `version`, same-origin absolute URLs, positive sizes, 64-hex
checksums, non-empty parts) before importing anything. `sha256Hex` / `verifyChessAsrPart` are exported for the
engine to verify downloaded bytes; the engine should also invalidate versioned caches when `version` changes.

## Runtime module contract

`moduleUrl` is a same-origin ES module exporting:

```ts
export async function createChessAsrEngine(options: {
  manifest: ChessAsrManifest;
  fetcher: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (progress: { phase: string; loadedBytes?: number; totalBytes?: number; ratio?: number }) => void;
}): Promise<{
  transcribeWav(wav: Uint8Array, options?: { signal?: AbortSignal }): Promise<string | { text: string }>;
  dispose?(): void;
}>;
```

Requirements for the package implementation:

- Single-threaded WASM fallback with no COOP/COEP (`SharedArrayBuffer` not required).
- Cache model/runtime/VAD in Cache API or IndexedDB under versioned keys; report loaded bytes.
- Accept the 16 kHz mono PCM WAV produced by `src/voice/wav.ts`; return a compact label (`e4`, `nf3`, `e8q`, `oo`, ...).
- Honour `AbortSignal` during loading and transcription, and release WASM memory in `dispose()`.
- Handle unsupported browsers / Save-Data / low-memory by rejecting with a typed error; the UI already offers server
  retry and typed-move fallbacks.

## Pending upstream dependency

`chess_speech#3` has not yet published the WASM package or model parts. In builds without `public/models/chess-asr-v1.json`
the loader fails with `missing_assets`/`unsupported` and the prompt/error flow offers **Type move instead** or returning
to server processing. The loader, progress phases, cancellation, checksum helpers, caching semantics and failure mapping
are covered in `scripts/inference-policy-test.tsx` with a mocked module.
