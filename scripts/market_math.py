"""Pure market and pricing helpers. No network.

The trading app prices in site/js/pricing.js. These functions mirror the
decided formula so the data job and tests can check the same numbers.
"""

from __future__ import annotations

import math
from typing import Iterable, Optional, Sequence

# Premium as a fraction of notional: 0.4 * σ * sqrt(T/365) * 1.08
PREMIUM_COEFF = 0.4
MARGIN = 1.08
FEE_RATE = 0.002
RV_WINDOW = 90
PERIODS_PER_YEAR = 252
HISTORY_LIMIT = 160


def premium_rate(sigma: float, days: int) -> float:
    """Fraction of notional. days is the calendar tenor (15 or 30)."""
    if sigma <= 0 or days <= 0:
        raise ValueError("sigma and days must be positive")
    return PREMIUM_COEFF * sigma * math.sqrt(days / 365) * MARGIN


def fee_coins(notional: float) -> float:
    return FEE_RATE * notional


def realized_vol(
    closes: Sequence[float],
    window: int = RV_WINDOW,
    periods_per_year: int = PERIODS_PER_YEAR,
) -> Optional[float]:
    """Annualized sample stdev of the last `window` daily log returns.

    Returns None when there are fewer than two usable returns.
    """
    prices = []
    for raw in closes:
        if raw is None:
            continue
        price = float(raw)
        if price > 0 and math.isfinite(price):
            prices.append(price)
    rets = []
    for i in range(1, len(prices)):
        rets.append(math.log(prices[i] / prices[i - 1]))
    if len(rets) < 2:
        return None
    sample = rets[-window:]
    n = len(sample)
    mean = sum(sample) / n
    var = sum((r - mean) ** 2 for r in sample) / (n - 1)
    if var < 0 or not math.isfinite(var):
        return None
    return math.sqrt(var * periods_per_year)


def _valid_iv(iv) -> Optional[float]:
    try:
        value = float(iv)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(value):
        return None
    # Below 8% is treated as missing. yfinance often fills 0.00001–0.06
    # when the bid and ask are zero and its own solver gave up.
    if 0.08 <= value <= 3.0:
        return value
    return None


def norm_cdf(x: float) -> float:
    a1 = 0.254829592
    a2 = -0.284496736
    a3 = 1.421413741
    a4 = -1.453152027
    a5 = 1.061405429
    p = 0.3275911
    sign = -1.0 if x < 0 else 1.0
    t = 1.0 / (1.0 + p * abs(x) / math.sqrt(2.0))
    y = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * math.exp(-x * x / 2.0)
    return 0.5 * (1.0 + sign * y)


def bs_price(side: str, spot: float, strike: float, years: float, sigma: float, rate: float = 0.0) -> float:
    if spot <= 0 or strike <= 0:
        return 0.0
    if years <= 0 or sigma <= 0:
        if side == "call":
            return max(spot - strike, 0.0)
        return max(strike - spot, 0.0)
    sqrt_t = math.sqrt(years)
    d1 = (math.log(spot / strike) + (rate + 0.5 * sigma * sigma) * years) / (sigma * sqrt_t)
    d2 = d1 - sigma * sqrt_t
    df = math.exp(-rate * years)
    if side == "call":
        return spot * norm_cdf(d1) - strike * df * norm_cdf(d2)
    return strike * df * norm_cdf(-d2) - spot * norm_cdf(-d1)


def implied_vol(
    side: str,
    spot: float,
    strike: float,
    years: float,
    price: float,
    rate: float = 0.0,
) -> Optional[float]:
    """Black-Scholes IV with r=0, matching the simulator's mark."""
    if spot <= 0 or strike <= 0 or years <= 0 or price <= 0:
        return None
    if not all(math.isfinite(v) for v in (spot, strike, years, price)):
        return None
    intrinsic = max(spot - strike, 0.0) if side == "call" else max(strike - spot, 0.0)
    if price < intrinsic - 1e-8:
        return None
    lo, hi = 1e-4, 5.0
    if bs_price(side, spot, strike, years, hi, rate) < price:
        return None
    for _ in range(60):
        mid = (lo + hi) / 2.0
        if bs_price(side, spot, strike, years, mid, rate) > price:
            hi = mid
        else:
            lo = mid
    return _valid_iv((lo + hi) / 2.0)


def option_quote_price(bid, ask, last) -> Optional[float]:
    """Mid when both sides are quoted, otherwise the last trade."""
    try:
        bid_f = float(bid)
        ask_f = float(ask)
    except (TypeError, ValueError):
        bid_f = ask_f = float("nan")
    if math.isfinite(bid_f) and math.isfinite(ask_f) and bid_f > 0 and ask_f >= bid_f:
        return (bid_f + ask_f) / 2.0
    try:
        last_f = float(last)
    except (TypeError, ValueError):
        return None
    if math.isfinite(last_f) and last_f > 0:
        return last_f
    return None


