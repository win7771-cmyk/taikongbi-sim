-- 太空币: large stock universe (A股 / 港股 / 美股) refreshed daily inside Supabase.
-- Data: East Money push2delay clist/ulist (daily turnover, close, listing date),
--       Tencent fqkline (one-off history backfill for new names).
-- σ = 60-trading-day realized vol (√252), clamped; premium formula unchanged.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'http') THEN
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE EXTENSION IF NOT EXISTS http WITH SCHEMA extensions;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS app.universe_rules (
  market text PRIMARY KEY CHECK (market IN ('CN', 'HK', 'US')),
  min_amt20 double precision NOT NULL,      -- 20-day average turnover, local currency
  cap integer,                              -- max non-pinned names (NULL = no cap)
  store_floor double precision NOT NULL,    -- keep a daily row when that day's turnover >= this
  backfill_floor double precision NOT NULL, -- fetch history for names trading >= this
  min_listed_days integer NOT NULL DEFAULT 183,
  min_price double precision NOT NULL DEFAULT 0,
  sigma_floor double precision NOT NULL DEFAULT 0.15,
  sigma_cap double precision NOT NULL DEFAULT 1.50,
  fs text NOT NULL,                         -- East Money clist filter
  extra_secids text                         -- East Money ulist secids (ETFs), comma separated
);

