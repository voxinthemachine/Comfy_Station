import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isCompatibleSeparateTemplate } from "./characters.mjs";
import { checkCharacterLora, normalizeLoraSpec } from "./lora.mjs";

export const inpaintTemplateVersion = 1;
export const supportedInpaintTargets = Object.freeze([
  "hand",
  "face",
  "eyes",
  "braid",
  "markings",
  "wardrobe",
  "custom",
]);
export const supportedMaskChannels = Object.freeze([
  "red",
  "green",
  "blue",
  "alpha",
]);

const SHA_RE = /^[a-f0-9]{64}$/;
const SAFE_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function requireOk(ok, message) {
  if (!ok) throw Error(message);
}

function cleanPrompt(value, label, { allowEmpty = false } = {}) {
  requireOk(typeof value === "string", "Invalid " + label);
  requireOk(
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value),
    "Invalid control characters in " + label,
  );
  const trimmed = value.trim();
  requireOk(
    (allowEmpty || trimmed.length > 0) && trimmed.length <= 4000,
    "Invalid " + label + " length",
  );
  return trimmed;
}

function cleanShort(value, label) {
  requireOk(
    typeof value === "string" && value.trim().length > 0 && value.length <= 120,
    "Invalid " + label,
  );
  requireOk(!/[\x00-\x1f\x7f]/.test(value), "Invalid control characters in " + label);
  return value.trim();
}

function requirePositiveInt(value, label, min, max, multipleOf = 1) {
  requireOk(
    Number.isSafeInteger(value) && value >= min && value <= max && value % multipleOf === 0,
    `${label} must be an integer in [${min}, ${max}]` +
      (multipleOf > 1 ? ` divisible by ${multipleOf}` : ""),
  );
  return value;
}

function checkDenoise(value, label = "denoise") {
  requireOk(
    typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1,
    label + " must be a finite number in (0, 1]",
  );
  return Math.round(value * 1000) / 1000;
}

function validateImageRef(raw, prefix, label) {
  requireOk(raw && typeof raw === "object" && !Array.isArray(raw), `Expected ${label} object`);
  const job = String(raw.job ?? "");
  requireOk(SAFE_ID_RE.test(job), `Invalid ${label} job ID`);
  const sha256 = raw.sha256;
  requireOk(typeof sha256 === "string" && SHA_RE.test(sha256), `Invalid ${label} SHA-256`);
  const width = requirePositiveInt(raw.width, `${label}.width`, 32, 16384);
  const height = requirePositiveInt(raw.height, `${label}.height`, 32, 16384);
  const filename = `${prefix}-${sha256}.png`;
  if (raw.filename !== undefined) {
    requireOk(raw.filename === filename, `Unexpected ${label} filename`);
  }
  const out = { job, sha256, width, height, filename };
  if (raw.name !== undefined) out.name = cleanShort(raw.name, `${label}.name`);
  if (raw.baselineRun !== undefined && raw.baselineRun !== null) {
    requireOk(SAFE_ID_RE.test(String(raw.baselineRun)), `Invalid ${label}.baselineRun`);
    out.baselineRun = String(raw.baselineRun);
  }
  if (raw.baselineCell !== undefined && raw.baselineCell !== null) {
    requireOk(
      Number.isSafeInteger(raw.baselineCell) && raw.baselineCell >= 0,
      `Invalid ${label}.baselineCell`,
    );
    out.baselineCell = raw.baselineCell;
  }
  return Object.freeze(out);
}

