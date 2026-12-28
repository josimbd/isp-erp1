#!/usr/bin/env bash
# Review-safe, non-root installation; no package download/upgrade, firewall,
# service activation, privileged command, or destructive cleanup.
set -euo pipefail
umask 077
usage(){ cat <<'HELP'
Ubuntu Cache Agent review package
  install.sh --erp-origin HTTPS_ORIGIN [--dashboard-port PORT] \
    --mount-target EXISTING_MOUNT --cache-root NEW_DIR [--report-interface INTERFACE]
    [--confirm-create] [--install-user-unit]
Default: read-only validation and installation plan. --confirm-create writes new
private local folders and prompts for node token; generates separate private dashboard password. A user-level
systemd unit is copied only with the additional --install-user-unit flag, and is
never started/enabled automatically.
Requires an already installed Node.js >=22, findmnt and df. No dependency installation.
HELP
}
erp='' port='' mountpoint='' root='' report='' create=0 unit=0
while (($#)); do
 case "$1" in
 --help|-h) usage;exit 0;;
 --erp-origin) erp="${2:?missing ERP origin}";shift 2;;
 --dashboard-port) port="${2:?missing port}";shift 2;;
 --mount-target) mountpoint="${2:?missing mount}";shift 2;;
 --cache-root) root="${2:?missing cache root}";shift 2;;
 --report-interface) report="${2:?missing IP}";shift 2;;
 --confirm-create) create=1;shift;;
 --install-user-unit) unit=1;shift;;
 *) echo 'Unknown argument; no change made.' >&2;exit 2;;
 esac
