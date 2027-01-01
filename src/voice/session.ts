/**
 * Framework-agnostic push-to-talk voice move state machine.
 *
 * Guarantees:
 * - microphone is only requested on an explicit start gesture;
 * - the active position snapshot is captured at start and revalidated at
 *   transcribe completion and again before confirmation/apply;
 * - recognized moves are never applied until an explicit confirmSelected();
 * - audio is kept only in memory for a retry of the same clip and discarded
 *   on cancel/position change/unmount.
 */
import {
  cleanVoiceTranscript,
  resolveVoiceTranscript,
  resampleLinear,
} from '../chess/voice';
import { legalMoveOptions, type MoveOption } from '../chess/blind';
import {
  VoiceTranscribeError,
  transcribeVoiceWav,
  type VoiceTranscribeResult,
} from './transcribe';
import {
  VoiceCaptureError,
  createBrowserRecorder,
  microphoneErrorMessage,
  type VoiceRecorder,
} from './recorder';
import {
  VOICE_MAX_DURATION_MS,
  VOICE_MAX_WAV_BYTES,
  VOICE_MIN_DURATION_MS,
  VOICE_SAMPLE_RATE,
  encodeVoiceClip,
} from './wav';

export type VoiceMoveStatus =
  | 'idle'
  | 'requesting-permission'
  | 'recording'
  | 'transcribing'
  | 'confirming'
  | 'error'
  | 'fallback-prompt';

export type VoiceMoveErrorCode =
  | 'permission'
  | 'insecure'
  | 'no_device'
  | 'busy'
  | 'microphone'
  | 'too_short'
  | 'silence'
  | 'too_large'
  | 'position_changed'
  | 'no_match'
  | 'rate_limited'
  | 'overloaded'
  | 'timeout'
  | 'unavailable'
  | 'server_unavailable'
  | 'transcribe'
  | 'apply_failed'
  | 'inactive';

export type VoiceMoveSnapshot = {
  fen: string;
  turn: 'w' | 'b';
  ply: number;
  gameId?: string | null;
  surface?: string;
};

export type VoiceMoveState = {
  status: VoiceMoveStatus;
  error: string | null;
  errorCode: VoiceMoveErrorCode | null;
  /** Cleaned transcript shown in "Heard: …" messages. */
  heard: string | null;
  candidates: MoveOption[];
  selectedIndex: number;
  snapshot: VoiceMoveSnapshot | null;
  retryAfterMs: number | null;
};

export const IDLE_VOICE_STATE: VoiceMoveState = Object.freeze({
  status: 'idle',
  error: null,
  errorCode: null,
  heard: null,
  candidates: [],
  selectedIndex: 0,
  snapshot: null,
  retryAfterMs: null,
});

export function sameVoiceSnapshot(a: VoiceMoveSnapshot, b: VoiceMoveSnapshot): boolean {
  return (
    a.fen === b.fen &&
    a.turn === b.turn &&
    a.ply === b.ply &&
    (a.gameId ?? null) === (b.gameId ?? null) &&
    (a.surface ?? '') === (b.surface ?? '')
  );
}

export type VoiceMoveSessionOptions = {
  getSnapshot: () => VoiceMoveSnapshot | null;
  applyMove: (move: MoveOption) => boolean | Promise<boolean>;
  transcribe?: (wav: Uint8Array, options: { signal: AbortSignal }) => Promise<VoiceTranscribeResult>;
  createRecorder?: () => VoiceRecorder;
  maxDurationMs?: number;
  minDurationMs?: number;
  maxWavBytes?: number;
  onStateChange?: (state: VoiceMoveState) => void;
};

function mapCaptureCode(code: string): VoiceMoveErrorCode {
  if (
    code === 'permission' ||
    code === 'insecure' ||
    code === 'no_device' ||
    code === 'busy' ||
    code === 'microphone'
  ) {
    return code;
  }
  return 'microphone';
}

function mapTranscribeCode(code: string): VoiceMoveErrorCode {
  if (
    code === 'rate_limited' ||
    code === 'overloaded' ||
    code === 'timeout' ||
    code === 'unavailable' ||
    code === 'server_unavailable'
  ) {
    return code;
  }
  return 'transcribe';
}

export class VoiceMoveSession {
  private readonly options: VoiceMoveSessionOptions;
  private readonly maxDurationMs: number;
  private readonly minDurationMs: number;
  private readonly maxWavBytes: number;
  private readonly listeners = new Set<() => void>();
  private state: VoiceMoveState = IDLE_VOICE_STATE;

  private runId = 0;
  private recorder: VoiceRecorder | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private abortController: AbortController | null = null;
  private releasedDuringStart = false;
  private lastWav: Uint8Array | null = null;

  constructor(options: VoiceMoveSessionOptions) {
    this.options = options;
    this.maxDurationMs = options.maxDurationMs ?? VOICE_MAX_DURATION_MS;
    this.minDurationMs = options.minDurationMs ?? VOICE_MIN_DURATION_MS;
    this.maxWavBytes = options.maxWavBytes ?? VOICE_MAX_WAV_BYTES;
  }

