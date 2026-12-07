-- T-11: issuance spread on buys, option risk limits, market-like bot exchange.
-- Everything is behind app.settings keys so it can be toggled without a deploy:
--   tk_issue_spread        '0.01'  new/treasury TK sells at base x (1 + spread); '0' turns it off
--   risk_limits_enabled    'true'  option order limits on/off
--   risk_buffer_mode       'fixed_plus_pnl' | 'fixed' | 'reserve'
--   risk_buffer_usdt       '40000' payout buffer (USDT) for the fixed modes
--   risk_single_order_pct  '0.02'  one order's notional  <= 2 % of buffer
--   risk_user_open_pct     '0.05'  one user's open notional <= 5 % of buffer
--   risk_symbol_open_pct   '0.15'  all clients' open notional on one symbol <= 15 % of buffer
--   risk_pnl_anchor        jsonb   ledger totals when the limits went live (for fixed_plus_pnl)
--   bot_exchange_mode      'market' | 'legacy'

INSERT INTO app.settings (key, value) VALUES
  ('tk_issue_spread', '0.01'),
  ('risk_limits_enabled', 'true'),
  ('risk_buffer_mode', 'fixed_plus_pnl'),
  ('risk_buffer_usdt', '40000'),
  ('risk_single_order_pct', '0.02'),
  ('risk_user_open_pct', '0.05'),
  ('risk_symbol_open_pct', '0.15'),
  ('bot_exchange_mode', 'market')
ON CONFLICT (key) DO NOTHING;

INSERT INTO app.settings (key, value)
SELECT 'risk_pnl_anchor', jsonb_build_object(
  'at', now(),
  'profit_cents', COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries WHERE kind = 'mint' AND reason = 'settlement_profit'), 0),
  'loss_cents', COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries WHERE kind = 'burn' AND reason = 'settlement_loss'), 0),
  'fee_cents', COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries WHERE kind = 'burn' AND reason = 'fee'), 0)
)::text
ON CONFLICT (key) DO NOTHING;

-- numeric setting with a safe fallback
CREATE OR REPLACE FUNCTION app.setting_num(p_key text, p_default double precision)
RETURNS double precision LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public AS $$
DECLARE v text;
BEGIN
  SELECT value INTO v FROM app.settings WHERE key = p_key;
  IF v IS NULL OR btrim(v) = '' THEN RETURN p_default; END IF;
  RETURN v::double precision;
EXCEPTION WHEN OTHERS THEN
  RETURN p_default;
END;
$$;

CREATE OR REPLACE FUNCTION app.tk_issue_spread()
RETURNS double precision LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public AS $$
  SELECT LEAST(GREATEST(app.setting_num('tk_issue_spread', 0.01), 0.0), 0.20)
$$;

CREATE OR REPLACE FUNCTION app.tk_params()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public AS $$
  SELECT jsonb_build_object(
    'start_price', 0.01,
    'fee_rate', 0.002,
    'premium_cap', 0.20,
    'depth_usdt', 100000,
    'half_life_sec', 7200,
    'quote_tolerance', 0.01,
    'grant_usdt', 10000,
    'min_buy_usdt', 1,
    'min_sell_tk', 100,
    'issue_spread', app.tk_issue_spread()
  )
$$;

-- Pure quote with an explicit issuance spread (mirrored in site/js/exchange.js quote()).
-- Buy price = base x (1 + issue_spread) x (1 + max(average market premium, 0)).
--   * the issue price base x (1 + spread) is a floor: new coins are never sold below it;
--   * a hot market (positive premium) and the slippage of a big order multiply on top;
--   * a weak market (negative premium) does not discount new coins: it only lowers what sellers get.
--   So every buy pays at least 1 % over base plus the 0.2 % fee, all of it stays in the reserve,
--   and the base price rises with buy volume.
-- Sell price = base x (1 + average market premium), minus the 0.2 % fee (unchanged).
CREATE OR REPLACE FUNCTION app.tk_quote_calc(
  p_side text, p_amount bigint, p_reserve_micros bigint, p_outstanding_cents bigint,
  p_pressure double precision, p_issue_spread double precision
)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  v_base double precision := app.tk_base_price(p_reserve_micros, p_outstanding_cents);
  v_s double precision := LEAST(GREATEST(COALESCE(p_issue_spread, 0), 0), 0.20);
  v_spot double precision;
  v_buy_spot double precision;
  v_ref double precision;
  v_fee bigint; v_net bigint; v_gross bigint; v_out bigint; v_tk bigint;
  v_d double precision; v_avg double precision; v_price double precision; v_mult double precision := 1.0;
  v_res_after bigint; v_out_after bigint; v_base_after double precision;
  v_floored boolean := false;
