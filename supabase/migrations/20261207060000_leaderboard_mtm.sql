-- Mark-to-market leaderboard.
--
-- Old ranking used equity = balance + escrow (premium at cost), so PnL was only
-- realized after settlement. Untouched accounts sat at exactly 1,000,000 and
-- ranked first; anyone who paid the 0.2% fee ranked below them, which is what
-- the 总览 screenshot showed.
--
-- New equity = available balance + current model value of open positions
-- (app.mark_cents, zero rate, no 8% markup), using the latest server quote
-- when we have one, otherwise the universe close. PnL = equity − signup.
-- The ledger identity and settlement logic are unchanged.

CREATE TABLE IF NOT EXISTS app.mark_quotes (
  symbol text PRIMARY KEY,
  market text,
  price numeric(18, 6) NOT NULL CHECK (price > 0),
  prev_close numeric(18, 6),
  tick_time timestamptz,
  source text NOT NULL DEFAULT 'tencent',
  delayed boolean NOT NULL DEFAULT false,
  taken_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mark_quotes_taken_at_idx ON app.mark_quotes (taken_at DESC);

ALTER TABLE app.mark_quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.mark_quotes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS mark_quotes_read ON app.mark_quotes;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE POLICY mark_quotes_read ON app.mark_quotes FOR SELECT TO anon, authenticated USING (true);
  ELSIF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE POLICY mark_quotes_read ON app.mark_quotes FOR SELECT TO authenticated USING (true);
  END IF;
END
$$;

-- Latest quotes needed to price every open position. Service role only.
CREATE OR REPLACE FUNCTION app.leaderboard_symbols()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, public
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('symbol', s.symbol, 'market', s.market) ORDER BY s.symbol), '[]'::jsonb)
  FROM (SELECT DISTINCT symbol, market FROM app.positions WHERE status = 'open') s;
$$;

CREATE OR REPLACE FUNCTION app.upsert_mark_quotes(p_quotes jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  v_n int := 0;
BEGIN
  INSERT INTO app.mark_quotes (symbol, market, price, prev_close, tick_time, source, delayed, taken_at)
  SELECT
    q.symbol,
    NULLIF(q.market, ''),
    q.price,
    q.prev_close,
    q.tick_time,
    COALESCE(NULLIF(q.source, ''), 'tencent'),
    COALESCE(q.delayed, false),
    COALESCE(q.taken_at, now())
  FROM jsonb_to_recordset(COALESCE(p_quotes, '[]'::jsonb)) AS q(
    symbol text, market text, price numeric, prev_close numeric,
    tick_time timestamptz, source text, delayed boolean, taken_at timestamptz
  )
  WHERE q.symbol IS NOT NULL AND q.price > 0
  ON CONFLICT (symbol) DO UPDATE SET
    market = COALESCE(EXCLUDED.market, app.mark_quotes.market),
    price = EXCLUDED.price,
    prev_close = COALESCE(EXCLUDED.prev_close, app.mark_quotes.prev_close),
    tick_time = COALESCE(EXCLUDED.tick_time, app.mark_quotes.tick_time),
    source = EXCLUDED.source,
    delayed = EXCLUDED.delayed,
    taken_at = EXCLUDED.taken_at;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'upserted', v_n);
END;
$$;

-- Spot used for one position: live quote, else universe close, else NULL (caller keeps premium).
CREATE OR REPLACE FUNCTION app.mark_spot(p_symbol text)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path = app, public
AS $$
  SELECT COALESCE(
    (SELECT price FROM app.mark_quotes WHERE symbol = p_symbol),
    (SELECT close FROM app.universe WHERE symbol = p_symbol AND close > 0),
    (SELECT prev_close FROM app.universe WHERE symbol = p_symbol AND prev_close > 0)
  );
$$;

