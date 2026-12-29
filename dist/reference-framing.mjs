// Ratios are relative to the original PNG, never the requested canvas.
// The two standing presets were measured on the same 832 x 1216 donor.
export const framings = {
  full: { label: "Full original" },
  head: { label: "Head · near portrait source", bounds: [0.25, 0, 0.5, 0.3] },
  upper: {
    label: "Upper body · standing source",
    bounds: [112 / 832, 0, 608 / 832, 616 / 1216],
  },
  tight: {
    label: "Head · standing source",
    bounds: [312 / 832, 0, 240 / 832, 226 / 1216],
  },
};
export function referenceCrop(framing, { width, height }) {
  if (!Object.hasOwn(framings, framing))
    throw Error("Unknown reference framing");
  const { bounds } = framings[framing];
  if (!bounds) return null;
  if (
    ![width, height].every(
      (v) => Number.isSafeInteger(v) && v >= 32 && v <= 16384,
    )
  )
    throw Error("Reference dimensions unavailable");
  const [x, y, w, h] = bounds;
  return {
    x: Math.floor(width * x),
    y: Math.floor(height * y),
    width: framing === "head" ? Math.floor(width * w) : Math.round(width * w),
    height: Math.floor(height * h),
  };
}

export const modes = {
  text: {
    label: "Text only",
    use: "Baseline & prompt tests",
    detail:
      "No image is sent to the sampler. Use this to see what the prompt can do on its own.",
  },
  head: {
    label: "Head only",
    use: "Portraits & outfit changes",
    detail:
      "Favors facial resemblance while giving the wardrobe more freedom. It can still copy clothing or change the shot.",
  },
  upper: {
    label: "Upper body",
    use: "Torso & physique",
    detail:
      "Use a standing source to guide shoulders, waist and silhouette. Sleeves and accessories can transfer too.",
  },
  full: {
    label: "Full body",
    use: "Match a complete look",
    detail:
      "Uses every pixel. Choose a head-to-toe source to guide proportions and outfit. It may also copy stance and framing.",
  },
  hybrid: {
    label: "Hybrid",
    use: "Action & pose experiments",
    detail:
      "Combine a head crop with a pose guide. The 12 + 18 step split can roughen eyes, hands and shading. Experimental.",
  },
};
// Evaluation-only controls are never offered in the UI mode picker.
export const controlModes = {
  split_control: {
    label: "Split control · no pose",
    use: "Matched two-stage transition control",
    detail: "Same sampler transition as Hybrid with the pose patch omitted.",
  },
};
export const poseGuides = {
  standing: "Standing",
  walking: "Walking",
  action: "Sideways leap",
  seated: "Seated",
  portrait: "Head and shoulders",
  waist: "Waist up",
};
export function modeFor(plan) {
  if (!plan) return "text";
  return (
    plan.mode ??
    (plan.framing === "upper" ? "upper" : plan.crop ? "head" : "full")
  );
}
export function describeConditioning(c) {
  if (!c) return "Text only · no reference input";
  const pose = c.pose
    ? " · " +
      poseGuides[c.pose.key] +
      " · " +
      (c.transition?.split ?? 12) +
      " pose + " +
      (30 - (c.transition?.split ?? 12)) +
      " reference steps"
    : "";
  return (
    { ...modes, ...controlModes }[modeFor(c)].label +
    pose +
    " · " +
    c.reference.name +
    " · " +
    c.preprocessing +
    " · guidance " +
    c.inputs.ref_guidance +
    " · strength " +
    c.inputs.strength +
    " · APG · extra guidance ends at " +
    c.inputs.ref_end +
    " · " +
    c.inputs.ref_megapixels +
    " MP · SHA-256 " +
    c.reference.sha256
  );
}