export function normalizeInpaintSpec(spec) {
  requireOk(spec && typeof spec === "object" && !Array.isArray(spec), "Expected inpaint spec");
  const source = validateImageRef(spec.source, "inpaint-src", "source");
  const maskBase = validateImageRef(spec.mask, "inpaint-mask", "mask");
  const channel = spec.mask?.channel ?? "red";
  requireOk(
    supportedMaskChannels.includes(channel),
    "Unsupported mask channel: " + String(channel),
  );
  const featherPx = spec.mask?.featherPx ?? 16;
  requireOk(
    Number.isSafeInteger(featherPx) && featherPx >= 0 && featherPx <= 128,
    "mask.featherPx must be an integer in [0, 128]",
  );
  const mask = Object.freeze({ ...maskBase, channel, featherPx });

  const rawCrop = spec.crop;
  requireOk(rawCrop && typeof rawCrop === "object" && !Array.isArray(rawCrop), "Expected crop object");
  const cropX = requirePositiveInt(rawCrop.x, "crop.x", 0, source.width - 1);
  const cropY = requirePositiveInt(rawCrop.y, "crop.y", 0, source.height - 1);
  const cropW = requirePositiveInt(rawCrop.width, "crop.width", 64, source.width, 8);
  const cropH = requirePositiveInt(rawCrop.height, "crop.height", 64, source.height, 8);
  requireOk(
    cropX + cropW <= source.width && cropY + cropH <= source.height,
    "Crop box exceeds source image bounds",
  );
  requireOk(
    mask.width === cropW && mask.height === cropH,
    `Mask dimensions (${mask.width}x${mask.height}) must match crop dimensions (${cropW}x${cropH})`,
  );
  const crop = Object.freeze({ x: cropX, y: cropY, width: cropW, height: cropH });

  const rawWork = spec.workSize ?? { width: 768, height: 768 };
  requireOk(rawWork && typeof rawWork === "object" && !Array.isArray(rawWork), "Expected workSize object");
  const workSize = Object.freeze({
    width: requirePositiveInt(rawWork.width, "workSize.width", 256, 1536, 64),
    height: requirePositiveInt(rawWork.height, "workSize.height", 256, 1536, 64),
  });

  const target = spec.target ?? "custom";
  requireOk(
    supportedInpaintTargets.includes(target),
    "Unsupported inpaint target: " + String(target),
  );
  const denoise = checkDenoise(spec.denoise ?? 0.7);
  const steps = requirePositiveInt(spec.steps ?? 30, "steps", 1, 100);
  const cfg = spec.cfg ?? 4;
  requireOk(typeof cfg === "number" && Number.isFinite(cfg) && cfg >= 1 && cfg <= 15, "cfg must be in [1, 15]");
  const sampler = cleanShort(spec.sampler ?? "euler", "sampler");
  const scheduler = cleanShort(spec.scheduler ?? "simple", "scheduler");
  const differentialStrength = checkDenoise(
    spec.differentialStrength ?? 1,
    "differentialStrength",
  );
  const seed = spec.seed;
  requireOk(Number.isSafeInteger(seed) && seed >= 0, "Expected non-negative safe integer seed");
  const positive = cleanPrompt(spec.positive, "positive prompt");
  const negative = cleanPrompt(spec.negative ?? "", "negative prompt", { allowEmpty: true });

  let lora = null;
  if (spec.lora !== undefined && spec.lora !== null) {
    lora = normalizeLoraSpec(spec.lora);
    requireOk(lora.active, "Optional inpaint LoRA must have non-zero strength (omit lora for base-model inpainting)");
  }

  return Object.freeze({
    version: inpaintTemplateVersion,
    target,
    source,
    mask,
    crop,
    workSize,
    denoise,
    steps,
    cfg: Math.round(cfg * 100) / 100,
    sampler,
    scheduler,
    differentialStrength,
    seed,
    positive,
    negative,
    lora,
  });
}

function denoiseTag(denoise) {
  return "d" + String(Math.round(denoise * 1000)).padStart(3, "0");
}

