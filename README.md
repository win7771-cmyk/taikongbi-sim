# 太空币模拟盘

手机优先的中文网页，模拟太空币期权。给刘东杰在手机上先用。

**虚拟币，不涉及真钱。没有区块链。** 可以不登录试用（账只在本机）；也可以登录邮箱，把账户记到统一账本。

站点：**https://win7771-cmyk.github.io/taikongbi-sim/**

## 发布方式

GitHub Pages 从 **`gh-pages` 分支根目录**发布（Settings → Pages → Source：Deploy from a branch → `gh-pages` / `(root)`）。

- `gh-pages` 分支只放 `site/` 里的静态文件（`index.html`、`css/`、`js/`、`data/market.json`、`.nojekyll`），由 workflow 自动生成，不要手动改。
- 改 `site/` 并推到 `main` 后，**Deploy GitHub Pages**（`.github/workflows/pages.yml`）用 `peaceiris/actions-gh-pages` 把 `site/` 推到 `gh-pages`。
- 手机浏览器打开后，可以「添加到主屏幕」。

定时刷新会把 `site/data/market.json` 提交回 `main`。Actions 自带的 `GITHUB_TOKEN` 推送不会再触发其它 workflow，所以 **Refresh market data** 在提交之后会自己把 `site/` 再推一次到 `gh-pages`。

如果 `main` 开了分支保护、不让 GitHub Actions 直接推送，需要允许 `github-actions[bot]` 写入 `main`，否则行情文件不会更新。没有分支保护就不用改。

## 怎么用

- **首页**（打开就是）：顶部轮播（玩法一句话、公告）、搜索框（搜全部 45 只）、三个大入口 **A股 / 港股 / 美股**（带当前开收市状态）、钱包余额和持仓浮动盈亏、今日热门涨幅榜 / 跌幅榜（点一下直接下单）。公式只留一行，细节在「玩法」。
- **市场页**（点 A股 / 港股 / 美股）：北京时间交易时间和实时状态（A股 9:30–11:30、13:00–15:00；港股 9:30–12:00、13:00–16:00；美股 21:30–次日04:00 夏令时 / 22:30–次日05:00 冬令时，自动切换；周末休市，官方节假日显示休市和下一次开盘时间），该市场涨跌榜，然后是股票列表。每只股票直接列出 15天/30天 看涨/看跌 的权利金比例。
- **下单**：在股票卡片上点一格（如「30天看跌」）→ 输入名义本金或点 1万 / 5万 / 10万 → 看费用明细：名义本金、权利金（比例）、手续费 0.2%、合计支付、最大亏损（= 合计支付），以及一句回本说明（到期涨/跌超过 合计支付 ÷ 名义本金 才开始赚）→ 点「支付 … 买入」。
- 钱包起始 **1,000,000** 枚虚拟太空币。「钱包」里可以重置。
- 「持仓」列出未到期合约。`market.json` 里出现到期日或更晚的收盘价时，打开页面会自动现金结算。不想等：每笔持仓有 **模拟快进**，可以假设涨跌 0 / ±5% / ±10% 立刻结算。
- 「总览」有初始发行、累计增发、累计销毁、流通量、系统库存、储备、净值和流水。「玩法」是完整的规则说明。
- 不登录时，余额、持仓、流水都在这台手机浏览器的 **localStorage**，试用账不上传、不入总账。登录后记在服务器的统一账本。

顶部红条：**模拟游戏，虚拟币，不涉及真钱**。

## 模型

页面按下面这些算，不另加假设。

