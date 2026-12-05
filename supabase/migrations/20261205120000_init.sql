-- 太空币 multi-user ledger.
-- Plain PostgreSQL 14+. No Supabase-only types.
-- Writes go through the API (service role). RLS is defence in depth
-- so a client using a user-scoped key can only read their own rows.
-- The API can also SET LOCAL app.user_id = '<uuid>' for portable RLS.

CREATE SCHEMA IF NOT EXISTS app;

CREATE OR REPLACE FUNCTION app.current_user_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  uid uuid;
BEGIN
  BEGIN
    uid := auth.uid();
    IF uid IS NOT NULL THEN
      RETURN uid;
    END IF;
  EXCEPTION
    WHEN undefined_function THEN NULL;
    WHEN undefined_object THEN NULL;
    WHEN invalid_schema_name THEN NULL;
    WHEN OTHERS THEN NULL;
  END;

  BEGIN
    uid := NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    IF uid IS NOT NULL THEN
      RETURN uid;
    END IF;
  EXCEPTION
    WHEN invalid_text_representation THEN NULL;
  END;

  BEGIN
    RETURN NULLIF(current_setting('app.user_id', true), '')::uuid;
  EXCEPTION
    WHEN invalid_text_representation THEN
      RETURN NULL;
  END;
END;
$$;

CREATE TABLE app.profiles (
  id uuid PRIMARY KEY,
  email text NOT NULL,
  is_admin boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT profiles_email_lower UNIQUE (email)
);

CREATE TABLE app.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES app.profiles(id),
  balance_cents bigint NOT NULL DEFAULT 0 CHECK (balance_cents >= 0),
  escrow_cents bigint NOT NULL DEFAULT 0 CHECK (escrow_cents >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.positions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES app.accounts(id),
  user_id uuid NOT NULL REFERENCES app.profiles(id),
  symbol text NOT NULL,
  name text NOT NULL,
  market text NOT NULL CHECK (market IN ('CN', 'HK', 'US')),
  side text NOT NULL CHECK (side IN ('call', 'put')),
  tenor integer NOT NULL CHECK (tenor IN (15, 30)),
  notional_cents bigint NOT NULL CHECK (notional_cents >= 10000),
  strike numeric(18, 6) NOT NULL CHECK (strike > 0),
  sigma numeric(18, 8) NOT NULL CHECK (sigma > 0),
  sigma_source text,
  premium_rate numeric(18, 12) NOT NULL,
  premium_cents bigint NOT NULL CHECK (premium_cents >= 0),
  fee_cents bigint NOT NULL CHECK (fee_cents >= 0),
  opened_on date NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  expiry_date date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'refunded')),
  settle_price numeric(18, 6),
  settle_date date,
  payoff_cents bigint,
  pnl_cents bigint,
  settled_at timestamptz,
  open_snapshot_id bigint,
  settle_snapshot_id bigint,
  refund_reason text,
  refunded_at timestamptz
);

