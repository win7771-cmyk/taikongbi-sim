#!/usr/bin/env bash
# Deploy the free-tier Supabase path: migrations, Edge Functions, secrets, cron settings.
# Does not create a project and does not print secret values.
#
# Required environment (set in the shell or GitHub Actions, never commit, never paste in chat):
#   SUPABASE_ACCESS_TOKEN  personal access token from https://supabase.com/dashboard/account/tokens
#   PROJECT_REF            e.g. husewqguvmiojyhxhtti
#
# Optional:
#   SUPABASE_SERVICE_ROLE_KEY  Project Settings → API → service_role  (needed to set the settle secret and to call functions)
#   SUPABASE_ANON_KEY          Project Settings → API → anon public   (only used to remind you to put it in site/js/config.js)
#   SUPABASE_DB_PASSWORD       Database password; reset it in the dashboard if it was auto-generated and not saved
#   DATABASE_URL               Alternative to password; direct Postgres URI
#   ADMIN_EMAILS               Comma-separated admin inboxes
#   MARKET_JSON_URL            Default: GitHub Pages market.json
#   SERVICE_SECRET             Shared secret for settle / bot / keep-alive calls
#   CORS_ORIGIN                Default: https://win7771-cmyk.github.io
#
# Usage:
#   chmod +x scripts/deploy_supabase.sh
#   SUPABASE_ACCESS_TOKEN=... PROJECT_REF=husewqguvmiojyhxhtti ./scripts/deploy_supabase.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [[ -z "${SUPABASE_ACCESS_TOKEN:-}" ]]; then
  echo "Missing SUPABASE_ACCESS_TOKEN. Create one at https://supabase.com/dashboard/account/tokens and export it in this shell. Do not paste it into chat." >&2
  exit 1
fi
PROJECT_REF="${PROJECT_REF:-husewqguvmiojyhxhtti}"
MARKET_JSON_URL="${MARKET_JSON_URL:-https://win7771-cmyk.github.io/taikongbi-sim/data/market.json}"
CORS_ORIGIN="${CORS_ORIGIN:-https://win7771-cmyk.github.io}"
SUPABASE_URL="${SUPABASE_URL:-https://${PROJECT_REF}.supabase.co}"

echo "Using project ref ${PROJECT_REF}"
echo "Project URL ${SUPABASE_URL}"
echo "This script will not print keys or passwords."

npx --yes supabase --version >/dev/null
npx --yes supabase link --project-ref "$PROJECT_REF" ${SUPABASE_DB_PASSWORD:+--password "$SUPABASE_DB_PASSWORD"}

echo "Pushing SQL migrations..."
if [[ -n "${DATABASE_URL:-}" ]]; then
  npx --yes supabase db push --db-url "$DATABASE_URL"
else
  npx --yes supabase db push
fi

echo "Deploying Edge Functions..."
npx --yes supabase functions deploy place_order --project-ref "$PROJECT_REF" --workdir "$ROOT" --use-api
npx --yes supabase functions deploy me --project-ref "$PROJECT_REF" --workdir "$ROOT" --use-api
npx --yes supabase functions deploy admin_overview --project-ref "$PROJECT_REF" --workdir "$ROOT" --use-api
npx --yes supabase functions deploy settle_expired --project-ref "$PROJECT_REF" --workdir "$ROOT" --use-api
npx --yes supabase functions deploy keep_alive --project-ref "$PROJECT_REF" --workdir "$ROOT" --use-api
npx --yes supabase functions deploy run_bots --project-ref "$PROJECT_REF" --workdir "$ROOT" --use-api
npx --yes supabase functions deploy close_position --project-ref "$PROJECT_REF" --workdir "$ROOT" --use-api
npx --yes supabase functions deploy refresh_board --project-ref "$PROJECT_REF" --workdir "$ROOT" --use-api
npx --yes supabase functions deploy exchange --project-ref "$PROJECT_REF" --workdir "$ROOT" --use-api
npx --yes supabase functions deploy us_quotes --project-ref "$PROJECT_REF" --workdir "$ROOT" --use-api

echo "Setting function secrets (values are not echoed)..."
SECRET_ARGS=(
  "SUPABASE_URL=${SUPABASE_URL}"
  "MARKET_JSON_URL=${MARKET_JSON_URL}"
  "CORS_ORIGIN=${CORS_ORIGIN}"
)
if [[ -n "${SUPABASE_SERVICE_ROLE_KEY:-}" ]]; then
  SECRET_ARGS+=("SUPABASE_SERVICE_ROLE_KEY=${SUPABASE_SERVICE_ROLE_KEY}" "SERVICE_ROLE_KEY=${SUPABASE_SERVICE_ROLE_KEY}")
fi
if [[ -n "${SERVICE_SECRET:-}" ]]; then
  SECRET_ARGS+=("SERVICE_SECRET=${SERVICE_SECRET}" "BOT_SECRET=${SERVICE_SECRET}")
fi
if [[ -n "${ADMIN_EMAILS:-}" ]]; then
  SECRET_ARGS+=("ADMIN_EMAILS=${ADMIN_EMAILS}")
fi
npx --yes supabase secrets set --project-ref "$PROJECT_REF" "${SECRET_ARGS[@]}"

if [[ -n "${ADMIN_EMAILS:-}" && -n "${DATABASE_URL:-}" ]]; then
  echo "Writing admin_emails into app.settings via psql..."
  # The value is passed as a query parameter by psql, not printed.
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
    -c "INSERT INTO app.settings(key, value) VALUES ('admin_emails', '$(printf '%s' "$ADMIN_EMAILS" | sed "s/'/''/g")') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;" \
    -c "INSERT INTO app.settings(key, value) VALUES ('settle_url', '${SUPABASE_URL}/functions/v1/settle_expired') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;" >/dev/null
  if [[ -n "${SUPABASE_SERVICE_ROLE_KEY:-}" ]]; then
    psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
      -c "INSERT INTO app.settings(key, value) VALUES ('service_role_key', '$(printf '%s' "$SUPABASE_SERVICE_ROLE_KEY" | sed "s/'/''/g")') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;" >/dev/null
    echo "Stored settle_url and service_role_key for pg_cron. Prefer vaulting this later."
  fi
else
  echo "Skipped writing app.settings (need ADMIN_EMAILS and DATABASE_URL). You can also paste this in the SQL Editor after deploy:"
  echo "  insert into app.settings(key, value) values ('admin_emails', 'you@example.com'), ('settle_url', '${SUPABASE_URL}/functions/v1/settle_expired') on conflict (key) do update set value = excluded.value;"
fi

echo
echo "Done with the API side. Next, put these public client values into site/js/config.js and publish the site:"
echo "  supabaseUrl: ${SUPABASE_URL}"
echo "  supabaseAnonKey: (Project Settings → API → anon public; do not paste it in chat if you can put it straight into the file on a trusted machine)"
echo
echo "Remember: the built-in Auth email sender allows only 2 emails/hour, and only to members of the Supabase org. Add custom SMTP before real clients sign up."
