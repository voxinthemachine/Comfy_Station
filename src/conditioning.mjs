import {
  checkTargetFrame,
  normalizeTransition,
  poseGuide,
  posePatch,
  poseTemplateVersion,
  poseThenReference,
  singleStageTargetFrame,
  splitControl,
  targetFrameNode,
  validateWeightManifest,
} from "./framing.mjs";
import { referenceCrop } from "../dist/reference-framing.mjs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isCompatibleSeparateTemplate } from "./characters.mjs";

export const adapter = Object.freeze({
  className: "AnimaRefAdapter",
  source: "https://github.com/ArcAnima/ComfyUI-Anima-Ref-Adapter",
  reviewedCommit: "f02d54dd34593b4d4ce27b38de2a996049aeac58",
  repository: "ElectronGirl/anima-ref-adapter",
  weightsLicense: "CircleStone Labs Non-Commercial License v1.2",
  permittedUse: "Non-commercial, non-production evaluation only",
  licenseUrl:
    "https://huggingface.co/ElectronGirl/anima-ref-adapter/blob/b729afd0c3307f27438df42697ccafaecf051d26/LICENSE.md",
  revision: "b729afd0c3307f27438df42697ccafaecf051d26",
  filename: "anima_ref_adapter_v2_r64.safetensors",
  sha256: "71dda6079e18d354e16e3347bc49a9b710afd9495c378efbb833d30cac9cb81b",
});
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

// A template-specific extension: only the sampler's MODEL link is replaced.
// Freeze the exact variant and source rather than looking up the newest approval at execution.
export function conditionedPlan(plan, base, approval, trial) {
  if (!isCompatibleSeparateTemplate(base))
    throw Error("Select a verified 9-node separate-loader workflow");
  if (
    !approval ||
    approval.id !== trial.approvalId ||
    !/^[a-f0-9]{64}$/.test(approval.sha256)
  )
    throw Error(
      "Approved visual reference missing or changed. Refresh Characters.",
    );
  if (![1, 2.5, 4.5].includes(trial.guidance))
    throw Error("Choose a supported reference guidance");
  const graph = structuredClone(plan.graph);
  const sampler = graph[base.bindings.seed[0]];
  const decode = graph[graph[base.bindings.prefix[0]].inputs.images[0]];
  const filename = "station-" + approval.sha256 + ".png";
  const inputs = {
    lora_name: adapter.filename,
    strength: 1,
    ref_guidance: trial.guidance,
    ref_end: 0.6,
    correction: "apg",
    ref_megapixels: 0.5,
  };
  graph.station_reference = {
    class_type: "LoadImage",
    inputs: { image: filename },
  };
  // Older matched trials used framing alone.
  const framing = trial.framing ?? "full";
  const mode = trial.mode ?? (framing === "tight" ? "head" : framing);
  const permitted = {
    head: ["head", "tight"],
    upper: ["upper"],
    full: ["full"],
    hybrid: ["head", "tight"],
    split_control: ["head", "tight"],
    single_stage: ["head", "tight"],
  };
  if (!Object.hasOwn(permitted, mode) || !permitted[mode].includes(framing))
    throw Error("Invalid conditioning mode or crop");
  // Phase 2F: a transition spec opts in to the versioned template; plain
  // hybrid calls keep the exact Phase 2E plan shape.
  const phase2f =
    mode === "split_control" ||
    mode === "single_stage" ||
    trial.poseSpec !== undefined;
  if (trial.poseSpec?.mode !== undefined)
    throw Error("The transition mode follows from the conditioning mode");
  if (trial.targetFrame !== undefined && mode !== "single_stage")
    throw Error("targetFrame requires single_stage mode");
  if (
    phase2f &&
    mode !== "hybrid" &&
    mode !== "split_control" &&
    mode !== "single_stage"
  )
    throw Error("A pose spec requires hybrid, split_control, or single_stage mode");
  if (mode === "split_control" && trial.pose !== undefined)
    throw Error("split_control must not select a pose guide");
  const transitionMode =
    mode === "hybrid"
      ? "split_stage"
      : mode === "split_control"
        ? "no_pose_control"
        : "single_stage_target_frame";
  const transition = phase2f
    ? normalizeTransition(
        {
          ...trial.poseSpec,
          mode: transitionMode,
        },
        graph[base.bindings.seed[0]].inputs.steps,
        sampler.inputs.sampler_name,
      )
    : null;
  const targetFrame =
    mode === "single_stage"
      ? Object.freeze({
          nodeClass: trial.targetFrame?.nodeClass ?? targetFrameNode.className,
          weights: validateWeightManifest(
            trial.targetFrame?.weights ?? posePatch,
          ),
        })
      : null;
  const guide =
    mode === "hybrid" || mode === "single_stage" ? poseGuide(trial.pose) : null;
  const pose = guide
    ? mode === "single_stage"
      ? { ...guide.spec, patch: targetFrame.weights }
      : phase2f
        ? guide.spec
        : guide.meta
    : null;
  const crop = referenceCrop(framing, approval);
  if (crop) {
    graph.station_crop = {
      class_type: "ImageCrop",
      inputs: { image: ["station_reference", 0], ...crop },
    };
  }
  graph.station_adapter = {
    class_type: adapter.className,
    inputs: {
      ...inputs,
      model: sampler.inputs.model,
      vae: decode.inputs.vae,
      image: [crop ? "station_crop" : "station_reference", 0],
    },
  };
  sampler.inputs.model = ["station_adapter", 0];
  return {
    ...plan,
    graph:
      mode === "split_control"
        ? splitControl(graph, base.bindings.seed[0], transition.split, transition)
        : mode === "single_stage"
          ? singleStageTargetFrame(graph, base.bindings.seed[0], pose.filename, {
              ...transition,
              nodeClass: targetFrame.nodeClass,
              weights: targetFrame.weights,
            })
          : pose
            ? poseThenReference(
                graph,
                base.bindings.seed[0],
                pose.filename,
                transition?.split ?? pose.split,
                transition ?? {},
              )
            : graph,
    conditioning: {
      mode,
      pose,
      ...(phase2f ? { templateVersion: poseTemplateVersion, transition } : {}),
      ...(targetFrame ? { targetFrame } : {}),
      version: 1,
      method: "anima-ref-v2",
      adapter,
      inputs,
      filename,
      reference: approval,
      framing,
      crop,
      preprocessing: crop
        ? `Crop ${crop.width} × ${crop.height} at (${crop.x}, ${crop.y}); aspect-preserving adapter resize`
        : "Full PNG; aspect-preserving adapter resize",
    },
  };
}

