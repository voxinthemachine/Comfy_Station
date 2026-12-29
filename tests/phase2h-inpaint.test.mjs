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
  checkInpaint,
  inpaintPlan,
  inpaintSweepPlans,
  inpaintTemplateVersion,
  normalizeInpaintSpec,
  stageInpaintInputs,
  supportedInpaintTargets,
  supportedMaskChannels,
} from "../src/inpaint.mjs";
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

const SRC_BYTES = fakePng("source-image-832x1216");
const MASK_BYTES = fakePng("mask-image-192x192");
const SRC_SHA = sha(SRC_BYTES);
const MASK_SHA = sha(MASK_BYTES);

const evalLoraManifest = {
  name: "eval_char_lora_v1.safetensors",
  sha256: "b".repeat(64),
  license: "CircleStone Labs Non-Commercial License v1.2",
  trainingBase: "sample_unet.safetensors",
  dataset: "Local curated eval dataset",
  commercialCleared: false,
};

const baseSpec = {
  target: "hand",
  source: {
    job: "base-job-001",
    sha256: SRC_SHA,
    width: 832,
    height: 1216,
    baselineRun: "run-001",
    baselineCell: 2,
  },
  mask: {
    job: "mask-job-001",
    sha256: MASK_SHA,
    width: 192,
    height: 192,
    channel: "red",
    featherPx: 16,
  },
  crop: { x: 496, y: 200, width: 192, height: 192 },
  workSize: { width: 768, height: 768 },
  denoise: 0.6,
  steps: 30,
  cfg: 4,
  sampler: "euler",
  scheduler: "simple",
  seed: 123456792,
  positive: "clean anime clenched left fist with clear curled fingers and opposed thumb",
  negative: "malformed hand, extra fingers, fused digits",
};

