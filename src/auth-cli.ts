import { existsSync, readFileSync, statSync } from "node:fs";
import { emitKeypressEvents } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_AUTH_PATH,
  MIN_PASSPHRASE_LENGTH,
  hashPassphrase,
  initAuthTables,
  parseRemoteAccessConfig,
  readAuthFile,
  writeAuthFile,
} from "./auth.ts";

process.umask(0o077);

const DB_PATH = ".station/jobs.sqlite";

function readHiddenLine(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    stdout.write(prompt);
    emitKeypressEvents(stdin);
    const wasRaw = Boolean(stdin.isRaw);
    stdin.setRawMode(true);
    stdin.resume();

    let value = "";
    const cleanup = () => {
      stdin.removeListener("keypress", onKeypress);
      stdin.setRawMode(wasRaw);
      stdin.pause();
    };

    const onKeypress = (str: string, key: { name?: string; ctrl?: boolean }) => {
      if (key?.ctrl && key.name === "c") {
        cleanup();
        stdout.write("\n");
        reject(Error("Cancelled"));
        return;
      }
      if (key?.name === "return" || key?.name === "enter") {
        cleanup();
        stdout.write("\n");
        resolve(value);
        return;
      }
      if (key?.name === "backspace") {
        if (value.length > 0) value = value.slice(0, -1);
        return;
      }
      if (typeof str === "string" && str.length > 0 && !key?.ctrl) {
        if (!/[\x00-\x1f\x7f]/.test(str)) {
          value += str;
        }
      }
    };

    stdin.on("keypress", onKeypress);
  });
}

function readPipedLine(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      data += chunk;
      if (data.length > 4096) {
        reject(Error("Input too long"));
      }
    });
    process.stdin.on("end", () => {
      const firstLine = data.split(/\r?\n/, 1)[0] ?? "";
      resolve(firstLine);
    });
    process.stdin.on("error", reject);
  });
}

function revokeDbSessions(): number {
  if (!existsSync(DB_PATH)) return 0;
  const db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA busy_timeout = 5000;");
  try {
    initAuthTables(db);
    const res = db
      .prepare("UPDATE auth_sessions SET revoked_at=? WHERE revoked_at IS NULL")
      .run(Date.now());
    return Number(res.changes ?? 0);
  } finally {
    db.close();
  }
}

function countDbSessions(): number {
  if (!existsSync(DB_PATH)) return 0;
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  db.exec("PRAGMA busy_timeout = 5000;");
  try {
    const exists = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='auth_sessions'",
      )
      .get();
    if (!exists) return 0;
    const row = db
      .prepare(
        "SELECT count(*) AS count FROM auth_sessions WHERE revoked_at IS NULL AND expires_at > ?",
      )
      .get(Date.now()) as { count: number } | undefined;
    return Number(row?.count ?? 0);
  } finally {
    db.close();
  }
}

async function cmdSetPassword(keepSessions: boolean): Promise<void> {
  let passphrase: string;
  if (process.stdin.isTTY) {
    const first = await readHiddenLine(
      `New operator passphrase (min ${MIN_PASSPHRASE_LENGTH} chars): `,
    );
    const second = await readHiddenLine("Confirm passphrase: ");
    if (first !== second) {
      throw Error("Passphrases did not match");
    }
    passphrase = first;
  } else {
    passphrase = await readPipedLine();
  }

  const record = hashPassphrase(passphrase);
  writeAuthFile(DEFAULT_AUTH_PATH, record);

  const revoked = keepSessions ? 0 : revokeDbSessions();
  console.log(
    JSON.stringify({
      ok: true,
      authFile: DEFAULT_AUTH_PATH,
      mode: "0600",
      updatedAt: record.updatedAt,
      sessionsRevoked: revoked,
      keepSessions,
    }),
  );
}

function cmdStatus(): void {
  let configured = false;
  let updatedAt: string | null = null;
  let mode: string | null = null;
  let authError: string | null = null;

  try {
    const record = readAuthFile(DEFAULT_AUTH_PATH);
    if (record) {
      configured = true;
      updatedAt = record.updatedAt;
      mode = "0" + (statSync(DEFAULT_AUTH_PATH).mode & 0o777).toString(8);
    }
  } catch (e) {
    authError = (e as Error).message;
  }

  let remoteAccessSummary: Record<string, unknown> = { enabled: false };
  if (existsSync("station.json")) {
    try {
      const cfg = JSON.parse(readFileSync("station.json", "utf8"));
      const parsed = parseRemoteAccessConfig(cfg.remoteAccess);
      remoteAccessSummary = {
        enabled: parsed.enabled,
        authMode: parsed.authMode,
        trustedOrigins: parsed.trustedOrigins,
        allowedTailscaleUserCount: parsed.allowedTailscaleUsers.length,
        sessionTtlHours: parsed.sessionTtlHours,
        requireAuthOnLoopback: parsed.requireAuthOnLoopback,
      };
    } catch (e) {
      remoteAccessSummary = { error: (e as Error).message };
    }
  }

  console.log(
    JSON.stringify(
      {
        authFile: DEFAULT_AUTH_PATH,
        configured,
        mode,
        updatedAt,
        authError,
        activeSessions: countDbSessions(),
        remoteAccess: remoteAccessSummary,
      },
      null,
      2,
    ),
  );
}

function cmdRevokeSessions(): void {
  const revoked = revokeDbSessions();
  console.log(JSON.stringify({ ok: true, revoked }));
}

function usage(): void {
  console.error(
    "Usage: node src/auth-cli.ts <set-password [--keep-sessions] | status | revoke-sessions>",
  );
  process.exit(1);
}

const args = process.argv.slice(2);
const command = args[0];

try {
  if (command === "set-password") {
    const rest = args.slice(1);
    const keepSessions = rest.includes("--keep-sessions");
    if (rest.some((a) => a !== "--keep-sessions")) usage();
    await cmdSetPassword(keepSessions);
  } else if (command === "status" && args.length === 1) {
    cmdStatus();
  } else if (command === "revoke-sessions" && args.length === 1) {
    cmdRevokeSessions();
  } else {
    usage();
  }
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
