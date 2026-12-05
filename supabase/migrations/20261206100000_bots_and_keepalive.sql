-- Keep-alive and 30 scripted traders, run inside Supabase (pg_cron + pg_net).
-- No GitHub Actions secrets required. Turn bots off with:
--   SELECT app.set_bots_enabled(false);

CREATE TABLE IF NOT EXISTS app.exchange_holidays (
  market text NOT NULL CHECK (market IN ('CN', 'HK', 'US')),
  day date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('closed', 'half')),
  close_hm text,
  name text,
  PRIMARY KEY (market, day)
);

INSERT INTO app.exchange_holidays (market, day, kind, close_hm, name) VALUES
  ('CN', '2026-01-01', 'closed', NULLIF('',''), '元旦'),
  ('CN', '2026-01-02', 'closed', NULLIF('',''), '元旦'),
  ('CN', '2026-02-16', 'closed', NULLIF('',''), '春节'),
  ('CN', '2026-02-17', 'closed', NULLIF('',''), '春节'),
  ('CN', '2026-02-18', 'closed', NULLIF('',''), '春节'),
  ('CN', '2026-02-19', 'closed', NULLIF('',''), '春节'),
  ('CN', '2026-02-20', 'closed', NULLIF('',''), '春节'),
  ('CN', '2026-02-23', 'closed', NULLIF('',''), '春节'),
  ('CN', '2026-04-06', 'closed', NULLIF('',''), '清明节'),
  ('CN', '2026-05-01', 'closed', NULLIF('',''), '劳动节'),
  ('CN', '2026-05-04', 'closed', NULLIF('',''), '劳动节'),
  ('CN', '2026-05-05', 'closed', NULLIF('',''), '劳动节'),
  ('CN', '2026-06-19', 'closed', NULLIF('',''), '端午节'),
  ('CN', '2026-09-25', 'closed', NULLIF('',''), '中秋节'),
  ('CN', '2026-10-01', 'closed', NULLIF('',''), '国庆节'),
  ('CN', '2026-10-02', 'closed', NULLIF('',''), '国庆节'),
  ('CN', '2026-10-05', 'closed', NULLIF('',''), '国庆节'),
  ('CN', '2026-10-06', 'closed', NULLIF('',''), '国庆节'),
  ('CN', '2026-10-07', 'closed', NULLIF('',''), '国庆节'),
  ('HK', '2026-01-01', 'closed', NULLIF('',''), '元旦'),
  ('HK', '2026-02-16', 'half', NULLIF('12:00',''), '农历新年前夕'),
  ('HK', '2026-02-17', 'closed', NULLIF('',''), '农历年初一'),
  ('HK', '2026-02-18', 'closed', NULLIF('',''), '农历年初二'),
  ('HK', '2026-02-19', 'closed', NULLIF('',''), '农历年初三'),
  ('HK', '2026-04-03', 'closed', NULLIF('',''), '耶稣受难节'),
  ('HK', '2026-04-06', 'closed', NULLIF('',''), '清明节翌日'),
  ('HK', '2026-04-07', 'closed', NULLIF('',''), '复活节星期一翌日'),
  ('HK', '2026-05-01', 'closed', NULLIF('',''), '劳动节'),
  ('HK', '2026-05-25', 'closed', NULLIF('',''), '佛诞翌日'),
  ('HK', '2026-06-19', 'closed', NULLIF('',''), '端午节'),
  ('HK', '2026-07-01', 'closed', NULLIF('',''), '香港特别行政区成立纪念日'),
  ('HK', '2026-10-01', 'closed', NULLIF('',''), '国庆日'),
  ('HK', '2026-10-19', 'closed', NULLIF('',''), '重阳节翌日'),
  ('HK', '2026-12-24', 'half', NULLIF('12:00',''), '圣诞节前夕'),
  ('HK', '2026-12-25', 'closed', NULLIF('',''), '圣诞节'),
  ('HK', '2026-12-31', 'half', NULLIF('12:00',''), '新年前夕'),
  ('HK', '2027-01-01', 'closed', NULLIF('',''), '元旦'),
  ('HK', '2027-02-05', 'half', NULLIF('12:00',''), '农历新年前夕'),
  ('HK', '2027-02-08', 'closed', NULLIF('',''), '农历年初三'),
  ('HK', '2027-02-09', 'closed', NULLIF('',''), '农历年初四'),
  ('HK', '2027-03-26', 'closed', NULLIF('',''), '耶稣受难节'),
  ('HK', '2027-03-29', 'closed', NULLIF('',''), '复活节星期一'),
  ('HK', '2027-04-05', 'closed', NULLIF('',''), '清明节'),
  ('HK', '2027-05-13', 'closed', NULLIF('',''), '佛诞'),
  ('HK', '2027-06-09', 'closed', NULLIF('',''), '端午节'),
  ('HK', '2027-07-01', 'closed', NULLIF('',''), '香港特别行政区成立纪念日'),
  ('HK', '2027-09-16', 'closed', NULLIF('',''), '中秋节翌日'),
  ('HK', '2027-10-01', 'closed', NULLIF('',''), '国庆日'),
  ('HK', '2027-10-08', 'closed', NULLIF('',''), '重阳节'),
  ('HK', '2027-12-24', 'half', NULLIF('12:00',''), '圣诞节前夕'),
  ('HK', '2027-12-27', 'closed', NULLIF('',''), '圣诞节后第一个周日'),
  ('HK', '2027-12-31', 'half', NULLIF('12:00',''), '新年前夕'),
  ('US', '2026-01-01', 'closed', NULLIF('',''), '元旦'),
  ('US', '2026-01-19', 'closed', NULLIF('',''), '马丁·路德·金纪念日'),
  ('US', '2026-02-16', 'closed', NULLIF('',''), '华盛顿诞辰'),
  ('US', '2026-04-03', 'closed', NULLIF('',''), '耶稣受难节'),
  ('US', '2026-05-25', 'closed', NULLIF('',''), '阵亡将士纪念日'),
  ('US', '2026-06-19', 'closed', NULLIF('',''), '六月节'),
  ('US', '2026-07-03', 'closed', NULLIF('',''), '独立日（顺延）'),
  ('US', '2026-09-07', 'closed', NULLIF('',''), '劳动节'),
  ('US', '2026-11-26', 'closed', NULLIF('',''), '感恩节'),
  ('US', '2026-11-27', 'half', NULLIF('13:00',''), '感恩节翌日'),
  ('US', '2026-12-24', 'half', NULLIF('13:00',''), '圣诞节前夕'),
  ('US', '2026-12-25', 'closed', NULLIF('',''), '圣诞节'),
  ('US', '2027-01-01', 'closed', NULLIF('',''), '元旦'),
  ('US', '2027-01-18', 'closed', NULLIF('',''), '马丁·路德·金纪念日'),
  ('US', '2027-02-15', 'closed', NULLIF('',''), '华盛顿诞辰'),
  ('US', '2027-03-26', 'closed', NULLIF('',''), '耶稣受难节'),
  ('US', '2027-05-31', 'closed', NULLIF('',''), '阵亡将士纪念日'),
  ('US', '2027-06-18', 'closed', NULLIF('',''), '六月节（顺延）'),
  ('US', '2027-07-05', 'closed', NULLIF('',''), '独立日（顺延）'),
  ('US', '2027-09-06', 'closed', NULLIF('',''), '劳动节'),
  ('US', '2027-11-25', 'closed', NULLIF('',''), '感恩节'),
  ('US', '2027-11-26', 'half', NULLIF('13:00',''), '感恩节翌日'),
  ('US', '2027-12-24', 'closed', NULLIF('',''), '圣诞节（顺延）')
