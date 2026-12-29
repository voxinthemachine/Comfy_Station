import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { referenceCrop } from "../dist/reference-framing.mjs";
import { resolveCell } from "../src/characters.mjs";
import { sampleProfile, sampleTemplate } from "./helpers/character-fixture.mjs";
import {
  checkPose,
  checkSingleStage,
  checkTransition,
  conditionedPlan,
  stageReference,
} from "../src/conditioning.mjs";
import {
  checkTargetFrame,
  normalizeTransition,
  poseGuide,
  posePatch,
  poseTemplateVersion,
  poseThenReference,
  singleStageTargetFrame,
  splitControl,
  targetFrameNode,
  validateWeightManifest,
} from "../src/framing.mjs";

const fixtureProfile = sampleProfile();
const template = sampleTemplate();
const source = { width: 832, height: 1216, id: 9, sha256: "a".repeat(64) };
const base = resolveCell(
  fixtureProfile,
  template,
  { preset: "P01", wardrobe: "W01", neutral: true },
  123456790,
  "test",
);
const S = template.bindings.seed[0];
const plan = (extra) =>
  conditionedPlan(base, template, source, {
    approvalId: source.id,
    guidance: 2.5,
    framing: "head",
    ...extra,
  });
const head = plan({}).graph;
const map = "pose-" + "b".repeat(64) + ".png";
const poseKeys = ["pose_input", "pose_weights", "pose_model"];

test("same-reference framing changes only reference pixels, not subject or output canvas", () => {
  const full = plan({ framing: "full" });
  assert.equal(full.conditioning.crop, null);
  for (const [name, bounds] of Object.entries({
    head: [208, 0, 416, 364],
    upper: [112, 0, 608, 616],
    tight: [312, 0, 240, 226],
  })) {
    const trial = plan({ framing: name });
    assert.deepEqual(Object.values(trial.conditioning.crop), bounds);
    const { station_crop, ...rest } = structuredClone(trial.graph);
    assert.deepEqual(rest.station_adapter.inputs.image, ["station_crop", 0]);
    rest.station_adapter.inputs.image = station_crop.inputs.image;
    assert.deepEqual(rest, full.graph);
    assert.deepEqual(trial.values, base.values);
    assert.equal(trial.seed, base.seed);
  }
  assert.throws(() => referenceCrop("unknown", source));
});

test("hybrid applies pose and then reference, with a single noise initialization and no lost steps", () => {
  const g = poseThenReference(head, S, map);
  assert.equal(g.pose_input.inputs.image, map);
  assert.equal(g.pose_weights.inputs.name, posePatch.name);
  assert.deepEqual(g.pose_model.inputs.model, head.station_adapter.inputs.model);
  const first = g.pose_stage.inputs,
    last = g[S].inputs;
  assert.equal(first.start_at_step, 0);
  assert.equal(first.end_at_step, last.start_at_step);
  assert.equal(last.end_at_step, head[S].inputs.steps);
  assert.equal(first.add_noise, "enable");
  assert.equal(first.return_with_leftover_noise, "enable");
  assert.equal(last.add_noise, "disable");
  assert.equal(last.return_with_leftover_noise, "disable");
  assert.deepEqual(last.latent_image, ["pose_stage", 0]);
  assert.deepEqual(last.model, ["station_adapter", 0]);
  for (const stage of [first, last]) {
    assert.equal(stage.noise_seed, base.seed);
    for (const key of [
      "positive",
      "negative",
      "sampler_name",
      "scheduler",
      "cfg",
      "steps",
    ])
      assert.deepEqual(stage[key], head[S].inputs[key]);
  }
  assert.deepEqual(plan({}).graph, head);
  for (const split of [0, 0.5, 30])
    assert.throws(() => poseThenReference(head, S, map, split));
  assert.throws(() => poseThenReference(head, S, "../other.png"));
});

