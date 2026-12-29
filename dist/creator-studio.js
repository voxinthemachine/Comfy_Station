import {
  CREATOR_POSE_PRESETS,
  CREATOR_EXPRESSION_PRESETS,
  CREATOR_LIGHTING_PRESETS,
  CREATOR_FRAMING_PRESETS,
  FREEFORM_ASPECT_PRESETS,
  buildCharacterRosterCards,
  buildCreatorSceneConfig,
  buildFreeformGraph,
  extractFreeformDraft,
  generateSeedList,
  shortPillLabel,
} from "./creator-prompt.mjs";
import {
  NEUTRAL_EQUIPMENT,
  summarizeSnippet,
  splitLines,
  randomSeed,
  nextModuleKey,
  addSavedWardrobe,
  addSavedPreset,
  updateDefaultSetting,
  stripStyleWorldBias,
  composeQuickPromptPreview,
  quickStateFromRun,
  estimateJobCount,
  describeRunVariation,
} from "./character-scene.mjs";
import {
  analyzeCharacterCraft,
  summarizeCraftWarnings,
} from "./character-craft.mjs";
import {
  appendUniqueLine,
  applyHolidayPackToState,
} from "./scene-library.mjs";
import {
  openSceneLibraryPicker,
  openHolidayPackPicker,
} from "./scene-picker.js";
import { defaultsFor, rollSeed } from "./recipe.mjs";
import { modelDefaults } from "./models.js";

const characterKey = (name) => String(name ?? "").trim().toLowerCase();

let selectedCharKey = "";
let pendingRevisionId = null;
let pendingReuseRun = null;
let pendingSceneDraft = null;
let activeCharacterRunId = null;
let activeFreeformJobId = null;
const DEFAULT_FREEFORM_NEGATIVE =
  "blurry, low quality, bad anatomy, deformed hands, text, watermark";
let freeformDraft = {
  positive: "",
  negative: DEFAULT_FREEFORM_NEGATIVE,
  aspectId: "portrait",
  family: null,
  seed: "",
  expandOptions: false,
};

export function openCreatorFreeformDraft(draft = {}) {
  const positive = String(draft?.positive ?? "");
  const negative =
    draft?.negative !== undefined
      ? String(draft.negative)
      : DEFAULT_FREEFORM_NEGATIVE;
  const seed = String(draft?.seed ?? "");
  const aspectId = FREEFORM_ASPECT_PRESETS.some((a) => a.id === draft?.aspectId)
    ? draft.aspectId
    : "portrait";
  const family =
    draft?.family === "separate" || draft?.family === "checkpoint"
      ? draft.family
      : null;
  freeformDraft = {
    positive,
    negative,
    aspectId,
    family,
    seed,
    expandOptions:
      Boolean(seed) || negative.trim() !== DEFAULT_FREEFORM_NEGATIVE,
  };
}

export function selectCreatorCharacter(charKey) {
  if (!charKey) return;
  selectedCharKey = characterKey(charKey);
  pendingRevisionId = null;
  pendingReuseRun = null;
  pendingSceneDraft = null;
}

export function openCreatorSceneFromRun({ runId, cellIndex = null }) {
  if (!runId) return;
  pendingReuseRun = { runId, cellIndex };
}

function renderInlineCraft(advisories, esc) {
  const list = Array.isArray(advisories) ? advisories : [];
  if (!list.length) return "";
  const { warnCount, tipCount } = summarizeCraftWarnings(list);
  const parts = [];
  if (warnCount) parts.push(`${warnCount} warning${warnCount === 1 ? "" : "s"}`);
  if (tipCount) parts.push(`${tipCount} tip${tipCount === 1 ? "" : "s"}`);
  return `<details class="craft-advisories section-space">
    <summary><span class="craft-summary-title">Scene tips</span> <span class="pill ${warnCount ? "amber" : ""}">${esc(parts.join(" · "))}</span> <span class="muted-small">Optional · does not block Generate</span></summary>
    <ul class="craft-list">${list
      .map(
        (item) =>
          `<li class="craft-item craft-${esc(item.severity)}"><span class="pill ${item.severity === "warn" ? "amber" : ""}">${item.severity === "warn" ? "Warning" : "Tip"}</span><div><strong>${esc(item.title)}</strong><p>${esc(item.detail)}</p></div></li>`,
      )
      .join("")}</ul>
  </details>`;
}

