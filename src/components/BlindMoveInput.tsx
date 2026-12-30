import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { closestMoves, type MoveOption } from '../chess/blind';

type Props = {
  fen: string;
  /** False while it is not the player's turn or after the game ends. */
  active: boolean;
  onMove: (from: string, to: string, promotion?: string) => boolean;
  /** Short status shown under the field while the input is inactive. */
  inactiveHint?: string;
};

/**
 * Blindfold move entry: type a move and see the closest legal matches, like a
 * search box. Enter plays the highlighted match; arrows move the highlight;
 * Tab completes the highlighted SAN; Esc clears the field.
 */
export function BlindMoveInput({ fen, active, onMove, inactiveHint }: Props) {
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const suggestions = useMemo(() => closestMoves(fen, query, 8), [fen, query]);

  // The parent remounts this component (key = FEN) after every move.
  // Put the cursor back in the field whenever it becomes the player's turn.
  useEffect(() => {
    if (active) inputRef.current?.focus();
  }, [active]);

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
      setQuery('');
      setError('');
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
          className="blind-field"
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
      </div>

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
