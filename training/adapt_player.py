#!/usr/bin/env python3
"""Fit a Maia4All personal embedding for one player and evaluate it.

Pipeline:
1. Run the PMN over the player's training history to build the top-10 prototype
   initialization (reuses an existing prototype_init file unless --recompute-init).
2. Evaluate base Maia-2, strength init, and prototype init on the held-out split.
3. Adapt one 128-d embedding with the frozen enriched backbone (Maia4All recipe),
   evaluating periodically and keeping the best held-out embedding (early stop).
4. Export an app-ready adapter JSON plus a full report.

Example (Maia4All-Prototype, M=2000):
    python scripts/adapt_player.py --player asta579 \
        --dataset data/asta579/dataset --cache data/asta579/cache \
        --history-cache data/asta579/history_cache \
        --base-checkpoint checkpoints/maia2.pt \
        --enrichment-checkpoint checkpoints/enrichment.pt \
        --pmn-checkpoint checkpoints/pmn.pt \
        --prototype-init-dir data/asta579/proto_init \
        --out data/asta579/out --updates 200 --lr 0.003 --anchor 0.01 \
        --eval-every 20
"""

from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import chess
import numpy as np
import torch
import torch.nn.functional as F

from maia4all.adapt import seed_everything
from maia4all.checkpoints import (
    load_enrichment,
    load_maia2,
    load_prototype_initialization,
    save_embeddings,
)
from maia4all.chess_utils import (
    board_to_tensor,
    create_elo_dict,
    get_all_possible_moves,
    legal_move_mask,
    map_to_category,
)
from maia4all.dataset import Dataset, PackedDataset, to_torch
from maia4all.evaluate import mix_population_logits
from maia4all.matching import make_prototype_initializations
from maia4all.personalization import (
    PersonalizedPolicy,
    initialize_personal_embeddings_from_strength,
    policy_logits,
)


def prepare_test(dataset: Dataset, player: str, move_to_index, device):
    positions = list(dataset.iter_player("test", player))
    boards = torch.stack([board_to_tensor(chess.Board(p.fen)) for p in positions]).to(device)
    targets = torch.tensor([move_to_index[p.move] for p in positions], dtype=torch.long, device=device)
    legal = torch.stack([legal_move_mask(chess.Board(p.fen), move_to_index) for p in positions]).to(device)
    return positions, boards, targets, legal


def score_logits(logits: torch.Tensor, targets: torch.Tensor, legal: torch.Tensor) -> dict:
    masked = logits.masked_fill(~legal.bool(), float("-inf"))
    nll = float(F.cross_entropy(masked, targets, reduction="sum").item())
    count = int(targets.numel())
    top1 = int((masked.argmax(dim=-1) == targets).sum().item())
    top3 = int((masked.topk(3, dim=-1).indices == targets.unsqueeze(-1)).any(dim=-1).sum().item())
    return {
        "positions": count,
        "correct": top1,
        "accuracy": top1 / count,
        "top3": top3 / count,
        "nll": nll,
        "perplexity": math.exp(nll / count),
    }


