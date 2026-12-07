-- USDT -> 太空币 (TK) exchange.
--
-- Money model
--   * Simulated USDT (not withdrawable). New accounts (people and bots) get
--     10,000 USDT and 0 TK. Existing accounts keep their TK and positions and
--     get no USDT (they can sell TK for USDT).
--   * Reserve R (USDT) backs the TK held outside the system treasury.
--     Outstanding C = every non-treasury account's balance + escrow, bots
--     included. Treasury stock is unsold inventory and is not outstanding.
--   * Base price = R / C. At this migration R is set to exactly 0.01 x C, so
--     the base price starts at exactly 0.01 USDT per TK. The old stated
--     10,000,000 USDT figure stays in reserve_usdt() for history only.
--   * Option profit mints TK (C up -> base down). Fees and losses burn TK
--     (C down -> base up). Settlement rules are unchanged.
--   * Trade price = base x (1 + premium). premium = 0.20 x tanh(X / 100,000),
--     X = recent net buying in USDT, halving every 2 hours. A trade pays the
--     average premium along its own path (slippage). Exchange fee 0.2 %.
--     Buy: all USDT paid (incl. fee and any premium) goes into R; TK comes
--     from treasury stock, minted only when the treasury is empty.
--     Sell: TK goes back to treasury stock; R pays out gross - fee.
--   * USDT identity: granted = user USDT balances + into reserve - out of reserve,
--     and reserve = genesis + into reserve - out of reserve.

ALTER TABLE app.accounts ADD COLUMN IF NOT EXISTS usdt_micros bigint NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'accounts_usdt_nonneg') THEN
    ALTER TABLE app.accounts ADD CONSTRAINT accounts_usdt_nonneg CHECK (usdt_micros >= 0);
  END IF;
END
$$;

-- TK ledger: allow exchange reasons.
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'app.ledger_entries'::regclass AND contype = 'c'
              AND pg_get_constraintdef(oid) LIKE '%reason%' LOOP
    EXECUTE 'ALTER TABLE app.ledger_entries DROP CONSTRAINT ' || quote_ident(c.conname);
  END LOOP;
  ALTER TABLE app.ledger_entries ADD CONSTRAINT ledger_entries_reason_check CHECK (reason IN (
    'signup', 'fee', 'premium_escrow', 'settlement_profit', 'settlement_loss', 'settlement_flat',
    'refund', 'genesis', 'supply_restate', 'exchange_buy', 'exchange_sell', 'exchange_mint'
  ));
END
$$;

CREATE TABLE IF NOT EXISTS app.tk_market_state (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  reserve_micros bigint NOT NULL DEFAULT 0 CHECK (reserve_micros >= 0),
  genesis_micros bigint NOT NULL DEFAULT 0,
  genesis_outstanding_cents bigint NOT NULL DEFAULT 0,
  genesis_at timestamptz NOT NULL DEFAULT now(),
  pressure_usdt double precision NOT NULL DEFAULT 0,
  pressure_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app.tk_exchanges (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app.profiles(id),
  account_id uuid NOT NULL REFERENCES app.accounts(id),
  request_id text NOT NULL,
  side text NOT NULL CHECK (side IN ('buy', 'sell')),
  usdt_micros bigint NOT NULL CHECK (usdt_micros >= 0),
  gross_micros bigint NOT NULL CHECK (gross_micros >= 0),
  fee_micros bigint NOT NULL CHECK (fee_micros >= 0),
  tk_cents bigint NOT NULL CHECK (tk_cents > 0),
  minted_cents bigint NOT NULL DEFAULT 0,
  base_price double precision NOT NULL,
  avg_price double precision NOT NULL,
  avg_premium double precision NOT NULL,
  spot_before double precision NOT NULL,
  spot_after double precision NOT NULL,
  pressure_before double precision NOT NULL,
  pressure_after double precision NOT NULL,
  reserve_after bigint NOT NULL,
  outstanding_after bigint NOT NULL,
  is_bot boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, request_id)
);
CREATE INDEX IF NOT EXISTS tk_exchanges_created_idx ON app.tk_exchanges (created_at DESC);

