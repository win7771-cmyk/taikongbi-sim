# 期权币钱包演示（BSC 测试网）

页面：site/wallet/（GitHub Pages: https://win7771-cmyk.github.io/taikongbi-sim/wallet/）

- 登录：Supabase 邮箱登录链接（现有免费项目 husewqguvmiojyhxhtti）。
- 钱包：Edge Function `optc_wallet` 生成 EVM 私钥（BNB Smart Chain 测试网 chainId 97），AES-GCM 加密后存 `optc_demo.wallets`；加密密钥只在 Edge Function secret `OPTC_WALLET_KEK`。前端只拿到地址。
- 账本：`optc_demo` schema（invites / members / ledger），只通过 public.optc_* 的 SECURITY DEFINER 函数访问。新人礼 2万 B 用部分唯一索引保证每人只入账一次；邀请码用一次就作废。
- 团队种子邀请码 TEAM0001–TEAM0010。
- Privy：在 wallet/index.html 的 OPTC_WALLET_CONFIG 里预留 provider / privyAppId；切换到 Privy 需要先在 dashboard.privy.io 建 App，拿到 App ID 后再接 SDK（本演示未接）。
- 不碰游戏的 app schema，不上主网。
