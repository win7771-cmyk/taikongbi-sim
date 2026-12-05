#!/usr/bin/env python3
"""Fail (exit 1) when a published market.json snapshot is stale during open hours.

Intended for a low-frequency GitHub Actions check so the owner gets one visible
failed run (and the default Actions email) rather than a flurry of alerts.
Thresholds are deliberately looser than the 15-minute US refresh:
  US, while that market is trading: 40 minutes
  CN / HK, while that market is trading: 6 hours (the full refresh is 4-hourly)

Holidays and weekends are not treated as open, so they never fail this check.
"""
from __future__ import annotations

import json
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import market_math  # noqa: E402

LIVE_URL = "https://win7771-cmyk.github.io/taikongbi-sim/data/market.json"
THRESHOLDS = {"US": 40 * 60, "CN": 6 * 3600, "HK": 6 * 3600}


def parse_iso(text: str | None):
    if not text:
        return None
    try:
        return datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def load_payload(path: str | None):
    if path:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    req = urllib.request.Request(LIVE_URL + "?t=" + datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S"),
                                 headers={"User-Agent": "taikongbi-stale-check"})
    with urllib.request.urlopen(req, timeout=20) as res:
        return json.loads(res.read().decode("utf-8"))


def staleness(payload: dict, now=None):
    now = now or datetime.now(timezone.utc)
    stamps = payload.get("market_updated_at") or {}
    fallback = payload.get("updated_at")
    problems = []
    for market, limit in THRESHOLDS.items():
        if market == "US":
            open_now = market_math.us_refresh_due(now, grace_minutes=0)
        else:
            open_now = market_math.session_info(market, now)["in_session"]
        if not open_now:
            continue
        stamp = parse_iso(stamps.get(market) or fallback)
        if stamp is None:
            problems.append(f"{market}: no updated_at")
            continue
        age = (now - stamp).total_seconds()
        if age > limit:
            problems.append(f"{market}: snapshot {stamp.strftime('%Y-%m-%dT%H:%M:%SZ')} is {int(age/60)} min old (limit {int(limit/60)} min) while the market is open")
    return problems


def main() -> int:
    path = sys.argv[1] if len(sys.argv) > 1 else None
    payload = load_payload(path)
    problems = staleness(payload)
    if problems:
        print("STALE:", "; ".join(problems))
        return 1
    print("ok: no open market has a stale snapshot")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