CREATE TABLE IF NOT EXISTS app.usdt_ledger (
  id bigserial PRIMARY KEY,
  account_id uuid REFERENCES app.accounts(id),
  user_id uuid REFERENCES app.profiles(id),
  exchange_id bigint REFERENCES app.tk_exchanges(id),
  kind text NOT NULL CHECK (kind IN ('grant', 'exchange_in', 'exchange_out', 'reserve_genesis')),
  amount_micros bigint NOT NULL CHECK (amount_micros >= 0),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS usdt_ledger_user_idx ON app.usdt_ledger (user_id, id DESC);

DROP TRIGGER IF EXISTS usdt_ledger_no_update ON app.usdt_ledger;
CREATE TRIGGER usdt_ledger_no_update
  BEFORE UPDATE OR DELETE ON app.usdt_ledger
  FOR EACH ROW EXECUTE FUNCTION app.forbid_ledger_mutation();

CREATE TABLE IF NOT EXISTS app.tk_price_history (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  base_price double precision NOT NULL,
  market_price double precision NOT NULL,
  premium double precision NOT NULL,
  pressure_usdt double precision NOT NULL,
  reserve_micros bigint NOT NULL,
  outstanding_cents bigint NOT NULL,
  source text NOT NULL CHECK (source IN ('genesis', 'exchange', 'sample')),
  exchange_id bigint REFERENCES app.tk_exchanges(id)
);
CREATE INDEX IF NOT EXISTS tk_price_history_at_idx ON app.tk_price_history (at DESC);

ALTER TABLE app.tk_market_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tk_exchanges ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.usdt_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tk_price_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tk_market_state FORCE ROW LEVEL SECURITY;
ALTER TABLE app.tk_exchanges FORCE ROW LEVEL SECURITY;
ALTER TABLE app.usdt_ledger FORCE ROW LEVEL SECURITY;
ALTER TABLE app.tk_price_history FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tk_exchanges_select ON app.tk_exchanges;
CREATE POLICY tk_exchanges_select ON app.tk_exchanges
  FOR SELECT USING (user_id = app.current_user_id() OR app.is_admin());
DROP POLICY IF EXISTS usdt_ledger_select ON app.usdt_ledger;
CREATE POLICY usdt_ledger_select ON app.usdt_ledger
  FOR SELECT USING (user_id = app.current_user_id() OR app.is_admin());

-- ---------- parameters and pure math (mirrored in site/js/exchange.js) ----------

CREATE OR REPLACE FUNCTION app.tk_params()
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object(
    'start_price', 0.01,
    'fee_rate', 0.002,
    'premium_cap', 0.20,
    'depth_usdt', 100000,
    'half_life_sec', 7200,
    'quote_tolerance', 0.01,
    'grant_usdt', 10000,
    'min_buy_usdt', 1,
    'min_sell_tk', 100
  )
$$;

CREATE OR REPLACE FUNCTION app.usdt_grant_micros()
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT 10000000000::bigint $$;

CREATE OR REPLACE FUNCTION app.tk_base_price(p_reserve_micros bigint, p_outstanding_cents bigint)
RETURNS double precision LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN COALESCE(p_outstanding_cents, 0) <= 0 THEN 0.01::double precision
              ELSE p_reserve_micros::double precision / (p_outstanding_cents::double precision * 10000.0) END
$$;

CREATE OR REPLACE FUNCTION app.tk_lncosh(x double precision)
RETURNS double precision LANGUAGE sql IMMUTABLE AS $$
  SELECT abs(x) + ln(1.0 + exp(-2.0 * abs(x))) - ln(2.0)
$$;

CREATE OR REPLACE FUNCTION app.tk_premium(p_pressure double precision)
RETURNS double precision LANGUAGE sql IMMUTABLE AS $$
  SELECT 0.20 * tanh(p_pressure / 100000.0)
$$;

-- Average premium paid while pressure moves from x0 to x0 + d (USDT).
CREATE OR REPLACE FUNCTION app.tk_avg_premium(p_x0 double precision, p_d double precision)
RETURNS double precision LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN abs(p_d) < 1e-9 THEN app.tk_premium(p_x0)
    ELSE 0.20 * 100000.0 * (app.tk_lncosh((p_x0 + p_d) / 100000.0) - app.tk_lncosh(p_x0 / 100000.0)) / p_d END
$$;

CREATE OR REPLACE FUNCTION app.tk_decay(p_pressure double precision, p_since timestamptz, p_now timestamptz)
RETURNS double precision LANGUAGE sql IMMUTABLE AS $$
  SELECT p_pressure * power(2.0, -GREATEST(EXTRACT(EPOCH FROM (p_now - p_since))::double precision, 0) / 7200.0)
$$;

-- Pure quote. p_amount: buy = USDT micros paid (fee included); sell = TK cents.
CREATE OR REPLACE FUNCTION app.tk_quote_calc(
  p_side text, p_amount bigint, p_reserve_micros bigint, p_outstanding_cents bigint, p_pressure double precision
)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  v_base double precision := app.tk_base_price(p_reserve_micros, p_outstanding_cents);
  v_spot double precision;
  v_fee bigint; v_net bigint; v_gross bigint; v_out bigint; v_tk bigint;
  v_d double precision; v_avg double precision; v_price double precision;
  v_res_after bigint; v_out_after bigint; v_base_after double precision;
BEGIN
  v_spot := v_base * (1.0 + app.tk_premium(p_pressure));
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION '兑换数量无效';
  END IF;
  IF p_side = 'buy' THEN
    v_fee := ceil(p_amount::double precision * 0.002)::bigint;
    v_net := p_amount - v_fee;
    v_d := v_net::double precision / 1000000.0;
    v_avg := app.tk_avg_premium(p_pressure, v_d);
    v_price := v_base * (1.0 + v_avg);
    v_tk := floor(v_net::double precision / (v_price * 10000.0))::bigint;
    v_gross := p_amount;
    v_out := p_amount;
    v_res_after := p_reserve_micros + p_amount;
    v_out_after := p_outstanding_cents + v_tk;
  ELSIF p_side = 'sell' THEN
    v_tk := p_amount;
    v_d := -(p_amount::double precision * v_base / 100.0);
    v_avg := app.tk_avg_premium(p_pressure, v_d);
    v_price := v_base * (1.0 + v_avg);
    v_gross := floor(p_amount::double precision * v_price * 10000.0)::bigint;
    v_fee := ceil(v_gross::double precision * 0.002)::bigint;
    v_out := v_gross - v_fee;
    v_res_after := p_reserve_micros - v_out;
    v_out_after := p_outstanding_cents - p_amount;
  ELSE
    RAISE EXCEPTION '方向只支持 buy / sell';
  END IF;
  v_base_after := app.tk_base_price(v_res_after, v_out_after);
  RETURN jsonb_build_object(
    'side', p_side,
    'usdt_micros', v_out,
    'gross_micros', v_gross,
    'fee_micros', v_fee,
    'tk_cents', v_tk,
    'base_price', v_base,
    'avg_price', v_price,
    'avg_premium', v_avg,
    'spot_before', v_spot,
    'pressure_before', p_pressure,
    'pressure_after', p_pressure + v_d,
    'reserve_after', v_res_after,
    'outstanding_after', v_out_after,
    'base_after', v_base_after,
    'spot_after', v_base_after * (1.0 + app.tk_premium(p_pressure + v_d)),
    'slippage', CASE WHEN v_spot > 0 THEN v_price / v_spot - 1.0 ELSE 0 END
  );
END;
$$;

-- ---------- state ----------

CREATE OR REPLACE FUNCTION app.tk_outstanding_cents()
RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT COALESCE(SUM(a.balance_cents + a.escrow_cents), 0)::bigint
    FROM app.accounts a
   WHERE a.user_id IS DISTINCT FROM app.treasury_user_id()
$$;

CREATE OR REPLACE FUNCTION app.tk_state(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public AS $$
DECLARE
  s app.tk_market_state%ROWTYPE;
  v_out bigint := app.tk_outstanding_cents();
  v_x double precision;
  v_base double precision;
  v_treasury bigint;
BEGIN
  SELECT * INTO s FROM app.tk_market_state WHERE id = 1;
  IF NOT FOUND THEN
    s.reserve_micros := 0; s.pressure_usdt := 0; s.pressure_at := p_now; s.genesis_micros := 0;
  END IF;
  v_x := app.tk_decay(s.pressure_usdt, s.pressure_at, p_now);
  v_base := app.tk_base_price(s.reserve_micros, v_out);
  SELECT balance_cents INTO v_treasury FROM app.accounts WHERE user_id = app.treasury_user_id();
  RETURN jsonb_build_object(
    'as_of', p_now,
    'reserve_micros', s.reserve_micros,
    'outstanding_cents', v_out,
    'treasury_cents', COALESCE(v_treasury, 0),
    'base_price', v_base,
    'pressure_usdt', v_x,
    'premium', app.tk_premium(v_x),
    'market_price', v_base * (1.0 + app.tk_premium(v_x)),
    'params', app.tk_params()
  );
END;
$$;

CREATE OR REPLACE FUNCTION app.tk_record_price(p_source text, p_exchange_id bigint DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public AS $$
DECLARE v jsonb := app.tk_state(now());
BEGIN
  INSERT INTO app.tk_price_history (at, base_price, market_price, premium, pressure_usdt, reserve_micros, outstanding_cents, source, exchange_id)
  VALUES (now(), (v->>'base_price')::double precision, (v->>'market_price')::double precision,
          (v->>'premium')::double precision, (v->>'pressure_usdt')::double precision,
          (v->>'reserve_micros')::bigint, (v->>'outstanding_cents')::bigint, p_source, p_exchange_id);
END;
$$;

-- Periodic sample so the chart shows decay and option mint/burn between trades.
CREATE OR REPLACE FUNCTION app.tk_sample(p_min_gap_sec integer DEFAULT 240)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.tk_price_history WHERE at > now() - make_interval(secs => p_min_gap_sec)) THEN
    RETURN false;
  END IF;
  PERFORM app.tk_record_price('sample');
  RETURN true;
END;
$$;

-- ---------- genesis: base price starts at exactly 0.01 ----------
DO $$
DECLARE v_out bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.tk_market_state WHERE id = 1) THEN
    PERFORM app.ensure_treasury();
    v_out := app.tk_outstanding_cents();
    INSERT INTO app.tk_market_state (id, reserve_micros, genesis_micros, genesis_outstanding_cents, genesis_at, pressure_usdt, pressure_at)
    VALUES (1, v_out * 100, v_out * 100, v_out, now(), 0, now());
    INSERT INTO app.usdt_ledger (kind, amount_micros, note)
    VALUES ('reserve_genesis', v_out * 100,
            '储备起点：按 0.01 USDT/枚 为在外 ' || to_char(v_out / 100.0, 'FM999,999,999,990.00') || ' 枚足额准备');
    PERFORM app.tk_record_price('genesis');
  END IF;
END
$$;

-- ---------- TK supply view: exchange mints count as minted ----------
DROP VIEW IF EXISTS app.supply_totals;
CREATE VIEW app.supply_totals AS
SELECT
  app.issued_cents() AS issued_cents,
  COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries
             WHERE kind = 'mint' AND reason IN ('settlement_profit', 'exchange_mint')), 0) AS minted_cents,
  COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries
             WHERE kind = 'burn' AND reason IN ('fee', 'settlement_loss')), 0) AS burned_cents,
  app.issued_cents()
    + COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries
                 WHERE kind = 'mint' AND reason IN ('settlement_profit', 'exchange_mint')), 0)
    - COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries
                 WHERE kind = 'burn' AND reason IN ('fee', 'settlement_loss')), 0) AS circulating_cents,
  COALESCE((SELECT SUM(balance_cents) FROM app.accounts), 0) AS balance_cents,
  COALESCE((SELECT SUM(escrow_cents) FROM app.accounts), 0) AS escrow_cents,
  COALESCE((SELECT a.balance_cents FROM app.accounts a WHERE a.user_id = app.treasury_user_id()), 0) AS treasury_cents,
  COALESCE((SELECT SUM(a.balance_cents) FROM app.accounts a WHERE a.user_id IS DISTINCT FROM app.treasury_user_id()), 0) AS client_balance_cents,
  COALESCE((SELECT SUM(a.balance_cents + a.escrow_cents) FROM app.accounts a WHERE a.user_id IS DISTINCT FROM app.treasury_user_id()), 0) AS client_equity_cents,
  app.reserve_usdt() AS reserve_usdt,
  COALESCE((SELECT reserve_micros FROM app.tk_market_state WHERE id = 1), 0) AS reserve_micros,
  COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries
             WHERE kind = 'mint' AND reason = 'exchange_mint'), 0) AS exchange_minted_cents;

