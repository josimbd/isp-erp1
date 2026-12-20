#!/usr/bin/env bash
# Installed supervisor and build worker. The QA account has no Cloudflare credentials.
set -Eeuo pipefail
umask 022
lib=/usr/local/lib/jupiter-oracle-deploy
qa=/var/lib/jupiter-oracle-qa
pub=/var/lib/jupiter-oracle-publish
repo=/opt/jupiterbd/isp-erp
origin=https://github.com/jupiteronlinebd-oss/isp-erp.git
health=https://erp.jupiterbd.net/api/dashboard
stage=fetch
sha=unknown
event() { python3 -I "$lib/events.py" "$STATE_DIRECTORY" "$sha" "$stage" "$1"; }
trap 'event failed' ERR
. "$lib/repository.sh"
remote_head() {
  git -c credential.helper= ls-remote --exit-code "$origin" refs/heads/main | awk '$2=="refs/heads/main"{print $1}'
}
live_sha() {
  curl --proto '=https' -sS --retry 1 --max-time 15 -D - -o /dev/null -H 'Cache-Control: no-cache' "$health" |
    tr -d '\r' | awk '/^HTTP\//{status=$2;sha=""} tolower($1)=="x-jupiter-release-sha:"{sha=$2} END{if(status ~ /^[23][0-9][0-9]$/ || status==401 || status==403) print sha}'
}
save() { printf '%s\n' "$2" > "$1.tmp"; mv -fT "$1.tmp" "$1"; }
check_erp_checkout "$repo"
export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS="$lib/git-askpass.sh"
export CI=1 WRANGLER_SEND_METRICS=false
if [[ ${1:-} == qa ]]; then
  cd "$qa"
  sha=$(cat "$pub/request")
  [[ $sha =~ ^[0-9a-f]{40}$ ]]
  if [[ ! -d source/.git ]]; then
    git init source
  fi
  cd source
  if ! git remote get-url origin >/dev/null 2>&1; then git remote add origin "$origin"; fi
  [[ "$(git remote get-url origin)" == "$origin" ]]
  if [[ -f "$pub/bootstrap" && "$(cat "$pub/bootstrap")" == "$sha" && "$sha" == "$(cat "$lib/baseline")" ]]; then
    # Only the one-time installer provides this exact revision for pre-main qualification.
    git -c credential.helper= fetch --no-tags origin "$sha"
  else
    git -c credential.helper= fetch --no-tags origin main
  fi
  [[ "$(git rev-parse FETCH_HEAD)" == "$sha" ]]
  git merge-base --is-ancestor "$(cat "$lib/baseline")" "$sha"
  # This dedicated service account owns only its disposable build checkout.
  git checkout --detach --force "$sha"
  git clean -ffdx
  rm -f -- "$qa/qualified"
  export VITE_JUPITERBD_RELEASE_SHA="$sha"
  export HOME="$qa" PLAYWRIGHT_BROWSERS_PATH="$qa/browser-cache"
  stage=dependencies; event started
  /usr/bin/python3 -I -m venv --clear "$qa/schema-venv"
  export ORACLE_SCHEMA_PYTHON="$qa/schema-venv/bin/python"
  "$ORACLE_SCHEMA_PYTHON" -I -m pip --isolated --disable-pip-version-check install --only-binary=:all: -r scripts/oracle-deploy/schema-requirements.txt
  "$ORACLE_SCHEMA_PYTHON" -I -m pip check
  npm ci --include=dev --include=optional --no-audit --no-fund
  # Match the pinned browser tool used by the repository's existing release tests.
  npm install --prefix "$qa/browser-tools" --no-save --ignore-scripts --no-audit --no-fund playwright@1.62.1
  export NODE_PATH="$qa/browser-tools/node_modules"
  "$qa/browser-tools/node_modules/.bin/playwright" install --only-shell chromium
  export BROWSER_BIN
  BROWSER_BIN=$(find "$PLAYWRIGHT_BROWSERS_PATH" -type f \( -name chrome-headless-shell -o -name headless_shell \) -executable -print -quit)
  [[ -n "$BROWSER_BIN" ]]
  stage=typecheck; event started; npm run typecheck
  stage=regression; event started; python3 -I "$lib/regressions.py" pre
  stage=build; event started; npm run build
  stage=smoke; event started; python3 -I "$lib/regressions.py" post
  [[ -s build/server/wrangler.json && -s build/server/index.js ]]
  # Refuse to publish a compiled Worker without the exact identity embedded.
  python3 -I - "$sha" <<'VERIFY_BUILT_RELEASE'
from pathlib import Path
import sys
sha=sys.argv[1].encode()
for path in Path("build/server").rglob("*.js"):
    data=path.read_bytes()
    if sha in data and b"x-jupiter-release-sha" in data.lower():
        break
else:
    raise SystemExit("Compiled Worker release header identity missing")
VERIFY_BUILT_RELEASE
  save "$qa/qualified" "$sha"
  event passed
  exit 0
fi
storage_vault() {
  CLOUDFLARE_API_TOKEN=$(cat "$CREDENTIALS_DIRECTORY/cloudflare-token") \
  CLOUDFLARE_ACCOUNT_ID=$(cat "$CREDENTIALS_DIRECTORY/cloudflare-account") \
    python3 -I "$lib/storage-vault.py" "$@"
}
v2_secrets() {
  CLOUDFLARE_API_TOKEN=$(cat "$CREDENTIALS_DIRECTORY/cloudflare-token") \
  CLOUDFLARE_ACCOUNT_ID=$(cat "$CREDENTIALS_DIRECTORY/cloudflare-account") \
    python3 -I "$lib/bkash-v2-release-secrets.py" "$@"
}
cd "$repo"
exec 9</run/lock/jupiter-oracle-release.lock
flock -n 9 || exit 0
# Once submission starts, only matching live evidence can clear an ambiguous outcome.
if [[ -e "$pub/submitting" ]]; then
  sha=$(cat "$pub/submitting")
  if [[ "$(live_sha)" == "$sha" ]]; then
    storage_vault verify
    v2_secrets verify
    stage=live; event passed; save "$pub/deployed" "$sha"; rm -- "$pub/submitting"
  else
    exit 1
  fi
