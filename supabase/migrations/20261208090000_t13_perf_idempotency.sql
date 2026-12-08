-- T-13: pg_net timeout, faster bot_universe, idempotent place_order, exchange duplicate re-check.
-- 1) pg_net client timeout 8 s -> 30 s (setting http_timeout_ms). Edge functions keep running after a
--    client timeout, but the response is lost, so cron logs look failed; board/bots took 3-8+ s in US hours.
-- 2) app.bot_universe(): LATERAL per-symbol lookup (same output).
-- 3) app.positions.client_request_id + unique (user_id, client_request_id): place_order returns the
--    first position for a repeated request_id (double tap / retry / two tabs).
-- 4) app.tk_exchange(): re-check request_id after taking the market lock.

ALTER TABLE app.positions ADD COLUMN IF NOT EXISTS client_request_id text;
CREATE UNIQUE INDEX IF NOT EXISTS positions_user_client_request_uidx
  ON app.positions (user_id, client_request_id) WHERE client_request_id IS NOT NULL;

CREATE OR REPLACE FUNCTION app.http_post_service(p_url_key text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public'
AS $function$
DECLARE
  v_url text;
  v_key text;
  v_id bigint;
  v_headers jsonb;
  v_timeout integer;
BEGIN
  SELECT value INTO v_url FROM app.settings WHERE key = p_url_key;
  SELECT value INTO v_key FROM app.settings WHERE key = 'service_role_key';
  IF v_url IS NULL OR v_url = '' THEN
    RAISE NOTICE '% is not set; skip', p_url_key;
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'net' AND p.proname = 'http_post'
  ) THEN
    RAISE NOTICE 'pg_net is not available; skip';
    RETURN NULL;
  END IF;
  v_timeout := LEAST(GREATEST(COALESCE(NULLIF(app.setting_num('http_timeout_ms', 30000), 0), 30000), 5000), 120000)::integer;
  v_headers := jsonb_build_object(
    'Content-Type', 'application/json',
    'Authorization', 'Bearer ' || COALESCE(v_key, ''),
    'apikey', COALESCE(v_key, '')
  );
  BEGIN
    -- url, body, params, headers, timeout (matches current pg_net).
    EXECUTE
      'SELECT net.http_post($1, $2, $3, $4, $5)'
      INTO v_id
      USING v_url, '{}'::jsonb, '{}'::jsonb, v_headers, v_timeout;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'http_post_service % failed: %', p_url_key, SQLERRM;
    RETURN NULL;
  END;
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION app.bot_universe()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public'
AS $function$
  -- T-13: per-symbol LATERAL lookup of the last 21 daily closes (index (symbol, d)) instead of
  -- windowing 45 days of every symbol. Same output, ~150 ms instead of 0.4-3.8 s.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'symbol', u.symbol,
           'name', u.name,
           'market', u.market,
           'sigma', u.sigma,
           'close', u.close,
           'prev_close', u.prev_close,
           'rank', u.rank,
           'r5', CASE WHEN r.a[6] > 0 AND r.a[1] > 0 THEN round((r.a[1] / r.a[6] - 1)::numeric, 5) END,
           'r20', CASE WHEN r.a[21] > 0 AND r.a[1] > 0 THEN round((r.a[1] / r.a[21] - 1)::numeric, 5) END
         ) ORDER BY u.market, u.rank NULLS LAST), '[]'::jsonb)
    FROM app.universe u
    LEFT JOIN LATERAL (
      SELECT array_agg(x.close ORDER BY x.d DESC) AS a
        FROM (SELECT d.close, d.d
                FROM app.universe_daily d
               WHERE d.symbol = u.symbol AND d.d >= (app.today_beijing() - 45)
               ORDER BY d.d DESC
               LIMIT 21) x
    ) r ON true
   WHERE u.active AND u.sigma > 0 AND u.close > 0;
$function$;