test("split_stage defaults equal the Phase 2E graph; parameters are applied", () => {
  const legacy = plan({ mode: "hybrid", pose: "action" });
  assert.equal(legacy.conditioning.transition, undefined);
  assert.equal(legacy.conditioning.templateVersion, undefined);
  assert.equal(legacy.conditioning.pose.split, 12);
  const spec = plan({ mode: "hybrid", pose: "action", poseSpec: {} });
  assert.deepEqual(spec.graph, legacy.graph);
  assert.equal(spec.conditioning.templateVersion, poseTemplateVersion);
  assert.deepEqual(spec.conditioning.transition, {
    mode: "split_stage",
    sampler: "er_sde",
    split: 12,
    strength: 1,
    startPercent: 0,
    endPercent: 1,
  });
  const p = plan({
    mode: "hybrid",
    pose: "action",
    poseSpec: {
      sampler: "euler",
      split: 8,
      strength: 0.75,
      endPercent: 0.8,
    },
  });
  const g = p.graph;
  assert.equal(g.pose_stage.inputs.end_at_step, 8);
  assert.equal(g[S].inputs.start_at_step, 8);
  assert.equal(g[S].inputs.end_at_step, head[S].inputs.steps);
  assert.equal(g.pose_stage.inputs.sampler_name, "euler");
  assert.equal(g[S].inputs.sampler_name, "euler");
  assert.equal(g.pose_model.inputs.strength, 0.75);
  assert.equal(g.pose_model.inputs.end_percent, 0.8);
  assert.equal(g.pose_stage.inputs.add_noise, "enable");
  assert.equal(g[S].inputs.add_noise, "disable");
  assert.equal(g.pose_stage.inputs.noise_seed, base.seed);
  assert.equal(g[S].inputs.noise_seed, base.seed);
  assert.equal(p.conditioning.pose.sourceKind, "authored_skeleton");
});

test("invalid transition parameters are rejected", () => {
  for (const bad of [
    { sampler: "dpmpp_2m" },
    { split: 0 },
    { split: 30 },
    { split: 1.5 },
    { strength: 0 },
    { strength: 2.1 },
    { startPercent: -0.1 },
    { startPercent: 0.5, endPercent: 0.5 },
    { startPercent: 0.9, endPercent: 0.3 },
    { endPercent: 1.1 },
    { mode: "bogus" },
    { extra: 1 },
  ]) {
    assert.throws(() => normalizeTransition(bad, 30), undefined, JSON.stringify(bad));
    assert.throws(() =>
      plan({ mode: "hybrid", pose: "action", poseSpec: bad }),
    );
  }
  assert.throws(() => poseThenReference(head, S, map, 12, { sampler: "x" }));
  assert.throws(() => plan({ mode: "head", poseSpec: {} }));
});

test("split_control is the matched two-stage graph minus pose nodes", () => {
  const opts = { sampler: "euler", split: 8 };
  const hybrid = plan({ mode: "hybrid", pose: "standing", poseSpec: opts });
  const control = plan({ mode: "split_control", poseSpec: opts });
  assert.equal(control.conditioning.pose, null);
  assert.equal(control.conditioning.mode, "split_control");
  assert.deepEqual(
    control.conditioning.transition,
    { ...hybrid.conditioning.transition, mode: "no_pose_control" },
  );
  const rest = structuredClone(hybrid.graph);
  for (const k of poseKeys) delete rest[k];
  rest.pose_stage.inputs.model = head.station_adapter.inputs.model;
  assert.deepEqual(control.graph, rest);
  for (const k of poseKeys) assert.equal(control.graph[k], undefined);
  assert.deepEqual(control.graph.pose_stage.inputs.model, ["1", 0]);
  assert.deepEqual(control.graph[S].inputs.model, ["station_adapter", 0]);
  assert.deepEqual(splitControl(head, S, 8, { sampler: "euler" }), control.graph);
  assert.equal(control.seed, base.seed);
  assert.throws(() => plan({ mode: "split_control", pose: "standing" }));
  assert.throws(() => plan({ mode: "split_control", framing: "full" }));
});

const catalog = {
  verified: [],
  async verifyPatch(name, sha) {
    this.verified.push([name, sha]);
    return "v1";
  },
};
const infoFor = (samplers = ["er_sde", "euler"]) => ({
  KSamplerAdvanced: {
    output: ["LATENT"],
    input: { required: { sampler_name: [samplers] } },
  },
});

