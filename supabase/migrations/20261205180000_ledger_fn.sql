-- Shared ledger write path. Plain PostgreSQL 14+.
-- Node, Deno Edge Functions, and (later) a VPS all call these functions
-- so the mint / burn / escrow rules live in one place.
-- Functions are SECURITY DEFINER and are not granted to authenticated clients.

CREATE TABLE IF NOT EXISTS app.settings (
  key text PRIMARY KEY,
  value text NOT NULL
);

ALTER TABLE app.profiles
  ADD COLUMN IF NOT EXISTS display_name text,
  ADD COLUMN IF NOT EXISTS is_bot boolean NOT NULL DEFAULT false;

ALTER TABLE app.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.settings FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION app.signup_cents()
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT 100000000::bigint $$;

CREATE OR REPLACE FUNCTION app.large_notional_cents()
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT 5000000::bigint $$;

CREATE OR REPLACE FUNCTION app.min_notional_cents()
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT 10000::bigint $$;

CREATE OR REPLACE FUNCTION app.today_beijing(p_now timestamptz DEFAULT now())
RETURNS date
LANGUAGE sql
STABLE
AS $$
  SELECT ((p_now AT TIME ZONE 'UTC') + interval '8 hours')::date;
$$;

CREATE OR REPLACE FUNCTION app.add_days(p_date date, p_days integer)
RETURNS date
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT p_date + p_days;
$$;

CREATE OR REPLACE FUNCTION app.quote_cents(p_sigma numeric, p_tenor integer, p_notional_cents bigint)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT jsonb_build_object(
    'rate', 0.4 * p_sigma * sqrt(p_tenor::numeric / 365.0) * 1.08,
    'premium_cents', round(0.4 * p_sigma * sqrt(p_tenor::numeric / 365.0) * 1.08 * p_notional_cents)::bigint,
    'fee_cents', round(0.002 * p_notional_cents)::bigint,
    'total_cents',
      round(0.4 * p_sigma * sqrt(p_tenor::numeric / 365.0) * 1.08 * p_notional_cents)::bigint
      + round(0.002 * p_notional_cents)::bigint
  );
$$;

CREATE OR REPLACE FUNCTION app.payoff_cents(
  p_side text,
  p_strike numeric,
  p_settle_price numeric,
  p_notional_cents bigint
)
RETURNS bigint
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_strike <= 0 OR p_settle_price <= 0 OR p_notional_cents <= 0 THEN 0
    WHEN p_side = 'call' THEN round((GREATEST(p_settle_price - p_strike, 0) / p_strike) * p_notional_cents)::bigint
    WHEN p_side = 'put'  THEN round((GREATEST(p_strike - p_settle_price, 0) / p_strike) * p_notional_cents)::bigint
    ELSE 0
  END;
$$;

