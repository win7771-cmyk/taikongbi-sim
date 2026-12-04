#!/usr/bin/env python3
"""Refresh site/data/market.json from Yahoo Finance via yfinance.

Individual stocks only (A股、港股、美股 incl. 中概股 ADRs); no ETFs or index
options. US names use the ATM implied vol from option_chain when it looks
usable. A-share and HK stocks, and any US name whose option chain fails, use
90-trading-day realized vol and are labeled as such. Prices are local-market
numbers used 1:1 as 太空币 (no FX conversion), so no currency is stored.

While a market is open, today's still-forming daily bar is kept out of
`history` (settlement and realized vol use completed closes only) and the
latest 1-minute price is used as `price` (`price_kind` = "live",
`price_time` = UTC time of that bar).

Run from the repo root:

    python3 scripts/refresh_market.py                 # all markets
    python3 scripts/refresh_market.py --markets US    # US only (intraday)
"""

from __future__ import annotations

import json
import sys
import time
import traceback
from datetime import date, datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import market_math

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUT = ROOT / "site" / "data" / "market.json"

# Individual stocks only: no ETFs, no index options.
# Prices are shown and settled 1:1 in 太空币 (no FX). `en` is a search alias;
# `group` = "ADR" marks US-listed China ADRs (中概股).
UNDERLYINGS = [
    {"symbol": "600519.SS", "name": "贵州茅台", "en": "Kweichow Moutai", "market": "CN", "use_iv": False},
    {"symbol": "300750.SZ", "name": "宁德时代", "en": "CATL", "market": "CN", "use_iv": False},
    {"symbol": "600036.SS", "name": "招商银行", "en": "China Merchants Bank", "market": "CN", "use_iv": False},
    {"symbol": "002594.SZ", "name": "比亚迪", "en": "BYD", "market": "CN", "use_iv": False},
    {"symbol": "601318.SS", "name": "中国平安", "en": "Ping An", "market": "CN", "use_iv": False},
    {"symbol": "000858.SZ", "name": "五粮液", "en": "Wuliangye", "market": "CN", "use_iv": False},
    {"symbol": "601899.SS", "name": "紫金矿业", "en": "Zijin Mining", "market": "CN", "use_iv": False},
    {"symbol": "600900.SS", "name": "长江电力", "en": "Yangtze Power", "market": "CN", "use_iv": False},
    {"symbol": "000333.SZ", "name": "美的集团", "en": "Midea", "market": "CN", "use_iv": False},
    {"symbol": "601398.SS", "name": "工商银行", "en": "ICBC", "market": "CN", "use_iv": False},
    {"symbol": "600276.SS", "name": "恒瑞医药", "en": "Hengrui", "market": "CN", "use_iv": False},
    {"symbol": "002415.SZ", "name": "海康威视", "en": "Hikvision", "market": "CN", "use_iv": False},
    {"symbol": "300059.SZ", "name": "东方财富", "en": "East Money", "market": "CN", "use_iv": False},
    {"symbol": "688981.SS", "name": "中芯国际", "en": "SMIC", "market": "CN", "use_iv": False},
    {"symbol": "601012.SS", "name": "隆基绿能", "en": "LONGi", "market": "CN", "use_iv": False},
    {"symbol": "0700.HK", "name": "腾讯控股", "en": "Tencent", "market": "HK", "use_iv": False},
    {"symbol": "9988.HK", "name": "阿里巴巴", "en": "Alibaba", "market": "HK", "use_iv": False},
    {"symbol": "3690.HK", "name": "美团", "en": "Meituan", "market": "HK", "use_iv": False},
    {"symbol": "1810.HK", "name": "小米集团", "en": "Xiaomi", "market": "HK", "use_iv": False},
    {"symbol": "1211.HK", "name": "比亚迪股份", "en": "BYD", "market": "HK", "use_iv": False},
    {"symbol": "9618.HK", "name": "京东集团", "en": "JD.com", "market": "HK", "use_iv": False},
    {"symbol": "1299.HK", "name": "友邦保险", "en": "AIA", "market": "HK", "use_iv": False},
    {"symbol": "0005.HK", "name": "汇丰控股", "en": "HSBC", "market": "HK", "use_iv": False},
    {"symbol": "0941.HK", "name": "中国移动", "en": "China Mobile", "market": "HK", "use_iv": False},
    {"symbol": "2318.HK", "name": "中国平安", "en": "Ping An", "market": "HK", "use_iv": False},
    {"symbol": "9999.HK", "name": "网易", "en": "NetEase", "market": "HK", "use_iv": False},
    {"symbol": "1024.HK", "name": "快手", "en": "Kuaishou", "market": "HK", "use_iv": False},
    {"symbol": "0388.HK", "name": "香港交易所", "en": "HKEX", "market": "HK", "use_iv": False},
    {"symbol": "9888.HK", "name": "百度集团", "en": "Baidu", "market": "HK", "use_iv": False},
    {"symbol": "2015.HK", "name": "理想汽车", "en": "Li Auto", "market": "HK", "use_iv": False},
    {"symbol": "AAPL", "name": "苹果", "en": "Apple", "market": "US", "use_iv": True},
    {"symbol": "NVDA", "name": "英伟达", "en": "NVIDIA", "market": "US", "use_iv": True},
    {"symbol": "TSLA", "name": "特斯拉", "en": "Tesla", "market": "US", "use_iv": True},
    {"symbol": "MSFT", "name": "微软", "en": "Microsoft", "market": "US", "use_iv": True},
    {"symbol": "AMZN", "name": "亚马逊", "en": "Amazon", "market": "US", "use_iv": True},
    {"symbol": "META", "name": "Meta", "en": "Meta Platforms Facebook", "market": "US", "use_iv": True},
    {"symbol": "GOOGL", "name": "谷歌", "en": "Alphabet Google", "market": "US", "use_iv": True},
    {"symbol": "AMD", "name": "超威半导体", "en": "AMD Advanced Micro Devices", "market": "US", "use_iv": True},
    {"symbol": "BABA", "name": "阿里巴巴", "en": "Alibaba", "market": "US", "use_iv": True, "group": "ADR"},
    {"symbol": "PDD", "name": "拼多多", "en": "PDD Holdings Pinduoduo Temu", "market": "US", "use_iv": True, "group": "ADR"},
    {"symbol": "JD", "name": "京东", "en": "JD.com", "market": "US", "use_iv": True, "group": "ADR"},
    {"symbol": "BIDU", "name": "百度", "en": "Baidu", "market": "US", "use_iv": True, "group": "ADR"},
    {"symbol": "NIO", "name": "蔚来", "en": "NIO", "market": "US", "use_iv": True, "group": "ADR"},
    {"symbol": "LI", "name": "理想汽车", "en": "Li Auto", "market": "US", "use_iv": True, "group": "ADR"},
    {"symbol": "XPEV", "name": "小鹏汽车", "en": "XPeng", "market": "US", "use_iv": True, "group": "ADR"},
]


