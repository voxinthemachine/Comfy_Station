import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { architecture, extractCombo, modelCatalog } from "../src/models.ts";
import { makeTempDir } from "./helpers/station-fixture.mjs";

function safetensors(header) {
  const data = Buffer.from(JSON.stringify(header));
  const len = Buffer.alloc(8);
  len.writeBigUInt64LE(BigInt(data.length));
  return Buffer.concat([len, data]);
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function historyRow(graph, ms = 10000, cachedNodes = [], status = "success") {
  return {
    status: {
      status_str: status,
      messages: [
        ["execution_start", { timestamp: 1000 }],
        ["execution_cached", { nodes: cachedNodes }],
        ["execution_success", { timestamp: 1000 + ms }],
      ],
    },
    prompt: [0, "p", graph],
  };
}

const sdxlHeader = {
  "input_blocks.0.0.weight": { shape: [320, 4] },
  "label_emb.0.0.weight": { shape: [1280, 2816] },
  "input_blocks.4.1.transformer_blocks.0.attn2.to_k.weight": {
    shape: [640, 2048],
  },
};

const animaHeader = {
  "blocks.0.mlp.layer1.weight": { shape: [2] },
  "llm_adapter.blocks.0.cross_attn.q_proj.weight": { shape: [1] },
};

const qwen3Header = {
  "model.embed_tokens.weight": { shape: [10] },
  "model.layers.0.self_attn.q_norm.weight": { shape: [10] },
  "model.layers.0.self_attn.k_norm.weight": { shape: [10] },
};

const qwenVaeHeader = {
  "conv1.weight": { shape: [1] },
  "decoder.head.0.gamma": { shape: [1] },
  "decoder.middle.0.residual.0.gamma": { shape: [1] },
};

test("7A-3: architecture() detects extended read-only layouts and upgrades cached Unknown rows without clearing hash", async (t) => {
  assert.equal(architecture(animaHeader), "Anima");
  assert.equal(architecture(sdxlHeader), "SDXL");
  assert.equal(
    architecture({
      "input_blocks.0.0.weight": { shape: [320, 4] },
      "input_blocks.4.1.transformer_blocks.0.attn2.to_k.weight": {
        shape: [640, 768],
      },
    }),
    "SD 1.5",
  );
  assert.equal(
    architecture({
      "double_blocks.0.img_attn.qkv.weight": { shape: [1] },
      "single_blocks.0.linear1.weight": { shape: [1] },
    }),
    "Flux",
  );
  assert.equal(
    architecture({
      "joint_blocks.0.context_block.attn.qkv.weight": { shape: [1] },
    }),
    "SD3 / SD3.5",
  );
  assert.equal(architecture(qwen3Header), "Text Encoder (Qwen3)");
  assert.equal(
    architecture({
      "encoder.block.0.layer.0.SelfAttention.q.weight": { shape: [1] },
    }),
    "Text Encoder (T5)",
  );
  assert.equal(
    architecture({
      "text_model.encoder.layers.0.self_attn.q_proj.weight": { shape: [1] },
    }),
    "Text Encoder (CLIP)",
  );
  assert.equal(architecture(qwenVaeHeader), "VAE (Qwen / Wan)");
  assert.equal(
    architecture({
      "decoder.mid.attn_1.q.weight": { shape: [1] },
      "encoder.down.0.block.0.conv1.weight": { shape: [1] },
    }),
    "VAE (Standard)",
  );
  assert.equal(
    architecture({ "lora_unet_down_blocks_0.lora_down.weight": { shape: [1] } }),
    "LoRA",
  );
  assert.equal(
    architecture({ __metadata__: { "modelspec.architecture": "custom/v1" } }),
    "Declared: custom/v1",
  );
  assert.equal(architecture({ random_tensor: { shape: [1] } }), "Unknown");

  // Cached Unknown row upgrades architecture on scan while preserving hash.
  const dir = makeTempDir("station-p7a-arch-");
  const db = new DatabaseSync(":memory:");
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const teDir = join(dir, "text_encoders");
  const ckptDir = join(dir, "checkpoints");
  mkdirSync(teDir, { recursive: true });
  mkdirSync(ckptDir, { recursive: true });
  const teFile = safetensors(qwen3Header);
  writeFileSync(join(teDir, "qwen3.safetensors"), teFile);
  writeFileSync(
    join(ckptDir, "flux.safetensors"),
    safetensors({
      "double_blocks.0.img_attn.qkv.weight": { shape: [1] },
      "single_blocks.0.linear1.weight": { shape: [1] },
    }),
  );

  const get = async (url) => {
    if (url === "/experiment/models")
      return [
        { name: "text_encoders", folders: [teDir] },
        { name: "checkpoints", folders: [ckptDir] },
      ];
    if (url.endsWith("CLIPLoader"))
      return {
        CLIPLoader: {
          input: { required: { clip_name: [["qwen3.safetensors"]] } },
        },
      };
    if (url.endsWith("CheckpointLoaderSimple"))
      return {
        CheckpointLoaderSimple: {
          input: { required: { ckpt_name: [["flux.safetensors"]] } },
        },
      };
    return {};
  };

  const cat = modelCatalog(db, get, "http://127.0.0.1:8188");
  const firstInv = await cat.inventory();
  const qwen = firstInv.models.find((m) => m.name === "qwen3.safetensors");
  const flux = firstInv.models.find((m) => m.name === "flux.safetensors");
  assert.equal(flux.architecture, "Flux");
  const expectedHash = await cat.hash(qwen.id);
  // Simulate pre-7A Unknown cached architecture with an existing hash.
  db.prepare("UPDATE model_versions SET architecture='Unknown' WHERE id=?").run(
    qwen.id,
  );
  const upgraded = (await cat.inventory()).models.find(
    (m) => m.name === "qwen3.safetensors",
  );
  assert.equal(upgraded.architecture, "Text Encoder (Qwen3)");
  assert.equal(upgraded.hash, expectedHash);

  // check() must still refuse Flux as a Studio checkpoint template.
  const chk = await cat.check(
    {
      c: {
        class_type: "CheckpointLoaderSimple",
        inputs: { ckpt_name: "flux.safetensors" },
      },
    },
    { "checkpoints/flux.safetensors": flux.id },
  );
  assert.ok(chk.issues.some((s) => /No compatible Studio template/.test(s)));
});

test("7A-1: pre-7A migration stays honest and SHA-256 isolates stats across replaced files", async (t) => {
  const dir = makeTempDir("station-p7a-fp-");
  const dbPath = join(dir, ".station", "jobs.sqlite");
  mkdirSync(join(dir, ".station"), { recursive: true });
  for (const name of ["src", "dist", "package.json"]) {
    symlinkSync(resolve(name), join(dir, name));
  }
  const db = new DatabaseSync(dbPath);
  t.after(() => {
    try {
      db.close();
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  });
  const host = "http://127.0.0.1:8188";
  // Pre-7A model_runs schema (no version_id / hash columns).
  db.exec(`
    CREATE TABLE model_versions(id TEXT PRIMARY KEY,architecture TEXT,hash TEXT);
    CREATE TABLE model_seen(host TEXT,category TEXT,name TEXT,version TEXT,PRIMARY KEY(host,category,name));
    CREATE TABLE model_runs(host TEXT,prompt TEXT,category TEXT,name TEXT,ms INTEGER,width INTEGER,height INTEGER,batch INTEGER,steps INTEGER,peak INTEGER,PRIMARY KEY(host,prompt,category,name));
  `);
  db.prepare("INSERT INTO model_runs VALUES(?,?,?,?,?,?,?,?,?,?)").run(
    host,
    "old-1",
    "checkpoints",
    "same.safetensors",
    20000,
    832,
    1216,
    1,
    20,
    null,
  );

  const ckptDir = join(dir, "checkpoints");
  mkdirSync(ckptDir, { recursive: true });
  const v1Bytes = safetensors(sdxlHeader);
  writeFileSync(join(ckptDir, "same.safetensors"), v1Bytes);
  const get = async (url) => {
    if (url === "/experiment/models")
      return [{ name: "checkpoints", folders: [ckptDir] }];
    if (url.endsWith("CheckpointLoaderSimple"))
      return {
        CheckpointLoaderSimple: {
          input: { required: { ckpt_name: [["same.safetensors"]] } },
        },
      };
    return {};
  };

  const cat = modelCatalog(db, get, host);
  const inv1 = await cat.inventory();
  const m1 = inv1.models[0];
  const r0 = cat.records(inv1).models[0];
  assert.equal(r0.stats.scope, "filename");
  assert.equal(r0.stats.runs, 1);

  // Hash v1 and record two runs at 10s each.
  const h1 = await cat.hash(m1.id);
  assert.equal(h1, sha256(v1Bytes));
  const graph = {
    1: {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: "same.safetensors" },
    },
    2: {
      class_type: "EmptyLatentImage",
      inputs: { width: 832, height: 1216, batch_size: 1 },
    },
    3: {
      class_type: "KSampler",
      inputs: { steps: 20, latent_image: ["2", 0] },
    },
  };
  cat.observe("p-v1-a", historyRow(graph, 10000), 8000, {
    versions: { "checkpoints/same.safetensors": m1.id },
    hashes: { "checkpoints/same.safetensors": h1 },
  });
  cat.observe("p-v1-b", historyRow(graph, 12000), 8200, {
    versions: { "checkpoints/same.safetensors": m1.id },
    hashes: { "checkpoints/same.safetensors": h1 },
  });
  const r1 = cat.records(await cat.inventory()).models[0];
  assert.equal(r1.stats.scope, "hash");
  assert.equal(r1.stats.runs, 2);
  assert.equal(r1.stats.seconds, 11);
  assert.equal(r1.filenameStats.runs, 3);

  // Replace file bytes at the same filename — hash clears and falls back to filename stats.
  const v2Bytes = safetensors({ ...sdxlHeader, extra_layer: { shape: [1] } });
  writeFileSync(join(ckptDir, "same.safetensors"), v2Bytes);
  const inv2 = await cat.inventory();
  const m2 = inv2.models[0];
  assert.equal(m2.hash, null);
  const r2Un = cat.records(inv2).models[0];
  assert.equal(r2Un.stats.scope, "filename");

  // Hash v2 and record one 30s run — v2 stats must stay isolated from v1!
  const h2 = await cat.hash(m2.id);
  assert.notEqual(h2, h1);
  cat.observe("p-v2-a", historyRow(graph, 30000), 9100, {
    versions: { "checkpoints/same.safetensors": m2.id },
    hashes: { "checkpoints/same.safetensors": h2 },
  });
  const r2 = cat.records(await cat.inventory()).models[0];
  assert.equal(r2.stats.scope, "hash");
  assert.equal(r2.stats.runs, 1);
  assert.equal(r2.stats.seconds, 30);
  assert.equal(r2.stats.peak, 9100);
  assert.equal(r2.filenameStats.runs, 4);

  // Backup captures migrated schema cleanly.
  execFileSync(process.execPath, ["src/backup.ts"], { cwd: dir });
  const backups = readdirSync(join(dir, ".station", "backups")).filter((f) =>
    f.endsWith(".sqlite"),
  );
  assert.ok(backups.length >= 1);
  const bdb = new DatabaseSync(
    join(dir, ".station", "backups", backups.at(-1)),
  );
  assert.equal(
    bdb.prepare("PRAGMA integrity_check").get().integrity_check,
    "ok",
  );
  assert.ok(
    bdb
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='model_combos'",
      )
      .get(),
  );
  bdb.close();
});

