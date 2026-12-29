# Security Policy

## Threat Model

Comfy Station is a **single-user local controller** for ComfyUI:

- **Loopback-only by default:** Both Comfy Station (`127.0.0.1:3000`) and ComfyUI (`127.0.0.1:8188`) bind strictly to `127.0.0.1`. Do not expose either port directly to a LAN or the public internet.
- **Trusted workflows only:** ComfyUI graphs and custom nodes can execute arbitrary Python code on the GPU host. Only import API graphs and install custom nodes you trust.
- **Optional remote access:** When using `remoteAccess` behind `tailscale serve`, enable `authMode: "both"` (allowlisted `Tailscale-User-Login` + `scrypt` passphrase session cookie). Do **not** enable `tailscale funnel`.
- **Secrets hygiene:** Never place API keys, passwords, or private tokens in prompts, job notes, workflow JSON, or backups. Built-in portability checks reject recognizable credential fields and signed URLs, not arbitrary free-text secrets.
- **File safety:** Image reads verify canonical paths inside the configured output directory, refuse symlinks/hard links/traversal, and verify PNG/JPEG/WebP signatures.
- **Session storage:** Active remote sessions are stored in SQLite as `SHA-256(token)` hashes only; backups never contain raw bearer tokens or session cookies.

## Reporting a Vulnerability

If you find a security issue, please report it privately via GitHub Security Advisories on this repository rather than opening a public issue. Include a minimal reproduction, affected commit/version, and potential impact.
