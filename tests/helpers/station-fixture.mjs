import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

export const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);

export function makeTempDir(prefix = "station-test-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function safetensorsHeader(header) {
  const data = Buffer.from(JSON.stringify(header));
  const length = Buffer.alloc(8);
  length.writeBigUInt64LE(BigInt(data.length));
  return Buffer.concat([length, data]);
}

export async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

export async function freePort() {
  const probe = createServer();
  const port = await listen(probe);
  await new Promise((resolveClose) => probe.close(resolveClose));
  return port;
}

export async function waitFor(fn, timeoutMs = 8000, label = "condition", intervalMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await wait(intervalMs);
  }
  throw Error("Timed out waiting for " + label);
}

export async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await once(child, "exit");
}

export async function startStation({
  cwd,
  output,
  port,
  comfyPort,
  serverPath = resolve("src/server.ts"),
  env = {},
}) {
  const child = spawn(process.execPath, [serverPath], {
    cwd,
    env: {
      ...process.env,
      ...(output ? { COMFY_OUTPUT: output } : {}),
      ...(port !== undefined ? { STATION_PORT: String(port) } : {}),
      ...(comfyPort !== undefined ? { COMFY_PORT: String(comfyPort) } : {}),
      STATION_TICK_MS: "100",
      STATION_RETRY_DELAY_MS: "200",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d.toString()));
  const ready = await new Promise((res) => {
    child.stdout.once("data", () => res(true));
    child.once("exit", () => res(false));
  });
  assert.ok(ready, "Station failed to start: " + stderr);
  const origin = `http://127.0.0.1:${port}`;
  return {
    child,
    origin,
    get: async (path) => (await fetch(origin + path)).json(),
    post: (path, body, source = origin) =>
      fetch(origin + path, {
        method: "POST",
        headers: {
          origin: source,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    stop: () => stopChild(child),
  };
}
