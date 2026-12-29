import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { realpath, lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateWorkflow, checkPortable } from "../dist/core.mjs";

const helper = fileURLToPath(new URL("./inspect.py", import.meta.url));
export function inspect(bytes: Buffer) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      "/usr/bin/python3",
      ["-I", helper],
      { timeout: 20000, maxBuffer: 5000000 },
      (err, out) => (err ? reject(err) : resolve(out)),
    );
    child.stdin!.on("error", reject);
    child.stdin!.end(bytes);
  });
}

const MIN_INT64 = -9223372036854775808n;
const MAX_UINT64 = 18446744073709551615n;

export function parseLosslessJson(raw: string): any {
  return JSON.parse(raw, (_, value, ctx?: { source?: string }) => {
    if (typeof value === "number") {
      if (ctx?.source && /^-?\d+$/.test(ctx.source)) {
        const n = BigInt(ctx.source);
        if (n < MIN_INT64 || n > MAX_UINT64)
          throw Error("Integer out of 64-bit range");
        if (!Number.isSafeInteger(value))
          return (JSON as any).rawJSON(ctx.source);
      } else if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
        throw Error("Unsafe non-decimal integer");
      }
    }
    return value;
  });
}

export function rawJsonToStrings(value: any): any {
  if ((JSON as any).isRawJSON?.(value)) return String(value.rawJSON);
  if (Array.isArray(value)) return value.map(rawJsonToStrings);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, rawJsonToStrings(v)]),
    );
  return value;
}

export function coerceGraphSeedsToRawJson(graph: any): any {
  if (!graph || typeof graph !== "object") return graph;
  for (const node of Object.values<any>(graph)) {
    if (
      !node?.inputs ||
      (node.class_type !== "KSampler" && node.class_type !== "KSamplerAdvanced")
    )
      continue;
    for (const key of ["seed", "noise_seed"]) {
      const val = node.inputs[key];
      if (typeof val === "string" && /^\d{1,20}$/.test(val)) {
        const bi = BigInt(val);
        if (bi < 0n || bi > MAX_UINT64)
          throw Error("Seed out of 64-bit range");
        node.inputs[key] =
          bi <= BigInt(Number.MAX_SAFE_INTEGER)
            ? Number(bi)
            : (JSON as any).rawJSON(bi.toString());
      }
    }
  }
  return graph;
}

export function metadata(raw?: string) {
  const empty = { graph: null, info: {}, search: "" };
  if (!raw) return empty;
  try {
    const graph = validateWorkflow(checkPortable(parseLosslessJson(raw)));
    const nodes = Object.values<any>(graph);
    const samplers = nodes.filter((n) => n.class_type === "KSampler");
    const sample = samplers.length === 1 ? samplers[0].inputs : {};
    const text = (link: unknown) => {
      const node = Array.isArray(link) && graph[link[0]];
      if (
        node?.class_type === "CLIPTextEncode" &&
        typeof node.inputs.text === "string"
      )
        return node.inputs.text;
    };
    const models = nodes
      .flatMap((n) => [
        n.inputs.ckpt_name,
        n.inputs.unet_name,
        n.inputs.lora_name,
      ])
      .filter((s) => typeof s === "string");
    const info = {
      models,
      positive: text(sample.positive),
      negative: text(sample.negative),
      ...Object.fromEntries(
        ["seed", "steps", "cfg", "sampler_name", "scheduler", "denoise"]
          .filter(
            (k) =>
              ["string", "number"].includes(typeof sample[k]) ||
              (JSON as any).isRawJSON?.(sample[k]),
          )
          .map((k) => [
            k,
            (JSON as any).isRawJSON?.(sample[k])
              ? String(sample[k].rawJSON)
              : sample[k],
          ]),
      ),
    };
    const search = [
      ...models,
      ...nodes.map((n) => n.inputs.text).filter((v) => typeof v === "string"),
    ].join(" ");
    return { graph: JSON.stringify(graph), info, search };
  } catch {
    return empty;
  }
}

const MAX_COLLECTIONS = 20;
const MAX_COLLECTION_LEN = 80;
const MS_PER_DAY = 86_400_000;

function normalizeCollection(value: unknown): string | null {
  if (typeof value !== "string" || /[\x00-\x1f]/.test(value)) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_COLLECTION_LEN) return null;
  return trimmed;
}