- 太空币是统一计价货币。初始发行 1,000,000,000 枚（10 亿），全部先记在系统库存，储备 10,000,000 USDT（1,000 万）。净值 = 储备 / 流通量，起始 0.01 USDT/枚。开户从库存拨入 100 万枚，不再另外增发。手续费销毁；客户赚了系统增发赔付，亏了销毁。机器人和真人都计入流通量。
- 标的是一份每天自动更新的大名单（见下面「股票名单」），A股约三千只、港股和美股各约三百只，外加几只指数基金。下面这 45 只和指数基金是**必选**，只要当天在交易就一直在名单里：
  - A股（15）：贵州茅台 600519.SS、宁德时代 300750.SZ、招商银行 600036.SS、比亚迪 002594.SZ、中国平安 601318.SS、五粮液 000858.SZ、紫金矿业 601899.SS、长江电力 600900.SS、美的集团 000333.SZ、工商银行 601398.SS、恒瑞医药 600276.SS、海康威视 002415.SZ、东方财富 300059.SZ、中芯国际 688981.SS、隆基绿能 601012.SS
  - 港股（15）：腾讯控股 0700.HK、阿里巴巴 9988.HK、美团 3690.HK、小米集团 1810.HK、比亚迪股份 1211.HK、京东集团 9618.HK、友邦保险 1299.HK、汇丰控股 0005.HK、中国移动 0941.HK、中国平安 2318.HK、网易 9999.HK、快手 1024.HK、香港交易所 0388.HK、百度集团 9888.HK、理想汽车 2015.HK
  - 美股（15）：苹果 AAPL、英伟达 NVDA、特斯拉 TSLA、微软 MSFT、亚马逊 AMZN、Meta META、谷歌 GOOGL、超威半导体 AMD；中概股（在美股里）：阿里巴巴 BABA、拼多多 PDD、京东 JD、百度 BIDU、蔚来 NIO、理想汽车 LI、小鹏汽车 XPEV
- **股价 1:1 记为太空币，不换汇**：茅台 1000 元 = 1000 太空币，腾讯 700 港元 = 700 太空币，英伟达 500 美元 = 500 太空币。名义、权利金、盈亏、钱包都用太空币，页面上不出现 ¥ / HK$ / $。
- 行情页顶部有搜索框和「全部 / A股 / 港股 / 美股」标签：输入名称里的任意一个字、代码里的几位（不用 .SS/.HK）、或英文名都能搜到，例如「台」→ 贵州茅台、「70」→ 0700.HK、「dd」→ PDD、「拼多多」→ PDD。下单页的选股也有同样的搜索。
- 旧版本里买的 ETF 仓位：标的已下架，打开页面时自动退回托管的权利金（手续费下单时已销毁，不退）。
- 持仓上的「模拟快进」可以假设到期股价涨跌 0 / ±5% / ±10%，立刻结算，看增发或销毁。
- 只有两个期限：15 天和 30 天。平值欧式看涨或看跌。到期日 = 下单当天 + 15 或 30 个日历日。按到期收盘价现金结算。
- 权利金占名义本金的比例 = `0.4 × σ × √(T/365) × 1.08`（8% 保证金）。σ 是每只股票近 60 个交易日的已实现波动率（日对数收益样本标准差 × √252），限制在 15%–150%，由服务器每天收盘后算好；网页和下单接口用同一个数。
- 例子：σ ≈ 24%、15 天 → 权利金 ≈ **2.10%**。名义 10,000 枚时，权利金 **210.18** 枚，手续费 **20.00** 枚，合计 230.18 枚。
- 手续费 = 名义本金的 0.2%，下单时销毁，不退。
- 系统是唯一对手方，不对冲。权利金先从钱包划到托管。结算时：
  - 赔付 = 名义 × 涨跌幅。看涨是 `max(结算价 / 行权价 − 1, 0)`，看跌是 `max(1 − 结算价 / 行权价, 0)`。
  - 客户净盈利（赔付 − 权利金）→ 增发同样数量的新币给客户。
  - 客户净亏损 → 销毁同样数量（权利金没拿回来的部分）。
  - 手续费始终另外销毁。当前总量 = 初始发行 + 累计增发 − 累计销毁。
- 持仓上的估值用 Black-Scholes、利率按 0，不含那 8% 保证金，只供参考。结算不看估值。

刚开仓时估值通常低于已付权利金，差额主要就是这 8%。

