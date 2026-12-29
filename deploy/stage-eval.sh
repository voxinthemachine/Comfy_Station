#!/usr/bin/env bash
# Stage an isolated, non-commercial Phase 2E local evaluation build of Comfy Station.
# Never touches production systemd units, ports 3000/8188, model weights, or private .station state.
set -euo pipefail
umask 077

usage() {
  cat <<'EOF'
Usage: deploy/stage-eval.sh <target-dir> --output <abs-output-dir> [--port 3001] [--comfy-port 8189]

Stages only runtime code (src/, dist/ including pose-guides/, package.json)
and writes an isolated station.json with evaluationConditioning=true.
Refuses production ports (3000 / 8188), non-absolute output paths, and live databases.
EOF
}

if [[ $# -lt 1 || "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

target=$1
shift
port=3001
comfy_port=8189
output=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port) port=${2:?Missing value for --port}; shift 2 ;;
    --comfy-port) comfy_port=${2:?Missing value for --comfy-port}; shift 2 ;;
    --output) output=${2:?Missing value for --output}; shift 2 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

repo=$(cd "$(dirname "$0")/.." && pwd -P)
export PATH="$PATH:$repo/.tools/bin"
mkdir -p "$target"
target=$(cd "$target" && pwd -P)

if [[ "$target" == "$repo" || "$target" == "$repo"/* ]]; then
  echo "Refusing to stage inside the source repository: $target" >&2
  exit 1
fi
if ! [[ "$port" =~ ^[0-9]+$ ]] || (( port < 1024 || port > 65535 )) || (( port == 3000 )); then
  echo "Invalid or production Station port: $port (must be 1024-65535 and not 3000)" >&2
  exit 1
fi
if ! [[ "$comfy_port" =~ ^[0-9]+$ ]] || (( comfy_port < 1024 || comfy_port > 65535 )) || (( comfy_port == 8188 )); then
  echo "Invalid or production ComfyUI port: $comfy_port (must be 1024-65535 and not 8188)" >&2
  exit 1
fi
if [[ -z "$output" || "$output" != /* || ! -d "$output" ]]; then
  echo "Provide an existing absolute --output directory (got: ${output:-<empty>})" >&2
  exit 1
fi
output=$(cd "$output" && pwd -P)
if [[ "$output" == "/" ]]; then
  echo "Refusing root directory as --output" >&2
  exit 1
fi
if [[ -e "$target/.station/jobs.sqlite-wal" || -e "$target/.station/jobs.sqlite-shm" ]]; then
  echo "Active SQLite WAL/SHM detected in $target/.station; stop the isolated instance before restaging." >&2
  exit 1
fi

rm -rf "$target/src" "$target/dist"
cp -a "$repo/src" "$repo/dist" "$target/"
cp -p "$repo/package.json" "$target/package.json"
find "$target" -type d -name '__pycache__' -exec rm -rf {} +
find "$target" -type f \( -name '*.pyc' -o -name '*.safetensors' \) -delete

tmp_cfg=$(mktemp "$target/station.json.XXXXXX")
node -e '
  const fs = require("node:fs");
  const cfg = {
    version: 1,
    output: process.argv[1],
    port: Number(process.argv[2]),
    comfyPort: Number(process.argv[3]),
    evaluationConditioning: true,
  };
  fs.writeFileSync(process.argv[4], JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
' "$output" "$port" "$comfy_port" "$tmp_cfg"
mv -f "$tmp_cfg" "$target/station.json"

cat > "$target/EVAL_RUNBOOK.txt" <<EOF
Comfy Station — Isolated Phase 2E Evaluation Build
==================================================
Non-commercial, non-production local evaluation only.
Keep restricted CircleStone v1.2 weights out of production ComfyUI (:8188) and Station (:3000).

1. Start isolated evaluation Station (from this directory):
   cd "$target"
   node src/backup.ts
   node src/server.ts

2. Private SSH tunnel from client (separate port from production 3000):
   ssh -o ExitOnForwardFailure=yes -N -L 127.0.0.1:${port}:127.0.0.1:${port} <ssh-host>
   Open: http://127.0.0.1:${port}/#characters

3. Online SQLite backup + render cache snapshot:
   node src/backup.ts
   tar -C .station -cf ".station/renders-backup-\$(date +%Y%m%d-%H%M%S).tar" renders

4. Safe rollback (NEVER restore over a running instance):
   - Stop this isolated Station process first.
   - Move .station/jobs.sqlite (and any -wal/-shm) and .station/renders to a preserve dir.
   - Copy chosen .station/backups/jobs-*.sqlite to .station/jobs.sqlite with chmod 600.
   - Restore .station/renders from your renders-backup-*.tar archive.
   - Start node src/server.ts and reconcile runs before resuming.
EOF
chmod 600 "$target/EVAL_RUNBOOK.txt"

printf 'Staged isolated evaluation build at %s (Station 127.0.0.1:%s -> ComfyUI 127.0.0.1:%s)\n' "$target" "$port" "$comfy_port"
