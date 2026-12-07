-- Fix cron wrappers that post to Edge Functions via pg_net.
--
-- app.http_post_service (and the older copy inside app.invoke_settle) called
--   to_regprocedure('net.http_post(url := text, body := jsonb, headers := jsonb)')
-- The := list is not a legal type signature, so every cron tick raised
--   ERROR: syntax error at or near ":="  / invalid type name "url := text"
-- before the EXCEPTION handler, and bots / keep-alive / settle never ran
-- (62 failed bot ticks since 2026-12-06, 0 successes, 0 bot positions).
--
-- The live pg_net signature is:
--   net.http_post(url text, body jsonb, params jsonb, headers jsonb, timeout_milliseconds integer)
-- The previous EXECUTE passed (url, headers, body), which would also have
-- posted the headers as the body. Call with the documented argument order.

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
  v_headers jsonb;
BEGIN
  SELECT value INTO v_url FROM app.settings WHERE key = p_url_key;
  SELECT value INTO v_key FROM app.settings WHERE key = 'service_role_key';
  IF v_url IS NULL OR v_url = '' THEN
    RAISE NOTICE '% is not set; skip', p_url_key;
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'net' AND p.proname = 'http_post'
  ) THEN
    RAISE NOTICE 'pg_net is not available; skip';
    RETURN NULL;
  END IF;
  v_headers := jsonb_build_object(
    'Content-Type', 'application/json',
    'Authorization', 'Bearer ' || COALESCE(v_key, ''),
    'apikey', COALESCE(v_key, '')
  );
  BEGIN
    -- url, body, params, headers, timeout (matches current pg_net).
    EXECUTE
      'SELECT net.http_post($1, $2, $3, $4, $5)'
      INTO v_id
      USING v_url, '{}'::jsonb, '{}'::jsonb, v_headers, 8000;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'http_post_service % failed: %', p_url_key, SQLERRM;
    RETURN NULL;
  END;
  RETURN v_id;
END;
$$;

-- invoke_settle still has its own copy of the broken helper; point it at the fixed one.
CREATE OR REPLACE FUNCTION app.invoke_settle()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
BEGIN
  RETURN app.http_post_service('settle_url');
END;
$$;

REVOKE ALL ON FUNCTION app.http_post_service(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.invoke_settle() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION app.http_post_service(text) TO service_role;
    GRANT EXECUTE ON FUNCTION app.invoke_settle() TO service_role;
  END IF;
END
$$;
