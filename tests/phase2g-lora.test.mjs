import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { matrix, resolveCell } from "../src/characters.mjs";
import {
  sampleProfile,
  sampleSeed,
  sampleTemplate,
} from "./helpers/character-fixture.mjs";
import {
  checkCharacterLora,
  loraPlan,
  loraSweepPlans,
  loraTemplateVersion,
  normalizeLoraSpec,
  supportedLoraLoaders,
  validateLoraManifest,
} from "../src/lora.mjs";
import { runs } from "../src/runs.mjs";

const ARCHIVE_PY = resolve("src/archive.py");

const fixtureProfile = sampleProfile();
const template = sampleTemplate();

const evalManifest = {
  name: "sample_hero_v1.safetensors",
  sha256: "c".repeat(64),
  license: "CircleStone Labs Non-Commercial License v1.2",
  trainingBase: "sample_unet.safetensors",
  dataset: "Local sample hero curated 24-image set (internal eval only)",
  commercialCleared: false,
  source: "local-training-run-01",
  revision: "r1",
};

const commercialManifest = {
  name: "cleared_character_v1.safetensors",
  sha256: "d".repeat(64),
  license: "Apache-2.0",
  trainingBase: "custom-commercial-base-v1.safetensors",
  dataset: "Licensed original artwork dataset v1",
  commercialCleared: true,
};

const baseCell = resolveCell(
  fixtureProfile,
  template,
  { preset: "P01", wardrobe: "W01", neutral: true },
  123456790,
  "test/cell",
);

const mockInfo = (loraNames) => ({
  UNETLoader: { input: { required: { unet_name: [["sample_unet.safetensors"]] } } },
  CLIPLoader: { input: { required: { clip_name: [["sample_clip.safetensors"]] } } },
  VAELoader: { input: { required: { vae_name: [["sample_vae.safetensors"]] } } },
  CLIPTextEncode: { input: { required: { text: ["STRING"] } } },
  KSampler: { input: { required: { seed: ["INT"] } } },
  SaveImage: { input: { required: { filename_prefix: ["STRING"] } } },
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
  LoraLoader: {
    output: ["MODEL", "CLIP"],
    input: {
      required: {
        model: ["MODEL"],
        clip: ["CLIP"],
        lora_name: [loraNames],
        strength_model: ["FLOAT"],
        strength_clip: ["FLOAT"],
      },
    },
  },
});

