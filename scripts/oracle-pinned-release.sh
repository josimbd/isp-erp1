#!/usr/bin/env bash
# Run from the checkout owner's Oracle account. Default mode only verifies the pins.
(
set -euo pipefail
umask 077
[[ $# -ge 3 && $# -le 4 ]] || { echo "Usage: bash script COMMIT ARCHIVE_SHA256 ACCOUNT_ID [--verify|--activate]" >&2; exit 2; }
sha=$1
archive=$2
account=$3
mode=${4:---verify}
[[ $sha =~ ^[0-9a-f]{40}$ && $archive =~ ^[0-9a-f]{64}$ && $account =~ ^[0-9a-f]{32}$ && ( $mode == --verify || $mode == --activate ) ]] || { echo "Invalid release arguments." >&2; exit 2; }
# Separately reviewed privileged helper. A helper revision requires a new review.
helper=e4163172de4ada96a2de2cedf5844e7009cc373875e42e6fbdf3a3b90e96b66d
repo=/opt/jupiterbd/isp-erp
[[ $EUID != 0 ]] || { echo "Run as the checkout owner, without sudo. The activation step calls sudo itself." >&2; exit 1; }
wait_for_release_slot() {
  local attempt unit state
  for ((attempt=0; attempt<=30; attempt++)); do
    for unit in jupiter-oracle-qa.service jupiter-oracle-schema.service jupiter-oracle-deploy-now.service; do
      state=$(systemctl show "$unit" --property=ActiveState --value) || return 1
      case "$state" in inactive|failed) ;; *) echo "$unit is $state. No activation was started." >&2; return 1 ;; esac
    done
    state=$(systemctl show jupiter-oracle-deploy.service --property=ActiveState --value) || return 1
    case "$state" in
      inactive) return 0 ;;
      failed) if ((attempt == 0)); then return 0; fi
              echo "The timer-triggered service failed while waiting. Inspect its journal." >&2; return 1 ;;
      activating|active|deactivating) ;;
      *) echo "Unexpected deployment service state: $state. No activation was started." >&2; return 1 ;;
    esac
    if ((attempt == 0)); then echo "Deployment service is busy. Waiting up to 90 seconds without starting or stopping any service."; fi
    if ((attempt < 30)); then sleep 3; fi
  done
  echo "Deployment service is still busy. No activation was started. Inspect its journal." >&2
  return 1
}
cd "$repo"
url=$(git remote get-url --all origin)
case "${url%.git}" in
 https://github.com/jupiteronlinebd-oss/isp-erp|git@github.com:jupiteronlinebd-oss/isp-erp|github.com:jupiteronlinebd-oss/isp-erp|ssh://git@github.com/jupiteronlinebd-oss/isp-erp|ssh://git@github.com:22/jupiteronlinebd-oss/isp-erp|ssh://github.com/jupiteronlinebd-oss/isp-erp|ssh://github.com:22/jupiteronlinebd-oss/isp-erp) ;;
 *) echo "Unexpected repository origin. Stopped." >&2; exit 1 ;;
esac
# The calling command fetches and checks the advertised candidate branch.
[[ $(git rev-parse --verify "$sha^{commit}") == "$sha" ]] || { echo "Pinned commit is missing."; exit 1; }
git fetch --no-tags origin refs/heads/main
main=$(git rev-parse FETCH_HEAD)
if ! git merge-base --is-ancestor "$main" "$sha" && [[ $(git rev-parse --is-shallow-repository) == true ]]; then
  git fetch --deepen=128 --no-tags origin "$sha" refs/heads/main
  git fetch --no-tags origin refs/heads/main
  main=$(git rev-parse FETCH_HEAD)
fi
git merge-base --is-ancestor "$main" "$sha" || { echo "Cannot prove that this candidate contains current main. Stopped." >&2; exit 1; }
t=$(mktemp -d)
trap 'rm -f -- "$t/helper.py" "$t/source.tar"; rmdir -- "$t"' EXIT
git cat-file blob "$sha:scripts/oracle-deploy/activate-reviewed.py" > "$t/helper.py"
git -c core.autocrlf=false -c core.eol=lf -c tar.umask=0000 archive --format=tar --output="$t/source.tar" "$sha" -- scripts/oracle-deploy scripts/oracle-auto-deploy.sh scripts/collector-release-plan.py scripts/mikrotik package-lock.json tools/router-tunnel-host
(cd "$t"; printf '%s  %s\n' "$helper" helper.py "$archive" source.tar | sha256sum -c -)
echo "Pinned source verified: $sha"
[[ $mode == --activate ]] || { echo "Verification only. No installer, QA or publisher was started."; exit 0; }
wait_for_release_slot
live_sha() {
  curl --proto '=https' -sS --max-time 20 -H 'Cache-Control: no-cache' -D - -o /dev/null https://erp.jupiterbd.net/api/dashboard |
    tr -d '\r' | awk '/^HTTP\//{code=$2; sha=""} tolower($1)=="x-jupiter-release-sha:"{sha=$2} END{if(code ~ /^[23][0-9][0-9]$/ || code==401 || code==403) print sha}'
}
recovery_check() {
  local helper_digest
  helper_digest=$(git cat-file blob "$sha:scripts/oracle-deploy/release-identity.py" | sha256sum) || return 1
  [[ ${helper_digest%% *} == 3f04975f7135f0d5bc79222e62d5205fb6f6273a069d7e80601c1cc1cfc23b65 ]] || return 1
  git cat-file blob "$sha:scripts/oracle-deploy/release-identity.py" | sudo /usr/bin/python3 -I - "$1" "$sha"
}
live=$(live_sha)
if [[ -z $live ]]; then
  live=$(recovery_check --check-armed-root)
  [[ $live == cf:adb19b2c-a234-42d0-aed6-6b83757cbb5d ]]
else
  [[ $live =~ ^[0-9a-f]{40}$ ]] || { echo "A valid live release header is unavailable. Stopped." >&2; exit 1; }
fi
if [[ $live != "$sha" ]]; then
  # Copy into a fresh root-owned directory and recheck both bytes before execution.
  sudo /bin/bash -c '
    set -euo pipefail
    umask 077
    d=$(/usr/bin/mktemp -d /var/tmp/jupiter-pinned.XXXXXXXX)
    cleanup(){ /usr/bin/rm -f -- "$d/helper.py" "$d/source.tar"; /usr/bin/rmdir -- "$d"; }
    trap cleanup EXIT
    /usr/bin/install -m 0600 -- "$1/helper.py" "$d/helper.py"
    /usr/bin/install -m 0600 -- "$1/source.tar" "$d/source.tar"
    cd "$d"
    printf "%s  %s\n" "$2" helper.py "$3" source.tar | /usr/bin/sha256sum -c -
    /usr/bin/python3 -I -B "$d/helper.py" --commit "$4" --archive "$d/source.tar" --archive-sha256 "$3" --account-id "$5"
  ' pinned-oracle "$t" "$helper" "$archive" "$sha" "$account"
else
  echo "This version is already live. Skipping activation and checking its receipts."
fi
qualified=$(sudo cat /var/lib/jupiter-oracle-qa/qualified)
deployed=$(sudo cat /var/lib/jupiter-oracle-publish/deployed)
live=$(live_sha)
printf 'Expected %s\nQualified %s\nDeployed %s\nLive %s\n' "$sha" "$qualified" "$deployed" "$live"
[[ $qualified == "$sha" && $deployed == "$sha" && $live == "$sha" ]] || { echo "Receipts do not match. Inspect the journal before any retry." >&2; exit 1; }
echo "Verified Oracle QA, publisher receipt and production header."
)
