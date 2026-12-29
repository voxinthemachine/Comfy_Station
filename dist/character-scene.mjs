// Pure helpers, descriptive field labels, tooltips, and Quick Scene config
// builders for the Characters workspace. Keeps saved character profiles
// untouched during one-off scene runs by mapping custom overrides onto axes.

export const MAX_CHARACTER_JOBS = 96;
export const NEUTRAL_EQUIPMENT = "Empty hands, no carried gear.";

export const FIELD_META = {
  character: {
    label: "Character",
    tip: "Switch between saved characters. Each character keeps its own revisions, default revision, and experiment history.",
  },
  revision: {
    label: "Saved Revision",
    tip: "A frozen snapshot of this character's identity, outfits, and presets. Saving edits creates a new revision without changing past runs.",
  },
  template: {
    label: "Workflow Template",
    tip: "The ComfyUI API graph (model, sampler, size, and steps) used to render each job.",
  },
  quickOutfit: {
    label: "Outfit / Wardrobe",
    tip: "Pick a saved outfit or choose Custom outfit to try something new without overwriting your saved character. In Custom mode, enter one outfit per line to generate multiple outfits in one run.",
  },
  quickPose: {
    label: "Pose & Action",
    tip: "Choose Neutral standing (empty hands), a saved pose preset, or Custom pose. In Custom mode, enter one pose per line to run several poses at once. Use {cloakMotion} for automatic cloak movement when wearing a cloak.",
  },
  quickExpression: {
    label: "Facial Expression",
    tip: "Fills the {expression} placeholder inside the character's core appearance prompt. Enter one expression per line to generate expression variations.",
  },
  quickSetting: {
    label: "Setting / Background",
    tip: "Environment, scenery, and location around the character. Pre-filled from the character's default setting. Enter one setting per line to test multiple locations in one run.",
  },
  quickEquipment: {
    label: "Held Items & Props",
    tip: "Objects held in the character's hands or carried gear (e.g. lantern, staff, or empty hands). Neutral and custom poses default to empty hands unless you enter props here.",
  },
  quickLighting: {
    label: "Lighting & Mood",
    tip: "Light source, time of day, and atmosphere (e.g. dim flickering torchlight, neon rain, warm golden hour). Check 'Omit' when changing to a completely different setting so the character's default lighting doesn't leak in.",
  },
  quickComposition: {
    label: "Camera Framing & Composition",
    tip: "Shot scale and camera angle (e.g. full-body head-to-boots with clean margins, waist-up portrait, high angle looking down). Check 'Omit' to let your pose description control camera angle directly.",
  },
  quickStyle: {
    label: "Art Style & World Tone",
    tip: "Rendering style sent with every image. If your character's saved style mentions specific world/background themes (like 'rustic medieval fantasy' or 'soft natural light'), tweak it here or click 'Neutralize scene bias' for off-theme scenes.",
  },
  quickSeeds: {
    label: "Seeds",
    tip: "Starts with a fresh random seed for fast iteration. Click New random seed to roll another, type specific comma-separated seeds for exact repeats, or click 3 fixed seeds for controlled comparisons.",
  },
  // Profile / character definition fields
  name: {
    label: "Character Name",
    tip: "Display name used to group revisions, filter Experiment history, and auto-tag outputs in the Image gallery.",
  },
  identity: {
    label: "Core Appearance & Identity",
    tip: "Permanent traits that should stay consistent across every image: age, build, face, eyes, hair, and markings. Keep {expression} in the text, and leave removable outfits or props out of this field.",
  },
  style: {
    label: "Art Style & Rendering",
    tip: "Visual medium, linework, shading, and overall aesthetic applied to every generation for this character.",
  },
  negative: {
    label: "Negative Prompt (Avoid)",
    tip: "Traits, artifacts, or unwanted priors to suppress (e.g. bad anatomy, deformed hands, cropped feet). Mirror any 'no ...' exclusions from your identity prompt here.",
  },
  neutralPose: {
    label: "Default Neutral Pose",
    tip: "Standard reference stance used whenever Neutral standing is selected or during Combined Identity Validation.",
  },
  traits: {
    label: "Custom Review Benchmark Traits",
    tip: "Optional checklist items (one per line, max 20) shown during manual Identity Benchmark reviews. Review metadata only — never added to generation prompts.",
  },
  "fields.EQUIPMENT": {
    label: "Default Held Items & Props",
    tip: "Carried gear or hand props used when running a saved pose preset. Automatically replaced with empty hands in Neutral mode unless overridden.",
  },
  "fields.SETTING": {
    label: "Default Setting / Background",
    tip: "Default location and background scenery used whenever a run does not specify a custom setting.",
  },
  "fields.COMPOSITION": {
    label: "Default Camera Framing & Composition",
    tip: "Default shot scale and camera angle. Mention head-to-boots and clean margins here if full-body shots crop near the feet.",
  },
  "fields.LIGHTING": {
    label: "Default Lighting & Mood",
    tip: "Default lighting setup, time of day, and color mood for this character.",
  },
  wardrobe: {
    label: "Saved Outfit",
    tip: "Reusable clothing description attached to this character. Saved outfits appear in both Quick Scene and the Advanced matrix.",
  },
  presetPose: {
    label: "Saved Preset Pose",
    tip: "Reusable body posture and movement paired with this preset's expression. Supports {cloakMotion}.",
  },
  presetExpression: {
    label: "Saved Preset Expression",
    tip: "Default facial expression inserted into {expression} when this preset is selected.",
  },
  // Advanced matrix fields
  preset: {
    label: "Base Pose Preset",
    tip: "Supplies the default expression and (when using preset pose mode) the saved pose and props.",
  },
  neutral: {
    label: "Pose & Hands Mode",
    tip: "Neutral standing uses the character's neutral pose with empty hands. 'As saved in preset' uses the selected preset's pose and default held items.",
  },
  wardrobes: {
    label: "Saved Outfits to Include",
    tip: "Check one or more saved outfits to include in the matrix. Each checked outfit multiplies with the selected seeds and variation axes.",
  },
  seeds: {
    label: "Fixed Seeds (Comma-Separated)",
    tip: "Exact integer seeds run for every row in the matrix. Use at least 3 fixed seeds when screening identity or prompt changes.",
  },
  axes: {
    label: "Batch Variation Axes (Optional Overrides)",
    tip: "Enter one alternative per line in any field below to override its default. Multiple lines across fields multiply together into a Cartesian sweep (max 96 jobs).",
  },
  "axis.WARDROBE": {
    label: "Custom Outfits (Override)",
    tip: "Optional one-off outfit descriptions (one per line). Replaces the checked saved outfit text without editing the saved character profile.",
  },
  "axis.POSE": {
    label: "Custom Poses (Override)",
    tip: "Optional poses (one per line). Overrides both Neutral and preset poses for this run.",
  },
  "axis.expression": {
    label: "Custom Expressions (Override)",
    tip: "Optional facial expressions (one per line). Replaces {expression} in the core identity prompt.",
  },
  "axis.SETTING": {
    label: "Custom Settings / Backgrounds",
    tip: "Optional locations or backgrounds (one per line). Overrides the character's default setting.",
  },
  "axis.EQUIPMENT": {
    label: "Custom Held Items & Props",
    tip: "Optional held items or carried gear (one per line). Overrides both default props and neutral empty-hands text.",
  },
  "axis.COMPOSITION": {
    label: "Custom Camera Framing",
    tip: "Optional framing or camera angles (one per line). Overrides the default composition.",
  },
  "axis.LIGHTING": {
    label: "Custom Lighting & Mood",
    tip: "Optional lighting setups (one per line). Overrides the default lighting.",
  },
  "axis.style": {
    label: "Custom Art Styles (Override)",
    tip: "Optional rendering/art-style descriptions (one per line). Useful for comparing style variations at identical seeds.",
  },
  validationPreset: {
    label: "Control Preset",
    tip: "The saved preset whose expression is used as the baseline across every single-axis identity check.",
  },
  validationWardrobe: {
    label: "Control Outfit",
    tip: "The baseline outfit used for the neutral control and for pose, expression, and setting probes.",
  },
  validationAltWardrobe: {
    label: "Comparison Outfit",
    tip: "Optional second saved outfit tested on its own isolated row while holding pose, expression, and setting fixed.",
  },
};

