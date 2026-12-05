#!/usr/bin/env python3
"""Write site/*.png home-screen icons from the committed base64 payload."""
from __future__ import annotations

import base64
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PAYLOAD = ROOT / "scripts" / "icon-pngs.b64.json"
SITE = ROOT / "site"
NAMES = ("apple-touch-icon.png", "icon-192.png", "icon-512.png")


def main() -> None:
    data = json.loads(PAYLOAD.read_text())
    SITE.mkdir(exist_ok=True)
    for name in NAMES:
        raw = base64.b64decode(data[name])
        if raw[:8] != b"\x89PNG\r\n\x1a\n":
            raise SystemExit(f"{name} is not a PNG")
        dest = SITE / name
        dest.write_bytes(raw)
        print(f"wrote {dest} ({len(raw)} bytes)")


if __name__ == "__main__":
    main()