fi
sha=$(remote_head)
[[ $sha =~ ^[0-9a-f]{40}$ ]]
[[ ! -e "$pub/deployed" || "$sha" != "$(cat "$pub/deployed")" ]] || exit 0
if [[ ${1:-timer} != manual && -e "$pub/attempt" && "$(cat "$pub/attempt")" == "$sha" ]]; then
  [[ -f "$pub/recheck" && $(date +%s) -ge $(cat "$pub/recheck") ]] || exit 0
fi
rm -f -- "$pub/recheck"
save "$pub/attempt" "$sha"
save "$pub/request" "$sha"
stage=qualification
if [[ ${1:-timer} == manual || ! -f "$qa/qualified" || "$(cat "$qa/qualified")" != "$sha" ]]; then
  event started
  systemctl --no-ask-password start jupiter-oracle-qa.service
fi
[[ "$(cat "$qa/qualified")" == "$sha" && "$(remote_head)" == "$sha" ]]
stage=preflight; event started
save "$pub/recheck" "$(($(date +%s) + 3600))"
export CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID
CLOUDFLARE_API_TOKEN=$(cat "$CREDENTIALS_DIRECTORY/cloudflare-token")
CLOUDFLARE_ACCOUNT_ID=$(cat "$CREDENTIALS_DIRECTORY/cloudflare-account")
current_identity() {
  local value
  value=$(live_sha) || return 1
  if [[ -z $value ]]; then
    value=$(python3 -I "$lib/release-identity.py" --publisher "$sha") || return 1
    [[ $value == cf:adb19b2c-a234-42d0-aed6-6b83757cbb5d ]] || return 1
  else
    [[ $value =~ ^[0-9a-f]{40}$ ]] || return 1
  fi
  printf '%s\n' "$value"
}
current=$(current_identity)
if [[ $current == cf:* ]]; then
  echo "Owner-approved exact Cloudflare predecessor recovery: $current" >&2
fi
python3 -I "$lib/preflight.py" "$qa/source/build/server/wrangler.json" "$current" "$sha" --before-migrations
storage_vault check "$CREDENTIALS_DIRECTORY/storage-vault-secrets" "$qa/source/build/server/wrangler.json" >/dev/null
v2_secrets check "$qa/source/build/server/wrangler.json"
stage=migrations; event started
systemctl --no-ask-password start jupiter-oracle-schema.service
event passed
stage=preflight
[[ "$(current_identity)" == "$current" && "$(remote_head)" == "$sha" ]]
python3 -I "$lib/preflight.py" "$qa/source/build/server/wrangler.json" "$current" "$sha"
if [[ "$current" == "$sha" ]]; then
  storage_vault verify
    v2_secrets verify
  stage=live; event passed; save "$pub/deployed" "$sha"; rm -f -- "$pub/recheck"; exit 0
fi
# Wrangler may create temporary files beside its generated configuration.
# Stage only the compiled output into the publisher's own directory.
[[ -z "$(find "$qa/source/build" ! -type f ! -type d -print -quit)" ]]
package=$(mktemp -d "$pub/artifact.XXXXXXXX")
trap 'rm -rf -- "$package"' EXIT
cp -R "$qa/source/build" "$package/build"
[[ "$(remote_head)" == "$sha" && "$(current_identity)" == "$current" ]]
# Re-read remote metadata just before intent/upload. Existing secrets are
# inherited; only first enrollment supplies this private systemd credential.
storage_mode=$(storage_vault check "$CREDENTIALS_DIRECTORY/storage-vault-secrets" "$package/build/server/wrangler.json")
storage_args=()
# Retain the existing Storage Vault upload decision. When V2 needs initial
# enrollment, combine only missing secret bindings in the private artifact
# directory; existing remote secret values are never read or re-uploaded.
v2_mode=$(v2_secrets prepare "$package/build/server/wrangler.json" "$package/first-enrollment-secrets.json" "$storage_mode")
case "$v2_mode" in
  upload) storage_args=(--secrets-file "$package/first-enrollment-secrets.json") ;;
  storage) storage_args=(--secrets-file "$CREDENTIALS_DIRECTORY/storage-vault-secrets") ;;
  preserve) ;;
  *) exit 1 ;;
esac
[[ "$(remote_head)" == "$sha" && "$(current_identity)" == "$current" ]]
rm -f -- "$pub/recheck"
stage=publish; event started
save "$pub/submitting" "$sha"
# Make the intent durable before issuing the single, non-retryable publish command.
sync -f "$pub"
cd "$lib/wrangler"
npx --no-install wrangler deploy --config "$package/build/server/wrangler.json" --keep-vars "${storage_args[@]}"
stage=verify
for attempt in {1..8}; do
  if [[ "$(live_sha)" == "$sha" ]]; then
    storage_vault verify
    v2_secrets verify
    stage=live; event passed; save "$pub/deployed" "$sha"; rm -- "$pub/submitting"; exit 0
  fi
  sleep 5
done
event held
exit 1
