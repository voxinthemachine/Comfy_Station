import {
  genericValidationVersion,
  characterValidationConfig,
} from "../dist/validation.mjs";
import { normalizeTraits } from "../dist/identity.mjs";
import { validateWorkflow, checkPortable } from "../dist/core.mjs";

export const starterProfile = {
  name: "Sample Character",
  identity:
    "Character portrait, expressive features, {expression}, consistent face and hair details.",
  style: "Clean studio illustration, crisp linework, balanced shading.",
  negative:
    "blurry, low quality, deformed hands, extra limbs, watermark, text, cropped head",
  neutralPose:
    "Standing full-body neutral pose, relaxed arms at sides, facing camera, clear silhouette.",
  fields: {
    SETTING: "Quiet sunlit courtyard with soft stone architecture in background.",
    LIGHTING: "Soft natural daylight, even facial illumination.",
    EQUIPMENT: "Empty hands, no carried gear.",
  },
  presets: {
    P01: {
      expression: "calm confident smile",
      pose: "Standing relaxed three-quarter turn, weight on one foot.",
    },
    P02: {
      expression: "focused determined gaze",
      pose: "Dynamic mid-stride forward step, dramatic coat motion.",
    },
  },
  wardrobes: {
    W00: "Simple dark studio tee and tailored trousers, plain boots.",
    W01: "Tailored navy travel jacket, cream shirt, dark trousers, leather boots.",
    W02: "Warm charcoal knit sweater, pleated skirt, dark tights, ankle boots.",
  },
  seeds: [123456789, 123456790, 123456791],
};

export const starterTemplate = {
  name: "Separate Loader (Starter)",
  graph: {
    1: {
      class_type: "UNETLoader",
      inputs: {
        unet_name: "sample_unet.safetensors",
        weight_dtype: "default",
      },
    },
    2: {
      class_type: "CLIPLoader",
      inputs: {
        clip_name: "sample_clip.safetensors",
        type: "stable_diffusion",
      },
    },
    3: {
      class_type: "VAELoader",
      inputs: {
        vae_name: "sample_vae.safetensors",
      },
    },
    4: {
      class_type: "CLIPTextEncode",
      inputs: {
        clip: ["2", 0],
        text: null,
      },
    },
    5: {
      class_type: "CLIPTextEncode",
      inputs: {
        clip: ["2", 0],
        text: null,
      },
    },
    6: {
      class_type: "EmptySD3LatentImage",
      inputs: {
        width: 832,
        height: 1216,
        batch_size: 1,
      },
    },
    7: {
      class_type: "KSampler",
      inputs: {
        model: ["1", 0],
        positive: ["4", 0],
        negative: ["5", 0],
        latent_image: ["6", 0],
        seed: null,
        steps: 30,
        cfg: 4.0,
        sampler_name: "er_sde",
        scheduler: "simple",
        denoise: 1.0,
      },
    },
    8: {
      class_type: "VAEDecode",
      inputs: {
        samples: ["7", 0],
        vae: ["3", 0],
      },
    },
    9: {
      class_type: "SaveImage",
      inputs: {
        images: ["8", 0],
        filename_prefix: null,
      },
    },
  },
  bindings: {
    positive: ["4", "CLIPTextEncode", "text"],
    negative: ["5", "CLIPTextEncode", "text"],
    seed: ["7", "KSampler", "seed"],
    prefix: ["9", "SaveImage", "filename_prefix"],
  },
  extensions: [],
};

export function createStarterProfile(overrides = {}) {
  return {
    ...structuredClone(starterProfile),
    ...overrides,
  };
}

export function createStarterTemplate(overrides = {}) {
  return {
    ...structuredClone(starterTemplate),
    ...overrides,
  };
}

export function defaultSeed() {
  return {
    profiles: [structuredClone(starterProfile)],
    defaultIndex: 0,
    template: structuredClone(starterTemplate),
    isLegacy: false,
  };
}

function requireValue(ok, message) {
  if (!ok) throw Error(message);
}

