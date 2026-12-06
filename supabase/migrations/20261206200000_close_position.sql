-- 提前平仓 (early close) at the model value, without the 8% markup.
--
-- Close rule:
--   value   = option model value (zero rate, same formula as the 估值 on the 持仓 page)
--             from the SERVER price and the SERVER σ (app.universe), never client input
--   fee     = 0.2% of notional, burned (capped at value so nobody pays to close)
--   receive = value − fee  → credited to the balance
--   vs. the escrowed premium: value > premium → mint the excess (settlement_profit),
--                             value < premium → burn the shortfall (settlement_loss)
--   Only while the stock's market is open, with a tick no older than 20 minutes
--   (HK free quotes run ~15 min late). Closed market → '休市中，开盘后可平仓'.
-- Owner-only (p_user_id must own the row; only the service role can call this —
-- the Edge Function passes the id from the caller's verified JWT), idempotent
-- (a second call on an early-closed row returns the stored result, writes nothing),
-- append-only (new ledger rows; the position row moves open → settled once).

ALTER TABLE app.positions ADD COLUMN IF NOT EXISTS close_type text;
ALTER TABLE app.positions ADD COLUMN IF NOT EXISTS close_value_cents bigint;
ALTER TABLE app.positions ADD COLUMN IF NOT EXISTS close_fee_cents bigint;
ALTER TABLE app.positions ADD COLUMN IF NOT EXISTS close_sigma numeric(18, 8);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'positions_close_type_check') THEN
    ALTER TABLE app.positions ADD CONSTRAINT positions_close_type_check
      CHECK (close_type IS NULL OR close_type IN ('expiry', 'early'));
  END IF;
END
$$;

ALTER TABLE app.price_snapshots DROP CONSTRAINT IF EXISTS price_snapshots_purpose_check;
ALTER TABLE app.price_snapshots ADD CONSTRAINT price_snapshots_purpose_check
  CHECK (purpose IN ('quote', 'order', 'settlement', 'refund', 'close'));

-- Same Abramowitz–Stegun normal CDF as site/js/pricing.js normCdf, in double precision.
CREATE OR REPLACE FUNCTION app.norm_cdf(x double precision)
RETURNS double precision
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  a1 double precision := 0.254829592;
  a2 double precision := -0.284496736;
  a3 double precision := 1.421413741;
  a4 double precision := -1.453152027;
  a5 double precision := 1.061405429;
  p double precision := 0.3275911;
  s double precision := CASE WHEN x < 0 THEN -1 ELSE 1 END;
  t double precision;
  y double precision;
BEGIN
  t := 1 / (1 + p * abs(x) / sqrt(2::double precision));
  y := 1 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * exp(-x * x / 2);
  RETURN 0.5 * (1 + s * y);
END;
$$;

CREATE OR REPLACE FUNCTION app.bs_price(
  p_side text, p_spot double precision, p_strike double precision,
  p_years double precision, p_sigma double precision
)
RETURNS double precision
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  d1 double precision;
  d2 double precision;
  sq double precision;
BEGIN
  IF p_spot IS NULL OR p_spot <= 0 OR p_strike IS NULL OR p_strike <= 0 THEN RETURN 0; END IF;
  IF p_years IS NULL OR p_years <= 0 OR p_sigma IS NULL OR p_sigma <= 0 THEN
    RETURN CASE WHEN p_side = 'call' THEN greatest(p_spot - p_strike, 0) ELSE greatest(p_strike - p_spot, 0) END;
  END IF;
  sq := sqrt(p_years);
  d1 := (ln(p_spot / p_strike) + (0.5 * p_sigma * p_sigma) * p_years) / (p_sigma * sq);
  d2 := d1 - p_sigma * sq;
  IF p_side = 'call' THEN
    RETURN p_spot * app.norm_cdf(d1) - p_strike * app.norm_cdf(d2);
  END IF;
  RETURN p_strike * app.norm_cdf(-d2) - p_spot * app.norm_cdf(-d1);
END;
$$;

-- Mirrors pricing.js markCents: round(price / strike × notional), half up.
CREATE OR REPLACE FUNCTION app.mark_cents(
  p_side text, p_strike numeric, p_notional_cents bigint,
  p_spot numeric, p_sigma numeric, p_days_left integer
)
RETURNS bigint
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE WHEN p_strike IS NULL OR p_strike <= 0 THEN 0::bigint ELSE
    floor(
      app.bs_price(p_side, p_spot::double precision, p_strike::double precision,
                   greatest(p_days_left, 0)::double precision / 365.0, p_sigma::double precision)
      / p_strike::double precision * p_notional_cents::double precision + 0.5
    )::bigint
  END;
$$;

CREATE OR REPLACE FUNCTION app.close_fee_cents(p_notional_cents bigint, p_value_cents bigint)
RETURNS bigint
LANGUAGE sql
IMMUTABLE
AS $$ SELECT greatest(least(round(0.002 * p_notional_cents)::bigint, greatest(p_value_cents, 0)), 0); $$;

