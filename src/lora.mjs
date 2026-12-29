import { isDeepStrictEqual } from "node:util";
import { isCompatibleSeparateTemplate } from "./characters.mjs";

export const loraTemplateVersion = 1;
export const supportedLoraLoaders = Object.freeze([
  "LoraLoader",
  "LoraLoaderModelOnly",
]);

const SHA_RE = /^[a-f0-9]{64}$/;
const RESTRICTED_LICENSE_RE = /(?:non[- ]?commercial|circlestone|(?<![a-z0-9])nc(?![a-z0-9]))/i;

function requireOk(ok, message) {
  if (!ok) throw Error(message);
}

function cleanText(value, label) {
  requireOk(
    typeof value === "string" && value.trim().length > 0 && value.length <= 240,
    "Invalid " + label,
  );
  requireOk(!/[\x00-\x1f\x7f]/.test(value), "Invalid control characters in " + label);
  return value.trim();
}

export function validateLoraManifest(raw) {
  requireOk(raw && typeof raw === "object" && !Array.isArray(raw), "Expected LoRA manifest object");
  const name = cleanText(raw.name, "LoRA filename");
  requireOk(
    name === raw.name &&
      !name.startsWith("/") &&
      !name.includes("\\") &&
      !name.split("/").some((seg) => !seg || seg === "." || seg === "..") &&
      name.endsWith(".safetensors"),
    "LoRA filename must be a safe relative .safetensors path",
  );
  const sha256 = raw.sha256;
  requireOk(typeof sha256 === "string" && SHA_RE.test(sha256), "LoRA manifest requires a 64-hex SHA-256");
  const license = cleanText(raw.license, "LoRA license");
  const trainingBase = cleanText(raw.trainingBase, "LoRA trainingBase");
  const dataset = cleanText(raw.dataset, "LoRA dataset provenance");
  requireOk(
    typeof raw.commercialCleared === "boolean",
    "LoRA manifest requires explicit boolean commercialCleared",
  );
  if (raw.commercialCleared && RESTRICTED_LICENSE_RE.test(license)) {
    throw Error("Non-commercial or CircleStone LoRA license cannot be marked commercialCleared");
  }
  const out = {
    name,
    sha256,
    license,
    trainingBase,
    dataset,
    commercialCleared: raw.commercialCleared,
  };
  if (raw.source !== undefined) out.source = cleanText(raw.source, "LoRA source");
  if (raw.revision !== undefined) out.revision = cleanText(raw.revision, "LoRA revision");
  return Object.freeze(out);
}

function checkStrength(value, label) {
  requireOk(
    typeof value === "number" && Number.isFinite(value) && value >= -2 && value <= 2,
    label + " must be a finite number between -2 and 2",
  );
  return Math.round(value * 1000) / 1000;
}

export function normalizeLoraSpec(spec) {
  requireOk(spec && typeof spec === "object" && !Array.isArray(spec), "Expected character LoRA spec");
  const manifest = validateLoraManifest(spec.manifest);
  const loader = spec.loader ?? "LoraLoaderModelOnly";
  requireOk(
    supportedLoraLoaders.includes(loader),
    "Unsupported LoRA loader: " + String(loader),
  );
  const strengthModel = checkStrength(spec.strengthModel ?? 0.8, "strengthModel");
  let strengthClip = 0;
  if (loader === "LoraLoaderModelOnly") {
    requireOk(
      spec.strengthClip === undefined || spec.strengthClip === 0,
      "LoraLoaderModelOnly does not accept non-zero strengthClip",
    );
  } else {
    strengthClip = checkStrength(spec.strengthClip ?? strengthModel, "strengthClip");
  }
  let trigger = "";
  if (spec.trigger !== undefined && spec.trigger !== "") {
    trigger = cleanText(spec.trigger, "LoRA trigger phrase");
  }
  const active =
    strengthModel !== 0 || (loader === "LoraLoader" && strengthClip !== 0);
  return Object.freeze({
    version: loraTemplateVersion,
    loader,
    manifest,
    strengthModel,
    strengthClip,
    trigger: active ? trigger : "",
    active,
    control: !active,
  });
}

