import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  copyFileSync,
  chmodSync,
  existsSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { adapter } from "../src/conditioning.mjs";
import { sampleProfile, sampleTemplate } from "./helpers/character-fixture.mjs";

const profile = sampleProfile();
const template = sampleTemplate();

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAO0lEQVR4nO3RQREAMAjEwKMKK6dykFoJ4cMvK+CYCXVfZ9NZXY8HBvwBMhEyETIRMhEyETIRMhEyUcgHmw4BqEAt9zMAAAAASUVORK5CYII=",
  "base64",
);

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function freePort() {
  const probe = createServer();
  const p = await listen(probe);
  probe.close();
  return p;
}

async function waitUp(origin, child) {
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null)
      throw Error("Station exited early with code " + child.exitCode);
    if (await fetch(origin + "/api/characters").catch(() => null)) return;
    await wait(100);
  }
  throw Error("Station did not start at " + origin);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await once(child, "exit");
}

test(
  "production Station disables Phase 2E conditioning routes by default and rejects invalid env flags",
  { timeout: 25000 },
  async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "station-prod-gate-"));
    const output = join(cwd, "output");
    mkdirSync(output);
    let prompts = 0;
    const mock = createServer((req, res) => {
      if (req.url === "/prompt") prompts++;
      if (req.url === "/system_stats")
        return res.end(JSON.stringify({ devices: [], system: {} }));
      if (req.url === "/queue")
        return res.end(
          JSON.stringify({ queue_pending: [], queue_running: [] }),
        );
      if (req.url === "/object_info") return res.end(JSON.stringify({}));
      res.writeHead(404);
      res.end();
    });
    let child;
    t.after(async () => {
      await stopChild(child);
      mock.close();
      rmSync(cwd, { recursive: true, force: true });
    });

    const upstream = await listen(mock);
    const port = await freePort();

    // Invalid env value must fail fast at startup.
    const bad = spawn(process.execPath, [resolve("src/server.ts")], {
      cwd,
      env: {
        ...process.env,
        COMFY_OUTPUT: output,
        STATION_PORT: String(port),
        COMFY_PORT: String(upstream),
        STATION_EVAL_CONDITIONING: "maybe",
      },
      stdio: "pipe",
    });
    const [badCode] = await once(bad, "exit");
    assert.notEqual(badCode, 0);

    // Production default (no STATION_EVAL_CONDITIONING).
    child = spawn(process.execPath, [resolve("src/server.ts")], {
      cwd,
      env: {
        ...process.env,
        COMFY_OUTPUT: output,
        STATION_PORT: String(port),
        COMFY_PORT: String(upstream),
        STATION_CHARACTER_SEED: "starter",
        STATION_TICK_MS: "100",
        STATION_RETRY_DELAY_MS: "400",
      },
      stdio: "pipe",
    });
    const origin = "http://127.0.0.1:" + port;
    await waitUp(origin, child);

    const list = await (await fetch(origin + "/api/characters")).json();
    assert.equal(list.evaluationConditioning, false);

    // Source upload blocked with 403.
    const upload = await fetch(origin + "/api/characters/source", {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "image/png",
        "X-Source-Name": "ref.png",
      },
      body: tinyPng,
    });
    assert.equal(upload.status, 403);
    assert.match(await upload.json(), /STATION_EVAL_CONDITIONING=1/);

    // adapterStatus blocked.
    const status = await fetch(origin + "/api/characters", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ op: "adapterStatus", mode: "head" }),
    });
    assert.equal(status.status, 400);
    assert.match(await status.json(), /disabled/);

    // Conditioned preview blocked, while text-only preview succeeds.
    const baseCfg = {
      profile,
      template,
      axes: { preset: ["P01"], neutral: [true], wardrobe: ["W00"] },
      seeds: [12],
    };
    const blockedPreview = await fetch(origin + "/api/characters", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({
        op: "preview",
        id: crypto.randomUUID(),
        config: {
          ...baseCfg,
          conditioning: {
            mode: "head",
            framing: "head",
            approvalId: "missing",
            guidance: 2.5,
          },
        },
      }),
    });
    assert.equal(blockedPreview.status, 400);
    assert.match(await blockedPreview.json(), /disabled/);

    const okPreview = await fetch(origin + "/api/characters", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({
        op: "preview",
        id: crypto.randomUUID(),
        config: baseCfg,
      }),
    });
    assert.equal(okPreview.status, 200);
    assert.equal(prompts, 0);
  },
);

