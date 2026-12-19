# Friend bots for Chesstatic — technical plan

Status: draft for approval · 2026-12-19

## 1. Goal

Add human-like bots to Chesstatic:

- **Chesstatic 800** — one shared base bot that plays around 800 strength.
- **Friend bots** — one adapter per friend, trained from ~80 of their games, so the bot plays in that
  friend's style. Bots run fully in the browser, on the existing free Cloudflare hosting.

Success means:

| Check | Target |
|---|---|
| Adapter beats base on held-out moves | ≥ +1.5 pp top-1 accuracy (and lower perplexity) |
| Friend blind test | average "feels like my friend" ≥ 3.5 / 5 over 10 games |
| Base bot strength | 800 ± 100 measured Elo |
| Legality | 0 illegal moves in 1,000 automated games |
| First load | ≤ 30 MB download, cached after first use; move latency ≤ 150 ms on a mid laptop |
| Cost | $0 hosting, no credit card, no server inference |

## 2. What the research already gives us

**Maia-2** (`CSSLab/maia2`, MIT) is a 23.3M-parameter CNN + transformer trained on Lichess games. It takes
a board plus the Elo of both players (11 bins: `<1100`, `1100–1199`, … `>=2000`) and outputs a probability
distribution over 1,880 moves plus a value estimate. It is designed to predict *human* moves, not best moves.

**Maia4All** (`CSSLab/maia4all`, GPL-3.0) is the follow-up for exactly this use case: adapting Maia-2 to one
player from a small number of games.

- It freezes the backbone and learns **one 128-dimensional embedding per player** (applied to both player
  conditioning slots). That is the "adapter": ~512 bytes, not a LoRA or a new network.
- Adaptation takes 40–200 Adam updates. At `M=800` positions (≈20 games) the paper/repo reports **53.5%**
  top-1 vs **52.2%** for base Maia-2; at `M=2,000` it is **53.8%**; at `M=100,000`, **54.4%**.
- 80 games ≈ 2,400–3,200 usable positions, so we land in the `M=2,000–8,000` regime — the sweet spot for
  this method.
- Released checkpoints: enriched backbone (`enrichment.pt`, ~94 MB), PMN (`pmn.pt`, ~42 MB), Maia-2
  (`maia2.pt`, ~280 MB), plus prototype initializations. Training code expects CUDA but the adaptation step
  runs on CPU too (slower).

**Important expectation:** we will **not** retrain the 23M backbone from scratch. Full Maia-2 training uses
Lichess monthly archives from May 2018–Nov 2023 and multiple GPUs for days. That is neither free nor useful
here. "Training the 800 base bot" means fitting/selecting the 128-d conditioning vector for the `<1100` bin,
optionally on an 800-rated cohort. The friend adapters are then small, cheap fits on top of that backbone.

## 3. Runtime architecture

```
Browser
 ├─ Bot picker (Stockfish levels + Chesstatic 800 + friend bots)
 ├─ Maia Web Worker
 │   ├─ encode FEN → 18×8×8 tensor (mirror when Black to move)
 │   ├─ ONNX Runtime Web (WASM, 1 thread)
 │   ├─ enriched backbone ONNX (~27 MB int8-fp16, shared by all bots)
 │   ├─ 128-float embedding input (base or friend adapter)
 │   └─ mask legal moves → softmax → sample with temperature
 └─ Cache API: model parts + adapters cached after first download
```

- **One graph, many bots.** Export the enriched backbone with two explicit inputs (`active_embedding`,
  `opponent_embedding`, each `[batch,128]`) instead of the internal Elo lookup. The base bot passes the
  `<1100` Elo embedding; a friend bot passes its adapted vector. No per-friend model files.
- **Model size.** `maia2-onnx` measurements: int8-fp16 ONNX is ~27.4 MB, ~99.2% top-1 parity, ~34 ms per
  position in single-threaded WASM on an M1. fp16 is 42.5 MB and 100% parity. Start with int8-fp16, keep fp16
  as fallback if quality is visibly off.
