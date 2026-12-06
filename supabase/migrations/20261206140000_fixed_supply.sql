-- Fixed issuance of 10,000,000,000 coins held in a system treasury.
-- Opening an account transfers 1,000,000 from the treasury (does not mint).
-- Fees are still burned. Settlement profit is paid from the treasury;
-- settlement losses are returned to the treasury.
-- Existing balances and escrow are not changed; the ledger is restated
-- with append-only correcting entries.
-- Off switch and bot functions are unchanged.

ALTER TABLE app.profiles
  ADD COLUMN IF NOT EXISTS is_system boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION app.issued_coins()
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT 10000000000::bigint $$;

CREATE OR REPLACE FUNCTION app.issued_cents()
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT 1000000000000::bigint $$;

CREATE OR REPLACE FUNCTION app.reserve_usdt()
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT 100000000::bigint $$;

CREATE OR REPLACE FUNCTION app.treasury_user_id()
RETURNS uuid
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT (
    substr(md5('taikongbi-treasury'), 1, 8) || '-' ||
    substr(md5('taikongbi-treasury'), 9, 4) || '-' ||
    '5' || substr(md5('taikongbi-treasury'), 14, 3) || '-' ||
    'a' || substr(md5('taikongbi-treasury'), 18, 3) || '-' ||
    substr(md5('taikongbi-treasury'), 21, 12)
  )::uuid;
$$;

ALTER TABLE app.ledger_entries DROP CONSTRAINT IF EXISTS ledger_entries_kind_check;
ALTER TABLE app.ledger_entries DROP CONSTRAINT IF EXISTS ledger_entries_reason_check;

ALTER TABLE app.ledger_entries
  ADD CONSTRAINT ledger_entries_kind_check
  CHECK (kind IN ('mint', 'burn', 'hold', 'refund', 'flat', 'transfer'));

ALTER TABLE app.ledger_entries
  ADD CONSTRAINT ledger_entries_reason_check
  CHECK (reason IN (
    'signup',
    'fee',
    'premium_escrow',
    'settlement_profit',
    'settlement_loss',
    'settlement_flat',
    'refund',
    'genesis',
    'supply_restate'
  ));

CREATE OR REPLACE FUNCTION app.ensure_treasury()
RETURNS app.accounts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  v_id uuid := app.treasury_user_id();
  v_account app.accounts%ROWTYPE;
BEGIN
  INSERT INTO app.profiles (id, email, is_admin, display_name, is_bot, is_system)
  VALUES (v_id, 'treasury@system.taikongbi.local', false, '系统库存', false, true)
  ON CONFLICT (id) DO UPDATE
    SET is_system = true,
        display_name = COALESCE(NULLIF(app.profiles.display_name, ''), '系统库存')
  ;

  SELECT * INTO v_account FROM app.accounts WHERE user_id = v_id;
  IF NOT FOUND THEN
    INSERT INTO app.accounts (user_id, balance_cents, escrow_cents)
    VALUES (v_id, 0, 0)
    RETURNING * INTO v_account;
  END IF;
  RETURN v_account;
END;
$$;

CREATE OR REPLACE FUNCTION app.lock_treasury()
RETURNS app.accounts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  v_account app.accounts%ROWTYPE;
BEGIN
  PERFORM app.ensure_treasury();
  SELECT * INTO v_account
    FROM app.accounts
   WHERE user_id = app.treasury_user_id()
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '系统库存账户不存在';
  END IF;
  RETURN v_account;
END;
$$;

-- Recreate supply totals: issued is the fixed 100 亿, burns are fees only,
-- circulating includes the treasury, bots are included in client balances.
DROP VIEW IF EXISTS app.supply_totals;

CREATE VIEW app.supply_totals AS
SELECT
  app.issued_cents() AS issued_cents,
  app.issued_cents() AS minted_cents,
  COALESCE((
    SELECT SUM(amount_cents) FROM app.ledger_entries
     WHERE kind = 'burn' AND reason = 'fee'
  ), 0) AS burned_cents,
  app.issued_cents() - COALESCE((
    SELECT SUM(amount_cents) FROM app.ledger_entries
     WHERE kind = 'burn' AND reason = 'fee'
  ), 0) AS circulating_cents,
  COALESCE((SELECT SUM(balance_cents) FROM app.accounts), 0) AS balance_cents,
  COALESCE((SELECT SUM(escrow_cents) FROM app.accounts), 0) AS escrow_cents,
  COALESCE((
    SELECT a.balance_cents FROM app.accounts a
     WHERE a.user_id = app.treasury_user_id()
  ), 0) AS treasury_cents,
  COALESCE((
    SELECT SUM(a.balance_cents) FROM app.accounts a
     WHERE a.user_id IS DISTINCT FROM app.treasury_user_id()
  ), 0) AS client_balance_cents,
  COALESCE((
    SELECT SUM(a.balance_cents + a.escrow_cents) FROM app.accounts a
     WHERE a.user_id IS DISTINCT FROM app.treasury_user_id()
  ), 0) AS client_equity_cents,
  app.reserve_usdt() AS reserve_usdt;