CREATE OR REPLACE FUNCTION app.mask_email(p_email text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_email IS NULL OR position('@' in p_email) = 0 THEN '匿名'
    ELSE
      left(split_part(p_email, '@', 1), 2)
      || '***@'
      || split_part(p_email, '@', 2)
  END;
$$;

CREATE OR REPLACE FUNCTION app.admin_email_list()
RETURNS text[]
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(
    (
      SELECT string_to_array(lower(value), ',')
      FROM app.settings WHERE key = 'admin_emails'
    ),
    ARRAY[]::text[]
  );
$$;

CREATE OR REPLACE FUNCTION app.is_admin_email(p_email text)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT lower(trim(p_email)) = ANY (
    SELECT trim(both FROM unnest(app.admin_email_list()))
  );
$$;

CREATE OR REPLACE FUNCTION app.ensure_account(
  p_user_id uuid,
  p_email text,
  p_is_admin boolean DEFAULT false,
  p_display_name text DEFAULT NULL,
  p_is_bot boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  v_email text := lower(trim(p_email));
  v_profile app.profiles%ROWTYPE;
  v_account app.accounts%ROWTYPE;
  v_created boolean := false;
  v_id uuid;
  v_admin boolean;
BEGIN
  IF v_email IS NULL OR v_email NOT LIKE '%@%' THEN
    RAISE EXCEPTION '请输入有效邮箱';
  END IF;
  v_admin := COALESCE(p_is_admin, false) OR app.is_admin_email(v_email);

  SELECT * INTO v_profile FROM app.profiles WHERE email = v_email;
  IF NOT FOUND AND p_user_id IS NOT NULL THEN
    SELECT * INTO v_profile FROM app.profiles WHERE id = p_user_id;
  END IF;

  IF FOUND THEN
    UPDATE app.profiles
       SET is_admin = CASE WHEN v_admin THEN true ELSE app.profiles.is_admin END,
           display_name = COALESCE(NULLIF(p_display_name, ''), app.profiles.display_name)
     WHERE id = v_profile.id
     RETURNING * INTO v_profile;
    SELECT * INTO v_account FROM app.accounts WHERE user_id = v_profile.id;
    RETURN jsonb_build_object(
      'created', false,
      'profile', to_jsonb(v_profile),
      'account', to_jsonb(v_account)
    );
  END IF;

  v_id := COALESCE(p_user_id, gen_random_uuid());
  INSERT INTO app.profiles (id, email, is_admin, display_name, is_bot)
  VALUES (v_id, v_email, v_admin, NULLIF(p_display_name, ''), COALESCE(p_is_bot, false))
  RETURNING * INTO v_profile;

  INSERT INTO app.accounts (user_id, balance_cents, escrow_cents)
  VALUES (v_profile.id, app.signup_cents(), 0)
  RETURNING * INTO v_account;

  INSERT INTO app.ledger_entries (account_id, user_id, kind, reason, amount_cents, note)
  VALUES (v_account.id, v_profile.id, 'mint', 'signup', app.signup_cents(), '开户增发 1,000,000 枚');

  v_created := true;
  RETURN jsonb_build_object(
    'created', v_created,
    'profile', to_jsonb(v_profile),
    'account', to_jsonb(v_account)
  );
END;
$$;

CREATE OR REPLACE FUNCTION app.ensure_my_account()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  v_uid uuid := app.current_user_id();
  v_email text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION '未登录';
  END IF;
  BEGIN
    v_email := NULLIF(current_setting('request.jwt.claim.email', true), '');
  EXCEPTION WHEN OTHERS THEN
    v_email := NULL;
  END;
  IF v_email IS NULL THEN
    BEGIN
      v_email := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email';
    EXCEPTION WHEN OTHERS THEN
      v_email := NULL;
    END;
  END IF;
  IF v_email IS NULL THEN
    SELECT email INTO v_email FROM app.profiles WHERE id = v_uid;
  END IF;
  IF v_email IS NULL THEN
    RAISE EXCEPTION '登录令牌里没有邮箱';
  END IF;
  RETURN app.ensure_account(v_uid, v_email, app.is_admin_email(v_email), NULL, false);
END;
$$;

CREATE OR REPLACE FUNCTION app.place_order(p_user_id uuid, p_order jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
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
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION '未登录';
  END IF;
  SELECT * INTO v_profile FROM app.profiles WHERE id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '账户不存在';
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

CREATE OR REPLACE FUNCTION app.settle_position(
  p_position_id uuid,
  p_settle jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  v_pos app.positions%ROWTYPE;
  v_account app.accounts%ROWTYPE;
  v_price numeric := (p_settle ->> 'price')::numeric;
  v_date date := COALESCE(NULLIF(p_settle ->> 'settle_date', '')::date, app.today_beijing());
  v_payoff bigint;
  v_premium bigint;
  v_pnl bigint;
  v_snap bigint;
  v_kind text;
  v_reason text;
  v_note text;
  v_minted bigint := 0;
  v_burned bigint := 0;
  v_how text := COALESCE(NULLIF(p_settle ->> 'how', ''), '到期结算');
  v_label text;
BEGIN
  SELECT * INTO v_pos FROM app.positions WHERE id = p_position_id AND status = 'open' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '持仓不存在';
  END IF;
  IF v_price IS NULL OR v_price <= 0 THEN
    RAISE EXCEPTION '结算价无效';
  END IF;

  v_payoff := app.payoff_cents(v_pos.side, v_pos.strike, v_price, v_pos.notional_cents);
  v_premium := v_pos.premium_cents;
  v_pnl := v_payoff - v_premium;
  v_label := v_pos.name || ' ' || CASE WHEN v_pos.side = 'call' THEN '看涨' ELSE '看跌' END || ' ' || v_pos.tenor || '天';

  SELECT * INTO v_account FROM app.accounts WHERE id = v_pos.account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '账户不存在';
  END IF;
  IF v_account.escrow_cents < v_premium THEN
    RAISE EXCEPTION '托管权利金不足，账本异常';
  END IF;

  INSERT INTO app.price_snapshots (
    symbol, market, price, prev_close, sigma, sigma_source, source, purpose, delayed, tick_time
  ) VALUES (
    v_pos.symbol, v_pos.market, v_price,
    NULLIF(p_settle ->> 'prev_close', '')::numeric,
    COALESCE(NULLIF(p_settle ->> 'sigma', '')::numeric, v_pos.sigma),
    COALESCE(NULLIF(p_settle ->> 'sigma_source', ''), v_pos.sigma_source),
    COALESCE(NULLIF(p_settle ->> 'source', ''), 'tencent'),
    'settlement',
    COALESCE((p_settle ->> 'delayed')::boolean, false),
    NULLIF(p_settle ->> 'tick_time', '')::timestamptz
  ) RETURNING id INTO v_snap;

  UPDATE app.accounts
     SET escrow_cents = escrow_cents - v_premium,
         balance_cents = balance_cents + v_payoff
   WHERE id = v_account.id;

  IF v_pnl > 0 THEN
    v_minted := v_pnl; v_kind := 'mint'; v_reason := 'settlement_profit';
    v_note := '增发 · ' || v_how || ' · ' || v_label || ' 净盈利';
  ELSIF v_pnl < 0 THEN
    v_burned := -v_pnl; v_kind := 'burn'; v_reason := 'settlement_loss';
    v_note := '销毁 · ' || v_how || ' · ' || v_label || ' 净亏损';
  ELSE
    v_kind := 'flat'; v_reason := 'settlement_flat';
    v_note := '结算持平 · ' || v_how || ' · ' || v_label;
  END IF;

  INSERT INTO app.ledger_entries (account_id, user_id, position_id, kind, reason, amount_cents, note)
  VALUES (v_account.id, v_pos.user_id, v_pos.id, v_kind, v_reason, COALESCE(NULLIF(v_minted, 0), v_burned), v_note);

  UPDATE app.positions SET
    status = 'settled',
    settle_price = v_price,
    settle_date = v_date,
    payoff_cents = v_payoff,
    pnl_cents = v_pnl,
    settled_at = now(),
    settle_snapshot_id = v_snap
  WHERE id = v_pos.id AND status = 'open'
  RETURNING * INTO v_pos;

  RETURN jsonb_build_object(
    'ok', true,
    'position', to_jsonb(v_pos),
    'payoff_cents', v_payoff,
    'pnl_cents', v_pnl,
    'minted_cents', v_minted,
    'burned_cents', v_burned
  );
END;
$$;

CREATE OR REPLACE FUNCTION app.expired_positions(p_as_of date DEFAULT app.today_beijing())
RETURNS SETOF app.positions
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, public
AS $$
  SELECT * FROM app.positions
   WHERE status = 'open' AND expiry_date <= p_as_of
   ORDER BY expiry_date, opened_at;
$$;

CREATE OR REPLACE FUNCTION app.admin_overview()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  v_totals jsonb;
  v_clients jsonb;
  v_exposure jsonb;
  v_large jsonb;
  v_pnl bigint;
  v_fees bigint;
BEGIN
  SELECT to_jsonb(s) || jsonb_build_object(
    'ok', s.circulating_cents = s.balance_cents + s.escrow_cents
  ) INTO v_totals FROM app.supply_totals s;

  SELECT COALESCE(jsonb_agg(row_to_json(c) ORDER BY c.created_at), '[]'::jsonb)
    INTO v_clients
    FROM (
      SELECT p.id, p.email, p.display_name, p.is_admin, p.is_bot, p.created_at,
             a.balance_cents, a.escrow_cents,
             COALESCE((
               SELECT SUM(amount_cents) FROM app.ledger_entries e
                WHERE e.user_id = p.id AND e.kind = 'mint' AND e.reason <> 'signup'
             ), 0) AS profit_minted_cents,
             COALESCE((
               SELECT SUM(amount_cents) FROM app.ledger_entries e
                WHERE e.user_id = p.id AND e.kind = 'burn' AND e.reason = 'settlement_loss'
             ), 0) AS loss_burned_cents,
             COALESCE((
               SELECT SUM(amount_cents) FROM app.ledger_entries e
                WHERE e.user_id = p.id AND e.reason = 'fee'
             ), 0) AS fees_cents,
             (SELECT COUNT(*) FROM app.positions pos WHERE pos.user_id = p.id AND pos.status = 'open') AS open_positions
        FROM app.profiles p
        JOIN app.accounts a ON a.user_id = p.id
    ) c;

  SELECT COALESCE(jsonb_agg(row_to_json(x) ORDER BY x.notional_cents DESC), '[]'::jsonb)
    INTO v_exposure
    FROM (
      SELECT symbol, name, market, side,
             COUNT(*)::int AS positions,
             SUM(notional_cents)::bigint AS notional_cents,
             SUM(premium_cents)::bigint AS premium_cents
        FROM app.positions
       WHERE status = 'open'
       GROUP BY symbol, name, market, side
    ) x;

  SELECT COALESCE(jsonb_agg(row_to_json(l)), '[]'::jsonb)
    INTO v_large
    FROM (
      SELECT * FROM app.positions
       WHERE notional_cents >= app.large_notional_cents()
       ORDER BY notional_cents DESC, opened_at DESC
       LIMIT 50
    ) l;

  SELECT COALESCE(SUM(pnl_cents), 0)::bigint,
         COALESCE(SUM(fee_cents), 0)::bigint
    INTO v_pnl, v_fees
    FROM app.positions;

  RETURN jsonb_build_object(
    'totals', v_totals,
    'system_pnl_cents', -v_pnl,
    'fees_burned_cents', v_fees,
    'clients', v_clients,
    'exposure', v_exposure,
    'large_orders', v_large,
    'large_notional_cents', app.large_notional_cents()
  );
END;
$$;

CREATE OR REPLACE FUNCTION app.leaderboard()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, public
AS $$
  SELECT COALESCE(jsonb_agg(row_to_json(r) ORDER BY r.place), '[]'::jsonb)
  FROM (
    SELECT
      rank() OVER (ORDER BY a.balance_cents + a.escrow_cents DESC, p.created_at) AS place,
      p.id,
      COALESCE(NULLIF(p.display_name, ''), app.mask_email(p.email)) AS display_name,
      p.is_bot,
      a.balance_cents,
      a.escrow_cents,
      a.balance_cents + a.escrow_cents AS equity_cents,
      (a.balance_cents + a.escrow_cents - app.signup_cents()) AS pnl_cents,
      COALESCE((
        SELECT SUM(amount_cents) FROM app.ledger_entries e
         WHERE e.user_id = p.id AND e.reason = 'settlement_profit'
      ), 0) AS profit_minted_cents,
      COALESCE((
        SELECT SUM(amount_cents) FROM app.ledger_entries e
         WHERE e.user_id = p.id AND e.reason = 'settlement_loss'
      ), 0) AS loss_burned_cents,
      (SELECT COUNT(*)::int FROM app.positions pos WHERE pos.user_id = p.id AND pos.status = 'open') AS open_positions,
      (SELECT COUNT(*)::int FROM app.positions pos WHERE pos.user_id = p.id) AS trades
    FROM app.profiles p
    JOIN app.accounts a ON a.user_id = p.id
  ) r;
$$;

CREATE OR REPLACE FUNCTION app.user_bundle(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  v_profile jsonb;
  v_account jsonb;
  v_positions jsonb;
  v_events jsonb;
  v_totals jsonb;
  v_minted bigint;
  v_burned bigint;
BEGIN
  SELECT to_jsonb(p) INTO v_profile FROM app.profiles p WHERE p.id = p_user_id;
  IF v_profile IS NULL THEN
    RAISE EXCEPTION '账户不存在';
  END IF;
  SELECT to_jsonb(a) INTO v_account FROM app.accounts a WHERE a.user_id = p_user_id;
  SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.opened_at DESC), '[]'::jsonb)
    INTO v_positions FROM app.positions s WHERE s.user_id = p_user_id;
  SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY e.id DESC), '[]'::jsonb)
    INTO v_events
    FROM (
      SELECT * FROM app.ledger_entries WHERE user_id = p_user_id ORDER BY id DESC LIMIT 200
    ) e;
  SELECT to_jsonb(t) || jsonb_build_object('ok', t.circulating_cents = t.balance_cents + t.escrow_cents)
    INTO v_totals FROM app.supply_totals t;
  SELECT COALESCE(SUM(amount_cents), 0) INTO v_minted
    FROM app.ledger_entries WHERE user_id = p_user_id AND kind = 'mint';
  SELECT COALESCE(SUM(amount_cents), 0) INTO v_burned
    FROM app.ledger_entries WHERE user_id = p_user_id AND kind = 'burn';
  RETURN jsonb_build_object(
    'profile', v_profile,
    'account', v_account,
    'positions', v_positions,
    'events', COALESCE(v_events, '[]'::jsonb),
    'totals', v_totals,
    'me', jsonb_build_object(
      'client_cents', (v_account ->> 'balance_cents')::bigint,
      'escrow_cents', (v_account ->> 'escrow_cents')::bigint,
      'minted_cents', v_minted,
      'burned_cents', v_burned
    )
  );
END;
$$;

-- Public wrappers so PostgREST / supabase-js can call them after "app"
-- is added to the exposed schemas, or via these public names.
CREATE OR REPLACE FUNCTION public.ensure_my_account()
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.ensure_my_account(); $$;

CREATE OR REPLACE FUNCTION public.leaderboard()
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.leaderboard(); $$;

CREATE OR REPLACE FUNCTION public.place_order(p_user_id uuid, p_order jsonb)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.place_order(p_user_id, p_order); $$;

CREATE OR REPLACE FUNCTION public.settle_position(p_position_id uuid, p_settle jsonb)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.settle_position(p_position_id, p_settle); $$;

CREATE OR REPLACE FUNCTION public.admin_overview()
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.admin_overview(); $$;

CREATE OR REPLACE FUNCTION public.user_bundle(p_user_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.user_bundle(p_user_id); $$;

CREATE OR REPLACE FUNCTION public.ensure_account(
  p_user_id uuid, p_email text, p_is_admin boolean DEFAULT false,
  p_display_name text DEFAULT NULL, p_is_bot boolean DEFAULT false
)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.ensure_account(p_user_id, p_email, p_is_admin, p_display_name, p_is_bot); $$;

CREATE OR REPLACE FUNCTION public.expired_positions(p_as_of date DEFAULT app.today_beijing())
RETURNS SETOF app.positions LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT * FROM app.expired_positions(p_as_of); $$;

-- Clients may only call ensure_my_account and leaderboard.
REVOKE ALL ON FUNCTION public.place_order(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.settle_position(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_overview() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ensure_account(uuid, text, boolean, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.user_bundle(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.expired_positions(date) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.place_order(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.settle_position(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.admin_overview() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.ensure_account(uuid, text, boolean, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.user_bundle(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.expired_positions(date) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.ensure_my_account() TO authenticated;
    GRANT EXECUTE ON FUNCTION public.leaderboard() TO authenticated, anon;
    GRANT EXECUTE ON FUNCTION app.ensure_my_account() TO authenticated;
    GRANT EXECUTE ON FUNCTION app.leaderboard() TO authenticated, anon;
    GRANT USAGE ON SCHEMA app TO authenticated, anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT ALL ON ALL TABLES IN SCHEMA app TO service_role;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA app TO service_role;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO service_role;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
  END IF;
END
$$;

-- Optional: mint an account when a Supabase Auth user is created.
DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE $fn$
      CREATE OR REPLACE FUNCTION app.on_auth_user_created()
      RETURNS trigger
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = app, public
      AS $body$
      BEGIN
        PERFORM app.ensure_account(
          NEW.id,
          COALESCE(NEW.email, NEW.id::text || '@users.local'),
          app.is_admin_email(NEW.email),
          NULL,
          false
        );
        RETURN NEW;
      END;
      $body$;
    $fn$;
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger WHERE tgname = 'on_auth_user_created' AND tgrelid = 'auth.users'::regclass
    ) THEN
      CREATE TRIGGER on_auth_user_created
        AFTER INSERT ON auth.users
        FOR EACH ROW EXECUTE FUNCTION app.on_auth_user_created();
    END IF;
  END IF;
END
$$;

-- pg_cron + pg_net expiry job, only when the extensions exist (Supabase).
CREATE OR REPLACE FUNCTION app.invoke_settle()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  v_url text;
  v_key text;
  v_id bigint;
BEGIN
  SELECT value INTO v_url FROM app.settings WHERE key = 'settle_url';
  SELECT value INTO v_key FROM app.settings WHERE key = 'service_role_key';
  IF v_url IS NULL OR v_url = '' THEN
    RAISE NOTICE 'settle_url is not set; skip';
    RETURN NULL;
  END IF;
  IF to_regprocedure('net.http_post(text, jsonb, jsonb, text, integer)') IS NULL
     AND to_regprocedure('net.http_post(url := text, body := jsonb, headers := jsonb)') IS NULL THEN
    RAISE NOTICE 'pg_net is not available; skip';
    RETURN NULL;
  END IF;
  BEGIN
    EXECUTE
      'SELECT net.http_post($1, $2, $3)'
      INTO v_id
      USING v_url,
            jsonb_build_object(
              'Content-Type', 'application/json',
              'Authorization', 'Bearer ' || COALESCE(v_key, ''),
              'apikey', COALESCE(v_key, '')
            ),
            '{}'::jsonb;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'invoke_settle failed: %', SQLERRM;
    RETURN NULL;
  END;
  RETURN v_id;
END;
$$;

DO $$
BEGIN
  BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_cron;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron not available: %', SQLERRM;
  END;
  BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_net;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pg_net not available: %', SQLERRM;
  END;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    BEGIN
      PERFORM cron.schedule(
        'taikongbi-settle',
        '15 8,16 * * *',
        $job$SELECT app.invoke_settle();$job$
      );
    EXCEPTION WHEN OTHERS THEN
      -- already scheduled, or cron schema missing
      RAISE NOTICE 'cron schedule skipped: %', SQLERRM;
    END;
  END IF;
END
$$;