-- ---------- USDT identity ----------
CREATE OR REPLACE VIEW app.usdt_totals AS
SELECT
  COALESCE((SELECT SUM(amount_micros) FROM app.usdt_ledger WHERE kind = 'grant'), 0)::bigint AS granted_micros,
  COALESCE((SELECT SUM(usdt_micros) FROM app.accounts), 0)::bigint AS balances_micros,
  COALESCE((SELECT SUM(amount_micros) FROM app.usdt_ledger WHERE kind = 'exchange_in'), 0)::bigint AS into_reserve_micros,
  COALESCE((SELECT SUM(amount_micros) FROM app.usdt_ledger WHERE kind = 'exchange_out'), 0)::bigint AS out_of_reserve_micros,
  COALESCE((SELECT SUM(amount_micros) FROM app.usdt_ledger WHERE kind = 'reserve_genesis'), 0)::bigint AS genesis_micros,
  COALESCE((SELECT reserve_micros FROM app.tk_market_state WHERE id = 1), 0)::bigint AS reserve_micros;

CREATE OR REPLACE FUNCTION app.usdt_identity_ok()
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT granted_micros = balances_micros + into_reserve_micros - out_of_reserve_micros
     AND reserve_micros = genesis_micros + into_reserve_micros - out_of_reserve_micros
     AND reserve_micros >= 0
  FROM app.usdt_totals;
