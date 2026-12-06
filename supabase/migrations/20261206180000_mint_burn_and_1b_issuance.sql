-- Revert settlement to mint-on-profit / burn-on-loss (fees still burned at open).
-- Lower official initial issuance from 100 亿 to 10 亿 (1,000,000,000 coins)
-- and the stated reserve from 1 亿 USDT to 1,000 万 USDT, keeping 0.01 USDT/枚.
-- Signups still transfer from the treasury; the treasury cannot go negative.
-- Existing client balances and escrow are not changed. No positions have
-- settled, so settlement history does not need restating. The 100 亿 genesis
-- mint is kept for audit; an append-only supply_restate entry reduces the
-- treasury so official issued + minted - burned = balances + escrow + treasury.

CREATE OR REPLACE FUNCTION app.issued_coins()
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT 1000000000::bigint $$;

CREATE OR REPLACE FUNCTION app.issued_cents()
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT 100000000000::bigint $$;

CREATE OR REPLACE FUNCTION app.reserve_usdt()
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT 10000000::bigint $$;

DROP VIEW IF EXISTS app.supply_totals;

CREATE VIEW app.supply_totals AS
SELECT
  app.issued_cents() AS issued_cents,
  COALESCE((
    SELECT SUM(amount_cents) FROM app.ledger_entries
     WHERE kind = 'mint' AND reason = 'settlement_profit'
  ), 0) AS minted_cents,
  COALESCE((
    SELECT SUM(amount_cents) FROM app.ledger_entries
     WHERE kind = 'burn' AND reason IN ('fee', 'settlement_loss')
  ), 0) AS burned_cents,
  app.issued_cents()
    + COALESCE((
        SELECT SUM(amount_cents) FROM app.ledger_entries
         WHERE kind = 'mint' AND reason = 'settlement_profit'
      ), 0)
    - COALESCE((
        SELECT SUM(amount_cents) FROM app.ledger_entries
         WHERE kind = 'burn' AND reason IN ('fee', 'settlement_loss')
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
     AND circulating_cents = issued_cents + minted_cents - burned_cents
     AND circulating_cents = treasury_cents + client_equity_cents
     AND treasury_cents >= 0
  FROM app.supply_totals;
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
    v_minted := v_pnl;
    v_kind := 'mint';
    v_reason := 'settlement_profit';
    v_note := '增发赔付 · ' || v_how || ' · ' || v_label || ' 净盈利';
    INSERT INTO app.ledger_entries (account_id, user_id, position_id, kind, reason, amount_cents, note)
    VALUES (v_account.id, v_pos.user_id, v_pos.id, v_kind, v_reason, v_minted, v_note);
  ELSIF v_pnl < 0 THEN
    v_burned := -v_pnl;
    v_kind := 'burn';
    v_reason := 'settlement_loss';
    v_note := '销毁 · ' || v_how || ' · ' || v_label || ' 净亏损';
    INSERT INTO app.ledger_entries (account_id, user_id, position_id, kind, reason, amount_cents, note)
    VALUES (v_account.id, v_pos.user_id, v_pos.id, v_kind, v_reason, v_burned, v_note);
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
    'minted_cents', v_minted,
    'burned_cents', v_burned,
    'paid_from_treasury_cents', 0,
    'returned_to_treasury_cents', 0
  );
END;
$$;

-- Append-only correction: shrink treasury from the 100 亿 genesis so that
-- official 10 亿 issued + minted profit - official burns equals the books.
DO $$
DECLARE
  v_treasury app.accounts%ROWTYPE;
  v_target bigint;
  v_delta bigint;
  v_equity bigint;
  v_burned bigint;
  v_minted bigint;
BEGIN
  PERFORM app.ensure_treasury();
  SELECT * INTO v_treasury
    FROM app.accounts
   WHERE user_id = app.treasury_user_id()
   FOR UPDATE;

  SELECT COALESCE(SUM(a.balance_cents + a.escrow_cents), 0)
    INTO v_equity
    FROM app.accounts a
   WHERE a.user_id IS DISTINCT FROM app.treasury_user_id();

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_burned
    FROM app.ledger_entries
   WHERE kind = 'burn' AND reason IN ('fee', 'settlement_loss');

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_minted
    FROM app.ledger_entries
   WHERE kind = 'mint' AND reason = 'settlement_profit';

  -- circulating = issued + minted - burned = treasury + client_equity
  v_target := app.issued_cents() + v_minted - v_burned - v_equity;
  IF v_target < 0 THEN
    RAISE EXCEPTION '系统库存不足，无法重述初始发行';
  END IF;

  v_delta := v_treasury.balance_cents - v_target;
  IF v_delta > 0 THEN
    UPDATE app.accounts
       SET balance_cents = balance_cents - v_delta
     WHERE id = v_treasury.id
       AND balance_cents >= v_delta;
    IF NOT FOUND THEN
      RAISE EXCEPTION '系统库存不足，无法重述初始发行';
    END IF;
    INSERT INTO app.ledger_entries (account_id, user_id, kind, reason, amount_cents, note)
    VALUES (
      v_treasury.id,
      v_treasury.user_id,
      'burn',
      'supply_restate',
      v_delta,
      '更正初始发行至 1,000,000,000 枚（10 亿）'
    );
  ELSIF v_delta < 0 THEN
    -- Should not happen when shrinking issuance; refuse rather than silently mint.
    RAISE EXCEPTION '库存低于重述目标，拒绝自动补发';
  END IF;

  IF NOT app.supply_identity_ok() THEN
    RAISE EXCEPTION '供给恒等式在重述后不成立';
  END IF;
END
$$;
