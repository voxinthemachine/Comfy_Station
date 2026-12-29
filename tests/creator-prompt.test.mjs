import test from "node:test";
import assert from "node:assert/strict";
import {
  STYLE_PRESETS,
  getStylePreset,
  compileCharacterProfile,
  characterInitials,
  buildCharacterRosterCards,
  buildCreatorSceneConfig,
  buildFreeformGraph,
  extractFreeformDraft,
  FREEFORM_ASPECT_PRESETS,
  generateSeedList,
  shortPillLabel,
} from "../dist/creator-prompt.mjs";
import { defaultsFor } from "../dist/recipe.mjs";
import { matrix, starterProfile, starterTemplate } from "../src/characters.mjs";

test("compileCharacterProfile inserts {expression}, compiles auto anti-prior negatives, and builds valid matrix plans", () => {
  const profile = compileCharacterProfile({
    name: "Silver Ranger",
    stylePreset: "anime_2d",
    who: "Adult female ranger in her late twenties, tall athletic build",
    face: "Warm fair skin, bright amber eyes, confident gaze",
    hair: "Short wavy silver hair with side bangs",
    features: "Pointed fox ears, fine freckles, no glasses",
    avoid: "hats, extra jewelry",
    wardrobe: "Navy travel cloak, cream tunic, dark trousers, leather boots.",
    secondWardrobe: "Charcoal knit sweater, tailored pants, ankle boots.",
    setting: "Quiet sunlit courtyard with stone arches.",
  });

  assert.equal(profile.name, "Silver Ranger");
  assert.ok(profile.identity.includes("{expression}"));
  assert.ok(profile.identity.includes("Pointed fox ears"));
  assert.ok(profile.style.includes("2D anime"));
  // Auto-mirrored "no glasses", user "hats", and species anti-prior "animal tail" / "animal muzzle"
  assert.match(profile.negative, /glasses/i);
  assert.match(profile.negative, /hats/i);
  assert.match(profile.negative, /animal tail/i);
  assert.match(profile.negative, /cropped feet/i);
  assert.equal(Object.keys(profile.wardrobes).length, 2);
  assert.ok(profile.fields.LIGHTING.includes("matching the setting"));

  // Must produce valid ComfyUI plans through the real backend matrix()
  const plans = matrix(
    {
      profile,
      template: structuredClone(starterTemplate),
      axes: { preset: ["P01"], neutral: [true], wardrobe: ["W01", "W02"] },
      seeds: [101],
    },
    "00000000-0000-0000-0000-000000000010",
  );
  assert.equal(plans.length, 2);
  assert.ok(plans[0].positive.includes("calm confident smile"));
  assert.ok(!plans[0].positive.includes("{expression}"));
});

test("compileCharacterProfile validates required fields and respects custom style", () => {
  assert.throws(() => compileCharacterProfile({ name: "" }), /character name/i);
  assert.throws(
    () =>
      compileCharacterProfile({
        name: "Test",
        stylePreset: "custom",
        customStyle: "",
        who: "Adult traveler",
        wardrobe: "Tunic",
        setting: "Forest",
      }),
    /art style/i,
  );
  assert.throws(
    () =>
      compileCharacterProfile({
        name: "Test",
        stylePreset: "painterly",
        wardrobe: "Tunic",
        setting: "Forest",
      }),
    /appearance/i,
  );

  const custom = compileCharacterProfile({
    name: "Ink Mage",
    stylePreset: "custom",
    customStyle: "Sumi-e ink wash painting on textured rice paper.",
    who: "Adult scholar",
    wardrobe: "Simple dark robes.",
    setting: "Quiet study.",
  });
  assert.equal(custom.style, "Sumi-e ink wash painting on textured rice paper.");
  assert.equal(getStylePreset("unknown").id, STYLE_PRESETS[0].id);
});

test("compileCharacterProfile does not suppress tails when user explicitly asks for a fluffy tail", () => {
  const profile = compileCharacterProfile({
    name: "Kitsune Bard",
    stylePreset: "anime_2d",
    who: "Adult bard",
    features: "Pointed fox ears and a fluffy tail",
    wardrobe: "Silk travel coat.",
    setting: "Lantern-lit inn.",
  });
  assert.ok(!/animal tail/i.test(profile.negative));
});

