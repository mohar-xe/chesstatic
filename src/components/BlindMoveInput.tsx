import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { closestMoves, type MoveOption } from '../chess/blind';
import { cleanVoiceTranscript, type VoiceTranscriber } from '../chess/voice';
import { useVoiceInput } from '../hooks/useVoiceInput';

type Props = {
  fen: string;
  /** False while it is not the player's turn or after the game ends. */
  active: boolean;
  onMove: (from: string, to: string, promotion?: string) => boolean;
  /** Short status shown under the field while the input is inactive. */
  inactiveHint?: string;
  /** Pre-fills the field when mounted (e.g. from a failed voice transcript). */
  initialQuery?: string;
  /** Increment to move keyboard focus into the field (e.g. "Type move" fallback). */
  focusRequest?: number;
  /**
   * Optional speech engine. When supplied, a mic button is shown and its
   * transcripts fill this same field; the player still confirms the move.
   * The TinyASR WASM adapter supplies this (task T41).
   */
  voiceTranscriber?: VoiceTranscriber | null;
};

/**
 * Blindfold move entry: type a move and see the closest legal matches, like a
 * search box. Enter plays the highlighted match; arrows move the highlight;
 * Tab completes the highlighted SAN; Esc clears the field.
 */
export function BlindMoveInput({
  fen,
  active,
  onMove,
  inactiveHint,
  initialQuery,
  focusRequest,
  voiceTranscriber,
}: Props) {
  const [query, setQuery] = useState(initialQuery ?? '');
  const [error, setError] = useState('');
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const suggestions = useMemo(() => closestMoves(fen, query, 8), [fen, query]);

  // Voice only fills the query; the existing suggestion + Enter/click confirm
  // path is the sole way a move reaches onMove.
  const voice = useVoiceInput({
    onPartial: (text) => {
      setQuery(cleanVoiceTranscript(text));
      setHighlight(0);
      setError('');
    },
    onFinal: (text) => {
      setQuery(cleanVoiceTranscript(text));
      setHighlight(0);
      setError('');
      inputRef.current?.focus();
    },
  });
  const voiceBusy =
    voice.status === 'requesting' ||
    voice.status === 'processing' ||
    voice.status === 'listening';
  const toggleVoice = () => {
    if (!voiceTranscriber) return;
    if (voiceBusy) voice.stop();
    else void voice.start(voiceTranscriber);
  };

  // The parent remounts this component (key = FEN) after every move.
  // Put the cursor back in the field whenever it becomes the player's turn.
  useEffect(() => {
    if (active) inputRef.current?.focus();
  }, [active, focusRequest]);

  const submit = (option: MoveOption | undefined) => {
    if (!active || !option) return;
    if (onMove(option.from, option.to, option.promotion)) {
      setQuery('');
      setError('');
    } else {
      setError(`${option.san} is not legal in this position.`);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlight((current) => Math.min(current + 1, Math.max(0, suggestions.length - 1)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlight((current) => Math.max(0, current - 1));
    } else if (event.key === 'Tab' && suggestions.length > 0) {
      event.preventDefault();
      setQuery(suggestions[Math.min(highlight, suggestions.length - 1)].san);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const chosen = suggestions[highlight] ?? suggestions[0];
      if (chosen) {
        submit(chosen);
      } else if (query.trim()) {
        setError(`No legal move matches “${query.trim()}”.`);
      }
    } else if (event.key === 'Escape') {
      // Let a wrapping modal close on Escape once the field is already empty.
      // Otherwise the first Escape clears the field without dismissing the modal.
      if (query || error) {
        event.preventDefault();
        event.stopPropagation();
        setQuery('');
        setError('');
      }
    }
  };

  const hasQuery = query.trim() !== '';
  const listId = 'blind-move-suggestions';

  return (
    <div className="blind-input">
      <div className="blind-input-wrap">
        <span className="msr blind-input-icon" aria-hidden="true">
          search
        </span>
        <input
          ref={inputRef}
          className={`blind-field${voiceTranscriber ? ' has-voice' : ''}`}
          type="text"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlight(0);
            setError('');
          }}
          onKeyDown={handleKeyDown}
          disabled={!active}
          placeholder="Type a move: e4, Nf3, O-O, e2e4"
          role="combobox"
          aria-label="Your move"
          aria-autocomplete="list"
          aria-expanded={active && hasQuery && suggestions.length > 0}
          aria-controls={listId}
          aria-activedescendant={
            active && hasQuery && suggestions.length > 0
              ? `${listId}-${Math.min(highlight, suggestions.length - 1)}`
              : undefined
          }
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
        />
        {voiceTranscriber && (
          <button
            type="button"
            className={`blind-voice-btn${voice.status === 'listening' ? ' listening' : ''}`}
            onClick={toggleVoice}
            disabled={!active}
            aria-pressed={voice.status === 'listening'}
            aria-label={voiceBusy ? 'Stop voice input' : 'Start voice input'}
            title={voiceBusy ? 'Stop voice input' : 'Speak a move'}
          >
            <span className="msr" aria-hidden="true">
              {voiceBusy ? 'stop' : 'mic'}
            </span>
          </button>
        )}
      </div>

      {voiceTranscriber && voice.status !== 'idle' && (
        <p
          className={`blind-voice-status${voice.status === 'error' ? ' is-error' : ''}`}
          role="status"
          aria-live="polite"
        >
          {voice.status === 'requesting' && 'Requesting microphone…'}
          {voice.status === 'processing' && 'Loading speech model…'}
          {voice.status === 'listening' &&
            (voice.partial ? `Hearing “${voice.partial}” — confirm the move below.` : 'Listening… say a move such as “knight f3”.')}
          {voice.status === 'error' && (voice.error ?? 'Voice input failed.')}
        </p>
      )}

      {active && hasQuery && suggestions.length > 0 && (
        <ul className="blind-suggestions" id={listId} role="listbox" aria-label="Closest legal moves">
          {suggestions.map((option, index) => {
            const selected = index === Math.min(highlight, suggestions.length - 1);
            return (
              <li
                key={option.uci}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={selected}
              >
                <button
                  type="button"
                  className={`blind-suggestion${selected ? ' active' : ''}`}
                  onMouseEnter={() => setHighlight(index)}
                  onClick={() => submit(option)}
                >
                  <span className="blind-san">{option.san}</span>
                  <span className="blind-uci">{option.uci}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {active && hasQuery && suggestions.length === 0 && (
        <p className="blind-no-match">No legal move matches “{query.trim()}”.</p>
      )}
      {error && (
        <p className="blind-error" role="alert">
          {error}
        </p>
      )}
      {!active && inactiveHint && <p className="blind-hint">{inactiveHint}</p>}
      <p className="blind-hint">
        Type a move in chess notation. Press Enter to play the highlighted match.
      </p>
    </div>
  );
}
