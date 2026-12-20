#!/usr/bin/env bash
# One-time handoff on the existing approved runner. No root shell, no credential reads.
set -euo pipefail
[[ "${GITHUB_REF}" == refs/heads/main ]]
exec 9</run/lock/jupiter-oracle-release.lock
flock -x -w 180 9
units=(jupiter-oracle-deploy.service jupiter-oracle-deploy-now.service jupiter-oracle-schema.service)
for unit in "${units[@]}" jupiter-oracle-qa.service; do
  state=$(systemctl show "$unit" -p ActiveState --value)
  [[ "$state" == inactive || "$state" == failed ]] || { echo "Active Oracle operation: $unit"; exit 1; }
done
# A disabled timer alone does not fence the existing manual Deploy Now service.
# Use only ordinary pre-authorized noninteractive sudo, never escalate through CI.
test ! -e /etc/jupiter-oracle-deploy/reenable-retired-publisher
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
printf '[Unit]\nConditionPathExists=/etc/jupiter-oracle-deploy/reenable-retired-publisher\n' > "$tmp"
sudo -n systemctl disable --now jupiter-oracle-deploy.timer
for unit in "${units[@]}"; do
  sudo -n install -D -o root -g root -m 0644 "$tmp" "/etc/systemd/system/$unit.d/99-github-publisher-retired.conf"
done
sudo -n systemctl daemon-reload
for unit in "${units[@]}"; do
  cmp -s "$tmp" "/etc/systemd/system/$unit.d/99-github-publisher-retired.conf"
  systemctl show "$unit" -p DropInPaths --value | grep -Fq "99-github-publisher-retired.conf"
  state=$(systemctl show "$unit" -p ActiveState --value)
  [[ "$state" == inactive || "$state" == failed ]]
done
[[ "$(systemctl is-enabled jupiter-oracle-deploy.timer || true)" == disabled ]]
[[ "$(systemctl is-active jupiter-oracle-deploy.timer || true)" == inactive ]]
# Record a durable, auditable owner-authorized cutover on the GitHub repository.
# Only this main-branch job has deployments:write.
id=$(gh api -X POST "repos/$GITHUB_REPOSITORY/deployments" --input <(printf '{"ref":"%s","environment":"github-publisher-cutover-v1","auto_merge":false,"required_contexts":[],"description":"Oracle release services retired under single-publisher lock"}' "$GITHUB_SHA") --jq .id)
gh api -X POST "repos/$GITHUB_REPOSITORY/deployments/$id/statuses" -f state=success -f description='Retired: timer disabled and all three service drop-ins verified' -f log_url="https://github.com/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" >/dev/null
echo "Oracle publisher retirement verified; GitHub cutover receipt $id"
