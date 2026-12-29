// Advisory craft & engineering checks distilled from Phase 2C–2I character development.
// Pure, character-agnostic, read-only inspection: never mutates prompts/graphs and
// never blocks saving, previewing, or queuing generations.

const VIEWER_RELATIVE_RE =
  /\b(?:viewer['’]?s\s+(?:left|right)|image\s+(?:left|right)|(?:on\s+the\s+)?(?:left|right)\s+side\s+of\s+the\s+(?:image|frame|canvas)|screen\s+(?:left|right))\b/i;

const REMOVABLE_GEAR_RE =
  /\b(?:cloak|cape|hooded\s+cloak|sword|greatsword|dagger|shield|spear|halberd|bow|crossbow|quiver|rifle|pistol|gun|staff|wand|axe|hammer|helmet|pauldrons|breastplate|plate\s+armor|chainmail|gambeson|backpack|satchel|lantern|torch)\b/i;

const MICRO_MARKING_RE =
  /\b(?:scar|scars|freckle|freckles|mole|moles|birthmark|tattoo|dimple|dimples)\b/i;

const ANIMAL_EAR_RE =
  /\b(?:fox|cat|wolf|dog|bunny|rabbit|kemonomimi|animal|feline|canine)\s+ears?\b/i;

const AIRBORNE_POSE_RE =
  /\b(?:airborne|mid-?air|leap(?:ing)?|jump(?:ing)?|vault(?:ing)?|soar(?:ing)?|hover(?:ing)?|float(?:ing)?|flying)\b/i;

const SUPPORT_NEG_RE =
  /\b(?:boulder|rock|pedestal|standing\s+on|touching\s+(?:the\s+)?ground|grounded|tree\s+trunk|leaning|platform|ledge|support)\b/i;

const FULL_BODY_RE =
  /\b(?:full[- ]body|head[- ]to[- ]toe|standing\s+(?:upright|pose|figure|full))\b/i;

const FEET_OR_MARGIN_RE =
  /\b(?:boot|boots|shoe|shoes|feet|foot|soles|ankles|margin|margins|headroom|complete\s+figure|entire\s+figure)\b/i;

const CROPPED_NEG_RE =
  /\b(?:cropped\s+(?:feet|boots|head|ears|legs)|cut\s+off\s+(?:feet|boots|head)|out\s+of\s+frame)\b/i;

const BUSY_ANCHOR_RE =
  /\b(?:cloak|cape|hood|sword|shield|weapon|rifle|gun|bow|staff|spear|armor|breastplate)\b/i;

const NEGATIVE_PHRASE_RE =
  /\b(?:no|without)\s+([a-z][a-z -]{1,28}?)(?=[.,;\n]|$)/gi;

const IGNORED_NEGATIVE_STOPWORDS = new Set([
  "carried gear",
  "gear",
  "props",
  "weapons",
  "weapon",
  "background",
  "scenery",
  "foliage",
  "armor",
  "cloak",
  "extra",
  "other",
  "visible",
]);

function extractWeights(text) {
  const weights = [];
  if (typeof text !== "string" || !text) return weights;
  const re = /\(([^()]{1,120}):\s*(\d+(?:\.\d+)?)\s*\)/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const value = Number(match[2]);
    if (Number.isFinite(value)) {
      weights.push({ phrase: match[1].trim(), value });
    }
  }
  return weights;
}

function normalizePhrase(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function findMissingPositiveNegations(identity, negative) {
  if (typeof identity !== "string" || !identity.trim()) return [];
  const negNorm = normalizePhrase(negative);
  const missing = [];
  const seen = new Set();
  NEGATIVE_PHRASE_RE.lastIndex = 0;
  let match;
  while ((match = NEGATIVE_PHRASE_RE.exec(identity)) !== null) {
    const raw = normalizePhrase(match[1]);
    if (!raw || raw.length < 3 || IGNORED_NEGATIVE_STOPWORDS.has(raw)) continue;
    // Strip leading determiners/qualifiers like "a ", "any ", "visible "
    const cleaned = raw.replace(/^(?:a|an|any|visible|stray|extra)\s+/, "").trim();
    if (!cleaned || cleaned.length < 3 || IGNORED_NEGATIVE_STOPWORDS.has(cleaned))
      continue;
    const words = cleaned.split(/\s+/);
    // Require either the full phrase or its trailing head noun (length >= 4) in negative.
    const headNoun = words[words.length - 1];
    const covered =
      negNorm.includes(cleaned) ||
      (headNoun.length >= 4 && new RegExp(`\\b${headNoun}s?\\b`).test(negNorm));
    if (!covered && !seen.has(cleaned)) {
      seen.add(cleaned);
      missing.push(cleaned);
    }
  }
  return missing;
}

function inspectTemplateSamplers(template) {
  const graph = template?.graph;
  if (!graph || typeof graph !== "object") {
    return { samplerNames: [], samplerCount: 0 };
  }
  const samplerNames = [];
  let samplerCount = 0;
  for (const node of Object.values(graph)) {
    const type = node?.class_type;
    if (
      type === "KSampler" ||
      type === "KSamplerAdvanced" ||
      type === "SamplerCustom" ||
      type === "SamplerCustomAdvanced"
    ) {
      samplerCount++;
      const name = node?.inputs?.sampler_name;
      if (typeof name === "string" && name.trim()) {
        samplerNames.push(name.trim().toLowerCase());
      }
    }
  }
  return { samplerNames, samplerCount };
}

function collectActivePoses(profile, axes) {
  const poses = [];
  if (Array.isArray(axes?.POSE) && axes.POSE.length) {
    poses.push(...axes.POSE.filter((v) => typeof v === "string"));
  }
  const neutralSelected =
    Array.isArray(axes?.neutral) && axes.neutral.includes(true);
  const savedSelected =
    !axes?.neutral ||
    (Array.isArray(axes.neutral) && axes.neutral.includes(false));
  if (neutralSelected && typeof profile?.neutralPose === "string") {
    poses.push(profile.neutralPose);
  }
  if (savedSelected && profile?.presets) {
    const presetKeys =
      Array.isArray(axes?.preset) && axes.preset.length
        ? axes.preset
        : Object.keys(profile.presets);
    for (const key of presetKeys) {
      const pose = profile.presets[key]?.pose;
      if (typeof pose === "string") poses.push(pose);
    }
  }
  if (!poses.length && typeof profile?.neutralPose === "string") {
    poses.push(profile.neutralPose);
  }
  return poses;
}

function collectActiveWardrobes(profile, axes) {
  if (Array.isArray(axes?.WARDROBE) && axes.WARDROBE.length) {
    return axes.WARDROBE.filter((t) => typeof t === "string").map((text, i) => ({
      key: `Custom #${i + 1}`,
      text,
    }));
  }
  if (!profile?.wardrobes || typeof profile.wardrobes !== "object") return [];
  const keys =
    Array.isArray(axes?.wardrobe) && axes.wardrobe.length
      ? axes.wardrobe
      : Object.keys(profile.wardrobes);
  return keys
    .map((k) => ({ key: k, text: profile.wardrobes[k] }))
    .filter((entry) => typeof entry.text === "string");
}

/**
 * Analyze a character profile / run draft against empirical Phase 2C–2I lessons.
 * Strictly advisory: returns an array of warnings/tips and never throws or blocks.
 */
export function analyzeCharacterCraft(input = {}, options = {}) {
  const profile = input?.profile ?? input ?? {};
  const template = input?.template ?? options.template ?? null;
  const axes = input?.axes ?? options.axes ?? null;
  const seeds = input?.seeds ?? options.seeds ?? null;
  const conditioning = input?.conditioning ?? options.conditioning ?? null;
  const hasApprovedReference = options.hasApprovedReference ?? null;

  const advisories = [];
  const add = (id, severity, scope, title, detail) => {
    if (!advisories.some((a) => a.id === id)) {
      advisories.push({ id, severity, scope, title, detail });
    }
  };

  const identity = typeof profile?.identity === "string" ? profile.identity : "";
  const style = typeof profile?.style === "string" ? profile.style : "";
  const negative = typeof profile?.negative === "string" ? profile.negative : "";

  // 1. Over-weighted prompt clauses (> 1.25) or stacked weights in identity
  const idWeights = extractWeights(identity);
  const styleWeights = extractWeights(style);
  const negWeights = extractWeights(negative);
  const highWeights = [...idWeights, ...styleWeights, ...negWeights].filter(
    (w) => w.value > 1.25,
  );
  if (highWeights.length) {
    const sample = highWeights
      .slice(0, 2)
      .map((w) => `(${w.phrase}:${w.value})`)
      .join(", ");
    add(
      "prompt-weight-overemphasis",
      "warn",
      "profile",
      "High prompt weight (> 1.25)",
      `Found ${sample}. Weights above 1.25 often cause collateral drift (doubled features, lost backgrounds, or harsh marks). Prefer <= 1.25 in text and let a Character LoRA lock subtle details.`,
    );
  } else if (idWeights.length >= 3) {
    add(
      "prompt-weight-stacking",
      "tip",
      "profile",
      "Multiple weighted clauses in identity",
      `Found ${idWeights.length} weighted clauses in identity. Stacking many weights can fight each other across seeds; reserve weighting for one silhouette-level trait.`,
    );
  }

  // 2. Viewer-relative directions in identity
  const viewerMatch = identity.match(VIEWER_RELATIVE_RE);
  if (viewerMatch) {
    add(
      "viewer-relative-direction",
      "warn",
      "profile",
      "Viewer-relative direction in identity",
      `Identity uses “${viewerMatch[0]}”. Screen-space directions help front-facing portraits, but can flip asymmetric traits in 3/4, turned, or over-the-shoulder shots. Consider anatomical placement for multi-angle sets.`,
    );
  }

  // 3. "No X" / "without X" in positive identity not mirrored in negative prompt
  const unmirroredNegations = findMissingPositiveNegations(identity, negative);
  if (unmirroredNegations.length) {
    const list = unmirroredNegations.slice(0, 3).join(", ");
    add(
      "negative-clause-in-positive",
      "warn",
      "profile",
      "Positive “no …” not mirrored in negative",
      `Identity asks to exclude “${list}”, which is not echoed in the negative prompt. Text encoders often attend to negated nouns unless they are also placed in the negative prompt.`,
    );
  }

  // 4. Removable wardrobe / weapons baked into fixed identity
  const gearMatch = identity.match(REMOVABLE_GEAR_RE);
  if (gearMatch) {
    // Skip if explicitly preceded by "no " / "without "
    const idx = gearMatch.index ?? 0;
    const before = identity.slice(Math.max(0, idx - 12), idx);
    if (!/\b(?:no|without)\s+$/i.test(before)) {
      add(
        "removable-gear-in-identity",
        "warn",
        "profile",
        "Removable clothing or gear in identity",
        `Identity mentions “${gearMatch[0]}”. Keep removable outfits, cloaks, and weapons in WARDROBE or EQUIPMENT so outfits stay cleanly swappable and don’t bake into LoRA training.`,
      );
    }
  }

  // 5. Weighted facial micro-markings
  const weightedMarking = idWeights.find(
    (w) => w.value > 1.0 && MICRO_MARKING_RE.test(w.phrase),
  );
  if (weightedMarking) {
    add(
      "weighted-micro-marking",
      "tip",
      "profile",
      "Weighted micro-marking in text",
      `“(${weightedMarking.phrase}:${weightedMarking.value})” can introduce stray facial artifacts. Keep micro-markings light in text and lock them via a Character LoRA once you have a clean visual anchor.`,
    );
  }

  // 6. Missing anti-prior negatives (e.g., animal ears without tail/muzzle guard, or empty negative)
  if (!negative.trim() || negative.trim().length < 20) {
    add(
      "minimal-negative-prompt",
      "tip",
      "profile",
      "Minimal negative prompt",
      "Negative prompt is very short. Adding basic anatomy/framing guards (e.g. bad anatomy, deformed hands, extra limbs, cropped feet) and species/genre anti-priors saves iteration time.",
    );
  } else if (
    ANIMAL_EAR_RE.test(identity) &&
    !/\btail\b/i.test(identity.replace(/\bno\s+[\w\s-]*tail\b/gi, "")) &&
    !/\b(?:tail|tails|muzzle|furry)\b/i.test(negative)
  ) {
    add(
      "missing-anti-prior-negatives",
      "tip",
      "profile",
      "Add anti-prior negatives for animal ears",
      "Models strongly associate animal ears with tails or muzzles. If unintended, add explicit anti-priors (e.g. tail, extra tails, animal muzzle) to the negative prompt early.",
    );
  }

  // 7. Single wardrobe only
  const wardrobeKeys = Object.keys(profile?.wardrobes || {});
  if (wardrobeKeys.length > 0 && wardrobeKeys.length < 2) {
    add(
      "single-wardrobe-only",
      "tip",
      "profile",
      "Only one wardrobe defined",
      "Adding a second contrasting wardrobe unlocks wardrobe-swap checks in Validate combined identity and helps disentangle outfit from identity in LoRA datasets.",
    );
  }

  // 8. Busy wardrobe/cloak while character still has no approved visual anchor
  if (hasApprovedReference === false) {
    const activeWardrobes = collectActiveWardrobes(profile, axes);
    const busy = activeWardrobes.find((w) => BUSY_ANCHOR_RE.test(w.text));
    if (busy) {
      add(
        "busy-anchor-wardrobe",
        "tip",
        "run",
        "Cluttered outfit before approving an anchor",
        `Wardrobe ${busy.key} includes cloaks, armor, or weapons while this revision has no approved reference yet. Picking a clean, uncluttered visual anchor first prevents cloak/prop bleed during reference conditioning.`,
      );
    }
  }

  // 9. Single-seed / < 3-seed screening
  if (Array.isArray(seeds)) {
    const validSeeds = seeds.filter((s) => Number.isSafeInteger(s) && s >= 0);
    if (validSeeds.length > 0 && validSeeds.length < 3) {
      add(
        "single-seed-screening",
        "warn",
        "run",
        `Screening with only ${validSeeds.length} seed${validSeeds.length === 1 ? "" : "s"}`,
        "Single- or 2-seed checks overfit easily. Use at least 3 fixed seeds for screening and keep a separate held-out seed set before locking a revision or baseline.",
      );
    }
  }

  // 10. Airborne pose without support-suppression negative prompt
  const activePoses = collectActivePoses(profile, axes);
  const airbornePose = activePoses.find((p) => AIRBORNE_POSE_RE.test(p));
  if (airbornePose && !SUPPORT_NEG_RE.test(negative)) {
    add(
      "airborne-without-support-negatives",
      "warn",
      "run",
      "Airborne pose without support-suppression negatives",
      "Airborne/leaping poses often invent boulders, pedestals, or tree trunks under feet and hands unless the negative prompt explicitly suppresses supports (e.g. standing on rock, boulder, pedestal, leaning on tree).",
    );
  }

  // 11. Full-body / standing shot without explicit feet or margin cues
  const composition =
    (Array.isArray(axes?.COMPOSITION) ? axes.COMPOSITION.join(" ") : "") ||
    (typeof profile?.fields?.COMPOSITION === "string"
      ? profile.fields.COMPOSITION
      : "");
  const framingText = [...activePoses, composition].join(" ");
  if (
    FULL_BODY_RE.test(framingText) &&
    !FEET_OR_MARGIN_RE.test(framingText) &&
    !CROPPED_NEG_RE.test(negative)
  ) {
    add(
      "full-body-margin-cue",
      "tip",
      "run",
      "Full-body framing without boot/margin cues",
      "Standing full-body renders frequently crop above the ankles unless POSE/COMPOSITION asks for head-to-boots visibility with top/bottom margins (or negative includes cropped feet).",
    );
  }

  // 12. er_sde sampler caution
  const { samplerNames, samplerCount } = inspectTemplateSamplers(template);
  if (samplerNames.includes("er_sde")) {
    const multiStage = samplerCount > 1 || conditioning?.mode === "hybrid";
    add(
      "er-sde-sampler",
      multiStage ? "warn" : "tip",
      "template",
      multiStage
        ? "er_sde sampler with split/multi-stage graph"
        : "Template uses er_sde sampler",
      multiStage
        ? "er_sde resets internal state across split samplers and can roughen faces and shading. Switch to euler / simple for split-stage pose or hybrid runs."
        : "er_sde works for single-stage text baselines, but euler / simple is cleaner and safer for pose conditioning, LoRA sweeps, and localized inpainting.",
    );
  }

  // 13. Conditioning-specific advisories (when evaluation conditioning is active)
  if (conditioning && typeof conditioning === "object") {
    const mode = conditioning.mode;
    if (mode === "upper" || mode === "full") {
      add(
        "wide-reference-crop-leakage",
        "warn",
        "conditioning",
        `${mode === "upper" ? "Upper body" : "Full body"} crop transfers donor outfit`,
        "Wider reference crops strongly copy clothing, sleeves, and stance from the donor image. Use Head only when testing new wardrobes or generating LoRA diversity shots.",
      );
    }
    if (Number(conditioning.guidance) >= 4.0) {
      add(
        "high-reference-guidance",
        "warn",
        "conditioning",
        `High reference guidance (${conditioning.guidance})`,
        "Guidance >= 4.0 can aggressively copy reference clothing, lighting, and background. Try 2.5 first unless you intentionally want tighter transfer.",
      );
    }
    if (mode === "hybrid") {
      add(
        "hybrid-2d-pose-caution",
        "warn",
        "conditioning",
        "Experimental 2D Hybrid split mode",
        "2D stick-skeleton Hybrid conditioning struggles with dynamic action poses and uses non-commercial weights. For dynamic poses, prefer a Character LoRA with a 3D-mesh pose guide and fix small hand glitches with a second-pass inpaint.",
      );
    }
  }

  return advisories;
}

export function summarizeCraftWarnings(advisories = []) {
  const list = Array.isArray(advisories) ? advisories : [];
  const warnCount = list.filter((a) => a.severity === "warn").length;
  const tipCount = list.length - warnCount;
  return { total: list.length, warnCount, tipCount };
}