  getState = (): VoiceMoveState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private setState(next: VoiceMoveState): void {
    this.state = next;
    for (const listener of this.listeners) listener();
    this.options.onStateChange?.(next);
  }

  private setIdleState(): void {
    this.setState({ ...IDLE_VOICE_STATE, candidates: [] });
  }

  private clearTimer(): void {
    if (this.maxTimer !== null) {
      clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }
  }

  private stopRecorderAndAbort(): void {
    this.clearTimer();
    this.abortController?.abort();
    this.abortController = null;
    if (this.recorder) {
      const recorder = this.recorder;
      this.recorder = null;
      try {
        recorder.cancel();
      } catch {
        // cleanup must never block state reset
      }
    }
    this.releasedDuringStart = false;
  }

  private setError(errorCode: VoiceMoveErrorCode, error: string, snapshot: VoiceMoveSnapshot | null = null): void {
    this.setState({
      ...IDLE_VOICE_STATE,
      status: 'error',
      errorCode,
      error,
      snapshot,
    });
  }

  /** Explicit PTT press / keyboard hold start. */
  async pressStart(): Promise<void> {
    const status = this.state.status;
    if (
      status === 'requesting-permission' ||
      status === 'recording' ||
      status === 'transcribing' ||
      status === 'confirming'
    ) {
      return;
    }

    const snapshot = this.options.getSnapshot();
    if (!snapshot) {
      this.setError('inactive', 'It is not your turn right now.');
      return;
    }

    this.runId += 1;
    const run = this.runId;
    this.stopRecorderAndAbort();
    this.lastWav = null;
    this.releasedDuringStart = false;

    this.setState({
      ...IDLE_VOICE_STATE,
      status: 'requesting-permission',
      snapshot,
    });

    let recorder: VoiceRecorder;
    try {
      recorder = (this.options.createRecorder ?? createBrowserRecorder)();
      this.recorder = recorder;
      await recorder.start();
    } catch (error) {
      if (run !== this.runId) return;
      this.recorder = null;
      const code = error instanceof VoiceCaptureError ? mapCaptureCode(error.code) : 'microphone';
      const message = microphoneErrorMessage(error);
      this.setError(code, message);
      return;
    }

    if (run !== this.runId) {
      try {
        recorder.cancel();
      } catch {
        // ignore
      }
      return;
    }
    if (this.releasedDuringStart) {
      try {
        recorder.cancel();
      } catch {
        // ignore
      }
      this.recorder = null;
      this.releasedDuringStart = false;
      this.setIdleState();
      return;
    }

    const live = this.options.getSnapshot();
    if (!live || !sameVoiceSnapshot(live, snapshot)) {
      try {
        recorder.cancel();
      } catch {
        // ignore
      }
      this.recorder = null;
      if (run === this.runId) this.invalidate('Position changed — move not applied.');
      return;
    }

    this.maxTimer = setTimeout(() => {
      if (run !== this.runId || this.state.status !== 'recording') return;
      void this.stop();
    }, this.maxDurationMs);

    this.setState({
      ...IDLE_VOICE_STATE,
      status: 'recording',
      snapshot,
    });
  }

  /** Explicit PTT release / keyboard keyup. */
  async stop(): Promise<void> {
    if (this.state.status === 'requesting-permission') {
      this.releasedDuringStart = true;
      return;
    }
    if (this.state.status !== 'recording') return;
    await this.finishRecording();
  }

  private async finishRecording(): Promise<void> {
    const run = this.runId;
    const snapshot = this.state.snapshot;
    this.clearTimer();
    const recorder = this.recorder;
    this.recorder = null;
    if (!recorder || !snapshot) {
      this.setIdleState();
      return;
    }

    let audio;
    try {
      audio = await recorder.stop();
    } catch {
      if (run !== this.runId) return;
      this.setError('microphone', 'Could not finish recording. Try again.');
      return;
    }
    if (run !== this.runId) return;

    const durationMs = audio.sampleRate > 0 ? (audio.samples.length / audio.sampleRate) * 1000 : 0;
    if (!Number.isFinite(durationMs) || durationMs < this.minDurationMs) {
      this.setError('too_short', 'Hold to talk for a moment, then release to transcribe.');
      return;
    }

    const live = this.options.getSnapshot();
    if (!live || !sameVoiceSnapshot(live, snapshot)) {
      this.invalidate('Position changed — move not applied.');
      return;
    }

    const samples16k =
      audio.sampleRate === VOICE_SAMPLE_RATE
        ? audio.samples
        : resampleLinear(audio.samples, audio.sampleRate, VOICE_SAMPLE_RATE);
    const clip = encodeVoiceClip(samples16k);
    if (clip.speechDurationMs <= 0) {
      this.setError('silence', 'Did not hear a move. Hold to talk and say a move.');
      return;
    }
    if (clip.wav.byteLength > this.maxWavBytes) {
      this.setError('too_large', 'That clip is too large. Try a shorter move.');
      return;
    }

    this.lastWav = clip.wav;
    await this.startTranscription(clip.wav, snapshot);
  }