test("preflight: transition schema, sampler availability and no pose staging", async () => {
  const control = plan({ mode: "split_control", poseSpec: { sampler: "euler" } })
    .conditioning;
  checkTransition(infoFor(), control);
  assert.throws(() => checkTransition({}, control), /KSamplerAdvanced/);
  assert.throws(() => checkTransition(infoFor(["er_sde"]), control), /euler/);
  assert.throws(() =>
    checkTransition(infoFor(), { ...control, transition: undefined }),
  );
  assert.throws(() =>
    checkTransition(infoFor(), {
      ...control,
      transition: { ...control.transition, split: 99, mode: "no_pose_control" },
    }),
  );
  assert.throws(() =>
    checkTransition(infoFor(), { ...control, templateVersion: 2 }),
  );
  assert.throws(() =>
    checkTransition(infoFor(), { ...control, pose: { key: "action" } }),
  );
  // Stage: only the reference PNG is uploaded.
  const bytes = Buffer.from("ref");
  const sha = createHash("sha256").update(bytes).digest("hex");
  const calls = [];
  const api = async (path, form) => {
    calls.push(path);
    if (form) return { ok: true, json: async () => ({ name: "station-" + sha + ".png", type: "input" }) };
    return calls.length === 1
      ? { status: 404, ok: false }
      : { status: 200, ok: true, arrayBuffer: async () => bytes };
  };
  await stageReference(
    { ...control, reference: { sha256: sha }, filename: "station-" + sha + ".png" },
    bytes,
    api,
  );
  assert.ok(calls.every((c) => !c.includes("pose-")));
  assert.equal(calls.length, 3);
  await assert.rejects(
    stageReference({ ...control, pose: { key: "action" } }, bytes, api),
  );
  // Hybrid with transition: pose check accepts extended spec and legacy meta.
  const hybrid = plan({ mode: "hybrid", pose: "action", poseSpec: {} }).conditioning;
  const info = {
    ...infoFor(),
    ModelPatchLoader: {
      input: { required: { name: [["anima-lllite-pose-1.safetensors"]] } },
    },
    AnimaLLLiteApply: { output: ["MODEL"] },
  };
  checkTransition(info, hybrid);
  assert.equal((await checkPose(info, catalog, hybrid.pose)).version, "v1");
  await checkPose(info, catalog, poseGuide("action").meta);
  await assert.rejects(checkPose(info, catalog, { ...hybrid.pose, sha256: "0".repeat(64) }));
});

test("pose guide provenance keeps six keys and content addressing", () => {
  for (const key of ["standing", "walking", "action", "seated", "portrait", "waist"]) {
    const g = poseGuide(key);
    const sha = createHash("sha256").update(g.bytes).digest("hex");
    assert.equal(g.spec.sha256, sha);
    assert.equal(g.spec.filename, "pose-" + sha + ".png");
    assert.equal(g.spec.width, 832);
    assert.equal(g.spec.height, 1216);
    assert.equal(g.spec.sourceKind, "authored_skeleton");
    assert.equal(g.spec.generator, "guides.py");
    assert.equal(g.meta.filename, g.spec.filename);
    assert.equal(g.meta.split, 12);
  }
  assert.throws(() => poseGuide("../action"));
  assert.throws(() => poseGuide("missing"));
});

