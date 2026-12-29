import test from "node:test";
import assert from "node:assert/strict";
import {
  FIELD_META,
  NEUTRAL_EQUIPMENT,
  describeField,
  summarizeSnippet,
  splitLines,
  parseSeedInput,
  nextModuleKey,
  sanitizeModuleKey,
  addSavedWardrobe,
  addSavedPreset,
  updateDefaultSetting,
  buildQuickSceneConfig,
  detectLightingConflict,
  stripStyleWorldBias,
  composeQuickPromptPreview,
  quickStateFromRun,
  estimateJobCount,
  describeRunVariation,
} from "../dist/character-scene.mjs";
import { analyzeCharacterCraft } from "../dist/character-craft.mjs";
import { matrix, starterProfile, starterTemplate } from "../src/characters.mjs";

test("buildQuickSceneConfig produces a 1-job text run without mutating saved profile", () => {
  const profile = structuredClone(starterProfile);
  const template = structuredClone(starterTemplate);
  const cfg = buildQuickSceneConfig({
    profile,
    template,
    state: {
      outfitMode: "W01",
      poseMode: "neutral",
      expression: profile.presets.P01.expression,
      fields: { SETTING: profile.fields.SETTING },
      seeds: "987654321",
    },
  });
  assert.deepEqual(cfg.profile, profile);
  assert.deepEqual(cfg.axes, {
    preset: ["P01"],
    neutral: [true],
    wardrobe: ["W01"],
  });
  assert.deepEqual(cfg.seeds, [987654321]);
  const plans = matrix(cfg, "00000000-0000-0000-0000-000000000001");
  assert.equal(plans.length, 1);
  assert.ok(plans[0].positive.includes(profile.wardrobes.W01));
  assert.ok(plans[0].positive.includes(NEUTRAL_EQUIPMENT));
});

test("buildQuickSceneConfig supports multi-line custom outfits, poses, and settings via axes", () => {
  const profile = structuredClone(starterProfile);
  const template = structuredClone(starterTemplate);
  const cfg = buildQuickSceneConfig({
    profile,
    template,
    state: {
      outfitMode: "custom",
      customOutfits:
        "Crimson velvet tavern dress, laced boots\nForest green ranger tunic, dark trousers\nCrimson velvet tavern dress, laced boots",
      poseMode: "custom",
      customPoses:
        "Leaning against a wooden railing\nStriding across a cobblestone plaza",
      expression: "bright amused grin",
      fields: {
        SETTING: "Lantern-lit harbor pier at dusk\nSunlit mountain overlook",
        LIGHTING: "Warm golden hour rim light",
      },
      seeds: "42",
    },
  });
  // Profile stays completely untouched (important for approved reference parity)
  assert.deepEqual(cfg.profile, profile);
  assert.equal(cfg.axes.WARDROBE.length, 2); // duplicate line deduplicated cleanly
  assert.equal(cfg.axes.POSE.length, 2);
  assert.equal(cfg.axes.SETTING.length, 2);
  assert.deepEqual(cfg.axes.expression, ["bright amused grin"]);
  assert.deepEqual(cfg.axes.LIGHTING, ["Warm golden hour rim light"]);

  const est = estimateJobCount(cfg.axes, cfg.seeds);
  assert.equal(est.total, 8);
  assert.equal(est.overLimit, false);
  assert.match(est.summary, /8 jobs/);

  const plans = matrix(cfg, "00000000-0000-0000-0000-000000000002");
  assert.equal(plans.length, 8);
  assert.ok(plans[0].positive.includes("Crimson velvet tavern dress"));
  assert.ok(plans[0].positive.includes("Leaning against a wooden railing"));
  assert.ok(plans[0].positive.includes("bright amused grin"));
  assert.ok(plans[0].positive.includes("Lantern-lit harbor pier at dusk"));
  assert.ok(plans[0].positive.includes("Warm golden hour rim light"));
});

test("buildQuickSceneConfig validates missing custom text and invalid seeds", () => {
  const profile = structuredClone(starterProfile);
  const template = structuredClone(starterTemplate);
  assert.throws(
    () =>
      buildQuickSceneConfig({
        profile,
        template,
        state: { outfitMode: "custom", customOutfits: "   ", poseMode: "neutral", seeds: "1" },
      }),
    /custom outfit/i,
  );
  assert.throws(
    () =>
      buildQuickSceneConfig({
        profile,
        template,
        state: { outfitMode: "W00", poseMode: "custom", customPoses: "", seeds: "1" },
      }),
    /custom pose/i,
  );
  assert.throws(
    () =>
      buildQuickSceneConfig({
        profile,
        template,
        state: { outfitMode: "W00", poseMode: "neutral", seeds: "abc" },
      }),
    /Invalid seed/i,
  );
});