function titleizeKey(key) {
  return String(key || "")
    .replace(/[_.-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function describeField(key, context = "profile") {
  if (context === "axis" && Object.hasOwn(FIELD_META, "axis." + key)) {
    return FIELD_META["axis." + key];
  }
  if (context === "quick") {
    const map = {
      EQUIPMENT: "quickEquipment",
      LIGHTING: "quickLighting",
      COMPOSITION: "quickComposition",
      SETTING: "quickSetting",
    };
    if (map[key] && Object.hasOwn(FIELD_META, map[key])) {
      return FIELD_META[map[key]];
    }
  }
  if (Object.hasOwn(FIELD_META, key)) return FIELD_META[key];
  if (Object.hasOwn(FIELD_META, "fields." + key)) {
    return FIELD_META["fields." + key];
  }
  const clean = titleizeKey(String(key).replace(/^fields\./, ""));
  if (context === "axis") {
    return {
      label: `Custom ${clean}`,
      tip: `Optional alternatives for ${clean} (one per line). Overrides the character's default value for this run.`,
    };
  }
  if (context === "quick") {
    return {
      label: clean,
      tip: `Optional override for ${clean}. Enter one entry per line for multiple variations, or leave unchanged to use the character default.`,
    };
  }
  return {
    label: clean,
    tip: `Default ${clean.toLowerCase()} prompt module included in every generation unless overridden.`,
  };
}

export function summarizeSnippet(text, maxLen = 68) {
  const clean = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "(empty)";
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen - 1);
  const cut = sliced.lastIndexOf(" ");
  return (cut > maxLen * 0.55 ? sliced.slice(0, cut) : sliced).trimEnd() + "…";
}

export function splitLines(text) {
  const out = [];
  const seen = new Set();
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || seen.has(line)) continue;
    seen.add(line);
    out.push(line);
  }
  return out;
}