INSERT INTO app.universe_rules (market, min_amt20, cap, store_floor, backfill_floor, min_listed_days, min_price, fs, extra_secids) VALUES
  ('CN', 1e8, NULL, 2e7, 4e7, 183, 0, 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23', '1.510300,1.510050,1.510500,0.159915,1.588000'),
  ('HK', 1e8, 300, 1e7, 4e7, 183, 0, 'm:128+t:3,m:128+t:4', '116.02800,116.02828,116.03033'),
  ('US', 1e8, 300, 2e7, 4e7, 183, 2, 'm:105,m:106,m:107', '107.SPY,105.QQQ,107.IWM,107.DIA')
ON CONFLICT (market) DO NOTHING;

-- Always listed while trading: the original 45 + major index ETFs.
CREATE TABLE IF NOT EXISTS app.universe_pinned (
  symbol text PRIMARY KEY,
  note text
);
INSERT INTO app.universe_pinned (symbol, note) VALUES
  ('600519.SS','core'),('300750.SZ','core'),('600036.SS','core'),('002594.SZ','core'),('601318.SS','core'),
  ('000858.SZ','core'),('601899.SS','core'),('600900.SS','core'),('000333.SZ','core'),('601398.SS','core'),
  ('600276.SS','core'),('002415.SZ','core'),('300059.SZ','core'),('688981.SS','core'),('601012.SS','core'),
  ('0700.HK','core'),('9988.HK','core'),('3690.HK','core'),('1810.HK','core'),('1211.HK','core'),
  ('9618.HK','core'),('1299.HK','core'),('0005.HK','core'),('0941.HK','core'),('2318.HK','core'),
  ('9999.HK','core'),('1024.HK','core'),('0388.HK','core'),('9888.HK','core'),('2015.HK','core'),
  ('AAPL','core'),('NVDA','core'),('TSLA','core'),('MSFT','core'),('AMZN','core'),('META','core'),
  ('GOOGL','core'),('AMD','core'),('BABA','adr'),('PDD','adr'),('JD','adr'),('BIDU','adr'),
  ('NIO','adr'),('LI','adr'),('XPEV','adr'),
  ('510300.SS','etf'),('510050.SS','etf'),('510500.SS','etf'),('159915.SZ','etf'),('588000.SS','etf'),
  ('2800.HK','etf'),('2828.HK','etf'),('3033.HK','etf'),
  ('SPY','etf'),('QQQ','etf'),('IWM','etf'),('DIA','etf')
ON CONFLICT (symbol) DO UPDATE SET note = EXCLUDED.note;

CREATE TABLE IF NOT EXISTS app.universe (
  symbol text PRIMARY KEY,
  market text NOT NULL CHECK (market IN ('CN', 'HK', 'US')),
  name text NOT NULL,
  py text,
  kind text NOT NULL DEFAULT 'stock',       -- stock | etf
  kind_src text,                            -- 'qt' once Tencent confirmed the type
  xcode text,                               -- Tencent code with exchange suffix (US: NVDA.OQ)
  grp text,                                 -- 'ADR' for 中概股 (display only)
  listed_on date,
  last_date date,                           -- latest day it traded (snapshot)
  close double precision,
  prev_close double precision,
  amt20 double precision,
  sigma double precision,
  sigma_raw double precision,
  n_ret integer,
  backfilled_on date,
  active boolean NOT NULL DEFAULT false,
  rank integer,
  ever_active boolean NOT NULL DEFAULT false,
  activated_at timestamptz,
  dropped_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS universe_market_active_idx ON app.universe (market, active, rank);

CREATE TABLE IF NOT EXISTS app.universe_daily (
  symbol text NOT NULL,
  d date NOT NULL,
  market text NOT NULL,
  close double precision NOT NULL,
  prev_close double precision,
  amount double precision,
  src text NOT NULL DEFAULT 'em',
  PRIMARY KEY (symbol, d)
);
CREATE INDEX IF NOT EXISTS universe_daily_market_d_idx ON app.universe_daily (market, d);

CREATE TABLE IF NOT EXISTS app.universe_runs (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  market text,
  step text,
  ok boolean,
  info jsonb
);

ALTER TABLE app.universe ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.universe_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.universe_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.universe_pinned ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.universe_runs ENABLE ROW LEVEL SECURITY;

-- Pinyin initials from GB2312 level-1 ordering (common characters). Latin letters/digits kept.
CREATE OR REPLACE FUNCTION app.py_initials(p_text text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_out text := '';
  v_ch text;
  v_b bytea;
  v_code integer;
  v_bounds integer[] := ARRAY[45217,45253,45761,46318,46826,47010,47297,47614,48119,49062,49324,49896,50371,50614,50622,50906,51387,51446,52218,52698,52980,53689,54481,55290];
  v_letters text := 'abcdefghjklmnopqrstwxyz';
  i integer;
BEGIN
  IF p_text IS NULL THEN RETURN NULL; END IF;
  FOR i IN 1..char_length(p_text) LOOP
    v_ch := substr(p_text, i, 1);
    IF v_ch ~ '[A-Za-z0-9]' THEN
      v_out := v_out || lower(v_ch);
      CONTINUE;
    END IF;
    BEGIN
      v_b := convert_to(v_ch, 'GBK');
    EXCEPTION WHEN OTHERS THEN
      CONTINUE;
    END;
    IF length(v_b) <> 2 THEN CONTINUE; END IF;
    v_code := get_byte(v_b, 0) * 256 + get_byte(v_b, 1);
    IF v_code < v_bounds[1] OR v_code >= v_bounds[24] THEN CONTINUE; END IF;
    FOR j IN REVERSE 23..1 LOOP
      IF v_code >= v_bounds[j] THEN
        v_out := v_out || substr(v_letters, j, 1);
        EXIT;
      END IF;
    END LOOP;
  END LOOP;
  RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION app.universe_symbol(p_market text, p_code text, p_mkt integer)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_market
    WHEN 'CN' THEN p_code || CASE WHEN p_mkt = 1 THEN '.SS' ELSE '.SZ' END
    WHEN 'HK' THEN lpad(COALESCE(NULLIF(ltrim(p_code, '0'), ''), '0'), 4, '0') || '.HK'
    ELSE replace(p_code, '_', '.')
  END;
$$;

CREATE OR REPLACE FUNCTION app.universe_tencent_code(p_symbol text, p_market text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_market
    WHEN 'US' THEN 'us' || p_symbol
    WHEN 'HK' THEN 'hk' || lpad(replace(p_symbol, '.HK', ''), 5, '0')
    ELSE CASE WHEN p_symbol LIKE '%.SS' THEN 'sh' ELSE 'sz' END || split_part(p_symbol, '.', 1)
  END;
$$;

CREATE OR REPLACE FUNCTION app.universe_tz(p_market text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$ SELECT CASE WHEN p_market = 'US' THEN 'America/New_York' ELSE 'Asia/Shanghai' END; $$;

CREATE OR REPLACE FUNCTION app.universe_http(p_url text)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  v_status integer;
  v_body text;
  v_try integer;
BEGIN
  PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '20000');
  FOR v_try IN 1..3 LOOP
    BEGIN
      SELECT status, content INTO v_status, v_body
        FROM extensions.http((
          'GET', p_url,
          ARRAY[extensions.http_header('User-Agent', 'Mozilla/5.0 (taikongbi-sim)')],
          NULL, NULL
        )::extensions.http_request);
      IF v_status = 200 AND v_body IS NOT NULL AND length(v_body) > 20 THEN
        RETURN v_body;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_body := NULL;
    END;
    PERFORM pg_sleep(2 * v_try);
  END LOOP;
  RETURN NULL;
END;
$$;

-- Upsert one normalised quote row (any source).
CREATE OR REPLACE FUNCTION app.universe_put(p_market text, p_symbol text, p_name text, p_close double precision,
                                            p_prev double precision, p_amount double precision, p_d date,
                                            p_listed date, p_kind text, p_src text)
RETURNS boolean
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_symbol IS NULL OR p_d IS NULL OR NOT (p_close > 0) THEN RETURN false; END IF;
  INSERT INTO app.universe_daily (symbol, d, market, close, prev_close, amount, src)
  VALUES (p_symbol, p_d, p_market, p_close, p_prev, COALESCE(p_amount, 0), p_src)
  ON CONFLICT (symbol, d) DO UPDATE
    SET close = EXCLUDED.close,
        prev_close = COALESCE(EXCLUDED.prev_close, app.universe_daily.prev_close),
        amount = GREATEST(EXCLUDED.amount, CASE WHEN app.universe_daily.src = 'tk' THEN 0 ELSE app.universe_daily.amount END),
        src = EXCLUDED.src;
  INSERT INTO app.universe (symbol, market, name, py, kind, listed_on, last_date, close, prev_close, updated_at)
  VALUES (p_symbol, p_market, COALESCE(NULLIF(btrim(p_name), ''), p_symbol), app.py_initials(btrim(p_name)),
          COALESCE(p_kind, 'stock'), p_listed, p_d, p_close, p_prev, now())
  ON CONFLICT (symbol) DO UPDATE SET
    name = COALESCE(NULLIF(btrim(p_name), ''), app.universe.name),
    py = CASE WHEN NULLIF(btrim(p_name), '') IS NULL OR app.universe.name = btrim(p_name) THEN COALESCE(app.universe.py, EXCLUDED.py) ELSE EXCLUDED.py END,
    kind = CASE WHEN app.universe.kind_src = 'qt' AND p_src <> 'qt' THEN app.universe.kind ELSE COALESCE(p_kind, app.universe.kind) END,
    kind_src = CASE WHEN p_src = 'qt' AND p_kind IS NOT NULL THEN 'qt' ELSE app.universe.kind_src END,
    listed_on = COALESCE(app.universe.listed_on, EXCLUDED.listed_on),
    last_date = GREATEST(app.universe.last_date, EXCLUDED.last_date),
    close = CASE WHEN app.universe.last_date IS NULL OR EXCLUDED.last_date >= app.universe.last_date THEN EXCLUDED.close ELSE app.universe.close END,
    prev_close = CASE WHEN app.universe.last_date IS NULL OR EXCLUDED.last_date >= app.universe.last_date THEN COALESCE(EXCLUDED.prev_close, app.universe.prev_close) ELSE app.universe.prev_close END,
    updated_at = now();
  RETURN true;
END;
$$;

-- East Money row (clist/ulist "diff" element) -> universe_put.
CREATE OR REPLACE FUNCTION app.universe_ingest_em(p_market text, r jsonb, p_kind text)
RETURNS boolean
LANGUAGE plpgsql
AS $$
DECLARE
  v_code text := r ->> 'f12';
BEGIN
  IF v_code IS NULL THEN RETURN false; END IF;
  IF p_market = 'HK' AND p_kind IS DISTINCT FROM 'etf' AND v_code ~ '^[1-9][0-9]{4}$' THEN RETURN false; END IF;
  IF jsonb_typeof(r -> 'f2') <> 'number' OR jsonb_typeof(r -> 'f124') <> 'number' THEN RETURN false; END IF;
  RETURN app.universe_put(
    p_market,
    app.universe_symbol(p_market, v_code, (r ->> 'f13')::integer),
    r ->> 'f14',
    (r ->> 'f2')::double precision,
    CASE WHEN jsonb_typeof(r -> 'f18') = 'number' THEN (r ->> 'f18')::double precision END,
    CASE WHEN jsonb_typeof(r -> 'f6') = 'number' THEN (r ->> 'f6')::double precision ELSE 0 END,
    (to_timestamp((r ->> 'f124')::double precision) AT TIME ZONE app.universe_tz(p_market))::date,
    CASE WHEN r ->> 'f26' ~ '^(19|20)\d{6}$' THEN to_date(r ->> 'f26', 'YYYYMMDD') END,
    p_kind,
    'em');
END;
$$;

-- Tencent quote batch (qt.gtimg.cn) for a list of symbols -> universe_put. Returns rows stored.
CREATE OR REPLACE FUNCTION app.universe_qt(p_market text, p_symbols text[])
RETURNS integer
LANGUAGE plpgsql
AS $$
DECLARE
  v_codes text[];
  v_body text;
  v_chunk text;
  v_f text[];
  v_key text;
  v_sym text;
  v_d date;
  v_t text;
  v_amt double precision;
  v_type text;
  v_kind text;
  v_n integer := 0;
  i integer;
  v_map jsonb := '{}'::jsonb;
BEGIN
  IF p_symbols IS NULL OR array_length(p_symbols, 1) IS NULL THEN RETURN 0; END IF;
  SELECT array_agg(app.universe_tencent_code(s, p_market)), jsonb_object_agg(app.universe_tencent_code(s, p_market), s)
    INTO v_codes, v_map FROM unnest(p_symbols) s;
  i := 1;
  WHILE i <= array_length(v_codes, 1) LOOP
    IF i > 1 THEN PERFORM pg_sleep(0.2); END IF;
    v_body := app.universe_http('https://qt.gtimg.cn/q=' || array_to_string(v_codes[i:i + 59], ','));
    i := i + 60;
    CONTINUE WHEN v_body IS NULL;
    FOREACH v_chunk IN ARRAY string_to_array(v_body, ';') LOOP
      v_chunk := btrim(v_chunk, E' \r\n\t');
      CONTINUE WHEN position('=' IN v_chunk) = 0;
      v_key := replace(split_part(v_chunk, '=', 1), 'v_', '');
      v_sym := v_map ->> v_key;
      CONTINUE WHEN v_sym IS NULL;
      v_f := string_to_array(btrim(substr(v_chunk, position('=' IN v_chunk) + 1), '"'), '~');
      CONTINUE WHEN array_length(v_f, 1) < 40 OR v_f[4] !~ '^[0-9.]+$' OR v_f[4]::double precision <= 0;
      v_t := v_f[31];
      v_d := CASE
        WHEN v_t ~ '^\d{14}$' THEN to_date(left(v_t, 8), 'YYYYMMDD')
        WHEN v_t ~ '^\d{4}[/-]\d{1,2}[/-]\d{1,2}' THEN to_date(replace(split_part(v_t, ' ', 1), '/', '-'), 'YYYY-MM-DD')
        ELSE NULL END;
      CONTINUE WHEN v_d IS NULL;
      v_amt := CASE WHEN v_f[38] ~ '^[0-9.]+$' THEN v_f[38]::double precision ELSE 0 END;
      IF p_market = 'CN' THEN v_amt := v_amt * 10000; END IF;
      v_type := CASE p_market WHEN 'CN' THEN v_f[62] WHEN 'HK' THEN v_f[64] ELSE v_f[57] END;
      v_kind := CASE
        WHEN v_type IS NULL OR v_type = '' THEN NULL
        WHEN v_type IN ('GP', 'GP-A') OR v_type LIKE 'GP-A-%' THEN 'stock'
        ELSE 'etf' END;
      IF app.universe_put(p_market, v_sym, v_f[2], v_f[4]::double precision,
                          CASE WHEN v_f[5] ~ '^[0-9.]+$' AND v_f[5]::double precision > 0 THEN v_f[5]::double precision END,
                          v_amt, v_d, NULL, v_kind, 'qt') THEN
        v_n := v_n + 1;
        IF p_market = 'US' AND v_f[3] ~ '\.' THEN
          UPDATE app.universe SET xcode = v_f[3] WHERE symbol = v_sym AND xcode IS DISTINCT FROM v_f[3];
        END IF;
      END IF;
    END LOOP;
  END LOOP;
  RETURN v_n;
END;
$$;

-- Daily market scan. CN: Tencent A股 turnover ranking. HK: Tencent 港股主板 turnover ranking.
-- US: East Money list (best effort) + Tencent quotes for the known pool. Pinned names always via Tencent quotes.
CREATE OR REPLACE FUNCTION app.universe_snapshot(p_market text)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  v_rule app.universe_rules%ROWTYPE;
  v_body text;
  v_rows jsonb;
  v_row jsonb;
  v_item text;
  v_f text[];
  v_amt double precision;
  v_last double precision;
  v_d date;
  v_t text;
  v_pages integer := 0;
  v_kept integer := 0;
  v_em integer := 0;
  v_qt integer := 0;
  v_code text;
  v_pool text[];
  pn integer;
BEGIN
  SELECT * INTO v_rule FROM app.universe_rules WHERE market = p_market;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown market %', p_market; END IF;

  IF p_market IN ('CN', 'HK') THEN
    -- trade date from a reference quote
    v_body := app.universe_http('https://qt.gtimg.cn/q=' || CASE WHEN p_market = 'CN' THEN 'sh600519' ELSE 'hk00700' END);
    IF v_body IS NULL THEN RAISE EXCEPTION 'Tencent quote unavailable for %', p_market; END IF;
    v_t := split_part(v_body, '~', 31);
    v_d := CASE
      WHEN v_t ~ '^\d{14}$' THEN to_date(left(v_t, 8), 'YYYYMMDD')
      WHEN v_t ~ '^\d{4}[/-]\d{1,2}[/-]\d{1,2}' THEN to_date(replace(split_part(v_t, ' ', 1), '/', '-'), 'YYYY-MM-DD')
      END;
    IF v_d IS NULL THEN RAISE EXCEPTION 'no trade date for %', p_market; END IF;
  END IF;

  IF p_market = 'CN' THEN
    FOR pn IN 0..40 LOOP
      IF pn > 0 THEN PERFORM pg_sleep(0.2); END IF;
      v_body := app.universe_http('https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList?_appver=11.17.0&board_code=aStock&sort_type=turnover&direct=down&offset='
                                  || (pn * 200) || '&count=200');
      IF v_body IS NULL THEN
        IF pn = 0 THEN RAISE EXCEPTION 'Tencent A股 ranking unavailable'; END IF;
        EXIT;
      END IF;
      v_rows := (v_body::jsonb) -> 'data' -> 'rank_list';
      EXIT WHEN v_rows IS NULL OR jsonb_typeof(v_rows) <> 'array' OR jsonb_array_length(v_rows) = 0;
      v_pages := v_pages + 1;
      v_last := NULL;
      FOR v_row IN SELECT value FROM jsonb_array_elements(v_rows) LOOP
        v_amt := CASE WHEN (v_row ->> 'turnover') ~ '^[0-9.]+$' THEN (v_row ->> 'turnover')::double precision * 10000 ELSE 0 END;
        IF v_amt > 0 THEN v_last := v_amt; END IF;
        v_code := v_row ->> 'code';
        CONTINUE WHEN v_code !~ '^(sh|sz)\d{6}$' OR v_amt < v_rule.store_floor;
        CONTINUE WHEN (v_row ->> 'zxj') !~ '^[0-9.]+$' OR (v_row ->> 'zxj')::double precision <= 0;
        IF app.universe_put('CN', substr(v_code, 3) || CASE WHEN left(v_code, 2) = 'sh' THEN '.SS' ELSE '.SZ' END,
                            v_row ->> 'name', (v_row ->> 'zxj')::double precision,
                            CASE WHEN (v_row ->> 'zd') ~ '^-?[0-9.]+$' THEN (v_row ->> 'zxj')::double precision - (v_row ->> 'zd')::double precision END,
                            v_amt, v_d, NULL, CASE WHEN (v_row ->> 'stock_type') LIKE 'GP-A%' THEN 'stock' ELSE 'etf' END, 'tx') THEN
          v_kept := v_kept + 1;
        END IF;
      END LOOP;
      EXIT WHEN v_last IS NULL OR v_last < v_rule.store_floor;
    END LOOP;
  ELSIF p_market = 'HK' THEN
    FOR pn IN 1..20 LOOP
      IF pn > 1 THEN PERFORM pg_sleep(0.2); END IF;
      v_body := app.universe_http('https://stock.gtimg.cn/data/hk_rank.php?board=main_all&metric=amount&pageSize=200&reqPage=' || pn || '&order=decs&var_name=list_data');
      IF v_body IS NULL THEN
        IF pn = 1 THEN RAISE EXCEPTION 'Tencent 港股 ranking unavailable'; END IF;
        EXIT;
      END IF;
      v_rows := (substr(v_body, position('=' IN v_body) + 1)::jsonb) -> 'data' -> 'page_data';
      EXIT WHEN v_rows IS NULL OR jsonb_typeof(v_rows) <> 'array' OR jsonb_array_length(v_rows) = 0;
      v_pages := v_pages + 1;
      v_last := NULL;
      FOR v_item IN SELECT value FROM jsonb_array_elements_text(v_rows) LOOP
        v_f := string_to_array(v_item, '~');
        CONTINUE WHEN array_length(v_f, 1) < 11;
        v_amt := CASE WHEN v_f[9] ~ '^[0-9.]+$' THEN v_f[9]::double precision ELSE 0 END;
        IF v_amt > 0 THEN v_last := v_amt; END IF;
        CONTINUE WHEN v_f[1] !~ '^0\d{4}$' OR v_amt < v_rule.store_floor;  -- skip RMB counters / odd codes
        CONTINUE WHEN v_f[3] !~ '^[0-9.]+$' OR v_f[3]::double precision <= 0;
        IF app.universe_put('HK', app.universe_symbol('HK', v_f[1], NULL), v_f[2], v_f[3]::double precision,
                            CASE WHEN v_f[11] ~ '^[0-9.]+$' AND v_f[11]::double precision > 0 THEN v_f[11]::double precision END,
                            v_amt, v_d, NULL, NULL, 'tx') THEN
          v_kept := v_kept + 1;
        END IF;
      END LOOP;
      EXIT WHEN v_last IS NULL OR v_last < v_rule.store_floor;
    END LOOP;
  ELSE
    -- US discovery via East Money; skipped quietly if that host refuses us.
    FOR pn IN 1..40 LOOP
      IF pn > 1 THEN PERFORM pg_sleep(0.3); END IF;
      v_body := app.universe_http(
        'https://push2delay.eastmoney.com/api/qt/clist/get?pn=' || pn
        || '&pz=100&po=1&np=1&fltt=2&invt=2&fid=f6&fs=' || v_rule.fs
        || '&fields=f12,f13,f14,f2,f6,f18,f26,f124');
      EXIT WHEN v_body IS NULL;
      v_rows := (v_body::jsonb) -> 'data' -> 'diff';
      EXIT WHEN v_rows IS NULL OR jsonb_typeof(v_rows) <> 'array' OR jsonb_array_length(v_rows) = 0;
      v_pages := v_pages + 1;
      v_last := NULL;
      FOR v_row IN SELECT value FROM jsonb_array_elements(v_rows) LOOP
        v_amt := CASE WHEN jsonb_typeof(v_row -> 'f6') = 'number' THEN (v_row ->> 'f6')::double precision ELSE 0 END;
        IF v_amt > 0 THEN v_last := v_amt; END IF;
        CONTINUE WHEN v_amt < v_rule.store_floor;
        IF app.universe_ingest_em('US', v_row, CASE WHEN (v_row ->> 'f14') ~ '(ETF|ETN)' THEN 'etf' ELSE NULL END) THEN
          v_em := v_em + 1;
        END IF;
      END LOOP;
      EXIT WHEN v_last IS NULL OR v_last < v_rule.store_floor;
    END LOOP;
  END IF;

  -- Tencent quotes: pinned names everywhere; for HK/US also the whole recent pool (fresh close, turnover and type).
  SELECT array_agg(symbol) INTO v_pool FROM (
    SELECT p.symbol FROM app.universe_pinned p
     WHERE CASE p_market WHEN 'CN' THEN p.symbol ~ '\.(SS|SZ)$' WHEN 'HK' THEN p.symbol LIKE '%.HK' ELSE p.symbol !~ '\.(SS|SZ|HK)$' END
    UNION
    SELECT u.symbol FROM app.universe u
     WHERE u.market = p_market AND p_market <> 'CN'
       AND u.last_date >= (SELECT max(last_date) FROM app.universe WHERE market = p_market) - 30
       AND (u.updated_at < now() - interval '30 minutes' OR u.kind_src IS NULL)
  ) z;
  v_qt := app.universe_qt(p_market, v_pool);
  RETURN jsonb_build_object('as_of', v_d, 'pages', v_pages, 'kept', v_kept, 'em', v_em, 'qt', v_qt);
END;
$$;

-- One-off history (≈90 trading days) for names that newly matter. Tencent day kline.
CREATE OR REPLACE FUNCTION app.universe_backfill(p_market text, p_limit integer DEFAULT 80)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  v_rule app.universe_rules%ROWTYPE;
  v_d date;
  v_sym record;
  v_code text;
  v_body text;
  v_node jsonb;
  v_bars jsonb;
  v_done integer := 0;
  v_rows integer := 0;
  v_n integer;
  v_mult double precision := CASE WHEN p_market = 'CN' THEN 100 ELSE 1 END;
  v_fails integer := 0;
  v_len integer;
BEGIN
  SELECT * INTO v_rule FROM app.universe_rules WHERE market = p_market;
  SELECT max(d) INTO v_d FROM app.universe_daily WHERE market = p_market AND src <> 'tk';
  IF v_d IS NULL THEN RETURN jsonb_build_object('done', 0); END IF;
  FOR v_sym IN
    SELECT u.symbol, u.xcode
      FROM app.universe u
      JOIN app.universe_daily t ON t.symbol = u.symbol AND t.d = v_d
     WHERE u.market = p_market
       AND u.backfilled_on IS NULL
       AND (t.amount >= v_rule.backfill_floor OR EXISTS (SELECT 1 FROM app.universe_pinned p WHERE p.symbol = u.symbol))
       AND (SELECT count(*) FROM app.universe_daily h WHERE h.symbol = u.symbol AND h.d > v_d - 130) < 45
     ORDER BY t.amount DESC
     LIMIT p_limit
  LOOP
    v_code := CASE WHEN p_market = 'US' AND v_sym.xcode IS NOT NULL THEN 'us' || v_sym.xcode ELSE app.universe_tencent_code(v_sym.symbol, p_market) END;
    IF v_done > 0 THEN PERFORM pg_sleep(0.3); END IF;
    v_body := app.universe_http('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=' || v_code || ',day,,,140,qfq');
    IF v_body IS NULL THEN
      -- Tencent sometimes refuses cloud IPs: fall back to Yahoo's public daily chart.
      v_body := app.universe_http('https://query1.finance.yahoo.com/v8/finance/chart/'
                || replace(v_sym.symbol, '.', CASE WHEN p_market = 'US' THEN '-' ELSE '.' END)
                || '?range=8mo&interval=1d');
      IF v_body IS NULL THEN
        v_fails := v_fails + 1;
        EXIT WHEN v_fails >= 3;   -- both sources refusing us; try again tomorrow
        CONTINUE;
      END IF;
      v_fails := 0;
      UPDATE app.universe SET backfilled_on = current_date WHERE symbol = v_sym.symbol;
      v_done := v_done + 1;
      BEGIN
        v_node := (v_body::jsonb) -> 'chart' -> 'result' -> 0;
      EXCEPTION WHEN OTHERS THEN
        CONTINUE;
      END;
      CONTINUE WHEN v_node IS NULL OR jsonb_typeof(v_node -> 'timestamp') <> 'array';
      v_len := jsonb_array_length(v_node -> 'timestamp');
      INSERT INTO app.universe_daily (symbol, d, market, close, prev_close, amount, src)
      SELECT v_sym.symbol,
             (to_timestamp((t #>> '{}')::double precision) AT TIME ZONE app.universe_tz(p_market))::date,
             p_market, (v_node -> 'indicators' -> 'quote' -> 0 -> 'close' ->> (k - 1)::int)::double precision, NULL,
             (v_node -> 'indicators' -> 'quote' -> 0 -> 'close' ->> (k - 1)::int)::double precision
               * COALESCE((v_node -> 'indicators' -> 'quote' -> 0 -> 'volume' ->> (k - 1)::int)::double precision, 0), 'tk'
        FROM jsonb_array_elements(v_node -> 'timestamp') WITH ORDINALITY AS e(t, k)
       WHERE k > v_len - 65
         AND (v_node -> 'indicators' -> 'quote' -> 0 -> 'close' ->> (k - 1)::int)::double precision > 0
      ON CONFLICT (symbol, d) DO NOTHING;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_rows := v_rows + v_n;
      UPDATE app.universe SET listed_on = COALESCE(listed_on,
        (to_timestamp((v_node -> 'timestamp' ->> 0)::double precision) AT TIME ZONE app.universe_tz(p_market))::date)
       WHERE symbol = v_sym.symbol;
      CONTINUE;
    END IF;
    v_fails := 0;
    UPDATE app.universe SET backfilled_on = current_date WHERE symbol = v_sym.symbol;
    v_done := v_done + 1;
    BEGIN
      v_node := (v_body::jsonb) -> 'data' -> v_code;
    EXCEPTION WHEN OTHERS THEN
      CONTINUE;
    END;
    v_bars := COALESCE(v_node -> 'qfqday', v_node -> 'day');
    CONTINUE WHEN v_bars IS NULL OR jsonb_typeof(v_bars) <> 'array' OR jsonb_array_length(v_bars) = 0;
    v_len := jsonb_array_length(v_bars);
    INSERT INTO app.universe_daily (symbol, d, market, close, prev_close, amount, src)
    SELECT v_sym.symbol, (b ->> 0)::date, p_market, (b ->> 2)::double precision, NULL,
           (b ->> 2)::double precision * (b ->> 5)::double precision * v_mult, 'tk'
      FROM jsonb_array_elements(v_bars) WITH ORDINALITY AS e(b, k)
     WHERE k > v_len - 65 AND (b ->> 0) ~ '^\d{4}-\d{2}-\d{2}$' AND (b ->> 2)::double precision > 0
    ON CONFLICT (symbol, d) DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_rows := v_rows + v_n;
    -- 140 bars requested: fewer means a young listing, so the first bar is its first trading day.
    UPDATE app.universe SET listed_on = COALESCE(listed_on, (v_bars -> 0 ->> 0)::date) WHERE symbol = v_sym.symbol;
  END LOOP;
  RETURN jsonb_build_object('done', v_done, 'rows', v_rows);
END;
$$;

CREATE OR REPLACE FUNCTION app.universe_rebuild(p_market text, p_force boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  v_rule app.universe_rules%ROWTYPE;
  v_d date;
  v_old integer;
  v_new integer;
  v_added integer;
  v_dropped integer;
BEGIN
  SELECT * INTO v_rule FROM app.universe_rules WHERE market = p_market;
  SELECT max(d) INTO v_d FROM app.universe_daily WHERE market = p_market AND src <> 'tk';
  IF v_d IS NULL THEN RAISE EXCEPTION 'no snapshot for %', p_market; END IF;

  CREATE TEMP TABLE IF NOT EXISTS tmp_cal (d date PRIMARY KEY, rn integer) ON COMMIT DROP;
  DELETE FROM tmp_cal;
  INSERT INTO tmp_cal (d, rn)
  SELECT d, row_number() OVER (ORDER BY d DESC)
    FROM (SELECT d FROM app.universe_daily WHERE market = p_market AND d <= v_d AND d > v_d - 130
          GROUP BY d HAVING count(*) >= 30) x;

  CREATE TEMP TABLE IF NOT EXISTS tmp_stats (symbol text PRIMARY KEY, amt20 double precision, sig double precision, n integer) ON COMMIT DROP;
  DELETE FROM tmp_stats;
  INSERT INTO tmp_stats (symbol, amt20, sig, n)
  WITH a AS (
    SELECT h.symbol, sum(COALESCE(h.amount, 0)) / 20.0 AS amt20
      FROM app.universe_daily h JOIN tmp_cal c ON c.d = h.d AND c.rn <= 20
     WHERE h.market = p_market
     GROUP BY h.symbol
  ), r AS (
    SELECT h.symbol, c.rn,
           lag(c.rn) OVER w AS prn,
           ln(h.close / NULLIF(lag(h.close) OVER w, 0)) AS lr
      FROM app.universe_daily h JOIN tmp_cal c ON c.d = h.d AND c.rn <= 61
     WHERE h.market = p_market AND h.close > 0
    WINDOW w AS (PARTITION BY h.symbol ORDER BY h.d)
  ), s AS (
    SELECT symbol, stddev_samp(lr) * sqrt(252) AS sig, count(*)::integer AS n
      FROM r WHERE prn = rn + 1 AND lr IS NOT NULL AND abs(lr) < 0.4
     GROUP BY symbol
  )
  SELECT a.symbol, a.amt20, s.sig, COALESCE(s.n, 0) FROM a LEFT JOIN s USING (symbol);

  UPDATE app.universe u
     SET amt20 = t.amt20,
         sigma_raw = t.sig,
         n_ret = t.n,
         sigma = CASE WHEN t.sig IS NULL OR t.n < 20 THEN NULL
                      ELSE round(LEAST(GREATEST(t.sig, v_rule.sigma_floor), v_rule.sigma_cap)::numeric, 6)::double precision END
    FROM tmp_stats t
   WHERE t.symbol = u.symbol AND u.market = p_market;

  CREATE TEMP TABLE IF NOT EXISTS tmp_sel (symbol text PRIMARY KEY) ON COMMIT DROP;
  DELETE FROM tmp_sel;
  INSERT INTO tmp_sel (symbol)
  WITH cand AS (
    SELECT u.*, EXISTS (SELECT 1 FROM app.universe_pinned p WHERE p.symbol = u.symbol) AS pinned
      FROM app.universe u
      JOIN app.universe_daily t ON t.symbol = u.symbol AND t.d = v_d AND t.amount > 0
     WHERE u.market = p_market AND u.last_date = v_d AND u.close > 0 AND u.sigma > 0
  ), ranked AS (
    SELECT symbol, row_number() OVER (ORDER BY amt20 DESC) AS k
      FROM cand
     WHERE NOT pinned
       AND kind = 'stock'
       AND amt20 >= v_rule.min_amt20
       AND close >= v_rule.min_price
       AND ((listed_on IS NOT NULL AND listed_on <= v_d - v_rule.min_listed_days)
            OR (listed_on IS NULL AND p_market <> 'CN' AND n_ret >= 55))
       AND (p_market <> 'CN' OR name !~ '(ST|退)')
  )
  SELECT symbol FROM cand WHERE pinned
  UNION
  SELECT symbol FROM ranked WHERE v_rule.cap IS NULL OR k <= v_rule.cap;

  SELECT count(*) INTO v_new FROM tmp_sel;
  SELECT count(*) INTO v_old FROM app.universe WHERE market = p_market AND active;
  IF NOT p_force AND v_old >= 50 AND v_new < v_old * 0.6 THEN
    INSERT INTO app.universe_runs (market, step, ok, info)
    VALUES (p_market, 'rebuild', false, jsonb_build_object('reason', 'too few names, kept old list', 'old', v_old, 'new', v_new, 'as_of', v_d));
    RETURN jsonb_build_object('ok', false, 'old', v_old, 'new', v_new);
  END IF;

  SELECT count(*) INTO v_added FROM tmp_sel s JOIN app.universe u USING (symbol) WHERE NOT u.active;
  SELECT count(*) INTO v_dropped FROM app.universe u WHERE u.market = p_market AND u.active AND NOT EXISTS (SELECT 1 FROM tmp_sel s WHERE s.symbol = u.symbol);

  UPDATE app.universe u
     SET active = x.sel,
         ever_active = u.ever_active OR x.sel,
         activated_at = CASE WHEN x.sel AND NOT u.active THEN now() ELSE u.activated_at END,
         dropped_at = CASE WHEN x.sel THEN NULL WHEN u.active THEN now() ELSE u.dropped_at END,
         rank = x.rk
    FROM (
      SELECT u2.symbol, (s.symbol IS NOT NULL) AS sel,
             CASE WHEN s.symbol IS NOT NULL THEN row_number() OVER (PARTITION BY (s.symbol IS NOT NULL) ORDER BY u2.amt20 DESC NULLS LAST) END AS rk
        FROM app.universe u2 LEFT JOIN tmp_sel s ON s.symbol = u2.symbol
       WHERE u2.market = p_market
    ) x
   WHERE x.symbol = u.symbol;

  UPDATE app.universe SET grp = 'ADR' WHERE market = p_market AND grp IS NULL AND symbol IN (SELECT symbol FROM app.universe_pinned WHERE note = 'adr');
  DELETE FROM app.universe_daily WHERE market = p_market AND d < v_d - 130;
  DELETE FROM app.universe WHERE market = p_market AND NOT ever_active AND (last_date IS NULL OR last_date < v_d - 130);

  INSERT INTO app.universe_runs (market, step, ok, info)
  VALUES (p_market, 'rebuild', true, jsonb_build_object('as_of', v_d, 'active', v_new, 'added', v_added, 'dropped', v_dropped));
  RETURN jsonb_build_object('ok', true, 'as_of', v_d, 'active', v_new, 'added', v_added, 'dropped', v_dropped);
END;
$$;

CREATE OR REPLACE FUNCTION app.universe_refresh(p_markets text[] DEFAULT ARRAY['CN', 'HK', 'US'], p_backfill integer DEFAULT 80)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public, extensions
AS $$
DECLARE
  v_m text;
  v_out jsonb := '{}'::jsonb;
  v_part jsonb;
BEGIN
  FOREACH v_m IN ARRAY p_markets LOOP
    v_part := '{}'::jsonb;
    BEGIN
      v_part := v_part || jsonb_build_object('snapshot', app.universe_snapshot(v_m));
      v_part := v_part || jsonb_build_object('backfill', app.universe_backfill(v_m, p_backfill));
      v_part := v_part || jsonb_build_object('rebuild', app.universe_rebuild(v_m));
    EXCEPTION WHEN OTHERS THEN
      v_part := v_part || jsonb_build_object('error', SQLERRM);
      INSERT INTO app.universe_runs (market, step, ok, info) VALUES (v_m, 'refresh', false, v_part);
    END;
    v_out := v_out || jsonb_build_object(v_m, v_part);
  END LOOP;
  INSERT INTO app.universe_runs (market, step, ok, info) VALUES (array_to_string(p_markets, ','), 'refresh', NOT (v_out::text LIKE '%"error"%'), v_out);
  RETURN v_out;
END;
$$;

-- ---------- read APIs ----------
CREATE OR REPLACE FUNCTION app.universe_list()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, public
AS $$
  SELECT jsonb_build_object(
    'updated_at', (SELECT max(at) FROM app.universe_runs WHERE step = 'rebuild' AND ok),
    'as_of', (SELECT jsonb_object_agg(market, d) FROM (SELECT market, max(last_date) d FROM app.universe WHERE active GROUP BY market) z),
    'counts', (SELECT jsonb_object_agg(market, n) FROM (SELECT market, count(*) n FROM app.universe WHERE active GROUP BY market) z),
    'cols', jsonb_build_array('symbol','name','market','py','sigma','close','prev_close','amt20','rank','active','grp','as_of','kind'),
    'rows', COALESCE((
      SELECT jsonb_agg(jsonb_build_array(symbol, name, market, py, sigma, close, prev_close,
                                         round(COALESCE(amt20, 0)::numeric), rank, CASE WHEN active THEN 1 ELSE 0 END,
                                         grp, last_date, kind)
                       ORDER BY market, active DESC, rank NULLS LAST)
        FROM app.universe
       WHERE (active OR (ever_active AND dropped_at > now() - interval '90 days')) AND sigma > 0
    ), '[]'::jsonb)
  );
$$;

CREATE OR REPLACE FUNCTION app.universe_get(p_symbol text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, public
AS $$
  SELECT jsonb_build_object('symbol', symbol, 'name', name, 'market', market, 'sigma', sigma,
                            'sigma_source', 'rv60', 'active', active, 'close', close,
                            'prev_close', prev_close, 'as_of', last_date, 'group', grp, 'kind', kind)
    FROM app.universe WHERE symbol = p_symbol;
$$;

CREATE OR REPLACE FUNCTION app.universe_closes(p_symbols text[], p_from date)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, public
AS $$
  SELECT COALESCE(jsonb_object_agg(symbol, bars), '{}'::jsonb)
    FROM (
      SELECT symbol, jsonb_agg(jsonb_build_object('date', d, 'close', close) ORDER BY d) AS bars
        FROM app.universe_daily
       WHERE symbol = ANY (p_symbols[1:60]) AND d >= p_from
       GROUP BY symbol
    ) z;
$$;

CREATE OR REPLACE FUNCTION public.universe_list()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.universe_list(); $$;
CREATE OR REPLACE FUNCTION public.universe_get(p_symbol text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.universe_get(p_symbol); $$;
CREATE OR REPLACE FUNCTION public.universe_closes(p_symbols text[], p_from date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.universe_closes(p_symbols, p_from); $$;

REVOKE ALL ON FUNCTION app.universe_refresh(text[], integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.universe_snapshot(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.universe_backfill(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.universe_rebuild(text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.universe_http(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.universe_ingest_em(text, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.universe_put(text, text, text, double precision, double precision, double precision, date, date, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.universe_qt(text, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.universe_get(text) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    GRANT EXECUTE ON FUNCTION public.universe_list() TO anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.universe_closes(text[], date) TO anon, authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.universe_get(text) TO service_role;
    GRANT ALL ON app.universe, app.universe_daily, app.universe_rules, app.universe_pinned, app.universe_runs TO service_role;
    GRANT USAGE, SELECT ON SEQUENCE app.universe_runs_id_seq TO service_role;
  END IF;
END $$;

-- Daily refresh (UTC). 08:40 UTC = 16:40 北京 (A股/港股收盘后)；22:30 UTC = 06:30 北京 (美股收盘后)。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('taikongbi-universe-asia', 'taikongbi-universe-us');
    PERFORM cron.schedule('taikongbi-universe-asia', '40 8 * * 1-5', $job$SELECT app.universe_refresh(ARRAY['CN','HK']);$job$);
    PERFORM cron.schedule('taikongbi-universe-us', '30 22 * * 1-5', $job$SELECT app.universe_refresh(ARRAY['US']);$job$);
  END IF;
END $$;

-- place_order: same ledger logic plus the universe guard.
CREATE OR REPLACE FUNCTION app.place_order(p_user_id uuid, p_order jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public'
AS $$
DECLARE
  v_side text := p_order ->> 'side';
  v_tenor integer := (p_order ->> 'tenor')::integer;
  v_notional bigint := (p_order ->> 'notional_cents')::bigint;
  v_strike numeric := (p_order ->> 'strike')::numeric;
  v_sigma numeric := (p_order ->> 'sigma')::numeric;
  v_price numeric := COALESCE((p_order ->> 'price')::numeric, v_strike);
  v_expected numeric := NULLIF(p_order ->> 'expected_price', '')::numeric;
  v_quote jsonb;
  v_premium bigint;
  v_fee bigint;
  v_total bigint;
  v_account app.accounts%ROWTYPE;
  v_profile app.profiles%ROWTYPE;
  v_snap bigint;
  v_pos app.positions%ROWTYPE;
  v_opened date;
  v_expiry date;
  v_label text;
  v_uni app.universe%ROWTYPE;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION '未登录';
  END IF;
  SELECT * INTO v_profile FROM app.profiles WHERE id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '账户不存在';
  END IF;
  -- Universe guard: only names on today's tradable list; σ, name and market come from the server list.
  -- (Only skipped while the list has never been filled, e.g. a fresh test database.)
  IF EXISTS (SELECT 1 FROM app.universe WHERE active) THEN
    SELECT * INTO v_uni FROM app.universe WHERE symbol = p_order ->> 'symbol';
    IF NOT FOUND OR NOT v_uni.active THEN
      RAISE EXCEPTION '这只股票不在可交易名单里，暂不能新开仓';
    END IF;
    IF NOT (v_uni.sigma > 0) THEN
      RAISE EXCEPTION '没有波动率，无法定价';
    END IF;
    v_sigma := v_uni.sigma;
    p_order := p_order || jsonb_build_object('market', v_uni.market, 'name', v_uni.name,
                                             'sigma', v_uni.sigma, 'sigma_source', 'rv60');
  END IF;
  IF v_side NOT IN ('call', 'put') THEN
    RAISE EXCEPTION '方向只支持看涨或看跌';
  END IF;
  IF v_tenor NOT IN (15, 30) THEN
    RAISE EXCEPTION '期限只支持 15 天或 30 天';
  END IF;
  IF v_notional IS NULL OR v_notional < app.min_notional_cents() THEN
    RAISE EXCEPTION '名义本金至少 100 枚';
  END IF;
  IF v_price IS NULL OR v_price <= 0 OR v_strike IS NULL OR v_strike <= 0 THEN
    RAISE EXCEPTION '价格无效';
  END IF;
  IF v_sigma IS NULL OR v_sigma <= 0 THEN
    RAISE EXCEPTION '没有波动率，无法定价';
  END IF;
  IF COALESCE(p_order ->> 'market', '') NOT IN ('CN', 'HK', 'US') THEN
    RAISE EXCEPTION '市场无效';
  END IF;
  IF v_expected IS NOT NULL AND v_price > 0 THEN
    IF abs(v_expected - v_price) / GREATEST(v_expected, v_price) > 0.000001
       AND abs(v_expected - v_price) >= 0.00005 THEN
      RAISE EXCEPTION '价格已更新，请确认后再支付'
        USING ERRCODE = 'P0409',
              DETAIL = 'PRICE_CHANGED',
              HINT = v_price::text;
    END IF;
  END IF;

  v_quote := app.quote_cents(v_sigma, v_tenor, v_notional);
  v_premium := (v_quote ->> 'premium_cents')::bigint;
  v_fee := (v_quote ->> 'fee_cents')::bigint;
  v_total := (v_quote ->> 'total_cents')::bigint;
  v_opened := COALESCE(NULLIF(p_order ->> 'opened_on', '')::date, app.today_beijing());
  v_expiry := COALESCE(NULLIF(p_order ->> 'expiry_date', '')::date, app.add_days(v_opened, v_tenor));

  SELECT * INTO v_account FROM app.accounts WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '账户不存在';
  END IF;
  IF v_account.balance_cents < v_total THEN
    RAISE EXCEPTION '余额不足';
  END IF;

  INSERT INTO app.price_snapshots (
    symbol, market, price, prev_close, sigma, sigma_source, source, purpose, delayed, tick_time
  ) VALUES (
    p_order ->> 'symbol',
    p_order ->> 'market',
    v_price,
    NULLIF(p_order ->> 'prev_close', '')::numeric,
    v_sigma,
    NULLIF(p_order ->> 'sigma_source', ''),
    COALESCE(NULLIF(p_order ->> 'price_source', ''), 'tencent'),
    'order',
    COALESCE((p_order ->> 'delayed')::boolean, false),
    NULLIF(p_order ->> 'tick_time', '')::timestamptz
  ) RETURNING id INTO v_snap;

  INSERT INTO app.positions (
    account_id, user_id, symbol, name, market, side, tenor,
    notional_cents, strike, sigma, sigma_source, premium_rate, premium_cents, fee_cents,
    opened_on, expiry_date, status, open_snapshot_id
  ) VALUES (
    v_account.id, p_user_id,
    p_order ->> 'symbol',
    COALESCE(p_order ->> 'name', p_order ->> 'symbol'),
    p_order ->> 'market',
    v_side, v_tenor, v_notional, v_strike, v_sigma,
    NULLIF(p_order ->> 'sigma_source', ''),
    (v_quote ->> 'rate')::numeric, v_premium, v_fee,
    v_opened, v_expiry, 'open', v_snap
  ) RETURNING * INTO v_pos;

  v_label := v_pos.name || ' ' || CASE WHEN v_side = 'call' THEN '看涨' ELSE '看跌' END || ' ' || v_tenor || '天';

  UPDATE app.accounts
     SET balance_cents = balance_cents - v_total,
         escrow_cents = escrow_cents + v_premium
   WHERE id = v_account.id
   RETURNING * INTO v_account;

  INSERT INTO app.ledger_entries (account_id, user_id, position_id, kind, reason, amount_cents, note)
  VALUES (v_account.id, p_user_id, v_pos.id, 'burn', 'fee', v_fee, '销毁手续费 · ' || v_label);

  INSERT INTO app.ledger_entries (account_id, user_id, position_id, kind, reason, amount_cents, note)
  VALUES (v_account.id, p_user_id, v_pos.id, 'hold', 'premium_escrow', v_premium, '权利金托管至结算 · ' || v_label);

  RETURN jsonb_build_object(
    'ok', true,
    'position', to_jsonb(v_pos),
    'account', to_jsonb(v_account),
    'quote', v_quote
  );
END;
$$;
REVOKE ALL ON FUNCTION app.place_order(uuid, jsonb) FROM PUBLIC;
