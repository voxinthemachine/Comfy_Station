import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { poseGuides } from "../dist/reference-framing.mjs";
// Native Anima LLLite accepts a single frame. The reference adapter adds a
// second frame, so use two contiguous sampling ranges, not stacked hooks.
export const posePatch = {
  name: "anima-lllite-pose-1.safetensors",
  repository: "Comfy-Org/Anima-LLLite",
  revision: "5b79999eead3359a3b888af05ae868d5abed34a2",
  sha256: "ddb543be5e74ce8ca79ae45807aa0c1328a4888e00706727c6fd7100dde7c864",
  license: "CircleStone Labs Non-Commercial License v1.2",
};
export const poseTemplateVersion = 1;
export const targetFrameNode = Object.freeze({
  className: "StationAnimaLLLiteTargetFrame",
  version: 1,
});
export const transitionModes = Object.freeze([
  "split_stage",
  "no_pose_control",
  "single_stage_target_frame",
]);
export const transitionSamplers = Object.freeze(["er_sde", "euler"]);
const unit = (v, name) => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1)
    throw Error("Invalid transition " + name);
  return v;
};
// Validate and freeze transition parameters. Unspecified values keep the
// Phase 2E defaults; the sampler defaults to the graph's own sampler.
export function normalizeTransition(options = {}, steps, graphSampler) {
  if (options === null || typeof options !== "object" || Array.isArray(options))
    throw Error("Invalid transition options");
  const allowed = new Set([
    "mode",
    "sampler",
    "split",
    "strength",
    "startPercent",
    "endPercent",
  ]);
  for (const key of Object.keys(options))
    if (!allowed.has(key)) throw Error("Unknown transition option: " + key);
  const mode = options.mode ?? "split_stage";
  if (!transitionModes.includes(mode))
    throw Error("Unknown transition mode");
  const sampler = options.sampler ?? graphSampler ?? "er_sde";
  if (!transitionSamplers.includes(sampler))
    throw Error("Unsupported transition sampler");
  let split;
  if (mode === "single_stage_target_frame") {
    if (options.split !== undefined && options.split !== null)
      throw Error("single_stage_target_frame does not use a split step");
    split = null;
  } else {
    split = options.split ?? 12;
    if (
      !Number.isInteger(split) ||
      split < 1 ||
      (steps !== undefined && split >= steps)
    )
      throw Error("Invalid pose stage length");
  }
  const strength = options.strength ?? 1;
  if (typeof strength !== "number" || !(strength > 0 && strength <= 2))
    throw Error("Invalid transition strength");
  const startPercent = unit(options.startPercent ?? 0, "startPercent");
  const endPercent = unit(options.endPercent ?? 1, "endPercent");
  if (!(startPercent < endPercent))
    throw Error("Transition startPercent must be below endPercent");
  return { mode, sampler, split, strength, startPercent, endPercent };
}
function checkSampler(graph, samplerId) {
  const sampler = graph[samplerId];
  if (
    sampler?.class_type !== "KSampler" ||
    sampler.inputs.denoise !== 1 ||
    !graph.station_adapter ||
    sampler.inputs.model[0] !== "station_adapter"
  )
    throw Error("Expected an Anima reference sampler");
  return sampler;
}
function twoStage(graph, samplerId, options, pose) {
  const out = structuredClone(graph),
    sampler = checkSampler(out, samplerId);
  const { seed, denoise, ...inputs } = sampler.inputs;
  const t = normalizeTransition(options, inputs.steps, inputs.sampler_name);
  inputs.sampler_name = t.sampler;
  let model = out.station_adapter.inputs.model;
  if (pose) {
    out.pose_input = { class_type: "LoadImage", inputs: { image: pose } };
    out.pose_weights = {
      class_type: "ModelPatchLoader",
      inputs: { name: posePatch.name },
    };
    out.pose_model = {
      class_type: "AnimaLLLiteApply",
      inputs: {
        model,
        model_patch: ["pose_weights", 0],
        image: ["pose_input", 0],
        strength: t.strength,
        start_percent: t.startPercent,
        end_percent: t.endPercent,
      },
    };
    model = ["pose_model", 0];
  }
  out.pose_stage = {
    class_type: "KSamplerAdvanced",
    inputs: {
      ...inputs,
      model,
      noise_seed: seed,
      add_noise: "enable",
      start_at_step: 0,
      end_at_step: t.split,
      return_with_leftover_noise: "enable",
    },
  };
  out[samplerId] = {
    class_type: "KSamplerAdvanced",
    inputs: {
      ...inputs,
      latent_image: ["pose_stage", 0],
      noise_seed: seed,
      add_noise: "disable",
      start_at_step: t.split,
      end_at_step: inputs.steps,
      return_with_leftover_noise: "disable",
    },
  };
  return out;
}
const posePng = /^pose-[a-f0-9]{64}\.png$/;
// `split_stage`: pose guides stage 1, the reference adapter stage 2.
// Defaults reproduce the Phase 2E graph exactly.
export function poseThenReference(graph, samplerId, map, split = 12, options = {}) {
  if (!posePng.test(map)) throw Error("Expected a content-addressed pose map");
  return twoStage(graph, samplerId, { ...options, split }, map);
}
// `no_pose_control`: the identical two-stage transition with no pose nodes;
// stage 1 samples the base model directly.
export function splitControl(graph, samplerId, split = 12, options = {}) {
  return twoStage(graph, samplerId, { ...options, split }, null);
}

