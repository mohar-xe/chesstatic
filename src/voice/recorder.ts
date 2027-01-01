import { downmixToMono } from '../chess/voice';
import { concatFloat32 } from './wav';

export type RecordedAudio = {
  samples: Float32Array;
  sampleRate: number;
};

export interface VoiceRecorder {
  /** Request microphone access and begin capturing. */
  start(): Promise<void>;
  /** End capture, release the microphone, and return collected mono samples. */
  stop(): Promise<RecordedAudio>;
  /** Abort capture and discard any collected audio. */
  cancel(): void;
}

export type VoiceCaptureErrorCode = 'insecure' | 'permission' | 'no_device' | 'busy' | 'microphone';

export class VoiceCaptureError extends Error {
  readonly code: VoiceCaptureErrorCode;

  constructor(code: VoiceCaptureErrorCode, message: string) {
    super(message);
    this.name = 'VoiceCaptureError';
    this.code = code;
  }
}

export function microphoneErrorMessage(error: unknown): string {
  if (error instanceof VoiceCaptureError) return error.message;
  const name =
    error && typeof error === 'object' && 'name' in error && typeof error.name === 'string' ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Microphone permission was denied. Allow microphone access in your browser and try again.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No microphone was found on this device.';
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return 'The microphone is busy in another app. Close it and try again.';
  }
  return 'Could not open the microphone. Check your device settings and try again.';
}

function captureErrorCode(error: unknown): VoiceCaptureErrorCode {
  const name =
    error && typeof error === 'object' && 'name' in error && typeof error.name === 'string' ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'permission';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no_device';
  if (name === 'NotReadableError' || name === 'AbortError') return 'busy';
  return 'microphone';
}

/**
 * Browser microphone recorder. Captures raw mono chunks at the AudioContext
 * sample rate; the session downmixes/resamples/encodes once on stop.
 */
export function createBrowserRecorder(): VoiceRecorder {
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let processor: ScriptProcessorNode | null = null;
  let mute: GainNode | null = null;
  let chunks: Float32Array[] = [];
  let sampleRate = 16_000;
  let active = false;

  const teardown = () => {
    active = false;
    if (processor) {
      processor.onaudioprocess = null;
      try {
        processor.disconnect();
      } catch {
        // ignore disconnect errors
      }
    }
    try {
      mute?.disconnect();
    } catch {
      // ignore
    }
    try {
      source?.disconnect();
    } catch {
      // ignore
    }
    stream?.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // ignore
      }
    });
    if (context && context.state !== 'closed') {
      void context.close().catch(() => undefined);
    }
    processor = null;
    mute = null;
    source = null;
    stream = null;
    context = null;
  };

  return {
    async start() {
      if (active) return;
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        throw new VoiceCaptureError(
          'microphone',
          'Microphone access is not available in this browser. Type the move instead.',
        );
      }
      if (typeof window === 'undefined' || !window.isSecureContext) {
        throw new VoiceCaptureError(
          'insecure',
          'Microphone access needs HTTPS (or localhost). Open the secure site or type the move instead.',
        );
      }

      let media: MediaStream;
      try {
        media = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch (error) {
        const code = captureErrorCode(error);
        throw new VoiceCaptureError(code, microphoneErrorMessage(error));
      }

      try {
        const AudioContextCtor =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioContextCtor) {
          media.getTracks().forEach((track) => track.stop());
          throw new VoiceCaptureError(
            'microphone',
            'Web Audio is not available in this browser. Type the move instead.',
          );
        }
        const audioContext = new AudioContextCtor();
        const mediaSource = audioContext.createMediaStreamSource(media);
        const node = audioContext.createScriptProcessor(4096, 1, 1);
        const gain = audioContext.createGain();
        gain.gain.value = 0;
        const collected: Float32Array[] = [];

        node.onaudioprocess = (event: AudioProcessingEvent) => {
          if (!active) return;
          const input = event.inputBuffer;
          const channels: Float32Array[] = [];
          for (let channel = 0; channel < input.numberOfChannels; channel += 1) {
            channels.push(input.getChannelData(channel).slice());
          }
          collected.push(downmixToMono(channels));
        };

        mediaSource.connect(node);
        node.connect(gain);
        gain.connect(audioContext.destination);
        if (audioContext.state === 'suspended') {
          await audioContext.resume().catch(() => undefined);
        }

        stream = media;
        context = audioContext;
        source = mediaSource;
        processor = node;
        mute = gain;
        chunks = collected;
        sampleRate = audioContext.sampleRate;
        active = true;
      } catch (error) {
        media.getTracks().forEach((track) => {
          try {
            track.stop();
          } catch {
            // ignore
          }
        });
        if (error instanceof VoiceCaptureError) throw error;
        throw new VoiceCaptureError('microphone', 'Could not start audio capture. Type the move instead.');
      }
    },

    async stop() {
      if (!active && chunks.length === 0) return { samples: new Float32Array(0), sampleRate };
      const collected = chunks;
      const rate = sampleRate;
      chunks = [];
      teardown();
      return { samples: concatFloat32(collected), sampleRate: rate };
    },

    cancel() {
      chunks = [];
      teardown();
    },
  };
}
