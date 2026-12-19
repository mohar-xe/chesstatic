# Chesstatic — third-party notices

Chesstatic runs its engines and bots entirely in the browser. This file lists the third-party components that are
executed or distributed by the app, their licenses, and where to obtain corresponding source.

## 1. Stockfish 17.1 Lite (Stockfish.js) — GPL-3.0

- Files: `public/engine/*` (unmodified Stockfish.js 17.1 Lite WASM build, single-threaded).
- Copyright: Stockfish contributors; Stockfish.js packaging by Chess.com, LLC.
- Upstream: <https://github.com/nmrugg/stockfish.js> and <https://github.com/official-stockfish/Stockfish>.
- License: GNU General Public License v3.0 — full text in `public/licenses/GPL-3.0.txt`.
- Source: upstream plus the files in this repository at `public/engine/`.

## 2. Maia4All — GPL-3.0

- Bundled files: `public/models/maia-backbone.v1.int8-fp16.part1.bin`,
  `public/models/maia-backbone.v1.int8-fp16.part2.bin`, `public/models/maia-backbone.v1.json`.
- The shared Maia bot backbone (`Maia4All-Enriched` weights) comes from
  [CSSLab/maia4all](https://github.com/CSSLab/maia4all), commit
  `c20dd04125068394ca03f44b4132ddbe7837a5e3`.
- Modifications: exported from PyTorch to ONNX with explicit `[batch, 128]` active/opponent embedding inputs; large
  float initializers stored as fp16; `MatMul`/`Gemm` weights dynamically quantized to per-channel int8 with 7-bit
  activations, excluding `to_patch_embedding` and the two `elo_query` projections; split into two files below
  Cloudflare Workers' 25 MiB static-asset limit.
- Corresponding source for these modifications: the upstream repository at the commit above plus
  `training/export_onnx.py` and `training/adapt_player.py` in this repository.
- License: GNU General Public License v3.0 — full text in `public/licenses/GPL-3.0.txt`.

## 3. Maia-2 — MIT

- The bot conditioning embedding, move vocabulary and model architecture are derived from Maia-2.
- Copyright (c) 2024 CSSLab, University of Toronto — <https://github.com/CSSLab/maia2>.
- Paper: Tang, Jiao, McIlroy-Young, Kleinberg, Sen, Anderson, “Maia-2: A Unified Model for Human-AI Alignment in
  Chess”, NeurIPS 2024, arXiv:2409.20553.
- License text (also covers `@indiefoundry/maia2-onnx`): `public/licenses/MIT-Maia2-and-maia2-onnx.txt`.

## 4. @indiefoundry/maia2-onnx — MIT

- Browser input encoding, legal-move decoding and sampling helpers adapted from `@indiefoundry/maia2-onnx` 0.1.0.
- Copyright (c) 2026 Antoine Tamano — <https://github.com/IndieFoundry/maia2-onnx>.
- Includes the Maia-2 MIT notice above.
- License text: `public/licenses/MIT-Maia2-and-maia2-onnx.txt`.

## 5. ONNX Runtime Web — MIT

- ONNX Runtime Web 1.31.1 (`onnxruntime-web/wasm`), including the self-hosted WASM runtime files under `public/ort/`.
- Copyright (c) Microsoft Corporation — <https://github.com/microsoft/onnxruntime>.
- License text: `public/licenses/MIT-ONNX-Runtime.txt`.

## 6. chess.js — BSD-2-Clause

- Chess rules and PGN handling, `chess.js` 1.4.0.
- Copyright (c) 2025 Jeff Hlywa — <https://github.com/jhlywa/chess.js>.
- License text: `public/licenses/BSD-2-Clause-chess.js.txt`.

## 7. Other JavaScript dependencies

React, React DOM, react-chessboard, Vite and the remaining build/runtime dependencies are distributed under their
respective MIT (or similarly permissive) licenses; see `package.json` / `package-lock.json` and each package in
`node_modules` for copyright and license text.

## 8. Fonts

Roboto Flex and Roboto Mono (SIL Open Font License 1.1) and Material Symbols Rounded (Apache License 2.0) are loaded
from Google Fonts.

## 9. Game data

The friend bot's personal adapter was fitted from games published through the public Chess.com API for that player.
No Chess.com branding, artwork or code is included in Chesstatic.
