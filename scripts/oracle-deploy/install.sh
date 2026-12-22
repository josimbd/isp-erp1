#!/usr/bin/env bash
# Called from an exact, reviewed source archive on the authorized Ubuntu host.
set -Eeuo pipefail
umask 077
stage="bootstrap preflight"
trap 'rc=$?; printf "Oracle installer stopped: %s (line %s, exit %s)\n" "$stage" "$LINENO" "$rc" >&2; exit "$rc"' ERR
echo "Oracle installer: checking host and repository"
src=$(cd "$(dirname "$0")/../.." && pwd -P)
. "$src/scripts/oracle-deploy/repository.sh"
. "$src/scripts/oracle-deploy/account.sh"
sha=${1:?exact Git commit required}
account_id=""
if (( $# != 1 )); then
  if [[ $# != 3 || $2 != --account-id || -z ${3-} ]]; then
    echo "Usage: install.sh COMMIT [--account-id ACCOUNT_ID]" >&2
    exit 2
  fi
  account_id=$3
fi
[[ $EUID == 0 && $sha =~ ^[0-9a-f]{40}$ ]]
repo=/opt/jupiterbd/isp-erp
lib=/usr/local/lib/jupiter-oracle-deploy
etc=/etc/jupiter-oracle-deploy
for tool in git node npm npx python3 flock systemctl systemd-sysusers systemd-tmpfiles pkcheck curl runuser; do
  command -v "$tool" >/dev/null || { echo "Missing in system PATH under sudo: $tool" >&2; exit 1; }
done
for dir in "$repo" /run/systemd/system /etc/polkit-1/rules.d; do
  [[ -d "$dir" ]] || { echo "Required directory missing: $dir" >&2; exit 1; }
done
node -e 'if (+process.versions.node.split(".")[0]<22) { console.error("System Node 22+ required; found " + process.version); process.exit(1); }'
check_erp_checkout "$repo"
verify_reviewed_release_sql() {
  local digest file actual
  while read -r digest file; do
    actual=$(git -c safe.directory="$repo" -C "$repo" cat-file blob "$sha:migrations/$file" |
      python3 -I -c 'import hashlib,sys; print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest())')
    if [[ "$actual" != "$digest" ]]; then
      printf 'Reviewed migration digest differs: %s\n' "$file" >&2
      return 1
    fi
  done <<'REVIEWED_SQL'
f03b7d3ed99e8f86b9e56be8c62513e7a723a928d2e253626b0e292a0caaefea 2026-12-02-collector-automation.sql
692ca298c050a524828bed775535e6fc5ce91c859fb39a67fee731aaab7943bd 2026-12-02-mikrotik-agent-operations.sql
1509b201cfc7f3c143859916328a73829a0e2a0e1ec14c75f4751dcaaf6dd53a 2026-12-03-vpn-node-registry.sql
1e7654fa6130a887a6b93b89402fa19451825e44b921ea2229dc7705252f9c1c 2026-12-03-vpn-node-authorities.sql
4d9961ddc31c370938d5794ac635b8a16be60272352bd0896fdb4358b96ab025 2026-12-10-router-verification-clock.sql
73183a55097fe53a1e9d6e5d8565700fae0f1004d208950d7e737b5e7215fe0a 2026-12-06-unified-configuration.sql
619358acdd4cd8c4ca77fd7420d7b3d5ea480ef4a2bf2f54f91b5f44effa9017 2026-12-12-commercial-licenses.sql
96456eeeebeb50b621edebf91fa9b3995ca2a42659840e3d42b32a32e000d3a7 0102_zero_code_master_studio.sql
dbbc26c62a0165a5eaabe6e1f7486b2702fc8b1c5e28f1d16830852a262601ff 2026-12-13-zero-code-page-inspector.sql
e3e8b55bf70b8230c56785a93b8c66988e8f4d4e94f6667cf151f68dd3147276 2026-12-20-bkash-tokenized-v2.sql
4003806b7ec7336e624be3fb0c1008bd146f5152ceec6b6177ca433ab7000b29 2026-12-20-bkash-v2-credential-controls.sql
bb977952bbe5072c5443bd8684974baebd49cefcaca28f371cd9f780a288173e 2026-12-20-payment-suite.sql
3885174be1d0506119c6e0d164f17aef203ef9a0595dd221a71520d46a86dd7a 2026-12-22-worker-reliability.sql
246ae97c375bd5bb96d397a92e69c7c56a2b37d670183823e92fa94ff970959d 2026-12-22-client-request-workflow.sql
d6804c9b34c37f0e79af79885f7038987c8c65e0b27a4acf946b9373ea9a68bb 2026-12-22-left-client-recovery-workflow.sql
REVIEWED_SQL
}
stage="verifying reviewed migration digests"
# Reject changed or absent reviewed SQL before replacing any installed tools.
verify_reviewed_release_sql
# The first owner-invoked pinned installation enrolls the reviewed default.
# A later installer may verify the anchor but may never replace its contents.
design_dir=/usr/local/share/jupiter-owner-design
install -d -o root -g root -m 0755 "$design_dir"
design_anchor=$design_dir/approved.sha256
if [[ ! -e $design_anchor && ! -L $design_anchor ]]; then
  digest=$(owner_design_fingerprint "$repo" "$sha")
  temp=$(mktemp "$design_dir/approval.XXXXXXXX")
  printf '%s\n' "$digest" > "$temp"
  chmod 0444 "$temp"
  ln -- "$temp" "$design_anchor" || { rm -f -- "$temp"; exit 1; }
  rm -f -- "$temp"
fi
[[ $(stat -c '%u:%g:%a' "$design_anchor") == 0:0:444 ]]
verify_owner_design "$design_anchor" "$repo" "$sha"
install -d -m 0755 "$lib"
install -d -m 0700 "$etc"
exec 9>"$etc/install.lock"
flock -n 9 || { echo "Another Oracle installation is in progress" >&2; exit 1; }
stage="release credentials"
secret() {
  local name=$1 prompt=$2 pattern=$3 value
  if [[ -s "$etc/$name" ]]; then return; fi
  while true; do
    read -rsp "$prompt: " value </dev/tty || return 1
    echo >&2
    value=${value%$'\r'}
    [[ "$value" =~ $pattern ]] && break
    echo "Invalid $name. Paste it again, then press Enter." >&2
  done
  printf '%s' "$value" > "$etc/$name.new"
  chmod 0600 "$etc/$name.new"
  mv -fT "$etc/$name.new" "$etc/$name"
}
configure_cloudflare_account "$etc" "$account_id"
secret cloudflare-token "Cloudflare token (Worker publish and release preflight reads)" '^[a-zA-Z0-9_.-]{20,}$'
if [[ ! -f "$etc/github-read" ]]; then
  if GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false git -c credential.helper= ls-remote --exit-code https://github.com/jupiteronlinebd-oss/isp-erp.git refs/heads/main >/dev/null 2>&1; then
    install -m 0600 /dev/null "$etc/github-read"
  else
    secret github-read "GitHub repository contents read-only token" '^[a-zA-Z0-9_.-]{20,}$'
  fi
fi
printf 'f /run/lock/jupiter-oracle-release.lock 0644 root root -\n' | install -m 0644 /dev/stdin /etc/tmpfiles.d/jupiter-oracle-release.conf
systemd-tmpfiles --create /etc/tmpfiles.d/jupiter-oracle-release.conf
exec 8</run/lock/jupiter-oracle-release.lock
flock 8
stage="dedicated storage vault key"
# This runs only after owner-design verification and under the release lock.
# The helper reads remote metadata, preserves existing keys and never publishes.
CLOUDFLARE_API_TOKEN=$(cat "$etc/cloudflare-token") \
CLOUDFLARE_ACCOUNT_ID=$(cat "$etc/cloudflare-account") \
  python3 -I "$src/scripts/oracle-deploy/storage-vault.py" provision
stage="dedicated V2 encryption keys"
CLOUDFLARE_API_TOKEN=$(cat "$etc/cloudflare-token") \
CLOUDFLARE_ACCOUNT_ID=$(cat "$etc/cloudflare-account") \
  python3 -I "$src/scripts/oracle-deploy/bkash-v2-release-secrets.py" provision
stage="installing release tools"
echo "Oracle installer: installing release tools"
# The QA account creates its own virtual environment. Ubuntu ships ensurepip
# separately from the system interpreter.
if ! /usr/bin/python3 -I -c 'import venv, ensurepip' 2>/dev/null; then
  stage="installing Ubuntu python3-venv"
  apt-get -o DPkg::Lock::Timeout=120 update
  DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get -o DPkg::Lock::Timeout=120 install -y --no-install-recommends python3-venv
  /usr/bin/python3 -I -c 'import venv, ensurepip'
  stage="installing release tools"
fi
install -m 0644 "$src/scripts/oracle-auto-deploy.sh" "$lib/"
install -m 0644 "$src/scripts/oracle-deploy/design-gate.sh" "$lib/"
install -m 0644 "$src/scripts/oracle-deploy/repository.sh" "$lib/"
for file in preflight.py events.py regressions.py storage-vault.py bkash-v2-release-secrets.py release-identity.py; do install -m 0644 "$src/scripts/oracle-deploy/$file" "$lib/"; done
# This policy file is covered by the exact archive pin and installed only by root.
release_mode=$(cat "$src/scripts/oracle-deploy/release-mode")
[[ "$release_mode" == FULL_QA || "$release_mode" == BUILD_ONLY ]]
install -o root -g root -m 0644 "$src/scripts/oracle-deploy/release-mode" "$lib/release-mode"
install -m 0755 "$src/scripts/oracle-deploy/git-askpass.sh" "$lib/"
printf '%s\n' "$sha" | install -m 0644 /dev/stdin "$lib/baseline"
version=$(node -p 'require(process.argv[1]).packages["node_modules/wrangler"].version' "$src/package-lock.json")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
install -d -m 0755 "$lib/wrangler"
(umask 022; npm install --prefix "$lib/wrangler" --ignore-scripts --no-audit --no-fund --include=optional "wrangler@$version")
for user in jupiter-oracle-publish jupiter-oracle-qa jupiter-oracle-schema; do
  printf 'u %s - "ERP release service" /nonexistent /usr/sbin/nologin\n' "$user" | systemd-sysusers -
done
stage="installing the reviewed D1 migration bundle"
# Read the reviewed tools and SQL from the exact commit even when the bootstrap
# archive contains only the installer. The service never imports candidate code.
bundle="$lib/schema"
for file in scripts/collector-release-plan.py scripts/mikrotik/collector-vault.py scripts/oracle-deploy/migrate.py \
  migrations/2026-11-29-staff-session-d1-authority.sql migrations/2026-11-29-staff-passkey-recovery.sql migrations/2026-12-09-collector-host-control.sql \
  migrations/2026-12-02-collector-automation.sql migrations/2026-12-02-mikrotik-agent-operations.sql \
  migrations/2026-12-03-vpn-node-registry.sql migrations/2026-12-03-vpn-node-authorities.sql migrations/2026-12-10-router-verification-clock.sql migrations/2026-12-06-unified-configuration.sql \
  migrations/2026-12-12-commercial-licenses.sql migrations/0102_zero_code_master_studio.sql \
  migrations/2026-12-13-zero-code-page-inspector.sql migrations/2026-12-20-bkash-tokenized-v2.sql migrations/2026-12-20-bkash-v2-credential-controls.sql migrations/2026-12-20-payment-suite.sql \
  migrations/2026-12-22-worker-reliability.sql migrations/2026-12-22-client-request-workflow.sql \
  migrations/2026-12-22-left-client-recovery-workflow.sql; do
  install -d -m 0755 "$bundle" "$bundle/scripts" "$bundle/$(dirname "$file")"
  git -c safe.directory="$repo" -C "$repo" cat-file blob "$sha:$file" > "$bundle/$file.new"
  chmod 0644 "$bundle/$file.new"
  mv -fT "$bundle/$file.new" "$bundle/$file"
done
if [[ ! -e "$etc/schema-backup-key" ]]; then
  python3 -I -c 'import secrets; print(secrets.token_hex(32))' > "$etc/schema-backup-key.new"
  chmod 0600 "$etc/schema-backup-key.new"
  mv -T "$etc/schema-backup-key.new" "$etc/schema-backup-key"
fi
[[ ! -L "$etc/schema-backup-key" && $(stat -c '%u:%a:%s' "$etc/schema-backup-key") == 0:600:65 ]]
install -m 0644 "$src"/scripts/oracle-deploy/*.service "$src"/scripts/oracle-deploy/*.timer /etc/systemd/system/
if [[ -e "$etc/d1-migration-token" ]]; then
  [[ ! -L "$etc/d1-migration-token" && -s "$etc/d1-migration-token" && $(stat -c '%u:%a' "$etc/d1-migration-token") == 0:600 ]]
  sed -i 's@^LoadCredential=token:/etc/jupiter-oracle-deploy/cloudflare-token$@LoadCredential=token:/etc/jupiter-oracle-deploy/d1-migration-token@' /etc/systemd/system/jupiter-oracle-schema.service
fi
if ! command -v gpg >/dev/null; then
  apt-get -o DPkg::Lock::Timeout=120 update
  DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get -o DPkg::Lock::Timeout=120 install -y --no-install-recommends gnupg
fi
install -m 0644 "$src/scripts/oracle-deploy/70-jupiter-oracle-deploy.rules" /etc/polkit-1/rules.d/
stage="collector host permissions"
(umask 022; python3 -I "$src/scripts/mikrotik/collector-node.py" --prepare https://erp.jupiterbd.net)
if [[ -s /etc/jupiter-collector-bridge/bridge.json ]]; then
  install -m 0644 "$src/scripts/mikrotik/collector-notification-bridge.mjs" /usr/local/lib/jupiter-collector-node/
  install -m 0644 "$src/scripts/mikrotik/jupiter-collector-bridge.service" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now jupiter-collector-bridge.service
fi
if [[ -s /etc/jupiter-collector-vault/vault.json ]]; then
  (umask 022; bash "$src/scripts/mikrotik/install-collector-vault.sh")
fi
systemctl daemon-reload
# On first installation, use the owner's existing checkout identity to fast-forward
# main only after this precise revision passes the same isolated Linux tests.
owner=${SUDO_USER:?Run the bootstrap with sudo from the owner checkout}
owner_git() { runuser -u "$owner" -- git -C "$repo" "$@"; }
stage="checking main with the checkout owner's Git credentials"
# FETCH_HEAD is shared with unrelated fetches in this checkout. Keep the
# installer snapshot in its own ref under the release lock, then compare only
# the resolved commit ID. Do not read or overwrite the owner's FETCH_HEAD.
main_ref=refs/jupiter-oracle-installer/main
if ! owner_git fetch --no-tags --no-recurse-submodules --no-write-fetch-head origin \
    "+refs/heads/main:$main_ref"; then
  echo "Cannot fetch main for the installer; no ancestry decision was made." >&2
  exit 1
fi
if ! main_commit=$(owner_git rev-parse --verify "$main_ref^{commit}") ||
    [[ ! $main_commit =~ ^[0-9a-f]{40}$ ]]; then
  echo "Cannot resolve the fetched main commit for the installer." >&2
  exit 1
fi
if owner_git merge-base --is-ancestor "$sha" "$main_commit"; then
  : # The pinned candidate is already on main.
else
  ancestry_status=$?
  if (( ancestry_status != 1 )); then
    echo "Cannot verify candidate ancestry against fetched main (Git exit $ancestry_status)." >&2
    exit 1
  fi
  if owner_git merge-base --is-ancestor "$main_commit" "$sha"; then
    : # Qualify before fast-forwarding main to the pinned candidate.
  else
    ancestry_status=$?
    if (( ancestry_status == 1 )); then
      echo "main diverged; merge and qualify its new head" >&2
    else
      echo "Cannot verify main ancestry against the candidate (Git exit $ancestry_status)." >&2
    fi
    exit 1
  fi
  install -d -m 0755 -o jupiter-oracle-publish -g jupiter-oracle-publish /var/lib/jupiter-oracle-publish
  pub=/var/lib/jupiter-oracle-publish
  for marker in request bootstrap; do
    printf '%s\n' "$sha" | runuser -u jupiter-oracle-publish -- tee "$pub/$marker" >/dev/null
    runuser -u jupiter-oracle-publish -- chmod 0644 "$pub/$marker"
  done
  trap 'runuser -u jupiter-oracle-publish -- rm -f -- "$pub/bootstrap"' EXIT
  stage="Oracle QA (jupiter-oracle-qa.service)"
  echo "Oracle installer: running Linux QA for $sha"
  systemctl start jupiter-oracle-qa.service
  [[ "$(cat /var/lib/jupiter-oracle-qa/qualified)" == "$sha" ]]
  stage="fast-forward push to main"
  owner_git push origin "$sha:refs/heads/main"
  runuser -u jupiter-oracle-publish -- rm -f -- "$pub/bootstrap"
  trap - EXIT
fi
flock -u 8
stage="timer activation"
systemctl enable --now jupiter-oracle-deploy.timer
systemctl is-active --quiet jupiter-oracle-deploy.timer
echo "Oracle timer active. Pair this host in Network > Ubuntu Collector using the printed ID."
