# 免费 Supabase 项目（测试用）

免费项目已经建好，但**还不能部署**：数据库密码是自动生成的、没有保存下来；API 密钥也还没有从控制台拷出。不要把任何密钥或密码发到聊天里。

已公开、可以写在文档里的项目信息：

- 组织：`taikongbi`（Free）
- 项目名：`taikongbi-sim`
- 项目编号（ref）：`husewqguvmiojyhxhtti`
- 项目网址：https://husewqguvmiojyhxhtti.supabase.co
- 区域：Southeast Asia (Singapore)
- 状态：Healthy

这次走 **Supabase 原生路径**，不需要一台一直开着的 Node 服务器：邮箱验证码用 Auth，下单和管理总览用 Edge Functions，到期结算用 `pg_cron` 调用结算函数。原来的 Node 接口仍保留，以后迁到台湾服务器时再用。

## 部署前要从控制台取出、并作为机密交给部署环境的值

请在 https://supabase.com/dashboard 打开这个项目。下列值**不要发到聊天里**，请直接写进 GitHub 仓库 Secrets，或写进本机已被 gitignore 的 `server/.env`。交给助手时，只说「已经写进某某 Secret」，不要粘贴内容。

### 1. Project Settings → API

| 控制台里的名字 | 用在哪里 | 怎么安全移交 |
| --- | --- | --- |
| Project URL | 已是 `https://husewqguvmiojyhxhtti.supabase.co`，可写进 `site/js/config.js` 的 `supabaseUrl` | 这是公开地址，可以直接说 |
| **anon public** key | 写进 `site/js/config.js` 的 `supabaseAnonKey`（前端公开使用，发布后会出现在网页源码里） | 不要先贴到聊天。在可信的电脑上直接改 `config.js`，或把值放进 GitHub Secret `SUPABASE_ANON_KEY`，由发布步骤写入配置 |
| **service_role** key | 只给 Edge Functions 密钥、结算任务、机器人脚本、`scripts/deploy_supabase.sh`。**绝不能**进网页或 git | GitHub Secret `SERVICE_ROLE_KEY` 或本机 `server/.env` 的 `SUPABASE_SERVICE_ROLE_KEY` |
| **JWT Secret** | 只有以后跑 Node 接口时才需要 | GitHub Secret `JWT_SECRET` 或 `server/.env`。现在走 Edge 路径可以先不取 |

### 2. Project Settings → Database

当前数据库密码未知。若要用 `psql`、`DATABASE_URL` 或 `supabase db push --password`：

1. 在 Database Settings 里 **Reset database password**，把新密码只保存到密码管理器或 Secret，不要发到聊天。
2. 拼成 `DATABASE_URL`（控制台 Connection string 里把密码填进去），写入 GitHub Secret `DATABASE_URL` 或 `server/.env`。

如果选择在 Dashboard 的 **SQL Editor** 里手工粘贴迁移，可以暂时不重置密码。

### 3. Account → Access Tokens

到 https://supabase.com/dashboard/account/tokens 新建一个 personal access token，写入 GitHub Secret 或本机环境变量 `SUPABASE_ACCESS_TOKEN`。`npx supabase` 和 Management API 靠它来执行迁移、部署函数、写入 secrets。用完可以作废。不要发到聊天。

### 4. 其它非密钥配置

- `ADMIN_EMAILS`：管理员邮箱，逗号分隔。写进 Secret 或 `.env`，部署脚本会放进 `app.settings`。
- `SERVICE_SECRET`：自己生成的一段长随机数，给结算任务和 keep-alive 调用 `settle_expired`。写进 Secret。
- `MARKET_JSON_URL`：默认 `https://win7771-cmyk.github.io/taikongbi-sim/data/market.json`，不是秘密。

## 密钥就位后怎么部署（还不要现在跑）

```bash
# 在已经 export 好机密的机器上：
export SUPABASE_ACCESS_TOKEN=...      # 不要把这一行发到聊天
export PROJECT_REF=husewqguvmiojyhxhtti
export SUPABASE_SERVICE_ROLE_KEY=...  # 同上
export ADMIN_EMAILS=你的管理员邮箱
# 如需直接连库（可选）：先重置数据库密码，再 export DATABASE_URL=...
./scripts/deploy_supabase.sh
```

脚本会：`supabase link`、推送 `supabase/migrations/`、部署 `place_order` / `me` / `admin_overview` / `settle_expired`、写入函数 secrets。若提供了 `DATABASE_URL`，还会写下 `app.settings` 里的管理员邮箱和结算地址，供 `pg_cron` 使用。