export async function checkAdapter(info, catalog) {
  const node = info[adapter.className];
  if (!node)
    throw Error("Anima Ref Adapter is not installed. Nothing submitted.");
  const schema = { ...node.input?.required, ...node.input?.optional };
  const fields = {
    model: "MODEL",
    vae: "VAE",
    image: "IMAGE",
    strength: "FLOAT",
    ref_guidance: "FLOAT",
    ref_end: "FLOAT",
    ref_megapixels: "FLOAT",
  };
  if (
    !info.LoadImage?.input?.required?.image ||
    node.output?.[0] !== "MODEL" ||
    Object.entries(fields).some(([key, type]) => schema[key]?.[0] !== type) ||
    !schema.correction?.[0]?.includes("apg") ||
    !schema.lora_name?.[0]?.includes(adapter.filename)
  )
    throw Error("Installed reference adapter schema does not match Anima v2");
  // The node lists auto-download options even if no file exists. Require a real local model.
  const inventory = await catalog.inventory();
  const weights = inventory.models.find(
    (m) =>
      m.category === "loras" &&
      m.name === adapter.filename &&
      m.available &&
      m.location,
  );
  if (!weights)
    throw Error(
      "Install the licensed Anima v2 weights locally. Automatic downloads are disabled in this workflow.",
    );
  if ((await catalog.hash(weights.id)) !== adapter.sha256)
    throw Error("Anima v2 adapter SHA-256 mismatch");
  return weights.id;
}