ON CONFLICT (market, day) DO UPDATE
  SET kind = EXCLUDED.kind, close_hm = EXCLUDED.close_hm, name = EXCLUDED.name;

CREATE TABLE IF NOT EXISTS app.bot_roster (
  bot_id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  display_name text NOT NULL,
  style text,
  markets text[] NOT NULL,
  sides text[] NOT NULL,
  tenors integer[] NOT NULL,
  bias text,
  notional_lo integer NOT NULL,
  notional_hi integer NOT NULL,
  max_open integer NOT NULL DEFAULT 6,
  max_new_per_run integer NOT NULL DEFAULT 1,
  notes text,
  sort_order integer NOT NULL
);

INSERT INTO app.bot_roster (
  bot_id, email, display_name, style, markets, sides, tenors, bias,
  notional_lo, notional_hi, max_open, max_new_per_run, notes, sort_order
) VALUES
  ('bot01', 'bot01.trend@bots.taikongbi.local', '趋势跟随', 'trend', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 6, 2, '追1日涨跌方向：涨则看涨，跌则看跌', 1),
  ('bot02', 'bot02.dip@bots.taikongbi.local', '逢低买入', 'dip_buy', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'dip_call', 8000, 12000, 6, 2, '当日下跌时买看涨', 2),
  ('bot03', 'bot03.putonly@bots.taikongbi.local', '只做看跌', 'put_only', ARRAY['CN','HK','US']::text[], ARRAY['put']::text[], ARRAY[15,30]::int[], 'always_put', 5000, 12000, 5, 1, '只买看跌', 3),
  ('bot04', 'bot04.callonly@bots.taikongbi.local', '只做看涨', 'call_only', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'always_call', 5000, 12000, 5, 1, '只买看涨', 4),
  ('bot05', 'bot05.short15@bots.taikongbi.local', '十五天短线', 'short_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 5000, 10000, 8, 2, '只用15天期限', 5),
  ('bot06', 'bot06.long30@bots.taikongbi.local', '三十天重仓', 'heavy_30d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 20000, 30000, 4, 1, '只用30天，单笔更大但仍低于5万大单线', 6),
  ('bot07', 'bot07.hivol@bots.taikongbi.local', '高波动猎手', 'high_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'highest_sigma', 5000, 10000, 5, 1, '选波动率最高的标的', 7),
  ('bot08', 'bot08.lovol@bots.taikongbi.local', '低波动稳健', 'low_vol', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'lowest_sigma', 8000, 15000, 4, 1, '选波动率最低的标的，偏30天看涨', 8),
  ('bot09', 'bot09.us@bots.taikongbi.local', '只做美股', 'us_only', ARRAY['US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在美股开市时交易', 9),
  ('bot10', 'bot10.hk@bots.taikongbi.local', '只做港股', 'hk_only', ARRAY['HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在港股开市时交易', 10),
  ('bot11', 'bot11.cn@bots.taikongbi.local', '只做A股', 'cn_only', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在A股开市时交易', 11),
  ('bot12', 'bot12.revert@bots.taikongbi.local', '均值回归', 'mean_revert', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'fade_1d', 8000, 12000, 6, 2, '涨则看跌，跌则看涨', 12),
  ('bot13', 'bot13.breakout@bots.taikongbi.local', '突破动量', 'breakout', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'big_move_follow', 8000, 15000, 5, 1, '只做当日涨跌幅较大的方向', 13),
  ('bot14', 'bot14.bluechip@bots.taikongbi.local', '蓝筹稳健', 'blue_chip', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'named', 10000, 20000, 4, 1, '只做指定蓝筹，偏30天看涨', 14),
  ('bot15', 'bot15.tech@bots.taikongbi.local', '科技成长', 'tech', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '科技股篮子', 15),
  ('bot16', 'bot16.finance@bots.taikongbi.local', '金融保险', 'finance', ARRAY['CN','HK']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'named', 8000, 15000, 4, 1, '银行保险交易所', 16),
  ('bot17', 'bot17.small@bots.taikongbi.local', '小额高频', 'small_frequent', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 2000, 5000, 8, 2, '小名义、最多开8笔', 17),
  ('bot18', 'bot18.large@bots.taikongbi.local', '大额稀疏', 'large_rare', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 25000, 30000, 3, 1, '单笔较大但仍低于5万枚大单门槛', 18),
  ('bot19', 'bot19.hedge@bots.taikongbi.local', '对冲双侧', 'hedged', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'both_sides', 5000, 8000, 6, 2, '同一标的尽量同时开看涨和看跌', 19),
  ('bot20', 'bot20.contra@bots.taikongbi.local', '逆向投资', 'contrarian', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'fade_1d', 8000, 15000, 5, 1, '逆当日方向，偏30天', 20),
  ('bot21', 'bot21.adr@bots.taikongbi.local', '中概互联网', 'china_internet', ARRAY['US','HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '中概与港股互联网', 21),
  ('bot22', 'bot22.consumer@bots.taikongbi.local', '消费白酒', 'consumer', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '茅台、五粮液、美的', 22),
  ('bot23', 'bot23.semi@bots.taikongbi.local', '半导体', 'semi', ARRAY['US','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '英伟达、超威、中芯', 23),
  ('bot24', 'bot24.ev@bots.taikongbi.local', '电动车', 'ev', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '特斯拉与中概、A/港股汽车', 24),
  ('bot25', 'bot25.cheapvol@bots.taikongbi.local', '低波动买入', 'buy_cheap_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'low_sigma_follow', 8000, 12000, 5, 1, '波动率偏低时才开仓', 25),
  ('bot26', 'bot26.richvol@bots.taikongbi.local', '高波动买入', 'buy_rich_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'high_sigma_follow', 5000, 10000, 5, 1, '波动率偏高时才开仓', 26),
  ('bot27', 'bot27.rotate15@bots.taikongbi.local', '十五天轮动', 'rotate_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'rotate', 6000, 10000, 8, 2, '轮流覆盖不同市场的15天仓', 27),
  ('bot28', 'bot28.patient30@bots.taikongbi.local', '耐心三十天', 'patient_30d', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'follow_1d', 10000, 18000, 3, 1, '最多3笔30天看涨，出手少', 28),
  ('bot29', 'bot29.diversify@bots.taikongbi.local', '分散组合', 'diversified', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'one_per_market', 5000, 8000, 6, 2, '尽量每个市场各下一笔', 29),
  ('bot30', 'bot30.equal@bots.taikongbi.local', '等权篮子', 'equal_weight', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'rotate_named', 8000, 10000, 6, 1, '在固定篮子里轮流做30天看涨', 30)
ON CONFLICT (bot_id) DO UPDATE SET
  email = EXCLUDED.email,
  display_name = EXCLUDED.display_name,
  style = EXCLUDED.style,
  markets = EXCLUDED.markets,
  sides = EXCLUDED.sides,
  tenors = EXCLUDED.tenors,
  bias = EXCLUDED.bias,
  notional_lo = EXCLUDED.notional_lo,
  notional_hi = EXCLUDED.notional_hi,
  max_open = EXCLUDED.max_open,
  max_new_per_run = EXCLUDED.max_new_per_run,
  notes = EXCLUDED.notes,
  sort_order = EXCLUDED.sort_order;

INSERT INTO app.settings (key, value) VALUES
  ('bots_enabled', 'true'),
  ('bot_limits', '{"min_notional_coins": 2000, "max_notional_coins": 30000, "max_open_positions": 8, "max_new_orders_per_run": 2, "min_balance_buffer_mult": 2, "large_notional_coins": 50000, "market_hours_only": true}'),
  ('keep_alive_url', 'https://husewqguvmiojyhxhtti.supabase.co/functions/v1/keep_alive'),
  ('bots_run_url', 'https://husewqguvmiojyhxhtti.supabase.co/functions/v1/run_bots'),
  ('us_23x5_effective', '2026-12-07T02:00:00Z')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
  WHERE app.settings.key IN ('keep_alive_url', 'bots_run_url', 'bot_limits', 'us_23x5_effective');
-- Do not overwrite bots_enabled if an operator already flipped it.

INSERT INTO app.settings (key, value) VALUES ('bots_enabled', 'true')
  ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION app.setting(p_key text, p_default text DEFAULT NULL)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = app, public
AS $$
  SELECT COALESCE((SELECT value FROM app.settings WHERE key = p_key), p_default);
$$;

CREATE OR REPLACE FUNCTION app.bots_are_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = app, public
AS $$
  SELECT lower(coalesce(app.setting('bots_enabled', 'false'), 'false')) IN ('true', 't', '1', 'yes', 'on');
$$;

CREATE OR REPLACE FUNCTION app.set_bots_enabled(p_enabled boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
BEGIN
  INSERT INTO app.settings (key, value)
  VALUES ('bots_enabled', CASE WHEN p_enabled THEN 'true' ELSE 'false' END)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
  RETURN p_enabled;
END;
$$;

CREATE OR REPLACE FUNCTION app.bot_user_id(p_bot_id text)
RETURNS uuid
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT (
    substr(md5('taikongbi-bot:' || p_bot_id), 1, 8) || '-' ||
    substr(md5('taikongbi-bot:' || p_bot_id), 9, 4) || '-' ||
    '5' || substr(md5('taikongbi-bot:' || p_bot_id), 14, 3) || '-' ||
    'a' || substr(md5('taikongbi-bot:' || p_bot_id), 18, 3) || '-' ||
    substr(md5('taikongbi-bot:' || p_bot_id), 21, 12)
  )::uuid;
$$;

-- Patch ensure_account so a later bot ensure can mark is_bot / display_name.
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
           display_name = COALESCE(NULLIF(p_display_name, ''), app.profiles.display_name),
           is_bot = CASE WHEN COALESCE(p_is_bot, false) THEN true ELSE app.profiles.is_bot END
     WHERE id = v_profile.id
     RETURNING * INTO v_profile;
    SELECT * INTO v_account FROM app.accounts WHERE user_id = v_profile.id;
    IF NOT FOUND THEN
      INSERT INTO app.accounts (user_id, balance_cents, escrow_cents)
      VALUES (v_profile.id, app.signup_cents(), 0)
      RETURNING * INTO v_account;
      INSERT INTO app.ledger_entries (account_id, user_id, kind, reason, amount_cents, note)
      VALUES (v_account.id, v_profile.id, 'mint', 'signup', app.signup_cents(), '开户增发 1,000,000 枚');
    END IF;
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

CREATE OR REPLACE FUNCTION app.holiday_on(p_market text, p_day date)
RETURNS app.exchange_holidays
LANGUAGE sql
STABLE
SET search_path = app, public
AS $$
  SELECT * FROM app.exchange_holidays WHERE market = p_market AND day = p_day;
$$;

CREATE OR REPLACE FUNCTION app.is_trading_day(p_market text, p_day date)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = app, public
AS $$
DECLARE
  v_dow integer := EXTRACT(DOW FROM p_day)::integer;
  v_h app.exchange_holidays;
BEGIN
  IF v_dow IN (0, 6) THEN
    RETURN false;
  END IF;
  SELECT * INTO v_h FROM app.holiday_on(p_market, p_day);
  IF FOUND AND v_h.kind = 'closed' THEN
    RETURN false;
  END IF;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION app.hm_minutes(p_hm text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_hm IS NULL OR p_hm = '' THEN NULL
    ELSE split_part(p_hm, ':', 1)::integer * 60 + COALESCE(NULLIF(split_part(p_hm, ':', 2), '')::integer, 0)
  END;
$$;

-- Matches the site session clock closely enough for bot scheduling.
-- CN/HK: Asia/Shanghai cash sessions, plus official holidays (and HK half-days).
-- US: regular 09:30–16:00 America/New_York until us_23x5_effective, then 23/5
-- (Sun 21:00 ET through Fri 20:00 ET, daily 20:00–21:00 ET pause).
CREATE OR REPLACE FUNCTION app.market_is_open(p_market text, p_at timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = app, public
AS $$
DECLARE
  v_zone text;
  v_local timestamp;
  v_day date;
  v_tomorrow date;
  v_dow integer;
  v_mins integer;
  v_h app.exchange_holidays;
  v_next app.exchange_holidays;
  v_effective timestamptz;
  v_23 boolean := false;
  v_half_close integer;
BEGIN
  IF p_market NOT IN ('CN', 'HK', 'US') THEN
    RETURN false;
  END IF;
  v_zone := CASE WHEN p_market = 'US' THEN 'America/New_York' ELSE 'Asia/Shanghai' END;
  v_local := p_at AT TIME ZONE v_zone;
  v_day := v_local::date;
  v_tomorrow := (v_day + 1);
  v_dow := EXTRACT(DOW FROM v_local)::integer;
  v_mins := EXTRACT(HOUR FROM v_local)::integer * 60 + EXTRACT(MINUTE FROM v_local)::integer;
  SELECT * INTO v_h FROM app.holiday_on(p_market, v_day);
  SELECT * INTO v_next FROM app.holiday_on(p_market, v_tomorrow);

  IF p_market = 'US' THEN
    BEGIN
      v_effective := app.setting('us_23x5_effective', '2026-12-07T02:00:00Z')::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      v_effective := TIMESTAMPTZ '2026-12-07 02:00:00+00';
    END;
    v_23 := p_at >= v_effective;
  END IF;

  IF p_market IN ('CN', 'HK') THEN
    IF v_dow IN (0, 6) THEN
      RETURN false;
    END IF;
    IF FOUND AND v_h.kind = 'closed' THEN
      -- FOUND may refer to last SELECT; check v_h explicitly
      NULL;
    END IF;
    IF v_h.kind IS NOT NULL AND v_h.kind = 'closed' THEN
      RETURN false;
    END IF;
    v_half_close := CASE WHEN v_h.kind = 'half' THEN COALESCE(app.hm_minutes(v_h.close_hm), 720) ELSE NULL END;
    IF p_market = 'CN' THEN
      IF v_half_close IS NOT NULL THEN
        RETURN v_mins >= 570 AND v_mins < LEAST(v_half_close, 690);
      END IF;
      RETURN (v_mins >= 570 AND v_mins < 690) OR (v_mins >= 780 AND v_mins < 900);
    END IF;
    -- HK
    IF v_half_close IS NOT NULL THEN
      RETURN v_mins >= 570 AND v_mins < LEAST(v_half_close, 720);
    END IF;
    RETURN (v_mins >= 570 AND v_mins < 720) OR (v_mins >= 780 AND v_mins < 960);
  END IF;

  -- US
  IF NOT v_23 THEN
    IF v_dow IN (0, 6) THEN
      RETURN false;
    END IF;
    IF v_h.kind IS NOT NULL AND v_h.kind = 'closed' THEN
      RETURN false;
    END IF;
    v_half_close := CASE WHEN v_h.kind = 'half' THEN COALESCE(app.hm_minutes(v_h.close_hm), 780) ELSE 960 END;
    RETURN v_mins >= 570 AND v_mins < v_half_close;
  END IF;

  -- 23/5. Night 21:00-24:00 ET belongs to the next cash day.
  IF v_h.kind IS NOT NULL AND v_h.kind = 'closed' THEN
    IF v_mins >= 1260 AND app.is_trading_day('US', v_tomorrow) THEN
      RETURN true;
    END IF;
    RETURN false;
  END IF;

  IF v_dow = 6 THEN
    RETURN false;
  END IF;
  IF v_dow = 0 THEN
    RETURN v_mins >= 1260 AND app.is_trading_day('US', v_tomorrow);
  END IF;
  -- Mon-Fri
  IF v_mins >= 1200 AND v_mins < 1260 THEN
    RETURN false; -- daily pause 20:00-21:00 ET
  END IF;
  IF v_dow = 5 AND v_mins >= 1200 THEN
    RETURN false; -- Friday after 20:00 ET
  END IF;
  IF v_h.kind = 'half' THEN
    v_half_close := COALESCE(app.hm_minutes(v_h.close_hm), 780);
    -- cash session to early close; allow after-hours to 17:00 ET, plus night if tomorrow trades
    IF v_mins < v_half_close THEN
      RETURN true;
    END IF;
    IF v_mins >= v_half_close AND v_mins < 1020 THEN
      RETURN true;
    END IF;
    IF v_mins >= 1260 AND app.is_trading_day('US', v_tomorrow) THEN
      RETURN true;
    END IF;
    RETURN false;
  END IF;
  IF v_mins < 1200 THEN
    RETURN true;
  END IF;
  IF v_mins >= 1260 THEN
    RETURN app.is_trading_day('US', v_tomorrow);
  END IF;
  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION app.open_markets(p_at timestamptz DEFAULT now())
RETURNS text[]
LANGUAGE sql
STABLE
SET search_path = app, public
AS $$
  SELECT coalesce(array_agg(m ORDER BY m), ARRAY[]::text[])
  FROM (SELECT unnest(ARRAY['CN','HK','US']) AS m) s
  WHERE app.market_is_open(m, p_at);
$$;

CREATE OR REPLACE FUNCTION app.ensure_bots()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  r app.bot_roster;
  v_out jsonb;
  v_created integer := 0;
  v_existing integer := 0;
  v_rows jsonb := '[]'::jsonb;
BEGIN
  FOR r IN SELECT * FROM app.bot_roster ORDER BY sort_order LOOP
    v_out := app.ensure_account(app.bot_user_id(r.bot_id), r.email, false, r.display_name, true);
    IF (v_out ->> 'created')::boolean THEN
      v_created := v_created + 1;
    ELSE
      v_existing := v_existing + 1;
    END IF;
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'bot_id', r.bot_id,
      'user_id', v_out #>> '{profile,id}',
      'created', (v_out ->> 'created')::boolean
    ));
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'created', v_created, 'existing', v_existing, 'bots', v_rows);
END;
$$;

CREATE OR REPLACE FUNCTION app.bot_runtime(p_at timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  v_open text[];
  v_bots jsonb;
BEGIN
  PERFORM app.ensure_bots();
  v_open := app.open_markets(p_at);
  SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.sort_order), '[]'::jsonb)
    INTO v_bots
    FROM (
      SELECT
        r.bot_id,
        r.email,
        r.display_name,
        r.style,
        r.markets,
        r.sides,
        r.tenors,
        r.bias,
        r.notional_lo,
        r.notional_hi,
        r.max_open,
        r.max_new_per_run,
        r.notes,
        r.sort_order,
        app.bot_user_id(r.bot_id) AS user_id,
        coalesce(a.balance_cents, 0) AS balance_cents,
        coalesce(a.escrow_cents, 0) AS escrow_cents,
        (SELECT count(*) FROM app.positions p
          WHERE p.user_id = app.bot_user_id(r.bot_id) AND p.status = 'open') AS open_count
      FROM app.bot_roster r
      LEFT JOIN app.accounts a ON a.user_id = app.bot_user_id(r.bot_id)
    ) x;
  RETURN jsonb_build_object(
    'ok', true,
    'enabled', app.bots_are_enabled(),
    'as_of', p_at,
    'open_markets', to_jsonb(v_open),
    'limits', coalesce(app.setting('bot_limits'), '{}')::jsonb,
    'bots', v_bots
  );
END;
$$;

CREATE OR REPLACE FUNCTION app.http_post_service(p_url_key text)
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
  SELECT value INTO v_url FROM app.settings WHERE key = p_url_key;
  SELECT value INTO v_key FROM app.settings WHERE key = 'service_role_key';
  IF v_url IS NULL OR v_url = '' THEN
    RAISE NOTICE '% is not set; skip', p_url_key;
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
    RAISE NOTICE 'http_post_service % failed: %', p_url_key, SQLERRM;
    RETURN NULL;
  END;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION app.invoke_keep_alive()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
BEGIN
  RETURN app.http_post_service('keep_alive_url');
END;
$$;

CREATE OR REPLACE FUNCTION app.invoke_run_bots()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
BEGIN
  IF NOT app.bots_are_enabled() THEN
    RAISE NOTICE 'bots_enabled is off; skip';
    RETURN NULL;
  END IF;
  -- Still invoke when markets may be closed; the Edge Function no-ops cheaply
  -- after checking hours, and the HTTP call itself counts as API activity.
  RETURN app.http_post_service('bots_run_url');
END;
$$;

CREATE OR REPLACE FUNCTION public.ensure_bots()
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.ensure_bots(); $$;

CREATE OR REPLACE FUNCTION public.bot_runtime(p_at timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.bot_runtime(p_at); $$;

CREATE OR REPLACE FUNCTION public.market_is_open(p_market text, p_at timestamptz DEFAULT now())
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.market_is_open(p_market, p_at); $$;

CREATE OR REPLACE FUNCTION public.open_markets(p_at timestamptz DEFAULT now())
RETURNS text[] LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.open_markets(p_at); $$;

CREATE OR REPLACE FUNCTION public.set_bots_enabled(p_enabled boolean)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.set_bots_enabled(p_enabled); $$;

CREATE OR REPLACE FUNCTION public.bots_are_enabled()
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = app, public
AS $$ SELECT app.bots_are_enabled(); $$;

REVOKE ALL ON FUNCTION app.ensure_bots() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.bot_runtime(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.set_bots_enabled(boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.http_post_service(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.invoke_keep_alive() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.invoke_run_bots() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ensure_bots() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bot_runtime(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_bots_enabled(boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.market_is_open(text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.open_markets(timestamptz) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION app.ensure_bots() TO service_role;
    GRANT EXECUTE ON FUNCTION app.bot_runtime(timestamptz) TO service_role;
    GRANT EXECUTE ON FUNCTION app.set_bots_enabled(boolean) TO service_role;
    GRANT EXECUTE ON FUNCTION app.market_is_open(text, timestamptz) TO service_role;
    GRANT EXECUTE ON FUNCTION app.open_markets(timestamptz) TO service_role;
    GRANT EXECUTE ON FUNCTION app.invoke_keep_alive() TO service_role;
    GRANT EXECUTE ON FUNCTION app.invoke_run_bots() TO service_role;
    GRANT EXECUTE ON FUNCTION public.ensure_bots() TO service_role;
    GRANT EXECUTE ON FUNCTION public.bot_runtime(timestamptz) TO service_role;
    GRANT EXECUTE ON FUNCTION public.set_bots_enabled(boolean) TO service_role;
    GRANT EXECUTE ON FUNCTION public.market_is_open(text, timestamptz) TO service_role;
    GRANT EXECUTE ON FUNCTION public.open_markets(timestamptz) TO service_role;
    GRANT SELECT ON app.bot_roster, app.exchange_holidays TO service_role;
  END IF;
END
$$;

DO $$
DECLARE
  rec record;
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
    -- keep-alive every 4 hours so the free project is less likely to pause
    -- bots every 30 minutes; the function no-ops when markets are shut or the flag is off
    FOR rec IN SELECT jobid, jobname FROM cron.job WHERE jobname IN ('taikongbi-keepalive', 'taikongbi-bots') LOOP
      BEGIN
        PERFORM cron.unschedule(rec.jobid);
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'unschedule % skipped: %', rec.jobname, SQLERRM;
      END;
    END LOOP;
    BEGIN
      PERFORM cron.schedule('taikongbi-keepalive', '0 */4 * * *', $job$SELECT app.invoke_keep_alive();$job$);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'schedule keepalive skipped: %', SQLERRM;
    END;
    BEGIN
      PERFORM cron.schedule('taikongbi-bots', '*/30 * * * *', $job$SELECT app.invoke_run_bots();$job$);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'schedule bots skipped: %', SQLERRM;
    END;
  END IF;
END
$$;

-- Bot accounts are created by app.ensure_bots() / app.bot_runtime() on deploy and on each bot run.
