#!/bin/sh
set -eu
# Run only after verifying the authenticated ERP bundle checksum. Supply the
# pre-provisioned unprivileged macOS account and private configuration path.
[ "$(id -u)" = 0 ] || { echo 'Run verified installer with administrator privileges'; exit 1; }
[ "$#" = 2 ] || { echo 'Usage: install-macos.sh SERVICE_USER PRIVATE_ENV_FILE'; exit 1; }
USER_NAME=$1
CONFIG=$2
case "$USER_NAME" in *[!a-zA-Z0-9_-]*|'') exit 1;; esac
[ "$(id -u "$USER_NAME")" -ne 0 ] || exit 1
[ -f "$CONFIG" ] && [ ! -L "$CONFIG" ] || exit 1
NODE=$(command -v node)
"$NODE" -e 'if(+process.versions.node.split(".")[0]<22)process.exit(1)'
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=/Library/Application\ Support/JupiterBDLogAgent
DATA="$ROOT/data"
LABEL=com.jupiterbd.portable-log-agent
PLIST="/Library/LaunchDaemons/$LABEL.plist"
[ ! -e "$ROOT" ] || { echo 'Existing installation detected; do not replace its data'; exit 1; }
install -d -o root -g wheel -m 0755 "$ROOT"
install -d -o "$USER_NAME" -m 0700 "$DATA"
for asset in agent.mjs disk-policy.mjs critical-alerts.mjs alert-transports.mjs standalone-auth.mjs standalone-store.mjs cloud-sync.mjs forensics.mjs archive-offload.mjs read-only-telemetry.py oracle-api-ssl-probe.py oracle-inspector-snmp.py standalone-license.mjs control-panel.mjs panel.html panel.js panel.css; do
 [ -f "$HERE/$asset" ] && [ ! -L "$HERE/$asset" ] || exit 1
 install -o root -g wheel -m 0644 "$HERE/$asset" "$ROOT/$asset"
done
# Launch daemon runs with the selected dedicated user. Secrets are read from
# its private env file, not exposed in installer argv (path only).
install -o "$USER_NAME" -m 0600 "$CONFIG" "$ROOT/agent.env"
"$NODE" --input-type=module - "$USER_NAME" "$NODE" "$ROOT" "$LABEL" "$PLIST" <<'JS'
import fs from 'node:fs';
const [user,node,root,label,plist]=process.argv.slice(2);
const xml=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const tag=s=>'<string>'+xml(s)+'</string>';
const p='<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key>'+tag(label)+'<key>UserName</key>'+tag(user)+'<key>WorkingDirectory</key>'+tag(root+'/data')+'<key>ProgramArguments</key><array>'+[node,'--env-file='+root+'/agent.env',root+'/agent.mjs'].map(tag).join('')+'</array><key>EnvironmentVariables</key><dict><key>LOG_PRESERVE_UNVERIFIED</key><string>1</string></dict><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer></dict></plist>';
fs.writeFileSync(plist,p,{flag:'wx',mode:0o644});
JS
plutil -lint "$PLIST"
launchctl bootstrap system "$PLIST"