BEGIN
  v_spot := v_base * (1.0 + app.tk_premium(p_pressure));
  v_buy_spot := v_base * (1.0 + v_s) * (1.0 + GREATEST(app.tk_premium(p_pressure), 0.0));
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION '兑换数量无效';
  END IF;
  IF p_side = 'buy' THEN
    v_fee := ceil(p_amount::double precision * 0.002)::bigint;
    v_net := p_amount - v_fee;
    v_d := v_net::double precision / 1000000.0;
    v_avg := app.tk_avg_premium(p_pressure, v_d);
    v_floored := v_avg < 0;
    v_mult := (1.0 + v_s) * (1.0 + GREATEST(v_avg, 0.0));
    v_price := v_base * v_mult;
    v_tk := floor(v_net::double precision / (v_price * 10000.0))::bigint;
    v_gross := p_amount;
    v_out := p_amount;
    v_res_after := p_reserve_micros + p_amount;
    v_out_after := p_outstanding_cents + v_tk;
    v_ref := v_buy_spot;
  ELSIF p_side = 'sell' THEN
    v_tk := p_amount;
    v_d := -(p_amount::double precision * v_base / 100.0);
    v_avg := app.tk_avg_premium(p_pressure, v_d);
    v_mult := 1.0 + v_avg;
    v_price := v_base * v_mult;
    v_gross := floor(p_amount::double precision * v_price * 10000.0)::bigint;
    v_fee := ceil(v_gross::double precision * 0.002)::bigint;
    v_out := v_gross - v_fee;
    v_res_after := p_reserve_micros - v_out;
    v_out_after := p_outstanding_cents - p_amount;
    v_ref := v_spot;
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
    'price_mult', v_mult,
    'issue_spread', CASE WHEN p_side = 'buy' THEN v_s ELSE 0 END,
    'issue_price', v_base * (1.0 + v_s),
    'floored', v_floored,
    'spread_micros', CASE WHEN p_side = 'buy' THEN GREATEST(v_net - floor(v_tk::double precision * v_base * 10000.0)::bigint, 0) ELSE 0 END,
    'spot_before', v_spot,
    'buy_spot_before', v_buy_spot,
    'pressure_before', p_pressure,
    'pressure_after', p_pressure + v_d,
    'reserve_after', v_res_after,
    'outstanding_after', v_out_after,
    'base_after', v_base_after,
    'spot_after', v_base_after * (1.0 + app.tk_premium(p_pressure + v_d)),
    'slippage', CASE WHEN v_ref > 0 THEN v_price / v_ref - 1.0 ELSE 0 END
  );
END;
$$;

-- The 5-argument form used by tk_exchange / tk_quote / tests reads the live setting.
CREATE OR REPLACE FUNCTION app.tk_quote_calc(
  p_side text, p_amount bigint, p_reserve_micros bigint, p_outstanding_cents bigint, p_pressure double precision
)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public AS $$
  SELECT app.tk_quote_calc(p_side, p_amount, p_reserve_micros, p_outstanding_cents, p_pressure, app.tk_issue_spread())
$$;

