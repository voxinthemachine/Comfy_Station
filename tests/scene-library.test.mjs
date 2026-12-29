import test from "node:test";
import assert from "node:assert/strict";
import {
  SCENE_SLOTS,
  SCENE_LIBRARY,
  HOLIDAY_SCENE_PACKS,
  listSceneCategories,
  filterSceneItems,
  listHolidayPacks,
  getHolidayPack,
  appendUniqueLine,
  applyHolidayPackToState,
} from "../dist/scene-library.mjs";
import {
  compileCharacterProfile,
  buildCreatorSceneConfig,
} from "../dist/creator-prompt.mjs";
import { matrix, starterTemplate } from "../src/characters.mjs";

const GENDERED_PRONOUN_RE = /\b(?:he|she|him|his|her|hers|himself|herself)\b/i;

const MIN_COUNTS = {
  wardrobe: 28,
  pose: 24,
  props: 24,
  setting: 28,
  lighting: 16,
  expression: 12,
};

test("SCENE_LIBRARY covers all 6 slots with unique IDs, rich counts, and valid metadata", () => {
  const seenIds = new Set();
  for (const [slot, minCount] of Object.entries(MIN_COUNTS)) {
    assert.ok(SCENE_SLOTS[slot], `Missing SCENE_SLOTS metadata for ${slot}`);
    const items = SCENE_LIBRARY[slot];
    assert.ok(Array.isArray(items), `Missing items array for ${slot}`);
    assert.ok(
      items.length >= minCount,
      `Slot ${slot} has ${items.length} items, expected >= ${minCount}`,
    );
    const categories = listSceneCategories(slot);
    assert.ok(categories.length >= 4, `Slot ${slot} needs >= 4 categories`);
    for (const item of items) {
      assert.ok(item.id && !seenIds.has(item.id), `Duplicate or missing ID: ${item.id}`);
      seenIds.add(item.id);
      assert.ok(typeof item.label === "string" && item.label.trim().length > 0);
      assert.ok(typeof item.category === "string" && categories.includes(item.category));
      assert.ok(Array.isArray(item.tags) && item.tags.length >= 2);
      assert.ok(typeof item.prompt === "string" && item.prompt.trim().length > 5);
    }
  }
});

test("all scene library prompts and holiday packs are pronoun-neutral", () => {
  for (const [slot, items] of Object.entries(SCENE_LIBRARY)) {
    for (const item of items) {
      assert.doesNotMatch(
        item.prompt,
        GENDERED_PRONOUN_RE,
        `Gendered pronoun found in ${slot}/${item.id}: ${item.prompt}`,
      );
    }
  }
  for (const pack of HOLIDAY_SCENE_PACKS) {
    assert.doesNotMatch(
      pack.tagline,
      GENDERED_PRONOUN_RE,
      `Gendered pronoun in pack ${pack.id} tagline`,
    );
    for (const outfit of pack.outfits) {
      assert.doesNotMatch(
        outfit.prompt,
        GENDERED_PRONOUN_RE,
        `Gendered pronoun in pack ${pack.id} outfit ${outfit.id}`,
      );
    }
    for (const field of ["setting", "props", "lighting", "pose", "expression"]) {
      assert.doesNotMatch(
        pack[field],
        GENDERED_PRONOUN_RE,
        `Gendered pronoun in pack ${pack.id} ${field}: ${pack[field]}`,
      );
    }
  }
});

test("filterSceneItems filters accurately by category and keyword query", () => {
  const holidayWardrobes = filterSceneItems("wardrobe", {
    category: "Holiday",
  });
  assert.ok(holidayWardrobes.length >= 6);
  assert.ok(holidayWardrobes.every((i) => i.category === "Holiday"));

  const lanternMatches = filterSceneItems("props", { query: "LANTERN" });
  assert.ok(lanternMatches.length >= 2);
  assert.ok(
    lanternMatches.some((i) => i.id === "pr_fantasy_lantern") &&
      lanternMatches.some((i) => i.id === "pr_holiday_paper_lantern"),
  );

  const empty = filterSceneItems("setting", {
    category: "Sci-Fi",
    query: "jack-o-lantern",
  });
  assert.equal(empty.length, 0);
});

