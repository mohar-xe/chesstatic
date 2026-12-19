#!/usr/bin/env python3
"""Convert Chess.com archive JSON into a Maia4All-compatible per-player dataset.

Preprocessing mirrors the Maia4All data card:
- standard chess, rated games by default (pass --include-casual to add casual);
- games sorted chronologically;
- discard the first 10 plies and positions after ply 300;
- games missing clock annotations through ply 300 are dropped;
- positions where either player has < 30 seconds remaining are dropped;
- keep positions where the player is to move, and mirror Black-to-move boards
  and moves so every stored position is White to move (as Maia4All does);
- split chronologically: final --holdout positions form the test split.

Output layout (read by maia4all.dataset.Dataset):
    <out>/manifest.json
    <out>/train/<player>.parquet
    <out>/test/<player>.parquet
"""

from __future__ import annotations

import argparse
import io
import json
import re
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import chess
import chess.pgn
import pyarrow as pa
import pyarrow.parquet as pq

MIN_PLY = 10
MAX_PLY = 300
MIN_CLOCK = 30.0


@dataclass(frozen=True)
class Row:
    position_index: int
    fen: str
    move: str
    ply: int
    clock_seconds: float
    opponent_clock_seconds: float
    game_id: str
    played_at: str
    time_control: str
    active_elo: int
    opponent_elo: int


def mirror_move(move: chess.Move) -> chess.Move:
    return chess.Move(
        chess.square_mirror(move.from_square),
        chess.square_mirror(move.to_square),
        move.promotion,
    )


def parse_time_control(value: str) -> float | None:
    match = re.match(r"^(\d+)(?:\+(\d+))?$", value or "")
    return float(match.group(1)) if match else None


def process_game(game: dict, player: str) -> tuple[list[Row], dict]:
    """Return the player's eligible positions for one Chess.com game."""
    white = game["white"]
    black = game["black"]
    if game.get("rules") != "chess":
        return [], {"reason": "variant"}
    names = {white["username"].lower(), black["username"].lower()}
    if player not in names:
        return [], {"reason": "other_player"}

    outcome = str(black.get("result", ""))
    if outcome in {"aborted", "abandoned"} or str(white.get("result", "")) in {"aborted"}:
        return [], {"reason": "unfinished"}

    base_clock = parse_time_control(str(game.get("time_control", "")))
    if base_clock is None:
        return [], {"reason": "time_control"}

    pgn = chess.pgn.read_game(io.StringIO(game["pgn"]))
    if pgn is None:
        return [], {"reason": "pgn"}

    my_color = chess.WHITE if white["username"].lower() == player else chess.BLACK
    active_elo = int(white.get("rating", 0)) if my_color == chess.WHITE else int(black.get("rating", 0))
    opponent_elo = int(black.get("rating", 0)) if my_color == chess.WHITE else int(white.get("rating", 0))
    played_at = datetime.fromtimestamp(int(game.get("end_time", 0)), tz=timezone.utc).isoformat()
    game_id = str(game.get("url") or game.get("uuid") or "")
    time_control = str(game.get("time_control", ""))

    # First pass: check that every move through MAX_PLY has a clock annotation.
    node = pgn
    ply = 0
    missing_clock = False
    while node.variations and ply <= MAX_PLY:
        node = node.variations[0]
        if node.clock() is None:
            missing_clock = True
            break
        ply += 1
    if missing_clock:
        return [], {"reason": "missing_clock"}

    # Second pass: collect positions.
    board = pgn.board()
    clocks = {chess.WHITE: base_clock, chess.BLACK: base_clock}
    rows: list[Row] = []
    node = pgn
    ply = 0
    while node.variations:
        node = node.variations[0]
        move = node.move
        turn = board.turn
        general_ok = MIN_PLY <= ply <= MAX_PLY and clocks[chess.WHITE] >= MIN_CLOCK and clocks[chess.BLACK] >= MIN_CLOCK
        if turn == my_color and general_ok:
            if turn == chess.WHITE:
                fen, uci = board.fen(), move.uci()
            else:
                fen, uci = board.mirror().fen(), mirror_move(move).uci()
            rows.append(
                Row(
                    position_index=0,
                    fen=fen,
                    move=uci,
                    ply=ply,
                    clock_seconds=clocks[turn],
                    opponent_clock_seconds=clocks[not turn],
                    game_id=game_id,
                    played_at=played_at,
                    time_control=time_control,
                    active_elo=active_elo,
                    opponent_elo=opponent_elo,
                )
            )
        clock = node.clock()
        if clock is not None:
            clocks[turn] = clock
        board.push(move)
        ply += 1

    return rows, {"reason": "ok", "plies": ply}


def latest_rating(stats_path: Path, fallback: int) -> int:
    if not stats_path.exists():
        return fallback
    stats = json.loads(stats_path.read_text())
    preferred = ["chess_rapid", "chess_blitz", "chess_bullet", "chess_daily"]
    for key in preferred + sorted(k for k in stats if k.startswith("chess_")):
        block = stats.get(key)
        if isinstance(block, dict) and isinstance(block.get("last"), dict):
            return int(block["last"].get("rating", fallback))
    return fallback


