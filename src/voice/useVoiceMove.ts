import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { MoveOption } from '../chess/blind';
import { createBrowserRecorder, type VoiceRecorder } from './recorder';
import { inferencePreferences } from '../inference/preferences';
import {
  createOnDeviceVoiceTranscriber,
  type OnDeviceVoiceTranscriber,
} from '../inference/onDeviceVoice';
import type {
  InferencePreference,
  InferencePromptGate,
} from '../inference/policy';
import {
  VoiceMoveSession,
  type VoiceMoveSnapshot,
  type VoiceMoveState,
} from './session';
import {
  transcribeVoiceWav,
  type VoiceTranscribeResult,
} from './transcribe';

export type UseVoiceMoveOptions = {
  fen: string;
  turn: 'w' | 'b';
  ply: number;
  /** True only when recording/confirming is allowed (player's active turn). */
  active: boolean;
  surface?: string;
  gameId?: string | null;
  onConfirmMove: (move: MoveOption, snapshot: VoiceMoveSnapshot) => boolean | Promise<boolean>;
  transcribe?: (wav: Uint8Array, options: { signal: AbortSignal }) => Promise<VoiceTranscribeResult>;
  /** Explicitly consented on-device transcriber; defaults to lazy ChessASR loader. */
  transcribeOnDevice?: (wav: Uint8Array, options: { signal: AbortSignal }) => Promise<VoiceTranscribeResult>;
  getPreference?: () => InferencePreference;
  promptGate?: Pick<InferencePromptGate, 'shouldPrompt' | 'noteChoice'>;
  createRecorder?: () => VoiceRecorder;
  maxDurationMs?: number;
  minDurationMs?: number;
};

const defaultOnDeviceVoice: OnDeviceVoiceTranscriber = createOnDeviceVoiceTranscriber();

export type VoiceMoveController = VoiceMoveState & {
  start: () => void;
  stop: () => void;
  cancel: () => void;
  retry: () => Promise<void>;
  useOnDevice: () => Promise<void>;
  selectCandidate: (index: number) => void;
  confirm: () => Promise<boolean>;
  invalidate: (message?: string) => void;
};

/**
 * Shared push-to-talk voice move hook. Handles capture, transcription, legal
 * resolution, stale-position invalidation, and the mandatory confirmation
 * state; it never applies a move without `confirm()`.
 */
export function useVoiceMove(options: UseVoiceMoveOptions): VoiceMoveController {
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  const [session] = useState(
    () =>
      new VoiceMoveSession({
        getSnapshot: (): VoiceMoveSnapshot | null => {
          const current = optionsRef.current;
          if (!current.active) return null;
          return {
            fen: current.fen,
            turn: current.turn,
            ply: current.ply,
            gameId: current.gameId ?? null,
            surface: current.surface ?? '',
          };
        },
        applyMove: (move, snapshot) => optionsRef.current.onConfirmMove(move, snapshot),
        transcribe: (wav, harnessOptions) =>
          (optionsRef.current.transcribe ?? transcribeVoiceWav)(wav, harnessOptions),
        transcribeOnDevice: (wav, harnessOptions) =>
          (optionsRef.current.transcribeOnDevice ?? defaultOnDeviceVoice)(wav, harnessOptions),
        getPreference: () =>
          optionsRef.current.getPreference?.() ?? inferencePreferences.getPreference('voice'),
        promptGate: optionsRef.current.promptGate,
        createRecorder: () => (optionsRef.current.createRecorder ?? createBrowserRecorder)(),
        maxDurationMs: options.maxDurationMs,
        minDurationMs: options.minDurationMs,
      }),
  );

  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);

  const snapshotKey = `${options.fen}|${options.turn}|${options.ply}|${options.gameId ?? ''}|${options.surface ?? ''}`;
  const prevRef = useRef({ key: snapshotKey, active: options.active });

  useEffect(() => {
    const prev = prevRef.current;
    if (prev.key !== snapshotKey) {
      prevRef.current = { key: snapshotKey, active: options.active };
      session.invalidate('Position changed — move not applied.');
      return;
    }
    if (prev.active !== options.active) {
      prevRef.current = { key: snapshotKey, active: options.active };
      if (prev.active && !options.active) {
        session.invalidate('Game ended or turn changed — move not applied.');
      }
    }
  }, [snapshotKey, options.active, session]);

  useEffect(() => {
    if (state.status === 'idle') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      session.cancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state.status, session]);

  useEffect(
    () => () => {
      session.dispose();
    },
    [session],
  );

  const actions = useMemo(
    () => ({
      start: () => {
        void session.pressStart();
      },
      stop: () => {
        void session.stop();
      },
      cancel: () => session.cancel(),
      retry: () => session.retry(),
      useOnDevice: () => session.useOnDevice(),
      selectCandidate: (index: number) => session.selectCandidate(index),
      confirm: () => session.confirmSelected(),
      invalidate: (message?: string) => session.invalidate(message),
    }),
    [session],
  );

  return useMemo(
    () => ({
      ...state,
      ...actions,
    }),
    [state, actions],
  );
}
