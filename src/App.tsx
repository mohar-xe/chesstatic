import { useCallback, useRef, useState } from 'react';
import { PlayPanel } from './components/PlayPanel';
import { ReviewPanel, type ReviewJob } from './components/ReviewPanel';
import { useEngineStatus, type EngineStatus } from './engine/client';
import type { GameImport } from './chess/game';

type Tab = 'play' | 'review';

const ENGINE_LABEL: Record<EngineStatus, string> = {
  idle: '',
  loading: 'Engine loading…',
  ready: 'Engine ready',
  error: 'Engine error',
};

export default function App() {
  const [tab, setTab] = useState<Tab>('play');
  const [reviewJob, setReviewJob] = useState<ReviewJob | null>(null);
  const engineStatus = useEngineStatus();
  const jobIdRef = useRef(0);

  const handleReview = useCallback((run: GameImport, label: string) => {
    jobIdRef.current += 1;
    setReviewJob({ id: jobIdRef.current, run, label });
    setTab('review');
    window.scrollTo({ top: 0 });
  }, []);

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-header-inner">
          <button type="button" className="brand" onClick={() => setTab('play')} aria-label="Chesstatic home">
            <span className="brand-mark" aria-hidden="true">
              ♞
            </span>
            <span className="brand-name">chesstatic</span>
          </button>
          <nav className="tabs" aria-label="Sections">
            <button type="button" className={tab === 'play' ? 'active' : ''} onClick={() => setTab('play')}>
              Play
            </button>
            <button type="button" className={tab === 'review' ? 'active' : ''} onClick={() => setTab('review')}>
              Game Review
            </button>
          </nav>
          {engineStatus !== 'idle' && (
            <span className={`engine-pill engine-${engineStatus}`} title="Stockfish 17.1 Lite (WASM), running in your browser">
              <span className="engine-dot" aria-hidden="true" />
              {ENGINE_LABEL[engineStatus]}
            </span>
          )}
        </div>
      </header>

      <main className="container">
        {/* Both panels stay mounted so a game in progress survives tab switches. */}
        <div className="tab-panel" hidden={tab !== 'play'}>
          <PlayPanel onReview={handleReview} />
        </div>
        <div className="tab-panel" hidden={tab !== 'review'}>
          <ReviewPanel job={reviewJob} />
        </div>
      </main>

      <footer className="app-footer">
        <span>
          Stockfish 17.1 Lite runs locally in your browser · engine is GPLv3 · no accounts, no server-side analysis
          costs.
        </span>
      </footer>
    </div>
  );
}
