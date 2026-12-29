import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  sampleProfile,
  sampleSeed,
  sampleTemplate,
} from "./helpers/character-fixture.mjs";
import {
  MAX_MODEL_ONLY_PIXELS,
  MAX_REFINE_PIXELS,
  checkUpscale,
  normalizeUpscaleSpec,
  stageUpscaleSource,
  supportedScaleMethods,
  supportedUpscaleModes,
  upscalePlan,
  upscaleSweepPlans,
  upscaleTemplateVersion,
  validateUpscalerManifest,
} from "../src/upscale.mjs";
import { runs } from "../src/runs.mjs";

const ARCHIVE_PY = resolve("src/archive.py");
const fixtureProfile = sampleProfile();
const template = sampleTemplate();

function fakePng(tag) {
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    Buffer.from(tag, "utf8"),
    Buffer.from("49454e44ae426082", "hex"),
  ]);
}

const sha = (b) => createHash("sha256").update(b).digest("hex");
const SRC_BYTES = fakePng("sample-hero-832x1216-original");
const SRC_SHA = sha(SRC_BYTES);

const bsdUpscaler = {
  name: "RealESRGAN_x4plus_anime_6B.pth",
  sha256: "a".repeat(64),
  license: "BSD-3-Clause",
  scale: 4,
  commercialCleared: true,
  source: "xinntao/Real-ESRGAN",
  revision: "v0.2.2.4",
};

const ncUpscaler = {
  name: "eval_nc_upscaler_4x.safetensors",
  sha256: "e".repeat(64),
  license: "CC-BY-NC-4.0",
  scale: 4,
  commercialCleared: false,
};

const sourceRef = {
  job: "orig-job-001",
  sha256: SRC_SHA,
  width: 832,
  height: 1216,
  baselineRun: "run-orig",
  baselineCell: 0,
};

const mockInfo = (upscalers = [bsdUpscaler.name]) => ({
  UNETLoader: { input: { required: { unet_name: [["sample_unet.safetensors"]] } } },
  CLIPLoader: { input: { required: { clip_name: [["qwen_3_06b_base.safetensors"]] } } },
  VAELoader: { input: { required: { vae_name: [["qwen_image_vae.safetensors"]] } } },
  CLIPTextEncode: { input: { required: { text: ["STRING"] } } },
  KSampler: {
    input: {
      required: {
        seed: ["INT"],
        sampler_name: [["euler", "er_sde"]],
        scheduler: [["simple", "normal"]],
      },
    },
  },
  SaveImage: { input: { required: { filename_prefix: ["STRING"] } } },
  LoadImage: { output: ["IMAGE", "MASK"] },
  ImageScale: { output: ["IMAGE"] },
  UpscaleModelLoader: {
    output: ["UPSCALE_MODEL"],
    input: { required: { model_name: [upscalers] } },
  },
  ImageUpscaleWithModel: { output: ["IMAGE"] },
  VAEEncodeTiled: { output: ["LATENT"] },
  VAEDecodeTiled: { output: ["IMAGE"] },
});

const mockCatalog = (entries = []) => ({
  async inventory() {
    return { models: entries };
  },
  async hash(id) {
    const found = entries.find((e) => e.id === id);
    if (!found) throw Error("missing model id");
    return found.sha256;
  },
  async check() {
    return {
      issues: [],
      versions: {
        "diffusion_models/sample_unet.safetensors": "unet-v1",
        "text_encoders/qwen_3_06b_base.safetensors": "clip-v1",
        "vae/qwen_image_vae.safetensors": "vae-v1",
      },
      hashes: {},
    };
  },
});