done
[[ $(id -u) != 0 ]] || { echo 'Run as the intended non-root service user.' >&2;exit 1; }
for prerequisite in node findmnt df realpath stat; do command -v "$prerequisite" >/dev/null || { echo "Missing prerequisite: $prerequisite (not installed by this script)." >&2;exit 1; };done
node -e 'if(Number(process.versions.node.split(".")[0])<22)process.exit(1)' || { echo 'Node.js >=22 is required; no software installed.' >&2;exit 1; }
if [[ -z "$port" ]]; then port=$(node --input-type=module -e 'import{createServer}from"node:net";const s=createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});');fi
[[ -n "$erp" && "$port" =~ ^[0-9]+$ && -n "$mountpoint" && -n "$root" ]] || { usage;exit 2; }
ERP_ORIGIN="$erp" DASHBOARD_PORT="$port" node --input-type=module -e '
const u=new URL(process.env.ERP_ORIGIN),p=Number(process.env.DASHBOARD_PORT);
if(u.protocol!=="https:"||u.username||u.password||u.search||u.hash||u.pathname!=="/"||!Number.isInteger(p)||p<1||p>65535)process.exit(1);
' || { echo 'Invalid HTTPS origin or port.' >&2;exit 1; }
[[ "$mountpoint" == /* && "$mountpoint" != / && "$root" == /* && "$root" == "$mountpoint"/* && "$root" != "$mountpoint" ]] || { echo 'Use a new dedicated folder beneath a confirmed non-root mounted filesystem.' >&2;exit 1; }
[[ ! "$root" =~ [[:cntrl:]] && ! "$mountpoint" =~ [[:cntrl:]] ]] || exit 1
[[ $(realpath -e -- "$mountpoint") == "$mountpoint" && $(realpath -e -- "$(dirname -- "$root")") == "$(dirname -- "$root")" ]] || { echo 'Mount or parent is linked/unavailable.' >&2;exit 1; }
[[ $(findmnt -n -o TARGET --target "$(dirname -- "$root")") == "$mountpoint" ]] || { echo 'Actual mounted filesystem differs from the selected target.' >&2;exit 1; }
[[ ! -e "$root" && ! -L "$root" ]] || { echo 'Dedicated cache directory must be new; refusing existing data.' >&2;exit 1; }
data="$HOME/.jupiter-cache-agent"
[[ $(realpath -e -- "$HOME") == "$HOME" && ! -e "$data" && ! -L "$data" && "$root" != "$data"/* && "$data" != "$root"/* && "$data" != "$root" ]] || { echo 'Private data path conflicts or is not new.' >&2;exit 1; }
source=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
[[ -f "$source/agent.js" && -f "$source/disk-inventory.mjs" && -f "$source/public/index.html" && -f "$source/package.json" ]] || { echo 'Package incomplete.' >&2;exit 1; }
printf 'Confirmed mount: %s\nDedicated new directory: %s\nPrivate data directory: %s\n' "$mountpoint" "$root" "$data"
df -h -- "$mountpoint"
if ((create==0)); then echo 'PLAN ONLY. No files, packages, firewall or service were changed.';exit 0;fi
[[ -t 0 ]] || { echo 'Interactive terminal required for hidden credentials.' >&2;exit 1; }
read -rsp 'ERP node token (hidden): ' token;echo
[[ -n "$token" ]] || { echo 'Invalid credential length; no files created.' >&2;exit 1; }
mkdir -m 700 -- "$data"
mkdir -m 700 -- "$root"
printf '%s' "$token" >"$data/erp-token.secret"
node --input-type=module -e 'import{randomBytes}from"node:crypto";process.stdout.write(randomBytes(32).toString("base64"));' >"$data/dashboard-password.secret"
unset token
ERP_ORIGIN="$erp" DASHBOARD_PORT="$port" CACHE_ROOT="$root" MOUNT_TARGET="$mountpoint" REPORT_INTERFACE="$report" node --input-type=module -e '
import {randomUUID} from "node:crypto";
console.log(JSON.stringify({erp_origin:new URL(process.env.ERP_ORIGIN).origin,node_id:randomUUID(),dashboard_host:"127.0.0.1",dashboard_port:Number(process.env.DASHBOARD_PORT),cache_root:process.env.CACHE_ROOT,mount_target:process.env.MOUNT_TARGET,report_interface:process.env.REPORT_INTERFACE||null,heartbeat_interval_ms:60000,license_max_age_ms:300000,lan_opt_in:false,cleanup_opt_in:false,share_storage_path:false},null,2));
' >"$data/config.json"
cp -- "$source/agent.js" "$source/disk-inventory.mjs" "$source/package.json" "$data/"
mkdir -m 700 -- "$data/public";cp -- "$source/public/index.html" "$data/public/"
node_binary=$(command -v node)
# systemd specifier/environment syntax is restricted to avoid unit injection.
[[ "$HOME" =~ ^[/A-Za-z0-9_.-]+$ && "$node_binary" =~ ^[/A-Za-z0-9_.-]+$ ]] || { echo 'Unsupported systemd unit path; use manual startup.';exit 0; }
cat >"$data/cache-agent.service.preview" <<UNIT
[Unit]
Description=Licensed local cache telemetry agent (BYPASS review)
After=network-online.target
[Service]
Type=simple
WorkingDirectory=$data
Environment=JUPITER_CACHE_AGENT_DATA=$data
ExecStart=$node_binary $data/agent.js
Restart=on-failure
RestartSec=10
NoNewPrivileges=true
PrivateTmp=true
UMask=0077
[Install]
WantedBy=default.target
UNIT
if ((unit)); then
 unitdir="$HOME/.config/systemd/user"
 mkdir -p -- "$unitdir"
 [[ $(realpath -e -- "$unitdir") == "$unitdir" && ! -e "$unitdir/jupiter-cache-agent.service" && ! -L "$unitdir/jupiter-cache-agent.service" ]] || { echo 'Existing/linked unit refused; preview preserved.';exit 1; }
 cp -- "$data/cache-agent.service.preview" "$unitdir/jupiter-cache-agent.service"
 chmod 600 -- "$unitdir/jupiter-cache-agent.service"
 echo 'Inactive user unit staged. No daemon reload, enable or start executed.'
fi
printf 'Manual startup: JUPITER_CACHE_AGENT_DATA=%q node %q\n' "$data" "$data/agent.js"
printf 'Authenticated dashboard (loopback): http://127.0.0.1:%s/\n' "$port"
echo 'Username owner; generated password is stored only in the private dashboard-password.secret file.'
echo 'No cache engine, firewall, package, root/service activation or live ERP network operation performed.'
