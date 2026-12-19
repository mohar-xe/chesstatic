#!/usr/bin/env python3
"""Export the Maia4All-enriched backbone to ONNX with explicit embedding inputs.

The exported graph takes per-position conditioning embeddings instead of Elo
categories, so one shared model serves the 800 base bot and every friend adapter:

    boards              float32 [batch, 18, 8, 8]   (side-to-move is White frame)
    active_embedding    float32 [batch, 128]
    opponent_embedding  float32 [batch, 128]
    -> logits_move      float32 [batch, 1880]
    -> logits_value     float32 [batch]

Outputs (to --out-dir):
    maia-backbone.fp32.onnx
    maia-backbone.fp16.onnx        fp16 *storage* of large float weights
    maia-backbone.int8.onnx        per-channel dynamic int8 for MatMul/Gemm
    maia-backbone.int8-fp16.onnx   int8 MatMul/Gemm + fp16 storage for the rest
    parity.json                    fp32 ONNX vs PyTorch, and quantized vs fp32

Example:
    python scripts/export_onnx.py \
        --enrichment-checkpoint checkpoints/enrichment.pt \
        --adapters data/asta579/out/adapter.json \
        --out-dir data/export
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path
from typing import Sequence

import chess
import numpy as np
import onnx
import onnxruntime as ort
import torch
import torch.nn as nn
from onnx import TensorProto, helper, numpy_helper
from onnxruntime.quantization import QuantType, quantize_dynamic

from maia4all.chess_utils import (
    board_to_tensor,
    create_elo_dict,
    get_all_possible_moves,
    map_to_category,
)
from maia4all.checkpoints import load_enrichment, load_maia2


class EmbeddingBackbone(nn.Module):
    """Inference wrapper of MAIA2Model conditioned on two explicit embeddings."""

    def __init__(self, backbone: nn.Module):
        super().__init__()
        self.backbone = backbone

    def forward(
        self,
        boards: torch.Tensor,
        active_embedding: torch.Tensor,
        opponent_embedding: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        inner = self.backbone
        cfg = inner.cfg
        batch_size = boards.size(0)
        boards = boards.view(batch_size, cfg.input_channels, 8, 8)
        features = inner.chess_cnn(boards).view(batch_size, -1, 8 * 8)
        tokens = inner.to_patch_embedding(features) + inner.pos_embedding
        tokens = inner.dropout(tokens)
        conditioning = torch.cat((active_embedding, opponent_embedding), dim=1)
        hidden = inner.last_ln(inner.transformer(tokens, conditioning).mean(dim=1))
        logits_move = inner.fc_1(hidden)
        logits_value = inner.fc_3(
            inner.dropout(torch.relu(inner.fc_3_1(hidden)))
        ).squeeze(dim=-1)
        return logits_move, logits_value


def fp16_storage(src: Path, dst: Path, min_elems: int = 1024) -> None:
    """Store large float initializers as fp16 + Cast back to fp32 at load time."""
    model = onnx.load(str(src))
    graph = model.graph
    new_initializers, casts = [], []
    for initializer in graph.initializer:
        if initializer.data_type == TensorProto.FLOAT and int(np.prod(initializer.dims)) >= min_elems:
            half = numpy_helper.from_array(
                numpy_helper.to_array(initializer).astype(np.float16),
                initializer.name + "__fp16",
            )
            new_initializers.append(half)
            casts.append(
                helper.make_node(
                    "Cast",
                    [half.name],
                    [initializer.name],
                    to=TensorProto.FLOAT,
                    name=initializer.name + "__cast",
                )
            )
        else:
            new_initializers.append(initializer)
    del graph.initializer[:]
    graph.initializer.extend(new_initializers)
    nodes = list(graph.node)
    del graph.node[:]
    graph.node.extend(casts + nodes)
    onnx.checker.check_model(model)
    onnx.save(model, str(dst))


def make_sessions(paths: Sequence[Path]) -> dict[str, ort.InferenceSession]:
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    return {
        path.suffixes[-2].lstrip(".") if len(path.suffixes) > 1 else "fp32": ort.InferenceSession(
            str(path), sess_options=options, providers=["CPUExecutionProvider"]
        )
        for path in paths
    }


def sample_inputs(
    dataset_root: Path,
    *,
    count: int = 48,
    seed: int = 7,
) -> tuple[list[chess.Board], list[dict[str, object]]]:
    """Boards from a Maia4All dataset split if given, otherwise simple fixtures."""
    positions: list[tuple[chess.Board, str, str]] = []
    parquet = sorted(dataset_root.glob("*/*.parquet"))
    if parquet:
        import pyarrow.parquet as pq

        for path in parquet:
            table = pq.read_table(path).to_pylist()
            for row in table:
                positions.append((chess.Board(row["fen"]), "0-0", "0-0"))
    if not positions:
        fixtures = [
            chess.STARTING_FEN,
            "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
            "rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3",
            "8/8/8/8/8/8/P7/4K3 w - - 0 1",
            "4k3/P7/8/8/8/8/8/4K3 w - - 0 1",
            "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        ]
        positions = [(chess.Board(fen), "0-0", "0-0") for fen in fixtures]
    rng = np.random.default_rng(seed)
    indices = rng.permutation(len(positions))[: min(count, len(positions))]
    boards, metadata = [], []
    for index in indices:
        board, elo_a, elo_b = positions[int(index)]
        boards.append(board)
        metadata.append({"elo_self": elo_a, "elo_oppo": elo_b})
    return boards, metadata


def embedding_matrix(
    *,
    players: Sequence[str],
    backbone,
    base_checkpoint: Path,
    adapter_paths: Sequence[Path],
) -> dict[str, torch.Tensor]:
    embeds: dict[str, torch.Tensor] = {}
    elo_dict = create_elo_dict()
    maia2 = load_maia2(str(base_checkpoint), "cpu")
    embeddings = maia2.elo_embedding.weight.detach().clone()
    for label, elo in (("elo:<1100", 500), ("elo:1100-1199", 1150), ("elo:1900-1999", 1950)):
        embeds[label] = embeddings[map_to_category(elo, elo_dict)].unsqueeze(0)
    for path in adapter_paths:
        payload = json.loads(path.read_text())
        vector = torch.tensor(payload["embedding"], dtype=torch.float32)
        embeds[f"adapter:{path.stem}"] = vector.reshape(1, -1)
    return embeds


def masked_probs(logits: np.ndarray, legal_mask: np.ndarray) -> np.ndarray:
    masked = np.where(legal_mask, logits, -np.inf)
    masked = masked - masked.max()
    probs = np.exp(masked)
    return probs / probs.sum()


def evaluate_parity(
    sessions: dict[str, ort.InferenceSession],
    boards: Sequence[chess.Board],
    embeddings: dict[str, torch.Tensor],
    *,
    batch_size: int = 32,
) -> dict[str, object]:
    all_moves = get_all_possible_moves()
    move_to_index = {move: index for index, move in enumerate(all_moves)}

    def legal_mask(board: chess.Board) -> np.ndarray:
        # Maia2 always sees the side-to-move as White; mirror Black-to-move
        # positions and take legal moves in that mirrored frame.
        oriented = board.mirror() if board.turn == chess.BLACK else board
        mask = np.zeros(len(all_moves), dtype=bool)
        for move in oriented.legal_moves:
            mask[move_to_index[move.uci()]] = True
        return mask

    masks = np.stack([legal_mask(board) for board in boards])
    oriented_boards = [
        board.mirror() if board.turn == chess.BLACK else board for board in boards
    ]
    reports: dict[str, object] = {}
    for label, embedding in embeddings.items():
        vector = embedding.numpy().astype(np.float32)
        reference_logits = None
        per_session: dict[str, dict[str, object]] = {}
        for name, session in sessions.items():
            logits_rows = []
            value_rows = []
            started = time.time()
            for start in range(0, len(oriented_boards), batch_size):
                chunk = oriented_boards[start : start + batch_size]
                n = len(chunk)
                tensor = np.stack([board_to_tensor(board).numpy() for board in chunk])
                emb = np.repeat(vector, n, axis=0)
                outputs = session.run(
                    None,
                    {
                        "boards": tensor,
                        "active_embedding": emb,
                        "opponent_embedding": emb,
                    },
                )
                logits_rows.append(outputs[0])
                value_rows.append(outputs[1])
            logits = np.concatenate(logits_rows, axis=0)
            values = np.concatenate(value_rows, axis=0)
            if reference_logits is None:
                reference_logits = logits
                reference_values = values
                agreement = 1.0
                max_delta = 0.0
                mean_delta = 0.0
            else:
                ref_masked = np.where(masks, reference_logits, -np.inf)
                cur_masked = np.where(masks, logits, -np.inf)
                # compare masked probabilities (only legal moves matter)
                ref_probs = np.exp(ref_masked - ref_masked.max(axis=-1, keepdims=True))
                ref_probs /= ref_probs.sum(axis=-1, keepdims=True)
                cur_probs = np.exp(cur_masked - cur_masked.max(axis=-1, keepdims=True))
                cur_probs /= cur_probs.sum(axis=-1, keepdims=True)
                top_ref = np.argmax(ref_masked, axis=-1)
                top_cur = np.argmax(cur_masked, axis=-1)
                agreement = float((top_ref == top_cur).mean())
                max_delta = float(np.abs(ref_probs - cur_probs).max(axis=-1).max())
                mean_delta = float(np.abs(ref_probs - cur_probs).sum(axis=-1).mean())
            per_session[name] = {
                "top1_agreement": agreement,
                "max_abs_delta_legal": max_delta,
                "mean_abs_delta_legal": mean_delta,
                "max_abs_value_delta": float(np.abs(values - reference_values).max()),
                "mean_ms_per_position": round(
                    1000.0 * (time.time() - started) / len(boards), 2
                ),
            }
        reports[label] = per_session
    return reports


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--enrichment-checkpoint", type=Path, required=True)
    parser.add_argument("--base-checkpoint", type=Path, required=True)
    parser.add_argument("--out-dir", type=Path, required=True)
    parser.add_argument("--adapters", nargs="*", type=Path, default=[])
    parser.add_argument("--dataset-root", type=Path, default=None)
    parser.add_argument("--parity-positions", type=int, default=48)
    parser.add_argument("--parity-batch-size", type=int, default=1)
    parser.add_argument("--no-quantize", action="store_true")
    args = parser.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    enrichment = load_enrichment(args.enrichment_checkpoint, "cpu")
    backbone = enrichment.backbone.eval()
    wrapper = EmbeddingBackbone(backbone).eval()

    boards_dummy = torch.zeros((2, 18, 8, 8), dtype=torch.float32)
    embed_dummy = torch.zeros((2, 128), dtype=torch.float32)
    fp32_path = args.out_dir / "maia-backbone.fp32.onnx"
    torch.onnx.export(
        wrapper,
        (boards_dummy, embed_dummy, embed_dummy),
        str(fp32_path),
        input_names=["boards", "active_embedding", "opponent_embedding"],
        output_names=["logits_move", "logits_value"],
        dynamic_axes={
            "boards": {0: "batch"},
            "active_embedding": {0: "batch"},
            "opponent_embedding": {0: "batch"},
            "logits_move": {0: "batch"},
            "logits_value": {0: "batch"},
        },
        opset_version=17,
        do_constant_folding=True,
        dynamo=False,
    )
    onnx.checker.check_model(onnx.load(str(fp32_path)))
    print(f"{fp32_path.name}: {fp32_path.stat().st_size:,} bytes", flush=True)

    paths = [fp32_path]
    if not args.no_quantize:
        from onnxruntime.quantization import QuantType, quantize_dynamic

        int8_path = args.out_dir / "maia-backbone.int8.onnx"
        # The two embedding consumers and the patch projection are much more
        # quantization-sensitive than the transformer blocks; keep them in
        # fp16 storage and use 7-bit (reduce_range) dynamic activations.
        # Measured on 360 positions: 97.5% top-1 parity vs fp32, max Δp 0.046,
        # 28.0 MB (int8 + fp16 storage).
        exclude = [
            "/to_patch_embedding/to_patch_embedding.0/MatMul",
            "/transformer/elo_layers.0.0/elo_query/MatMul",
            "/transformer/elo_layers.1.0/elo_query/MatMul",
        ]
        quantize_dynamic(
            str(fp32_path),
            str(int8_path),
            weight_type=QuantType.QInt8,
            op_types_to_quantize=["MatMul", "Gemm"],
            per_channel=True,
            reduce_range=True,
            nodes_to_exclude=exclude,
        )
        fp16_path = args.out_dir / "maia-backbone.fp16.onnx"
        fp16_storage(fp32_path, fp16_path)
        int8_fp16_path = args.out_dir / "maia-backbone.int8-fp16.onnx"
        fp16_storage(int8_path, int8_fp16_path)
        paths += [fp16_path, int8_path, int8_fp16_path]
        for path in paths[1:]:
            print(f"{path.name}: {path.stat().st_size:,} bytes", flush=True)

    sessions = make_sessions(paths)
    boards, _meta = sample_inputs(args.dataset_root, count=args.parity_positions)
    embeddings = embedding_matrix(
        players=["asta579"],
        backbone=backbone,
        base_checkpoint=args.base_checkpoint,
        adapter_paths=args.adapters,
    )

    # First verify PyTorch reference equals the ONNX fp32 output on the same inputs.
    with torch.inference_mode():
        batch = torch.stack([board_to_tensor(board) for board in boards[:2]])
        vector = embeddings["elo:<1100"].expand(2, -1)
        torch_move, torch_value = wrapper(batch, vector, vector)
        onnx_out = sessions["fp32"].run(
            None,
            {
                "boards": batch.numpy(),
                "active_embedding": vector.numpy(),
                "opponent_embedding": vector.numpy(),
            },
        )
        reference_parity = {
            "max_abs_delta_move": float(np.abs(torch_move.numpy() - onnx_out[0]).max()),
            "max_abs_delta_value": float(np.abs(torch_value.numpy() - onnx_out[1]).max()),
        }
        print("torch-vs-onnx fp32:", json.dumps(reference_parity), flush=True)

    reports = evaluate_parity(
        sessions, boards, embeddings, batch_size=args.parity_batch_size
    )
    payload = {
        "sizes": {path.name: path.stat().st_size for path in paths},
        "torch_vs_onnx_fp32": reference_parity,
        "positions": len(boards),
        "parity_batch_size": args.parity_batch_size,
        "embedding_variants": list(embeddings.keys()),
        "parity": reports,
    }
    (args.out_dir / "parity.json").write_text(json.dumps(payload, indent=2) + "\n")
    for label, row in reports.items():
        print(label, json.dumps(row), flush=True)


if __name__ == "__main__":
    main()