test(
  "stage-eval.sh isolates evaluation build and supports restart resume, SQLite backup and cache rollback",
  { timeout: 40000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), "station-eval-stage-"));
    const stageDir = join(root, "eval-app");
    const output = join(root, "output");
    const modelsDir = join(root, "models");
    mkdirSync(output, { recursive: true });
    mkdirSync(modelsDir, { recursive: true });
    const fakeHeader = Buffer.from("{}");
    const fakeLen = Buffer.alloc(8);
    fakeLen.writeBigUInt64LE(BigInt(fakeHeader.length));
    const fakeSafetensor = Buffer.concat([fakeLen, fakeHeader]);
    for (const name of [
      "sample_unet.safetensors",
      "sample_clip.safetensors",
      "sample_vae.safetensors",
    ]) {
      writeFileSync(join(modelsDir, name), fakeSafetensor);
    }

    // Refuses production ports 3000 and 8188.
    assert.throws(() =>
      execFileSync(
        "bash",
        [
          resolve("deploy/stage-eval.sh"),
          stageDir,
          "--output",
          output,
          "--port",
          "3000",
          "--comfy-port",
          "8189",
        ],
        { stdio: "pipe" },
      ),
    );
    assert.throws(() =>
      execFileSync(
        "bash",
        [
          resolve("deploy/stage-eval.sh"),
          stageDir,
          "--output",
          output,
          "--port",
          "3001",
          "--comfy-port",
          "8188",
        ],
        { stdio: "pipe" },
      ),
    );
    // Refuses staging inside the source repo.
    assert.throws(() =>
      execFileSync(
        "bash",
        [
          resolve("deploy/stage-eval.sh"),
          resolve(".tmp-bad-stage"),
          "--output",
          output,
        ],
        { stdio: "pipe" },
      ),
    );

    const stagedInputs = new Map();
    const history = new Map();
    const postedPrompts = [];
    let holdSecondCell = true;

    const info = {
      UNETLoader: {
        input: {
          required: {
            unet_name: [["sample_unet.safetensors"]],
            weight_dtype: [["default"]],
          },
        },
      },
      CLIPLoader: {
        input: {
          required: {
            clip_name: [["sample_clip.safetensors"]],
            type: [["stable_diffusion"]],
          },
        },
      },
      VAELoader: {
        input: {
          required: { vae_name: [["sample_vae.safetensors"]] },
        },
      },
      CLIPTextEncode: { input: { required: { text: ["STRING"] } } },
      EmptySD3LatentImage: {
        input: {
          required: { width: ["INT"], height: ["INT"], batch_size: ["INT"] },
        },
      },
      KSampler: {
        input: {
          required: {
            seed: ["INT"],
            steps: ["INT"],
            cfg: ["FLOAT"],
            sampler_name: [["er_sde"]],
            scheduler: [["simple"]],
          },
        },
      },
      SaveImage: { input: { required: { filename_prefix: ["STRING"] } } },
      VAEDecode: { input: { required: { samples: ["LATENT"], vae: ["VAE"] } } },
      LoadImage: { input: { required: { image: [[]] } } },
      ImageCrop: { output: ["IMAGE"] },
      [adapter.className]: {
        output: ["MODEL"],
        input: {
          required: {
            model: ["MODEL"],
            vae: ["VAE"],
            image: ["IMAGE"],
            lora_name: [[adapter.filename]],
            strength: ["FLOAT"],
            ref_guidance: ["FLOAT"],
            ref_end: ["FLOAT"],
            correction: [["apg"]],
            ref_megapixels: ["FLOAT"],
          },
        },
      },
    };

    // Fake local safetensors file matching adapter hash only if we test text-only or hash?
    // Real hash verification streams actual bytes, so test text-only + source upload + restart/backup/rollback
    // cleanly without needing a 300MB weight file.
    const mock = createServer(async (req, res) => {
      const json = (v) => {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(v));
      };
      if (req.url === "/system_stats") {
        if (postedPrompts.length === 1 && holdSecondCell) {
          res.writeHead(503);
          return res.end("Simulated outage before cell 2");
        }
        return json({ devices: [], system: { comfyui_version: "eval-test" } });
      }
      if (req.url === "/queue")
        return json({ queue_pending: [], queue_running: [] });
      if (req.url === "/object_info") return json(info);
      if (req.url?.startsWith("/object_info/")) {
        const cls = req.url.slice("/object_info/".length);
        return json(info[cls] ? { [cls]: info[cls] } : {});
      }
      if (req.url === "/experiment/models")
        return json([
          { name: "diffusion_models", folders: [modelsDir] },
          { name: "text_encoders", folders: [modelsDir] },
          { name: "vae", folders: [modelsDir] },
        ]);
      if (req.url === "/history") return json(Object.fromEntries(history));
      if (req.url === "/prompt" && req.method === "POST") {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        const pid = crypto.randomUUID();
        postedPrompts.push({ pid, graph: body.prompt });
        const prefix = body.prompt["9"].inputs.filename_prefix;
        const cut = prefix.lastIndexOf("/");
        const subfolder = prefix.slice(0, cut);
        const filename = prefix.slice(cut + 1) + "_00001_.png";
        mkdirSync(join(output, subfolder), { recursive: true });
        writeFileSync(join(output, subfolder, filename), tinyPng);
        history.set(pid, {
          status: { completed: true, messages: [] },
          outputs: { 9: { images: [{ filename, subfolder, type: "output" }] } },
        });
        return json({ prompt_id: pid });
      }
      const h = req.url?.match(/^\/history\/([a-f0-9-]+)$/);
      if (h) {
        const entry = history.get(h[1]);
        return json(entry ? { [h[1]]: entry } : {});
      }
      if (req.url?.startsWith("/view?")) {
        const params = new URL(req.url, "http://127.0.0.1").searchParams;
        if (params.get("type") === "input") {
          const buf = stagedInputs.get(params.get("filename"));
          if (!buf) {
            res.writeHead(404);
            return res.end();
          }
          res.setHeader("Content-Type", "image/png");
          return res.end(buf);
        }
        res.setHeader("Content-Type", "image/png");
        return res.end(tinyPng);
      }
      res.writeHead(404);
      res.end();
    });

    let child;
    t.after(async () => {
      await stopChild(child);
      mock.close();
      rmSync(root, { recursive: true, force: true });
    });

    const upstream = await listen(mock);
    const port = await freePort();

    execFileSync(
      "bash",
      [
        resolve("deploy/stage-eval.sh"),
        stageDir,
        "--output",
        output,
        "--port",
        String(port),
        "--comfy-port",
        String(upstream),
      ],
      { stdio: "pipe" },
    );

    // Verify staged layout and isolation.
    assert.ok(existsSync(join(stageDir, "dist/pose-guides/standing.png")));
    assert.ok(existsSync(join(stageDir, "EVAL_RUNBOOK.txt")));
    assert.ok(!existsSync(join(stageDir, ".station")));
    assert.ok(!existsSync(join(stageDir, ".git")));
    assert.ok(!existsSync(join(stageDir, "src/__pycache__")));
    const cfg = JSON.parse(readFileSync(join(stageDir, "station.json"), "utf8"));
    assert.equal(cfg.evaluationConditioning, true);
    assert.equal(cfg.port, port);
    assert.equal(cfg.comfyPort, upstream);
    assert.equal(statSync(join(stageDir, "station.json")).mode & 0o777, 0o600);

    const origin = "http://127.0.0.1:" + port;
    async function startStaged() {
      child = spawn(process.execPath, [join(stageDir, "src/server.ts")], {
        cwd: stageDir,
        env: {
          ...process.env,
          STATION_CHARACTER_SEED: "starter",
          STATION_TICK_MS: "100",
          STATION_RETRY_DELAY_MS: "50",
        },
        stdio: "pipe",
      });
      await waitUp(origin, child);
    }

    await startStaged();
    const list = await (await fetch(origin + "/api/characters")).json();
    assert.equal(list.evaluationConditioning, true);

    // Upload a conditioning source PNG (allowed in eval mode).
    const upRes = await fetch(origin + "/api/characters/source", {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "image/png",
        "X-Source-Name": "candidate.png",
      },
      body: tinyPng,
    });
    assert.equal(upRes.status, 200);
    const uploaded = await upRes.json();
    assert.equal(
      uploaded.sha256,
      createHash("sha256").update(tinyPng).digest("hex"),
    );

    // Start a 2-cell run; cell 0 completes, cell 1 hits outage while Station is stopped.
    const runId = crypto.randomUUID();
    const startRes = await fetch(origin + "/api/characters", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({
        op: "start",
        id: runId,
        config: {
          profile,
          template,
          axes: { preset: ["P01"], neutral: [true], wardrobe: ["W00"] },
          seeds: [10, 20],
        },
      }),
    });
    assert.equal(startRes.status, 200);

    // Wait for cell 0 to verify.
    let detail;
    for (let i = 0; i < 80; i++) {
      detail = await (await fetch(origin + "/api/characters/" + runId)).json();
      if (detail.cells[0].verified === 1) break;
      await wait(50);
    }
    assert.equal(detail.cells[0].verified, 1, "run error: " + detail.error);
    assert.equal(detail.cells[1].verified, 0);
    const cell0Job = detail.cells[0].attempts[0].job;

    // Online SQLite backup + renders cache backup while Station is still running.
    execFileSync(process.execPath, [join(stageDir, "src/backup.ts")], {
      cwd: stageDir,
      stdio: "pipe",
    });
    const backups = readdirSync(join(stageDir, ".station/backups")).filter((n) =>
      n.endsWith(".sqlite"),
    );
    assert.equal(backups.length, 1);
    const snapshotFile = join(stageDir, ".station/backups", backups[0]);
    const cacheBackup = join(root, "renders-backup");
    mkdirSync(cacheBackup);
    for (const f of readdirSync(join(stageDir, ".station/renders"))) {
      copyFileSync(join(stageDir, ".station/renders", f), join(cacheBackup, f));
    }

    // Stop Station (interrupt), clear outage, restart -> resume completes cell 1 without reposting cell 0.
    await stopChild(child);
    holdSecondCell = false;
    await startStaged();
    await fetch(origin + "/api/characters", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ op: "resume", id: runId }),
    });
    for (let i = 0; i < 80; i++) {
      detail = await (await fetch(origin + "/api/characters/" + runId)).json();
      if (detail.cells[1].verified === 1) break;
      await wait(50);
    }
    assert.equal(detail.cells[0].verified, 1);
    assert.equal(detail.cells[1].verified, 1);
    assert.equal(postedPrompts.length, 2);

    // Stop Station, simulate corruption + lost render cache, restore snapshot + cache, restart & verify rollback.
    await stopChild(child);
    rmSync(join(stageDir, ".station/jobs.sqlite"), { force: true });
    rmSync(join(stageDir, ".station/jobs.sqlite-wal"), { force: true });
    rmSync(join(stageDir, ".station/jobs.sqlite-shm"), { force: true });
    rmSync(join(stageDir, ".station/renders"), { recursive: true, force: true });
    copyFileSync(snapshotFile, join(stageDir, ".station/jobs.sqlite"));
    chmodSync(join(stageDir, ".station/jobs.sqlite"), 0o600);
    mkdirSync(join(stageDir, ".station/renders"), { recursive: true });
    for (const f of readdirSync(cacheBackup)) {
      copyFileSync(
        join(cacheBackup, f),
        join(stageDir, ".station/renders", f),
      );
    }

    await startStaged();
    const rolledBack = await (
      await fetch(origin + "/api/characters/" + runId)
    ).json();
    assert.equal(rolledBack.cells[0].verified, 1);
    const cachedImg = await fetch(
      origin + "/api/characters/" + cell0Job + "/image",
    );
    assert.equal(cachedImg.status, 200);
    assert.deepEqual(Buffer.from(await cachedImg.arrayBuffer()), tinyPng);
    const uploadedImg = await fetch(
      origin + "/api/characters/" + uploaded.job + "/image",
    );
    assert.equal(uploadedImg.status, 200);
  },
);