function strengthTag(strengthModel, strengthClip, loader) {
  const fmt = (n) => (n < 0 ? "m" : "") + String(Math.round(Math.abs(n) * 100)).padStart(3, "0");
  return loader === "LoraLoader" && strengthClip !== strengthModel
    ? `s${fmt(strengthModel)}-c${fmt(strengthClip)}`
    : `s${fmt(strengthModel)}`;
}

// Inject a verified character LoRA into the 9-node separate-loader template.
// Strength 0 returns the exact untouched 9-node text-only control graph.
export function loraPlan(plan, base, spec) {
  requireOk(
    isCompatibleSeparateTemplate(base),
    "Select a verified 9-node separate-loader workflow for character LoRA runs",
  );
  const normalized = normalizeLoraSpec(spec);
  const graph = structuredClone(plan.graph);
  if (!normalized.active) {
    return {
      ...plan,
      graph,
      lora: normalized,
    };
  }
  const seedNodeId = base.bindings.seed[0];
  const posNodeId = base.bindings.positive[0];
  const negNodeId = base.bindings.negative[0];
  const sampler = graph[seedNodeId];
  const positive = graph[posNodeId];
  const negative = graph[negNodeId];
  requireOk(
    sampler?.class_type === "KSampler" &&
      positive?.class_type === "CLIPTextEncode" &&
      negative?.class_type === "CLIPTextEncode",
    "Unexpected separate-loader template bindings",
  );
  if (normalized.loader === "LoraLoaderModelOnly") {
    graph.station_character_lora = {
      class_type: "LoraLoaderModelOnly",
      inputs: {
        model: sampler.inputs.model,
        lora_name: normalized.manifest.name,
        strength_model: normalized.strengthModel,
      },
    };
    sampler.inputs.model = ["station_character_lora", 0];
  } else {
    requireOk(
      isDeepStrictEqual(positive.inputs.clip, negative.inputs.clip),
      "Positive and negative encoders must share the same CLIP source",
    );
    graph.station_character_lora = {
      class_type: "LoraLoader",
      inputs: {
        model: sampler.inputs.model,
        clip: positive.inputs.clip,
        lora_name: normalized.manifest.name,
        strength_model: normalized.strengthModel,
        strength_clip: normalized.strengthClip,
      },
    };
    sampler.inputs.model = ["station_character_lora", 0];
    positive.inputs.clip = ["station_character_lora", 1];
    negative.inputs.clip = ["station_character_lora", 1];
  }
  let positiveText = plan.positive;
  if (normalized.trigger) {
    const posField = base.bindings.positive[2];
    positive.inputs[posField] = normalized.trigger + ", " + positive.inputs[posField];
    positiveText = positive.inputs[posField];
  }
  return {
    ...plan,
    positive: positiveText,
    graph,
    lora: normalized,
  };
}