CREATE OR REPLACE FUNCTION app.supply_identity_ok()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT circulating_cents = balance_cents + escrow_cents
     AND issued_cents = circulating_cents + burned_cents
     AND treasury_cents >= 0
     AND circulating_cents = treasury_cents + client_equity_cents
  FROM app.supply_totals;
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
  v_treasury app.accounts%ROWTYPE;
  v_created boolean := false;
  v_id uuid;
  v_admin boolean;
  v_grant bigint := app.signup_cents();
BEGIN
  IF v_email IS NULL OR v_email NOT LIKE '%@%' THEN
    RAISE EXCEPTION '请输入有效邮箱';
  END IF;
  IF v_email = 'treasury@system.taikongbi.local' OR p_user_id = app.treasury_user_id() THEN
    RAISE EXCEPTION '不能开系统库存账户';
  END IF;
  v_admin := COALESCE(p_is_admin, false) OR app.is_admin_email(v_email);

  SELECT * INTO v_profile FROM app.profiles WHERE email = v_email;
  IF NOT FOUND AND p_user_id IS NOT NULL THEN
    SELECT * INTO v_profile FROM app.profiles WHERE id = p_user_id;
  END IF;

  IF FOUND THEN
    UPDATE app.profiles
       SET is_admin = CASE WHEN v_admin THEN true ELSE app.profiles.is_admin END,
           display_name = COALESCE(NULLIF(p_display_name, ''), app.profiles.display_name),
           is_bot = CASE WHEN COALESCE(p_is_bot, false) THEN true ELSE app.profiles.is_bot END
     WHERE id = v_profile.id
     RETURNING * INTO v_profile;
    SELECT * INTO v_account FROM app.accounts WHERE user_id = v_profile.id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'created', false,
        'profile', to_jsonb(v_profile),
        'account', to_jsonb(v_account)
      );
    END IF;
  ELSE
    v_id := COALESCE(p_user_id, gen_random_uuid());
    INSERT INTO app.profiles (id, email, is_admin, display_name, is_bot, is_system)
    VALUES (v_id, v_email, v_admin, NULLIF(p_display_name, ''), COALESCE(p_is_bot, false), false)
    RETURNING * INTO v_profile;
    v_created := true;
  END IF;

  v_treasury := app.lock_treasury();
  IF v_treasury.balance_cents < v_grant THEN
    RAISE EXCEPTION '系统库存不足，暂时无法开户';
  END IF;

  UPDATE app.accounts
     SET balance_cents = balance_cents - v_grant
   WHERE id = v_treasury.id
     AND balance_cents >= v_grant;
  IF NOT FOUND THEN
    RAISE EXCEPTION '系统库存不足，暂时无法开户';
  END IF;

  INSERT INTO app.accounts (user_id, balance_cents, escrow_cents)
  VALUES (v_profile.id, v_grant, 0)
  RETURNING * INTO v_account;

  INSERT INTO app.ledger_entries (account_id, user_id, kind, reason, amount_cents, note)
  VALUES
    (v_treasury.id, v_treasury.user_id, 'transfer', 'signup', v_grant, '开户拨出 1,000,000 枚'),
    (v_account.id, v_profile.id, 'transfer', 'signup', v_grant, '开户拨入 1,000,000 枚');

  RETURN jsonb_build_object(
    'created', v_created,
    'profile', to_jsonb(v_profile),
    'account', to_jsonb(v_account)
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
  v_treasury app.accounts%ROWTYPE;
  v_price numeric := (p_settle ->> 'price')::numeric;
  v_date date := COALESCE(NULLIF(p_settle ->> 'settle_date', '')::date, app.today_beijing());
  v_payoff bigint;
  v_premium bigint;
  v_pnl bigint;
  v_snap bigint;
  v_kind text;
  v_reason text;
  v_note text;
  v_from_treasury bigint := 0;
  v_to_treasury bigint := 0;
  v_how text := COALESCE(NULLIF(p_settle ->> 'how', ''), '到期结算');
  v_label text;
BEGIN
  v_treasury := app.lock_treasury();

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

  IF v_pnl > 0 AND v_treasury.balance_cents < v_pnl THEN
    RAISE EXCEPTION '系统库存不足，无法兑付盈利';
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
    UPDATE app.accounts
       SET balance_cents = balance_cents - v_pnl
     WHERE id = v_treasury.id
       AND balance_cents >= v_pnl;
    IF NOT FOUND THEN
      RAISE EXCEPTION '系统库存不足，无法兑付盈利';
    END IF;
    v_from_treasury := v_pnl;
    v_kind := 'transfer';
    v_reason := 'settlement_profit';
    v_note := '库存兑付 · ' || v_how || ' · ' || v_label || ' 净盈利';
    INSERT INTO app.ledger_entries (account_id, user_id, position_id, kind, reason, amount_cents, note)
    VALUES
      (v_treasury.id, v_treasury.user_id, v_pos.id, 'transfer', 'settlement_profit', v_pnl, v_note),
      (v_account.id, v_pos.user_id, v_pos.id, 'transfer', 'settlement_profit', v_pnl, v_note);
  ELSIF v_pnl < 0 THEN
    UPDATE app.accounts
       SET balance_cents = balance_cents + (-v_pnl)
     WHERE id = v_treasury.id;
    v_to_treasury := -v_pnl;
    v_kind := 'transfer';
    v_reason := 'settlement_loss';
    v_note := '退回库存 · ' || v_how || ' · ' || v_label || ' 净亏损';
    INSERT INTO app.ledger_entries (account_id, user_id, position_id, kind, reason, amount_cents, note)
    VALUES
      (v_account.id, v_pos.user_id, v_pos.id, 'transfer', 'settlement_loss', -v_pnl, v_note),
      (v_treasury.id, v_treasury.user_id, v_pos.id, 'transfer', 'settlement_loss', -v_pnl, v_note);
  ELSE
    v_kind := 'flat';
    v_reason := 'settlement_flat';
    v_note := '结算持平 · ' || v_how || ' · ' || v_label;
    INSERT INTO app.ledger_entries (account_id, user_id, position_id, kind, reason, amount_cents, note)
    VALUES (v_account.id, v_pos.user_id, v_pos.id, v_kind, v_reason, 0, v_note);
  END IF;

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
    'minted_cents', 0,
    'burned_cents', 0,
    'paid_from_treasury_cents', v_from_treasury,
    'returned_to_treasury_cents', v_to_treasury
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
      row_number() OVER (ORDER BY a.balance_cents + a.escrow_cents DESC, p.created_at, p.id) AS place,
      row_number() OVER (
        PARTITION BY p.is_bot
        ORDER BY a.balance_cents + a.escrow_cents DESC, p.created_at, p.id
      ) AS group_place,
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
    WHERE COALESCE(p.is_system, false) = false
  ) r;