const mockInfo = (loraNames = []) => ({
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
  VAEDecode: { output: ["IMAGE"] },
  SaveImage: { input: { required: { filename_prefix: ["STRING"] } } },
  LoadImage: { output: ["IMAGE", "MASK"] },
  LoadImageMask: {
    output: ["MASK"],
    input: { required: { channel: [["alpha", "red", "green", "blue"]] } },
  },
  ImageCrop: { output: ["IMAGE"] },
  ImageScale: { output: ["IMAGE"] },
  VAEEncode: { output: ["LATENT"] },
  SetLatentNoiseMask: { output: ["LATENT"] },
  DifferentialDiffusion: { output: ["MODEL"] },
  ImageCompositeMasked: { output: ["IMAGE"] },
  LoraLoaderModelOnly: {
    output: ["MODEL"],
    input: {
      required: {
        model: ["MODEL"],
        lora_name: [loraNames],
        strength_model: ["FLOAT"],
      },
    },
  },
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

test("2H: normalizeInpaintSpec enforces strict geometry, mask parity, denoise, and provenance", () => {
  assert.equal(inpaintTemplateVersion, 1);
  assert.ok(supportedInpaintTargets.includes("hand"));
  assert.deepEqual(supportedMaskChannels, ["red", "green", "blue", "alpha"]);

  const ok = normalizeInpaintSpec(baseSpec);
  assert.equal(ok.source.filename, `inpaint-src-${SRC_SHA}.png`);
  assert.equal(ok.mask.filename, `inpaint-mask-${MASK_SHA}.png`);
  assert.equal(ok.source.baselineRun, "run-001");
  assert.equal(ok.source.baselineCell, 2);
  assert.equal(ok.lora, null);

  const { denoise: _omitted, ...withoutDenoise } = baseSpec;
  assert.equal(normalizeInpaintSpec(withoutDenoise).denoise, 0.7);

  for (const bad of [
    null,
    { ...baseSpec, crop: { x: 700, y: 200, width: 192, height: 192 } }, // exceeds 832 width
    { ...baseSpec, crop: { x: 100, y: 200, width: 190, height: 192 } }, // not /8
    { ...baseSpec, mask: { ...baseSpec.mask, width: 256, height: 192 } }, // mask != crop
    { ...baseSpec, workSize: { width: 700, height: 768 } }, // not /64
    { ...baseSpec, denoise: 0 }, // 0 disallowed
    { ...baseSpec, denoise: 1.1 },
    { ...baseSpec, target: "unknown_region" },
    { ...baseSpec, mask: { ...baseSpec.mask, channel: "cyan" } },
    { ...baseSpec, mask: { ...baseSpec.mask, featherPx: 200 } },
    { ...baseSpec, source: { ...baseSpec.source, job: "../escape" } },
    { ...baseSpec, positive: "   " },
    { ...baseSpec, lora: { manifest: evalLoraManifest, strengthModel: 0 } }, // inactive lora
  ]) {
    assert.throws(() => normalizeInpaintSpec(bad));
  }
});

test("2H: inpaintPlan builds non-destructive M7.3 graph with and without optional Character LoRA", () => {
  const plan = inpaintPlan(template, baseSpec, "Phase2H/test-hand");
  assert.equal(plan.controlJob, "base-job-001");
  assert.equal(plan.graph["6"], undefined, "EmptySD3LatentImage removed");
  assert.equal(plan.graph.inpaint_source.inputs.image, `inpaint-src-${SRC_SHA}.png`);
  assert.equal(plan.graph.inpaint_mask.inputs.image, `inpaint-mask-${MASK_SHA}.png`);
  assert.equal(plan.graph.inpaint_mask.inputs.channel, "red");
  assert.deepEqual(plan.graph.inpaint_crop.inputs, {
    image: ["inpaint_source", 0],
    width: 192,
    height: 192,
    x: 496,
    y: 200,
  });
  assert.deepEqual(plan.graph.inpaint_diff.inputs, { model: ["1", 0], strength: 1 });
  assert.deepEqual(plan.graph["7"].inputs.model, ["inpaint_diff", 0]);
  assert.deepEqual(plan.graph["7"].inputs.latent_image, ["inpaint_lmask", 0]);
  assert.equal(plan.graph["7"].inputs.denoise, 0.6);
  assert.deepEqual(plan.graph.inpaint_composite.inputs, {
    destination: ["inpaint_source", 0],
    source: ["inpaint_down", 0],
    x: 496,
    y: 200,
    resize_source: false,
    mask: ["inpaint_mask", 0],
  });
  assert.deepEqual(plan.graph["9"].inputs.images, ["inpaint_composite", 0]);
  assert.equal(plan.graph.station_character_lora, undefined);

  const withLora = inpaintPlan(
    template,
    {
      ...baseSpec,
      lora: {
        manifest: evalLoraManifest,
        loader: "LoraLoaderModelOnly",
        strengthModel: 0.75,
        trigger: "samplehero_v1",
      },
    },
    "Phase2H/test-hand-lora",
  );
  assert.equal(withLora.graph.station_character_lora.class_type, "LoraLoaderModelOnly");
  assert.deepEqual(withLora.graph.inpaint_diff.inputs.model, ["station_character_lora", 0]);
  assert.ok(withLora.positive.startsWith("samplehero_v1, "));
  assert.equal(withLora.lora.strengthModel, 0.75);
});

test("2H: inpaintSweepPlans emits sorted denoise cells sharing one immutable source and mask", () => {
  const plans = inpaintSweepPlans(
    template,
    { ...baseSpec, denoises: [0.7, 0.55] },
    "Phase2H/hand-sweep",
  );
  assert.equal(plans.length, 2);
  assert.equal(plans[0].inpaint.denoise, 0.55);
  assert.equal(plans[1].inpaint.denoise, 0.7);
  assert.equal(plans[0].prefix, "Phase2H/hand-sweep-inpaint-d550");
  assert.equal(plans[1].prefix, "Phase2H/hand-sweep-inpaint-d700");
  assert.equal(plans[0].controlJob, plans[1].controlJob);
  assert.equal(plans[0].inpaint.source.sha256, SRC_SHA);
  assert.equal(plans[0].inpaint.mask.sha256, MASK_SHA);

  assert.throws(() =>
    inpaintSweepPlans(template, { ...baseSpec, denoises: [0.6, 0.6] }, "dup"),
  );
});

test("2H: checkInpaint allows base-model runs without eval flag, enforces node schema and LoRA gate", async () => {
  const normalized = normalizeInpaintSpec(baseSpec);
  const ok = await checkInpaint(mockInfo(), mockCatalog(), normalized, {
    evaluationConditioning: false,
  });
  assert.equal(ok.version, 1);
  assert.equal(ok.lora, null);

  const missingDiff = mockInfo();
  delete missingDiff.DifferentialDiffusion;
  await assert.rejects(
    () => checkInpaint(missingDiff, mockCatalog(), normalized),
    /DifferentialDiffusion/,
  );

  const withLora = normalizeInpaintSpec({
    ...baseSpec,
    lora: {
      manifest: evalLoraManifest,
      loader: "LoraLoaderModelOnly",
      strengthModel: 0.75,
    },
  });
  await assert.rejects(
    () =>
      checkInpaint(
        mockInfo([evalLoraManifest.name]),
        mockCatalog([
          {
            id: "lora-1",
            category: "loras",
            name: evalLoraManifest.name,
            available: true,
            location: "/eval/loras/" + evalLoraManifest.name,
            sha256: evalLoraManifest.sha256,
          },
        ]),
        withLora,
        { evaluationConditioning: false },
      ),
    /STATION_EVAL_CONDITIONING=1/,
  );
  const evalOk = await checkInpaint(
    mockInfo([evalLoraManifest.name]),
    mockCatalog([
      {
        id: "lora-1",
        category: "loras",
        name: evalLoraManifest.name,
        available: true,
        location: "/eval/loras/" + evalLoraManifest.name,
        sha256: evalLoraManifest.sha256,
      },
    ]),
    withLora,
    { evaluationConditioning: true },
  );
  assert.equal(evalOk.lora.sha256, evalLoraManifest.sha256);
});

test("2H: stageInpaintInputs uploads idempotently without overwrite and rejects checksum drift", async () => {
  const store = new Map();
  let uploads = 0;
  const api = async (path, body) => {
    if (path.startsWith("/view?")) {
      const fname = new URLSearchParams(path.slice(6)).get("filename");
      if (!store.has(fname)) return { ok: false, status: 404 };
      const bytes = store.get(fname);
      return { ok: true, status: 200, arrayBuffer: async () => bytes };
    }
    if (path === "/upload/image") {
      uploads++;
      const file = body.get("image");
      const bytes = Buffer.from(await file.arrayBuffer());
      store.set(file.name, bytes);
      return {
        ok: true,
        status: 200,
        json: async () => ({ name: file.name, type: "input", subfolder: "" }),
      };
    }
    throw Error("unexpected path " + path);
  };

  const normalized = normalizeInpaintSpec(baseSpec);
  await stageInpaintInputs(normalized, SRC_BYTES, MASK_BYTES, api);
  assert.equal(uploads, 2);
  // Second call is completely idempotent (0 uploads)
  await stageInpaintInputs(normalized, SRC_BYTES, MASK_BYTES, api);
  assert.equal(uploads, 2);

  await assert.rejects(
    () => stageInpaintInputs(normalized, fakePng("tampered"), MASK_BYTES, api),
    /checksum mismatch/,
  );
});

test("2H: runs() executes a non-destructive [0.55, 0.70] inpaint sweep and archive.py verifies ZIP + tamper check", async () => {
  const cwd = process.cwd();
  const work = mkdtempSync(join(tmpdir(), "station-2h-"));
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
    const outPng = fakePng("refined-output");

    const api = async (path, body) => {
      if (path.startsWith("/view?")) {
        const fname = new URLSearchParams(path.slice(6)).get("filename");
        if (!uploaded.has(fname)) return { ok: false, status: 404 };
        const bytes = uploaded.get(fname);
        return { ok: true, status: 200, arrayBuffer: async () => bytes };
      }
      if (path === "/upload/image") {
        const file = body.get("image");
        const bytes = Buffer.from(await file.arrayBuffer());
        uploaded.set(file.name, bytes);
        return {
          ok: true,
          status: 200,
          json: async () => ({ name: file.name, type: "input", subfolder: "" }),
        };
      }
      throw Error("unexpected api path: " + path);
    };

    const engine = runs({
      db,
      root: "/tmp/out",
      upstream: "http://127.0.0.1:8188",
      get: async (p) => {
        if (p === "/object_info") return mockInfo();
        if (p === "/system_stats") return { system: { comfyui_version: "test-2h" } };
        if (p === "/queue") return { queue_running: [], queue_pending: [] };
        throw Error("unexpected GET " + p);
      },
      api,
      catalog: mockCatalog(),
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
      inspect: async (bytes) => {
        if (Buffer.compare(bytes, SRC_BYTES) === 0) return JSON.stringify({ width: 832, height: 1216 });
        if (Buffer.compare(bytes, MASK_BYTES) === 0) return JSON.stringify({ width: 192, height: 192 });
        return JSON.stringify({ width: 832, height: 1216 });
      },
      evaluationConditioning: false,
      seed: sampleSeed(),
    });

    // Register source and mask assets without requiring evaluationConditioning
    const srcAsset = await engine.addInpaintAsset(SRC_BYTES, "baseline-f792.png");
    const maskAsset = await engine.addInpaintAsset(MASK_BYTES, "mask-f792.png");
    assert.equal(srcAsset.sha256, SRC_SHA);
    assert.equal(maskAsset.sha256, MASK_SHA);

    const sweepSpec = {
      ...baseSpec,
      source: {
        job: srcAsset.job,
        sha256: srcAsset.sha256,
        width: 832,
        height: 1216,
        baselineRun: "run-base",
        baselineCell: 1,
      },
      mask: {
        job: maskAsset.job,
        sha256: maskAsset.sha256,
        width: 192,
        height: 192,
        channel: "red",
        featherPx: 16,
      },
      denoises: [0.55, 0.7],
    };

    const status = await engine.action({
      op: "inpaintStatus",
      inpaint: { ...sweepSpec, denoise: 0.7 },
    });
    assert.equal(status.version, 1);
    assert.equal(status.target, "hand");

    const runId = "11111111-2222-3333-4444-555555555555";
    const config = {
      profile: fixtureProfile,
      template,
      inpaint: sweepSpec,
    };

    await assert.rejects(
      () => engine.action({ op: "save", id: runId, config }),
      /not a new character revision/,
    );

    const startedId = await engine.action({ op: "start", id: runId, config });
    assert.equal(startedId, runId);

    for (let i = 0; i < 6; i++) await engine.tick();
    assert.equal(submitted.length, 2);
    assert.equal(submitted[0].graph["7"].inputs.denoise, 0.55);
    assert.equal(submitted[1].graph["7"].inputs.denoise, 0.7);
    assert.equal(uploaded.size, 2, "source + mask staged once across sweep");

    const detail = engine.detail(runId);
    assert.equal(Boolean(detail.active), false);
    assert.equal(detail.cells.length, 2);
    assert.equal(detail.cells[0].plan.controlJob, srcAsset.job);

    // Verify archive.py bundles inpaint/manifest.json, inpaint/input/*, and untouched controls/<srcJob>.png
    const zipRun = spawnSync("/usr/bin/python3", ["-I", ARCHIVE_PY], {
      input: JSON.stringify(detail),
      maxBuffer: 10 * 1024 * 1024,
    });
    assert.equal(zipRun.status, 0, zipRun.stderr?.toString());
    const zipPath = join(work, "export.zip");
    writeFileSync(zipPath, zipRun.stdout);

    const inspectZip = spawnSync(
      "/usr/bin/python3",
      [
        "-c",
        `import json, zipfile
with zipfile.ZipFile(${JSON.stringify(zipPath)}) as z:
    names = sorted(z.namelist())
    manifest = json.loads(z.read("inpaint/manifest.json"))
    print(json.dumps({"names": names, "manifest": manifest}))`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(inspectZip.status, 0, inspectZip.stderr);
    const parsed = JSON.parse(inspectZip.stdout);
    assert.ok(parsed.names.includes("inpaint/manifest.json"));
    assert.ok(parsed.names.includes(`inpaint/input/inpaint-src-${SRC_SHA}.png`));
    assert.ok(parsed.names.includes(`inpaint/input/inpaint-mask-${MASK_SHA}.png`));
    assert.ok(parsed.names.includes(`controls/${srcAsset.job}.png`));
    assert.equal(parsed.manifest.cells.length, 2);
    assert.equal(parsed.manifest.cells[0].denoise, 0.55);
    assert.equal(parsed.manifest.cells[1].denoise, 0.7);
    assert.equal(parsed.manifest.cells[0].source.baselineRun, "run-base");

    // Tamper check: altering cached mask PNG must fail archive export
    writeFileSync(`.station/renders/${maskAsset.job}.png`, fakePng("tampered-mask"));
    const tampered = spawnSync("/usr/bin/python3", ["-I", ARCHIVE_PY], {
      input: JSON.stringify(detail),
    });
    assert.notEqual(tampered.status, 0);
  } finally {
    process.chdir(cwd);
  }
});
