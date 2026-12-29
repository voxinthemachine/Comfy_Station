import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { versionOf } from "./gallery.ts";

export const loaders = [
  ["checkpoints", "CheckpointLoaderSimple", "ckpt_name"],
  ["diffusion_models", "UNETLoader", "unet_name"],
  ["text_encoders", "CLIPLoader", "clip_name"],
  ["vae", "VAELoader", "vae_name"],
  ["loras", "LoraLoader", "lora_name"],
  ["upscale_models", "UpscaleModelLoader", "model_name"],
] as const;
type Get = (url: string) => Promise<any>;
type Model = {
  id: string;
  category: string;
  name: string;
  location: string | null;
  size: number | null;
  architecture: string;
  hash: string | null;
  available: boolean;
};
type Graph = Record<
  string,
  { class_type: string; inputs: Record<string, any> }
>;
export function architecture(header: Record<string, any>) {
  for (const prefix of ["model.diffusion_model.", ""]) {
    const tensor = (key: string) => header[prefix + key]?.shape;
    if (
      tensor("blocks.0.mlp.layer1.weight") &&
      tensor("llm_adapter.blocks.0.cross_attn.q_proj.weight")
    )
      return "Anima";
    if (
      tensor("input_blocks.0.0.weight")?.[0] === 320 &&
      tensor("input_blocks.0.0.weight")?.[1] === 4 &&
      tensor("label_emb.0.0.weight")?.[1] === 2816 &&
      tensor("input_blocks.4.1.transformer_blocks.0.attn2.to_k.weight")?.[1] ===
        2048
    )
      return "SDXL";
    if (
      tensor("input_blocks.0.0.weight")?.[0] === 320 &&
      tensor("input_blocks.0.0.weight")?.[1] === 4 &&
      !tensor("label_emb.0.0.weight") &&
      tensor("input_blocks.4.1.transformer_blocks.0.attn2.to_k.weight")?.[1] ===
        768
    )
      return "SD 1.5";
    if (
      tensor("double_blocks.0.img_attn.qkv.weight") &&
      tensor("single_blocks.0.linear1.weight")
    )
      return "Flux";
    if (tensor("joint_blocks.0.context_block.attn.qkv.weight"))
      return "SD3 / SD3.5";
  }
  if (
    header["model.embed_tokens.weight"] &&
    header["model.layers.0.self_attn.q_norm.weight"] &&
    header["model.layers.0.self_attn.k_norm.weight"]
  )
    return "Text Encoder (Qwen3)";
  if (header["encoder.block.0.layer.0.SelfAttention.q.weight"])
    return "Text Encoder (T5)";
  if (
    header["text_model.encoder.layers.0.self_attn.q_proj.weight"] ||
    header["transformer.resblocks.0.attn.in_proj_weight"]
  )
    return "Text Encoder (CLIP)";
  if (
    header["conv1.weight"] &&
    header["decoder.head.0.gamma"] &&
    header["decoder.middle.0.residual.0.gamma"]
  )
    return "VAE (Qwen / Wan)";
  if (
    (header["decoder.mid.attn_1.q.weight"] &&
      header["encoder.down.0.block.0.conv1.weight"]) ||
    (header["decoder.conv_in.weight"] && header["encoder.conv_in.weight"])
  )
    return "VAE (Standard)";
  if (
    Object.keys(header).some(
      (k) =>
        /^lora_(?:unet|te\d?)_/i.test(k) ||
        /\.lora_(?:up|down|A|B)\.weight$/.test(k),
    )
  )
    return "LoRA";
  const declared = header.__metadata__?.["modelspec.architecture"];
  return typeof declared === "string"
    ? "Declared: " + declared.slice(0, 100)
    : "Unknown";
}

