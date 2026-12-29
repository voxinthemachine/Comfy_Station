import {
  createHash,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { IncomingMessage } from "node:http";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

export type AuthMode = "both" | "session" | "tailscale-header";

export type RemoteAccessConfig = {
  enabled: boolean;
  trustedOrigins: string[];
  trustedHosts: Map<string, string>;
  authMode: AuthMode;
  allowedTailscaleUsers: string[];
  sessionTtlHours: number;
  requireAuthOnLoopback: boolean;
};

export type AuthFileRecord = {
  version: 1;
  kdf: "scrypt";
  N: number;
  r: number;
  p: number;
  keylen: number;
  salt: string;
  hash: string;
  updatedAt: string;
};

export type SessionRow = {
  id: string;
  token_hash: string;
  label: string;
  tailscale_user: string | null;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
  revoked_at: number | null;
};

export type SessionSummary = {
  id: string;
  label: string;
  tailscaleUser: string | null;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  current: boolean;
};

export type AuthRequestContext = {
  host: string;
  expectedOrigin: string;
  isRemote: boolean;
  isHttps: boolean;
  authRequired: boolean;
  authenticated: boolean;
  tailscaleUser: string | null;
  tailscaleUserAllowed: boolean;
  cookieName: string;
  session: SessionRow | null;
};

export type ResolveRequestResult =
  | { ok: true; ctx: AuthRequestContext }
  | { ok: false; status: number; message: string };

export type AuthStatus = {
  remoteAccessEnabled: boolean;
  isRemote: boolean;
  authRequired: boolean;
  authenticated: boolean;
  authMode: AuthMode;
  tailscaleUserAllowed: boolean;
  tailscaleUser: string | null;
  session: {
    id: string;
    label: string;
    createdAt: number;
    expiresAt: number;
  } | null;
};

export type LoginResult =
  | { ok: true; status: AuthStatus; cookie: string }
  | { ok: false; status: number; message: string; retryAfterSec?: number };

export type AuthManagerOptions = {
  listenPort: number;
  authFilePath?: string;
  now?: () => number;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  globalRateLimitMax?: number;
};

export type AuthManager = {
  resolveRequest: (req: IncomingMessage) => ResolveRequestResult;
  status: (ctx: AuthRequestContext) => AuthStatus;
  login: (ctx: AuthRequestContext, body: unknown, userAgent?: string) => LoginResult;
  logout: (ctx: AuthRequestContext) => { cookie: string };
  logoutAll: (ctx: AuthRequestContext) => { revoked: number; cookie: string };
  listSessions: (ctx: AuthRequestContext) => SessionSummary[];
  revokeSession: (
    ctx: AuthRequestContext,
    id: string,
  ) => { revoked: boolean; clearCookie: boolean; cookie: string | null };
  revokeAllSessions: () => number;
  countActiveSessions: () => number;
};

export const DEFAULT_AUTH_PATH = ".station/auth.json";
export const MIN_PASSPHRASE_LENGTH = 12;
export const MAX_PASSPHRASE_LENGTH = 256;
export const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keylen: 64 } as const;

const SESSION_TOUCH_INTERVAL_MS = 60_000;
const SESSION_PRUNE_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function disabledRemoteAccess(): RemoteAccessConfig {
  return {
    enabled: false,
    trustedOrigins: [],
    trustedHosts: new Map(),
    authMode: "session",
    allowedTailscaleUsers: [],
    sessionTtlHours: 168,
    requireAuthOnLoopback: false,
  };
}