export function parseSeedInput(raw) {
  const tokens = String(raw ?? "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!tokens.length) {
    return { seeds: [], error: "Enter at least one seed." };
  }
  const seeds = [];
  const seen = new Set();
  for (const token of tokens) {
    if (!/^\d+$/.test(token)) {
      return {
        seeds: [],
        error: `Invalid seed "${token}" — use non-negative whole numbers.`,
      };
    }
    const num = Number(token);
    if (!Number.isSafeInteger(num) || num < 0) {
      return {
        seeds: [],
        error: `Seed "${token}" is outside the supported safe-integer range.`,
      };
    }
    if (seen.has(num)) {
      return {
        seeds: [],
        error: `Duplicate seed ${num} — each seed in a run must be distinct.`,
      };
    }
    seen.add(num);
    seeds.push(num);
  }
  return { seeds, error: null };
}

export function randomSeed(getRandomValues) {
  const arr = new Uint32Array(1);
  if (typeof getRandomValues === "function") {
    getRandomValues(arr);
  } else if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(arr);
  } else {
    arr[0] = Math.floor(Math.random() * 0xffffffff);
  }
  return arr[0];
}

export function nextModuleKey(existing = {}, prefix = "W") {
  const keys = Object.keys(existing || {});
  let maxNum = -1;
  const re = new RegExp(`^${prefix}(\\d+)$`, "i");
  for (const k of keys) {
    const match = k.match(re);
    if (match) maxNum = Math.max(maxNum, Number(match[1]));
  }
  let n = maxNum >= 0 ? maxNum + 1 : prefix === "W" ? 1 : 1;
  let candidate;
  do {
    candidate = prefix + String(n).padStart(2, "0");
    n++;
  } while (Object.hasOwn(existing || {}, candidate));
  return candidate;
}

export function sanitizeModuleKey(raw, existing = {}) {
  const key = String(raw ?? "").trim();
  if (!key) throw Error("Enter a short name or code.");
  if (key.length > 32) throw Error("Name must be 32 characters or fewer.");
  if (/[.\x00-\x1f/\\]/.test(key)) {
    throw Error("Name cannot contain dots, slashes, or control characters.");
  }
  if (Object.hasOwn(existing || {}, key)) {
    throw Error(`"${key}" already exists on this character.`);
  }
  return key;
}

export function addSavedWardrobe(profile, key, description) {
  const text = String(description ?? "").trim();
  if (!text) throw Error("Enter an outfit description before saving.");
  const cleanKey = sanitizeModuleKey(key, profile?.wardrobes);
  const next = structuredClone(profile);
  next.wardrobes = { ...(next.wardrobes || {}), [cleanKey]: text };
  return { profile: next, key: cleanKey };
}

