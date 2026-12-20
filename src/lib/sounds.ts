/**
 * Chess move sounds, synthesized with the Web Audio API.
 * No audio files are downloaded, so the sounds are free to use.
 */

export type MoveSound = 'move' | 'capture' | 'castle' | 'check' | 'promote' | 'end';

export const SOUND_STORAGE_KEY = 'chesstatic-sound';

let audioCtx: AudioContext | null = null;

export function isSoundEnabled(): boolean {
  try {
    return localStorage.getItem(SOUND_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setSoundEnabled(enabled: boolean) {
  try {
    localStorage.setItem(SOUND_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Storage can be unavailable in private mode; the setting still applies to this session.
  }
}

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtor =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtor) return null;
  if (!audioCtx) audioCtx = new AudioCtor();
  if (audioCtx.state === 'suspended') void audioCtx.resume();
  return audioCtx;
}

function knock(ctx: AudioContext, at: number, freq: number, volume: number) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(freq * 1.6, at);
  osc.frequency.exponentialRampToValueAtTime(freq, at + 0.025);
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(volume, at + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.09);
  osc.connect(gain).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + 0.1);

  // Short noise burst gives the sound a wooden "click" edge.
  const length = Math.floor(ctx.sampleRate * 0.05);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
  const noise = ctx.createBufferSource();
  noise.buffer = buffer;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = freq * 5;
  filter.Q.value = 1.2;
  const noiseGain = ctx.createGain();
  noiseGain.gain.setValueAtTime(volume * 0.7, at);
  noiseGain.gain.exponentialRampToValueAtTime(0.0001, at + 0.05);
  noise.connect(filter).connect(noiseGain).connect(ctx.destination);
  noise.start(at);
}

function chime(ctx: AudioContext, at: number, freq: number, duration: number, volume: number) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(freq, at);
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(volume, at + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
  osc.connect(gain).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + duration + 0.02);
}

export function playMoveSound(kind: MoveSound) {
  if (!isSoundEnabled()) return;
  const ctx = getContext();
  if (!ctx) return;
  const now = ctx.currentTime + 0.01;

  switch (kind) {
    case 'move':
      knock(ctx, now, 190, 0.35);
      break;
    case 'capture':
      knock(ctx, now, 120, 0.5);
      knock(ctx, now + 0.035, 90, 0.3);
      break;
    case 'castle':
      knock(ctx, now, 190, 0.35);
      knock(ctx, now + 0.09, 170, 0.35);
      break;
    case 'check':
      knock(ctx, now, 190, 0.35);
      chime(ctx, now + 0.05, 988, 0.22, 0.18);
      chime(ctx, now + 0.11, 1319, 0.22, 0.14);
      break;
    case 'promote':
      knock(ctx, now, 190, 0.35);
      chime(ctx, now + 0.04, 659, 0.18, 0.16);
      chime(ctx, now + 0.1, 880, 0.18, 0.16);
      chime(ctx, now + 0.16, 1319, 0.24, 0.16);
      break;
    case 'end':
      knock(ctx, now, 150, 0.4);
      chime(ctx, now + 0.08, 660, 0.28, 0.16);
      chime(ctx, now + 0.2, 440, 0.4, 0.16);
      break;
  }
}
