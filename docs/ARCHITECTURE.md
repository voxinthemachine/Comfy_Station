# Architecture Overview

Comfy Station is intentionally small and dependency-free: **Node.js 24+** executes TypeScript directly, persists state in built-in **`node:sqlite`**, serves vanilla ES modules from `dist/`, and delegates image decoding/archiving to isolated system Python 3 helpers.

## Directory Layout

```text
src/
  server.ts            HTTP server, loopback binding, routing, job submit/reconcile/cancel
  auth.ts              Opt-in remote access guard, scrypt passphrases, SHA-256 sessions
  auth-cli.ts          CLI for set-password, status, and revoke-sessions
  backup.ts            Online SQLite backup with PRAGMA integrity_check and retention
  workspace.ts         Server-owned presets, prompts, pins, model defaults, workflows, plans, A/B sets
  gallery.ts           Output tree indexer, move/rename tracking, multi-collections, pruning
  models.ts            ComfyUI loader inventory, read-only Safetensors hints, SHA-256 caching, combos
  monitor.ts           ComfyUI WebSocket event consumer, live progress/ETA, nvidia-smi telemetry
  characters.mjs       Character profiles, template bindings, deterministic matrix builder
  runs.mjs             Sequential character run runner, resume/retry, visual refs, ZIP archive stream
  visual-reference.mjs Approved visual reference verification (SHA-256 + embedded graph check)
  conditioning.mjs     Experimental reference-conditioning path (gated by STATION_EVAL_CONDITIONING)
  framing.mjs          Experimental pose/framing recipes (gated by STATION_EVAL_CONDITIONING)
  lora.mjs             Character LoRA template wiring, preflight, and sweep builder
  inpaint.mjs          Non-destructive masked inpainting graph builder and staging
  upscale.mjs          Upscaling & tiled-VAE refinement graph builder and staging
  inspect.py           Isolated (-I) Pillow image metadata & thumbnail helper
  archive.py           Isolated (-I) ZIP export builder with manifest & SHA-256 verification

dist/
  index.html           App shell
  app.js               Router, Creator/Power mode shell, auth gate, modal & sidebar
  styles.css           Core layout styles
  appearance.css       Theme variables, dark/light palettes, Creator & responsive styles
  preferences.mjs      UI mode, theme, and opt-in browser notifications
  creator-studio.js    Creator Mode Character Scene & Freeform Image studios
  creator-prompt.mjs   Prompt composer, framing, style-bias neutralization, roster cards
  character-roster.js  Visual character roster and 3-step guided character wizard
  characters.js        Power Mode character builder, Quick Scene, matrices, run review
  character-scene.mjs  Quick Scene state serialization and run reuse helpers
  character-craft.mjs  Non-blocking prompt-craft & engineering advisories
  scene-library.mjs    Curated pronoun-neutral scene catalog & holiday/seasonal packs
  scene-picker.js      Stacked reusable picker dialog for Scene Library & packs
  identity.mjs         Visual identity benchmark UI (generic, face, body, custom traits)
  validation.mjs       Single-axis identity validation suite (character-identity-v1)
  conditioning-ui.js   Experimental conditioning UI (shown only when enabled)
  studio.js            Power Mode Studio (checkpoint & separate-loader workflows, A/B sets)
  recipe.mjs           Typed-link graph builder, lossless 64-bit seed transport, LoRA insertion
  models.js            Model library view & sequential batch hashing
  monitor.js           Live queue, GPU telemetry, and prompt-scoped cancellation UI
  library.js           Gallery browsing, multi-collection editor, batch tagging, compare modal
  compare.mjs          Synchronized 2–4 image zoom/pan & split-view geometry helpers
  core.mjs             Shared validation, portability/secret checks, job classification

deploy/
  comfy-station        Browser-first SSH client launcher (--electron optional)
  comfy-station.service
  comfy-station-tunnel.service
  comfy-station.desktop
  electron.cjs         Sandboxed maintenance-only Electron wrapper
  install-desktop.sh   User-level ~/.local installer
  stage-eval.sh        Isolated evaluation directory builder
  TAILSCALE_SETUP.md   Tailscale serve remote access runbook

examples/              Sanitized starter API graphs and config templates
tests/                 Node test suite (loopback fixtures, mock ComfyUI, restart tests)
```

## Core Invariants

1. **Loopback by default:** The HTTP server binds strictly to `127.0.0.1`. Host/Origin validation protects against cross-site browser requests. Optional remote access operates only behind a loopback-local reverse proxy (`tailscale serve`) with fail-closed auth.
2. **Truthful job state:**
   - Saving a plan never calls ComfyUI.
   - If `POST /prompt` fails without a confirmed receipt, the job is marked `Submission unknown` and is never auto-replayed.
   - Cancellation checks live ownership against ComfyUI's queue and calls only prompt-scoped `POST /api/jobs/{prompt_id}/cancel` — never global `/interrupt`.
3. **Lossless 64-bit seeds:** Seeds above `2^53 - 1` survive PNG extraction, SQLite workspace persistence, browser transport, and ComfyUI `/prompt` submission using Node 24 `JSON.parse` `context.source` and `JSON.rawJSON`.
4. **Canonical path safety:** Downloads and gallery scans enforce canonical `realpath` confinement under the configured output root, `O_NOFOLLOW`, hard-link rejection, and magic-byte verification (PNG/JPEG/WebP).
5. **Isolated Python helpers:** `src/inspect.py` and `src/archive.py` run under `/usr/bin/python3 -I` with bounded memory and timeouts.
6. **Non-commercial weight isolation:** Restricted third-party conditioning weights stay strictly gated behind `STATION_EVAL_CONDITIONING=1` and are never included in default workflows or the repository.