$$;

CREATE OR REPLACE FUNCTION public.supply_overview()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, public
AS $$
  SELECT to_jsonb(s) || jsonb_build_object(
    'ok', app.supply_identity_ok(),
    'issued_coins', app.issued_coins(),
    'reserve_usdt', app.reserve_usdt()
  )
  FROM app.supply_totals s;
$$;

REVOKE ALL ON FUNCTION public.supply_overview() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.ensure_treasury() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lock_treasury() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    GRANT EXECUTE ON FUNCTION public.supply_overview() TO anon;
    GRANT SELECT ON app.supply_totals TO anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.supply_overview() TO authenticated;
    GRANT SELECT ON app.supply_totals TO authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.supply_overview() TO service_role;
    GRANT EXECUTE ON FUNCTION app.ensure_treasury() TO service_role;
    GRANT EXECUTE ON FUNCTION app.lock_treasury() TO service_role;
    GRANT SELECT ON app.supply_totals TO service_role;
  END IF;
END
$$;

-- Seed the treasury and restate existing accounts with append-only entries.
DO $$
DECLARE
  v_treasury app.accounts%ROWTYPE;
  v_clients bigint;
  v_fees bigint;
  v_target bigint;
  v_debit bigint;
BEGIN
  v_treasury := app.ensure_treasury();

  IF NOT EXISTS (
    SELECT 1 FROM app.ledger_entries WHERE reason = 'genesis' AND kind = 'mint'
  ) THEN
    UPDATE app.accounts
       SET balance_cents = balance_cents + app.issued_cents()
     WHERE id = v_treasury.id;
    INSERT INTO app.ledger_entries (account_id, user_id, kind, reason, amount_cents, note)
    VALUES (
      v_treasury.id,
      v_treasury.user_id,
      'mint',
      'genesis',
      app.issued_cents(),
      '首次发行 100 亿枚，记入系统库存'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM app.ledger_entries WHERE reason = 'supply_restate'
  ) THEN
    SELECT * INTO v_treasury FROM app.accounts WHERE user_id = app.treasury_user_id() FOR UPDATE;
    SELECT COALESCE(SUM(balance_cents + escrow_cents), 0) INTO v_clients
      FROM app.accounts
     WHERE user_id IS DISTINCT FROM app.treasury_user_id();
    SELECT COALESCE(SUM(amount_cents), 0) INTO v_fees
      FROM app.ledger_entries
     WHERE kind = 'burn' AND reason = 'fee';
    v_target := app.issued_cents() - v_clients - v_fees;
    IF v_target < 0 THEN
      RAISE EXCEPTION '重述后的系统库存不能为负';
    END IF;
    v_debit := v_treasury.balance_cents - v_target;
    IF v_debit > 0 THEN
      UPDATE app.accounts
         SET balance_cents = v_target
       WHERE id = v_treasury.id
         AND balance_cents - v_debit >= 0;
      IF NOT FOUND THEN
        RAISE EXCEPTION '系统库存不足，无法完成供给重述';
      END IF;
      INSERT INTO app.ledger_entries (account_id, user_id, kind, reason, amount_cents, note)
      VALUES (
        v_treasury.id,
        v_treasury.user_id,
        'transfer',
        'supply_restate',
        v_debit,
        '把已有账户的余额、托管和已销毁手续费从库存划出，不改动任何人余额'
      );
    ELSIF v_debit < 0 THEN
      UPDATE app.accounts
         SET balance_cents = v_target
       WHERE id = v_treasury.id;
      INSERT INTO app.ledger_entries (account_id, user_id, kind, reason, amount_cents, note)
      VALUES (
        v_treasury.id,
        v_treasury.user_id,
        'transfer',
        'supply_restate',
        -v_debit,
        '补足系统库存至 100 亿 − 客户权益 − 已销毁手续费'
      );
    END IF;
  END IF;

  IF NOT app.supply_identity_ok() THEN
    RAISE EXCEPTION '供给恒等式在重述后不成立';
  END IF;
