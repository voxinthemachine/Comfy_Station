// Follow typed connections from the saved output, never editor positions or numeric IDs.
export function bindings(graph) {
  const outputs = Object.values(graph).filter(
    (n) => n.class_type === "SaveImage",
  );
  function linked(node, key, type, slot = 0) {
    const link = node?.inputs?.[key];
    if (
      !Array.isArray(link) ||
      link[1] !== slot ||
      graph[link[0]]?.class_type !== type
    )
      throw Error("Unsupported connection: " + key + " → " + type);
    return graph[link[0]];
  }
  const separate = Object.values(graph).some(
    (n) => n.class_type === "UNETLoader",
  );
  const loras = Object.values(graph).filter(
    (n) => n?.class_type === "LoraLoader",
  );
  if (loras.length > 1) throw Error("Unsupported Studio graph.");
  const hasLora = loras.length === 1;
  if (
    outputs.length !== 1 ||
    Object.keys(graph).length !== (separate ? 9 : 7) + (hasLora ? 1 : 0)
  )
    throw Error("Unsupported Studio graph.");
  const save = outputs[0],
    decode = linked(save, "images", "VAEDecode"),
    sample = linked(decode, "samples", "KSampler");
  const positive = linked(sample, "positive", "CLIPTextEncode"),
    negative = linked(sample, "negative", "CLIPTextEncode");
  const latent = linked(
    sample,
    "latent_image",
    separate ? "EmptySD3LatentImage" : "EmptyLatentImage",
  );
  const lora = hasLora ? linked(sample, "model", "LoraLoader", 0) : null;
  const loader = linked(
    hasLora ? lora : sample,
    "model",
    separate ? "UNETLoader" : "CheckpointLoaderSimple",
  );
  const clip = linked(
    hasLora ? lora : positive,
    "clip",
    separate ? "CLIPLoader" : "CheckpointLoaderSimple",
    separate ? 0 : 1,
  );
  const vae = linked(
    decode,
    "vae",
    separate ? "VAELoader" : "CheckpointLoaderSimple",
    separate ? 0 : 2,
  );
  if (
    positive === negative ||
    (hasLora
      ? linked(positive, "clip", "LoraLoader", 1) !== lora ||
        linked(negative, "clip", "LoraLoader", 1) !== lora
      : linked(
          negative,
          "clip",
          separate ? "CLIPLoader" : "CheckpointLoaderSimple",
          separate ? 0 : 1,
        ) !== clip) ||
    (!separate && (loader !== clip || loader !== vae))
  )
    throw Error("Incompatible loader connections.");
  if (separate && clip.inputs.device && clip.inputs.device !== "default")
    throw Error("Custom device requires API JSON.");
  const fields = {
    positive: [positive, "text"],
    negative: [negative, "text"],
    ckpt_name: [loader, separate ? "unet_name" : "ckpt_name"],
  };
  if (separate)
    Object.assign(fields, {
      clip_name: [clip, "clip_name"],
      type: [clip, "type"],
      vae_name: [vae, "vae_name"],
      weight_dtype: [loader, "weight_dtype"],
    });
  if (hasLora)
    Object.assign(fields, {
      lora_name: [lora, "lora_name"],
      strength_model: [lora, "strength_model"],
      strength_clip: [lora, "strength_clip"],
    });
  for (const key of ["steps", "cfg", "seed", "sampler_name", "scheduler"])
    fields[key] = [sample, key];
  for (const key of ["width", "height", "batch_size"])
    fields[key] = [latent, key];
  return { fields, save, sample, positive, negative, lora };
}
export function defaultsFor(graph) {
  const { fields } = bindings(graph);
  return Object.fromEntries(
    Object.entries(fields).map(([name, [node, key]]) => [
      name,
      node.inputs[key],
    ]),
  );
}
const MAX_UINT64 = 18446744073709551615n;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

export function normalizeSeed(value, limits = {}) {
  let bi;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value))
      throw Error("Check seed against the installed ComfyUI options.");
    bi = BigInt(value);
  } else if (typeof value === "string" && /^\d{1,20}$/.test(value.trim())) {
    bi = BigInt(value.trim());
  } else {
    throw Error("Check seed against the installed ComfyUI options.");
  }
  const parseBound = (raw, fallback) =>
    typeof raw === "string" && /^\d{1,20}$/.test(raw)
      ? BigInt(raw)
      : raw != null && Number.isSafeInteger(raw)
        ? BigInt(raw)
        : fallback;
  const min = parseBound(limits.min, 0n);
  const rawMax = parseBound(limits.max, MAX_UINT64);
  const max = rawMax > MAX_UINT64 ? MAX_UINT64 : rawMax;
  if (bi < min || bi > max)
    throw Error("Check seed against the installed ComfyUI options.");
  return bi <= MAX_SAFE ? Number(bi) : bi.toString();
}

