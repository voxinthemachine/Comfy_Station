import test from "node:test";
import assert from "node:assert/strict";
import { buildGraph, defaultsFor } from "../dist/recipe.mjs";
const node = (class_type, inputs) => ({ class_type, inputs });
const graph = {
  out: node("SaveImage", { images: ["decoder", 0] }),
  decoder: node("VAEDecode", { samples: ["sample", 0], vae: ["load", 2] }),
  load: node("CheckpointLoaderSimple", { ckpt_name: "alpha" }),
  bad: node("CLIPTextEncode", { text: "avoid", clip: ["load", 1] }),
  good: node("CLIPTextEncode", { text: "draw", clip: ["load", 1] }),
  size: node("EmptyLatentImage", { width: 832, height: 1216, batch_size: 1 }),
  sample: node("KSampler", {
    positive: ["good", 0],
    negative: ["bad", 0],
    model: ["load", 0],
    latent_image: ["size", 0],
    seed: 1,
    cfg: 6,
    steps: 24,
    scheduler: "normal",
    sampler_name: "euler",
    denoise: 1,
  }),
};
const int = ["INT", { min: 1, max: 4096 }],
  float = ["FLOAT", { min: -10, max: 10 }];
const schema = {
  positive: ["STRING"],
  negative: ["STRING"],
  width: int,
  height: int,
  seed: int,
  batch_size: int,
  steps: int,
  cfg: float,
  scheduler: [["normal"]],
  sampler_name: [["euler"]],
  ckpt_name: [["alpha", "beta"]],
  lora_name: [["adapter"]],
  strength_model: float,
  strength_clip: float,
};
const build = (values) =>
  buildGraph({ graph, schema }, { ...defaultsFor(graph), ...values });
test("typed links bind actual prompts, preserve snapshot and unrelated inputs", () => {
  const result = build({
    positive: "sky",
    negative: "rain",
    ckpt_name: "beta",
    seed: 20,
  });
  assert.equal(result.good.inputs.text, "sky");
  assert.equal(result.bad.inputs.text, "rain");
  assert.equal(result.load.inputs.ckpt_name, "beta");
  assert.equal(result.sample.inputs.denoise, 1);
  assert.equal(result.sample.inputs.seed, 20);
  assert.equal(graph.sample.inputs.seed, 1);
  assert.equal(graph.good.inputs.text, "draw");
});
test("reject stale choices, unsafe seeds, invalid sizes and incompatible wiring", () => {
  for (const v of [
    { ckpt_name: "missing" },
    { scheduler: "missing" },
    { seed: 2 ** 53 },
    { width: 513 },
    { batch_size: 0 },
    { cfg: NaN },
  ])
    assert.throws(() => build(v));
  const bad = structuredClone(graph);
  bad.sample.inputs.negative = ["good", 0];
  assert.throws(() => defaultsFor(bad));
});
test("optional adapter routes both clip inputs and model, not VAE", () => {
  const result = build({
    lora_name: "adapter",
    strength_model: 0.8,
    strength_clip: 0.7,
  });
  assert.deepEqual(result.sample.inputs.model, ["station_lora", 0]);
  for (const n of [result.good, result.bad])
    assert.deepEqual(n.inputs.clip, ["station_lora", 1]);
  assert.deepEqual(result.decoder.inputs.vae, ["load", 2]);
  assert.equal(result.station_lora.inputs.strength_clip, 0.7);
});

