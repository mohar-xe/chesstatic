import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import type { MoveOption } from '../chess/blind';
import { FallbackPrompt, ProcessingSourceChip } from '../inference/FallbackPrompt';
import {
  CHESS_ASR_DOWNLOAD_LABEL,
  type OnDeviceVoiceTranscriber,
} from '../inference/onDeviceVoice';
import {
  classifyInferenceOutcome,
  type InferencePreference,
  type InferencePromptGate,
  type InferenceSignal,
} from '../inference/policy';
import { inferencePreferences } from '../inference/preferences';
import { useVoiceMove } from './useVoiceMove';
import type { VoiceRecorder } from './recorder';
import type { VoiceMoveSnapshot } from './session';
import type { VoiceTranscribeResult } from './transcribe';
import { voiceMoveConfirmationLabel, voiceSideLabel } from './surfaces';

export type VoiceConfirmDialogProps = {
  side: 'w' | 'b';
  heard: string | null;
  candidates: MoveOption[];
  selectedIndex: number;
  onSelect: (index: number) => void;
  onConfirm: () => void;
  onRetry: () => void;
  onCancel: () => void;
  dialogRef?: RefObject<HTMLDivElement | null>;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
};



/**
 * Confirmation step shared by every voice surface. It only renders notation
 * and the side to move (never a board), and there is no auto-confirm path.
 */
