-- 期权币钱包演示 (BSC testnet only). Separate schema; does not touch the game's app schema.
create schema if not exists optc_demo;
revoke all on schema optc_demo from public, anon, authenticated;

create table if not exists optc_demo.invites (
  code text primary key,
  referrer_user_id uuid references auth.users(id) on delete set null,
  referrer_label text not null,
  created_at timestamptz not null default now(),
  used_by uuid references auth.users(id) on delete set null,
  used_at timestamptz
);
create index if not exists invites_referrer_idx on optc_demo.invites(referrer_user_id);

create table if not exists optc_demo.wallets (
  user_id uuid primary key references auth.users(id) on delete cascade,
  address text not null unique,
  enc_key text not null,           -- AES-GCM ciphertext, key encryption key lives only in Edge Function secrets
  chain_id int not null default 97,
  provider text not null default 'builtin-demo',
  created_at timestamptz not null default now()
);

create table if not exists optc_demo.members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  invite_code text unique references optc_demo.invites(code),
  referrer_user_id uuid references auth.users(id) on delete set null,
  referrer_label text,
  joined_at timestamptz not null default now()
);

create table if not exists optc_demo.ledger (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  coin text not null check (coin in ('A','B')),
  amount numeric(20,2) not null,
  source text not null,
  note text,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);
-- 新人礼每人只能入账一次
create unique index if not exists ledger_one_gift on optc_demo.ledger(user_id) where source = 'new_user_gift';

alter table optc_demo.invites enable row level security;
alter table optc_demo.wallets enable row level security;
alter table optc_demo.members enable row level security;
alter table optc_demo.ledger enable row level security;

create or replace function optc_demo._mask(e text) returns text language sql immutable as $$
  select case when e is null then null
    when position('@' in e) > 3 then left(e,2) || '***' || substr(e, position('@' in e))
    else '***' || substr(e, position('@' in e)) end
$$;

create or replace function optc_demo._new_code() returns text language sql volatile as $$
  select upper(substr(translate(encode(extensions.gen_random_bytes(9),'base64'),'+/=O0Il1','XYZQ8KMN'),1,8))
$$;

-- 查看邀请链接状态（未登录可用，不返回邮箱全文）
create or replace function public.optc_invite_check(p_code text)
returns jsonb language plpgsql security definer set search_path = '' stable as $$
declare r optc_demo.invites;
begin
  select * into r from optc_demo.invites where code = upper(trim(p_code));
  if not found then return jsonb_build_object('ok', true, 'exists', false); end if;
  return jsonb_build_object('ok', true, 'exists', true, 'used', r.used_by is not null,
    'used_by_me', r.used_by is not null and r.used_by = auth.uid(),
    'referrer', r.referrer_label);
end $$;

-- 用邀请链接领取：记录推荐人、链接作废、2万 B 只入账一次
create or replace function public.optc_claim(p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); r optc_demo.invites; m optc_demo.members;
begin
  if uid is null then return jsonb_build_object('ok', false, 'code', 'NOT_LOGGED_IN'); end if;
  if not exists (select 1 from optc_demo.wallets where user_id = uid) then
    return jsonb_build_object('ok', false, 'code', 'NO_WALLET'); end if;
  select * into m from optc_demo.members where user_id = uid;
  select * into r from optc_demo.invites where code = upper(trim(p_code)) for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'INVITE_NOT_FOUND'); end if;
  if r.used_by = uid then return jsonb_build_object('ok', true, 'code', 'ALREADY_MINE'); end if;
  if r.used_by is not null then return jsonb_build_object('ok', false, 'code', 'INVITE_USED'); end if;
  if m.user_id is not null then return jsonb_build_object('ok', false, 'code', 'ALREADY_JOINED'); end if;
  if r.referrer_user_id = uid then return jsonb_build_object('ok', false, 'code', 'SELF_INVITE'); end if;
  update optc_demo.invites set used_by = uid, used_at = now() where code = r.code;
  insert into optc_demo.members(user_id, invite_code, referrer_user_id, referrer_label)
    values (uid, r.code, r.referrer_user_id, r.referrer_label);
  insert into optc_demo.ledger(user_id, coin, amount, source, note, expires_at)
    values (uid, 'B', 20000, 'new_user_gift', '新人礼（演示）', now() + interval '30 days')
    on conflict do nothing;
  return jsonb_build_object('ok', true, 'code', 'CLAIMED');
end $$;