- **Cloudflare limit.** Static assets cap at 25 MiB per file, so store the model as two parts
  (`maia-backbone.part1`, `.part2`), fetch both, concatenate into one `Uint8Array`, and create the ORT
  session. Cache both parts with the Cache API; version the filenames. This keeps everything on the free
  Worker with no R2/HF dependency. (Alternative: host the single file on Hugging Face, which sends CORS
  headers; keep as fallback.)
- **Adapters.** `public/bots/<slug>.json` containing `{name, rating, games, seed, embedding:[128 floats],
  metrics}`. One shared model download unlocks every Maia bot.
- **Fallback.** If WASM/ORT fails or the user declines the download, fall back to Stockfish levels; the rest
  of the app is unaffected.

## 4. Data pipeline

### Source

- **Lichess (preferred).** Public API, CC0 database:
  `GET https://lichess.org/api/games/user/{username}?perfType=blitz,rapid&rated=true&clocks=true&max=120&sort=dateAsc`
  with a descriptive `User-Agent`. Take the 80 most recent standard rated games at one speed. PGN clocks are
  required by the Maia4All preprocessing.
- **Friend-exported PGN** (Lichess/Chess.com export, or games played on Chesstatic) with explicit consent.
- **Chesstatic itself (fallback):** later add a "Play to train" mode where the friend plays 80 games
  against the base bot and those PGNs are saved for the same pipeline. Only needed for friends without an
  online history.
- **Chess.com:** do not scrape. Only use files the friend exports themselves; their terms restrict
  automated collection and model training.

### Preprocessing (match Maia4All's data card)

1. Keep standard chess, rated, finished games with clock comments; drop aborted/game-less PGNs.
2. Drop the first 10 plies, positions after ply 300, games missing clocks through ply 300, and positions
   where either player has < 30 s left.
3. Keep positions where the friend is to move; mirror Black-to-move boards and moves so every stored FEN is
   White to move (same as Maia4All).
4. Store `player_id`, `player_elo`, `position_index`, `fen`, `move` (UCI), `active_elo`, `opponent_elo`,
   `ply`, `clock_seconds`, `opponent_clock_seconds` in Parquet; build the packed `.bin` cache with
   Maia4All's `scripts/prepare_data.py`.
5. Hold out the last 400 positions (≈10 games) for validation; train on the earlier positions.

Raw PGNs stay in the training workspace, never in the app bundle or D1. Only the 128-float adapter and its
metrics are published.

## 5. Training plan

### 5.1 Base bot: Chesstatic 800

Two options, in order:

- **A. Fast path (day 1):** use the released Maia-2 `<1100` Elo embedding on the enriched backbone
  (`Maia4All-Strength`). Label it 800, measure it, and calibrate.
- **B. True 800 (recommended):** fit one embedding on a cohort of Lichess players rated 700–900
  (~50–100 players × 2,000 positions), frozen backbone, 100 Adam updates, `lr=0.01`. This is a few GPU
  minutes on Colab/Kaggle (or a few CPU hours) and produces a base vector centered on 800 rather than on the
  whole `<1100` bin.
- **Calibration:** play a gauntlet vs Stockfish skill levels and Maia at several Elos; estimate Elo; tune
  sampling temperature (flatten to weaken, sharpen to strengthen) until 800 ± 100. Store the chosen
  temperature with the base bot. Because Maia-2's lowest bin is `<1100`, "800" is always an approximation —
  the measured gauntlet number is the source of truth.

### 5.2 Friend adapters

Recommended recipe (Maia4All-Prototype):

1. **Initialize** from the Prototype Matching Network: run PMN over the friend's 400-position windows, take
   the top-10 softmax-weighted prototype embeddings. This is what gives Maia4All its low-data edge.
   Fallback for the first MVP: initialize from the friend's Elo bin (`Maia4All-Strength`), which skips PMN.
