"""Pricing formula, realized vol, and repo checks. No network."""

from __future__ import annotations

import math
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import market_math  # noqa: E402


class PremiumFormulaTest(unittest.TestCase):
    def test_aapl_style_15_day_is_about_2_1_percent(self):
        sigma = 0.24
        rate = market_math.premium_rate(sigma, 15)
        expected = 0.4 * sigma * math.sqrt(15 / 365) * 1.08
        self.assertEqual(rate, expected)
        self.assertEqual(round(rate * 100, 2), 2.10)
        self.assertGreater(rate, 0.0205)
        self.assertLess(rate, 0.0215)

    def test_30_day_scales_with_sqrt_time(self):
        sigma = 0.24
        rate = market_math.premium_rate(sigma, 30)
        expected = 0.4 * sigma * math.sqrt(30 / 365) * 1.08
        self.assertEqual(rate, expected)
        self.assertAlmostEqual(rate / market_math.premium_rate(sigma, 15), math.sqrt(2), places=10)

    def test_fee_is_20_bps_of_notional(self):
        self.assertEqual(market_math.FEE_RATE, 0.002)
        self.assertEqual(market_math.fee_coins(10000), 20)

    def test_margin_is_eight_percent(self):
        self.assertEqual(market_math.MARGIN, 1.08)
        self.assertEqual(market_math.PREMIUM_COEFF, 0.4)


class RealizedVolTest(unittest.TestCase):
    def test_flat_returns_are_zero_vol(self):
        closes = [100 * math.exp(0.01 * i) for i in range(40)]
        self.assertAlmostEqual(market_math.realized_vol(closes), 0.0, places=12)

    def test_known_alternating_returns(self):
        a = 0.01
        rets = [a if i % 2 == 0 else -a for i in range(90)]
        price = 100.0
        closes = [price]
        for r in rets:
            price *= math.exp(r)
            closes.append(price)
        vol = market_math.realized_vol(closes, window=90)
        var = (90 * a * a) / 89
        expected = math.sqrt(var * 252)
        self.assertAlmostEqual(vol, expected, places=12)

    def test_uses_only_the_last_window(self):
        calm = [100.0] * 50
        jumpy = [100.0]
        price = 100.0
        for i in range(90):
            price *= math.exp(0.02 if i % 2 == 0 else -0.02)
            jumpy.append(price)
        vol = market_math.realized_vol(calm + jumpy[1:], window=90)
        only = market_math.realized_vol(jumpy, window=90)
        self.assertAlmostEqual(vol, only, places=12)

    def test_too_short_is_none(self):
        self.assertIsNone(market_math.realized_vol([100.0, 101.0]))


class ImpliedVolTest(unittest.TestCase):
    def test_roundtrip_atm_call(self):
        sigma = 0.24
        years = 30 / 365
        price = market_math.bs_price("call", 100, 100, years, sigma)
        iv = market_math.implied_vol("call", 100, 100, years, price)
        self.assertAlmostEqual(iv, sigma, places=3)

    def test_below_intrinsic_is_rejected(self):
        self.assertIsNone(market_math.implied_vol("call", 110, 100, 30 / 365, 1))

    def test_placeholder_vendor_iv_is_rejected(self):
        self.assertIsNone(market_math._valid_iv(0.015625))
        self.assertIsNone(market_math._valid_iv(0.00001))

    def test_atm_iv_from_last_prices(self):
        years = 27 / 365
        spot = 346.85
        strike = 345.0
        sigma = 0.28
        call = market_math.bs_price("call", spot, strike, years, sigma)
        put = market_math.bs_price("put", spot, strike, years, sigma)
        picked = market_math.atm_iv_from_quotes(
            [
                {"side": "call", "strike": strike, "bid": 0, "ask": 0, "last": call, "volume": 10},
                {"side": "put", "strike": strike, "bid": 0, "ask": 0, "last": put, "volume": 8},
                {"side": "call", "strike": 200, "bid": 0, "ask": 0, "last": 150, "volume": 1},
            ],
            spot,
            years,
        )
        self.assertEqual(picked["strike"], strike)
        self.assertAlmostEqual(picked["iv"], sigma, places=2)
        self.assertEqual(picked["price_kind"], "last")


