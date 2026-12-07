-- T-11 follow-up: bots still sold more than they bought after the market-mode switch
-- (18:23-18:41 Asia/Shanghai: 7 buys 862 U vs 12 sells 1,490 U at about -2.2 %).
-- Cause: 187 of 300 bots hold < 5 USDT, and the 1-4 % USDT target made the balance term push
-- them to sell for cash (bots hold 0.6 % USDT in aggregate). Fix, behind settings:
--   bot_usdt_target (default 0.005): per-bot target is 0.5x-1.5x of it (0.25 %-0.75 %)
--   below base the 'need cash' push fades to zero by a 2 % discount
--   sell size shrinks with the discount (x max(0.3, 1 - 0.25 x discount %))
-- bot_exchange_mode = 'legacy' still restores the old logic.
INSERT INTO app.settings (key, value) VALUES ('bot_usdt_target', '0.005') ON CONFLICT (key) DO NOTHING;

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
  v_tgt0 double precision := app.setting_num('bot_usdt_target', 0.005);
  v_balz double precision;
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
      v_target := v_tgt0 * (0.5 + (v_h % 4) / 3.0);               -- own USDT target 0.5x-1.5x of bot_usdt_target
      v_jit := 0.6 + ((v_h / 7) % 9) / 10.0;                       -- own sensitivity 0.6-1.4x
      v_value_w := CASE v_kind WHEN 'arb' THEN 1.6 WHEN 'large' THEN 1.1 WHEN 'momentum' THEN 0.4 ELSE 0.9 END * v_jit;
      v_trend_w := CASE v_kind WHEN 'momentum' THEN 0.8 ELSE 0.1 END;
      v_bal_w := CASE v_kind WHEN 'rebalance' THEN 0.6 ELSE 0.3 END;
      v_disc := (v_base / NULLIF((st ->> 'market_price')::double precision, 0) - 1.0);   -- + when below base
      v_balz := LEAST(GREATEST((v_share - v_target) / 0.02, -3), 3);
      -- below base nobody needs to dump coins just to top up cash: the 'need cash' push fades out by a 2 % discount
      IF COALESCE(v_disc, 0) > 0 AND v_balz < 0 THEN v_balz := v_balz * GREATEST(0, 1 - v_disc * 100.0 / 2.0); END IF;
      v_z := v_value_w * (COALESCE(v_disc, 0) * 100.0)
           + v_trend_w * LEAST(GREATEST(v_trend / 0.003, -3), 3)
           + v_bal_w * v_balz;
      v_pbuy := 1.0 / (1.0 + exp(-v_z));
      v_side := CASE WHEN random() < v_pbuy THEN 'buy' ELSE 'sell' END;
      -- conviction sizes the trade: a deeper discount means bigger buys
      IF v_side = 'buy' THEN v_size := v_size * (0.7 + LEAST(GREATEST(COALESCE(v_disc, 0) * 100.0, 0), 4) * 0.25);
      -- and sells shrink when the coin is cheap (holders are reluctant to sell below base)
      ELSE v_size := v_size * GREATEST(0.3, 1 - GREATEST(COALESCE(v_disc, 0) * 100.0, 0) * 0.25); END IF;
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