const weights = {
  name: "target-frame-pose.safetensors",
  repository: "example/target-frame",
  revision: "c".repeat(40),
  sha256: "d".repeat(64),
  license: "Apache-2.0",
};
const targetFrameNodeInfo = {
  output: ["MODEL"],
  input: {
    required: {
      model: ["MODEL"],
      model_patch: ["MODEL_PATCH"],
      image: ["IMAGE"],
      strength: ["FLOAT"],
      start_percent: ["FLOAT"],
      end_percent: ["FLOAT"],
    },
  },
};
test("single_stage_target_frame builds one KSampler, sets sampler_name, and validates schema", async () => {
  const spec = {
    nodeClass: "TargetFrameLLLite",
    weights,
    sampler: "euler",
    strength: 0.8,
    endPercent: 0.6,
  };
  const g = singleStageTargetFrame(head, S, map, spec);
  assert.equal(g[S].class_type, "KSampler");
  assert.equal(g.pose_stage, undefined);
  assert.deepEqual(g[S].inputs.model, ["pose_model", 0]);
  assert.equal(g.pose_model.class_type, "TargetFrameLLLite");
  assert.deepEqual(g.pose_model.inputs.model, ["station_adapter", 0]);
  assert.equal(g.pose_model.inputs.strength, 0.8);
  assert.equal(g.pose_model.inputs.start_percent, 0);
  assert.equal(g.pose_model.inputs.end_percent, 0.6);
  assert.equal(g.pose_weights.inputs.name, weights.name);
  assert.equal(g[S].inputs.steps, head[S].inputs.steps);
  assert.equal(g[S].inputs.sampler_name, "euler");
  assert.equal(
    normalizeTransition({ mode: "single_stage_target_frame", sampler: "euler", endPercent: 0.6 }, 30).split,
    null,
  );
  for (const bad of [
    { ...spec, weights: undefined },
    { ...spec, weights: { ...weights, sha256: "xyz" } },
    { ...spec, weights: { ...weights, revision: "main" } },
    { ...spec, weights: { ...weights, license: "" } },
    { ...spec, weights: { ...weights, repository: "../x" } },
    { ...spec, weights: { ...weights, name: "../w.safetensors" } },
    { ...spec, nodeClass: "bad class" },
    { ...spec, nodeClass: undefined },
    { ...spec, split: 12 },
    { ...spec, strength: 3 },
  ])
    assert.throws(() => singleStageTargetFrame(head, S, map, bad));
  assert.throws(() => singleStageTargetFrame(head, S, "../p.png", spec));
  assert.throws(() => validateWeightManifest(null));
  const info = {
    TargetFrameLLLite: targetFrameNodeInfo,
    ModelPatchLoader: { input: { required: { name: [[weights.name]] } } },
  };
  assert.equal(await checkTargetFrame(info, catalog, spec), "v1");
  assert.deepEqual(catalog.verified.at(-1), [weights.name, weights.sha256]);
  await assert.rejects(checkTargetFrame({}, catalog, spec), /not installed/);
  await assert.rejects(
    checkTargetFrame({ ...info, ModelPatchLoader: { input: { required: { name: [[]] } } } }, catalog, spec),
    /locally/,
  );
  await assert.rejects(
    checkTargetFrame({ ...info, TargetFrameLLLite: { ...targetFrameNodeInfo, output: ["LATENT"] } }, catalog, spec),
  );
  await assert.rejects(
    checkTargetFrame(
      {
        ...info,
        TargetFrameLLLite: {
          output: ["MODEL"],
          input: { required: { model: ["MODEL"] } },
        },
      },
      catalog,
      spec,
    ),
    /schema/,
  );
  await assert.rejects(
    checkTargetFrame(info, { verifyPatch: async () => { throw Error("SHA-256 mismatch"); } }, spec),
    /mismatch/,
  );
});

test("conditionedPlan single_stage wires target-frame LLLite, preflight, and archive cleanly", async () => {
  const p = plan({
    mode: "single_stage",
    pose: "action",
    poseSpec: { sampler: "euler", strength: 1, startPercent: 0, endPercent: 0.6 },
  });
  assert.equal(p.conditioning.mode, "single_stage");
  assert.equal(p.conditioning.templateVersion, poseTemplateVersion);
  assert.deepEqual(p.conditioning.transition, {
    mode: "single_stage_target_frame",
    sampler: "euler",
    split: null,
    strength: 1,
    startPercent: 0,
    endPercent: 0.6,
  });
  assert.equal(p.conditioning.targetFrame.nodeClass, targetFrameNode.className);
  assert.deepEqual(p.conditioning.targetFrame.weights, posePatch);
  assert.deepEqual(p.conditioning.pose.patch, posePatch);
  assert.equal(p.graph[S].class_type, "KSampler");
  assert.equal(p.graph[S].inputs.sampler_name, "euler");
  assert.deepEqual(p.graph[S].inputs.model, ["pose_model", 0]);
  assert.equal(p.graph.pose_stage, undefined);
  assert.equal(p.graph.pose_model.class_type, targetFrameNode.className);
  assert.deepEqual(p.graph.pose_model.inputs.model, ["station_adapter", 0]);
  assert.equal(p.graph.pose_model.inputs.end_percent, 0.6);

  assert.throws(() => plan({ mode: "single_stage" }));
  assert.throws(() => plan({ mode: "single_stage", pose: "action", framing: "full" }));
  assert.throws(() =>
    plan({ mode: "single_stage", pose: "action", poseSpec: { split: 12 } }),
  );
  assert.throws(() =>
    plan({ mode: "hybrid", pose: "action", targetFrame: { nodeClass: "X", weights } }),
  );

  // Preflight requires KSampler (not KSamplerAdvanced) + target-frame node + weights
  const ssInfo = {
    KSampler: {
      output: ["LATENT"],
      input: { required: { sampler_name: [["er_sde", "euler"]] } },
    },
    [targetFrameNode.className]: targetFrameNodeInfo,
    ModelPatchLoader: {
      input: { required: { name: [[posePatch.name]] } },
    },
  };
  checkTransition(ssInfo, p.conditioning);
  assert.equal((await checkSingleStage(ssInfo, catalog, p.conditioning)).version, "v1");
  assert.throws(() => checkTransition({}, p.conditioning), /KSampler/);
  assert.throws(
    () =>
      checkTransition(
        {
          ...ssInfo,
          KSampler: {
            output: ["LATENT"],
            input: { required: { sampler_name: [["er_sde"]] } },
          },
        },
        p.conditioning,
      ),
    /euler/,
  );
  await assert.rejects(
    checkSingleStage(ssInfo, catalog, {
      ...p.conditioning,
      pose: { ...p.conditioning.pose, sha256: "0".repeat(64) },
    }),
    /changed/,
  );

  // Archive verifies pose guide and records single_stage provenance
  const archived = archive({
    mode: "single_stage",
    pose: p.conditioning.pose,
    transition: p.conditioning.transition,
    targetFrame: p.conditioning.targetFrame,
  });
  assert.equal(archived.status, 0, archived.stderr.toString());
  assert.ok(archived.stdout.toString("latin1").includes("input/" + p.conditioning.pose.filename));
});