$$;

-- ---------- atomic exchange ----------
CREATE OR REPLACE FUNCTION app.tk_exchange(p_user_id uuid, p_req jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public AS $$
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
$$;

-- Preview with the live state (no writes).
CREATE OR REPLACE FUNCTION app.tk_quote(p_side text, p_amount bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public AS $$
DECLARE st jsonb := app.tk_state(now());
BEGIN
  RETURN app.tk_quote_calc(lower(p_side), p_amount, (st->>'reserve_micros')::bigint,
                           (st->>'outstanding_cents')::bigint, (st->>'pressure_usdt')::double precision)
         || jsonb_build_object('market', st);
END;
$$;

-- Public market card: state, 24h change, small chart.
CREATE OR REPLACE FUNCTION app.tk_market(p_hours integer DEFAULT 24)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public AS $$
DECLARE
  st jsonb := app.tk_state(now());
  v_hours integer := LEAST(GREATEST(COALESCE(p_hours, 24), 1), 24 * 14);
  v_from timestamptz := now() - make_interval(hours => v_hours);
  v_ref double precision;
  v_ref_base double precision;
  v_hist jsonb;
  v_bucket double precision;
  v_vol jsonb;
BEGIN
  SELECT market_price, base_price INTO v_ref, v_ref_base FROM app.tk_price_history
   WHERE at <= v_from ORDER BY at DESC LIMIT 1;
  IF v_ref IS NULL THEN
    SELECT market_price, base_price INTO v_ref, v_ref_base FROM app.tk_price_history ORDER BY at ASC LIMIT 1;
  END IF;
  v_bucket := GREATEST(v_hours * 3600.0 / 96.0, 60.0);
  SELECT COALESCE(jsonb_agg(jsonb_build_array(t, m, b) ORDER BY t), '[]'::jsonb) INTO v_hist FROM (
    SELECT (floor(EXTRACT(EPOCH FROM at) / v_bucket) * v_bucket * 1000)::bigint AS t,
           (array_agg(market_price ORDER BY at DESC))[1] AS m,
           (array_agg(base_price ORDER BY at DESC))[1] AS b
      FROM app.tk_price_history WHERE at > v_from
     GROUP BY 1
  ) h;
  SELECT jsonb_build_object(
    'trades', COUNT(*),
    'bot_trades', COUNT(*) FILTER (WHERE is_bot),
    'buy_usdt_micros', COALESCE(SUM(usdt_micros) FILTER (WHERE side = 'buy'), 0),
    'sell_usdt_micros', COALESCE(SUM(usdt_micros) FILTER (WHERE side = 'sell'), 0)
  ) INTO v_vol FROM app.tk_exchanges WHERE created_at > v_from;
  RETURN st || jsonb_build_object(
    'ok', true,
    'hours', v_hours,
    'ref_price', v_ref,
    'ref_base_price', v_ref_base,
    'change', CASE WHEN v_ref > 0 THEN (st->>'market_price')::double precision / v_ref - 1.0 ELSE 0 END,
    'history', v_hist,
    'volume', v_vol,
    'usdt_ok', app.usdt_identity_ok(),
    'supply_ok', app.supply_identity_ok()
  );
END;
$$;

-- ---------- signup: 10,000 simulated USDT, no TK ----------
CREATE OR REPLACE FUNCTION app.ensure_account(
  p_user_id uuid, p_email text, p_is_admin boolean DEFAULT false,
  p_display_name text DEFAULT NULL::text, p_is_bot boolean DEFAULT false
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public AS $$
DECLARE
  v_email text := lower(trim(p_email));
  v_profile app.profiles%ROWTYPE;
  v_account app.accounts%ROWTYPE;
  v_created boolean := false;
  v_id uuid;
  v_admin boolean;
  v_grant bigint := app.usdt_grant_micros();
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
      RETURN jsonb_build_object('created', false, 'profile', to_jsonb(v_profile), 'account', to_jsonb(v_account));
    END IF;
  ELSE
    v_id := COALESCE(p_user_id, gen_random_uuid());
    INSERT INTO app.profiles (id, email, is_admin, display_name, is_bot, is_system)
    VALUES (v_id, v_email, v_admin, NULLIF(p_display_name, ''), COALESCE(p_is_bot, false), false)
    RETURNING * INTO v_profile;
    v_created := true;
  END IF;

  INSERT INTO app.accounts (user_id, balance_cents, escrow_cents, usdt_micros)
  VALUES (v_profile.id, 0, 0, v_grant)
  RETURNING * INTO v_account;

  INSERT INTO app.usdt_ledger (account_id, user_id, kind, amount_micros, note)
  VALUES (v_account.id, v_profile.id, 'grant', v_grant, '开户赠送 10,000 模拟 USDT（不可提现）');

  RETURN jsonb_build_object('created', v_created, 'profile', to_jsonb(v_profile), 'account', to_jsonb(v_account));
END;
$$;

-- ---------- bundle / overview / leaderboard ----------
CREATE OR REPLACE FUNCTION app.user_bundle(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public AS $$
DECLARE
  v_profile jsonb; v_account jsonb; v_positions jsonb; v_events jsonb; v_usdt_events jsonb;
  v_exchanges jsonb; v_totals jsonb; v_minted bigint; v_burned bigint;
BEGIN
  SELECT to_jsonb(p) INTO v_profile FROM app.profiles p WHERE p.id = p_user_id;
  IF v_profile IS NULL THEN RAISE EXCEPTION '账户不存在'; END IF;
  SELECT to_jsonb(a) INTO v_account FROM app.accounts a WHERE a.user_id = p_user_id;
  SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.opened_at DESC), '[]'::jsonb)
    INTO v_positions FROM app.positions s WHERE s.user_id = p_user_id;
  SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY e.id DESC), '[]'::jsonb) INTO v_events
    FROM (SELECT * FROM app.ledger_entries WHERE user_id = p_user_id ORDER BY id DESC LIMIT 200) e;
  SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY e.id DESC), '[]'::jsonb) INTO v_usdt_events
    FROM (SELECT * FROM app.usdt_ledger WHERE user_id = p_user_id ORDER BY id DESC LIMIT 100) e;
  SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.id DESC), '[]'::jsonb) INTO v_exchanges
    FROM (SELECT * FROM app.tk_exchanges WHERE user_id = p_user_id ORDER BY id DESC LIMIT 50) x;
  SELECT to_jsonb(t) || jsonb_build_object('ok', app.supply_identity_ok(), 'usdt_ok', app.usdt_identity_ok())
    INTO v_totals FROM app.supply_totals t;
  SELECT COALESCE(SUM(amount_cents), 0) INTO v_minted FROM app.ledger_entries
   WHERE user_id = p_user_id AND kind = 'mint' AND reason NOT IN ('signup', 'genesis', 'supply_restate', 'exchange_mint');
  SELECT COALESCE(SUM(amount_cents), 0) INTO v_burned FROM app.ledger_entries
   WHERE user_id = p_user_id AND kind = 'burn' AND reason = 'fee';
  RETURN jsonb_build_object(
    'profile', v_profile, 'account', v_account, 'positions', v_positions,
    'events', COALESCE(v_events, '[]'::jsonb), 'usdt_events', v_usdt_events, 'exchanges', v_exchanges,
    'totals', v_totals, 'market', app.tk_state(now()),
    'me', jsonb_build_object(
      'client_cents', (v_account ->> 'balance_cents')::bigint,
      'escrow_cents', (v_account ->> 'escrow_cents')::bigint,
      'usdt_micros', COALESCE((v_account ->> 'usdt_micros')::bigint, 0),
      'minted_cents', v_minted, 'burned_cents', v_burned
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.supply_overview()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public AS $$
  SELECT to_jsonb(s) || jsonb_build_object(
    'ok', app.supply_identity_ok(),
    'usdt_ok', app.usdt_identity_ok(),
    'issued_coins', app.issued_coins(),
    'reserve_usdt', app.reserve_usdt(),
    'market', app.tk_state(now())
  )
  FROM app.supply_totals s;
$$;

-- Equity is valued in USDT: (TK balance + open positions at market value) x base price + USDT.
-- Everyone started with 10,000 USDT of value (old accounts: 1,000,000 TK at 0.01).
CREATE OR REPLACE FUNCTION app.leaderboard()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public AS $$
  WITH st AS (SELECT (app.tk_state(now()) ->> 'base_price')::double precision AS base),
  priced AS (
    SELECT pos.user_id, q.taken_at AS quote_as_of,
      (COALESCE(q.price, u.close, u.prev_close) IS NULL) AS unpriced,
      CASE WHEN COALESCE(q.price, u.close, u.prev_close) IS NULL THEN pos.premium_cents
        ELSE app.mark_cents(pos.side, pos.strike, pos.notional_cents,
               COALESCE(q.price, u.close, u.prev_close)::numeric,
               COALESCE(NULLIF(u.sigma, 0), pos.sigma)::numeric,
               (pos.expiry_date - app.today_beijing()))
      END AS value_cents
    FROM app.positions pos
    LEFT JOIN app.mark_quotes q ON q.symbol = pos.symbol
    LEFT JOIN app.universe u ON u.symbol = pos.symbol
    WHERE pos.status = 'open'
  ),
  marks AS (
    SELECT user_id, COUNT(*)::int AS open_positions, COALESCE(SUM(value_cents), 0)::bigint AS mark_cents,
           COUNT(*) FILTER (WHERE unpriced)::int AS unpriced, MAX(quote_as_of) AS quote_as_of
      FROM priced GROUP BY user_id
  ),
  base AS (
    SELECT p.id, p.created_at, p.email, p.display_name, p.is_bot,
           a.balance_cents, a.escrow_cents, a.usdt_micros,
           COALESCE(m.mark_cents, 0) AS mark_cents,
           COALESCE(m.open_positions, 0) AS open_positions,
           round((a.balance_cents + COALESCE(m.mark_cents, 0))::double precision * st.base * 10000.0)::bigint + a.usdt_micros AS equity_usdt_micros,
           round((a.balance_cents + a.escrow_cents)::double precision * st.base * 10000.0)::bigint + a.usdt_micros AS realized_usdt_micros,
           round((COALESCE(m.mark_cents, 0) - a.escrow_cents)::double precision * st.base * 10000.0)::bigint AS floating_usdt_micros,
           st.base
      FROM app.profiles p
      JOIN app.accounts a ON a.user_id = p.id
      LEFT JOIN marks m ON m.user_id = p.id
      CROSS JOIN st
     WHERE COALESCE(p.is_system, false) = false
  ),
  ranked AS (
    SELECT
      row_number() OVER (ORDER BY b.equity_usdt_micros DESC, b.created_at, b.id) AS place,
      row_number() OVER (PARTITION BY b.is_bot ORDER BY b.equity_usdt_micros DESC, b.created_at, b.id) AS group_place,
      b.id,
      COALESCE(NULLIF(b.display_name, ''), app.mask_email(b.email)) AS display_name,
      b.is_bot, b.balance_cents, b.escrow_cents, b.usdt_micros, b.mark_cents,
      b.balance_cents + b.mark_cents AS equity_cents,
      round(b.equity_usdt_micros / (b.base * 10000.0))::bigint - app.signup_cents() AS pnl_cents,
      round(b.realized_usdt_micros / (b.base * 10000.0))::bigint - app.signup_cents() AS realized_pnl_cents,
      (b.mark_cents - b.escrow_cents) AS floating_pnl_cents,
      b.equity_usdt_micros,
      b.equity_usdt_micros - app.usdt_grant_micros() AS pnl_usdt_micros,
      b.realized_usdt_micros - app.usdt_grant_micros() AS realized_pnl_usdt_micros,
      b.floating_usdt_micros AS floating_pnl_usdt_micros,
      COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries e WHERE e.user_id = b.id AND e.reason = 'settlement_profit'), 0) AS profit_minted_cents,
      COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries e WHERE e.user_id = b.id AND e.reason = 'settlement_loss'), 0) AS loss_burned_cents,
      b.open_positions,
      (SELECT COUNT(*)::int FROM app.positions pos WHERE pos.user_id = b.id) AS trades
    FROM base b
  ),
  meta AS (
    SELECT now() AS as_of,
      (SELECT MAX(quote_as_of) FROM marks) AS quote_as_of,
      CASE WHEN (SELECT MAX(quote_as_of) FROM marks) IS NULL THEN NULL
           ELSE EXTRACT(EPOCH FROM (now() - (SELECT MAX(quote_as_of) FROM marks)))::int END AS quote_age_seconds,
      COALESCE((SELECT SUM(open_positions) FROM marks), 0)::int AS priced_open,
      COALESCE((SELECT SUM(unpriced) FROM marks), 0)::int AS unpriced_positions,
      CASE WHEN (SELECT MAX(quote_as_of) FROM marks) IS NOT NULL
             AND (SELECT MAX(quote_as_of) FROM marks) > now() - interval '15 minutes'
           THEN 'live' ELSE 'close' END AS mark_mode
  )
  SELECT jsonb_build_object(
    'ok', true, 'as_of', meta.as_of, 'quote_as_of', meta.quote_as_of,
    'quote_age_seconds', meta.quote_age_seconds, 'priced_open', meta.priced_open,
    'unpriced_positions', meta.unpriced_positions, 'mark_mode', meta.mark_mode,
    'unit', 'usdt', 'base_price', (SELECT base FROM st), 'start_usdt', 10000,
    'rows', COALESCE((SELECT jsonb_agg(row_to_json(r) ORDER BY r.place) FROM ranked r), '[]'::jsonb)
  )
  FROM meta;