2. **Fit** the 128-d embedding with the backbone frozen:
   - prefix `M = 2,000` (or a custom 3,200 to use all 80 games; add custom-prefix support to the sampler),
   - Adam, `lr = 0.003`, `weight_decay = 0`, `anchor_weight = 0.01` (keeps the bot near its initialization),
   - 40–200 updates, batch per player 2,000–4,000, seed 42,
   - early stop on the held-out 400 positions.
3. **Evaluate** against base Maia-2 and strength-only adaptation on the held-out moves:
   top-1/top-3 accuracy, perplexity; plus style metrics (opening choices, capture/check rates, game length,
   time per move). Save a per-friend report.
4. **Export** `{embedding, metadata, metrics}` JSON; no backbone change.

Why this is cheap: only 128 parameters per friend are trained; the 23M backbone is a frozen forward pass.
A single adapter should take minutes on a free GPU and roughly an hour on CPU.

### 5.3 Evaluation gates

- Offline: adapter ≥ base + 1.5 pp top-1 on held-out moves; no worse than base on legality.
- Strength: 100-game gauntlet; base 800 ± 100; friend bot within ±150 of the friend's rating (style bots are
  allowed to be a little off in strength).
- Human: 10 blind games per friend, rating 1–5; compare adapter vs base; keep only if the adapter wins.
- Robustness: 1,000 random positions (both colors, promotions, castling, en passant) → only legal moves;
  no crashes after 100 games in one session; mobile memory test.

## 6. App integration

### New pieces

- `src/bots/maia/` — FEN encoder, 1,880-move vocabulary, legal mask, mirroring, sampling, ORT session,
  worker protocol, model cache.
- `src/components/BotPicker.tsx` — Stockfish levels, "Chesstatic 800", friend bots with avatar/rating;
  download progress and cache state.
- `public/models/maia-backbone.int8-fp16.part{1,2}` — shared model (or fetched at build time).
- `public/bots/*.json` — adapters + metadata.
- `public/_headers` — immutable caching for `/models/*` and `/bots/*`.
- `src/hooks/useChessGame.ts` — route bot moves through the Maia chooser when a Maia bot is selected; keep
  Stockfish path unchanged.

### UX details

- One-time "Download Maia bots (27 MB)" confirmation; progress bar; cache indicator; offline reuse.
- Natural move pacing (300–900 ms) instead of instant engine moves; no search/clock integration.
- Bots labeled clearly as "Friend bot — trained on N games"; no deception, no use in rated human games.
- Error path: if model download or ORT fails, show a snackbar and offer Stockfish.

### Not in scope

- Server-side inference, cloud training, realtime multiplayer integration, voice/avatars, chat.
- Retraining the Maia backbone.
- Chess.com scraping.

## 7. Training repo layout

Keep training separate from the app (large data, GPL code, checkpoints):

```
chesstatic-bots/
  data/friends/<slug>/raw.pgn
  data/friends/<slug>/player.parquet
  scripts/fetch_lichess.py        # API → PGN, consent manifest
  scripts/pgn_to_parquet.py       # clocks, filters, mirroring, UCI
  scripts/prepare_cache.py        # wrapper around maia4all prepare_data
  scripts/fit_base_embedding.py   # 700–900 cohort → base vector
  scripts/fit_adapter.py          # PMN init + 128-d fit + early stop
  scripts/evaluate.py             # top-1/top-3/PPL + style metrics
  scripts/export_onnx.py          # embedding-input wrapper + int8-fp16
  scripts/export_adapter.py       # JSON for the app
  configs/friends.json            # names, Lichess usernames, consent
  out/adapters/<slug>.json
  out/reports/<slug>.md
  checkpoints/                    # gitignored, downloaded from HF
```

The app only consumes `out/adapters/*.json` and the exported ONNX. Training data and checkpoints are
gitignored.

## 8. Compute and cost