CREATE OR REPLACE FUNCTION app.tk_state(p_now timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public AS $$
DECLARE
  s app.tk_market_state%ROWTYPE;
  v_out bigint := app.tk_outstanding_cents();
  v_x double precision;
  v_base double precision;
  v_treasury bigint;
  v_s double precision := app.tk_issue_spread();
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
    'issue_spread', v_s,
    'issue_price', v_base * (1.0 + v_s),
    'buy_price', v_base * (1.0 + v_s) * (1.0 + GREATEST(app.tk_premium(v_x), 0.0)),
    'params', app.tk_params()
  );
END;
$$;

-- record the spread on each buy (audit)
ALTER TABLE app.tk_exchanges ADD COLUMN IF NOT EXISTS issue_spread double precision;
CREATE OR REPLACE FUNCTION app.tk_exchanges_stamp_spread()
RETURNS trigger LANGUAGE plpgsql SET search_path = app, public AS $$
BEGIN
  IF NEW.side = 'buy' AND NEW.issue_spread IS NULL THEN NEW.issue_spread := app.tk_issue_spread(); END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS tk_exchanges_stamp_spread ON app.tk_exchanges;
CREATE TRIGGER tk_exchanges_stamp_spread BEFORE INSERT ON app.tk_exchanges
  FOR EACH ROW EXECUTE FUNCTION app.tk_exchanges_stamp_spread();

-- ---------- option risk limits ----------

-- Platform option result since the limits went live, in TK cents (+ = platform made money).
CREATE OR REPLACE FUNCTION app.risk_platform_pnl_cents()
RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public AS $$
DECLARE a jsonb;
BEGIN
  BEGIN a := app.setting('risk_pnl_anchor', '{}')::jsonb; EXCEPTION WHEN OTHERS THEN a := '{}'::jsonb; END;
  RETURN COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries WHERE kind = 'burn' AND reason = 'settlement_loss'), 0)
       + COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries WHERE kind = 'burn' AND reason = 'fee'), 0)
       - COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries WHERE kind = 'mint' AND reason = 'settlement_profit'), 0)
       - COALESCE((a ->> 'loss_cents')::bigint, 0) - COALESCE((a ->> 'fee_cents')::bigint, 0)
       + COALESCE((a ->> 'profit_cents')::bigint, 0);
END;
$$;

CREATE OR REPLACE FUNCTION app.risk_limits()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public AS $$
DECLARE
  v_on boolean := lower(COALESCE(app.setting('risk_limits_enabled', 'true'), 'true')) IN ('true', 't', '1', 'yes', 'on');
  v_mode text := COALESCE(app.setting('risk_buffer_mode', 'fixed_plus_pnl'), 'fixed_plus_pnl');
  v_fixed double precision := GREATEST(app.setting_num('risk_buffer_usdt', 40000), 0);
  v_single double precision := GREATEST(app.setting_num('risk_single_order_pct', 0.02), 0);
  v_user double precision := GREATEST(app.setting_num('risk_user_open_pct', 0.05), 0);
  v_sym double precision := GREATEST(app.setting_num('risk_symbol_open_pct', 0.15), 0);
  v_base double precision;
  v_reserve double precision;
  v_pnl_usdt double precision := 0;
  v_buffer double precision;
BEGIN
  SELECT reserve_micros / 1000000.0 INTO v_reserve FROM app.tk_market_state WHERE id = 1;
  v_base := app.tk_base_price(COALESCE((SELECT reserve_micros FROM app.tk_market_state WHERE id = 1), 0), app.tk_outstanding_cents());
  IF NOT (v_base > 0) THEN v_base := 0.01; END IF;
  IF v_mode = 'reserve' THEN
    v_buffer := COALESCE(v_reserve, 0);
  ELSIF v_mode = 'fixed' THEN
    v_buffer := v_fixed;
  ELSE
    v_mode := 'fixed_plus_pnl';
    v_pnl_usdt := app.risk_platform_pnl_cents() / 100.0 * v_base;
    v_buffer := v_fixed + v_pnl_usdt;
  END IF;
  v_buffer := GREATEST(v_buffer, 0);
  RETURN jsonb_build_object(
    'enabled', v_on,
    'mode', v_mode,
    'buffer_usdt', round(v_buffer::numeric, 2),
    'buffer_fixed_usdt', v_fixed,
    'platform_pnl_usdt', round(v_pnl_usdt::numeric, 2),
    'base_price', v_base,
    'single_order_pct', v_single,
    'user_open_pct', v_user,
    'symbol_open_pct', v_sym,
    'single_order_cents', floor(v_buffer * v_single / v_base * 100.0)::bigint,
    'user_open_cents', floor(v_buffer * v_user / v_base * 100.0)::bigint,
    'symbol_open_cents', floor(v_buffer * v_sym / v_base * 100.0)::bigint
  );