export function addSavedPreset(profile, key, { pose, expression }) {
  const cleanPose = String(pose ?? "").trim();
  const cleanExpr = String(expression ?? "").trim();
  if (!cleanPose) throw Error("Enter a pose description before saving.");
  if (!cleanExpr) throw Error("Enter an expression before saving.");
  const cleanKey = sanitizeModuleKey(key, profile?.presets);
  const next = structuredClone(profile);
  next.presets = {
    ...(next.presets || {}),
    [cleanKey]: { pose: cleanPose, expression: cleanExpr },
  };
  return { profile: next, key: cleanKey };
}

export function updateDefaultSetting(profile, settingText) {
  const text = String(settingText ?? "").trim();
  if (!text) throw Error("Enter a setting description before saving.");
  const next = structuredClone(profile);
  next.fields = { ...(next.fields || {}), SETTING: text };
  return { profile: next };
}

export function effectiveQuickDefaults(profile, poseMode) {
  const presetKeys = Object.keys(profile?.presets || {});
  const firstPreset = presetKeys[0] || "";
  const isPreset =
    typeof poseMode === "string" &&
    poseMode.startsWith("preset:") &&
    Object.hasOwn(profile?.presets || {}, poseMode.slice(7));
  const presetKey = isPreset ? poseMode.slice(7) : firstPreset;
  const neutral = !isPreset;
  const expression = profile?.presets?.[presetKey]?.expression ?? "";
  const pose = neutral
    ? (profile?.neutralPose ?? "")
    : (profile?.presets?.[presetKey]?.pose ?? "");
  const fields = { ...(profile?.fields || {}) };
  if (neutral && Object.hasOwn(fields, "EQUIPMENT")) {
    fields.EQUIPMENT = NEUTRAL_EQUIPMENT;
  }
  return { presetKey, neutral, expression, pose, fields };
}

export function buildQuickSceneConfig({ profile, template, state }) {
  const presetKeys = Object.keys(profile?.presets || {});
  const wardrobeKeys = Object.keys(profile?.wardrobes || {});
  if (!presetKeys.length || !wardrobeKeys.length) {
    throw Error("Character needs at least one saved preset and one saved outfit.");
  }
  const firstWardrobe = wardrobeKeys[0];
  const poseMode = state?.poseMode || "neutral";
  const defs = effectiveQuickDefaults(profile, poseMode);

  const axes = {
    preset: [defs.presetKey],
    neutral: [defs.neutral],
    wardrobe: [firstWardrobe],
  };

  // Outfit / Wardrobe
  const outfitMode = state?.outfitMode || firstWardrobe;
  if (outfitMode === "custom") {
    const customOutfits = splitLines(state?.customOutfits);
    if (!customOutfits.length) {
      throw Error("Describe at least one custom outfit, or pick a saved outfit.");
    }
    axes.WARDROBE = customOutfits;
  } else if (Object.hasOwn(profile.wardrobes, outfitMode)) {
    axes.wardrobe = [outfitMode];
  } else {
    throw Error("Select a saved outfit or Custom outfit.");
  }

  // Pose
  if (poseMode === "custom") {
    const customPoses = splitLines(state?.customPoses);
    if (!customPoses.length) {
      throw Error("Describe at least one custom pose, or pick Neutral / a saved preset.");
    }
    axes.POSE = customPoses;
  }

  // Expression
  const exprLines = splitLines(state?.expression);
  if (
    exprLines.length > 1 ||
    (exprLines.length === 1 && exprLines[0] !== String(defs.expression).trim())
  ) {
    axes.expression = exprLines;
  }

  // Setting & optional fields (supports explicit omission via omittedFields)
  const omitted = new Set(
    Array.isArray(state?.omittedFields) ? state.omittedFields : [],
  );
  const fieldOverrides = state?.fields || {};
  const allFieldKeys = new Set([
    ...Object.keys(fieldOverrides),
    ...omitted,
  ]);
  for (const fieldKey of allFieldKeys) {
    const allowed =
      Object.hasOwn(profile.fields || {}, fieldKey) ||
      (fieldKey === "EQUIPMENT" && defs.neutral);
    if (!allowed) continue;
    if (omitted.has(fieldKey)) {
      axes[fieldKey] = [""];
      continue;
    }
    const rawVal = fieldOverrides[fieldKey];
    const lines = splitLines(rawVal);
    if (!lines.length) continue;
    const defVal = String(
      fieldKey === "EQUIPMENT" && defs.neutral
        ? NEUTRAL_EQUIPMENT
        : (profile.fields?.[fieldKey] ?? ""),
    ).trim();
    if (lines.length > 1 || lines[0] !== defVal) {
      axes[fieldKey] = lines;
    }
  }

  // Optional art style override
  if (typeof state?.style === "string") {
    const styleLines = splitLines(state.style);
    if (
      styleLines.length > 1 ||
      (styleLines.length === 1 &&
        styleLines[0] !== String(profile.style ?? "").trim())
    ) {
      axes.style = styleLines;
    }
  }

  // Seeds
  const parsed = parseSeedInput(state?.seeds);
  if (parsed.error) throw Error(parsed.error);

  return {
    profile: structuredClone(profile),
    template,
    axes,
    seeds: parsed.seeds,
  };
}

