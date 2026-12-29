import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseRemoteAccessConfig } from "../src/auth.ts";
import { loaders, modelCatalog } from "../src/models.ts";
import { galleryIndex } from "../src/gallery.ts";
import { TINY_PNG, waitFor } from "./helpers/station-fixture.mjs";
import { defaultSeed } from "../src/characters.mjs";

function listenRandom(server) {
  return new Promise((resolvePort) => {
    server.listen(0, "127.0.0.1", () => resolvePort(server.address().port));
  });
}

function stopChild(child) {
  return new Promise((done) => {
    if (child.exitCode !== null) return done();
    child.once("exit", done);
    child.kill("SIGTERM");
  });
}

async function waitForServer(url) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  throw Error("Timed out waiting for " + url);
}

test("parseRemoteAccessConfig rejects requireAuthOnLoopback with tailscale-header", () => {
  assert.throws(
    () =>
      parseRemoteAccessConfig({
        enabled: true,
        trustedOrigins: ["https://host.example.ts.net"],
        authMode: "tailscale-header",
        allowedTailscaleUsers: ["operator@example.com"],
        requireAuthOnLoopback: true,
      }),
    /cannot be combined/,
  );
});

test("modelCatalog scans upscale_models and defaultSeed stays generic", async () => {
  assert.ok(loaders.some(([cat, cls, key]) => cat === "upscale_models" && cls === "UpscaleModelLoader" && key === "model_name"));
  const seed = defaultSeed("auto");
  assert.equal(seed.isLegacy, false);
  assert.equal(seed.profiles[0].name, "Sample Character");

  const dir = mkdtempSync(join(tmpdir(), "station-upscale-cat-"));
  const db = new DatabaseSync(join(dir, "test.sqlite"));
  try {
    const fakeUpscaler = join(dir, "sample-upscale.pth");
    writeFileSync(fakeUpscaler, Buffer.from("upscale-model-bytes"));
    const catalog = modelCatalog(
      db,
      async (url) => {
        if (url === "/experiment/models") {
          return [{ name: "upscale_models", folders: [dir] }];
        }
        if (url === "/object_info/UpscaleModelLoader") {
          return {
            UpscaleModelLoader: {
              input: { required: { model_name: [["sample-upscale.pth"]] } },
            },
          };
        }
        return {};
      },
      "http://127.0.0.1:8188",
    );
    const inv = await catalog.inventory();
    const up = inv.models.find((m) => m.category === "upscale_models" && m.name === "sample-upscale.pth");
    assert.ok(up);
    assert.equal(up.available, true);
    const firstHash = await catalog.hash(up.id);
    assert.match(firstHash, /^[a-f0-9]{64}$/);
    const cachedHash = await catalog.hash(up.id);
    assert.equal(cachedHash, firstHash);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("server routes query strings, charset Content-Type, and separate-only /api/recipe", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "station-reg-"));
  const outDir = join(dir, "output");
  mkdirSync(outDir, { recursive: true });
  for (const name of ["src", "dist", "package.json"]) {
    symlinkSync(resolve(name), join(dir, name));
  }

  const mock = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/system_stats") {
      res.end(JSON.stringify({ system: { comfyui_version: "0.9.0" }, devices: [] }));
      return;
    }
    if (req.url === "/queue") {
      res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
      return;
    }
    if (req.url === "/experiment/models") {
      res.end(JSON.stringify([]));
      return;
    }
    if (req.url?.startsWith("/object_info/")) {
      const type = req.url.slice("/object_info/".length);
      const map = {
        UNETLoader: { input: { required: { unet_name: [["your_unet.safetensors"]], weight_dtype: [["default"]] } } },
        CLIPLoader: { input: { required: { clip_name: [["your_clip.safetensors"]], type: [["stable_diffusion"]] } } },
        VAELoader: { input: { required: { vae_name: [["your_vae.safetensors"]] } } },
        CLIPTextEncode: { input: { required: { text: ["STRING"] } } },
        EmptySD3LatentImage: { input: { required: { width: ["INT", { min: 64, max: 2048, step: 8 }], height: ["INT", { min: 64, max: 2048, step: 8 }], batch_size: ["INT", { min: 1, max: 4, step: 1 }] } } },
        KSampler: { input: { required: { seed: ["INT", { min: 0, max: 1e20, step: 1 }], steps: ["INT", { min: 1, max: 100, step: 1 }], cfg: ["FLOAT", { min: 0, max: 30, step: 0.5 }], sampler_name: [["euler"]], scheduler: [["simple"]] } } },
        VAEDecode: { input: { required: {} } },
        SaveImage: { input: { required: { filename_prefix: ["STRING"] } } },
      };
      res.end(JSON.stringify(map[type] ? { [type]: map[type] } : {}));
      return;
    }
    res.end(JSON.stringify({}));
  });
  const comfyPort = await listenRandom(mock);

  // Free ephemeral port for Station
  const probe = createServer();
  const stationPort = await listenRandom(probe);
  await new Promise((r) => probe.close(r));

  writeFileSync(
    join(dir, "station.json"),
    JSON.stringify({
      version: 1,
      output: outDir,
      port: stationPort,
      comfyPort,
    }),
  );

  const child = spawn(process.execPath, ["src/server.ts"], {
    cwd: dir,
    stdio: "ignore",
  });
  t.after(async () => {
    await stopChild(child);
    mock.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${stationPort}`;
  await waitForServer(base + "/api/auth/status");

  // 1. Both baseline-api.json and separate-api.json missing -> /api/recipe returns 404
  const noRecipe = await fetch(base + "/api/recipe");
  assert.equal(noRecipe.status, 404);

  // 2. Query-string on /api/jobs/:id/preview hits preview handler ("Preview unavailable"), not generic "Not found"
  const preview = await fetch(
    base + "/api/jobs/00000000-0000-0000-0000-000000000000/preview?t=12345",
  );
  assert.equal(preview.status, 404);
  assert.equal(await preview.json(), "Preview unavailable");

  // 3. Query-string on root still serves index.html
  const rootWithQuery = await fetch(base + "/?v=1");
  assert.equal(rootWithQuery.status, 200);
  assert.match(rootWithQuery.headers.get("content-type") || "", /text\/html/);

  // 4. POST accepts Content-Type: application/json; charset=utf-8
  const charsetRes = await fetch(base + "/api/library/organize-batch", {
    method: "POST",
    headers: {
      Origin: base,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({ ids: [], collections: [] }),
  });
  assert.notEqual(charsetRes.status, 415);

  // 5. separate-api.json alone makes /api/recipe return 200
  const sep = readFileSync(resolve("examples/separate-api.example.json"), "utf8");
  writeFileSync(join(dir, "separate-api.json"), sep);
  const sepRecipe = await fetch(base + "/api/recipe");
  assert.equal(sepRecipe.status, 200);
  const data = await sepRecipe.json();
  assert.equal(data.templates.checkpoint, null);
  assert.ok(data.templates.separate.graph);

  // 6. Unknown character UUID returns 404 (not 503)
  const missingChar = await fetch(
    base + "/api/characters/00000000-0000-0000-0000-000000000000",
  );
  assert.equal(missingChar.status, 404);
});

test("gallery delete, batch delete, output delete, CSRF guard, and symlink safety", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "station-del-"));
  const outDir = join(dir, "output");
  const outsideDir = join(dir, "outside");
  mkdirSync(outDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  for (const name of ["src", "dist", "package.json"]) {
    symlinkSync(resolve(name), join(dir, name));
  }

  // Create 3 real PNG images and 1 outside secret file.
  writeFileSync(join(outDir, "one.png"), TINY_PNG);
  writeFileSync(join(outDir, "two.png"), TINY_PNG);
  writeFileSync(join(outDir, "three.png"), TINY_PNG);
  writeFileSync(join(outDir, "out.png"), TINY_PNG);
  writeFileSync(join(outsideDir, "keep.png"), TINY_PNG);

  const mock = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/system_stats") {
      res.end(JSON.stringify({ system: { comfyui_version: "0.9.0" }, devices: [] }));
      return;
    }
    if (req.url === "/queue") {
      res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
      return;
    }
    if (req.url === "/experiment/models") {
      res.end(JSON.stringify([]));
      return;
    }
    res.end(JSON.stringify({}));
  });
  const comfyPort = await listenRandom(mock);
  const probe = createServer();
  const stationPort = await listenRandom(probe);
  await new Promise((r) => probe.close(r));

  writeFileSync(
    join(dir, "station.json"),
    JSON.stringify({
      version: 1,
      output: outDir,
      port: stationPort,
      comfyPort,
    }),
  );

  const child = spawn(process.execPath, ["src/server.ts"], {
    cwd: dir,
    stdio: "ignore",
  });
  t.after(async () => {
    await stopChild(child);
    mock.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${stationPort}`;
  await waitForServer(base + "/api/auth/status");

  // Wait for gallery scan to discover all 4 PNGs.
  let rows = [];
  await waitFor(async () => {
    const data = await (await fetch(base + "/api/library")).json();
    rows = data.rows;
    return rows.length === 4;
  }, 8000, "gallery indexing 4 images");

  const byName = (n) => rows.find((r) => r.name === n);
  const one = byName("one.png");
  const two = byName("two.png");
  const three = byName("three.png");
  const out = byName("out.png");
  assert.ok(one && two && three && out);

  // 1. Cross-origin DELETE is rejected with 403 and leaves file intact.
  const csrf = await fetch(base + "/api/library/" + one.id, {
    method: "DELETE",
    headers: { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
  });
  assert.equal(csrf.status, 403);
  assert.equal(existsSync(join(outDir, "one.png")), true);

  // 2. Single DELETE removes file from disk and row from gallery (stays gone after rescan).
  const delOne = await fetch(base + "/api/library/" + one.id, {
    method: "DELETE",
    headers: { Origin: base, "Sec-Fetch-Site": "same-origin" },
  });
  assert.equal(delOne.status, 200);
  assert.equal(existsSync(join(outDir, "one.png")), false);
  await fetch(base + "/api/library/refresh", {
    method: "POST",
    headers: { Origin: base, "Sec-Fetch-Site": "same-origin" },
  });
  await new Promise((r) => setTimeout(r, 300));
  const afterOne = await (await fetch(base + "/api/library")).json();
  assert.equal(afterOne.rows.some((r) => r.name === "one.png"), false);

  // 3. Batch delete removes two.png and three.png.
  const delBatch = await fetch(base + "/api/library/delete-batch", {
    method: "POST",
    headers: {
      Origin: base,
      "Sec-Fetch-Site": "same-origin",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ids: [two.id, three.id] }),
  });
  assert.equal(delBatch.status, 200);
  const batchJson = await delBatch.json();
  assert.deepEqual(batchJson, { deleted: 2, failed: 0 });
  assert.equal(existsSync(join(outDir, "two.png")), false);
  assert.equal(existsSync(join(outDir, "three.png")), false);

  // 4. DELETE /api/outputs/:id deletes disk file and gallery row while keeping job record.
  const jobId = "11111111-1111-4111-8111-111111111111";
  const outputId = "22222222-2222-4222-8222-222222222222";
  const db = new DatabaseSync(join(dir, ".station", "jobs.sqlite"));
  db.exec("PRAGMA busy_timeout = 5000;");
  db.prepare(
    "INSERT INTO jobs(id,snapshot,host,root,status) VALUES(?,?,?,?,?)",
  ).run(
    jobId,
    JSON.stringify({ name: "Del output test", graph: {} }),
    `http://127.0.0.1:${comfyPort}`,
    outDir,
    "Completed",
  );
  db.prepare(
    "INSERT INTO outputs(id,job,node,filename,subfolder) VALUES(?,?,?,?,?)",
  ).run(outputId, jobId, "9", "out.png", "");
  db.close();

  const delOut = await fetch(base + "/api/outputs/" + outputId, {
    method: "DELETE",
    headers: { Origin: base, "Sec-Fetch-Site": "same-origin" },
  });
  assert.equal(delOut.status, 200);
  assert.equal(existsSync(join(outDir, "out.png")), false);
  const afterOut = await (await fetch(base + "/api/library")).json();
  assert.equal(afterOut.rows.some((r) => r.name === "out.png"), false);
  const jobsRes = await (await fetch(base + "/api/jobs")).json();
  assert.equal(jobsRes.some((j) => j.id === jobId), true);

  // 5. Symlinked replacement refuses deletion with 409 and never deletes target.
  writeFileSync(join(outDir, "sym.png"), TINY_PNG);
  await fetch(base + "/api/library/refresh", {
    method: "POST",
    headers: { Origin: base, "Sec-Fetch-Site": "same-origin" },
  });
  let symRow;
  await waitFor(async () => {
    const data = await (await fetch(base + "/api/library")).json();
    symRow = data.rows.find((r) => r.name === "sym.png");
    return Boolean(symRow);
  }, 8000, "gallery indexing sym.png");
  rmSync(join(outDir, "sym.png"));
  symlinkSync(join(outsideDir, "keep.png"), join(outDir, "sym.png"));

  const delSym = await fetch(base + "/api/library/" + symRow.id, {
    method: "DELETE",
    headers: { Origin: base, "Sec-Fetch-Site": "same-origin" },
  });
  assert.equal(delSym.status, 409);
  assert.equal(existsSync(join(outsideDir, "keep.png")), true);

  // 6. DELETE /api/characters/:job/image removes output, cache, and gallery row while preserving job receipt;
  //    refuses 409 when the job is an approved visual reference.
  const runId = "33333333-3333-4333-8333-333333333333";
  const charJobId = "44444444-4444-4444-8444-444444444444";
  const charOutId = "55555555-5555-4555-8555-555555555555";
  const protJobId = "66666666-6666-4666-8666-666666666666";
  const hostUrl = `http://127.0.0.1:${comfyPort}`;
  mkdirSync(join(dir, ".station", "renders"), { recursive: true });
  writeFileSync(join(outDir, "char.png"), TINY_PNG);
  writeFileSync(join(dir, ".station", "renders", charJobId + ".png"), TINY_PNG);
  writeFileSync(join(outDir, "prot.png"), TINY_PNG);
  writeFileSync(join(dir, ".station", "renders", protJobId + ".png"), TINY_PNG);
  const db2 = new DatabaseSync(join(dir, ".station", "jobs.sqlite"));
  db2.exec("PRAGMA busy_timeout = 5000;");
  db2.prepare("INSERT INTO runs VALUES(?,?,?,?,?,0,NULL)").run(
    runId,
    hostUrl,
    outDir,
    JSON.stringify({ profile: { name: "Sample" }, template: { name: "T" }, axes: {}, seeds: [1] }),
    Date.now(),
  );
  db2.prepare("INSERT INTO cells(run,n,plan,verified,review,retryBase) VALUES(?,?,?,1,NULL,0)").run(runId, 0, JSON.stringify({}));
  db2.prepare("INSERT INTO cells(run,n,plan,verified,review,retryBase) VALUES(?,?,?,1,NULL,0)").run(runId, 1, JSON.stringify({}));
  db2.prepare("INSERT INTO jobs(id,snapshot,host,root,status) VALUES(?,?,?,?,?)").run(
    charJobId,
    JSON.stringify({ name: "Char render", graph: {} }),
    hostUrl,
    outDir,
    "Completed",
  );
  db2.prepare("INSERT INTO outputs(id,job,node,filename,subfolder) VALUES(?,?,?,?,?)").run(
    charOutId,
    charJobId,
    "9",
    "char.png",
    "",
  );
  db2.prepare("INSERT INTO attempts(job,run,n,started,finished,events,problem) VALUES(?,?,?,?,NULL,NULL,NULL)").run(charJobId, runId, 0, Date.now());
  db2.prepare("INSERT INTO jobs(id,snapshot,host,root,status) VALUES(?,?,?,?,?)").run(
    protJobId,
    JSON.stringify({ name: "Protected ref", graph: {} }),
    hostUrl,
    outDir,
    "Completed",
  );
  db2.prepare("INSERT INTO attempts(job,run,n,started,finished,events,problem) VALUES(?,?,?,?,NULL,NULL,NULL)").run(protJobId, runId, 1, Date.now());
  db2.prepare(
    "INSERT INTO visual_approvals(host,root,profile,job,sha256,approved,source) VALUES(?,?,?,?,?,?,?)",
  ).run(hostUrl, outDir, 1, protJobId, "a".repeat(64), new Date().toISOString(), JSON.stringify({ width: 1, height: 1, name: "Protected ref" }));
  db2.close();

  await fetch(base + "/api/library/refresh", {
    method: "POST",
    headers: { Origin: base, "Sec-Fetch-Site": "same-origin" },
  });
  await waitFor(async () => {
    const data = await (await fetch(base + "/api/library")).json();
    return data.rows.some((r) => r.name === "char.png");
  }, 8000, "gallery indexing char.png");

  const delProt = await fetch(base + "/api/characters/" + protJobId + "/image", {
    method: "DELETE",
    headers: { Origin: base, "Sec-Fetch-Site": "same-origin" },
  });
  assert.equal(delProt.status, 409);
  assert.equal(existsSync(join(dir, ".station", "renders", protJobId + ".png")), true);

  const delChar = await fetch(base + "/api/characters/" + charJobId + "/image", {
    method: "DELETE",
    headers: { Origin: base, "Sec-Fetch-Site": "same-origin" },
  });
  assert.equal(delChar.status, 200);
  assert.equal(existsSync(join(outDir, "char.png")), false);
  assert.equal(existsSync(join(dir, ".station", "renders", charJobId + ".png")), false);
  const afterChar = await (await fetch(base + "/api/library")).json();
  assert.equal(afterChar.rows.some((r) => r.name === "char.png"), false);
  const jobsAfterChar = await (await fetch(base + "/api/jobs")).json();
  assert.equal(jobsAfterChar.some((j) => j.id === charJobId), true);
  const detailAfterChar = await (await fetch(base + "/api/characters/" + runId)).json();
  assert.equal(detailAfterChar.cells[0].verified, 0);
});