const root = resolve(import.meta.dirname, "..");
function archive(conditioning, name) {
  const dir = mkdtempSync(join(tmpdir(), "p2f-"));
  mkdirSync(join(dir, ".station/renders"), { recursive: true });
  const png = Buffer.from("fakepng");
  writeFileSync(join(dir, ".station/renders/ref1.png"), png);
  const sha = createHash("sha256").update(png).digest("hex");
  const run = {
    cells: [
      {
        plan: {
          conditioning: {
            filename: "station-" + sha + ".png",
            reference: { job: "ref1", sha256: sha },
            ...conditioning,
          },
        },
        attempts: [],
      },
    ],
    assessments: [],
    reference: null,
  };
  return spawnSync("python3", [join(root, "src/archive.py")], {
    cwd: dir,
    input: JSON.stringify(run),
  });
}
test("archive.py handles null pose, verifies pose guides, rejects traversal", () => {
  const ok = archive({ mode: "split_control", pose: null });
  assert.equal(ok.status, 0, ok.stderr.toString());
  assert.ok(!ok.stdout.toString("latin1").includes("input/pose-"));
  const { spec } = poseGuide("action");
  const withPose = archive({ mode: "hybrid", pose: spec });
  assert.equal(withPose.status, 0, withPose.stderr.toString());
  assert.ok(withPose.stdout.toString("latin1").includes("input/" + spec.filename));
  for (const pose of [
    { ...spec, sha256: "0".repeat(64) },
    { ...spec, filename: "pose-" + "0".repeat(64) + ".png" },
    { ...spec, key: "../../src/archive" },
    { ...spec, key: "nothere" },
  ])
    assert.notEqual(archive({ mode: "hybrid", pose }).status, 0);
  assert.notEqual(archive({ mode: "split_control", pose: spec }).status, 0);
});

test("Phase 2F options are blocked unless evaluation conditioning is enabled", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { runs } = await import("../src/runs.mjs");
  const open = (evaluationConditioning) => {
    const db = new DatabaseSync(":memory:");
    db.exec(
      "CREATE TABLE jobs(id TEXT PRIMARY KEY,snapshot TEXT,host TEXT,root TEXT,status TEXT,promptId TEXT,error TEXT); CREATE TABLE outputs(id TEXT,job TEXT,node TEXT,filename TEXT,subfolder TEXT)",
    );
    return runs({
      db,
      root: "gate",
      upstream: "mock",
      get: async () => ({}),
      api: async () => new Response(null, { status: 404 }),
      catalog: {},
      original: async () => null,
      inspect: async () => null,
      submit: async () => {},
      evaluationConditioning,
    });
  };
  const inputs = [
    { op: "adapterStatus", mode: "split_control" },
    { op: "adapterStatus", mode: "split_control", poseSpec: { sampler: "euler" } },
    { op: "adapterStatus", mode: "hybrid", pose: "action" },
    {
      op: "adapterStatus",
      mode: "single_stage",
      pose: "action",
      poseSpec: { sampler: "euler", endPercent: 0.6 },
    },
  ];
  for (const flag of [false, undefined]) {
    const closed = open(flag);
    for (const input of inputs)
      await assert.rejects(closed.action(input), /Experimental conditioning is disabled/);
  }
  // Enabled: the gate no longer blocks; the missing adapter is reported instead.
  await assert.rejects(
    open(true).action(inputs[0]),
    (e) => !/Experimental conditioning is disabled/.test(e.message),
  );
});
