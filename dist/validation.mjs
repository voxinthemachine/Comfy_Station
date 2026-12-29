export const genericValidationVersion = "character-identity-v1";
export const defaultCharacterProbes = {
  POSE: "Standing with back three-quarters to the viewer, looking back over the shoulder toward the viewer, arms relaxed at the sides, hands empty.",
  expression:
    "joyful open-mouthed laugh, cheeks lifted and eyes crinkling with amusement",
  SETTING:
    "Coastal stone pier in bright daylight, wooden boats moored beside calm water and distant cliffs.",
};
export function buildCharacterValidationChecks(profile, spec = {}) {
  const presetKeys = Object.keys(profile?.presets || {});
  const wardrobeKeys = Object.keys(profile?.wardrobes || {});
  if (!presetKeys.length || !wardrobeKeys.length)
    throw Error("Character needs at least one preset and one wardrobe.");
  const controlPreset = spec.controlPreset ?? presetKeys[0];
  const controlWardrobe = spec.controlWardrobe ?? wardrobeKeys[0];
  const altWardrobe =
    spec.altWardrobe === undefined
      ? (wardrobeKeys.find((k) => k !== controlWardrobe) ?? null)
      : spec.altWardrobe || null;
  const poseText = String(spec.poseText ?? defaultCharacterProbes.POSE).trim();
  const expressionText = String(
    spec.expressionText ?? defaultCharacterProbes.expression,
  ).trim();
  const settingText = String(
    spec.settingText ?? defaultCharacterProbes.SETTING,
  ).trim();
  const checks = [
    { id: "control", label: "Neutral control", axis: null, change: {} },
  ];
  if (altWardrobe) {
    checks.push({
      id: "wardrobe",
      label: "Wardrobe · " + altWardrobe,
      axis: "WARDROBE",
      change: { wardrobe: altWardrobe },
    });
  }
  checks.push({
    id: "pose",
    label: "Pose · turn",
    axis: "POSE",
    change: { POSE: poseText },
  });
  checks.push({
    id: "expression",
    label: "Expression · laughter",
    axis: "expression",
    change: { expression: expressionText },
  });
  if (Object.hasOwn(profile?.fields || {}, "SETTING")) {
    checks.push({
      id: "setting",
      label: "Environment · scene",
      axis: "SETTING",
      change: { SETTING: settingText },
    });
  }
  return {
    controlPreset,
    controlWardrobe,
    altWardrobe,
    checks,
  };
}
export function characterValidationConfig(
  profile,
  template,
  check,
  seeds,
  controlPreset,
  controlWardrobe,
) {
  const choice = {
    preset: controlPreset,
    neutral: true,
    wardrobe: controlWardrobe,
    ...check.change,
  };
  const axes = Object.fromEntries(
    Object.entries(choice).map(([k, v]) => [k, [v]]),
  );
  return { profile, template, axes, seeds: [...seeds] };
}
export function characterValidationSuite(profile, template, seeds, spec = {}) {
  const validationSpec = buildCharacterValidationChecks(profile, spec);
  return {
    ...characterValidationConfig(
      profile,
      template,
      validationSpec.checks[0],
      seeds,
      validationSpec.controlPreset,
      validationSpec.controlWardrobe,
    ),
    validation: genericValidationVersion,
    validationSpec,
  };
}