def load_previous(path: Path) -> dict:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return {}
    return {item["symbol"]: item for item in data.get("underlyings", []) if "symbol" in item}


def fetch_history(symbol: str):
    import yfinance as yf

    last_error = None
    for attempt in range(3):
        try:
            ticker = yf.Ticker(symbol)
            hist = ticker.history(period="1y", interval="1d", auto_adjust=True, actions=False)
            if hist is None or getattr(hist, "empty", True):
                raise RuntimeError("empty history")
            return hist
        except Exception as exc:  # noqa: BLE001 - retry network/Yahoo failures
            last_error = exc
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"{symbol} history failed: {last_error}")


def rows_from_frame(hist) -> list[dict]:
    rows = []
    for ts, row in hist.iterrows():
        close = row["Close"] if "Close" in row else None
        try:
            close = float(close)
        except (TypeError, ValueError):
            continue
        if ts is None:
            continue
        date_text = ts.strftime("%Y-%m-%d")
        rows.append({"date": date_text, "close": close})
    return market_math.trim_history(rows)


def fetch_atm_iv(symbol: str, spot: float):
    last_error = None
    for attempt in range(3):
        try:
            return fetch_atm_iv_once(symbol, spot)
        except Exception as exc:  # noqa: BLE001
            last_error = exc
            print(f"  iv attempt {attempt + 1} failed: {exc}")
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(last_error)


def fetch_atm_iv_once(symbol: str, spot: float):
    import yfinance as yf

    ticker = yf.Ticker(symbol)
    try:
        expiries = list(ticker.options or [])
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"iv list failed: {exc}") from exc
    today = date.today()
    best = None
    best_score = None
    for expiry in expiries:
        try:
            expiry_date = datetime.strptime(expiry, "%Y-%m-%d").date()
        except ValueError:
            continue
        days = (expiry_date - today).days
        if days < 7 or days > 80:
            continue
        score = abs(days - 30)
        if best_score is None or score < best_score:
            best_score = score
            best = expiry
    if best is None:
        print("  no option expiry between 7 and 80 days")
        return None
    try:
        chain = ticker.option_chain(best)
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"option_chain failed: {exc}") from exc

    expiry_date = datetime.strptime(best, "%Y-%m-%d").date()
    years = max((expiry_date - today).days, 1) / 365.0

    def quote_rows(frame, side: str):
        rows = []
        if frame is None or getattr(frame, "empty", True):
            return rows
        for rec in frame.itertuples(index=False):
            rows.append({
                "side": side,
                "strike": getattr(rec, "strike", None),
                "bid": getattr(rec, "bid", None),
                "ask": getattr(rec, "ask", None),
                "last": getattr(rec, "lastPrice", None),
                "volume": getattr(rec, "volume", None),
                "vendor_iv": getattr(rec, "impliedVolatility", None),
            })
        return rows

    quotes = quote_rows(chain.calls, "call") + quote_rows(chain.puts, "put")
    picked = market_math.atm_iv_from_quotes(quotes, spot, years)
    if picked:
        picked["expiry"] = best
        picked["method"] = "bs-invert"
        return picked

    # Vendor IV is only a fallback. With a zero bid/ask it is often a tiny placeholder.
    call_ivs = [(row["strike"], row["vendor_iv"]) for row in quotes if row["side"] == "call"]
    put_ivs = [(row["strike"], row["vendor_iv"]) for row in quotes if row["side"] == "put"]
    vendor = market_math.pick_atm_iv(call_ivs, put_ivs, spot)
    if not vendor:
        print(f"  no usable ATM IV on {best}")
        return None
    vendor["expiry"] = best
    vendor["method"] = "vendor"
    vendor["price_kind"] = "impliedVolatility"
    return vendor


