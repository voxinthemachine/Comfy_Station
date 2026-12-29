import { modelCatalog, modelReferences } from "./models.ts";
import { workspaceStore, WorkspaceError } from "./workspace.ts";
import { parseRemoteAccessConfig, createAuthManager } from "./auth.ts";
import {
  Feed,
  cached,
  gpu,
  historyTiming,
  position,
  samplerPlan,
} from "./monitor.ts";
import { poseGuides } from "../dist/reference-framing.mjs";
import { runs } from "./runs.mjs";
import { defaultSeed } from "./characters.mjs";
import {
  inspect,
  galleryIndex,
  versionOf,
  parseLosslessJson,
  rawJsonToStrings,
  coerceGraphSeedsToRawJson,
} from "./gallery.ts";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import {
  existsSync,
  readFileSync,
  mkdirSync,
  realpathSync,
  statSync,
  constants,
} from "node:fs";
import { open, lstat, unlink } from "node:fs/promises";
import { isAbsolute, join, sep } from "node:path";
import { validateWorkflow, classifyJob, checkPortable } from "../dist/core.mjs";

process.umask(0o077);
const cfg = existsSync("station.json")
  ? JSON.parse(readFileSync("station.json", "utf8"))
  : { version: 1 };
function port(v: unknown) {
  if (!Number.isInteger(Number(v)) || Number(v) < 1 || Number(v) > 65535)
    throw Error("Invalid port");
  return Number(v);
}
const listen = port(process.env.STATION_PORT ?? cfg.port ?? 3000);
const upstream =
  "http://127.0.0.1:" + port(process.env.COMFY_PORT ?? cfg.comfyPort ?? 8188);
const evalEnv = process.env.STATION_EVAL_CONDITIONING;
if (
  evalEnv !== undefined &&
  !["0", "1", "false", "true"].includes(evalEnv)
)
  throw Error("Set STATION_EVAL_CONDITIONING to 1, 0, true, or false");
if (
  cfg.evaluationConditioning !== undefined &&
  typeof cfg.evaluationConditioning !== "boolean"
)
  throw Error("station.json evaluationConditioning must be a boolean");
const evaluationConditioning =
  evalEnv !== undefined
    ? evalEnv === "1" || evalEnv === "true"
    : Boolean(cfg.evaluationConditioning);
const retentionRaw: unknown =
  process.env.STATION_GALLERY_RETENTION_DAYS ??
  cfg.galleryHiddenRetentionDays ??
  30;
if (
  !(
    typeof retentionRaw === "number" ||
    (typeof retentionRaw === "string" && /^\d+$/.test(retentionRaw.trim()))
  )
)
  throw Error("Invalid galleryHiddenRetentionDays");
const retentionDays = Number(retentionRaw);
if (
  !Number.isInteger(retentionDays) ||
  retentionDays < 0 ||
  retentionDays > 36500
)
  throw Error("Invalid galleryHiddenRetentionDays");
const seedMode = process.env.STATION_CHARACTER_SEED ?? "auto";
if (seedMode !== "auto" && seedMode !== "starter")
  throw Error("Set STATION_CHARACTER_SEED to auto or starter");
function boundedMs(name: string, fallback: number, min: number, max: number) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw.trim())) throw Error("Invalid " + name);
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max)
    throw Error("Invalid " + name);
  return n;
}
const tickMs = boundedMs("STATION_TICK_MS", 3000, 50, 60000);
const retryDelayMs = boundedMs("STATION_RETRY_DELAY_MS", 5000, 10, 60000);
const remoteAccess = parseRemoteAccessConfig(cfg.remoteAccess);
const path = process.env.COMFY_OUTPUT ?? cfg.output;
if (cfg.version !== 1 || !path || !isAbsolute(path))
  throw Error(
    "Set COMFY_OUTPUT to the verified absolute output directory; use configuration version 1",
  );
let outputStat;
try {
  outputStat = statSync(path);
} catch {
  throw Error(
    "Configured COMFY_OUTPUT directory does not exist or is unreadable: " + path,
  );
}
if (!outputStat.isDirectory() || realpathSync(path) === "/")
  throw Error(
    "Set COMFY_OUTPUT to the verified absolute output directory; use configuration version 1",
  );
