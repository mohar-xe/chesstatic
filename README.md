# Chesstatic

**Live: https://chesstatic.official-mohar-d.workers.dev** · source: https://github.com/mohar-xe/chesstatic

Play chess against a bot or a friend, then get an **unlimited, free game review** — accuracy scores, move
classifications, eval graph and best-move arrows. Everything the big sites charge for is computed **in the visitor's
browser** with Stockfish WASM, so analysis costs $0 per user and the whole thing runs on free, no-credit-card hosting.

> **Current: Phase 1 — Play + Game Review + review extras, Material 3 redesign.** Play tab (vs bot / two players,
> full rules, promotion picker, undo, resign, PGN export) + Game Review tab (PGN import or one-click review) with
> opening recognition, book moves, brilliant/great heuristics, key moments and locally saved review history. The UI is
> redesigned with a Material 3 "chess green" design system, dark/light themes, a custom SVG piece set and a mobile
> bottom navigation bar. Accounts, multiplayer, puzzles and lessons are planned next — see [Roadmap](#roadmap).

## Features

**Play**
- Drag or click-to-move with legal-move dots, capture rings, check highlight, last-move highlight
- Full rules via `chess.js` (castling, en passant, promotion picker incl. underpromotion, checkmate, stalemate,
  threefold, 50-move, insufficient material)
- Play vs **Stockfish 17.1 Lite** at 7 strength levels, or two players on one board
- Choose White / Black / Random, flip board, undo (takes back a full move vs the bot), resign, copy PGN

**Game Review (the "premium" feature, free)**
- Paste any PGN or review your just-played game
- Stockfish WASM analysis at Quick (10) / Standard (13) / Deep (16) depth, with progress bar and cancel
- Per-player **accuracy %** (Lichess win-probability formula) and average centipawn loss
- Per-move classifications: **Brilliant !!, Great !, Best ★, Excellent ✓, Good ✓, Inaccuracy ?!, Mistake ?, Blunder ??, Forced →, Book ▣**
  — shown as class-coloured move boxes with circular corner signs, a matching detail card and themed key-moment cards
- **Checkmate finale** — on a mating move (Play or Review) the mated king topples, rings and confetti fire around a
  spotlight, and a result banner offers Replay plus Review game / analysis
- **On-board move coin** — a vivid classification-coloured coin with the move's glyph rides the destination square's
  corner in Review, sliding with a spring, popping on landing, scaling with the board and following board flips
- **Opening recognition** — 135 main lines name the opening (e.g. “Ruy Lopez: Closed”) and mark book plies
- **Key moments** — the game's turning points (sacrifices, only-moves, blunders) as click-to-jump cards
- Eval graph (White win probability) — click or drag anywhere to jump; ← → / Home / End navigate, Space toggles
  autoplay, F flips the board
- Eval bar, board arrows for the best move and the played move, engine line in SAN, per-move accuracy & cp loss
- **Recent reviews** saved in the browser (PGN, depth, accuracy, opening) — re-open one in under a second
- Position results cached by `depth|fen` and persisted, so re-analysing a known game is near-instant
- PGN import lives in a Material dialog with inline validation; transient feedback uses a snackbar

**Design / UI**
- Material 3 design system seeded from chess green: tonal surfaces, pill controls, tonal state layers and ripples
- **Dark & light themes** with a topbar toggle, persisted in `localStorage` (`chesstatic-theme`) and applied before
  first paint
- Original rounded **custom SVG piece set** (no third-party artwork), green board palette, animated transports and
  accuracy rings
- Legal-move dots and capture rings pick a dark ink on light squares and a light ink on dark squares, so they stay
  visible in both themes regardless of the UI palette
- Responsive: two-column desktop layout, single column under 1120 px, mobile bottom navigation, icon-only engine chip
  and full-width cards under 760 px
- Type: Roboto Flex + Roboto Mono, icons via Material Symbols Rounded (Google Fonts, with system fallbacks)

How the extra labels are decided (all heuristics, documented in `classifyMove` in `src/chess/review.ts`):
- **Book**: the move follows one of the 135 curated opening lines (each validated as legal by the smoke test), unless
  the engine shows it is a real error.
- **Brilliant**: a sound sacrifice — the mover gives up ≥ 150 cp of material after the opponent's best reply (or mates
  immediately), loses ≤ 50 cp, and still has at least an even game.
