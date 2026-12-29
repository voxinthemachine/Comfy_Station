// Pure, deterministic guided character compiler and visual roster helpers for
// Creator Mode. Produces standard Comfy Station character profiles compatible
// with both Creator Mode and Power Mode, with zero hidden network calls.

import {
  NEUTRAL_EQUIPMENT,
  summarizeSnippet,
  stripStyleWorldBias,
  buildQuickSceneConfig,
  randomSeed,
} from "./character-scene.mjs";
import { buildGraph, studioValues } from "./recipe.mjs";

export const STYLE_PRESETS = [
  {
    id: "anime_2d",
    label: "2D Anime Illustration",
    tagline: "Crisp ink linework, expressive anime face, clean cel shading",
    prompt:
      "Original hand-drawn 2D anime character illustration, expressive facial design, clean varied-weight ink outlines, crisp two-to-three-tone cel shading, rich harmonious colors, fully illustrated, not photorealistic, not 3D-rendered.",
    extraNegative:
      "photorealistic, hyperrealistic, 3D render, CGI, plastic skin, soft airbrushed rendering",
  },
  {
    id: "painterly",
    label: "Painterly Fantasy",
    tagline: "Rich brushwork, atmospheric illustration, natural light",
    prompt:
      "Detailed painterly digital illustration, expressive brushwork, harmonious colors, clean anatomy, finely rendered fabric and textures, rich atmospheric depth, illustrated art style, not photorealistic.",
    extraNegative: "photorealistic, 3D render, CGI, plastic skin",
  },
  {
    id: "semi_realistic",
    label: "Semi-Realistic Concept Art",
    tagline: "Refined shading, natural proportions, crisp detail",
    prompt:
      "Semi-realistic character concept art, refined painterly shading, natural anatomy and proportions, crisp material detail, balanced lighting, studio art quality.",
    extraNegative: "chibi, flat cartoon, plastic skin, low quality",
  },
  {
    id: "comic",
    label: "Graphic Novel / Comic",
    tagline: "Bold ink lines, strong silhouette, vibrant color blocks",
    prompt:
      "Clean graphic novel illustration, bold varied-weight ink outlines, confident silhouette, vibrant flat color blocking with crisp cel shadows, expressive character art.",
    extraNegative: "photorealistic, 3D render, blurry line art",
  },
  {
    id: "custom",
    label: "Custom Style",
    tagline: "Write your own visual art style description",
    prompt: "",
    extraNegative: "",
  },
];

const BASE_NEGATIVE_TERMS = [
  "blurry",
  "low quality",
  "bad anatomy",
  "deformed hands",
  "extra fingers",
  "extra limbs",
  "duplicate face",
  "cropped head",
  "cropped feet",
  "watermark",
  "text",
  "logo",
  "low resolution",
];

const ANIMAL_EAR_RE =
  /\b(?:fox|cat|wolf|dog|bunny|rabbit|kemonomimi|animal|feline|canine)\s+ears?\b/i;

const EXPLICIT_TAIL_RE =
  /\b(?:fluffy|long|bushy|swishing|wagging|curled|fox|cat|wolf|bunny|animal)\s+tail\b/i;

const POSITIVE_NO_CLAUSE_RE =
  /\b(?:no|without)\s+([a-z][a-z -]{1,28}?)(?=[.,;\n]|$)/gi;

const NEGATION_STOPWORDS = new Set([
  "carried gear",
  "gear",
  "props",
  "weapons",
  "weapon",
  "background",
  "scenery",
  "extra",
  "other",
  "visible",
]);

