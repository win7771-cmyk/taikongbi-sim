-- T-14: tk_exchange accepts an optional min_out (minimum received) as the price protection.
-- Without it behaviour is unchanged (fixed 1 % check on expected_price).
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
  v_min_out bigint := NULLIF(p_req ->> 'min_out', '')::bigint;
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

  -- T-14: optional minimum received (buy: TK cents, sell: USDT micros) chosen by the client from its tolerance.
  -- When given it is the price protection; otherwise the old fixed 1 % check on expected_price applies.
  IF v_min_out IS NOT NULL AND v_min_out > 0 THEN
    IF (CASE WHEN v_side = 'buy' THEN (q ->> 'tk_cents')::bigint ELSE (q ->> 'usdt_micros')::bigint END) < v_min_out THEN
      RETURN jsonb_build_object('ok', false, 'code', 'PRICE_CHANGED',
        'error', '币价已变动，按新报价到手会低于你设的最少收到，请看一眼新报价再确认', 'quote', q, 'market', app.tk_state(now()));
    END IF;
  ELSIF v_expected IS NOT NULL AND v_expected > 0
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
