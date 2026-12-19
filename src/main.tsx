import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// First-party, cookieless page-view ping. Respects Do Not Track / GPC, and is
// only sent from production builds (see worker/analytics.ts).
if (import.meta.env.PROD) {
  const nav = navigator as Navigator & { doNotTrack?: string | null; globalPrivacyControl?: boolean };
  const optedOut = nav.doNotTrack === '1' || nav.globalPrivacyControl === true;
  if (!optedOut) {
    void fetch('/api/track', { method: 'POST', keepalive: true }).catch(() => {});
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