def write_parquet(path: Path, rows: list[Row], player: str, elo: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    table = pa.table(
        {
            "player_id": pa.array([player] * len(rows), type=pa.string()),
            "player_elo": pa.array([elo] * len(rows), type=pa.int64()),
            "position_index": pa.array([row.position_index for row in rows], type=pa.int64()),
            "fen": pa.array([row.fen for row in rows], type=pa.string()),
            "move": pa.array([row.move for row in rows], type=pa.string()),
            "active_elo": pa.array([row.active_elo for row in rows], type=pa.int64()),
            "opponent_elo": pa.array([row.opponent_elo for row in rows], type=pa.int64()),
            "ply": pa.array([row.ply for row in rows], type=pa.int64()),
            "clock_seconds": pa.array([row.clock_seconds for row in rows], type=pa.float64()),
            "opponent_clock_seconds": pa.array([row.opponent_clock_seconds for row in rows], type=pa.float64()),
            "game_id": pa.array([row.game_id for row in rows], type=pa.string()),
            "played_at": pa.array([row.played_at for row in rows], type=pa.string()),
            "time_control": pa.array([row.time_control for row in rows], type=pa.string()),
        }
    )
    pq.write_table(table, path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("player", help="Chess.com username (case-insensitive)")
    parser.add_argument("--raw-dir", type=Path, required=True, help="Directory with archive JSON files")
    parser.add_argument("--out", type=Path, required=True, help="Output dataset directory")
    parser.add_argument("--holdout", type=int, default=400, help="Most recent positions held out as test split")
    parser.add_argument("--include-casual", action="store_true", help="Also include unrated standard games")
    parser.add_argument("--min-elo", type=int, default=0, help="Filter games below this rating (default 0)")
    parser.add_argument("--max-elo", type=int, default=9999, help="Filter games above this rating")
    args = parser.parse_args()

    player = args.player.lower()
    games: list[dict] = []
    for archive in sorted(args.raw_dir.glob("*.json")):
        if archive.name in {"profile.json", "stats.json"}:
            continue
        games.extend(json.loads(archive.read_text()).get("games", []))

    reasons: Counter[str] = Counter()
    kept_games: list[dict] = []
    all_rows: list[tuple[Row, dict]] = []

    # Sort chronologically (oldest first) so train is older games and test is recent.
    games.sort(key=lambda game: (int(game.get("end_time", 0)), str(game.get("url", ""))))
    for game in games:
        if not game.get("rated") and not args.include_casual:
            reasons["unrated"] += 1
            continue
        rows, info = process_game(game, player)
        if info["reason"] != "ok":
            reasons[info["reason"]] += 1
            continue
        if not rows:
            reasons["no_eligible_positions"] += 1
            continue
        rating = rows[0].active_elo
        if not (args.min_elo <= rating <= args.max_elo):
            reasons["elo_filter"] += 1
            continue
        reasons["kept"] += 1
        kept_games.append(game)
        all_rows.extend((row, {"url": row.game_id, "time_control": row.time_control}) for row in rows)

    if len(all_rows) <= args.holdout + 400:
        raise SystemExit(f"Not enough positions ({len(all_rows)}) for holdout {args.holdout}")

    indexed = [
        Row(
            position_index=index,
            fen=row.fen,
            move=row.move,
            ply=row.ply,
            clock_seconds=row.clock_seconds,
            opponent_clock_seconds=row.opponent_clock_seconds,
            game_id=row.game_id,
            played_at=row.played_at,
            time_control=row.time_control,
            active_elo=row.active_elo,
            opponent_elo=row.opponent_elo,
        )
        for index, (row, _) in enumerate(all_rows)
    ]
    train_rows = indexed[: -args.holdout]
    test_rows = indexed[-args.holdout :]

    elo = latest_rating(args.raw_dir / "stats.json", fallback=round(sum(r.active_elo for r in indexed) / len(indexed)))
    write_parquet(args.out / "train" / f"{player}.parquet", train_rows, player, elo)
    write_parquet(args.out / "test" / f"{player}.parquet", test_rows, player, elo)

    manifest = {
        "format": "chesstatic-bots/maia4all-v1",
        "players": [player],
        "player_elos": {player: elo},
        "metadata": {
            "source": "chess.com-public-api",
            "username": player,
            "rating": elo,
            "games_kept": len(kept_games),
            "positions_total": len(indexed),
            "positions_train": len(train_rows),
            "positions_test": len(test_rows),
            "holdout_positions": args.holdout,
            "include_casual": bool(args.include_casual),
            "first_position": indexed[0].played_at,
            "last_position": indexed[-1].played_at,
            "time_controls": dict(Counter(row.time_control for row in indexed)),
            "filters": {
                "min_ply": MIN_PLY,
                "max_ply": MAX_PLY,
                "min_clock_seconds": MIN_CLOCK,
            },
        },
        "splits": {
            "train": {"files": [{"file": f"train/{player}.parquet", "player_id": player}]},
            "test": {"files": [{"file": f"test/{player}.parquet", "player_id": player}]},
        },
    }
    (args.out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")

    summary = {
        "player": player,
        "rating": elo,
        "games_total": len(games),
        "games_kept": len(kept_games),
        "rows_total": len(indexed),
        "rows_train": len(train_rows),
        "rows_test": len(test_rows),
        "per_side": dict(Counter("white" if row.ply % 2 == 0 else "black" for row in indexed)),
        "reasons": dict(reasons),
        "splits_time_controls": {
            "train": dict(Counter(row.time_control for row in train_rows)),
            "test": dict(Counter(row.time_control for row in test_rows)),
        },
    }
    (args.out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