END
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
    'ok', app.supply_identity_ok()
  ) INTO v_totals FROM app.supply_totals s;

  SELECT COALESCE(jsonb_agg(row_to_json(c) ORDER BY c.created_at), '[]'::jsonb)
    INTO v_clients
    FROM (
      SELECT p.id, p.email, p.display_name, p.is_admin, p.is_bot, p.created_at,
             a.balance_cents, a.escrow_cents,
             COALESCE((
               SELECT SUM(amount_cents) FROM app.ledger_entries e
                WHERE e.user_id = p.id AND e.reason = 'settlement_profit'
             ), 0) AS profit_minted_cents,
             COALESCE((
               SELECT SUM(amount_cents) FROM app.ledger_entries e
                WHERE e.user_id = p.id AND e.reason = 'settlement_loss'
             ), 0) AS loss_burned_cents,
             COALESCE((
               SELECT SUM(amount_cents) FROM app.ledger_entries e
                WHERE e.user_id = p.id AND e.reason = 'fee'
             ), 0) AS fees_cents,
             (SELECT COUNT(*) FROM app.positions pos WHERE pos.user_id = p.id AND pos.status = 'open') AS open_positions
        FROM app.profiles p
        JOIN app.accounts a ON a.user_id = p.id
       WHERE COALESCE(p.is_system, false) = false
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
  SELECT to_jsonb(t) || jsonb_build_object('ok', app.supply_identity_ok())
    INTO v_totals FROM app.supply_totals t;
  SELECT COALESCE(SUM(amount_cents), 0) INTO v_minted
    FROM app.ledger_entries
   WHERE user_id = p_user_id AND kind = 'mint'
     AND reason NOT IN ('signup', 'genesis', 'supply_restate');
  SELECT COALESCE(SUM(amount_cents), 0) INTO v_burned
    FROM app.ledger_entries
   WHERE user_id = p_user_id AND kind = 'burn' AND reason = 'fee';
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
