import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  DEFAULT_AUTH_PATH,
  hashPassphrase,
  parseRemoteAccessConfig,
  writeAuthFile,
} from "../src/auth.ts";

const repoRoot = resolve(import.meta.dirname, "..");
const REMOTE_HOST = "gpu-host.tailnet.ts.net";
const REMOTE_ORIGIN = `https://${REMOTE_HOST}`;
const OPERATOR_EMAIL = "operator@example.com";
const PASSPHRASE = "correct-horse-battery-staple-2026";
const ALT_PASSPHRASE = "another-very-strong-passphrase-2027";
const SAMPLE_UUID = "11111111-1111-4111-8111-111111111111";

function findFreePort() {
  return new Promise((resolvePort, reject) => {
    const s = http.createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      s.close((err) => (err ? reject(err) : resolvePort(port)));
    });
    s.on("error", reject);
  });
}

function makeMockComfy() {
  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/system_stats") {
      res.end(
        JSON.stringify({
          system: { comfyui_version: "0.50.0" },
          devices: [{ name: "Mock GPU" }],
        }),
      );
      return;
    }
    if (req.url === "/queue") {
      res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
      return;
    }
    if (req.url === "/history") {
      res.end(JSON.stringify({}));
      return;
    }
    if (req.url === "/object_info") {
      res.end(JSON.stringify({}));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not found" }));
  });
  return new Promise((resolveServer) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolveServer({
        server,
        port: typeof addr === "object" && addr ? addr.port : 0,
      });
    });
  });
}

function httpReq({ port, method = "GET", path = "/", headers = {}, body }) {
  return new Promise((resolveRes, reject) => {
    const payload =
      body === undefined
        ? undefined
        : typeof body === "string"
          ? body
          : JSON.stringify(body);
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        method,
        path,
        agent: false,
        headers: {
          ...(payload !== undefined
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload),
              }
            : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {}
          resolveRes({
            status: res.statusCode,
            headers: res.headers,
            text,
            json,
          });
        });
      },
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function makeTempWorkspace(stationCfg, { withAuth = false, authMode } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "station-optb-"));
  const outputDir = join(dir, "output");
  mkdirSync(outputDir, { recursive: true });
  for (const name of ["dist"]) {
    symlinkSync(join(repoRoot, name), join(dir, name));
  }
  writeFileSync(
    join(dir, "station.json"),
    JSON.stringify(
      {
        version: 1,
        output: outputDir,
        ...stationCfg,
      },
      null,
      2,
    ),
  );
  if (withAuth) {
    const record = hashPassphrase(PASSPHRASE);
    writeAuthFile(join(dir, DEFAULT_AUTH_PATH), record);
  }
  if (authMode !== undefined) {
    chmodSync(join(dir, DEFAULT_AUTH_PATH), authMode);
  }
  return { dir, outputDir };
}