function parseCollections(list: unknown): string[] | null {
  if (!Array.isArray(list)) return null;
  const unique = new Set<string>();
  for (const item of list) {
    const norm = normalizeCollection(item);
    if (!norm) return null;
    unique.add(norm);
    if (unique.size > MAX_COLLECTIONS) return null;
  }
  return [...unique].sort();
}

type Original = (
  name: string,
  folder: string,
  version?: string,
) => Promise<{ bytes: Buffer; mime: string; name: string }>;
type GalleryOptions = {
  retentionDays?: number;
  deleteImage?: (
    name: string,
    folder: string,
    version?: string,
  ) => Promise<{ existed: boolean }>;
};
export function galleryIndex(
  db: DatabaseSync,
  root: string,
  read: Original,
  options: GalleryOptions = {},
) {
  const deleteImage = options.deleteImage;
  const retentionDays = options.retentionDays ?? 30;
  if (
    !Number.isInteger(retentionDays) ||
    retentionDays < 0 ||
    retentionDays > 36500
  )
    throw Error("Invalid galleryHiddenRetentionDays");
  const retentionMs = retentionDays * MS_PER_DAY;
  db.exec(`CREATE TABLE IF NOT EXISTS library(
 id TEXT PRIMARY KEY,root TEXT,folder TEXT,name TEXT,version TEXT,modified INTEGER,
 size INTEGER,width INTEGER,height INTEGER,thumb BLOB,graph TEXT,info TEXT,search TEXT,
 favorite INTEGER DEFAULT 0,collection TEXT DEFAULT '',visible INTEGER DEFAULT 1);
 CREATE INDEX IF NOT EXISTS library_order ON library(root,visible,modified DESC);
 CREATE TABLE IF NOT EXISTS schema_migrations(
  name TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS library_collections(
  image_id TEXT NOT NULL,
  collection TEXT NOT NULL,
  PRIMARY KEY (image_id, collection)
 );
 CREATE INDEX IF NOT EXISTS library_collections_name ON library_collections(collection);`);

  const existingCols = new Set(
    db
      .prepare("PRAGMA table_info(library)")
      .all()
      .map((r) => String(r.name)),
  );
  for (const [col, def] of [
    ["inode_key", "TEXT"],
    ["content_sha256", "TEXT"],
    ["hidden_at", "INTEGER"],
  ]) {
    if (!existingCols.has(col))
      db.exec(`ALTER TABLE library ADD COLUMN ${col} ${def}`);
  }
  db.exec(
    "CREATE INDEX IF NOT EXISTS library_hidden ON library(root,visible,hidden_at);",
  );

  const hasCharacterTables = () =>
    Number(
      db
        .prepare(
          "SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('outputs','jobs','attempts','runs')",
        )
        .get()?.n ?? 0,
    ) === 4;
  const migrationDone = (name: string) =>
    !!db.prepare("SELECT 1 FROM schema_migrations WHERE name=?").get(name);
  const markMigration = (name: string) =>
    db
      .prepare(
        "INSERT OR IGNORE INTO schema_migrations(name,applied_at) VALUES(?,?)",
      )
      .run(name, Date.now());
  const collectionsOf = (id: string) =>
    db
      .prepare(
        "SELECT collection FROM library_collections WHERE image_id=? ORDER BY collection",
      )
      .all(id)
      .map((r) => String(r.collection));
  const lookupCharacterTag = (folder: string, name: string): string | null => {
    if (!hasCharacterTables()) return null;
    const row = db
      .prepare(
        `SELECT json_extract(r.config, '$.profile.name') AS character_name
         FROM outputs o
         JOIN jobs j ON j.id = o.job
         JOIN attempts a ON a.job = j.id
         JOIN runs r ON r.id = a.run
         WHERE j.root = ? AND o.subfolder = ? AND o.filename = ?
         ORDER BY a.rowid DESC LIMIT 1`,
      )
      .get(root, folder, name);
    return normalizeCollection(row?.character_name);
  };

  if (!migrationDone("library_collections_v1")) {
    db.exec("BEGIN");
    try {
      const legacyRows = db
        .prepare(
          "SELECT id, collection FROM library WHERE trim(coalesce(collection, '')) <> ''",
        )
        .all();
      const insertCol = db.prepare(
        "INSERT OR IGNORE INTO library_collections(image_id, collection) VALUES(?, ?)",
      );
      for (const r of legacyRows) {
        const col = normalizeCollection(r.collection);
        if (col) insertCol.run(String(r.id), col);
      }
      markMigration("library_collections_v1");
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }

  if (!migrationDone("library_inode_v1")) {
    db.exec("BEGIN");
    try {
      const rows = db
        .prepare("SELECT id, version FROM library WHERE inode_key IS NULL")
        .all();
      const setInode = db.prepare(
        "UPDATE library SET inode_key=? WHERE id=?",
      );
      for (const r of rows) {
        const parts = String(r.version ?? "").split(":");
        if (parts.length >= 2 && parts[0] && parts[1])
          setInode.run(parts[0] + ":" + parts[1], String(r.id));
      }
      markMigration("library_inode_v1");
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }

  if (hasCharacterTables() && !migrationDone("library_character_tags_v1")) {
    db.exec("BEGIN");
    try {
      const rows = db
        .prepare(
          `SELECT l.id, l.collection,
             (SELECT json_extract(r.config, '$.profile.name')
              FROM outputs o
              JOIN jobs j ON j.id = o.job
              JOIN attempts a ON a.job = j.id
              JOIN runs r ON r.id = a.run
              WHERE j.root = l.root AND o.subfolder = l.folder AND o.filename = l.name
              ORDER BY a.rowid DESC LIMIT 1) AS character_name
           FROM library l
           WHERE l.visible = 1`,
        )
        .all();
      const insertCol = db.prepare(
        "INSERT OR IGNORE INTO library_collections(image_id, collection) VALUES(?, ?)",
      );
      const syncLegacy = db.prepare(
        "UPDATE library SET collection=? WHERE id=?",
      );
      for (const r of rows) {
        const col = normalizeCollection(r.character_name);
        if (!col) continue;
        const id = String(r.id);
        const current = collectionsOf(id);
        if (current.length < MAX_COLLECTIONS) {
          insertCol.run(id, col);
          if (!String(r.collection ?? "").trim()) {
            const next = collectionsOf(id);
            syncLegacy.run(next[0] ?? "", id);
          }
        }
      }
      markMigration("library_character_tags_v1");
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }

  let running: Promise<void> | undefined,
    skipped = 0,
    revision = 0,
    failed = false;
  async function scan() {
    const known = new Map(
      db
        .prepare("SELECT id,visible FROM library WHERE root=?")
        .all(root)
        .map((r) => [String(r.id), Number(r.visible)]),
    );
    const reappeared: string[] = [];
    const discovered: {
      folder: string;
      name: string;
      st: {
        dev: number;
        ino: number;
        size: number;
        mtimeMs: number;
        ctimeMs: number;
      };
      version: string;
      id: string;
    }[] = [];
    let errors = 0;
    async function walk(folder: string) {
      const dir = join(root, folder);
      if ((await realpath(dir)) !== dir) return;
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const name = entry.name;
        if (
          name.startsWith(".") ||
          entry.isSymbolicLink() ||
          /[\\:\x00-\x1f]/.test(name)
        )
          continue;
        try {
          if (entry.isDirectory()) {
            await walk(join(folder, name));
            continue;
          }
          if (!entry.isFile() || !/\.(png|jpe?g|webp)$/i.test(name)) continue;
          const st = await lstat(join(dir, name));
          if (!st.isFile() || st.nlink !== 1 || st.size > 64 * 1024 * 1024)
            throw Error();
          const version = versionOf(st);
          const id = createHash("sha256")
            .update(JSON.stringify([root, folder, name, version]))
            .digest("hex");
          if (known.has(id)) {
            if (!known.get(id)) reappeared.push(id);
            known.delete(id);
            continue;
          }
          discovered.push({ folder, name, st, version, id });
        } catch {
          errors++;
        }
      }
    }
    await walk("");

    const now = Date.now();
    db.exec("BEGIN");
    try {
      const restore = db.prepare(
        "UPDATE library SET visible=1,hidden_at=NULL WHERE id=?",
      );
      for (const id of reappeared) {
        restore.run(id);
        revision++;
      }
      const hide = db.prepare(
        "UPDATE library SET visible=0,hidden_at=COALESCE(hidden_at,?) WHERE id=?",
      );
      for (const [id, visible] of known) {
        if (visible) {
          hide.run(now, id);
          revision++;
        }
      }
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }

    type Prepared = {
      id: string;
      folder: string;
      name: string;
      version: string;
      modified: number;
      size: number;
      inodeKey: string;
      contentSha: string;
      width: number;
      height: number;
      thumb: Buffer;
      graph: string | null;
      info: string;
      search: string;
    };
    const ready: Prepared[] = [];
    for (const item of discovered) {
      try {
        const image = await read(item.name, item.folder, item.version);
        const { thumbnail, width, height, prompt } = JSON.parse(
          await inspect(image.bytes),
        );
        const { graph, info, search } = metadata(prompt);
        ready.push({
          id: item.id,
          folder: item.folder,
          name: item.name,
          version: item.version,
          modified: Math.floor(item.st.mtimeMs),
          size: item.st.size,
          inodeKey: `${item.st.dev}:${item.st.ino}`,
          contentSha: createHash("sha256").update(image.bytes).digest("hex"),
          width,
          height,
          thumb: Buffer.from(thumbnail, "base64"),
          graph,
          info: JSON.stringify(info),
          search: [item.folder, item.name, search].join(" ").toLowerCase(),
        });
      } catch {
        errors++;
      }
    }

    const countBy = (keyFn: (p: Prepared) => string) => {
      const m = new Map<string, number>();
      for (const p of ready) {
        const k = keyFn(p);
        m.set(k, (m.get(k) ?? 0) + 1);
      }
      return m;
    };
    const newByInodeKey = countBy(
      (p) => `${p.inodeKey}:${p.size}:${p.modified}:${p.contentSha}`,
    );
    const newByLegacyInode = countBy(
      (p) => `${p.inodeKey}:${p.size}:${p.modified}`,
    );
    const newByContent = countBy((p) => `${p.size}:${p.contentSha}`);

    const findTier1a = db.prepare(
      "SELECT id,favorite FROM library WHERE root=? AND visible=0 AND inode_key=? AND size=? AND modified=? AND content_sha256=?",
    );
    const findTier1b = db.prepare(
      "SELECT id,favorite FROM library WHERE root=? AND visible=0 AND content_sha256 IS NULL AND inode_key=? AND size=? AND modified=?",
    );
    const findTier2 = db.prepare(
      "SELECT id,favorite FROM library WHERE root=? AND visible=0 AND size=? AND content_sha256=?",
    );
    const insertLib = db.prepare(
      "INSERT INTO library(id,root,folder,name,version,modified,size,width,height,thumb,graph,info,search,favorite,collection,visible,inode_key,content_sha256,hidden_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,NULL)",
    );
    const insertCol = db.prepare(
      "INSERT OR IGNORE INTO library_collections(image_id,collection) VALUES(?,?)",
    );
    const delCols = db.prepare(
      "DELETE FROM library_collections WHERE image_id=?",
    );
    const delLib = db.prepare("DELETE FROM library WHERE id=?");

    for (const p of ready) {
      db.exec("BEGIN");
      try {
        let pred: { id: string; favorite: number } | undefined;
        const t1a = findTier1a.all(
          root,
          p.inodeKey,
          p.size,
          p.modified,
          p.contentSha,
        );
        if (
          t1a.length === 1 &&
          newByInodeKey.get(
            `${p.inodeKey}:${p.size}:${p.modified}:${p.contentSha}`,
          ) === 1
        ) {
          pred = { id: String(t1a[0].id), favorite: Number(t1a[0].favorite) };
        } else if (t1a.length === 0) {
          const t1b = findTier1b.all(root, p.inodeKey, p.size, p.modified);
          if (
            t1b.length === 1 &&
            newByLegacyInode.get(`${p.inodeKey}:${p.size}:${p.modified}`) === 1
          ) {
            pred = {
              id: String(t1b[0].id),
              favorite: Number(t1b[0].favorite),
            };
          }
        }
        if (!pred && t1a.length === 0) {
          const t2 = findTier2.all(root, p.size, p.contentSha);
          if (
            t2.length === 1 &&
            newByContent.get(`${p.size}:${p.contentSha}`) === 1
          ) {
            pred = { id: String(t2[0].id), favorite: Number(t2[0].favorite) };
          }
        }

        let favorite = 0;
        let collections: string[] = [];
        if (pred) {
          favorite = pred.favorite;
          collections = collectionsOf(pred.id);
          delCols.run(pred.id);
          delLib.run(pred.id);
        } else {
          const charTag = lookupCharacterTag(p.folder, p.name);
          if (charTag) collections = [charTag];
        }

        insertLib.run(
          p.id,
          root,
          p.folder,
          p.name,
          p.version,
          p.modified,
          p.size,
          p.width,
          p.height,
          p.thumb,
          p.graph,
          p.info,
          p.search,
          favorite,
          collections[0] ?? "",
          p.inodeKey,
          p.contentSha,
        );
        for (const c of collections) insertCol.run(p.id, c);
        db.exec("COMMIT");
        revision++;
      } catch (err) {
        if (db.isTransaction) db.exec("ROLLBACK");
        errors++;
      }
    }

    const cutoff = Date.now() - retentionMs;
    db.exec("BEGIN");
    try {
      db.prepare(
        "DELETE FROM library_collections WHERE image_id IN (SELECT id FROM library WHERE root=? AND visible=0 AND hidden_at IS NOT NULL AND hidden_at<=?)",
      ).run(root, cutoff);
      const removed = db
        .prepare(
          "DELETE FROM library WHERE root=? AND visible=0 AND hidden_at IS NOT NULL AND hidden_at<=?",
        )
        .run(root, cutoff);
      if (removed.changes) revision++;
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }

    skipped = errors;
    failed = false;
  }
  function refresh() {
    if (!running)
      running = scan()
        .catch(() => {
          failed = true;
        })
        .finally(() => {
          running = undefined;
        });
    return running;
  }
  const base = " FROM library WHERE root=? AND visible=1";
  function list(params: URLSearchParams) {
    let where = base;
    const args: (string | number)[] = [root];
    if (params.get("folder")) {
      where += " AND folder=?";
      args.push(params.get("folder")!);
    }
    const filterCollections = [
      ...new Set(
        params
          .getAll("collection")
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ];
    for (const col of filterCollections) {
      where +=
        " AND EXISTS (SELECT 1 FROM library_collections lc WHERE lc.image_id=library.id AND lc.collection=?)";
      args.push(col);
    }
    if (params.get("favorite") === "1") where += " AND favorite=1";
    const query = params.get("q")?.trim().toLowerCase();
    if (query) {
      if (hasCharacterTables()) {
        where += ` AND (instr(search,?)>0 OR EXISTS (
        SELECT 1 FROM json_each(library.graph) node
        WHERE instr(lower(json_extract(node.value,'$.class_type')),?)>0
        OR instr(lower(json_extract(node.value,'$._meta.title')),?)>0
        OR instr(lower(json_extract(node.value,'$.inputs.clip_name')),?)>0
        OR instr(lower(json_extract(node.value,'$.inputs.vae_name')),?)>0
      ) OR EXISTS (
        SELECT 1 FROM outputs o JOIN jobs j ON j.id=o.job
        WHERE j.root=library.root AND o.subfolder=library.folder AND o.filename=library.name
        AND instr(lower(json_extract(j.snapshot,'$.name')),?)>0
      ))`;
        args.push(query, query, query, query, query, query);
      } else {
        where += ` AND (instr(search,?)>0 OR EXISTS (
        SELECT 1 FROM json_each(library.graph) node
        WHERE instr(lower(json_extract(node.value,'$.class_type')),?)>0
        OR instr(lower(json_extract(node.value,'$._meta.title')),?)>0
        OR instr(lower(json_extract(node.value,'$.inputs.clip_name')),?)>0
        OR instr(lower(json_extract(node.value,'$.inputs.vae_name')),?)>0
      ))`;
        args.push(query, query, query, query, query);
      }
    }
    for (const [key, op] of [
      ["from", ">="],
      ["until", "<"],
    ]) {
      const v = Number(params.get(key));
      if (v && Number.isSafeInteger(v)) {
        where += " AND modified" + op + "?";
        args.push(v);
      }
    }
    const count = (sql: string, values: (string | number)[]) =>
      Number(db.prepare("SELECT count(*) AS n" + sql).get(...values)?.n);
    const total = count(where, args);
    const offset = Math.max(
      0,
      Math.min(
        Number.parseInt(params.get("offset") || "0") || 0,
        Math.max(0, Math.floor((total - 1) / 24) * 24),
      ),
    );
    const rows = db
      .prepare(
        "SELECT id,name,folder,modified,width,height,size,favorite,collection,json_extract(info,'$.models') AS models,graph IS NOT NULL AS reusable" +
          where +
          " ORDER BY modified DESC,id LIMIT 24 OFFSET ?",
      )
      .all(...args, offset)
      .map((row) => {
        const collections = collectionsOf(String(row.id));
        return { ...row, collections, collection: collections[0] ?? "" };
      });
    const folders = db
      .prepare(
        "SELECT DISTINCT folder" +
          base +
          " AND folder<>'' ORDER BY folder",
      )
      .all(root)
      .map((r) => r.folder);
    const collections = db
      .prepare(
        "SELECT DISTINCT lc.collection FROM library_collections lc JOIN library l ON l.id=lc.image_id WHERE l.root=? AND l.visible=1 ORDER BY lc.collection",
      )
      .all(root)
      .map((r) => r.collection);
    return {
      rows,
      total,
      offset,
      all: count(base, [root]),
      hidden: count(" FROM library WHERE root=? AND visible=0", [root]),
      folders,
      collections,
      revision,
      scanning: !!running,
      skipped,
      failed,
    };
  }
  function update(id: string, data: any) {
    if (!data || typeof data.favorite !== "boolean") return false;
    let collections: string[] | null;
    if (data.collections !== undefined) {
      collections = parseCollections(data.collections);
    } else if (typeof data.collection === "string") {
      if (/[\x00-\x1f]/.test(data.collection)) return false;
      const trimmed = data.collection.trim();
      if (!trimmed) collections = [];
      else {
        const norm = normalizeCollection(trimmed);
        collections = norm ? [norm] : null;
      }
    } else {
      return false;
    }
    if (!collections) return false;
    db.exec("BEGIN");
    try {
      const result = db
        .prepare(
          "UPDATE library SET favorite=?,collection=? WHERE id=? AND root=? AND visible=1",
        )
        .run(+data.favorite, collections[0] ?? "", id, root);
      if (!result.changes) {
        db.exec("ROLLBACK");
        return false;
      }
      db.prepare("DELETE FROM library_collections WHERE image_id=?").run(id);
      const insertCol = db.prepare(
        "INSERT INTO library_collections(image_id,collection) VALUES(?,?)",
      );
      for (const c of collections) insertCol.run(id, c);
      db.exec("COMMIT");
      revision++;
      return true;
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }
  function updateBatch(data: any): { updated: number } | null {
    if (
      !data ||
      !Array.isArray(data.ids) ||
      data.ids.length < 1 ||
      data.ids.length > 100 ||
      data.ids.some(
        (id: unknown) => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id),
      )
    )
      return null;
    const ids = [...new Set<string>(data.ids)];
    const add = data.add === undefined ? [] : parseCollections(data.add);
    const remove =
      data.remove === undefined ? [] : parseCollections(data.remove);
    if (!add || !remove || (!add.length && !remove.length)) return null;
    const removeSet = new Set(remove);
    db.exec("BEGIN");
    try {
      const exists = db.prepare(
        "SELECT 1 FROM library WHERE id=? AND root=? AND visible=1",
      );
      const delCols = db.prepare(
        "DELETE FROM library_collections WHERE image_id=?",
      );
      const insertCol = db.prepare(
        "INSERT INTO library_collections(image_id,collection) VALUES(?,?)",
      );
      const syncLegacy = db.prepare(
        "UPDATE library SET collection=? WHERE id=?",
      );
      let updated = 0;
      for (const id of ids) {
        if (!exists.get(id, root)) {
          db.exec("ROLLBACK");
          return null;
        }
        const before = collectionsOf(id);
        const nextSet = new Set(before.filter((c) => !removeSet.has(c)));
        for (const c of add) nextSet.add(c);
        const next = [...nextSet].sort();
        if (next.length > MAX_COLLECTIONS) {
          db.exec("ROLLBACK");
          return null;
        }
        if (JSON.stringify(next) !== JSON.stringify(before)) {
          delCols.run(id);
          for (const c of next) insertCol.run(id, c);
          syncLegacy.run(next[0] ?? "", id);
          updated++;
        }
      }
      db.exec("COMMIT");
      if (updated) revision++;
      return { updated };
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }
  function prune(): { pruned: number } {
    db.exec("BEGIN");
    try {
      db.prepare(
        "DELETE FROM library_collections WHERE image_id IN (SELECT id FROM library WHERE root=? AND visible=0)",
      ).run(root);
      const result = db
        .prepare("DELETE FROM library WHERE root=? AND visible=0")
        .run(root);
      const pruned = Number(result.changes);
      db.exec("COMMIT");
      if (pruned) revision++;
      return { pruned };
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }
  async function get(id: string, kind: string) {
    const row = db
      .prepare("SELECT name,folder,version,info,graph" + base + " AND id=?")
      .get(root, id);
    if (!row) return;
    const name = String(row.name),
      folder = String(row.folder),
      version = String(row.version);
    if (kind === "original" || kind === "download")
      return read(name, folder, version);
    const path = join(root, folder, name);
    if (
      (await realpath(path)) !== path ||
      versionOf(await lstat(path)) !== version
    )
      return;
    if (kind === "thumb")
      return {
        bytes: db.prepare("SELECT thumb FROM library WHERE id=?").get(id)!
          .thumb as Uint8Array,
        mime: "image/jpeg",
        name: "thumb.jpg",
      };
    const characterRun = hasCharacterTables()
      ? ((db
          .prepare(
            `SELECT a.run AS runId, a.n, a.job AS jobId,
                    json_extract(r.config, '$.profileId') AS profileId,
                    json_extract(r.config, '$.profile.name') AS characterName
             FROM outputs o
             JOIN jobs j ON j.id = o.job
             JOIN attempts a ON a.job = j.id
             JOIN runs r ON r.id = a.run
             WHERE j.root = ? AND o.subfolder = ? AND o.filename = ?
             ORDER BY a.rowid DESC LIMIT 1`,
          )
          .get(root, folder, name) as
          | {
              runId: string;
              n: number;
              jobId: string;
              profileId: number | null;
              characterName: string | null;
            }
          | undefined) ?? null)
      : null;
    if (typeof row.graph !== "string")
      return {
        info: JSON.parse(String(row.info)),
        graph: null,
        graphRaw: null,
        characterRun,
      };
    const graphRaw = row.graph;
    return {
      info: JSON.parse(String(row.info)),
      graph: rawJsonToStrings(parseLosslessJson(graphRaw)),
      graphRaw,
      characterRun,
    };
  }
  function removeByPath(folder: string, name: string): boolean {
    const ids = db
      .prepare("SELECT id FROM library WHERE root=? AND folder=? AND name=?")
      .all(root, folder, name)
      .map((r) => String(r.id));
    if (!ids.length) return false;
    db.exec("BEGIN");
    try {
      const delCols = db.prepare(
        "DELETE FROM library_collections WHERE image_id=?",
      );
      const delRow = db.prepare("DELETE FROM library WHERE id=?");
      for (const id of ids) {
        delCols.run(id);
        delRow.run(id);
      }
      db.exec("COMMIT");
      revision++;
      return true;
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }
  async function remove(id: string): Promise<boolean> {
    const row = db
      .prepare("SELECT name,folder,version" + base + " AND id=?")
      .get(root, id);
    if (!row) return false;
    const name = String(row.name),
      folder = String(row.folder),
      version = String(row.version);
    if (deleteImage) {
      await deleteImage(name, folder, version);
    }
    db.exec("BEGIN");
    try {
      db.prepare("DELETE FROM library_collections WHERE image_id=?").run(id);
      db.prepare("DELETE FROM library WHERE id=?").run(id);
      db.exec("COMMIT");
      revision++;
      return true;
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }
  async function removeBatch(
    body: unknown,
  ): Promise<{ deleted: number; failed: number } | null> {
    if (!body || typeof body !== "object") return null;
    const rawIds = (body as { ids?: unknown }).ids;
    if (!Array.isArray(rawIds) || !rawIds.length || rawIds.length > 50)
      return null;
    const ids = [...new Set(rawIds.map((v) => (typeof v === "string" ? v : "")))];
    if (ids.length !== rawIds.length || !ids.every((id) => /^[a-f0-9]{64}$/.test(id)))
      return null;
    let deleted = 0;
    let failed = 0;
    for (const id of ids) {
      try {
        if (await remove(id)) deleted++;
        else failed++;
      } catch {
        failed++;
      }
    }
    return { deleted, failed };
  }
  return {
    list,
    update,
    updateBatch,
    prune,
    remove,
    removeBatch,
    removeByPath,
    get,
    refresh,
  };
}
export function versionOf(st: {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}) {
  return [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(":");
}