const root = realpathSync(path);
mkdirSync(".station", { recursive: true });
const db = new DatabaseSync(".station/jobs.sqlite");
db.exec("PRAGMA busy_timeout = 5000;");
db.exec(`CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,snapshot TEXT,host TEXT,root TEXT,status TEXT,promptId TEXT,error TEXT,checkedAt TEXT);
CREATE TABLE IF NOT EXISTS outputs(id TEXT PRIMARY KEY,job TEXT,node TEXT,filename TEXT,subfolder TEXT);
CREATE TABLE IF NOT EXISTS cancellations(job TEXT PRIMARY KEY, prompt TEXT, requested INTEGER);
UPDATE jobs SET status='Submission unknown',error='Interrupted before receipt. Check ComfyUI before retrying.' WHERE status='Submitting'`);
{
  const jobCols = new Set(
    (db.prepare("PRAGMA table_info(jobs)").all() as { name: string }[]).map(
      (c) => c.name,
    ),
  );
  for (const col of ["startedAt", "observedAt", "finishedAt", "durationMs"]) {
    if (!jobCols.has(col)) db.exec(`ALTER TABLE jobs ADD COLUMN ${col} INTEGER`);
  }
}
const auth = createAuthManager(db, remoteAccess, { listenPort: listen });
type Job = {
  id: string;
  snapshot: string;
  host: string;
  root: string;
  status: string;
  promptId: string | null;
  error: string | null;
  checkedAt: string | null;
  startedAt: number | null;
  observedAt: number | null;
  finishedAt: number | null;
  durationMs: number | null;
};
function jobs() {
  return db
    .prepare("SELECT * FROM jobs ORDER BY rowid DESC")
    .all() as unknown as Job[];
}
function present({ snapshot, host, root: dir, ...job }: Job) {
  const parsed = parseLosslessJson(snapshot);
  let characterRun: { runId: string; n: number } | null = null;
  try {
    const attempt = db
      .prepare("SELECT run AS runId, n FROM attempts WHERE job=?")
      .get(job.id) as { runId: string; n: number } | undefined;
    if (attempt) characterRun = { runId: String(attempt.runId), n: Number(attempt.n) };
  } catch {}
  return {
    ...rawJsonToStrings(parsed),
    graphRaw: parsed.graph ? JSON.stringify(parsed.graph) : null,
    ...job,
    desktopJob: true,
    characterRun,
    outputs: db
      .prepare("SELECT id,filename FROM outputs WHERE job=?")
      .all(job.id),
  };
}
const api = (url: string, body?: string | FormData) =>
  fetch(upstream + url, {
    redirect: "error",
    signal: AbortSignal.timeout(body ? 30000 : 8000),
    ...(body
      ? {
          method: "POST",
          body,
          headers:
            typeof body === "string"
              ? { "Content-Type": "application/json" }
              : undefined,
        }
      : {}),
  });
async function get(url: string) {
  const r = await api(url);
  if (!r.ok) throw Error();
  return (await r.json()) as any;
}
const catalog = modelCatalog(db, get, upstream);
const workspace = workspaceStore(db);
const peaks = new Map<string, number>();
async function recipe() {
  const inventory = await catalog.inventory();
  const records = catalog.records(inventory);
  const available = inventory.models.filter((m) => m.available);
  const versions = Object.fromEntries(
    available.map((m) => [m.category + "/" + m.name, m.id]),
  );
  function template(file: string, separate: boolean) {
    if (!existsSync(file)) return null;
    const graph = validateWorkflow(
      checkPortable(JSON.parse(readFileSync(file, "utf8"))),
    );
    const schema: Record<string, any> = {};
    const inputs: Record<string, string[]> = {
      KSampler: ["seed", "steps", "cfg", "sampler_name", "scheduler"],
      [separate ? "EmptySD3LatentImage" : "EmptyLatentImage"]: [
        "width",
        "height",
        "batch_size",
      ],
      CLIPTextEncode: ["text"],
      ...(separate
        ? {
            UNETLoader: ["unet_name", "weight_dtype"],
            CLIPLoader: ["clip_name", "type"],
            VAELoader: ["vae_name"],
          }
        : { CheckpointLoaderSimple: ["ckpt_name"] }),
      LoraLoader: ["lora_name", "strength_model", "strength_clip"],
    };
    const missing = Object.values<any>(graph)
      .map((n) => n.class_type)
      .filter((type) => !inventory.schema[type]);
    for (const [type, keys] of Object.entries(inputs)) {
      for (const key of keys) {
        const spec = inventory.schema[type]?.[key];
        if (!spec) {
          if (type !== "LoraLoader") missing.push(type + "." + key);
          continue;
        }
        const [kind, limits = {}] = spec;
        schema[key] = [
          kind,
          {
            min: limits.min,
            max:
              key === "seed" &&
              typeof limits.max === "number" &&
              !Number.isSafeInteger(limits.max)
                ? "18446744073709551615"
                : limits.max,
            step: limits.step,
          },
        ];
      }
    }
    if (missing.length) return { missing: [...new Set(missing)] };
    const names = (category: string, arch?: string) => [
      available
        .filter(
          (m) => m.category === category && (!arch || m.architecture === arch),
        )
        .map((m) => m.name),
    ];
    schema.ckpt_name = separate
      ? names("diffusion_models", "Anima")
      : names("checkpoints", "SDXL");
    schema.positive = schema.negative = schema.text;
    schema.lora_name = names("loras");
    for (const key of ["strength_clip", "strength_model"])
      schema[key] ??= ["FLOAT", {}];
    if (separate) {
      schema.clip_name = names("text_encoders");
      schema.vae_name = names("vae");
    }
    return { graph, schema };
  }
  const standard = template("baseline-api.json", false);
  const separate = template("separate-api.json", true);
  const base = standard && "graph" in standard ? standard : (separate && "graph" in separate ? separate : standard ?? separate ?? { missing: ["baseline-api.json"] });
  return {
    ...base,
    templates: {
      checkpoint: standard,
      separate,
    },
    versions,
    models: records.models,
    combos: records.combos,
  };
}
const feeds = new Map<string, Feed>();
const queueSnapshot = cached(async () => {
  const q = await get("/queue");
  if (!Array.isArray(q?.queue_running) || !Array.isArray(q?.queue_pending))
    throw Error();
  return q;
}, 750);
function watch(job: {
  id: string;
  promptId: string;
  startedAt?: number | null;
  observedAt?: number | null;
}) {
  let feed = feeds.get(job.id);
  if (!feed) {
    feed = new Feed();
    feeds.set(job.id, feed);
  }
  if (job.startedAt && !feed.started) feed.started = job.startedAt;
  if (job.observedAt && !feed.observed) feed.observed = job.observedAt;
  feed.onStart = (ts) => {
    db.prepare("UPDATE jobs SET startedAt=COALESCE(startedAt,?) WHERE id=?").run(
      ts,
      job.id,
    );
  };
  if (job.promptId) feed.bind(job.promptId);
  feed.connect(upstream, job.id);
  return feed;
}
function release(id: string) {
  feeds.get(id)?.close();
  feeds.delete(id);
}
function tracked() {
  return db
    .prepare(
      "SELECT id,promptId,snapshot,startedAt,observedAt FROM jobs WHERE host=? AND root=? AND promptId IS NOT NULL AND status IN ('Running','Queued','Unknown')",
    )
    .all(upstream, root) as unknown as {
    id: string;
    promptId: string;
    snapshot: string;
    startedAt: number | null;
    observedAt: number | null;
  }[];
}
function requested(id: string) {
  return !!db.prepare("SELECT 1 FROM cancellations WHERE job=?").get(id);
}
async function monitor() {
  const [q, devices] = await Promise.all([
    queueSnapshot().catch(() => null),
    gpu(),
  ]);
  const active = [];
  if (q)
    for (const job of tracked()) {
      const place = position(q, job);
      if (place === null) continue;
      const { name, graph } = JSON.parse(job.snapshot);
      const plan = samplerPlan(graph);
      const feed = feeds.get(job.id);
      const live =
        place === 0
          ? (feed?.snapshot(plan) ?? {
              started: job.startedAt ?? job.observedAt ?? null,
              startedAt: job.startedAt ?? null,
              observedAt: job.observedAt ?? null,
            })
          : undefined;
      active.push({
        id: job.id,
        name,
        place,
        cancelling: requested(job.id),
        ...live,
        stage: live && "node" in live && live.node ? graph[live.node]?.class_type : null,
      });
    }
  return {
    devices,
    running: q?.queue_running.length ?? null,
    pending: q?.queue_pending.length ?? null,
    active: active.sort((a, b) => a.place - b.place),
  };
}
const cancelling = new Set<string>();
async function cancel(id: string) {
  const job = tracked().find((j) => j.id === id);
  if (!job || requested(id) || cancelling.has(id)) return false;
  cancelling.add(id);
  try {
    // A fresh ownership check plus the installed atomic, prompt-scoped endpoint.
    if (position(await get("/queue"), job) === null) return false;
    const response = await api(
      "/api/jobs/" + encodeURIComponent(job.promptId) + "/cancel",
      "{}",
    );
    if (!response.ok) throw Error();
    const receipt = (await response.json()) as { cancelled?: boolean };
    if (receipt.cancelled !== true) return false;
    db.prepare("INSERT OR IGNORE INTO cancellations VALUES(?,?,?)").run(
      id,
      job.promptId,
      Date.now(),
    );
    return true;
  } finally {
    cancelling.delete(id);
  }
}