CREATE TABLE app.ledger_entries (
  id bigserial PRIMARY KEY,
  account_id uuid REFERENCES app.accounts(id),
  user_id uuid REFERENCES app.profiles(id),
  position_id uuid REFERENCES app.positions(id),
  kind text NOT NULL CHECK (kind IN ('mint', 'burn', 'hold', 'refund', 'flat')),
  reason text NOT NULL CHECK (reason IN (
    'signup',
    'fee',
    'premium_escrow',
    'settlement_profit',
    'settlement_loss',
    'settlement_flat',
    'refund'
  )),
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.price_snapshots (
  id bigserial PRIMARY KEY,
  symbol text NOT NULL,
  market text NOT NULL,
  price numeric(18, 6) NOT NULL CHECK (price > 0),
  prev_close numeric(18, 6),
  sigma numeric(18, 8),
  sigma_source text,
  source text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('quote', 'order', 'settlement', 'refund')),
  delayed boolean NOT NULL DEFAULT false,
  tick_time timestamptz,
  taken_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.positions
  ADD CONSTRAINT positions_open_snapshot_fk
  FOREIGN KEY (open_snapshot_id) REFERENCES app.price_snapshots(id);

ALTER TABLE app.positions
  ADD CONSTRAINT positions_settle_snapshot_fk
  FOREIGN KEY (settle_snapshot_id) REFERENCES app.price_snapshots(id);

CREATE TABLE app.otp_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ledger_user_created_idx ON app.ledger_entries (user_id, created_at DESC);
CREATE INDEX ledger_reason_idx ON app.ledger_entries (reason);
CREATE INDEX positions_open_expiry_idx ON app.positions (status, expiry_date);
CREATE INDEX positions_user_idx ON app.positions (user_id, status);
CREATE INDEX snapshots_symbol_taken_idx ON app.price_snapshots (symbol, taken_at DESC);
CREATE INDEX otp_email_idx ON app.otp_challenges (email, created_at DESC);

CREATE OR REPLACE FUNCTION app.forbid_ledger_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'ledger_entries is append-only';
END;
$$;

CREATE TRIGGER ledger_entries_no_update
  BEFORE UPDATE OR DELETE ON app.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION app.forbid_ledger_mutation();

CREATE OR REPLACE FUNCTION app.touch_account()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER accounts_touch
  BEFORE UPDATE ON app.accounts
  FOR EACH ROW EXECUTE FUNCTION app.touch_account();

-- Supply identity: minted - burned = sum(balances) + sum(escrow).
CREATE OR REPLACE VIEW app.supply_totals AS
SELECT
  COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries WHERE reason = 'signup'), 0) AS issued_cents,
  COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries WHERE kind = 'mint'), 0) AS minted_cents,
  COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries WHERE kind = 'burn'), 0) AS burned_cents,
  COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries WHERE kind = 'mint'), 0)
    - COALESCE((SELECT SUM(amount_cents) FROM app.ledger_entries WHERE kind = 'burn'), 0) AS circulating_cents,
  COALESCE((SELECT SUM(balance_cents) FROM app.accounts), 0) AS balance_cents,
  COALESCE((SELECT SUM(escrow_cents) FROM app.accounts), 0) AS escrow_cents;

CREATE OR REPLACE FUNCTION app.supply_identity_ok()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT circulating_cents = balance_cents + escrow_cents
  FROM app.supply_totals;
$$;

CREATE OR REPLACE FUNCTION app.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.profiles
    WHERE id = app.current_user_id() AND is_admin
  );
$$;

ALTER TABLE app.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.price_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.otp_challenges ENABLE ROW LEVEL SECURITY;

ALTER TABLE app.profiles FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE app.positions FORCE ROW LEVEL SECURITY;
ALTER TABLE app.ledger_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE app.price_snapshots FORCE ROW LEVEL SECURITY;
ALTER TABLE app.otp_challenges FORCE ROW LEVEL SECURITY;

CREATE POLICY profiles_select ON app.profiles
  FOR SELECT USING (id = app.current_user_id() OR app.is_admin());

CREATE POLICY accounts_select ON app.accounts
  FOR SELECT USING (user_id = app.current_user_id() OR app.is_admin());

CREATE POLICY positions_select ON app.positions
  FOR SELECT USING (user_id = app.current_user_id() OR app.is_admin());

CREATE POLICY ledger_select ON app.ledger_entries
  FOR SELECT USING (user_id = app.current_user_id() OR app.is_admin());

CREATE POLICY snapshots_select ON app.price_snapshots
  FOR SELECT USING (app.current_user_id() IS NOT NULL);

-- Clients never write directly. No INSERT/UPDATE/DELETE policies for them.
-- otp_challenges: no client policies at all.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT USAGE ON SCHEMA app TO authenticated;
    GRANT SELECT ON app.profiles, app.accounts, app.positions, app.ledger_entries, app.price_snapshots, app.supply_totals TO authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    GRANT USAGE ON SCHEMA app TO anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT USAGE ON SCHEMA app TO service_role;
    GRANT ALL ON ALL TABLES IN SCHEMA app TO service_role;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA app TO service_role;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO service_role;
  END IF;
END
$$;