// Build a non-destructive masked-inpainting graph on the verified 9-node separate-loader template.
// Always composites strictly inside the staged mask onto the untouched source canvas.
export function inpaintPlan(base, spec, prefix) {
  requireOk(
    isCompatibleSeparateTemplate(base),
    "Select a verified 9-node separate-loader workflow for masked inpainting",
  );
  const cleanPrefix = cleanShort(prefix, "output prefix");
  requireOk(
    !cleanPrefix.startsWith("/") &&
      !cleanPrefix.includes("\\") &&
      !cleanPrefix.split("/").some((seg) => !seg || seg === "." || seg === ".."),
    "Invalid output prefix path",
  );
  const normalized = normalizeInpaintSpec(spec);
  const graph = structuredClone(base.graph);
  const seedNodeId = base.bindings.seed[0];
  const posNodeId = base.bindings.positive[0];
  const negNodeId = base.bindings.negative[0];
  const prefixNodeId = base.bindings.prefix[0];
  const sampler = graph[seedNodeId];
  const positive = graph[posNodeId];
  const negative = graph[negNodeId];
  const save = graph[prefixNodeId];
  requireOk(
    sampler?.class_type === "KSampler" &&
      positive?.class_type === "CLIPTextEncode" &&
      negative?.class_type === "CLIPTextEncode" &&
      save?.class_type === "SaveImage",
    "Unexpected separate-loader template bindings",
  );

  // Remove EmptySD3LatentImage — latent comes from VAEEncode + SetLatentNoiseMask.
  const emptyLatentId = Array.isArray(sampler.inputs.latent_image)
    ? sampler.inputs.latent_image[0]
    : null;
  if (emptyLatentId && graph[emptyLatentId]?.class_type === "EmptySD3LatentImage") {
    delete graph[emptyLatentId];
  }

  const decodeId = Array.isArray(save.inputs.images) ? save.inputs.images[0] : "8";
  const decode = graph[decodeId];
  requireOk(decode?.class_type === "VAEDecode", "Unexpected VAEDecode binding");
  const vaeRef = decode.inputs.vae;

  let modelRef = sampler.inputs.model;
  let positiveText = normalized.positive;
  if (normalized.lora) {
    const lora = normalized.lora;
    if (lora.loader === "LoraLoaderModelOnly") {
      graph.station_character_lora = {
        class_type: "LoraLoaderModelOnly",
        inputs: {
          model: modelRef,
          lora_name: lora.manifest.name,
          strength_model: lora.strengthModel,
        },
      };
      modelRef = ["station_character_lora", 0];
    } else {
      requireOk(
        isDeepStrictEqual(positive.inputs.clip, negative.inputs.clip),
        "Positive and negative encoders must share the same CLIP source",
      );
      graph.station_character_lora = {
        class_type: "LoraLoader",
        inputs: {
          model: modelRef,
          clip: positive.inputs.clip,
          lora_name: lora.manifest.name,
          strength_model: lora.strengthModel,
          strength_clip: lora.strengthClip,
        },
      };
      modelRef = ["station_character_lora", 0];
      positive.inputs.clip = ["station_character_lora", 1];
      negative.inputs.clip = ["station_character_lora", 1];
    }
    if (lora.trigger) {
      positiveText = lora.trigger + ", " + positiveText;
    }
  }

  positive.inputs[base.bindings.positive[2]] = positiveText;
  negative.inputs[base.bindings.negative[2]] = normalized.negative;

  graph.inpaint_source = {
    class_type: "LoadImage",
    inputs: { image: normalized.source.filename },
  };
  graph.inpaint_mask = {
    class_type: "LoadImageMask",
    inputs: {
      image: normalized.mask.filename,
      channel: normalized.mask.channel,
    },
  };
  graph.inpaint_crop = {
    class_type: "ImageCrop",
    inputs: {
      image: ["inpaint_source", 0],
      width: normalized.crop.width,
      height: normalized.crop.height,
      x: normalized.crop.x,
      y: normalized.crop.y,
    },
  };
  graph.inpaint_up = {
    class_type: "ImageScale",
    inputs: {
      image: ["inpaint_crop", 0],
      upscale_method: "lanczos",
      width: normalized.workSize.width,
      height: normalized.workSize.height,
      crop: "disabled",
    },
  };
  graph.inpaint_encode = {
    class_type: "VAEEncode",
    inputs: {
      pixels: ["inpaint_up", 0],
      vae: vaeRef,
    },
  };
  graph.inpaint_lmask = {
    class_type: "SetLatentNoiseMask",
    inputs: {
      samples: ["inpaint_encode", 0],
      mask: ["inpaint_mask", 0],
    },
  };
  graph.inpaint_diff = {
    class_type: "DifferentialDiffusion",
    inputs: {
      model: modelRef,
      strength: normalized.differentialStrength,
    },
  };
  graph.inpaint_down = {
    class_type: "ImageScale",
    inputs: {
      image: [decodeId, 0],
      upscale_method: "lanczos",
      width: normalized.crop.width,
      height: normalized.crop.height,
      crop: "disabled",
    },
  };
  graph.inpaint_composite = {
    class_type: "ImageCompositeMasked",
    inputs: {
      destination: ["inpaint_source", 0],
      source: ["inpaint_down", 0],
      x: normalized.crop.x,
      y: normalized.crop.y,
      resize_source: false,
      mask: ["inpaint_mask", 0],
    },
  };

  sampler.inputs.model = ["inpaint_diff", 0];
  sampler.inputs.latent_image = ["inpaint_lmask", 0];
  sampler.inputs.seed = normalized.seed;
  sampler.inputs.steps = normalized.steps;
  sampler.inputs.cfg = normalized.cfg;
  sampler.inputs.sampler_name = normalized.sampler;
  sampler.inputs.scheduler = normalized.scheduler;
  sampler.inputs.denoise = normalized.denoise;

  save.inputs.images = ["inpaint_composite", 0];
  save.inputs[base.bindings.prefix[2]] = cleanPrefix;

  const out = {
    prefix: cleanPrefix,
    seed: normalized.seed,
    positive: positiveText,
    negative: normalized.negative,
    controlJob: normalized.source.job,
    graph,
    inpaint: normalized,
  };
  if (normalized.lora) out.lora = normalized.lora;
  return out;
}

