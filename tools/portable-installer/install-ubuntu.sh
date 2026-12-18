#!/usr/bin/env bash
set -euo pipefail
here="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)"
if [[ "${1:-}" == "--check-btrc" ]]; then
  [[ "$#" -eq 1 ]] || { echo 'Usage: install-ubuntu.sh --check-btrc' >&2; exit 2; }
  # The approved dedicated-receiver preflight is read-only. Deliberately
  # never call install-receiver.sh, emit secrets, or open a listener.
  exec bash "$here/../btrc-ha/preflight.sh"
fi
if [ "$#" -gt 0 ]; then
  exec python3 "$here/launcher.py" "$@"
fi
[ -t 0 ] || { echo 'Pass explicit install arguments for noninteractive use.' >&2; exit 1; }
python3 "$here/launcher.py" scan
IFS= read -r -p 'Exact persistent mount path, or its mounted block device: ' volume
if [[ "$volume" == /dev/* ]]; then
  [ -b "$volume" ] || { echo 'Not an existing block device.' >&2; exit 1; }
  mapfile -t locations < <(findmnt --noheadings --raw --output TARGET --source "$volume")
  [ "${#locations[@]}" -eq 1 ] || { echo 'The device must have exactly one existing mount; no formatting.' >&2; exit 1; }
  volume="${locations[0]}"
fi
IFS= read -r -p 'Signed serving-runtime bundle directory: ' bundle
IFS= read -r -p 'Trusted signing public key path: ' key
IFS= read -r -p 'Private runtime environment file path: ' envfile
IFS= read -r -p 'Optional loopback TCP host port (blank for no host exposure): ' host_port
listen_args=()
if [ -n "$host_port" ]; then
  IFS= read -r -p 'Serving container TCP port: ' container_port
  listen_args=(--host-port "$host_port" --container-port "$container_port")
fi
IFS= read -r -p 'Type INSTALL to confirm local setup with Ubuntu Docker dependencies if missing: ' confirm
exec python3 "$here/launcher.py" install --mount "$volume" --bundle "$bundle" \
  --trusted-key "$key" --runtime-env "$envfile" --confirm "$confirm" --install-dependencies "${listen_args[@]}"