-- What the Edge Function needs to fetch a price for one of the caller's positions.
CREATE OR REPLACE FUNCTION app.position_for_close(p_user_id uuid, p_position_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, public
AS $$
  SELECT jsonb_build_object(
    'id', p.id, 'symbol', p.symbol, 'name', p.name, 'market', p.market,
    'status', p.status, 'close_type', p.close_type, 'sigma', p.sigma,
    'market_open', app.market_is_open(p.market, now())
  )
  FROM app.positions p
  WHERE p.id = p_position_id AND p.user_id = p_user_id;
$$;

CREATE OR REPLACE FUNCTION app.close_position(p_user_id uuid, p_position_id uuid, p_close jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  v_pos app.positions%ROWTYPE;
  v_account app.accounts%ROWTYPE;
  v_at timestamptz := COALESCE(NULLIF(p_close ->> 'as_of', '')::timestamptz, now());
  v_price numeric := NULLIF(p_close ->> 'price', '')::numeric;
  v_sigma numeric := NULLIF(p_close ->> 'sigma', '')::numeric;
  v_tick timestamptz := NULLIF(p_close ->> 'tick_time', '')::timestamptz;
  v_max_age interval := make_interval(mins => COALESCE(NULLIF(app.setting('close_max_tick_age_min', '20'), '')::int, 20));
  v_today date;
  v_days integer;
  v_value bigint;
  v_fee bigint;
  v_receive bigint;
  v_premium bigint;
  v_delta bigint;
  v_snap bigint;
  v_label text;
BEGIN
  SELECT * INTO v_pos FROM app.positions WHERE id = p_position_id FOR UPDATE;
  IF NOT FOUND OR v_pos.user_id IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION '持仓不存在';
  END IF;
  IF v_pos.status <> 'open' THEN
    IF v_pos.close_type = 'early' THEN
      RETURN jsonb_build_object(
        'ok', true, 'already', true, 'position', to_jsonb(v_pos),
        'value_cents', v_pos.close_value_cents, 'fee_cents', v_pos.close_fee_cents,
        'receive_cents', v_pos.close_value_cents - v_pos.close_fee_cents,
        'pnl_cents', v_pos.pnl_cents
      );
    END IF;
    RAISE EXCEPTION '这笔持仓已经结束';
  END IF;

  IF NOT app.market_is_open(v_pos.market, v_at) THEN
    RAISE EXCEPTION '休市中，开盘后可平仓';
  END IF;
  IF v_price IS NULL OR v_price <= 0 THEN
    RAISE EXCEPTION '现在取不到实时价，暂不能平仓';
  END IF;
  IF v_tick IS NULL OR v_tick < v_at - v_max_age OR v_tick > v_at + interval '5 minutes' THEN
    RAISE EXCEPTION '行情不是最新的，暂不能平仓';
  END IF;
  IF v_sigma IS NULL OR v_sigma <= 0 THEN
    v_sigma := v_pos.sigma;
  END IF;

  v_today := app.today_beijing(v_at);
  v_days := v_pos.expiry_date - v_today;
  IF v_days < 0 THEN
    RAISE EXCEPTION '已过到期日，等系统按收盘价结算';
  END IF;

  v_value := app.mark_cents(v_pos.side, v_pos.strike, v_pos.notional_cents, v_price, v_sigma, v_days);
  v_fee := app.close_fee_cents(v_pos.notional_cents, v_value);
  v_receive := v_value - v_fee;
  v_premium := v_pos.premium_cents;
  v_delta := v_value - v_premium;
  v_label := v_pos.name || ' ' || CASE WHEN v_pos.side = 'call' THEN '看涨' ELSE '看跌' END || ' ' || v_pos.tenor || '天';

  IF p_close ? 'expected_receive_cents' AND (p_close ->> 'expected_receive_cents') IS NOT NULL
     AND abs((p_close ->> 'expected_receive_cents')::bigint - v_receive) > greatest(v_pos.notional_cents / 1000, 100) THEN
    RAISE EXCEPTION '价格已更新，请确认后再平仓';
  END IF;

  SELECT * INTO v_account FROM app.accounts WHERE id = v_pos.account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '账户不存在'; END IF;
  IF v_account.escrow_cents < v_premium THEN RAISE EXCEPTION '托管权利金不足，账本异常'; END IF;

  INSERT INTO app.price_snapshots (symbol, market, price, prev_close, sigma, sigma_source, source, purpose, delayed, tick_time)
  VALUES (v_pos.symbol, v_pos.market, v_price, NULLIF(p_close ->> 'prev_close', '')::numeric, v_sigma,
          COALESCE(NULLIF(p_close ->> 'sigma_source', ''), v_pos.sigma_source),
          COALESCE(NULLIF(p_close ->> 'source', ''), 'tencent'), 'close',
          COALESCE((p_close ->> 'delayed')::boolean, false), v_tick)
  RETURNING id INTO v_snap;

  UPDATE app.accounts
     SET escrow_cents = escrow_cents - v_premium,
         balance_cents = balance_cents + v_receive
   WHERE id = v_account.id;

  IF v_fee > 0 THEN
    INSERT INTO app.ledger_entries (account_id, user_id, position_id, kind, reason, amount_cents, note)
    VALUES (v_account.id, v_pos.user_id, v_pos.id, 'burn', 'fee', v_fee, '提前平仓手续费销毁 · ' || v_label);
  END IF;
  IF v_delta > 0 THEN
    INSERT INTO app.ledger_entries (account_id, user_id, position_id, kind, reason, amount_cents, note)
    VALUES (v_account.id, v_pos.user_id, v_pos.id, 'mint', 'settlement_profit', v_delta, '增发赔付 · 提前平仓 · ' || v_label || ' 价值高于权利金');
  ELSIF v_delta < 0 THEN
    INSERT INTO app.ledger_entries (account_id, user_id, position_id, kind, reason, amount_cents, note)
    VALUES (v_account.id, v_pos.user_id, v_pos.id, 'burn', 'settlement_loss', -v_delta, '销毁 · 提前平仓 · ' || v_label || ' 价值低于权利金');
  ELSE
    INSERT INTO app.ledger_entries (account_id, user_id, position_id, kind, reason, amount_cents, note)
    VALUES (v_account.id, v_pos.user_id, v_pos.id, 'flat', 'settlement_flat', 0, '提前平仓持平 · ' || v_label);
  END IF;

  UPDATE app.positions SET
    status = 'settled',
    close_type = 'early',
    settle_price = v_price,
    settle_date = v_today,
    payoff_cents = v_value,
    close_value_cents = v_value,
    close_fee_cents = v_fee,
    close_sigma = v_sigma,
    pnl_cents = v_receive - v_premium,
    settled_at = now(),
    settle_snapshot_id = v_snap
  WHERE id = v_pos.id AND status = 'open'
  RETURNING * INTO v_pos;

  IF NOT app.supply_identity_ok() THEN
    RAISE EXCEPTION '供给恒等式不成立，平仓已撤销';
  END IF;

  RETURN jsonb_build_object(
    'ok', true, 'already', false, 'position', to_jsonb(v_pos),
    'price', v_price, 'sigma', v_sigma, 'days_left', v_days,
    'value_cents', v_value, 'fee_cents', v_fee, 'receive_cents', v_receive,
    'premium_cents', v_premium, 'pnl_cents', v_receive - v_premium,
    'minted_cents', greatest(v_delta, 0), 'burned_cents', greatest(-v_delta, 0) + v_fee
  );
END;
$$;

-- Expiry settlements say so explicitly from now on (older rows: NULL = 到期结算).
CREATE OR REPLACE FUNCTION app.mark_expiry_close_type()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'settled' AND OLD.status = 'open' AND NEW.close_type IS NULL THEN
    NEW.close_type := 'expiry';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS positions_close_type ON app.positions;
CREATE TRIGGER positions_close_type BEFORE UPDATE ON app.positions
  FOR EACH ROW EXECUTE FUNCTION app.mark_expiry_close_type();

CREATE OR REPLACE FUNCTION public.close_position(p_user_id uuid, p_position_id uuid, p_close jsonb)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.close_position(p_user_id, p_position_id, p_close); $$;

CREATE OR REPLACE FUNCTION public.position_for_close(p_user_id uuid, p_position_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.position_for_close(p_user_id, p_position_id); $$;

REVOKE ALL ON FUNCTION app.close_position(uuid, uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.close_position(uuid, uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.position_for_close(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.position_for_close(uuid, uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION app.close_position(uuid, uuid, jsonb) FROM anon, authenticated;
    REVOKE ALL ON FUNCTION public.close_position(uuid, uuid, jsonb) FROM anon, authenticated;
    REVOKE ALL ON FUNCTION app.position_for_close(uuid, uuid) FROM anon, authenticated;
    REVOKE ALL ON FUNCTION public.position_for_close(uuid, uuid) FROM anon, authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION app.close_position(uuid, uuid, jsonb) TO service_role;
    GRANT EXECUTE ON FUNCTION public.close_position(uuid, uuid, jsonb) TO service_role;
    GRANT EXECUTE ON FUNCTION app.position_for_close(uuid, uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION public.position_for_close(uuid, uuid) TO service_role;
    GRANT EXECUTE ON FUNCTION app.norm_cdf(double precision) TO service_role;
    GRANT EXECUTE ON FUNCTION app.bs_price(text, double precision, double precision, double precision, double precision) TO service_role;
    GRANT EXECUTE ON FUNCTION app.mark_cents(text, numeric, bigint, numeric, numeric, integer) TO service_role;
    GRANT EXECUTE ON FUNCTION app.close_fee_cents(bigint, bigint) TO service_role;
  END IF;
END
$$;
