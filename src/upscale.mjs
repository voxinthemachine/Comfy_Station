import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isCompatibleSeparateTemplate } from "./characters.mjs";
import { checkCharacterLora, normalizeLoraSpec } from "./lora.mjs";

export const upscaleTemplateVersion = 1;
export const supportedUpscaleModes = Object.freeze([
  "model_only",
  "model_plus_refine",
  "lanczos_plus_refine",
]);
export const supportedScaleMethods = Object.freeze([
  "lanczos",
  "bicubic",
  "bilinear",
  "area",
  "nearest-exact",
]);

export const MAX_MODEL_ONLY_PIXELS = 17_000_000; // ~4x of 832x1216 (16.2 MP), well below 40 MP gallery cap
export const MAX_REFINE_PIXELS = 4_500_000; // ~2x of 832x1216 (4.05 MP), safe for 11 GiB VRAM

const SHA_RE = /^[a-f0-9]{64}$/;
const SAFE_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const RESTRICTED_LICENSE_RE = /(?:non[- ]?commercial|circlestone|(?<![a-z0-9])nc(?![a-z0-9]))/i;

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function requireOk(ok, message) {
  if (!ok) throw Error(message);
}

function cleanText(value, label, maxLen = 240) {
  requireOk(
    typeof value === "string" && value.trim().length > 0 && value.length <= maxLen,
    "Invalid " + label,
  );
  requireOk(!/[\x00-\x1f\x7f]/.test(value), "Invalid control characters in " + label);
  return value.trim();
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

function requireInt(value, label, min, max, multipleOf = 1) {
  requireOk(
    Number.isSafeInteger(value) && value >= min && value <= max && value % multipleOf === 0,
    `${label} must be an integer in [${min}, ${max}]` +
      (multipleOf > 1 ? ` divisible by ${multipleOf}` : ""),
  );
  return value;
}

function checkRefineDenoise(value, label = "denoise") {
  requireOk(
    typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 0.65,
    label + " must be a finite number in (0, 0.65]",
  );
  return Math.round(value * 1000) / 1000;
}

export function validateUpscalerManifest(raw) {
  requireOk(raw && typeof raw === "object" && !Array.isArray(raw), "Expected upscaler manifest object");
  const name = cleanText(raw.name, "upscaler filename");
  requireOk(
    name === raw.name &&
      !name.startsWith("/") &&
      !name.includes("\\") &&
      !name.split("/").some((seg) => !seg || seg === "." || seg === "..") &&
      (name.endsWith(".pth") || name.endsWith(".safetensors") || name.endsWith(".pt")),
    "Upscaler filename must be a safe relative .pth, .pt, or .safetensors path",
  );
  const sha256 = raw.sha256;
  requireOk(typeof sha256 === "string" && SHA_RE.test(sha256), "Upscaler manifest requires a 64-hex SHA-256");
  const license = cleanText(raw.license, "upscaler license");
  const scale = requireInt(raw.scale, "upscaler.scale", 1, 8);
  requireOk(
    typeof raw.commercialCleared === "boolean",
    "Upscaler manifest requires explicit boolean commercialCleared",
  );
  if (raw.commercialCleared && RESTRICTED_LICENSE_RE.test(license)) {
    throw Error("Non-commercial or CircleStone upscaler license cannot be marked commercialCleared");
  }
  const out = {
    name,
    sha256,
    license,
    scale,
    commercialCleared: raw.commercialCleared,
  };
  if (raw.source !== undefined) out.source = cleanText(raw.source, "upscaler source");
  if (raw.revision !== undefined) out.revision = cleanText(raw.revision, "upscaler revision");
  return Object.freeze(out);
}

function validateSourceRef(raw) {
  requireOk(raw && typeof raw === "object" && !Array.isArray(raw), "Expected upscale source object");
  const job = String(raw.job ?? "");
  requireOk(SAFE_ID_RE.test(job), "Invalid upscale source job ID");
  const sha256 = raw.sha256;
  requireOk(typeof sha256 === "string" && SHA_RE.test(sha256), "Invalid upscale source SHA-256");
  const width = requireInt(raw.width, "source.width", 64, 8192);
  const height = requireInt(raw.height, "source.height", 64, 8192);
  const filename = `upscale-src-${sha256}.png`;
  if (raw.filename !== undefined) {
    requireOk(raw.filename === filename, "Unexpected upscale source filename");
  }
  const out = { job, sha256, width, height, filename };
  if (raw.name !== undefined) out.name = cleanText(raw.name, "source.name", 120);
  if (raw.baselineRun !== undefined && raw.baselineRun !== null) {
    requireOk(SAFE_ID_RE.test(String(raw.baselineRun)), "Invalid source.baselineRun");
    out.baselineRun = String(raw.baselineRun);
  }
  if (raw.baselineCell !== undefined && raw.baselineCell !== null) {
    requireOk(
      Number.isSafeInteger(raw.baselineCell) && raw.baselineCell >= 0,
      "Invalid source.baselineCell",
    );
    out.baselineCell = raw.baselineCell;
  }
  return Object.freeze(out);
}

function roundTo16(v) {
  return Math.max(64, Math.round(v / 16) * 16);
}

export function normalizeUpscaleSpec(spec) {
  requireOk(spec && typeof spec === "object" && !Array.isArray(spec), "Expected upscale spec");
  const mode = spec.mode ?? "model_only";
  requireOk(
    supportedUpscaleModes.includes(mode),
    "Unsupported upscale mode: " + String(mode),
  );
  const source = validateSourceRef(spec.source);
  const scaleFactor = spec.scaleFactor ?? 2;
  requireOk(
    typeof scaleFactor === "number" &&
      Number.isFinite(scaleFactor) &&
      scaleFactor >= 1.25 &&
      scaleFactor <= 4,
    "scaleFactor must be a finite number in [1.25, 4]",
  );
  const roundedScale = Math.round(scaleFactor * 1000) / 1000;
  const targetWidth =
    spec.targetWidth !== undefined
      ? requireInt(spec.targetWidth, "targetWidth", 128, 8192, 16)
      : roundTo16(source.width * roundedScale);
  const targetHeight =
    spec.targetHeight !== undefined
      ? requireInt(spec.targetHeight, "targetHeight", 128, 8192, 16)
      : roundTo16(source.height * roundedScale);
  requireOk(
    targetWidth > source.width || targetHeight > source.height,
    "Target dimensions must exceed source dimensions",
  );
  const targetPixels = targetWidth * targetHeight;
  const maxPixels = mode === "model_only" ? MAX_MODEL_ONLY_PIXELS : MAX_REFINE_PIXELS;
  requireOk(
    targetPixels <= maxPixels,
    `Target resolution ${targetWidth}x${targetHeight} (${targetPixels} px) exceeds ${mode} safety cap (${maxPixels} px)`,
  );

  const scaleMethod = spec.scaleMethod ?? "lanczos";
  requireOk(
    supportedScaleMethods.includes(scaleMethod),
    "Unsupported scaleMethod: " + String(scaleMethod),
  );

  let upscaler = null;
  if (mode === "model_only" || mode === "model_plus_refine") {
    upscaler = validateUpscalerManifest(spec.upscaler);
  } else if (spec.upscaler !== undefined && spec.upscaler !== null) {
    throw Error("lanczos_plus_refine must not specify an upscaler manifest");
  }

  let tile = null;
  let refine = null;
  let lora = null;
  if (mode === "model_only") {
    requireOk(spec.denoise === undefined || spec.denoise === null, "model_only does not accept denoise");
    requireOk(spec.lora === undefined || spec.lora === null, "model_only does not accept LoRA");
  } else {
    const rawTile = spec.tile ?? {};
    requireOk(rawTile && typeof rawTile === "object" && !Array.isArray(rawTile), "Expected tile object");
    const tileSize = requireInt(rawTile.tileSize ?? 512, "tile.tileSize", 256, 1024, 64);
    const overlap = requireInt(rawTile.overlap ?? 64, "tile.overlap", 16, Math.floor(tileSize / 2) - 1, 8);
    const temporalSize = requireInt(rawTile.temporalSize ?? 64, "tile.temporalSize", 8, 256, 8);
    const temporalOverlap = requireInt(
      rawTile.temporalOverlap ?? 8,
      "tile.temporalOverlap",
      4,
      Math.floor(temporalSize / 2),
      4,
    );
    tile = Object.freeze({ tileSize, overlap, temporalSize, temporalOverlap });

    const refIn = spec.refine && typeof spec.refine === "object" ? spec.refine : spec;
    const denoise = checkRefineDenoise(refIn.denoise ?? 0.2);
    const steps = requireInt(refIn.steps ?? 20, "steps", 1, 60);
    const cfg = refIn.cfg ?? 4;
    requireOk(typeof cfg === "number" && Number.isFinite(cfg) && cfg >= 1 && cfg <= 12, "cfg must be in [1, 12]");
    const sampler = cleanText(refIn.sampler ?? "euler", "sampler", 80);
    const scheduler = cleanText(refIn.scheduler ?? "simple", "scheduler", 80);
    const seed = refIn.seed;
    requireOk(Number.isSafeInteger(seed) && seed >= 0, "Expected non-negative safe integer seed");
    const positive = cleanPrompt(refIn.positive, "positive prompt");
    const negative = cleanPrompt(refIn.negative ?? "", "negative prompt", { allowEmpty: true });
    refine = Object.freeze({
      denoise,
      steps,
      cfg: Math.round(cfg * 100) / 100,
      sampler,
      scheduler,
      seed,
      positive,
      negative,
    });

    if (spec.lora !== undefined && spec.lora !== null) {
      lora = normalizeLoraSpec(spec.lora);
      requireOk(lora.active, "Optional upscale LoRA must have non-zero strength");
    }
  }

  return Object.freeze({
    version: upscaleTemplateVersion,
    mode,
    source,
    scaleFactor: roundedScale,
    targetWidth,
    targetHeight,
    targetPixels,
    scaleMethod,
    upscaler,
    tile,
    refine,
    lora,
  });
}

function denoiseTag(d) {
  return "d" + String(Math.round(d * 1000)).padStart(3, "0");
}

function scaleTag(s) {
  return "x" + String(Math.round(s * 100)).padStart(3, "0");
}

// Build a non-destructive upscaling / detail-enhancement graph.
// Never modifies the source original; always links controlJob to source.job.
export function upscalePlan(base, spec, prefix) {
  requireOk(
    isCompatibleSeparateTemplate(base),
    "Select a verified 9-node separate-loader workflow for upscaling runs",
  );
  const cleanPrefix = cleanText(prefix, "output prefix", 120);
  requireOk(
    !cleanPrefix.startsWith("/") &&
      !cleanPrefix.includes("\\") &&
      !cleanPrefix.split("/").some((seg) => !seg || seg === "." || seg === ".."),
    "Invalid output prefix path",
  );
  const normalized = normalizeUpscaleSpec(spec);

  if (normalized.mode === "model_only") {
    const graph = {
      upscale_source: {
        class_type: "LoadImage",
        inputs: { image: normalized.source.filename },
      },
      upscale_loader: {
        class_type: "UpscaleModelLoader",
        inputs: { model_name: normalized.upscaler.name },
      },
      upscale_apply: {
        class_type: "ImageUpscaleWithModel",
        inputs: {
          upscale_model: ["upscale_loader", 0],
          image: ["upscale_source", 0],
        },
      },
      upscale_resize: {
        class_type: "ImageScale",
        inputs: {
          image: ["upscale_apply", 0],
          upscale_method: normalized.scaleMethod,
          width: normalized.targetWidth,
          height: normalized.targetHeight,
          crop: "disabled",
        },
      },
      [base.bindings.prefix[0]]: {
        class_type: "SaveImage",
        inputs: {
          images: ["upscale_resize", 0],
          [base.bindings.prefix[2]]: cleanPrefix,
        },
      },
    };
    return {
      prefix: cleanPrefix,
      seed: 0,
      positive: "",
      negative: "",
      controlJob: normalized.source.job,
      graph,
      upscale: normalized,
    };
  }

  // Diffusion refinement modes: model_plus_refine or lanczos_plus_refine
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

  // Replace EmptySD3LatentImage ("6") and VAEDecode ("8") with tiled encode/decode.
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
  delete graph[decodeId];

  let modelRef = sampler.inputs.model;
  let positiveText = normalized.refine.positive;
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
  negative.inputs[base.bindings.negative[2]] = normalized.refine.negative;

  graph.upscale_source = {
    class_type: "LoadImage",
    inputs: { image: normalized.source.filename },
  };

  let resizedRef;
  if (normalized.mode === "model_plus_refine") {
    graph.upscale_loader = {
      class_type: "UpscaleModelLoader",
      inputs: { model_name: normalized.upscaler.name },
    };
    graph.upscale_apply = {
      class_type: "ImageUpscaleWithModel",
      inputs: {
        upscale_model: ["upscale_loader", 0],
        image: ["upscale_source", 0],
      },
    };
    graph.upscale_resize = {
      class_type: "ImageScale",
      inputs: {
        image: ["upscale_apply", 0],
        upscale_method: normalized.scaleMethod,
        width: normalized.targetWidth,
        height: normalized.targetHeight,
        crop: "disabled",
      },
    };
    resizedRef = ["upscale_resize", 0];
  } else {
    graph.upscale_resize = {
      class_type: "ImageScale",
      inputs: {
        image: ["upscale_source", 0],
        upscale_method: normalized.scaleMethod,
        width: normalized.targetWidth,
        height: normalized.targetHeight,
        crop: "disabled",
      },
    };
    resizedRef = ["upscale_resize", 0];
  }

  graph.upscale_encode_tiled = {
    class_type: "VAEEncodeTiled",
    inputs: {
      pixels: resizedRef,
      vae: vaeRef,
      tile_size: normalized.tile.tileSize,
      overlap: normalized.tile.overlap,
      temporal_size: normalized.tile.temporalSize,
      temporal_overlap: normalized.tile.temporalOverlap,
    },
  };
  graph.upscale_decode_tiled = {
    class_type: "VAEDecodeTiled",
    inputs: {
      samples: [seedNodeId, 0],
      vae: vaeRef,
      tile_size: normalized.tile.tileSize,
      overlap: normalized.tile.overlap,
      temporal_size: normalized.tile.temporalSize,
      temporal_overlap: normalized.tile.temporalOverlap,
    },
  };

  sampler.inputs.model = modelRef;
  sampler.inputs.latent_image = ["upscale_encode_tiled", 0];
  sampler.inputs.seed = normalized.refine.seed;
  sampler.inputs.steps = normalized.refine.steps;
  sampler.inputs.cfg = normalized.refine.cfg;
  sampler.inputs.sampler_name = normalized.refine.sampler;
  sampler.inputs.scheduler = normalized.refine.scheduler;
  sampler.inputs.denoise = normalized.refine.denoise;

  save.inputs.images = ["upscale_decode_tiled", 0];
  save.inputs[base.bindings.prefix[2]] = cleanPrefix;

  const out = {
    prefix: cleanPrefix,
    seed: normalized.refine.seed,
    positive: positiveText,
    negative: normalized.refine.negative,
    controlJob: normalized.source.job,
    graph,
    upscale: normalized,
  };
  if (normalized.lora) out.lora = normalized.lora;
  return out;
}

// Build a deterministic denoise sweep (optionally starting with a 0-denoise model_only control).
export function upscaleSweepPlans(base, spec, prefixBase) {
  requireOk(spec && typeof spec === "object" && !Array.isArray(spec), "Expected upscale sweep spec");
  const rawDenoises = spec.denoises;
  requireOk(
    Array.isArray(rawDenoises) && rawDenoises.length >= 1 && rawDenoises.length <= 6,
    "Choose 1 to 6 denoise values",
  );
  const scaleLabel = scaleTag(spec.scaleFactor ?? 2);
  const includeModelOnly = Boolean(spec.includeModelOnlyControl);
  const denoises = rawDenoises.map((d) => checkRefineDenoise(d, "denoise"));
  requireOk(new Set(denoises).size === denoises.length, "Choose distinct denoise values");
  const ordered = [...denoises].sort((a, b) => a - b);

  const plans = [];
  if (includeModelOnly) {
    requireOk(
      spec.upscaler && typeof spec.upscaler === "object",
      "includeModelOnlyControl requires an upscaler manifest",
    );
    const {
      denoises: _d,
      denoise: _dn,
      lora: _l,
      includeModelOnlyControl: _ic,
      ...rest
    } = spec;
    plans.push(
      upscalePlan(
        base,
        { ...rest, mode: "model_only" },
        `${prefixBase}-upscale-${scaleLabel}-model-only`,
      ),
    );
  }
  const refineMode =
    spec.mode === "lanczos_plus_refine" ? "lanczos_plus_refine" : "model_plus_refine";
  for (const denoise of ordered) {
    plans.push(
      upscalePlan(
        base,
        { ...spec, mode: refineMode, denoise },
        `${prefixBase}-upscale-${scaleLabel}-${denoiseTag(denoise)}`,
      ),
    );
  }
  return plans;
}

export async function checkUpscale(
  info,
  catalog,
  upscaleRecord,
  { evaluationConditioning = false } = {},
) {
  requireOk(upscaleRecord && typeof upscaleRecord === "object", "Missing upscale metadata");
  requireOk(
    upscaleRecord.version === upscaleTemplateVersion,
    "Unsupported upscale template version",
  );
  const normalized = normalizeUpscaleSpec(upscaleRecord);

  const requiredOutputs = {
    LoadImage: "IMAGE",
    ImageScale: "IMAGE",
  };
  if (normalized.upscaler) {
    requiredOutputs.UpscaleModelLoader = "UPSCALE_MODEL";
    requiredOutputs.ImageUpscaleWithModel = "IMAGE";
  }
  if (normalized.refine) {
    requiredOutputs.VAEEncodeTiled = "LATENT";
    requiredOutputs.VAEDecodeTiled = "IMAGE";
  }
  for (const [cls, expectedOut] of Object.entries(requiredOutputs)) {
    const node = info?.[cls];
    requireOk(
      Boolean(node) && node.output?.[0] === expectedOut,
      `Required upscaling node ${cls} is missing or incompatible. Nothing submitted.`,
    );
  }

  let upscalerVerified = null;
  if (normalized.upscaler) {
    if (!normalized.upscaler.commercialCleared && !evaluationConditioning) {
      throw Error(
        "Non-commercial upscaler is disabled on this Station instance. Set STATION_EVAL_CONDITIONING=1 for local evaluation.",
      );
    }
    const listed = info.UpscaleModelLoader?.input?.required?.model_name?.[0];
    if (Array.isArray(listed)) {
      requireOk(
        listed.includes(normalized.upscaler.name),
        "Upscaler model is not listed by ComfyUI UpscaleModelLoader: " + normalized.upscaler.name,
      );
    }
    const inventory = await catalog.inventory();
    const weights = inventory.models.find(
      (m) =>
        m.category === "upscale_models" &&
        m.name === normalized.upscaler.name &&
        m.available &&
        m.location,
    );
    requireOk(
      Boolean(weights),
      "Install upscaler model locally before submission: " + normalized.upscaler.name,
    );
    const actualSha = await catalog.hash(weights.id);
    requireOk(
      actualSha === normalized.upscaler.sha256,
      "Upscaler SHA-256 mismatch for " + normalized.upscaler.name,
    );
    upscalerVerified = {
      version: weights.id,
      sha256: actualSha,
      modelKey: "upscale_models/" + normalized.upscaler.name,
    };
  }

  let loraVerified = null;
  if (normalized.refine) {
    const ksReq = info?.KSampler?.input?.required;
    requireOk(
      Array.isArray(ksReq?.sampler_name?.[0]) &&
        ksReq.sampler_name[0].includes(normalized.refine.sampler),
      `KSampler does not support sampler ${normalized.refine.sampler}`,
    );
    requireOk(
      Array.isArray(ksReq?.scheduler?.[0]) &&
        ksReq.scheduler[0].includes(normalized.refine.scheduler),
      `KSampler does not support scheduler ${normalized.refine.scheduler}`,
    );
    if (normalized.lora) {
      loraVerified = await checkCharacterLora(info, catalog, normalized.lora, {
        evaluationConditioning,
      });
    }
  }

  return {
    version: upscaleTemplateVersion,
    mode: normalized.mode,
    sourceFilename: normalized.source.filename,
    targetWidth: normalized.targetWidth,
    targetHeight: normalized.targetHeight,
    upscaler: upscalerVerified,
    lora: loraVerified,
  };
}

export async function stageUpscaleSource(upscaleRecord, sourceBytes, api) {
  const normalized = normalizeUpscaleSpec(upscaleRecord);
  const { filename, sha256 } = normalized.source;
  if (sha(sourceBytes) !== sha256 || filename !== `upscale-src-${sha256}.png`) {
    throw Error("upscale source PNG checksum mismatch");
  }
  const path = "/view?" + new URLSearchParams({ type: "input", filename });
  let response = await api(path);
  if (response.status === 404) {
    const form = new FormData();
    form.append("image", new Blob([sourceBytes], { type: "image/png" }), filename);
    form.append("type", "input");
    const upload = await api("/upload/image", form);
    if (!upload.ok) throw Error("ComfyUI rejected the upscale source upload");
    const result = await upload.json();
    if (result.name !== filename || result.type !== "input" || result.subfolder) {
      throw Error("ComfyUI changed the upscale source location");
    }
    response = await api(path);
  }
  if (!response.ok || sha(Buffer.from(await response.arrayBuffer())) !== sha256) {
    throw Error("ComfyUI input does not match the upscale source PNG");
  }
}