test("parseSeedInput handles single, comma-separated, duplicates, and invalid inputs", () => {
  assert.deepEqual(parseSeedInput("123, 456, 789"), {
    seeds: [123, 456, 789],
    error: null,
  });
  assert.match(parseSeedInput("").error, /at least one seed/i);
  assert.match(parseSeedInput("10, 10").error, /Duplicate seed/i);
  assert.match(parseSeedInput("-5").error, /Invalid seed/i);
});

test("nextModuleKey, sanitizeModuleKey, and immutable save helpers work cleanly", () => {
  assert.equal(nextModuleKey(starterProfile.wardrobes, "W"), "W03");
  assert.equal(nextModuleKey(starterProfile.presets, "P"), "P03");
  assert.throws(() => sanitizeModuleKey("bad.key", {}), /dots/i);
  assert.throws(() => sanitizeModuleKey("W00", starterProfile.wardrobes), /already exists/i);

  const orig = structuredClone(starterProfile);
  const { profile: withOutfit, key: oKey } = addSavedWardrobe(
    orig,
    "Tavern",
    "Warm wool cloak and traveler boots.",
  );
  assert.equal(oKey, "Tavern");
  assert.equal(withOutfit.wardrobes.Tavern, "Warm wool cloak and traveler boots.");
  assert.equal(orig.wardrobes.Tavern, undefined);

  const { profile: withPreset, key: pKey } = addSavedPreset(orig, "P03", {
    pose: "Sitting on a low stone wall.",
    expression: "relaxed smile",
  });
  assert.equal(pKey, "P03");
  assert.deepEqual(withPreset.presets.P03, {
    pose: "Sitting on a low stone wall.",
    expression: "relaxed smile",
  });
  assert.equal(orig.presets.P03, undefined);

  const { profile: withSetting } = updateDefaultSetting(
    orig,
    "Lantern-lit harbor pier.",
  );
  assert.equal(withSetting.fields.SETTING, "Lantern-lit harbor pier.");
  assert.notEqual(orig.fields.SETTING, "Lantern-lit harbor pier.");
});

test("describeField, summarizeSnippet, splitLines, and describeRunVariation return readable copy", () => {
  assert.equal(describeField("fields.SETTING").label, FIELD_META["fields.SETTING"].label);
  assert.ok(describeField("fields.SETTING").tip.length > 20);
  assert.equal(describeField("WARDROBE", "axis").label, FIELD_META["axis.WARDROBE"].label);
  assert.equal(describeField("WEATHER", "quick").label, "Weather");
  assert.equal(splitLines(" A \n\n B \n A ").length, 2);
  assert.ok(summarizeSnippet("One two three four five six seven eight nine ten", 24).endsWith("…"));

  const v = describeRunVariation({
    choice: {
      wardrobe: "W00",
      WARDROBE: "Crimson velvet tavern dress",
      POSE: "Leaning on a rail",
      SETTING: "Stone harbor",
    },
  });
  assert.match(v.title, /Custom outfit · Crimson velvet tavern dress/);
  assert.match(v.details, /Pose: Leaning on a rail/);
  assert.match(v.details, /Setting: Stone harbor/);
});

test("analyzeCharacterCraft inspects custom WARDROBE overrides in Quick Scene drafts", () => {
  const advisories = analyzeCharacterCraft(
    {
      profile: starterProfile,
      template: starterTemplate,
      axes: {
        preset: ["P01"],
        neutral: [true],
        wardrobe: ["W00"],
        WARDROBE: ["Heavy hooded cloak with steel sword and shield"],
      },
      seeds: [1, 2, 3],
    },
    { hasApprovedReference: false },
  );
  assert.ok(advisories.some((a) => a.id === "busy-anchor-wardrobe"));
});

