# Maia bot training and export source

Scripts in this folder are the complete source for the Maia-derived artifacts shipped under `public/models/` and
`public/bots/`:

- `fetch_chesscom.py` — download a player's public Chess.com games.
- `pgn_to_dataset.py` — clean/filter rated standard games, build the Maia4All dataset split (chronological held-out
  400 positions).
- `adapt_player.py` — prototype (PMN) initialization, per-player 128-d embedding fit with periodic held-out
  evaluation and early stopping, and `adapter.json` export.
- `export_onnx.py` — export the Maia4All backbone with explicit active/opponent embedding inputs, fp16 storage,
  dynamic int8 quantization, ONNX parity evaluation, and the split model manifest.

The scripts depend on the upstream [CSSLab/maia4all](https://github.com/CSSLab/maia4all) package at commit
`c20dd04125068394ca03f44b4132ddbe7837a5e3` (GPL-3.0) and its released `enrichment.pt`, `pmn.pt` and `maia2.pt`
checkpoints. They are GPL-3.0 by derivation; see `../public/licenses/GPL-3.0.txt`.

Typical order (paths relative to a scratch data directory outside the repo):

```bash
python training/fetch_chesscom.py --player asta579 --out data/asta579/raw
python training/pgn_to_dataset.py ...
python training/adapt_player.py --player asta579 ...
python training/export_onnx.py ...
```

The browser app does not call these scripts; they document how the shipped weights and adapters were produced.