async function fileHandle(path: string) {
  const fd = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (
      (await realpath("/proc/self/fd/" + fd.fd)) !== path ||
      !(await fd.stat()).isFile()
    )
      throw Error();
    return fd;
  } catch (e) {
    await fd.close();
    throw e;
  }
}
async function identify(path: string) {
  if (!/\.(safetensors|sft)$/i.test(path)) return "Unknown";
  const fd = await fileHandle(path);
  try {
    const length = Buffer.alloc(8);
    if ((await fd.read(length, 0, 8, 0)).bytesRead !== 8) return "Unknown";
    const n = Number(length.readBigUInt64LE());
    if (n < 2 || n > 16 * 1024 * 1024) return "Unknown";
    const header = Buffer.alloc(n);
    if ((await fd.read(header, 0, n, 8)).bytesRead !== n) return "Unknown";
    return architecture(JSON.parse(header.toString()));
  } finally {
    await fd.close();
  }
}
function identity(path: string, version: string) {
  return createHash("sha256")
    .update(JSON.stringify([path, version]))
    .digest("hex");
}
export function modelReferences(graph: Graph) {
  return Object.values(graph).flatMap((node) => {
    const entry = loaders.find(([, type]) => type === node.class_type);
    if (!entry) return [];
    const [category, , key] = entry;
    const name = node.inputs[key];
    return typeof name === "string" ? [{ category, name }] : [];
  });
}

export function executionStats(history: any) {
  const messages = history?.status?.messages;
  if (!Array.isArray(messages) || history.status.status_str !== "success")
    return null;
  const event = (name: string) => messages.find((m) => m[0] === name)?.[1];
  const ms =
    event("execution_success")?.timestamp - event("execution_start")?.timestamp;
  const graph = history.prompt?.[2];
  if (!graph || !Number.isFinite(ms) || ms <= 0) return null;
  const nodes = Object.entries<any>(graph);
  const sampler = nodes.find(([, n]) => n.class_type === "KSampler");
  if (!sampler || event("execution_cached")?.nodes?.includes(sampler[0]))
    return null;
  const latent = graph[sampler[1].inputs.latent_image?.[0]]?.inputs;
  if (
    !latent ||
    ![
      latent.width,
      latent.height,
      latent.batch_size,
      sampler[1].inputs.steps,
    ].every(Number.isSafeInteger)
  )
    return null;
  return {
    ms,
    width: latent.width,
    height: latent.height,
    batch: latent.batch_size,
    steps: sampler[1].inputs.steps,
  };
}

export function extractCombo(graph: Graph) {
  const refs = modelReferences(graph);
  const pick = (cat: string) => [
    ...new Set(
      refs
        .filter(
          (r) =>
            r.category === cat &&
            !(cat === "vae" && r.name === "pixel_space"),
        )
        .map((r) => r.name),
    ),
  ].sort();
  const diffusion = pick("diffusion_models");
  const checkpoints = pick("checkpoints");
  const primaryCategory = diffusion.length
    ? "diffusion_models"
    : checkpoints.length
      ? "checkpoints"
      : null;
  if (!primaryCategory) return null;
  const primaryName =
    primaryCategory === "diffusion_models" ? diffusion[0] : checkpoints[0];
  const clips = pick("text_encoders");
  const vaes = pick("vae");
  const loras = pick("loras");
  const clipName = clips.join(", ");
  const vaeName = vaes.join(", ");
  const loraName = loras.join(", ");
  return {
    comboKey: JSON.stringify([
      primaryCategory,
      primaryName,
      clipName,
      vaeName,
      loraName,
    ]),
    primaryCategory,
    primaryName,
    clipName,
    vaeName,
    loraName,
    clips,
    vaes,
    loras,
  };
}