END;
$$;

-- Check one prospective order. Returns {ok, code, error, room_cents, ...}; never raises.
CREATE OR REPLACE FUNCTION app.risk_check(p_user_id uuid, p_symbol text, p_notional_cents bigint, p_limits jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public AS $$
DECLARE
  l jsonb := COALESCE(p_limits, app.risk_limits());
  v_single bigint := (l ->> 'single_order_cents')::bigint;
  v_user_cap bigint := (l ->> 'user_open_cents')::bigint;
  v_sym_cap bigint := (l ->> 'symbol_open_cents')::bigint;
  v_user_open bigint;
  v_sym_open bigint;
  v_user_room bigint; v_sym_room bigint;
  v_min bigint := 10000;
  v_base double precision := (l ->> 'base_price')::double precision;
  fmt text := 'FM999,999,999,990';
BEGIN
  SELECT COALESCE(SUM(notional_cents), 0) INTO v_user_open FROM app.positions WHERE user_id = p_user_id AND status = 'open';
  SELECT COALESCE(SUM(notional_cents), 0) INTO v_sym_open FROM app.positions WHERE symbol = p_symbol AND status = 'open';
  v_user_room := GREATEST(v_user_cap - v_user_open, 0);
  v_sym_room := GREATEST(v_sym_cap - v_sym_open, 0);
  IF NOT COALESCE((l ->> 'enabled')::boolean, true) THEN
    RETURN jsonb_build_object('ok', true, 'enabled', false);
  END IF;
  IF v_sym_room < v_min THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SYMBOL_FULL', 'room_cents', 0, 'symbol_open_cents', v_sym_open, 'cap_cents', v_sym_cap,
      'error', '该股票平台总敞口已满，请换一只或稍后再试');
  END IF;
  IF p_notional_cents > v_single THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SINGLE_ORDER', 'room_cents', LEAST(v_single, v_user_room, v_sym_room), 'cap_cents', v_single,
      'error', '单笔名义本金最多 ' || to_char(v_single / 100.0, fmt) || ' 枚（约 '
               || to_char(v_single / 100.0 * v_base, fmt) || ' USDT），请调小金额');
  END IF;
  IF v_user_room < v_min OR p_notional_cents > v_user_room THEN
    RETURN jsonb_build_object('ok', false, 'code', 'USER_OPEN', 'room_cents', v_user_room, 'cap_cents', v_user_cap, 'user_open_cents', v_user_open,
      'error', CASE WHEN v_user_room < v_min
        THEN '你的未到期名义本金合计已到上限 ' || to_char(v_user_cap / 100.0, fmt) || ' 枚，等已有持仓到期或平仓后再开'
        ELSE '你的未到期名义本金合计最多 ' || to_char(v_user_cap / 100.0, fmt) || ' 枚，现在最多还能开 ' || to_char(v_user_room / 100.0, fmt) || ' 枚' END);
  END IF;
  IF p_notional_cents > v_sym_room THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SYMBOL_ROOM', 'room_cents', v_sym_room, 'cap_cents', v_sym_cap, 'symbol_open_cents', v_sym_open,
      'error', '该股票平台总敞口只剩 ' || to_char(v_sym_room / 100.0, fmt) || ' 枚，请调小金额或换一只');
  END IF;
  RETURN jsonb_build_object('ok', true, 'user_room_cents', v_user_room, 'symbol_room_cents', v_sym_room, 'single_cap_cents', v_single);
END;
$$;