// Validate the recorded Phase 2F transition against ComfyUI's schema.
export function checkTransition(info, conditioning, totalSteps = 30) {
  const { transition, mode } = conditioning;
  if (!transition) {
    if (mode === "split_control" || mode === "single_stage")
      throw Error(mode + " requires a recorded transition");
    return;
  }
  if (conditioning.templateVersion !== poseTemplateVersion)
    throw Error("Unsupported pose template version");
  const expected =
    mode === "hybrid"
      ? "split_stage"
      : mode === "split_control"
        ? "no_pose_control"
        : mode === "single_stage"
          ? "single_stage_target_frame"
          : null;
  if (
    !expected ||
    (mode === "split_control" ? conditioning.pose !== null : !conditioning.pose)
  )
    throw Error("Transition does not match the conditioning mode");
  if (
    transition.mode !== expected ||
    !isDeepStrictEqual(transition, normalizeTransition(transition, totalSteps))
  )
    throw Error("Recorded transition is invalid");
  const samplerNode = mode === "single_stage" ? "KSampler" : "KSamplerAdvanced";
  if (info[samplerNode]?.output?.[0] !== "LATENT")
    throw Error("The transition needs " + samplerNode);
  const names = info[samplerNode].input?.required?.sampler_name?.[0];
  if (Array.isArray(names) && !names.includes(transition.sampler))
    throw Error("Sampler " + transition.sampler + " is not available");
}

export async function checkSingleStage(info, catalog, conditioning) {
  const { pose, targetFrame } = conditioning;
  if (!pose || !targetFrame)
    throw Error("single_stage requires pose and targetFrame metadata");
  const weights = validateWeightManifest(targetFrame.weights);
  const guide = poseGuide(pose.key);
  if (!isDeepStrictEqual(pose, { ...guide.spec, patch: weights }))
    throw Error("The pinned pose map or target-frame weights have changed");
  const version = await checkTargetFrame(info, catalog, targetFrame);
  return { bytes: guide.bytes, version };
}

export async function checkPose(info, catalog, pose) {
  const guide = poseGuide(pose.key);
  if (
    !isDeepStrictEqual(pose, guide.meta) &&
    !isDeepStrictEqual(pose, guide.spec)
  )
    throw Error("The pinned pose map or model has changed");
  const patch = info.ModelPatchLoader?.input?.required?.name?.[0];
  if (
    !Array.isArray(patch) ||
    !patch.includes(posePatch.name) ||
    info.AnimaLLLiteApply?.output?.[0] !== "MODEL" ||
    info.KSamplerAdvanced?.output?.[0] !== "LATENT"
  )
    throw Error(
      "Hybrid needs the Anima LLLite pose weights, AnimaLLLiteApply and KSamplerAdvanced",
    );
  const version = await catalog.verifyPatch(posePatch.name, posePatch.sha256);
  return { bytes: guide.bytes, version };
}

export async function stageReference(conditioning, bytes, api) {
  const { reference, filename, pose } = conditioning;
  if (conditioning.mode === "split_control" && pose !== null)
    throw Error("split_control must not stage a pose guide");
  await stageInput("station", filename, reference.sha256, bytes, api);
  if (pose)
    await stageInput(
      "pose",
      pose.filename,
      pose.sha256,
      poseGuide(pose.key).bytes,
      api,
    );
}
async function stageInput(prefix, filename, hash, bytes, api) {
  if (sha(bytes) !== hash || filename !== prefix + "-" + hash + ".png")
    throw Error("Approved PNG checksum mismatch");
  const path = "/view?" + new URLSearchParams({ type: "input", filename });
  let response = await api(path);
  if (response.status === 404) {
    const form = new FormData();
    form.append("image", new Blob([bytes], { type: "image/png" }), filename);
    form.append("type", "input");
    // Never overwrite an existing ComfyUI input, including on a retry.
    const upload = await api("/upload/image", form);
    if (!upload.ok) throw Error("ComfyUI rejected the reference upload");
    const result = await upload.json();
    if (result.name !== filename || result.type !== "input" || result.subfolder)
      throw Error("ComfyUI changed the reference location");
    response = await api(path);
  }
  if (!response.ok || sha(Buffer.from(await response.arrayBuffer())) !== hash)
    throw Error("ComfyUI input does not match the approved PNG");
}