export function VoiceConfirmDialog({
  side,
  heard,
  candidates,
  selectedIndex,
  onSelect,
  onConfirm,
  onRetry,
  onCancel,
  dialogRef,
  onKeyDown,
}: VoiceConfirmDialogProps) {
  const selected = candidates[Math.min(selectedIndex, candidates.length - 1)];
  if (!selected) return null;
  const titleId = 'voice-confirm-title';
  const descId = 'voice-confirm-desc';

  return (
    <div className="voice-dialog-backdrop">
      <div
        ref={dialogRef}
        className="voice-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <h2 id={titleId} className="voice-dialog-title">
          Confirm move
        </h2>
        <p id={descId} className="voice-dialog-desc">
          <span className={`voice-side voice-side-${side}`}>{voiceSideLabel(side)} to move</span>
          {heard ? <span> · Heard “{heard}”</span> : null}
        </p>
        <div
          className="voice-selected-move"
          aria-label={`Selected move ${voiceMoveConfirmationLabel(side, selected.san)}`}
        >
          <span className="voice-selected-main">
            <span className="voice-selected-side">{voiceSideLabel(side)}:</span>
            <span className="voice-san">{selected.san}</span>
          </span>
          <span className="voice-uci">{selected.uci}</span>
        </div>
        <div className="voice-candidates" role="group" aria-label="Legal move candidates">
          {candidates.map((move, index) => {
            const selectedOption = index === Math.min(selectedIndex, candidates.length - 1);
            return (
              <button
                key={move.uci}
                type="button"
                className={`voice-candidate${selectedOption ? ' active' : ''}`}
                aria-pressed={selectedOption}
                onClick={() => onSelect(index)}
              >
                <span className="voice-san">{move.san}</span>
                <span className="voice-uci">{move.uci}</span>
              </button>
            );
          })}
        </div>
        <p className="voice-dialog-hint">No move is played or sent until you confirm.</p>
        <div className="voice-dialog-actions">
          <button type="button" className="btn-filled" onClick={onConfirm}>
            Confirm {selected.san}
          </button>
          <button type="button" className="btn-tonal" onClick={onRetry}>
            Try again
          </button>
          <button type="button" className="btn-text" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

export type VoiceFeedbackProps = {
  status: 'error' | 'fallback-prompt';
  error: string | null;
  heard: string | null;
  errorCode: string | null;
  hasAudioRetry: boolean;
  onRetry: () => void;
  onCancel: () => void;
  onTypeMove?: () => void;
};

/** Inline error / fallback panel used when no confirmation is open. */
export function VoiceFeedback({
  status,
  error,
  heard,
  errorCode,
  hasAudioRetry,
  onRetry,
  onCancel,
  onTypeMove,
}: VoiceFeedbackProps) {
  const isFallback = status === 'fallback-prompt';
  return (
    <div className="voice-feedback" role="alert">
      {heard && errorCode === 'no_match' ? (
        <p className="voice-feedback-heard">Heard: “{heard}”</p>
      ) : null}
      <p className="voice-feedback-text">
        {error ?? (isFallback ? 'Server voice is busy or slow.' : 'Voice input failed.')}
      </p>
      {isFallback ? (
        <p className="voice-feedback-hint">Try the server again, or type the move instead.</p>
      ) : errorCode === 'no_match' ? (
        <p className="voice-feedback-hint">Retry, or type the move instead.</p>
      ) : null}
      <div className="voice-feedback-actions">
        <button type="button" className="btn-tonal" onClick={onRetry}>
          {hasAudioRetry ? 'Try server again' : 'Retry'}
        </button>
        {onTypeMove ? (
          <button type="button" className="btn-tonal" onClick={onTypeMove}>
            Type move
          </button>
        ) : null}
        <button type="button" className="btn-text" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export type VoiceMoveButtonProps = {
  fen: string;
  turn: 'w' | 'b';
  ply: number;
  /** True only when this surface should allow dictation (active turn, live game). */
  active: boolean;
  surface?: string;
  gameId?: string | null;
  onConfirmMove: (move: MoveOption, snapshot: VoiceMoveSnapshot) => boolean | Promise<boolean>;
  /** Opens a typed-move entry in board modes; omitted where typing is unavailable. */
  onRequestTypeMove?: (heard?: string) => void;
  /** Optional candidate highlight while confirming, only for board-visible modes. */
  boardVisible?: boolean;
  onHighlightMove?: (move: MoveOption | null) => void;
  inactiveHint?: string;
  label?: string;
  /** Optional test seams. */
  transcribe?: (wav: Uint8Array, options: { signal: AbortSignal }) => Promise<VoiceTranscribeResult>;
  /** On-device transcriber (lazy); defaults to the ChessASR asset loader. */
  transcribeOnDevice?: OnDeviceVoiceTranscriber;
  getPreference?: () => InferencePreference;
  promptGate?: Pick<InferencePromptGate, 'shouldPrompt' | 'noteChoice'>;
  onDeviceDownloadLabel?: string;
  createRecorder?: () => VoiceRecorder;
  maxDurationMs?: number;
  minDurationMs?: number;
};

const SLIDE_CANCEL_PX = 64;

export function VoiceMoveButton({
  fen,
  turn,
  ply,
  active,
  surface = 'default',
  gameId = null,
  onConfirmMove,
  onRequestTypeMove,
  boardVisible = true,
  onHighlightMove,
  inactiveHint,
  label = 'Dictate move',
  transcribe,
  transcribeOnDevice,
  getPreference,
  promptGate,
  onDeviceDownloadLabel = CHESS_ASR_DOWNLOAD_LABEL,
  createRecorder,
  maxDurationMs,
  minDurationMs,
}: VoiceMoveButtonProps) {
  const voice = useVoiceMove({
    fen,
    turn,
    ply,
    active,
    surface,
    gameId,
    onConfirmMove,
    transcribe,
    transcribeOnDevice,
    getPreference,
    promptGate,
    createRecorder,
    maxDurationMs,
    minDurationMs,
  });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const pointerRef = useRef<{ id: number; x: number; y: number; canceled: boolean } | null>(null);
  const heldKeyRef = useRef<string | null>(null);
  const statusId = useId();
  const feedbackId = useId();

  const isConfirming = voice.status === 'confirming';
  const isFallback = voice.status === 'fallback-prompt';
  const isFeedback = voice.status === 'error';
  const isTranscribingOnDevice = voice.status === 'transcribing' && voice.source === 'on-device';
  const showSourceChip =
    voice.source === 'on-device' ||
    voice.status === 'transcribing' ||
    voice.status === 'confirming' ||
    voice.status === 'fallback-prompt';
  const buttonDisabled = !active || voice.status === 'transcribing' || voice.status === 'confirming';
  const selectedMove =
    voice.status === 'confirming'
      ? (voice.candidates[voice.selectedIndex] ?? voice.candidates[0] ?? null)
      : null;

  // Move focus into the dialog on open and restore it to the PTT trigger after.
  useEffect(() => {
    if (isConfirming) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialogRef.current?.focus();
      return;
    }
    if (previousFocusRef.current) {
      const target = triggerRef.current ?? previousFocusRef.current;
      if (target && document.contains(target)) target.focus();
      previousFocusRef.current = null;
    }
  }, [isConfirming]);

  // Keep the optional board candidate highlight in sync while confirming.
  useEffect(() => {
    if (!onHighlightMove) return;
    if (isConfirming && boardVisible && selectedMove) {
      onHighlightMove(selectedMove);
    } else {
      onHighlightMove(null);
    }
    return () => {
      onHighlightMove(null);
    };
  }, [boardVisible, isConfirming, onHighlightMove, selectedMove]);

  const clearPointer = () => {
    pointerRef.current = null;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!active || buttonDisabled) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (voice.status === 'recording' || voice.status === 'requesting-permission') return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // pointer capture is best-effort
    }
    pointerRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, canceled: false };
    voice.start();
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const pointer = pointerRef.current;
    if (!pointer || pointer.id !== event.pointerId || pointer.canceled) return;
    const distance = Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y);
    if (distance > SLIDE_CANCEL_PX) {
      pointer.canceled = true;
      voice.cancel();
    }
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const pointer = pointerRef.current;
    if (!pointer || pointer.id !== event.pointerId) return;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
    const canceled = pointer.canceled;
    clearPointer();
    if (!canceled) voice.stop();
  };

  const onPointerCancel = () => {
    if (!pointerRef.current) return;
    clearPointer();
    voice.cancel();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    if (!active || buttonDisabled || event.repeat) return;
    if (voice.status === 'recording' || voice.status === 'requesting-permission') return;
    heldKeyRef.current = event.key;
    voice.start();
  };

  const onKeyUp = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (heldKeyRef.current !== event.key) return;
    event.preventDefault();
    heldKeyRef.current = null;
    voice.stop();
  };

  const onBlur = () => {
    if (heldKeyRef.current === null) return;
    heldKeyRef.current = null;
    voice.stop();
  };

  const statusText =
    voice.status === 'idle'
      ? 'Hold to talk, release to transcribe, then confirm the move.'
      : voice.status === 'requesting-permission'
        ? 'Requesting microphone permission…'
        : voice.status === 'recording'
          ? 'Listening… release to transcribe.'
          : voice.status === 'transcribing'
            ? isTranscribingOnDevice
              ? 'Transcribing on this device…'
              : 'Transcribing…'
            : voice.status === 'confirming'
              ? 'Confirm or cancel the recognized move.'
              : voice.status === 'fallback-prompt'
                ? 'Server voice is busy or slow. Choose how to continue.'
                : '';

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const root = dialogRef.current;
    if (!root) return;
    const focusables = Array.from(
      root.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input, select, textarea'),
    );
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === root)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const cancelAndRefocus = () => {
    voice.cancel();
    triggerRef.current?.focus();
  };

  const retryFromFeedback = () => {
    if (voice.status === 'fallback-prompt') {
      void voice.retry();
      return;
    }
    cancelAndRefocus();
  };

  const typeMoveFromFeedback = () => {
    const heard = voice.heard ?? undefined;
    voice.cancel();
    onRequestTypeMove?.(heard);
    triggerRef.current?.focus();
  };

  const useOnDeviceFromPrompt = () => {
    inferencePreferences.setPreference('voice', 'on-device');
    void voice.useOnDevice();
  };

  const retryServerFromPrompt = () => {
    inferencePreferences.setPreference('voice', 'server-first');
    void voice.retry();
  };

  const fallbackSignal: InferenceSignal =
    voice.fallbackSignal ??
    classifyInferenceOutcome({
      operation: 'voice',
      ok: false,
      code: voice.errorCode === 'transcribe' ? 'unavailable' : voice.errorCode,
      timedOut: voice.errorCode === 'timeout',
    });

  return (
    <div className={`voice-ptt${voice.status === 'recording' ? ' recording' : ''}`}>
      <button
        ref={triggerRef}
        type="button"
        className={`voice-ptt-btn${voice.status === 'recording' ? ' recording' : ''}`}
        disabled={buttonDisabled}
        aria-label={
          voice.status === 'recording'
            ? 'Recording voice move. Release to transcribe.'
            : voice.status === 'requesting-permission'
              ? 'Requesting microphone permission for voice move.'
              : voice.status === 'transcribing'
                ? 'Transcribing voice move.'
                : label
        }
        aria-describedby={`${statusId}${isFeedback ? ` ${feedbackId}` : ''}`}
        aria-pressed={voice.status === 'recording'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onContextMenu={(event) => event.preventDefault()}
        onDragStart={(event) => event.preventDefault()}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onBlur={onBlur}
      >
        <span className="msr" aria-hidden="true">
          {voice.status === 'recording' ? 'stop' : 'mic'}
        </span>
        <span className="voice-ptt-label">
          {voice.status === 'recording'
            ? 'Release to stop'
            : voice.status === 'requesting-permission'
              ? 'Allow mic…'
              : voice.status === 'transcribing'
                ? 'Transcribing…'
                : label}
        </span>
      </button>
      <div className="voice-ptt-status-row">
        <p id={statusId} className="voice-ptt-status" role="status" aria-live="polite" aria-atomic="true">
          {statusText}
        </p>
        {showSourceChip ? <ProcessingSourceChip source={voice.source} /> : null}
        {isTranscribingOnDevice ? (
          <button
            type="button"
            className="btn-text voice-ptt-cancel"
            onClick={cancelAndRefocus}
          >
            Cancel
          </button>
        ) : null}
      </div>
      {!active && inactiveHint ? <p className="voice-ptt-hint">{inactiveHint}</p> : null}
      {isFeedback ? (
        <div id={feedbackId}>
          <VoiceFeedback
            status="error"
            error={voice.error}
            heard={voice.heard}
            errorCode={voice.errorCode}
            hasAudioRetry={false}
            onRetry={retryFromFeedback}
            onCancel={cancelAndRefocus}
            onTypeMove={onRequestTypeMove ? typeMoveFromFeedback : undefined}
          />
        </div>
      ) : null}
      {isFallback ? (
        <FallbackPrompt
          open
          operation="voice"
          signal={fallbackSignal}
          onUseOnDevice={useOnDeviceFromPrompt}
          onRetry={retryServerFromPrompt}
          onDismiss={cancelAndRefocus}
          onCancel={cancelAndRefocus}
          onTypeMove={onRequestTypeMove ? typeMoveFromFeedback : undefined}
          onDeviceDownloadLabel={onDeviceDownloadLabel}
          retryAfterMs={voice.retryAfterMs}
          returnFocusRef={triggerRef}
        />
      ) : null}
      {isConfirming ? (
        <VoiceConfirmDialog
          side={voice.snapshot?.turn ?? turn}
          heard={voice.heard}
          candidates={voice.candidates}
          selectedIndex={voice.selectedIndex}
          onSelect={(index) => voice.selectCandidate(index)}
          onConfirm={() => {
            void voice.confirm();
          }}
          onRetry={cancelAndRefocus}
          onCancel={cancelAndRefocus}
          dialogRef={dialogRef}
          onKeyDown={handleDialogKeyDown}
        />
      ) : null}
    </div>
  );
}