test("7A-2: extractCombo and model_combos deduplicate uncached runs and ignore cached/failed runs", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const host = "http://127.0.0.1:8188";
  const cat = modelCatalog(db, async () => ({}), host);

  const animaGraph = {
    1: {
      class_type: "UNETLoader",
      inputs: { unet_name: "anima.safetensors" },
    },
    2: {
      class_type: "CLIPLoader",
      inputs: { clip_name: "qwen3.safetensors" },
    },
    3: {
      class_type: "VAELoader",
      inputs: { vae_name: "qwen_vae.safetensors" },
    },
    4: {
      class_type: "LoraLoader",
      inputs: { lora_name: "style.safetensors" },
    },
    5: {
      class_type: "EmptySD3LatentImage",
      inputs: { width: 832, height: 1216, batch_size: 1 },
    },
    6: {
      class_type: "KSampler",
      inputs: { steps: 30, latent_image: ["5", 0] },
    },
  };
  const combo = extractCombo(animaGraph);
  assert.equal(combo.primaryCategory, "diffusion_models");
  assert.equal(combo.primaryName, "anima.safetensors");
  assert.equal(combo.clipName, "qwen3.safetensors");
  assert.equal(combo.vaeName, "qwen_vae.safetensors");
  assert.equal(combo.loraName, "style.safetensors");

  // pixel_space virtual VAE is excluded.
  assert.equal(
    extractCombo({
      1: {
        class_type: "UNETLoader",
        inputs: { unet_name: "anima.safetensors" },
      },
      2: { class_type: "VAELoader", inputs: { vae_name: "pixel_space" } },
    }).vaeName,
    "",
  );

  // First uncached run recorded.
  cat.observe("p1", historyRow(animaGraph, 30000), 9000, {
    hashes: { "diffusion_models/anima.safetensors": "h-anima" },
  });
  // Repeating observe() for same prompt updates peak WITHOUT double-counting runs!
  cat.observe("p1", historyRow(animaGraph, 30000), 9400);
  // Cached sampler run and failed run are ignored.
  cat.observe("p-cached", historyRow(animaGraph, 1000, ["6"]), 9999);
  cat.observe("p-fail", historyRow(animaGraph, 2000, [], "error"), 9999);
  // Second distinct uncached run increments runs and averages duration.
  cat.observe("p2", historyRow(animaGraph, 32000), 9200);

  const { combos } = cat.records({ models: [], schema: {}, absent: [] });
  assert.equal(combos.length, 1);
  assert.equal(combos[0].runs, 2);
  assert.equal(combos[0].seconds, 31);
  assert.equal(combos[0].peak, 9400);
  assert.equal(combos[0].pixels, 832 * 1216);
  assert.equal(combos[0].primaryHash, "h-anima");
  assert.equal(combos[0].loraName, "style.safetensors");
});