-- Enforced on every new position (people via place_order, bots via run_bots, Node server).
CREATE OR REPLACE FUNCTION app.positions_risk_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public AS $$
DECLARE r jsonb;
BEGIN
  IF NEW.status IS DISTINCT FROM 'open' THEN RETURN NEW; END IF;
  -- serialize per symbol so two concurrent orders cannot both use the last room
  PERFORM pg_advisory_xact_lock(hashtext('tkb-risk:' || NEW.symbol));
  PERFORM pg_advisory_xact_lock(hashtext('tkb-risk-user:' || NEW.user_id::text));
  r := app.risk_check(NEW.user_id, NEW.symbol, NEW.notional_cents);
  IF NOT COALESCE((r ->> 'ok')::boolean, true) THEN
    RAISE EXCEPTION '%', r ->> 'error' USING ERRCODE = 'P0422', DETAIL = 'RISK_LIMIT:' || COALESCE(r ->> 'code', ''), HINT = COALESCE(r ->> 'room_cents', '0');
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS positions_risk_guard ON app.positions;
CREATE TRIGGER positions_risk_guard BEFORE INSERT ON app.positions
  FOR EACH ROW EXECUTE FUNCTION app.positions_risk_guard();

-- One call for the bot runner: limits + open notional per symbol and per bot.
CREATE OR REPLACE FUNCTION app.risk_snapshot()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public AS $$
  SELECT app.risk_limits() || jsonb_build_object(
    'symbols', COALESCE((SELECT jsonb_object_agg(symbol, s) FROM (
       SELECT symbol, SUM(notional_cents) AS s FROM app.positions WHERE status = 'open' GROUP BY symbol) x), '{}'::jsonb),
    'users', COALESCE((SELECT jsonb_object_agg(user_id::text, s) FROM (
       SELECT p.user_id, SUM(p.notional_cents) AS s FROM app.positions p
         JOIN app.profiles pr ON pr.id = p.user_id AND pr.is_bot
        WHERE p.status = 'open' GROUP BY p.user_id) y), '{}'::jsonb))
$$;