const mockCatalog = (entries) => ({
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

test("2G: validateLoraManifest and normalizeLoraSpec enforce provenance, path safety, and licensing", () => {
  assert.equal(loraTemplateVersion, 1);
  assert.deepEqual(supportedLoraLoaders, ["LoraLoader", "LoraLoaderModelOnly"]);

  const ok = validateLoraManifest(evalManifest);
  assert.equal(ok.commercialCleared, false);
  assert.equal(ok.name, evalManifest.name);

  for (const bad of [
    null,
    { ...evalManifest, name: "../escape.safetensors" },
    { ...evalManifest, name: "/abs/path.safetensors" },
    { ...evalManifest, name: "bad\\win.safetensors" },
    { ...evalManifest, name: "not_safe.ckpt" },
    { ...evalManifest, sha256: "abc" },
    { ...evalManifest, sha256: "C".repeat(64) },
    { ...evalManifest, license: "" },
    { ...evalManifest, trainingBase: "   " },
    { ...evalManifest, dataset: "" },
    { ...evalManifest, commercialCleared: "no" },
    // Non-commercial / CircleStone cannot claim commercialCleared: true
    { ...evalManifest, commercialCleared: true },
    { ...commercialManifest, license: "CC-BY-NC-4.0", commercialCleared: true },
  ]) {
    assert.throws(() => validateLoraManifest(bad));
  }

  const mOnly = normalizeLoraSpec({ manifest: evalManifest, strengthModel: 0.75 });
  assert.equal(mOnly.loader, "LoraLoaderModelOnly");
  assert.equal(mOnly.strengthModel, 0.75);
  assert.equal(mOnly.strengthClip, 0);
  assert.equal(mOnly.active, true);
  assert.equal(mOnly.control, false);

  assert.throws(
    () =>
      normalizeLoraSpec({
        manifest: evalManifest,
        loader: "LoraLoaderModelOnly",
        strengthModel: 0.8,
        strengthClip: 0.5,
      }),
    /strengthClip/,
  );
  assert.throws(
    () => normalizeLoraSpec({ manifest: evalManifest, strengthModel: Number.NaN }),
    /finite/,
  );
  assert.throws(
    () => normalizeLoraSpec({ manifest: evalManifest, strengthModel: 2.5 }),
    /between -2 and 2/,
  );
  assert.throws(
    () => normalizeLoraSpec({ manifest: evalManifest, loader: "UnknownLoader" }),
    /Unsupported LoRA loader/,
  );
});

test("2G: loraPlan wires LoraLoaderModelOnly and LoraLoader without touching VAE or unrelated inputs", () => {
  // Strength 0 stays exact untouched 9-node text-only control graph
  const zero = loraPlan(baseCell, template, {
    manifest: evalManifest,
    loader: "LoraLoaderModelOnly",
    strengthModel: 0,
    trigger: "samplehero_v1",
  });
  assert.deepEqual(zero.graph, baseCell.graph);
  assert.equal(zero.graph.station_character_lora, undefined);
  assert.equal(zero.lora.active, false);
  assert.equal(zero.lora.control, true);
  assert.equal(zero.lora.trigger, "");

  // LoraLoaderModelOnly patches MODEL only; CLIP and VAE stay untouched
  const modelOnly = loraPlan(baseCell, template, {
    manifest: evalManifest,
    loader: "LoraLoaderModelOnly",
    strengthModel: 0.7,
  });
  assert.equal(modelOnly.graph.station_character_lora.class_type, "LoraLoaderModelOnly");
  assert.deepEqual(modelOnly.graph.station_character_lora.inputs, {
    model: ["1", 0],
    lora_name: evalManifest.name,
    strength_model: 0.7,
  });
  assert.deepEqual(modelOnly.graph["7"].inputs.model, ["station_character_lora", 0]);
  assert.deepEqual(modelOnly.graph["4"].inputs.clip, ["2", 0]);
  assert.deepEqual(modelOnly.graph["5"].inputs.clip, ["2", 0]);
  assert.deepEqual(modelOnly.graph["8"].inputs.vae, ["3", 0]);
  assert.equal(modelOnly.graph["4"].inputs.text, baseCell.graph["4"].inputs.text);
  assert.equal(modelOnly.graph["5"].inputs.text, baseCell.graph["5"].inputs.text);
  assert.equal(modelOnly.graph["7"].inputs.seed, baseCell.seed);

  // LoraLoader patches MODEL and both CLIP encoders; VAE untouched; optional trigger only prepends positive
  const fullLora = loraPlan(baseCell, template, {
    manifest: commercialManifest,
    loader: "LoraLoader",
    strengthModel: 0.8,
    strengthClip: 0.6,
    trigger: "samplehero_v1",
  });
  assert.equal(fullLora.graph.station_character_lora.class_type, "LoraLoader");
  assert.deepEqual(fullLora.graph.station_character_lora.inputs, {
    model: ["1", 0],
    clip: ["2", 0],
    lora_name: commercialManifest.name,
    strength_model: 0.8,
    strength_clip: 0.6,
  });
  assert.deepEqual(fullLora.graph["7"].inputs.model, ["station_character_lora", 0]);
  assert.deepEqual(fullLora.graph["4"].inputs.clip, ["station_character_lora", 1]);
  assert.deepEqual(fullLora.graph["5"].inputs.clip, ["station_character_lora", 1]);
  assert.deepEqual(fullLora.graph["8"].inputs.vae, ["3", 0]);
  assert.equal(
    fullLora.graph["4"].inputs.text,
    "samplehero_v1, " + baseCell.graph["4"].inputs.text,
  );
  assert.equal(fullLora.graph["5"].inputs.text, baseCell.graph["5"].inputs.text);
});

test("2G: loraSweepPlans orders 0-strength controls first with strict single-axis parity", () => {
  const basePlans = matrix(
    {
      profile: fixtureProfile,
      template,
      axes: { preset: ["P01"], wardrobe: ["W00", "W01"], neutral: [true] },
      seeds: [123456790],
    },
    "sweep-id",
  );
  const swept = loraSweepPlans(basePlans, template, {
    manifest: evalManifest,
    loader: "LoraLoaderModelOnly",
    strengths: [0.8, 0, 0.4],
  });
  assert.equal(swept.length, 6);
  // Strength 0 controls come first
  assert.equal(swept[0].lora.active, false);
  assert.equal(swept[1].lora.active, false);
  assert.equal(swept[0].graph.station_character_lora, undefined);
  assert.equal(swept[2].lora.strengthModel, 0.8);
  assert.equal(swept[2].controlPrefix, swept[0].prefix);
  assert.equal(swept[4].lora.strengthModel, 0.4);
  assert.equal(swept[4].controlPrefix, swept[0].prefix);
  // All prefixes unique
  assert.equal(new Set(swept.map((p) => p.prefix)).size, 6);

  // Strip LoRA node & prefix from active cell -> must equal matched 0-strength control graph exactly
  const restored = structuredClone(swept[2].graph);
  delete restored.station_character_lora;
  restored["7"].inputs.model = ["1", 0];
  restored["9"].inputs.filename_prefix = swept[0].graph["9"].inputs.filename_prefix;
  assert.deepEqual(restored, swept[0].graph);

  assert.throws(
    () =>
      loraSweepPlans(basePlans, template, {
        manifest: evalManifest,
        strengths: [0.5, 0.5],
      }),
    /distinct/,
  );
  assert.throws(
    () =>
      loraSweepPlans(basePlans, template, {
        manifest: evalManifest,
        strengths: [],
      }),
    /1 to 8/,
  );
});

test("2G: checkCharacterLora enforces licensing gate, local file availability, schema, and SHA-256", async () => {
  const activeEval = normalizeLoraSpec({ manifest: evalManifest, strengthModel: 0.7 });
  const activeComm = normalizeLoraSpec({ manifest: commercialManifest, strengthModel: 0.7 });
  const info = mockInfo([evalManifest.name, commercialManifest.name]);
  const cat = mockCatalog([
    { id: "lora-eval-1", category: "loras", name: evalManifest.name, available: true, location: "/models/loras/a", sha256: evalManifest.sha256 },
    { id: "lora-comm-1", category: "loras", name: commercialManifest.name, available: true, location: "/models/loras/b", sha256: commercialManifest.sha256 },
  ]);

  // Non-commercial LoRA blocked unless evaluationConditioning === true
  await assert.rejects(
    checkCharacterLora(info, cat, activeEval, { evaluationConditioning: false }),
    /STATION_EVAL_CONDITIONING=1/,
  );
  const okEval = await checkCharacterLora(info, cat, activeEval, { evaluationConditioning: true });
  assert.deepEqual(okEval, {
    version: "lora-eval-1",
    sha256: evalManifest.sha256,
    modelKey: "loras/" + evalManifest.name,
  });

  // Commercially cleared LoRA permitted even when evaluationConditioning === false
  const okComm = await checkCharacterLora(info, cat, activeComm, { evaluationConditioning: false });
  assert.equal(okComm.sha256, commercialManifest.sha256);

  // Advertised-only (not in local catalog inventory) is rejected
  await assert.rejects(
    checkCharacterLora(info, mockCatalog([]), activeComm, { evaluationConditioning: false }),
    /Install character LoRA locally/,
  );

  // SHA-256 mismatch is rejected
  await assert.rejects(
    checkCharacterLora(
      info,
      mockCatalog([{ id: "lora-comm-1", category: "loras", name: commercialManifest.name, available: true, location: "/x", sha256: "f".repeat(64) }]),
      activeComm,
      { evaluationConditioning: false },
    ),
    /SHA-256 mismatch/,
  );

  // Missing loader node is rejected
  await assert.rejects(
    checkCharacterLora({}, cat, activeComm, { evaluationConditioning: false }),
    /not installed/,
  );
});

test("2G: runs() executes a matched [0, 0.8] LoRA sweep, verifies hashes, and archive.py exports lora/manifest.json", async () => {
  const dir = mkdtempSync(join(tmpdir(), "station-2g-"));
  const prevCwd = process.cwd();
  process.chdir(dir);
  try {
    const db = new DatabaseSync(":memory:");
    db.exec(
      "CREATE TABLE jobs(id TEXT PRIMARY KEY,snapshot TEXT,host TEXT,root TEXT,status TEXT,promptId TEXT,error TEXT); " +
        "CREATE TABLE outputs(id TEXT,job TEXT,node TEXT,filename TEXT,subfolder TEXT)",
    );
    const submitted = [];
    const graphByFile = new Map();
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
      "base64",
    );
    const info = mockInfo([evalManifest.name]);
    const cat = mockCatalog([
      { id: "lora-eval-v1", category: "loras", name: evalManifest.name, available: true, location: "/eval/loras/sample", sha256: evalManifest.sha256 },
    ]);

    // Production Station (evaluationConditioning: false) blocks non-commercial LoRA preview/start/loraStatus
    const prod = runs({
      db,
      root: dir,
      upstream: "http://127.0.0.1:8188",
      get: async (p) => (p === "/object_info" ? info : { queue_running: [], queue_pending: [], system: { comfyui_version: "0.3" } }),
      api: async () => new Response(pngBytes, { status: 200 }),
      catalog: cat,
      submit: async () => {},
      original: async () => null,
      inspect: async () => JSON.stringify({ width: 832, height: 1216 }),
      evaluationConditioning: false,
      seed: sampleSeed(),
    });
    const runCfg = {
      profile: fixtureProfile,
      template,
      axes: { preset: ["P01"], wardrobe: ["W01"], neutral: [true] },
      seeds: [123456790],
      lora: {
        manifest: evalManifest,
        loader: "LoraLoaderModelOnly",
        strengths: [0, 0.8],
      },
    };
    await assert.rejects(
      prod.action({ op: "preview", id: "11111111-1111-1111-1111-111111111111", config: runCfg }),
      /STATION_EVAL_CONDITIONING=1/,
    );
    await assert.rejects(
      prod.action({ op: "loraStatus", lora: { manifest: evalManifest, strengthModel: 0.8 } }),
      /STATION_EVAL_CONDITIONING=1/,
    );

    // Isolated evaluation Station runs the matched [0, 0.8] sweep cleanly
    const ev = runs({
      db,
      root: dir,
      upstream: "http://127.0.0.1:8189",
      get: async (p) => {
        if (p === "/object_info") return info;
        if (p === "/queue") return { queue_running: [], queue_pending: [] };
        if (p === "/system_stats") return { system: { comfyui_version: "25c0ed284" } };
        return {};
      },
      api: async () => new Response(pngBytes, { status: 200 }),
      catalog: cat,
      submit: async (job, graph) => {
        submitted.push({ job, graph });
        db.prepare("UPDATE jobs SET status='Completed',promptId=? WHERE id=?").run(job, job);
        const prefix = graph["9"].inputs.filename_prefix;
        const cut = prefix.lastIndexOf("/");
        const fname = prefix.slice(cut + 1) + "_00001_.png";
        graphByFile.set(submitted.length, graph);
        db.prepare("INSERT INTO outputs VALUES(?,?,?,?,?)").run(
          job,
          job,
          "9",
          fname,
          prefix.slice(0, cut),
        );
      },
      original: async () => null,
      inspect: async () =>
        JSON.stringify({
          width: 832,
          height: 1216,
          prompt: graphByFile.get(submitted.length),
        }),
      evaluationConditioning: true,
      seed: sampleSeed(),
    });

    const status = await ev.action({
      op: "loraStatus",
      lora: { manifest: evalManifest, strengthModel: 0.8 },
    });
    assert.equal(status.sha256, evalManifest.sha256);

    const runId = "22222222-2222-2222-2222-222222222222";
    await ev.action({ op: "start", id: runId, config: runCfg });
    // Tick through both cells (cell 0: strength 0 text-only control; cell 1: strength 0.8 LoRA)
    for (let i = 0; i < 6; i++) await ev.tick();

    const detail = ev.detail(runId);
    assert.equal(Boolean(detail.active), false);
    assert.equal(detail.error, null);
    assert.equal(submitted.length, 2);
    assert.equal(submitted[0].graph.station_character_lora, undefined);
    assert.equal(submitted[1].graph.station_character_lora.class_type, "LoraLoaderModelOnly");
    assert.equal(submitted[1].graph.station_character_lora.inputs.strength_model, 0.8);
    assert.equal(
      detail.cells[1].attempts[0].snapshot.modelHashes["loras/" + evalManifest.name],
      evalManifest.sha256,
    );

    // archive.py validates LoRA provenance and embeds lora/manifest.json
    const zipRun = spawnSync("python3", [ARCHIVE_PY], {
      input: JSON.stringify(detail),
      maxBuffer: 10 * 1024 * 1024,
    });
    assert.equal(zipRun.status, 0, zipRun.stderr.toString());
    const zipPath = join(dir, "out.zip");
    writeFileSync(zipPath, zipRun.stdout);
    const pyCheck = spawnSync(
      "python3",
      [
        "-c",
        `import json, zipfile
with zipfile.ZipFile(${JSON.stringify(zipPath)}) as z:
    names = z.namelist()
    assert "lora/manifest.json" in names, names
    m = json.loads(z.read("lora/manifest.json"))
    assert len(m["cells"]) == 2
    assert m["cells"][0]["active"] is False
    assert m["cells"][1]["active"] is True
    assert m["cells"][1]["manifest"]["sha256"] == ${JSON.stringify(evalManifest.sha256)}
print("ZIP_OK")`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(pyCheck.status, 0, pyCheck.stderr);
    assert.match(pyCheck.stdout, /ZIP_OK/);

    // archive.py rejects tampered LoRA SHA-256 in snapshot
    const tampered = structuredClone(detail);
    tampered.cells[1].attempts[0].snapshot.modelHashes["loras/" + evalManifest.name] = "0".repeat(64);
    const badZip = spawnSync("python3", [ARCHIVE_PY], {
      input: JSON.stringify(tampered),
    });
    assert.notEqual(badZip.status, 0);
    assert.match(badZip.stderr.toString(), /SHA-256 mismatch/);
  } finally {
    process.chdir(prevCwd);
  }
});
