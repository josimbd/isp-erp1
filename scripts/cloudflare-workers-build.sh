#!/usr/bin/env bash
# Cloudflare Workers Builds: offline test/build only. No deployment or migrations.
# Initial connected Workers Builds validation; version upload only (not production activation).
# Test entrypoints reused from the reviewed github-ubuntu-deploy and fast-erp-checks workflows.
# Keep this list aligned with the existing workflow gates.
set -Eeuo pipefail
cd "$(dirname "$0")/.."
release_sha="$(git rev-parse HEAD)"
if [[ ! "$release_sha" =~ ^[0-9a-f]{40}$ ]] || [[ -n "${WORKERS_CI_COMMIT_SHA:-}" && "$WORKERS_CI_COMMIT_SHA" != "$release_sha" ]]; then
  echo "Release SHA missing or mismatched; refusing to build."
  exit 1
fi
export VITE_JUPITERBD_RELEASE_SHA="$release_sha"
echo "Checking ERP release $release_sha"
node --version
python3 --version
node -e 'if(Number(process.versions.node.split(".")[0])!==22)throw Error("Node 22 required")'
npm install --include=optional --no-audit --no-fund
npm install --no-save --package-lock=false --ignore-scripts playwright@1.62.1
# Managed Workers Builds cannot sudo/su to install OS packages.
# Download the pinned headless browser as the current user; keep the browser test mandatory.
npx playwright install --only-shell chromium