test("2I: validateUpscalerManifest and normalizeUpscaleSpec enforce VRAM caps, tile bounds, and licensing", () => {
  assert.equal(upscaleTemplateVersion, 1);
  assert.deepEqual(supportedUpscaleModes, [
    "model_only",
    "model_plus_refine",
    "lanczos_plus_refine",
  ]);
  assert.ok(supportedScaleMethods.includes("lanczos"));
  assert.equal(MAX_MODEL_ONLY_PIXELS, 17_000_000);
  assert.equal(MAX_REFINE_PIXELS, 4_500_000);

  assert.equal(validateUpscalerManifest(bsdUpscaler).commercialCleared, true);
  assert.throws(
    () => validateUpscalerManifest({ ...ncUpscaler, commercialCleared: true }),
    /cannot be marked commercialCleared/,
  );
  assert.throws(() => validateUpscalerManifest({ ...bsdUpscaler, name: "../bad.pth" }));

  // 2x of 832x1216 = 1664x2432 (4.05 MP <= 4.5 MP cap)
  const modelOnly = normalizeUpscaleSpec({
    source: sourceRef,
    scaleFactor: 2,
    upscaler: bsdUpscaler,
  });
  assert.equal(modelOnly.mode, "model_only");
  assert.equal(modelOnly.targetWidth, 1664);
  assert.equal(modelOnly.targetHeight, 2432);
  assert.equal(modelOnly.refine, null);
  assert.equal(modelOnly.tile, null);

  const optInRefineDefault = normalizeUpscaleSpec({
    mode: "model_plus_refine",
    source: sourceRef,
    scaleFactor: 2,
    upscaler: bsdUpscaler,
    seed: 42,
    positive: "crisp anime illustration",
  });
  assert.equal(optInRefineDefault.refine.denoise, 0.2);

  // 4x of 832x1216 = 3328x4864 (16.2 MP <= 17 MP) allowed for model_only, rejected for refine!
  const model4x = normalizeUpscaleSpec({
    mode: "model_only",
    source: sourceRef,
    scaleFactor: 4,
    upscaler: bsdUpscaler,
  });
  assert.equal(model4x.targetWidth, 3328);
  assert.equal(model4x.targetHeight, 4864);

  assert.throws(
    () =>
      normalizeUpscaleSpec({
        mode: "model_plus_refine",
        source: sourceRef,
        scaleFactor: 4,
        upscaler: bsdUpscaler,
        seed: 42,
        positive: "crisp anime illustration",
        denoise: 0.25,
      }),
    /safety cap/,
  );

  // Reject denoise > 0.65 (identity-drift cap) and invalid tile overlap
  assert.throws(
    () =>
      normalizeUpscaleSpec({
        mode: "lanczos_plus_refine",
        source: sourceRef,
        scaleFactor: 2,
        seed: 42,
        positive: "crisp anime illustration",
        denoise: 0.8,
      }),
    /\(0, 0\.65\]/,
  );
  assert.throws(
    () =>
      normalizeUpscaleSpec({
        mode: "lanczos_plus_refine",
        source: sourceRef,
        scaleFactor: 2,
        seed: 42,
        positive: "crisp anime illustration",
        tile: { tileSize: 512, overlap: 300 },
      }),
    /overlap/,
  );
});

test("2I: upscalePlan builds clean graphs for model_only, model_plus_refine, and lanczos_plus_refine", () => {
  const mOnly = upscalePlan(
    template,
    {
      mode: "model_only",
      source: sourceRef,
      scaleFactor: 2,
      upscaler: bsdUpscaler,
    },
    "Phase2I/m-only",
  );
  assert.equal(mOnly.controlJob, "orig-job-001");
  assert.deepEqual(Object.keys(mOnly.graph).sort(), [
    "9",
    "upscale_apply",
    "upscale_loader",
    "upscale_resize",
    "upscale_source",
  ]);
  assert.equal(mOnly.graph.upscale_resize.inputs.width, 1664);
  assert.equal(mOnly.graph.upscale_resize.inputs.height, 2432);

  const mRef = upscalePlan(
    template,
    {
      mode: "model_plus_refine",
      source: sourceRef,
      scaleFactor: 2,
      upscaler: bsdUpscaler,
      seed: 123456790,
      positive: "clean 2D anime illustration",
      negative: "plastic skin, blurry",
      denoise: 0.25,
    },
    "Phase2I/m-ref",
  );
  assert.equal(mRef.graph["6"], undefined, "EmptySD3LatentImage removed");
  assert.equal(mRef.graph["8"], undefined, "untiled VAEDecode replaced by VAEDecodeTiled");
  assert.equal(mRef.graph.upscale_encode_tiled.class_type, "VAEEncodeTiled");
  assert.equal(mRef.graph.upscale_decode_tiled.class_type, "VAEDecodeTiled");
  assert.deepEqual(mRef.graph["7"].inputs.latent_image, ["upscale_encode_tiled", 0]);
  assert.equal(mRef.graph["7"].inputs.denoise, 0.25);
  assert.deepEqual(mRef.graph["9"].inputs.images, ["upscale_decode_tiled", 0]);

  const lRef = upscalePlan(
    template,
    {
      mode: "lanczos_plus_refine",
      source: sourceRef,
      scaleFactor: 1.5,
      seed: 123456790,
      positive: "clean 2D anime illustration",
      denoise: 0.2,
    },
    "Phase2I/l-ref",
  );
  assert.equal(lRef.graph.upscale_loader, undefined);
  assert.equal(lRef.graph.upscale_resize.inputs.width, 1248);
  assert.equal(lRef.graph.upscale_resize.inputs.height, 1824);
});

