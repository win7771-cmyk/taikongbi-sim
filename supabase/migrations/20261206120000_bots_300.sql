-- Expand the paper-trader roster from 30 to 300, and page bot_runtime for batched ticks.
-- Off switch is unchanged: SELECT app.set_bots_enabled(false);

INSERT INTO app.bot_roster (
  bot_id, email, display_name, style, markets, sides, tenors, bias,
  notional_lo, notional_hi, max_open, max_new_per_run, notes, sort_order
) VALUES
  ('bot31', 'bot31.trend@bots.taikongbi.local', '趋势跟随 02', 'trend', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 6, 2, '追1日涨跌方向：涨则看涨，跌则看跌', 31),
  ('bot32', 'bot32.dip@bots.taikongbi.local', '逢低买入 02', 'dip_buy', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'dip_call', 8000, 12000, 6, 2, '当日下跌时买看涨', 32),
  ('bot33', 'bot33.putonly@bots.taikongbi.local', '只做看跌 02', 'put_only', ARRAY['CN','HK','US']::text[], ARRAY['put']::text[], ARRAY[15,30]::int[], 'always_put', 5000, 12000, 5, 1, '只买看跌', 33),
  ('bot34', 'bot34.callonly@bots.taikongbi.local', '只做看涨 02', 'call_only', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'always_call', 5000, 12000, 5, 1, '只买看涨', 34),
  ('bot35', 'bot35.short15@bots.taikongbi.local', '十五天短线 02', 'short_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 5000, 10000, 8, 2, '只用15天期限', 35),
  ('bot36', 'bot36.long30@bots.taikongbi.local', '三十天重仓 02', 'heavy_30d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 20000, 30000, 4, 1, '只用30天，单笔更大但仍低于5万大单线', 36),
  ('bot37', 'bot37.hivol@bots.taikongbi.local', '高波动猎手 02', 'high_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'highest_sigma', 5000, 10000, 5, 1, '选波动率最高的标的', 37),
  ('bot38', 'bot38.lovol@bots.taikongbi.local', '低波动稳健 02', 'low_vol', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'lowest_sigma', 8000, 15000, 4, 1, '选波动率最低的标的，偏30天看涨', 38),
  ('bot39', 'bot39.us@bots.taikongbi.local', '只做美股 02', 'us_only', ARRAY['US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在美股开市时交易', 39),
  ('bot40', 'bot40.hk@bots.taikongbi.local', '只做港股 02', 'hk_only', ARRAY['HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在港股开市时交易', 40),
  ('bot41', 'bot41.cn@bots.taikongbi.local', '只做A股 02', 'cn_only', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在A股开市时交易', 41),
  ('bot42', 'bot42.revert@bots.taikongbi.local', '均值回归 02', 'mean_revert', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'fade_1d', 8000, 12000, 6, 2, '涨则看跌，跌则看涨', 42),
  ('bot43', 'bot43.breakout@bots.taikongbi.local', '突破动量 02', 'breakout', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'big_move_follow', 8000, 15000, 5, 1, '只做当日涨跌幅较大的方向', 43),
  ('bot44', 'bot44.bluechip@bots.taikongbi.local', '蓝筹稳健 02', 'blue_chip', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'named', 10000, 20000, 4, 1, '只做指定蓝筹，偏30天看涨', 44),
  ('bot45', 'bot45.tech@bots.taikongbi.local', '科技成长 02', 'tech', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '科技股篮子', 45),
  ('bot46', 'bot46.finance@bots.taikongbi.local', '金融保险 02', 'finance', ARRAY['CN','HK']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'named', 8000, 15000, 4, 1, '银行保险交易所', 46),
  ('bot47', 'bot47.small@bots.taikongbi.local', '小额高频 02', 'small_frequent', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 2000, 5000, 8, 2, '小名义、最多开8笔', 47),
  ('bot48', 'bot48.large@bots.taikongbi.local', '大额稀疏 02', 'large_rare', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 25000, 30000, 3, 1, '单笔较大但仍低于5万枚大单门槛', 48),
  ('bot49', 'bot49.hedge@bots.taikongbi.local', '对冲双侧 02', 'hedged', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'both_sides', 5000, 8000, 6, 2, '同一标的尽量同时开看涨和看跌', 49),
  ('bot50', 'bot50.contra@bots.taikongbi.local', '逆向投资 02', 'contrarian', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'fade_1d', 8000, 15000, 5, 1, '逆当日方向，偏30天', 50),
  ('bot51', 'bot51.adr@bots.taikongbi.local', '中概互联网 02', 'china_internet', ARRAY['US','HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '中概与港股互联网', 51),
  ('bot52', 'bot52.consumer@bots.taikongbi.local', '消费白酒 02', 'consumer', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '茅台、五粮液、美的', 52),
  ('bot53', 'bot53.semi@bots.taikongbi.local', '半导体 02', 'semi', ARRAY['US','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '英伟达、超威、中芯', 53),
  ('bot54', 'bot54.ev@bots.taikongbi.local', '电动车 02', 'ev', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '特斯拉与中概、A/港股汽车', 54),
  ('bot55', 'bot55.cheapvol@bots.taikongbi.local', '低波动买入 02', 'buy_cheap_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'low_sigma_follow', 8000, 12000, 5, 1, '波动率偏低时才开仓', 55),
  ('bot56', 'bot56.richvol@bots.taikongbi.local', '高波动买入 02', 'buy_rich_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'high_sigma_follow', 5000, 10000, 5, 1, '波动率偏高时才开仓', 56),
  ('bot57', 'bot57.rotate15@bots.taikongbi.local', '十五天轮动 02', 'rotate_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'rotate', 6000, 10000, 8, 2, '轮流覆盖不同市场的15天仓', 57),
  ('bot58', 'bot58.patient30@bots.taikongbi.local', '耐心三十天 02', 'patient_30d', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'follow_1d', 10000, 18000, 3, 1, '最多3笔30天看涨，出手少', 58),
  ('bot59', 'bot59.diversify@bots.taikongbi.local', '分散组合 02', 'diversified', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'one_per_market', 5000, 8000, 6, 2, '尽量每个市场各下一笔', 59),
  ('bot60', 'bot60.equal@bots.taikongbi.local', '等权篮子 02', 'equal_weight', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'rotate_named', 8000, 10000, 6, 1, '在固定篮子里轮流做30天看涨', 60),
  ('bot61', 'bot61.trend@bots.taikongbi.local', '趋势跟随 03', 'trend', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 6, 2, '追1日涨跌方向：涨则看涨，跌则看跌', 61),
  ('bot62', 'bot62.dip@bots.taikongbi.local', '逢低买入 03', 'dip_buy', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'dip_call', 8000, 12000, 6, 2, '当日下跌时买看涨', 62),
  ('bot63', 'bot63.putonly@bots.taikongbi.local', '只做看跌 03', 'put_only', ARRAY['CN','HK','US']::text[], ARRAY['put']::text[], ARRAY[15,30]::int[], 'always_put', 5000, 12000, 5, 1, '只买看跌', 63),
  ('bot64', 'bot64.callonly@bots.taikongbi.local', '只做看涨 03', 'call_only', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'always_call', 5000, 12000, 5, 1, '只买看涨', 64),
  ('bot65', 'bot65.short15@bots.taikongbi.local', '十五天短线 03', 'short_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 5000, 10000, 8, 2, '只用15天期限', 65),
  ('bot66', 'bot66.long30@bots.taikongbi.local', '三十天重仓 03', 'heavy_30d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 20000, 30000, 4, 1, '只用30天，单笔更大但仍低于5万大单线', 66),
  ('bot67', 'bot67.hivol@bots.taikongbi.local', '高波动猎手 03', 'high_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'highest_sigma', 5000, 10000, 5, 1, '选波动率最高的标的', 67),
  ('bot68', 'bot68.lovol@bots.taikongbi.local', '低波动稳健 03', 'low_vol', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'lowest_sigma', 8000, 15000, 4, 1, '选波动率最低的标的，偏30天看涨', 68),
  ('bot69', 'bot69.us@bots.taikongbi.local', '只做美股 03', 'us_only', ARRAY['US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在美股开市时交易', 69),
  ('bot70', 'bot70.hk@bots.taikongbi.local', '只做港股 03', 'hk_only', ARRAY['HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在港股开市时交易', 70),
  ('bot71', 'bot71.cn@bots.taikongbi.local', '只做A股 03', 'cn_only', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在A股开市时交易', 71),
  ('bot72', 'bot72.revert@bots.taikongbi.local', '均值回归 03', 'mean_revert', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'fade_1d', 8000, 12000, 6, 2, '涨则看跌，跌则看涨', 72),
  ('bot73', 'bot73.breakout@bots.taikongbi.local', '突破动量 03', 'breakout', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'big_move_follow', 8000, 15000, 5, 1, '只做当日涨跌幅较大的方向', 73),
  ('bot74', 'bot74.bluechip@bots.taikongbi.local', '蓝筹稳健 03', 'blue_chip', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'named', 10000, 20000, 4, 1, '只做指定蓝筹，偏30天看涨', 74),
  ('bot75', 'bot75.tech@bots.taikongbi.local', '科技成长 03', 'tech', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '科技股篮子', 75),
  ('bot76', 'bot76.finance@bots.taikongbi.local', '金融保险 03', 'finance', ARRAY['CN','HK']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'named', 8000, 15000, 4, 1, '银行保险交易所', 76),
  ('bot77', 'bot77.small@bots.taikongbi.local', '小额高频 03', 'small_frequent', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 2000, 5000, 8, 2, '小名义、最多开8笔', 77),
  ('bot78', 'bot78.large@bots.taikongbi.local', '大额稀疏 03', 'large_rare', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 25000, 30000, 3, 1, '单笔较大但仍低于5万枚大单门槛', 78),
  ('bot79', 'bot79.hedge@bots.taikongbi.local', '对冲双侧 03', 'hedged', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'both_sides', 5000, 8000, 6, 2, '同一标的尽量同时开看涨和看跌', 79),
  ('bot80', 'bot80.contra@bots.taikongbi.local', '逆向投资 03', 'contrarian', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'fade_1d', 8000, 15000, 5, 1, '逆当日方向，偏30天', 80),
  ('bot81', 'bot81.adr@bots.taikongbi.local', '中概互联网 03', 'china_internet', ARRAY['US','HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '中概与港股互联网', 81),
  ('bot82', 'bot82.consumer@bots.taikongbi.local', '消费白酒 03', 'consumer', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '茅台、五粮液、美的', 82),
  ('bot83', 'bot83.semi@bots.taikongbi.local', '半导体 03', 'semi', ARRAY['US','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '英伟达、超威、中芯', 83),
  ('bot84', 'bot84.ev@bots.taikongbi.local', '电动车 03', 'ev', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '特斯拉与中概、A/港股汽车', 84),
  ('bot85', 'bot85.cheapvol@bots.taikongbi.local', '低波动买入 03', 'buy_cheap_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'low_sigma_follow', 8000, 12000, 5, 1, '波动率偏低时才开仓', 85),
  ('bot86', 'bot86.richvol@bots.taikongbi.local', '高波动买入 03', 'buy_rich_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'high_sigma_follow', 5000, 10000, 5, 1, '波动率偏高时才开仓', 86),
  ('bot87', 'bot87.rotate15@bots.taikongbi.local', '十五天轮动 03', 'rotate_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'rotate', 6000, 10000, 8, 2, '轮流覆盖不同市场的15天仓', 87),
  ('bot88', 'bot88.patient30@bots.taikongbi.local', '耐心三十天 03', 'patient_30d', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'follow_1d', 10000, 18000, 3, 1, '最多3笔30天看涨，出手少', 88),
  ('bot89', 'bot89.diversify@bots.taikongbi.local', '分散组合 03', 'diversified', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'one_per_market', 5000, 8000, 6, 2, '尽量每个市场各下一笔', 89),
  ('bot90', 'bot90.equal@bots.taikongbi.local', '等权篮子 03', 'equal_weight', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'rotate_named', 8000, 10000, 6, 1, '在固定篮子里轮流做30天看涨', 90),
  ('bot91', 'bot91.trend@bots.taikongbi.local', '趋势跟随 04', 'trend', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 6, 2, '追1日涨跌方向：涨则看涨，跌则看跌', 91),
  ('bot92', 'bot92.dip@bots.taikongbi.local', '逢低买入 04', 'dip_buy', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'dip_call', 8000, 12000, 6, 2, '当日下跌时买看涨', 92),
  ('bot93', 'bot93.putonly@bots.taikongbi.local', '只做看跌 04', 'put_only', ARRAY['CN','HK','US']::text[], ARRAY['put']::text[], ARRAY[15,30]::int[], 'always_put', 5000, 12000, 5, 1, '只买看跌', 93),
  ('bot94', 'bot94.callonly@bots.taikongbi.local', '只做看涨 04', 'call_only', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'always_call', 5000, 12000, 5, 1, '只买看涨', 94),
  ('bot95', 'bot95.short15@bots.taikongbi.local', '十五天短线 04', 'short_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 5000, 10000, 8, 2, '只用15天期限', 95),
  ('bot96', 'bot96.long30@bots.taikongbi.local', '三十天重仓 04', 'heavy_30d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 20000, 30000, 4, 1, '只用30天，单笔更大但仍低于5万大单线', 96),
  ('bot97', 'bot97.hivol@bots.taikongbi.local', '高波动猎手 04', 'high_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'highest_sigma', 5000, 10000, 5, 1, '选波动率最高的标的', 97),
  ('bot98', 'bot98.lovol@bots.taikongbi.local', '低波动稳健 04', 'low_vol', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'lowest_sigma', 8000, 15000, 4, 1, '选波动率最低的标的，偏30天看涨', 98),
  ('bot99', 'bot99.us@bots.taikongbi.local', '只做美股 04', 'us_only', ARRAY['US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在美股开市时交易', 99),
  ('bot100', 'bot100.hk@bots.taikongbi.local', '只做港股 04', 'hk_only', ARRAY['HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在港股开市时交易', 100),
  ('bot101', 'bot101.cn@bots.taikongbi.local', '只做A股 04', 'cn_only', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在A股开市时交易', 101),
  ('bot102', 'bot102.revert@bots.taikongbi.local', '均值回归 04', 'mean_revert', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'fade_1d', 8000, 12000, 6, 2, '涨则看跌，跌则看涨', 102),
  ('bot103', 'bot103.breakout@bots.taikongbi.local', '突破动量 04', 'breakout', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'big_move_follow', 8000, 15000, 5, 1, '只做当日涨跌幅较大的方向', 103),
  ('bot104', 'bot104.bluechip@bots.taikongbi.local', '蓝筹稳健 04', 'blue_chip', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'named', 10000, 20000, 4, 1, '只做指定蓝筹，偏30天看涨', 104),
  ('bot105', 'bot105.tech@bots.taikongbi.local', '科技成长 04', 'tech', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '科技股篮子', 105),
  ('bot106', 'bot106.finance@bots.taikongbi.local', '金融保险 04', 'finance', ARRAY['CN','HK']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'named', 8000, 15000, 4, 1, '银行保险交易所', 106),
  ('bot107', 'bot107.small@bots.taikongbi.local', '小额高频 04', 'small_frequent', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 2000, 5000, 8, 2, '小名义、最多开8笔', 107),
  ('bot108', 'bot108.large@bots.taikongbi.local', '大额稀疏 04', 'large_rare', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 25000, 30000, 3, 1, '单笔较大但仍低于5万枚大单门槛', 108),
  ('bot109', 'bot109.hedge@bots.taikongbi.local', '对冲双侧 04', 'hedged', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'both_sides', 5000, 8000, 6, 2, '同一标的尽量同时开看涨和看跌', 109),
  ('bot110', 'bot110.contra@bots.taikongbi.local', '逆向投资 04', 'contrarian', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'fade_1d', 8000, 15000, 5, 1, '逆当日方向，偏30天', 110),
  ('bot111', 'bot111.adr@bots.taikongbi.local', '中概互联网 04', 'china_internet', ARRAY['US','HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '中概与港股互联网', 111),
  ('bot112', 'bot112.consumer@bots.taikongbi.local', '消费白酒 04', 'consumer', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '茅台、五粮液、美的', 112),
  ('bot113', 'bot113.semi@bots.taikongbi.local', '半导体 04', 'semi', ARRAY['US','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '英伟达、超威、中芯', 113),
  ('bot114', 'bot114.ev@bots.taikongbi.local', '电动车 04', 'ev', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '特斯拉与中概、A/港股汽车', 114),
  ('bot115', 'bot115.cheapvol@bots.taikongbi.local', '低波动买入 04', 'buy_cheap_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'low_sigma_follow', 8000, 12000, 5, 1, '波动率偏低时才开仓', 115),
  ('bot116', 'bot116.richvol@bots.taikongbi.local', '高波动买入 04', 'buy_rich_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'high_sigma_follow', 5000, 10000, 5, 1, '波动率偏高时才开仓', 116),
  ('bot117', 'bot117.rotate15@bots.taikongbi.local', '十五天轮动 04', 'rotate_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'rotate', 6000, 10000, 8, 2, '轮流覆盖不同市场的15天仓', 117),
  ('bot118', 'bot118.patient30@bots.taikongbi.local', '耐心三十天 04', 'patient_30d', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'follow_1d', 10000, 18000, 3, 1, '最多3笔30天看涨，出手少', 118),
  ('bot119', 'bot119.diversify@bots.taikongbi.local', '分散组合 04', 'diversified', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'one_per_market', 5000, 8000, 6, 2, '尽量每个市场各下一笔', 119),
  ('bot120', 'bot120.equal@bots.taikongbi.local', '等权篮子 04', 'equal_weight', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'rotate_named', 8000, 10000, 6, 1, '在固定篮子里轮流做30天看涨', 120),
  ('bot121', 'bot121.trend@bots.taikongbi.local', '趋势跟随 05', 'trend', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 6, 2, '追1日涨跌方向：涨则看涨，跌则看跌', 121),
  ('bot122', 'bot122.dip@bots.taikongbi.local', '逢低买入 05', 'dip_buy', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'dip_call', 8000, 12000, 6, 2, '当日下跌时买看涨', 122),
  ('bot123', 'bot123.putonly@bots.taikongbi.local', '只做看跌 05', 'put_only', ARRAY['CN','HK','US']::text[], ARRAY['put']::text[], ARRAY[15,30]::int[], 'always_put', 5000, 12000, 5, 1, '只买看跌', 123),
  ('bot124', 'bot124.callonly@bots.taikongbi.local', '只做看涨 05', 'call_only', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'always_call', 5000, 12000, 5, 1, '只买看涨', 124),
  ('bot125', 'bot125.short15@bots.taikongbi.local', '十五天短线 05', 'short_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 5000, 10000, 8, 2, '只用15天期限', 125),
  ('bot126', 'bot126.long30@bots.taikongbi.local', '三十天重仓 05', 'heavy_30d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 20000, 30000, 4, 1, '只用30天，单笔更大但仍低于5万大单线', 126),
  ('bot127', 'bot127.hivol@bots.taikongbi.local', '高波动猎手 05', 'high_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'highest_sigma', 5000, 10000, 5, 1, '选波动率最高的标的', 127),
  ('bot128', 'bot128.lovol@bots.taikongbi.local', '低波动稳健 05', 'low_vol', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'lowest_sigma', 8000, 15000, 4, 1, '选波动率最低的标的，偏30天看涨', 128),
  ('bot129', 'bot129.us@bots.taikongbi.local', '只做美股 05', 'us_only', ARRAY['US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在美股开市时交易', 129),
  ('bot130', 'bot130.hk@bots.taikongbi.local', '只做港股 05', 'hk_only', ARRAY['HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在港股开市时交易', 130),
  ('bot131', 'bot131.cn@bots.taikongbi.local', '只做A股 05', 'cn_only', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在A股开市时交易', 131),
  ('bot132', 'bot132.revert@bots.taikongbi.local', '均值回归 05', 'mean_revert', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'fade_1d', 8000, 12000, 6, 2, '涨则看跌，跌则看涨', 132),
  ('bot133', 'bot133.breakout@bots.taikongbi.local', '突破动量 05', 'breakout', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'big_move_follow', 8000, 15000, 5, 1, '只做当日涨跌幅较大的方向', 133),
  ('bot134', 'bot134.bluechip@bots.taikongbi.local', '蓝筹稳健 05', 'blue_chip', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'named', 10000, 20000, 4, 1, '只做指定蓝筹，偏30天看涨', 134),
  ('bot135', 'bot135.tech@bots.taikongbi.local', '科技成长 05', 'tech', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '科技股篮子', 135),
  ('bot136', 'bot136.finance@bots.taikongbi.local', '金融保险 05', 'finance', ARRAY['CN','HK']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'named', 8000, 15000, 4, 1, '银行保险交易所', 136),
  ('bot137', 'bot137.small@bots.taikongbi.local', '小额高频 05', 'small_frequent', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 2000, 5000, 8, 2, '小名义、最多开8笔', 137),
  ('bot138', 'bot138.large@bots.taikongbi.local', '大额稀疏 05', 'large_rare', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 25000, 30000, 3, 1, '单笔较大但仍低于5万枚大单门槛', 138),
  ('bot139', 'bot139.hedge@bots.taikongbi.local', '对冲双侧 05', 'hedged', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'both_sides', 5000, 8000, 6, 2, '同一标的尽量同时开看涨和看跌', 139),
  ('bot140', 'bot140.contra@bots.taikongbi.local', '逆向投资 05', 'contrarian', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'fade_1d', 8000, 15000, 5, 1, '逆当日方向，偏30天', 140),
  ('bot141', 'bot141.adr@bots.taikongbi.local', '中概互联网 05', 'china_internet', ARRAY['US','HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '中概与港股互联网', 141),
  ('bot142', 'bot142.consumer@bots.taikongbi.local', '消费白酒 05', 'consumer', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '茅台、五粮液、美的', 142),
  ('bot143', 'bot143.semi@bots.taikongbi.local', '半导体 05', 'semi', ARRAY['US','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '英伟达、超威、中芯', 143),
  ('bot144', 'bot144.ev@bots.taikongbi.local', '电动车 05', 'ev', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '特斯拉与中概、A/港股汽车', 144),
  ('bot145', 'bot145.cheapvol@bots.taikongbi.local', '低波动买入 05', 'buy_cheap_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'low_sigma_follow', 8000, 12000, 5, 1, '波动率偏低时才开仓', 145),
  ('bot146', 'bot146.richvol@bots.taikongbi.local', '高波动买入 05', 'buy_rich_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'high_sigma_follow', 5000, 10000, 5, 1, '波动率偏高时才开仓', 146),
  ('bot147', 'bot147.rotate15@bots.taikongbi.local', '十五天轮动 05', 'rotate_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'rotate', 6000, 10000, 8, 2, '轮流覆盖不同市场的15天仓', 147),
  ('bot148', 'bot148.patient30@bots.taikongbi.local', '耐心三十天 05', 'patient_30d', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'follow_1d', 10000, 18000, 3, 1, '最多3笔30天看涨，出手少', 148),
  ('bot149', 'bot149.diversify@bots.taikongbi.local', '分散组合 05', 'diversified', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'one_per_market', 5000, 8000, 6, 2, '尽量每个市场各下一笔', 149),
  ('bot150', 'bot150.equal@bots.taikongbi.local', '等权篮子 05', 'equal_weight', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'rotate_named', 8000, 10000, 6, 1, '在固定篮子里轮流做30天看涨', 150),
  ('bot151', 'bot151.trend@bots.taikongbi.local', '趋势跟随 06', 'trend', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 6, 2, '追1日涨跌方向：涨则看涨，跌则看跌', 151),
  ('bot152', 'bot152.dip@bots.taikongbi.local', '逢低买入 06', 'dip_buy', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'dip_call', 8000, 12000, 6, 2, '当日下跌时买看涨', 152),
  ('bot153', 'bot153.putonly@bots.taikongbi.local', '只做看跌 06', 'put_only', ARRAY['CN','HK','US']::text[], ARRAY['put']::text[], ARRAY[15,30]::int[], 'always_put', 5000, 12000, 5, 1, '只买看跌', 153),
  ('bot154', 'bot154.callonly@bots.taikongbi.local', '只做看涨 06', 'call_only', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'always_call', 5000, 12000, 5, 1, '只买看涨', 154),
  ('bot155', 'bot155.short15@bots.taikongbi.local', '十五天短线 06', 'short_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 5000, 10000, 8, 2, '只用15天期限', 155),
  ('bot156', 'bot156.long30@bots.taikongbi.local', '三十天重仓 06', 'heavy_30d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 20000, 30000, 4, 1, '只用30天，单笔更大但仍低于5万大单线', 156),
  ('bot157', 'bot157.hivol@bots.taikongbi.local', '高波动猎手 06', 'high_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'highest_sigma', 5000, 10000, 5, 1, '选波动率最高的标的', 157),
  ('bot158', 'bot158.lovol@bots.taikongbi.local', '低波动稳健 06', 'low_vol', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'lowest_sigma', 8000, 15000, 4, 1, '选波动率最低的标的，偏30天看涨', 158),
  ('bot159', 'bot159.us@bots.taikongbi.local', '只做美股 06', 'us_only', ARRAY['US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在美股开市时交易', 159),
  ('bot160', 'bot160.hk@bots.taikongbi.local', '只做港股 06', 'hk_only', ARRAY['HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在港股开市时交易', 160),
  ('bot161', 'bot161.cn@bots.taikongbi.local', '只做A股 06', 'cn_only', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在A股开市时交易', 161),
  ('bot162', 'bot162.revert@bots.taikongbi.local', '均值回归 06', 'mean_revert', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'fade_1d', 8000, 12000, 6, 2, '涨则看跌，跌则看涨', 162),
  ('bot163', 'bot163.breakout@bots.taikongbi.local', '突破动量 06', 'breakout', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'big_move_follow', 8000, 15000, 5, 1, '只做当日涨跌幅较大的方向', 163),
  ('bot164', 'bot164.bluechip@bots.taikongbi.local', '蓝筹稳健 06', 'blue_chip', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'named', 10000, 20000, 4, 1, '只做指定蓝筹，偏30天看涨', 164),
  ('bot165', 'bot165.tech@bots.taikongbi.local', '科技成长 06', 'tech', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '科技股篮子', 165),
  ('bot166', 'bot166.finance@bots.taikongbi.local', '金融保险 06', 'finance', ARRAY['CN','HK']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'named', 8000, 15000, 4, 1, '银行保险交易所', 166),
  ('bot167', 'bot167.small@bots.taikongbi.local', '小额高频 06', 'small_frequent', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 2000, 5000, 8, 2, '小名义、最多开8笔', 167),
  ('bot168', 'bot168.large@bots.taikongbi.local', '大额稀疏 06', 'large_rare', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 25000, 30000, 3, 1, '单笔较大但仍低于5万枚大单门槛', 168),
  ('bot169', 'bot169.hedge@bots.taikongbi.local', '对冲双侧 06', 'hedged', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'both_sides', 5000, 8000, 6, 2, '同一标的尽量同时开看涨和看跌', 169),
  ('bot170', 'bot170.contra@bots.taikongbi.local', '逆向投资 06', 'contrarian', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'fade_1d', 8000, 15000, 5, 1, '逆当日方向，偏30天', 170),
  ('bot171', 'bot171.adr@bots.taikongbi.local', '中概互联网 06', 'china_internet', ARRAY['US','HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '中概与港股互联网', 171),
  ('bot172', 'bot172.consumer@bots.taikongbi.local', '消费白酒 06', 'consumer', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '茅台、五粮液、美的', 172),
  ('bot173', 'bot173.semi@bots.taikongbi.local', '半导体 06', 'semi', ARRAY['US','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '英伟达、超威、中芯', 173),
  ('bot174', 'bot174.ev@bots.taikongbi.local', '电动车 06', 'ev', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '特斯拉与中概、A/港股汽车', 174),
  ('bot175', 'bot175.cheapvol@bots.taikongbi.local', '低波动买入 06', 'buy_cheap_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'low_sigma_follow', 8000, 12000, 5, 1, '波动率偏低时才开仓', 175),
  ('bot176', 'bot176.richvol@bots.taikongbi.local', '高波动买入 06', 'buy_rich_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'high_sigma_follow', 5000, 10000, 5, 1, '波动率偏高时才开仓', 176),
  ('bot177', 'bot177.rotate15@bots.taikongbi.local', '十五天轮动 06', 'rotate_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'rotate', 6000, 10000, 8, 2, '轮流覆盖不同市场的15天仓', 177),
  ('bot178', 'bot178.patient30@bots.taikongbi.local', '耐心三十天 06', 'patient_30d', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'follow_1d', 10000, 18000, 3, 1, '最多3笔30天看涨，出手少', 178),
  ('bot179', 'bot179.diversify@bots.taikongbi.local', '分散组合 06', 'diversified', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'one_per_market', 5000, 8000, 6, 2, '尽量每个市场各下一笔', 179),
  ('bot180', 'bot180.equal@bots.taikongbi.local', '等权篮子 06', 'equal_weight', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'rotate_named', 8000, 10000, 6, 1, '在固定篮子里轮流做30天看涨', 180),
  ('bot181', 'bot181.trend@bots.taikongbi.local', '趋势跟随 07', 'trend', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 6, 2, '追1日涨跌方向：涨则看涨，跌则看跌', 181),
  ('bot182', 'bot182.dip@bots.taikongbi.local', '逢低买入 07', 'dip_buy', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'dip_call', 8000, 12000, 6, 2, '当日下跌时买看涨', 182),
  ('bot183', 'bot183.putonly@bots.taikongbi.local', '只做看跌 07', 'put_only', ARRAY['CN','HK','US']::text[], ARRAY['put']::text[], ARRAY[15,30]::int[], 'always_put', 5000, 12000, 5, 1, '只买看跌', 183),
  ('bot184', 'bot184.callonly@bots.taikongbi.local', '只做看涨 07', 'call_only', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'always_call', 5000, 12000, 5, 1, '只买看涨', 184),
  ('bot185', 'bot185.short15@bots.taikongbi.local', '十五天短线 07', 'short_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 5000, 10000, 8, 2, '只用15天期限', 185),
  ('bot186', 'bot186.long30@bots.taikongbi.local', '三十天重仓 07', 'heavy_30d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 20000, 30000, 4, 1, '只用30天，单笔更大但仍低于5万大单线', 186),
  ('bot187', 'bot187.hivol@bots.taikongbi.local', '高波动猎手 07', 'high_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'highest_sigma', 5000, 10000, 5, 1, '选波动率最高的标的', 187),
  ('bot188', 'bot188.lovol@bots.taikongbi.local', '低波动稳健 07', 'low_vol', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'lowest_sigma', 8000, 15000, 4, 1, '选波动率最低的标的，偏30天看涨', 188),
  ('bot189', 'bot189.us@bots.taikongbi.local', '只做美股 07', 'us_only', ARRAY['US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在美股开市时交易', 189),
  ('bot190', 'bot190.hk@bots.taikongbi.local', '只做港股 07', 'hk_only', ARRAY['HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在港股开市时交易', 190),
  ('bot191', 'bot191.cn@bots.taikongbi.local', '只做A股 07', 'cn_only', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在A股开市时交易', 191),
  ('bot192', 'bot192.revert@bots.taikongbi.local', '均值回归 07', 'mean_revert', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'fade_1d', 8000, 12000, 6, 2, '涨则看跌，跌则看涨', 192),
  ('bot193', 'bot193.breakout@bots.taikongbi.local', '突破动量 07', 'breakout', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'big_move_follow', 8000, 15000, 5, 1, '只做当日涨跌幅较大的方向', 193),
  ('bot194', 'bot194.bluechip@bots.taikongbi.local', '蓝筹稳健 07', 'blue_chip', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'named', 10000, 20000, 4, 1, '只做指定蓝筹，偏30天看涨', 194),
  ('bot195', 'bot195.tech@bots.taikongbi.local', '科技成长 07', 'tech', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '科技股篮子', 195),
  ('bot196', 'bot196.finance@bots.taikongbi.local', '金融保险 07', 'finance', ARRAY['CN','HK']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'named', 8000, 15000, 4, 1, '银行保险交易所', 196),
  ('bot197', 'bot197.small@bots.taikongbi.local', '小额高频 07', 'small_frequent', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 2000, 5000, 8, 2, '小名义、最多开8笔', 197),
  ('bot198', 'bot198.large@bots.taikongbi.local', '大额稀疏 07', 'large_rare', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 25000, 30000, 3, 1, '单笔较大但仍低于5万枚大单门槛', 198),
  ('bot199', 'bot199.hedge@bots.taikongbi.local', '对冲双侧 07', 'hedged', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'both_sides', 5000, 8000, 6, 2, '同一标的尽量同时开看涨和看跌', 199),
  ('bot200', 'bot200.contra@bots.taikongbi.local', '逆向投资 07', 'contrarian', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'fade_1d', 8000, 15000, 5, 1, '逆当日方向，偏30天', 200),
  ('bot201', 'bot201.adr@bots.taikongbi.local', '中概互联网 07', 'china_internet', ARRAY['US','HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '中概与港股互联网', 201),
  ('bot202', 'bot202.consumer@bots.taikongbi.local', '消费白酒 07', 'consumer', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '茅台、五粮液、美的', 202),
  ('bot203', 'bot203.semi@bots.taikongbi.local', '半导体 07', 'semi', ARRAY['US','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '英伟达、超威、中芯', 203),
  ('bot204', 'bot204.ev@bots.taikongbi.local', '电动车 07', 'ev', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '特斯拉与中概、A/港股汽车', 204),
  ('bot205', 'bot205.cheapvol@bots.taikongbi.local', '低波动买入 07', 'buy_cheap_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'low_sigma_follow', 8000, 12000, 5, 1, '波动率偏低时才开仓', 205),
  ('bot206', 'bot206.richvol@bots.taikongbi.local', '高波动买入 07', 'buy_rich_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'high_sigma_follow', 5000, 10000, 5, 1, '波动率偏高时才开仓', 206),
  ('bot207', 'bot207.rotate15@bots.taikongbi.local', '十五天轮动 07', 'rotate_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'rotate', 6000, 10000, 8, 2, '轮流覆盖不同市场的15天仓', 207),
  ('bot208', 'bot208.patient30@bots.taikongbi.local', '耐心三十天 07', 'patient_30d', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'follow_1d', 10000, 18000, 3, 1, '最多3笔30天看涨，出手少', 208),
  ('bot209', 'bot209.diversify@bots.taikongbi.local', '分散组合 07', 'diversified', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'one_per_market', 5000, 8000, 6, 2, '尽量每个市场各下一笔', 209),
  ('bot210', 'bot210.equal@bots.taikongbi.local', '等权篮子 07', 'equal_weight', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'rotate_named', 8000, 10000, 6, 1, '在固定篮子里轮流做30天看涨', 210),
  ('bot211', 'bot211.trend@bots.taikongbi.local', '趋势跟随 08', 'trend', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 6, 2, '追1日涨跌方向：涨则看涨，跌则看跌', 211),
  ('bot212', 'bot212.dip@bots.taikongbi.local', '逢低买入 08', 'dip_buy', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'dip_call', 8000, 12000, 6, 2, '当日下跌时买看涨', 212),
  ('bot213', 'bot213.putonly@bots.taikongbi.local', '只做看跌 08', 'put_only', ARRAY['CN','HK','US']::text[], ARRAY['put']::text[], ARRAY[15,30]::int[], 'always_put', 5000, 12000, 5, 1, '只买看跌', 213),
  ('bot214', 'bot214.callonly@bots.taikongbi.local', '只做看涨 08', 'call_only', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'always_call', 5000, 12000, 5, 1, '只买看涨', 214),
  ('bot215', 'bot215.short15@bots.taikongbi.local', '十五天短线 08', 'short_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 5000, 10000, 8, 2, '只用15天期限', 215),
  ('bot216', 'bot216.long30@bots.taikongbi.local', '三十天重仓 08', 'heavy_30d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 20000, 30000, 4, 1, '只用30天，单笔更大但仍低于5万大单线', 216),
  ('bot217', 'bot217.hivol@bots.taikongbi.local', '高波动猎手 08', 'high_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'highest_sigma', 5000, 10000, 5, 1, '选波动率最高的标的', 217),
  ('bot218', 'bot218.lovol@bots.taikongbi.local', '低波动稳健 08', 'low_vol', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'lowest_sigma', 8000, 15000, 4, 1, '选波动率最低的标的，偏30天看涨', 218),
  ('bot219', 'bot219.us@bots.taikongbi.local', '只做美股 08', 'us_only', ARRAY['US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在美股开市时交易', 219),
  ('bot220', 'bot220.hk@bots.taikongbi.local', '只做港股 08', 'hk_only', ARRAY['HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在港股开市时交易', 220),
  ('bot221', 'bot221.cn@bots.taikongbi.local', '只做A股 08', 'cn_only', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在A股开市时交易', 221),
  ('bot222', 'bot222.revert@bots.taikongbi.local', '均值回归 08', 'mean_revert', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'fade_1d', 8000, 12000, 6, 2, '涨则看跌，跌则看涨', 222),
  ('bot223', 'bot223.breakout@bots.taikongbi.local', '突破动量 08', 'breakout', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'big_move_follow', 8000, 15000, 5, 1, '只做当日涨跌幅较大的方向', 223),
  ('bot224', 'bot224.bluechip@bots.taikongbi.local', '蓝筹稳健 08', 'blue_chip', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'named', 10000, 20000, 4, 1, '只做指定蓝筹，偏30天看涨', 224),
  ('bot225', 'bot225.tech@bots.taikongbi.local', '科技成长 08', 'tech', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '科技股篮子', 225),
  ('bot226', 'bot226.finance@bots.taikongbi.local', '金融保险 08', 'finance', ARRAY['CN','HK']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'named', 8000, 15000, 4, 1, '银行保险交易所', 226),
  ('bot227', 'bot227.small@bots.taikongbi.local', '小额高频 08', 'small_frequent', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 2000, 5000, 8, 2, '小名义、最多开8笔', 227),
  ('bot228', 'bot228.large@bots.taikongbi.local', '大额稀疏 08', 'large_rare', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 25000, 30000, 3, 1, '单笔较大但仍低于5万枚大单门槛', 228),
  ('bot229', 'bot229.hedge@bots.taikongbi.local', '对冲双侧 08', 'hedged', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'both_sides', 5000, 8000, 6, 2, '同一标的尽量同时开看涨和看跌', 229),
  ('bot230', 'bot230.contra@bots.taikongbi.local', '逆向投资 08', 'contrarian', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'fade_1d', 8000, 15000, 5, 1, '逆当日方向，偏30天', 230),
  ('bot231', 'bot231.adr@bots.taikongbi.local', '中概互联网 08', 'china_internet', ARRAY['US','HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '中概与港股互联网', 231),
  ('bot232', 'bot232.consumer@bots.taikongbi.local', '消费白酒 08', 'consumer', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '茅台、五粮液、美的', 232),
  ('bot233', 'bot233.semi@bots.taikongbi.local', '半导体 08', 'semi', ARRAY['US','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '英伟达、超威、中芯', 233),
  ('bot234', 'bot234.ev@bots.taikongbi.local', '电动车 08', 'ev', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '特斯拉与中概、A/港股汽车', 234),
  ('bot235', 'bot235.cheapvol@bots.taikongbi.local', '低波动买入 08', 'buy_cheap_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'low_sigma_follow', 8000, 12000, 5, 1, '波动率偏低时才开仓', 235),
  ('bot236', 'bot236.richvol@bots.taikongbi.local', '高波动买入 08', 'buy_rich_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'high_sigma_follow', 5000, 10000, 5, 1, '波动率偏高时才开仓', 236),
  ('bot237', 'bot237.rotate15@bots.taikongbi.local', '十五天轮动 08', 'rotate_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'rotate', 6000, 10000, 8, 2, '轮流覆盖不同市场的15天仓', 237),
  ('bot238', 'bot238.patient30@bots.taikongbi.local', '耐心三十天 08', 'patient_30d', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'follow_1d', 10000, 18000, 3, 1, '最多3笔30天看涨，出手少', 238),
  ('bot239', 'bot239.diversify@bots.taikongbi.local', '分散组合 08', 'diversified', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'one_per_market', 5000, 8000, 6, 2, '尽量每个市场各下一笔', 239),
  ('bot240', 'bot240.equal@bots.taikongbi.local', '等权篮子 08', 'equal_weight', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'rotate_named', 8000, 10000, 6, 1, '在固定篮子里轮流做30天看涨', 240),
  ('bot241', 'bot241.trend@bots.taikongbi.local', '趋势跟随 09', 'trend', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 6, 2, '追1日涨跌方向：涨则看涨，跌则看跌', 241),
  ('bot242', 'bot242.dip@bots.taikongbi.local', '逢低买入 09', 'dip_buy', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'dip_call', 8000, 12000, 6, 2, '当日下跌时买看涨', 242),
  ('bot243', 'bot243.putonly@bots.taikongbi.local', '只做看跌 09', 'put_only', ARRAY['CN','HK','US']::text[], ARRAY['put']::text[], ARRAY[15,30]::int[], 'always_put', 5000, 12000, 5, 1, '只买看跌', 243),
  ('bot244', 'bot244.callonly@bots.taikongbi.local', '只做看涨 09', 'call_only', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'always_call', 5000, 12000, 5, 1, '只买看涨', 244),
  ('bot245', 'bot245.short15@bots.taikongbi.local', '十五天短线 09', 'short_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 5000, 10000, 8, 2, '只用15天期限', 245),
  ('bot246', 'bot246.long30@bots.taikongbi.local', '三十天重仓 09', 'heavy_30d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 20000, 30000, 4, 1, '只用30天，单笔更大但仍低于5万大单线', 246),
  ('bot247', 'bot247.hivol@bots.taikongbi.local', '高波动猎手 09', 'high_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'highest_sigma', 5000, 10000, 5, 1, '选波动率最高的标的', 247),
  ('bot248', 'bot248.lovol@bots.taikongbi.local', '低波动稳健 09', 'low_vol', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'lowest_sigma', 8000, 15000, 4, 1, '选波动率最低的标的，偏30天看涨', 248),
  ('bot249', 'bot249.us@bots.taikongbi.local', '只做美股 09', 'us_only', ARRAY['US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在美股开市时交易', 249),
  ('bot250', 'bot250.hk@bots.taikongbi.local', '只做港股 09', 'hk_only', ARRAY['HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在港股开市时交易', 250),
  ('bot251', 'bot251.cn@bots.taikongbi.local', '只做A股 09', 'cn_only', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在A股开市时交易', 251),
  ('bot252', 'bot252.revert@bots.taikongbi.local', '均值回归 09', 'mean_revert', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'fade_1d', 8000, 12000, 6, 2, '涨则看跌，跌则看涨', 252),
  ('bot253', 'bot253.breakout@bots.taikongbi.local', '突破动量 09', 'breakout', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'big_move_follow', 8000, 15000, 5, 1, '只做当日涨跌幅较大的方向', 253),
  ('bot254', 'bot254.bluechip@bots.taikongbi.local', '蓝筹稳健 09', 'blue_chip', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'named', 10000, 20000, 4, 1, '只做指定蓝筹，偏30天看涨', 254),
  ('bot255', 'bot255.tech@bots.taikongbi.local', '科技成长 09', 'tech', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '科技股篮子', 255),
  ('bot256', 'bot256.finance@bots.taikongbi.local', '金融保险 09', 'finance', ARRAY['CN','HK']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'named', 8000, 15000, 4, 1, '银行保险交易所', 256),
  ('bot257', 'bot257.small@bots.taikongbi.local', '小额高频 09', 'small_frequent', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 2000, 5000, 8, 2, '小名义、最多开8笔', 257),
  ('bot258', 'bot258.large@bots.taikongbi.local', '大额稀疏 09', 'large_rare', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 25000, 30000, 3, 1, '单笔较大但仍低于5万枚大单门槛', 258),
  ('bot259', 'bot259.hedge@bots.taikongbi.local', '对冲双侧 09', 'hedged', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'both_sides', 5000, 8000, 6, 2, '同一标的尽量同时开看涨和看跌', 259),
  ('bot260', 'bot260.contra@bots.taikongbi.local', '逆向投资 09', 'contrarian', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'fade_1d', 8000, 15000, 5, 1, '逆当日方向，偏30天', 260),
  ('bot261', 'bot261.adr@bots.taikongbi.local', '中概互联网 09', 'china_internet', ARRAY['US','HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '中概与港股互联网', 261),
  ('bot262', 'bot262.consumer@bots.taikongbi.local', '消费白酒 09', 'consumer', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '茅台、五粮液、美的', 262),
  ('bot263', 'bot263.semi@bots.taikongbi.local', '半导体 09', 'semi', ARRAY['US','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '英伟达、超威、中芯', 263),
  ('bot264', 'bot264.ev@bots.taikongbi.local', '电动车 09', 'ev', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '特斯拉与中概、A/港股汽车', 264),
  ('bot265', 'bot265.cheapvol@bots.taikongbi.local', '低波动买入 09', 'buy_cheap_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'low_sigma_follow', 8000, 12000, 5, 1, '波动率偏低时才开仓', 265),
  ('bot266', 'bot266.richvol@bots.taikongbi.local', '高波动买入 09', 'buy_rich_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'high_sigma_follow', 5000, 10000, 5, 1, '波动率偏高时才开仓', 266),
  ('bot267', 'bot267.rotate15@bots.taikongbi.local', '十五天轮动 09', 'rotate_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'rotate', 6000, 10000, 8, 2, '轮流覆盖不同市场的15天仓', 267),
  ('bot268', 'bot268.patient30@bots.taikongbi.local', '耐心三十天 09', 'patient_30d', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'follow_1d', 10000, 18000, 3, 1, '最多3笔30天看涨，出手少', 268),
  ('bot269', 'bot269.diversify@bots.taikongbi.local', '分散组合 09', 'diversified', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'one_per_market', 5000, 8000, 6, 2, '尽量每个市场各下一笔', 269),
  ('bot270', 'bot270.equal@bots.taikongbi.local', '等权篮子 09', 'equal_weight', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'rotate_named', 8000, 10000, 6, 1, '在固定篮子里轮流做30天看涨', 270),
  ('bot271', 'bot271.trend@bots.taikongbi.local', '趋势跟随 10', 'trend', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 6, 2, '追1日涨跌方向：涨则看涨，跌则看跌', 271),
  ('bot272', 'bot272.dip@bots.taikongbi.local', '逢低买入 10', 'dip_buy', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'dip_call', 8000, 12000, 6, 2, '当日下跌时买看涨', 272),
  ('bot273', 'bot273.putonly@bots.taikongbi.local', '只做看跌 10', 'put_only', ARRAY['CN','HK','US']::text[], ARRAY['put']::text[], ARRAY[15,30]::int[], 'always_put', 5000, 12000, 5, 1, '只买看跌', 273),
  ('bot274', 'bot274.callonly@bots.taikongbi.local', '只做看涨 10', 'call_only', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[15,30]::int[], 'always_call', 5000, 12000, 5, 1, '只买看涨', 274),
  ('bot275', 'bot275.short15@bots.taikongbi.local', '十五天短线 10', 'short_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 5000, 10000, 8, 2, '只用15天期限', 275),
  ('bot276', 'bot276.long30@bots.taikongbi.local', '三十天重仓 10', 'heavy_30d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 20000, 30000, 4, 1, '只用30天，单笔更大但仍低于5万大单线', 276),
  ('bot277', 'bot277.hivol@bots.taikongbi.local', '高波动猎手 10', 'high_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'highest_sigma', 5000, 10000, 5, 1, '选波动率最高的标的', 277),
  ('bot278', 'bot278.lovol@bots.taikongbi.local', '低波动稳健 10', 'low_vol', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'lowest_sigma', 8000, 15000, 4, 1, '选波动率最低的标的，偏30天看涨', 278),
  ('bot279', 'bot279.us@bots.taikongbi.local', '只做美股 10', 'us_only', ARRAY['US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在美股开市时交易', 279),
  ('bot280', 'bot280.hk@bots.taikongbi.local', '只做港股 10', 'hk_only', ARRAY['HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在港股开市时交易', 280),
  ('bot281', 'bot281.cn@bots.taikongbi.local', '只做A股 10', 'cn_only', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'follow_1d', 8000, 15000, 5, 1, '只在A股开市时交易', 281),
  ('bot282', 'bot282.revert@bots.taikongbi.local', '均值回归 10', 'mean_revert', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'fade_1d', 8000, 12000, 6, 2, '涨则看跌，跌则看涨', 282),
  ('bot283', 'bot283.breakout@bots.taikongbi.local', '突破动量 10', 'breakout', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'big_move_follow', 8000, 15000, 5, 1, '只做当日涨跌幅较大的方向', 283),
  ('bot284', 'bot284.bluechip@bots.taikongbi.local', '蓝筹稳健 10', 'blue_chip', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'named', 10000, 20000, 4, 1, '只做指定蓝筹，偏30天看涨', 284),
  ('bot285', 'bot285.tech@bots.taikongbi.local', '科技成长 10', 'tech', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '科技股篮子', 285),
  ('bot286', 'bot286.finance@bots.taikongbi.local', '金融保险 10', 'finance', ARRAY['CN','HK']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'named', 8000, 15000, 4, 1, '银行保险交易所', 286),
  ('bot287', 'bot287.small@bots.taikongbi.local', '小额高频 10', 'small_frequent', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'follow_1d', 2000, 5000, 8, 2, '小名义、最多开8笔', 287),
  ('bot288', 'bot288.large@bots.taikongbi.local', '大额稀疏 10', 'large_rare', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'follow_1d', 25000, 30000, 3, 1, '单笔较大但仍低于5万枚大单门槛', 288),
  ('bot289', 'bot289.hedge@bots.taikongbi.local', '对冲双侧 10', 'hedged', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'both_sides', 5000, 8000, 6, 2, '同一标的尽量同时开看涨和看跌', 289),
  ('bot290', 'bot290.contra@bots.taikongbi.local', '逆向投资 10', 'contrarian', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'fade_1d', 8000, 15000, 5, 1, '逆当日方向，偏30天', 290),
  ('bot291', 'bot291.adr@bots.taikongbi.local', '中概互联网 10', 'china_internet', ARRAY['US','HK']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '中概与港股互联网', 291),
  ('bot292', 'bot292.consumer@bots.taikongbi.local', '消费白酒 10', 'consumer', ARRAY['CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '茅台、五粮液、美的', 292),
  ('bot293', 'bot293.semi@bots.taikongbi.local', '半导体 10', 'semi', ARRAY['US','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 4, 1, '英伟达、超威、中芯', 293),
  ('bot294', 'bot294.ev@bots.taikongbi.local', '电动车 10', 'ev', ARRAY['US','HK','CN']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'named', 8000, 15000, 6, 2, '特斯拉与中概、A/港股汽车', 294),
  ('bot295', 'bot295.cheapvol@bots.taikongbi.local', '低波动买入 10', 'buy_cheap_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[30]::int[], 'low_sigma_follow', 8000, 12000, 5, 1, '波动率偏低时才开仓', 295),
  ('bot296', 'bot296.richvol@bots.taikongbi.local', '高波动买入 10', 'buy_rich_vol', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'high_sigma_follow', 5000, 10000, 5, 1, '波动率偏高时才开仓', 296),
  ('bot297', 'bot297.rotate15@bots.taikongbi.local', '十五天轮动 10', 'rotate_15d', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15]::int[], 'rotate', 6000, 10000, 8, 2, '轮流覆盖不同市场的15天仓', 297),
  ('bot298', 'bot298.patient30@bots.taikongbi.local', '耐心三十天 10', 'patient_30d', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'follow_1d', 10000, 18000, 3, 1, '最多3笔30天看涨，出手少', 298),
  ('bot299', 'bot299.diversify@bots.taikongbi.local', '分散组合 10', 'diversified', ARRAY['CN','HK','US']::text[], ARRAY['call','put']::text[], ARRAY[15,30]::int[], 'one_per_market', 5000, 8000, 6, 2, '尽量每个市场各下一笔', 299),
  ('bot300', 'bot300.equal@bots.taikongbi.local', '等权篮子 10', 'equal_weight', ARRAY['CN','HK','US']::text[], ARRAY['call']::text[], ARRAY[30]::int[], 'rotate_named', 8000, 10000, 6, 1, '在固定篮子里轮流做30天看涨', 300)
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

-- Batching knobs. Do not overwrite if an operator already set them.
INSERT INTO app.settings (key, value) VALUES
  ('bot_batch_size', '30'),
  ('bot_trade_probability', '1'),
  ('bot_max_place_per_tick', '40'),
  ('bot_rotate', 'true')
ON CONFLICT (key) DO NOTHING;

-- Recreate bot_runtime with offset/limit paging. Drop old signatures first.
DROP FUNCTION IF EXISTS public.bot_runtime(timestamptz);
DROP FUNCTION IF EXISTS app.bot_runtime(timestamptz);

CREATE OR REPLACE FUNCTION app.bot_runtime(
  p_at timestamptz DEFAULT now(),
  p_offset integer DEFAULT 0,
  p_limit integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  v_open text[];
  v_bots jsonb;
  v_total integer;
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_limit integer := p_limit;
BEGIN
  PERFORM app.ensure_bots();
  v_open := app.open_markets(p_at);
  SELECT count(*)::integer INTO v_total FROM app.bot_roster;
  IF v_limit IS NOT NULL AND v_limit <= 0 THEN
    v_bots := '[]'::jsonb;
  ELSE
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
        ORDER BY r.sort_order
        OFFSET v_offset
        LIMIT CASE WHEN v_limit IS NULL THEN NULL ELSE GREATEST(v_limit, 0) END
      ) x;
  END IF;
  RETURN jsonb_build_object(
    'ok', true,
    'enabled', app.bots_are_enabled(),
    'as_of', p_at,
    'open_markets', to_jsonb(v_open),
    'limits', coalesce(app.setting('bot_limits'), '{}')::jsonb,
    'batch_size', COALESCE(NULLIF(app.setting('bot_batch_size', '30'), '')::integer, 30),
    'trade_probability', COALESCE(NULLIF(app.setting('bot_trade_probability', '1'), '')::double precision, 1),
    'max_place_per_tick', COALESCE(NULLIF(app.setting('bot_max_place_per_tick', '40'), '')::integer, 40),
    'rotate', lower(coalesce(app.setting('bot_rotate', 'true'), 'true')) IN ('true', 't', '1', 'yes', 'on'),
    'total', v_total,
    'offset', v_offset,
    'limit', v_limit,
    'bots', v_bots
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.bot_runtime(
  p_at timestamptz DEFAULT now(),
  p_offset integer DEFAULT 0,
  p_limit integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = app, public
AS $$ SELECT app.bot_runtime(p_at, p_offset, p_limit); $$;

REVOKE ALL ON FUNCTION app.bot_runtime(timestamptz, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bot_runtime(timestamptz, integer, integer) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION app.bot_runtime(timestamptz, integer, integer) TO service_role;
    GRANT EXECUTE ON FUNCTION public.bot_runtime(timestamptz, integer, integer) TO service_role;
  END IF;
END
$$;

-- Combined ranking already in place; add within-group rank for the 真人/机器人 tabs.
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
  ) r;
$$;