const SCENE_BIASED_LIGHTING_RE =
  /\b(?:forest|woodland|spring|daylight|sunlight|sunlit|meadow|outdoor|courtyard|sky|harbor|ocean|beach|snow|trees|foliage|garden)\b/i;

export function detectLightingConflict(profile, state) {
  if (!Object.hasOwn(profile?.fields || {}, "LIGHTING")) return null;
  if (!Object.hasOwn(profile?.fields || {}, "SETTING")) return null;
  const omitted = new Set(
    Array.isArray(state?.omittedFields) ? state.omittedFields : [],
  );
  if (omitted.has("LIGHTING")) return null;
  const defaultSetting = String(profile.fields.SETTING || "").trim();
  const currentSetting = String(state?.fields?.SETTING ?? defaultSetting).trim();
  if (!currentSetting || currentSetting === defaultSetting) return null;
  const defaultLighting = String(profile.fields.LIGHTING || "").trim();
  const currentLighting = String(
    state?.fields?.LIGHTING ?? "",
  ).trim();
  const usingDefaultLighting =
    !currentLighting || currentLighting === defaultLighting;
  if (!usingDefaultLighting) return null;
  const match = defaultLighting.match(SCENE_BIASED_LIGHTING_RE);
  if (!match) return null;
  return {
    matched: match[0],
    defaultLighting,
  };
}

const WORLD_BIAS_CLAUSE_RE =
  /\b(?:rustic\s+medieval|medieval\s+fantasy|fantasy\s+world|lively\s+adventure\s+tone|fantasy\s+backgrounds?|soft\s+natural\s+light|leather\s+and\s+metal\s+details?)\b/i;

export function stripStyleWorldBias(styleText) {
  const raw = String(styleText ?? "").trim();
  if (!raw) return "";
  const sentences = raw.split(/(?<=[.!?])\s+/);
  const kept = [];
  for (const sentence of sentences) {
    if (!WORLD_BIAS_CLAUSE_RE.test(sentence)) {
      kept.push(sentence.trim());
      continue;
    }
    const parts = sentence
      .replace(/[.!?]+$/, "")
      .split(/\s*,\s*/)
      .filter((part) => part.trim() && !WORLD_BIAS_CLAUSE_RE.test(part));
    if (parts.length) {
      kept.push(parts.join(", ") + ".");
    }
  }
  return kept.join(" ").replace(/\s+/g, " ").trim();
}