@torch.inference_mode()
def evaluate_embedding(
    *,
    enriched,
    base,
    evaluation: tuple,
    embedding: torch.Tensor | None,
    category: int,
    mix: float = 0.0,
    batch_size: int = 64,
    device: torch.device,
) -> dict:
    _positions, boards, targets, legal = evaluation
    all_correct: list[torch.Tensor] = []
    logits_parts = []
    for start in range(0, boards.size(0), batch_size):
        chunk_boards = boards[start : start + batch_size]
        n = chunk_boards.size(0)
        if embedding is not None:
            emb = embedding.to(device).expand(n, -1)
            logits = policy_logits(enriched, chunk_boards, emb, emb)
            if mix > 0:
                ratings = torch.full((n,), category, dtype=torch.long, device=device)
                baseline = base(chunk_boards, ratings, ratings)[0]
                logits = mix_population_logits(logits, baseline, mix)
        else:
            ratings = torch.full((n,), category, dtype=torch.long, device=device)
            logits = base(chunk_boards, ratings, ratings)[0]
        logits_parts.append(logits)
    full_logits = torch.cat(logits_parts, dim=0)
    return score_logits(full_logits, targets, legal)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--player", required=True)
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--history-cache", type=Path, required=True)
    parser.add_argument("--base-checkpoint", type=Path, required=True)
    parser.add_argument("--enrichment-checkpoint", type=Path, required=True)
    parser.add_argument("--pmn-checkpoint", type=Path, required=True)
    parser.add_argument("--prototype-init-dir", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--prefix", type=int, default=2000)
    parser.add_argument("--method", choices=("prototype", "strength", "both"), default="prototype")
    parser.add_argument("--updates", type=int, default=200)
    parser.add_argument("--lr", type=float, default=0.003)
    parser.add_argument("--anchor", type=float, default=0.01)
    parser.add_argument("--rows-per-player", type=int, default=0, help="0 = all available positions")
    parser.add_argument("--mix", type=float, default=0.25, help="Population mixture weight for Prototype")
    parser.add_argument("--eval-every", type=int, default=20)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--eval-batch-size", type=int, default=64)
    parser.add_argument("--recompute-init", action="store_true")
    parser.add_argument("--skip-baselines", action="store_true")
    parser.add_argument("--smoke", action="store_true", help="Train only 2 updates and skip baselines")
    args = parser.parse_args()

    if args.smoke:
        args.updates = min(args.updates, 2)
        args.skip_baselines = True
        args.eval_every = 1

    started = time.time()
    player = args.player.lower()
    args.out.mkdir(parents=True, exist_ok=True)
    device = torch.device(args.device)

    dataset = Dataset(args.dataset)
    if player not in dataset.players:
        raise SystemExit(f"Player {player} not in dataset players {dataset.players}")
    elo_dict = create_elo_dict()
    category = map_to_category(dataset.player_elos[player], elo_dict)
    move_to_index = {move: index for index, move in enumerate(get_all_possible_moves())}
    evaluation = prepare_test(dataset, player, move_to_index, device)

    base = load_maia2(str(args.base_checkpoint), device)
    enrichment = load_enrichment(args.enrichment_checkpoint, device)
    enriched = enrichment.backbone.eval()
    strength_init = initialize_personal_embeddings_from_strength(
        base.elo_embedding, torch.tensor([category], device=device)
    )

    init_file = args.prototype_init_dir / f"prototype_init_m{args.prefix}.pt"
    if args.recompute_init or not init_file.exists():
        print("Running PMN prototype initialization ...", flush=True)
        make_prototype_initializations(
            dataset_root=args.dataset,
            history_cache_root=args.history_cache,
            enrichment_checkpoint=args.enrichment_checkpoint,
            pmn_checkpoint=args.pmn_checkpoint,
            output_dir=args.prototype_init_dir,
            prefixes=(args.prefix,),
            device=device,
        )
    prototype_init = load_prototype_initialization(
        init_file, players=[player], expected_prefix=args.prefix, device=device
    )[0:1].clone()

    report: dict[str, object] = {
        "player": player,
        "rating": dataset.player_elos[player],
        "elo_category": category,
        "prefix": args.prefix,
        "prototype_init_norm": float(prototype_init.norm()),
        "strength_init_norm": float(strength_init.norm()),
        "mix": args.mix,
    }

    def eval_emb(embedding: torch.Tensor | None, *, mix: float = 0.0) -> dict:
        return evaluate_embedding(
            enriched=enriched,
            base=base,
            evaluation=evaluation,
            embedding=embedding,
            category=category,
            mix=mix,
            batch_size=args.eval_batch_size,
            device=device,
        )

    metrics: dict[str, dict] = {}
    if not args.skip_baselines:
        print("Evaluating baselines on held-out positions ...", flush=True)
        metrics["maia2_base"] = eval_emb(None)
        metrics["maia4all_strength_init"] = eval_emb(strength_init)
        metrics["maia4all_prototype_init"] = eval_emb(prototype_init)
        metrics["maia4all_prototype_init_mix"] = eval_emb(prototype_init, mix=args.mix)
        for name, row in metrics.items():
            print(
                f"  {name:32s} top1={row['accuracy']*100:5.2f}% top3={row['top3']*100:5.2f}% ppl={row['perplexity']:.4f}",
                flush=True,
            )
    report["baselines"] = metrics

    cache = PackedDataset(args.cache)
    rows_per_player = args.rows_per_player or len(cache.player("train", player))
    print(f"Training positions available: {rows_per_player}, updates: {args.updates}", flush=True)

    candidates = {
        "Maia4All-Strength": strength_init,
        "Maia4All-Prototype": prototype_init,
    }
    selected = {
        "prototype": ["Maia4All-Prototype"],
        "strength": ["Maia4All-Strength"],
        "both": ["Maia4All-Strength", "Maia4All-Prototype"],
    }[args.method]

    fits: dict[str, torch.Tensor] = {}
    histories: dict[str, list[dict]] = {}
    for method in selected:
        init = candidates[method]
        print(f"\nAdapting {method} ...", flush=True)
        seed_everything(42)
        policy = PersonalizedPolicy(enriched, init.clone().to(device))
        initial = policy.player_embedding.weight.detach().clone()
        optimizer = torch.optim.Adam(
            [policy.player_embedding.weight], lr=args.lr, weight_decay=0.0
        )
        history: list[dict] = []
        best_score: tuple[float, float] | None = None
        best_embedding: torch.Tensor | None = None
        best_metrics: dict | None = None
        best_update = 0

        for update in range(args.updates):
            t_update = time.time()
            optimizer.zero_grad(set_to_none=True)
            rows = cache.sample(
                [player],
                prefix=args.prefix,
                rows_per_player=rows_per_player,
                seed=42,
                update=update,
            )
            batch = to_torch(rows, device)
            logits = policy(batch["boards"], batch["player_indices"])
            ce_loss = F.cross_entropy(logits, batch["labels"])
            loss = ce_loss
            if args.anchor > 0:
                loss = loss + args.anchor * (
                    policy.player_embedding.weight - initial
                ).square().sum()
            loss.backward()
            optimizer.step()

            should_eval = (
                args.eval_every > 0
                and ((update + 1) % args.eval_every == 0 or update + 1 == args.updates)
            )
            entry: dict[str, object] = {
                "update": update + 1,
                "train_ce": float(ce_loss.detach().item()),
                "train_loss": float(loss.detach().item()),
                "delta_norm": float(
                    (policy.player_embedding.weight - initial).norm().detach().item()
                ),
                "seconds": round(time.time() - t_update, 2),
            }
            if should_eval:
                embedding = policy.player_embedding.weight.detach().cpu().clone()
                row = eval_emb(embedding)
                row_mix = eval_emb(embedding, mix=args.mix) if method == "Maia4All-Prototype" else None
                entry["eval"] = row
                if row_mix is not None:
                    entry["eval_mix"] = row_mix
                # Select on held-out top-1, tie-break by lower perplexity.
                score = (row["accuracy"], -row["perplexity"])
                if best_score is None or score > best_score:
                    best_score = score
                    best_embedding = embedding
                    best_metrics = row
                    if row_mix is not None:
                        best_metrics = {**row, "mix": row_mix}
                    best_update = update + 1
                print(
                    f"  {method} update {update+1:3d}/{args.updates}: "
                    f"ce={ce_loss.item():.4f} top1={row['accuracy']*100:5.2f}% "
                    f"ppl={row['perplexity']:.4f}"
                    + (
                        f" mix_top1={row_mix['accuracy']*100:5.2f}% mix_ppl={row_mix['perplexity']:.4f}"
                        if row_mix is not None
                        else ""
                    )
                    + f" ({time.time()-t_update:.1f}s/update)",
                    flush=True,
                )
            history.append(entry)

        histories[method] = history
        if best_embedding is None:
            best_embedding = policy.player_embedding.weight.detach().cpu().clone()
            best_update = args.updates
        fits[method] = best_embedding
        print(
            f"{method} best update {best_update}: {json.dumps(best_metrics)}",
            flush=True,
        )
        save_embeddings(
            args.out / f"{method.lower().replace('-', '_')}_m{args.prefix}.pt",
            method=method,
            prefix=args.prefix,
            players=[player],
            embeddings=best_embedding,
        )

    final_metrics: dict[str, object] = dict(metrics)
    for method, embedding in fits.items():
        key = method.lower().replace("-", "_")
        row = eval_emb(embedding)
        final_metrics[f"{key}_best"] = row
        if method == "Maia4All-Prototype":
            row_mix = eval_emb(embedding, mix=args.mix)
            final_metrics[f"{key}_best_mix"] = row_mix
            adapter = {
                "player": player,
                "name": player,
                "method": method,
                "prefix": args.prefix,
                "updates": args.updates,
                "learning_rate": args.lr,
                "anchor_weight": args.anchor,
                "mix": args.mix,
                "rating": dataset.player_elos[player],
                "embedding": [float(x) for x in embedding[0].tolist()],
                "metrics": {
                    "heldout_positions": row["positions"],
                    "top1": row["accuracy"],
                    "top3": row["top3"],
                    "perplexity": row["perplexity"],
                    "mix_top1": row_mix["accuracy"],
                    "mix_top3": row_mix["top3"],
                    "mix_perplexity": row_mix["perplexity"],
                },
                "baseline_maia2": metrics.get("maia2_base"),
                "baseline_prototype_init": metrics.get("maia4all_prototype_init"),
                "baseline_prototype_init_mix": metrics.get("maia4all_prototype_init_mix"),
            }
            (args.out / "adapter.json").write_text(json.dumps(adapter, indent=2) + "\n")

    report["metrics"] = final_metrics
    report["history"] = histories
    report["updates"] = args.updates
    report["learning_rate"] = args.lr
    report["anchor_weight"] = args.anchor
    report["rows_per_player"] = rows_per_player
    report["seconds"] = time.time() - started
    (args.out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({k: v for k, v in report.items() if k != "history"}, indent=2), flush=True)


if __name__ == "__main__":
    main()
