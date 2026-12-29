import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import {
  mkdtempSync,
  writeFileSync,
  rmSync,
  mkdirSync,
  unlinkSync,
  existsSync,
} from "node:fs";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { makeTempDir } from "./helpers/station-fixture.mjs";
import { galleryIndex } from "../src/gallery.ts";

function makePng(color, tag = "") {
  return execFileSync(
    "/usr/bin/python3",
    [
      "-I",
      "-c",
      `from PIL import Image, PngImagePlugin
import sys
info = PngImagePlugin.PngInfo()
info.add_text("tag", sys.argv[2])
Image.new("RGB", (64, 64), sys.argv[1]).save(sys.stdout.buffer, format="PNG", pnginfo=info)`,
      color,
      tag,
    ],
  );
}

async function freePort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  probe.close();
  return port;
}

async function startStation(cwd, root, port, extraEnv = {}) {
  const child = spawn(process.execPath, [resolve("src/server.ts")], {
    cwd,
    env: {
      ...process.env,
      STATION_PORT: String(port),
      COMFY_OUTPUT: root,
      STATION_TICK_MS: "100",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d.toString()));
  const ready = await new Promise((resolveReady) => {
    child.stdout.once("data", () => resolveReady(true));
    child.once("exit", () => resolveReady(false));
  });
  if (!ready) {
    throw Error("Station failed to start: " + stderr);
  }
  const origin = "http://127.0.0.1:" + port;
  const req = (suffix = "", options = {}) =>
    fetch(origin + "/api/library" + suffix, options);
  const post = (suffix, data, source = origin) =>
    req(suffix, {
      method: "POST",
      headers: { origin: source, "content-type": "application/json" },
      body: JSON.stringify(data),
    });
  async function settled() {
    for (let i = 0; i < 100; i++) {
      const data = await (await req()).json();
      if (!data.scanning) return data;
      await wait(50);
    }
    assert.fail("scan timeout");
  }
  return { child, origin, req, post, settled, stderr: () => stderr };
}

test(
  "4A: pre-Phase-4 SQLite migration, multi-collection filtering, validation and restart idempotency",
  { timeout: 30000 },
  async (t) => {
    const cwd = makeTempDir("station-gallery-4a-");
    const root = cwd + "/output";
    mkdirSync(root, { recursive: true });
    mkdirSync(cwd + "/.station", { recursive: true });
    const png1 = makePng("red", "img1");
    const png2 = makePng("blue", "img2");
    writeFileSync(root + "/one.png", png1);
    writeFileSync(root + "/two.png", png2);

    let child;
    t.after(() => {
      child?.kill();
      rmSync(cwd, { recursive: true, force: true });
    });

    const port = await freePort();
    // First boot creates tables; then downgrade schema to simulate a pre-Phase-4 DB
    // containing favorite=1 and legacy single collection='Legacy'.
    const preDb = new DatabaseSync(cwd + "/.station/jobs.sqlite");
    preDb.exec(`CREATE TABLE library(
      id TEXT PRIMARY KEY,root TEXT,folder TEXT,name TEXT,version TEXT,modified INTEGER,
      size INTEGER,width INTEGER,height INTEGER,thumb BLOB,graph TEXT,info TEXT,search TEXT,
      favorite INTEGER DEFAULT 0,collection TEXT DEFAULT '',visible INTEGER DEFAULT 1);
      CREATE INDEX library_order ON library(root,visible,modified DESC);`);
    // Populate one legacy row using the exact hash/version scheme of one.png.
    const { statSync } = await import("node:fs");
    const { createHash } = await import("node:crypto");
    const { versionOf } = await import("../src/gallery.ts");
    const st = statSync(root + "/one.png");
    const version = versionOf(st);
    const id1 = createHash("sha256")
      .update(JSON.stringify([root, "", "one.png", version]))
      .digest("hex");
    preDb
      .prepare(
        "INSERT INTO library(id,root,folder,name,version,modified,size,width,height,thumb,graph,info,search,favorite,collection,visible) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,'Legacy',1)",
      )
      .run(
        id1,
        root,
        "",
        "one.png",
        version,
        Math.floor(st.mtimeMs),
        st.size,
        64,
        64,
        Buffer.from("jpg"),
        null,
        "{}",
        "one.png",
      );
    preDb.close();

    let s = await startStation(cwd, root, port);
    child = s.child;
    const first = await s.settled();
    assert.equal(first.all, 2);
    const row1 = first.rows.find((r) => r.name === "one.png");
    const row2 = first.rows.find((r) => r.name === "two.png");
    assert.equal(row1.favorite, 1);
    assert.deepEqual(row1.collections, ["Legacy"]);
    assert.equal(row1.collection, "Legacy");

    // Restart Station to verify idempotent migration with zero duplicates.
    child.kill();
    await once(child, "exit");
    s = await startStation(cwd, root, port);
    child = s.child;
    const afterRestart = await s.settled();
    assert.deepEqual(
      afterRestart.rows.find((r) => r.id === id1).collections,
      ["Legacy"],
    );

    // Multi-collection update + restart persistence + AND filter.
    assert.equal(
      (
        await s.post("/" + row1.id + "/organize", {
          favorite: true,
          collections: ["Sample Hero", "Approved", "W01"],
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await s.post("/" + row2.id + "/organize", {
          favorite: false,
          collections: ["Sample Hero", "Draft"],
        })
      ).status,
      200,
    );
    const both = await (
      await s.req("?collection=Sample%20Hero&collection=Approved")
    ).json();
    assert.equal(both.total, 1);
    assert.equal(both.rows[0].id, row1.id);
    const hero = await (await s.req("?collection=Sample%20Hero")).json();
    assert.equal(hero.total, 2);

    // Legacy single-collection payload continues working.
    assert.equal(
      (
        await s.post("/" + row2.id + "/organize", {
          favorite: true,
          collection: "Solo",
        })
      ).status,
      200,
    );
    const solo = await (await s.req("?collection=Solo")).json();
    assert.equal(solo.total, 1);
    assert.equal(solo.rows[0].favorite, 1);
    assert.deepEqual(solo.rows[0].collections, ["Solo"]);

    // Validation & body-size & cross-origin checks.
    assert.equal(
      (
        await s.post("/" + row1.id + "/organize", {
          favorite: true,
          collections: Array.from({ length: 21 }, (_, i) => "C" + i),
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await s.post("/" + row1.id + "/organize", {
          favorite: true,
          collections: ["x".repeat(81)],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await s.post("/" + row1.id + "/organize", {
          favorite: true,
          collections: ["Bad\nName"],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await s.post("/" + row1.id + "/organize", {
          favorite: true,
          collections: ["A"],
          pad: "p".repeat(4200),
        })
      ).status,
      413,
    );
    assert.equal(
      (
        await s.post(
          "/" + row1.id + "/organize",
          { favorite: false, collections: [] },
          "https://example.org",
        )
      ).status,
      403,
    );
  },
);

test(
  "4A: bulk organize-batch atomicity, rollback on cap/invalid IDs, limits and origin guard",
  { timeout: 30000 },
  async (t) => {
    const cwd = makeTempDir("station-gallery-batch-");
    const root = cwd + "/output";
    mkdirSync(root, { recursive: true });
    writeFileSync(root + "/a.png", makePng("red", "a"));
    writeFileSync(root + "/b.png", makePng("green", "b"));
    let child;
    t.after(() => {
      child?.kill();
      rmSync(cwd, { recursive: true, force: true });
    });

    const port = await freePort();
    const s = await startStation(cwd, root, port);
    child = s.child;
    const init = await s.settled();
    const [a, b] = init.rows;

    // Seed a with 19 tags + favorite=1, b with ["Old", "Keep"].
    const nineteen = Array.from({ length: 19 }, (_, i) => `T${String(i).padStart(2, "0")}`);
    assert.equal(
      (
        await s.post("/" + a.id + "/organize", {
          favorite: true,
          collections: nineteen,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await s.post("/" + b.id + "/organize", {
          favorite: false,
          collections: ["Old", "Keep"],
        })
      ).status,
      200,
    );

    // Valid batch add + remove leaves favorites untouched.
    const ok = await s.post("/organize-batch", {
      ids: [a.id, b.id],
      add: ["NewOne"],
      remove: ["Old"],
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { updated: 2 });
    const afterOk = await s.settled();
    const aAfter = afterOk.rows.find((r) => r.id === a.id);
    const bAfter = afterOk.rows.find((r) => r.id === b.id);
    assert.equal(aAfter.favorite, 1);
    assert.equal(aAfter.collections.length, 20);
    assert.ok(aAfter.collections.includes("NewOne"));
    assert.equal(bAfter.favorite, 0);
    assert.deepEqual(bAfter.collections, ["Keep", "NewOne"]);

    // Exceeding 20-tag cap on a rolls back b too (zero partial writes).
    assert.equal(
      (
        await s.post("/organize-batch", {
          ids: [b.id, a.id],
          add: ["OverflowTag"],
        })
      ).status,
      400,
    );
    const afterFail = await s.settled();
    assert.deepEqual(
      afterFail.rows.find((r) => r.id === b.id).collections,
      ["Keep", "NewOne"],
    );

    // Invalid/unknown ID rolls back completely.
    assert.equal(
      (
        await s.post("/organize-batch", {
          ids: [b.id, "0".repeat(64)],
          add: ["Ghost"],
        })
      ).status,
      400,
    );
    assert.deepEqual(
      (await s.settled()).rows.find((r) => r.id === b.id).collections,
      ["Keep", "NewOne"],
    );

    // Body > 16 KiB -> 413, cross-origin -> 403.
    assert.equal(
      (
        await s.post("/organize-batch", {
          ids: [b.id],
          add: ["X"],
          pad: "p".repeat(17000),
        })
      ).status,
      413,
    );
    assert.equal(
      (
        await s.post(
          "/organize-batch",
          { ids: [b.id], add: ["X"] },
          "https://example.org",
        )
      ).status,
      403,
    );
  },
);

test(
  "4A: standalone galleryIndex without character tables, backfill, initial auto-tag, and removal persistence",
  { timeout: 30000 },
  async (t) => {
    // 1. Standalone galleryIndex() without outputs/jobs/attempts/runs tables.
    const mem = new DatabaseSync(":memory:");
    const standalone = galleryIndex(mem, "/tmp/nonexistent", async () => {
      throw Error("unused");
    });
    assert.deepEqual(standalone.list(new URLSearchParams()).rows, []);
    assert.equal(standalone.list(new URLSearchParams()).hidden, 0);
    mem.close();

    // 2. Full Station fixture with Character-run outputs.
    const cwd = makeTempDir("station-gallery-chartag-");
    const root = cwd + "/output";
    mkdirSync(root, { recursive: true });
    mkdirSync(cwd + "/.station", { recursive: true });
    writeFileSync(root + "/existing.png", makePng("purple", "existing"));

    let child;
    t.after(() => {
      child?.kill();
      rmSync(cwd, { recursive: true, force: true });
    });

    const port = await freePort();
    // Seed pre-4A library row + character run tables so backfill runs on startup.
    const db = new DatabaseSync(cwd + "/.station/jobs.sqlite");
    db.exec(`CREATE TABLE jobs(id TEXT PRIMARY KEY,snapshot TEXT,host TEXT,root TEXT,status TEXT,promptId TEXT,error TEXT,checkedAt TEXT);
      CREATE TABLE outputs(id TEXT PRIMARY KEY,job TEXT,node TEXT,filename TEXT,subfolder TEXT);
      CREATE TABLE runs(id TEXT PRIMARY KEY,host TEXT,root TEXT,config TEXT,created TEXT,active INTEGER,error TEXT);
      CREATE TABLE attempts(job TEXT PRIMARY KEY,run TEXT,n INTEGER,started INTEGER,finished INTEGER,events TEXT,problem TEXT);
      CREATE TABLE library(
        id TEXT PRIMARY KEY,root TEXT,folder TEXT,name TEXT,version TEXT,modified INTEGER,
        size INTEGER,width INTEGER,height INTEGER,thumb BLOB,graph TEXT,info TEXT,search TEXT,
        favorite INTEGER DEFAULT 0,collection TEXT DEFAULT '',visible INTEGER DEFAULT 1);`);
    const { statSync } = await import("node:fs");
    const { createHash } = await import("node:crypto");
    const { versionOf } = await import("../src/gallery.ts");
    const st = statSync(root + "/existing.png");
    const ver = versionOf(st);
    const existingId = createHash("sha256")
      .update(JSON.stringify([root, "", "existing.png", ver]))
      .digest("hex");
    db.prepare(
      "INSERT INTO library(id,root,folder,name,version,modified,size,width,height,thumb,graph,info,search,favorite,collection,visible) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,'Manual',1)",
    ).run(
      existingId,
      root,
      "",
      "existing.png",
      ver,
      Math.floor(st.mtimeMs),
      st.size,
      64,
      64,
      Buffer.from("jpg"),
      null,
      "{}",
      "existing.png",
    );
    db.prepare(
      "INSERT INTO runs VALUES('run-1','http://127.0.0.1:8188',?,?, '2026-12-27T00:00:00Z',0,NULL)",
    ).run(root, JSON.stringify({ profile: { name: "Sample Hero" } }));
    db.prepare(
      "INSERT INTO jobs VALUES('job-1','{}','http://127.0.0.1:8188',?,'Completed','p1',NULL,NULL)",
    ).run(root);
    db.prepare("INSERT INTO outputs VALUES('out-1','job-1','9','existing.png','')").run();
    db.prepare(
      "INSERT INTO attempts VALUES('job-1','run-1',0,0,1,'[]',NULL)",
    ).run();
    // Register second job/output BEFORE fresh.png appears on disk.
    db.prepare(
      "INSERT INTO jobs VALUES('job-2','{}','http://127.0.0.1:8188',?,'Completed','p2',NULL,NULL)",
    ).run(root);
    db.prepare("INSERT INTO outputs VALUES('out-2','job-2','9','fresh.png','')").run();
    db.prepare(
      "INSERT INTO attempts VALUES('job-2','run-1',1,0,1,'[]',NULL)",
    ).run();
    db.close();

    const s = await startStation(cwd, root, port);
    child = s.child;
    const first = await s.settled();
    const backfilled = first.rows.find((r) => r.id === existingId);
    assert.equal(backfilled.favorite, 1);
    assert.deepEqual(backfilled.collections, ["Manual", "Sample Hero"]);

    // New Character-run image gets auto-tagged on first insert.
    writeFileSync(root + "/fresh.png", makePng("orange", "fresh"));
    await s.post("/refresh", {});
    const withFresh = await s.settled();
    const fresh = withFresh.rows.find((r) => r.name === "fresh.png");
    assert.deepEqual(fresh.collections, ["Sample Hero"]);

    // Manually removing the auto-tag persists across subsequent rescans.
    assert.equal(
      (
        await s.post("/" + fresh.id + "/organize", {
          favorite: false,
          collections: [],
        })
      ).status,
      200,
    );
    await s.post("/refresh", {});
    const afterRemove = await s.settled();
    assert.deepEqual(
      afterRemove.rows.find((r) => r.id === fresh.id).collections,
      [],
    );
  },
);

test(
  "4B: move matching preserves org, replaced/duplicate/ambiguous files do not inherit",
  { timeout: 30000 },
  async (t) => {
    const cwd = makeTempDir("station-gallery-4b-");
    const root = cwd + "/output";
    mkdirSync(root, { recursive: true });
    const bytesA = makePng("red", "move-a");
    const bytesB = makePng("blue", "replace-b");
    const bytesC = makePng("green", "dup-c");
    const bytesD = makePng("yellow", "ambig-d");
    const bytesB2 = makePng("black", "replace-b2");

    writeFileSync(root + "/a.png", bytesA);
    writeFileSync(root + "/b.png", bytesB);
    writeFileSync(root + "/c.png", bytesC);
    writeFileSync(root + "/d.png", bytesD);

    let child;
    t.after(() => {
      child?.kill();
      rmSync(cwd, { recursive: true, force: true });
    });

    const port = await freePort();
    const s = await startStation(cwd, root, port);
    child = s.child;
    const init = await s.settled();
    const byName = (name) => init.rows.find((r) => r.name === name);
    for (const name of ["a.png", "b.png", "c.png", "d.png"]) {
      const row = byName(name);
      assert.equal(
        (
          await s.post("/" + row.id + "/organize", {
            favorite: true,
            collections: ["Keep-" + name],
          })
        ).status,
        200,
      );
    }
    const oldAId = byName("a.png").id;

    // 1. Cross-FS-style move: new file (new inode) with identical bytes, unlink old.
    unlinkSync(root + "/a.png");
    writeFileSync(root + "/a-moved.png", bytesA);
    // 2. Replaced file at same path with different bytes.
    writeFileSync(root + "/b.png", bytesB2);
    // 3. Duplicate copy while original remains visible.
    writeFileSync(root + "/c-copy.png", bytesC);
    // 4. Ambiguous move: unlink d.png and write two identical copies in the same scan.
    unlinkSync(root + "/d.png");
    writeFileSync(root + "/d-1.png", bytesD);
    writeFileSync(root + "/d-2.png", bytesD);

    await s.post("/refresh", {});
    const after = await s.settled();
    const findAfter = (name) => after.rows.find((r) => r.name === name);

    // Move matched unambiguously and cleaned up predecessor row.
    assert.equal(findAfter("a-moved.png").favorite, 1);
    assert.deepEqual(findAfter("a-moved.png").collections, ["Keep-a.png"]);
    assert.equal((await s.req("/" + oldAId + "/thumb")).status, 404);

    // Replaced file did NOT inherit.
    assert.equal(findAfter("b.png").favorite, 0);
    assert.deepEqual(findAfter("b.png").collections, []);

    // Duplicate copy did NOT steal metadata from visible c.png.
    assert.equal(findAfter("c.png").favorite, 1);
    assert.deepEqual(findAfter("c.png").collections, ["Keep-c.png"]);
    assert.equal(findAfter("c-copy.png").favorite, 0);
    assert.deepEqual(findAfter("c-copy.png").collections, []);

    // Ambiguous move did NOT assign old metadata to either copy.
    assert.equal(findAfter("d-1.png").favorite, 0);
    assert.deepEqual(findAfter("d-1.png").collections, []);
    assert.equal(findAfter("d-2.png").favorite, 0);
    assert.deepEqual(findAfter("d-2.png").collections, []);
  },
);

test(
  "4B: retention expiry, explicit prune endpoint, and invalid retention config",
  { timeout: 30000 },
  async (t) => {
    const cwd = makeTempDir("station-gallery-prune-");
    const root = cwd + "/output";
    mkdirSync(root, { recursive: true });
    writeFileSync(root + "/keep.png", makePng("cyan", "keep"));
    writeFileSync(root + "/gone.png", makePng("magenta", "gone"));

    const children = [];
    t.after(() => {
      for (const c of children) c.kill();
      rmSync(cwd, { recursive: true, force: true });
    });

    // Invalid retention config exits non-zero.
    const badPort = await freePort();
    await assert.rejects(
      startStation(cwd, root, badPort, { STATION_GALLERY_RETENTION_DAYS: "-1" }),
      /Invalid galleryHiddenRetentionDays/,
    );

    // Default retention keeps hidden rows until explicit prune.
    const port = await freePort();
    let s = await startStation(cwd, root, port);
    children.push(s.child);
    await s.settled();
    unlinkSync(root + "/gone.png");
    await s.post("/refresh", {});
    const withHidden = await s.settled();
    assert.equal(withHidden.all, 1);
    assert.equal(withHidden.hidden, 1);

    // Cross-origin prune rejected.
    assert.equal(
      (await s.post("/prune", {}, "https://example.org")).status,
      403,
    );
    const pruned = await s.post("/prune", {});
    assert.equal(pruned.status, 200);
    assert.deepEqual(await pruned.json(), { pruned: 1 });
    assert.equal((await s.settled()).hidden, 0);
    assert.ok(existsSync(root + "/keep.png"));

    // Retention=0 auto-prunes disappeared rows on scan.
    s.child.kill();
    await once(s.child, "exit");
    writeFileSync(root + "/temp.png", makePng("white", "temp"));
    s = await startStation(cwd, root, port, {
      STATION_GALLERY_RETENTION_DAYS: "0",
    });
    children.push(s.child);
    await s.settled();
    unlinkSync(root + "/temp.png");
    await s.post("/refresh", {});
    const autoPruned = await s.settled();
    assert.equal(autoPruned.all, 1);
    assert.equal(autoPruned.hidden, 0);
  },
);

test(
  "4C: lossless 64-bit seed survives gallery index, details, /api/jobs, /prompt wire body, and idempotency",
  { timeout: 30000 },
  async (t) => {
    const cwd = makeTempDir("station-gallery-4c-");
    const root = cwd + "/output";
    mkdirSync(root, { recursive: true });
    const seedStr = "18446744073709551615";
    const embeddedPrompt = `{"sampler":{"class_type":"KSampler","inputs":{"seed":${seedStr},"steps":20,"cfg":4.0,"sampler_name":"euler","scheduler":"simple","denoise":1.0}}}`;
    const png = execFileSync(
      "/usr/bin/python3",
      [
        "-I",
        "-c",
        `from PIL import Image, PngImagePlugin
import sys
info = PngImagePlugin.PngInfo()
info.add_text("prompt", sys.stdin.read())
Image.new("RGB", (64, 64), "teal").save(sys.stdout.buffer, format="PNG", pnginfo=info)`,
      ],
      { input: embeddedPrompt },
    );
    writeFileSync(root + "/u64.png", png);

    const captured = [];
    const mock = createServer(async (req, res) => {
      if (req.url === "/prompt" && req.method === "POST") {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        captured.push(Buffer.concat(chunks).toString());
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(
          JSON.stringify({ prompt_id: "p-" + captured.length }),
        );
      }
      if (req.url === "/queue") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(
          JSON.stringify({ queue_running: [], queue_pending: [] }),
        );
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    mock.listen(0, "127.0.0.1");
    await once(mock, "listening");
    const comfyPort = mock.address().port;

    let child;
    t.after(() => {
      child?.kill();
      mock.close();
      rmSync(cwd, { recursive: true, force: true });
    });

    const port = await freePort();
    const s = await startStation(cwd, root, port, {
      COMFY_PORT: String(comfyPort),
    });
    child = s.child;
    const init = await s.settled();
    const row = init.rows[0];
    const details = await (await s.req("/" + row.id + "/details")).json();
    assert.equal(details.info.seed, seedStr);
    assert.equal(details.graph.sampler.inputs.seed, seedStr);
    assert.ok(details.graphRaw.includes(`"seed":${seedStr}`));
    assert.ok(!details.graphRaw.includes("18446744073709552000"));

    // 1. Submit via Studio-style string seed.
    const job1 = {
      id: crypto.randomUUID(),
      name: "U64 string seed",
      graph: {
        sampler: {
          class_type: "KSampler",
          inputs: { seed: seedStr },
        },
      },
    };
    const postJob = (body) =>
      fetch(s.origin + "/api/jobs", {
        method: "POST",
        headers: { origin: s.origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    assert.equal((await postJob(job1)).status, 200);
    assert.ok(captured[0].includes(`"seed":${seedStr}`));
    assert.ok(!captured[0].includes(`"seed":"${seedStr}"`));

    // Idempotent retry returns 200 without dispatching again.
    assert.equal((await postJob(job1)).status, 200);
    assert.equal(captured.length, 1);

    // 2. Submit via raw graphRaw JSON containing unquoted 64-bit integer.
    const job2 = {
      id: crypto.randomUUID(),
      name: "U64 raw graph",
      graph: { sampler: { class_type: "KSampler", inputs: { seed: 0 } } },
      graphRaw: `{"sampler":{"class_type":"KSampler","inputs":{"seed":${seedStr}}}}`,
    };
    assert.equal((await postJob(job2)).status, 200);
    assert.equal(captured.length, 2);
    assert.ok(captured[1].includes(`"seed":${seedStr}`));

    // Verify GET /api/jobs preserves exact seed in both graph and graphRaw.
    const listed = await (await fetch(s.origin + "/api/jobs")).json();
    for (const id of [job1.id, job2.id]) {
      const saved = listed.find((j) => j.id === id);
      assert.equal(saved.graph.sampler.inputs.seed, seedStr);
      assert.ok(saved.graphRaw.includes(`"seed":${seedStr}`));
    }
  },
);

test(
  "4C: /api/recipe unclamps uint64 seed.max and accepts uint64 seeds in buildGraph",
  { timeout: 30000 },
  async (t) => {
    const cwd = makeTempDir("station-recipe-u64-");
    const root = cwd + "/output";
    const modelsDir = cwd + "/models";
    mkdirSync(root, { recursive: true });
    mkdirSync(modelsDir, { recursive: true });
    const sdxlHeader = Buffer.from(
      JSON.stringify({
        "input_blocks.0.0.weight": { shape: [320, 4, 3, 3] },
        "label_emb.0.0.weight": { shape: [1280, 2816] },
        "input_blocks.4.1.transformer_blocks.0.attn2.to_k.weight": {
          shape: [640, 2048],
        },
      }),
    );
    const lenBuf = Buffer.alloc(8);
    lenBuf.writeBigUInt64LE(BigInt(sdxlHeader.length));
    writeFileSync(
      modelsDir + "/model.safetensors",
      Buffer.concat([lenBuf, sdxlHeader]),
    );
    writeFileSync(
      cwd + "/baseline-api.json",
      JSON.stringify({
        1: {
          class_type: "CheckpointLoaderSimple",
          inputs: { ckpt_name: "model.safetensors" },
        },
        2: { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["1", 1] } },
        3: { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["1", 1] } },
        4: {
          class_type: "EmptyLatentImage",
          inputs: { width: 832, height: 1216, batch_size: 1 },
        },
        5: {
          class_type: "KSampler",
          inputs: {
            model: ["1", 0],
            positive: ["2", 0],
            negative: ["3", 0],
            latent_image: ["4", 0],
            seed: 1,
            steps: 20,
            cfg: 4,
            sampler_name: "euler",
            scheduler: "normal",
            denoise: 1,
          },
        },
        6: { class_type: "VAEDecode", inputs: { samples: ["5", 0], vae: ["1", 2] } },
        7: {
          class_type: "SaveImage",
          inputs: { images: ["6", 0], filename_prefix: "ComfyStation/Generation" },
        },
      }),
    );

    const objectInfo = {
      KSampler: {
        input: {
          required: {
            seed: ["INT", { min: 0, max: 18446744073709551615 }],
            steps: ["INT", { min: 1, max: 100 }],
            cfg: ["FLOAT", { min: 0, max: 30 }],
            sampler_name: [["euler"]],
            scheduler: [["normal"]],
          },
        },
      },
      EmptyLatentImage: {
        input: {
          required: {
            width: ["INT", { min: 64, max: 2048 }],
            height: ["INT", { min: 64, max: 2048 }],
            batch_size: ["INT", { min: 1, max: 4 }],
          },
        },
      },
      CLIPTextEncode: { input: { required: { text: ["STRING", {}] } } },
      CheckpointLoaderSimple: {
        input: { required: { ckpt_name: [["model.safetensors"]] } },
      },
      VAEDecode: { input: { required: {} } },
      SaveImage: { input: { required: {} } },
    };

    const mock = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url === "/experiment/models")
        return res.end(
          JSON.stringify([{ name: "checkpoints", folders: [modelsDir] }]),
        );
      if (req.url?.startsWith("/object_info/")) {
        const cls = req.url.slice("/object_info/".length);
        return res.end(
          JSON.stringify(objectInfo[cls] ? { [cls]: objectInfo[cls] } : {}),
        );
      }
      if (req.url === "/queue")
        return res.end(
          JSON.stringify({ queue_running: [], queue_pending: [] }),
        );
      res.end("{}");
    });
    mock.listen(0, "127.0.0.1");
    await once(mock, "listening");
    const comfyPort = mock.address().port;

    let child;
    t.after(() => {
      child?.kill();
      mock.close();
      rmSync(cwd, { recursive: true, force: true });
    });

    const port = await freePort();
    const s = await startStation(cwd, root, port, {
      COMFY_PORT: String(comfyPort),
    });
    child = s.child;

    const r = await (await fetch(s.origin + "/api/recipe")).json();
    assert.equal(r.schema.seed[1].max, "18446744073709551615");
    assert.equal(
      r.templates.checkpoint.schema.seed[1].max,
      "18446744073709551615",
    );
    const { buildGraph, defaultsFor } = await import("../dist/recipe.mjs");
    const built = buildGraph(r, {
      ...defaultsFor(r.graph),
      seed: "18446744073709551615",
    });
    assert.equal(built["5"].inputs.seed, "18446744073709551615");
  },
);