| Work | Where | Estimate |
|---|---|---|
| Install + reproduce Maia4All eval | free Colab T4 / local CPU | 1–2 h |
| Base 800 embedding (cohort) | free Colab T4 | ~1 GPU-hour |
| PMN init + one friend adapter | free Colab T4 | 5–20 min |
| One friend adapter | CPU only | ~1 h |
| ONNX export + quantization + parity | CPU | < 1 h |
| Model hosting | Cloudflare static assets | $0 |
| Inference | user's browser | $0 |

No credit card, no paid inference. The only cost is developer time.

## 9. Licensing and privacy

- Maia-2 code/weights: MIT. Maia4All code/weights: **GPL-3.0**. We use Maia4All, so the distributed model
  and any modifications must ship with source and notices. The app already bundles Stockfish (GPLv3), so this
  is compatible; add `THIRD_PARTY_NOTICES` and keep the training repo public.
- Lichess games: CC0; still get each friend's consent before training and publishing a bot of them.
- Do not scrape Chess.com; use only self-exported games.
- Publish only the 128-float adapter and aggregate metrics, never raw games. Adapters can be deleted on
  request.

## 10. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| 80 games capture only a little style | Medium | Set expectations (+1–2 pp move match); add "play more games" path; Prototype init; anchor/early stop |
| Maia-2 `<1100` bin isn't exactly 800 | High | Measure gauntlet; tune temperature; optional 700–900 cohort embedding |
| 27 MB model too heavy for mobile | Medium | Lazy download, cache, size warning, Stockfish fallback; test low-end phones |
| ONNX quantization changes play | Low | Parity tests on fixtures; keep fp16 fallback |
| ONNX export of custom embedding inputs breaks | Low–Medium | Phase 0 spike before any app work; wrapper around `policy_logits` |
| CPU training too slow | Medium | Free Colab T4; reduce updates/prefix; adapt one friend at a time |
| Data quality (blitz, tilt, mixed controls) | Medium | One speed, recent games, rating filter, ≥30 s clock filter |
| GPL obligations missed | Low | Notices, source availability, license section in README |
| Friend privacy / impersonation | Medium | Consent manifest, clear bot labels, deletion path |

## 11. Phases and exit criteria

| Phase | Work | Exit criteria | Estimate |
|---|---|---|---|
| **0. Spike** | Install Maia4All, reproduce eval on one player, export embedding-input ONNX, run in ORT-web | Browser plays legal moves; top-1 parity ≥ 99%; model < 28 MB | 2–3 days |
| **1. Data pipeline** | Lichess fetch, PGN→Parquet, cache builder, 2 test friends | 80 games → ≥ 2,000 positions; validation split; reproducible seed | 2 days |
| **2. Base 800** | Base embedding + calibration + gauntlet | Measured 800 ± 100; base bot in app | 2–3 days |
| **3. Adapters** | PMN init, fit, evaluate, export 2 friends | Adapter ≥ +1.5 pp held-out; blind test ≥ 3.5/5 | 2–3 days |
| **4. App integration** | Worker, picker, cache, fallback, tests | Model cached; ≤ 150 ms/move; no illegal moves | 4–6 days |
| **5. Polish** | Mobile, error states, docs, notices, deploy | E2E green; production live; licenses shipped | 2 days |

Roughly **2–3 weeks part-time**, with the spike and app integration as the main unknowns.

## 12. Decisions (approved 2026-12-19)

1. **Game source:** Chess.com public API, friend **ASTA579** (`api.chess.com/pub/player/asta579/games/...`).
   Data audit: 8 archive months, 76 games total; **72 standard** (68 rated + 4 casual), all with `%clk`
   annotations; ratings **~400** (100–612). Maia4All filtering yields **1,529 positions** from the 68 rated
   games (1,629 with casual) — just under the 2,000-position bucket, enough for PMN (≥2 windows) and
   adaptation. Only 4 of 68 rated games are outside the 30-minute pool (10-min and 15+10).