export function parseRemoteAccessConfig(raw: unknown): RemoteAccessConfig {
  if (raw === undefined || raw === null) return disabledRemoteAccess();
  if (!isPlainObject(raw)) {
    throw Error("station.json remoteAccess must be an object");
  }
  const enabled = raw.enabled === undefined ? false : raw.enabled;
  if (typeof enabled !== "boolean") {
    throw Error("station.json remoteAccess.enabled must be a boolean");
  }
  const requireAuthOnLoopback =
    raw.requireAuthOnLoopback === undefined ? false : raw.requireAuthOnLoopback;
  if (typeof requireAuthOnLoopback !== "boolean") {
    throw Error("station.json remoteAccess.requireAuthOnLoopback must be a boolean");
  }
  if (!enabled) return disabledRemoteAccess();

  const trustedHosts = new Map<string, string>();
  const trustedOrigins: string[] = [];
  if (raw.trustedOrigins !== undefined) {
    if (!Array.isArray(raw.trustedOrigins)) {
      throw Error("station.json remoteAccess.trustedOrigins must be an array");
    }
    for (const item of raw.trustedOrigins) {
      if (typeof item !== "string" || !item.trim()) {
        throw Error("station.json remoteAccess.trustedOrigins entries must be non-empty strings");
      }
      const trimmed = item.trim();
      if (trimmed.includes("*")) {
        throw Error("station.json remoteAccess.trustedOrigins must not contain wildcards");
      }
      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        throw Error(`Invalid trusted origin URL: ${trimmed}`);
      }
      if (parsed.protocol !== "https:") {
        throw Error(`Trusted origin must use https://: ${trimmed}`);
      }
      if (parsed.username || parsed.password) {
        throw Error(`Trusted origin must not contain credentials: ${trimmed}`);
      }
      if (
        (parsed.pathname && parsed.pathname !== "/") ||
        parsed.search ||
        parsed.hash
      ) {
        throw Error(`Trusted origin must not contain path, query, or fragment: ${trimmed}`);
      }
      const canonical = parsed.origin;
      const hostKey = parsed.host.toLowerCase();
      if (!trustedHosts.has(hostKey)) {
        trustedHosts.set(hostKey, canonical);
        trustedOrigins.push(canonical);
      }
    }
  }
  if (trustedOrigins.length === 0 && !requireAuthOnLoopback) {
    throw Error(
      "station.json remoteAccess.trustedOrigins must contain at least one https:// origin when enabled",
    );
  }

  const allowedSet = new Set<string>();
  if (raw.allowedTailscaleUsers !== undefined) {
    if (!Array.isArray(raw.allowedTailscaleUsers)) {
      throw Error("station.json remoteAccess.allowedTailscaleUsers must be an array");
    }
    for (const entry of raw.allowedTailscaleUsers) {
      if (typeof entry !== "string") {
        throw Error("station.json remoteAccess.allowedTailscaleUsers entries must be strings");
      }
      const normalized = entry.trim().toLowerCase();
      if (!normalized || /[\s\x00-\x1f\x7f]/.test(normalized)) {
        throw Error("Invalid Tailscale user entry in allowedTailscaleUsers");
      }
      allowedSet.add(normalized);
    }
  }
  const allowedTailscaleUsers = [...allowedSet];

  const defaultMode: AuthMode =
    allowedTailscaleUsers.length > 0 ? "both" : "session";
  const authModeRaw = raw.authMode === undefined ? defaultMode : raw.authMode;
  if (
    authModeRaw !== "both" &&
    authModeRaw !== "session" &&
    authModeRaw !== "tailscale-header"
  ) {
    throw Error(
      'station.json remoteAccess.authMode must be "both", "session", or "tailscale-header"',
    );
  }
  if (
    (authModeRaw === "both" || authModeRaw === "tailscale-header") &&
    allowedTailscaleUsers.length === 0
  ) {
    throw Error(
      `station.json remoteAccess.allowedTailscaleUsers must be non-empty for authMode "${authModeRaw}"`,
    );
  }

  if (requireAuthOnLoopback && authModeRaw === "tailscale-header") {
    throw Error(
      'station.json remoteAccess.requireAuthOnLoopback cannot be combined with authMode "tailscale-header" (loopback has no Tailscale identity header and passphrase login is disabled)',
    );
  }
  const ttlRaw = raw.sessionTtlHours === undefined ? 168 : raw.sessionTtlHours;
  if (
    typeof ttlRaw !== "number" ||
    !Number.isInteger(ttlRaw) ||
    ttlRaw < 1 ||
    ttlRaw > 720
  ) {
    throw Error("station.json remoteAccess.sessionTtlHours must be an integer between 1 and 720");
  }

  return {
    enabled: true,
    trustedOrigins,
    trustedHosts,
    authMode: authModeRaw,
    allowedTailscaleUsers,
    sessionTtlHours: ttlRaw,
    requireAuthOnLoopback,
  };
}

