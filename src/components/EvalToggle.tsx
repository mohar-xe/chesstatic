type Props = {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
};

/** Pre-game switch for the casual evaluation bar. Reuses the settings switch style. */
export function EvalToggle({ checked, onChange, disabled = false }: Props) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className={`sound-toggle eval-toggle ripple${checked ? ' on' : ''}`}
      onClick={() => onChange(!checked)}
      disabled={disabled}
    >
      <span className="sound-toggle-icon msr" aria-hidden="true">
        balance
      </span>
      <span className="sound-toggle-text">
        <b>Evaluation bar</b>
        <span>{checked ? 'On · shows engine evaluation during the game' : 'Off'}</span>
      </span>
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-thumb" />
      </span>
    </button>
  );
}
