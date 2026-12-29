import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { workspaceStore, WorkspaceError } from "../src/workspace.ts";

function sampleGraphRaw(seed = "18446744073709551615") {
  return `{"3":{"class_type":"KSampler","inputs":{"seed":${seed},"steps":24,"cfg":5,"sampler_name":"euler","scheduler":"simple","denoise":1,"model":["4",0],"positive":["6",0],"negative":["7",0],"latent_image":["5",0]}},"4":{"class_type":"CheckpointLoaderSimple","inputs":{"ckpt_name":"demo.safetensors"}},"5":{"class_type":"EmptyLatentImage","inputs":{"width":832,"height":1216,"batch_size":1}},"6":{"class_type":"CLIPTextEncode","inputs":{"text":"sunlit hills","clip":["4",1]}},"7":{"class_type":"CLIPTextEncode","inputs":{"text":"blurry","clip":["4",1]}},"8":{"class_type":"VAEDecode","inputs":{"samples":["3",0],"vae":["4",2]}},"9":{"class_type":"SaveImage","inputs":{"filename_prefix":"ComfyStation/Generation","images":["8",0]}}}`;
}

test("workspaceStore CRUD validates inputs, preserves uint64 seeds, and enforces bounds", () => {
  const db = new DatabaseSync(":memory:");
  const store = workspaceStore(db);

  const init = store.snapshot();
  assert.equal(init.schema, "comfy-station-v2");
  assert.equal(init.settings.port, "8188");

  // Settings validation
  const savedSettings = store.saveSettings({
    desktop: "Workstation",
    port: "8188",
    notes: "Safe notes",
  });
  assert.equal(savedSettings.desktop, "Workstation");
  assert.throws(
    () => store.saveSettings({ port: "99999" }),
    (e) => e instanceof WorkspaceError && e.status === 400,
  );
  assert.throws(
    () => store.saveSettings({ notes: "https://example.org/?token=secret" }),
    (e) => e instanceof WorkspaceError && e.status === 400,
  );

  // Checks
  const checks = store.saveChecks({ inventory: true, gpu: false });
  assert.equal(checks.inventory, true);
  assert.equal(checks.gpu, false);

  // Presets with lossless uint64 seed + duplicate 409 + out-of-range rejection
  const preset = store.createPreset({
    id: "preset-u64",
    name: "Max uint64",
    values: {
      family: "checkpoint",
      ckpt_name: "demo.safetensors",
      seed: "18446744073709551615",
      width: 832,
      height: 1216,
      steps: 24,
      cfg: 5,
    },
  });
  assert.equal(preset.values.seed, "18446744073709551615");
  assert.throws(
    () => store.createPreset({ id: "preset-u64", name: "Dup", values: {} }),
    (e) => e instanceof WorkspaceError && e.status === 409,
  );
  assert.throws(
    () =>
      store.createPreset({
        name: "Overflow",
        values: { seed: "18446744073709551616" },
      }),
    (e) => e instanceof WorkspaceError && e.status === 400,
  );
  assert.equal(store.deletePreset("preset-u64"), true);
  assert.equal(store.deletePreset("preset-u64"), false);

  // Prompts, pins, model defaults
  const prompt = store.createPrompt({
    name: "Courtyard",
    positive: "sunlit stone courtyard",
    negative: "blurry",
  });
  assert.equal(prompt.name, "Courtyard");
  assert.equal(store.deletePrompt(prompt.id), true);

  assert.deepEqual(
    store.savePins({ pins: ["b.safetensors", "a.safetensors", "b.safetensors"] }),
    ["b.safetensors", "a.safetensors"],
  );
  const modelId = "a".repeat(64);
  const defs = store.saveModelDefaults(modelId, {
    width: 832,
    height: 1216,
    steps: 28,
    cfg: 4.5,
  });
  assert.equal(defs.values.width, 832);
  assert.throws(
    () => store.saveModelDefaults("not-hex64", { width: 832 }),
    (e) => e instanceof WorkspaceError && e.status === 400,
  );
  assert.equal(store.deleteModelDefaults(modelId), true);

  // Saved workflow, plan with lossless uint64 graphRaw, and comparison set
  const wf = store.createWorkflow({
    name: "Sample API",
    graphRaw: sampleGraphRaw(),
  });
  assert.match(wf.graphRaw, /18446744073709551615/);
  assert.equal(store.deleteWorkflow(wf.id), true);

  const plan = store.createPlan({
    name: "Planned run",
    graphRaw: sampleGraphRaw("12345678901234567890"),
  });
  assert.match(plan.graphRaw, /12345678901234567890/);
  assert.equal(store.deletePlan(plan.id), true);

  const cmp = store.createComparison({
    name: "Seed A/B",
    groupCode: "abcdef012345",
    family: "checkpoint",
    axis: "seed",
    base: {
      family: "checkpoint",
      ckpt_name: "demo.safetensors",
      seed: "12345678901234567890",
    },
    alternativeValue: "12345678901234567891",
    runA: { name: "A", graphRaw: sampleGraphRaw("12345678901234567890") },
    runB: { name: "B", graphRaw: sampleGraphRaw("12345678901234567891") },
  });
  assert.equal(cmp.alternativeValue, "12345678901234567891");
  assert.equal(store.deleteComparison(cmp.id), true);

  db.close();
});

test("workspaceStore importWorkspace merges idempotently and rolls back atomically on error", () => {
  const db = new DatabaseSync(":memory:");
  const store = workspaceStore(db);

  const payload = {
    schema: "comfy-station-v2",
    data: {
      pins: ["model-a.safetensors"],
      prompts: [{ id: "pr-1", name: "Hill", positive: "green hills", negative: "" }],
      presets: [
        {
          id: "ps-1",
          name: "Base",
          values: { seed: "12345678901234567890", width: 832, height: 1216 },
        },
      ],
    },
  };
  const first = store.importWorkspace(payload);
  assert.equal(first.imported.pins, 1);
  assert.equal(first.imported.prompts, 1);
  assert.equal(first.imported.presets, 1);

  // Re-importing the exact same bundle skips existing rows cleanly
  const second = store.importWorkspace(payload);
  assert.equal(second.skipped.pins, 1);
  assert.equal(second.skipped.prompts, 1);
  assert.equal(second.skipped.presets, 1);

  // Failing mid-import rolls back earlier items in the same payload
  assert.throws(
    () =>
      store.importWorkspace({
        schema: "comfy-station-v2",
        data: {
          pins: ["should-rollback.safetensors"],
          prompts: [{ id: "pr-bad", name: "Bad", positive: "https://example.org/?token=secret", negative: "" }],
        },
      }),
    (e) => e instanceof WorkspaceError && e.status === 400,
  );
  assert.deepEqual(store.snapshot().pins, ["model-a.safetensors"]);

  db.close();
});
