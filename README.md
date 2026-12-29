# Comfy Station

A local-first, **zero-runtime-dependency** web controller for [ComfyUI](https://github.com/Comfy-Org/ComfyUI) built on Node.js 24+ native TypeScript and `node:sqlite`.

Comfy Station sits beside ComfyUI on your GPU host and gives you two interfaces backed by one SQLite database:

- **Creator Mode** *(default)* — Streamlined 5-item workspace (**Create**, **Characters**, **Gallery**, **Queue**, **Settings**) with a visual character roster, a 3-step guided character wizard, a searchable **Scene Library** with 10 coordinated holiday/seasonal packs, plain-English outfit/pose/lighting controls, live previews, and 1-click generation.
- **Power Mode** — Full workbench exposing **Overview**, **Studio** (checkpoint & separate-loader workflows, 64-bit exact seeds, A/B comparison sets, LoRA support), **Characters** (multi-variable sweeps, identity benchmark, visual reference approval), **API JSON** import/dependency checker, **Jobs & live monitor**, **Image gallery**, **Model library**, **Workflows**, **Connections**, and **Troubleshooting**.

Toggle between modes anytime with **Creator | Power** in the sidebar footer.

## Highlights

- **Creator & Power modes on one workspace:** Start in the clutter-free 5-tab Creator interface for everyday image generation, or flip to Power Mode anytime for full ComfyUI controls, node inspection, and batch experiments—both backed by the same library and history.
- **Guided character creation:** Manage a visual roster of characters, build new ones with a 3-step wizard, reuse outfits/poses/expressions across scenes, and compare multi-seed sweeps side by side.
- **Scene Library & Holiday Packs:** Browse curated, pronoun-neutral outfits, poses, props, expressions, settings, and lighting, or apply 10 coordinated seasonal and holiday scene packs in one click.
- **Fast gallery, reuse & cleanup:** Filter by folder, date, favorite, or multiple collections (`AND` filtering), reuse prompts from either Character or Freeform renders with one click, remove unwanted images directly from the gallery or right after generation, and inspect **2–4 images** with synchronized zoom or split-view comparison.
- **Live queue & progress:** Track active generations with live step progress, multi-sampler ETAs, temporary previews, and per-job cancellation right from the UI.
- **Smart model library:** Browse installed checkpoints, diffusion models, text encoders, VAEs, LoRAs, and upscalers with layout hints, hardware-verified combinations, pins, and saved per-model defaults.
- **Shared server-owned workspace:** Presets, saved prompts, model pins, workflows, plans, and A/B comparison sets persist on the GPU host so every browser or device sees the same state.

## Screenshots

| Creator Mode | Gallery Compare (2–4 Images) | Power Mode Workbench |
| --- | --- | --- |
| ![Creator Mode](docs/images/creator-mode.png) | ![Gallery Compare](docs/images/gallery-compare.png) | ![Power Mode Studio](docs/images/power-studio.png) |

---

## Quick Start (Single Machine)

### Prerequisites

- **Node.js 24.12+** (uses native TypeScript and `node:sqlite`)
- **Python 3** with **Pillow** installed on the system interpreter (`/usr/bin/python3 -I -c "from PIL import Image; print(Image.__version__)"`)
- A running local **ComfyUI** instance on `http://127.0.0.1:8188`

### Run in 3 steps

1. **Clone the repo:**
   ```sh
   git clone https://github.com/voxinthemachine/Comfy_Station.git
   cd Comfy_Station
   ```

2. **Add a workflow template** (either export your own API-format workflow from ComfyUI or copy an example and replace the placeholder model filenames):
   ```sh
   cp examples/baseline-api.example.json baseline-api.json
   # Optional: separate-loader workflow (UNETLoader + CLIPLoader + VAELoader)
   # cp examples/separate-api.example.json separate-api.json
   ```

3. **Start Station** pointing at ComfyUI's output directory:
   ```sh
   COMFY_OUTPUT="/absolute/path/to/ComfyUI/output" node src/server.ts
   ```

Open **http://127.0.0.1:3000** in your browser.

To persist settings across restarts, copy `examples/station.example.json` to `station.json` and edit `output` (and optional `port`, `comfyPort`, `galleryHiddenRetentionDays`). Keep `station.json`, `baseline-api.json`, `separate-api.json`, and `.station/` private (all are gitignored).

---

## Remote GPU Host Setup

- **SSH tunnel & Linux systemd units (+ optional standalone Electron window):** See [docs/SETUP.md](docs/SETUP.md).
- **Authenticated HTTPS without SSH (Tailscale `serve`, tailnet-only):** See [deploy/TAILSCALE_SETUP.md](deploy/TAILSCALE_SETUP.md).

---

## Security & Third-Party Licensing

- **No model weights are included** in this repository.
- **Trusted workflows only:** ComfyUI custom nodes can execute arbitrary Python code. Only submit API graphs and install custom nodes you trust.
- **Experimental non-commercial conditioning adapters:** Optional experimental paths (`src/conditioning.mjs`, `src/framing.mjs`) are **disabled by default** (`STATION_EVAL_CONDITIONING` is off). If you explicitly enable `STATION_EVAL_CONDITIONING=1` on an isolated local evaluation instance, note that third-party Anima Ref Adapter and LLLite pose weights are distributed separately under CircleStone Labs Non-Commercial License v1.2 — review the upstream licenses before use.
- **Threat model & reporting:** See [SECURITY.md](SECURITY.md).

---

## Architecture & Development

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the module map, SQLite storage layout, and invariants.

```sh
npm ci          # installs TypeScript types / dev tooling only (zero runtime deps)
npm run build   # tsc --noEmit
npm test        # offline Node test suite with temporary loopback fixtures
npm run verify  # build + test + Python helper syntax check
```

For an isolated Electron UI smoke check (requires Electron installed locally):

```sh
npm run test:smoke
```

---

## Contributing

Bug reports, documentation improvements, and focused PRs are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## Support

If Comfy Station saves you time or makes your local ComfyUI workflow smoother, you can support ongoing development on Ko-fi:

[![Support on Ko-fi](https://img.shields.io/badge/Support-Ko--fi-ff5e5b?logo=ko-fi&logoColor=white)](https://ko-fi.com/voxinthemachine)

## License

Released under the [MIT License](LICENSE).