export async function mountCreatorCharacterStudio(
  host,
  { station, esc, toast, modal, openGallery, openWizard },
) {
  const find = (s) => host.querySelector(s);
  const request = async (path = "", body) =>
    (
      await station(
        "characters" + path,
        body
          ? {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }
          : {},
      )
    ).json();
  const post = (op, data) => request("", { op, ...data });

  let library, references;
  try {
    [library, references] = await Promise.all([
      request(),
      request("/references").catch(() => []),
    ]);
  } catch {
    host.innerHTML = `<section class="card card-body"><p class="hint amber">Connect to Station to start creating character scenes.</p></section>`;
    return;
  }
  if (!host.isConnected) return;

  // Handle incoming "Reuse in Quick Scene" handoff from Gallery or Queue
  let reuseToast = "";
  if (pendingReuseRun) {
    const req = pendingReuseRun;
    pendingReuseRun = null;
    try {
      const targetRun = await request("/" + req.runId);
      const reused = quickStateFromRun(targetRun, req.cellIndex);
      selectedCharKey = characterKey(reused.characterName);
      pendingRevisionId = reused.profileId;
      activeCharacterRunId = reused.runId;
      const omitted = new Set(reused.state.omittedFields || []);
      const lightingVal = reused.state.fields?.LIGHTING ?? "";
      const matchedLight = omitted.has("LIGHTING")
        ? "match_setting"
        : CREATOR_LIGHTING_PRESETS.find((p) => p.text && p.text === lightingVal)?.id ||
          (lightingVal === (targetRun.config.profile.fields?.LIGHTING ?? "")
            ? "default"
            : "custom");
      const compVal = reused.state.fields?.COMPOSITION ?? "";
      const matchedFraming = omitted.has("COMPOSITION")
        ? "auto"
        : CREATOR_FRAMING_PRESETS.find((p) => p.text && p.text === compVal)?.id ||
          "full_body";
      const origStyle = String(targetRun.config.profile.style ?? "").trim();
      const strippedStyle = stripStyleWorldBias(origStyle);
      const reusedStyle = String(reused.state.style ?? "").trim();
      pendingSceneDraft = {
        outfitMode: reused.state.outfitMode,
        customOutfits: reused.state.customOutfits,
        poseMode: reused.state.poseMode,
        customPoses: reused.state.customPoses,
        expression: reused.state.expression,
        setting: reused.state.fields?.SETTING ?? "",
        props:
          reused.state.fields?.EQUIPMENT === NEUTRAL_EQUIPMENT
            ? ""
            : (reused.state.fields?.EQUIPMENT ?? ""),
        lightingMode: matchedLight,
        customLighting: matchedLight === "custom" ? lightingVal : "",
        framingMode: matchedFraming,
        neutralizeStyleBias:
          Boolean(strippedStyle) &&
          strippedStyle !== origStyle &&
          reusedStyle === strippedStyle,
        customStyle:
          reusedStyle && reusedStyle !== origStyle && reusedStyle !== strippedStyle
            ? reusedStyle
            : "",
        variationMode: "custom",
        customSeeds: reused.state.seeds,
      };
      reuseToast = `Loaded scene from run ${String(reused.runId).slice(0, 8)} (seed ${reused.state.seeds}).`;
    } catch (err) {
      toast("Could not restore scene: " + err.message);
    }
  }

  const cards = buildCharacterRosterCards(library, references);
  if (!cards.length) {
    host.innerHTML = `<section class="card card-body"><div class="empty"><h3>No characters yet</h3><p>Create your first character with the guided builder, then place them into any outfit, pose, and setting.</p><button type="button" id="cs-empty-new" class="primary">+ Create your first character</button></div></section>`;
    find("#cs-empty-new").onclick = () =>
      openWizard?.({
        library,
        onCreated: async (charKey) => {
          selectCreatorCharacter(charKey);
          await mountCreatorCharacterStudio(host, {
            station,
            esc,
            toast,
            modal,
            openGallery,
            openWizard,
          });
        },
      });
    return;
  }

  const profileRevs = library.revisions.filter((r) => r.kind === "profile");
  const templateRev = library.revisions.find((r) => r.kind === "template");
  if (!templateRev?.value) {
    host.innerHTML = `<section class="card card-body"><p class="hint amber">No workflow template is configured on the GPU host. Switch to Power Mode to import one.</p></section>`;
    return;
  }
  const activeTemplate = structuredClone(templateRev.value);

  if (!selectedCharKey || !cards.some((c) => c.key === selectedCharKey)) {
    const ownerGlobal = profileRevs.find((r) => r.id === library.defaultProfile);
    selectedCharKey =
      characterKey(ownerGlobal?.value?.name) || cards[0].key;
  }
  const activeCard = cards.find((c) => c.key === selectedCharKey) || cards[0];
  const revId =
    pendingRevisionId &&
    profileRevs.some(
      (r) =>
        r.id === pendingRevisionId &&
        characterKey(r.value?.name) === activeCard.key,
    )
      ? pendingRevisionId
      : activeCard.defaultRevision;
  pendingRevisionId = null;
  const activeProfile = structuredClone(
    (profileRevs.find((r) => r.id === revId) || profileRevs[0]).value,
  );

  const wardrobeKeys = Object.keys(activeProfile.wardrobes || {});
  const presetKeys = Object.keys(activeProfile.presets || {});
  const firstWardrobe = wardrobeKeys[0] || "";
  const firstPreset = presetKeys[0] || "";
  const defaultSetting = String(activeProfile.fields?.SETTING || "").trim();
  const hasStyleWorldBias =
    stripStyleWorldBias(activeProfile.style || "") !==
    String(activeProfile.style || "").trim();

  const restored = pendingSceneDraft;
  pendingSceneDraft = null;

  const state = {
    outfitMode:
      restored?.outfitMode &&
      (restored.outfitMode === "custom" ||
        Object.hasOwn(activeProfile.wardrobes || {}, restored.outfitMode))
        ? restored.outfitMode
        : firstWardrobe,
    customOutfits: restored?.customOutfits ?? "",
    poseMode: restored?.poseMode ?? "neutral",
    customPoses: restored?.customPoses ?? "",
    expression:
      restored?.expression ??
      activeProfile.presets?.[firstPreset]?.expression ??
      "calm confident smile",
    setting: restored?.setting ?? defaultSetting,
    props: restored?.props ?? "",
    lightingMode: restored?.lightingMode ?? "default",
    customLighting: restored?.customLighting ?? "",
    framingMode: restored?.framingMode ?? "full_body",
    neutralizeStyleBias: restored?.neutralizeStyleBias ?? false,
    customStyle: restored?.customStyle ?? "",
    variationMode: restored?.variationMode ?? "1",
    customSeeds: restored?.customSeeds ?? String(randomSeed()),
    autoLightingAdjusted: Boolean(restored),
  };

  let submitting = false;
  let pollTimer = null;
  let missingJobRetries = 0;
  let livePreviewSeeds = generateSeedList(1);

  const charRuns = () =>
    library.runs.filter(
      (r) => characterKey(r.characterName) === activeCard.key,
    );
  if (
    !activeCharacterRunId ||
    !charRuns().some((r) => r.id === activeCharacterRunId)
  ) {
    activeCharacterRunId = charRuns()[0]?.id || null;
  }

  host.innerHTML = `<div class="creator-char-strip" role="listbox" aria-label="Choose character">
    ${cards
      .map(
        (c) => `<button type="button" class="char-pill-card ${c.key === activeCard.key ? "active" : ""}" data-select-char="${esc(c.key)}" role="option" aria-selected="${c.key === activeCard.key}">
          <span class="char-pill-avatar">${
            c.portraitUrl
              ? `<img src="${esc(c.portraitUrl)}" alt="">`
              : `<span>${esc(c.initials)}</span>`
          }</span>
          <span class="char-pill-text"><strong>${esc(c.name)}</strong><small>${c.wardrobeCount} outfit${c.wardrobeCount === 1 ? "" : "s"}</small></span>
        </button>`,
      )
      .join("")}
    <button type="button" id="cs-new-char" class="char-pill-card char-pill-add">+ New character</button>
  </div>

  <div class="creator-layout">
    <div class="creator-main-col">
    <section class="card card-body creator-composer">
      <div class="creator-pack-bar">
        <div class="creator-pack-bar-copy">
          <strong>Holiday &amp; Scene Packs</strong>
          <span>Dress up ${esc(activeCard.name)} for major holidays &amp; seasons in 1 click, or browse presets per field.</span>
        </div>
        <button type="button" id="cs-open-holiday-packs" class="small">Holiday packs…</button>
      </div>

      <div class="creator-section">
        <div class="field-heading">
          <span class="field-label">1. Outfit / Wardrobe</span>
          <button type="button" id="cs-browse-wardrobe" class="link-btn">Browse library</button>
        </div>
        <div class="choice-pills" id="cs-outfit-pills">
          ${wardrobeKeys
            .map(
              (k) => `<button type="button" class="choice-pill ${state.outfitMode === k ? "active" : ""}" data-outfit="${esc(k)}" title="${esc(activeProfile.wardrobes[k])}">${esc(shortPillLabel(k, activeProfile.wardrobes[k]))}</button>`,
            )
            .join("")}
          <button type="button" class="choice-pill ${state.outfitMode === "custom" ? "active" : ""}" data-outfit="custom">+ Custom outfit</button>
        </div>
        <div id="cs-outfit-saved-preview" class="quick-preview-note" ${state.outfitMode === "custom" ? "hidden" : ""}>
          <p id="cs-outfit-saved-text"></p>
          <button type="button" id="cs-customize-outfit" class="small quiet">Customize</button>
        </div>
        <div id="cs-outfit-custom-wrap" ${state.outfitMode === "custom" ? "" : "hidden"}>
          <textarea id="cs-outfit-custom" rows="2" placeholder="Describe what they're wearing (one outfit per line for multiple looks)">${esc(state.customOutfits)}</textarea>
          <div class="quick-inline-actions">
            <span class="muted-small">One outfit per line to generate several looks at once.</span>
            <button type="button" id="cs-save-outfit-open" class="small quiet">Save outfit to ${esc(activeCard.name)}</button>
          </div>
          <div id="cs-save-outfit-bar" class="inline-save-bar" hidden>
            <input id="cs-save-outfit-key" maxlength="32" value="${esc(nextModuleKey(activeProfile.wardrobes, "W"))}" placeholder="Outfit name (e.g. Tavern)">
            <button type="button" id="cs-save-outfit-confirm" class="small primary">Save</button>
            <button type="button" id="cs-save-outfit-cancel" class="small quiet">Cancel</button>
          </div>
        </div>
      </div>

      <div class="creator-section">
        <div class="field-heading">
          <span class="field-label">2. Pose &amp; Action</span>
          <button type="button" id="cs-browse-pose" class="link-btn">Browse library</button>
        </div>
        <div class="choice-pills" id="cs-pose-pills">
          ${CREATOR_POSE_PRESETS.map(
            (p) => `<button type="button" class="choice-pill" data-pose-preset="${esc(p.id)}">${esc(p.label)}</button>`,
          ).join("")}
          ${presetKeys
            .map(
              (k) => `<button type="button" class="choice-pill" data-pose-saved="${esc(k)}" title="${esc(activeProfile.presets[k].pose)}">${esc(shortPillLabel(k, activeProfile.presets[k].pose))}</button>`,
            )
            .join("")}
          <button type="button" class="choice-pill" data-pose-custom>Custom pose</button>
        </div>
        <textarea id="cs-pose-text" rows="2" placeholder="Describe their posture, movement, or camera gaze (one per line for multiple poses)">${esc(state.poseMode === "custom" ? state.customPoses : "")}</textarea>
        <div class="quick-inline-actions">
          <span id="cs-pose-hint" class="muted-small"></span>
          <button type="button" id="cs-save-pose-open" class="small quiet" hidden>Save pose to ${esc(activeCard.name)}</button>
        </div>
        <div id="cs-save-pose-bar" class="inline-save-bar" hidden>
          <input id="cs-save-pose-key" maxlength="32" value="${esc(nextModuleKey(activeProfile.presets, "P"))}" placeholder="Preset name (e.g. Action)">
          <button type="button" id="cs-save-pose-confirm" class="small primary">Save</button>
          <button type="button" id="cs-save-pose-cancel" class="small quiet">Cancel</button>
        </div>
      </div>

      <div class="fields creator-section">
        <div class="field">
          <div class="field-heading">
            <label for="cs-props">3. In Their Hands / Props</label>
            <button type="button" id="cs-browse-props" class="link-btn">Browse library</button>
          </div>
          <input id="cs-props" value="${esc(state.props)}" placeholder="Empty hands (or e.g. glowing lantern, coffee mug)">
          <div class="choice-pills compact-pills">
            <button type="button" class="choice-pill small" id="cs-props-empty">Empty hands</button>
            ${
              activeProfile.fields?.EQUIPMENT &&
              activeProfile.fields.EQUIPMENT !== NEUTRAL_EQUIPMENT
                ? `<button type="button" class="choice-pill small" id="cs-props-default" title="${esc(activeProfile.fields.EQUIPMENT)}">Character gear</button>`
                : ""
            }
          </div>
        </div>
        <div class="field">
          <div class="field-heading">
            <label for="cs-expression">4. Facial Expression</label>
            <button type="button" id="cs-browse-expression" class="link-btn">Browse library</button>
          </div>
          <input id="cs-expression" value="${esc(state.expression)}" placeholder="e.g. warm confident smile">
          <div class="choice-pills compact-pills">
            ${CREATOR_EXPRESSION_PRESETS.map(
              (expr) => `<button type="button" class="choice-pill small" data-expr="${esc(expr)}">${esc(expr.split(" ").slice(0, 2).join(" "))}</button>`,
            ).join("")}
          </div>
        </div>
      </div>

      <div class="creator-section">
        <div class="field-heading">
          <label for="cs-setting">5. Setting &amp; Background</label>
          <span class="field-heading-actions">
            <button type="button" id="cs-browse-setting" class="link-btn">Browse library</button>
            <button type="button" id="cs-setting-reset" class="link-btn" hidden>Reset</button>
            <button type="button" id="cs-setting-save" class="link-btn" hidden>Save as default</button>
          </span>
        </div>
        <textarea id="cs-setting" rows="2" placeholder="Describe the location, scenery, and background (one per line for multiple places)">${esc(state.setting)}</textarea>
      </div>

      <div class="fields creator-section">
        <div class="field">
          <div class="field-heading">
            <span class="field-label">6. Lighting &amp; Mood</span>
            <button type="button" id="cs-browse-lighting" class="link-btn">Browse library</button>
          </div>
          <div class="choice-pills compact-pills" id="cs-lighting-pills">
            ${CREATOR_LIGHTING_PRESETS.map(
              (l) => `<button type="button" class="choice-pill small ${state.lightingMode === l.id ? "active" : ""}" data-lighting="${esc(l.id)}">${esc(l.label)}</button>`,
            ).join("")}
          </div>
          <input id="cs-lighting-custom" ${state.lightingMode === "custom" ? "" : "hidden"} value="${esc(state.customLighting)}" placeholder="Describe custom lighting (e.g. cool moonlight through rain)">
        </div>

        <div class="field">
          <div class="field-heading"><span class="field-label">7. Shot Framing</span></div>
          <div class="choice-pills compact-pills" id="cs-framing-pills">
            ${CREATOR_FRAMING_PRESETS.map(
              (f) => `<button type="button" class="choice-pill small ${state.framingMode === f.id ? "active" : ""}" data-framing="${esc(f.id)}">${esc(f.label)}</button>`,
            ).join("")}
          </div>
        </div>
      </div>

      ${
        hasStyleWorldBias
          ? `<label class="check-row creator-style-toggle">
              <input type="checkbox" id="cs-neutralize-style" ${state.neutralizeStyleBias ? "checked" : ""}>
              <span>Neutralize world/background tone in art style<small>Removes scene-specific wording from ${esc(activeCard.name)}'s style so new settings render accurately.</small></span>
            </label>`
          : ""
      }

      <div class="creator-section">
        <div class="field-heading"><span class="field-label">8. Variations</span></div>
        <div class="choice-pills compact-pills" id="cs-var-pills">
          ${[
            ["1", "1 image (fast)"],
            ["2", "2 variations"],
            ["4", "4 variations"],
            ["custom", "Custom seed"],
          ]
            .map(
              ([id, lbl]) => `<button type="button" class="choice-pill small ${state.variationMode === id ? "active" : ""}" data-var="${id}">${lbl}</button>`,
            )
            .join("")}
        </div>
        <div id="cs-seed-custom-wrap" class="quick-seeds-controls" style="margin-top:8px" ${state.variationMode === "custom" ? "" : "hidden"}>
          <input id="cs-seeds" inputmode="numeric" value="${esc(state.customSeeds)}" placeholder="Exact seed or comma-separated seeds">
          <button type="button" id="cs-roll-seed" class="small">New random seed</button>
        </div>
      </div>

      <details id="cs-inspect-prompt" class="quick-live-prompt section-space">
        <summary>Inspect prompt</summary>
        <pre id="cs-inspect-body"></pre>
      </details>

      <div id="cs-craft-box" aria-live="polite"></div>

      <div id="cs-submit-error" class="hint amber section-space" role="alert" hidden></div>
    </section>

    <div class="creator-sticky-bar">
      <div class="studio-context">
        <strong id="cs-scene-summary"></strong>
        <span id="cs-job-pill" class="pill purple" aria-live="polite"></span>
      </div>
      <button type="button" id="cs-generate" class="primary creator-gen-btn" title="Generate with Ctrl+Enter" aria-keyshortcuts="Control+Enter Meta+Enter">Generate</button>
    </div>
    </div>

    <aside class="card card-body creator-output-panel">
      <div class="creator-output-head">
        <h2>Results</h2>
        <button type="button" id="cs-open-gallery" class="small quiet">Open Gallery →</button>
      </div>
      <div id="cs-live-result"></div>
      <div id="cs-recent-runs" class="section-space"></div>
    </aside>
  </div>`;

  if (reuseToast) toast(reuseToast);

  function buildConfigForSubmit(freshSeeds = false) {
    let seedStr;
    if (state.variationMode === "custom") {
      seedStr = state.customSeeds;
    } else {
      const count = Number(state.variationMode) || 1;
      if (freshSeeds || livePreviewSeeds.length !== count) {
        livePreviewSeeds = generateSeedList(count);
      }
      seedStr = livePreviewSeeds.join(", ");
    }
    return buildCreatorSceneConfig({
      profile: activeProfile,
      template: activeTemplate,
      scene: { ...state, seeds: seedStr },
    });
  }

  function syncComposerUI() {
    // Outfits
    host.querySelectorAll("[data-outfit]").forEach((b) => {
      b.classList.toggle("active", b.dataset.outfit === state.outfitMode);
    });
    const isCustomOutfit = state.outfitMode === "custom";
    find("#cs-outfit-saved-preview").hidden = isCustomOutfit;
    find("#cs-outfit-custom-wrap").hidden = !isCustomOutfit;
    if (!isCustomOutfit) {
      find("#cs-outfit-saved-text").textContent =
        activeProfile.wardrobes[state.outfitMode] || "";
    }

    // Poses
    const poseTa = find("#cs-pose-text");
    const poseHint = find("#cs-pose-hint");
    const savePoseBtn = find("#cs-save-pose-open");
    host.querySelectorAll("[data-pose-preset],[data-pose-saved],[data-pose-custom]").forEach((b) => {
      b.classList.remove("active");
    });
    if (state.poseMode === "neutral") {
      find('[data-pose-preset="neutral"]')?.classList.add("active");
      poseTa.placeholder =
        "Using Neutral standing — type here to customize the pose";
      poseHint.textContent = summarizeSnippet(activeProfile.neutralPose, 76);
      savePoseBtn.hidden = true;
    } else if (state.poseMode.startsWith("preset:")) {
      const pKey = state.poseMode.slice(7);
      host.querySelectorAll("[data-pose-saved]").forEach((b) =>
        b.classList.toggle("active", b.dataset.poseSaved === pKey),
      );
      poseTa.placeholder = `Using saved preset ${pKey} — type here to customize`;
      poseHint.textContent = summarizeSnippet(
        activeProfile.presets?.[pKey]?.pose || "",
        76,
      );
      savePoseBtn.hidden = true;
    } else {
      const matched = CREATOR_POSE_PRESETS.find(
        (p) => p.mode === "custom" && p.text === state.customPoses.trim(),
      );
      if (matched) {
        find(`[data-pose-preset="${matched.id}"]`)?.classList.add("active");
      } else {
        find("[data-pose-custom]")?.classList.add("active");
      }
      poseHint.textContent = "One pose per line for multiple poses.";
      savePoseBtn.hidden = !splitLines(state.customPoses).length;
    }

    // Setting reset/save
    const settingLines = splitLines(state.setting);
    const settingChanged =
      state.setting.trim() !== defaultSetting && settingLines.length > 0;
    find("#cs-setting-reset").hidden = !settingChanged;
    find("#cs-setting-save").hidden = !(settingChanged && settingLines.length === 1);

    // Lighting & Framing
    host.querySelectorAll("[data-lighting]").forEach((b) => {
      b.classList.toggle("active", b.dataset.lighting === state.lightingMode);
    });
    find("#cs-lighting-custom").hidden = state.lightingMode !== "custom";
    host.querySelectorAll("[data-framing]").forEach((b) => {
      b.classList.toggle("active", b.dataset.framing === state.framingMode);
    });

    // Variations
    host.querySelectorAll("[data-var]").forEach((b) => {
      b.classList.toggle("active", b.dataset.var === state.variationMode);
    });
    find("#cs-seed-custom-wrap").hidden = state.variationMode !== "custom";

    // Job count + sticky summary + live prompt preview + advisories
    const genBtn = find("#cs-generate");
    const jobPill = find("#cs-job-pill");
    const sceneSummary = find("#cs-scene-summary");
    const inspectBody = find("#cs-inspect-body");
    const craftBox = find("#cs-craft-box");
    if (sceneSummary) {
      const outfitSummary =
        state.outfitMode === "custom"
          ? summarizeSnippet(state.customOutfits, 24) || "Custom outfit"
          : shortPillLabel(
              state.outfitMode,
              activeProfile.wardrobes[state.outfitMode],
              18,
            );
      const poseSummary =
        state.poseMode === "neutral"
          ? "Neutral standing"
          : state.poseMode.startsWith("preset:")
            ? shortPillLabel(
                state.poseMode.slice(7),
                activeProfile.presets?.[state.poseMode.slice(7)]?.pose,
                18,
              )
            : summarizeSnippet(state.customPoses, 22) || "Custom pose";
      sceneSummary.textContent = `${activeCard.name} · ${outfitSummary} · ${poseSummary}`;
    }
    try {
      const cfg = buildConfigForSubmit(false);
      const est = estimateJobCount(cfg.axes, cfg.seeds);
      jobPill.textContent = est.summary;
      jobPill.className = est.overLimit ? "pill amber" : "pill purple";
      genBtn.disabled = submitting || est.overLimit || est.total < 1;
      genBtn.textContent = submitting
        ? "Starting generation…"
        : est.total === 1
          ? "Generate image"
          : `Generate ${est.total} images`;
      const composed = composeQuickPromptPreview(cfg);
      inspectBody.textContent = composed
        ? composed.positive + "\n\nNegative:\n" + composed.negative
        : "";
      const hasApproved = library.approvals.some((a) => a.profile === revId);
      const advisories = analyzeCharacterCraft(cfg, {
        hasApprovedReference: hasApproved,
      }).filter((a) => a.id !== "single-seed-screening");
      craftBox.innerHTML = renderInlineCraft(advisories, esc);
    } catch (err) {
      jobPill.textContent = err.message;
      jobPill.className = "pill amber";
      genBtn.disabled = true;
      genBtn.textContent = "Generate";
      inspectBody.textContent = err.message;
      craftBox.innerHTML = "";
    }
  }

  // Character strip selection
  host.querySelectorAll("[data-select-char]").forEach((btn) => {
    btn.onclick = async () => {
      const nextKey = btn.dataset.selectChar;
      if (nextKey === activeCard.key) return;
      clearTimeout(pollTimer);
      selectCreatorCharacter(nextKey);
      await mountCreatorCharacterStudio(host, {
        station,
        esc,
        toast,
        modal,
        openGallery,
        openWizard,
      });
    };
  });
  find("#cs-new-char").onclick = () =>
    openWizard?.({
      library,
      onCreated: async (charKey) => {
        clearTimeout(pollTimer);
        selectCreatorCharacter(charKey);
        await mountCreatorCharacterStudio(host, {
          station,
          esc,
          toast,
          modal,
          openGallery,
          openWizard,
        });
      },
    });
  find("#cs-open-gallery").onclick = () =>
    openGallery?.({ collection: activeCard.name });

  // Outfit handlers
  host.querySelectorAll("[data-outfit]").forEach((btn) => {
    btn.onclick = () => {
      state.outfitMode = btn.dataset.outfit;
      syncComposerUI();
      if (state.outfitMode === "custom") find("#cs-outfit-custom").focus();
    };
  });
  find("#cs-customize-outfit").onclick = () => {
    state.customOutfits = activeProfile.wardrobes[state.outfitMode] || "";
    state.outfitMode = "custom";
    find("#cs-outfit-custom").value = state.customOutfits;
    syncComposerUI();
    find("#cs-outfit-custom").focus();
  };
  find("#cs-outfit-custom").oninput = (e) => {
    state.customOutfits = e.target.value;
    syncComposerUI();
  };

  async function saveProfileQuick(updated, message, keepScene) {
    const fp = Object.keys(updated.presets)[0];
    const fw = Object.keys(updated.wardrobes)[0];
    await post("save", {
      id: crypto.randomUUID(),
      config: {
        profile: updated,
        template: activeTemplate,
        axes: { preset: [fp], neutral: [true], wardrobe: [fw] },
        seeds: [...(updated.seeds || [123456790])],
      },
    });
    const fresh = await request();
    const targetJson = JSON.stringify(updated);
    const matched = fresh.revisions
      .filter((r) => r.kind === "profile")
      .find((r) => JSON.stringify(r.value) === targetJson);
    pendingRevisionId = matched?.id ?? null;
    pendingSceneDraft = keepScene;
    clearTimeout(pollTimer);
    toast(message);
    await mountCreatorCharacterStudio(host, {
      station,
      esc,
      toast,
      modal,
      openGallery,
      openWizard,
    });
  }

  find("#cs-save-outfit-open").onclick = () => {
    if (!splitLines(state.customOutfits).length) {
      toast("Describe an outfit first.");
      return;
    }
    find("#cs-save-outfit-key").value = nextModuleKey(
      activeProfile.wardrobes,
      "W",
    );
    find("#cs-save-outfit-bar").hidden = false;
    find("#cs-save-outfit-key").focus();
  };
  find("#cs-save-outfit-cancel").onclick = () => {
    find("#cs-save-outfit-bar").hidden = true;
  };
  find("#cs-save-outfit-confirm").onclick = async () => {
    try {
      const lines = splitLines(state.customOutfits);
      const { profile: updated, key } = addSavedWardrobe(
        activeProfile,
        find("#cs-save-outfit-key").value,
        lines[0],
      );
      await saveProfileQuick(updated, `Saved outfit “${key}” to ${activeCard.name}.`, {
        ...state,
        outfitMode: key,
        customOutfits: "",
      });
    } catch (err) {
      toast(err.message);
    }
  };

  // Pose handlers
  host.querySelectorAll("[data-pose-preset]").forEach((btn) => {
    btn.onclick = () => {
      const preset = CREATOR_POSE_PRESETS.find(
        (p) => p.id === btn.dataset.posePreset,
      );
      if (!preset) return;
      state.poseMode = preset.mode;
      state.customPoses = preset.text;
      find("#cs-pose-text").value = preset.text;
      syncComposerUI();
    };
  });
  host.querySelectorAll("[data-pose-saved]").forEach((btn) => {
    btn.onclick = () => {
      const key = btn.dataset.poseSaved;
      state.poseMode = "preset:" + key;
      state.customPoses = "";
      find("#cs-pose-text").value = "";
      syncComposerUI();
    };
  });
  find("[data-pose-custom]").onclick = () => {
    state.poseMode = "custom";
    syncComposerUI();
    find("#cs-pose-text").focus();
  };
  find("#cs-pose-text").oninput = (e) => {
    const val = e.target.value;
    state.customPoses = val;
    state.poseMode = val.trim() ? "custom" : "neutral";
    syncComposerUI();
  };
  find("#cs-save-pose-open").onclick = () => {
    find("#cs-save-pose-key").value = nextModuleKey(activeProfile.presets, "P");
    find("#cs-save-pose-bar").hidden = false;
    find("#cs-save-pose-key").focus();
  };
  find("#cs-save-pose-cancel").onclick = () => {
    find("#cs-save-pose-bar").hidden = true;
  };
  find("#cs-save-pose-confirm").onclick = async () => {
    try {
      const lines = splitLines(state.customPoses);
      const { profile: updated, key } = addSavedPreset(
        activeProfile,
        find("#cs-save-pose-key").value,
        {
          pose: lines[0],
          expression: state.expression.trim() || "calm confident smile",
        },
      );
      await saveProfileQuick(updated, `Saved pose “${key}” to ${activeCard.name}.`, {
        ...state,
        poseMode: "preset:" + key,
        customPoses: "",
      });
    } catch (err) {
      toast(err.message);
    }
  };

  // Props & Expression
  find("#cs-props").oninput = (e) => {
    state.props = e.target.value;
    syncComposerUI();
  };
  find("#cs-props-empty").onclick = () => {
    state.props = "";
    find("#cs-props").value = "";
    syncComposerUI();
  };
  const defaultPropsBtn = find("#cs-props-default");
  if (defaultPropsBtn) {
    defaultPropsBtn.onclick = () => {
      state.props = activeProfile.fields.EQUIPMENT || "";
      find("#cs-props").value = state.props;
      syncComposerUI();
    };
  }
  find("#cs-expression").oninput = (e) => {
    state.expression = e.target.value;
    syncComposerUI();
  };
  host.querySelectorAll("[data-expr]").forEach((btn) => {
    btn.onclick = () => {
      state.expression = btn.dataset.expr;
      find("#cs-expression").value = state.expression;
      syncComposerUI();
    };
  });

  // Setting + smart automatic lighting & style-bias protection when setting changes!
  find("#cs-setting").oninput = (e) => {
    state.setting = e.target.value;
    const changedAway =
      state.setting.trim() && state.setting.trim() !== defaultSetting;
    if (changedAway && !state.autoLightingAdjusted) {
      state.autoLightingAdjusted = true;
      if (state.lightingMode === "default") {
        state.lightingMode = "match_setting";
      }
      if (hasStyleWorldBias && !state.neutralizeStyleBias) {
        state.neutralizeStyleBias = true;
        const cb = find("#cs-neutralize-style");
        if (cb) cb.checked = true;
      }
    }
    syncComposerUI();
  };
  find("#cs-setting-reset").onclick = () => {
    state.setting = defaultSetting;
    find("#cs-setting").value = defaultSetting;
    syncComposerUI();
  };
  find("#cs-setting-save").onclick = async () => {
    try {
      const lines = splitLines(state.setting);
      const { profile: updated } = updateDefaultSetting(activeProfile, lines[0]);
      await saveProfileQuick(
        updated,
        `Updated default setting for ${activeCard.name}.`,
        { ...state, setting: lines[0] },
      );
    } catch (err) {
      toast(err.message);
    }
  };

  // Lighting, Framing, Style neutralization, Variations
  host.querySelectorAll("[data-lighting]").forEach((btn) => {
    btn.onclick = () => {
      state.lightingMode = btn.dataset.lighting;
      state.autoLightingAdjusted = true;
      syncComposerUI();
      if (state.lightingMode === "custom") find("#cs-lighting-custom").focus();
    };
  });
  find("#cs-lighting-custom").oninput = (e) => {
    state.customLighting = e.target.value;
    syncComposerUI();
  };
  host.querySelectorAll("[data-framing]").forEach((btn) => {
    btn.onclick = () => {
      state.framingMode = btn.dataset.framing;
      syncComposerUI();
    };
  });
  const neutStyle = find("#cs-neutralize-style");
  if (neutStyle) {
    neutStyle.onchange = (e) => {
      state.neutralizeStyleBias = e.target.checked;
      syncComposerUI();
    };
  }
  host.querySelectorAll("[data-var]").forEach((btn) => {
    btn.onclick = () => {
      state.variationMode = btn.dataset.var;
      if (state.variationMode !== "custom") {
        livePreviewSeeds = generateSeedList(Number(state.variationMode) || 1);
      }
      syncComposerUI();
    };
  });
  find("#cs-seeds").oninput = (e) => {
    state.customSeeds = e.target.value;
    syncComposerUI();
  };
  find("#cs-roll-seed").onclick = () => {
    state.customSeeds = String(randomSeed());
    find("#cs-seeds").value = state.customSeeds;
    syncComposerUI();
  };

  // Shared Scene Library pickers & Holiday Scene Packs
  function applySettingBiasProtection(nextSetting) {
    const changedAway =
      String(nextSetting || "").trim() &&
      String(nextSetting || "").trim() !== defaultSetting;
    if (changedAway && !state.autoLightingAdjusted) {
      state.autoLightingAdjusted = true;
      if (state.lightingMode === "default") {
        state.lightingMode = "match_setting";
      }
      if (hasStyleWorldBias && !state.neutralizeStyleBias) {
        state.neutralizeStyleBias = true;
        const cb = find("#cs-neutralize-style");
        if (cb) cb.checked = true;
      }
    }
  }

  function applyLightingText(promptText) {
    const match = CREATOR_LIGHTING_PRESETS.find(
      (p) => p.text && p.text.trim() === String(promptText || "").trim(),
    );
    state.autoLightingAdjusted = true;
    if (match) {
      state.lightingMode = match.id;
      state.customLighting = "";
      find("#cs-lighting-custom").value = "";
    } else {
      state.lightingMode = "custom";
      state.customLighting = String(promptText || "");
      find("#cs-lighting-custom").value = state.customLighting;
    }
  }

  find("#cs-open-holiday-packs").onclick = () => {
    const currentOutfitLabel =
      state.outfitMode === "custom"
        ? "custom outfit"
        : activeProfile.wardrobes?.[state.outfitMode]
          ? state.outfitMode
          : "current outfit";
    openHolidayPackPicker({
      esc,
      hasStyleWorldBias,
      currentOutfitLabel,
      onApplyPack: ({ pack, options }) => {
        const { patch, appliedSlots } = applyHolidayPackToState(
          pack,
          state,
          options,
        );
        if (patch.outfit !== undefined) {
          state.outfitMode = "custom";
          state.customOutfits = patch.outfit;
          find("#cs-outfit-custom").value = state.customOutfits;
        }
        if (patch.setting !== undefined) {
          state.setting = patch.setting;
          find("#cs-setting").value = state.setting;
          applySettingBiasProtection(state.setting);
        }
        if (patch.props !== undefined) {
          state.props = patch.props;
          find("#cs-props").value = state.props;
        }
        if (patch.lighting !== undefined) {
          applyLightingText(patch.lighting);
        }
        if (patch.pose !== undefined) {
          state.poseMode = "custom";
          state.customPoses = patch.pose;
          find("#cs-pose-text").value = state.customPoses;
        }
        if (patch.expression !== undefined) {
          state.expression = patch.expression;
          find("#cs-expression").value = state.expression;
        }
        if (hasStyleWorldBias && options.neutralizeStyleBias) {
          state.neutralizeStyleBias = true;
          const cb = find("#cs-neutralize-style");
          if (cb) cb.checked = true;
        }
        syncComposerUI();
        toast(
          `Applied ${pack.label} (${appliedSlots.join(", ")}).`,
        );
      },
    });
  };

  find("#cs-browse-wardrobe").onclick = () => {
    const baseText =
      state.outfitMode === "custom"
        ? state.customOutfits
        : activeProfile.wardrobes?.[state.outfitMode] || "";
    openSceneLibraryPicker({
      slot: "wardrobe",
      allowAppend: true,
      currentValue: baseText,
      esc,
      onApply: (item) => {
        state.outfitMode = "custom";
        state.customOutfits = item.prompt;
        find("#cs-outfit-custom").value = state.customOutfits;
        syncComposerUI();
      },
      onAppend: (item) => {
        const seedBase =
          state.outfitMode === "custom"
            ? state.customOutfits
            : activeProfile.wardrobes?.[state.outfitMode] || "";
        state.outfitMode = "custom";
        state.customOutfits = appendUniqueLine(seedBase, item.prompt);
        find("#cs-outfit-custom").value = state.customOutfits;
        syncComposerUI();
      },
    });
  };

  find("#cs-browse-pose").onclick = () => {
    const baseText =
      state.poseMode === "custom"
        ? state.customPoses
        : state.poseMode.startsWith("preset:")
          ? activeProfile.presets?.[state.poseMode.slice(7)]?.pose || ""
          : activeProfile.neutralPose || "";
    openSceneLibraryPicker({
      slot: "pose",
      allowAppend: true,
      currentValue: baseText,
      esc,
      onApply: (item) => {
        state.poseMode = "custom";
        state.customPoses = item.prompt;
        find("#cs-pose-text").value = state.customPoses;
        syncComposerUI();
      },
      onAppend: (item) => {
        const seedBase =
          state.poseMode === "custom"
            ? state.customPoses
            : state.poseMode.startsWith("preset:")
              ? activeProfile.presets?.[state.poseMode.slice(7)]?.pose || ""
              : activeProfile.neutralPose || "";
        state.poseMode = "custom";
        state.customPoses = appendUniqueLine(seedBase, item.prompt);
        find("#cs-pose-text").value = state.customPoses;
        syncComposerUI();
      },
    });
  };

  find("#cs-browse-props").onclick = () => {
    openSceneLibraryPicker({
      slot: "props",
      allowAppend: false,
      currentValue: state.props,
      esc,
      onApply: (item) => {
        state.props = item.prompt === NEUTRAL_EQUIPMENT ? "" : item.prompt;
        find("#cs-props").value = state.props;
        syncComposerUI();
      },
    });
  };

  find("#cs-browse-expression").onclick = () => {
    openSceneLibraryPicker({
      slot: "expression",
      allowAppend: false,
      currentValue: state.expression,
      esc,
      onApply: (item) => {
        state.expression = item.prompt;
        find("#cs-expression").value = state.expression;
        syncComposerUI();
      },
    });
  };

  find("#cs-browse-setting").onclick = () => {
    openSceneLibraryPicker({
      slot: "setting",
      allowAppend: true,
      currentValue: state.setting,
      esc,
      onApply: (item) => {
        state.setting = item.prompt;
        find("#cs-setting").value = state.setting;
        applySettingBiasProtection(state.setting);
        syncComposerUI();
      },
      onAppend: (item) => {
        state.setting = appendUniqueLine(state.setting, item.prompt);
        find("#cs-setting").value = state.setting;
        applySettingBiasProtection(state.setting);
        syncComposerUI();
      },
    });
  };

  find("#cs-browse-lighting").onclick = () => {
    const activeText =
      state.lightingMode === "custom"
        ? state.customLighting
        : CREATOR_LIGHTING_PRESETS.find((p) => p.id === state.lightingMode)
            ?.text || "";
    openSceneLibraryPicker({
      slot: "lighting",
      allowAppend: false,
      currentValue: activeText,
      esc,
      onApply: (item) => {
        applyLightingText(item.prompt);
        syncComposerUI();
      },
    });
  };

  // Inline live results & prompt-scoped cancel panel
  async function renderResultsPanel() {
    clearTimeout(pollTimer);
    if (!host.isConnected) return;
    const liveBox = find("#cs-live-result");
    const recentBox = find("#cs-recent-runs");
    if (!liveBox || !recentBox) return;

    const runsList = charRuns();
    recentBox.innerHTML = runsList.length
      ? `<h3>Recent scenes</h3><div class="creator-recent-list">${runsList
          .slice(0, 5)
          .map(
            (r) => `<button type="button" class="creator-recent-item ${r.id === activeCharacterRunId ? "active" : ""}" data-view-run="${esc(r.id)}"><span>${esc(new Date(r.created).toLocaleString())}</span><span class="pill ${r.active ? "purple" : ""}">${r.active ? "Running" : r.id.slice(0, 6)}</span></button>`,
          )
          .join("")}</div>`
      : "";
    recentBox.querySelectorAll("[data-view-run]").forEach((b) => {
      b.onclick = () => {
        activeCharacterRunId = b.dataset.viewRun;
        renderResultsPanel();
      };
    });

    if (!activeCharacterRunId) {
      liveBox.innerHTML = `<div class="gallery-empty" style="min-height:220px"><div class="empty"><h3>Ready to create</h3><p>Describe your scene on the left and click <strong>Generate</strong>. Your images will appear right here.</p></div></div>`;
      return;
    }

    try {
      const [run, mon] = await Promise.all([
        request("/" + activeCharacterRunId),
        station("monitor")
          .then((r) => r.json())
          .catch(() => null),
      ]);
      if (!host.isConnected) return;

      const verifiedCount = run.cells.filter((c) => c.verified).length;
      const totalCount = run.cells.length;
      const activeAttempt = run.cells
        .flatMap((c) => c.attempts)
        .find((a) => ["Submitting", "Queued", "Running"].includes(a.status));
      const liveJob = activeAttempt
        ? mon?.active?.find((j) => j.id === activeAttempt.job)
        : null;

      let progressHtml = "";
      if (run.active) {
        const pct =
          liveJob?.max > 0
            ? Math.round((liveJob.value / liveJob.max) * 100)
            : Math.round((verifiedCount / Math.max(1, totalCount)) * 100);
        const stepCopy =
          liveJob?.max > 0
            ? `Step ${liveJob.value} / ${liveJob.max}`
            : `Image ${Math.min(verifiedCount + 1, totalCount)} of ${totalCount}`;
        const etaMs = liveJob?.workflowEta ?? liveJob?.eta;
        const etaCopy =
          etaMs > 0
            ? ` · ~${Math.max(1, Math.round(etaMs / 1000))}s left`
            : "";
        progressHtml = `<div class="creator-progress-card">
          <div class="flex between">
            <strong>Generating… ${esc(stepCopy)}${esc(etaCopy)}</strong>
            ${
              activeAttempt
                ? `<button type="button" class="small danger" id="cs-cancel-active" data-job-id="${esc(activeAttempt.job)}">Cancel</button>`
                : ""
            }
          </div>
          <progress value="${pct}" max="100"></progress>
          ${
            liveJob?.preview
              ? `<img class="creator-live-preview" src="/api/jobs/${esc(activeAttempt.job)}/preview?t=${Date.now()}" alt="Live preview">`
              : ""
          }
        </div>`;
      } else if (run.error) {
        progressHtml = `<div class="hint amber">${esc(run.error)}</div>`;
      }

      const imgsHtml = run.cells
        .map((c, idx) => {
          const a = c.attempts.at(-1);
          const v = describeRunVariation(c.plan);
          if (!c.verified || !a) {
            return `<div class="creator-img-placeholder"><span class="muted-small">${esc(a?.status || "Queued")} · ${esc(v.title)}</span></div>`;
          }
          const imgUrl = `/api/characters/${a.job}/image`;
          return `<article class="creator-img-card" data-cs-card="${esc(a.job)}">
            <button type="button" class="creator-img-thumb" data-preview-cell="${idx}" aria-label="Preview ${esc(v.title)}"><img loading="lazy" src="${imgUrl}" alt="${esc(v.title)}"></button>
            <div class="creator-img-meta">
              <small>${esc(v.title)}</small>
              <div class="button-row" style="margin-top:8px">
                <button type="button" class="small" data-tweak-cell="${idx}">Tweak scene</button>
                <a class="button-link secondary small" href="${imgUrl}" target="_blank" rel="noopener">Full size</a>
                <button type="button" class="small danger" data-cs-delete="${esc(a.job)}">Delete</button>
              </div>
            </div>
          </article>`;
        })
        .join("");

      liveBox.innerHTML = `${progressHtml}
        <p class="muted-small" style="margin-top:0">${verifiedCount} / ${totalCount} ready · ${run.active ? "Active" : verifiedCount === totalCount ? "Complete" : "Stopped"}</p>
        <div class="creator-img-grid">${imgsHtml}</div>`;

      const cancelBtn = liveBox.querySelector("#cs-cancel-active");
      if (cancelBtn) {
        cancelBtn.onclick = async () => {
          if (!confirm("Cancel this active generation?")) return;
          cancelBtn.disabled = true;
          try {
            await station(
              "jobs/" + encodeURIComponent(cancelBtn.dataset.jobId) + "/cancel",
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{}",
              },
            );
            toast("Cancellation requested.");
          } catch (err) {
            toast(err.message);
          } finally {
            setTimeout(renderResultsPanel, 800);
          }
        };
      }

      liveBox.querySelectorAll("[data-cs-delete]").forEach((btn) => {
        btn.onclick = async () => {
          const jobId = btn.dataset.csDelete;
          if (
            !confirm(
              "Permanently delete this image from the GPU host output folder and gallery?",
            )
          )
            return;
          btn.disabled = true;
          try {
            await station("characters/" + encodeURIComponent(jobId) + "/image", {
              method: "DELETE",
            });
            const card = btn.closest("[data-cs-card]");
            if (card) {
              card.innerHTML = `<div class="creator-img-meta"><small class="muted-small">Removed from gallery.</small></div>`;
            }
            toast("Image removed from gallery.");
          } catch (err) {
            toast(err.message || "Could not delete image.");
            if (btn.isConnected) btn.disabled = false;
          }
        };
      });

      liveBox.querySelectorAll("[data-preview-cell]").forEach((btn) => {
        btn.onclick = () => {
          const idx = Number(btn.dataset.previewCell);
          const cell = run.cells[idx];
          const a = cell?.attempts?.at(-1);
          if (!cell || !a || !modal) return;
          const v = describeRunVariation(cell.plan);
          const imgUrl = `/api/characters/${a.job}/image`;
          modal(`<div class="creator-modal-preview">
            <img src="${imgUrl}" alt="${esc(v.title)}" style="width:100%;max-height:66vh;object-fit:contain;margin-top:10px;border-radius:8px;background:#14161e">
            <div class="button-row">
              <button type="button" class="primary" id="cs-modal-tweak">Tweak scene</button>
              <a class="button-link secondary" href="${imgUrl}" download>Download</a>
              <a class="button-link secondary small" href="${imgUrl}" target="_blank" rel="noopener">Open full</a>
            </div>
          </div>`, { title: v.title });
          document.querySelector("#cs-modal-tweak")?.addEventListener("click", async () => {
            document.querySelector("#modal")?.close();
            clearTimeout(pollTimer);
            openCreatorSceneFromRun({ runId: run.id, cellIndex: idx });
            await mountCreatorCharacterStudio(host, {
              station,
              esc,
              toast,
              modal,
              openGallery,
              openWizard,
            });
            window.scrollTo({ top: 0, behavior: "smooth" });
          });
        };
      });

      liveBox.querySelectorAll("[data-tweak-cell]").forEach((btn) => {
        btn.onclick = async () => {
          clearTimeout(pollTimer);
          openCreatorSceneFromRun({
            runId: run.id,
            cellIndex: Number(btn.dataset.tweakCell),
          });
          await mountCreatorCharacterStudio(host, {
            station,
            esc,
            toast,
            modal,
            openGallery,
            openWizard,
          });
          window.scrollTo({ top: 0, behavior: "smooth" });
        };
      });

      if (run.active) {
        pollTimer = setTimeout(renderResultsPanel, 2000);
      }
    } catch {
      liveBox.innerHTML = `<p class="muted-small">Could not load run status right now.</p>`;
    }
  }

  // 1-click Generate (strict single-submit UUID, zero auto-replay)
  find("#cs-generate").onclick = async () => {
    if (submitting) return;
    const errEl = find("#cs-submit-error");
    errEl.hidden = true;
    let cfg;
    try {
      cfg = buildConfigForSubmit(true);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
      return;
    }
    submitting = true;
    syncComposerUI();
    try {
      const id = crypto.randomUUID();
      const runId = await post("start", { id, config: cfg });
      const latest = await request();
      library.runs = latest.runs;
      activeCharacterRunId = runId;
      toast("Generation started!");
      await renderResultsPanel();
    } catch (err) {
      errEl.textContent =
        err.status >= 400 && err.status < 500
          ? err.message
          : `${err.message} — Check Queue before trying again so nothing is duplicated.`;
      errEl.hidden = false;
    } finally {
      submitting = false;
      if (host.isConnected) syncComposerUI();
    }
  };

  host.onkeydown = (e) => {
    if (
      (e.ctrlKey || e.metaKey) &&
      e.key === "Enter" &&
      !document.querySelector("#modal")?.open &&
      !document.querySelector("#scene-library-dialog")?.open
    ) {
      const genBtn = find("#cs-generate");
      if (genBtn && !genBtn.disabled) {
        e.preventDefault();
        genBtn.click();
      }
    }
  };

  syncComposerUI();
  await renderResultsPanel();
}