test("appendUniqueLine appends cleanly and deduplicates case-insensitively", () => {
  assert.equal(appendUniqueLine("", "First line"), "First line");
  assert.equal(
    appendUniqueLine("First line", "Second line"),
    "First line\nSecond line",
  );
  assert.equal(
    appendUniqueLine("First line\nSecond line", "first line"),
    "First line\nSecond line",
  );
  assert.equal(
    appendUniqueLine("First line  \n\n  ", "  Second line "),
    "First line\nSecond line",
  );
});

test("applyHolidayPackToState respects selective slot toggles and outfit variants", () => {
  const halloween = getHolidayPack("halloween");
  assert.ok(halloween);
  assert.equal(listHolidayPacks().length, 10);

  const { patch, appliedSlots } = applyHolidayPackToState(
    halloween,
    { setting: "Old setting", outfit: "Original outfit" },
    {
      outfitVariantIndex: 1,
      applyOutfit: false,
      applySetting: true,
      applyProps: true,
      applyLighting: true,
      applyPose: false,
      applyExpression: true,
      neutralizeStyleBias: true,
    },
  );
  assert.deepEqual(appliedSlots, ["setting", "props", "lighting", "expression"]);
  assert.equal(patch.outfit, undefined);
  assert.equal(patch.pose, undefined);
  assert.equal(patch.setting, halloween.setting);
  assert.equal(patch.props, halloween.props);
  assert.equal(patch.lighting, halloween.lighting);
  assert.equal(patch.expression, halloween.expression);
  assert.equal(patch.neutralizeStyleBias, true);

  const withOutfit = applyHolidayPackToState(
    halloween,
    {},
    { outfitVariantIndex: 2, applyOutfit: true, applySetting: false, applyProps: false, applyLighting: false },
  );
  assert.equal(withOutfit.patch.outfit, halloween.outfits[2].prompt);
  assert.equal(withOutfit.patch.setting, undefined);
});

test("all 10 HOLIDAY_SCENE_PACKS have >= 2 outfits and compile cleanly through buildCreatorSceneConfig + matrix()", () => {
  assert.equal(HOLIDAY_SCENE_PACKS.length, 10);
  const profile = compileCharacterProfile({
    name: "Test Adventurer",
    stylePreset: "anime_2d",
    who: "Adult traveler, athletic build",
    face: "Warm skin, clear amber eyes",
    hair: "Wavy chestnut hair",
    wardrobe: "Navy travel jacket and dark trousers.",
    setting: "Stone courtyard.",
  });
  const template = structuredClone(starterTemplate);

  for (let i = 0; i < HOLIDAY_SCENE_PACKS.length; i++) {
    const pack = HOLIDAY_SCENE_PACKS[i];
    assert.ok(
      pack.outfits.length >= 2,
      `Pack ${pack.id} must have >= 2 outfit variants`,
    );
    const { patch } = applyHolidayPackToState(
      pack,
      {},
      {
        outfitVariantIndex: 0,
        applyOutfit: true,
        applySetting: true,
        applyProps: true,
        applyLighting: true,
        applyPose: true,
        applyExpression: true,
        neutralizeStyleBias: true,
      },
    );
    const cfg = buildCreatorSceneConfig({
      profile,
      template,
      scene: {
        outfitMode: "custom",
        customOutfits: patch.outfit,
        poseMode: "custom",
        customPoses: patch.pose,
        props: patch.props,
        expression: patch.expression,
        setting: patch.setting,
        lightingMode: "custom",
        customLighting: patch.lighting,
        framingMode: "full_body",
        neutralizeStyleBias: true,
        seeds: String(2000 + i),
      },
    });
    const plans = matrix(
      cfg,
      `00000000-0000-0000-0000-${String(i + 1).padStart(12, "0")}`,
    );
    assert.equal(plans.length, 1);
    assert.ok(!plans[0].positive.includes("{expression}"));
    assert.ok(plans[0].positive.includes(pack.setting));
    assert.ok(plans[0].positive.includes(pack.props));
    assert.ok(plans[0].positive.includes(pack.outfits[0].prompt));
  }
});