export function modelCatalog(db: DatabaseSync, get: Get, upstream: string) {
  db.exec(`CREATE TABLE IF NOT EXISTS model_versions(id TEXT PRIMARY KEY,architecture TEXT,hash TEXT);
 CREATE TABLE IF NOT EXISTS model_seen(host TEXT,category TEXT,name TEXT,version TEXT,PRIMARY KEY(host,category,name));
 CREATE TABLE IF NOT EXISTS model_runs(host TEXT,prompt TEXT,category TEXT,name TEXT,ms INTEGER,width INTEGER,height INTEGER,batch INTEGER,steps INTEGER,peak INTEGER,PRIMARY KEY(host,prompt,category,name));
 CREATE TABLE IF NOT EXISTS model_combos(host TEXT NOT NULL,combo_key TEXT NOT NULL,primary_category TEXT NOT NULL,primary_name TEXT NOT NULL,primary_hash TEXT,clip_name TEXT NOT NULL DEFAULT '',clip_hash TEXT,vae_name TEXT NOT NULL DEFAULT '',vae_hash TEXT,lora_name TEXT NOT NULL DEFAULT '',lora_hash TEXT,runs INTEGER NOT NULL DEFAULT 0,total_ms INTEGER NOT NULL DEFAULT 0,peak INTEGER,pixels INTEGER NOT NULL DEFAULT 0,last_verified_at TEXT NOT NULL,PRIMARY KEY(host,combo_key));
 CREATE TABLE IF NOT EXISTS model_combo_runs(host TEXT NOT NULL,prompt TEXT NOT NULL,PRIMARY KEY(host,prompt));`);
  {
    const runCols = new Set(
      (db.prepare("PRAGMA table_info(model_runs)").all() as { name: string }[]).map(
        (c) => c.name,
      ),
    );
    for (const col of ["version_id", "hash"]) {
      if (!runCols.has(col))
        db.exec(`ALTER TABLE model_runs ADD COLUMN ${col} TEXT`);
    }
  }
  db.exec(
    "CREATE INDEX IF NOT EXISTS model_runs_hash ON model_runs(host,category,hash);",
  );
  function resolveHash(
    category: string,
    name: string,
    meta?: { versions?: Record<string, string>; hashes?: Record<string, string> },
  ) {
    if (!name) return { versionId: null as string | null, hash: null as string | null };
    const refKey = category + "/" + name;
    const versionId = meta?.versions?.[refKey] ?? null;
    const directHash = meta?.hashes?.[refKey] ?? null;
    const cachedHash =
      !directHash && versionId
        ? ((db
            .prepare("SELECT hash FROM model_versions WHERE id=?")
            .get(versionId)?.hash as string | null) ?? null)
        : null;
    return { versionId, hash: directHash ?? cachedHash };
  }
  function observe(
    prompt: string,
    history: any,
    peak?: number,
    meta?: { versions?: Record<string, string>; hashes?: Record<string, string> },
  ) {
    const sample = executionStats(history);
    if (!sample) return;
    const graph = history.prompt[2];
    for (const { category, name } of modelReferences(graph)) {
      const { versionId, hash } = resolveHash(category, name, meta);
      db.prepare(
        `INSERT INTO model_runs(host,prompt,category,name,ms,width,height,batch,steps,peak,version_id,hash)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(host,prompt,category,name) DO UPDATE SET
           peak=coalesce(excluded.peak,model_runs.peak),
           version_id=coalesce(excluded.version_id,model_runs.version_id),
           hash=coalesce(excluded.hash,model_runs.hash)`,
      ).run(
        upstream,
        prompt,
        category,
        name,
        sample.ms,
        sample.width,
        sample.height,
        sample.batch,
        sample.steps,
        peak ?? null,
        versionId,
        hash,
      );
    }
    const combo = extractCombo(graph);
    if (combo) {
      const pixels = sample.width * sample.height * sample.batch;
      const inserted = db
        .prepare(
          "INSERT OR IGNORE INTO model_combo_runs(host,prompt) VALUES(?,?)",
        )
        .run(upstream, prompt);
      const pHash = resolveHash(combo.primaryCategory, combo.primaryName, meta).hash;
      const cHash =
        combo.clips.length === 1
          ? resolveHash("text_encoders", combo.clips[0], meta).hash
          : null;
      const vHash =
        combo.vaes.length === 1
          ? resolveHash("vae", combo.vaes[0], meta).hash
          : null;
      const lHash =
        combo.loras.length === 1
          ? resolveHash("loras", combo.loras[0], meta).hash
          : null;
      if (inserted.changes) {
        db.prepare(
          `INSERT INTO model_combos(host,combo_key,primary_category,primary_name,primary_hash,clip_name,clip_hash,vae_name,vae_hash,lora_name,lora_hash,runs,total_ms,peak,pixels,last_verified_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)
           ON CONFLICT(host,combo_key) DO UPDATE SET
             runs=model_combos.runs+1,
             total_ms=model_combos.total_ms+excluded.total_ms,
             peak=CASE WHEN excluded.peak IS NULL THEN model_combos.peak WHEN model_combos.peak IS NULL THEN excluded.peak ELSE max(model_combos.peak,excluded.peak) END,
             pixels=max(model_combos.pixels,excluded.pixels),
             primary_hash=coalesce(excluded.primary_hash,model_combos.primary_hash),
             clip_hash=coalesce(excluded.clip_hash,model_combos.clip_hash),
             vae_hash=coalesce(excluded.vae_hash,model_combos.vae_hash),
             lora_hash=coalesce(excluded.lora_hash,model_combos.lora_hash),
             last_verified_at=excluded.last_verified_at`,
        ).run(
          upstream,
          combo.comboKey,
          combo.primaryCategory,
          combo.primaryName,
          pHash,
          combo.clipName,
          cHash,
          combo.vaeName,
          vHash,
          combo.loraName,
          lHash,
          sample.ms,
          peak ?? null,
          pixels,
          new Date().toISOString(),
        );
      } else if (peak != null) {
        db.prepare(
          `UPDATE model_combos SET
             peak=CASE WHEN peak IS NULL THEN ? ELSE max(peak,?) END,
             primary_hash=coalesce(?,primary_hash),
             clip_hash=coalesce(?,clip_hash),
             vae_hash=coalesce(?,vae_hash),
             lora_hash=coalesce(?,lora_hash)
           WHERE host=? AND combo_key=?`,
        ).run(peak, peak, pHash, cHash, vHash, lHash, upstream, combo.comboKey);
      }
    }
  }
  async function importHistory() {
    const history = await get("/history?max_items=100");
    for (const [id, row] of Object.entries(history)) observe(id, row);
  }
  async function scan() {
    const folders = await get("/experiment/models");
    if (!Array.isArray(folders)) throw Error("Model paths unavailable");
    const models: Model[] = [];
    const schema: Record<string, any> = {};
    const absent: string[] = [];
    const types = [
      "KSampler",
      "CLIPTextEncode",
      "SaveImage",
      "VAEDecode",
      "EmptyLatentImage",
      "EmptySD3LatentImage",
      ...loaders.map((l) => l[1]),
    ];
    await Promise.all(
      types.map(async (type) => {
        const info = await get("/object_info/" + type);
        if (!info[type]?.input) {
          absent.push(type);
          return;
        }
        schema[type] = {
          ...info[type].input.required,
          ...info[type].input.optional,
        };
      }),
    );
    for (const [category, type, key] of loaders) {
      const roots = folders.find((f) => f.name === category)?.folders ?? [];
      const names = schema[type]?.[key]?.[0];
      if (!Array.isArray(names)) continue;
      for (const name of names) {
        if (
          typeof name !== "string" ||
          !name ||
          name
            .split("/")
            .some(
              (part) =>
                !part ||
                part === "." ||
                part === ".." ||
                /[\\:\x00-\x1f]/.test(part),
            )
        )
          continue;
        let found = false;
        for (const dir of roots) {
          if (!isAbsolute(dir) || dir === "/") continue;
          const path = join(dir, name);
          const st = await stat(path).catch(() => null);
          if (!st?.isFile()) continue;
          // Respect ComfyUI's first-match lookup. Never read through an unapproved symlink.
          const id = identity(path, versionOf(st));
          const safe = (await realpath(path).catch(() => null)) === path;
          const cached = db
            .prepare("SELECT * FROM model_versions WHERE id=?")
            .get(id);
          let arch =
            (cached?.architecture as string) ??
            (safe ? await identify(path).catch(() => "Unknown") : "Unknown");
          if (!cached) {
            db.prepare(
              "INSERT OR IGNORE INTO model_versions(id,architecture) VALUES(?,?)",
            ).run(id, arch);
          } else if (arch === "Unknown" && safe) {
            const refreshed = await identify(path).catch(() => "Unknown");
            if (refreshed !== "Unknown") {
              arch = refreshed;
              db.prepare(
                "UPDATE model_versions SET architecture=? WHERE id=?",
              ).run(arch, id);
            }
          }
          db.prepare(
            "INSERT INTO model_seen VALUES(?,?,?,?) ON CONFLICT(host,category,name) DO UPDATE SET version=excluded.version WHERE version<>excluded.version",
          ).run(upstream, category, name, id);
          models.push({
            id,
            name,
            category,
            location: safe ? path : null,
            size: st.size,
            architecture: arch,
            hash: (cached?.hash as string) ?? null,
            available: true,
          });
          found = true;
          break;
        }
        if (!found) {
          const virtual = category === "vae" && name === "pixel_space";
          if (!virtual)
            models.push({
              id: identity(category, name),
              name,
              category,
              location: null,
              size: null,
              architecture: "Missing file",
              hash: null,
              available: false,
            });
        }
      }
    }
    models.sort(
      (a, b) =>
        a.category.localeCompare(b.category) || a.name.localeCompare(b.name),
    );
    return { models, schema, absent };
  }
  type Inventory = Awaited<ReturnType<typeof scan>>;
  let request: Promise<Inventory> | undefined;
  function inventory() {
    if (!request)
      request = scan().finally(() => {
        request = undefined;
      });
    return request;
  }
  let hashing = false;
  async function hash(id: string) {
    const pre = (await inventory()).models.find((m) => m.id === id);
    if (pre?.hash) return pre.hash;
    if (hashing) throw Error("Another fingerprint is in progress.");
    hashing = true;
    try {
      const model = (await inventory()).models.find((m) => m.id === id);
      if (!model?.location)
        throw Error("Refresh the inventory before hashing.");
      if (model.hash) return model.hash;
      const fd = await fileHandle(model.location);
      try {
        const digest = createHash("sha256");
        for await (const data of fd.createReadStream({
          autoClose: false,
          highWaterMark: 1024 * 1024,
        }))
          digest.update(data);
        if (
          identity(model.location, versionOf(await fd.stat())) !== id ||
          identity(model.location, versionOf(await stat(model.location))) !== id
        )
          throw Error("File changed.");
        const value = digest.digest("hex");
        db.prepare("UPDATE model_versions SET hash=? WHERE id=?").run(
          value,
          id,
        );
        return value;
      } finally {
        await fd.close();
      }
    } finally {
      hashing = false;
    }
  }
  function records(inv: Inventory) {
    const filenameSamples = db
      .prepare(
        `SELECT category,name,count(*) runs,round(avg(ms)/1000,1) seconds,max(peak) peak,max(width*height*batch) pixels FROM model_runs WHERE host=? GROUP BY category,name`,
      )
      .all(upstream) as any[];
    const hashSamples = db
      .prepare(
        `SELECT category,hash,count(*) runs,round(avg(ms)/1000,1) seconds,max(peak) peak,max(width*height*batch) pixels FROM model_runs WHERE host=? AND hash IS NOT NULL GROUP BY category,hash`,
      )
      .all(upstream) as any[];
    const rows = inv.models.map((m) => {
      const fnStat = filenameSamples.find(
        (s) => s.name === m.name && s.category === m.category,
      );
      const hStat = m.hash
        ? hashSamples.find(
            (s) => s.category === m.category && s.hash === m.hash,
          )
        : undefined;
      if (hStat) {
        return {
          ...m,
          stats: { ...hStat, scope: "hash" as const },
          ...(fnStat && fnStat.runs !== hStat.runs
            ? { filenameStats: { ...fnStat, scope: "filename" as const } }
            : {}),
        };
      }
      return {
        ...m,
        stats: fnStat ? { ...fnStat, scope: "filename" as const } : undefined,
      };
    });
    const known = db
      .prepare(
        "SELECT category,name FROM model_seen WHERE host=? UNION SELECT category,name FROM model_runs WHERE host=?",
      )
      .all(upstream, upstream);
    const missing = known
      .filter(
        (s) =>
          !inv.models.some(
            (m) => m.name === s.name && m.category === s.category,
          ),
      )
      .map((s) => {
        const fnStat = filenameSamples.find(
          (t) => t.name === s.name && t.category === s.category,
        );
        return {
          category: s.category,
          name: s.name,
          available: false,
          architecture: "History only",
          stats: fnStat ? { ...fnStat, scope: "filename" as const } : undefined,
        };
      });
    const combos = (
      db
        .prepare(
          `SELECT combo_key,primary_category,primary_name,primary_hash,clip_name,clip_hash,vae_name,vae_hash,lora_name,lora_hash,runs,total_ms,peak,pixels,last_verified_at
           FROM model_combos WHERE host=? ORDER BY runs DESC,last_verified_at DESC`,
        )
        .all(upstream) as any[]
    ).map((r) => ({
      comboKey: r.combo_key,
      primaryCategory: r.primary_category,
      primaryName: r.primary_name,
      primaryHash: r.primary_hash ?? null,
      clipName: r.clip_name,
      clipHash: r.clip_hash ?? null,
      vaeName: r.vae_name,
      vaeHash: r.vae_hash ?? null,
      loraName: r.lora_name,
      loraHash: r.lora_hash ?? null,
      runs: r.runs,
      seconds: Math.round((r.total_ms / r.runs / 1000) * 10) / 10,
      peak: r.peak ?? null,
      pixels: r.pixels,
      lastVerifiedAt: r.last_verified_at,
    }));
    return { models: [...rows, ...missing], combos, absent: inv.absent };
  }
  async function check(graph: Graph, expected?: Record<string, string>) {
    const inv = await inventory();
    const issues: string[] = [];
    const versions: Record<string, string> = {};
    const hashes: Record<string, string> = {};
    const custom = new Set<string>();
    for (const node of Object.values(graph)) {
      const type = node.class_type;
      if (!Object.hasOwn(inv.schema, type)) {
        if (inv.absent.includes(type)) issues.push("Missing node: " + type);
        else custom.add(type);
        continue;
      }
      const loader = loaders.find(([, t]) => t === type);
      if (loader && node.inputs[loader[2]] == null)
        issues.push(type + " · missing input " + loader[2]);
      for (const [key, spec] of Object.entries<any>(inv.schema[type])) {
        const value = node.inputs[key];
        if (
          typeof value === "string" &&
          Array.isArray(spec[0]) &&
          !spec[0].includes(value)
        )
          issues.push(type + " · unavailable " + key + ": " + value);
      }
    }
    if (custom.size) {
      const info = await get("/object_info");
      for (const type of custom)
        if (!Object.hasOwn(info, type)) issues.push("Missing node: " + type);
    }
    for (const ref of modelReferences(graph)) {
      if (ref.category === "vae" && ref.name === "pixel_space") continue;
      const m = inv.models.find(
        (m) => m.category === ref.category && m.name === ref.name,
      );
      if (!m?.available) {
        issues.push("Missing " + ref.category + ": " + ref.name);
        continue;
      }
      const key = ref.category + "/" + ref.name;
      versions[key] = m.id;
      if (m.hash) hashes[key] = m.hash;
      if (expected?.[key] && expected[key] !== m.id)
        issues.push(
          "File changed: " +
            ref.name +
            ". Refresh models and review before submitting.",
        );
      if (
        expected &&
        ((m.category === "checkpoints" && m.architecture !== "SDXL") ||
          (m.category === "diffusion_models" && m.architecture !== "Anima"))
      )
        issues.push("No compatible Studio template for " + m.name);
    }
    return { issues: [...new Set(issues)], versions, hashes };
  }
  async function verifyPatch(name: string, expected: string) {
    if (
      !name ||
      typeof name !== "string" ||
      name.includes("/") ||
      name.includes("\\") ||
      name === "." ||
      name === ".."
    )
      throw Error("Invalid pose patch filename");
    const folders = await get("/experiment/models");
    for (const dir of folders.find(
      (f: { name: string }) => f.name === "model_patches",
    )?.folders ?? []) {
      if (!isAbsolute(dir) || dir === "/") continue;
      const rootDir = dir.endsWith(sep) ? dir : dir + sep;
      const file = join(dir, name);
      if (!file.startsWith(rootDir)) continue;
      const st = await stat(file).catch(() => null);
      if (!st?.isFile()) continue;
      if ((await realpath(file)) !== file)
        throw Error("Unverified pose model path");
      const fd = await fileHandle(file);
      try {
        const hash = createHash("sha256");
        for await (const chunk of fd.createReadStream({ autoClose: false }))
          hash.update(chunk);
        if (
          hash.digest("hex") !== expected ||
          versionOf(st) !== versionOf(await stat(file))
        )
          throw Error("Pose patch SHA-256 mismatch");
        return identity(file, versionOf(st));
      } finally {
        await fd.close();
      }
    }
    throw Error("Missing local Anima pose patch");
  }
  return {
    inventory,
    hash,
    check,
    observe,
    records,
    importHistory,
    verifyPatch,
  };
}