export async function mountCreatorFreeform(
  host,
  { station, esc, toast, modal, workspace, openGallery },
) {
  const find = (s) => host.querySelector(s);
  let inventory;
  try {
    inventory = await (await station("recipe")).json();
  } catch (err) {
    host.innerHTML =
      err?.status === 404
        ? `<section class="card card-body"><p class="hint amber">No workflow template is configured yet. Copy <code>examples/baseline-api.example.json</code> to <code>baseline-api.json</code> (or export your own from ComfyUI) to generate freeform images.</p></section>`
        : `<section class="card card-body"><p class="hint amber">Connect to Station and ComfyUI to generate a freeform image.</p></section>`;
    return;
  }
  if (!host.isConnected) return;

  const availableFamilies = ["separate", "checkpoint"].filter(
    (f) => inventory.templates?.[f]?.graph,
  );
  if (!availableFamilies.length) {
    host.innerHTML = `<section class="card card-body"><p class="hint amber">No Studio workflow template is configured on the GPU host. Switch to Power Mode to set one up.</p></section>`;
    return;
  }

  let family =
    freeformDraft.family && availableFamilies.includes(freeformDraft.family)
      ? freeformDraft.family
      : availableFamilies[0];
  let aspectId = FREEFORM_ASPECT_PRESETS.some(
    (a) => a.id === freeformDraft.aspectId,
  )
    ? freeformDraft.aspectId
    : "portrait";
  let submitting = false;
  let pollTimer = null;
  let missingJobRetries = 0;

  function activeRecipeDefaults() {
    const recipe = inventory.templates[family];
    const verified = defaultsFor(recipe.graph);
    const primaryCat = family === "separate" ? "diffusion_models" : "checkpoints";
    const modelRec = inventory.models.find(
      (m) => m.category === primaryCat && m.name === verified.ckpt_name && m.available,
    );
    return {
      recipe,
      values: {
        ...verified,
        ...(modelRec ? modelDefaults(modelRec.id) : {}),
        lora_name: "",
        strength_model: 1,
        strength_clip: 1,
      },
    };
  }

  host.innerHTML = `<div class="creator-layout">
    <div class="creator-main-col">
    <section class="card card-body creator-composer">
      <div class="field">
        <div class="field-heading">
          <label for="ff-positive">What do you want to create?</label>
          <span class="button-row no-margin" style="gap:10px">
            <button type="button" id="ff-recent-prompts" class="link-btn">Recent prompts</button>
            <button type="button" id="ff-clear" class="link-btn">Clear</button>
          </span>
        </div>
        <textarea id="ff-positive" rows="5" placeholder="Describe the subject, style, lighting, and background in plain English…">${esc(freeformDraft.positive)}</textarea>
      </div>

      <div class="creator-section">
        <div class="field-heading"><span class="field-label">Aspect Ratio</span></div>
        <div class="choice-pills compact-pills" id="ff-aspect-pills">
          ${FREEFORM_ASPECT_PRESETS.map(
            (a) => `<button type="button" class="choice-pill small ${a.id === aspectId ? "active" : ""}" data-aspect="${a.id}">${esc(a.label)}</button>`,
          ).join("")}
        </div>
      </div>

      <details id="ff-options" class="section-space" ${freeformDraft.expandOptions ? "open" : ""}>
        <summary>Optional settings (what to avoid, seed, model family)</summary>
        <div class="fields" style="padding-bottom:14px">
          <div class="field full">
            <label for="ff-negative">What to avoid (optional)</label>
            <textarea id="ff-negative" rows="2" placeholder="e.g. blurry, bad hands, watermark, text">${esc(freeformDraft.negative)}</textarea>
          </div>
          <div class="field">
            <label for="ff-seed">Specific seed (optional)</label>
            <input id="ff-seed" inputmode="numeric" placeholder="Blank = fresh random seed" value="${esc(freeformDraft.seed)}">
          </div>
          ${
            availableFamilies.length > 1
              ? `<div class="field">
                  <label for="ff-family">Workflow</label>
                  <select id="ff-family">${availableFamilies
                    .map(
                      (f) => `<option value="${f}" ${f === family ? "selected" : ""}>${f === "separate" ? "Anima (Separate loaders)" : "SDXL (Checkpoint)"}</option>`,
                    )
                    .join("")}</select>
                </div>`
              : ""
          }
        </div>
      </details>

      <div id="ff-error" class="hint amber section-space" role="alert" hidden></div>
    </section>

    <div class="creator-sticky-bar">
      <div class="studio-context">
        <span id="ff-model-note" class="muted-small"></span>
      </div>
      <button type="button" id="ff-generate" class="primary creator-gen-btn" title="Generate with Ctrl+Enter" aria-keyshortcuts="Control+Enter Meta+Enter">Generate Image</button>
    </div>
    </div>

    <aside class="card card-body creator-output-panel">
      <div class="creator-output-head">
        <h2>Result</h2>
        <button type="button" id="ff-open-gallery" class="small quiet">Open Gallery →</button>
      </div>
      <div id="ff-result-box"></div>
      <div id="ff-recent-jobs" class="section-space"></div>
    </aside>
  </div>`;

  function applyDraftToUI(draft) {
    openCreatorFreeformDraft(draft);
    aspectId = FREEFORM_ASPECT_PRESETS.some(
      (a) => a.id === freeformDraft.aspectId,
    )
      ? freeformDraft.aspectId
      : aspectId;
    if (freeformDraft.family && availableFamilies.includes(freeformDraft.family)) {
      family = freeformDraft.family;
      const sel = find("#ff-family");
      if (sel) sel.value = family;
    }
    find("#ff-positive").value = freeformDraft.positive;
    find("#ff-negative").value = freeformDraft.negative;
    find("#ff-seed").value = freeformDraft.seed;
    const opts = find("#ff-options");
    if (opts && freeformDraft.expandOptions) opts.open = true;
    syncFreeformNote();
  }

  function syncDraftFromUI() {
    freeformDraft = {
      positive: find("#ff-positive")?.value ?? "",
      negative: find("#ff-negative")?.value ?? DEFAULT_FREEFORM_NEGATIVE,
      aspectId,
      family,
      seed: find("#ff-seed")?.value ?? "",
      expandOptions: Boolean(find("#ff-options")?.open),
    };
  }

  function syncFreeformNote() {
    const { values } = activeRecipeDefaults();
    find("#ff-model-note").textContent = `Using ${values.ckpt_name} · ${FREEFORM_ASPECT_PRESETS.find((a) => a.id === aspectId)?.label}`;
    host.querySelectorAll("[data-aspect]").forEach((b) => {
      b.classList.toggle("active", b.dataset.aspect === aspectId);
    });
    syncDraftFromUI();
  }

  find("#ff-positive").oninput = syncDraftFromUI;
  find("#ff-negative").oninput = syncDraftFromUI;
  find("#ff-seed").oninput = syncDraftFromUI;
  find("#ff-options").ontoggle = syncDraftFromUI;

  find("#ff-clear").onclick = () => {
    find("#ff-positive").value = "";
    find("#ff-negative").value = DEFAULT_FREEFORM_NEGATIVE;
    find("#ff-seed").value = "";
    syncDraftFromUI();
    find("#ff-positive").focus();
  };

  find("#ff-recent-prompts").onclick = async () => {
    if (!modal) return;
    let recent = [];
    try {
      const jobsList = await station("jobs").then((r) => r.json());
      const seen = new Set();
      for (const j of jobsList) {
        if (j.characterRun) continue;
        const draft = extractFreeformDraft({ graph: j.graph });
        if (!draft) continue;
        const key = draft.positive.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        recent.push({ name: j.name, draft, created: j.created });
        if (recent.length >= 20) break;
      }
    } catch {
      recent = [];
    }
    const savedPrompts = workspace?.snapshot().prompts || [];
    modal(`<div class="section-space">
      <h3>Recent &amp; saved prompts</h3>
      ${
        workspace
          ? `<div class="button-row"><button type="button" class="small" id="ff-save-current-prompt">Save current prompt</button></div>`
          : ""
      }
      ${
        savedPrompts.length
          ? `<h4>Saved prompt pairs</h4><div class="list">${savedPrompts
              .map(
                (p, i) => `<div class="list-row"><div class="list-row-main"><h3>${esc(p.name)}</h3><p>${esc(summarizeSnippet(p.positive || "", 120))}</p></div><button type="button" class="small primary" data-use-saved="${i}">Use</button></div>`,
              )
              .join("")}</div>`
          : ""
      }
      <h4 class="section-space">Recent freeform generations</h4>
      ${
        recent.length
          ? `<div class="list">${recent
              .map(
                (r, i) => `<div class="list-row"><div class="list-row-main"><h3>${esc(r.name)}</h3><p>${esc(summarizeSnippet(r.draft.positive, 120))}</p></div><button type="button" class="small primary" data-use-recent="${i}">Use</button></div>`,
              )
              .join("")}</div>`
          : `<p class="muted-small">No recent freeform prompts yet.</p>`
      }
    </div>`);
    const dlg = document.querySelector("#modal");
    const saveBtn = dlg.querySelector("#ff-save-current-prompt");
    if (saveBtn) {
      saveBtn.onclick = async () => {
        const pos = find("#ff-positive").value.trim();
        if (!pos) {
          toast("Enter a prompt first.");
          return;
        }
        const name = prompt("Name this saved prompt:", pos.slice(0, 40));
        if (!name || !name.trim()) return;
        try {
          await workspace.createPrompt({
            name: name.trim(),
            positive: pos,
            negative: find("#ff-negative").value.trim(),
          });
          toast("Prompt saved to workspace.");
          dlg.close();
        } catch (err) {
          toast(err.message || "Could not save prompt.");
        }
      };
    }
    dlg.querySelectorAll("[data-use-saved]").forEach((b) => {
      b.onclick = () => {
        const p = savedPrompts[Number(b.dataset.useSaved)];
        if (!p) return;
        applyDraftToUI({ positive: p.positive, negative: p.negative });
        dlg.close();
        toast("Loaded saved prompt.");
      };
    });
    dlg.querySelectorAll("[data-use-recent]").forEach((b) => {
      b.onclick = () => {
        const r = recent[Number(b.dataset.useRecent)];
        if (!r) return;
        applyDraftToUI(r.draft);
        dlg.close();
        toast("Loaded recent prompt.");
      };
    });
  };

  host.querySelectorAll("[data-aspect]").forEach((b) => {
    b.onclick = () => {
      aspectId = b.dataset.aspect;
      syncFreeformNote();
    };
  });
  const famSel = find("#ff-family");
  if (famSel) {
    famSel.onchange = (e) => {
      family = e.target.value;
      syncFreeformNote();
    };
  }
  find("#ff-open-gallery").onclick = () => openGallery?.({});

  async function renderFreeformRecent(jobsList = null) {
    const recentBox = find("#ff-recent-jobs");
    if (!recentBox || !host.isConnected) return;
    let list = jobsList;
    if (!Array.isArray(list)) {
      try {
        list = await station("jobs").then((r) => r.json());
      } catch {
        return;
      }
    }
    if (!host.isConnected) return;
    const recent = list
      .filter(
        (j) =>
          !j.characterRun &&
          (["Submitting", "Queued", "Running"].includes(j.status) ||
            j.outputs?.length),
      )
      .slice(0, 5);
    if (!recent.length) {
      recentBox.innerHTML = "";
      return;
    }
    recentBox.innerHTML = `<h3>Recent freeform</h3><div class="creator-recent-list">${recent
      .map(
        (j) => `<button type="button" class="creator-recent-item ${j.id === activeFreeformJobId ? "active" : ""}" data-ff-job="${esc(j.id)}"><span>${esc(summarizeSnippet(j.name, 26))}</span><span class="pill ${["Submitting", "Queued", "Running"].includes(j.status) ? "purple" : ""}">${esc(j.status === "Completed" ? new Date(j.created).toLocaleDateString() : j.status)}</span></button>`,
      )
      .join("")}</div>`;
    recentBox.querySelectorAll("[data-ff-job]").forEach((b) => {
      b.onclick = () => {
        activeFreeformJobId = b.dataset.ffJob;
        renderFreeformResult();
      };
    });
  }

  async function renderFreeformResult() {
    clearTimeout(pollTimer);
    if (!host.isConnected) return;
    const box = find("#ff-result-box");
    if (!box) return;
    if (!activeFreeformJobId) {
      box.innerHTML = `<div class="gallery-empty" style="min-height:220px"><div class="empty"><h3>Ready to generate</h3><p>Type a description on the left and click <strong>Generate Image</strong>.</p></div></div>`;
      await renderFreeformRecent();
      return;
    }
    try {
      const [jobsList, mon] = await Promise.all([
        station("jobs").then((r) => r.json()),
        station("monitor")
          .then((r) => r.json())
          .catch(() => null),
      ]);
      if (!host.isConnected) return;
      const job = jobsList.find((j) => j.id === activeFreeformJobId);
      if (!job) {
        if (++missingJobRetries >= 5) {
          activeFreeformJobId = null;
          missingJobRetries = 0;
          box.innerHTML = `<div class="gallery-empty" style="min-height:220px"><div class="empty"><h3>Ready to generate</h3><p>Previous job record was not found. Describe a new image and click <strong>Generate Image</strong>.</p></div></div>`;
          return;
        }
        box.innerHTML = `<p class="muted-small">Waiting for job record…</p>`;
        pollTimer = setTimeout(renderFreeformResult, 1000);
        return;
      }
      missingJobRetries = 0;
      const active = ["Submitting", "Queued", "Running"].includes(job.status);
      const live = mon?.active?.find((j) => j.id === job.id);
      if (active) {
        const pct =
          live?.max > 0 ? Math.round((live.value / live.max) * 100) : 0;
        const stepCopy =
          live?.max > 0 ? `Step ${live.value} / ${live.max}` : job.status;
        box.innerHTML = `<div class="creator-progress-card">
          <div class="flex between">
            <strong>${esc(stepCopy)}</strong>
            <button type="button" class="small danger" id="ff-cancel">Cancel</button>
          </div>
          <progress value="${pct}" max="100"></progress>
          ${live?.preview ? `<img class="creator-live-preview" src="/api/jobs/${esc(job.id)}/preview?t=${Date.now()}" alt="Live preview">` : ""}
        </div>`;
        box.querySelector("#ff-cancel").onclick = async () => {
          if (!confirm("Cancel this generation?")) return;
          try {
            await station("jobs/" + encodeURIComponent(job.id) + "/cancel", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            });
            toast("Cancellation requested.");
          } catch (err) {
            toast(err.message);
          }
          setTimeout(renderFreeformResult, 800);
        };
        pollTimer = setTimeout(renderFreeformResult, 1800);
        return;
      }
      if (job.outputs?.length) {
        const reuseDraft = extractFreeformDraft({ graph: job.graph });
        box.innerHTML = `<div class="creator-img-grid">${job.outputs
          .map(
            (o, idx) => `<article class="creator-img-card" data-ff-card="${esc(o.id)}">
              <button type="button" class="creator-img-thumb" data-ff-preview="${idx}" aria-label="Preview ${esc(o.filename)}"><img src="/api/outputs/${encodeURIComponent(o.id)}/download" alt="${esc(o.filename)}"></button>
              <div class="creator-img-meta"><small>${esc(o.filename)}</small><div class="button-row" style="margin-top:8px"><a class="button-link secondary small" href="/api/outputs/${encodeURIComponent(o.id)}/download" download>Download</a>${reuseDraft ? `<button type="button" class="small" data-ff-reuse>Reuse prompt</button>` : ""}<button type="button" class="small danger" data-ff-delete="${esc(o.id)}">Delete</button></div></div>
            </article>`,
          )
          .join("")}</div>`;
        box.querySelectorAll("[data-ff-reuse]").forEach((b) => {
          b.onclick = () => {
            applyDraftToUI(reuseDraft);
            toast("Prompt loaded into editor.");
            find("#ff-positive")?.focus();
          };
        });
        box.querySelectorAll("[data-ff-delete]").forEach((b) => {
          b.onclick = async () => {
            const outputId = b.dataset.ffDelete;
            if (
              !confirm(
                "Permanently delete this image from the GPU host output folder and gallery?",
              )
            )
              return;
            b.disabled = true;
            try {
              await station("outputs/" + encodeURIComponent(outputId), {
                method: "DELETE",
              });
              const card = b.closest("[data-ff-card]");
              if (card) {
                card.innerHTML = `<div class="creator-img-meta"><small class="muted-small">Removed from gallery.</small></div>`;
              }
              toast("Image removed from gallery.");
            } catch (err) {
              toast(err.message || "Could not delete image.");
              b.disabled = false;
            }
          };
        });
        box.querySelectorAll("[data-ff-preview]").forEach((b) => {
          b.onclick = () => {
            const o = job.outputs[Number(b.dataset.ffPreview)];
            if (!o || !modal) return;
            const url = `/api/outputs/${encodeURIComponent(o.id)}/download`;
            modal(`<div class="creator-modal-preview">
              <img src="${url}" alt="${esc(o.filename)}" style="width:100%;max-height:66vh;object-fit:contain;margin-top:10px;border-radius:8px;background:#14161e">
              <div class="button-row">
                <a class="button-link" href="${url}" download>Download original</a>
                <a class="button-link secondary small" href="${url}" target="_blank" rel="noopener">Open full</a>
              </div>
            </div>`, { title: o.filename });
          };
        });
      } else {
        box.innerHTML = `<div class="hint amber">${esc(job.error || "Status: " + job.status)}</div>`;
      }
      await renderFreeformRecent(jobsList);
    } catch {
      box.innerHTML = `<p class="muted-small">Could not check job status right now.</p>`;
    }
  }

  find("#ff-generate").onclick = async () => {
    if (submitting) return;
    const errEl = find("#ff-error");
    errEl.hidden = true;
    const positive = find("#ff-positive").value.trim();
    if (!positive) {
      errEl.textContent = "Describe the image you want to create first.";
      errEl.hidden = false;
      return;
    }
    const seedRaw = find("#ff-seed").value.trim();
    if (seedRaw && !/^\d{1,20}$/.test(seedRaw)) {
      errEl.textContent = "Seed must be a non-negative whole number.";
      errEl.hidden = false;
      return;
    }
    const aspect =
      FREEFORM_ASPECT_PRESETS.find((a) => a.id === aspectId) ||
      FREEFORM_ASPECT_PRESETS[0];
    const { recipe, values } = activeRecipeDefaults();
    const seed = seedRaw || rollSeed();
    let graph;
    try {
      graph = buildFreeformGraph(recipe, values, {
        positive,
        negative: find("#ff-negative").value.trim(),
        width: aspect.width,
        height: aspect.height,
        seed,
      });
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
      return;
    }

    submitting = true;
    const btn = find("#ff-generate");
    btn.disabled = true;
    btn.textContent = "Starting…";
    try {
      const id = crypto.randomUUID();
      const res = await station("jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          name: positive.slice(0, 60),
          notes: "Creator Mode · Freeform",
          dependencies: "",
          graph,
          created: new Date().toISOString(),
        }),
      });
      const saved = await res.json();
      activeFreeformJobId = saved.id;
      missingJobRetries = 0;
      toast("Generation started!");
      await renderFreeformResult();
    } catch (err) {
      errEl.textContent =
        err.status >= 400 && err.status < 500
          ? err.message
          : `${err.message} — Check Queue before retrying.`;
      errEl.hidden = false;
    } finally {
      submitting = false;
      if (btn.isConnected) {
        btn.disabled = false;
        btn.textContent = "Generate Image";
      }
    }
  };

  host.onkeydown = (e) => {
    if (
      (e.ctrlKey || e.metaKey) &&
      e.key === "Enter" &&
      !document.querySelector("#modal")?.open &&
      !document.querySelector("#scene-library-dialog")?.open
    ) {
      const genBtn = find("#ff-generate");
      if (genBtn && !genBtn.disabled) {
        e.preventDefault();
        genBtn.click();
      }
    }
  };

  syncFreeformNote();
  await renderFreeformResult();
}
