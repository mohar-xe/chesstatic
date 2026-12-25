import { useCallback, useEffect, useRef, useState } from 'react';
import { PlayPanel } from './components/PlayPanel';
import { ReviewPanel, type ReviewJob } from './components/ReviewPanel';
import { AccountDialog } from './components/AccountDialog';
import { SettingsDialog } from './components/SettingsDialog';
import { Snackbar } from './components/Snackbar';
import { PieceDefs } from './components/pieces';
import { useEngineStatus, type EngineStatus } from './engine/client';
import { authClient, initialsOf, type AppUser } from './lib/authClient';
import { ACCENT_STORAGE_KEY, DEFAULT_ACCENT, isAccent, type Accent } from './lib/appearance';
import { snack } from './lib/toast';
import type { GameImport } from './chess/game';

type Tab = 'play' | 'review';
type Theme = 'dark' | 'light';

const ENGINE_LABEL: Record<EngineStatus, string> = {
  idle: '',
  loading: 'Engine loading…',
  ready: 'Engine ready',
  error: 'Engine error',
};

function initialTheme(): Theme {
  if (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light') return 'light';
  return 'dark';
}

function initialAccent(): Accent {
  if (typeof document !== 'undefined') {
    const current = document.documentElement.dataset.accent;
    if (isAccent(current)) return current;
  }
  return DEFAULT_ACCENT;
}

export default function App() {
  const [tab, setTab] = useState<Tab>('play');
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [accent, setAccent] = useState<Accent>(initialAccent);
  const [reviewJob, setReviewJob] = useState<ReviewJob | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [homeRequest, setHomeRequest] = useState(0);
  const [gameActive, setGameActive] = useState(false);
  const engineStatus = useEngineStatus();
  const jobIdRef = useRef(0);
  const { data: session, refetch } = authClient.useSession();
  const user = (session?.user as AppUser | undefined) ?? null;

  const handleAuthChanged = useCallback(async () => {
    await refetch();
  }, [refetch]);

  useEffect(() => {
    document.documentElement.dataset.accent = accent;
    try {
      localStorage.setItem(ACCENT_STORAGE_KEY, accent);
    } catch {
      // Storage can be unavailable in private mode; the accent still applies.
    }
  }, [accent]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('chesstatic-theme', theme);
    } catch {
      // Storage can be unavailable in private mode; theme still applies.
    }
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0D141A' : '#F4F9FC');
  }, [theme]);

  // Material-style ripple on any element with the `.ripple` class.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      const host = target?.closest<HTMLElement>('.ripple');
      if (!host) return;
      const rect = host.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height) * 2.2;
      const ink = document.createElement('span');
      ink.className = 'ink';
      ink.style.width = `${size}px`;
      ink.style.height = `${size}px`;
      ink.style.left = `${event.clientX - rect.left - size / 2}px`;
      ink.style.top = `${event.clientY - rect.top - size / 2}px`;
      host.appendChild(ink);
      ink.addEventListener('animationend', () => ink.remove());
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, []);

  const handleReview = useCallback((run: GameImport, label: string) => {
    jobIdRef.current += 1;
    setReviewJob({ id: jobIdRef.current, run, label });
    setTab('review');
    window.scrollTo({ top: 0 });
  }, []);

  const selectTab = (next: Tab) => {
    // No analysis while a game is live: finish or resign the game first.
    if (next === 'review' && gameActive) {
      snack('Finish the game before you use Game Review');
      return;
    }
    setTab(next);
    window.scrollTo({ top: 0 });
  };

  const goHome = useCallback(() => {
    setTab('play');
    setHomeRequest((current) => current + 1);
    window.scrollTo({ top: 0 });
  }, []);

  return (
    <div className="app">
      <PieceDefs />

      <header className="topbar">
        <button type="button" className="brand ripple" onClick={goHome} aria-label="Chesstatic home">
          <span className="logo" aria-hidden="true">
            <svg viewBox="0 0 48 48">
              <use href="#cs-p-n" />
            </svg>
          </span>
          <span className="wordmark brand-name">chesstatic</span>
        </button>

        <nav className="tabs" role="tablist" aria-label="Mode">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'play'}
            className={`tab ripple${tab === 'play' ? ' active' : ''}`}
            onClick={() => selectTab('play')}
          >
            <span className="msr" aria-hidden="true">
              sports_esports
            </span>
            Play
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'review'}
            className={`tab ripple${tab === 'review' ? ' active' : ''}`}
            onClick={() => selectTab('review')}
            disabled={gameActive}
            title={gameActive ? 'Finish the game before you use Game Review' : undefined}
          >
            <span className="msr fill" aria-hidden="true">
              query_stats
            </span>
            Game Review
          </button>
        </nav>

        <div className="spacer" />

        {engineStatus !== 'idle' && (
          <span
            className={`chip engine-chip engine-pill engine-${engineStatus}`}
            title="Stockfish 17.1 Lite (WASM), running in your browser"
          >
            <span className="dot" aria-hidden="true" />
            <span className="txt">{ENGINE_LABEL[engineStatus]}</span>
          </span>
        )}

        <button
          type="button"
          className="icon-btn ripple"
          onClick={() => setSettingsOpen(true)}
          aria-label="Settings"
          title="Settings"
        >
          <span className="msr" aria-hidden="true">
            settings
          </span>
        </button>
        <button
          type="button"
          className="icon-btn ripple"
          onClick={() => setTheme((current) => (current === 'dark' ? 'light' : 'dark'))}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
        >
          <span className="msr" aria-hidden="true">
            {theme === 'dark' ? 'light_mode' : 'dark_mode'}
          </span>
        </button>
        <button
          type="button"
          className="icon-btn ripple"
          onClick={() => snack('Shortcuts · ← → moves · Space autoplay · F flip')}
          aria-label="Shortcuts"
          title="Shortcuts"
        >
          <span className="msr" aria-hidden="true">
            help
          </span>
        </button>
        <button
          type="button"
          className="avatar ripple"
          onClick={() => setAccountOpen(true)}
          aria-label={user ? `Account: ${user.name}` : 'Sign in'}
          title={user ? user.name : 'Sign in to sync reviews and save games'}
        >
          {user ? (
            initialsOf(user.name)
          ) : (
            <span className="msr" aria-hidden="true">
              person
            </span>
          )}
        </button>
      </header>

      <main className="app-main">
        {/* Both panels stay mounted so a game in progress survives tab switches. */}
        <div className="tab-panel" hidden={tab !== 'play'}>
          <PlayPanel
            user={user}
            homeRequest={homeRequest}
            onRequireAuth={() => setAccountOpen(true)}
            onReview={handleReview}
            onActiveGameChange={setGameActive}
          />
        </div>
        <div className="tab-panel" hidden={tab !== 'review'}>
          <ReviewPanel job={reviewJob} user={user} />
        </div>
      </main>

      <footer className="app-footer">
        Stockfish 17.1 Lite and Maia bots run locally in your browser · engines are GPLv3 ·{' '}
        <a href="/THIRD_PARTY_NOTICES.txt" target="_blank" rel="noreferrer">
          third-party notices &amp; source
        </a>
        <br />
        Optional accounts sync reviews and saved games — no server-side analysis costs.
      </footer>

      <nav className="bottomnav" aria-label="Mode">
        <button
          type="button"
          className={`bnav-item ripple${tab === 'play' ? ' active' : ''}`}
          onClick={() => selectTab('play')}
          aria-current={tab === 'play' ? 'page' : undefined}
        >
          <span className="bnav-pill">
            <span className="msr" aria-hidden="true">
              sports_esports
            </span>
          </span>
          Play
        </button>
        <button
          type="button"
          className={`bnav-item ripple${tab === 'review' ? ' active' : ''}`}
          onClick={() => selectTab('review')}
          aria-current={tab === 'review' ? 'page' : undefined}
          disabled={gameActive}
          title={gameActive ? 'Finish the game before you use Game Review' : undefined}
        >
          <span className="bnav-pill">
            <span className="msr fill" aria-hidden="true">
              query_stats
            </span>
          </span>
          Review
        </button>
      </nav>

      <SettingsDialog
        open={settingsOpen}
        accent={accent}
        onAccentChange={setAccent}
        onClose={() => setSettingsOpen(false)}
      />

      <AccountDialog
        open={accountOpen}
        user={user}
        onClose={() => setAccountOpen(false)}
        onAuthChanged={handleAuthChanged}
      />

      <Snackbar />
    </div>
  );
}
