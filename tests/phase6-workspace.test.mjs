import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { makeTempDir } from "./helpers/station-fixture.mjs";

const EXPECTED_TABLES = [
  "workspace_state",
  "studio_presets",
  "prompt_pairs",
  "model_pins",
  "model_defaults",
  "saved_workflows",
  "plans",
  "comparison_sets",
];

function sampleGraph(seedLiteral = "12345678901234567890") {
  return `{"3":{"class_type":"KSampler","inputs":{"seed":${seedLiteral},"steps":20,"cfg":5.5,"sampler_name":"euler","scheduler":"simple","denoise":1,"model":["4",0],"positive":["6",0],"negative":["7",0],"latent_image":["5",0]}},"4":{"class_type":"CheckpointLoaderSimple","inputs":{"ckpt_name":"demo.safetensors"}},"5":{"class_type":"EmptyLatentImage","inputs":{"width":832,"height":1216,"batch_size":1}},"6":{"class_type":"CLIPTextEncode","inputs":{"text":"a traveler","clip":["4",1]}},"7":{"class_type":"CLIPTextEncode","inputs":{"text":"blur","clip":["4",1]}},"8":{"class_type":"VAEDecode","inputs":{"samples":["3",0],"vae":["4",2]}},"9":{"class_type":"SaveImage","inputs":{"filename_prefix":"ComfyStation/Generation","images":["8",0]}}}`;
}

async function freePort() {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  return port;
}

async function startMockComfy() {
  let promptCalls = 0;
  const server = createServer((req, res) => {
    const url = req.url || "/";
    if (url.startsWith("/prompt")) {
      promptCalls++;
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify("Unexpected /prompt call"));
      return;
    }
    res.setHeader("Content-Type", "application/json");
    if (url === "/system_stats")
      return res.end(
        JSON.stringify({ system: { comfyui_version: "test" }, devices: [] }),
      );
    if (url === "/queue")
      return res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
    if (url.startsWith("/history")) return res.end(JSON.stringify({}));
    res.writeHead(404);
    res.end(JSON.stringify("Not found"));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    server,
    port: server.address().port,
    getPromptCalls: () => promptCalls,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections?.();
        server.close(r);
      }),
  };
}

function makeTempEnv(preSeedDb) {
  const dir = makeTempDir("station-phase6-");
  const output = join(dir, "output");
  mkdirSync(join(dir, ".station"), { recursive: true });
  mkdirSync(output, { recursive: true });
  for (const name of ["src", "dist", "package.json"]) {
    symlinkSync(resolve(name), join(dir, name));
  }
  if (preSeedDb) {
    const db = new DatabaseSync(join(dir, ".station", "jobs.sqlite"));
    preSeedDb(db, output);
    db.close();
  }
  return { dir, output };
}

async function startStation(env, stationPort, comfyPort) {
  writeFileSync(
    join(env.dir, "station.json"),
    JSON.stringify({
      version: 1,
      output: env.output,
      port: stationPort,
      comfyPort,
    }),
  );
  let stderr = "";
  const child = spawn(process.execPath, ["src/server.ts"], {
    cwd: env.dir,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.on("data", (d) => (stderr += d.toString()));
  const base = `http://127.0.0.1:${stationPort}`;
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) break;
    try {
      const r = await fetch(base + "/api/activity");
      if (r.ok) return { child, base };
    } catch {}
    await wait(100);
  }
  child.kill("SIGTERM");
  throw Error("Station did not start. stderr:\n" + stderr);
}

async function stopStation(child) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((resolve) => child.once("exit", resolve));
}

function apiFetch(base, path, method = "GET", body, extraHeaders = {}) {
  const headers = {
    ...(method !== "GET" && method !== "HEAD"
      ? { Origin: base, "Content-Type": "application/json" }
      : {}),
    ...extraHeaders,
  };
  return fetch(base + path, {
    method,
    headers,
    ...(body !== undefined
      ? { body: typeof body === "string" ? body : JSON.stringify(body) }
      : {}),
  });
}