-- Signed-in check for the order page (preview before paying).
CREATE OR REPLACE FUNCTION public.risk_check_me(p_symbol text, p_notional_cents bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public AS $$
  SELECT CASE WHEN app.current_user_id() IS NULL THEN jsonb_build_object('ok', true, 'anonymous', true)
              ELSE app.risk_check(app.current_user_id(), p_symbol, p_notional_cents) END
$$;
CREATE OR REPLACE FUNCTION public.risk_snapshot()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public AS $$ SELECT app.risk_snapshot(); $$;

-- market card now carries the public limits too
CREATE OR REPLACE FUNCTION public.tk_market(p_hours integer DEFAULT 24)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public AS $$
  SELECT app.tk_market(p_hours) || jsonb_build_object('risk', app.risk_limits());
$$;

-- ---------- market-like bot exchange ----------
-- Each sampled bot decides on its own. Buy probability is a logistic of
--   value  : how far the market price sits below base (in %), weighted by the bot's own value sense
--   trend  : 2-hour trend, for momentum bots
--   balance: distance from its own USDT target share (1-4 %)
-- so the further the price is below base, the more likely each bot buys.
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
  v_value_w double precision; v_trend_w double precision; v_bal_w double precision; v_jit double precision;
  v_z double precision; v_pbuy double precision; v_disc double precision;
  v_mode text := COALESCE(app.setting('bot_exchange_mode', 'market'), 'market');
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
    v_tk_usdt := r.balance_cents / 100.0 * v_base;
    v_usdt := r.usdt_micros / 1000000.0;
    v_share := CASE WHEN v_tk_usdt + v_usdt > 0 THEN v_usdt / (v_tk_usdt + v_usdt) ELSE 0 END;
    v_side := NULL;
    v_size := CASE v_kind WHEN 'small' THEN 20 + random() * 60 WHEN 'large' THEN 150 + random() * 150 ELSE 40 + random() * 160 END;
    IF v_mode = 'legacy' THEN
      v_target := 0.02 + (v_h % 9) / 100.0;
      IF v_kind = 'arb' AND v_prem < -0.01 THEN v_side := 'buy';
      ELSIF v_kind = 'arb' AND v_prem > 0.01 THEN v_side := 'sell';
      ELSIF v_kind = 'momentum' AND v_trend > 0.003 THEN v_side := 'buy';
      ELSIF v_kind = 'momentum' AND v_trend < -0.003 THEN v_side := 'sell';
      ELSIF v_share < v_target - 0.01 THEN v_side := 'sell';
      ELSIF v_share > v_target + 0.01 THEN v_side := 'buy';
      ELSE v_side := CASE WHEN random() < 0.5 THEN 'buy' ELSE 'sell' END;
      END IF;
      v_pbuy := NULL;
    ELSE
      v_target := 0.01 + (v_h % 4) / 100.0;                       -- own USDT target 1-4 %
      v_jit := 0.6 + ((v_h / 7) % 9) / 10.0;                       -- own sensitivity 0.6-1.4x
      v_value_w := CASE v_kind WHEN 'arb' THEN 1.6 WHEN 'large' THEN 1.1 WHEN 'momentum' THEN 0.4 ELSE 0.9 END * v_jit;
      v_trend_w := CASE v_kind WHEN 'momentum' THEN 0.8 ELSE 0.1 END;
      v_bal_w := CASE v_kind WHEN 'rebalance' THEN 0.6 ELSE 0.3 END;
      v_disc := (v_base / NULLIF((st ->> 'market_price')::double precision, 0) - 1.0);   -- + when below base
      v_z := v_value_w * (COALESCE(v_disc, 0) * 100.0)
           + v_trend_w * LEAST(GREATEST(v_trend / 0.003, -3), 3)
           + v_bal_w * LEAST(GREATEST((v_share - v_target) / 0.02, -3), 3);
      v_pbuy := 1.0 / (1.0 + exp(-v_z));
      v_side := CASE WHEN random() < v_pbuy THEN 'buy' ELSE 'sell' END;
      -- conviction sizes the trade: a deeper discount means bigger buys
      IF v_side = 'buy' THEN v_size := v_size * (0.7 + LEAST(GREATEST(COALESCE(v_disc, 0) * 100.0, 0), 4) * 0.25); END IF;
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
      v_done := v_done || jsonb_build_array(jsonb_build_object('bot_id', r.bot_id, 'kind', v_kind, 'side', v_side,
        'usdt', round(v_size::numeric, 2), 'p_buy', round(COALESCE(v_pbuy, -1)::numeric, 3), 'dry_run', true));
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
          'p_buy', round(COALESCE(v_pbuy, -1)::numeric, 3),
          'usdt', round(((v_out #>> '{exchange,usdt_micros}')::numeric) / 1000000, 2),
          'tk', round(((v_out #>> '{exchange,tk_cents}')::numeric) / 100, 2),
          'price', (v_out #>> '{exchange,avg_price}')::double precision));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
    END;
  END LOOP;
  IF NOT p_dry_run THEN PERFORM app.tk_sample(); END IF;
  RETURN jsonb_build_object('ok', true, 'mode', v_mode, 'trades', jsonb_array_length(v_done), 'errors', v_errors,
    'gross_usdt', round(v_gross::numeric, 2), 'net_usdt', round(v_net::numeric, 2),
    'market', app.tk_state(now()), 'done', v_done);
END;
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.risk_snapshot() FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON FUNCTION app.risk_snapshot() FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON FUNCTION app.risk_check(uuid, text, bigint, jsonb) FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON FUNCTION public.risk_check_me(text, bigint) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.risk_check_me(text, bigint) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.tk_market(integer) TO anon, authenticated;
    GRANT EXECUTE ON FUNCTION app.tk_params(), app.tk_issue_spread(), app.risk_limits() TO anon, authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO service_role;
    GRANT EXECUTE ON FUNCTION public.risk_snapshot(), public.risk_check_me(text, bigint), public.tk_market(integer) TO service_role;
  END IF;
END
$$;
