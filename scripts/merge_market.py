#!/usr/bin/env python3
"""Keep newer per-market quotes from the published market.json.

The US intraday job publishes straight to gh-pages without committing to main,
so a plain site deploy from main would roll US prices back. This copies any
market whose `market_updated_at` is newer in the published file into main's
file before deploying.

    python3 scripts/merge_market.py PUBLISHED.json site/data/market.json
"""
import json
import sys


def merge(published: dict, current: dict) -> list[str]:
    pub_t = published.get("market_updated_at") or {}
    cur_t = current.setdefault("market_updated_at", {})
    taken = []
    for market, stamp in pub_t.items():
        if stamp and stamp > (cur_t.get(market) or ""):
            pub_rows = {u["symbol"]: u for u in published.get("underlyings", []) if u.get("market") == market}
            current["underlyings"] = [
                pub_rows.get(u["symbol"], u) if u.get("market") == market else u
                for u in current.get("underlyings", [])
            ]
            cur_t[market] = stamp
            taken.append(market)
    if taken:
        current["updated_at"] = max(cur_t.values())
    return taken


def main() -> int:
    try:
        published = json.load(open(sys.argv[1], encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"no published file to merge: {exc}")
        return 0
    path = sys.argv[2]
    current = json.load(open(path, encoding="utf-8"))
    taken = merge(published, current)
    if taken:
        json.dump(current, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print("kept newer published quotes for:", ", ".join(taken) or "none")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