export function composeQuickPromptPreview(config) {
  const m = config?.profile;
  const axes = config?.axes;
  if (!m || !axes) return null;
  const preset = axes.preset?.[0];
  const wardrobe = axes.wardrobe?.[0];
  const neutral = Boolean(axes.neutral?.[0]);
  const p = m.presets?.[preset];
  if (!p || typeof m.wardrobes?.[wardrobe] !== "string") return null;
  const fields = {
    POSE: neutral ? m.neutralPose : p.pose,
    WARDROBE: m.wardrobes[wardrobe],
    ...(m.fields || {}),
  };
  if (neutral) fields.EQUIPMENT = NEUTRAL_EQUIPMENT;
  const values = { expression: p.expression, style: m.style, ...fields };
  for (const [k, list] of Object.entries(axes)) {
    if (["preset", "wardrobe", "neutral"].includes(k)) continue;
    if (Array.isArray(list) && list.length && Object.hasOwn(values, k)) {
      values[k] = list[0];
    }
  }
  values.POSE = String(values.POSE || "")
    .replaceAll(
      "{cloakMotion}",
      /\bcloak\b/i.test(String(values.WARDROBE || ""))
        ? "Wind lifts her cloak."
        : "",
    )
    .trim();
  const positive = [
    String(m.identity || "").replace("{expression}", () => values.expression),
    values.style,
    Object.keys(fields)
      .filter((k) => String(values[k] ?? "").trim() !== "")
      .map((k) => k + ": " + values[k])
      .join("\n"),
  ]
    .filter((block) => String(block ?? "").trim() !== "")
    .join("\n\n");
  return { positive, negative: String(m.negative || "") };
}

export function quickStateFromRun(run, cellIndex = null) {
  const cfg = run?.config;
  const profile = cfg?.profile;
  if (!profile) throw Error("Run profile unavailable");
  const cell =
    cellIndex !== null &&
    cellIndex !== undefined &&
    Number.isInteger(cellIndex) &&
    run.cells?.[cellIndex]
      ? run.cells[cellIndex]
      : null;

  const axes = cfg.axes || {};
  const choice = cell?.plan?.choice || null;

  const firstPreset = Object.keys(profile.presets || {})[0] || "";
  const firstWardrobe = Object.keys(profile.wardrobes || {})[0] || "";
  const presetKey = choice?.preset ?? axes.preset?.[0] ?? firstPreset;
  const neutral =
    choice?.neutral !== undefined
      ? Boolean(choice.neutral)
      : axes.neutral?.[0] !== undefined
        ? Boolean(axes.neutral[0])
        : true;
  const wardrobeKey = choice?.wardrobe ?? axes.wardrobe?.[0] ?? firstWardrobe;

  const customWardrobes = choice
    ? typeof choice.WARDROBE === "string"
      ? [choice.WARDROBE]
      : []
    : Array.isArray(axes.WARDROBE)
      ? axes.WARDROBE
      : [];
  const outfitMode = customWardrobes.length ? "custom" : wardrobeKey;
  const customOutfits = customWardrobes.join("\n");

  const customPosesList = choice
    ? typeof choice.POSE === "string"
      ? [choice.POSE]
      : []
    : Array.isArray(axes.POSE)
      ? axes.POSE
      : [];
  const poseMode = customPosesList.length
    ? "custom"
    : neutral
      ? "neutral"
      : "preset:" + presetKey;
  const customPoses = customPosesList.join("\n");

  const defs = effectiveQuickDefaults(profile, poseMode);
  const exprList = choice
    ? typeof choice.expression === "string"
      ? [choice.expression]
      : []
    : Array.isArray(axes.expression)
      ? axes.expression
      : [];
  const expression = exprList.length ? exprList.join("\n") : defs.expression;

  const fields = {};
  const omittedFields = [];
  for (const fieldKey of Object.keys(profile.fields || {})) {
    const rawVals = choice
      ? Object.hasOwn(choice, fieldKey)
        ? [choice[fieldKey]]
        : null
      : Array.isArray(axes[fieldKey])
        ? axes[fieldKey]
        : null;
    if (rawVals) {
      if (rawVals.length === 1 && String(rawVals[0]).trim() === "") {
        omittedFields.push(fieldKey);
        fields[fieldKey] = "";
      } else {
        fields[fieldKey] = rawVals.join("\n");
      }
    } else if (fieldKey === "SETTING") {
      fields[fieldKey] = profile.fields[fieldKey] ?? "";
    } else {
      fields[fieldKey] =
        fieldKey === "EQUIPMENT" && defs.neutral
          ? NEUTRAL_EQUIPMENT
          : (profile.fields[fieldKey] ?? "");
    }
  }

  const styleVals = choice
    ? typeof choice.style === "string"
      ? [choice.style]
      : []
    : Array.isArray(axes.style)
      ? axes.style
      : [];
  const style = styleVals.length ? styleVals.join("\n") : (profile.style ?? "");

  const seeds = cell
    ? String(cell.plan.seed)
    : Array.isArray(cfg.seeds) && cfg.seeds.length
      ? cfg.seeds.join(", ")
      : String(randomSeed());

  return {
    characterName: String(profile.name || "").trim(),
    profileId: cfg.profileId ?? null,
    templateId: cfg.templateId ?? null,
    runId: run.id ?? null,
    cellIndex: cell ? cell.n : null,
    state: {
      outfitMode,
      customOutfits,
      poseMode,
      customPoses,
      expression,
      fields,
      omittedFields,
      style,
      seeds,
    },
  };
}