async function submit(id: string, graph: object) {
  let status = "Submission unknown",
    error: string | null =
      "No confirmed receipt. Inspect ComfyUI before retrying.",
    prompt = null;
  const preFeed = watch({ id, promptId: "" });
  await preFeed.ready(400);
  try {
    const r = await api(
      "/prompt",
      JSON.stringify({ prompt: graph, client_id: id }),
    );
    if (r.status === 400 || r.status === 422) {
      status = "Failed";
      error = "Workflow rejected: HTTP " + r.status;
    }
    const result = (await r.json()) as any;
    if (
      r.ok &&
      typeof result.prompt_id === "string" &&
      /^[\w-]{1,160}$/.test(result.prompt_id)
    ) {
      prompt = result.prompt_id;
      status = "Queued";
      error = null;
    }
    const nodes = Object.keys(result.node_errors ?? {}).slice(0, 20);
    if (nodes.length)
      error =
        (error ?? "Validation warning") +
        " · Check inputs on nodes: " +
        nodes.join(", ");
  } catch {}
  db.prepare("UPDATE jobs SET status=?,promptId=?,error=? WHERE id=?").run(
    status,
    prompt,
    error,
    id,
  );
  if (prompt) watch({ id, promptId: prompt });
  else release(id);
}
let polling = false;
async function poll() {
  if (polling) return;
  polling = true;
  try {
    const pending = tracked();
    if (!pending.length) return;
    const queue = await get("/queue").catch(() => null);
    for (const j of pending) {
      try {
        const id = j.promptId!;
        const history = await get("/history/" + encodeURIComponent(id));
        if (!history || Array.isArray(history) || typeof history !== "object")
          throw Error();
        let status = classifyJob(history, queue, id);
        if (
          history[id]?.status?.messages?.some(
            (m: unknown[]) => m[0] === "execution_interrupted",
          )
        )
          status = "Cancelled";
        if (
          status === "Unknown" &&
          Array.isArray(queue?.queue_pending) &&
          Array.isArray(queue?.queue_running) &&
          requested(j.id) &&
          !history[id]
        )
          status = "Cancelled";
        if (status === "Running" || status === "Queued") {
          if (position(queue, j) === null) release(j.id);
          else {
            const feed = watch(j);
            if (status === "Running") {
              const used = (await gpu())[0]?.used;
              if (used != null)
                peaks.set(id, Math.max(peaks.get(id) ?? 0, used));
            }
            if (status === "Running" && !feed.observed) {
              const now = Date.now();
              feed.observed = now;
              db.prepare(
                "UPDATE jobs SET observedAt=COALESCE(observedAt,?) WHERE id=?",
              ).run(now, j.id);
            }
          }
        } else if (queue || history[id]) release(j.id);
        if (
          !["Failed", "Completed", "Cancelled"].includes(status) &&
          (!Array.isArray(queue?.queue_running) ||
            !Array.isArray(queue?.queue_pending))
        )
          throw Error();
        db.exec("BEGIN");
        if (["Completed", "Failed", "Cancelled"].includes(status))
          experiments.finish(j.id, history[id]);
        if (status === "Completed") {
          let snap: any = null;
          try {
            snap = parseLosslessJson(j.snapshot);
          } catch {}
          catalog.observe(id, history[id], peaks.get(id), {
            versions: snap?.modelVersions,
            hashes: snap?.modelHashes,
          });
        }
        if (!["Running", "Queued"].includes(status)) peaks.delete(id);
        let count = 0;
        if (status === "Completed")
          for (const [node, value] of Object.entries<any>(
            history[id].outputs ?? {},
          )) {
            if (!Array.isArray(value?.images)) continue;
            for (const image of value.images) {
              if (
                image?.type !== "output" ||
                typeof image.filename !== "string" ||
                typeof (image.subfolder ?? "") !== "string" ||
                ++count > 64
              )
                continue;
              db.prepare("INSERT INTO outputs VALUES(?,?,?,?,?)").run(
                crypto.randomUUID(),
                j.id,
                node,
                image.filename,
                image.subfolder ?? "",
              );
            }
          }
        const timing = ["Completed", "Failed", "Cancelled"].includes(status)
          ? historyTiming(history[id])
          : { startedAt: null, finishedAt: null, durationMs: null };
        db.prepare(
          "UPDATE jobs SET status=?,error=?,checkedAt=?,startedAt=COALESCE(?,startedAt),finishedAt=COALESCE(?,finishedAt),durationMs=COALESCE(?,durationMs) WHERE id=?",
        ).run(
          status,
          status === "Failed"
            ? "Execution failed in ComfyUI"
            : count > 64
              ? "First 64 outputs listed"
              : null,
          new Date().toISOString(),
          timing.startedAt,
          timing.finishedAt,
          timing.durationMs,
          j.id,
        );
        db.exec("COMMIT");
      } catch {
        if (db.isTransaction) db.exec("ROLLBACK");
        db.prepare(
          "UPDATE jobs SET error='Refresh failed; last known state kept' WHERE id=?",
        ).run(j.id);
      }
    }
  } finally {
    polling = false;
  }
}
const experiments = runs({
  db,
  root,
  upstream,
  get,
  api,
  catalog,
  submit,
  original,
  inspect,
  evaluationConditioning,
  seed: defaultSeed(),
  retryDelayMs,
});
function tick() {
  experiments.tick().catch(() => console.error("Experiment storage error"));
  poll().catch(() => console.error("Reconciliation storage error"));
}
const assets: Record<string, string> = {
  "/station.svg": "image/svg+xml",
  "/theme.js": "text/javascript",
  "/preferences.mjs": "text/javascript",
  "/appearance.css": "text/css",
  "/index.html": "text/html",
  "/styles.css": "text/css",
  "/recipe.mjs": "text/javascript",
  "/models.js": "text/javascript",
  "/validation.mjs": "text/javascript",
  ...Object.fromEntries(
    Object.keys(poseGuides).map((key) => [
      "/pose-guides/" + key + ".png",
      "image/png",
    ]),
  ),
  "/conditioning-ui.js": "text/javascript",
  "/reference-framing.mjs": "text/javascript",
  "/identity.mjs": "text/javascript",
  "/character-craft.mjs": "text/javascript",
  "/character-scene.mjs": "text/javascript",
  "/scene-library.mjs": "text/javascript",
  "/scene-picker.js": "text/javascript",
  "/creator-prompt.mjs": "text/javascript",
  "/character-roster.js": "text/javascript",
  "/creator-studio.js": "text/javascript",
  "/characters.js": "text/javascript",
  "/studio.js": "text/javascript",
  "/monitor.js": "text/javascript",
  "/compare.mjs": "text/javascript",
  "/library.js": "text/javascript",
  "/app.js": "text/javascript",
  "/core.mjs": "text/javascript",
};
async function original(id: string) {
  const row = db
    .prepare(
      "SELECT filename,subfolder FROM outputs JOIN jobs ON outputs.job=jobs.id WHERE outputs.id=? AND jobs.root=? AND host=?",
    )
    .get(id, root, upstream);
  if (!row) throw Error();
  const name = String(row.filename),
    folder = String(row.subfolder);
  return readImage(name, folder);
}
const library = galleryIndex(db, root, readImage, {
  retentionDays,
  deleteImage,
});
async function deleteImage(
  name: string,
  folder: string,
  version?: string,
): Promise<{ existed: boolean }> {
  const parts = folder ? [...folder.split("/"), name] : [name];
  if (
    !parts.length ||
    parts.some(
      (p) =>
        !p ||
        p === "." ||
        p === ".." ||
        p.startsWith(".") ||
        /[\\/:\x00-\x1f]/.test(p),
    ) ||
    !/\.(png|jpe?g|webp)$/i.test(name)
  )
    throw Error("Invalid image path");
  const file = join(root, ...parts);
  if (!file.startsWith(root + sep)) throw Error("Invalid image path");
  let preStat;
  try {
    preStat = await lstat(file);
  } catch (e: any) {
    if (e?.code === "ENOENT") return { existed: false };
    throw e;
  }
  if (preStat.isSymbolicLink() || !preStat.isFile())
    throw Error("Refusing to delete non-regular or symlinked file");
  if (realpathSync(file) !== file) throw Error("Unverified canonical path");
  const fd = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const st = await fd.stat();
    if (
      !st.isFile() ||
      st.nlink !== 1 ||
      (version && versionOf(st) !== version) ||
      realpathSync("/proc/self/fd/" + fd.fd) !== file ||
      !file.startsWith(root + sep)
    )
      throw Error("File changed or failed safety check");
  } finally {
    await fd.close();
  }
  await unlink(file);
  return { existed: true };
}
async function readImage(name: string, folder: string, version?: string) {
  const parts = folder ? [...folder.split("/"), name] : [name];
  if (
    parts.some(
      (p) => !p || p === "." || p === ".." || /[\\/:\x00-\x1f]/.test(p),
    )
  )
    throw Error();
  const file = join(root, ...parts);
  if (realpathSync(file) !== file) throw Error();
  const fd = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const st = await fd.stat();
    if (
      !st.isFile() ||
      st.nlink !== 1 ||
      (version && versionOf(st) !== version) ||
      st.size > 64 * 1024 * 1024 ||
      realpathSync("/proc/self/fd/" + fd.fd) !== file ||
      !file.startsWith(root + sep)
    )
      throw Error();
    const bytes = Buffer.alloc(st.size);
    if ((await fd.read(bytes)).bytesRead !== st.size) throw Error();
    const hex = bytes.toString("hex", 0, 12);
    const mime = hex.startsWith("89504e470d0a1a0a")
      ? "image/png"
      : hex.startsWith("ffd8ff")
        ? "image/jpeg"
        : /^52494646........57454250/.test(hex)
          ? "image/webp"
          : null;
    if (!mime || !/\.(png|jpe?g|webp)$/i.test(name)) throw Error();
    return { bytes, mime, name: name.replace(/[^\w.-]/g, "_") };
  } finally {
    await fd.close();
  }
}
createServer(async (req, res) => {
  const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
  const url = parsedUrl.pathname === "/" ? "/index.html" : parsedUrl.pathname;
  const searchParams = parsedUrl.searchParams;
  const h = req.headers;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  function send(code: number, value: unknown) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  }
  const isJsonContentType = () =>
    String(h["content-type"] || "")
      .split(";")[0]
      .trim()
      .toLowerCase() === "application/json";
  const readJsonBody = async (maxBytes: number, lossless = false) => {
    if (!isJsonContentType()) throw new WorkspaceError(415, "Expected JSON");
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of req) {
      if ((length += chunk.length) > maxBytes)
        throw new WorkspaceError(413, "Payload too large");
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    try {
      return lossless ? parseLosslessJson(text) : JSON.parse(text);
    } catch {
      throw new WorkspaceError(400, "Invalid JSON");
    }
  };
  try {
    const resolved = auth.resolveRequest(req);
    if (!resolved.ok) return send(resolved.status, resolved.message);
    const { ctx } = resolved;
    if (ctx.isHttps) {
      res.setHeader("Strict-Transport-Security", "max-age=31536000");
    }
    if (req.method === "GET" && url === "/api/auth/status") {
      return send(200, auth.status(ctx));
    }
    if (req.method === "POST" && url === "/api/auth/login") {
      let body: unknown;
      try {
        body = await readJsonBody(4096);
      } catch (e) {
        if (e instanceof WorkspaceError) return send(e.status, e.message);
        throw e;
      }
      const result = auth.login(
        ctx,
        body,
        typeof h["user-agent"] === "string" ? h["user-agent"] : undefined,
      );
      if (!result.ok) {
        if (result.retryAfterSec) {
          res.setHeader("Retry-After", String(result.retryAfterSec));
        }
        return send(result.status, result.message);
      }
      res.setHeader("Set-Cookie", result.cookie);
      return send(200, result.status);
    }
    if (req.method === "POST" && url === "/api/auth/logout") {
      const { cookie } = auth.logout(ctx);
      res.setHeader("Set-Cookie", cookie);
      return send(200, { ok: true });
    }
    if (url.startsWith("/api/") && ctx.authRequired && !ctx.authenticated) {
      return send(401, { authRequired: true });
    }
    if (url === "/api/auth/logout-all" && req.method === "POST") {
      if (!remoteAccess.enabled) return send(404, "Not found");
      const { revoked, cookie } = auth.logoutAll(ctx);
      res.setHeader("Set-Cookie", cookie);
      return send(200, { revoked });
    }
    if (url === "/api/auth/sessions" && req.method === "GET") {
      if (!remoteAccess.enabled) return send(404, "Not found");
      return send(200, { sessions: auth.listSessions(ctx) });
    }
    const sessionDel = url.match(/^\/api\/auth\/sessions\/([a-f0-9-]{36})$/);
    if (sessionDel && req.method === "DELETE") {
      if (!remoteAccess.enabled) return send(404, "Not found");
      const result = auth.revokeSession(ctx, sessionDel[1]);
      if (!result.revoked) return send(404, "Not found");
      if (result.clearCookie && result.cookie) {
        res.setHeader("Set-Cookie", result.cookie);
      }
      return send(200, { revoked: true });
    }
    if (url === "/api/workspace" || url.startsWith("/api/workspace/")) {
      const readJson = (maxBytes: number) => readJsonBody(maxBytes, true);
      try {
        if (req.method === "GET" && url === "/api/workspace")
          return send(200, workspace.snapshot());
        if (req.method === "PUT" && url === "/api/workspace/settings")
          return send(200, workspace.saveSettings(await readJson(16384)));
        if (req.method === "PUT" && url === "/api/workspace/checks")
          return send(200, workspace.saveChecks(await readJson(16384)));
        if (req.method === "POST" && url === "/api/workspace/presets")
          return send(201, workspace.createPreset(await readJson(65536)));
        const presetDel = url.match(
          /^\/api\/workspace\/presets\/([a-zA-Z0-9_-]{1,80})$/,
        );
        if (presetDel && req.method === "DELETE")
          return workspace.deletePreset(presetDel[1])
            ? send(200, true)
            : send(404, "Not found");
        if (req.method === "POST" && url === "/api/workspace/prompts")
          return send(201, workspace.createPrompt(await readJson(65536)));
        const promptDel = url.match(
          /^\/api\/workspace\/prompts\/([a-zA-Z0-9_-]{1,80})$/,
        );
        if (promptDel && req.method === "DELETE")
          return workspace.deletePrompt(promptDel[1])
            ? send(200, true)
            : send(404, "Not found");
        if (req.method === "PUT" && url === "/api/workspace/pins")
          return send(200, {
            pins: workspace.savePins(await readJson(65536)),
          });
        const defMatch = url.match(
          /^\/api\/workspace\/model-defaults\/([^/]+)$/,
        );
        if (defMatch && req.method === "PUT")
          return send(
            200,
            workspace.saveModelDefaults(defMatch[1], await readJson(16384)),
          );
        if (defMatch && req.method === "DELETE")
          return workspace.deleteModelDefaults(defMatch[1])
            ? send(200, true)
            : send(404, "Not found");
        if (req.method === "POST" && url === "/api/workspace/workflows")
          return send(201, workspace.createWorkflow(await readJson(1048576)));
        const wfDel = url.match(
          /^\/api\/workspace\/workflows\/([a-zA-Z0-9_-]{1,80})$/,
        );
        if (wfDel && req.method === "DELETE")
          return workspace.deleteWorkflow(wfDel[1])
            ? send(200, true)
            : send(404, "Not found");
        if (req.method === "POST" && url === "/api/workspace/plans")
          return send(201, workspace.createPlan(await readJson(1048576)));
        const planDel = url.match(
          /^\/api\/workspace\/plans\/([a-zA-Z0-9_-]{1,80})$/,
        );
        if (planDel && req.method === "DELETE")
          return workspace.deletePlan(planDel[1])
            ? send(200, true)
            : send(404, "Not found");
        if (req.method === "POST" && url === "/api/workspace/comparisons")
          return send(201, workspace.createComparison(await readJson(1048576)));
        const compDel = url.match(
          /^\/api\/workspace\/comparisons\/([a-zA-Z0-9_-]{1,80})$/,
        );
        if (compDel && req.method === "DELETE")
          return workspace.deleteComparison(compDel[1])
            ? send(200, true)
            : send(404, "Not found");
        if (req.method === "POST" && url === "/api/workspace/import")
          return send(200, workspace.importWorkspace(await readJson(5242880)));
        return send(404, "Not found");
      } catch (e) {
        if (e instanceof WorkspaceError) return send(e.status, e.message);
        throw e;
      }
    }
    if (req.method === "POST" && url === "/api/characters/source") {
      if (!evaluationConditioning)
        return send(
          403,
          "Experimental conditioning is disabled on this Station instance. Set STATION_EVAL_CONDITIONING=1 for local evaluation.",
        );
      if (h["content-type"] !== "image/png") return send(415, "Expected PNG");
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 16 * 1024 * 1024)
          return send(413, "Maximum 16 MiB");
        chunks.push(chunk);
      }
      try {
        const name = decodeURIComponent(
          String(h["x-source-name"] ?? "Reference PNG"),
        )
          .replace(/[^\p{L}\p{N} ._-]/gu, "_")
          .slice(0, 120);
        return send(
          200,
          await experiments.addSource(Buffer.concat(chunks), name),
        );
      } catch {
        return send(
          400,
          "Could not import PNG. Check image dimensions and file integrity.",
        );
      }
    }
    if (req.method === "GET") {
      if (url === "/api/characters/references")
        return send(200, experiments.references());
      if (url === "/api/characters") return send(200, experiments.list());
      const run = url.match(
        /^\/api\/characters\/([a-f0-9-]{36})(\/archive|\/image)?$/,
      );
      if (run) {
        try {
          if (run[2] === "/archive") return experiments.archive(run[1], res);
          if (run[2] === "/image") {
            const bytes = await experiments.image(run[1]);
            res.writeHead(200, { "Content-Type": "image/png" });
            return res.end(bytes);
          }
          return send(200, experiments.detail(run[1]));
        } catch {
          return send(404, "Not found");
        }
      }
    }
    const charImgDel = url.match(/^\/api\/characters\/([a-f0-9-]{36})\/image$/);
    if (charImgDel && req.method === "DELETE") {
      try {
        const result = await experiments.deleteImage(
          charImgDel[1],
          async (name: string, folder: string) => {
            await deleteImage(name, folder);
            library.removeByPath(folder, name);
          },
        );
        return send(200, result);
      } catch (e: any) {
        if (e?.code === "NOT_FOUND") return send(404, e.message);
        return send(409, e?.message || "Could not delete image");
      }
    }
    if (req.method === "GET" && url === "/api/monitor")
      return send(200, await monitor());
    const control = url.match(
      /^\/api\/jobs\/([a-f0-9-]{36})\/(preview|cancel)$/,
    );
    if (control && req.method === "GET" && control[2] === "preview") {
      const preview = feeds.get(control[1])?.preview;
      if (!preview) return send(404, "Preview unavailable");
      res.setHeader("Content-Type", preview.mime);
      res.end(preview.bytes);
      return;
    }
    if (control && req.method === "POST" && control[2] === "cancel") {
      if (!isJsonContentType()) return send(415, "Expected JSON");
      try {
        if (!(await cancel(control[1])))
          return send(
            409,
            "Not an active Station job or cancellation already requested.",
          );
        return send(
          202,
          "Cancellation dispatched. Waiting for queue and history.",
        );
      } catch {
        return send(
          503,
          "Cannot confirm cancellation. Check status before retrying.",
        );
      }
    }
    if (url.startsWith("/api/library")) {
      const route = url;
      if (req.method === "GET" && route === "/api/library")
        return send(200, library.list(searchParams));
      const item = route.match(
        /^\/api\/library\/([a-f0-9]{64})\/(thumb|original|download|details|organize)$/,
      );
      if (item && req.method === "GET" && item[2] !== "organize") {
        const result = await library.get(item[1], item[2]).catch(() => null);
        if (!result) return send(404, "Image unavailable");
        if (!result.bytes) return send(200, result);
        res.setHeader("Content-Type", result.mime);
        if (item[2] === "download")
          res.setHeader(
            "Content-Disposition",
            'attachment; filename="' + result.name + '"',
          );
        if (item[2] === "thumb")
          res.setHeader("Cache-Control", "private, max-age=300");
        res.end(result.bytes);
        return;
      }
      if (req.method === "POST" && route === "/api/library/refresh") {
        void library.refresh();
        return send(202, true);
      }
      if (req.method === "POST" && route === "/api/library/prune")
        return send(200, library.prune());
      if (req.method === "POST" && route === "/api/library/delete-batch") {
        let body: unknown;
        try {
          body = await readJsonBody(16384);
        } catch (e) {
          if (e instanceof WorkspaceError) return send(e.status, e.message);
          return send(400, "Invalid batch delete request");
        }
        const result = await library.removeBatch(body);
        if (!result) return send(400, "Invalid batch delete request");
        return send(200, result);
      }
      const delItem = route.match(/^\/api\/library\/([a-f0-9]{64})$/);
      if (delItem && req.method === "DELETE") {
        try {
          const ok = await library.remove(delItem[1]);
          if (!ok) return send(404, "Image not found");
          return send(200, { deleted: true, id: delItem[1] });
        } catch (e) {
          return send(409, (e as Error).message || "Could not delete image");
        }
      }
      if (req.method === "POST" && route === "/api/library/organize-batch") {
        let body: unknown;
        try {
          body = await readJsonBody(16384);
        } catch (e) {
          if (e instanceof WorkspaceError) return send(e.status, e.message);
          return send(400, "Invalid batch collection update");
        }
        try {
          const result = library.updateBatch(body);
          if (result) return send(200, result);
        } catch {}
        return send(400, "Invalid batch collection update");
      }
      if (item?.[2] === "organize" && req.method === "POST") {
        let body: unknown;
        try {
          body = await readJsonBody(4096);
        } catch (e) {
          if (e instanceof WorkspaceError) return send(e.status, e.message);
          return send(400, "Invalid image or collection");
        }
        try {
          if (library.update(item[1], body)) return send(200, true);
        } catch {}
        return send(400, "Invalid image or collection");
      }
      return send(404, "Not found");
    }
    if (req.method === "GET" && url === "/api/models")
      return send(200, catalog.records(await catalog.inventory()));
    const fingerprint = url.match(/^\/api\/models\/([a-f0-9]{64})\/hash$/);
    if (fingerprint && req.method === "POST") {
      if (!isJsonContentType()) return send(415, "Expected JSON");
      try {
        return send(200, { hash: await catalog.hash(fingerprint[1]) });
      } catch {
        return send(
          409,
          "Hash unavailable. Check for changed files or another active hash and refresh.",
        );
      }
    }
    if (req.method === "GET") {
      if (Object.hasOwn(assets, url)) {
        res.setHeader("Content-Type", assets[url] + "; charset=utf-8");
        res.end(readFileSync("dist" + url));
        return;
      }
      if (url === "/api/recipe") {
        if (!existsSync("baseline-api.json") && !existsSync("separate-api.json"))
          return send(404, "No baseline API export installed");
        return send(200, await recipe());
      }
      if (url === "/api/health") {
        const stats = await get("/system_stats").catch(() => null);
        if (!stats) return send(502, "ComfyUI offline");
        return send(stats.system && Array.isArray(stats.devices) ? 200 : 502, {
          version: stats.system?.comfyui_version,
        });
      }
      if (url === "/api/activity") {
        return send(
          200,
          db
            .prepare(
              `SELECT j.id,j.status,
          (SELECT count(*) FROM outputs o WHERE o.job=j.id) AS images
          FROM jobs j WHERE j.host=? AND j.root=?
          ORDER BY j.rowid DESC LIMIT 128`,
            )
            .all(upstream, root),
        );
      }
      if (url === "/api/jobs") return send(200, jobs().map(present));
      const match = url.match(/^\/api\/outputs\/([a-f0-9-]+)\/download$/);
      if (match) {
        const image = await original(match[1]).catch(() => null);
        if (!image) return send(404, "Original unavailable or unsupported");
        res.writeHead(200, {
          "Content-Type": image.mime,
          "Content-Disposition": 'attachment; filename="' + image.name + '"',
        });
        res.end(image.bytes);
        return;
      }
    }
    const outputDel = url.match(/^\/api\/outputs\/([a-f0-9-]+)$/);
    if (outputDel && req.method === "DELETE") {
      const row = db
        .prepare(
          "SELECT filename,subfolder FROM outputs JOIN jobs ON outputs.job=jobs.id WHERE outputs.id=? AND jobs.root=? AND host=?",
        )
        .get(outputDel[1], root, upstream);
      if (!row) return send(404, "Output not found");
      const name = String(row.filename),
        folder = String(row.subfolder);
      try {
        await deleteImage(name, folder);
      } catch (e) {
        return send(409, (e as Error).message || "Could not delete output");
      }
      library.removeByPath(folder, name);
      return send(200, { deleted: true });
    }
    if (
      req.method === "POST" &&
      ["/api/jobs", "/api/check", "/api/characters"].includes(url)
    ) {
      let input, graph;
      try {
        input = await readJsonBody(1048576, true);
      } catch (e) {
        if (e instanceof WorkspaceError)
          return send(e.status, e.status === 413 ? "Maximum 1 MiB" : e.message);
        return send(
          400,
          "Export a credential-free ComfyUI API-format workflow, not editor JSON",
        );
      }
      try {
        checkPortable(input);
        if (url === "/api/characters") {
          try {
            return send(200, await experiments.action(input));
          } catch (e) {
            return send(400, (e as Error).message);
          }
        }
        if (typeof input.graphRaw === "string" && input.graphRaw.trim()) {
          graph = coerceGraphSeedsToRawJson(
            validateWorkflow(checkPortable(parseLosslessJson(input.graphRaw))),
          );
        } else {
          graph = coerceGraphSeedsToRawJson(validateWorkflow(input.graph));
        }
      } catch {
        return send(
          400,
          "Export a credential-free ComfyUI API-format workflow, not editor JSON",
        );
      }
      if (url === "/api/check") return send(200, await catalog.check(graph));
      const { id, name, notes = "", dependencies = "" } = input;
      if (
        typeof id !== "string" ||
        !/^[a-f0-9-]{36}$/.test(id) ||
        typeof name !== "string" ||
        !name.trim() ||
        name.length > 120 ||
        typeof notes !== "string" ||
        typeof dependencies !== "string"
      )
        return send(400, "Invalid job fields");
      let versions = {},
        hashes = {};
      if (
        !db.prepare("SELECT 1 FROM jobs WHERE id=?").get(id) &&
        (existsSync("baseline-api.json") || modelReferences(graph).length)
      ) {
        let result;
        try {
          result = await catalog.check(graph, input.modelVersions);
        } catch {
          return send(
            424,
            "Could not verify installed models. Nothing submitted. Check ComfyUI and refresh.",
          );
        }
        if (result.issues.length)
          return send(422, result.issues.slice(0, 6).join(" · "));
        versions = result.versions;
        hashes = result.hashes;
      }
      const snapshot = JSON.stringify({
        name,
        notes,
        dependencies,
        modelVersions: versions,
        modelHashes: hashes,
        graph,
        created: new Date().toISOString(),
      });
      const inserted = db
        .prepare(
          "INSERT OR IGNORE INTO jobs(id,snapshot,host,root,status) VALUES(?,?,?,?,'Submitting')",
        )
        .run(id, snapshot, upstream, root);
      if (inserted.changes) await submit(id, graph);
      const job = jobs().find((j) => j.id === id)!;
      if (
        JSON.stringify(parseLosslessJson(job.snapshot).graph) !==
        JSON.stringify(graph)
      )
        return send(409, "Submission key reused");
      return send(200, present(job));
    }
    send(404, "Not found");
  } catch {
    if (res.headersSent) res.destroy();
    else send(503, "Station or ComfyUI unavailable; check records before retrying");
  }
}).listen(listen, "127.0.0.1", () => {
  console.log("Station http://127.0.0.1:" + listen);
  void catalog
    .importHistory()
    .catch(() => console.warn("Model history unavailable"));
  void library.refresh();
  setInterval(library.refresh, 15000);
  tick();
  setInterval(tick, tickMs);
});
