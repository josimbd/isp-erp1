#!/usr/bin/env bash
# Exact checkout must already have passed TypeScript + ERP Build.
# Read-only D1 guard; no database migration or mutation.
set -euo pipefail
export WRANGLER_SEND_METRICS=false
export VITE_JUPITERBD_RELEASE_SHA="${VITE_JUPITERBD_RELEASE_SHA:?Set exact release SHA}"
test "$(git rev-parse HEAD)" = "$VITE_JUPITERBD_RELEASE_SHA"
test "$(gh api repos/jupiteronlinebd-oss/isp-erp/git/ref/heads/main --jq .object.sha)" = "$VITE_JUPITERBD_RELEASE_SHA"
if [ "${GITHUB_ACTIONS:-false}" != true ]; then
  # Never race a queued/running GitHub publisher. Do not rerun Actions while this command runs.
  test "$(gh run list --repo jupiteronlinebd-oss/isp-erp --workflow payment-backup-ui-release.yml --limit 30 --json status --jq '[.[]|select(.status!="completed")]|length')" = 0
fi
export TUNNEL_ID=3a1574cc-cd64-4286-a31c-778200a28b0a
export EXPECTED_PRIOR_VERSION=efe97feb-863d-4679-b00d-33eeb98941e6
set -euo pipefail
umask 077
test "$CLOUDFLARE_ACCOUNT_ID" = "4cef4754dcb4078128b3ce8bc10269a8"
test -n "$CLOUDFLARE_API_TOKEN"
secret_file=$(mktemp)
trap 'rm -f "$secret_file"' EXIT
api="https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID"
current() { curl -fsS --max-time 30 -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" "$api/workers/scripts/isp-erp/deployments" | jq -er '.result.deployments[0].versions | select(length==1 and .[0].percentage==100) | .[0].version_id'; }
test "$(current)" = "$EXPECTED_PRIOR_VERSION"
curl -fsS --max-time 30 -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H 'Content-Type: application/json' --data '{"sql":"SELECT kind, COUNT(*) AS n FROM bkash_v2_sandbox_history_archive GROUP BY kind"}' "$api/d1/database/12bd8dda-c561-44aa-ba1b-8786ff61e6ae/query" | jq -e '.success and ([.result[0].results[] | select(.kind=="transaction" and .n>=4)]|length==1) and ([.result[0].results[] | select(.kind=="api_log" and .n>=13)]|length==1)' >/dev/null
curl -fsS --max-time 30 -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" "$api/cfd_tunnel/$TUNNEL_ID/token" | jq -e '{PAYMENT_SUITE_BACKUP_TUNNEL_TOKEN:(.result | select(type=="string" and length>=32))}' > "$secret_file"
test "$(gh api repos/jupiteronlinebd-oss/isp-erp/git/ref/heads/main --jq .object.sha)" = "$VITE_JUPITERBD_RELEASE_SHA"
test "$(current)" = "$EXPECTED_PRIOR_VERSION"
npx wrangler deploy --keep-vars --secrets-file "$secret_file"
new_version="$(current)"
test "$new_version" != "$EXPECTED_PRIOR_VERSION"
echo "Active Cloudflare Worker version: $new_version" >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
for domain in erp.jupiterbd.net jupiterbd.net; do
  verified=false
  for attempt in 1 2 3 4 5; do
    headers=$(curl -sS --max-time 20 -D - -o /dev/null "https://$domain/api/dashboard" || true)
    actual=$(printf '%s\n' "$headers" | tr -d '\r' | awk 'tolower($1)=="x-jupiter-release-sha:" {print $2}')
    if [ "$actual" = "$VITE_JUPITERBD_RELEASE_SHA" ]; then verified=true; break; fi
    sleep 5
  done
  test "$verified" = true
done
status=$(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' https://erp.jupiterbd.net/payments)
case "$status" in 200|302|303|307|308) ;; *) exit 1 ;; esac
echo "Verified exact release $VITE_JUPITERBD_RELEASE_SHA and /payments HTTP $status" >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
