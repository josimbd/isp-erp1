#!/usr/bin/env bash
# Run as the Oracle checkout owner after verifying this script against the reviewed Git blob.
# Usage: bash oracle-owner-release.sh MODE COMMIT DESIGN_SHA256 ARCHIVE_SHA256 [--approved-design PRIOR_COMMIT PRIOR_DESIGN_SHA256] ALLOWED_LIVE_SHA...
set -euo pipefail
export GIT_NO_REPLACE_OBJECTS=1 GIT_ALLOW_PROTOCOL=https:ssh
if (( $# < 5 )); then
  echo 'Usage: bash oracle-owner-release.sh --verify|APPROVE_AND_DEPLOY COMMIT DESIGN_SHA256 ARCHIVE_SHA256 [--approved-design PRIOR_COMMIT PRIOR_DESIGN_SHA256] ALLOWED_LIVE_SHA...' >&2
  exit 2
fi
mode=$1
commit=$2
expected=$3
archive=$4
shift 4
approved_commit=
approved_design=
if [[ $1 == --approved-design ]]; then
  if (( $# < 4 )) || [[ ! $2 =~ ^[a-f0-9]{40}$ || ! $3 =~ ^[a-f0-9]{64}$ || $2 == "$commit" ]]; then
    echo 'Expected a reviewed predecessor commit, its design SHA-256, and an allowed live commit.' >&2
    exit 2
  fi
  approved_commit=$2
  approved_design=$3
  shift 3
fi
allowed_live=("$@")
if [[ ( $mode != --verify && $mode != APPROVE_AND_DEPLOY ) || ! $commit =~ ^[a-f0-9]{40}$ ||
      ! $expected =~ ^[a-f0-9]{64}$ || ! $archive =~ ^[a-f0-9]{64}$ ]]; then
  echo 'Invalid release mode, commit or SHA-256 pin.' >&2
  exit 2
fi
for prior in "${allowed_live[@]}"; do
  [[ $prior =~ ^[a-f0-9]{40}$ ]] || { echo 'Invalid prior live commit.' >&2; exit 2; }
done
[[ $EUID != 0 ]] || { echo 'Use the checkout owner account. Privileged steps invoke sudo.' >&2; exit 1; }
cd /opt/jupiterbd/isp-erp
. /usr/local/lib/jupiter-oracle-deploy/repository.sh
check_erp_checkout "$PWD"
git fetch --no-tags --no-recurse-submodules origin refs/heads/main
[[ $(git rev-parse --verify 'FETCH_HEAD^{commit}') == "$commit" ]] || {
  echo 'origin/main has moved. Stop and review the new release.' >&2; exit 1;
}
# A previously approved design can be newer or older than the published Worker.
# Check both histories without adding the approved design to the allowed live releases.
predecessors=("${allowed_live[@]}")
if [[ -n $approved_commit ]]; then predecessors+=("$approved_commit"); fi
for prior in "${predecessors[@]}"; do
  if ! git merge-base --is-ancestor "$prior" "$commit" 2>/dev/null &&
     [[ $(git rev-parse --is-shallow-repository) == true ]]; then
    git fetch --no-tags --no-recurse-submodules --deepen=128 origin refs/heads/main
    [[ $(git rev-parse --verify 'FETCH_HEAD^{commit}') == "$commit" ]]
  fi
  git merge-base --is-ancestor "$prior" "$commit" || {
    echo "Cannot prove reviewed ancestor $prior on current main." >&2; exit 1;
  }
done
[[ $(owner_design_fingerprint "$PWD" "$commit") == "$expected" ]]
launcher=$(git rev-parse "$commit:scripts/oracle-pinned-release.sh")
[[ $launcher == d5257f0fad52c99cc13a2c0742d55eab9bfa6028 ]]
sum=$(git cat-file blob "$launcher" | sha256sum)
[[ ${sum%% *} == 38520b90846e9d237523853e1e6f8b1ed176892db7641531a284948daf2a869c ]]
launch() {
  git cat-file blob "$launcher" | bash -s -- "$commit" "$archive" 4cef4754dcb4078128b3ce8bc10269a8 "$1"
}
main_sha() { git ls-remote --exit-code origin refs/heads/main | awk '$2 == "refs/heads/main" {print $1}'; }
live_sha() {
  curl --proto '=https' --silent --show-error --max-time 20 --dump-header - --output /dev/null \
    -H 'Cache-Control: no-cache' https://erp.jupiterbd.net/api/dashboard |
    tr -d '\r' | awk '/^HTTP\//{code=$2;sha=""} tolower($1)=="x-jupiter-release-sha:"{sha=$2} END{if(code ~ /^[23][0-9][0-9]$/ || code==401 || code==403) print sha}'
}
recovery_check() {
  local helper_digest
  helper_digest=$(git cat-file blob "$commit:scripts/oracle-deploy/release-identity.py" | sha256sum) || return 1
  [[ ${helper_digest%% *} == 327cf4cca101f79612c71a810f2db5045af6521a2f260a795099ff0c086ca167 ]] || return 1
  git cat-file blob "$commit:scripts/oracle-deploy/release-identity.py" | sudo /usr/bin/python3 -I - "$1" "$commit"
}
launch --verify
live=$(live_sha)
recovery=false
if [[ -z $live ]]; then
  [[ $approved_commit == 4a39a5cc128ae579d8d8b2d9933ff64386764c20 &&
     $approved_design == 4a44a0ccf811811b94fa8fd9e0bbdb42a8fdc4f4bddbdb22264bffdbb0fea53a ]]
  git merge-base --is-ancestor 4523266bf5f781a547ff563d2da6a5da095503f3 "$commit"
  [[ " ${allowed_live[*]} " == *" 6d10927cd9debb23ad8d3b3e5d237117c017a420 "* ]]
  live=$(recovery_check --check-root)
  [[ $live == cf:3f1ae070-fe36-4fb1-81b1-9ae940929fc6 ]]
  recovery=true
fi
known_live=false
for prior in "$commit" "${allowed_live[@]}"; do
  if [[ $prior == "$live" ]]; then known_live=true; break; fi
done
if [[ $known_live != true && $recovery != true ]]; then
  echo 'Production is on a different release. Review its approval before proceeding.' >&2; exit 1
fi
previous_design_commit=${approved_commit:-$live}
old=$(owner_design_fingerprint "$PWD" "$previous_design_commit")
[[ $old =~ ^[a-f0-9]{64}$ ]]
if [[ -n $approved_commit && $old != "$approved_design" ]]; then
  echo 'Prior design fingerprint does not match its reviewed commit.' >&2
  exit 1
fi
printf 'Prior design %s at %s\n' "$old" "$previous_design_commit"
printf 'Production %s\nCandidate  %s\nDesign     %s\n' "$live" "$commit" "$expected"
[[ $mode == APPROVE_AND_DEPLOY ]] || { echo 'Verification complete.'; exit 0; }
# Query the latest main push run of the required workflow for this exact SHA.
# Activation must stop before touching systemd or the anchor if GitHub is unavailable.
curl --fail --silent --show-error --proto '=https' --max-time 30 \
  -H 'Accept: application/vnd.github+json' -H 'X-GitHub-Api-Version: 2022-11-28' \
  "https://api.github.com/repos/jupiteronlinebd-oss/isp-erp/actions/workflows/fast-erp-checks.yml/runs?event=push&branch=main&head_sha=$commit&per_page=1" |
python3 -I -c '
import json, sys
runs = json.load(sys.stdin)["workflow_runs"]
if not runs:
    raise SystemExit("No main push CI run exists for this release.")
run = runs[0]
if (run.get("head_sha") != sys.argv[1] or run.get("event") != "push" or
        run.get("head_branch") != "main" or run.get("path") != ".github/workflows/fast-erp-checks.yml"):
    raise SystemExit("Release held: GitHub returned a different run.")
if run.get("status") != "completed" or run.get("conclusion") != "success":
    state = run.get("conclusion") or run.get("status") or "unknown"
    link = run.get("html_url", "")
    raise SystemExit(f"Release held ({state}). Run this command again after CI passes: {link}")
print("Main push CI passed:", run["html_url"])
' "$commit"
[[ $(main_sha) == "$commit" ]]
if [[ $recovery == true ]]; then
  [[ "$(recovery_check --arm)" == "$live" ]]
fi
owner_current_identity() {
  local current
  current=$(live_sha) || return 1
  if [[ -z $current && $recovery == true ]]; then
    current=$(recovery_check --check-armed-root) || return 1
  fi
  printf '%s\n' "$current"
}
# Pause scheduled starts while authorizing the new design and refreshing installed tools.
# The canonical installer enables its timer after installing the verified migration bundle.
umask 077
activation_log=$(mktemp)
was_active=false
cleanup() {
  rm -f -- "$activation_log"
  if [[ $was_active == true ]] && ! systemctl is-active --quiet jupiter-oracle-deploy.timer; then
    sudo systemctl start jupiter-oracle-deploy.timer
  fi
}
trap cleanup EXIT
if systemctl is-active --quiet jupiter-oracle-deploy.timer; then
  was_active=true
  sudo systemctl stop jupiter-oracle-deploy.timer
fi
sudo /bin/bash -euc '
  umask 077
  exec 8</run/lock/jupiter-oracle-release.lock
  flock -x -w 90 8
  cd /usr/local/share/jupiter-owner-design
  exec 9<.
  flock -x 9
  a=approved.sha256
  [[ ! -L /usr/local/share/jupiter-owner-design && $(stat -c "%u:%g:%a" .) == 0:0:755 &&
     -f $a && ! -L $a && $(stat -c "%u:%g:%a" "$a") == 0:0:444 ]]
  current=$(cat -- "$a")
  [[ $current != "$2" ]] || exit 0
  [[ $current == "$1" ]] || { echo "Unexpected prior approval. Review the host before retrying." >&2; exit 1; }
  tmp=$(mktemp .approval.XXXXXXXX)
  trap '\''rm -f -- "$tmp"'\'' EXIT
  printf "%s\n" "$2" > "$tmp"
  chmod 0444 "$tmp"
  logger -t jupiter-owner-design -- "Owner approved ERP Customizer for $3 from $1 (design at $4) to $2"
  mv -fT -- "$tmp" "$a"
' approve-studio "$old" "$expected" "$commit" "$previous_design_commit"
[[ $(main_sha) == "$commit" ]]
if ! launch --activate 2>&1 | tee "$activation_log"; then
  # A timer that already tried this SHA before approval can exit successfully without running QA.
  # Retry only this no-op, after a successful pinned install and before schema or publication began.
  python3 -I - "$activation_log" "$commit" <<'CHECK_INSTALL_RECEIPT'
import json, sys
receipt = None
with open(sys.argv[1], encoding="utf-8", errors="replace") as log:
    for line in log:
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if isinstance(event, dict) and event.get("sourceCommit") == sys.argv[2]:
            receipt = event
if (not receipt or receipt.get("code") != "canonical_deploy_request_completed"
        or receipt.get("installerExitCode") != 0 or receipt.get("deployServiceExitCode") != 0):
    raise SystemExit("Pinned installer or deployment service failed. Inspect its journal.")
CHECK_INSTALL_RECEIPT
  pub=/var/lib/jupiter-oracle-publish
  [[ $(main_sha) == "$commit" && $(owner_current_identity) == "$live" &&
     $(sudo cat "$pub/attempt") == "$commit" && $(sudo cat "$pub/request") == "$commit" &&
     $(sudo cat /var/lib/jupiter-oracle-qa/qualified 2>/dev/null || true) != "$commit" ]]
  sudo test ! -e "$pub/submitting"
  sudo test ! -e "$pub/recheck"
  sudo test ! -e /var/lib/jupiter-oracle-schema/submitting.json
  sudo systemctl start jupiter-oracle-deploy-now.service
fi
[[ $(cat /usr/local/share/jupiter-owner-design/approved.sha256) == "$expected" &&
   $(sudo cat /var/lib/jupiter-oracle-qa/qualified) == "$commit" &&
   $(sudo cat /var/lib/jupiter-oracle-publish/deployed) == "$commit" && $(live_sha) == "$commit" ]]
if [[ $recovery == true ]]; then recovery_check --consume; fi
printf 'Verified Oracle build qualification, migration/publisher completion and live Worker %s.\n' "$commit"