import { studioValues } from "../dist/recipe.mjs";
test("reuse fixes the seed and rejects settings Studio would silently change", () => {
  assert.equal(studioValues(graph).random, false);
  assert.equal(studioValues(graph).seed, graph.sample.inputs.seed);
  assert.equal(studioValues(null), null);
  const copy = structuredClone(graph);
  copy.sample.inputs.denoise = 0.5;
  assert.equal(studioValues(copy), null);
  copy.sample.inputs.denoise = 1;
  copy.sample.inputs.seed = Number.MAX_SAFE_INTEGER + 1;
  assert.equal(studioValues(copy), null);
  const withLora = build({
    lora_name: "adapter",
    strength_model: 0.8,
    strength_clip: 0.7,
  });
  const reusedLora = studioValues(withLora);
  assert.equal(reusedLora.random, false);
  assert.equal(reusedLora.lora_name, "adapter");
  assert.equal(reusedLora.strength_model, 0.8);
  assert.equal(reusedLora.strength_clip, 0.7);
  assert.deepEqual(
    build({
      lora_name: reusedLora.lora_name,
      strength_model: reusedLora.strength_model,
      strength_clip: reusedLora.strength_clip,
    }),
    withLora,
  );
  // Negative LoRA reuse cases must fall back to null (API JSON).
  const doubleLora = structuredClone(withLora);
  doubleLora.second_lora = node("LoraLoader", {
    model: ["station_lora", 0],
    clip: ["station_lora", 1],
    lora_name: "adapter2",
    strength_model: 0.5,
    strength_clip: 0.5,
  });
  doubleLora.sample.inputs.model = ["second_lora", 0];
  doubleLora.good.inputs.clip = ["second_lora", 1];
  doubleLora.bad.inputs.clip = ["second_lora", 1];
  assert.equal(studioValues(doubleLora), null);
  const modelOnlyLora = structuredClone(withLora);
  modelOnlyLora.good.inputs.clip = ["load", 1];
  modelOnlyLora.bad.inputs.clip = ["load", 1];
  assert.equal(studioValues(modelOnlyLora), null);
  const vaeLora = structuredClone(withLora);
  vaeLora.decoder.inputs.vae = ["station_lora", 2];
  assert.equal(studioValues(vaeLora), null);
  const emptyLora = structuredClone(withLora);
  emptyLora.station_lora.inputs.lora_name = "  ";
  assert.equal(studioValues(emptyLora), null);
  const badStrength = structuredClone(withLora);
  badStrength.station_lora.inputs.strength_model = NaN;
  assert.equal(studioValues(badStrength), null);
  const badDenoise = structuredClone(withLora);
  badDenoise.sample.inputs.denoise = 0.5;
  assert.equal(studioValues(badDenoise), null);
  assert.throws(() => buildGraph({ graph: withLora, schema }, reusedLora));
});

import {
  variationPair,
  comparisonFolder,
  compareMetadata,
  mergePrompts,
  sendInOrder,
} from "../dist/recipe.mjs";
const pair = (key, value) =>
  variationPair(
    { graph, schema },
    { ...defaultsFor(graph), name: "QA", batch_size: 4 },
    key,
    value,
    "123456789abc",
  );
test("controlled pairs change only the selected input, hold batch at one and use distinct output prefixes", () => {
  for (const [key, value] of [
    ["ckpt_name", "beta"],
    ["seed", 123],
    ["positive", "new text"],
  ]) {
    const [a, b] = pair(key, value);
    assert.equal(
      comparisonFolder(a.graph),
      "ComfyStation/Comparisons/123456789abc",
    );
    assert.equal(comparisonFolder(a.graph), comparisonFolder(b.graph));
    assert.notEqual(
      a.graph.out.inputs.filename_prefix,
      b.graph.out.inputs.filename_prefix,
    );
    assert.deepEqual(defaultsFor(a.graph), defaultsFor(graph));
    assert.deepEqual(defaultsFor(b.graph), {
      ...defaultsFor(graph),
      [key]: value,
    });
  }
  assert.throws(() => pair("ckpt_name", "alpha"));
  assert.throws(() => pair("ckpt_name", "absent"));
  assert.throws(() => pair("seed", -1));
  assert.throws(() => pair("steps", 12));
});
test("stop after unconfirmed submission, without replay", async () => {
  const jobs = pair("seed", 2);
  for (const outcome of [
    null,
    { status: "Submission unknown" },
    { status: "Failed" },
  ]) {
    const sent = [];
    await sendInOrder(jobs, async (job) => {
      sent.push(job);
      return outcome;
    });
    assert.deepEqual(sent, [jobs[0]]);
  }
  const success = await sendInOrder(jobs, async (job) => ({
    promptId: job.name,
  }));
  assert.equal(success.length, 2);
});
test("remix does not change independent fields and missing metadata is not a difference", () => {
  const v = { positive: "city", negative: "blur" },
    pair = { positive: "night", negative: "" };
  assert.deepEqual(mergePrompts(v, pair, true), {
    positive: "city, night",
    negative: "blur",
  });
  assert.deepEqual(mergePrompts(v, pair, false), pair);
  const diff = compareMetadata(
    { seed: 0, models: ["m"], steps: 1 },
    { seed: 2, models: ["m"] },
  );
  assert.deepEqual(diff.changed, ["Seed"]);
  assert.ok(diff.missing.includes("Steps"));
});