test("6A/6B: additive schema preserves existing rows and full CRUD survives restart with uint64 seeds", async (t) => {
  const comfy = await startMockComfy();
  const env = makeTempEnv((db, output) => {
    db.exec(`
      CREATE TABLE jobs(id TEXT PRIMARY KEY,snapshot TEXT,host TEXT,root TEXT,status TEXT,promptId TEXT,error TEXT,checkedAt TEXT);
      CREATE TABLE outputs(id TEXT PRIMARY KEY,job TEXT,node TEXT,filename TEXT,subfolder TEXT);
      CREATE TABLE library(id TEXT PRIMARY KEY,root TEXT,folder TEXT,name TEXT,version TEXT,modified INTEGER,size INTEGER,width INTEGER,height INTEGER,thumb BLOB,graph TEXT,info TEXT,search TEXT,favorite INTEGER DEFAULT 0,collection TEXT DEFAULT '',visible INTEGER DEFAULT 1);
    `);
    db.prepare(
      "INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      "existing-job-1",
      JSON.stringify({ name: "Legacy Job", graph: null }),
      `http://127.0.0.1:${comfy.port}`,
      output,
      "Completed",
      "legacy-prompt-1",
      null,
      new Date().toISOString(),
    );
    db.prepare(
      "INSERT INTO library(id,root,folder,name,version,modified,size,width,height,thumb,graph,info,search,favorite,collection,visible) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).run(
      "a".repeat(64),
      output,
      "",
      "legacy.png",
      "1:1:1:1:1",
      1,
      10,
      1,
      1,
      Buffer.from("x"),
      null,
      "{}",
      "legacy.png",
      1,
      "KeepMe",
      1,
    );
  });
  const stationPort = await freePort();
  let running = null;
  t.after(async () => {
    if (running) await stopStation(running.child);
    await comfy.close();
    rmSync(env.dir, { recursive: true, force: true });
  });
  running = await startStation(env, stationPort, comfy.port);

  // Verify existing rows stayed intact and schema initialized cleanly.
  const initRes = await (await apiFetch(running.base, "/api/workspace")).json();
  assert.equal(initRes.schema, "comfy-station-v2");
  assert.equal(initRes.presets.length, 0);
  const existingJobs = await (await apiFetch(running.base, "/api/jobs")).json();
  assert.equal(existingJobs.length, 1);
  assert.equal(existingJobs[0].id, "existing-job-1");

  // Save settings & checks
  const settingsRes = await apiFetch(
    running.base,
    "/api/workspace/settings",
    "PUT",
    {
      desktop: "Studio Rig",
      port: "8188",
      notes: "Batch 1 baseline",
    },
  );
  assert.equal(settingsRes.status, 200);
  assert.equal((await settingsRes.json()).desktop, "Studio Rig");

  const checksRes = await apiFetch(
    running.base,
    "/api/workspace/checks",
    "PUT",
    { inventory: true, gpu: true },
  );
  assert.equal(checksRes.status, 200);

  // Create preset with lossless 64-bit seed
  const presetRes = await apiFetch(
    running.base,
    "/api/workspace/presets",
    "POST",
    {
      name: "Sample Baseline",
      values: {
        ckpt_name: "demo.safetensors",
        seed: "12345678901234567890",
        steps: 24,
        random: false,
      },
    },
  );
  assert.equal(presetRes.status, 201);
  const preset = await presetRes.json();
  assert.equal(preset.values.seed, "12345678901234567890");

  // Create prompt pair
  const promptRes = await apiFetch(
    running.base,
    "/api/workspace/prompts",
    "POST",
    {
      name: "Sunset",
      positive: "warm golden light",
      negative: "lowres",
    },
  );
  assert.equal(promptRes.status, 201);
  const prompt = await promptRes.json();

  // Save pins & model defaults
  const pinsRes = await apiFetch(running.base, "/api/workspace/pins", "PUT", {
    pins: ["demo.safetensors", "demo.safetensors", "second.safetensors"],
  });
  assert.equal(pinsRes.status, 200);
  assert.deepEqual((await pinsRes.json()).pins, [
    "demo.safetensors",
    "second.safetensors",
  ]);

  const modelId = "b".repeat(64);
  const defRes = await apiFetch(
    running.base,
    `/api/workspace/model-defaults/${modelId}`,
    "PUT",
    { width: 832, height: 1216, steps: 28, positive: "should-be-dropped" },
  );
  assert.equal(defRes.status, 200);
  const defBody = await defRes.json();
  assert.equal(defBody.values.width, 832);
  assert.equal("positive" in defBody.values, false);

  // Create workflow with lossless uint64 seed
  const wfRaw = sampleGraph("12345678901234567890");
  const wfRes = await apiFetch(
    running.base,
    "/api/workspace/workflows",
    "POST",
    {
      name: "Lossless WF",
      notes: "uint64 test",
      graphRaw: wfRaw,
    },
  );
  assert.equal(wfRes.status, 201);
  const wf = await wfRes.json();
  assert.equal(wf.graph["3"].inputs.seed, "12345678901234567890");
  assert.ok(wf.graphRaw.includes('"seed":12345678901234567890'));

  // Create plan (never hits /prompt or jobs table)
  const planRes = await apiFetch(running.base, "/api/workspace/plans", "POST", {
    name: "Planned Shot",
    notes: "do not run",
    graphRaw: wfRaw,
    modelVersions: { "checkpoints/demo.safetensors": modelId },
  });
  assert.equal(planRes.status, 201);
  const plan = await planRes.json();
  assert.equal(plan.status, "Planned");
  assert.equal(plan.graph["3"].inputs.seed, "12345678901234567890");

  // Create saved A/B comparison set (6B) with uint64 seeds (never hits /prompt)
  const compRes = await apiFetch(
    running.base,
    "/api/workspace/comparisons",
    "POST",
    {
      name: "Seed Pair",
      groupCode: "abcdef012345",
      family: "checkpoint",
      axis: "seed",
      base: {
        name: "Seed Pair",
        ckpt_name: "demo.safetensors",
        seed: "12345678901234567890",
        steps: 20,
      },
      alternativeValue: "12345678901234567891",
      runA: { name: "A · Seed Pair", graphRaw: sampleGraph("12345678901234567890") },
      runB: { name: "B · Seed Pair", graphRaw: sampleGraph("12345678901234567891") },
    },
  );
  assert.equal(compRes.status, 201);
  const comp = await compRes.json();
  assert.equal(comp.base.seed, "12345678901234567890");
  assert.equal(comp.alternativeValue, "12345678901234567891");
  assert.equal(comp.runA.graph["3"].inputs.seed, "12345678901234567890");
  assert.equal(comp.runB.graph["3"].inputs.seed, "12345678901234567891");
  assert.equal(comfy.getPromptCalls(), 0);

  // Restart Station and verify everything persisted identically.
  await stopStation(running.child);
  running = await startStation(env, stationPort, comfy.port);

  const after = await (await apiFetch(running.base, "/api/workspace")).json();
  assert.equal(after.settings.desktop, "Studio Rig");
  assert.equal(after.checks.inventory, true);
  assert.equal(after.presets[0].values.seed, "12345678901234567890");
  assert.equal(after.prompts[0].name, "Sunset");
  assert.deepEqual(after.pins, ["demo.safetensors", "second.safetensors"]);
  assert.equal(after.modelDefaults[modelId].steps, 28);
  assert.equal(after.workflows[0].graph["3"].inputs.seed, "12345678901234567890");
  assert.equal(after.plans[0].graph["3"].inputs.seed, "12345678901234567890");
  assert.equal(after.comparisons[0].runB.graph["3"].inputs.seed, "12345678901234567891");

  // Desktop jobs table remained strictly isolated from plans & comparisons.
  const jobsAfter = await (await apiFetch(running.base, "/api/jobs")).json();
  assert.equal(jobsAfter.length, 1);

  // Backup snapshot captures all 8 new tables and passes integrity_check.
  execFileSync(process.execPath, ["src/backup.ts"], { cwd: env.dir });
  const backups = readdirSync(join(env.dir, ".station", "backups")).filter((f) =>
    f.endsWith(".sqlite"),
  );
  assert.ok(backups.length >= 1);
  const bdb = new DatabaseSync(
    join(env.dir, ".station", "backups", backups.at(-1)),
  );
  assert.equal(bdb.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  const tables = new Set(
    bdb
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r) => r.name),
  );
  for (const name of EXPECTED_TABLES) assert.ok(tables.has(name), name);
  assert.equal(
    bdb.prepare("SELECT count(*) AS c FROM comparison_sets").get().c,
    1,
  );
  assert.equal(
    bdb.prepare("SELECT favorite FROM library WHERE id=?").get("a".repeat(64))
      .favorite,
    1,
  );
  bdb.close();

  // Delete routes remove records cleanly and return 404 when absent.
  assert.equal(
    (await apiFetch(running.base, `/api/workspace/presets/${preset.id}`, "DELETE")).status,
    200,
  );
  assert.equal(
    (await apiFetch(running.base, `/api/workspace/presets/${preset.id}`, "DELETE")).status,
    404,
  );
  assert.equal(
    (await apiFetch(running.base, `/api/workspace/prompts/${prompt.id}`, "DELETE")).status,
    200,
  );
  assert.equal(
    (await apiFetch(running.base, `/api/workspace/model-defaults/${modelId}`, "DELETE")).status,
    200,
  );
  assert.equal(
    (await apiFetch(running.base, `/api/workspace/workflows/${wf.id}`, "DELETE")).status,
    200,
  );
  assert.equal(
    (await apiFetch(running.base, `/api/workspace/plans/${plan.id}`, "DELETE")).status,
    200,
  );
  assert.equal(
    (await apiFetch(running.base, `/api/workspace/comparisons/${comp.id}`, "DELETE")).status,
    200,
  );
  assert.equal(comfy.getPromptCalls(), 0);
});