test("2I: upscaleSweepPlans puts optional model_only control first and sorts denoises ascending", () => {
  const plans = upscaleSweepPlans(
    template,
    {
      mode: "model_plus_refine",
      includeModelOnlyControl: true,
      source: sourceRef,
      scaleFactor: 2,
      upscaler: bsdUpscaler,
      seed: 123456790,
      positive: "clean 2D anime illustration",
      denoises: [0.3, 0.2],
    },
    "Phase2I/sweep",
  );
  assert.equal(plans.length, 3);
  assert.equal(plans[0].upscale.mode, "model_only");
  assert.equal(plans[1].upscale.refine.denoise, 0.2);
  assert.equal(plans[2].upscale.refine.denoise, 0.3);
  assert.ok(plans.every((p) => p.controlJob === "orig-job-001"));
});

test("2I: checkUpscale verifies local upscaler SHA-256, node schemas, and NC licensing gate", async () => {
  const cat = mockCatalog([
    {
      id: "up-1",
      category: "upscale_models",
      name: bsdUpscaler.name,
      available: true,
      location: "/models/upscale_models/" + bsdUpscaler.name,
      sha256: bsdUpscaler.sha256,
    },
    {
      id: "up-nc",
      category: "upscale_models",
      name: ncUpscaler.name,
      available: true,
      location: "/eval/upscale_models/" + ncUpscaler.name,
      sha256: ncUpscaler.sha256,
    },
  ]);

  const bsdSpec = normalizeUpscaleSpec({
    mode: "model_only",
    source: sourceRef,
    scaleFactor: 2,
    upscaler: bsdUpscaler,
  });
  const ok = await checkUpscale(mockInfo([bsdUpscaler.name]), cat, bsdSpec, {
    evaluationConditioning: false,
  });
  assert.equal(ok.upscaler.sha256, bsdUpscaler.sha256);

  // Hash mismatch rejected
  await assert.rejects(
    () =>
      checkUpscale(
        mockInfo([bsdUpscaler.name]),
        mockCatalog([
          {
            id: "up-1",
            category: "upscale_models",
            name: bsdUpscaler.name,
            available: true,
            location: "/models/upscale_models/" + bsdUpscaler.name,
            sha256: "f".repeat(64),
          },
        ]),
        bsdSpec,
      ),
    /SHA-256 mismatch/,
  );

  // NC upscaler gated behind evaluationConditioning
  const ncSpec = normalizeUpscaleSpec({
    mode: "model_only",
    source: sourceRef,
    scaleFactor: 2,
    upscaler: ncUpscaler,
  });
  await assert.rejects(
    () => checkUpscale(mockInfo([ncUpscaler.name]), cat, ncSpec, { evaluationConditioning: false }),
    /STATION_EVAL_CONDITIONING=1/,
  );
  const ncOk = await checkUpscale(mockInfo([ncUpscaler.name]), cat, ncSpec, {
    evaluationConditioning: true,
  });
  assert.equal(ncOk.upscaler.sha256, ncUpscaler.sha256);
});

