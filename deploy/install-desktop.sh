#!/usr/bin/env bash
# Client machine installer. Does not touch the GPU host or ComfyUI service.
set -euo pipefail
cd "$(dirname "$0")"
bin="$HOME/.local/bin"
share="$HOME/.local/share"
app="$share/comfy-station"
entry="$share/applications/comfy-station.desktop"
icon="$share/icons/hicolor/scalable/apps"
cfg_dir="${XDG_CONFIG_HOME:-$HOME/.config}/comfy-station"
cfg_file="$cfg_dir/client.env"
unit_file="$HOME/.config/systemd/user/comfy-station-tunnel.service"
install -d "$bin" "$app" "$share/applications" "$icon" "$cfg_dir"
backup=$(mktemp -d "$app/backup-XXXXXXXX")
for file in "$bin/comfy-station" "$entry" "$app/electron.cjs" "$app/station.png" "$icon/comfy-station.svg"; do
  if [[ -f "$file" ]]; then cp -p "$file" "$backup/"; fi
done
if [[ ! -e "$cfg_file" ]]; then
  detected_host="${STATION_SSH_HOST:-}"
  if [[ -z "$detected_host" && -r "$unit_file" ]]; then
    detected_host=$(awk '/^ExecStart=/ {print $NF; exit}' "$unit_file" || true)
    if [[ "$detected_host" == *'$'* || "$detected_host" == *'{'* ]]; then detected_host=""; fi
  fi
  if [[ -z "$detected_host" && -r "$bin/comfy-station" ]]; then
    detected_host=$(awk '/ssh -G / {print $3; exit}' "$bin/comfy-station" || true)
    if [[ "$detected_host" == *'$'* || "$detected_host" == *'"'* ]]; then detected_host=""; fi
  fi
  if [[ -z "$detected_host" || ! "$detected_host" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; then detected_host="comfy-host"; fi
  printf 'STATION_SSH_HOST=%s\nSTATION_PORT=3000\n' "$detected_host" > "$cfg_file"
  chmod 600 "$cfg_file"
  printf 'Created client config: %s (STATION_SSH_HOST=%s)\n' "$cfg_file" "$detected_host"
else
  printf 'Preserved existing client config: %s\n' "$cfg_file"
fi
awk -v exe="$bin/comfy-station" '{sub(/^Exec=comfy-station/,"Exec=\"" exe "\"");print}' comfy-station.desktop > "$backup/new.desktop"
if command -v desktop-file-validate >/dev/null 2>&1; then
  desktop-file-validate "$backup/new.desktop"
fi
install -m644 ../dist/station.svg "$icon/comfy-station.svg"
install -m644 electron.cjs station.png "$app/"
install -m755 comfy-station "$bin/comfy-station"
install -m644 "$backup/new.desktop" "$entry"
if command -v kbuildsycoca6 >/dev/null; then kbuildsycoca6 --noincremental; fi
printf 'Previous launcher files: %s\n' "$backup"
