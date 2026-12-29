# Optional Remote Access Setup (`tailscale serve` · Option B)

This guide enables authenticated HTTPS access to Comfy Station from a laptop **without an SSH tunnel**, while keeping **both** Comfy Station (`127.0.0.1:3000`) and ComfyUI (`127.0.0.1:8188`) strictly bound to loopback.

> **Do not use `tailscale funnel`.** Funnel exposes services to the public internet. Use `tailscale serve` only, which restricts access to authenticated devices on your private Tailscale tailnet.

---

## Prerequisites

- Both the GPU host and the client laptop are joined to the same Tailscale tailnet.
- **MagicDNS** and **HTTPS certificates** are enabled in the Tailscale admin console.
- Note the GPU host's MagicDNS hostname (for example `gpu-host.example.ts.net`) and the operator's Tailscale login email (for example `operator@example.com`).
- Confirm `tailscaled` is installed and running on the GPU host (`tailscale status`).

---

## Step 1 — Back up SQLite before changing host configuration

On the GPU host, inside your Station directory (e.g. `~/Comfy_Station`):

```sh
node src/backup.ts
```

Confirm a new integrity-checked snapshot appears in `.station/backups/`.

---

## Step 2 — Provision the operator passphrase

Create `.station/auth.json` (`mode 0600`, `scrypt` hash — outside `station.json` and outside SQLite backups):

```sh
node src/auth-cli.ts set-password
```

- Minimum length: **12 characters**.
- Re-running `set-password` automatically revokes all existing sessions (pass `--keep-sessions` only when intentionally rotating without signing out devices).
- Check readiness without revealing secrets:

```sh
node src/auth-cli.ts status
```

---

## Step 3 — Enable `remoteAccess` in `station.json`

Add the opt-in `remoteAccess` block to `station.json` on the GPU host (replace the placeholders with your exact MagicDNS origin and Tailscale login):

```json
{
  "version": 1,
  "output": "/verified/absolute/output/path",
  "port": 3000,
  "comfyPort": 8188,
  "remoteAccess": {
    "enabled": true,
    "trustedOrigins": ["https://gpu-host.example.ts.net"],
    "authMode": "both",
    "allowedTailscaleUsers": ["operator@example.com"],
    "sessionTtlHours": 168,
    "requireAuthOnLoopback": false
  }
}
```

### Auth modes
- **`"both"` *(recommended default)*:** Enforces **both** an allowlisted `Tailscale-User-Login` header (forwarded over loopback by `tailscale serve`) **and** a valid passphrase session cookie (`__Host-station_session`).
- **`"session"`:** Enforces the passphrase session cookie only (any tailnet device reaching the `tailscale serve` URL can attempt login; rate-limited).
- **`"tailscale-header"`:** Explicit opt-in trusting allowlisted `Tailscale-User-Login` only without a passphrase cookie.

Loopback (`http://127.0.0.1:3000`, existing SSH tunnel) continues working without login unless you set `"requireAuthOnLoopback": true`.

---

## Step 4 — Restart Station and enable `tailscale serve`

Restart only Comfy Station so it loads the new config and validates `.station/auth.json` at startup:

```sh
systemctl --user restart comfy-station
systemctl --user status comfy-station --no-pager
```

Proxy Tailscale HTTPS to loopback Station:

```sh
tailscale serve --bg http://127.0.0.1:3000
tailscale serve status
```

Verify invariants:
1. `tailscale serve status` shows HTTPS forwarding to `http://127.0.0.1:3000` with **Funnel OFF** (tailnet-only).
2. `ss -tlnp` confirms **only** `127.0.0.1:3000` (Station) and `127.0.0.1:8188` (ComfyUI) are listening — no `0.0.0.0` listeners.
3. Open `https://gpu-host.example.ts.net` from a laptop without SSH and verify the Comfy Station sign-in screen appears, rejects a wrong passphrase, unlocks with the valid passphrase, and lists the device under **Settings → Security & active sessions**.

---

## Operational Note: `comfyui.service` without SSH

If `comfyui.service` is **`disabled`** and started on-demand over SSH by the desktop launcher (`deploy/comfy-station`), a laptop without SSH can always reach persistent `comfy-station.service` over Tailscale, but **generating images requires ComfyUI to be running**.

Comfy Station intentionally exposes **no** `systemctl` control endpoint (`NoNewPrivileges=yes`). When operating primarily from a laptop without SSH, enable ComfyUI on the GPU host directly:

```sh
systemctl --user enable --now comfyui
```

To return to on-demand SSH startup later:

```sh
systemctl --user disable comfyui
```

---

## Session Management & Revocation

- **Browser UI:** Open **Settings → Security & active sessions** to revoke individual devices or click **Sign out all devices**.
- **GPU host CLI:**

```sh
node src/auth-cli.ts revoke-sessions
```

Active sessions are stored in SQLite (`auth_sessions`) as `SHA-256(token)` hashes only — `.station/backups/jobs-*.sqlite` snapshots never contain live session cookies.

---

## Rollback

To disable remote access immediately and return to loopback + SSH-tunnel-only operation:

```sh
tailscale serve reset
```

Then set `"enabled": false` under `remoteAccess` in `station.json` (or remove the `remoteAccess` block) and restart Station:

```sh
systemctl --user restart comfy-station
```
