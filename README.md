# Chesstatic

**Live: https://chesstatic.mohar7.workers.dev/** · source: https://github.com/mohar-xe/chesstatic

Play chess against a bot or a friend, then get an **unlimited, free game review** — accuracy scores, move
classifications, eval graph and best-move arrows. Everything the big sites charge for is computed **in the visitor's
browser** with Stockfish WASM or the neural Maia bots, so analysis costs $0 per user and the whole thing runs on free,
no-credit-card hosting.

> **Current: Phase 2 — Accounts, profiles, cloud-synced games + human-like Maia bots.** Email/password accounts via
> Better Auth on a Cloudflare Worker + D1. Signed-in users get a profile (display name + bio), synced Game Review
> history (existing local guest history is migrated on first sign-in) and saved Play games they can reload or delete.
> Play mode now offers a house **Chesstatic 800** bot and personal **friend bots** (128-d Maia4All adapters) alongside
> Stockfish. The UI is a Material 3 "chess green" design system, dark/light themes, a custom SVG piece set and a mobile
> bottom navigation bar. Realtime multiplayer, puzzles and lessons are planned next — see [Roadmap](#roadmap).

## Features

**Play**
- Drag or click-to-move with legal-move dots, capture rings, check highlight, last-move highlight
- Full rules via `chess.js` (castling, en passant, promotion picker incl. underpromotion, checkmate, stalemate,
  threefold, 50-move, insufficient material)
- Play vs **Stockfish 17.1 Lite** at 7 strength levels, **Chesstatic 800** (Maia4All house bot) or a **friend bot**
  fitted from that friend's Chess.com games, or two players on one board
- Maia bots run fully in-browser (ONNX Runtime Web + WASM, ~27 MB shared model split under the 25 MiB asset cap,
  cached with the Cache API); adapters are ~1 KB JSON embeddings; falls back to Stockfish if the model cannot load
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
- **Recent reviews** saved in the browser for guests, or synced to your account when signed in (PGN, depth,
  accuracy, opening) — re-open one in under a second; local guest history migrates automatically on first sign-in
- Position results cached by `depth|fen` and persisted, so re-analysing a known game is near-instant
- PGN import lives in a Material dialog with inline validation; transient feedback uses a snackbar

**Accounts + profiles + saved games**
- Email/password sign-up and sign-in (Better Auth sessions in HttpOnly cookies), profile dialog with display name,
  bio and combined stats, sign-out
- **Save games from Play** to your account — reload them on the board later or delete them; saved games sync across
  devices
- **Review history sync** — the signed-in list lives in D1; guests keep using `localStorage` with no account needed
- Account UI is an accessible Material dialog from the topbar avatar; CORS/session CSRF handled by Better Auth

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
Cloudflare Worker (single deployment; serves the SPA + API)
 ├─ /assets + /engine/*   static assets (built by Vite)
 ├─ /api/auth/*           Better Auth (email + password, sessions)
 ├─ /api/profile          profile + review/saved-game counts
 ├─ /api/reviews          cloud-synced Game Review history
 ├─ /api/games            saved Play games
 ├─ /api/track            cookieless page-view ping (first-party analytics)
 ├─ /api/stats            admin-only registrations + unique visitors JSON (STATS_TOKEN)
 └─ D1 (SQLite)           auth tables + saved_games + analytics aggregates
        │
   Browser (static SPA)
    ├─ chess.js                     rules, PGN/FEN, legal moves
    ├─ react-chessboard             board UI
    ├─ Stockfish 17.1 Lite (WASM)   Web Worker, ~7 MB, lazy-loaded & cached
    └─ Maia bots (ONNX Runtime Web) Web Worker, shared ~27 MB backbone split in 2 parts,
        │                           Cache API; per-bot 128-d embedding JSON (~1 KB)
        └─ /bots/*.json             Chesstatic 800 base + friend adapters
        │
   (Phase 3+) Durable Objects for realtime multiplayer rooms + clocks
```

- **Why it's free:** the only expensive part of a chess site is engine analysis. Here the engine runs in a Web Worker
  on the user's device. The backend is a single Worker + D1 free tier, with no server-side analysis.
- **Engine:** [stockfish.js](https://github.com/nmrugg/stockfish.js) v17.1 `lite-single` build, vendored unmodified in
  `public/engine/` (GPLv3 — source is this repo + upstream). The single-threaded build needs no special COOP/COEP
  headers, so it works on any static host including mobile browsers.
- **Code map:**
  - `worker/index.ts` — Hono Worker: Better Auth mount, profile, reviews, saved-games, analytics APIs
  - `worker/auth.ts` — Better Auth config (D1 adapter, email/password, `bio` additional field, local dev secret)
  - `worker/analytics.ts` — first-party analytics: HMAC visitor IDs (monthly random salt), daily aggregates, admin stats
  - `migrations/0001_initial.sql` — D1 schema for Better Auth tables + `saved_games`
  - `migrations/0002_analytics.sql` — D1 schema for analytics (`analytics_salts`, `visitor_days`, `view_days`)
  - `src/engine/` — UCI protocol parser, serialized `UciEngine` client (transport-agnostic), Web Worker singleton
  - `src/bots/registry.ts` — bot list + adapter JSON loader
  - `src/bots/maia/client.ts`, `worker.ts` — ONNX Runtime Web session (split download, Cache API, progress) and
    encode/decode/sample bridge; Stockfish fallback lives in `useChessGame.ts`
  - `public/models/`, `public/bots/`, `public/ort/` — Maia backbone parts + manifest, bot embeddings, ORT WASM runtime
  - `training/` — source scripts for the Maia dataset, adapter fit and ONNX export/quantization
  - `THIRD_PARTY_NOTICES.md`, `public/licenses/` — third-party notices and license texts
  - `src/chess/review.ts` — pure review maths: score → White eval, win probability, accuracy, move classification
    (book/brilliant/great heuristics, sacrifice + MultiPV-2 detection), `findKeyMoments`, cached analyzer (keyed by
    `depth|fen`), `runReview` pipeline
  - `src/chess/openings.ts` — 135-line opening book: opening names, book-play cutoff, SAN normalisation
  - `src/chess/game.ts` — move records, PGN import/describe/export, SAN helpers, sample game
  - `src/lib/reviewHistory.ts`, `src/lib/analysisCache.ts` — localStorage persistence for guest reviews and position
    results (no account, survives reloads)
  - `src/lib/authClient.ts`, `src/lib/cloud.ts` — Better Auth React client + typed API wrapper for `/api/*`
  - `src/hooks/useChessGame.ts` — game state machine + bot turn effect (incl. PGN load for saved games)
  - `src/components/` — `BoardArea`, `EvalBar`, `EvalGraph`, `MoveList`, `PlayPanel`, `ReviewPanel`,
    `AccountDialog`, `ClassificationBadge`, `CheckmateFinale` (spotlight, topple, rings, confetti, result banner),
    `SquareBadge` (on-board move coin), `pieces.tsx` (custom SVG symbols + `<PieceDefs>`/`MiniPiece`),
    `pieceSet.tsx` (piece renderer factory, optional toppled king), `Snackbar`
  - `src/lib/toast.ts` — tiny pub/sub for snackbar messages
  - `src/index.css` — Material 3 tokens (dark/light), layout, board palette, classification colours, responsive rules
  - `index.html` — fonts, meta/theme-color, pre-paint theme bootstrap script
  - `scripts/smoke.ts` — runs the real WASM engine through the same TS code in Node

## Local development

```bash
npm install
npm run db:migrate:local   # create the local D1 tables (.wrangler/state)
npm run dev:worker         # API + static assets on http://localhost:8787
npm run dev                # Vite SPA on http://localhost:5173 (proxies /api → 8787)
npm run build              # type-check app + worker + production build into dist/
npm run smoke              # Node smoke test: heuristics, opening book legality, engine boot, full sample-game review
npm run lint               # oxlint
```

Requirements: Node 20+ (built with Node 26, npm 12). The engine files live in `public/engine/` and are served as-is.
Start both `dev:worker` and `dev` while developing so the SPA can call `/api/auth/*`, `/api/reviews`, `/api/games`.
Locally, Better Auth uses a built-in development secret when the request origin is `localhost`/`127.0.0.1`.

## Deploy to Cloudflare (free plan, no credit card)

The app is a single Cloudflare Worker with static assets + a D1 database.

```bash
npx wrangler login
npx wrangler d1 create chesstatic-db
# copy the printed database_id into wrangler.jsonc (replaces the all-zero placeholder)
npm run db:migrate:remote
npx wrangler secret put BETTER_AUTH_SECRET   # e.g. output of: openssl rand -base64 32
npx wrangler secret put STATS_TOKEN          # protects GET /api/stats (e.g. openssl rand -hex 24)
npm run deploy                               # builds dist/ and runs wrangler deploy
```

### Registrations & unique visitors

- Every production page load sends one `POST /api/track` ping. The Worker stores no cookies and no raw IPs: a visitor
  is an HMAC of IP + User-Agent using a random salt that rotates monthly (`analytics_salts`), deduplicated per UTC day
  (`visitor_days`); page views are aggregated per day (`view_days`). Bots, prefetches, cross-site pings, Do Not Track
  and Global Privacy Control are skipped. Unique visitors are exact within a month and approximate across months.
- Registrations come straight from Better Auth's `"user"` table.
- View both from the admin endpoint (no UI ships the token):

```bash
curl -s "https://chesstatic.mohar7.workers.dev/api/stats" -H "Authorization: Bearer $STATS_TOKEN" | jq
# or: curl -s "https://chesstatic.mohar7.workers.dev/api/stats?key=$STATS_TOKEN"
```

  The JSON includes `registrations` (total, today, 7/30-day, daily, recent names) and `visitors` (all-time, today,
  7/30-day, and a combined daily series with page views, unique visitors and registrations).
- Without `STATS_TOKEN`, `/api/stats` returns 503; data still accumulates in D1.

- `wrangler.jsonc` sets `assets.directory = "./dist"`, SPA fallback, and `run_worker_first: ["/api/*"]` so API routes
  hit the Worker while static files are served directly.
- `BETTER_AUTH_URL` is optional — it is derived from the incoming request origin; set it as a Worker var/secret only
  if you use a fixed custom domain.
- `public/_headers` sets long-lived caching for `/engine/*` and `/assets/*`. Do **not** add a `/* /index.html 200`
  redirect rule; Workers static assets handles SPA fallback via `not_found_handling`.
- Cloudflare's Git integration works too: use `npm run build` as the build command and `wrangler deploy` as the
  deploy command, with the D1 binding configured in the project settings.

Static-only hosting (Pages/Netlify/Vercel) still works for the guest experience, but accounts and cloud saves need
the Worker API. Netlify/GitHub Pages would need the Vite `base` adjusted if hosted under a sub-path.

## Roadmap

| Phase | Scope | Status |
|---|---|---|
| **P0** | Static SPA, play vs bot / 2P, Game Review with Stockfish WASM, Cloudflare deploy config | ✅ live |
| **P1** | Brilliant/great/book heuristics (MultiPV 2), 135-line opening book + opening names, key moments, review history + persisted position cache | ✅ live |
| **UI** | Material 3 redesign: chess-green tokens, dark/light themes, custom SVG pieces, mobile bottom nav, PGN dialog | ✅ live |
| **P2** | Accounts + profiles + saved games (Cloudflare Worker + D1 + Better Auth) | ✅ built — deploy to go live |
| **P3** | Realtime multiplayer: Durable Object game rooms, authoritative clocks, matchmaking, Glicko-2, chat | next |
| **P4** | Puzzles: Lichess CC0 puzzle DB, Puzzle Rush, puzzle rating | planned |
| **P5** | Lessons (MDX), insights/stats, friends & clubs, PWA polish | planned |
| **Later** | "Premium" entitlement flag for gated features (no payments needed) | planned |

## Free-tier notes (Cloudflare, Dec 2026)

| Resource | Free allowance | Needed from Phase 2 |
|---|---|---|
| Pages | unlimited static requests, 100 GB bandwidth/mo | static SPA |
| Workers | 100k requests/day | API |
| D1 | 5M reads + 100k writes/day, 5 GB | accounts, games, analytics |
| Durable Objects (SQLite) | 100k requests + 13k GB-s/day | realtime games (~300 games/day) |
| R2 | 10 GB storage | avatars, PGN archives |

All of the above require **no credit card**. Stockfish is not on that list because it runs on the user's device.

## Legal / licensing

- Chess.com's name, logo, artwork and exact UI are **not** used. This is an original implementation of standard chess
  features. Pick a name you own before publishing — "Chesstatic" is a placeholder brand.
- `public/engine/*` is Stockfish.js 17.1 (© Chess.com, LLC; GPLv3). Keep the files unmodified and keep the source
  available (this repo + upstream).
- `public/models/*` is the Maia4All-Enriched backbone (CSSLab, GPL-3.0), converted to ONNX, stored in fp16 and
  dynamically quantized to int8. Corresponding source: upstream
  [CSSLab/maia4all](https://github.com/CSSLab/maia4all) + `training/` in this repo (export/quantization and adapter
  fitting scripts). Maia-2 conditioning/encoding is MIT; `@indiefoundry/maia2-onnx` and ONNX Runtime Web are MIT.
  Full notices and license texts are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and served at
  `/THIRD_PARTY_NOTICES.txt` with `/licenses/*`.
- Board pieces are an original SVG set designed for Chesstatic (`src/components/pieces.tsx`) — no third-party
  artwork. If you later add Lichess piece sets, credit them (CC BY-SA).
- Planned puzzle data comes from the Lichess puzzle database (CC0).
