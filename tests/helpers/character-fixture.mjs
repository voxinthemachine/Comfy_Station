import {
  createStarterProfile,
  createStarterTemplate,
} from "../../src/characters.mjs";

export function sampleProfile(overrides = {}) {
  return createStarterProfile({
    name: "Sample Hero",
    ...overrides,
  });
}

export function sampleTemplate(overrides = {}) {
  return createStarterTemplate({
    name: "Sample Separate Template",
    ...overrides,
  });
}

export function sampleSeed(overrides = {}) {
  return {
    profiles: [sampleProfile(overrides.profile)],
    defaultIndex: 0,
    template: sampleTemplate(overrides.template),
    isLegacy: false,
  };
}
