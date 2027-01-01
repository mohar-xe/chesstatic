# Chesstatic

**Play chess. Get a full game review. Free, unlimited, and private.**

[![Live](https://img.shields.io/badge/live-chesstatic.mohar7.workers.dev-brightgreen)](https://chesstatic.mohar7.workers.dev/)
[![Stack](https://img.shields.io/badge/stack-React%2019%20·%20Vite%20·%20Cloudflare%20Workers-blue)](#architecture)
[![Engines](https://img.shields.io/badge/engines-browser--only-orange)](#why-its-free)

Chesstatic is a chess web app. Play Stockfish, human-like Maia bots, a friend on the same device, or an online opponent. Then review any
game with accuracy scores, move classifications, an evaluation graph, best-move arrows, and branching variation
exploration. Every engine runs in the visitor's browser, so game review costs $0 per user.

## Demo

<video src="https://github.com/mohar-xe/chesstatic/raw/main/docs/chesstatic-demo.mp4" controls muted playsinline width="100%"></video>

[Watch the demo video](docs/chesstatic-demo.mp4)

---

## Contents

- [Features](#features)
- [Tech stack](#tech-stack)
- [Architecture](#architecture)
- [Code map](#code-map)
- [Getting started](#getting-started)
- [Scripts](#scripts)
- [Bot training](#bot-training)
- [Deployment](#deployment)
- [Roadmap](#roadmap)
- [Third-party notices and licenses](#third-party-notices-and-licenses)

## Features

### Play

- **Home lobby** with a split layout: the left side replays the analysed **Morphy Opera Game (Paris, 1858)** with
  live classification coins; the right side has the play modes.
- **Three play modes**
  - **Play vs Bots**: pick a bot from card-style options, then choose game mode, colour, and strength.
  - **Two players**: pass-and-play on the same device.
  - **Multiplayer**: realtime online games on Cloudflare Durable Objects.
  - **Quick match** queues you by time control (3+0, 5+0, 10+0, 15+10) and pairs you with the next player.
  - **Private rooms** give a 6-character code and invite link (`?room=CODE`) that survives refresh.
  - **Server-authoritative clocks and rules**: the Durable Object validates every move with `chess.js`, applies
    increments, stores the game, and wakes on an alarm to flag a player whose time runs out.
  - **Durable and reconnecting**: room state survives Worker restarts and deploys. Clients reconnect and re-sync
    automatically; the same seat is restored from the account or a guest id.
  - **Rated or casual**: signed-in players can play Glicko-2 rated games. A guest in the room makes it casual.
  - Draw offers, resign, rematch with colour swap, in-game chat, and online rating shown in your profile.
- **Bots**
  - **Stockfish 17.1 Lite**: seven strength levels from Beginner to full strength.
  - **Chesstatic 800**: shared house bot, Maia4All backbone conditioned on the `<1100` embedding.
  - **Rohit** (`GM`, hidden rating): friend bot fitted from a personal Chess.com game adapter, with a custom avatar.
  - Maia bots run fully in the browser with ONNX Runtime Web (int8/fp16 backbone, ~27 MB, split in two parts and
    cached with the Cache API). Adapters are ~1 KB JSON embeddings. If the model cannot load, the game falls back to
    Stockfish.
  - When the Worker BFF is configured (`STB_*` secrets), bot turns are requested server-first through
    `POST /api/bots/move`; the browser engines remain the explicit on-device fallback.
- **Game modes**
  - **Professional**: no takebacks; Undo is disabled.
  - **Friendly**: takebacks allowed; Undo takes back your move and the bot's reply. Local two-player games are
    Friendly.
- **Blindfold toggle**: a switch inside Play vs Bots, Two players, and Multiplayer setup. It hides the board,
  turns off the evaluation bar and Flip, and lets players enter moves by typing chess notation (SAN like `Nf3` or
  `O-O`, or UCI like `e2e4`). Closest legal moves appear as you type; Enter plays the highlighted match. Move
  matching lives in `src/chess/blind.ts`. The same resolver backs push-to-talk voice moves.
- **Rules and controls**: full `chess.js` rules, drag or click-to-move, legal-move dots, capture rings, check and
  last-move highlights, promotion picker with underpromotion, checkmate/stalemate/threefold/50-move/insufficient
  material detection, flip board, copy PGN, resign, and save a game to your account.
- **Safe exit**: the Chesstatic logo or the in-game back arrow asks **“Leave this game?”** during a live game. Leaving
  resigns the game and stops the bot engine (including an active Stockfish search).
- **Checkmate finale**: on a mating move the mated king topples while rings and confetti play around a spotlight,
  with Replay and Review actions.

### Voice moves

`src/voice/` provides the shared push-to-talk foundation (issue #4). Hold the **Dictate move** button (or Space/Enter
while focused), release to transcribe, then explicitly confirm the highlighted legal move; a recognized move is
**never auto-applied**. Escape, a slide-away, or a position change cancels and discards the clip.

```tsx
import { VoiceMoveButton } from './voice/VoiceMoveButton';

<VoiceMoveButton
  fen={game.fen}
  turn={game.turn}
  ply={game.snapshot.moves.length}
  active={
    game.snapshot.status === 'playing' &&
    (!game.config.botEnabled || game.snapshot.turn === game.config.playerColor)
  }
  surface="play"
  inactiveHint="Waiting for your turn"
  onConfirmMove={(move) => game.tryMove(move.from, move.to, move.promotion)}
/>
```

The session captures the `{ fen, turn, ply, gameId, surface }` snapshot at press, sends a 16 kHz mono 16-bit PCM WAV
to `/api/voice/transcribe`, resolves the transcript through `closestMoves`, and revalidates the position before it
applies the confirmed move. Errors and overload responses stay in-memory for retry; no audio or transcript is logged
or persisted.

The server is always tried first by default. If STB inference is overloaded, rate-limited, times out, or reports
high queue/latency (`src/inference/policy.ts`), a shared consent prompt (`src/inference/FallbackPrompt.tsx`) asks
before using on-device processing; nothing switches silently. The choice (server-first or on-device) is remembered in
`localStorage` and can be changed or reset in Settings. Prompt cooldowns prevent per-move spam. When the server is
unset/disabled in local dev, the on-device path may continue automatically but is labelled “On-device”.

On-device voice is lazy and uses the ChessASR asset contract from `mohar-xe/chess_speech#3` (`/models/chess-asr-v1.json`
manifest + module/parts under `public/models/`, immutable-cached). Until those assets are published in a build, choosing
on-device voice fails cleanly with retry/type-move guidance; the loader and worker boundary are covered by mocked tests
in `src/inference/onDeviceVoice.ts`.

#### Voice across game surfaces (issue #5)

The shared PTT control is wired into every game surface through `src/voice/surfaces.ts`, which owns the per-front
active/hint gates and move adapters:

- **Play vs bots**: enabled only on the human player's turn in a live game. While the bot thinks or a server fallback
  is paused, the button is disabled with a hint (`Bot is thinking…`, `Bot turn paused — choose how to continue.`,
  `Game over.`). A confirmed move calls `game.tryMove(from, to, promotion)` exactly like board/typed input.
- **Local two-player**: enabled for whichever side is to move. The confirmation dialog names the side and move
  (`White: Qb4`, `Black: Nf6`) so the right player confirms before `game.tryMove` runs.
- **Online multiplayer**: enabled only when the game is playing, it is the player's turn, and the WebSocket is online.
  Disabled hints cover `Opponent to move`, `Waiting for opponent`, reconnecting and finished states. Confirmation
  calls `mp.move` only after the fresh room/FEN/turn/ply snapshot still matches; server clocks are never paused or
  modified locally, and stale results after an opponent move, disconnect or game end are discarded and announced.
  Private rooms, quick match and guests use the same path.
- **Blindfold (all modes)**: the PTT control sits in the same blindfold panel as the typed `BlindMoveInput`.
  Confirmation shows notation/side only and never reveals the board; fallback “Type move instead” focuses the typed
  input. The board-visible path hides the board highlight (`boardVisible={false}`).
- **Board-visible modes**: a compact **Dictate move** control sits under the status bar; while confirming, the
  selected candidate is highlighted with a board arrow. Fallback/error “Type move instead” opens the shared
  `TypedMoveSheet` (reusing the blindfold resolver) in a dialog, and nothing is ever played until the player confirms
  or explicitly chooses a typed move.

### Server-first bots

`useChessGame` requests every bot turn from STB first by default (`src/inference/bots.ts`, `src/inference/botTurn.ts`):
Stockfish sends `{ fen, engine: 'stockfish', skill, movetimeMs }`, and Maia sends
`{ fen, engine: 'maia', botId, seed }`. Requests share the 1.5 s bot timeout and the fallback policy in
`src/inference/policy.ts` (429/503/504/network, queue ≥ 750 ms, latency ≥ 1.5 s, or gateway load hints). Server output
is re-validated with `chess.js` against the snapshot FEN and generation before it is applied, so stale replies after
undo/rematch/newGame are discarded and illegal output can never mutate the board.

On overload/timeout/slowness the shared `FallbackPrompt` appears instead of silently swapping engines: **Use on-device
engine** (existing browser Stockfish/Maia path, with the Maia download size disclosed), **Retry server**, or dismiss to
an inline paused state with the same actions. The remembered choice is stored alongside the voice preference in
Settings. A subtle **Server** / **On-device** source chip appears in the game status bar. When the Worker returns
`503 server_unavailable` (local dev / STB unset), the existing on-device path continues with a one-time notice. No
prompt is shown and the game never waits forever.

### Game Review

- Paste any PGN or review a game you just played.
- Stockfish WASM analysis at **Quick (10)**, **Standard (13)**, or **Deep (16)**, with progress and cancel.
- Per-player **accuracy %** (Lichess win-probability formula) and average centipawn loss.
- Move classifications with colour-coded badges and glyphs:
  **Brilliant !!, Great !, Best ★, Excellent ✓, Good ✓, Inaccuracy ?!, Mistake ?, Blunder ??, Forced →, Book ▣**.
- **Variation exploration**: move pieces on the board to explore any line. After the review finishes, Stockfish
  evaluates the variation live at the same depth, updating the **eval bar**, **best-move arrow**, and **engine line**.
  Use **Undo** to step back or **Back to game** to return to the main line. Variations never change the reviewed game.
- **On-board move coin** that follows the selected move, with Material slide and landing pop.
- **Opening recognition**: 135 main lines name the opening and mark book plies.
- **Key moments**: sacrifices, only-moves, and blunders as click-to-jump cards.
- **Eval graph** (White win probability) with click/drag seek, keyboard navigation (`←` `→` Home End, Space
  autoplay, F flip), eval bar, best/played move arrows, engine line in SAN, and per-move accuracy and cp loss.
- **History**: guest reviews are saved in `localStorage`; signed-in reviews sync to your account. Local guest history
  is migrated on first sign-in. Position results are cached by `depth|fen` so re-analysing a known game is near-instant.

### Accounts, profiles, and cloud saves

- Email/password sign-up and sign-in with **Better Auth** on a Cloudflare Worker and D1. Sessions use HttpOnly
  cookies.
- Profile dialog with display name, bio, and review/saved-game counts.
- **Save games from Play** to your account and reload or delete them later. Saved games sync across devices.
- Optional. Guests can use Play and Game Review without an account.

### Design

- **Material 3** design system with tonal surfaces, pill controls, state layers, ripples, and snackbars.
- **Settings dialog** with five accent themes: **Icy blue** (default), **Olive green**, **Rose**, **Amber**, and
  **Violet**. The choice is saved in `localStorage` and applied before first paint.
- **Dark and light themes** from the top bar, also saved and applied before first paint.
- Original custom SVG piece set (no third-party artwork) and board colours that follow the selected accent.
- Responsive layout: two-column desktop, single column below 1120 px, mobile bottom navigation, and full-width cards
  under 760 px.
- Typography: Roboto Flex and Roboto Mono, with Material Symbols Rounded icons and system fallbacks.

## Tech stack

| Layer | Tools |
|---|---|
| Frontend | React 19, TypeScript, Vite 8, `react-chessboard`, `chess.js` |
| Engines | Stockfish.js 17.1 Lite (WASM), Maia4All via ONNX Runtime Web, `@indiefoundry/maia2-onnx` |
| Backend | Cloudflare Workers, Hono 5 |
| Auth and data | Better Auth, Cloudflare D1 (SQLite) |
| Tooling | oxlint, `tsx`, Wrangler 4, Python training scripts (PyTorch, `maia4all`, `python-chess`, PyArrow) |

## Architecture

```text
Cloudflare Worker (single deployment; serves the SPA + API)
 ├─ /assets, /engine/*, /models/*, /bots/*, /ort/*, /demo/*   static assets
 ├─ /api/auth/*         Better Auth (email + password, sessions)
 ├─ /api/profile        profile + review/saved-game counts
 ├─ /api/reviews        cloud-synced Game Review history
 ├─ /api/games          saved Play games
 ├─ /api/multiplayer/*  rooms, quick-match queue WebSockets, rating endpoint
 ├─ /api/voice/transcribe  STB inference BFF: validated WAV -> ChessASR transcript
 ├─ /api/bots/move      STB inference BFF: validated FEN/engine -> Maia/Stockfish move
 ├─ /api/track          cookieless page-view ping (first-party analytics)
 ├─ /api/stats          admin-only registrations + unique visitors JSON (STATS_TOKEN)
 ├─ Durable Objects     GameRoom (board, clocks, chat, alarm) + Matchmaker (queue)
 │                      + InferenceLimiter (per-IP + global STB token buckets)
 └─ D1 (SQLite)         auth tables + saved_games + player_ratings + online_games + analytics
        │
   Browser (static SPA)
    ├─ chess.js                     rules, PGN/FEN, legal moves
    ├─ react-chessboard             board UI
    ├─ Stockfish 17.1 Lite (WASM)   Web Worker, ~7 MB, lazy-loaded and cached
    └─ Maia bots (ONNX Runtime Web) Web Worker, shared ~27 MB backbone in 2 parts,
        │                           Cache API; per-bot 128-d embedding JSON (~1 KB)
        └─ /bots/*.json             Chesstatic 800 base + friend adapters
        │
   (Realtime) Durable Objects for multiplayer rooms, clocks, and matchmaking
```

### Why it's free

The expensive part of a chess site is engine analysis. Here the engine runs in a Web Worker on the user's device.
The backend is one Worker and a D1 free-tier database, with no server-side analysis.

### Engine and model notes

- **Stockfish**: [stockfish.js](https://github.com/nmrugg/stockfish.js) v17.1 `lite-single`, vendored unmodified in
  `public/engine/` (GPLv3). The single-threaded build needs no COOP/COEP headers, so it works on static hosts and
  mobile browsers.
- **Maia4All**: the backbone is converted to ONNX, stored in fp16, and dynamically quantized to int8 under
  `public/models/`. The shared model loads once and accepts a per-bot 128-float embedding at inference time.
- **Demo board analysis**: the Morphy Opera Game review used by the lobby board is precomputed by
  `npm run demo:analysis` and stored in `public/demo/opera-analysis.json`, so the lobby never starts the engine.

## Code map

| Path | Purpose |
|---|---|
| `worker/index.ts` | Hono Worker: Better Auth mount, profile, reviews, saved games, analytics APIs |
| `worker/auth.ts` | Better Auth config (D1 adapter, email/password, `bio` field, local dev secret) |
| `worker/analytics.ts` | Cookieless analytics: HMAC visitor IDs (monthly salt), daily aggregates, admin stats |
| `worker/multiplayer.ts` | Hono routes: room create/info, WebSocket upgrade (origin check, session), queue, rating |
| `worker/room.ts` | `GameRoom` Durable Object: authoritative rules, clocks + alarm, chat, draw/rematch, finish + ratings |
| `worker/lobby.ts` | `Matchmaker` Durable Object: quick-match queue with WebSocket hibernation |
| `worker/inference.ts` | STB inference BFF: origin/auth boundary, WAV/FEN validation, timeouts, error mapping, rate-limit wiring |
| `worker/limiter.ts`, `worker/rateLimit.ts` | `InferenceLimiter` Durable Object and pure per-client/global token buckets |
| `worker/glicko2.ts`, `worker/ratings.ts` | Glicko-2 maths and D1 rating ledger |
| `migrations/0001_initial.sql` | D1 schema for Better Auth tables and `saved_games` |
| `migrations/0002_analytics.sql` | D1 schema for analytics tables |
| `migrations/0003_multiplayer.sql` | D1 schema for `player_ratings` and `online_games` |
| `src/App.tsx` | App shell: tabs, theme accent and dark/light state, settings and account dialogs, brand home action |
| `src/hooks/useChessGame.ts` | Game state machine, server-first bot turn effect with consent fallback, undo/takeback rules, engine cancellation |
| `src/hooks/useMultiplayer.ts` | Reconnecting room/queue WebSocket client |
| `src/components/MultiplayerPanel.tsx` | Multiplayer lobby, quick match, private rooms, online board, clocks, draw/chat |
| `src/lib/multiplayer.ts` | Shared multiplayer types, guest identity, clock and room-code helpers |
| `src/engine/` | UCI parser, serialized `UciEngine` client with abort support, Web Worker singleton |
| `src/bots/registry.ts` | Bot list, rating labels, avatar and adapter JSON loading |
| `src/bots/maia/` | ONNX Runtime Web session (split download, Cache API, progress) and encode/decode/sample worker |
| `src/voice/` | Push-to-talk foundation: `session.ts` state machine, `useVoiceMove.ts`/`VoiceMoveButton.tsx` UI, `surfaces.ts` per-surface gates/move adapters, `recorder.ts` Web Audio capture, `wav.ts` 16 kHz mono PCM encoding, `transcribe.ts` BFF client |
| `src/components/TypedMoveSheet.tsx` | Shared typed-move dialog for board-visible modes, reusing the blindfold resolver with focus trap/restore |
| `src/inference/policy.ts` | Shared fallback policy: overload/latency/queue classification, prompt copy, cooldown gate |
| `src/inference/preferences.ts` | Persisted server-first/on-device preferences with a React binding |
| `src/inference/FallbackPrompt.tsx` | Accessible consent dialog shared by voice and bots, plus source chip |
| `src/inference/onDeviceVoice.ts` | Lazy, versioned ChessASR loader boundary with checksum/manifest validation and graceful failure |
| `src/inference/bots.ts` | Bot move BFF client: request building, timeout/abort, safe error codes and response validation |
| `src/inference/botTurn.ts` | Pure bot-turn fallback evaluation, stale/illegal UCI guards and turn-mode selection |
| `src/chess/review.ts` | Pure review maths: win probability, accuracy, classification heuristics, key moments, cached analyzer, `runReview` |
| `src/chess/openings.ts` | 135-line opening book: names, book cutoff, SAN normalisation |
| `src/chess/game.ts` | Move records, PGN import/describe/export, SAN helpers, sample Opera Game PGN |
| `src/components/PlayPanel.tsx` | Play lobby, bot picker, setup, game view, leave confirmation |
| `src/components/DemoBoard.tsx` | Auto-playing lobby board with pre-analysed move badges |
| `src/components/ReviewPanel.tsx` | Game Review UI: analysis progress, moves, eval graph, variations, live variation eval |
| `src/components/SettingsDialog.tsx` | Accent theme picker |
| `src/components/BoardArea.tsx`, `SquareBadge.tsx`, `CheckmateFinale.tsx` | Board interactions, move coin, mate animation |
| `src/components/` (other) | `EvalBar`, `EvalGraph`, `MoveList`, `AccountDialog`, `ClassificationBadge`, `ClassificationGlyph`, `pieces.tsx`, `pieceSet.tsx`, `Snackbar`, `classification.ts` |
| `src/lib/appearance.ts` | Accent presets and storage key |
| `src/lib/authClient.ts`, `cloud.ts` | Better Auth React client and typed `/api/*` wrapper |
| `src/lib/analysisCache.ts`, `reviewHistory.ts`, `toast.ts` | Local review cache, guest history, snackbar pub/sub |
| `src/index.css` | Material 3 tokens, accent palettes, layout, board and classification colours, responsive rules |
| `public/engine/`, `public/models/`, `public/bots/`, `public/ort/`, `public/demo/` | WASM engines, ONNX model, bot adapters, ORT runtime, demo analysis |
| `scripts/smoke.ts` | Node smoke test: heuristics, opening legality, real engine boot, full sample review |
| `scripts/bff-test.ts` | Worker BFF tests with a mocked STB gateway and rate limiter (`npm run test:bff`) |
| `scripts/voice-ptt-test.tsx` | Voice PTT tests: WAV helpers, transcript resolution, session stale guards, confirmation markup |
| `scripts/voice-surfaces-test.tsx` | Per-surface gates (bots/local/multiplayer/blindfold), multiplayer confirm-before-send and stale guards, typed sheet markup |
| `scripts/inference-policy-test.tsx` | Fallback policy/preferences/prompt tests plus mocked on-device voice and session consent flows |
| `scripts/inference-bots-test.tsx` | Bot request/timeout/abort/validation tests, stale/illegal guards and mocked fallback branching |
| `scripts/build-demo-analysis.ts` | Precomputes the lobby demo board analysis JSON |
| `scripts/sync-ort.mjs` | Copies ONNX Runtime Web assets into `public/ort/` |
| `training/` | Python source for dataset preparation, adapter fitting, and ONNX export/quantization |
| `docs/` | Demo video and technical plans |

## Getting started

**Requirements**: Node 20+ (developed on Node 26, npm 12). Stockfish files are already in `public/engine/`.

```bash
npm install
npm run db:migrate:local   # create local D1 tables in .wrangler/state
npm run dev:worker         # API + static assets on http://localhost:8787
npm run dev                # Vite SPA on http://localhost:5173 (proxies /api to 8787)
```

Start both `dev:worker` and `dev` while developing so the SPA can call `/api/auth/*`, `/api/reviews`, and
`/api/games`. Locally, Better Auth uses a built-in development secret for `localhost`/`127.0.0.1`.

Static-only hosting (Cloudflare Pages, Netlify, Vercel) still works for the guest experience, but accounts and cloud
saves need the Worker API. If you host under a sub-path, set Vite `base` accordingly.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Vite dev server for the SPA |
| `npm run dev:worker` | Wrangler dev worker on port 8787 |
| `npm run build` | Type-check app and worker, then build `dist/` |
| `npm run preview` | Preview the production build |
| `npm run lint` | Run oxlint |
| `npm run smoke` | Node smoke test with the real WASM engine and full sample review |
| `npm run test:bff` | STB Worker BFF tests with a mocked gateway/limiter |
| `npm run test:voice-ptt` | Voice PTT, WAV, resolver, stale-guard and confirmation tests |
| `npm run test:voice-surfaces` | Voice surface gating, multiplayer confirm/stale guards and typed-sheet tests |
| `npm run test:inference-policy` | Fallback policy, preferences, prompt and on-device voice boundary tests |
| `npm run test:inference-bots` | Server-first bot request, fallback branching, stale/illegal guard tests |
| `npm run demo:analysis` | Regenerate `public/demo/opera-analysis.json` |
| `npm run sync:ort` | Refresh `public/ort/` from `node_modules/onnxruntime-web` |
| `npm run db:migrate:local` | Apply D1 migrations to the local database |
| `npm run db:migrate:remote` | Apply D1 migrations to the remote database |
| `npm run deploy` | Build and deploy the Worker with Wrangler |

## Bot training

`training/` documents how the shipped Maia artifacts were produced. It uses the upstream
[CSSLab/maia4all](https://github.com/CSSLab/maia4all) package at commit `c20dd04125068394ca03f44b4132ddbe7837a5e3`
(GPL-3.0) and its `enrichment.pt`, `pmn.pt`, and `maia2.pt` checkpoints.

| Script | Purpose |
|---|---|
| `training/fetch_chesscom.py` | Download a player's public Chess.com archives, profile, and stats |
| `training/pgn_to_dataset.py` | Filter games, build mirrored per-player parquet splits with a chronological holdout |
| `training/adapt_player.py` | PMN prototype initialization, 128-d embedding fit with early stopping, adapter JSON export |
| `training/export_onnx.py` | Export the Maia4All backbone to ONNX (fp16 storage, int8 quantization, parity check, split model) |

Typical pipeline (from a scratch data directory outside the repo):

```bash
python training/fetch_chesscom.py <player> --out data/<player>/raw
python training/pgn_to_dataset.py <player> --raw-dir data/<player>/raw --out data/<player>/dataset
python training/adapt_player.py --player <player> \
  --dataset data/<player>/dataset --cache data/<player>/cache \
  --history-cache data/<player>/history_cache \
  --base-checkpoint checkpoints/maia2.pt \
  --enrichment-checkpoint checkpoints/enrichment.pt \
  --pmn-checkpoint checkpoints/pmn.pt \
  --prototype-init-dir data/<player>/proto_init \
  --out data/<player>/out --updates 200 --lr 0.003 --anchor 0.01 --eval-every 20
python training/export_onnx.py ...
```

Copy the exported embedding into `public/bots/<player>.json`, add an entry in `src/bots/registry.ts`, and add the
avatar under `public/bots/`. See `training/README.md` for details.

## Deployment

The app is one Cloudflare Worker with static assets and a D1 database.

```bash
npx wrangler login
npx wrangler d1 create chesstatic-db
# copy the database_id into wrangler.jsonc
npm run db:migrate:remote
npx wrangler secret put BETTER_AUTH_SECRET   # e.g. openssl rand -base64 32
npx wrangler secret put STATS_TOKEN          # protects GET /api/stats
# Optional STB server inference (leave unset to keep everything on-device):
# npx wrangler secret put STB_GATEWAY_KEY
# npx wrangler secret put STB_ACCESS_CLIENT_ID
# npx wrangler secret put STB_ACCESS_CLIENT_SECRET
npm run deploy                               # builds dist/ and runs wrangler deploy
```

- `wrangler.jsonc` sets `assets.directory = "./dist"`, SPA fallback, `run_worker_first = ["/api/*"]`, and the
  `GAME_ROOM` / `MATCHMAKER` / `INFERENCE_LIMITER` Durable Object bindings. Wrangler applies the Durable Object
  migrations on deploy; run `npm run db:migrate:remote` to add the `0003_multiplayer.sql` rating tables.
- Online games need WebSockets, which work on the Worker's own domain. A pure static host (Cloudflare Pages, Netlify,
  Vercel) can still run Play vs Bots, Two players, and Game Review, but not Multiplayer.
- `BETTER_AUTH_URL` is optional. It is derived from the request origin; set it only for a fixed custom domain.
- `public/_headers` sets long-lived caching for `/engine/*` and `/assets/*`. Do not add a `/* /index.html 200`
  redirect rule; Workers static assets handles SPA fallback.
- Cloudflare's Git integration works too: use `npm run build` as the build command and `wrangler deploy` as the
  deploy command, with the D1 binding configured in the project.

### STB server inference BFF (optional)

The SPA can send bot moves and voice clips to the home STB box through a same-origin Worker proxy. The Worker holds
the gateway credentials, validates inputs, enforces abuse limits, and maps failures into a small client contract so the
browser can fall back to on-device engines/ASR with an explicit user prompt. When `STB_GATEWAY_URL` or
`STB_GATEWAY_KEY` is unset (the default for local development and static hosting), both routes return
`503 {"error":{"code":"server_unavailable",...}}` and existing on-device paths keep working.

| Route | Request | Success |
|---|---|---|
| `POST /api/voice/transcribe` | raw `audio/wav` (16 kHz mono 16-bit PCM, <= 2 MiB) | `200 {"text", "meta": {"requestId","model","latencyMs","queueWaitMs","load"}}` |
| `POST /api/bots/move` | JSON <= 1 KiB: `{ fen, engine: "maia" \| "stockfish", botId?, skill?, movetimeMs?, seed? }` | `200 {"move":{"uci","san"?,"p"?,"winProb"?,"bot"?}, "meta":{"engine","latencyMs","queueWaitMs","load","requestId"}}` |

- Accepted clients are same-origin browsers, configured `ALLOWED_ORIGINS`, and local Vite/Wrangler dev origins;
  other `Origin` headers get 403. No client-supplied headers/body fields are forwarded upstream except the
  validated contract above.
- Per-client limits use `CF-Connecting-IP` (never `X-Forwarded-For`) and are applied with global STB token buckets
  in the `InferenceLimiter` Durable Object. Defaults: voice 6/min burst 2 per IP, 20/min burst 4 global; bots
  60/min burst 10 per IP, 120/min burst 20 global. All are overridable through Wrangler vars listed below.
- Errors use `{"error":{"code","message","retryAfterMs"},"meta":{"requestId",...}}` with `Cache-Control: no-store`.
  Gateway 429 -> 429 `rate_limited`, gateway `overloaded` -> 503 `overloaded`, timeout -> 504 `timeout`, network/5xx
  -> 503 `unavailable`; inference POSTs are never retried. Responses carry `Retry-After` where retryable.
- Logs contain only method, route, status, latency, queue/load, and request id; audio, transcripts, FEN, secrets, and
  auth headers are never logged.

| Wrangler var / secret | Default | Purpose |
|---|---|---|
| `STB_GATEWAY_URL` | unset | HTTPS origin of the STB tunnel gateway (plain HTTP allowed only for localhost) |
| `STB_GATEWAY_KEY` (secret) | unset | Bearer token for the STB gateway |
| `STB_ACCESS_CLIENT_ID` / `STB_ACCESS_CLIENT_SECRET` (secrets) | unset | Optional Cloudflare Access service token |
| `STB_VOICE_TIMEOUT_MS` / `STB_BOT_TIMEOUT_MS` | 4000 / 1500 | Upstream timeouts before returning 504 |
| `STB_VOICE_RATE_PER_MIN` / `STB_VOICE_BURST` | 6 / 2 | Per-client voice limit |
| `STB_BOT_RATE_PER_MIN` / `STB_BOT_BURST` | 60 / 10 | Per-client bot limit |
| `STB_GLOBAL_VOICE_RATE_PER_MIN` / `STB_GLOBAL_VOICE_BURST` | 20 / 4 | Global voice budget |
| `STB_GLOBAL_BOT_RATE_PER_MIN` / `STB_GLOBAL_BOT_BURST` | 120 / 20 | Global bot budget |
| `ALLOWED_ORIGINS` | unset | Extra comma-separated browser origins allowed to call the BFF |

`wrangler.jsonc` defines the `INFERENCE_LIMITER` Durable Object binding and the `v2-inference-limiter` migration;
Wrangler applies it on deploy. Run `npm run test:bff` for the mocked-gateway/limiter test suite.

### Analytics admin endpoint

Every production page load sends one `POST /api/track` ping. The Worker stores no cookies and no raw IPs: visitors
are HMACs of IP + User-Agent with a monthly random salt (`analytics_salts`), deduplicated per UTC day
(`visitor_days`), and page views aggregate per day (`view_days`). Bots, prefetches, cross-site pings, Do Not Track,
and Global Privacy Control are skipped.

```bash
curl -s "https://chesstatic.mohar7.workers.dev/api/stats" -H "Authorization: Bearer $STATS_TOKEN" | jq
```

The JSON includes registrations (total, today, 7/30-day, daily, recent names) and visitors (all-time, today, 7/30-day,
and a daily series with page views, unique visitors, and registrations). Without `STATS_TOKEN`, `/api/stats` returns
503 while data still accumulates.

### Free-tier notes (Cloudflare)

| Resource | Free allowance | Needed |
|---|---|---|
| Workers | 100k requests/day | API |
| D1 | 5M reads + 100k writes/day, 5 GB | accounts, games, analytics |
| Workers static assets | unlimited static requests | SPA, engines, models |
| Durable Objects (SQLite) | 100k requests + 13k GB-s/day | realtime multiplayer rooms + matchmaking |
| R2 | 10 GB storage | future avatars and PGN archives |

No credit card is required. Stockfish and Maia run on the user's device, so there is no server-side analysis bill.

## Roadmap

| Phase | Scope | Status |
|---|---|---|
| **P0** | Static SPA, play vs bot / 2P, Game Review with Stockfish WASM, Cloudflare deploy | Live |
| **P1** | Brilliant/great/book heuristics, opening book, key moments, review history, position cache | Live |
| **UI** | Material 3 redesign, accent themes, dark/light, custom SVG pieces, mobile nav, lobby demo board | Live |
| **P2** | Accounts, profiles, synced reviews, saved games (Worker + D1 + Better Auth) | Built |
| **Review+** | Variation exploration with live Stockfish evaluation | Live |
| **P3** | Realtime multiplayer: Durable Object rooms, clocks, matchmaking, Glicko-2, chat | Built |
| **P4** | Puzzles: Lichess CC0 puzzle database, Puzzle Rush, puzzle rating | Planned |
| **P5** | Lessons, insights/stats, friends and clubs, PWA polish | Planned |
| **Later** | Entitlement flags for gated features (no payments needed) | Planned |

## Third-party notices and licenses

- `public/engine/*` is Stockfish.js 17.1 (© Chess.com, LLC; GPLv3). Keep the files unmodified and keep the source
  available (this repo and upstream).
- `public/models/*` is the Maia4All-Enriched backbone (CSSLab; GPL-3.0), converted to ONNX, stored in fp16, and
  dynamically quantized to int8. The corresponding source is upstream
  [CSSLab/maia4all](https://github.com/CSSLab/maia4all) and `training/` in this repo. Maia-2 conditioning/encoding is
  MIT; `@indiefoundry/maia2-onnx` and ONNX Runtime Web are MIT.
- Board pieces are an original SVG set designed for Chesstatic (`src/components/pieces.tsx`). No third-party artwork
  is used.
- The bot name, logo, and UI are original. Chess.com's name, logo, artwork, and exact UI are not used.
- Full notices and license texts are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and served at
  `/THIRD_PARTY_NOTICES.txt` with `/licenses/*`.