-- 我的钱包
create or replace function public.optc_me()
returns jsonb language plpgsql security definer set search_path = '' stable as $$
declare uid uuid := auth.uid(); w optc_demo.wallets; m optc_demo.members; em text;
begin
  if uid is null then return jsonb_build_object('ok', false, 'code', 'NOT_LOGGED_IN'); end if;
  select * into w from optc_demo.wallets where user_id = uid;
  select * into m from optc_demo.members where user_id = uid;
  select email into em from auth.users where id = uid;
  return jsonb_build_object('ok', true,
    'email', em,
    'address', w.address, 'chain_id', w.chain_id, 'provider', w.provider,
    'joined', m.user_id is not null, 'invite_code', m.invite_code, 'referrer', m.referrer_label, 'joined_at', m.joined_at,
    'a_balance', coalesce((select sum(amount) from optc_demo.ledger where user_id = uid and coin = 'A'), 0),
    'b_balance', coalesce((select sum(amount) from optc_demo.ledger where user_id = uid and coin = 'B' and (expires_at is null or expires_at > now())), 0),
    'ledger', coalesce((select jsonb_agg(jsonb_build_object('coin', coin, 'amount', amount, 'source', source, 'note', note, 'expires_at', expires_at, 'created_at', created_at) order by id desc)
                 from optc_demo.ledger where user_id = uid), '[]'::jsonb),
    'my_invites', coalesce((select jsonb_agg(jsonb_build_object('code', i.code, 'used', i.used_by is not null, 'used_at', i.used_at, 'used_by', optc_demo._mask(u.email), 'created_at', i.created_at) order by i.created_at desc)
                 from optc_demo.invites i left join auth.users u on u.id = i.used_by where i.referrer_user_id = uid), '[]'::jsonb)
  );
end $$;

-- 生成我的一次性邀请链接（演示：每人最多 10 个未用的）
create or replace function public.optc_new_invite()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); c text; em text;
begin
  if uid is null then return jsonb_build_object('ok', false, 'code', 'NOT_LOGGED_IN'); end if;
  if not exists (select 1 from optc_demo.members where user_id = uid) then
    return jsonb_build_object('ok', false, 'code', 'NOT_MEMBER'); end if;
  if (select count(*) from optc_demo.invites where referrer_user_id = uid and used_by is null) >= 10 then
    return jsonb_build_object('ok', false, 'code', 'TOO_MANY'); end if;
  select email into em from auth.users where id = uid;
  loop
    c := optc_demo._new_code();
    exit when not exists (select 1 from optc_demo.invites where code = c);
  end loop;
  insert into optc_demo.invites(code, referrer_user_id, referrer_label) values (c, uid, optc_demo._mask(em));
  return jsonb_build_object('ok', true, 'invite', c);
end $$;

-- 只给 Edge Function（service_role）用：保存新钱包
create or replace function public.optc_store_wallet(p_user_id uuid, p_address text, p_enc text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a text;
begin
  insert into optc_demo.wallets(user_id, address, enc_key) values (p_user_id, lower(p_address), p_enc)
    on conflict (user_id) do nothing;
  select address into a from optc_demo.wallets where user_id = p_user_id;
  return jsonb_build_object('ok', true, 'address', a);
end $$;

create or replace function public.optc_wallet_address(p_user_id uuid)
returns text language sql security definer set search_path = '' stable as $$
  select address from optc_demo.wallets where user_id = p_user_id
$$;

revoke all on function public.optc_invite_check(text), public.optc_claim(text), public.optc_me(), public.optc_new_invite(),
  public.optc_store_wallet(uuid,text,text), public.optc_wallet_address(uuid) from public, anon, authenticated;
grant execute on function public.optc_invite_check(text) to anon, authenticated;
grant execute on function public.optc_claim(text), public.optc_me(), public.optc_new_invite() to authenticated;
grant execute on function public.optc_store_wallet(uuid,text,text), public.optc_wallet_address(uuid) to service_role;

-- 团队种子邀请码（推荐人 = 团队）
insert into optc_demo.invites(code, referrer_label) values
  ('TEAM0001','团队·刘东杰'),('TEAM0002','团队·刘东杰'),('TEAM0003','团队·刘东杰'),('TEAM0004','团队·刘东杰'),('TEAM0005','团队·刘东杰'),
  ('TEAM0006','团队·刘东杰'),('TEAM0007','团队·刘东杰'),('TEAM0008','团队·刘东杰'),('TEAM0009','团队·刘东杰'),('TEAM0010','团队·刘东杰')
on conflict do nothing;