然后把 `site/js/config.js` 改成：

```js
window.TKB_CONFIG = {
  apiBase: "",
  supabaseUrl: "https://husewqguvmiojyhxhtti.supabase.co",
  supabaseAnonKey: "（anon public key，只在可信环境写入）"
};
```

再把网页发布到 GitHub Pages。`apiBase` 留空，站点就会走 Auth + Edge Functions，而不依赖一台常开的 Node 主机。

以后迁到台湾服务器：把同一套 Postgres 迁过去，启动 `server/`，再把 `apiBase` 改成那个接口地址（`apiBase` 优先于 Supabase 路径）。

## 内置邮箱验证码限额（2026 年官方文档）

来源：https://supabase.com/docs/guides/auth/auth-smtp 与 https://supabase.com/docs/guides/auth/rate-limits

用项目自带的发信服务时：

- **整个项目每小时只能发 2 封信**，这个数字可能随时改，没有 SLA。
- **只能发到这个 Supabase 组织成员的邮箱**。其他人会看到 `email_address_not_authorized`。
- 同一用户再次索取 OTP / 魔法链接，默认要隔 **60 秒**。
- 登录/注册接口默认限制为每个 IP 每 5 分钟 30 次。

所以：现在只适合用组织成员的邮箱做登录测试。**在真正向客户开放之前，必须改用自定义 SMTP**（或 Send Email hook）。接上自定义 SMTP 之后，默认变成每小时 30 封，然后可以在 Authentication → Rate Limits 里调高。自定义 SMTP 是付费邮件服务，不是这次免费测试要开的项；需要时再单独决定。

本地若走 Node 接口，仍可用 `AUTH_TEST_MODE=1`，验证码直接显示在页面上，不发信。

300 个比赛机器人**不会走邮箱验证码**，而是由服务端脚本直接开户，以免耗尽这 2 封/小时的额度。

## 免费项目暂停，以及到期结算

免费项目大约连续一周没有活动会暂停。暂停后 `pg_cron` 不会跑，到期单不会自动结算。缓解办法都在项目里面，不依赖 GitHub Secrets：

- `pg_cron` 任务 `taikongbi-keepalive`：每 4 小时（`0 */4 * * *` UTC）用 `pg_net` 调用本项目的 `keep_alive` Edge Function，算作 API 活动。
- `pg_cron` 任务 `taikongbi-settle`：每天 08:15、16:15 UTC 调用结算函数。
- 前提是 `app.settings` 里已有对应 URL 和 `service_role_key`，并且项目没有被暂停。测试阶段也可以偶尔打开一次 Dashboard。

仓库里的 GitHub Actions（`keep-alive.yml`、`trader-bots.yml`）已改成说明性空跑，避免误以为还要配 Secrets。

## 300 个比赛机器人

机器人由 SQL 函数 `app.ensure_bots()` 在服务端开户（不发邮件，每户从系统库存拨入 100 万枚），并在交易时段经同一条 `app.place_order` 路径下单。排行榜会显示「🤖 机器人」，真人和机器人排在同一张总榜上，也可以按「全部 / 真人 / 机器人」筛选。

- `pg_cron` 任务 `taikongbi-bots`：每 30 分钟（`*/30 * * * *` UTC）调用 `run_bots` Edge Function。休市或开关关闭时，函数会直接跳过。 每次只处理一轮约 30 个机器人（按时间轮换整份 300 人名单），避免踩到免费档 Edge 时限。也可用 `dry_run: true` 只看计划、不下单。
- 按计划从下一个开盘起真正下单：2026-12-07 周一 A股 09:30（北京时间），对应 UTC 01:30。
- 尽量遵循 `holidays.json` 里的休市日，以及各市场交易时段（含美股自 2026-12-07 起的 23/5）。
- 关掉机器人（立即生效，不必改 cron）：在 SQL 编辑器执行 `SELECT app.set_bots_enabled(false);`，或把 `app.settings` 里 `bots_enabled` 改成 `false`。再打开则执行 `SELECT app.set_bots_enabled(true);`。

不要开 Custom Domain，不要升到 Pro。

## 可选：以后仍用 Node 接口

`server/` 仍然能在任意 Postgres（包括这个项目，或以后的台湾服务器）上运行。需要 `DATABASE_URL`、`JWT_SECRET`、`SERVICE_SECRET`、`ADMIN_EMAILS`、`CORS_ORIGIN`。本地：`AUTH_TEST_MODE=1 JWT_SECRET=dev-secret SERVICE_SECRET=dev-secret node server/src/index.js`。