export function hashPassphrase(passphrase: string): AuthFileRecord {
  if (typeof passphrase !== "string") {
    throw Error("Passphrase must be a string");
  }
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw Error(
      `Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters long`,
    );
  }
  if (passphrase.length > MAX_PASSPHRASE_LENGTH) {
    throw Error(
      `Passphrase must be at most ${MAX_PASSPHRASE_LENGTH} characters long`,
    );
  }
  const salt = randomBytes(16);
  const derived = scryptSync(passphrase, salt, SCRYPT_PARAMS.keylen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    maxmem: 64 * 1024 * 1024,
  });
  return {
    version: 1,
    kdf: "scrypt",
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    keylen: SCRYPT_PARAMS.keylen,
    salt: salt.toString("base64"),
    hash: derived.toString("base64"),
    updatedAt: new Date().toISOString(),
  };
}

export function writeAuthFile(filePath: string, record: AuthFileRecord): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = join(dir, `.auth-${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}.tmp`);
  try {
    writeFileSync(tmpPath, JSON.stringify(record, null, 2) + "\n", {
      mode: 0o600,
    });
    chmodSync(tmpPath, 0o600);
    renameSync(tmpPath, filePath);
    chmodSync(filePath, 0o600);
  } catch (err) {
    if (existsSync(tmpPath)) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup errors.
      }
    }
    throw err;
  }
}

export function readAuthFile(filePath: string): AuthFileRecord | null {
  if (!existsSync(filePath)) return null;
  const st = statSync(filePath);
  if (!st.isFile()) {
    throw Error(`Auth file is not a regular file: ${filePath}`);
  }
  if ((st.mode & 0o077) !== 0) {
    throw Error(
      `Auth file permissions are too open (${(st.mode & 0o777).toString(8)}); run chmod 600 ${filePath}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    throw Error(`Auth file contains invalid JSON: ${filePath}`);
  }
  if (!isPlainObject(parsed)) {
    throw Error(`Auth file schema is invalid: ${filePath}`);
  }
  const { version, kdf, N, r, p, keylen, salt, hash, updatedAt } = parsed;
  if (version !== 1 || kdf !== "scrypt") {
    throw Error(`Unsupported auth file version or KDF: ${filePath}`);
  }
  if (
    typeof N !== "number" ||
    !Number.isInteger(N) ||
    N < 1024 ||
    N > 1048576 ||
    (N & (N - 1)) !== 0 ||
    typeof r !== "number" ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > 32 ||
    typeof p !== "number" ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > 16 ||
    typeof keylen !== "number" ||
    !Number.isInteger(keylen) ||
    keylen < 32 ||
    keylen > 128
  ) {
    throw Error(`Invalid scrypt parameters in auth file: ${filePath}`);
  }
  if (
    typeof salt !== "string" ||
    !salt.length ||
    !BASE64_RE.test(salt) ||
    typeof hash !== "string" ||
    !hash.length ||
    !BASE64_RE.test(hash) ||
    typeof updatedAt !== "string" ||
    !updatedAt.length
  ) {
    throw Error(`Invalid salt, hash, or timestamp in auth file: ${filePath}`);
  }
  const saltBuf = Buffer.from(salt, "base64");
  const hashBuf = Buffer.from(hash, "base64");
  if (saltBuf.length < 16 || hashBuf.length !== keylen) {
    throw Error(`Invalid decoded salt or hash length in auth file: ${filePath}`);
  }
  return {
    version: 1,
    kdf: "scrypt",
    N,
    r,
    p,
    keylen,
    salt,
    hash,
    updatedAt,
  };
}

export function verifyPassphrase(
  passphrase: string,
  record: AuthFileRecord,
): boolean {
  if (typeof passphrase !== "string" || !passphrase.length) return false;
  if (passphrase.length > MAX_PASSPHRASE_LENGTH) return false;
  try {
    const salt = Buffer.from(record.salt, "base64");
    const expected = Buffer.from(record.hash, "base64");
    if (expected.length !== record.keylen) return false;
    const derived = scryptSync(passphrase, salt, record.keylen, {
      N: record.N,
      r: record.r,
      p: record.p,
      maxmem: 128 * 1024 * 1024,
    });
    return (
      derived.length === expected.length && timingSafeEqual(derived, expected)
    );
  } catch {
    return false;
  }
}

export function initAuthTables(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS auth_sessions(
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    tailscale_user TEXT,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER
  );`);
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function isLoopbackAddress(addr: string | undefined): boolean {
  return (
    addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1"
  );
}

function getSingleHeader(
  headers: IncomingMessage["headers"],
  name: string,
): string | null {
  const value = headers[name];
  if (typeof value === "string") return value;
  return null;
}

function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      const v = part.slice(eq + 1).trim();
      return v || null;
    }
  }
  return null;
}

