/** WAV helpers for push-to-talk voice moves (16 kHz mono PCM). */

export const VOICE_SAMPLE_RATE = 16_000;
export const VOICE_MAX_DURATION_MS = 6_000;
export const VOICE_MIN_DURATION_MS = 250;
export const VOICE_MAX_WAV_BYTES = 2 * 1024 * 1024;

export function concatFloat32(chunks: readonly Float32Array[]): Float32Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Trim leading/trailing near-silence with a short pad. Returns an empty array
 * when the clip contains no speech above the threshold.
 */
export function trimSilence(
  samples: Float32Array,
  sampleRate = VOICE_SAMPLE_RATE,
  options: { threshold?: number; padMs?: number } = {},
): Float32Array {
  const threshold = options.threshold ?? 0.01;
  const padMs = options.padMs ?? 50;
  let first = -1;
  let last = -1;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i] ?? 0) >= threshold) {
      if (first === -1) first = i;
      last = i;
    }
  }
  if (first === -1) return new Float32Array(0);
  const pad = Math.max(0, Math.round((padMs / 1000) * sampleRate));
  const start = Math.max(0, first - pad);
  const end = Math.min(samples.length, last + 1 + pad);
  return samples.slice(start, end);
}

function writeAscii(bytes: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i);
}

/** Encode mono float32 samples in [-1, 1] as a 16-bit PCM RIFF/WAVE clip. */
export function encodeWavPcm16(samples: Float32Array, sampleRate = VOICE_SAMPLE_RATE): Uint8Array {
  const dataBytes = samples.length * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  writeAscii(bytes, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(bytes, 8, 'WAVE');
  writeAscii(bytes, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(bytes, 36, 'data');
  view.setUint32(40, dataBytes, true);

  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i] ?? 0));
    const value = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
    view.setInt16(44 + i * 2, value, true);
  }
  return bytes;
}

export type EncodedVoiceClip = {
  wav: Uint8Array;
  /** Duration of the trimmed speech payload in milliseconds. */
  speechDurationMs: number;
};

/** Trim silence from 16 kHz samples and encode the resulting WAV clip. */
export function encodeVoiceClip(samples16k: Float32Array): EncodedVoiceClip {
  const trimmed = trimSilence(samples16k, VOICE_SAMPLE_RATE);
  const wav = encodeWavPcm16(trimmed, VOICE_SAMPLE_RATE);
  return {
    wav,
    speechDurationMs: (trimmed.length / VOICE_SAMPLE_RATE) * 1000,
  };
}
