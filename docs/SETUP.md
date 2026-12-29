# Setup & Deployment Guide

This guide covers persistent Linux deployments, SSH tunneling from a laptop/client, backups, and the optional standalone Electron window.

For a quick single-machine start, see the [README](../README.md#quick-start-single-machine).

---

## 1. Configuration (`station.json`)

Copy `examples/station.example.json` to `station.json` in the repo directory on your GPU host:

```json
{
  "version": 1,
  "output": "/absolute/path/to/ComfyUI/output",
  "port": 3000,
  "comfyPort": 8188,
  "galleryHiddenRetentionDays": 30
}
```

Environment variables override `station.json`:

| Variable | Default | Purpose |
| --- | --- | --- |
| `COMFY_OUTPUT` | `cfg.output` | Absolute path to ComfyUI's output directory (required) |
| `STATION_PORT` | `3000` | Localhost HTTP port for Comfy Station |
| `COMFY_PORT` | `8188` | Localhost HTTP/WS port for ComfyUI |
| `STATION_GALLERY_RETENTION_DAYS` | `30` | Days before hidden (deleted/moved) gallery rows are pruned (`0..36500`) |
| `STATION_EVAL_CONDITIONING` | `false` | Opt-in gate (`1`/`true`) for isolated experimental conditioning routes |

### Workflow Templates

Place verified **API-format** ComfyUI exports (not editor workflow JSON) alongside `src/`:

- `baseline-api.json` — 7-node checkpoint workflow (`CheckpointLoaderSimple` + `EmptyLatentImage` + `KSampler` + `VAEDecode` + `SaveImage` + 2× `CLIPTextEncode`)
- `separate-api.json` — 9-node separate-loader workflow (`UNETLoader` + `CLIPLoader` + `VAELoader` + `EmptySD3LatentImage` + `KSampler` + `VAEDecode` + `SaveImage` + 2× `CLIPTextEncode`)

Starter examples live in `examples/baseline-api.example.json` and `examples/separate-api.example.json`. You can use either or both. Even without a Studio template, **API JSON** still validates and submits arbitrary trusted ComfyUI API graphs.

---

## 2. Persistent GPU Host Service (Linux systemd user unit)

On the GPU host (assuming the repo lives at `~/Comfy_Station` and Node 24+ is at `/usr/bin/node`):

```sh
mkdir -p ~/.config/systemd/user
cp deploy/comfy-station.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now comfy-station
```

Check status and logs:

```sh
systemctl --user status comfy-station --no-pager
journalctl --user -u comfy-station -n 40 --no-pager
```

`ExecStartPre` automatically creates an integrity-checked SQLite snapshot before every start (`node src/backup.ts`).

---

## 3. Client SSH Loopback Tunnel

### Quick manual tunnel

From your client machine (replace `<ssh-host>` with your SSH config alias):

```sh
ssh -o ExitOnForwardFailure=yes -N -L 127.0.0.1:3000:127.0.0.1:3000 -- <ssh-host>
```

Then open **http://127.0.0.1:3000**.

### Persistent client tunnel + desktop launcher (Linux)

1. Copy `examples/client.env.example` to `~/.config/comfy-station/client.env` (`chmod 600`) and set `STATION_SSH_HOST`.
2. Install the tunnel unit:
   ```sh
   mkdir -p ~/.config/systemd/user
   cp deploy/comfy-station-tunnel.service ~/.config/systemd/user/
   systemctl --user daemon-reload
   systemctl --user enable --now comfy-station-tunnel
   ```
3. Optional desktop menu launcher (browser-first, with `--electron` standalone window option):
   ```sh
   ./deploy/install-desktop.sh
   ```
   The launcher installs only under `~/.local/`, preserves your existing `client.env`, and opens your default browser. Run `~/.local/bin/comfy-station --electron` if you have Electron installed and prefer a dedicated window.

---

## 4. Remote HTTPS without SSH (Tailscale `serve`)

See [deploy/TAILSCALE_SETUP.md](../deploy/TAILSCALE_SETUP.md) for opt-in `remoteAccess` configuration (`scrypt` passphrase, revocable SQLite sessions, optional `Tailscale-User-Login` allowlist) behind tailnet-only `tailscale serve`.

---

## 5. Backups & Recovery

Take an on-demand online SQLite backup anytime:

```sh
node src/backup.ts
```

Snapshots are written to `.station/backups/jobs-<timestamp>.sqlite` (retaining the 7 latest verified copies) and verified with `PRAGMA integrity_check`.

**What backups include:** jobs, outputs, cancellations, workspace settings/presets/prompts/pins/model defaults/workflows/plans/comparisons, gallery index/favorites/collections/thumbnails, character revisions/runs/reviews/approvals, and hashed auth session records (no raw session cookies).

**Back up separately:** original generated images in ComfyUI's output directory, `.station/renders/`, `.station/auth.json`, `station.json`, `baseline-api.json`, and `separate-api.json`.

### Restore procedure

1. Stop Comfy Station (`systemctl --user stop comfy-station`).
2. Move the current `.station/jobs.sqlite` (and any `-wal`/`-shm` sidecars) to a separate preservation directory.
3. Copy your chosen verified backup to `.station/jobs.sqlite` with `chmod 600`.
4. Start Comfy Station and check **Jobs** against ComfyUI's live queue/history before submitting new work.

Never overwrite a live database while Station is running.

---

## 6. Isolated Evaluation Staging

To test experimental conditioning adapters without touching your main Station instance or ports:

```sh
deploy/stage-eval.sh /path/to/eval-dir --output /path/to/eval-output --port 3001 --comfy-port 8189
```

The staging script refuses production ports (`3000`/`8188`), copies only runtime code (`src/`, `dist/`, `package.json`), sets `evaluationConditioning: true`, and writes an isolated `EVAL_RUNBOOK.txt`.
