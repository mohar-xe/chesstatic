#!/usr/bin/env python3
"""Download a Chess.com member's public games, profile and stats.

Uses the official Chess.com Published-Data API (no scraping). Only fetch games
of friends who have agreed to have a bot trained on their play.

Usage:
    python scripts/fetch_chesscom.py asta579 --out data/asta579
"""

from __future__ import annotations

import argparse
import json
import time
import urllib.request
from pathlib import Path

UA = "ChesstaticBots/0.1 (https://chesstatic.mohar7.workers.dev)"
API = "https://api.chess.com/pub"


def get_json(url: str) -> dict:
    request = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("username", help="Chess.com username (case-insensitive)")
    parser.add_argument("--out", type=Path, required=True, help="Output directory")
    parser.add_argument("--sleep", type=float, default=1.0, help="Delay between archive requests")
    args = parser.parse_args()

    username = args.username.lower()
    raw = args.out / "raw"
    raw.mkdir(parents=True, exist_ok=True)

    profile = get_json(f"{API}/player/{username}")
    stats = get_json(f"{API}/player/{username}/stats")
    archives = get_json(f"{API}/player/{username}/games/archives").get("archives", [])
    (raw / "profile.json").write_text(json.dumps(profile, indent=2) + "\n")
    (raw / "stats.json").write_text(json.dumps(stats, indent=2) + "\n")

    total = 0
    for index, url in enumerate(archives):
        month = "/".join(url.rstrip("/").split("/")[-2:])
        destination = raw / f"{month.replace('/', '-')}.json"
        if destination.exists():
            data = json.loads(destination.read_text())
        else:
            data = get_json(url)
            destination.write_text(json.dumps(data))
            time.sleep(args.sleep)
        count = len(data.get("games", []))
        total += count
        print(f"{month}: {count} games" + (" (cached)" if destination.exists() else ""))
        if index == len(archives) - 1:
            break

    print(f"Fetched {total} games across {len(archives)} months into {raw}")


if __name__ == "__main__":
    main()
