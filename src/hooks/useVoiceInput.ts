import { useCallback, useEffect, useRef, useState } from 'react';
import {
  VOICE_TARGET_RATE,
  downmixToMono,
  resampleLinear,
  rmsLevel,
  type VoiceTranscriber,
  type VoiceTranscriptHandlers,
} from '../chess/voice';

export type VoiceStatus = 'idle' | 'requesting' | 'processing' | 'listening' | 'error';

export type UseVoiceInputOptions = {
  onPartial?: (text: string) => void;
  onFinal?: (text: string) => void;
  onError?: (error: Error) => void;
};

export type VoiceInput = {
  status: VoiceStatus;
  error: string | null;
  partial: string;
  level: number;
  start: (transcriber: VoiceTranscriber) => Promise<void>;
  stop: () => void;
};

/**
 * Microphone capture for chess voice input.
 *
 * Opens the mic, down-mixes/resamples the AudioContext chunks to 16 kHz mono
 * float32 and forwards them to a pluggable {@link VoiceTranscriber} (the
 * TinyASR WASM adapter in task T41). Transcripts are delivered through the
 * option callbacks; this hook never touches the board.
 */
export function useVoiceInput(options: UseVoiceInputOptions = {}): VoiceInput {
  const [status, setStatus] = useState<VoiceStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [partial, setPartial] = useState('');
  const [level, setLevel] = useState(0);

  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  const streamRef = useRef<MediaStream | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const muteRef = useRef<GainNode | null>(null);
  const transcriberRef = useRef<VoiceTranscriber | null>(null);
  const stoppedRef = useRef(true);

  const teardownAudio = useCallback(() => {
    processorRef.current?.disconnect();
    muteRef.current?.disconnect();
    sourceRef.current?.disconnect();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    if (contextRef.current && contextRef.current.state !== 'closed') {
      void contextRef.current.close();
    }
    processorRef.current = null;
    muteRef.current = null;
    sourceRef.current = null;
    streamRef.current = null;
    contextRef.current = null;
  }, []);

  const stop = useCallback(() => {
    stoppedRef.current = true;
    try {
      transcriberRef.current?.stop();
    } catch {
      /* engine stop must not block mic cleanup */
    }
    transcriberRef.current = null;
    teardownAudio();
    setLevel(0);
    setPartial('');
    setStatus((current) => (current === 'error' ? current : 'idle'));
  }, [teardownAudio]);

  const start = useCallback(
    async (transcriber: VoiceTranscriber) => {
      // Restarting from an error/listening state first releases the old graph.
      stoppedRef.current = true;
      teardownAudio();
      stoppedRef.current = false;
      setError(null);
      setPartial('');
      setLevel(0);
      setStatus('requesting');

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch (caught) {
        const message =
          caught instanceof DOMException && caught.name === 'NotAllowedError'
            ? 'Microphone permission was denied.'
            : 'Could not open the microphone.';
        setError(message);
        setStatus('error');
        optionsRef.current.onError?.(caught instanceof Error ? caught : new Error(message));
        return;
      }
      if (stoppedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;

      try {
        const AudioContextCtor =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioContextCtor) throw new Error('Web Audio is not available in this browser.');
        const context = new AudioContextCtor();
        contextRef.current = context;
        const source = context.createMediaStreamSource(stream);
        sourceRef.current = source;

        // Start the model/engine before pumping PCM so it can register handlers.
        setStatus('processing');
        const handlers: VoiceTranscriptHandlers = {
          onPartial: (text) => {
            setPartial(text);
            optionsRef.current.onPartial?.(text);
          },
          onFinal: (text) => {
            setPartial(text);
            optionsRef.current.onFinal?.(text);
          },
          onError: (engineError) => {
            setError(engineError.message);
            setStatus('error');
            optionsRef.current.onError?.(engineError);
          },
        };
        await transcriber.start(handlers);
        if (stoppedRef.current) {
          teardownAudio();
          return;
        }
        transcriberRef.current = transcriber;

        const processor = context.createScriptProcessor(4096, 1, 1);
        processorRef.current = processor;
        // A zero-gain node keeps the processing graph connected without
        // monitoring the microphone through the speakers.
        const mute = context.createGain();
        mute.gain.value = 0;
        muteRef.current = mute;

        processor.onaudioprocess = (event: AudioProcessingEvent) => {
          if (stoppedRef.current) return;
          const input = event.inputBuffer;
          const channels: Float32Array[] = [];
          for (let channel = 0; channel < input.numberOfChannels; channel += 1) {
            channels.push(input.getChannelData(channel).slice());
          }
          let mono = downmixToMono(channels);
          if (context.sampleRate !== VOICE_TARGET_RATE) {
            mono = resampleLinear(mono, context.sampleRate, VOICE_TARGET_RATE);
          }
          setLevel(rmsLevel(mono));
          transcriberRef.current?.acceptPcm?.(mono);
        };

        source.connect(processor);
        processor.connect(mute);
        mute.connect(context.destination);
        setStatus('listening');
      } catch (caught) {
        const engineError = caught instanceof Error ? caught : new Error('Voice startup failed.');
        setError(engineError.message);
        setStatus('error');
        optionsRef.current.onError?.(engineError);
        teardownAudio();
      }
    },
    [teardownAudio],
  );

  // Release mic + audio graph on unmount.
  useEffect(() => stop, [stop]);

  return { status, error, partial, level, start, stop };
}
