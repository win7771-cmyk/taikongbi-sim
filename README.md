# 太空币模拟盘

手机优先的中文网页，模拟太空币期权。给刘东杰在手机上先用。

**虚拟币，不涉及真钱。没有区块链，也不用登录。**

站点：**https://win7771-cmyk.github.io/taikongbi-sim/**

## 发布方式

GitHub Pages 从 **`gh-pages` 分支根目录**发布（Settings → Pages → Source：Deploy from a branch → `gh-pages` / `(root)`）。

- `gh-pages` 分支只放 `site/` 里的静态文件（`index.html`、`css/`、`js/`、`data/market.json`、`.nojekyll`），由 workflow 自动生成，不要手动改。
- 改 `site/` 并推到 `main` 后，**Deploy GitHub Pages**（`.github/workflows/pages.yml`）用 `peaceiris/actions-gh-pages` 把 `site/` 推到 `gh-pages`。
- 手机浏览器打开后，可以「添加到主屏幕」。

定时刷新会把 `site/data/market.json` 提交回 `main`。Actions 自带的 `GITHUB_TOKEN` 推送不会再触发其它 workflow，所以 **Refresh market data** 在提交之后会自己把 `site/` 再推一次到 `gh-pages`。

如果 `main` 开了分支保护、不让 GitHub Actions 直接推送，需要允许 `github-actions[bot]` 写入 `main`，否则行情文件不会更新。没有分支保护就不用改。

## 怎么用

- 钱包起始 **1,000,000** 枚虚拟太空币。「钱包」里可以重置。
- 「行情」列出价格、实际使用的 σ（隐含波动率或 90 日已实现波动率），以及 15 天 / 30 天看涨、看跌报价。报价同时给百分比和每 1 万枚名义对应的太空币。
- 「下单」选标的、看涨或看跌、期限、名义本金（太空币），看到权利金、手续费、合计后再确认。
- 「持仓」列出未到期合约和到期日。`market.json` 里出现到期日或更晚的收盘价时，打开页面会自动现金结算。休市就用到期日之后的第一笔收盘。
- 不想等 15 天：每笔持仓上有 **模拟快进 / 立即按当前价结算**。这是测试按钮，按最新收盘价立刻结算，页面上写明了。
- 「总览」有流通量、累计增发、累计销毁、净值，以及增发/销毁流水。
- 余额、持仓、流水都在这台手机浏览器的 **localStorage**，单人模拟，不上传。清站点数据或换手机会丢。页面顶部和钱包、总览里都写了这句话。

顶部红条：**模拟游戏，虚拟币，不涉及真钱**。

## 模型

页面按下面这些算，不另加假设。

- 太空币是统一计价货币。初始发行 100,000,000 枚，储备 1,000,000 USDT。净值 = 储备 / 流通量，起始 0.01 USDT/枚。你的钱包占其中 100 万枚，其余记在系统库存。
- 标的：A 股用 510050.SS、510300.SS（50ETF、300ETF），港股 0700.HK、9988.HK，美股 AAPL、NVDA、TSLA。
- 只有两个期限：15 天和 30 天。平值欧式看涨或看跌。到期日 = 下单当天 + 15 或 30 个日历日。按到期收盘价现金结算。
- 权利金占名义本金的比例 = `0.4 × σ × √(T/365) × 1.08`（8% 保证金）。σ 用年化波动率：有平值隐含波动率就用它，否则用 90 个交易日已实现波动率，并在行情上标明来源。
- 例子：σ ≈ 24%、15 天 → 权利金 ≈ **2.10%**。名义 10,000 枚时，权利金 **210.18** 枚，手续费 **20.00** 枚，合计 230.18 枚。
- 手续费 = 名义本金的 0.2%，下单时销毁，不退。
- 系统是唯一对手方，不对冲。权利金先从钱包划到托管。结算时：
  - 赔付 = 名义 × 涨跌幅。看涨是 `max(结算价 / 行权价 − 1, 0)`，看跌是 `max(1 − 结算价 / 行权价, 0)`。
  - 客户净盈利（赔付 − 权利金）→ 增发同样数量的新币给客户。
  - 客户净亏损 → 销毁同样数量。
  - 所以期权本身的净增发或净销毁等于客户净盈亏。手续费始终另外销毁。
- 持仓上的估值用 Black-Scholes、利率按 0，不含那 8% 保证金，只供参考。结算不看估值。

刚开仓时估值通常低于已付权利金，差额主要就是这 8%。

## 行情数据

```bash
pip install -r requirements.txt
python3 scripts/refresh_market.py
```

脚本用 yfinance 写下 `site/data/market.json`：最新收盘、约 160 个交易日的收盘（够算 90 日已实现波动，也够按日期结算），以及 σ。

- 美股（AAPL、NVDA、TSLA）：`option_chain` 里选离 30 天最近、且在 7–80 天内的到期日，取最接近现价的行权价。买卖价都有时用中间价，否则用最新价，按 Black-Scholes、利率 0 反推隐含波动率，看涨和看跌再取平均。yfinance 自带的 `impliedVolatility` 在买卖价为 0 时经常是接近 0 的占位，不拿来当 σ；只有反推失败、且这个字段落在 8%–300% 时才用它。
- A 股 ETF 和港股：不用期权链，直接用 90 个交易日已实现波动率（日对数收益的样本标准差 × √252），`sigma_source` 为 `rv`，页面写「90日已实现波动率」。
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
```

## 发布

静态文件在 `site/`。推到 `main` 后，`.github/workflows/pages.yml` 把这个目录推到 `gh-pages` 分支根目录，GitHub Pages 从那里发布。站点根就是 `site/` 的内容，所以页面里用相对路径 `data/market.json`，对应：

https://win7771-cmyk.github.io/taikongbi-sim/data/market.json
