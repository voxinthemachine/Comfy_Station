# Contributing

Thanks for helping improve Comfy Station!

## Development Setup

1. Install **Node.js 24.12+** and **Python 3** with **Pillow**.
2. Clone the repository and install dev dependencies (there are zero runtime npm dependencies):
   ```sh
   npm ci
   ```
3. Run the offline verification suite before opening a PR:
   ```sh
   npm run verify
   ```
   (Runs `tsc --noEmit`, `node --test tests/*.test.mjs`, and `python3 -m py_compile src/*.py`.)
4. For UI changes, also run `npm run test:smoke` when Electron is available locally.

## Design Guidelines & Invariants

- **Keep zero runtime npm dependencies.** Prefer Node 24 built-ins (`node:http`, `node:sqlite`, `node:crypto`, `node:fs`) and vanilla ES modules in `dist/`.
- **Preserve loopback & path safety.** Never bind Station or ComfyUI to `0.0.0.0` or add arbitrary host file-read / shell-execution endpoints.
- **Preserve truthful job state.** Plans must never trigger execution, `Submission unknown` must never auto-replay, and cancellation must remain prompt-scoped (never call ComfyUI's global `/interrupt`).
- **Keep third-party non-commercial weights isolated.** Do not add restricted model weights or reference them outside `src/conditioning.mjs` / `src/framing.mjs`.
- **No silent fallbacks.** Surface missing files, configuration errors, and failed saves explicitly.
- **Keep PRs focused.** Include regression tests for bug fixes and update docs when user-facing behavior changes.
