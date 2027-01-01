import { useEffect, useState } from 'react';
import { ACCENTS, type Accent } from '../lib/appearance';
import { isSoundEnabled, playMoveSound, setSoundEnabled } from '../lib/sounds';
import {
  inferencePreferences,
  useInferencePreference,
} from '../inference/preferences';

type Props = {
  open: boolean;
  accent: Accent;
  onAccentChange: (accent: Accent) => void;
  onClose: () => void;
};

export function SettingsDialog({ open, accent, onAccentChange, onClose }: Props) {
  const [soundOn, setSoundOn] = useState(isSoundEnabled);
  const [voicePreference, setVoicePreference] = useInferencePreference('voice');
  const [botPreference, setBotPreference] = useInferencePreference('bot');

  useEffect(() => {
    if (open) setSoundOn(isSoundEnabled());
  }, [open]);

  const toggleSound = () => {
    const next = !soundOn;
    setSoundEnabled(next);
    setSoundOn(next);
    if (next) playMoveSound('move');
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="scrim open"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settingsTitle"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="dialog settings-dialog">
        <div className="dialog-head">
          <h2 id="settingsTitle">
            <span className="msr fill" aria-hidden="true">
              settings
            </span>
            Settings
          </h2>
          <button type="button" className="icon-btn compact ripple" onClick={onClose} aria-label="Close">
            <span className="msr" aria-hidden="true">
              close
            </span>
          </button>
        </div>
        <p className="field-label settings-label">Theme colour</p>
        <div className="accent-grid" role="group" aria-label="Theme colour">
          {ACCENTS.map((option) => {
            const selected = option.id === accent;
            return (
              <button
                key={option.id}
                type="button"
                className={`accent-option ripple${selected ? ' selected' : ''}`}
                onClick={() => onAccentChange(option.id)}
                aria-pressed={selected}
              >
                <span className="accent-swatch" style={{ background: option.swatch }} aria-hidden="true">
                  {selected && (
                    <span className="msr" aria-hidden="true">
                      check
                    </span>
                  )}
                </span>
                <span className="accent-name">{option.label}</span>
              </button>
            );
          })}
        </div>
        <p className="field-label settings-label">Sound</p>
        <button
          type="button"
          role="switch"
          aria-checked={soundOn}
          className={`sound-toggle ripple${soundOn ? ' on' : ''}`}
          onClick={toggleSound}
        >
          <span className="sound-toggle-icon msr" aria-hidden="true">
            {soundOn ? 'volume_up' : 'volume_off'}
          </span>
          <span className="sound-toggle-text">
            <b>Move sounds</b>
            <span>{soundOn ? 'On · moves, captures, checks' : 'Off'}</span>
          </span>
          <span className="toggle-track" aria-hidden="true">
            <span className="toggle-thumb" />
          </span>
        </button>
        <p className="field-label settings-label">Inference processing</p>
        <p className="hint settings-inference-hint">
          Server is tried first. If it is busy or slow you will be asked before anything runs on this device.
        </p>
        <div className="settings-pref-row" role="radiogroup" aria-label="Voice processing">
          <span className="settings-pref-label">Voice moves</span>
          <div className="settings-pref-options">
            <button
              type="button"
              role="radio"
              aria-checked={voicePreference === 'server-first'}
              className={`settings-pref-option${voicePreference === 'server-first' ? ' selected' : ''}`}
              onClick={() => setVoicePreference('server-first')}
            >
              Server first
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={voicePreference === 'on-device'}
              className={`settings-pref-option${voicePreference === 'on-device' ? ' selected' : ''}`}
              onClick={() => setVoicePreference('on-device')}
            >
              On-device
            </button>
          </div>
        </div>
        <div className="settings-pref-row" role="radiogroup" aria-label="Bot processing">
          <span className="settings-pref-label">Bots</span>
          <div className="settings-pref-options">
            <button
              type="button"
              role="radio"
              aria-checked={botPreference === 'server-first'}
              className={`settings-pref-option${botPreference === 'server-first' ? ' selected' : ''}`}
              onClick={() => setBotPreference('server-first')}
            >
              Server first
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={botPreference === 'on-device'}
              className={`settings-pref-option${botPreference === 'on-device' ? ' selected' : ''}`}
              onClick={() => setBotPreference('on-device')}
            >
              On-device
            </button>
          </div>
        </div>
        <button type="button" className="btn-text settings-pref-reset" onClick={() => inferencePreferences.reset()}>
          Reset inference choices to Server first
        </button>
        <p className="hint">Use the theme button in the top bar to switch between dark and light.</p>
      </div>
    </div>
  );
}