// Structural contract for verified 9-node separate-loader templates (UNETLoader +
// CLIPLoader + VAELoader + EmptySD3LatentImage + 2x CLIPTextEncode + KSampler +
// VAEDecode + SaveImage). Allows any compatible model template rather than
// hardcoding a single private template JSON while still rejecting arbitrary or
// partially wired graphs.
export function isCompatibleSeparateTemplate(base) {
  try {
    if (!base || typeof base !== "object") return false;
    if (typeof base.name !== "string" || !base.name.trim()) return false;
    if (base.extensions !== undefined && !Array.isArray(base.extensions))
      return false;
    const graph = validateWorkflow(base.graph);
    const ids = Object.keys(graph);
    if (ids.length !== 9) return false;
    const b = base.bindings;
    if (!b || typeof b !== "object") return false;
    const linkId = (ref) =>
      Array.isArray(ref) &&
      ref.length === 2 &&
      typeof ref[0] === "string" &&
      ref[1] === 0
        ? ref[0]
        : null;
    const tuple = (key, expectedType) => {
      const t = b[key];
      if (!Array.isArray(t) || t.length !== 3) return null;
      const [id, type, input] = t;
      if (type !== expectedType) return null;
      const node = graph[id];
      if (!node || node.class_type !== expectedType) return null;
      if (node.inputs?.[input] !== null) return null;
      return { id, input, node };
    };
    const pos = tuple("positive", "CLIPTextEncode");
    const neg = tuple("negative", "CLIPTextEncode");
    const seed = tuple("seed", "KSampler");
    const prefix = tuple("prefix", "SaveImage");
    if (!pos || !neg || !seed || !prefix) return false;
    if (pos.id === neg.id) return false;
    const unetId = linkId(seed.node.inputs.model);
    const latentId = linkId(seed.node.inputs.latent_image);
    const posLink = linkId(seed.node.inputs.positive);
    const negLink = linkId(seed.node.inputs.negative);
    const posClipId = linkId(pos.node.inputs.clip);
    const negClipId = linkId(neg.node.inputs.clip);
    const decodeId = linkId(prefix.node.inputs.images);
    if (
      !unetId ||
      !latentId ||
      posLink !== pos.id ||
      negLink !== neg.id ||
      !posClipId ||
      posClipId !== negClipId ||
      !decodeId
    )
      return false;
    const decode = graph[decodeId];
    if (!decode || decode.class_type !== "VAEDecode") return false;
    const vaeId = linkId(decode.inputs?.vae);
    if (linkId(decode.inputs?.samples) !== seed.id || !vaeId) return false;
    if (graph[unetId]?.class_type !== "UNETLoader") return false;
    if (graph[posClipId]?.class_type !== "CLIPLoader") return false;
    if (graph[vaeId]?.class_type !== "VAELoader") return false;
    if (graph[latentId]?.class_type !== "EmptySD3LatentImage") return false;
    const seen = new Set([
      unetId,
      posClipId,
      vaeId,
      pos.id,
      neg.id,
      latentId,
      seed.id,
      decodeId,
      prefix.id,
    ]);
    return seen.size === 9;
  } catch {
    return false;
  }
}
export function resolveCell(m, t, choice, seed, prefix, info) {
  const { preset, wardrobe, neutral } = choice;
  if (m.traits !== undefined) normalizeTraits(m.traits);
  const p = m.presets[preset];
  requireValue(
    p && typeof m.wardrobes[wardrobe] === "string",
    "Unknown preset or wardrobe",
  );
  requireValue(
    Number.isSafeInteger(seed) && seed >= 0,
    "Expected non-negative safe integer seed",
  );
  const fields = {
    POSE: neutral ? m.neutralPose : p.pose,
    WARDROBE: m.wardrobes[wardrobe],
    ...m.fields,
  };
  if (neutral) fields.EQUIPMENT = "Empty hands, no carried gear.";
  const values = { expression: p.expression, style: m.style, ...fields };
  for (const [key, value] of Object.entries(choice)) {
    if (["preset", "wardrobe", "neutral"].includes(key)) continue;
    requireValue(Object.hasOwn(values, key), "Unknown variable: " + key);
    values[key] = value;
  }
  requireValue(
    [m.identity, m.negative, ...Object.values(values)].every(
      (x) => typeof x === "string",
    ),
    "Expected text modules",
  );
  values.POSE = values.POSE.replaceAll(
    "{cloakMotion}",
    /\bcloak\b/i.test(values.WARDROBE) ? "Wind lifts the cloak." : "",
  ).trim();
  const positive = [
    m.identity.replace("{expression}", () => values.expression),
    values.style,
    Object.keys(fields)
      .filter((k) => values[k].trim() !== "")
      .map((k) => k + ": " + values[k])
      .join("\n"),
  ]
    .filter((block) => block.trim() !== "")
    .join("\n\n");
  const inputs = { positive, negative: m.negative, seed, prefix };
  const graph = structuredClone(validateWorkflow(t.graph));
  requireValue(
    typeof t.name === "string" &&
      t.name.trim() &&
      typeof m.name === "string" &&
      m.name.trim(),
    "Name the profile and template",
  );
  requireValue(
    t.extensions === undefined || Array.isArray(t.extensions),
    "Expected template extensions list",
  );
  for (const [key, value] of Object.entries(inputs)) {
    requireValue(
      Array.isArray(t.bindings[key]) && t.bindings[key].length === 3,
      "Expected node, class and input for " + key,
    );
    const [id, type, input] = t.bindings[key];
    const node = graph[id];
    requireValue(
      node?.class_type === type && node.inputs[input] === null,
      "Invalid or duplicate binding: " + key,
    );
    if (info) {
      const spec = info[type]?.input;
      const kind = (spec?.required?.[input] ?? spec?.optional?.[input])?.[0];
      requireValue(
        kind === (key === "seed" ? "INT" : "STRING"),
        "Incompatible installed input: " + key,
      );
    }
    node.inputs[input] = value;
  }
  for (const node of Object.values(graph))
    requireValue(
      !Object.values(node.inputs).includes(null),
      "Unbound template input",
    );
  return { choice, values, ...inputs, graph };
}
export function matrix(config, id) {
  checkPortable(config);
  const { profile: m, template: t, axes, seeds } = config;
  requireValue(
    Array.isArray(seeds) &&
      seeds.length &&
      new Set(seeds).size === seeds.length,
    "Choose distinct seeds",
  );
  if (config.validation !== undefined) {
    if (config.validation === genericValidationVersion) {
      requireValue(!config.identityTrial, "Unknown or conflicting validation mode");
      const spec = config.validationSpec;
      requireValue(
        spec &&
          typeof spec === "object" &&
          typeof spec.controlPreset === "string" &&
          Object.hasOwn(m.presets || {}, spec.controlPreset) &&
          typeof spec.controlWardrobe === "string" &&
          Object.hasOwn(m.wardrobes || {}, spec.controlWardrobe) &&
          Array.isArray(spec.checks) &&
          spec.checks.length >= 2,
        "Invalid character validation spec",
      );
      const { controlPreset, controlWardrobe, checks } = spec;
      requireValue(
        checks[0]?.id === "control" && checks[0]?.axis === null,
        "First validation check must be the neutral control",
      );
      const allowedAxes = new Set(["WARDROBE", "POSE", "expression", "SETTING"]);
      for (let idx = 1; idx < checks.length; idx++) {
        const chk = checks[idx];
        requireValue(
          chk &&
            typeof chk.id === "string" &&
            chk.id.trim() &&
            typeof chk.label === "string" &&
            chk.label.trim() &&
            allowedAxes.has(chk.axis) &&
            chk.change &&
            typeof chk.change === "object" &&
            !Array.isArray(chk.change),
          "Invalid validation check: " + (chk?.id || idx),
        );
        if (chk.axis === "WARDROBE") {
          requireValue(
            typeof chk.change.wardrobe === "string" &&
              Object.hasOwn(m.wardrobes || {}, chk.change.wardrobe),
            "Unknown comparison wardrobe",
          );
        } else if (chk.axis === "SETTING") {
          requireValue(
            Object.hasOwn(m.fields || {}, "SETTING"),
            "Profile has no SETTING field",
          );
        }
      }
      requireValue(seeds.length * checks.length <= 96, "Maximum 96 jobs");
      requireValue(
        JSON.stringify(config).length * seeds.length * checks.length < 16000000,
        "Reduce template or matrix size",
      );
      requireValue(
        JSON.stringify(axes) ===
          JSON.stringify(
            characterValidationConfig(
              m,
              t,
              checks[0],
              seeds,
              controlPreset,
              controlWardrobe,
            ).axes,
          ),
        "Use the selected control preset and wardrobe",
      );
      let controls;
      return checks.flatMap((check) => {
        const plans = matrix(
          characterValidationConfig(
            m,
            t,
            check,
            seeds,
            controlPreset,
            controlWardrobe,
          ),
          id + "/" + check.id,
        );
        if (!check.axis) controls = plans;
        return plans.map((plan, i) => {
          const changed = Object.keys(plan.values).filter(
            (k) => plan.values[k] !== controls[i].values[k],
          );
          if (check.axis)
            requireValue(
              changed.length === 1 && changed[0] === check.axis,
              "Expected only " + check.axis + " to change",
            );
          return {
            ...plan,
            check: check.label,
            controlIndex: check.axis ? i : null,
          };
        });
      });
    }
    throw Error("Unknown or conflicting validation mode");
  }
  let rows = [{}];
  for (const [key, options] of Object.entries(axes)) {
    requireValue(
      Array.isArray(options) &&
        options.length &&
        new Set(options).size === options.length &&
        options.every((v) =>
          key === "neutral" ? typeof v === "boolean" : typeof v === "string",
        ),
      "Choose distinct values for " + key,
    );
    requireValue(
      rows.length * options.length * seeds.length <= 96,
      "Maximum 96 jobs",
    );
    rows = rows.flatMap((row) => options.map((v) => ({ ...row, [key]: v })));
  }
  requireValue(
    JSON.stringify(config).length * rows.length * seeds.length < 16000000,
    "Reduce template or matrix size",
  );
  requireValue(axes.preset && axes.wardrobe, "Select preset and wardrobe");
  return rows.flatMap((row, i) =>
    seeds.map((seed) =>
      resolveCell(
        m,
        t,
        row,
        seed,
        "ComfyStation/Characters/" + id + "/" + i + "-" + seed,
      ),
    ),
  );
}
