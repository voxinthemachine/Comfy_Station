import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  analyzeCharacterCraft,
  summarizeCraftWarnings,
} from "../dist/character-craft.mjs";
import { runs } from "../src/runs.mjs";
import { sampleSeed, sampleTemplate } from "./helpers/character-fixture.mjs";

const png1x1 = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082",
  "hex",
);

function cleanProfile(overrides = {}) {
  return {
    name: "Clean Traveler",
    identity:
      "Adult traveler with wavy chestnut hair, hazel eyes, warm expression {expression}, consistent face and proportions.",
    style: "Crisp hand-drawn anime illustration, clean varied ink outlines.",
    negative:
      "blurry, bad anatomy, deformed hands, extra fingers, extra limbs, cropped feet, text, watermark",
    neutralPose:
      "Standing full-body neutral pose, relaxed arms, both boots visible with top and bottom margins, empty hands.",
    fields: {
      EQUIPMENT: "Empty hands, no carried gear.",
      SETTING: "Quiet stone courtyard under soft overcast daylight.",
      COMPOSITION: "Full-body vertical frame showing head to boots with clean margins.",
    },
    wardrobes: {
      W01: "Simple off-white linen shirt, dark fitted trousers, brown ankle boots.",
      W02: "Deep navy sweater, charcoal pants, laced boots.",
    },
    presets: {
      P01: {
        expression: "calm relaxed smile",
        pose: "Standing upright facing forward, both boots inside frame with clean margins.",
      },
    },
    seeds: [101, 102, 103],
    ...overrides,
  };
}

function eulerTemplate() {
  const t = sampleTemplate();
  t.graph["7"].inputs.sampler_name = "euler";
  return t;
}

test("clean well-structured character draft produces zero advisories", () => {
  const advisories = analyzeCharacterCraft(
    {
      profile: cleanProfile(),
      template: eulerTemplate(),
      axes: { preset: ["P01"], neutral: [true], wardrobe: ["W01", "W02"] },
      seeds: [101, 102, 103],
    },
    { hasApprovedReference: true },
  );
  assert.deepEqual(advisories, []);
  assert.deepEqual(summarizeCraftWarnings(advisories), {
    total: 0,
    warnCount: 0,
    tipCount: 0,
  });
});

test("flags prompt over-weighting, weight stacking, and weighted micro-markings", () => {
  const high = analyzeCharacterCraft({
    profile: cleanProfile({
      identity:
        "Adult scout with (thin braid:1.45) and (subtle cheek scar:1.2), {expression}.",
    }),
  });
  assert.ok(high.some((a) => a.id === "prompt-weight-overemphasis" && a.severity === "warn"));
  assert.ok(high.some((a) => a.id === "weighted-micro-marking" && a.severity === "tip"));

  const stacked = analyzeCharacterCraft({
    profile: cleanProfile({
      identity:
        "Adult scout with (amber eyes:1.1), (short hair:1.15), (sharp jawline:1.1), {expression}.",
    }),
  });
  assert.ok(!stacked.some((a) => a.id === "prompt-weight-overemphasis"));
  assert.ok(stacked.some((a) => a.id === "prompt-weight-stacking" && a.severity === "tip"));
});

test("flags viewer-relative direction and unmirrored positive negations", () => {
  const flagged = analyzeCharacterCraft({
    profile: cleanProfile({
      identity:
        "Adult scout with pointed fox ears, a braid on the viewer's right, no fox tail, {expression}.",
      negative: "blurry, bad anatomy, deformed hands, extra limbs, cropped feet",
    }),
  });
  assert.ok(flagged.some((a) => a.id === "viewer-relative-direction" && a.severity === "warn"));
  assert.ok(flagged.some((a) => a.id === "negative-clause-in-positive" && a.severity === "warn"));
  assert.ok(flagged.some((a) => a.id === "missing-anti-prior-negatives" && a.severity === "tip"));

  // Once mirrored in negative and switched to anatomical phrasing, warnings clear.
  const fixed = analyzeCharacterCraft({
    profile: cleanProfile({
      identity:
        "Adult scout with pointed fox ears, a braid beside her left cheek, no fox tail, {expression}.",
      negative:
        "blurry, bad anatomy, deformed hands, extra limbs, cropped feet, fox tail, extra tails, animal muzzle",
    }),
  });
  assert.ok(!fixed.some((a) => a.id === "viewer-relative-direction"));
  assert.ok(!fixed.some((a) => a.id === "negative-clause-in-positive"));
  assert.ok(!fixed.some((a) => a.id === "missing-anti-prior-negatives"));
});