def atm_iv_from_quotes(
    quotes: Iterable[dict],
    spot: float,
    years: float,
    moneyness: float = 0.08,
) -> Optional[dict]:
    """ATM IV by inverting call/put prices from an option chain.

    Each quote needs side ('call' or 'put'), strike, and bid/ask/last.
    Uses the strike closest to spot that produces a usable IV.
    """
    if spot is None or not math.isfinite(spot) or spot <= 0 or years <= 0:
        return None
    by_strike: dict[float, list] = {}
    for quote in quotes or []:
        try:
            strike = float(quote["strike"])
        except (KeyError, TypeError, ValueError):
            continue
        if not math.isfinite(strike) or strike <= 0:
            continue
        price = option_quote_price(quote.get("bid"), quote.get("ask"), quote.get("last"))
        if price is None:
            continue
        iv = implied_vol(str(quote.get("side")), spot, strike, years, price)
        if iv is None:
            continue
        try:
            volume = float(quote.get("volume") or 0)
        except (TypeError, ValueError):
            volume = 0.0
        kind = "mid"
        try:
            bid_f = float(quote.get("bid"))
            ask_f = float(quote.get("ask"))
            if not (bid_f > 0 and ask_f >= bid_f):
                kind = "last"
        except (TypeError, ValueError):
            kind = "last"
        by_strike.setdefault(strike, []).append({"iv": iv, "side": quote.get("side"), "kind": kind, "volume": volume})
    if not by_strike:
        return None

    def summarize(strike: float, parts: list) -> dict:
        iv = sum(part["iv"] for part in parts) / len(parts)
        kinds = sorted({part["kind"] for part in parts})
        return {
            "iv": iv,
            "strike": strike,
            "price_kind": "+".join(kinds),
            "sides": len(parts),
        }

    ranked = sorted(by_strike.items(), key=lambda item: abs(item[0] - spot))
    band = [item for item in ranked if abs(item[0] - spot) / spot <= moneyness]
    search = band or ranked[:5]
    strike, parts = search[0]
    return summarize(strike, parts)


def pick_atm_iv(
    call_ivs: Iterable[tuple],
    put_ivs: Iterable[tuple],
    spot: float,
    moneyness: float = 0.05,
) -> Optional[dict]:
    """Average valid call/put implied vol at the strike closest to spot.

    call_ivs and put_ivs are pairs of (strike, iv). IV outside [1%, 300%]
    is ignored. Prefer a strike within `moneyness` of spot; otherwise try
    the five closest strikes.
    """
    if spot is None or not math.isfinite(spot) or spot <= 0:
        return None
    by_strike: dict[float, dict] = {}
    for strike, iv in list(call_ivs or []):
        by_strike.setdefault(float(strike), {})["call"] = _valid_iv(iv)
    for strike, iv in list(put_ivs or []):
        by_strike.setdefault(float(strike), {})["put"] = _valid_iv(iv)
    if not by_strike:
        return None

    def average(sides: dict) -> Optional[float]:
        vals = [v for v in (sides.get("call"), sides.get("put")) if v is not None]
        if not vals:
            return None
        return sum(vals) / len(vals)

    ranked = sorted(by_strike.items(), key=lambda item: abs(item[0] - spot))
    band = [item for item in ranked if abs(item[0] - spot) / spot <= moneyness]
    search = band or ranked[:5]
    for strike, sides in search:
        iv = average(sides)
        if iv is not None:
            return {
                "iv": iv,
                "strike": strike,
                "call_iv": sides.get("call"),
                "put_iv": sides.get("put"),
            }
    return None


def trim_history(rows: Sequence[dict], limit: int = HISTORY_LIMIT) -> list[dict]:
    """Dedupe by date, sort ascending, keep the most recent `limit` closes."""
    by_date = {}
    for row in rows:
        date = str(row["date"])[:10]
        close = float(row["close"])
        if not math.isfinite(close) or close <= 0:
            continue
        by_date[date] = {"date": date, "close": round(close, 4)}
    ordered = [by_date[key] for key in sorted(by_date)]
    if limit > 0:
        ordered = ordered[-limit:]
    return ordered


# ---- trading sessions (used to keep partial daily bars out of settlement) ----

# US equities move to 23/5 trading from Sunday 2026-12-06 21:00 ET
# (= 2026-12-07T02:00:00Z): Sun 21:00 ET -> Fri 20:00 ET, daily 20:00-21:00 ET
# pause. Daily bars (and settlement) still use the regular 16:00 ET close.
# Keep in step with US_24H in site/js/pricing.js.
US_24H = {"enabled": True, "effective": "2026-12-07T02:00:00Z"}

SESSION_CLOSE = {
    # market: (IANA zone, close hour, close minute, open hour, open minute) - regular session
    "CN": ("Asia/Shanghai", 15, 0, 9, 30),
    "HK": ("Asia/Hong_Kong", 16, 0, 9, 30),
    "US": ("America/New_York", 16, 0, 9, 30),
}


