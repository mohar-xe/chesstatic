/** Pre-game switch: hide the board and enter moves by typing chess notation. */
export function BlindToggle({ checked, onChange }: { checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className={`sound-toggle blind-toggle ripple${checked ? ' on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="sound-toggle-icon msr" aria-hidden="true">
        visibility_off
      </span>
      <span className="sound-toggle-text">
        <b>Blindfold mode</b>
        <span>{checked ? 'On · board hidden, type your moves' : 'Off · board is shown'}</span>
      </span>
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-thumb" />
      </span>
    </button>
  );
}
