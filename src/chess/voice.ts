/**
 * Voice-input core for chess moves (issue chess_speech#1).
 *
 * The ASR model (TinyASR `.tzf.gz` running in WASM) emits compact notation such
 * as `nf3`, `e4`, `e8q`, `oo`.  This module is the framework-agnostic glue
 * between a transcriber and the existing legal-move mask in `./blind`:
 *
 *   transcript -> cleanVoiceTranscript -> closestMoves(fen, query)
 *
 * Policy (product requirement): voice NEVER applies a move directly.  It only
 * populates the same suggestion list as typed input; the player confirms with
 * Enter / click.  `resolveVoiceTranscript` therefore returns candidates but no
 * apply callback.
 *
 * Audio helpers convert browser AudioContext chunks to 16 kHz mono float32,
 * the rate the TinyASR frontend expects.
 */
import { closestMoves, type MoveOption } from './blind';

export const VOICE_TARGET_RATE = 16_000;

/** Remove the v5 end-of-utterance quote and normalise whitespace. */
export function cleanVoiceTranscript(raw: string): string {
  return raw.replace(/"/g, '').replace(/\s+/g, ' ').trim();
}

export type VoiceResolution = {
  /** Original ASR text, before cleaning. */
  transcript: string;
  /** Cleaned query fed to the legal-move matcher. */
  query: string;
  /** Legal candidates, best first. */
  options: MoveOption[];
  top: MoveOption | null;
  hasMatches: boolean;
  /** Voice always requires explicit confirmation; kept as a typed constant. */
  requiresConfirmation: true;
};

/**
 * Score a voice transcript against the current position's legal moves.
 * Mirrors the typed-input path exactly (same `closestMoves`).
 */
export function resolveVoiceTranscript(
  fen: string,
  transcript: string,
  limit = 8,
): VoiceResolution {
  const query = cleanVoiceTranscript(transcript);
  const options = query ? closestMoves(fen, query, limit) : [];
  return {
    transcript,
    query,
    options,
    top: options[0] ?? null,
    hasMatches: options.length > 0,
    requiresConfirmation: true,
  };
}

/** Average any number of equal-length channels to mono. */
export function downmixToMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  if (channels.length === 1) return channels[0].slice();
  const length = Math.min(...channels.map((c) => c.length));
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (const channel of channels) sum += channel[i] ?? 0;
    out[i] = sum / channels.length;
  }
  return out;
}

/**
 * Simple linear resampler.  Browser AudioContext is normally opened at 16 kHz
 * directly; this exists for the fallback path and for tests.
 */
export function resampleLinear(
  input: Float32Array,
  fromRate: number,
  toRate: number = VOICE_TARGET_RATE,
): Float32Array {
  if (input.length === 0) return new Float32Array(0);
  if (fromRate === toRate) return input.slice();
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLength);
  const last = input.length - 1;
  for (let i = 0; i < outLength; i++) {
    const position = i * ratio;
    const i0 = Math.min(Math.floor(position), last);
    const i1 = Math.min(i0 + 1, last);
    const fraction = position - i0;
    out[i] = input[i0] * (1 - fraction) + input[i1] * fraction;
  }
  return out;
}

/** RMS level in [0, 1]-ish for a PCM chunk (used for the mic meter / VAD). */
export function rmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSquares = 0;
  for (const sample of samples) sumSquares += sample * sample;
  return Math.sqrt(sumSquares / samples.length);
}

/** Callbacks a {@link VoiceTranscriber} emits through. */
export type VoiceTranscriptHandlers = {
  onPartial?: (text: string) => void;
  onFinal?: (text: string) => void;
  onError?: (error: Error) => void;
};

/**
 * Adapter boundary for the speech engine.  The TinyASR WASM engine (task T41)
 * implements this; tests and the offline demo use {@link ScriptedVoiceTranscriber}.
 * `acceptPcm` receives 16 kHz mono float32 chunks from the mic hook.
 */
export interface VoiceTranscriber {
  readonly id?: string;
  start(handlers: VoiceTranscriptHandlers): void | Promise<void>;
  acceptPcm?(pcm: Float32Array): void;
  stop(): void;
}

/**
 * Deterministic transcriber for tests, Storybook-style demos and the E2E
 * scripted-WAV path.  It never touches audio; tests call `say`/`sayPartial`.
 */
export class ScriptedVoiceTranscriber implements VoiceTranscriber {
  readonly id = 'scripted';
  private handlers: VoiceTranscriptHandlers = {};

  start(handlers: VoiceTranscriptHandlers): void {
    this.handlers = handlers;
  }

  sayPartial(text: string): void {
    this.handlers.onPartial?.(text);
  }

  say(text: string): void {
    this.handlers.onFinal?.(text);
  }

  fail(error: Error): void {
    this.handlers.onError?.(error);
  }

  stop(): void {
    /* no resources */
  }
}