export function buildGraph({ graph, schema }, values) {
  const result = structuredClone(graph);
  const { fields, save, sample, positive, negative, lora } = bindings(result);
  if (lora) throw Error("Base template must not include LoraLoader.");
  function validate(key) {
    const spec = schema[key],
      value = values[key];
    if (!spec) throw Error("Missing installed input: " + key);
    const [type, limits = {}] = spec;
    if (key === "seed") return normalizeSeed(value, limits);
    if (
      Array.isArray(type)
        ? !type.includes(value)
        : type === "STRING"
          ? typeof value !== "string"
          : !["INT", "FLOAT"].includes(type) ||
            !Number.isFinite(value) ||
            (type === "INT" && !Number.isSafeInteger(value)) ||
            value < limits.min ||
            value > limits.max ||
            (["width", "height"].includes(key) && value % 8 !== 0)
    )
      throw Error("Check " + key + " against the installed ComfyUI options.");
    return value;
  }
  for (const [name, [node, key]] of Object.entries(fields))
    node.inputs[key] = validate(name);
  save.inputs.filename_prefix = "ComfyStation/Generation";
  if (values.lora_name) {
    const id = "station_lora";
    if (Object.hasOwn(result, id)) throw Error("LoRA node ID already in use.");
    result[id] = {
      class_type: "LoraLoader",
      inputs: {
        model: sample.inputs.model,
        clip: positive.inputs.clip,
        lora_name: validate("lora_name"),
        strength_model: validate("strength_model"),
        strength_clip: validate("strength_clip"),
      },
    };
    sample.inputs.model = [id, 0];
    positive.inputs.clip = [id, 1];
    negative.inputs.clip = [id, 1];
  }
  return result;
}

// Only transfer inputs Studio can faithfully represent. Other workflows stay editable as API JSON.
export function studioValues(graph) {
  try {
    const values = defaultsFor(graph);
    if (bindings(graph).sample.inputs.denoise !== 1) return null;
    for (const [key, value] of Object.entries(values)) {
      if (
        [
          "positive",
          "negative",
          "ckpt_name",
          "clip_name",
          "type",
          "vae_name",
          "weight_dtype",
          "sampler_name",
          "scheduler",
        ].includes(key)
      ) {
        if (typeof value !== "string") return null;
      } else if (key === "lora_name") {
        if (typeof value !== "string" || !value.trim()) return null;
      } else if (key === "seed") {
        values.seed = normalizeSeed(value);
      } else if (
        ["cfg", "strength_model", "strength_clip"].includes(key)
          ? !Number.isFinite(value)
          : !Number.isSafeInteger(value)
      )
        return null;
    }
    return { ...values, random: false };
  } catch {
    return null;
  }
}

export function rollSeed() {
  const [upper, lower] = crypto.getRandomValues(new Uint32Array(2));
  return (upper & 0x1fffff) * 4294967296 + lower;
}

export function variationPair(recipe, base, key, alternative, group) {
  if (
    !["ckpt_name", "positive", "seed"].includes(key) ||
    !/^[a-f0-9]{12}$/.test(group)
  )
    throw Error("Invalid comparison.");
  if (
    key === "seed"
      ? String(base[key]) === String(alternative)
      : base[key] === alternative
  )
    throw Error("Choose a different value for B.");
  if (!base.name.trim()) throw Error("Enter a job name.");
  const folder = "ComfyStation/Comparisons/" + group;
  return [base, { ...base, [key]: alternative }].map((values, index) => {
    const variant = index ? "B" : "A";
    const graph = buildGraph(recipe, { ...values, batch_size: 1 });
    // Save each run under its own prefix without modifying the baseline.
    const save = Object.values(graph).find(
      (node) => node.class_type === "SaveImage",
    );
    save.inputs.filename_prefix = folder + "/" + variant;
    return {
      graph,
      name: variant + " · " + base.name.trim().slice(0, 92) + " · " + group,
    };
  });
}

export function comparisonFolder(graph) {
  const prefix = Object.values(graph || {}).find(
    (n) => n?.class_type === "SaveImage",
  )?.inputs?.filename_prefix;
  return typeof prefix === "string"
    ? prefix.match(/^(ComfyStation\/Comparisons\/[a-f0-9]{12})\/[AB]$/)?.[1]
    : undefined;
}

export function mergePrompts(current, saved, append) {
  const result = {};
  for (const key of ["positive", "negative"]) {
    const text = saved[key] ?? "";
    result[key] = append
      ? [current[key], text].filter((t) => t.trim()).join(", ")
      : text;
  }
  return result;
}

export function compareMetadata(...items) {
  const list = items.filter(Boolean);
  if (list.length < 2) return { changed: [], missing: [] };
  const labels = {
    models: "Model",
    encoder: "Encoder",
    vae: "VAE",
    seed: "Seed",
    steps: "Steps",
    cfg: "CFG",
    sampler_name: "Sampler",
    scheduler: "Scheduler",
    denoise: "Denoise",
    width: "Width",
    height: "Height",
    positive: "Positive prompt",
    negative: "Negative prompt",
  };
  const changed = [],
    missing = [];
  const known = (v) => v != null && (!Array.isArray(v) || v.length > 0);
  const serialize = (key, v) =>
    key === "seed" ? String(v) : JSON.stringify(v);
  for (const [key, label] of Object.entries(labels)) {
    if (
      (key === "encoder" || key === "vae") &&
      list.every((item) => item[key] == null)
    )
      continue;
    if (list.some((item) => !known(item[key]))) {
      missing.push(label);
      continue;
    }
    const first = serialize(key, list[0][key]);
    if (list.some((item) => serialize(key, item[key]) !== first))
      changed.push(label);
  }
  return { changed, missing };
}

// Submission is strictly sequential. Never continue a pair after a missing receipt.
export async function sendInOrder(runs, send) {
  const receipts = [];
  for (const run of runs) {
    const receipt = await send(run);
    receipts.push(receipt);
    if (!receipt?.promptId) break;
  }
  return receipts;
}