test("omittedFields removes conflicting LIGHTING/COMPOSITION from positive prompt and matches live preview", () => {
  const profile = structuredClone(starterProfile);
  profile.fields.LIGHTING =
    "Soft dappled spring daylight, warm copper hues against cool green forest shadows.";
  profile.fields.COMPOSITION =
    "Vertical portrait, dynamic near-full-body view from a slightly low angle.";
  const template = structuredClone(starterTemplate);

  // Changing setting to Dungeon while default forest lighting is active triggers conflict detection
  const conflict = detectLightingConflict(profile, {
    fields: { SETTING: "Dungeon", LIGHTING: profile.fields.LIGHTING },
    omittedFields: [],
  });
  assert.ok(conflict && /spring|daylight|forest/i.test(conflict.matched));

  // Omitting lighting clears conflict and strips LIGHTING/COMPOSITION from resolved positive prompt
  const noConflict = detectLightingConflict(profile, {
    fields: { SETTING: "Dungeon", LIGHTING: profile.fields.LIGHTING },
    omittedFields: ["LIGHTING"],
  });
  assert.equal(noConflict, null);

  const cfg = buildQuickSceneConfig({
    profile,
    template,
    state: {
      outfitMode: "custom",
      customOutfits: "Black velvet evening gown",
      poseMode: "custom",
      customPoses: "Hands on hips looking down at camera",
      expression: "confident half smile",
      fields: {
        SETTING: "Torch-lit stone dungeon",
        LIGHTING: profile.fields.LIGHTING,
        COMPOSITION: profile.fields.COMPOSITION,
      },
      omittedFields: ["LIGHTING", "COMPOSITION"],
      style: "Clean 2D anime illustration, crisp ink lines.",
      seeds: "2312177414",
    },
  });
  assert.deepEqual(cfg.axes.LIGHTING, [""]);
  assert.deepEqual(cfg.axes.COMPOSITION, [""]);
  assert.deepEqual(cfg.axes.style, ["Clean 2D anime illustration, crisp ink lines."]);

  const plans = matrix(cfg, "00000000-0000-0000-0000-000000000009");
  assert.equal(plans.length, 1);
  assert.ok(!plans[0].positive.includes("LIGHTING:"));
  assert.ok(!plans[0].positive.includes("COMPOSITION:"));
  assert.ok(!plans[0].positive.includes("forest shadows"));
  assert.ok(plans[0].positive.includes("SETTING: Torch-lit stone dungeon"));
  assert.ok(plans[0].positive.includes("Clean 2D anime illustration, crisp ink lines."));

  // Live preview helper matches resolveCell/matrix output byte-for-byte
  const live = composeQuickPromptPreview(cfg);
  assert.equal(live.positive, plans[0].positive);
  assert.equal(live.negative, plans[0].negative);

  // Round-trip quickStateFromRun reconstructs exact Quick Scene state
  const fakeRun = {
    id: "run-1234",
    config: { ...cfg, profileId: 5, templateId: 1 },
    cells: [{ n: 0, plan: plans[0] }],
  };
  const roundTrip = quickStateFromRun(fakeRun, 0);
  assert.equal(roundTrip.profileId, 5);
  assert.equal(roundTrip.state.outfitMode, "custom");
  assert.equal(roundTrip.state.customOutfits, "Black velvet evening gown");
  assert.equal(roundTrip.state.poseMode, "custom");
  assert.equal(roundTrip.state.customPoses, "Hands on hips looking down at camera");
  assert.equal(roundTrip.state.expression, "confident half smile");
  assert.equal(roundTrip.state.fields.SETTING, "Torch-lit stone dungeon");
  assert.deepEqual(roundTrip.state.omittedFields.sort(), ["COMPOSITION", "LIGHTING"]);
  assert.equal(roundTrip.state.style, "Clean 2D anime illustration, crisp ink lines.");
  assert.equal(roundTrip.state.seeds, "2312177414");

  const rebuilt = buildQuickSceneConfig({
    profile,
    template,
    state: roundTrip.state,
  });
  assert.deepEqual(rebuilt.axes, cfg.axes);
  assert.deepEqual(rebuilt.seeds, cfg.seeds);
});

test("stripStyleWorldBias removes medieval/natural-light background bias while keeping core art style", () => {
  const raw =
    "Original hand-drawn 2D Japanese fantasy anime key visual, crisp cel shading, delicately drawn leather and metal details, restrained paper texture. Rich harmonious colors, beautiful hand-painted watercolor/gouache fantasy backgrounds, atmospheric depth and soft natural light. Rustic medieval fantasy world, lively adventure tone. Fully illustrated, not photorealistic.";
  const cleaned = stripStyleWorldBias(raw);
  assert.ok(cleaned.includes("Original hand-drawn 2D Japanese fantasy anime key visual"));
  assert.ok(cleaned.includes("crisp cel shading"));
  assert.ok(cleaned.includes("Fully illustrated, not photorealistic."));
  assert.ok(!/rustic medieval/i.test(cleaned));
  assert.ok(!/adventure tone/i.test(cleaned));
  assert.ok(!/soft natural light/i.test(cleaned));
  assert.ok(!/leather and metal/i.test(cleaned));
});