class AtmIvTest(unittest.TestCase):
    def test_averages_call_and_put_at_the_nearest_strike(self):
        calls = [(90, 0.5), (100, 0.20), (110, 0.4)]
        puts = [(90, 0.55), (100, 0.22), (110, 0.41)]
        picked = market_math.pick_atm_iv(calls, puts, spot=100)
        self.assertEqual(picked["strike"], 100)
        self.assertAlmostEqual(picked["iv"], 0.21)

    def test_skips_degenerate_iv_and_stays_near_the_money(self):
        calls = [(100, 0.0), (102, 0.25)]
        puts = [(100, None), (102, 0.27)]
        picked = market_math.pick_atm_iv(calls, puts, spot=100)
        self.assertEqual(picked["strike"], 102)
        self.assertAlmostEqual(picked["iv"], 0.26)

    def test_rejects_empty_chain(self):
        self.assertIsNone(market_math.pick_atm_iv([], [], spot=100))
        self.assertIsNone(market_math.pick_atm_iv([(100, 0.2)], [], spot=0))


class HistoryTrimTest(unittest.TestCase):
    def test_dedupes_sorts_and_limits(self):
        rows = [
            {"date": "2026-01-03", "close": 10},
            {"date": "2026-01-01", "close": 9},
            {"date": "2026-01-03", "close": 11},
            {"date": "2026-01-02", "close": 0},
        ]
        out = market_math.trim_history(rows, limit=2)
        self.assertEqual([row["date"] for row in out], ["2026-01-01", "2026-01-03"])
        self.assertEqual(out[-1]["close"], 11)


