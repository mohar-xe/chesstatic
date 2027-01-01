import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import {
  inferencePromptCopy,
  type InferenceOperation,
  type InferenceSignal,
  type InferenceSource,
} from './policy';

export type ProcessingSourceChipProps = {
  source: InferenceSource;
  className?: string;
};

/** Subtle chip showing where the last/current inference ran. */
export function ProcessingSourceChip({ source, className }: ProcessingSourceChipProps) {
  const label = source === 'on-device' ? 'On-device' : 'Server';
  return (
    <span
      className={`source-chip source-chip-${source}${className ? ` ${className}` : ''}`}
      aria-label={`Processing source: ${label}`}
    >
      <span className="msr" aria-hidden="true">
        {source === 'on-device' ? 'devices' : 'cloud'}
      </span>
      {label}
    </span>
  );
}

export type FallbackPromptProps = {
  open: boolean;
  operation: InferenceOperation;
  signal: InferenceSignal;
  onUseOnDevice: () => void;
  onRetry: () => void;
  onDismiss: () => void;
  /** Voice only: opens the typed-move path where available. */
  onTypeMove?: () => void;
  /** Voice only: explicit Cancel (falls back to onDismiss). */
  onCancel?: () => void;
  /** e.g. "ChessASR model (~32 MB) + runtime" when not cached yet. */
  onDeviceDownloadLabel?: string | null;
  onDeviceBusy?: boolean;
  onDeviceError?: string | null;
  retryAfterMs?: number | null;
  /** Element to restore focus to when the prompt closes. */
  returnFocusRef?: RefObject<HTMLElement | null>;
};

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Accessible consent prompt shared by voice and bots. It explains why the
 * server was slow/busy and offers an explicit on-device choice, server retry,
 * or a non-blocking dismiss/type-move exit. It never applies a move itself.
 */
export function FallbackPrompt({
  open,
  operation,
  signal,
  onUseOnDevice,
  onRetry,
  onDismiss,
  onTypeMove,
  onCancel,
  onDeviceDownloadLabel,
  onDeviceBusy = false,
  onDeviceError,
  retryAfterMs,
  returnFocusRef,
}: FallbackPromptProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descId = useId();
  const detailId = useId();
  const errorId = useId();

  const copy = inferencePromptCopy(signal, operation, { retryAfterMs });
  const isVoice = operation === 'voice';
  const dismiss = isVoice ? (onCancel ?? onDismiss) : onDismiss;

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    previousFocusRef.current = previous;
    const returnTarget = returnFocusRef?.current ?? null;
    dialogRef.current?.focus();
    return () => {
      const target = returnTarget ?? previous;
      if (target && document.contains(target)) target.focus();
      previousFocusRef.current = null;
    };
  }, [open, returnFocusRef]);

  if (!open) return null;

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      return;
    }
    if (event.key !== 'Tab') return;
    const root = dialogRef.current;
    if (!root) return;
    const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE));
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

  return (
    <div
      className="inference-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <div
        ref={dialogRef}
        className="inference-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={`${descId}${copy.detail ? ` ${detailId}` : ''}${onDeviceError ? ` ${errorId}` : ''}`}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div className="inference-dialog-head">
          <span className="inference-dialog-icon msr" aria-hidden="true">
            {signal.kind === 'slow' ? 'hourglass_top' : 'cloud_off'}
          </span>
          <h2 id={titleId} className="inference-dialog-title">
            {copy.title}
          </h2>
        </div>
        <p id={descId} className="inference-dialog-body">
          {copy.body}
        </p>
        {copy.detail ? (
          <p id={detailId} className="inference-dialog-detail">
            Observed: {copy.detail}
          </p>
        ) : null}
        {onDeviceDownloadLabel ? (
          <p className="inference-dialog-download">
            Download on first use: <b>{onDeviceDownloadLabel}</b>
          </p>
        ) : null}
        <p className="inference-dialog-privacy">
          <span className="msr" aria-hidden="true">
            lock
          </span>
          {copy.privacyNote}
        </p>
        {onDeviceError ? (
          <p id={errorId} className="inference-dialog-error" role="alert">
            {onDeviceError}
          </p>
        ) : null}
        <div className="inference-dialog-actions">
          <button
            type="button"
            className="btn-filled"
            onClick={onUseOnDevice}
            disabled={onDeviceBusy}
            aria-busy={onDeviceBusy}
          >
            {onDeviceBusy
              ? 'Loading on-device…'
              : isVoice
                ? 'Use on-device voice'
                : 'Use on-device engine'}
          </button>
          <button type="button" className="btn-tonal" onClick={onRetry} disabled={onDeviceBusy}>
            {copy.retryLabel}
          </button>
          {isVoice && onTypeMove ? (
            <button type="button" className="btn-tonal" onClick={onTypeMove} disabled={onDeviceBusy}>
              Type move instead
            </button>
          ) : null}
          <button type="button" className="btn-text" onClick={dismiss} disabled={onDeviceBusy}>
            {isVoice ? 'Cancel' : 'Dismiss'}
          </button>
        </div>
        <p className="inference-dialog-hint">
          Nothing is sent or played until you choose; no move is applied from this prompt.
        </p>
      </div>
    </div>
  );
}