## 行情数据

```bash
pip install -r requirements.txt
python3 scripts/refresh_market.py
```

脚本用 yfinance 写下 `site/data/market.json`：最新收盘、约 160 个交易日的收盘（够算 90 日已实现波动，也够按日期结算），以及 σ。

- 美股和中概股：`option_chain` 里选离 30 天最近、且在 7–80 天内的到期日，取最接近现价的行权价。买卖价都有时用中间价，否则用最新价，按 Black-Scholes、利率 0 反推隐含波动率，看涨和看跌再取平均。yfinance 自带的 `impliedVolatility` 在买卖价为 0 时经常是接近 0 的占位，不拿来当 σ；只有反推失败、且这个字段落在 8%–300% 时才用它。
- A 股和港股个股：不用期权链，直接用 90 个交易日已实现波动率（日对数收益的样本标准差 × √252），`sigma_source` 为 `rv`，页面写「90日已实现波动率」。
- 美股期权链失败时同样退回已实现波动率，并写明是退回的。

GitHub Actions：`.github/workflows/refresh-market.yml`

- 工作日（UTC）每 4 小时：`0 */4 * * 1-5`
- 也可以在 Actions 里对 **Refresh market data** 点 **Run workflow**

某只标的这次没拉到、但文件里还有上一份，就沿用上一份并标成过期。全部失败则不覆盖文件。

## 本地预览

```bash
python3 -m http.server 8765 --directory site
```

浏览器打开 http://127.0.0.1:8765/ 。用手机宽度看。


定价自检（不联网）：

```bash
python3 -m unittest discover -s tests -v
node tests/test_pricing.cjs
node tests/test_live.cjs
```

统一账本（登录、下单、结算、管理页）的本地测试：

```bash
npm ci --prefix server
node --test tests/test_ledger.cjs tests/test_api.cjs
```

本地同时打开网页和账本接口（试用仍是本机；登录走接口）：

```bash
# 终端 1
AUTH_TEST_MODE=1 JWT_SECRET=dev-secret SERVICE_SECRET=dev-secret node server/src/index.js

# 终端 2
python3 -m http.server 8765 --directory site
```

浏览器打开 http://127.0.0.1:8765/?api=http://127.0.0.1:8787 ，点右上角「登录」。`AUTH_TEST_MODE=1` 时，验证码会直接显示在登录框里，不会真的发邮件。到期结算：`node server/bin/settle.js`。

## 统一账本（第二步）

交易规则不变。登录后，计价和下单在服务器完成：服务器自己向腾讯行情取价，波动率仍用 `market.json`，并用同一套公式算权利金和手续费。开户从系统库存拨入 1,000,000 枚。不登录的试用模式保留，不写入总账。旧的本机仓位不迁移。

有两条可以互换的部署路径，账本写入都走同一套普通 Postgres 函数（`app.place_order`、`app.settle_position` 等）：

- **免费 Supabase 路径**（测试用，不需要一台一直开着的 Node 主机）：邮箱 OTP 用 Supabase Auth，下单和管理总览用 Edge Functions，到期结算用 `pg_cron` 加上 GitHub Actions 保活。在 `site/js/config.js` 填 `supabaseUrl` 和 `supabaseAnonKey`。部署步骤和需要从控制台取出的密钥见 `docs/free-supabase.md`。脚本是 `scripts/deploy_supabase.sh`。
- **可移植 Node 路径**（本地，或以后迁到台湾服务器）：`server/`。把 `apiBase` 写成接口地址，或打开页面时加 `?api=http://…`。`apiBase` 优先于 Supabase 路径。

免费云项目 `taikongbi-sim`（ref `husewqguvmiojyhxhtti`）已经建好，但密钥还没有接入，暂时不要部署。