function serializeCookie(
  name: string,
  value: string,
  isHttps: boolean,
  maxAgeSec: number,
): string {
  const attrs = [
    `${name}=${value}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/",
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

function sanitizeLabel(raw: unknown, userAgent?: string): string {
  if (typeof raw === "string") {
    const cleaned = raw
      .replace(/[\x00-\x1f\x7f]/g, "")
      .trim()
      .slice(0, 80);
    if (cleaned) return cleaned;
  }
  if (userAgent) {
    const cleanedUa = userAgent
      .replace(/[\x00-\x1f\x7f]/g, "")
      .trim();
    if (cleanedUa) {
      const browser =
        cleanedUa.match(/(Firefox|Edg|Chrome|Safari|Electron)\/[\d.]+/)?.[0] ||
        "";
      const os =
        cleanedUa.match(/(Linux|Windows NT [\d.]+|Mac OS X [\d_]+)/)?.[0] || "";
      const summary = [browser, os].filter(Boolean).join(" · ").slice(0, 80);
      if (summary) return summary;
    }
  }
  return "Browser session";
}

export function createAuthManager(
  db: DatabaseSync,
  config: RemoteAccessConfig,
  options: AuthManagerOptions,
): AuthManager {
  const authFilePath = options.authFilePath ?? DEFAULT_AUTH_PATH;
  const now = options.now ?? (() => Date.now());
  const rateLimitMax = options.rateLimitMax ?? 5;
  const globalRateLimitMax =
    options.globalRateLimitMax ?? Math.max(rateLimitMax * 2, 10);
  const rateLimitWindowMs = options.rateLimitWindowMs ?? 15 * 60 * 1000;
  const sessionTtlMs = config.sessionTtlHours * 60 * 60 * 1000;
  const sessionTtlSec = config.sessionTtlHours * 60 * 60;
  const loopbackHost = `127.0.0.1:${options.listenPort}`;
  const loopbackOrigin = `http://${loopbackHost}`;

  initAuthTables(db);

  if (
    config.enabled &&
    (config.authMode === "session" || config.authMode === "both")
  ) {
    const record = readAuthFile(authFilePath);
    if (!record) {
      throw Error(
        `Missing auth credentials at ${authFilePath}. Run "node src/auth-cli.ts set-password" before enabling remoteAccess.`,
      );
    }
  }

  const failures = new Map<string, number[]>();

  function pruneBucket(key: string, ts: number): number[] {
    const cutoff = ts - rateLimitWindowMs;
    const kept = (failures.get(key) ?? []).filter((t) => t > cutoff);
    if (kept.length) failures.set(key, kept);
    else failures.delete(key);
    return kept;
  }

  function bucketKey(ctx: AuthRequestContext): string {
    return ctx.tailscaleUser ? `ts:${ctx.tailscaleUser}` : `host:${ctx.host}`;
  }

  function checkRateLimit(ctx: AuthRequestContext, ts: number): {
    limited: boolean;
    retryAfterSec: number;
  } {
    const idHits = pruneBucket(bucketKey(ctx), ts);
    const globalHits = pruneBucket("__global__", ts);
    let retryAfterMs = 0;
    if (idHits.length >= rateLimitMax) {
      retryAfterMs = Math.max(retryAfterMs, idHits[0] + rateLimitWindowMs - ts);
    }
    if (globalHits.length >= globalRateLimitMax) {
      retryAfterMs = Math.max(
        retryAfterMs,
        globalHits[0] + rateLimitWindowMs - ts,
      );
    }
    if (retryAfterMs > 0) {
      return { limited: true, retryAfterSec: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
    }
    return { limited: false, retryAfterSec: 0 };
  }

  function recordFailure(ctx: AuthRequestContext, ts: number): void {
    const key = bucketKey(ctx);
    const idHits = pruneBucket(key, ts);
    idHits.push(ts);
    failures.set(key, idHits);
    const globalHits = pruneBucket("__global__", ts);
    globalHits.push(ts);
    failures.set("__global__", globalHits);
  }

  function clearIdentityFailures(ctx: AuthRequestContext): void {
    failures.delete(bucketKey(ctx));
  }

  function pruneSessions(ts: number): void {
    db.prepare(
      "DELETE FROM auth_sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)",
    ).run(ts - SESSION_PRUNE_AGE_MS, ts - SESSION_PRUNE_AGE_MS);
  }

  function revokeAllSessions(): number {
    const res = db
      .prepare("UPDATE auth_sessions SET revoked_at=? WHERE revoked_at IS NULL")
      .run(now());
    return Number(res.changes ?? 0);
  }

  function countActiveSessions(): number {
    const row = db
      .prepare(
        "SELECT count(*) AS count FROM auth_sessions WHERE revoked_at IS NULL AND expires_at > ?",
      )
      .get(now()) as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  function status(ctx: AuthRequestContext): AuthStatus {
    return {
      remoteAccessEnabled: config.enabled,
      isRemote: ctx.isRemote,
      authRequired: ctx.authRequired,
      authenticated: ctx.authenticated,
      authMode: config.authMode,
      tailscaleUserAllowed: ctx.tailscaleUserAllowed,
      tailscaleUser: ctx.tailscaleUser,
      session: ctx.session
        ? {
            id: ctx.session.id,
            label: ctx.session.label,
            createdAt: ctx.session.created_at,
            expiresAt: ctx.session.expires_at,
          }
        : null,
    };
  }

  return {
    resolveRequest(req: IncomingMessage): ResolveRequestResult {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        return { ok: false, status: 403, message: "Forbidden" };
      }
      const rawHost = getSingleHeader(req.headers, "host");
      if (!rawHost) {
        return { ok: false, status: 403, message: "Forbidden" };
      }
      const host = rawHost.toLowerCase();

      let isRemote = false;
      let isHttps = false;
      let expectedOrigin = "";

      if (rawHost === loopbackHost) {
        isRemote = false;
        isHttps = false;
        expectedOrigin = loopbackOrigin;
      } else if (config.enabled && config.trustedHosts.has(host)) {
        const proto = getSingleHeader(req.headers, "x-forwarded-proto");
        if (!proto || proto.trim().toLowerCase() !== "https") {
          return { ok: false, status: 403, message: "Forbidden" };
        }
        isRemote = true;
        isHttps = true;
        expectedOrigin = config.trustedHosts.get(host)!;
      } else {
        return { ok: false, status: 403, message: "Forbidden" };
      }

      const fetchSite = req.headers["sec-fetch-site"];
      if (
        fetchSite !== undefined &&
        !["same-origin", "none"].includes(String(fetchSite))
      ) {
        return { ok: false, status: 403, message: "Forbidden" };
      }

      const originHeader = req.headers.origin;
      if (originHeader !== undefined && originHeader !== expectedOrigin) {
        return { ok: false, status: 403, message: "Forbidden" };
      }
      const method = (req.method || "GET").toUpperCase();
      if (!["GET", "HEAD"].includes(method) && originHeader !== expectedOrigin) {
        return { ok: false, status: 403, message: "Forbidden" };
      }

      let tailscaleUser: string | null = null;
      let tailscaleUserAllowed = false;
      if (isRemote && isLoopbackAddress(req.socket.remoteAddress)) {
        const tsHeader = getSingleHeader(req.headers, "tailscale-user-login");
        if (tsHeader) {
          const normalized = tsHeader.trim().toLowerCase();
          if (normalized && !/[\s\x00-\x1f\x7f]/.test(normalized)) {
            tailscaleUser = normalized;
            tailscaleUserAllowed = config.allowedTailscaleUsers.includes(normalized);
          }
        }
      }

      const authRequired =
        config.enabled && (isRemote || config.requireAuthOnLoopback);
      const cookieName = isHttps ? "__Host-station_session" : "station_session";
      const ts = now();

      let session: SessionRow | null = null;
      if (authRequired) {
        const rawCookie = parseCookie(
          getSingleHeader(req.headers, "cookie"),
          cookieName,
        );
        if (rawCookie) {
          const tokenHash = hashToken(rawCookie);
          const row = db
            .prepare(
              "SELECT id, token_hash, label, tailscale_user, created_at, last_seen_at, expires_at, revoked_at FROM auth_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?",
            )
            .get(tokenHash, ts) as unknown as SessionRow | undefined;
          if (row) {
            session = row;
            if (ts - row.last_seen_at >= SESSION_TOUCH_INTERVAL_MS) {
              db.prepare(
                "UPDATE auth_sessions SET last_seen_at=? WHERE id=?",
              ).run(ts, row.id);
              session = { ...row, last_seen_at: ts };
            }
          }
        }
      }

      let authenticated = false;
      if (!authRequired) {
        authenticated = true;
      } else if (config.authMode === "tailscale-header") {
        authenticated = isRemote ? tailscaleUserAllowed : false;
      } else if (config.authMode === "session") {
        authenticated = Boolean(session);
      } else {
        // authMode === "both"
        if (isRemote) {
          authenticated =
            Boolean(session) &&
            tailscaleUserAllowed &&
            (!session!.tailscale_user || session!.tailscale_user === tailscaleUser);
        } else {
          authenticated = Boolean(session);
        }
      }

      return {
        ok: true,
        ctx: {
          host,
          expectedOrigin,
          isRemote,
          isHttps,
          authRequired,
          authenticated,
          tailscaleUser,
          tailscaleUserAllowed,
          cookieName,
          session,
        },
      };
    },

    status,

    login(
      ctx: AuthRequestContext,
      body: unknown,
      userAgent?: string,
    ): LoginResult {
      if (!config.enabled) {
        return { ok: false, status: 404, message: "Not found" };
      }
      if (config.authMode === "tailscale-header") {
        return {
          ok: false,
          status: 400,
          message: "Passphrase login is disabled in tailscale-header mode",
        };
      }
      const ts = now();
      const limit = checkRateLimit(ctx, ts);
      if (limit.limited) {
        return {
          ok: false,
          status: 429,
          message: "Too many failed sign-in attempts. Try again later.",
          retryAfterSec: limit.retryAfterSec,
        };
      }

      if (ctx.isRemote && config.authMode === "both" && !ctx.tailscaleUserAllowed) {
        recordFailure(ctx, ts);
        return { ok: false, status: 401, message: "Authentication failed" };
      }

      let record: AuthFileRecord | null = null;
      try {
        record = readAuthFile(authFilePath);
      } catch {
        record = null;
      }
      const passphrase = isPlainObject(body) ? body.passphrase : undefined;
      if (!record || typeof passphrase !== "string" || !verifyPassphrase(passphrase, record)) {
        recordFailure(ctx, ts);
        return { ok: false, status: 401, message: "Authentication failed" };
      }

      clearIdentityFailures(ctx);
      pruneSessions(ts);

      const id = randomUUID();
      const rawToken = randomBytes(32).toString("base64url");
      const tokenHash = hashToken(rawToken);
      const label = sanitizeLabel(
        isPlainObject(body) ? body.label : undefined,
        userAgent,
      );
      const expiresAt = ts + sessionTtlMs;
      const tailscaleUser = ctx.isRemote ? ctx.tailscaleUser : null;

      db.prepare(
        "INSERT INTO auth_sessions(id, token_hash, label, tailscale_user, created_at, last_seen_at, expires_at, revoked_at) VALUES(?,?,?,?,?,?,?,NULL)",
      ).run(id, tokenHash, label, tailscaleUser, ts, ts, expiresAt);

      const newSession: SessionRow = {
        id,
        token_hash: tokenHash,
        label,
        tailscale_user: tailscaleUser,
        created_at: ts,
        last_seen_at: ts,
        expires_at: expiresAt,
        revoked_at: null,
      };
      const nextCtx: AuthRequestContext = {
        ...ctx,
        session: newSession,
        authenticated: true,
      };
      return {
        ok: true,
        status: status(nextCtx),
        cookie: serializeCookie(ctx.cookieName, rawToken, ctx.isHttps, sessionTtlSec),
      };
    },

    logout(ctx: AuthRequestContext): { cookie: string } {
      if (ctx.session) {
        db.prepare(
          "UPDATE auth_sessions SET revoked_at=? WHERE id=? AND revoked_at IS NULL",
        ).run(now(), ctx.session.id);
      }
      return { cookie: serializeCookie(ctx.cookieName, "", ctx.isHttps, 0) };
    },

    logoutAll(ctx: AuthRequestContext): { revoked: number; cookie: string } {
      const revoked = revokeAllSessions();
      return {
        revoked,
        cookie: serializeCookie(ctx.cookieName, "", ctx.isHttps, 0),
      };
    },

    listSessions(ctx: AuthRequestContext): SessionSummary[] {
      const ts = now();
      const rows = db
        .prepare(
          "SELECT id, label, tailscale_user, created_at, last_seen_at, expires_at FROM auth_sessions WHERE revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC, created_at DESC",
        )
        .all(ts) as unknown as Array<{
        id: string;
        label: string;
        tailscale_user: string | null;
        created_at: number;
        last_seen_at: number;
        expires_at: number;
      }>;
      return rows.map((row) => ({
        id: row.id,
        label: row.label,
        tailscaleUser: row.tailscale_user,
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        expiresAt: row.expires_at,
        current: Boolean(ctx.session && ctx.session.id === row.id),
      }));
    },

    revokeSession(
      ctx: AuthRequestContext,
      id: string,
    ): { revoked: boolean; clearCookie: boolean; cookie: string | null } {
      if (!UUID_RE.test(id)) {
        return { revoked: false, clearCookie: false, cookie: null };
      }
      const res = db
        .prepare(
          "UPDATE auth_sessions SET revoked_at=? WHERE id=? AND revoked_at IS NULL AND expires_at > ?",
        )
        .run(now(), id, now());
      const revoked = Number(res.changes ?? 0) > 0;
      const clearCookie = Boolean(revoked && ctx.session && ctx.session.id === id);
      return {
        revoked,
        clearCookie,
        cookie: clearCookie
          ? serializeCookie(ctx.cookieName, "", ctx.isHttps, 0)
          : null,
      };
    },

    revokeAllSessions,
    countActiveSessions,
  };
}