CREATE OR REPLACE FUNCTION app.leaderboard()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, public
AS $$
  WITH priced AS (
    SELECT
      pos.user_id,
      q.taken_at AS quote_as_of,
      (COALESCE(q.price, u.close, u.prev_close) IS NULL) AS unpriced,
      CASE
        WHEN COALESCE(q.price, u.close, u.prev_close) IS NULL THEN pos.premium_cents
        ELSE app.mark_cents(
          pos.side,
          pos.strike,
          pos.notional_cents,
          COALESCE(q.price, u.close, u.prev_close)::numeric,
          COALESCE(NULLIF(u.sigma, 0), pos.sigma)::numeric,
          (pos.expiry_date - app.today_beijing())
        )
      END AS value_cents
    FROM app.positions pos
    LEFT JOIN app.mark_quotes q ON q.symbol = pos.symbol
    LEFT JOIN app.universe u ON u.symbol = pos.symbol
    WHERE pos.status = 'open'
  ),
  marks AS (
    SELECT
      user_id,
      COUNT(*)::int AS open_positions,
      COALESCE(SUM(value_cents), 0)::bigint AS mark_cents,
      COUNT(*) FILTER (WHERE unpriced)::int AS unpriced,
      MAX(quote_as_of) AS quote_as_of
    FROM priced
    GROUP BY user_id
  ),
  ranked AS (
    SELECT
      row_number() OVER (ORDER BY a.balance_cents + COALESCE(m.mark_cents, 0) DESC, p.created_at, p.id) AS place,
      row_number() OVER (
        PARTITION BY p.is_bot
        ORDER BY a.balance_cents + COALESCE(m.mark_cents, 0) DESC, p.created_at, p.id
      ) AS group_place,
      p.id,
      COALESCE(NULLIF(p.display_name, ''), app.mask_email(p.email)) AS display_name,
      p.is_bot,
      a.balance_cents,
      a.escrow_cents,
      COALESCE(m.mark_cents, 0) AS mark_cents,
      a.balance_cents + COALESCE(m.mark_cents, 0) AS equity_cents,
      (a.balance_cents + COALESCE(m.mark_cents, 0) - app.signup_cents()) AS pnl_cents,
      (a.balance_cents + a.escrow_cents - app.signup_cents()) AS realized_pnl_cents,
      (COALESCE(m.mark_cents, 0) - a.escrow_cents) AS floating_pnl_cents,
      COALESCE((
        SELECT SUM(amount_cents) FROM app.ledger_entries e
         WHERE e.user_id = p.id AND e.reason = 'settlement_profit'
      ), 0) AS profit_minted_cents,
      COALESCE((
        SELECT SUM(amount_cents) FROM app.ledger_entries e
         WHERE e.user_id = p.id AND e.reason = 'settlement_loss'
      ), 0) AS loss_burned_cents,
      COALESCE(m.open_positions, 0) AS open_positions,
      (SELECT COUNT(*)::int FROM app.positions pos WHERE pos.user_id = p.id) AS trades
    FROM app.profiles p
    JOIN app.accounts a ON a.user_id = p.id
    LEFT JOIN marks m ON m.user_id = p.id
    WHERE COALESCE(p.is_system, false) = false
  ),
  meta AS (
    SELECT
      now() AS as_of,
      (SELECT MAX(quote_as_of) FROM marks) AS quote_as_of,
      CASE
        WHEN (SELECT MAX(quote_as_of) FROM marks) IS NULL THEN NULL
        ELSE EXTRACT(EPOCH FROM (now() - (SELECT MAX(quote_as_of) FROM marks)))::int
      END AS quote_age_seconds,
      COALESCE((SELECT SUM(open_positions) FROM marks), 0)::int AS priced_open,
      COALESCE((SELECT SUM(unpriced) FROM marks), 0)::int AS unpriced_positions,
      CASE
        WHEN (SELECT MAX(quote_as_of) FROM marks) IS NOT NULL
         AND (SELECT MAX(quote_as_of) FROM marks) > now() - interval '15 minutes'
        THEN 'live'
        ELSE 'close'
      END AS mark_mode
  )
  SELECT jsonb_build_object(
    'ok', true,
    'as_of', meta.as_of,
    'quote_as_of', meta.quote_as_of,
    'quote_age_seconds', meta.quote_age_seconds,
    'priced_open', meta.priced_open,
    'unpriced_positions', meta.unpriced_positions,
    'mark_mode', meta.mark_mode,
    'rows', COALESCE((SELECT jsonb_agg(row_to_json(r) ORDER BY r.place) FROM ranked r), '[]'::jsonb)
  )
  FROM meta;
$$;

CREATE OR REPLACE FUNCTION public.leaderboard()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, public
AS $$ SELECT app.leaderboard(); $$;

CREATE OR REPLACE FUNCTION app.invoke_refresh_board()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
BEGIN
  RETURN app.http_post_service('board_refresh_url');
END;
$$;

CREATE OR REPLACE FUNCTION public.leaderboard_symbols()
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.leaderboard_symbols(); $$;

CREATE OR REPLACE FUNCTION public.upsert_mark_quotes(p_quotes jsonb)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.upsert_mark_quotes(p_quotes); $$;

REVOKE ALL ON FUNCTION app.leaderboard_symbols() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.leaderboard_symbols() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.upsert_mark_quotes(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.upsert_mark_quotes(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.invoke_refresh_board() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.mark_spot(text) FROM PUBLIC;

INSERT INTO app.settings(key, value) VALUES
  ('board_refresh_url', 'https://husewqguvmiojyhxhtti.supabase.co/functions/v1/refresh_board')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION app.leaderboard_symbols() FROM anon, authenticated;
    REVOKE ALL ON FUNCTION public.leaderboard_symbols() FROM anon, authenticated;
    REVOKE ALL ON FUNCTION app.upsert_mark_quotes(jsonb) FROM anon, authenticated;
    REVOKE ALL ON FUNCTION public.upsert_mark_quotes(jsonb) FROM anon, authenticated;
    REVOKE ALL ON FUNCTION app.invoke_refresh_board() FROM anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.leaderboard() TO anon, authenticated;
    GRANT EXECUTE ON FUNCTION app.leaderboard() TO anon, authenticated;
    GRANT SELECT ON app.mark_quotes TO anon, authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION app.leaderboard_symbols() TO service_role;
    GRANT EXECUTE ON FUNCTION public.leaderboard_symbols() TO service_role;
    GRANT EXECUTE ON FUNCTION app.upsert_mark_quotes(jsonb) TO service_role;
    GRANT EXECUTE ON FUNCTION public.upsert_mark_quotes(jsonb) TO service_role;
    GRANT EXECUTE ON FUNCTION app.invoke_refresh_board() TO service_role;
    GRANT EXECUTE ON FUNCTION app.mark_spot(text) TO service_role;
    GRANT EXECUTE ON FUNCTION app.leaderboard() TO service_role;
    GRANT EXECUTE ON FUNCTION public.leaderboard() TO service_role;
    GRANT ALL ON app.mark_quotes TO service_role;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    BEGIN
      PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'taikongbi-board';
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'unschedule taikongbi-board: %', SQLERRM;
    END;
    BEGIN
      PERFORM cron.schedule('taikongbi-board', '*/5 * * * *', $job$SELECT app.invoke_refresh_board();$job$);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'cron schedule taikongbi-board skipped: %', SQLERRM;
    END;
  END IF;
END
$$;