test("flags removable gear in identity while ignoring explicit 'no cloak'", () => {
  const leaky = analyzeCharacterCraft({
    profile: cleanProfile({
      identity:
        "Adult ranger wearing a hooded cloak and carrying a steel sword, {expression}.",
    }),
  });
  assert.ok(leaky.some((a) => a.id === "removable-gear-in-identity" && a.severity === "warn"));

  const negated = analyzeCharacterCraft({
    profile: cleanProfile({
      identity: "Adult ranger with calm gaze, no cloak, no sword, {expression}.",
      negative:
        "blurry, bad anatomy, deformed hands, extra limbs, cropped feet, cloak, sword",
    }),
  });
  assert.ok(!negated.some((a) => a.id === "removable-gear-in-identity"));
});

test("flags single wardrobe, busy pre-anchor outfit, and <3 seeds", () => {
  const advisories = analyzeCharacterCraft(
    {
      profile: cleanProfile({
        wardrobes: { W01: "Heavy hooded cloak and brushed steel breastplate." },
      }),
      axes: { preset: ["P01"], neutral: [true], wardrobe: ["W01"] },
      seeds: [101, 102],
    },
    { hasApprovedReference: false },
  );
  assert.ok(advisories.some((a) => a.id === "single-wardrobe-only" && a.severity === "tip"));
  assert.ok(advisories.some((a) => a.id === "busy-anchor-wardrobe" && a.severity === "tip"));
  assert.ok(advisories.some((a) => a.id === "single-seed-screening" && a.severity === "warn"));

  // Approving a reference clears busy-anchor-wardrobe.
  const afterApproval = analyzeCharacterCraft(
    {
      profile: cleanProfile({
        wardrobes: { W01: "Heavy hooded cloak and brushed steel breastplate." },
      }),
      axes: { preset: ["P01"], neutral: [true], wardrobe: ["W01"] },
      seeds: [101, 102, 103],
    },
    { hasApprovedReference: true },
  );
  assert.ok(!afterApproval.some((a) => a.id === "busy-anchor-wardrobe"));
  assert.ok(!afterApproval.some((a) => a.id === "single-seed-screening"));
});

test("flags airborne pose without support-suppression negatives and full-body without margin cues", () => {
  const airborne = analyzeCharacterCraft({
    profile: cleanProfile({
      negative: "blurry, bad anatomy, deformed hands, extra limbs, cropped feet",
    }),
    axes: {
      preset: ["P01"],
      neutral: [false],
      wardrobe: ["W01"],
      POSE: ["Dynamic midair sideways leap with one knee tucked and arms spread."],
    },
    seeds: [101, 102, 103],
  });
  assert.ok(
    airborne.some(
      (a) => a.id === "airborne-without-support-negatives" && a.severity === "warn",
    ),
  );

  const airborneFixed = analyzeCharacterCraft({
    profile: cleanProfile({
      negative:
        "blurry, bad anatomy, deformed hands, extra limbs, cropped feet, standing on rock, boulder, pedestal, leaning on tree",
    }),
    axes: {
      preset: ["P01"],
      neutral: [false],
      wardrobe: ["W01"],
      POSE: ["Dynamic midair sideways leap with one knee tucked and arms spread."],
    },
    seeds: [101, 102, 103],
  });
  assert.ok(
    !airborneFixed.some((a) => a.id === "airborne-without-support-negatives"),
  );

  const croppedRisk = analyzeCharacterCraft({
    profile: cleanProfile({
      neutralPose: "Standing upright facing forward, relaxed posture.",
      negative: "blurry, bad anatomy, deformed hands, extra limbs",
      fields: {
        EQUIPMENT: "Empty hands.",
        SETTING: "Stone hall.",
        COMPOSITION: "Full-body vertical portrait.",
      },
    }),
    axes: { preset: ["P01"], neutral: [true], wardrobe: ["W01"] },
    seeds: [101, 102, 103],
  });
  assert.ok(croppedRisk.some((a) => a.id === "full-body-margin-cue" && a.severity === "tip"));
});