// Build a deterministic denoise sweep from one immutable source and mask.
export function inpaintSweepPlans(base, spec, prefixBase) {
  requireOk(spec && typeof spec === "object" && !Array.isArray(spec), "Expected inpaint sweep spec");
  const rawDenoises = spec.denoises;
  requireOk(
    Array.isArray(rawDenoises) && rawDenoises.length >= 1 && rawDenoises.length <= 8,
    "Choose 1 to 8 denoise values",
  );
  const denoises = rawDenoises.map((d) => checkDenoise(d, "denoise"));
  requireOk(new Set(denoises).size === denoises.length, "Choose distinct denoise values");
  const ordered = [...denoises].sort((a, b) => a - b);
  return ordered.map((denoise) =>
    inpaintPlan(
      base,
      { ...spec, denoise },
      `${prefixBase}-inpaint-${denoiseTag(denoise)}`,
    ),
  );
}

export async function checkInpaint(
  info,
  catalog,
  inpaintRecord,
  { evaluationConditioning = false } = {},
) {
  requireOk(inpaintRecord && typeof inpaintRecord === "object", "Missing inpaint metadata");
  requireOk(
    inpaintRecord.version === inpaintTemplateVersion,
    "Unsupported inpaint template version",
  );
  const normalized = normalizeInpaintSpec(inpaintRecord);

  const requiredOutputs = {
    LoadImage: "IMAGE",
    LoadImageMask: "MASK",
    ImageCrop: "IMAGE",
    ImageScale: "IMAGE",
    VAEEncode: "LATENT",
    SetLatentNoiseMask: "LATENT",
    DifferentialDiffusion: "MODEL",
    ImageCompositeMasked: "IMAGE",
    VAEDecode: "IMAGE",
  };
  for (const [cls, expectedOut] of Object.entries(requiredOutputs)) {
    const node = info?.[cls];
    requireOk(
      Boolean(node) && node.output?.[0] === expectedOut,
      `Required inpainting node ${cls} is missing or incompatible. Nothing submitted.`,
    );
  }
  const maskChannels = info.LoadImageMask?.input?.required?.channel?.[0];
  requireOk(
    Array.isArray(maskChannels) && maskChannels.includes(normalized.mask.channel),
    `LoadImageMask does not support channel ${normalized.mask.channel}`,
  );
  const ksReq = info?.KSampler?.input?.required;
  requireOk(
    Array.isArray(ksReq?.sampler_name?.[0]) &&
      ksReq.sampler_name[0].includes(normalized.sampler),
    `KSampler does not support sampler ${normalized.sampler}`,
  );
  requireOk(
    Array.isArray(ksReq?.scheduler?.[0]) &&
      ksReq.scheduler[0].includes(normalized.scheduler),
    `KSampler does not support scheduler ${normalized.scheduler}`,
  );

  let loraVerified = null;
  if (normalized.lora) {
    loraVerified = await checkCharacterLora(info, catalog, normalized.lora, {
      evaluationConditioning,
    });
  }
  return {
    version: inpaintTemplateVersion,
    sourceFilename: normalized.source.filename,
    maskFilename: normalized.mask.filename,
    lora: loraVerified,
  };
}

async function stagePngInput(prefix, filename, hash, bytes, api, label) {
  if (sha(bytes) !== hash || filename !== `${prefix}-${hash}.png`) {
    throw Error(`${label} PNG checksum mismatch`);
  }
  const path = "/view?" + new URLSearchParams({ type: "input", filename });
  let response = await api(path);
  if (response.status === 404) {
    const form = new FormData();
    form.append("image", new Blob([bytes], { type: "image/png" }), filename);
    form.append("type", "input");
    // Never overwrite an existing ComfyUI input, including on retry.
    const upload = await api("/upload/image", form);
    if (!upload.ok) throw Error(`ComfyUI rejected the ${label} upload`);
    const result = await upload.json();
    if (result.name !== filename || result.type !== "input" || result.subfolder) {
      throw Error(`ComfyUI changed the ${label} location`);
    }
    response = await api(path);
  }
  if (!response.ok || sha(Buffer.from(await response.arrayBuffer())) !== hash) {
    throw Error(`ComfyUI input does not match the ${label} PNG`);
  }
}

export async function stageInpaintInputs(inpaintRecord, sourceBytes, maskBytes, api) {
  const normalized = normalizeInpaintSpec(inpaintRecord);
  await stagePngInput(
    "inpaint-src",
    normalized.source.filename,
    normalized.source.sha256,
    sourceBytes,
    api,
    "inpaint source",
  );
  await stagePngInput(
    "inpaint-mask",
    normalized.mask.filename,
    normalized.mask.sha256,
    maskBytes,
    api,
    "inpaint mask",
  );
}