function dedupeTerms(list) {
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    for (const part of String(raw ?? "").split(/[,\n]+/)) {
      const clean = part.trim().replace(/[.]+$/, "").trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

function cleanSentence(text) {
  const s = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";
  return /[.!?]$/.test(s) ? s : s + ".";
}

function extractMirroredNegations(identityText) {
  const found = [];
  POSITIVE_NO_CLAUSE_RE.lastIndex = 0;
  let match;
  while ((match = POSITIVE_NO_CLAUSE_RE.exec(identityText)) !== null) {
    const cleaned = match[1]
      .toLowerCase()
      .replace(/^(?:a|an|any|visible|stray|extra)\s+/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned || cleaned.length < 3 || NEGATION_STOPWORDS.has(cleaned))
      continue;
    found.push(cleaned);
  }
  return found;
}

export function getStylePreset(id) {
  return STYLE_PRESETS.find((p) => p.id === id) || STYLE_PRESETS[0];
}

/**
 * Compile plain-English guided wizard inputs into a standard Comfy Station
 * character profile ready for `POST /api/characters` (`op: "save"`).
 */
export function compileCharacterProfile(input = {}) {
  const name = String(input.name ?? "").trim();
  if (!name) throw Error("Enter a character name.");
  if (name.length > 80) throw Error("Character name must be 80 characters or fewer.");

  const preset = getStylePreset(input.stylePreset || "anime_2d");
  const style =
    preset.id === "custom"
      ? String(input.customStyle ?? "").trim()
      : String(input.customStyle ?? "").trim() || preset.prompt;
  if (!style) throw Error("Choose an art style or write a custom style description.");

  const who = String(input.who ?? "").trim();
  const face = String(input.face ?? "").trim();
  const hair = String(input.hair ?? "").trim();
  const features = String(input.features ?? "").trim();
  if (!who && !face && !hair) {
    throw Error(
      "Describe at least basic appearance details (who they are, face, or hair).",
    );
  }

  const wardrobe = String(input.wardrobe ?? "").trim();
  if (!wardrobe) throw Error("Describe a starter outfit for this character.");
  const secondWardrobe = String(input.secondWardrobe ?? "").trim();

  const setting = String(input.setting ?? "").trim();
  if (!setting) throw Error("Describe a default setting or background.");

  const props = String(input.props ?? "").trim() || NEUTRAL_EQUIPMENT;
  const lighting =
    String(input.lighting ?? "").trim() ||
    "Balanced natural lighting matching the setting, clear facial illumination.";

  // Assemble structured identity with guaranteed {expression} placeholder.
  const identityParts = [];
  if (who) identityParts.push(cleanSentence(who));
  const faceCombined = [face, features].filter(Boolean).join(", ");
  const rawCombined = [who, face, hair, features].join(" ");
  const hasExprToken = rawCombined.includes("{expression}");
  if (faceCombined) {
    const faceClause = hasExprToken
      ? cleanSentence(faceCombined)
      : cleanSentence(faceCombined.replace(/[.!?]+$/, "") + ", {expression}");
    identityParts.push(faceClause);
  } else if (!hasExprToken) {
    identityParts.push("Expressive face with {expression}.");
  }
  if (hair) identityParts.push(cleanSentence(hair));
  identityParts.push(
    "Consistent facial structure, eye color, hair, markings, and body proportions.",
  );
  const identity = identityParts.join(" ").replace(/\s+/g, " ").trim();

  // Assemble automatic negative prompt with anti-prior mirroring.
  const autoNegatives = [...BASE_NEGATIVE_TERMS];
  if (preset.extraNegative) autoNegatives.push(preset.extraNegative);
  if (input.avoid) autoNegatives.push(input.avoid);
  const mirrored = extractMirroredNegations(identity);
  autoNegatives.push(...mirrored);

  // Automatic species anti-prior guard for animal ears without explicit tail request.
  const identityWithoutNoTail = identity.replace(/\bno\s+[\w\s-]*tail\b/gi, "");
  if (
    ANIMAL_EAR_RE.test(identity) &&
    !EXPLICIT_TAIL_RE.test(identityWithoutNoTail)
  ) {
    autoNegatives.push("animal tail", "extra tails", "animal muzzle");
  }
  const negative = dedupeTerms(autoNegatives).join(", ");

  const wardrobes = { W01: wardrobe };
  if (secondWardrobe && secondWardrobe !== wardrobe) {
    wardrobes.W02 = secondWardrobe;
  }

  const profile = {
    name,
    identity,
    style,
    negative,
    neutralPose:
      "Standing upright facing the viewer in a relaxed full-body neutral pose, arms slightly away from sides, both boots visible with clean top and bottom margins, empty hands.",
    fields: {
      EQUIPMENT: props,
      SETTING: setting,
      COMPOSITION:
        "Vertical full-body portrait showing head to boots with clean top and bottom margins.",
      LIGHTING: lighting,
    },
    wardrobes,
    presets: {
      P01: {
        expression: "calm confident smile",
        pose: "Standing relaxed three-quarter turn, weight on one foot, natural posture, full figure inside frame.",
      },
    },
    seeds: [123456790, 123456791, 123456792],
  };

  if (Array.isArray(input.traits)) {
    const cleaned = input.traits
      .map((s) => String(s ?? "").trim())
      .filter(Boolean)
      .slice(0, 20);
    if (cleaned.length) profile.traits = cleaned;
  }

  return profile;
}

export function characterInitials(name) {
  const words = String(name ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

/**
 * Build display metadata for each character card in the Creator Mode Roster.
 */
export function buildCharacterRosterCards(library = {}, references = []) {
  const revisions = Array.isArray(library.revisions) ? library.revisions : [];
  const profileRevs = revisions.filter((r) => r.kind === "profile");
  const approvals = Array.isArray(library.approvals) ? library.approvals : [];
  const refs = Array.isArray(references) ? references : [];

  const list =
    Array.isArray(library.characters) && library.characters.length
      ? library.characters
      : (() => {
          const map = new Map();
          for (const r of profileRevs) {
            const name = String(r.value?.name || "").trim();
            const key = name.toLowerCase();
            if (!key) continue;
            if (!map.has(key)) {
              map.set(key, {
                key,
                name,
                defaultRevision:
                  library.characterDefaults?.[key] ?? r.id,
                revisionIds: [],
                runCount: 0,
                approvalCount: 0,
              });
            }
            map.get(key).revisionIds.push(r.id);
          }
          return [...map.values()];
        })();

  return list.map((char) => {
    const defRev =
      profileRevs.find((r) => r.id === char.defaultRevision) ||
      profileRevs.find((r) => char.revisionIds?.includes(r.id));
    const profile = defRev?.value || { name: char.name };
    const revSet = new Set(char.revisionIds || (defRev ? [defRev.id] : []));

    // Prefer approved visual reference for the default revision, then any approval for this character,
    // then the most recent verified run image for this character.
    const defaultApproval = approvals.find((a) => a.profile === char.defaultRevision);
    const anyApproval = defaultApproval || approvals.find((a) => revSet.has(a.profile));
    const latestRef = refs.find(
      (r) =>
        revSet.has(r.profileId) ||
        String(r.name || "").trim().toLowerCase() === char.key,
    );

    const portraitJob = anyApproval?.job || latestRef?.job || null;
    const portraitKind = anyApproval
      ? "approved"
      : latestRef
        ? "latest"
        : "none";

    const wardrobeKeys = Object.keys(profile.wardrobes || {});
    const presetKeys = Object.keys(profile.presets || {});
    const cleanIdentity = String(profile.identity || "")
      .replaceAll("{expression}", "expressive gaze")
      .trim();

    return {
      key: char.key,
      name: char.name || profile.name || "Character",
      initials: characterInitials(char.name || profile.name),
      defaultRevision: char.defaultRevision,
      revisionCount: (char.revisionIds || []).length || 1,
      runCount: Number(char.runCount || 0),
      wardrobeKeys,
      wardrobeCount: wardrobeKeys.length,
      presetCount: presetKeys.length,
      identitySnippet: summarizeSnippet(cleanIdentity, 115),
      settingSnippet: summarizeSnippet(profile.fields?.SETTING || "", 76),
      portraitUrl: portraitJob
        ? `/api/characters/${portraitJob}/image`
        : null,
      portraitKind,
    };
  });
}

// Creator Mode Scene Studio presets & pure scene builder helpers

export const CREATOR_POSE_PRESETS = [
  {
    id: "neutral",
    label: "Neutral standing",
    mode: "neutral",
    text: "",
  },
  {
    id: "relaxed",
    label: "Relaxed leaning",
    mode: "custom",
    text: "Leaning casually with one shoulder relaxed, weight shifted to one hip, natural comfortable stance, full figure visible.",
  },
  {
    id: "walking",
    label: "Walking forward",
    mode: "custom",
    text: "Mid-stride walking forward naturally toward the camera, relaxed swinging arms, confident movement.",
  },
  {
    id: "seated",
    label: "Seated",
    mode: "custom",
    text: "Seated comfortably with relaxed posture, turning slightly toward the viewer, natural hand placement.",
  },
  {
    id: "over_shoulder",
    label: "Looking over shoulder",
    mode: "custom",
    text: "Standing turned three-quarters away, glancing back over the shoulder toward the viewer with a poised stance.",
  },
  {
    id: "action",
    label: "Dynamic action",
    mode: "custom",
    text: "Dynamic athletic action stance, torso angled forward, strong sense of motion and energy.",
  },
];

export const CREATOR_EXPRESSION_PRESETS = [
  "calm confident smile",
  "playful mischievous smirk",
  "warm genuine laugh",
  "focused determined gaze",
  "soft thoughtful expression",
];

export const CREATOR_LIGHTING_PRESETS = [
  {
    id: "match_setting",
    label: "Match setting",
    omit: true,
    text: "",
  },
  {
    id: "default",
    label: "Character default",
    omit: false,
    text: null,
  },
  {
    id: "daylight",
    label: "Soft daylight",
    omit: false,
    text: "Soft natural daylight, even flattering illumination across the face and clothing.",
  },
  {
    id: "golden_hour",
    label: "Golden hour",
    omit: false,
    text: "Warm golden hour sunlight with gentle rim lighting and soft elongated shadows.",
  },
  {
    id: "torchlight",
    label: "Torch / candlelight",
    omit: false,
    text: "Warm flickering torchlight and candlelight, rich dramatic shadows and atmospheric glow.",
  },
  {
    id: "neon_night",
    label: "Moody night / neon",
    omit: false,
    text: "Atmospheric night lighting with cool ambient shadows and colorful practical highlights.",
  },
  {
    id: "custom",
    label: "Custom lighting",
    omit: false,
    text: "",
  },
];

export const CREATOR_FRAMING_PRESETS = [
  {
    id: "full_body",
    label: "Full body",
    omit: false,
    text: "Vertical full-body shot showing head to boots with clean top and bottom margins.",
  },
  {
    id: "waist_up",
    label: "Waist up",
    omit: false,
    text: "Waist-up medium portrait shot, clear upper body and clothing detail, clean headroom.",
  },
  {
    id: "portrait",
    label: "Close-up portrait",
    omit: false,
    text: "Close-up head-and-shoulders portrait, crisp facial detail, soft background separation.",
  },
  {
    id: "auto",
    label: "Let pose decide",
    omit: true,
    text: "",
  },
];

export const FREEFORM_ASPECT_PRESETS = [
  { id: "portrait", label: "Portrait (2:3)", width: 832, height: 1216 },
  { id: "square", label: "Square (1:1)", width: 1024, height: 1024 },
  { id: "landscape", label: "Landscape (3:2)", width: 1216, height: 832 },
];

export function extractFreeformDraft({
  info,
  graph,
  width,
  height,
  keepSeed = false,
} = {}) {
  const studio = graph ? studioValues(graph) : null;
  const positive = String(info?.positive ?? studio?.positive ?? "").trim();
  if (!positive) return null;
  const negative = String(info?.negative ?? studio?.negative ?? "");
  const w = Number(width ?? studio?.width);
  const h = Number(height ?? studio?.height);
  let aspectId = "portrait";
  if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
    const ratio = w / h;
    let bestDiff = Infinity;
    for (const preset of FREEFORM_ASPECT_PRESETS) {
      const diff = Math.abs(ratio - preset.width / preset.height);
      if (diff < bestDiff) {
        bestDiff = diff;
        aspectId = preset.id;
      }
    }
  }
  const nodes = graph ? Object.values(graph) : [];
  const family = nodes.some(
    (n) => n?.class_type === "UNETLoader" || n?.class_type === "CLIPLoader",
  )
    ? "separate"
    : "checkpoint";
  const rawSeed = info?.seed ?? studio?.seed;
  const seed =
    keepSeed && rawSeed != null && /^\d{1,20}$/.test(String(rawSeed))
      ? String(rawSeed)
      : "";
  return {
    positive,
    negative,
    aspectId,
    family,
    seed,
  };
}

export function buildFreeformGraph(
  recipe,
  baseValues,
  { positive, negative = "", width, height, seed },
) {
  return buildGraph(recipe, {
    ...baseValues,
    positive,
    negative,
    width,
    height,
    batch_size: 1,
    seed,
  });
}

export function generateSeedList(count = 1, getRandomValues) {
  const n = Math.max(1, Math.min(4, Number(count) || 1));
  const seen = new Set();
  const out = [];
  while (out.length < n) {
    const s = randomSeed(getRandomValues);
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

/**
 * Compile Creator Scene Studio inputs into a standard Comfy Station character
 * run config via buildQuickSceneConfig, applying smart framing, lighting, and
 * optional world-bias neutralization deterministically.
 */
export function shortPillLabel(key, text, maxLen = 22) {
  const cleanKey = String(key ?? "").trim();
  if (!/^[WP]\d+$/i.test(cleanKey)) return cleanKey;
  const firstClause = String(text ?? "")
    .split(/[.,;\n]/)[0]
    .replace(/\s+/g, " ")
    .trim();
  if (!firstClause) return cleanKey;
  let snippet = firstClause;
  if (firstClause.length > maxLen) {
    const cut = firstClause.slice(0, Math.max(1, maxLen - 1));
    const lastSpace = cut.lastIndexOf(" ");
    snippet =
      (lastSpace >= Math.floor(maxLen / 2) ? cut.slice(0, lastSpace) : cut).trimEnd() +
      "…";
  }
  return `${cleanKey} · ${snippet}`;
}

export function buildCreatorSceneConfig({ profile, template, scene }) {
  const fields = {};
  const omittedFields = [];

  if (Object.hasOwn(profile?.fields || {}, "SETTING")) {
    fields.SETTING = String(scene?.setting ?? profile.fields.SETTING ?? "");
  }

  // Props / Hands
  if (Object.hasOwn(profile?.fields || {}, "EQUIPMENT")) {
    const propsText = String(scene?.props ?? "").trim();
    fields.EQUIPMENT = propsText || NEUTRAL_EQUIPMENT;
  }

  // Lighting
  if (Object.hasOwn(profile?.fields || {}, "LIGHTING")) {
    const lPreset =
      CREATOR_LIGHTING_PRESETS.find((p) => p.id === scene?.lightingMode) ||
      CREATOR_LIGHTING_PRESETS[0];
    if (lPreset.omit) {
      omittedFields.push("LIGHTING");
      fields.LIGHTING = "";
    } else if (lPreset.id === "default") {
      fields.LIGHTING = String(profile.fields.LIGHTING ?? "");
    } else if (lPreset.id === "custom") {
      const customL = String(scene?.customLighting ?? "").trim();
      if (customL) fields.LIGHTING = customL;
      else {
        omittedFields.push("LIGHTING");
        fields.LIGHTING = "";
      }
    } else {
      fields.LIGHTING = lPreset.text;
    }
  }

  // Shot Framing (uses COMPOSITION field when present, otherwise folds into POSE so
  // legacy profiles without a COMPOSITION field still honor framing choices)
  const fPreset =
    CREATOR_FRAMING_PRESETS.find((p) => p.id === scene?.framingMode) ||
    CREATOR_FRAMING_PRESETS[0];
  let framingFallbackText = "";
  if (Object.hasOwn(profile?.fields || {}, "COMPOSITION")) {
    if (fPreset.omit) {
      omittedFields.push("COMPOSITION");
      fields.COMPOSITION = "";
    } else {
      fields.COMPOSITION = fPreset.text;
    }
  } else if (!fPreset.omit && fPreset.text) {
    framingFallbackText = fPreset.text;
  }

  // Neutralize world/background bias in art style when requested
  let style = String(profile?.style ?? "");
  if (scene?.neutralizeStyleBias) {
    const stripped = stripStyleWorldBias(style);
    if (stripped) style = stripped;
  } else if (typeof scene?.customStyle === "string" && scene.customStyle.trim()) {
    style = scene.customStyle.trim();
  }

  // Pose
  let poseMode = scene?.poseMode || "neutral";
  let customPoses = String(scene?.customPoses ?? "");
  if (poseMode === "custom" && !customPoses.trim()) {
    poseMode = "neutral";
  }
  if (framingFallbackText) {
    const basePose =
      poseMode === "custom"
        ? customPoses
        : poseMode.startsWith("preset:")
          ? String(profile?.presets?.[poseMode.slice(7)]?.pose || "")
          : String(profile?.neutralPose || "");
    const lines = basePose
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    poseMode = "custom";
    customPoses = (lines.length ? lines : [""])
      .map((line) => (line ? `${framingFallbackText} ${line}` : framingFallbackText))
      .join("\n");
  }

  return buildQuickSceneConfig({
    profile,
    template,
    state: {
      outfitMode: scene?.outfitMode || Object.keys(profile?.wardrobes || {})[0],
      customOutfits: String(scene?.customOutfits ?? ""),
      poseMode,
      customPoses,
      expression: String(scene?.expression ?? ""),
      fields,
      omittedFields,
      style,
      seeds: String(scene?.seeds ?? ""),
    },
  });
}