  private async startTranscription(wav: Uint8Array, snapshot: VoiceMoveSnapshot): Promise<void> {
    this.runId += 1;
    const run = this.runId;
    this.stopRecorderAndAbort();
    this.abortController = new AbortController();
    const controller = this.abortController;

    this.setState({
      ...IDLE_VOICE_STATE,
      status: 'transcribing',
      snapshot,
    });

    const transcribe = this.options.transcribe ?? transcribeVoiceWav;
    let result: VoiceTranscribeResult;
    try {
      result = await transcribe(wav, { signal: controller.signal });
    } catch (error) {
      if (run !== this.runId || controller.signal.aborted) return;
      this.abortController = null;
      if (error instanceof VoiceTranscribeError) {
        if (error.code === 'aborted') return;
        if (error.fallback) {
          this.setState({
            ...IDLE_VOICE_STATE,
            status: 'fallback-prompt',
            error: error.message,
            errorCode: mapTranscribeCode(error.code),
            snapshot,
            retryAfterMs: error.retryAfterMs,
          });
          return;
        }
        this.lastWav = null;
        this.setError(mapTranscribeCode(error.code), error.message);
        return;
      }
      this.lastWav = null;
      this.setError('transcribe', 'Voice transcription failed. Try again or type your move.');
      return;
    }

    if (run !== this.runId || controller.signal.aborted) return;
    this.abortController = null;

    const live = this.options.getSnapshot();
    if (!live || !sameVoiceSnapshot(live, snapshot)) {
      this.invalidate('Position changed — move not applied.');
      return;
    }

    const resolution = resolveVoiceTranscript(snapshot.fen, cleanVoiceTranscript(result.text), 5);
    const heard = resolution.query;
    if (!resolution.hasMatches) {
      this.lastWav = null;
      this.setState({
        ...IDLE_VOICE_STATE,
        status: 'error',
        errorCode: 'no_match',
        error: heard ? `No legal move matches “${heard}”.` : 'No legal move matches what was heard.',
        heard: heard || null,
      });
      return;
    }

    this.setState({
      ...IDLE_VOICE_STATE,
      status: 'confirming',
      heard: heard || null,
      candidates: resolution.options,
      selectedIndex: 0,
      snapshot,
    });
  }

  /** Retry transcription of the same clip after a fallback prompt. */
  async retry(): Promise<void> {
    if (this.state.status !== 'fallback-prompt' || !this.lastWav || !this.state.snapshot) {
      this.cancel();
      return;
    }
    const live = this.options.getSnapshot();
    if (!live || !sameVoiceSnapshot(live, this.state.snapshot)) {
      this.invalidate('Position changed — move not applied.');
      return;
    }
    await this.startTranscription(this.lastWav, live);
  }

  /** Cancel capture/transcription/confirmation; never applies a move. */
  cancel(): void {
    this.runId += 1;
    this.stopRecorderAndAbort();
    this.lastWav = null;
    this.setIdleState();
  }

  /** Discard any in-flight work when the game position/surface changes. */
  invalidate(message = 'Position changed — move not applied.'): void {
    if (this.state.status === 'idle') return;
    this.runId += 1;
    this.stopRecorderAndAbort();
    this.lastWav = null;
    this.setError('position_changed', message);
  }

  /** Release resources on unmount (the session remains reusable if remounted). */
  dispose(): void {
    this.runId += 1;
    this.stopRecorderAndAbort();
    this.lastWav = null;
    this.setIdleState();
  }

  selectCandidate(index: number): void {
    if (this.state.status !== 'confirming') return;
    if (!Number.isInteger(index) || index < 0 || index >= this.state.candidates.length) return;
    if (index === this.state.selectedIndex) return;
    this.setState({ ...this.state, selectedIndex: index });
  }

  /** Explicit user confirmation: revalidate position/legality then apply. */
  async confirmSelected(): Promise<boolean> {
    if (this.state.status !== 'confirming') return false;
    const captured = this.state.snapshot;
    const candidate = this.state.candidates[this.state.selectedIndex];
    if (!captured || !candidate) return false;

    const live = this.options.getSnapshot();
    if (!live || !sameVoiceSnapshot(live, captured)) {
      this.invalidate('Position changed — move not applied.');
      return false;
    }
    const legal = legalMoveOptions(live.fen).find((option) => option.uci === candidate.uci);
    if (!legal) {
      this.invalidate('Position changed — move not applied.');
      return false;
    }

    let result: boolean | Promise<boolean>;
    try {
      result = this.options.applyMove(legal);
    } catch {
      result = false;
    }
    const isThenable =
      typeof result === 'object' && result !== null && typeof (result as Promise<boolean>).then === 'function';
    const applied = isThenable ? await result : result;

    if (!applied) {
      this.runId += 1;
      this.stopRecorderAndAbort();
      this.lastWav = null;
      this.setError('apply_failed', `Could not play ${legal.san}. Try again.`);
      return false;
    }

    this.runId += 1;
    this.stopRecorderAndAbort();
    this.lastWav = null;
    this.setIdleState();
    return true;
  }
}