test("6A: security guards (Origin on POST/PUT/DELETE, Content-Type, 413, 409, secrets, invalid fields)", async (t) => {
  const comfy = await startMockComfy();
  const env = makeTempEnv();
  const stationPort = await freePort();
  const running = await startStation(env, stationPort, comfy.port);
  t.after(async () => {
    await stopStation(running.child);
    await comfy.close();
    rmSync(env.dir, { recursive: true, force: true });
  });

  // Cross-origin & missing Origin rejected across POST, PUT, DELETE
  const badOrigin = { Origin: "http://evil.example" };
  assert.equal(
    (await apiFetch(running.base, "/api/workspace/settings", "PUT", { port: "8188" }, badOrigin)).status,
    403,
  );
  assert.equal(
    (await fetch(running.base + "/api/workspace/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    })).status,
    403,
  );
  assert.equal(
    (await apiFetch(running.base, "/api/workspace/presets", "POST", { name: "X", values: {} }, badOrigin)).status,
    403,
  );
  assert.equal(
    (await apiFetch(running.base, "/api/workspace/presets/abc", "DELETE", undefined, badOrigin)).status,
    403,
  );
  assert.equal(
    (await fetch(running.base + "/api/workspace/presets/abc", {
      method: "DELETE",
    })).status,
    403,
  );

  // Content-Type enforcement
  assert.equal(
    (await fetch(running.base + "/api/workspace/settings", {
      method: "PUT",
      headers: { Origin: running.base, "Content-Type": "text/plain" },
      body: "{}",
    })).status,
    415,
  );

  // Size cap enforcement (settings cap is 16 KiB)
  assert.equal(
    (await apiFetch(running.base, "/api/workspace/settings", "PUT", {
      notes: "a".repeat(20000),
    })).status,
    413,
  );

  // Secret rejection
  assert.equal(
    (await apiFetch(running.base, "/api/workspace/prompts", "POST", {
      name: "Bad",
      positive: "Bearer supersecret.token",
      negative: "",
    })).status,
    400,
  );
  assert.equal(
    (await apiFetch(running.base, "/api/workspace/settings", "PUT", {
      port: "99999",
    })).status,
    400,
  );
  assert.equal(
    (await apiFetch(running.base, "/api/workspace/model-defaults/not-hex", "PUT", {
      steps: 20,
    })).status,
    400,
  );

  // Duplicate preset & prompt names rejected case-insensitively with 409
  assert.equal(
    (await apiFetch(running.base, "/api/workspace/presets", "POST", {
      name: "MyPreset",
      values: { steps: 10 },
    })).status,
    201,
  );
  assert.equal(
    (await apiFetch(running.base, "/api/workspace/presets", "POST", {
      name: "mypreset",
      values: { steps: 12 },
    })).status,
    409,
  );
  assert.equal(
    (await apiFetch(running.base, "/api/workspace/prompts", "POST", {
      name: "Mood",
      positive: "calm",
      negative: "",
    })).status,
    201,
  );
  assert.equal(
    (await apiFetch(running.base, "/api/workspace/prompts", "POST", {
      name: "mood",
      positive: "stormy",
      negative: "",
    })).status,
    409,
  );

  // Invalid comparison family / axis rejected
  assert.equal(
    (await apiFetch(running.base, "/api/workspace/comparisons", "POST", {
      name: "Bad Comp",
      groupCode: "abcdef012345",
      family: "unknown",
      axis: "seed",
      base: {},
      alternativeValue: "2",
      runA: { name: "A", graphRaw: sampleGraph("1") },
      runB: { name: "B", graphRaw: sampleGraph("2") },
    })).status,
    400,
  );
});

test("6A: /api/workspace/import merges v1 & v2 idempotently and rolls back on error", async (t) => {
  const comfy = await startMockComfy();
  const env = makeTempEnv();
  const stationPort = await freePort();
  const running = await startStation(env, stationPort, comfy.port);
  t.after(async () => {
    await stopStation(running.child);
    await comfy.close();
    rmSync(env.dir, { recursive: true, force: true });
  });

  // Legacy v1 import: imports settings, checks, workflows, and Planned jobs ONLY.
  const v1 = {
    schema: "comfy-station-v1",
    data: {
      settings: { desktop: "Old Host", port: "8188" },
      checks: { inventory: true, gpu: false },
      workflows: [
        { id: "wf-1", name: "WF1", notes: "legacy", graphRaw: sampleGraph("12345678901234567890") },
      ],
      jobs: [
        { id: "plan-1", name: "Saved Plan", status: "Planned", graphRaw: sampleGraph("12345678901234567890") },
        { id: "hist-1", name: "Old Completed", status: "Completed", graphRaw: sampleGraph("42") },
      ],
    },
  };
  const r1 = await apiFetch(running.base, "/api/workspace/import", "POST", v1);
  assert.equal(r1.status, 200);
  const b1 = await r1.json();
  assert.equal(b1.imported.settings, 1);
  assert.equal(b1.imported.workflows, 1);
  assert.equal(b1.imported.plans, 1);
  assert.equal(b1.skipped.plans, 1);
  assert.equal(b1.workspace.plans[0].graph["3"].inputs.seed, "12345678901234567890");

  // Second v2 import with colliding settings & preset name skips existing without overwriting.
  const v2 = {
    schema: "comfy-station-v2",
    data: {
      settings: { desktop: "Should Not Overwrite", port: "8188" },
      checks: { inventory: true, baseline: true },
      presets: [
        { id: randomUUID(), name: "Imported Preset", values: { seed: "18446744073709551615" } },
      ],
      prompts: [
        { id: randomUUID(), name: "Imported Prompt", positive: "trees", negative: "" },
      ],
      pins: ["alpha.safetensors"],
      modelDefaults: { ["c".repeat(64)]: { steps: 30, width: 1024 } },
      workflows: v1.data.workflows,
      plans: [{ id: "plan-1", name: "Overwrite Attempt", status: "Planned" }],
      comparisons: [
        {
          id: "comp-1",
          name: "Imported Pair",
          groupCode: "112233445566",
          family: "separate",
          axis: "positive",
          base: { name: "Imported Pair", seed: "42", positive: "day" },
          alternativeValue: "night",
          runA: { name: "A", graphRaw: sampleGraph("42") },
          runB: { name: "B", graphRaw: sampleGraph("42") },
        },
      ],
    },
  };
  const r2 = await apiFetch(running.base, "/api/workspace/import", "POST", v2);
  assert.equal(r2.status, 200);
  const b2 = await r2.json();
  assert.equal(b2.workspace.settings.desktop, "Old Host");
  assert.equal(b2.skipped.settings, 1);
  assert.equal(b2.imported.checks, 1);
  assert.equal(b2.imported.presets, 1);
  assert.equal(b2.imported.prompts, 1);
  assert.equal(b2.imported.pins, 1);
  assert.equal(b2.imported.modelDefaults, 1);
  assert.equal(b2.skipped.workflows, 1);
  assert.equal(b2.skipped.plans, 1);
  assert.equal(b2.imported.comparisons, 1);

  // Repeat identical v2 import skips everything.
  const r3 = await apiFetch(running.base, "/api/workspace/import", "POST", v2);
  assert.equal(r3.status, 200);
  const b3 = await r3.json();
  assert.equal(
    Object.values(b3.imported).reduce((a, b) => a + b, 0),
    0,
  );

  // Secret in import rolls back completely (zero partial inserts).
  const badImport = {
    schema: "comfy-station-v2",
    data: {
      pins: ["should-not-insert.safetensors"],
      prompts: [
        { id: randomUUID(), name: "GoodOne", positive: "ok", negative: "" },
        { id: randomUUID(), name: "BadOne", positive: "https://user:pass@example.com/a", negative: "" },
      ],
    },
  };
  assert.equal(
    (await apiFetch(running.base, "/api/workspace/import", "POST", badImport)).status,
    400,
  );
  const afterBad = await (await apiFetch(running.base, "/api/workspace")).json();
  assert.deepEqual(afterBad.pins, ["alpha.safetensors"]);
  assert.equal(afterBad.prompts.length, 1);
  assert.equal(comfy.getPromptCalls(), 0);
});