CREATE OR REPLACE FUNCTION app.place_order(p_user_id uuid, p_order jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public'
AS $function$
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
  v_req text := NULLIF(left(trim(COALESCE(p_order ->> 'request_id', '')), 80), '');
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
  -- Idempotency: same user + same request_id returns the first order instead of opening another one.
  -- Checked after the account row lock, so two concurrent retries are serialised.
  IF v_req IS NOT NULL THEN
    SELECT * INTO v_pos FROM app.positions WHERE user_id = p_user_id AND client_request_id = v_req;
    IF FOUND THEN
      SELECT * INTO v_account FROM app.accounts WHERE user_id = p_user_id;
      RETURN jsonb_build_object('ok', true, 'duplicate', true, 'position', to_jsonb(v_pos),
                                'account', to_jsonb(v_account), 'quote', app.quote_cents(v_pos.sigma, v_pos.tenor, v_pos.notional_cents));
    END IF;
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
    opened_on, expiry_date, status, open_snapshot_id, client_request_id
  ) VALUES (
    v_account.id, p_user_id,
    p_order ->> 'symbol',
    COALESCE(p_order ->> 'name', p_order ->> 'symbol'),
    p_order ->> 'market',
    v_side, v_tenor, v_notional, v_strike, v_sigma,
    NULLIF(p_order ->> 'sigma_source', ''),
    (v_quote ->> 'rate')::numeric, v_premium, v_fee,
    v_opened, v_expiry, 'open', v_snap, v_req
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
$function$;

CREATE OR REPLACE FUNCTION app.tk_exchange(p_user_id uuid, p_req jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public'
AS $function$
DECLARE
  v_side text := lower(COALESCE(p_req ->> 'side', ''));
  v_req text := NULLIF(trim(COALESCE(p_req ->> 'request_id', '')), '');
  v_expected double precision := NULLIF(p_req ->> 'expected_price', '')::double precision;
  v_amount bigint;
  v_prev app.tk_exchanges%ROWTYPE;
  s app.tk_market_state%ROWTYPE;
  v_acct app.accounts%ROWTYPE;
  v_treasury app.accounts%ROWTYPE;
  v_is_bot boolean;
  v_x double precision;
  v_outstanding bigint;
  q jsonb;
  v_tk bigint; v_usdt bigint; v_from_treasury bigint; v_mint bigint := 0;
  v_ex app.tk_exchanges%ROWTYPE;
  v_name text;
BEGIN
  IF p_user_id IS NULL OR p_user_id = app.treasury_user_id() THEN
    RAISE EXCEPTION '账户无效';
  END IF;
  IF v_side NOT IN ('buy', 'sell') THEN
    RAISE EXCEPTION '方向只支持 buy（USDT 换太空币）或 sell（太空币换 USDT）';
  END IF;
  IF v_req IS NULL OR length(v_req) > 80 THEN
    RAISE EXCEPTION '缺少请求编号';
  END IF;

  SELECT * INTO v_prev FROM app.tk_exchanges WHERE user_id = p_user_id AND request_id = v_req;
  IF FOUND THEN
    SELECT * INTO v_acct FROM app.accounts WHERE user_id = p_user_id;
    RETURN jsonb_build_object('ok', true, 'duplicate', true, 'exchange', to_jsonb(v_prev),
                              'account', to_jsonb(v_acct), 'market', app.tk_state(now()));
  END IF;

  IF v_side = 'buy' THEN
    v_amount := NULLIF(p_req ->> 'usdt_micros', '')::bigint;
    IF v_amount IS NULL OR v_amount < 1000000 THEN RAISE EXCEPTION '至少兑换 1 USDT'; END IF;
  ELSE
    v_amount := NULLIF(p_req ->> 'tk_cents', '')::bigint;
    IF v_amount IS NULL OR v_amount < 10000 THEN RAISE EXCEPTION '至少卖出 100 枚太空币'; END IF;
  END IF;

  PERFORM app.ensure_treasury();
  SELECT * INTO s FROM app.tk_market_state WHERE id = 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '兑换市场还没有初始化'; END IF;
  SELECT * INTO v_acct FROM app.accounts WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '账户不存在'; END IF;
  -- T-13: a concurrent retry with the same request_id may have committed while we waited for the locks.
  SELECT * INTO v_prev FROM app.tk_exchanges WHERE user_id = p_user_id AND request_id = v_req;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', true, 'duplicate', true, 'exchange', to_jsonb(v_prev),
                              'account', to_jsonb(v_acct), 'market', app.tk_state(now()));
  END IF;
  SELECT COALESCE(is_bot, false) INTO v_is_bot FROM app.profiles WHERE id = p_user_id;
  v_treasury := app.lock_treasury();

  v_x := app.tk_decay(s.pressure_usdt, s.pressure_at, now());
  v_outstanding := app.tk_outstanding_cents();
  q := app.tk_quote_calc(v_side, v_amount, s.reserve_micros, v_outstanding, v_x);

  IF v_expected IS NOT NULL AND v_expected > 0
     AND abs((q ->> 'avg_price')::double precision / v_expected - 1.0) > 0.01 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED',
      'error', '币价已变动，请看一眼新报价再确认', 'quote', q, 'market', app.tk_state(now()));
  END IF;

  v_tk := (q ->> 'tk_cents')::bigint;
  v_usdt := (q ->> 'usdt_micros')::bigint;
  IF v_tk <= 0 THEN RAISE EXCEPTION '兑换数量太小'; END IF;

  IF v_side = 'buy' THEN
    IF v_acct.usdt_micros < v_amount THEN RAISE EXCEPTION 'USDT 余额不足'; END IF;
    v_from_treasury := LEAST(GREATEST(v_treasury.balance_cents, 0), v_tk);
    v_mint := v_tk - v_from_treasury;
    UPDATE app.accounts SET usdt_micros = usdt_micros - v_amount, balance_cents = balance_cents + v_tk
     WHERE id = v_acct.id RETURNING * INTO v_acct;
    IF v_from_treasury > 0 THEN
      UPDATE app.accounts SET balance_cents = balance_cents - v_from_treasury
       WHERE id = v_treasury.id AND balance_cents >= v_from_treasury;
      IF NOT FOUND THEN RAISE EXCEPTION '系统库存异常'; END IF;
    END IF;
    UPDATE app.tk_market_state SET reserve_micros = reserve_micros + v_amount WHERE id = 1;
  ELSE
    IF v_acct.balance_cents < v_amount THEN RAISE EXCEPTION '可用太空币不足（持仓里托管的不算）'; END IF;
    IF v_usdt <= 0 THEN RAISE EXCEPTION '兑换数量太小'; END IF;
    IF s.reserve_micros < v_usdt THEN RAISE EXCEPTION '储备不足，暂时无法卖出这么多'; END IF;
    UPDATE app.accounts SET usdt_micros = usdt_micros + v_usdt, balance_cents = balance_cents - v_amount
     WHERE id = v_acct.id RETURNING * INTO v_acct;
    UPDATE app.accounts SET balance_cents = balance_cents + v_amount WHERE id = v_treasury.id;
    UPDATE app.tk_market_state SET reserve_micros = reserve_micros - v_usdt WHERE id = 1;
  END IF;

  UPDATE app.tk_market_state
     SET pressure_usdt = (q ->> 'pressure_after')::double precision, pressure_at = now(), updated_at = now()
   WHERE id = 1;

  INSERT INTO app.tk_exchanges (
    user_id, account_id, request_id, side, usdt_micros, gross_micros, fee_micros, tk_cents, minted_cents,
    base_price, avg_price, avg_premium, spot_before, spot_after, pressure_before, pressure_after,
    reserve_after, outstanding_after, is_bot
  ) VALUES (
    p_user_id, v_acct.id, v_req, v_side, v_usdt, (q ->> 'gross_micros')::bigint, (q ->> 'fee_micros')::bigint,
    v_tk, v_mint, (q ->> 'base_price')::double precision, (q ->> 'avg_price')::double precision,
    (q ->> 'avg_premium')::double precision, (q ->> 'spot_before')::double precision,
    (q ->> 'spot_after')::double precision, v_x, (q ->> 'pressure_after')::double precision,
    (q ->> 'reserve_after')::bigint, (q ->> 'outstanding_after')::bigint, v_is_bot
  ) RETURNING * INTO v_ex;

  v_name := to_char(v_usdt / 1000000.0, 'FM999,999,990.00') || ' USDT ⇄ ' || to_char(v_tk / 100.0, 'FM999,999,999,990.00') || ' 枚';
  IF v_side = 'buy' THEN
    INSERT INTO app.usdt_ledger (account_id, user_id, exchange_id, kind, amount_micros, note)
    VALUES (v_acct.id, p_user_id, v_ex.id, 'exchange_in', v_amount, '买入太空币 · ' || v_name || ' · 进储备');
    IF v_from_treasury > 0 THEN
      INSERT INTO app.ledger_entries (account_id, user_id, kind, reason, amount_cents, note) VALUES
        (v_treasury.id, v_treasury.user_id, 'transfer', 'exchange_buy', v_from_treasury, '兑换拨出 · ' || v_name),
        (v_acct.id, p_user_id, 'transfer', 'exchange_buy', v_from_treasury, '兑换拨入 · ' || v_name);
    END IF;
    IF v_mint > 0 THEN
      INSERT INTO app.ledger_entries (account_id, user_id, kind, reason, amount_cents, note)
      VALUES (v_acct.id, p_user_id, 'mint', 'exchange_mint', v_mint, '库存用完，按兑换价增发 · ' || v_name);
    END IF;
  ELSE
    INSERT INTO app.usdt_ledger (account_id, user_id, exchange_id, kind, amount_micros, note)
    VALUES (v_acct.id, p_user_id, v_ex.id, 'exchange_out', v_usdt, '卖出太空币 · ' || v_name || ' · 储备支出');
    INSERT INTO app.ledger_entries (account_id, user_id, kind, reason, amount_cents, note) VALUES
      (v_acct.id, p_user_id, 'transfer', 'exchange_sell', v_amount, '兑换卖出 · ' || v_name),
      (v_treasury.id, v_treasury.user_id, 'transfer', 'exchange_sell', v_amount, '兑换收回库存 · ' || v_name);
  END IF;

  PERFORM app.tk_record_price('exchange', v_ex.id);

  RETURN jsonb_build_object('ok', true, 'duplicate', false, 'exchange', to_jsonb(v_ex), 'quote', q,
                            'account', to_jsonb(v_acct), 'market', app.tk_state(now()));