class SessionTest(unittest.TestCase):
    def utc(self, text):
        from datetime import datetime, timezone

        return datetime.strptime(text, "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc)

    def test_us_partial_bar_dropped_during_session(self):
        rows = [{"date": "2026-12-03", "close": 100.0}, {"date": "2026-12-04", "close": 101.0}]
        # 2026-12-04 15:00 UTC = 10:00 New York (EST): session running.
        done, partial = market_math.split_partial(rows, "US", self.utc("2026-12-04 15:00"))
        self.assertEqual([r["date"] for r in done], ["2026-12-03"])
        self.assertEqual(partial["close"], 101.0)
        self.assertTrue(market_math.session_info("US", self.utc("2026-12-04 15:00"))["in_session"])

    def test_us_bar_kept_after_close(self):
        rows = [{"date": "2026-12-03", "close": 100.0}, {"date": "2026-12-04", "close": 101.0}]
        done, partial = market_math.split_partial(rows, "US", self.utc("2026-12-04 21:05"))
        self.assertIsNone(partial)
        self.assertEqual(len(done), 2)

    def test_us_summer_session(self):
        # 2026-07-06 13:45 UTC = 09:45 EDT
        self.assertTrue(market_math.session_info("US", self.utc("2026-07-06 13:45"))["in_session"])
        self.assertFalse(market_math.session_info("US", self.utc("2026-07-06 13:15"))["in_session"])

    def test_cn_lunch_still_partial_and_after_close_kept(self):
        rows = [{"date": "2026-12-03", "close": 10.0}, {"date": "2026-12-04", "close": 10.5}]
        _, partial = market_math.split_partial(rows, "CN", self.utc("2026-12-04 04:00"))  # 12:00 Beijing
        self.assertIsNotNone(partial)
        _, partial = market_math.split_partial(rows, "CN", self.utc("2026-12-04 07:01"))  # 15:01 Beijing
        self.assertIsNone(partial)

    def test_weekend_keeps_friday_bar(self):
        rows = [{"date": "2026-12-04", "close": 101.0}]
        done, partial = market_math.split_partial(rows, "HK", self.utc("2026-12-05 03:00"))
        self.assertIsNone(partial)
        self.assertEqual(len(done), 1)


class Us23x5Test(unittest.TestCase):
    def utc(self, text):
        from datetime import datetime, timezone

        return datetime.strptime(text, "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc)

    def test_effective_date(self):
        self.assertEqual(market_math.US_24H["effective"], "2026-12-07T02:00:00Z")
        self.assertFalse(market_math.us_extended_open(self.utc("2026-12-07 01:59")))
        self.assertTrue(market_math.us_extended_open(self.utc("2026-12-07 02:00")))

    def test_window(self):
        self.assertFalse(market_math.us_extended_open(self.utc("2026-12-08 01:30")))  # Mon 20:30 ET pause
        self.assertTrue(market_math.us_extended_open(self.utc("2026-12-08 10:00")))   # Tue 05:00 ET
        self.assertFalse(market_math.us_extended_open(self.utc("2026-12-12 01:30")))  # Fri 20:30 ET
        self.assertFalse(market_math.us_extended_open(self.utc("2026-12-12 15:00")))  # Saturday

    def test_refresh_due(self):
        self.assertTrue(market_math.us_refresh_due(self.utc("2026-12-04 15:00")))   # regular, before switch
        self.assertTrue(market_math.us_refresh_due(self.utc("2026-12-04 21:10")))   # grace after close
        self.assertFalse(market_math.us_refresh_due(self.utc("2026-12-04 23:00")))  # before switch: no extended
        self.assertTrue(market_math.us_refresh_due(self.utc("2026-12-09 23:00")))   # after switch: 盘后


class HolidayTest(unittest.TestCase):
    def utc(self, text):
        from datetime import datetime, timezone

        return datetime.strptime(text, "%Y-%m-%d %H:%M").replace(tzinfo=timezone.utc)

    def test_json_matches_js(self):
        import json

        data = json.loads((ROOT / "site" / "data" / "holidays.json").read_text(encoding="utf-8"))
        js = (ROOT / "site" / "js" / "holidays.js").read_text(encoding="utf-8")
        for market in ("CN", "HK", "US"):
            for day in data[market]:
                self.assertIn('"' + day + '"', js)
        self.assertNotIn("2027-", json.dumps(data["CN"]))  # official 2027 A-share calendar not published
        self.assertIn("2027-01-01", data["US"])
        self.assertIn("2027-01-01", data["HK"])

    def test_cn_spring_festival_and_national_day(self):
        self.assertTrue(market_math.is_full_holiday("CN", "2026-02-16"))
        info = market_math.session_info("CN", self.utc("2026-02-16 04:00"))
        self.assertTrue(info["closed_for_day"])
        self.assertFalse(info["in_session"])
        self.assertFalse(market_math.session_info("CN", self.utc("2026-10-01 02:00"))["in_session"])
        self.assertTrue(market_math.session_info("CN", self.utc("2026-10-08 01:35"))["in_session"])

    def test_hk_half_day(self):
        # 2026-02-16 03:00 UTC = 11:00 Hong Kong, morning session of LNY eve
        self.assertTrue(market_math.session_info("HK", self.utc("2026-02-16 03:00"))["in_session"])
        self.assertFalse(market_math.session_info("HK", self.utc("2026-02-16 05:00"))["in_session"])
        self.assertTrue(market_math.session_info("HK", self.utc("2026-02-16 05:00"))["closed_for_day"])

    def test_us_holiday_skips_refresh(self):
        # Thanksgiving 2026, before 23/5
        self.assertFalse(market_math.us_refresh_due(self.utc("2026-11-26 18:00")))
        self.assertTrue(market_math.is_full_holiday("US", "2026-11-26"))
        # Half day 12:30 ET still due; 13:30 ET not in session (grace may still apply)
        self.assertTrue(market_math.session_info("US", self.utc("2026-11-27 17:30"))["in_session"])
        self.assertFalse(market_math.session_info("US", self.utc("2026-11-27 18:30"))["in_session"])
        # After 23/5, Thanksgiving night 21:00 ET starts the next day's session
        self.assertFalse(market_math.us_extended_open(self.utc("2027-11-25 18:00")))
        self.assertTrue(market_math.us_extended_open(self.utc("2027-11-26 02:00")))
        self.assertFalse(market_math.us_refresh_due(self.utc("2027-11-25 18:00")))
        self.assertTrue(market_math.us_refresh_due(self.utc("2027-11-26 02:00")))

    def test_stale_check_skips_weekend_and_flags_open_us(self):
        sys.path.insert(0, str(ROOT / "scripts"))
        import check_stale

        payload = {"updated_at": "2026-12-04T10:00:00Z", "market_updated_at": {"US": "2026-12-04T10:00:00Z", "CN": "2026-12-04T06:00:00Z", "HK": "2026-12-04T06:00:00Z"}}
        weekend = self.utc("2026-12-05 04:00")
        self.assertEqual(check_stale.staleness(payload, weekend), [])
        open_us = self.utc("2026-12-09 16:00")  # 11:00 ET Wednesday, 23/5 盘中
        problems = check_stale.staleness(payload, open_us)
        self.assertTrue(any(p.startswith("US:") for p in problems), problems)


class MergeMarketTest(unittest.TestCase):
    def test_newer_us_kept(self):
        sys.path.insert(0, str(ROOT / "scripts"))
        import merge_market

        cur = {"market_updated_at": {"US": "2026-12-04T10:00:00Z", "CN": "2026-12-04T08:00:00Z"},
               "underlyings": [{"symbol": "AAPL", "market": "US", "price": 1}, {"symbol": "X", "market": "CN", "price": 5}]}
        pub = {"market_updated_at": {"US": "2026-12-04T15:00:00Z", "CN": "2026-12-04T06:00:00Z"},
               "underlyings": [{"symbol": "AAPL", "market": "US", "price": 2}, {"symbol": "X", "market": "CN", "price": 4}]}
        self.assertEqual(merge_market.merge(pub, cur), ["US"])
        self.assertEqual([u["price"] for u in cur["underlyings"]], [2, 5])


class RepoContractTest(unittest.TestCase):
    def test_banner_and_pages_url(self):
        html = (ROOT / "site" / "index.html").read_text(encoding="utf-8")
        self.assertIn("模拟游戏，虚拟币，不涉及真钱", html)
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        self.assertIn("https://win7771-cmyk.github.io/taikongbi-sim/", readme)
        self.assertIn("GitHub Actions", readme)
        pages = (ROOT / ".github" / "workflows" / "pages.yml").read_text(encoding="utf-8")
        self.assertIn("peaceiris/actions-gh-pages", pages)
        self.assertIn("publish_branch: gh-pages", pages)
        self.assertNotIn("deploy-pages@", pages)
        refresh = (ROOT / ".github" / "workflows" / "refresh-market.yml").read_text(encoding="utf-8")
        self.assertIn("workflow_dispatch", refresh)
        self.assertIn("yfinance", refresh)
        self.assertIn("refresh_market.py", refresh)
        self.assertIn("peaceiris/actions-gh-pages", refresh)
        self.assertNotIn("deploy-pages@", refresh)
        intraday = (ROOT / ".github" / "workflows" / "refresh-us-intraday.yml").read_text(encoding="utf-8")
        self.assertIn("--markets US", intraday)
        self.assertIn("7,22,37,52", intraday)
        self.assertIn("gh workflow run refresh-us-intraday.yml", intraday)
        self.assertIn("peaceiris/actions-gh-pages", intraday)
        self.assertIn("workflow_dispatch", intraday)
        stale = (ROOT / ".github" / "workflows" / "check-stale-quotes.yml").read_text(encoding="utf-8")
        self.assertIn("scripts/check_stale.py", stale)
        self.assertIn("workflow_dispatch", stale)
        html = (ROOT / "site" / "index.html").read_text(encoding="utf-8")
        self.assertIn("apple-touch-icon.png", html)
        self.assertIn("manifest.webmanifest", html)

    def test_individual_stocks_only(self):
        import json
        import refresh_market

        data = json.loads((ROOT / "site" / "data" / "market.json").read_text(encoding="utf-8"))
        for source in (refresh_market.UNDERLYINGS, data["underlyings"]):
            symbols = [u["symbol"] for u in source]
            self.assertEqual(len(symbols), len(set(symbols)))
            for u in source:
                self.assertNotIn("ETF", u["name"].upper())
                self.assertNotIn("指数", u["name"])
                self.assertNotIn("currency", u)
                self.assertFalse(u["symbol"].split(".")[0].startswith(("51", "15", "56", "58")) and "." in u["symbol"])
            for market in ("CN", "HK", "US"):
                n = sum(1 for u in source if u["market"] == market)
                self.assertGreaterEqual(n, 10, market)
                self.assertLessEqual(n, 15, market)
            adrs = {u["symbol"] for u in source if u.get("group") == "ADR"}
            self.assertTrue({"BABA", "PDD", "JD", "BIDU", "NIO"} <= adrs)
        self.assertEqual(
            [u["symbol"] for u in refresh_market.UNDERLYINGS],
            [u["symbol"] for u in data["underlyings"]],
        )
        for u in refresh_market.UNDERLYINGS:
            self.assertEqual(u["use_iv"], u["market"] == "US", u["symbol"])

    def test_site_assets_exist(self):
        for rel in (
            "site/index.html",
            "site/css/app.css",
            "site/js/pricing.js",
            "site/js/app.js",
            "site/data/market.json",
            "site/favicon.svg",
            "site/coin.svg",
            "site/coin-mini.svg",
            "site/logo.svg",
            "site/js/holidays.js",
            "site/js/live.js",
            "site/data/holidays.json",
            "site/apple-touch-icon.png",
            "site/icon-192.png",
            "site/icon-512.png",
            "site/manifest.webmanifest",
        ):
            self.assertTrue((ROOT / rel).is_file(), rel)


if __name__ == "__main__":
    unittest.main()