npm run typecheck
node scripts/test-international-foundation.mjs
node scripts/test-tenant-first-installation.mjs
node scripts/test-export-clean-source.mjs
node scripts/test-tenant-installation-preflight.mjs
npm run test:appearance
npm run test:hrm-weekly-off
node scripts/test-hrm-cumulative-attendance.mjs
node scripts/test-shared-browser-kiosk.mjs
node scripts/test-central-overview.cjs
npm run test:hrm-login-geofence
npm run test:hrm-staff-audit
python3 scripts/test-customer-connection-queue.py
python3 scripts/test-pppoe-control-bridge.py
python3 scripts/test-jos-r5-pppoe-control.py
python3 scripts/test-mikrotik-pppoe-agent-migration.py
node --experimental-vm-modules scripts/test-customer-scheduler.mjs
python3 scripts/test-storage-kyc-preservation.py
python3 scripts/test-manual-invoice-inactive.py
python3 scripts/test-olt-router-discovery.py
python3 scripts/test-olt-four-vendor-profiles.py
python3 scripts/test-payment-settlement.py
node scripts/test-personal-mfs-evidence.mjs
python3 scripts/test-network-discovery-switch-fifo.py
node scripts/test-router-agent-schema-compat.mjs
node scripts/test-customer-monitoring-freshness.mjs
node scripts/test-traffic-graph-gaps.cjs
node scripts/test-pppoe-agent-online-duration.mjs
node scripts/test-pppoe-accounting-customer-scope.mjs
node scripts/test-online-clients-monitoring.mjs
node scripts/test-monitoring-source-diagnostics.mjs
node --experimental-strip-types scripts/test-packet-loss-custom-targets.mjs
node scripts/test-client-presence-cards.mjs
node scripts/test-customer-connection-polling.mjs
node scripts/test-client-roster-ui.cjs
node scripts/test-billing-status-action.mjs
node scripts/test-connection-duration-clock.mjs
node scripts/test-daily-billing-preflight.mjs
node scripts/test-btrc-ha-kit.mjs
node scripts/test-local-archive-policy.mjs
node scripts/test-btrc-accounting-source-status.mjs
python3 scripts/test-client-billing-date-modes.py
node scripts/test-billing-proration.mjs
python3 scripts/test-nms-onu-pppoe-mapping.py
node --experimental-vm-modules scripts/test-staff-api-scope.mjs
node --experimental-vm-modules scripts/test-dashboard-scope.mjs
node --experimental-vm-modules scripts/test-billing-list-scope.mjs
node scripts/test-sms-preview.mjs
node scripts/test-sms-master-switch.mjs
node scripts/test-geofence-alert-sessions.mjs
node scripts/test-session-location-guard.mjs
node scripts/test-network-inventory-ssr.cjs
node scripts/test-network-location.cjs
node scripts/test-ipam-router-map.cjs
node scripts/test-route-error-boundary.cjs
node scripts/test-global-search.mjs
node scripts/test-support-assistant.mjs
node scripts/test-fiber-gis.mjs
node scripts/test-monitoring-profile.mjs
node scripts/test-expired-portal.cjs
node --experimental-vm-modules scripts/test-record-archive-scope.mjs
node --experimental-vm-modules scripts/test-customer-nid-documents.mjs
node --experimental-vm-modules scripts/test-customer-nid-form-actions.mjs
node --experimental-vm-modules --experimental-strip-types scripts/test-package-network-options.mjs
node scripts/test-pop-authorization.mjs
python3 scripts/test-pop-security.py
python3 scripts/test-pop-financial-scope.py
python3 scripts/test-customer-due-kpi.py
node --experimental-vm-modules scripts/test-customer-billing-settings.mjs
node scripts/test-invoice-editor.mjs
node scripts/test-pay-linked-invoice-scope.mjs
node scripts/test-approved-payment-receipt.mjs
python3 scripts/test-daily-collection-branch-scope.py
node scripts/test-storage-quota-guard.mjs
node scripts/test-oracle-governance.mjs
node scripts/test-nms-ingest-body.mjs
python3 scripts/test-nms-runtime-schema.py
python3 scripts/test-mobile-unified-login.py
node scripts/test-tenant-business-boundaries.mjs
node scripts/test-native-staff-passkey.mjs
# Commercial CRM uses the existing isolated control-plane schema and Worker.
node --check apps/control-plane/worker.mjs
python3 apps/control-plane/test_registry.py
node apps/control-plane/test-entitlements.mjs
node apps/control-plane/test-worker.mjs
node scripts/test-saas-paybill.mjs
node scripts/test-mobile-client-optional-data.mjs
node scripts/test-mobile-native-role-navigation.mjs
python3 scripts/test-mikrotik-service-state-schema.py
node --experimental-strip-types scripts/test-cloud-ip-log-report.mjs
node --experimental-strip-types scripts/test-cloud-ip-log-export.mjs
python3 scripts/test-cloud-ip-log-forwarder.py
python3 scripts/test-oracle-log-readonly-adapter.py
python3 scripts/test-oracle-mikrotik-api-config.py
python3 scripts/test-oracle-host.py
node scripts/test-oracle-host-installer.mjs
node scripts/test-oracle-setup-ui.cjs
node scripts/test-bill-receive-customizer.cjs
node scripts/test-mikrotik-router-records.cjs
node scripts/test-mikrotik-workspace.cjs
node scripts/test-mikrotik-api-profiles.cjs
node scripts/test-mikrotik-api-observations.cjs
node scripts/test-mikrotik-direct-operations.cjs
node scripts/test-mikrotik-pppoe-freeze.mjs
node scripts/test-owner-design.mjs
node scripts/test-collector-schedule-hook.mjs
node scripts/test-olt-switch-management.cjs
python3 scripts/test-olt-switch-collector.py
# Existing host assembly, persistent read receipts and control-plane regression gates.
python3 scripts/test-collector-node.py
node scripts/test-collector-host-control.cjs
python3 scripts/test-olt-collector-contract.py
node scripts/test-olt-onu-distance.mjs
python3 scripts/test-upstream-failover.py
python3 scripts/test-reseller-wallets.py
python3 scripts/test-inventory-pos.py
node scripts/test-field-dispatch.mjs
python3 scripts/test-accounting-journal.py
node scripts/test-installation-recovery.mjs
node scripts/test-router-agent-upgrade.mjs
node scripts/test-mikrotik-frozen-v7.mjs
node scripts/test-mikrotik-frozen-ingest.mjs
node scripts/test-command-center-v3.mjs
node scripts/test-release-sha-header.mjs
node scripts/test-customer-audit-legacy.mjs
node scripts/test-billing-pay-prefill.mjs
node scripts/test-bill-advance.mjs
node --experimental-vm-modules scripts/test-staff-list-layout.mjs
node scripts/test-jupiter-reference-ui.mjs
node scripts/test-new-client-reference-fields.mjs
node scripts/test-kyc-document-detection.mjs
node scripts/test-month-end-inactivity.mjs
python3 -B scripts/test-development-qa.py
node scripts/test-ai-operations-policy.mjs
node scripts/test-ai-operations-settings.mjs
node scripts/test-ai-operations-task-report.mjs
python3 -B scripts/test-collector-activity-ledger.py
python3 -B tools/oracle-receiver/test_operations_tasks.py
python3 -B scripts/test-oracle-recovery-storage-preflight.py
python3 -B scripts/test-portable-installer.py
python3 -B scripts/test-portable-update.py
python3 -B scripts/test-portable-update-transaction.py
node scripts/test-server-console.mjs
node scripts/test-backup-mirror-restore.mjs backup
node scripts/test-backup-mirror-restore.mjs restore
node scripts/test-backup-isolated-r2-drill.mjs backup
node scripts/test-backup-isolated-r2-drill.mjs restore
node scripts/test-storage-backup-handoff.mjs backup
node scripts/test-storage-backup-handoff.mjs readback
node scripts/test-storage-backup-native-mirror.mjs
node scripts/test-storage-backup-native-archive.mjs verify
node scripts/test-storage-backup-native-archive.mjs restore-preview
node scripts/test-storage-backup-native-archive.mjs publish
node scripts/test-installation-recovery.mjs backup
node scripts/test-installation-recovery.mjs restore
# Cloudflare Ubuntu 24.04 has no root access and omits Chromium shared libraries.
# Fetch authenticated Ubuntu packages into a temporary user-owned directory.
# Do not install host packages, relax APT authentication, or skip visual tests.
(
  set -Eeuo pipefail
  . /etc/os-release
  if [[ "$ID" != ubuntu || "$VERSION_ID" != 24.04 || "$(dpkg --print-architecture)" != amd64 ]]; then
    echo "Unsupported Workers Builds browser environment; review rootless dependencies." >&2
    exit 1
  fi
  browser_deps="$(mktemp -d)"
  trap 'rm -rf -- "$browser_deps"' EXIT
  mkdir -p "$browser_deps"/{lists/partial,archives/partial,downloads,root,empty-conf.d,font-cache}
  test -r /usr/share/keyrings/ubuntu-archive-keyring.gpg
  cat > "$browser_deps/sources.list" <<'APT_SOURCES'
deb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu noble main universe
deb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu noble-updates main universe
deb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://security.ubuntu.com/ubuntu noble-security main universe
APT_SOURCES
  cat > "$browser_deps/apt.conf" <<APT_CONFIG_EOF
Dir::Etc::main "/dev/null";
Dir::Etc::parts "$browser_deps/empty-conf.d";
Dir::Etc::sourcelist "$browser_deps/sources.list";
Dir::Etc::sourceparts "-";
Dir::State::lists "$browser_deps/lists";
Dir::Cache::archives "$browser_deps/archives";
Dir::Cache::pkgcache "";
Dir::Cache::srcpkgcache "";
Acquire::Languages "none";
Acquire::Retries "2";
APT::Update::Error-Mode "any";
Debug::NoLocking "true";
APT_CONFIG_EOF
  export APT_CONFIG="$browser_deps/apt.conf"
  export LC_ALL=C
  echo "Resolving rootless Chromium runtime libraries from signed Ubuntu repositories"
  apt-get update
  chromium_packages=(
    libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libatspi2.0-0t64
    libcairo2 libcups2t64 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0t64
    libnspr4 libnss3 libpango-1.0-0 libx11-6 libx11-xcb1 libxcb1
    libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2
    libfontconfig1 libfreetype6 fonts-liberation fonts-noto-core fonts-noto-color-emoji
  )
  apt-get -s --no-install-recommends install "${chromium_packages[@]}" > "$browser_deps/plan"
  if grep -q '^Remv ' "$browser_deps/plan"; then
    echo "Refusing a Chromium dependency plan that requires package removal" >&2
    exit 1
  fi
  # Use the resolved dependency closure and exact versions from signed APT indexes.
  mapfile -t browser_packages < <(awk '/^Inst / { for (i=3;i<=NF;i++) if (substr($i,1,1)=="(") { print $2 "=" substr($i,2); break } }' "$browser_deps/plan")
  for package in "${browser_packages[@]}"; do
    if [[ ! "$package" =~ ^[a-z0-9][a-z0-9+.-]*(:amd64)?=[a-zA-Z0-9.+:~_-]+$ ]]; then
      echo "Invalid APT package selection; refusing to proceed" >&2; exit 1
    fi
    case "${package%%=*}" in
      libc6|libc6:*|libc-bin|libc-bin:*|libgcc-s1|libgcc-s1:*|libstdc++6|libstdc++6:*)
        echo "Refusing to overlay a core system runtime library" >&2; exit 1 ;;
    esac
  done
  if ((${#browser_packages[@]})); then
    (cd "$browser_deps/downloads" && apt-get download "${browser_packages[@]}")
    for package_file in "$browser_deps"/downloads/*.deb; do
      dpkg-deb -x "$package_file" "$browser_deps/root"
    done
  fi
  # Only the synthetic browser test receives these local libraries and fonts.
  export LD_LIBRARY_PATH="$browser_deps/root/usr/lib/x86_64-linux-gnu:$browser_deps/root/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  cat > "$browser_deps/fonts.conf" <<FONTCONFIG_EOF
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
  <dir>/usr/share/fonts</dir>
  <dir>$browser_deps/root/usr/share/fonts</dir>
  <cachedir>$browser_deps/font-cache</cachedir>
</fontconfig>
FONTCONFIG_EOF
  export FONTCONFIG_FILE="$browser_deps/fonts.conf"
  echo "Running mandatory Chromium visual regression with user-space libraries"
  node scripts/test-olt-switch-browser.cjs
  node scripts/test-client-roster-browser.cjs
  node scripts/test-brand-shell-browser.cjs
  node scripts/test-server-console-browser.mjs
  node scripts/test-storage-provider-workspace-browser.mjs
  node scripts/test-collector-workload-views.mjs
  node scripts/test-ai-operations-browser.mjs
)
npm run build
node scripts/test-worker-navigation.mjs
node scripts/test-portable-runtime.mjs
node scripts/test-sidebar-menu.cjs
echo "All configured web ERP release checks and builds passed: $release_sha"
# Workers Builds performs a separate version upload. Do not add wrangler deploy,
# D1 migrations, secret rotation or device/collector operations here.