def fetch_intraday(symbol: str, prepost: bool = False):
    """Latest 1-minute bar today: (price, utc_iso) or None."""
    import yfinance as yf

    for attempt in range(2):
        try:
            frame = yf.Ticker(symbol).history(period="1d", interval="1m", prepost=prepost, auto_adjust=True, actions=False)
            if frame is None or getattr(frame, "empty", True):
                return None
            frame = frame.dropna(subset=["Close"])
            if frame.empty:
                return None
            ts = frame.index[-1]
            price = float(frame["Close"].iloc[-1])
            if not price > 0:
                return None
            return price, ts.tz_convert("UTC").strftime("%Y-%m-%dT%H:%M:%SZ")
        except Exception as exc:  # noqa: BLE001
            print(f"  intraday attempt {attempt + 1} failed: {exc}")
            time.sleep(1.5)
    return None


def us_close_utc(day: str) -> str:
    from zoneinfo import ZoneInfo

    local = datetime.strptime(day, "%Y-%m-%d").replace(hour=16, tzinfo=ZoneInfo("America/New_York"))
    return local.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def build_symbol(meta: dict, previous: dict | None, now_utc=None) -> dict:
    symbol = meta["symbol"]
    print(f"fetch {symbol}")
    now_utc = now_utc or datetime.now(timezone.utc)
    hist = fetch_history(symbol)
    rows = rows_from_frame(hist)
    # Today's daily bar is still forming while the market is open. Keep it out of
    # `history` (used for settlement and realized vol) and use it only as the live price.
    history, partial = market_math.split_partial(rows, meta["market"], now_utc)
    if len(history) < 10:
        raise RuntimeError(f"{symbol} returned only {len(history)} closes")
    price_kind = "close"
    price_time = None
    if partial:
        price = partial["close"]
        price_kind = "live"
        live = fetch_intraday(symbol, prepost=False)
        if live:
            price, price_time = live
        prev_close = history[-1]["close"]
    else:
        price = history[-1]["close"]
        prev_close = history[-2]["close"] if len(history) > 1 else None
        if meta["market"] == "US" and market_math.us_extended_open(now_utc):
            # 23/5: outside the regular session use the latest extended-hours trade
            # if it is newer than the last regular close (16:00 ET on that date).
            live = fetch_intraday(symbol, prepost=True)
            if live and live[1] > us_close_utc(history[-1]["date"]):
                price, price_time = live
                price_kind = "live"
                prev_close = history[-1]["close"]
    closes = [row["close"] for row in history]
    rv = market_math.realized_vol(closes, market_math.RV_WINDOW)
    iv_info = None
    iv_error = None
    if meta["use_iv"]:
        try:
            iv_info = fetch_atm_iv(symbol, price)
        except Exception as exc:  # noqa: BLE001
            iv_error = str(exc)
            print(f"  iv error: {exc}")
    if iv_info and iv_info.get("iv"):
        sigma = iv_info["iv"]
        source = "iv"
        label = "隐含波动率"
        if iv_info.get("method") == "vendor":
            note = (
                f"期权链 {iv_info['expiry']} 行权价 {iv_info['strike']:.4g} "
                "平值隐含波动率"
            )
        else:
            kind = iv_info.get("price_kind") or "last"
            if kind == "mid":
                how = "买卖中间价"
            elif kind == "last":
                how = "最新价"
            else:
                how = "报价"
            note = (
                f"期权链 {iv_info['expiry']} 行权价 {iv_info['strike']:.4g} "
                f"平值隐含波动率（用{how}、利率按 0 反推）"
            )
    else:
        if rv is None:
            raise RuntimeError(f"{symbol} has no implied vol and no realized vol")
        sigma = rv
        source = "rv"
        label = "90日已实现波动率"
        if meta["use_iv"]:
            note = "隐含波动率不可用，改用90个交易日已实现波动率（年化 √252）"
        else:
            note = "90个交易日已实现波动率（年化 √252）"
    payload = {
        "symbol": symbol,
        "name": meta["name"],
        "en": meta.get("en", ""),
        "market": meta["market"],
        "group": meta.get("group", ""),
        "price": round(price, 4),
        "prev_close": None if prev_close is None else round(prev_close, 4),
        "as_of": history[-1]["date"],
        "price_kind": price_kind,
        "price_time": price_time or now_utc.strftime("%Y-%m-%dT%H:%M:%SZ") if price_kind == "live" else None,
        "sigma": round(float(sigma), 6),
        "sigma_source": source,
        "sigma_label": label,
        "sigma_note": note,
        "iv": None if not iv_info else round(float(iv_info["iv"]), 6),
        "iv_expiry": None if not iv_info else iv_info.get("expiry"),
        "iv_strike": None if not iv_info else round(float(iv_info["strike"]), 4),
        "rv90": None if rv is None else round(float(rv), 6),
        "rv_window": market_math.RV_WINDOW,
        "warning": iv_error,
        "stale": False,
        "history": history,
    }
    rate15 = market_math.premium_rate(payload["sigma"], 15)
    rate30 = market_math.premium_rate(payload["sigma"], 30)
    print(
        f"  {payload['as_of']} price={payload['price']} "
        f"sigma={payload['sigma']:.4f} {source} "
        f"15d={rate15 * 100:.2f}% 30d={rate30 * 100:.2f}%"
    )
    return payload


