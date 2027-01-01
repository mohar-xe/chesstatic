/**
 * Shared fallback policy, preference, prompt and on-device voice tests (issue #3).
 * Run with: npm run test:inference-policy
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SettingsDialog } from '../src/components/SettingsDialog';
import { FallbackPrompt, ProcessingSourceChip } from '../src/inference/FallbackPrompt';
import {
  CHESS_ASR_MANIFEST_URL,
  OnDeviceVoiceError,
  createOnDeviceVoiceTranscriber,
  sha256Hex,
  verifyChessAsrPart,
  type ChessAsrManifest,
  type ChessAsrModule,
} from '../src/inference/onDeviceVoice';
import {
  InferencePromptGate,
  classifyInferenceOutcome,
  formatMs,
  inferencePromptCopy,
  type InferenceSignal,
} from '../src/inference/policy';
import {
  INFERENCE_PREFERENCES_KEY,
  createInferencePreferences,
  parseInferencePreferences,
  type PreferenceStorage,
} from '../src/inference/preferences';
import { VoiceMoveSession, type VoiceMoveSnapshot } from '../src/voice/session';
import { VoiceTranscribeError, type VoiceTranscribeResult } from '../src/voice/transcribe';
import type { RecordedAudio, VoiceRecorder } from '../src/voice/recorder';

let checks = 0;
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
  checks += 1;
  console.log('  ok -', message);
}
function equal<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`FAILED: ${message} (expected ${String(expected)}, got ${String(actual)})`);
  }
  checks += 1;
  console.log('  ok -', message);
}

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

function classify(input: Parameters<typeof classifyInferenceOutcome>[0]): InferenceSignal {
  return classifyInferenceOutcome(input);
}

console.log('policy: failure classification matrix');
{
  const ok = classify({ operation: 'voice', ok: true, latencyMs: 1200, queueWaitMs: 100, load: 'ok' });
  equal(ok.kind, 'ok', 'normal voice response is ok');
  equal(ok.prompt, false, 'normal voice response does not prompt');
  equal(ok.throttled, false, 'normal voice response is not throttled');
  const okBot = classify({ operation: 'bot', ok: true, latencyMs: 700, queueWaitMs: 50, load: 'ok' });
  equal(okBot.kind, 'ok', 'normal bot response is ok');
  equal(okBot.prompt, false, 'normal bot response does not prompt');

  const overload = classify({ operation: 'voice', ok: false, code: 'overloaded', status: 503 });
  equal(overload.kind, 'busy', '503 overloaded classifies as busy');
  equal(overload.prompt, true, 'overloaded prompts');
  equal(overload.offerOnDevice, true, 'overloaded offers on-device');
  equal(overload.retryable, true, 'overloaded is retryable');
  equal(overload.autoOnDevice, false, 'overloaded never auto-switches');

  const overloadBot = classify({ operation: 'bot', ok: false, status: 503 });
  equal(overloadBot.kind, 'busy', '503 status alone maps to overloaded for bots');
  equal(overloadBot.prompt, true, 'bot overload prompts');

  const limited = classify({ operation: 'bot', ok: false, code: 'rate_limited', status: 429 });
  equal(limited.kind, 'rate_limited', '429 rate_limited classified');
  equal(limited.prompt, true, '429 prompts with wait copy');
  equal(limited.retryable, true, '429 is retryable');

  const timeout = classify({ operation: 'voice', ok: false, code: 'timeout', status: 504 });
  equal(timeout.kind, 'timeout', '504 timeout classified');
  equal(timeout.prompt, true, 'timeout prompts');
  equal(timeout.offerOnDevice, true, 'timeout offers on-device');

  const timedOut = classify({ operation: 'voice', ok: false, timedOut: true });
  equal(timedOut.kind, 'timeout', 'aborted-by-timeout flag classified as timeout');
  equal(timedOut.prompt, true, 'aborted-by-timeout prompts');

  const network = classify({ operation: 'voice', ok: false, network: true });
  equal(network.kind, 'unavailable', 'network error classified as unavailable');
  equal(network.prompt, true, 'network error prompts');
  equal(network.offerOnDevice, true, 'network error offers on-device');

  const unavailable = classify({ operation: 'bot', ok: false, code: 'unavailable', status: 500 });
  equal(unavailable.kind, 'unavailable', '500 unavailable classified');
  equal(unavailable.prompt, true, 'unavailable prompts');

  const disabled = classify({ operation: 'voice', ok: false, code: 'server_unavailable', status: 503 });
  equal(disabled.kind, 'server_unavailable', 'server_unavailable classified separately');
  equal(disabled.prompt, false, 'server_unavailable uses no noisy modal');
  equal(disabled.autoOnDevice, true, 'server_unavailable allows automatic on-device flow');
  equal(disabled.offerOnDevice, true, 'server_unavailable labels on-device source');
  equal(disabled.retryable, false, 'server_unavailable is not retry-worthy');

  const invalid = classify({ operation: 'voice', ok: false, code: 'invalid_request', status: 400 });
  equal(invalid.kind, 'invalid', 'invalid_request classified as invalid');
  equal(invalid.prompt, false, 'invalid_request does not prompt');
  equal(invalid.autoOnDevice, false, 'invalid_request does not fall back');

  const tooLarge = classify({ operation: 'voice', ok: false, code: 'too_large', status: 413 });
  equal(tooLarge.prompt, false, 'too_large does not prompt');

  const aborted = classify({ operation: 'voice', ok: false, abortedByUser: true });
  equal(aborted.kind, 'aborted', 'user abort classified as aborted');
  equal(aborted.prompt, false, 'user abort never prompts');

  const failOverSlow = classify({
    operation: 'voice',
    ok: false,
    code: 'overloaded',
    latencyMs: 9_000,
    queueWaitMs: 2_000,
  });
  equal(failOverSlow.kind, 'busy', 'failure takes priority over latency classification');
}

console.log('policy: latency and queue thresholds');
{
  const voiceSlowByLatency = classify({ operation: 'voice', ok: true, latencyMs: 3_600, queueWaitMs: 100 });
  equal(voiceSlowByLatency.kind, 'slow', 'voice latency over threshold prompts');
  equal(voiceSlowByLatency.prompt, true, 'slow voice prompts');
  equal(voiceSlowByLatency.throttled, true, 'slow voice flagged throttled');

  const voiceSlowByQueue = classify({ operation: 'voice', ok: true, latencyMs: 1_000, queueWaitMs: 800 });
  equal(voiceSlowByQueue.kind, 'slow', 'voice queue wait >= 750 ms prompts');

  const voiceUnder = classify({ operation: 'voice', ok: true, latencyMs: 3_499, queueWaitMs: 749 });
  equal(voiceUnder.kind, 'ok', 'voice just under thresholds stays ok');
  equal(voiceUnder.prompt, false, 'voice just under thresholds does not prompt');

  const botSlow = classify({ operation: 'bot', ok: true, latencyMs: 1_600, queueWaitMs: 0 });
  equal(botSlow.kind, 'slow', 'bot latency over 1.5 s prompts');

  const botUnder = classify({ operation: 'bot', ok: true, latencyMs: 1_499, queueWaitMs: 100 });
  equal(botUnder.kind, 'ok', 'bot under thresholds stays ok');

  const highLoad = classify({ operation: 'bot', ok: true, latencyMs: 300, queueWaitMs: 0, load: 'high' });
  equal(highLoad.kind, 'slow', 'high gateway load prompts even at low measured latency');
  const overloadedLoad = classify({ operation: 'voice', ok: true, latencyMs: 300, queueWaitMs: 0, load: 'overloaded' });
  equal(overloadedLoad.kind, 'slow', 'overloaded gateway load prompts');
  const okLoad = classify({ operation: 'voice', ok: true, latencyMs: 300, queueWaitMs: 0, load: 'ok' });
  equal(okLoad.kind, 'ok', 'ok gateway load does not prompt');
}

console.log('policy: prompt copy');
{
  equal(formatMs(750), '750 ms', 'formatMs keeps sub-second values in ms');
  equal(formatMs(1_200), '1.2 s', 'formatMs formats fractional seconds');
  equal(formatMs(2_000), '2 s', 'formatMs formats whole seconds');

  const busy = classify({ operation: 'voice', ok: false, code: 'overloaded' });
  const busyCopy = inferencePromptCopy(
    { ...busy, latencyMs: 1_200, queueWaitMs: 900 },
    'voice',
  );
  equal(busyCopy.title, 'STB inference is busy right now', 'busy copy title');
  check(busyCopy.detail === 'queue ~900 ms, latency ~1.2 s', 'busy copy includes queue/latency detail');
  check(busyCopy.body.includes('on-device voice'), 'busy voice copy offers on-device');
  check(busyCopy.privacyNote.includes('keeps your audio on this device'), 'voice privacy note');

  const botBusyCopy = inferencePromptCopy(busy, 'bot');
  check(botBusyCopy.body.includes('this device’s engine'), 'bot busy copy offers on-device engine');
  check(botBusyCopy.privacyNote.includes('in this browser'), 'bot privacy note');

  const limited = classify({ operation: 'voice', ok: false, code: 'rate_limited', status: 429 });
  const limitedCopy = inferencePromptCopy({ ...limited, retryAfterMs: 2_000 }, 'voice');
  check(limitedCopy.title.includes('rate-limited'), 'rate-limit title');
  check(limitedCopy.body.includes('about 2 s'), 'rate-limit copy includes wait time');
  equal(limitedCopy.retryLabel, 'Wait and retry server', 'rate-limit retry label');

  const timeout = classify({ operation: 'bot', ok: false, code: 'timeout', status: 504 });
  const timeoutCopy = inferencePromptCopy(timeout, 'bot');
  equal(timeoutCopy.title, 'STB inference timed out', 'timeout title');

  const slow = classify({ operation: 'voice', ok: true, latencyMs: 4_200, queueWaitMs: 800 });
  const slowCopy = inferencePromptCopy(slow, 'voice');
  equal(slowCopy.title, 'STB inference is slow', 'slow title');
  check(slowCopy.detail?.includes('queue ~800 ms'), 'slow detail includes queue');
  check(slowCopy.detail?.includes('latency ~4.2 s'), 'slow detail includes latency');
  equal(slowCopy.retryLabel, 'Keep waiting on server', 'slow retry label');
}

console.log('policy: prompt cooldown gate');
{
  let now = 1_000;
  const gate = new InferencePromptGate({ cooldownMs: 5_000, now: () => now });
  const busy = classify({ operation: 'voice', ok: false, code: 'overloaded' });
  const ok = classify({ operation: 'voice', ok: true, latencyMs: 100 });

  equal(gate.shouldPrompt('voice', ok, 'server-first'), false, 'non-prompt signal never prompts');
  equal(gate.shouldPrompt('voice', busy, 'on-device'), false, 'on-device preference suppresses prompt');
  equal(gate.shouldPrompt('voice', busy, 'server-first'), true, 'first prompt allowed');
  equal(gate.shouldPrompt('voice', busy, 'server-first'), false, 'second prompt blocked during cooldown');
  equal(gate.shouldPrompt('bot', busy, 'server-first'), true, 'cooldown is per operation');
  now += 4_999;
  equal(gate.shouldPrompt('voice', busy, 'server-first'), false, 'still blocked just before cooldown ends');
  now += 1;
  equal(gate.shouldPrompt('voice', busy, 'server-first'), true, 'prompt allowed after cooldown');

  gate.noteChoice('voice');
  equal(gate.shouldPrompt('voice', busy, 'server-first'), false, 'noteChoice suppresses during cooldown');
  gate.reset('voice');
  equal(gate.shouldPrompt('voice', busy, 'server-first'), true, 'reset(operation) clears that operation');
  gate.reset();
  equal(gate.shouldPrompt('bot', busy, 'server-first'), true, 'reset() clears all operations');
}

console.log('preferences: persistence and validation');
{
  equal(parseInferencePreferences(null).voice, 'server-first', 'null parses to server-first voice');
  equal(parseInferencePreferences(null).bot, 'server-first', 'null parses to server-first bot');
  const broken = parseInferencePreferences('{not json');
  equal(broken.bot, 'server-first', 'invalid JSON falls back to defaults');
  const partial = parseInferencePreferences(JSON.stringify({ voice: 'on-device', bot: 'nonsense' }));
  equal(partial.voice, 'on-device', 'valid saved voice preference kept');
  equal(partial.bot, 'server-first', 'invalid saved bot preference falls back');

  const data = new Map<string, string>();
  const storage: PreferenceStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
  const store = createInferencePreferences(storage);
  equal(store.getPreference('voice'), 'server-first', 'new store defaults voice to server-first');
  equal(store.getPreference('bot'), 'server-first', 'new store defaults bot to server-first');

  let notifications = 0;
  const unsubscribe = store.subscribe(() => {
    notifications += 1;
  });
  store.setPreference('voice', 'on-device');
  equal(store.getPreference('voice'), 'on-device', 'setPreference updates snapshot');
  equal(notifications, 1, 'setPreference notifies subscribers');
  check(
    data.get(INFERENCE_PREFERENCES_KEY)?.includes('"voice":"on-device"') ?? false,
    'preference persisted to storage key',
  );
  store.setPreference('voice', 'on-device');
  equal(notifications, 1, 'setting same value does not notify');
  store.setPreference('bot', 'on-device');
  equal(store.getPreference('bot'), 'on-device', 'bot preference can be set independently');
  const reloaded = createInferencePreferences(storage);
  equal(reloaded.getPreference('voice'), 'on-device', 'persisted voice preference reloads');
  equal(reloaded.getPreference('bot'), 'on-device', 'persisted bot preference reloads');
  store.reset();
  equal(store.getPreference('voice'), 'server-first', 'reset restores voice default');
  equal(store.getPreference('bot'), 'server-first', 'reset restores bot default');
  check(!data.has(INFERENCE_PREFERENCES_KEY), 'reset removes persisted key');
  unsubscribe();
  const countAfterUnsubscribe = notifications;
  store.setPreference('voice', 'on-device');
  equal(notifications, countAfterUnsubscribe, 'unsubscribe stops notifications');

  const throwingStorage: PreferenceStorage = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
    removeItem: () => {
      throw new Error('blocked');
    },
  };
  const memoryOnly = createInferencePreferences(throwingStorage);
  equal(memoryOnly.getPreference('voice'), 'server-first', 'throwing storage starts from defaults');
  memoryOnly.setPreference('voice', 'on-device');
  equal(memoryOnly.getPreference('voice'), 'on-device', 'throwing storage still updates in memory');
  memoryOnly.reset();
  equal(memoryOnly.getPreference('voice'), 'server-first', 'throwing storage reset works in memory');
}

console.log('prompt and chip rendering');
{
  const busy = classify({ operation: 'bot', ok: false, code: 'overloaded' });
  const botPrompt = renderToStaticMarkup(
    <FallbackPrompt
      open
      operation="bot"
      signal={busy}
      onUseOnDevice={() => undefined}
      onRetry={() => undefined}
      onDismiss={() => undefined}
      onDeviceDownloadLabel="Maia model (~27 MB)"
    />,
  );
  check(botPrompt.includes('role="dialog"'), 'bot prompt has dialog role');
  check(botPrompt.includes('aria-modal="true"'), 'bot prompt is modal');
  check(botPrompt.includes('STB inference is busy right now'), 'bot prompt shows busy title');
  check(botPrompt.includes('Use on-device engine'), 'bot prompt offers on-device engine');
  check(botPrompt.includes('Wait and retry server'), 'bot prompt offers server retry');
  check(botPrompt.includes('Dismiss'), 'bot prompt can be dismissed');
  check(!botPrompt.includes('Type move instead'), 'bot prompt has no type-move button');
  check(botPrompt.includes('Maia model (~27 MB)'), 'bot prompt shows download size');
  check(botPrompt.includes('no position leaves your device'), 'bot prompt shows privacy note');
  check(botPrompt.includes('Nothing is sent or played until you choose'), 'bot prompt states no auto action');

  const slow = classify({ operation: 'voice', ok: true, latencyMs: 4_200, queueWaitMs: 800 });
  const voicePrompt = renderToStaticMarkup(
    <FallbackPrompt
      open
      operation="voice"
      signal={slow}
      onUseOnDevice={() => undefined}
      onRetry={() => undefined}
      onDismiss={() => undefined}
      onCancel={() => undefined}
      onTypeMove={() => undefined}
      onDeviceDownloadLabel="ChessASR model (~32 MB) + runtime"
    />,
  );
  check(voicePrompt.includes('STB inference is slow'), 'voice prompt shows slow title');
  check(voicePrompt.includes('Observed: queue ~800 ms, latency ~4.2 s'), 'voice prompt shows timings');
  check(voicePrompt.includes('Use on-device voice'), 'voice prompt offers on-device voice');
  check(voicePrompt.includes('Keep waiting on server'), 'voice prompt offers server wait');
  check(voicePrompt.includes('Type move instead'), 'voice prompt offers typed move');
  check(voicePrompt.includes('Cancel'), 'voice prompt offers cancel');
  check(voicePrompt.includes('ChessASR model (~32 MB) + runtime'), 'voice prompt shows download size');
  check(voicePrompt.includes('keeps your audio on this device'), 'voice prompt shows local privacy note');

  const closed = renderToStaticMarkup(
    <FallbackPrompt
      open={false}
      operation="voice"
      signal={slow}
      onUseOnDevice={() => undefined}
      onRetry={() => undefined}
      onDismiss={() => undefined}
    />,
  );
  equal(closed, '', 'closed prompt renders nothing');

  const serverChip = renderToStaticMarkup(<ProcessingSourceChip source="server" />);
  check(serverChip.includes('>Server<'), 'server source chip shows Server');
  check(serverChip.includes('Processing source: Server'), 'server chip has accessible label');
  const localChip = renderToStaticMarkup(<ProcessingSourceChip source="on-device" />);
  check(localChip.includes('>On-device<'), 'on-device source chip shows On-device');
}

console.log('settings: inference preference controls');
{
  const settings = renderToStaticMarkup(
    <SettingsDialog open accent="ice" onAccentChange={() => undefined} onClose={() => undefined} />,
  );
  check(settings.includes('Inference processing'), 'settings shows inference section');
  check(settings.includes('aria-label="Voice processing"'), 'settings has voice preference group');
  check(settings.includes('aria-label="Bot processing"'), 'settings has bot preference group');
  check(settings.includes('role="radio"'), 'settings preference options are radios');
  check(settings.includes('Reset inference choices to Server first'), 'settings offers reset');
  check(settings.includes('you will be asked before anything runs on this device'), 'settings explains consent');
}

console.log('on-device voice: lazy loader and graceful failures');
{
  const manifest: ChessAsrManifest = {
    id: 'chess-asr-v1',
    version: '1.0.0',
    moduleUrl: '/models/chess-asr-v1/engine.js',
    totalBytes: 32 * 1024 * 1024,
    sha256: 'a'.repeat(64),
    parts: [
      {
        url: '/models/chess-asr-v1/model.part1.bin',
        bytes: 20 * 1024 * 1024,
        sha256: 'b'.repeat(64),
      },
      {
        url: '/models/chess-asr-v1/model.part2.bin',
        bytes: 12 * 1024 * 1024,
        sha256: 'c'.repeat(64),
      },
    ],
  };

  // Checksum helpers used by the on-device engine for manifest parts
  const abcHash = await sha256Hex(new TextEncoder().encode('abc'));
  equal(
    abcHash,
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    'sha256Hex matches known SHA-256 vector',
  );
  equal(
    await verifyChessAsrPart(new TextEncoder().encode('abc'), { sha256: abcHash.toUpperCase() }),
    true,
    'part checksum verification is case-insensitive',
  );
  equal(
    await verifyChessAsrPart(new TextEncoder().encode('abd'), { sha256: abcHash }),
    false,
    'altered part bytes fail checksum verification',
  );
  const manifestResponse = () =>
    new Response(JSON.stringify(manifest), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

  // Missing assets (404) -> clear error, no module import
  let imported = 0;
  const missing = createOnDeviceVoiceTranscriber({
    assumeSupported: true,
    fetcher: (async () => new Response('not found', { status: 404 })) as typeof fetch,
    importModule: async () => {
      imported += 1;
      return {};
    },
  });
  let error: unknown;
  try {
    await missing(new Uint8Array([1, 2, 3]), { signal: new AbortController().signal });
  } catch (caught) {
    error = caught;
  }
  check(error instanceof OnDeviceVoiceError, '404 manifest throws OnDeviceVoiceError');
  if (error instanceof OnDeviceVoiceError) {
    equal(error.code, 'missing_assets', '404 manifest code is missing_assets');
    check(error.message.includes('type the move'), 'missing asset error suggests typed move');
  }
  equal(imported, 0, 'missing manifest never imports the module');

  // Missing assets behind an SPA fallback (index.html with status 200)
  const spaFallback = createOnDeviceVoiceTranscriber({
    assumeSupported: true,
    fetcher: (async () =>
      new Response('<!doctype html><html><body>app</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })) as typeof fetch,
  });
  try {
    await spaFallback(new Uint8Array([1, 2, 3]), { signal: new AbortController().signal });
    check(false, 'SPA fallback manifest should reject');
  } catch (caught) {
    check(
      caught instanceof OnDeviceVoiceError && caught.code === 'missing_assets',
      'SPA fallback manifest code is missing_assets',
    );
  }

  // Invalid manifest
  const invalid = createOnDeviceVoiceTranscriber({
    assumeSupported: true,
    fetcher: (async () =>
      new Response(JSON.stringify({ id: 'chess-asr-v1', version: '', moduleUrl: '/x.js' }), {
        status: 200,
      })) as typeof fetch,
  });
  try {
    await invalid(new Uint8Array([1]), { signal: new AbortController().signal });
    check(false, 'invalid manifest should reject');
  } catch (caught) {
    check(caught instanceof OnDeviceVoiceError && caught.code === 'invalid_manifest', 'invalid manifest code');
  }

  // Network failure while fetching manifest
  const offline = createOnDeviceVoiceTranscriber({
    assumeSupported: true,
    fetcher: (async () => {
      throw new Error('offline');
    }) as typeof fetch,
  });
  try {
    await offline(new Uint8Array([1]), { signal: new AbortController().signal });
    check(false, 'offline should reject');
  } catch (caught) {
    check(caught instanceof OnDeviceVoiceError && caught.code === 'download_failed', 'manifest network failure code');
  }

  // Unsupported browser
  const unsupported = createOnDeviceVoiceTranscriber({
    assumeSupported: false,
    fetcher: (async () => manifestResponse()) as typeof fetch,
  });
  try {
    await unsupported(new Uint8Array([1]), { signal: new AbortController().signal });
    check(false, 'unsupported should reject');
  } catch (caught) {
    check(caught instanceof OnDeviceVoiceError && caught.code === 'unsupported', 'unsupported code');
  }

  // Success path: lazy load once, cached engine, same confirmation flow input
  let fetchCount = 0;
  let importCount = 0;
  let disposeCount = 0;
  let transcribeCount = 0;
  const phases: string[] = [];
  const validFetcher = (async (input: RequestInfo | URL) => {
    if (String(input) === CHESS_ASR_MANIFEST_URL) {
      fetchCount += 1;
      return manifestResponse();
    }
    return new Response('missing', { status: 404 });
  }) as typeof fetch;
  const module: ChessAsrModule = {
    async createChessAsrEngine({ manifest: loadedManifest }) {
      equal(loadedManifest.id, 'chess-asr-v1', 'engine receives validated manifest');
      return {
        async transcribeWav(wav, opts) {
          transcribeCount += 1;
          equal(wav.byteLength, 3, 'engine receives the WAV bytes');
          check(opts?.signal instanceof AbortSignal, 'engine receives AbortSignal');
          return 'e4';
        },
        dispose() {
          disposeCount += 1;
        },
      };
    },
  };
  const onDevice = createOnDeviceVoiceTranscriber({
    assumeSupported: true,
    fetcher: validFetcher,
    importModule: async (url) => {
      importCount += 1;
      equal(url, '/models/chess-asr-v1/engine.js', 'module URL comes from manifest');
      return module;
    },
    onProgress: (progress) => phases.push(progress.phase),
  });
  equal(onDevice.supported, true, 'transcriber reports supported');
  const result = await onDevice(new Uint8Array([1, 2, 3]), { signal: new AbortController().signal });
  equal(result.text, 'e4', 'on-device transcription returns compact text');
  equal(result.meta.model, 'chess-asr-v1@1.0.0', 'on-device meta includes versioned model');
  equal(result.meta.load, 'on-device', 'on-device meta labels load as on-device');
  equal(result.meta.queueWaitMs, null, 'on-device meta has no queue wait');
  check(typeof result.meta.latencyMs === 'number', 'on-device meta reports latency');
  equal(fetchCount, 1, 'manifest fetched once');
  equal(importCount, 1, 'module imported once');
  equal(transcribeCount, 1, 'engine transcribed once');
  check(phases.includes('manifest'), 'progress reports manifest phase');
  check(phases.includes('loading'), 'progress reports loading phase');
  check(phases.includes('ready') || phases.includes('transcribing'), 'progress reports ready/transcribing phase');

  const second = await onDevice(new Uint8Array([1, 2, 3]), { signal: new AbortController().signal });
  equal(second.text, 'e4', 'second on-device clip uses cached engine');
  equal(fetchCount, 1, 'second clip does not refetch manifest');
  equal(importCount, 1, 'second clip does not re-import module');
  equal(transcribeCount, 2, 'second clip transcribes through cached engine');

  onDevice.dispose();
  await Promise.resolve();
  equal(disposeCount, 1, 'dispose releases the on-device engine');
  try {
    await onDevice(new Uint8Array([1]), { signal: new AbortController().signal });
    check(false, 'disposed transcriber should reject');
  } catch (caught) {
    check(caught instanceof OnDeviceVoiceError && caught.code === 'load_failed', 'disposed transcriber rejects');
  }

  // Cancellation before start and during engine transcribe
  try {
    await onDevice(new Uint8Array([1]), { signal: AbortSignal.abort() });
    check(false, 'pre-aborted signal should reject');
  } catch (caught) {
    check(caught instanceof OnDeviceVoiceError && caught.code === 'load_failed', 'disposed check wins before abort');
  }

  const fresh = createOnDeviceVoiceTranscriber({
    assumeSupported: true,
    fetcher: validFetcher,
    importModule: async () => ({
      async createChessAsrEngine() {
        return {
          transcribeWav: async () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            throw err;
          },
        };
      },
    }),
  });
  try {
    await fresh(new Uint8Array([1]), { signal: new AbortController().signal });
    check(false, 'abort error should reject');
  } catch (caught) {
    check(caught instanceof OnDeviceVoiceError && caught.code === 'cancelled', 'engine abort maps to cancelled');
  }

  const abortedBefore = createOnDeviceVoiceTranscriber({
    assumeSupported: true,
    fetcher: validFetcher,
    importModule: async () => ({}),
  });
  try {
    await abortedBefore(new Uint8Array([1]), { signal: AbortSignal.abort() });
    check(false, 'pre-aborted fresh transcriber should reject');
  } catch (caught) {
    check(caught instanceof OnDeviceVoiceError && caught.code === 'cancelled', 'pre-aborted call is cancelled');
  }

  // Missing createChessAsrEngine export and module import failure
  const badModule = createOnDeviceVoiceTranscriber({
    assumeSupported: true,
    fetcher: validFetcher,
    importModule: async () => ({}),
  });
  try {
    await badModule(new Uint8Array([1]), { signal: new AbortController().signal });
    check(false, 'module without factory should reject');
  } catch (caught) {
    check(caught instanceof OnDeviceVoiceError && caught.code === 'load_failed', 'missing factory is load_failed');
  }
  const importFails = createOnDeviceVoiceTranscriber({
    assumeSupported: true,
    fetcher: validFetcher,
    importModule: async () => {
      throw new Error('404');
    },
  });
  try {
    await importFails(new Uint8Array([1]), { signal: new AbortController().signal });
    check(false, 'failed import should reject');
  } catch (caught) {
    check(caught instanceof OnDeviceVoiceError && caught.code === 'missing_assets', 'failed import is missing_assets');
  }
}

console.log('voice session: consent fallback, on-device and stale guards');
{
  function speech(seconds: number): Float32Array {
    const samples = new Float32Array(Math.round(seconds * 16000));
    for (let i = 0; i < samples.length; i++) samples[i] = 0.25 * Math.sin((i / 16000) * 2 * Math.PI * 220);
    return samples;
  }
  function makeRecorder(): VoiceRecorder {
    return {
      async start() {
        // no-op
      },
      async stop(): Promise<RecordedAudio> {
        return { samples: speech(0.6), sampleRate: 16000 };
      },
      cancel() {
        // no-op
      },
    };
  }
  function makeSession(options: {
    transcribe?: (wav: Uint8Array, o: { signal: AbortSignal }) => Promise<VoiceTranscribeResult>;
    transcribeOnDevice?: (wav: Uint8Array, o: { signal: AbortSignal }) => Promise<VoiceTranscribeResult>;
    getPreference?: () => 'server-first' | 'on-device';
    promptGate?: Pick<InferencePromptGate, 'shouldPrompt' | 'noteChoice'>;
    onStateChange?: (state: ReturnType<VoiceMoveSession['getState']>) => void;
  }) {
    const snap: VoiceMoveSnapshot = {
      fen: START_FEN,
      turn: 'w',
      ply: 0,
      gameId: 'g1',
      surface: 'test',
    };
    const applied: string[] = [];
    const session = new VoiceMoveSession({
      getSnapshot: () => snap,
      applyMove: (move) => {
        applied.push(move.uci);
        return true;
      },
      transcribe: options.transcribe,
      transcribeOnDevice: options.transcribeOnDevice,
      getPreference: options.getPreference,
      promptGate: options.promptGate,
      createRecorder: makeRecorder,
      onStateChange: options.onStateChange,
    });
    return { session, applied };
  }

  // Overload -> prompt -> explicit on-device -> confirmation -> confirm applies
  let gateNow = 10_000;
  const gate = new InferencePromptGate({ cooldownMs: 5_000, now: () => gateNow });
  const statuses: string[] = [];
  const { session, applied } = makeSession({
    transcribe: async () => {
      throw new VoiceTranscribeError('Server voice is busy.', 'overloaded', {
        status: 503,
        fallback: true,
      });
    },
    transcribeOnDevice: async () => ({
      text: 'e4',
      meta: { model: 'chess-asr-v1@1.0.0', load: 'on-device' },
    }),
    promptGate: gate,
    onStateChange: (state) => statuses.push(`${state.status}:${state.source}`),
  });
  await session.pressStart();
  await session.stop();
  equal(session.getState().status, 'fallback-prompt', 'overload opens consent prompt');
  equal(session.getState().fallbackSignal?.kind, 'busy', 'prompt carries shared busy signal');
  check(statuses.includes('transcribing:server'), 'server transcription phase recorded');
  equal(applied.length, 0, 'overload prompt never applies a move');
  await session.useOnDevice();
  equal(session.getState().status, 'confirming', 'on-device result opens confirmation');
  equal(session.getState().source, 'on-device', 'confirmation labels on-device source');
  equal(session.getState().candidates[0]?.uci, 'e2e4', 'on-device transcript resolves via legal mask');
  equal(applied.length, 0, 'on-device transcript still requires explicit confirmation');
  check(statuses.includes('transcribing:on-device'), 'on-device transcription phase recorded');
  equal(await session.confirmSelected(), true, 'explicit confirm applies on-device move');
  equal(applied[0], 'e2e4', 'confirmed on-device move is applied once');

  // Remembered on-device preference skips server entirely
  let serverCalls = 0;
  let onDeviceCalls = 0;
  const prefSession = makeSession({
    getPreference: () => 'on-device',
    transcribe: async () => {
      serverCalls += 1;
      return { text: 'd4', meta: {} };
    },
    transcribeOnDevice: async () => {
      onDeviceCalls += 1;
      return { text: 'nf3', meta: { load: 'on-device' } };
    },
  });
  await prefSession.session.pressStart();
  await prefSession.session.stop();
  equal(serverCalls, 0, 'on-device preference never calls server');
  equal(onDeviceCalls, 1, 'on-device preference uses on-device transcriber');
  equal(prefSession.session.getState().status, 'confirming', 'preference result opens confirmation');
  equal(prefSession.session.getState().source, 'on-device', 'preference confirmation source is on-device');
  equal(prefSession.session.getState().candidates[0]?.san, 'Nf3', 'on-device candidate matched');
  equal(prefSession.applied.length, 0, 'preference path still does not auto-apply');

  // server_unavailable auto-continues on-device without noisy modal and labels source
  const autoStatuses: string[] = [];
  const auto = makeSession({
    transcribe: async () => {
      throw new VoiceTranscribeError('Server voice is not available.', 'server_unavailable', {
        status: 503,
        fallback: false,
      });
    },
    transcribeOnDevice: async () => ({ text: 'e4', meta: { load: 'on-device' } }),
    onStateChange: (state) => autoStatuses.push(`${state.status}:${state.source}`),
  });
  await auto.session.pressStart();
  await auto.session.stop();
  equal(auto.session.getState().status, 'confirming', 'server_unavailable continues on-device to confirmation');
  equal(auto.session.getState().source, 'on-device', 'server_unavailable labels on-device source');
  check(!autoStatuses.includes('fallback-prompt:server'), 'server_unavailable does not open a modal');
  equal(auto.applied.length, 0, 'server_unavailable on-device result never auto-applies');

  // server_unavailable without on-device provider stays a clear error
  const noDevice = makeSession({
    transcribe: async () => {
      throw new VoiceTranscribeError('Server voice is not available.', 'server_unavailable', {
        status: 503,
        fallback: false,
      });
    },
  });
  await noDevice.session.pressStart();
  await noDevice.session.stop();
  equal(noDevice.session.getState().status, 'error', 'server_unavailable without provider is an error');
  equal(noDevice.session.getState().errorCode, 'server_unavailable', 'error code stays server_unavailable');

  // Cooldown suppresses repeated prompt and falls back to inline error
  gateNow = 20_000;
  const cooldownGate = new InferencePromptGate({ cooldownMs: 5_000, now: () => gateNow });
  const first = makeSession({
    transcribe: async () => {
      throw new VoiceTranscribeError('Server voice is busy.', 'overloaded', { status: 503, fallback: true });
    },
    transcribeOnDevice: async () => ({ text: 'e4', meta: {} }),
    promptGate: cooldownGate,
  });
  await first.session.pressStart();
  await first.session.stop();
  equal(first.session.getState().status, 'fallback-prompt', 'first overload prompts');
  first.session.cancel();
  const second = makeSession({
    transcribe: async () => {
      throw new VoiceTranscribeError('Server voice is busy.', 'overloaded', { status: 503, fallback: true });
    },
    transcribeOnDevice: async () => ({ text: 'e4', meta: {} }),
    promptGate: cooldownGate,
  });
  await second.session.pressStart();
  await second.session.stop();
  equal(second.session.getState().status, 'error', 'repeat overload during cooldown is inline error');
  equal(second.session.getState().errorCode, 'overloaded', 'repeat error keeps overloaded code');
  equal(second.session.getState().fallbackSignal, null, 'repeat error has no prompt signal');
  gateNow += 5_000;
  const third = makeSession({
    transcribe: async () => {
      throw new VoiceTranscribeError('Server voice is busy.', 'overloaded', { status: 503, fallback: true });
    },
    transcribeOnDevice: async () => ({ text: 'e4', meta: {} }),
    promptGate: cooldownGate,
  });
  await third.session.pressStart();
  await third.session.stop();
  equal(third.session.getState().status, 'fallback-prompt', 'overload prompts again after cooldown');

  // Choosing on-device persists preference and failure degrades cleanly
  const failOnDevice = makeSession({
    transcribe: async () => {
      throw new VoiceTranscribeError('Server voice is busy.', 'overloaded', { status: 503, fallback: true });
    },
    transcribeOnDevice: async () => {
      throw new OnDeviceVoiceError('missing_assets', 'On-device assets missing. Type the move.');
    },
    promptGate: new InferencePromptGate({ now: () => 30_000 }),
  });
  await failOnDevice.session.pressStart();
  await failOnDevice.session.stop();
  equal(failOnDevice.session.getState().status, 'fallback-prompt', 'reached prompt before failed on-device');
  await failOnDevice.session.useOnDevice();
  equal(failOnDevice.session.getState().status, 'error', 'failed on-device selection enters error state');
  equal(failOnDevice.session.getState().errorCode, 'on_device_unavailable', 'missing assets maps to on_device_unavailable');
  check(
    failOnDevice.session.getState().error?.includes('Type the move') ?? false,
    'failed on-device keeps typed-move guidance',
  );
  equal(failOnDevice.applied.length, 0, 'failed on-device never applies');

  // Slow successful response prompts instead of silently continuing
  const slowGate = new InferencePromptGate({ now: () => 40_000 });
  const slow = makeSession({
    transcribe: async () => ({ text: 'e4', meta: { latencyMs: 4_200, queueWaitMs: 900, load: 'high' } }),
    transcribeOnDevice: async () => ({ text: 'e4', meta: { load: 'on-device' } }),
    promptGate: slowGate,
  });
  await slow.session.pressStart();
  await slow.session.stop();
  equal(slow.session.getState().status, 'fallback-prompt', 'slow successful response opens consent prompt');
  equal(slow.session.getState().fallbackSignal?.kind, 'slow', 'slow prompt carries slow signal');
  equal(slow.session.getState().source, 'server', 'slow prompt keeps server source label');
  equal(slow.session.getState().errorCode, 'slow', 'slow prompt exposes slow error code');
  equal(slow.applied.length, 0, 'slow response never auto-applies');
  await slow.session.useOnDevice();
  equal(slow.session.getState().source, 'on-device', 'slow fallback uses on-device after consent');
  equal(slow.session.getState().status, 'confirming', 'slow fallback still requires confirmation');
  equal(slow.applied.length, 0, 'slow fallback never auto-applies from prompt');

  // Normal below-threshold response still goes straight to confirmation
  const normal = makeSession({
    transcribe: async () => ({ text: 'e4', meta: { latencyMs: 1_200, queueWaitMs: 100, load: 'ok' } }),
    transcribeOnDevice: async () => ({ text: 'e4', meta: {} }),
    promptGate: new InferencePromptGate({ now: () => 50_000 }),
  });
  await normal.session.pressStart();
  await normal.session.stop();
  equal(normal.session.getState().status, 'confirming', 'normal transcribe result confirms');
  equal(normal.session.getState().source, 'server', 'normal transcribe source is server');
  equal(normal.applied.length, 0, 'normal transcribe result waits for confirm');
}

console.log(`\ninference policy tests passed (${checks} checks)`);