export function estimateJobCount(axes = {}, seeds = []) {
  const seedCount = Array.isArray(seeds) ? seeds.length : 0;
  if (!seedCount) {
    return {
      total: 0,
      parts: [],
      overLimit: false,
      summary: "Enter at least one seed",
    };
  }
  const outfitCount = Array.isArray(axes.WARDROBE) && axes.WARDROBE.length
    ? axes.WARDROBE.length
    : Array.isArray(axes.wardrobe)
      ? axes.wardrobe.length
      : 0;
  const poseCount = Array.isArray(axes.POSE) && axes.POSE.length
    ? axes.POSE.length
    : Math.max(1, (axes.preset?.length || 1) * (axes.neutral?.length || 1));

  let rows = 1;
  for (const [, values] of Object.entries(axes)) {
    if (!Array.isArray(values) || !values.length) {
      return {
        total: 0,
        parts: [],
        overLimit: false,
        summary: "Select at least one outfit",
      };
    }
    rows *= values.length;
  }
  const total = rows * seedCount;

  const parts = [];
  const plural = (n, singular, pluralWord = singular + "s") =>
    `${n} ${n === 1 ? singular : pluralWord}`;
  parts.push(plural(outfitCount, "outfit"));
  parts.push(plural(poseCount, "pose"));
  if (Array.isArray(axes.expression) && axes.expression.length > 1) {
    parts.push(plural(axes.expression.length, "expression"));
  }
  if (Array.isArray(axes.SETTING) && axes.SETTING.length) {
    parts.push(plural(axes.SETTING.length, "setting"));
  }
  for (const [k, vals] of Object.entries(axes)) {
    if (
      ["preset", "neutral", "wardrobe", "WARDROBE", "POSE", "expression", "SETTING"].includes(
        k,
      )
    ) {
      continue;
    }
    if (Array.isArray(vals) && vals.length > 1) {
      parts.push(`${vals.length} ${describeField(k, "quick").label.toLowerCase()}`);
    }
  }
  parts.push(plural(seedCount, "seed"));

  const overLimit = total > MAX_CHARACTER_JOBS;
  const summary = overLimit
    ? `${total} jobs (max ${MAX_CHARACTER_JOBS}) · ${parts.join(" × ")}`
    : `${plural(total, "job")} · ${parts.join(" × ")}`;

  return { total, parts, overLimit, summary };
}

export function describeRunVariation(plan) {
  const choice = plan?.choice || {};
  const title = plan?.check
    ? plan.check
    : choice.WARDROBE
      ? "Custom outfit · " + summarizeSnippet(choice.WARDROBE, 52)
      : choice.wardrobe || "Variation";
  const details = [];
  if (choice.POSE) {
    details.push("Pose: " + summarizeSnippet(choice.POSE, 48));
  } else if (choice.neutral) {
    details.push("Neutral stance");
  } else if (choice.preset) {
    details.push("Preset " + choice.preset);
  }
  if (choice.expression) {
    details.push("Expression: " + summarizeSnippet(choice.expression, 36));
  }
  if (choice.SETTING) {
    details.push("Setting: " + summarizeSnippet(choice.SETTING, 48));
  }
  for (const [k, v] of Object.entries(choice)) {
    if (
      ["preset", "neutral", "wardrobe", "WARDROBE", "POSE", "expression", "SETTING"].includes(
        k,
      )
    ) {
      continue;
    }
    details.push(
      `${describeField(k, "quick").label}: ${String(v ?? "").trim() === "" ? "omitted" : summarizeSnippet(v, 40)}`,
    );
  }
  return { title, details: details.join(" · ") };
}
