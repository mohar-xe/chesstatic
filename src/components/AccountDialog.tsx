import { useEffect, useState, type FormEvent } from 'react';
import { authClient, authErrorMessage, initialsOf, type AppUser } from '../lib/authClient';
import { fetchProfile, type ProfileStats } from '../lib/cloud';
import { snack } from '../lib/toast';

type Props = {
  open: boolean;
  user: AppUser | null;
  onClose: () => void;
  onAuthChanged: () => Promise<void> | void;
};

type Mode = 'signin' | 'signup';

function memberSince(value: Date | string | undefined): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}

export function AccountDialog({ open, user, onClose, onAuthChanged }: Props) {
  const [mode, setMode] = useState<Mode>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [profileName, setProfileName] = useState('');
  const [bio, setBio] = useState('');
  const [stats, setStats] = useState<ProfileStats | null>(null);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const userId = user?.id ?? null;
  const userName = user?.name ?? '';
  const userBio = user?.bio ?? '';

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (userId) {
      setProfileName(userName);
      setBio(userBio);
      setProfileError(null);
      let cancelled = false;
      void fetchProfile()
        .then((data) => {
          if (!cancelled) setStats(data.stats);
        })
        .catch(() => {
          if (!cancelled) setStats(null);
        });
      return () => {
        cancelled = true;
      };
    }
    setStats(null);
    return undefined;
  }, [open, userId, userName, userBio]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const submitAuth = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const cleanName = name.trim();
    const cleanEmail = email.trim();
    if (mode === 'signup' && !cleanName) {
      setError('Please enter a display name.');
      return;
    }
    if (!cleanEmail || !password) {
      setError('Email and password are required.');
      return;
    }
    if (mode === 'signup' && password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }

    setBusy(true);
    try {
      const result =
        mode === 'signup'
          ? await authClient.signUp.email({ name: cleanName, email: cleanEmail, password })
          : await authClient.signIn.email({ email: cleanEmail, password });
      if (result.error) {
        setError(authErrorMessage(result.error));
        return;
      }
      await onAuthChanged();
      setPassword('');
      snack(mode === 'signup' ? 'Account created — welcome!' : 'Signed in');
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const saveProfile = async (event: FormEvent) => {
    event.preventDefault();
    setProfileError(null);
    const cleanName = profileName.trim();
    if (!cleanName) {
      setProfileError('Display name cannot be empty.');
      return;
    }
    setProfileBusy(true);
    try {
      const result = await authClient.updateUser({ name: cleanName, bio: bio.trim() });
      if (result.error) {
        setProfileError(authErrorMessage(result.error));
        return;
      }
      await onAuthChanged();
      snack('Profile updated');
    } catch (err) {
      setProfileError(authErrorMessage(err));
    } finally {
      setProfileBusy(false);
    }
  };

  const signOut = async () => {
    setProfileBusy(true);
    setProfileError(null);
    try {
      const result = await authClient.signOut();
      if (result.error) {
        setProfileError(authErrorMessage(result.error));
        return;
      }
      setMode('signin');
      setEmail('');
      setPassword('');
      await onAuthChanged();
      onClose();
      snack('Signed out');
    } catch (err) {
      setProfileError(authErrorMessage(err));
    } finally {
      setProfileBusy(false);
    }
  };

  return (
    <div
      className="scrim open"
      role="dialog"
      aria-modal="true"
      aria-labelledby="accountTitle"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="dialog account-dialog">
        <div className="dialog-head">
          <h2 id="accountTitle">
            <span className="msr fill" aria-hidden="true">
              {user ? 'person' : 'account_circle'}
            </span>
            {user ? 'Your account' : mode === 'signin' ? 'Sign in' : 'Create account'}
          </h2>
          <button type="button" className="icon-btn compact ripple" onClick={onClose} aria-label="Close">
            <span className="msr" aria-hidden="true">
              close
            </span>
          </button>
        </div>

        {user ? (
          <>
            <div className="account-hero">
              <div className="account-avatar" aria-hidden="true">
                {initialsOf(user.name)}
              </div>
              <div className="account-ident">
                <b>{user.name}</b>
                <small>{user.email}</small>
                <small>Member since {memberSince(user.createdAt)}</small>
              </div>
            </div>

            <div className="account-stats">
              <div className="account-stat">
                <span className="msr" aria-hidden="true">
                  query_stats
                </span>
                <b>{stats ? stats.reviews : '—'}</b>
                <small>Saved reviews</small>
              </div>
              <div className="account-stat">
                <span className="msr" aria-hidden="true">
                  bookmark
                </span>
                <b>{stats ? stats.savedGames : '—'}</b>
                <small>Saved games</small>
              </div>
              <div className="account-stat">
                <span className="msr" aria-hidden="true">
                  emoji_events
                </span>
                <b>{stats ? stats.rating : '—'}</b>
                <small>
                  {stats && stats.ratingGames > 0
                    ? `Rating · ${stats.wins}W ${stats.losses}L ${stats.draws}D`
                    : 'Online rating'}
                </small>
              </div>
            </div>

            <form onSubmit={saveProfile} className="account-form">
              {profileError && (
                <p className="error-text dialog-error" role="alert">
                  {profileError}
                </p>
              )}
              <div className="field">
                <input
                  id="profileName"
                  type="text"
                  value={profileName}
                  onChange={(event) => setProfileName(event.target.value)}
                  maxLength={80}
                  autoComplete="name"
                  placeholder=" "
                />
                <label htmlFor="profileName">Display name</label>
              </div>
              <div className="field">
                <textarea
                  id="profileBio"
                  className="bio-input"
                  value={bio}
                  onChange={(event) => setBio(event.target.value)}
                  maxLength={280}
                  rows={3}
                  placeholder="Tell other players a little about your chess…"
                />
                <label htmlFor="profileBio">Bio</label>
              </div>
              <div className="dialog-actions">
                <button type="button" className="btn-text danger-text ripple" onClick={signOut} disabled={profileBusy}>
                  Sign out
                </button>
                <div className="spacer" />
                <button type="submit" className="btn-tonal ripple" disabled={profileBusy}>
                  {profileBusy ? 'Saving…' : 'Save profile'}
                </button>
              </div>
            </form>
          </>
        ) : (
          <>
            <p>Sign in to sync your Game Review history and save games across devices.</p>
            <div className="segmented auth-mode" role="group" aria-label="Account mode">
              <button
                type="button"
                className={`ripple${mode === 'signin' ? ' active' : ''}`}
                onClick={() => {
                  setMode('signin');
                  setError(null);
                }}
              >
                Sign in
              </button>
              <button
                type="button"
                className={`ripple${mode === 'signup' ? ' active' : ''}`}
                onClick={() => {
                  setMode('signup');
                  setError(null);
                }}
              >
                Create account
              </button>
            </div>
            <form onSubmit={submitAuth} className="account-form">
              {error && (
                <p className="error-text dialog-error" role="alert">
                  {error}
                </p>
              )}
              {mode === 'signup' && (
                <div className="field">
                  <input
                    id="authName"
                    type="text"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    maxLength={80}
                    autoComplete="name"
                    placeholder=" "
                    autoFocus
                  />
                  <label htmlFor="authName">Display name</label>
                </div>
              )}
              <div className="field">
                <input
                  id="authEmail"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  placeholder=" "
                  required
                  autoFocus={mode === 'signin'}
                />
                <label htmlFor="authEmail">Email</label>
              </div>
              <div className="field">
                <input
                  id="authPassword"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  minLength={mode === 'signup' ? 8 : undefined}
                  placeholder=" "
                  required
                />
                <label htmlFor="authPassword">Password</label>
              </div>
              {mode === 'signup' && <p className="hint auth-hint">Use at least 8 characters.</p>}
              <div className="dialog-actions">
                <button type="button" className="btn-text ripple" onClick={onClose}>
                  Cancel
                </button>
                <button type="submit" className="btn-tonal ripple" disabled={busy}>
                  {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Create account'}
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