test("flags er_sde sampler and conditioning pitfalls without blocking", () => {
  const erTemplate = sampleTemplate(); // uses er_sde
  const singleStage = analyzeCharacterCraft({
    profile: cleanProfile(),
    template: erTemplate,
    seeds: [101, 102, 103],
  });
  assert.ok(singleStage.some((a) => a.id === "er-sde-sampler" && a.severity === "tip"));

  const hybridCond = analyzeCharacterCraft({
    profile: cleanProfile(),
    template: erTemplate,
    seeds: [101, 102, 103],
    conditioning: { mode: "hybrid", guidance: 4.5 },
  });
  assert.ok(hybridCond.some((a) => a.id === "er-sde-sampler" && a.severity === "warn"));
  assert.ok(hybridCond.some((a) => a.id === "high-reference-guidance" && a.severity === "warn"));
  assert.ok(hybridCond.some((a) => a.id === "hybrid-2d-pose-caution" && a.severity === "warn"));

  const wideCrop = analyzeCharacterCraft({
    profile: cleanProfile(),
    template: eulerTemplate(),
    seeds: [101, 102, 103],
    conditioning: { mode: "upper", guidance: 2.5 },
  });
  assert.ok(
    wideCrop.some((a) => a.id === "wide-reference-crop-leakage" && a.severity === "warn"),
  );
  assert.ok(!wideCrop.some((a) => a.id === "high-reference-guidance"));
});

test("runs.mjs preview returns advisories and never blocks save or start", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "station-craft-test-"));
  const output = join(dir, "output");
  const prevCwd = process.cwd();
  mkdirSync(join(dir, ".station", "renders"), { recursive: true });
  mkdirSync(output, { recursive: true });
  for (const name of ["src", "dist", "package.json"]) {
    symlinkSync(resolve(name), join(dir, name));
  }
  const db = new DatabaseSync(join(dir, ".station", "jobs.sqlite"));
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,snapshot TEXT,host TEXT,root TEXT,status TEXT,promptId TEXT,error TEXT,checkedAt TEXT);
    CREATE TABLE IF NOT EXISTS outputs(id TEXT PRIMARY KEY,job TEXT,node TEXT,filename TEXT,subfolder TEXT);
  `);
  process.chdir(dir);
  t.after(() => {
    process.chdir(prevCwd);
    try {
      db.close();
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  });

  const manager = runs({
    db,
    root: output,
    upstream: "http://127.0.0.1:8188",
    get: async () => ({}),
    api: async () => ({ ok: true }),
    catalog: { check: async () => ({ issues: [], versions: {}, hashes: {} }) },
    submit: async () => {},
    original: async () => ({ bytes: png1x1 }),
    inspect: async () => JSON.stringify({ width: 1, height: 1 }),
    seed: sampleSeed(),
  });

  const riskyConfig = {
    profile: cleanProfile({
      name: "Advisory Hero",
      identity:
        "Scout with (braid:1.4) on the viewer's right, wearing a hooded cloak, no tail, {expression}.",
      negative: "blurry, bad anatomy, extra limbs",
    }),
    template: sampleTemplate(),
    axes: { preset: ["P01"], neutral: [true], wardrobe: ["W01"] },
    seeds: [999],
  };

  const preview = await manager.action({
    op: "preview",
    id: randomUUID(),
    config: riskyConfig,
  });
  assert.equal(preview.plans.length, 1);
  assert.ok(Array.isArray(preview.warnings));
  const ids = preview.warnings.map((w) => w.id);
  assert.ok(ids.includes("prompt-weight-overemphasis"));
  assert.ok(ids.includes("viewer-relative-direction"));
  assert.ok(ids.includes("removable-gear-in-identity"));
  assert.ok(ids.includes("negative-clause-in-positive"));
  assert.ok(ids.includes("single-seed-screening"));
  assert.ok(ids.includes("er-sde-sampler"));

  // Warnings must NEVER block saving or starting a run.
  const saveKey = randomUUID();
  const savedResult = await manager.action({
    op: "save",
    id: saveKey,
    config: riskyConfig,
  });
  assert.equal(savedResult, saveKey);
  assert.ok(
    manager
      .list()
      .revisions.some(
        (r) => r.kind === "profile" && r.value?.name === "Advisory Hero",
      ),
  );

  const runId = randomUUID();
  const startedId = await manager.action({
    op: "start",
    id: runId,
    config: riskyConfig,
  });
  assert.equal(startedId, runId);
});