test("buildCharacterRosterCards resolves approved portraits, latest renders, and monogram fallbacks", () => {
  const library = {
    revisions: [
      {
        kind: "profile",
        id: 1,
        value: {
          name: "Crimson Scout",
          identity: "Adult scout with {expression}.",
          fields: { SETTING: "Spring woodland." },
          wardrobes: { W00: "Armor", W01: "Tunic" },
          presets: { P01: { pose: "Standing", expression: "smile" } },
        },
      },
      {
        kind: "profile",
        id: 2,
        value: {
          name: "Silver Ranger",
          identity: "Adult scout with {expression}.",
          fields: { SETTING: "Harbor pier." },
          wardrobes: { W01: "Coat" },
          presets: { P01: { pose: "Standing", expression: "calm" } },
        },
      },
      {
        kind: "profile",
        id: 3,
        value: {
          name: "Aria",
          identity: "Adult mage with {expression}.",
          fields: { SETTING: "Library." },
          wardrobes: { W01: "Robes" },
          presets: { P01: { pose: "Standing", expression: "calm" } },
        },
      },
    ],
    characters: [
      { key: "crimson scout", name: "Crimson Scout", defaultRevision: 1, revisionIds: [1], runCount: 5 },
      { key: "silver ranger", name: "Silver Ranger", defaultRevision: 2, revisionIds: [2], runCount: 1 },
      { key: "aria", name: "Aria", defaultRevision: 3, revisionIds: [3], runCount: 0 },
    ],
    approvals: [{ profile: 1, job: "job-approved-1" }],
  };
  const references = [{ profileId: 2, name: "Silver Ranger", job: "job-latest-2" }];

  const cards = buildCharacterRosterCards(library, references);
  assert.equal(cards.length, 3);
  assert.equal(cards[0].portraitKind, "approved");
  assert.equal(cards[0].portraitUrl, "/api/characters/job-approved-1/image");
  assert.equal(cards[0].initials, "CS");

  assert.equal(cards[1].portraitKind, "latest");
  assert.equal(cards[1].portraitUrl, "/api/characters/job-latest-2/image");
  assert.equal(cards[1].initials, "SR");

  assert.equal(cards[2].portraitKind, "none");
  assert.equal(cards[2].portraitUrl, null);
  assert.equal(cards[2].initials, "AR");
  assert.equal(characterInitials("Solo"), "SO");
});

test("buildCreatorSceneConfig compiles framing, match_setting lighting omission, props, and neutralized style", () => {
  const profile = structuredClone(starterProfile);
  profile.style =
    "Original 2D anime illustration, crisp cel shading. Rustic medieval fantasy world, lively adventure tone.";
  profile.fields.LIGHTING = "Soft spring daylight with cool green forest shadows.";
  profile.fields.COMPOSITION = "Default composition.";

  const seeds = generateSeedList(2);
  assert.equal(seeds.length, 2);
  assert.notEqual(seeds[0], seeds[1]);

  const cfg = buildCreatorSceneConfig({
    profile,
    template: structuredClone(starterTemplate),
    scene: {
      outfitMode: "custom",
      customOutfits: "Black velvet evening dress",
      poseMode: "custom",
      customPoses: "Hands on hips looking down at camera",
      props: "glowing silver lantern",
      expression: "playful mischievous smirk",
      setting: "Torch-lit underground stone dungeon",
      lightingMode: "match_setting",
      framingMode: "waist_up",
      neutralizeStyleBias: true,
      seeds: seeds.join(", "),
    },
  });

  const plans = matrix(cfg, "00000000-0000-0000-0000-000000000011");
  assert.equal(plans.length, 2);
  assert.ok(plans[0].positive.includes("Black velvet evening dress"));
  assert.ok(plans[0].positive.includes("glowing silver lantern"));
  assert.ok(plans[0].positive.includes("Torch-lit underground stone dungeon"));
  assert.ok(plans[0].positive.includes("Waist-up medium portrait shot"));
  assert.ok(!plans[0].positive.includes("LIGHTING:"));
  assert.ok(!plans[0].positive.includes("forest shadows"));
  assert.ok(!plans[0].positive.includes("Rustic medieval fantasy world"));
  assert.ok(plans[0].positive.includes("Original 2D anime illustration"));
});