END;
$function$;

-- T-13: universe_list payload: amt20 is not used by the frontend (gzip ~123 KB -> ~106 KB).
CREATE OR REPLACE FUNCTION app.universe_list()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public'
AS $function$
  SELECT jsonb_build_object(
    'updated_at', (SELECT max(at) FROM app.universe_runs WHERE step = 'rebuild' AND ok),
    'as_of', (SELECT jsonb_object_agg(market, d) FROM (SELECT market, max(last_date) d FROM app.universe WHERE active GROUP BY market) z),
    'counts', (SELECT jsonb_object_agg(market, n) FROM (SELECT market, count(*) n FROM app.universe WHERE active GROUP BY market) z),
    'cols', jsonb_build_array('symbol','name','market','py','sigma','close','prev_close','amt20','rank','active','grp','as_of','kind'),
    'rows', COALESCE((
      SELECT jsonb_agg(jsonb_build_array(symbol, name, market, py, sigma, close, prev_close,
                                         NULL, rank, CASE WHEN active THEN 1 ELSE 0 END,
                                         grp, last_date, kind)
                       ORDER BY market, active DESC, rank NULLS LAST)
        FROM app.universe
       WHERE (active OR (ever_active AND dropped_at > now() - interval '90 days')) AND sigma > 0
    ), '[]'::jsonb)
  );
$function$;