def stale_copy(previous: dict, error: str) -> dict:
    kept = dict(previous)
    kept["stale"] = True
    kept["warning"] = error
    print(f"  keep previous snapshot ({kept.get('as_of')})")
    return kept


def refresh(path: Path = DEFAULT_OUT, markets: set[str] | None = None) -> dict:
    """Refresh every symbol, or only those in `markets` (e.g. {"US"}).

    Symbols outside `markets` are copied unchanged from the existing file.
    """
    previous = load_previous(path)
    underlyings = []
    failures = []
    now_utc = datetime.now(timezone.utc)
    for meta in UNDERLYINGS:
        if markets and meta["market"] not in markets and meta["symbol"] in previous:
            underlyings.append(previous[meta["symbol"]])
            continue
        try:
            underlyings.append(build_symbol(meta, previous.get(meta["symbol"]), now_utc))
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            failures.append(meta["symbol"])
            old = previous.get(meta["symbol"])
            if old:
                underlyings.append(stale_copy(old, str(exc)))
            else:
                print(f"  no previous data for {meta['symbol']}", file=sys.stderr)
        time.sleep(0.4)

    if len(underlyings) != len(UNDERLYINGS):
        missing = [m["symbol"] for m in UNDERLYINGS if m["symbol"] not in {u["symbol"] for u in underlyings}]
        raise SystemExit(f"refusing to write incomplete market.json, missing {missing}")

    fresh = [
        u for u in underlyings
        if not u.get("stale") and (not markets or u.get("market") in markets)
    ]
    if not fresh:
        raise SystemExit("every symbol failed and nothing new was written")

    old_meta = {}
    if path.exists():
        try:
            old_doc = json.loads(path.read_text(encoding="utf-8"))
            old_meta = old_doc.get("market_updated_at") or {
                m: old_doc.get("updated_at") for m in ("CN", "HK", "US") if old_doc.get("updated_at")
            }
        except json.JSONDecodeError:
            old_meta = {}
    stamp = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
    market_updated = dict(old_meta)
    for m in (markets or {"CN", "HK", "US"}):
        market_updated[m] = stamp
    payload = {
        "updated_at": stamp,
        "market_updated_at": market_updated,
        "note": (
            "Play-money snapshot for the 太空币 simulator. "
            "sigma is annualized. iv = ATM implied vol from yfinance option_chain. "
            "rv = 90-trading-day realized vol (sample stdev of log returns × sqrt(252))."
        ),
        "failures": failures,
        "underlyings": underlyings,
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(path)
    print(f"wrote {path} ({len(fresh)} fresh, {len(failures)} failed)")
    return payload


def main() -> None:
    try:
        import yfinance as yf

        yf.set_tz_cache_location("/tmp/yf-cache")
    except Exception:
        pass
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", nargs="?", default=str(DEFAULT_OUT))
    parser.add_argument("--markets", default="", help="comma list, e.g. US; default all")
    args = parser.parse_args()
    markets = {m.strip().upper() for m in args.markets.split(",") if m.strip()} or None
    refresh(Path(args.out), markets)


if __name__ == "__main__":
    main()