- **Great**: the engine's best move, played within 30 cp, when its second choice (MultiPV 2) is at least 8 win% worse,
  the mover is not lost and not already coasting (win% after between 50 and 90).

## Architecture

```
Browser (static SPA — Cloudflare Workers static assets / Pages)
 ├─ chess.js                     rules, PGN/FEN, legal moves
 ├─ react-chessboard             board UI
 └─ Stockfish 17.1 Lite (WASM)   Web Worker, ~7 MB, lazy-loaded & cached
        │
   (Phase 2+) Worker API + D1 + Durable Objects for accounts, games, realtime multiplayer
```

- **Why it's free:** the only expensive part of a chess site is engine analysis. Here the engine runs in a Web Worker
  on the user's device. The "server" is just static files.
- **Engine:** [stockfish.js](https://github.com/nmrugg/stockfish.js) v17.1 `lite-single` build, vendored unmodified in
  `public/engine/` (GPLv3 — source is this repo + upstream). The single-threaded build needs no special COOP/COEP
  headers, so it works on any static host including mobile browsers.
- **Code map:**
  - `src/engine/` — UCI protocol parser, serialized `UciEngine` client (transport-agnostic), Web Worker singleton
  - `src/chess/review.ts` — pure review maths: score → White eval, win probability, accuracy, move classification
    (book/brilliant/great heuristics, sacrifice + MultiPV-2 detection), `findKeyMoments`, cached analyzer (keyed by
    `depth|fen`), `runReview` pipeline
  - `src/chess/openings.ts` — 135-line opening book: opening names, book-play cutoff, SAN normalisation
  - `src/chess/game.ts` — move records, PGN import/describe/export, SAN helpers, sample game
  - `src/lib/reviewHistory.ts`, `src/lib/analysisCache.ts` — localStorage persistence for recent reviews and position
    results (no account, survives reloads)
  - `src/hooks/useChessGame.ts` — game state machine + bot turn effect
  - `src/components/` — `BoardArea`, `EvalBar`, `EvalGraph`, `MoveList`, `PlayPanel`, `ReviewPanel`,
    `ClassificationBadge`, `CheckmateFinale` (spotlight, topple, rings, confetti, result banner), `SquareBadge`
    (on-board move coin), `pieces.tsx` (custom SVG symbols + `<PieceDefs>`/`MiniPiece`), `pieceSet.tsx` (piece
    renderer factory, optional toppled king), `Snackbar`
  - `src/lib/toast.ts` — tiny pub/sub for snackbar messages
  - `src/index.css` — Material 3 tokens (dark/light), layout, board palette, classification colours, responsive rules
  - `index.html` — fonts, meta/theme-color, pre-paint theme bootstrap script
  - `scripts/smoke.ts` — runs the real WASM engine through the same TS code in Node

## Local development

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # type-check + production build into dist/
npm run smoke      # Node smoke test: heuristics, opening book legality, engine boot, full sample-game review
npm run lint       # oxlint
```

Requirements: Node 20+ (built with Node 26, npm 12). The engine files live in `public/engine/` and are served as-is.

## Deploy for free (no credit card)

Target: **Cloudflare Pages** free plan — static hosting with unlimited requests/bandwidth, no sleeping, no card.

### Option A — direct upload with Wrangler

```bash
npx wrangler login          # opens a browser; create a free Cloudflare account if needed (no card)
npm run deploy              # builds, then uploads dist/ to project "chesstatic"
```

`npm run deploy` runs `wrangler pages deploy dist --project-name chesstatic --branch main`. The first run creates the
project; the URL will be `https://chesstatic.pages.dev` (or `https://<hash>.chesstatic.pages.dev`). `public/_headers`
sets long-lived caching for `/engine/*` and `/assets/*`. No `_redirects` file is needed: the app is a single page
(tab state, no path routing), and Cloudflare's Pages/Workers presets handle SPA fallback via
`not_found_handling: "single-page-application"`. Do **not** add `/* /index.html 200` — with the Workers static-assets
deploy flow it is rejected as an infinite redirect loop.

### Option B — Git integration (auto-deploy on push)

1. Push this repo to GitHub as `chesstatic`.
2. Cloudflare dashboard → **Workers & Pages → Create → Pages → Connect to Git** → pick the repo.
3. Framework preset **Vite**; build command `npm run build`; output directory `dist`.
4. Save. Every push to `main` deploys automatically.

Cloudflare's current dashboard flow may instead configure a Workers static-assets project that runs `npx wrangler deploy`
in its deploy step; that works with this repo too (the config is generated during the build, and the SPA fallback comes
from the generated `wrangler.json`).

No environment variables, secrets, servers or databases are needed for this phase.

### Any other free static host also works

Netlify, GitHub Pages, Vercel Hobby, Surge — the build output in `dist/` is fully static. GitHub Pages needs the Vite
`base` adjusted to `/chesstatic/` if you use a project site (`vite.config.ts`), so Cloudflare Pages (root domain) is the
zero-config choice.

## Roadmap

| Phase | Scope | Status |
|---|---|---|
| **P0** | Static SPA, play vs bot / 2P, Game Review with Stockfish WASM, Cloudflare deploy config | ✅ live |
| **P1** | Brilliant/great/book heuristics (MultiPV 2), 135-line opening book + opening names, key moments, review history + persisted position cache | ✅ live |
| **UI** | Material 3 redesign: chess-green tokens, dark/light themes, custom SVG pieces, mobile bottom nav, PGN dialog | ✅ live |
| **P2** | Accounts + profiles + saved games (Cloudflare Worker + D1 + Better Auth) | next |
| **P3** | Realtime multiplayer: Durable Object game rooms, authoritative clocks, matchmaking, Glicko-2, chat | planned |
| **P4** | Puzzles: Lichess CC0 puzzle DB, Puzzle Rush, puzzle rating | planned |
| **P5** | Lessons (MDX), insights/stats, friends & clubs, PWA polish | planned |
| **Later** | "Premium" entitlement flag for gated features (no payments needed) | planned |

## Free-tier notes (Cloudflare, Dec 2026)

| Resource | Free allowance | Needed from Phase 2 |
|---|---|---|
| Pages | unlimited static requests, 100 GB bandwidth/mo | static SPA |
| Workers | 100k requests/day | API |
| D1 | 5M reads + 100k writes/day, 5 GB | accounts, games |
| Durable Objects (SQLite) | 100k requests + 13k GB-s/day | realtime games (~300 games/day) |
| R2 | 10 GB storage | avatars, PGN archives |

All of the above require **no credit card**. Stockfish is not on that list because it runs on the user's device.

## Legal / licensing

- Chess.com's name, logo, artwork and exact UI are **not** used. This is an original implementation of standard chess
  features. Pick a name you own before publishing — "Chesstatic" is a placeholder brand.
- `public/engine/*` is Stockfish.js 17.1 (© Chess.com, LLC; GPLv3). Keep the files unmodified and keep the source
  available (this repo + upstream).
- Board pieces are an original SVG set designed for Chesstatic (`src/components/pieces.tsx`) — no third-party
  artwork. If you later add Lichess piece sets, credit them (CC BY-SA).
- Planned puzzle data comes from the Lichess puzzle database (CC0).