test("buildFreeformGraph compiles separate and checkpoint recipes without throwing", () => {
  const prompt =
    "White skinned male, dark brown semi-short hair, cropped beard nicely manicured,Smiling professionally at camera, business conference room, business suit, white collared shirt underneath, tie, Relaxed pose, slightly smiling";
  const negative =
    "blurry, low quality, bad anatomy, deformed hands, text, watermark";

  const separateGraph = {
    1: {
      class_type: "UNETLoader",
      inputs: { unet_name: "anima-smoke.safetensors", weight_dtype: "default" },
    },
    2: {
      class_type: "CLIPLoader",
      inputs: { clip_name: "qwen_smoke.safetensors", type: "qwen_image" },
    },
    3: { class_type: "VAELoader", inputs: { vae_name: "vae_smoke.safetensors" } },
    4: {
      class_type: "EmptySD3LatentImage",
      inputs: { width: 832, height: 1216, batch_size: 1 },
    },
    5: { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["2", 0] } },
    6: { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["2", 0] } },
    7: {
      class_type: "KSampler",
      inputs: {
        seed: 42,
        steps: 30,
        cfg: 4.5,
        sampler_name: "er_sde",
        scheduler: "simple",
        denoise: 1,
        model: ["1", 0],
        positive: ["5", 0],
        negative: ["6", 0],
        latent_image: ["4", 0],
      },
    },
    8: { class_type: "VAEDecode", inputs: { samples: ["7", 0], vae: ["3", 0] } },
    9: {
      class_type: "SaveImage",
      inputs: { filename_prefix: "ComfyStation/Generation", images: ["8", 0] },
    },
  };
  const separateRecipe = {
    graph: separateGraph,
    schema: {
      ckpt_name: [["anima-smoke.safetensors"]],
      weight_dtype: [["default"]],
      clip_name: [["qwen_smoke.safetensors"]],
      type: [["qwen_image"]],
      vae_name: [["vae_smoke.safetensors"]],
      positive: ["STRING", {}],
      negative: ["STRING", {}],
      width: ["INT", { min: 64, max: 4096, step: 8 }],
      height: ["INT", { min: 64, max: 4096, step: 8 }],
      batch_size: ["INT", { min: 1, max: 8, step: 1 }],
      seed: ["INT", { min: 0, max: "18446744073709551615", step: 1 }],
      steps: ["INT", { min: 1, max: 150, step: 1 }],
      cfg: ["FLOAT", { min: 0, max: 30, step: 0.5 }],
      sampler_name: [["er_sde"]],
      scheduler: [["simple"]],
      lora_name: [[]],
      strength_model: ["FLOAT", { min: -2, max: 2 }],
      strength_clip: ["FLOAT", { min: -2, max: 2 }],
    },
  };
  const aspect = FREEFORM_ASPECT_PRESETS[0];
  const baseValues = {
    ...defaultsFor(separateRecipe.graph),
    lora_name: "",
    strength_model: 1,
    strength_clip: 1,
  };
  const built = buildFreeformGraph(separateRecipe, baseValues, {
    positive: prompt,
    negative,
    width: aspect.width,
    height: aspect.height,
    seed: 123456789,
  });
  assert.equal(built["5"].inputs.text, prompt);
  assert.equal(built["6"].inputs.text, negative);
  assert.equal(built["4"].inputs.width, 832);
  assert.equal(built["4"].inputs.height, 1216);
  assert.equal(built["4"].inputs.batch_size, 1);
  assert.equal(built["7"].inputs.seed, 123456789);
  assert.equal(built["9"].inputs.filename_prefix, "ComfyStation/Generation");

  // Also verify 64-bit string seed handling
  const builtBig = buildFreeformGraph(separateRecipe, baseValues, {
    positive: prompt,
    negative,
    width: 1024,
    height: 1024,
    seed: "18446744073709551615",
  });
  assert.equal(builtBig["7"].inputs.seed, "18446744073709551615");

  // And verify SDXL checkpoint recipe
  const checkpointGraph = {
    4: {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: "sdxl-smoke.safetensors" },
    },
    5: {
      class_type: "EmptyLatentImage",
      inputs: { width: 832, height: 1216, batch_size: 1 },
    },
    6: { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["4", 1] } },
    7: { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["4", 1] } },
    3: {
      class_type: "KSampler",
      inputs: {
        seed: 42,
        steps: 20,
        cfg: 5.5,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 1,
        model: ["4", 0],
        positive: ["6", 0],
        negative: ["7", 0],
        latent_image: ["5", 0],
      },
    },
    8: { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
    9: {
      class_type: "SaveImage",
      inputs: { filename_prefix: "ComfyStation/Generation", images: ["8", 0] },
    },
  };
  const checkpointRecipe = {
    graph: checkpointGraph,
    schema: {
      ckpt_name: [["sdxl-smoke.safetensors"]],
      positive: ["STRING", {}],
      negative: ["STRING", {}],
      width: ["INT", { min: 64, max: 4096, step: 8 }],
      height: ["INT", { min: 64, max: 4096, step: 8 }],
      batch_size: ["INT", { min: 1, max: 8, step: 1 }],
      seed: ["INT", { min: 0, max: "18446744073709551615", step: 1 }],
      steps: ["INT", { min: 1, max: 150, step: 1 }],
      cfg: ["FLOAT", { min: 0, max: 30, step: 0.5 }],
      sampler_name: [["euler"]],
      scheduler: [["simple"]],
      lora_name: [[]],
      strength_model: ["FLOAT", { min: -2, max: 2 }],
      strength_clip: ["FLOAT", { min: -2, max: 2 }],
    },
  };
  const builtCkpt = buildFreeformGraph(
    checkpointRecipe,
    {
      ...defaultsFor(checkpointRecipe.graph),
      lora_name: "",
      strength_model: 1,
      strength_clip: 1,
    },
    {
      positive: prompt,
      negative,
      width: 1216,
      height: 832,
      seed: 987654321,
    },
  );
  assert.equal(builtCkpt["6"].inputs.text, prompt);
  assert.equal(builtCkpt["7"].inputs.text, negative);
  assert.equal(builtCkpt["5"].inputs.width, 1216);
  assert.equal(builtCkpt["5"].inputs.height, 832);
  assert.equal(builtCkpt["3"].inputs.seed, 987654321);
});