「总览」里有比赛排行榜，真人和机器人排在同一张总榜上，可用「全部 / 真人 / 机器人」筛选；登录后会在榜顶看到自己的总榜名次。300 个比赛机器人由 Supabase 内的 `app.ensure_bots()` 开户，并通过 `pg_cron` 任务 `taikongbi-bots`（每 30 分钟，每轮约 30 个轮换）在各市场交易时段下单，排行榜标「🤖 机器人」。关掉：`SELECT app.set_bots_enabled(false);`。`scripts/bots/` 仍可本地 dry-run 查看计划。

统一账本本地测试：

```bash
npm ci --prefix server
node --test tests/test_ledger.cjs tests/test_api.cjs tests/test_sql_fn.cjs tests/test_formula_shared.cjs tests/test_bots.cjs tests/test_edge_logic.cjs
```

## 排行榜

- 权益 = 可用余额 + 未平仓仓位的**当前价值**（与持仓页 / 提前平仓相同的期权公式，利率 0，不含 8% 加价）。价格和波动率用服务器行情（`app.mark_quotes`，约每 5 分钟刷新；取不到时退回名单收盘价）。
- 盈亏 = 权益 − 开户 1,000,000。里面既有已经兑现的（手续费、到期或提前平仓的盈亏），也有还没平仓的浮动盈亏。没交易过的账户盈亏为 0。
- 持仓列是未平仓笔数。榜上会标明「按实时市值，X 分钟前更新」。

## 提前平仓（立即平仓）

- 持仓卡片上的「立即平仓」按**当前价值**卖回给系统：期权公式（利率 0）算出的价值，**不含** 8% 加价；价格和波动率由服务器取（Edge Function `close_position` 现取腾讯行情，σ 取 `app.universe`），从不用客户端传来的数。
- 手续费 = 名义本金 0.2%，销毁（最多扣到价值为止，不会倒贴）。客户拿回 = 价值 − 手续费。
- 相对托管的权利金：价值高出的部分增发（`settlement_profit`），不足的部分销毁（`settlement_loss`），`supply_identity_ok()` 保持成立。
- 登录账户只在这只股票开盘时可平仓，行情时间不超过 20 分钟（港股免费行情约晚 15 分钟）；休市时按钮显示「休市中，开盘后可平仓」。试用版休市时按最近收盘价算，不入总账。
- `app.close_position(user_id, position_id, close)` 只有 service role 能调用，只能平自己的仓（Edge Function 用登录 JWT 里的用户），重复调用返回同一结果、不再记账；账本只追加。

## 发布

静态文件在 `site/`。推到 `main` 后，`.github/workflows/pages.yml` 把这个目录推到 `gh-pages` 分支根目录，GitHub Pages 从那里发布。站点根就是 `site/` 的内容，所以页面里用相对路径 `data/market.json`，对应：

https://win7771-cmyk.github.io/taikongbi-sim/data/market.json

## 行情刷新与交易时间

- 全市场：`.github/workflows/refresh-market.yml`，每 4 小时（UTC 0/4/8/12/16/20 点，周一到周五）刷新并提交到 main，再发布到 gh-pages。
- 美股盘中：`.github/workflows/refresh-us-intraday.yml`，每 15 分钟一次（`python scripts/refresh_market.py --markets US`），只发布到 gh-pages，不提交 main。守卫步骤只在美股交易时段运行。
- 盘中当天还没走完的日线不进 `history`（结算、历史波动率只用完整收盘价），最新 1 分钟价作为 `price`（`price_kind: "live"`，`price_time` 为 UTC）。
- 交易时间配置在一处：`site/js/pricing.js` 的 `MARKET_CONFIG` / `US_24H`，和 `scripts/market_math.py` 的 `US_24H`（两边保持一致）。
- 美股 23/5：从美东 2026-12-06（周日）21:00 起（`US_24H.effective = 2026-12-07T02:00:00Z`），周日 21:00 至周五 20:00（美东），每天 20:00–21:00 暂停。北京时间冬令时：周一 10:00 至周六 09:00，每天 09:00–10:00 暂停。状态：盘前/盘中/盘后/夜盘/暂停/休市。关掉或改日期只改 `US_24H` 一行。
- 节假日：`site/data/holidays.json`（上交所、港交所、纽交所 2026–2027 年官方安排；A股 2027 年官方日历尚未发布）。状态显示「休市」和节日名称，以及下一次开盘的北京时间。美股盘中刷新的跳过逻辑和接力也遵守休市日。
- 快照过期检查：`.github/workflows/check-stale-quotes.yml` 在开市时段若线上 `market.json` 过旧会失败（GitHub 默认会给仓库所有者发失败邮件）。