test("2I: runs() executes a [model_only, d=0.20] upscale sweep and archive.py verifies ZIP + tamper check", async () => {
  const cwd = process.cwd();
  const work = mkdtempSync(join(tmpdir(), "station-2i-"));
  process.chdir(work);
  try {
    mkdirSync(".station/renders", { recursive: true });
    const db = new DatabaseSync(":memory:");
    db.exec(
      "CREATE TABLE jobs(id TEXT PRIMARY KEY,snapshot TEXT,host TEXT,root TEXT,status TEXT,promptId TEXT,error TEXT); " +
        "CREATE TABLE outputs(id TEXT,job TEXT,node TEXT,filename TEXT,subfolder TEXT)",
    );

    const uploaded = new Map();
    const submitted = [];
    const outPng = fakePng("upscaled-1664x2432");

    const api = async (path, body) => {
      if (path.startsWith("/view?")) {
        const fname = new URLSearchParams(path.slice(6)).get("filename");
        if (!uploaded.has(fname)) return { ok: false, status: 404 };
        return { ok: true, status: 200, arrayBuffer: async () => uploaded.get(fname) };
      }
      if (path === "/upload/image") {
        const file = body.get("image");
        uploaded.set(file.name, Buffer.from(await file.arrayBuffer()));
        return {
          ok: true,
          status: 200,
          json: async () => ({ name: file.name, type: "input", subfolder: "" }),
        };
      }
      throw Error("unexpected api path: " + path);
    };

    const cat = mockCatalog([
      {
        id: "up-1",
        category: "upscale_models",
        name: bsdUpscaler.name,
        available: true,
        location: "/models/upscale_models/" + bsdUpscaler.name,
        sha256: bsdUpscaler.sha256,
      },
    ]);

    const engine = runs({
      db,
      root: "/tmp/out",
      upstream: "http://127.0.0.1:8188",
      get: async (p) => {
        if (p === "/object_info") return mockInfo([bsdUpscaler.name]);
        if (p === "/system_stats") return { system: { comfyui_version: "test-2i" } };
        if (p === "/queue") return { queue_running: [], queue_pending: [] };
        throw Error("unexpected GET " + p);
      },
      api,
      catalog: cat,
      submit: async (jobId, graph) => {
        submitted.push({ jobId, graph });
        writeFileSync(`.station/renders/${jobId}.png`, outPng);
        db.prepare("UPDATE jobs SET status='Completed', promptId=? WHERE id=?").run(
          "pid-" + jobId,
          jobId,
        );
        db.prepare("INSERT INTO outputs VALUES(?,?,?,?,?)").run(
          "out-" + jobId,
          jobId,
          "9",
          jobId + ".png",
          "",
        );
      },
      original: async () => outPng,
      inspect: async () => JSON.stringify({ width: 832, height: 1216 }),
      evaluationConditioning: false,
      seed: sampleSeed(),
    });

    const srcAsset = await engine.addUpscaleAsset(SRC_BYTES, "sample-orig.png");
    assert.equal(srcAsset.sha256, SRC_SHA);

    const sweepSpec = {
      mode: "model_plus_refine",
      includeModelOnlyControl: true,
      source: {
        job: srcAsset.job,
        sha256: srcAsset.sha256,
        width: 832,
        height: 1216,
        baselineRun: "run-orig",
        baselineCell: 0,
      },
      scaleFactor: 2,
      upscaler: bsdUpscaler,
      seed: 123456790,
      positive: "crisp 2D anime illustration",
      negative: "plastic skin",
      denoises: [0.2],
    };

    const status = await engine.action({
      op: "upscaleStatus",
      upscale: { ...sweepSpec, denoise: 0.2 },
    });
    assert.equal(status.targetWidth, 1664);
    assert.equal(status.targetHeight, 2432);

    const runId = "22222222-3333-4444-5555-666666666666";
    const config = { profile: fixtureProfile, template, upscale: sweepSpec };
    await assert.rejects(
      () => engine.action({ op: "save", id: runId, config }),
      /not a new character revision/,
    );

    await engine.action({ op: "start", id: runId, config });
    for (let i = 0; i < 6; i++) await engine.tick();
    assert.equal(submitted.length, 2);
    assert.equal(submitted[0].graph["7"], undefined, "cell 0 is model_only");
    assert.equal(submitted[1].graph["7"].inputs.denoise, 0.2);
    assert.equal(uploaded.size, 1, "source PNG staged once across sweep");

    const detail = engine.detail(runId);
    assert.equal(Boolean(detail.active), false);

    const zipRun = spawnSync("/usr/bin/python3", ["-I", ARCHIVE_PY], {
      input: JSON.stringify(detail),
      maxBuffer: 10 * 1024 * 1024,
    });
    assert.equal(zipRun.status, 0, zipRun.stderr?.toString());
    const zipPath = join(work, "upscale-export.zip");
    writeFileSync(zipPath, zipRun.stdout);

    const inspectZip = spawnSync(
      "/usr/bin/python3",
      [
        "-c",
        `import json, zipfile
with zipfile.ZipFile(${JSON.stringify(zipPath)}) as z:
    print(json.dumps({"names": sorted(z.namelist()), "manifest": json.loads(z.read("upscale/manifest.json"))}))`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(inspectZip.status, 0, inspectZip.stderr);
    const parsed = JSON.parse(inspectZip.stdout);
    assert.ok(parsed.names.includes("upscale/manifest.json"));
    assert.ok(parsed.names.includes(`upscale/input/upscale-src-${SRC_SHA}.png`));
    assert.ok(parsed.names.includes(`controls/${srcAsset.job}.png`));
    assert.equal(parsed.manifest.cells.length, 2);
    assert.equal(parsed.manifest.cells[0].mode, "model_only");
    assert.equal(parsed.manifest.cells[1].mode, "model_plus_refine");
    assert.equal(parsed.manifest.cells[1].upscaler.sha256, bsdUpscaler.sha256);

    // Tamper check: altering cached source PNG must fail archive export
    writeFileSync(`.station/renders/${srcAsset.job}.png`, fakePng("tampered"));
    const tampered = spawnSync("/usr/bin/python3", ["-I", ARCHIVE_PY], {
      input: JSON.stringify(detail),
    });
    assert.notEqual(tampered.status, 0);
  } finally {
    process.chdir(cwd);
  }
});