2. **Base bot:** both. Ship the released `<1100` embedding with temperature calibration now; fit a dedicated
   700–900 cohort embedding later on Kaggle 2×T4.
3. **Adapter init:** Maia4All-Prototype (PMN top-10), no Strength-only MVP.
4. **Compute:** free Colab/Kaggle GPU for base/adapters; local CPU for preprocessing, spike, evaluation.
5. **Model hosting:** split int8-fp16 ONNX into two `<25 MiB` parts under Workers static assets (default).
6. **Open notes:** ASTA579's ~400 rating is below the 800 base and below Maia4All's prototype cohort
   (`<1100` bin). The adapter may land between ~400 and the base; evaluate top-1 and strength, and tune
   sampling temperature if the bot is too strong. Casual games can be added if more data is needed; a
   "Play to train" mode remains the fallback to reach 80+ games.

## 13. Implementation status (2026-12-19)

- **Data:** Chess.com public API for Rohit (account ASTA579; 58 rated standard games kept out of 76 downloaded), 1,079 train
  positions + 400 chronologically held-out test positions.
- **Model:** Maia4All-Enriched backbone exported to ONNX with explicit `[batch, 128]` active/opponent embedding
  inputs. Shipped variant: fp16 storage + per-channel dynamic int8 `MatMul`/`Gemm` (7-bit activations,
  `to_patch_embedding` and both `elo_query` projections excluded), **27,955,782 bytes** split into two parts
  (`14,680,064` + `13,275,718`) below Workers' 25 MiB asset limit. Seed parity on 360 curated positions:
  **97.5% top-1 agreement** with fp32; 48-position `parity.json` shows 100% top-1 agreement on 3 of 4 tested
  embeddings (97.9% on the fourth), mean legal-probability delta ~0.026, value delta ~0.024.
- **Base bot:** `Chesstatic 800` conditioned on the Maia-2 `<1100` embedding (Maia4All-Strength init) on the shared
  backbone. Rating is approximate (not yet gauntlet-calibrated); dedicated 700–900 cohort embedding remains future
  GPU work.
- **Friend bot (Rohit, Chess.com account ASTA579):** Maia4All-Prototype init (PMN top-10, `prefix=2000`) + 128-d embedding fitted on CPU with
  40 updates (`lr=0.003`, `anchor=0.01`, `mix=0.25` eval reference). Held-out 400 positions: baseline Maia-2
  43.50% top-1 / 6.645 ppl; prototype init 38.25% / 7.503; fitted embedding (runtime artifact, raw):
  **44.00% top-1 / 70.5% top-3 / 6.339 ppl** (beats prototype init by +5.75 pp and Maia-2 base by +0.5 pp);
  with the 0.25 population mix evaluated at training time: 43.75% / 69.5% / 6.197 ppl (the runtime artifact is the
  raw adapted embedding). Best update was the final update 40, so more updates should still help; full 200-update
  fit and additional friends are pending free GPU runs.
- **App:** Play opponent picker (Stockfish / Chesstatic 800 / Rohit), split model download with progress, Cache
  API reuse (second page load makes no `.part*.bin` network requests), Web Worker ONNX Runtime Web WASM inference,
  automatic Stockfish fallback if the model fails, mobile layout verified, `training/` source scripts and
  `THIRD_PARTY_NOTICES.md` + `public/licenses/` shipped.
- **Browser checks (headless Chromium, local preview and Vite dev):** first uncached load + session init ~6–7 s,
  cached ready ~3.5 s, bot replies ~1.1–1.6 s after player move including 0.3–0.6 s natural delay, bot opens as
  White in ~0.4 s when the player takes Black, no page errors; blocked model download shows error state and the
  game continues with Stockfish replies.
- **Pending:** deploy (Cloudflare auth unavailable here; D1 migration `0002`, `STATS_TOKEN` and updated
  `database_id` still outstanding), full GPU adapter/base-bot calibration, additional friend adapters.