## 股票名单（第三步：大名单 + 搜索）

名单存在 Supabase 表 `app.universe`，每个交易日由 `pg_cron` 自动刷新，不依赖 GitHub Actions：

| 任务 | UTC | 北京时间 | 做什么 |
|---|---|---|---|
| `taikongbi-universe-asia` | `40 8 * * 1-5` | 周一到周五 16:40 | A股、港股 |
| `taikongbi-universe-us` | `30 22 * * 1-5` | 周二到周六 06:30 | 美股 |

每次刷新：取当天全市场成交额排行 → 存下当天收盘价和成交额（`app.universe_daily`，保留约 130 天）→ 给新进来的股票补一次历史日线 → 重算近 20 日平均成交额和 60 日波动率 → 重选名单。

- **A股**：近 20 个交易日平均每天成交额 ≥ 1 亿元；不含 ST / *ST / 退市整理、上市不满 183 天、当天停牌（没有成交）的股票；沪深主板、创业板、科创板（不含北交所）。不设上限。
- **港股**：主板，近 20 日平均成交额 ≥ 1 亿港元，取最活跃的前 300 只；不含人民币柜台、上市不满 183 天的股票。
- **美股**：近 20 日平均成交额 ≥ 1 亿美元、股价 ≥ 2 美元，取最活跃的前 300 只；ETF 只留 SPY、QQQ、IWM、DIA。
- **指数基金（必选）**：510300 沪深300ETF、510050 上证50ETF、510500 中证500ETF、159915 创业板ETF、588000 科创50ETF；2800 盈富基金、2828 恒生中国企业、3033 南方恒生科技；SPY、QQQ、IWM、DIA。
- 门槛在 `app.universe_rules` 一张表里，改一行就行；必选名单在 `app.universe_pinned`。
- 一次刷新如果拿到的名单比原来少了 40% 以上，就当作数据源出问题，保留旧名单并记在 `app.universe_runs`。
- 掉出名单的股票：不能新开仓（`app.place_order` 会拒绝），已有持仓照常到期结算（`settle_expired` 仍能查到它）。
- 数据源：腾讯 A股成交额排行（proxy.finance.qq.com）、腾讯港股排行（stock.gtimg.cn）、腾讯行情（qt.gtimg.cn）、腾讯日线（web.ifzq.gtimg.cn）；美股新股票发现用东方财富列表（push2delay.eastmoney.com），它拒绝时只刷新已有的美股池。

服务器端：

- `app.place_order` 先查 `app.universe`：不在名单或已掉出 → 拒绝；σ、名称、市场一律用名单里的，不信客户端或机器人传来的值。价格仍由 Edge Function 向腾讯取。
- Edge Functions `place_order`、`settle_expired` 用 `public.universe_get` 读一行。
- 网页用匿名 key 调 `public.universe_list()`（约 3,600 行，压缩后约 100 KB，本机缓存 10 分钟）合并进 `market.json`；`market.json` 只留作 45 只的历史和离线备用。
- 试用（不登录）的仓位如果标的没有 `market.json` 历史，到期后用 `public.universe_closes()` 取收盘价结算。
- 手机上只给屏幕上看得到的股票、持仓和各市场最活跃的 40 只拉实时价，每批 60 个代码。

手动刷新（Supabase SQL）：`SELECT app.universe_refresh(ARRAY['CN','HK','US']);` 查看：`SELECT market, count(*) FROM app.universe WHERE active GROUP BY 1;`