const safeName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.safetensors$/;
const nodeName = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
// Pinned third-party weight manifest, required before M3 may stage a backend.
export function validateWeightManifest(w) {
  if (
    !w ||
    typeof w !== "object" ||
    !safeName.test(w.name ?? "") ||
    typeof w.repository !== "string" ||
    !/^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/.test(w.repository) ||
    !/^[a-f0-9]{40}$/.test(w.revision ?? "") ||
    !/^[a-f0-9]{64}$/.test(w.sha256 ?? "") ||
    typeof w.license !== "string" ||
    !w.license.trim()
  )
    throw Error("Invalid pinned weight manifest");
  return Object.freeze({
    name: w.name,
    repository: w.repository,
    revision: w.revision,
    sha256: w.sha256,
    license: w.license,
  });
}
// `single_stage_target_frame`: one unbroken KSampler; the named node class
// scopes pose conditioning to the target frame only. No node is assumed.
export function singleStageTargetFrame(graph, samplerId, map, spec) {
  if (!posePng.test(map)) throw Error("Expected a content-addressed pose map");
  if (!nodeName.test(spec?.nodeClass ?? ""))
    throw Error("Invalid target-frame node class");
  const weights = validateWeightManifest(spec.weights);
  const t = normalizeTransition(
    {
      mode: "single_stage_target_frame",
      sampler: spec.sampler,
      split: spec.split,
      strength: spec.strength,
      startPercent: spec.startPercent,
      endPercent: spec.endPercent,
    },
    graph[samplerId]?.inputs?.steps,
    graph[samplerId]?.inputs?.sampler_name,
  );
  const out = structuredClone(graph);
  checkSampler(out, samplerId);
  out.pose_input = { class_type: "LoadImage", inputs: { image: map } };
  out.pose_weights = {
    class_type: "ModelPatchLoader",
    inputs: { name: weights.name },
  };
  out.pose_model = {
    class_type: spec.nodeClass,
    inputs: {
      model: ["station_adapter", 0],
      model_patch: ["pose_weights", 0],
      image: ["pose_input", 0],
      strength: t.strength,
      start_percent: t.startPercent,
      end_percent: t.endPercent,
    },
  };
  out[samplerId].inputs.model = ["pose_model", 0];
  out[samplerId].inputs.sampler_name = t.sampler;
  return out;
}
export async function checkTargetFrame(info, catalog, spec) {
  const weights = validateWeightManifest(spec?.weights);
  if (!nodeName.test(spec.nodeClass ?? "") || !info[spec.nodeClass])
    throw Error("Target-frame node class is not installed");
  const node = info[spec.nodeClass];
  if (node.output?.[0] !== "MODEL")
    throw Error("Target-frame node schema does not output MODEL");
  const required = node.input?.required;
  const fields = {
    model: "MODEL",
    model_patch: "MODEL_PATCH",
    image: "IMAGE",
    strength: "FLOAT",
    start_percent: "FLOAT",
    end_percent: "FLOAT",
  };
  if (
    !required ||
    Object.entries(fields).some(([key, type]) => required[key]?.[0] !== type)
  )
    throw Error("Target-frame node schema does not match LLLite contract");
  const names = info.ModelPatchLoader?.input?.required?.name?.[0];
  if (!Array.isArray(names) || !names.includes(weights.name))
    throw Error("Target-frame weights are not installed locally");
  return catalog.verifyPatch(weights.name, weights.sha256);
}

function pngSize(bytes) {
  if (
    bytes.length < 24 ||
    bytes.readUInt32BE(0) !== 0x89504e47 ||
    bytes.toString("latin1", 12, 16) !== "IHDR"
  )
    throw Error("Pose guide is not a PNG");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}
// The six tested maps are fixed inputs, not paths supplied by the browser.
export function poseGuide(key) {
  if (!Object.hasOwn(poseGuides, key))
    throw Error("Choose a supported pose guide");
  const bytes = readFileSync(
    new URL("../dist/pose-guides/" + key + ".png", import.meta.url),
  );
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const { width, height } = pngSize(bytes);
  if (width !== 832 || height !== 1216)
    throw Error("Pose guide must be 832 × 1216");
  const spec = {
    key,
    sourceKind: "authored_skeleton",
    generator: "guides.py",
    width,
    height,
    sha256,
    filename: "pose-" + sha256 + ".png",
    patch: posePatch,
  };
  return {
    bytes,
    spec,
    meta: {
      key,
      sha256,
      filename: "pose-" + sha256 + ".png",
      split: 12,
      patch: posePatch,
    },
  };
}