$$;

-- ---------- bots: occasional, capped exchanges (pure SQL, own 5-minute cron) ----------
CREATE OR REPLACE FUNCTION app.bot_exchange_tick(p_max_bots integer DEFAULT 24, p_dry_run boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public AS $$
DECLARE
  r record;
  st jsonb;
  v_base double precision; v_prem double precision; v_trend double precision;
  v_h integer; v_style text; v_kind text;
  v_p double precision; v_target double precision; v_share double precision;
  v_tk_usdt double precision; v_usdt double precision; v_size double precision;
  v_side text; v_amount bigint; v_out jsonb;
  v_gross double precision := 0; v_net double precision := 0;
  v_cap_gross double precision := 4000; v_cap_net double precision := 2000; v_cap_trade double precision := 300;
  v_done jsonb := '[]'::jsonb; v_errors integer := 0; v_slot bigint := floor(EXTRACT(EPOCH FROM now()) / 60);
  v_ref double precision;
BEGIN
  IF NOT app.bots_are_enabled() THEN
    PERFORM app.tk_sample();
    RETURN jsonb_build_object('ok', true, 'skipped', 'bots_disabled');
  END IF;
  SELECT market_price INTO v_ref FROM app.tk_price_history WHERE at <= now() - interval '2 hours' ORDER BY at DESC LIMIT 1;
  FOR r IN
    SELECT b.bot_id, b.style, app.bot_user_id(b.bot_id) AS user_id, a.balance_cents, a.usdt_micros
      FROM app.bot_roster b JOIN app.accounts a ON a.user_id = app.bot_user_id(b.bot_id)
     ORDER BY random() LIMIT GREATEST(COALESCE(p_max_bots, 24), 0)
  LOOP
    EXIT WHEN v_gross >= v_cap_gross;
    st := app.tk_state(now());
    v_base := (st ->> 'base_price')::double precision;
    v_prem := (st ->> 'premium')::double precision;
    v_trend := CASE WHEN v_ref > 0 THEN (st ->> 'market_price')::double precision / v_ref - 1.0 ELSE 0 END;
    v_h := abs(hashtext(r.bot_id));
    v_style := r.style;
    v_kind := CASE
      WHEN v_style IN ('contrarian', 'mean_revert', 'ev', 'dip_buy', 'buy_cheap_vol', 'hedged') THEN 'arb'
      WHEN v_style IN ('trend', 'breakout', 'high_vol', 'tech', 'buy_rich_vol') THEN 'momentum'
      WHEN v_style = 'small_frequent' THEN 'small'
      WHEN v_style = 'large_rare' THEN 'large'
      ELSE 'rebalance' END;
    v_p := CASE v_kind WHEN 'small' THEN 0.6 WHEN 'large' THEN 0.12 WHEN 'arb' THEN 0.35 WHEN 'momentum' THEN 0.3 ELSE 0.25 END;
    CONTINUE WHEN random() > v_p;
    v_target := 0.02 + (v_h % 9) / 100.0;
    v_tk_usdt := r.balance_cents / 100.0 * v_base;
    v_usdt := r.usdt_micros / 1000000.0;
    v_share := CASE WHEN v_tk_usdt + v_usdt > 0 THEN v_usdt / (v_tk_usdt + v_usdt) ELSE 0 END;
    v_side := NULL;
    v_size := CASE v_kind WHEN 'small' THEN 20 + random() * 60 WHEN 'large' THEN 150 + random() * 150 ELSE 40 + random() * 160 END;
    IF v_kind = 'arb' AND v_prem < -0.01 THEN v_side := 'buy';
    ELSIF v_kind = 'arb' AND v_prem > 0.01 THEN v_side := 'sell';
    ELSIF v_kind = 'momentum' AND v_trend > 0.003 THEN v_side := 'buy';
    ELSIF v_kind = 'momentum' AND v_trend < -0.003 THEN v_side := 'sell';
    ELSIF v_share < v_target - 0.01 THEN v_side := 'sell';
    ELSIF v_share > v_target + 0.01 THEN v_side := 'buy';
    ELSE v_side := CASE WHEN random() < 0.5 THEN 'buy' ELSE 'sell' END;
    END IF;
    v_size := LEAST(v_size, v_cap_trade, v_cap_gross - v_gross);
    IF v_side = 'buy' THEN
      v_size := LEAST(v_size, v_usdt * 0.9, v_cap_net - v_net);
    ELSE
      v_size := LEAST(v_size, v_tk_usdt * 0.05, v_cap_net + v_net);
    END IF;
    CONTINUE WHEN v_size < 5;
    IF v_side = 'buy' THEN v_amount := floor(v_size * 1000000.0)::bigint;
    ELSE v_amount := floor(v_size / v_base * 100.0)::bigint; END IF;
    IF p_dry_run THEN
      v_done := v_done || jsonb_build_array(jsonb_build_object('bot_id', r.bot_id, 'kind', v_kind, 'side', v_side, 'usdt', round(v_size::numeric, 2), 'dry_run', true));
      v_gross := v_gross + v_size;
      v_net := v_net + CASE WHEN v_side = 'buy' THEN v_size ELSE -v_size END;
      CONTINUE;
    END IF;
    BEGIN
      v_out := app.tk_exchange(r.user_id, jsonb_build_object(
        'side', v_side,
        CASE WHEN v_side = 'buy' THEN 'usdt_micros' ELSE 'tk_cents' END, v_amount,
        'request_id', 'bot-' || r.bot_id || '-' || v_slot));
      IF (v_out ->> 'ok')::boolean THEN
        v_gross := v_gross + v_size;
        v_net := v_net + CASE WHEN v_side = 'buy' THEN v_size ELSE -v_size END;
        v_done := v_done || jsonb_build_array(jsonb_build_object('bot_id', r.bot_id, 'kind', v_kind, 'side', v_side,
          'usdt', round(((v_out #>> '{exchange,usdt_micros}')::numeric) / 1000000, 2),
          'tk', round(((v_out #>> '{exchange,tk_cents}')::numeric) / 100, 2),
          'price', (v_out #>> '{exchange,avg_price}')::double precision));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
    END;
  END LOOP;
  IF NOT p_dry_run THEN PERFORM app.tk_sample(); END IF;
  RETURN jsonb_build_object('ok', true, 'trades', jsonb_array_length(v_done), 'errors', v_errors,
    'gross_usdt', round(v_gross::numeric, 2), 'net_usdt', round(v_net::numeric, 2),
    'market', app.tk_state(now()), 'done', v_done);
END;
$$;

-- ---------- public wrappers ----------
CREATE OR REPLACE FUNCTION public.tk_market(p_hours integer DEFAULT 24)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public AS $$ SELECT app.tk_market(p_hours); $$;
CREATE OR REPLACE FUNCTION public.tk_quote(p_side text, p_amount bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public AS $$ SELECT app.tk_quote(p_side, p_amount); $$;
CREATE OR REPLACE FUNCTION public.tk_exchange(p_user_id uuid, p_req jsonb)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public AS $$ SELECT app.tk_exchange(p_user_id, p_req); $$;
CREATE OR REPLACE FUNCTION public.bot_exchange_tick(p_max_bots integer DEFAULT 24, p_dry_run boolean DEFAULT false)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public AS $$ SELECT app.bot_exchange_tick(p_max_bots, p_dry_run); $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.tk_exchange(uuid, jsonb) FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON FUNCTION app.tk_exchange(uuid, jsonb) FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON FUNCTION public.bot_exchange_tick(integer, boolean) FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON FUNCTION app.bot_exchange_tick(integer, boolean) FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON FUNCTION app.tk_record_price(text, bigint) FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON FUNCTION app.tk_sample(integer) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.tk_market(integer) TO anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.tk_quote(text, bigint) TO anon, authenticated;
    GRANT EXECUTE ON FUNCTION app.tk_market(integer) TO anon, authenticated;
    GRANT EXECUTE ON FUNCTION app.tk_quote(text, bigint) TO anon, authenticated;
    GRANT EXECUTE ON FUNCTION app.tk_state(timestamptz) TO anon, authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT SELECT ON app.supply_totals TO authenticated;
    GRANT SELECT ON app.tk_exchanges, app.usdt_ledger TO authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT ALL ON app.tk_market_state, app.tk_exchanges, app.usdt_ledger, app.tk_price_history TO service_role;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA app TO service_role;
    GRANT SELECT ON app.supply_totals, app.usdt_totals TO service_role;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO service_role;
    GRANT EXECUTE ON FUNCTION public.tk_market(integer), public.tk_quote(text, bigint),
      public.tk_exchange(uuid, jsonb), public.bot_exchange_tick(integer, boolean) TO service_role;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    BEGIN
      PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'taikongbi-tk-exchange';
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'unschedule taikongbi-tk-exchange: %', SQLERRM;
    END;
    BEGIN
      PERFORM cron.schedule('taikongbi-tk-exchange', '*/5 * * * *', $job$SELECT app.bot_exchange_tick();$job$);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'cron schedule taikongbi-tk-exchange skipped: %', SQLERRM;
    END;
  END IF;
END
$$;