def _holidays():
    import json
    from pathlib import Path

    path = Path(__file__).resolve().parents[1] / "site" / "data" / "holidays.json"
    return json.loads(path.read_text(encoding="utf-8"))


HOLIDAYS = _holidays()


def holiday_on(market: str, ymd: str):
    return (HOLIDAYS.get(market) or {}).get(ymd)


def is_full_holiday(market: str, ymd: str) -> bool:
    h = holiday_on(market, ymd)
    return bool(h and h.get("type") == "closed")


def is_trading_day(market: str, ymd: str) -> bool:
    from datetime import datetime

    dow = datetime.strptime(ymd, "%Y-%m-%d").weekday()  # Mon=0
    if dow >= 5:
        return False
    return not is_full_holiday(market, ymd)


def _add_days(ymd: str, days: int) -> str:
    from datetime import datetime, timedelta

    return (datetime.strptime(ymd, "%Y-%m-%d") + timedelta(days=days)).strftime("%Y-%m-%d")


def early_close_minutes(market: str, ymd: str):
    h = holiday_on(market, ymd)
    if not h or h.get("type") != "half" or not h.get("close"):
        return None
    hh, mm = h["close"].split(":")
    return int(hh) * 60 + int(mm)


def us_24h_active(now_utc) -> bool:
    from datetime import datetime, timezone

    eff = datetime.strptime(US_24H["effective"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    return bool(US_24H["enabled"]) and now_utc >= eff


def us_extended_open(now_utc) -> bool:
    """True inside the US 23/5 window (any of 夜盘/盘前/盘中/盘后) once it is active.

    Full holidays are closed until 21:00 ET, when the next day's night session may
    start if that next day is a trading day. Half days end the core session at
    13:00 ET, with a late session to 17:00 ET (NYSE early-close rule).
    """
    from zoneinfo import ZoneInfo

    if not us_24h_active(now_utc):
        return False
    et = now_utc.astimezone(ZoneInfo("America/New_York"))
    m = et.hour * 60 + et.minute
    wd = et.weekday()  # Mon=0 .. Sun=6
    ymd = et.strftime("%Y-%m-%d")
    tomorrow = _add_days(ymd, 1)
    night_ok = is_trading_day("US", tomorrow)
    today_closed = is_full_holiday("US", ymd)
    half = early_close_minutes("US", ymd)

    if today_closed:
        return night_ok and m >= 21 * 60
    if wd == 5:
        return False
    if wd == 6:
        return night_ok and m >= 21 * 60
    if 20 * 60 <= m < 21 * 60:
        return False
    if wd == 4 and m >= 20 * 60:
        return False
    if half is not None:
        late_end = 17 * 60  # 17:00 ET late session on early-close days
        if m >= late_end and m < 21 * 60:
            return False
        if m >= 21 * 60:
            return night_ok
        return True
    if m >= 21 * 60:
        return night_ok
    return True


def us_refresh_due(now_utc, grace_minutes: int = 20) -> bool:
    """Should the intraday US job run now? Regular session (+grace after the close),
    or anywhere in the 23/5 window once that is active."""
    from datetime import timedelta

    if us_extended_open(now_utc):
        return True
    if session_info("US", now_utc)["in_session"]:
        return True
    earlier = now_utc - timedelta(minutes=grace_minutes)
    return session_info("US", earlier)["in_session"]


def session_info(market: str, now_utc) -> dict:
    """Local trading date and whether today's regular session is still running or done.

    Weekends, official holidays and half-days are honoured. `now_utc` is aware.
    """
    from zoneinfo import ZoneInfo

    zone, ch, cm, oh, om = SESSION_CLOSE[market]
    local = now_utc.astimezone(ZoneInfo(zone))
    ymd = local.strftime("%Y-%m-%d")
    minutes = local.hour * 60 + local.minute
    weekday = local.weekday() < 5
    half = early_close_minutes(market, ymd)
    if half is not None:
        ch, cm = divmod(half, 60)
    holiday = is_full_holiday(market, ymd)
    opened = weekday and (not holiday) and minutes >= oh * 60 + om
    closed = (not weekday) or holiday or minutes >= ch * 60 + cm
    return {
        "local_date": ymd,
        "in_session": opened and not closed,
        "closed_for_day": closed,
        "holiday": holiday_on(market, ymd),
    }


def split_partial(history: Sequence[dict], market: str, now_utc):
    """Split off today's still-forming daily bar.

    Returns (completed_rows, partial_row_or_None). A bar dated today in the
    market's own zone counts as partial until that day's close.
    """
    rows = list(history)
    if not rows:
        return rows, None
    info = session_info(market, now_utc)
    last = rows[-1]
    if last["date"] == info["local_date"] and not info["closed_for_day"]:
        return rows[:-1], last
    return rows, None