// Build a deterministic fixed-seed matched strength sweep.
// When strength 0 is included, it stays an unmodified 9-node text-only control and
// every active strength cell records its controlPrefix for apples-to-apples pairing.
export function loraSweepPlans(plans, base, sweepSpec) {
  requireOk(Array.isArray(plans) && plans.length > 0, "Expected non-empty base plans");
  requireOk(sweepSpec && typeof sweepSpec === "object", "Expected LoRA sweep spec");
  const rawStrengths = sweepSpec.strengths;
  requireOk(
    Array.isArray(rawStrengths) && rawStrengths.length >= 1 && rawStrengths.length <= 8,
    "Choose 1 to 8 LoRA strengths",
  );
  const strengths = rawStrengths.map((s) => checkStrength(s, "strength"));
  requireOk(
    new Set(strengths).size === strengths.length,
    "Choose distinct LoRA strengths",
  );
  requireOk(
    plans.length * strengths.length <= 96,
    "Maximum 96 jobs per character LoRA sweep",
  );
  const loader = sweepSpec.loader ?? "LoraLoaderModelOnly";
  const clipRatio =
    loader === "LoraLoaderModelOnly"
      ? 0
      : checkStrength(sweepSpec.clipRatio ?? 1, "clipRatio");
  if (loader === "LoraLoaderModelOnly") {
    requireOk(
      sweepSpec.clipRatio === undefined || sweepSpec.clipRatio === 0,
      "LoraLoaderModelOnly does not accept non-zero clipRatio",
    );
  }
  // Place matched 0-strength control first when present so control cells run before active cells.
  const ordered = [
    ...strengths.filter((s) => s === 0),
    ...strengths.filter((s) => s !== 0),
  ];
  const hasZeroControl = ordered[0] === 0;
  const [prefixNodeId, , prefixField] = base.bindings.prefix;
  const out = [];
  for (const sModel of ordered) {
    const sClip =
      loader === "LoraLoader"
        ? checkStrength(sModel * clipRatio, "strengthClip")
        : 0;
    const tag = strengthTag(sModel, sClip, loader);
    for (const plan of plans) {
      const prefix = plan.prefix + "-lora-" + tag;
      const cloned = structuredClone(plan);
      cloned.prefix = prefix;
      cloned.graph[prefixNodeId].inputs[prefixField] = prefix;
      const built = loraPlan(cloned, base, {
        manifest: sweepSpec.manifest,
        loader,
        strengthModel: sModel,
        strengthClip: sClip,
        trigger: sweepSpec.trigger,
      });
      if (hasZeroControl && built.lora.active) {
        built.controlPrefix = plan.prefix + "-lora-" + strengthTag(0, 0, loader);
      }
      out.push(built);
    }
  }
  return out;
}

export async function checkCharacterLora(
  info,
  catalog,
  loraRecord,
  { evaluationConditioning = false } = {},
) {
  requireOk(loraRecord && typeof loraRecord === "object", "Missing character LoRA metadata");
  requireOk(
    loraRecord.version === loraTemplateVersion,
    "Unsupported character LoRA template version",
  );
  const normalized = normalizeLoraSpec(loraRecord);
  if (!normalized.manifest.commercialCleared && !evaluationConditioning) {
    throw Error(
      "Non-commercial character LoRA is disabled on this Station instance. Set STATION_EVAL_CONDITIONING=1 for local evaluation.",
    );
  }
  if (!normalized.active) return null;

  const node = info?.[normalized.loader];
  requireOk(Boolean(node), normalized.loader + " node is not installed. Nothing submitted.");
  const req = node.input?.required ?? {};
  const expectedOutputs =
    normalized.loader === "LoraLoader" ? ["MODEL", "CLIP"] : ["MODEL"];
  const schemaOk =
    isDeepStrictEqual(node.output, expectedOutputs) &&
    req.model?.[0] === "MODEL" &&
    req.strength_model?.[0] === "FLOAT" &&
    Array.isArray(req.lora_name?.[0]) &&
    (normalized.loader === "LoraLoaderModelOnly" ||
      (req.clip?.[0] === "CLIP" && req.strength_clip?.[0] === "FLOAT"));
  requireOk(schemaOk, "Installed " + normalized.loader + " schema is incompatible");
  requireOk(
    req.lora_name[0].includes(normalized.manifest.name),
    "Character LoRA is not listed by ComfyUI " + normalized.loader + ": " + normalized.manifest.name,
  );

  const inventory = await catalog.inventory();
  const weights = inventory.models.find(
    (m) =>
      m.category === "loras" &&
      m.name === normalized.manifest.name &&
      m.available &&
      m.location,
  );
  requireOk(
    Boolean(weights),
    "Install character LoRA locally before submission: " + normalized.manifest.name,
  );
  const actualSha = await catalog.hash(weights.id);
  requireOk(
    actualSha === normalized.manifest.sha256,
    "Character LoRA SHA-256 mismatch for " + normalized.manifest.name,
  );
  return {
    version: weights.id,
    sha256: actualSha,
    modelKey: "loras/" + normalized.manifest.name,
  };
}