test("extractFreeformDraft recovers prompt, negative, aspect ratio, family, and optional seed", () => {
  const sepGraph = {
    "1": { class_type: "UNETLoader", inputs: { unet_name: "u.safetensors", weight_dtype: "default" } },
    "2": { class_type: "CLIPLoader", inputs: { clip_name: "c.safetensors", type: "stable_diffusion" } },
    "3": { class_type: "VAELoader", inputs: { vae_name: "v.safetensors" } },
    "4": { class_type: "CLIPTextEncode", inputs: { clip: ["2", 0], text: "sunset harbor painting" } },
    "5": { class_type: "CLIPTextEncode", inputs: { clip: ["2", 0], text: "watermark, blurry" } },
    "6": { class_type: "EmptySD3LatentImage", inputs: { width: 1216, height: 832, batch_size: 1 } },
    "7": {
      class_type: "KSampler",
      inputs: {
        model: ["1", 0],
        positive: ["4", 0],
        negative: ["5", 0],
        latent_image: ["6", 0],
        seed: 424242,
        steps: 30,
        cfg: 4,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 1,
      },
    },
    "8": { class_type: "VAEDecode", inputs: { samples: ["7", 0], vae: ["3", 0] } },
    "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "ComfyStation/Gen" } },
  };
  const draft = extractFreeformDraft({ graph: sepGraph });
  assert.deepEqual(draft, {
    positive: "sunset harbor painting",
    negative: "watermark, blurry",
    aspectId: "landscape",
    family: "separate",
    seed: "",
  });
  const withSeed = extractFreeformDraft({ graph: sepGraph, keepSeed: true });
  assert.equal(withSeed.seed, "424242");

  const infoOnly = extractFreeformDraft({
    info: { positive: "misty mountains", negative: "text", seed: "99" },
    width: 1024,
    height: 1024,
  });
  assert.deepEqual(infoOnly, {
    positive: "misty mountains",
    negative: "text",
    aspectId: "square",
    family: "checkpoint",
    seed: "",
  });

  assert.equal(extractFreeformDraft({ info: {}, graph: null }), null);
});

test("shortPillLabel derives readable snippets for generated W/P codes and preserves custom names", () => {
  assert.equal(
    shortPillLabel("W00", "Simple dark studio tee and tailored trousers, plain boots."),
    "W00 · Simple dark studio…",
  );
  assert.equal(
    shortPillLabel("W01", "Navy cloak, warm scarf."),
    "W01 · Navy cloak",
  );
  assert.equal(
    shortPillLabel("P01", "Standing relaxed three-quarter turn, weight on one foot."),
    "P01 · Standing relaxed…",
  );
  assert.equal(shortPillLabel("Tavern", "Emerald wool cape."), "Tavern");
  assert.equal(shortPillLabel("W02", ""), "W02");
});
