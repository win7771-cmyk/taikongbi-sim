-- Independent paper traders: data feeds for the bot brain (run_bots Edge Function).
--   app.bot_universe()        : every active, tradable stock with 1d / 5d / 20d history returns.
--   app.bot_open_positions()  : every open bot position (for take-profit / stop-loss early close).
-- Both are service-role only. Ledger identity, settlement and human accounts are untouched.

CREATE OR REPLACE FUNCTION app.bot_universe()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, public
AS $$
  WITH h AS (
    SELECT d.symbol, d.close,
           row_number() OVER (PARTITION BY d.symbol ORDER BY d.d DESC) AS rn
      FROM app.universe_daily d
     WHERE d.d >= (app.today_beijing() - 45)
  ),
  r AS (
    SELECT symbol,
           max(close) FILTER (WHERE rn = 1)  AS c1,
           max(close) FILTER (WHERE rn = 6)  AS c6,
           max(close) FILTER (WHERE rn = 21) AS c21
      FROM h
     WHERE rn <= 21
     GROUP BY symbol
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'symbol', u.symbol,
           'name', u.name,
           'market', u.market,
           'sigma', u.sigma,
           'close', u.close,
           'prev_close', u.prev_close,
           'rank', u.rank,
           'r5', CASE WHEN r.c6 > 0 AND r.c1 > 0 THEN round((r.c1 / r.c6 - 1)::numeric, 5) END,
           'r20', CASE WHEN r.c21 > 0 AND r.c1 > 0 THEN round((r.c1 / r.c21 - 1)::numeric, 5) END
         ) ORDER BY u.market, u.rank NULLS LAST), '[]'::jsonb)
    FROM app.universe u
    LEFT JOIN r ON r.symbol = u.symbol
   WHERE u.active AND u.sigma > 0 AND u.close > 0;
$$;

CREATE OR REPLACE FUNCTION app.bot_open_positions()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, public
AS $$
  WITH b AS (
    SELECT r.bot_id, r.style, app.bot_user_id(r.bot_id) AS user_id FROM app.bot_roster r
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', p.id,
           'user_id', p.user_id,
           'bot_id', b.bot_id,
           'style', b.style,
           'symbol', p.symbol,
           'name', p.name,
           'market', p.market,
           'side', p.side,
           'tenor', p.tenor,
           'strike', p.strike,
           'notional_cents', p.notional_cents,
           'premium_cents', p.premium_cents,
           'sigma', p.sigma,
           'expiry_date', p.expiry_date,
           'opened_at', p.opened_at
         ) ORDER BY p.opened_at), '[]'::jsonb)
    FROM app.positions p
    JOIN b ON b.user_id = p.user_id
   WHERE p.status = 'open';
$$;

CREATE OR REPLACE FUNCTION public.bot_universe()
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.bot_universe(); $$;

CREATE OR REPLACE FUNCTION public.bot_open_positions()
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.bot_open_positions(); $$;

REVOKE ALL ON FUNCTION app.bot_universe() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.bot_open_positions() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bot_universe() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bot_open_positions() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION app.bot_universe() TO service_role;
    GRANT EXECUTE ON FUNCTION app.bot_open_positions() TO service_role;
    GRANT EXECUTE ON FUNCTION public.bot_universe() TO service_role;
    GRANT EXECUTE ON FUNCTION public.bot_open_positions() TO service_role;
  END IF;
END
$$;