function spawnStation(cwd, port, comfyPort) {
  const child = spawn(
    process.execPath,
    [join(repoRoot, "src/server.ts")],
    {
      cwd,
      env: {
        ...process.env,
        STATION_PORT: String(port),
        COMFY_PORT: String(comfyPort),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  let exited = false;
  let exitCode = null;
  let exitPromise = null;
  child.stdout.on("data", (c) => (stdout += c.toString()));
  child.stderr.on("data", (c) => (stderr += c.toString()));
  exitPromise = new Promise((resolveExit) => {
    child.once("exit", (code) => {
      exited = true;
      exitCode = code;
      resolveExit(code);
    });
  });
  return {
    child,
    getOutput: () => ({ stdout, stderr }),
    async waitReady() {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        if (exited || child.exitCode !== null || child.signalCode !== null) {
          throw Error(`Station exited early (${exitCode ?? child.signalCode}): ${stderr}`);
        }
        if (stdout.includes("Station http://127.0.0.1:" + port)) return;
        await new Promise((r) => setTimeout(r, 30));
      }
      throw Error(`Station timed out waiting to start. stderr=${stderr}`);
    },
    async waitExit() {
      if (exited || child.exitCode !== null || child.signalCode !== null) {
        return exitCode ?? child.exitCode;
      }
      return exitPromise;
    },
    async stop() {
      if (exited || child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGTERM");
      const killer = setTimeout(() => {
        if (!exited && child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }, 2000);
      killer.unref?.();
      try {
        await exitPromise;
      } finally {
        clearTimeout(killer);
      }
    },
  };
}

function extractCookiePair(setCookieHeader, name) {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const line of list) {
    if (line.startsWith(name + "=")) {
      return line.split(";", 1)[0];
    }
  }
  return null;
}

function extractCookieToken(cookiePair) {
  const eq = cookiePair.indexOf("=");
  return cookiePair.slice(eq + 1);
}

test("OB-1: parseRemoteAccessConfig validates and fails fast on misconfiguration", () => {
  assert.equal(parseRemoteAccessConfig(undefined).enabled, false);
  assert.equal(parseRemoteAccessConfig({ enabled: false }).enabled, false);
  assert.throws(() => parseRemoteAccessConfig("bad"));
  assert.throws(() => parseRemoteAccessConfig({ enabled: "yes" }));
  assert.throws(() =>
    parseRemoteAccessConfig({ enabled: true, trustedOrigins: [] }),
  );
  assert.throws(() =>
    parseRemoteAccessConfig({
      enabled: true,
      trustedOrigins: ["http://gpu-host.tailnet.ts.net"],
    }),
  );
  assert.throws(() =>
    parseRemoteAccessConfig({
      enabled: true,
      trustedOrigins: ["https://*.tailnet.ts.net"],
    }),
  );
  assert.throws(() =>
    parseRemoteAccessConfig({
      enabled: true,
      trustedOrigins: [REMOTE_ORIGIN],
      authMode: "both",
      allowedTailscaleUsers: [],
    }),
  );
  assert.throws(() =>
    parseRemoteAccessConfig({
      enabled: true,
      trustedOrigins: [REMOTE_ORIGIN],
      authMode: "tailscale-header",
      allowedTailscaleUsers: [],
    }),
  );
  assert.throws(() =>
    parseRemoteAccessConfig({
      enabled: true,
      trustedOrigins: [REMOTE_ORIGIN],
      sessionTtlHours: 0,
    }),
  );
  assert.throws(() =>
    parseRemoteAccessConfig({
      enabled: true,
      trustedOrigins: [REMOTE_ORIGIN],
      sessionTtlHours: 721,
    }),
  );

  const valid = parseRemoteAccessConfig({
    enabled: true,
    trustedOrigins: [REMOTE_ORIGIN],
    allowedTailscaleUsers: [" Operator@Example.com "],
  });
  assert.equal(valid.enabled, true);
  assert.equal(valid.authMode, "both");
  assert.deepEqual(valid.allowedTailscaleUsers, [OPERATOR_EMAIL]);
  assert.equal(valid.trustedHosts.get(REMOTE_HOST), REMOTE_ORIGIN);
});

test("OB-1: server fails fast on missing or group/world-readable auth.json", async (t) => {
  const comfy = await makeMockComfy();
  t.after(() => {
    comfy.server.closeAllConnections?.();
    comfy.server.close();
  });

  const missing = makeTempWorkspace(
    {
      remoteAccess: {
        enabled: true,
        trustedOrigins: [REMOTE_ORIGIN],
        authMode: "session",
      },
    },
    { withAuth: false },
  );
  t.after(() => rmSync(missing.dir, { recursive: true, force: true }));
  const p1 = await findFreePort();
  const s1 = spawnStation(missing.dir, p1, comfy.port);
  t.after(() => s1.stop());
  const code1 = await s1.waitExit();
  assert.notEqual(code1, 0);
  assert.match(s1.getOutput().stderr, /Missing auth credentials/);

  const openPerms = makeTempWorkspace(
    {
      remoteAccess: {
        enabled: true,
        trustedOrigins: [REMOTE_ORIGIN],
        authMode: "session",
      },
    },
    { withAuth: true, authMode: 0o644 },
  );
  t.after(() => rmSync(openPerms.dir, { recursive: true, force: true }));
  const p2 = await findFreePort();
  const s2 = spawnStation(openPerms.dir, p2, comfy.port);
  t.after(() => s2.stop());
  const code2 = await s2.waitExit();
  assert.notEqual(code2, 0);
  assert.match(s2.getOutput().stderr, /permissions are too open/);
});

test("OB-2: loopback-unchanged regression when remoteAccess is disabled", async (t) => {
  const comfy = await makeMockComfy();
  t.after(() => {
    comfy.server.closeAllConnections?.();
    comfy.server.close();
  });
  const ws = makeTempWorkspace({});
  t.after(() => rmSync(ws.dir, { recursive: true, force: true }));
  const port = await findFreePort();
  const st = spawnStation(ws.dir, port, comfy.port);
  t.after(() => st.stop());
  await st.waitReady();

  const status = await httpReq({
    port,
    path: "/api/auth/status",
    headers: { Host: `127.0.0.1:${port}` },
  });
  assert.equal(status.status, 200);
  assert.equal(status.json.remoteAccessEnabled, false);
  assert.equal(status.json.authRequired, false);
  assert.equal(status.json.authenticated, true);

  const health = await httpReq({
    port,
    path: "/api/health",
    headers: { Host: `127.0.0.1:${port}` },
  });
  assert.equal(health.status, 200);

  const forgedHost = await httpReq({
    port,
    path: "/api/health",
    headers: {
      Host: REMOTE_HOST,
      "X-Forwarded-Proto": "https",
      "Tailscale-User-Login": OPERATOR_EMAIL,
    },
  });
  assert.equal(forgedHost.status, 403);

  const sessionsDisabled = await httpReq({
    port,
    path: "/api/auth/sessions",
    headers: { Host: `127.0.0.1:${port}` },
  });
  assert.equal(sessionsDisabled.status, 404);
});

test("OB-2: authMode=both enforces spoofing guards, 401 matrix, cookie/HSTS, revocation, and backup hygiene", async (t) => {
  const comfy = await makeMockComfy();
  t.after(() => {
    comfy.server.closeAllConnections?.();
    comfy.server.close();
  });
  const ws = makeTempWorkspace(
    {
      remoteAccess: {
        enabled: true,
        trustedOrigins: [REMOTE_ORIGIN],
        authMode: "both",
        allowedTailscaleUsers: [OPERATOR_EMAIL],
        sessionTtlHours: 24,
        requireAuthOnLoopback: false,
      },
    },
    { withAuth: true },
  );
  t.after(() => rmSync(ws.dir, { recursive: true, force: true }));
  const port = await findFreePort();
  const st = spawnStation(ws.dir, port, comfy.port);
  t.after(() => st.stop());
  await st.waitReady();

  const baseRemoteHeaders = {
    Host: REMOTE_HOST,
    "X-Forwarded-Proto": "https",
    "Tailscale-User-Login": OPERATOR_EMAIL,
  };

  // Loopback continues to work without auth when requireAuthOnLoopback is false.
  const loopHealth = await httpReq({
    port,
    path: "/api/health",
    headers: { Host: `127.0.0.1:${port}` },
  });
  assert.equal(loopHealth.status, 200);

  // Proxy / Host / Origin / Fetch-Metadata spoofing checks.
  assert.equal(
    (
      await httpReq({
        port,
        path: "/api/auth/status",
        headers: { Host: "evil.example", "X-Forwarded-Proto": "https" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await httpReq({
        port,
        path: "/api/auth/status",
        headers: {
          Host: REMOTE_HOST,
          "X-Forwarded-Host": "evil.example",
          "X-Forwarded-Proto": "https",
        },
      })
    ).status,
    200, // X-Forwarded-Host is ignored; Host matched trusted origin.
  );
  assert.equal(
    (
      await httpReq({
        port,
        path: "/api/auth/status",
        headers: { Host: REMOTE_HOST }, // missing X-Forwarded-Proto: https
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await httpReq({
        port,
        path: "/api/auth/status",
        headers: { Host: REMOTE_HOST, "X-Forwarded-Proto": "http" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await httpReq({
        port,
        path: "/api/auth/status",
        headers: { ...baseRemoteHeaders, "Sec-Fetch-Site": "cross-site" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await httpReq({
        port,
        method: "POST",
        path: "/api/auth/login",
        headers: { ...baseRemoteHeaders }, // missing Origin
        body: { passphrase: PASSPHRASE },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await httpReq({
        port,
        method: "POST",
        path: "/api/auth/login",
        headers: { ...baseRemoteHeaders, Origin: "https://evil.example" },
        body: { passphrase: PASSPHRASE },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await httpReq({
        port,
        method: "POST",
        path: "/api/auth/logout",
        headers: { ...baseRemoteHeaders, Origin: "https://evil.example" },
      })
    ).status,
    403,
  );

  // Static UI shell remains loadable over HTTPS with HSTS.
  const indexRes = await httpReq({
    port,
    path: "/",
    headers: { Host: REMOTE_HOST, "X-Forwarded-Proto": "https" },
  });
  assert.equal(indexRes.status, 200);
  assert.equal(
    indexRes.headers["strict-transport-security"],
    "max-age=31536000",
  );
  const appJsRes = await httpReq({
    port,
    path: "/app.js",
    headers: { Host: REMOTE_HOST, "X-Forwarded-Proto": "https" },
  });
  assert.equal(appJsRes.status, 200);

  // Fail-closed 401 matrix across every /api/* endpoint.
  const protectedEndpoints = [
    ["GET", "/api/health"],
    ["GET", "/api/workspace"],
    ["PUT", "/api/workspace/settings"],
    ["GET", "/api/jobs"],
    ["POST", `/api/jobs/${SAMPLE_UUID}/cancel`],
    ["GET", `/api/outputs/${SAMPLE_UUID}/download`],
    ["GET", "/api/library"],
    ["GET", "/api/models"],
    ["GET", "/api/recipe"],
    ["POST", "/api/check"],
    ["GET", "/api/characters"],
    ["GET", "/api/monitor"],
    ["GET", "/api/activity"],
    ["GET", "/api/auth/sessions"],
    ["POST", "/api/auth/logout-all"],
    ["DELETE", `/api/auth/sessions/${SAMPLE_UUID}`],
  ];
  for (const [method, path] of protectedEndpoints) {
    const res = await httpReq({
      port,
      method,
      path,
      headers: { ...baseRemoteHeaders, Origin: REMOTE_ORIGIN },
      body: method === "GET" ? undefined : {},
    });
    assert.equal(
      res.status,
      401,
      `Expected 401 for unauthenticated ${method} ${path}, got ${res.status}`,
    );
    assert.deepEqual(res.json, { authRequired: true });
  }

  // authMode=both rejects valid passphrase without allowlisted Tailscale-User-Login.
  const wrongUserLogin = await httpReq({
    port,
    method: "POST",
    path: "/api/auth/login",
    headers: {
      Host: REMOTE_HOST,
      "X-Forwarded-Proto": "https",
      Origin: REMOTE_ORIGIN,
      "Tailscale-User-Login": "intruder@example.com",
    },
    body: { passphrase: PASSPHRASE },
  });
  assert.equal(wrongUserLogin.status, 401);

  // Valid login sets hardened __Host-station_session cookie + HSTS.
  const loginRes = await httpReq({
    port,
    method: "POST",
    path: "/api/auth/login",
    headers: { ...baseRemoteHeaders, Origin: REMOTE_ORIGIN },
    body: { passphrase: PASSPHRASE, label: "Laptop Test" },
  });
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.json.authenticated, true);
  assert.equal(loginRes.headers["strict-transport-security"], "max-age=31536000");
  const setCookie = Array.isArray(loginRes.headers["set-cookie"])
    ? loginRes.headers["set-cookie"].join("; ")
    : String(loginRes.headers["set-cookie"] || "");
  assert.match(setCookie, /^__Host-station_session=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /Path=\//);
  const cookiePair = extractCookiePair(
    loginRes.headers["set-cookie"],
    "__Host-station_session",
  );
  assert.ok(cookiePair);
  const rawToken = extractCookieToken(cookiePair);

  // Valid session works only with allowlisted Tailscale user.
  const authedHealth = await httpReq({
    port,
    path: "/api/health",
    headers: { ...baseRemoteHeaders, Cookie: cookiePair },
  });
  assert.equal(authedHealth.status, 200);

  const swappedUser = await httpReq({
    port,
    path: "/api/health",
    headers: {
      Host: REMOTE_HOST,
      "X-Forwarded-Proto": "https",
      "Tailscale-User-Login": "other@example.com",
      Cookie: cookiePair,
    },
  });
  assert.equal(swappedUser.status, 401);

  // Sessions list omits token_hash.
  const sessionsRes = await httpReq({
    port,
    path: "/api/auth/sessions",
    headers: { ...baseRemoteHeaders, Cookie: cookiePair },
  });
  assert.equal(sessionsRes.status, 200);
  assert.equal(sessionsRes.json.sessions.length, 1);
  assert.equal(sessionsRes.json.sessions[0].label, "Laptop Test");
  assert.equal(sessionsRes.json.sessions[0].current, true);
  assert.equal("token_hash" in sessionsRes.json.sessions[0], false);
  const sessionId = sessionsRes.json.sessions[0].id;

  // Backup token-leak check: raw passphrase and raw cookie token never appear in station.json or SQLite backup.
  const backupRun = spawnSync(
    process.execPath,
    [join(repoRoot, "src/backup.ts")],
    { cwd: ws.dir, encoding: "utf8" },
  );
  assert.equal(backupRun.status, 0, backupRun.stderr);
  assert.equal(statSync(join(ws.dir, DEFAULT_AUTH_PATH)).mode & 0o777, 0o600);
  assert.ok(!readFileSync(join(ws.dir, "station.json"), "utf8").includes(PASSPHRASE));
  const backupFiles = readdirSync(join(ws.dir, ".station/backups")).filter((f) =>
    /^jobs-\d{13}\.sqlite$/.test(f),
  );
  assert.ok(backupFiles.length >= 1);
  const backupBytes = readFileSync(
    join(ws.dir, ".station/backups", backupFiles[0]),
  );
  assert.ok(!backupBytes.includes(Buffer.from(rawToken, "utf8")));
  assert.ok(!backupBytes.includes(Buffer.from(PASSPHRASE, "utf8")));

  // Create second session and revoke it individually.
  const login2 = await httpReq({
    port,
    method: "POST",
    path: "/api/auth/login",
    headers: { ...baseRemoteHeaders, Origin: REMOTE_ORIGIN },
    body: { passphrase: PASSPHRASE, label: "Second Device" },
  });
  assert.equal(login2.status, 200);
  const cookie2 = extractCookiePair(
    login2.headers["set-cookie"],
    "__Host-station_session",
  );
  const revokeRes = await httpReq({
    port,
    method: "DELETE",
    path: `/api/auth/sessions/${sessionId}`,
    headers: { ...baseRemoteHeaders, Origin: REMOTE_ORIGIN, Cookie: cookie2 },
  });
  assert.equal(revokeRes.status, 200);
  assert.equal(
    (
      await httpReq({
        port,
        path: "/api/health",
        headers: { ...baseRemoteHeaders, Cookie: cookiePair },
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await httpReq({
        port,
        path: "/api/health",
        headers: { ...baseRemoteHeaders, Cookie: cookie2 },
      })
    ).status,
    200,
  );

  // Logout-all revokes remaining sessions.
  const logoutAll = await httpReq({
    port,
    method: "POST",
    path: "/api/auth/logout-all",
    headers: { ...baseRemoteHeaders, Origin: REMOTE_ORIGIN, Cookie: cookie2 },
  });
  assert.equal(logoutAll.status, 200);
  assert.equal(logoutAll.json.revoked, 1);
  assert.equal(
    (
      await httpReq({
        port,
        path: "/api/health",
        headers: { ...baseRemoteHeaders, Cookie: cookie2 },
      })
    ).status,
    401,
  );

  // Expired session row is rejected immediately.
  const login3 = await httpReq({
    port,
    method: "POST",
    path: "/api/auth/login",
    headers: { ...baseRemoteHeaders, Origin: REMOTE_ORIGIN },
    body: { passphrase: PASSPHRASE, label: "Expiring Device" },
  });
  const cookie3 = extractCookiePair(
    login3.headers["set-cookie"],
    "__Host-station_session",
  );
  const db = new DatabaseSync(join(ws.dir, ".station/jobs.sqlite"));
  db.prepare("UPDATE auth_sessions SET expires_at=? WHERE label=?").run(
    Date.now() - 1000,
    "Expiring Device",
  );
  db.close();
  assert.equal(
    (
      await httpReq({
        port,
        path: "/api/health",
        headers: { ...baseRemoteHeaders, Cookie: cookie3 },
      })
    ).status,
    401,
  );

  // Logout clears cookie.
  const login4 = await httpReq({
    port,
    method: "POST",
    path: "/api/auth/login",
    headers: { ...baseRemoteHeaders, Origin: REMOTE_ORIGIN },
    body: { passphrase: PASSPHRASE, label: "Logout Device" },
  });
  const cookie4 = extractCookiePair(
    login4.headers["set-cookie"],
    "__Host-station_session",
  );
  const logoutRes = await httpReq({
    port,
    method: "POST",
    path: "/api/auth/logout",
    headers: { ...baseRemoteHeaders, Origin: REMOTE_ORIGIN, Cookie: cookie4 },
  });
  assert.equal(logoutRes.status, 200);
  assert.match(String(logoutRes.headers["set-cookie"]), /Max-Age=0/);
  assert.equal(
    (
      await httpReq({
        port,
        path: "/api/health",
        headers: { ...baseRemoteHeaders, Cookie: cookie4 },
      })
    ).status,
    401,
  );
});

test("OB-2: authMode=tailscale-header, session rate limiting (429), and requireAuthOnLoopback", async (t) => {
  const comfy = await makeMockComfy();
  t.after(() => {
    comfy.server.closeAllConnections?.();
    comfy.server.close();
  });

  // tailscale-header mode
  const tsWs = makeTempWorkspace({
    remoteAccess: {
      enabled: true,
      trustedOrigins: [REMOTE_ORIGIN],
      authMode: "tailscale-header",
      allowedTailscaleUsers: [OPERATOR_EMAIL],
    },
  });
  t.after(() => rmSync(tsWs.dir, { recursive: true, force: true }));
  const p1 = await findFreePort();
  const s1 = spawnStation(tsWs.dir, p1, comfy.port);
  t.after(() => s1.stop());
  await s1.waitReady();

  assert.equal(
    (
      await httpReq({
        port: p1,
        path: "/api/health",
        headers: {
          Host: REMOTE_HOST,
          "X-Forwarded-Proto": "https",
          "Tailscale-User-Login": OPERATOR_EMAIL,
        },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await httpReq({
        port: p1,
        path: "/api/health",
        headers: {
          Host: REMOTE_HOST,
          "X-Forwarded-Proto": "https",
          "Tailscale-User-Login": "stranger@example.com",
        },
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await httpReq({
        port: p1,
        method: "POST",
        path: "/api/auth/login",
        headers: {
          Host: REMOTE_HOST,
          "X-Forwarded-Proto": "https",
          Origin: REMOTE_ORIGIN,
          "Tailscale-User-Login": OPERATOR_EMAIL,
        },
        body: { passphrase: PASSPHRASE },
      })
    ).status,
    400,
  );
  await s1.stop();

  // session mode + requireAuthOnLoopback + rate limit (5 per identity, 10 global)
  const sessWs = makeTempWorkspace(
    {
      remoteAccess: {
        enabled: true,
        trustedOrigins: [REMOTE_ORIGIN],
        authMode: "session",
        requireAuthOnLoopback: true,
      },
    },
    { withAuth: true },
  );
  t.after(() => rmSync(sessWs.dir, { recursive: true, force: true }));
  const p2 = await findFreePort();
  const s2 = spawnStation(sessWs.dir, p2, comfy.port);
  t.after(() => s2.stop());
  await s2.waitReady();

  const loopOrigin = `http://127.0.0.1:${p2}`;
  assert.equal(
    (
      await httpReq({
        port: p2,
        path: "/api/health",
        headers: { Host: `127.0.0.1:${p2}` },
      })
    ).status,
    401,
  );

  // Loopback HTTP cookie omits Secure and does NOT use __Host- prefix.
  const loopLogin = await httpReq({
    port: p2,
    method: "POST",
    path: "/api/auth/login",
    headers: { Host: `127.0.0.1:${p2}`, Origin: loopOrigin },
    body: { passphrase: PASSPHRASE },
  });
  assert.equal(loopLogin.status, 200);
  const loopSetCookie = String(loopLogin.headers["set-cookie"] || "");
  assert.match(loopSetCookie, /^station_session=/);
  assert.doesNotMatch(loopSetCookie, /Secure/);
  assert.match(loopSetCookie, /HttpOnly/);
  assert.match(loopSetCookie, /SameSite=Strict/);

  // 5 failures for one identity trigger 429 + Retry-After.
  for (let i = 0; i < 5; i++) {
    const r = await httpReq({
      port: p2,
      method: "POST",
      path: "/api/auth/login",
      headers: {
        Host: REMOTE_HOST,
        "X-Forwarded-Proto": "https",
        Origin: REMOTE_ORIGIN,
        "Tailscale-User-Login": "attacker-a@example.com",
      },
      body: { passphrase: "wrong-passphrase-12345" },
    });
    assert.equal(r.status, 401);
  }
  const limited = await httpReq({
    port: p2,
    method: "POST",
    path: "/api/auth/login",
    headers: {
      Host: REMOTE_HOST,
      "X-Forwarded-Proto": "https",
      Origin: REMOTE_ORIGIN,
      "Tailscale-User-Login": "attacker-a@example.com",
    },
    body: { passphrase: PASSPHRASE },
  });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers["retry-after"]) >= 1);

  // Header-churn bypass hits the global bucket (10 failures total).
  for (let i = 0; i < 5; i++) {
    const r = await httpReq({
      port: p2,
      method: "POST",
      path: "/api/auth/login",
      headers: {
        Host: REMOTE_HOST,
        "X-Forwarded-Proto": "https",
        Origin: REMOTE_ORIGIN,
        "Tailscale-User-Login": `attacker-b-${i}@example.com`,
      },
      body: { passphrase: "wrong-passphrase-12345" },
    });
    assert.equal(r.status, 401);
  }
  const globalLimited = await httpReq({
    port: p2,
    method: "POST",
    path: "/api/auth/login",
    headers: {
      Host: REMOTE_HOST,
      "X-Forwarded-Proto": "https",
      Origin: REMOTE_ORIGIN,
      "Tailscale-User-Login": "fresh-header@example.com",
    },
    body: { passphrase: PASSPHRASE },
  });
  assert.equal(globalLimited.status, 429);
});

test("OB-1: auth-cli.ts enforces min length, 0600 mode, safe status, and session revocation", async (t) => {
  const comfy = await makeMockComfy();
  t.after(() => {
    comfy.server.closeAllConnections?.();
    comfy.server.close();
  });
  const ws = makeTempWorkspace({
    remoteAccess: {
      enabled: true,
      trustedOrigins: [REMOTE_ORIGIN],
      authMode: "session",
      requireAuthOnLoopback: true,
    },
  });
  t.after(() => rmSync(ws.dir, { recursive: true, force: true }));

  const cli = join(repoRoot, "src/auth-cli.ts");

  // Rejects short passphrase.
  const tooShort = spawnSync(process.execPath, [cli, "set-password"], {
    cwd: ws.dir,
    input: "short\n",
    encoding: "utf8",
  });
  assert.notEqual(tooShort.status, 0);
  assert.equal(existsSync(join(ws.dir, DEFAULT_AUTH_PATH)), false);

  // Writes 0600 auth.json without leaking passphrase.
  const set1 = spawnSync(process.execPath, [cli, "set-password"], {
    cwd: ws.dir,
    input: PASSPHRASE + "\n",
    encoding: "utf8",
  });
  assert.equal(set1.status, 0, set1.stderr);
  assert.ok(!set1.stdout.includes(PASSPHRASE));
  assert.equal(statSync(join(ws.dir, DEFAULT_AUTH_PATH)).mode & 0o777, 0o600);

  // status hides hash & salt.
  const statusRes = spawnSync(process.execPath, [cli, "status"], {
    cwd: ws.dir,
    encoding: "utf8",
  });
  assert.equal(statusRes.status, 0, statusRes.stderr);
  const parsedStatus = JSON.parse(statusRes.stdout);
  assert.equal(parsedStatus.configured, true);
  assert.equal(parsedStatus.mode, "0600");
  assert.ok(!statusRes.stdout.includes("hash"));
  assert.ok(!statusRes.stdout.includes("salt"));

  // Start Station and sign in to test rotation revocation.
  const port = await findFreePort();
  const st = spawnStation(ws.dir, port, comfy.port);
  t.after(() => st.stop());
  await st.waitReady();

  const origin = `http://127.0.0.1:${port}`;
  const login1 = await httpReq({
    port,
    method: "POST",
    path: "/api/auth/login",
    headers: { Host: `127.0.0.1:${port}`, Origin: origin },
    body: { passphrase: PASSPHRASE },
  });
  assert.equal(login1.status, 200);
  const cookie1 = extractCookiePair(
    login1.headers["set-cookie"],
    "station_session",
  );

  // --keep-sessions preserves existing session.
  const rotateKeep = spawnSync(
    process.execPath,
    [cli, "set-password", "--keep-sessions"],
    {
      cwd: ws.dir,
      input: ALT_PASSPHRASE + "\n",
      encoding: "utf8",
    },
  );
  assert.equal(rotateKeep.status, 0, rotateKeep.stderr);
  assert.equal(
    (
      await httpReq({
        port,
        path: "/api/health",
        headers: { Host: `127.0.0.1:${port}`, Cookie: cookie1 },
      })
    ).status,
    200,
  );

  // Default set-password revokes active sessions.
  const rotateRevoke = spawnSync(process.execPath, [cli, "set-password"], {
    cwd: ws.dir,
    input: PASSPHRASE + "\n",
    encoding: "utf8",
  });
  assert.equal(rotateRevoke.status, 0, rotateRevoke.stderr);
  assert.equal(JSON.parse(rotateRevoke.stdout).sessionsRevoked, 1);
  assert.equal(
    (
      await httpReq({
        port,
        path: "/api/health",
        headers: { Host: `127.0.0.1:${port}`, Cookie: cookie1 },
      })
    ).status,
    401,
  );

  // revoke-sessions clears newly created session.
  const login2 = await httpReq({
    port,
    method: "POST",
    path: "/api/auth/login",
    headers: { Host: `127.0.0.1:${port}`, Origin: origin },
    body: { passphrase: PASSPHRASE },
  });
  const cookie2 = extractCookiePair(
    login2.headers["set-cookie"],
    "station_session",
  );
  const revAll = spawnSync(process.execPath, [cli, "revoke-sessions"], {
    cwd: ws.dir,
    encoding: "utf8",
  });
  assert.equal(revAll.status, 0, revAll.stderr);
  assert.equal(JSON.parse(revAll.stdout).revoked, 1);
  assert.equal(
    (
      await httpReq({
        port,
        path: "/api/health",
        headers: { Host: `127.0.0.1:${port}`, Cookie: cookie2 },
      })
    ).status,
    401,
  );
});