test("separate-loader workflow preserves encoder, dtype, VAE and nonnumeric connections through Studio reuse", () => {
  const split = structuredClone(graph);
  split.load = node("UNETLoader", {
    unet_name: "diffusion",
    weight_dtype: "default",
  });
  split.encoder = node("CLIPLoader", {
    clip_name: "encoder",
    type: "stable_diffusion",
  });
  split.vae = node("VAELoader", { vae_name: "decoder" });
  split.decoder.inputs.vae = ["vae", 0];
  split.good.inputs.clip = ["encoder", 0];
  split.bad.inputs.clip = ["encoder", 0];
  split.size.class_type = "EmptySD3LatentImage";
  const values = studioValues(split);
  assert.equal(values.ckpt_name, "diffusion");
  const choices = {
    ...schema,
    ckpt_name: [["diffusion", "new"]],
    clip_name: [["encoder"]],
    type: [["stable_diffusion"]],
    vae_name: [["decoder"]],
    weight_dtype: [["default"]],
  };
  const result = buildGraph(
    { graph: split, schema: choices },
    { ...values, ckpt_name: "new" },
  );
  assert.equal(result.load.inputs.unet_name, "new");
  assert.deepEqual(result.encoder, split.encoder);
  assert.deepEqual(result.decoder, split.decoder);
  assert.throws(() =>
    buildGraph(
      { graph: split, schema: choices },
      { ...values, vae_name: "gone" },
    ),
  );
  split.bad.inputs.clip = ["load", 0];
  assert.equal(studioValues(split), null);
  const splitValid = structuredClone(graph);
  splitValid.load = node("UNETLoader", {
    unet_name: "diffusion",
    weight_dtype: "default",
  });
  splitValid.encoder = node("CLIPLoader", {
    clip_name: "encoder",
    type: "stable_diffusion",
  });
  splitValid.vae = node("VAELoader", { vae_name: "decoder" });
  splitValid.decoder.inputs.vae = ["vae", 0];
  splitValid.good.inputs.clip = ["encoder", 0];
  splitValid.bad.inputs.clip = ["encoder", 0];
  splitValid.size.class_type = "EmptySD3LatentImage";
  const splitWithLora = buildGraph(
    { graph: splitValid, schema: choices },
    {
      ...studioValues(splitValid),
      lora_name: "adapter",
      strength_model: 0.9,
      strength_clip: 0.6,
    },
  );
  const splitReused = studioValues(splitWithLora);
  assert.equal(splitReused.ckpt_name, "diffusion");
  assert.equal(splitReused.clip_name, "encoder");
  assert.equal(splitReused.type, "stable_diffusion");
  assert.equal(splitReused.vae_name, "decoder");
  assert.equal(splitReused.weight_dtype, "default");
  assert.equal(splitReused.lora_name, "adapter");
  assert.equal(splitReused.strength_model, 0.9);
  assert.equal(splitReused.strength_clip, 0.6);
  assert.equal(splitReused.random, false);
});

test("lossless 64-bit seeds validate through buildGraph, studioValues and variationPair", () => {
  const uint64Schema = {
    ...schema,
    seed: ["INT", { min: 0, max: 18446744073709552000 }],
  };
  const max = "18446744073709551615";
  const builtMax = buildGraph(
    { graph, schema: uint64Schema },
    { ...defaultsFor(graph), seed: max },
  );
  assert.equal(builtMax.sample.inputs.seed, max);
  const builtSmall = buildGraph(
    { graph, schema: uint64Schema },
    { ...defaultsFor(graph), seed: "42" },
  );
  assert.equal(builtSmall.sample.inputs.seed, 42);
  for (const bad of ["18446744073709551616", "-1", "abc", 2 ** 53]) {
    assert.throws(() =>
      buildGraph(
        { graph, schema: uint64Schema },
        { ...defaultsFor(graph), seed: bad },
      ),
    );
  }
  const reused = studioValues(builtMax);
  assert.equal(reused.seed, max);
  const unsafeCopy = structuredClone(graph);
  unsafeCopy.sample.inputs.seed = Number.MAX_SAFE_INTEGER + 1;
  assert.equal(studioValues(unsafeCopy), null);
  const [a, b] = variationPair(
    { graph, schema: uint64Schema },
    { ...defaultsFor(graph), name: "U64", seed: max },
    "seed",
    "18446744073709551614",
    "abcdef123456",
  );
  assert.equal(a.graph.sample.inputs.seed, max);
  assert.equal(b.graph.sample.inputs.seed, "18446744073709551614");
  const strMaxSchema = {
    ...schema,
    seed: ["INT", { min: 0, max: "18446744073709551615" }],
  };
  assert.equal(
    buildGraph(
      { graph, schema: strMaxSchema },
      { ...defaultsFor(graph), seed: max },
    ).sample.inputs.seed,
    max,
  );
  assert.throws(() =>
    buildGraph(
      { graph, schema: strMaxSchema },
      { ...defaultsFor(graph), seed: "18446744073709551616" },
    ),
  );
  const smallMaxSchema = {
    ...schema,
    seed: ["INT", { min: 0, max: 4096 }],
  };
  assert.throws(() =>
    buildGraph(
      { graph, schema: smallMaxSchema },
      { ...defaultsFor(graph), seed: "5000" },
    ),
  );
  assert.throws(() =>
    variationPair(
      { graph, schema: uint64Schema },
      { ...defaultsFor(graph), name: "U64", seed: max },
      "seed",
      max,
      "abcdef123456",
    ),
  );
});
