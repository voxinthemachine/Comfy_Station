import { modePicker } from "./conditioning-ui.js";
import { modes, describeConditioning } from "./reference-framing.mjs";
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
import {
  FIELD_META,
  NEUTRAL_EQUIPMENT,
  describeField,
  summarizeSnippet,
  splitLines,
  parseSeedInput,
  randomSeed,
  nextModuleKey,
  addSavedWardrobe,
  addSavedPreset,
  updateDefaultSetting,
  effectiveQuickDefaults,
  buildQuickSceneConfig,
  detectLightingConflict,
  stripStyleWorldBias,
  composeQuickPromptPreview,
  quickStateFromRun,
  estimateJobCount,
  describeRunVariation,
} from "./character-scene.mjs";
import {
  characterValidationSuite,
  defaultCharacterProbes,
} from "./validation.mjs";
import {
  benchmark,
  identityTraitsFor,
  normalizeTraits,
  referencePicker,
} from "./identity.mjs";

const characterKey = (name) => String(name ?? "").trim().toLowerCase();
let selectedCharacterKey = "";
let activeTab = "quick";
let pendingRevisionId = null;
let pendingTemplateId = null;
let pendingRunId = null;
let pendingQuickState = null;
let pendingReuseTarget = null;
let tooltipListenersBound = false;

export function selectCharacterForQuickScene(charKey) {
  if (!charKey) return;
  selectedCharacterKey = characterKey(charKey);
  activeTab = "quick";
}

export function openQuickSceneFromRun({ runId, cellIndex = null }) {
  if (!runId) return;
  activeTab = "quick";
  pendingReuseTarget = { runId, cellIndex };
}

function bindTooltipGlobals() {
  if (tooltipListenersBound || typeof document === "undefined") return;
  tooltipListenersBound = true;
  document.addEventListener("click", (e) => {
    const btn = e.target.closest?.(".help-tip-btn");
    if (btn) {
      e.preventDefault();
      e.stopPropagation();
      const wrap = btn.closest(".help-tip");
      const wasOpen = wrap.classList.contains("open");
      document
        .querySelectorAll(".help-tip.open")
        .forEach((el) => el.classList.remove("open"));
      if (!wasOpen) {
        wrap.classList.add("open");
        btn.setAttribute("aria-expanded", "true");
      } else {
        btn.setAttribute("aria-expanded", "false");
      }
      return;
    }
    if (!e.target.closest?.(".help-tip")) {
      document.querySelectorAll(".help-tip.open").forEach((el) => {
        el.classList.remove("open");
        el.querySelector(".help-tip-btn")?.setAttribute(
          "aria-expanded",
          "false",
        );
      });
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      document.querySelectorAll(".help-tip.open").forEach((el) => {
        el.classList.remove("open");
        el.querySelector(".help-tip-btn")?.setAttribute(
          "aria-expanded",
          "false",
        );
      });
    }
  });
}

export async function mountCharacters(
  host,
  {
    station,
    esc,
    toast,
    modal,
    openGallery,
    creatorOnly = false,
    onNewCharacter = null,
  },
) {
  bindTooltipGlobals();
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
  const safe = (fn) => async (e) => {
    try {
      await fn(e);
    } catch (error) {
      toast(error.message);
    }
  };
  const option = (value, label = value) =>
    `<option value="${esc(String(value))}">${esc(String(label))}</option>`;
  const tipBadge = (label, tip) =>
    tip
      ? `<span class="help-tip"><button type="button" class="help-tip-btn" aria-label="${esc("Help: " + label)}" aria-expanded="false">?</button><span class="help-tip-pop" role="tooltip">${esc(tip)}</span></span>`
      : "";
  const fieldWrap = ({
    id = "",
    label,
    tip = "",
    full = false,
    extraHead = "",
    body,
    foot = "",
  }) =>
    `<div class="field${full ? " full" : ""}">
      <div class="field-heading">
        ${id ? `<label for="${esc(id)}">${esc(label)}</label>` : `<span class="field-label">${esc(label)}</span>`}
        ${tipBadge(label, tip)}
        ${extraHead}
      </div>
      ${body}
      ${foot}
    </div>`;

  let library;
  try {
    library = await request();
  } catch {
    host.textContent = "Connect to Station to load character revisions.";
    return;
  }
  if (!host.isConnected) return;

  let reusedNotice = "";
  if (pendingReuseTarget) {
    const reqTarget = pendingReuseTarget;
    pendingReuseTarget = null;
    try {
      const targetRun = await request("/" + reqTarget.runId);
      const reused = quickStateFromRun(targetRun, reqTarget.cellIndex);
      if (reused.characterName)
        selectedCharacterKey = characterKey(reused.characterName);
      pendingRevisionId = reused.profileId;
      pendingTemplateId = reused.templateId;
      pendingRunId = reused.runId;
      pendingQuickState = reused.state;
      activeTab = "quick";
      reusedNotice =
        reused.cellIndex !== null
          ? `Loaded Quick Scene from run ${String(reused.runId).slice(0, 8)} (cell #${reused.cellIndex + 1}, seed ${reused.state.seeds}).`
          : `Loaded Quick Scene from run ${String(reused.runId).slice(0, 8)}.`;
    } catch (err) {
      toast("Could not load Quick Scene from run: " + err.message);
    }
  }

  const profileRevisions = () =>
    library.revisions.filter((r) => r.kind === "profile");
  const charactersList = () => {
    if (Array.isArray(library.characters) && library.characters.length)
      return library.characters;
    const map = new Map();
    for (const r of profileRevisions()) {
      const name = String(r.value?.name || "").trim();
      const key = characterKey(name);
      if (!key) continue;
      if (!map.has(key))
        map.set(key, {
          key,
          name,
          defaultRevision:
            library.characterDefaults?.[key] ??
            (r.id === library.defaultProfile ? r.id : r.id),
          revisionIds: [],
          runCount: 0,
          approvalCount: 0,
        });
      map.get(key).revisionIds.push(r.id);
    }
    return [...map.values()];
  };

  let chars = charactersList();
  const ownerOfGlobal = profileRevisions().find(
    (r) => r.id === library.defaultProfile,
  );
  if (
    !selectedCharacterKey ||
    !chars.some((c) => c.key === selectedCharacterKey)
  ) {
    selectedCharacterKey =
      characterKey(ownerOfGlobal?.value?.name) || chars[0]?.key || "";
  }
  const activeCharacter = () =>
    chars.find((c) => c.key === selectedCharacterKey) || chars[0];
  const activeDefaultId = () => {
    const c = activeCharacter();
    return c?.defaultRevision ?? library.defaultProfile;
  };
  const characterRevisions = () => {
    const key = activeCharacter()?.key || "";
    return profileRevisions().filter(
      (r) => characterKey(r.value?.name) === key,
    );
  };
  const characterRuns = () => {
    const key = activeCharacter()?.key || "";
    const revIds = new Set(characterRevisions().map((r) => r.id));
    return library.runs.filter((r) => {
      const rKey = characterKey(r.characterName);
      return rKey ? rKey === key : revIds.has(r.profileId);
    });
  };
  const characterOptions = () =>
    chars
      .map((c) =>
        option(
          c.key,
          `${c.name} · ${c.revisionIds.length} rev · ${c.runCount} run${c.runCount === 1 ? "" : "s"}`,
        ),
      )
      .join("");
  const versions = (kind) => {
    const list =
      kind === "profile"
        ? characterRevisions()
        : library.revisions.filter((r) => r.kind === kind);
    const defId = kind === "profile" ? activeDefaultId() : null;
    return list
      .map((r) =>
        option(
          r.id,
          r.value.name +
            " · revision " +
            r.id +
            (kind === "profile" && r.id === defId ? " · Default" : ""),
        ),
      )
      .join("");
  };
  const templateRevisions = () =>
    library.revisions.filter((r) => r.kind === "template");
  if (!profileRevisions().length || !templateRevisions().length) {
    host.innerHTML = `<section class="card card-body"><h3>${!profileRevisions().length ? "No characters yet" : "No workflow template yet"}</h3><p class="hint">${!profileRevisions().length ? "Create a starter character profile to begin generating scenes and running experiments." : "Add a compatible ComfyUI workflow template before editing characters."}</p></section>`;
    return;
  }
  const revision = (kind) => {
    const id = Number(find("#" + kind)?.value);
    const hit =
      library.revisions.find((r) => r.kind === kind && r.id === id) ??
      library.revisions.find((r) => r.kind === kind);
    return hit ? structuredClone(hit.value) : null;
  };
  const runOptions = () => {
    const rows = characterRuns();
    if (!rows.length) return "";
    return rows
      .map((r) =>
        option(
          r.id,
          new Date(r.created).toLocaleString() +
            " · r" +
            r.profileId +
            (r.mode ? " · " + (modes[r.mode]?.label || r.mode) : "") +
            (r.validation ? " · identity check" : "") +
            (r.variant ? " · trial " + r.variant : "") +
            " · " +
            r.preset +
            (r.neutral ? " neutral" : " saved pose") +
            " · " +
            r.id.slice(0, 8) +
            (r.active ? " · active" : ""),
        ),
      )
      .join("");
  };

  const effectiveTab = creatorOnly ? "quick" : activeTab;
  if (creatorOnly) activeTab = "quick";
  host.innerHTML = `<section class="card card-body">
  <div class="char-header-bar">
    ${fieldWrap({
      id: "character-select",
      label: FIELD_META.character.label,
      tip: FIELD_META.character.tip,
      body: `<select id="character-select">${characterOptions()}</select>`,
    })}
    <div class="button-row" style="margin:0">
      <button type="button" id="new-character">+ New character</button>
      <button type="button" id="open-character-gallery" class="small quiet">Open in Gallery →</button>
    </div>
  </div>
  <div class="char-status-strip" ${creatorOnly ? "hidden" : ""}>
    <span id="char-active-summary" class="muted-small"></span>
    <button type="button" id="jump-advanced-meta" class="link-btn">Change revision / workflow</button>
  </div>
  <div class="tab-row char-mode-tabs" role="tablist" aria-label="Character builder mode" ${creatorOnly ? "hidden" : ""}>
    <button type="button" role="tab" id="tab-btn-quick" data-char-tab="quick" aria-controls="tab-quick" aria-selected="${effectiveTab === "quick" ? "true" : "false"}" class="${effectiveTab === "quick" ? "active" : ""}">Quick Scene</button>
    <button type="button" role="tab" id="tab-btn-advanced" data-char-tab="advanced" aria-controls="tab-advanced" aria-selected="${effectiveTab === "advanced" ? "true" : "false"}" class="${effectiveTab === "advanced" ? "active" : ""}">Advanced &amp; Matrix</button>
  </div>

  <div id="tab-quick" role="tabpanel" aria-labelledby="tab-btn-quick" ${effectiveTab === "quick" ? "" : "hidden"}>
    <div id="quick-scene-root"></div>
  </div>

  <div id="tab-advanced" role="tabpanel" aria-labelledby="tab-btn-advanced" ${effectiveTab === "advanced" ? "" : "hidden"}>
    <div class="fields">
      ${fieldWrap({
        id: "profile",
        label: FIELD_META.revision.label,
        tip: FIELD_META.revision.tip,
        body: `<select id="profile">${versions("profile")}</select>`,
      })}
      ${fieldWrap({
        id: "template",
        label: FIELD_META.template.label,
        tip: FIELD_META.template.tip,
        body: `<select id="template">${versions("template")}</select>`,
      })}
    </div>
    <div class="button-row" style="margin-top:12px">
      <button type="button" id="promote">Make saved revision default</button>
      <span class="muted-small" id="profile-info"></span>
    </div>
    <details class="section-space"><summary>Import trusted workflow template</summary><p>JSON containing name, graph, bindings and optional extensions. Review custom nodes before use.</p><input type="file" accept=".json" id="import-template"></details>
    <div id="visual-reference"></div>
    <div id="conditioning"></div>
    <div id="modules"></div>
    <div class="button-row">
      <span id="adv-job-summary" class="pill" aria-live="polite"></span>
      <button type="button" id="save">Save revision</button>
      <button type="button" id="preview-advanced" class="primary">Preview matrix</button>
    </div>
    <details id="validation-options" class="section-space"><summary>Validate combined identity</summary>
      <p>Uses the saved profile and selected workflow with the fixed seeds above. Compares one neutral control against isolated single-axis changes (optional second outfit, pose, expression, and setting). Other builder edits are ignored.</p>
      <div id="validation-controls"></div>
      <div class="button-row"><button type="button" id="validate-identity">Preview identity check</button></div>
    </details>
  </div>

  <div id="craft-advisories" class="section-space" aria-live="polite"></div>
  <div id="preview-panel"></div>
</section>
<section class="card card-body section-space">
  <h2>Experiment history</h2>
  <div class="button-row"><select id="runs">${runOptions()}</select><button type="button" id="refresh">Refresh</button></div>
  <div id="results"></div>
</section>`;

  find("#character-select").value = selectedCharacterKey;
  const charRevList = characterRevisions();
  const initialRev =
    pendingRevisionId && charRevList.some((r) => r.id === pendingRevisionId)
      ? pendingRevisionId
      : activeDefaultId() || charRevList[0]?.id || "";
  pendingRevisionId = null;
  find("#profile").value = String(initialRev);
  const tmplList = library.revisions.filter((r) => r.kind === "template");
  if (pendingTemplateId && tmplList.some((r) => r.id === pendingTemplateId)) {
    find("#template").value = String(pendingTemplateId);
  }
  pendingTemplateId = null;
  if (
    pendingRunId &&
    characterRuns().some((r) => r.id === pendingRunId)
  ) {
    find("#runs").value = pendingRunId;
  }
  pendingRunId = null;
  if (reusedNotice) toast(reusedNotice);

  let m, t, axes, picker;
  let previewRevision = 0;
  let quickExpressionEdited = false;

  function setTab(nextTab) {
    if (nextTab !== "quick" && nextTab !== "advanced") return;
    activeTab = nextTab;
    for (const tabName of ["quick", "advanced"]) {
      const btn = find("#tab-btn-" + tabName);
      const panel = find("#tab-" + tabName);
      const on = tabName === activeTab;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
      panel.hidden = !on;
    }
    const jumpBtn = find("#jump-advanced-meta");
    if (jumpBtn) jumpBtn.hidden = activeTab === "advanced";
    invalidate();
  }

  find("#tab-btn-quick").onclick = () => setTab("quick");
  find("#tab-btn-advanced").onclick = () => setTab("advanced");
  find("#jump-advanced-meta").onclick = () => setTab("advanced");
  find("#jump-advanced-meta").hidden = activeTab === "advanced";

  function renderCraftList(
    advisories,
    { title = "Craft & engineering checks", open = false, emptyText = "" } = {},
  ) {
    const list = Array.isArray(advisories) ? advisories : [];
    const { warnCount, tipCount } = summarizeCraftWarnings(list);
    if (!list.length) {
      if (!emptyText) return "";
      return `<div class="craft-clear"><span class="pill green">All clear</span><span class="muted-small">${esc(emptyText)}</span></div>`;
    }
    const parts = [];
    if (warnCount)
      parts.push(`${warnCount} warning${warnCount === 1 ? "" : "s"}`);
    if (tipCount) parts.push(`${tipCount} tip${tipCount === 1 ? "" : "s"}`);
    const pillClass = warnCount ? "pill amber" : "pill";
    return `<details class="craft-advisories" ${open ? "open" : ""}>
      <summary><span class="craft-summary-title">${esc(title)}</span> <span class="${pillClass}">${esc(parts.join(" · "))}</span> <span class="muted-small">Advisory only · does not block generation</span></summary>
      <ul class="craft-list">${list
        .map(
          (item) =>
            `<li class="craft-item craft-${esc(item.severity)}" data-craft-id="${esc(item.id)}"><span class="pill ${item.severity === "warn" ? "amber" : ""}">${item.severity === "warn" ? "Warning" : "Tip"}</span><div><strong>${esc(item.title)}</strong><p>${esc(item.detail)}</p></div></li>`,
        )
        .join("")}</ul>
    </details>`;
  }

  function updateStatusStrip() {
    const el = find("#char-active-summary");
    if (!el || !m || !t) return;
    const revId = Number(find("#profile").value);
    const isDef = revId === activeDefaultId();
    let condLabel = "Text only";
    try {
      const c = picker?.read?.();
      if (c?.mode) condLabel = modes[c.mode]?.label || c.mode;
    } catch {
      condLabel = "Conditioning (needs input PNG)";
    }
    el.textContent = `Revision r${revId}${isDef ? " (Default)" : ""} · Workflow: ${t.name} · ${condLabel}`;
  }

  function readQuickState() {
    const fields = {};
    const omittedFields = [];
    const settingEl = find("#q-setting");
    if (settingEl) fields.SETTING = settingEl.value;
    for (const el of host.querySelectorAll("[data-q-field]")) {
      const key = el.dataset.qField;
      fields[key] = el.value;
      const omitBox = find(`[data-q-omit="${CSS.escape(key)}"]`);
      if (omitBox?.checked) omittedFields.push(key);
    }
    const styleEl = find("#q-style");
    return {
      outfitMode: find("#q-outfit-mode")?.value || "",
      customOutfits: find("#q-outfit-custom")?.value || "",
      poseMode: find("#q-pose-mode")?.value || "neutral",
      customPoses: find("#q-pose-custom")?.value || "",
      expression: find("#q-expression")?.value || "",
      fields,
      omittedFields,
      ...(styleEl ? { style: styleEl.value } : {}),
      seeds: find("#q-seeds")?.value || "",
    };
  }

  function quickConfig() {
    return buildQuickSceneConfig({
      profile: m,
      template: t,
      state: readQuickState(),
    });
  }

  function advancedConfig() {
    const profile = structuredClone(m);
    axes = {
      preset: [find("#preset").value],
      neutral: [find("#neutral").value === "yes"],
      wardrobe: Array.from(
        host.querySelectorAll("[name=outfit]:checked"),
        (x) => x.value,
      ),
    };
    for (const el of host.querySelectorAll("[data-key]")) {
      const key = el.dataset.key;
      if (el.closest("#axes")) {
        const lines = splitLines(el.value);
        if (lines.length) axes[key] = lines;
      } else {
        const parts = key.split("."),
          last = parts.pop();
        parts.reduce((o, k) => o[k], profile)[last] = el.value;
      }
    }
    const traitsInput = find("#profile-traits");
    if (traitsInput) {
      const lines = traitsInput.value
        .split("\n")
        .map((x) => x.trim())
        .filter(Boolean);
      const cleaned = normalizeTraits(lines);
      if (cleaned?.length) profile.traits = cleaned;
      else delete profile.traits;
    }
    const parsed = parseSeedInput(find("#seeds").value);
    const seeds = parsed.error ? [NaN] : parsed.seeds;
    return { profile, template: t, axes, seeds };
  }

  function updateQuickReadouts() {
    const summaryEl = find("#q-job-summary");
    const previewBtn = find("#preview");
    if (!summaryEl || !previewBtn || !m) return;

    const defs = effectiveQuickDefaults(m, find("#q-pose-mode")?.value);
    const state = readQuickState();

    // Sync omit-disabled styling on textareas
    for (const el of host.querySelectorAll("[data-q-field]")) {
      const k = el.dataset.qField;
      const isOmitted = Boolean(find(`[data-q-omit="${CSS.escape(k)}"]`)?.checked);
      el.classList.toggle("is-omitted", isOmitted);
      el.disabled = isOmitted;
    }

    // Smart lighting conflict alert when Setting changed but Lighting still mentions forest/daylight
    const conflictEl = find("#q-lighting-conflict");
    if (conflictEl) {
      const conflict = detectLightingConflict(m, state);
      if (conflict) {
        conflictEl.hidden = false;
        conflictEl.querySelector("[data-conflict-msg]").textContent =
          `Your character's default lighting mentions “${conflict.matched}”, which can fight your new setting.`;
      } else {
        conflictEl.hidden = true;
      }
    }

    // Optional (Props & Art Style) customized counter
    const optBadge = find("#q-optional-badge");
    if (optBadge) {
      let customCount = 0;
      const optArea = find("#q-optional");
      if (optArea) {
        for (const el of optArea.querySelectorAll("[data-q-field]")) {
          const k = el.dataset.qField;
          const isOmitted = Boolean(find(`[data-q-omit="${CSS.escape(k)}"]`)?.checked);
          const defVal = String(
            k === "EQUIPMENT" && defs.neutral
              ? NEUTRAL_EQUIPMENT
              : (m.fields?.[k] ?? ""),
          ).trim();
          if (isOmitted || el.value.trim() !== defVal) customCount++;
        }
        const styleEl = find("#q-style");
        if (styleEl && styleEl.value.trim() !== String(m.style ?? "").trim()) {
          customCount++;
        }
      }
      optBadge.textContent = customCount
        ? `${customCount} customized`
        : "Using defaults";
      optBadge.className = customCount ? "pill purple" : "pill";
    }

    // Reset/save button states for expression, setting, and style
    const exprEl = find("#q-expression");
    const exprReset = find("#q-reset-expression");
    if (exprEl && exprReset) {
      exprReset.hidden = exprEl.value.trim() === String(defs.expression).trim();
    }
    const settingEl = find("#q-setting");
    const settingReset = find("#q-reset-setting");
    const settingSave = find("#q-save-setting");
    if (settingEl) {
      const defaultSetting = String(m.fields?.SETTING || "").trim();
      const lines = splitLines(settingEl.value);
      const changed =
        settingEl.value.trim() !== defaultSetting && lines.length > 0;
      if (settingReset) settingReset.hidden = !changed;
      if (settingSave) settingSave.hidden = !(changed && lines.length === 1);
    }
    const styleEl = find("#q-style");
    const styleReset = find("#q-reset-style");
    if (styleEl && styleReset) {
      styleReset.hidden = styleEl.value.trim() === String(m.style ?? "").trim();
    }

    // Live job estimate + live resolved prompt preview
    const livePromptEl = find("#q-live-prompt-body");
    try {
      const cfg = quickConfig();
      const est = estimateJobCount(cfg.axes, cfg.seeds);
      summaryEl.textContent = est.summary;
      summaryEl.className = est.overLimit ? "pill amber" : "pill purple";
      previewBtn.disabled = est.overLimit || est.total < 1;
      previewBtn.textContent =
        est.total === 1
          ? "Preview & Queue (1 job)"
          : `Preview & Queue (${est.total} jobs)`;
      if (livePromptEl) {
        const composed = composeQuickPromptPreview(cfg);
        livePromptEl.textContent = composed
          ? composed.positive + "\n\nNegative:\n" + composed.negative
          : "";
      }
    } catch (err) {
      summaryEl.textContent = err.message;
      summaryEl.className = "pill amber";
      previewBtn.disabled = true;
      previewBtn.textContent = "Preview & Queue";
      if (livePromptEl) {
        livePromptEl.textContent = "Finish required scene fields to preview the prompt.";
      }
    }
  }

  function updateAdvancedReadout() {
    const el = find("#adv-job-summary");
    if (!el || !m || !find("#preset")) return;
    const cfg = advancedConfig();
    const parsed = parseSeedInput(find("#seeds").value);
    if (parsed.error) {
      el.textContent = parsed.error;
      el.className = "pill amber";
      return;
    }
    const est = estimateJobCount(cfg.axes, parsed.seeds);
    el.textContent = est.summary;
    el.className = est.overLimit || est.total === 0 ? "pill amber" : "pill";
  }

  function updateBuilderAdvisories() {
    updateStatusStrip();
    updateQuickReadouts();
    updateAdvancedReadout();
    const box = find("#craft-advisories");
    if (!box || !m) return;
    let draftCfg;
    try {
      draftCfg = activeTab === "quick" ? quickConfig() : advancedConfig();
    } catch {
      return;
    }
    let conditioning = null;
    try {
      conditioning = picker?.read() ?? null;
    } catch {
      conditioning = null;
    }
    const profileId = Number(find("#profile")?.value);
    const hasApprovedReference = library.approvals.some(
      (a) => a.profile === profileId,
    );
    const advisories = analyzeCharacterCraft(
      { ...draftCfg, conditioning },
      { hasApprovedReference },
    );
    const wasOpen = Boolean(box.querySelector("details")?.open);
    box.innerHTML = renderCraftList(advisories, {
      title: "Craft & engineering checks",
      open: wasOpen,
      emptyText: "No craft advisories for this character draft.",
    });
  }

  const invalidate = () => {
    previewRevision++;
    find("#preview-panel").replaceChildren();
    updateBuilderAdvisories();
  };

  function editField(key, value, { rows = 3, context = "profile", labelOverride = "", tipOverride = "" } = {}) {
    const meta = describeField(key, context);
    const label = labelOverride || meta.label;
    const tip = tipOverride || meta.tip;
    const id = "ed-" + context + "-" + key.replace(/[^a-zA-Z0-9_-]/g, "_");
    return fieldWrap({
      id,
      label,
      tip,
      body: `<textarea id="${esc(id)}" rows="${rows}" data-key="${esc(key)}">${esc(value)}</textarea>`,
    });
  }

  function describeProfile() {
    const selected = Number(find("#profile").value);
    const defId = activeDefaultId();
    find("#promote").disabled = selected === defId;
    const traitList = identityTraitsFor(m);
    const custom = Array.isArray(m.traits) && m.traits.length > 0;
    find("#profile-info").textContent =
      (custom
        ? traitList.length + " custom traits · "
        : "Default rubric · ") +
      (selected === defId ? "Default for " + m.name : "Saved revision");
  }

  function renderValidationControls() {
    const presetKeys = Object.keys(m.presets || {});
    const wardrobeKeys = Object.keys(m.wardrobes || {});
    const box = find("#validation-options");
    box.hidden = !presetKeys.length || !wardrobeKeys.length;
    if (box.hidden) return;
    const defPreset = presetKeys[0];
    const defWardrobe = wardrobeKeys[0];
    const defAlt = wardrobeKeys.find((k) => k !== defWardrobe) ?? "";
    const hasSetting = Object.hasOwn(m.fields || {}, "SETTING");
    find("#validation-controls").innerHTML = `<div class="fields">
      ${fieldWrap({
        id: "val-preset",
        label: FIELD_META.validationPreset.label,
        tip: FIELD_META.validationPreset.tip,
        body: `<select id="val-preset">${presetKeys.map((k) => option(k, `${k} — ${summarizeSnippet(m.presets[k].pose, 44)}`)).join("")}</select>`,
      })}
      ${fieldWrap({
        id: "val-wardrobe",
        label: FIELD_META.validationWardrobe.label,
        tip: FIELD_META.validationWardrobe.tip,
        body: `<select id="val-wardrobe">${wardrobeKeys.map((k) => option(k, `${k} — ${summarizeSnippet(m.wardrobes[k], 44)}`)).join("")}</select>`,
      })}
      ${fieldWrap({
        id: "val-alt-wardrobe",
        label: FIELD_META.validationAltWardrobe.label,
        tip: FIELD_META.validationAltWardrobe.tip,
        body: `<select id="val-alt-wardrobe"><option value="">None (skip outfit check)</option>${wardrobeKeys.map((k) => option(k, `${k} — ${summarizeSnippet(m.wardrobes[k], 44)}`)).join("")}</select>`,
      })}
    </div>
    <details class="section-space"><summary>Customize probe text</summary>
      <div class="fields">
        ${fieldWrap({
          id: "val-pose",
          label: "Pose probe",
          tip: "Isolated pose tested against the neutral control.",
          full: true,
          body: `<textarea rows="2" id="val-pose">${esc(defaultCharacterProbes.POSE)}</textarea>`,
        })}
        ${fieldWrap({
          id: "val-expression",
          label: "Expression probe",
          tip: "Isolated facial expression tested against the control preset expression.",
          full: true,
          body: `<textarea rows="2" id="val-expression">${esc(defaultCharacterProbes.expression)}</textarea>`,
        })}
        ${
          hasSetting
            ? fieldWrap({
                id: "val-setting",
                label: "Setting / background probe",
                tip: "Isolated background tested against the character's default setting.",
                full: true,
                body: `<textarea rows="2" id="val-setting">${esc(defaultCharacterProbes.SETTING)}</textarea>`,
              })
            : ""
        }
      </div>
    </details>`;
    find("#val-preset").value = defPreset;
    find("#val-wardrobe").value = defWardrobe;
    find("#val-alt-wardrobe").value = defAlt;
  }

  async function saveUpdatedProfile(nextProfile, successMessage, nextQuickState = null) {
    const firstPreset = Object.keys(nextProfile.presets)[0];
    const firstWardrobe = Object.keys(nextProfile.wardrobes)[0];
    await post("save", {
      id: crypto.randomUUID(),
      config: {
        profile: nextProfile,
        template: t,
        axes: {
          preset: [firstPreset],
          neutral: [true],
          wardrobe: [firstWardrobe],
        },
        seeds: Array.isArray(nextProfile.seeds) && nextProfile.seeds.length
          ? [...nextProfile.seeds]
          : [123456789],
      },
    });
    selectedCharacterKey = characterKey(nextProfile.name);
    const fresh = await request();
    const targetJson = JSON.stringify(nextProfile);
    const matched = fresh.revisions
      .filter((r) => r.kind === "profile")
      .find((r) => JSON.stringify(r.value) === targetJson);
    pendingRevisionId = matched?.id ?? null;
    pendingQuickState = nextQuickState;
    toast(successMessage);
    await reload();
  }

  function renderQuickScene() {
    const root = find("#quick-scene-root");
    if (!root || !m) return;
    const restored = pendingQuickState;
    pendingQuickState = null;

    const wardrobeKeys = Object.keys(m.wardrobes || {});
    const presetKeys = Object.keys(m.presets || {});
    const firstWardrobe = wardrobeKeys[0] || "";
    const initialOutfit =
      restored?.outfitMode &&
      (restored.outfitMode === "custom" ||
        Object.hasOwn(m.wardrobes || {}, restored.outfitMode))
        ? restored.outfitMode
        : firstWardrobe;
    const initialPoseMode =
      restored?.poseMode &&
      (restored.poseMode === "neutral" ||
        restored.poseMode === "custom" ||
        (restored.poseMode.startsWith("preset:") &&
          Object.hasOwn(m.presets || {}, restored.poseMode.slice(7))))
        ? restored.poseMode
        : "neutral";
    const defs = effectiveQuickDefaults(m, initialPoseMode);
    const initialExpr =
      restored?.expression !== undefined ? restored.expression : defs.expression;
    const hasSetting = Object.hasOwn(m.fields || {}, "SETTING");
    const hasLighting = Object.hasOwn(m.fields || {}, "LIGHTING");
    const hasComposition = Object.hasOwn(m.fields || {}, "COMPOSITION");
    const omittedSet = new Set(restored?.omittedFields || []);
    const initialSetting =
      restored?.fields?.SETTING !== undefined
        ? restored.fields.SETTING
        : (m.fields?.SETTING ?? "");
    const initialLighting =
      restored?.fields?.LIGHTING !== undefined
        ? restored.fields.LIGHTING
        : (m.fields?.LIGHTING ?? "");
    const initialComposition =
      restored?.fields?.COMPOSITION !== undefined
        ? restored.fields.COMPOSITION
        : (m.fields?.COMPOSITION ?? "");
    const initialStyle =
      restored?.style !== undefined ? restored.style : (m.style ?? "");
    const initialSeeds =
      restored?.seeds !== undefined ? restored.seeds : String(randomSeed());
    const optionalFieldKeys = Object.keys(m.fields || {}).filter(
      (k) => !["SETTING", "LIGHTING", "COMPOSITION"].includes(k),
    );
    const hasOptionalCustom =
      optionalFieldKeys.some((k) => {
        if (omittedSet.has(k)) return true;
        const val = restored?.fields?.[k];
        if (val === undefined) return false;
        const defVal =
          k === "EQUIPMENT" && defs.neutral ? NEUTRAL_EQUIPMENT : m.fields[k];
        return val.trim() !== String(defVal || "").trim();
      }) ||
      (restored?.style !== undefined &&
        restored.style.trim() !== String(m.style ?? "").trim());
    const fixedSeedCount = Array.isArray(m.seeds) ? m.seeds.length : 0;
    const omitToggle = (fieldKey, labelText = "Omit") =>
      `<label class="omit-toggle" title="Remove this line from the prompt completely"><input type="checkbox" data-q-omit="${esc(fieldKey)}" ${omittedSet.has(fieldKey) ? "checked" : ""}> ${esc(labelText)}</label>`;

    root.innerHTML = `<div class="quick-library-bar">
      <span class="muted-small">Pick curated outfits, poses, props, lighting, settings, or a coordinated holiday pack.</span>
      <button type="button" id="q-open-holiday-packs" class="small">Holiday &amp; Scene Packs…</button>
    </div>
    <div class="fields quick-scene-grid">
      ${fieldWrap({
        id: "q-outfit-mode",
        label: FIELD_META.quickOutfit.label,
        tip: FIELD_META.quickOutfit.tip,
        extraHead: `<button type="button" id="q-browse-wardrobe" class="link-btn">Browse…</button>`,
        body: `<select id="q-outfit-mode">
          ${wardrobeKeys.map((k) => option(k, `${k} — ${summarizeSnippet(m.wardrobes[k], 58)}`)).join("")}
          ${option("custom", "Custom outfit (type one or more new outfits)")}
        </select>
        <div id="q-outfit-saved-box" class="quick-preview-note">
          <p id="q-outfit-preview"></p>
          <button type="button" id="q-customize-outfit" class="small quiet">Customize from this</button>
        </div>
        <div id="q-outfit-custom-box" hidden>
          <textarea id="q-outfit-custom" rows="3" placeholder="Describe one outfit per line, e.g.&#10;Burgundy velvet tavern dress, leather belt, tall boots&#10;Simple cream linen tunic, dark trousers, ankle boots">${esc(restored?.customOutfits || "")}</textarea>
          <div class="quick-inline-actions">
            <span class="muted-small">One outfit per line to generate multiple looks.</span>
            <button type="button" id="q-save-outfit-open" class="small quiet">Save outfit to character</button>
          </div>
          <div id="q-save-outfit-bar" class="inline-save-bar" hidden>
            <input id="q-save-outfit-key" maxlength="32" placeholder="Outfit code or name" value="${esc(nextModuleKey(m.wardrobes, "W"))}">
            <button type="button" id="q-save-outfit-confirm" class="small primary">Save</button>
            <button type="button" id="q-save-outfit-cancel" class="small quiet">Cancel</button>
          </div>
        </div>`,
      })}

      ${fieldWrap({
        id: "q-pose-mode",
        label: FIELD_META.quickPose.label,
        tip: FIELD_META.quickPose.tip,
        extraHead: `<button type="button" id="q-browse-pose" class="link-btn">Browse…</button>`,
        body: `<select id="q-pose-mode">
          ${option("neutral", `Neutral standing · empty hands — ${summarizeSnippet(m.neutralPose, 44)}`)}
          ${presetKeys.map((k) => option("preset:" + k, `${k} — ${summarizeSnippet(m.presets[k].pose, 54)}`)).join("")}
          ${option("custom", "Custom pose (type one or more new poses)")}
        </select>
        <div id="q-pose-saved-box" class="quick-preview-note">
          <p id="q-pose-preview"></p>
          <button type="button" id="q-customize-pose" class="small quiet">Customize from this</button>
        </div>
        <div id="q-pose-custom-box" hidden>
          <textarea id="q-pose-custom" rows="3" placeholder="Describe one pose per line, e.g.&#10;Leaning casually against a wooden railing, arms crossed, full body&#10;Striding forward down a cobblestone lane, looking back over shoulder">${esc(restored?.customPoses || "")}</textarea>
          <div class="quick-inline-actions">
            <span class="muted-small">One pose per line for multiple poses. Uses empty hands unless Props are set below.</span>
            <button type="button" id="q-save-pose-open" class="small quiet">Save pose to character</button>
          </div>
          <div id="q-save-pose-bar" class="inline-save-bar" hidden>
            <input id="q-save-pose-key" maxlength="32" placeholder="Preset code or name" value="${esc(nextModuleKey(m.presets, "P"))}">
            <button type="button" id="q-save-pose-confirm" class="small primary">Save</button>
            <button type="button" id="q-save-pose-cancel" class="small quiet">Cancel</button>
          </div>
        </div>`,
      })}

      ${fieldWrap({
        id: "q-expression",
        label: FIELD_META.quickExpression.label,
        tip: FIELD_META.quickExpression.tip,
        extraHead: `<span class="field-heading-actions"><button type="button" id="q-browse-expression" class="link-btn">Browse…</button><button type="button" id="q-reset-expression" class="link-btn" hidden>Reset</button></span>`,
        body: `<textarea id="q-expression" rows="2" placeholder="e.g. warm relaxed smile (one per line for variations)">${esc(initialExpr)}</textarea>`,
      })}

      ${
        hasSetting
          ? fieldWrap({
              id: "q-setting",
              label: FIELD_META.quickSetting.label,
              tip: FIELD_META.quickSetting.tip,
              extraHead: `<span class="field-heading-actions"><button type="button" id="q-browse-setting" class="link-btn">Browse…</button><button type="button" id="q-reset-setting" class="link-btn" hidden>Reset</button><button type="button" id="q-save-setting" class="link-btn" hidden>Save as default</button></span>`,
              body: `<textarea id="q-setting" rows="3" placeholder="Describe one setting/location per line">${esc(initialSetting)}</textarea>`,
            })
          : ""
      }

      ${
        hasLighting
          ? fieldWrap({
              id: "q-field-LIGHTING",
              label: FIELD_META.quickLighting.label,
              tip: FIELD_META.quickLighting.tip,
              extraHead: `<span class="field-heading-actions"><button type="button" id="q-browse-lighting" class="link-btn">Browse…</button>${omitToggle("LIGHTING", "Omit default")}<button type="button" class="link-btn" data-q-reset-field="LIGHTING">Reset</button></span>`,
              body: `<div id="q-lighting-conflict" class="hint amber quick-conflict-banner" hidden><span data-conflict-msg></span><button type="button" id="q-omit-lighting-now" class="small">Omit default lighting</button></div><textarea id="q-field-LIGHTING" rows="2" data-q-field="LIGHTING" placeholder="e.g. dim flickering torchlight, dramatic shadows">${esc(initialLighting)}</textarea>`,
            })
          : ""
      }

      ${
        hasComposition
          ? fieldWrap({
              id: "q-field-COMPOSITION",
              label: FIELD_META.quickComposition.label,
              tip: FIELD_META.quickComposition.tip,
              extraHead: `<span class="field-heading-actions">${omitToggle("COMPOSITION", "Omit default")}<button type="button" class="link-btn" data-q-reset-field="COMPOSITION">Reset</button></span>`,
              body: `<textarea id="q-field-COMPOSITION" rows="2" data-q-field="COMPOSITION" placeholder="e.g. close-up high angle, or full-body head to boots">${esc(initialComposition)}</textarea>`,
            })
          : ""
      }
    </div>

    <details id="q-optional" class="quick-optional section-space" ${hasOptionalCustom ? "open" : ""}>
      <summary><span>Props &amp; art style (optional overrides)</span> <span id="q-optional-badge" class="pill">Using defaults</span></summary>
      <p class="muted-small" style="margin-top:0">Override held items or neutralize scene-biased wording in your character's art style for off-theme scenes (e.g. modern or dungeon settings).</p>
      <div class="fields" style="padding-bottom:16px">
        ${optionalFieldKeys
          .map((k) => {
            const meta = describeField(k, "quick");
            const defText =
              k === "EQUIPMENT" && defs.neutral
                ? NEUTRAL_EQUIPMENT
                : m.fields[k];
            const initVal =
              restored?.fields?.[k] !== undefined ? restored.fields[k] : defText;
            return fieldWrap({
              id: "q-field-" + k,
              label: meta.label,
              tip: meta.tip,
              extraHead: `<span class="field-heading-actions">${k === "EQUIPMENT" ? `<button type="button" id="q-browse-props" class="link-btn">Browse…</button>` : ""}${omitToggle(k, "Omit")}<button type="button" class="link-btn" data-q-reset-field="${esc(k)}">Reset</button></span>`,
              body: `<textarea id="q-field-${esc(k)}" rows="2" data-q-field="${esc(k)}">${esc(initVal)}</textarea>`,
            });
          })
          .join("")}
        ${fieldWrap({
          id: "q-style",
          label: FIELD_META.quickStyle.label,
          tip: FIELD_META.quickStyle.tip,
          full: true,
          extraHead: `<span class="field-heading-actions"><button type="button" id="q-strip-style" class="link-btn">Neutralize world bias</button><button type="button" id="q-reset-style" class="link-btn" hidden>Reset</button></span>`,
          body: `<textarea id="q-style" rows="3">${esc(initialStyle)}</textarea>`,
        })}
      </div>
    </details>

    <details id="q-live-prompt" class="quick-live-prompt section-space">
      <summary>Inspect live prompt sent to ComfyUI</summary>
      <pre id="q-live-prompt-body"></pre>
    </details>

    <div class="quick-seeds-bar section-space">
      ${fieldWrap({
        id: "q-seeds",
        label: FIELD_META.quickSeeds.label,
        tip: FIELD_META.quickSeeds.tip,
        body: `<div class="quick-seeds-controls">
          <input id="q-seeds" inputmode="numeric" value="${esc(initialSeeds)}" placeholder="Single seed or comma-separated seeds">
          <button type="button" id="q-roll-seed">New random seed</button>
          ${fixedSeedCount ? `<button type="button" id="q-fixed-seeds" class="quiet">Use ${fixedSeedCount} fixed seeds</button>` : ""}
        </div>`,
      })}
    </div>

    <div class="button-row quick-action-bar">
      <button type="button" id="preview" class="primary">Preview &amp; Queue (1 job)</button>
      <span id="q-job-summary" class="pill purple" aria-live="polite"></span>
    </div>`;

    find("#q-outfit-mode").value = initialOutfit;
    find("#q-pose-mode").value = initialPoseMode;
    quickExpressionEdited =
      restored?.expression !== undefined &&
      restored.expression.trim() !== String(defs.expression).trim();
    let quickEquipmentEdited =
      restored?.fields?.EQUIPMENT !== undefined &&
      restored.fields.EQUIPMENT.trim() !==
        String(defs.neutral ? NEUTRAL_EQUIPMENT : m.fields?.EQUIPMENT || "").trim();

    function syncQuickVisibility() {
      const outfitVal = find("#q-outfit-mode").value;
      const isCustomOutfit = outfitVal === "custom";
      find("#q-outfit-saved-box").hidden = isCustomOutfit;
      find("#q-outfit-custom-box").hidden = !isCustomOutfit;
      if (!isCustomOutfit) {
        find("#q-outfit-preview").textContent = m.wardrobes[outfitVal] || "";
        find("#q-save-outfit-bar").hidden = true;
      }

      const poseVal = find("#q-pose-mode").value;
      const isCustomPose = poseVal === "custom";
      find("#q-pose-saved-box").hidden = isCustomPose;
      find("#q-pose-custom-box").hidden = !isCustomPose;
      const curDefs = effectiveQuickDefaults(m, poseVal);
      if (!isCustomPose) {
        find("#q-pose-preview").textContent = curDefs.pose;
        find("#q-save-pose-bar").hidden = true;
      }
      // Keep EQUIPMENT synced with neutral vs preset default until manually edited
      const eqEl = find("#q-field-EQUIPMENT");
      if (eqEl && !quickEquipmentEdited && !find('[data-q-omit="EQUIPMENT"]')?.checked) {
        eqEl.value = curDefs.neutral
          ? NEUTRAL_EQUIPMENT
          : m.fields?.EQUIPMENT || "";
      }
    }

    syncQuickVisibility();

    const eqInput = find("#q-field-EQUIPMENT");
    if (eqInput) {
      eqInput.addEventListener("input", () => {
        const curDefs = effectiveQuickDefaults(m, find("#q-pose-mode").value);
        const defEq = curDefs.neutral
          ? NEUTRAL_EQUIPMENT
          : m.fields?.EQUIPMENT || "";
        quickEquipmentEdited = eqInput.value.trim() !== String(defEq).trim();
      });
    }
    const omitLightingNow = find("#q-omit-lighting-now");
    if (omitLightingNow) {
      omitLightingNow.onclick = () => {
        const box = find('[data-q-omit="LIGHTING"]');
        if (box) {
          box.checked = true;
          invalidate();
        }
      };
    }
    for (const resetBtn of host.querySelectorAll("[data-q-reset-field]")) {
      resetBtn.onclick = () => {
        const k = resetBtn.dataset.qResetField;
        const curDefs = effectiveQuickDefaults(m, find("#q-pose-mode").value);
        const defVal =
          k === "EQUIPMENT" && curDefs.neutral
            ? NEUTRAL_EQUIPMENT
            : m.fields?.[k] || "";
        const omitBox = find(`[data-q-omit="${CSS.escape(k)}"]`);
        if (omitBox) omitBox.checked = false;
        const ta = find(`#${CSS.escape("q-field-" + k)}`);
        if (ta) ta.value = defVal;
        if (k === "EQUIPMENT") quickEquipmentEdited = false;
        invalidate();
      };
    }
    const stripStyleBtn = find("#q-strip-style");
    if (stripStyleBtn) {
      stripStyleBtn.onclick = () => {
        const ta = find("#q-style");
        if (!ta) return;
        const stripped = stripStyleWorldBias(ta.value);
        if (stripped && stripped !== ta.value.trim()) {
          ta.value = stripped;
          invalidate();
          toast("Removed world/background tone phrases from art style for this run.");
        } else {
          toast("No world/background bias phrases found in current style text.");
        }
      };
    }
    const resetStyleBtn = find("#q-reset-style");
    if (resetStyleBtn) {
      resetStyleBtn.onclick = () => {
        const ta = find("#q-style");
        if (ta) ta.value = m.style || "";
        invalidate();
      };
    }

    find("#q-outfit-mode").onchange = () => {
      syncQuickVisibility();
      invalidate();
      if (find("#q-outfit-mode").value === "custom") {
        find("#q-outfit-custom").focus();
      }
    };
    find("#q-customize-outfit").onclick = () => {
      const key = find("#q-outfit-mode").value;
      find("#q-outfit-custom").value = m.wardrobes[key] || "";
      find("#q-outfit-mode").value = "custom";
      syncQuickVisibility();
      invalidate();
      find("#q-outfit-custom").focus();
    };
    find("#q-pose-mode").onchange = () => {
      const poseVal = find("#q-pose-mode").value;
      const nextDefs = effectiveQuickDefaults(m, poseVal);
      if (!quickExpressionEdited) {
        find("#q-expression").value = nextDefs.expression;
      }
      syncQuickVisibility();
      invalidate();
      if (poseVal === "custom") {
        find("#q-pose-custom").focus();
      }
    };
    find("#q-customize-pose").onclick = () => {
      const curDefs = effectiveQuickDefaults(m, find("#q-pose-mode").value);
      find("#q-pose-custom").value = curDefs.pose;
      find("#q-pose-mode").value = "custom";
      syncQuickVisibility();
      invalidate();
      find("#q-pose-custom").focus();
    };
    find("#q-expression").addEventListener("input", () => {
      const curDefs = effectiveQuickDefaults(m, find("#q-pose-mode").value);
      quickExpressionEdited =
        find("#q-expression").value.trim() !== String(curDefs.expression).trim();
    });
    find("#q-reset-expression").onclick = () => {
      const curDefs = effectiveQuickDefaults(m, find("#q-pose-mode").value);
      find("#q-expression").value = curDefs.expression;
      quickExpressionEdited = false;
      invalidate();
    };
    const settingResetBtn = find("#q-reset-setting");
    if (settingResetBtn) {
      settingResetBtn.onclick = () => {
        find("#q-setting").value = m.fields?.SETTING || "";
        invalidate();
      };
    }

    // Inline save outfit to character
    find("#q-save-outfit-open").onclick = () => {
      const lines = splitLines(find("#q-outfit-custom").value);
      if (!lines.length) {
        toast("Describe an outfit first before saving it to the character.");
        return;
      }
      find("#q-save-outfit-key").value = nextModuleKey(m.wardrobes, "W");
      find("#q-save-outfit-bar").hidden = false;
      find("#q-save-outfit-key").focus();
    };
    find("#q-save-outfit-cancel").onclick = () => {
      find("#q-save-outfit-bar").hidden = true;
    };
    find("#q-save-outfit-confirm").onclick = safe(async () => {
      const lines = splitLines(find("#q-outfit-custom").value);
      if (!lines.length) throw Error("Enter an outfit description first.");
      const baseKey = find("#q-save-outfit-key").value.trim();
      let updated = structuredClone(m);
      const addedKeys = [];
      for (let i = 0; i < lines.length; i++) {
        const keyCandidate =
          lines.length === 1
            ? baseKey
            : i === 0
              ? baseKey
              : /^W\d+$/i.test(baseKey)
                ? nextModuleKey(updated.wardrobes, "W")
                : `${baseKey} ${i + 1}`;
        const res = addSavedWardrobe(updated, keyCandidate, lines[i]);
        updated = res.profile;
        addedKeys.push(res.key);
      }
      const nextState = readQuickState();
      if (addedKeys.length === 1) {
        nextState.outfitMode = addedKeys[0];
        nextState.customOutfits = "";
      }
      await saveUpdatedProfile(
        updated,
        `Saved ${addedKeys.length === 1 ? `outfit "${addedKeys[0]}"` : `${addedKeys.length} outfits (${addedKeys.join(", ")})`} as a new revision. Default revision is unchanged.`,
        nextState,
      );
    });

    // Inline save pose to character
    find("#q-save-pose-open").onclick = () => {
      const lines = splitLines(find("#q-pose-custom").value);
      if (!lines.length) {
        toast("Describe a pose first before saving it to the character.");
        return;
      }
      find("#q-save-pose-key").value = nextModuleKey(m.presets, "P");
      find("#q-save-pose-bar").hidden = false;
      find("#q-save-pose-key").focus();
    };
    find("#q-save-pose-cancel").onclick = () => {
      find("#q-save-pose-bar").hidden = true;
    };
    find("#q-save-pose-confirm").onclick = safe(async () => {
      const lines = splitLines(find("#q-pose-custom").value);
      if (!lines.length) throw Error("Enter a pose description first.");
      const exprLines = splitLines(find("#q-expression").value);
      const expr =
        exprLines[0] ||
        effectiveQuickDefaults(m, "neutral").expression ||
        "calm expression";
      const baseKey = find("#q-save-pose-key").value.trim();
      let updated = structuredClone(m);
      const addedKeys = [];
      for (let i = 0; i < lines.length; i++) {
        const keyCandidate =
          lines.length === 1
            ? baseKey
            : i === 0
              ? baseKey
              : /^P\d+$/i.test(baseKey)
                ? nextModuleKey(updated.presets, "P")
                : `${baseKey} ${i + 1}`;
        const res = addSavedPreset(updated, keyCandidate, {
          pose: lines[i],
          expression: expr,
        });
        updated = res.profile;
        addedKeys.push(res.key);
      }
      const nextState = readQuickState();
      if (addedKeys.length === 1) {
        nextState.poseMode = "preset:" + addedKeys[0];
        nextState.customPoses = "";
      }
      await saveUpdatedProfile(
        updated,
        `Saved ${addedKeys.length === 1 ? `pose preset "${addedKeys[0]}"` : `${addedKeys.length} pose presets (${addedKeys.join(", ")})`} as a new revision. Default revision is unchanged.`,
        nextState,
      );
    });

    // Save modified setting as character default
    const settingSaveBtn = find("#q-save-setting");
    if (settingSaveBtn) {
      settingSaveBtn.onclick = safe(async () => {
        const lines = splitLines(find("#q-setting").value);
        if (lines.length !== 1)
          throw Error("Enter a single setting line to save as the default.");
        const { profile: updated } = updateDefaultSetting(m, lines[0]);
        const nextState = readQuickState();
        nextState.fields.SETTING = lines[0];
        await saveUpdatedProfile(
          updated,
          "Saved new default setting as a new revision. Default revision is unchanged.",
          nextState,
        );
      });
    }

    // Seed buttons
    find("#q-roll-seed").onclick = () => {
      find("#q-seeds").value = String(randomSeed());
      invalidate();
    };
    const fixedBtn = find("#q-fixed-seeds");
    if (fixedBtn) {
      fixedBtn.onclick = () => {
        find("#q-seeds").value = m.seeds.join(", ");
        invalidate();
      };
    }

    // Shared Scene Library pickers & Holiday Scene Packs
    const hasQuickStyleBias =
      stripStyleWorldBias(m.style || "") !== String(m.style || "").trim();

    find("#q-open-holiday-packs").onclick = () => {
      const curOutfit = find("#q-outfit-mode").value;
      const currentOutfitLabel =
        curOutfit === "custom" ? "custom outfit" : curOutfit || "current outfit";
      openHolidayPackPicker({
        esc,
        hasStyleWorldBias: hasQuickStyleBias,
        currentOutfitLabel,
        onApplyPack: ({ pack, options }) => {
          const { patch, appliedSlots } = applyHolidayPackToState(
            pack,
            {},
            options,
          );
          let openedOptional = false;
          if (patch.outfit !== undefined) {
            find("#q-outfit-mode").value = "custom";
            find("#q-outfit-custom").value = patch.outfit;
          }
          if (patch.setting !== undefined && find("#q-setting")) {
            find("#q-setting").value = patch.setting;
          }
          if (patch.props !== undefined) {
            const eqEl = find("#q-field-EQUIPMENT");
            const eqOmit = find('[data-q-omit="EQUIPMENT"]');
            if (eqOmit) eqOmit.checked = false;
            if (eqEl) {
              eqEl.value = patch.props;
              quickEquipmentEdited = true;
              openedOptional = true;
            }
          }
          if (patch.lighting !== undefined) {
            const lEl = find("#q-field-LIGHTING");
            const lOmit = find('[data-q-omit="LIGHTING"]');
            if (lOmit) lOmit.checked = false;
            if (lEl) lEl.value = patch.lighting;
          }
          if (patch.pose !== undefined) {
            find("#q-pose-mode").value = "custom";
            find("#q-pose-custom").value = patch.pose;
          }
          if (patch.expression !== undefined) {
            find("#q-expression").value = patch.expression;
            quickExpressionEdited = true;
          }
          if (hasQuickStyleBias && options.neutralizeStyleBias) {
            const stEl = find("#q-style");
            if (stEl) {
              const stripped = stripStyleWorldBias(stEl.value);
              if (stripped && stripped !== stEl.value.trim()) {
                stEl.value = stripped;
                openedOptional = true;
              }
            }
          }
          if (openedOptional) {
            const optEl = find("#q-optional");
            if (optEl) optEl.open = true;
          }
          syncQuickVisibility();
          invalidate();
          toast(`Applied ${pack.label} (${appliedSlots.join(", ")}).`);
        },
      });
    };

    find("#q-browse-wardrobe").onclick = () => {
      const modeVal = find("#q-outfit-mode").value;
      const baseText =
        modeVal === "custom"
          ? find("#q-outfit-custom").value
          : m.wardrobes[modeVal] || "";
      openSceneLibraryPicker({
        slot: "wardrobe",
        allowAppend: true,
        currentValue: baseText,
        esc,
        onApply: (item) => {
          find("#q-outfit-mode").value = "custom";
          find("#q-outfit-custom").value = item.prompt;
          syncQuickVisibility();
          invalidate();
        },
        onAppend: (item) => {
          const curMode = find("#q-outfit-mode").value;
          const seedBase =
            curMode === "custom"
              ? find("#q-outfit-custom").value
              : m.wardrobes[curMode] || "";
          find("#q-outfit-mode").value = "custom";
          find("#q-outfit-custom").value = appendUniqueLine(
            seedBase,
            item.prompt,
          );
          syncQuickVisibility();
          invalidate();
        },
      });
    };

    find("#q-browse-pose").onclick = () => {
      const modeVal = find("#q-pose-mode").value;
      const curDefs = effectiveQuickDefaults(m, modeVal);
      const baseText =
        modeVal === "custom" ? find("#q-pose-custom").value : curDefs.pose;
      openSceneLibraryPicker({
        slot: "pose",
        allowAppend: true,
        currentValue: baseText,
        esc,
        onApply: (item) => {
          find("#q-pose-mode").value = "custom";
          find("#q-pose-custom").value = item.prompt;
          syncQuickVisibility();
          invalidate();
        },
        onAppend: (item) => {
          const curMode = find("#q-pose-mode").value;
          const seedBase =
            curMode === "custom"
              ? find("#q-pose-custom").value
              : effectiveQuickDefaults(m, curMode).pose;
          find("#q-pose-mode").value = "custom";
          find("#q-pose-custom").value = appendUniqueLine(
            seedBase,
            item.prompt,
          );
          syncQuickVisibility();
          invalidate();
        },
      });
    };

    find("#q-browse-expression").onclick = () => {
      const exprEl = find("#q-expression");
      openSceneLibraryPicker({
        slot: "expression",
        allowAppend: true,
        currentValue: exprEl.value,
        esc,
        onApply: (item) => {
          exprEl.value = item.prompt;
          quickExpressionEdited = true;
          invalidate();
        },
        onAppend: (item) => {
          exprEl.value = appendUniqueLine(exprEl.value, item.prompt);
          quickExpressionEdited = true;
          invalidate();
        },
      });
    };

    const qBrowseSetting = find("#q-browse-setting");
    if (qBrowseSetting) {
      qBrowseSetting.onclick = () => {
        const settingEl = find("#q-setting");
        openSceneLibraryPicker({
          slot: "setting",
          allowAppend: true,
          currentValue: settingEl.value,
          esc,
          onApply: (item) => {
            settingEl.value = item.prompt;
            invalidate();
          },
          onAppend: (item) => {
            settingEl.value = appendUniqueLine(settingEl.value, item.prompt);
            invalidate();
          },
        });
      };
    }

    const qBrowseLighting = find("#q-browse-lighting");
    if (qBrowseLighting) {
      qBrowseLighting.onclick = () => {
        const lEl = find("#q-field-LIGHTING");
        openSceneLibraryPicker({
          slot: "lighting",
          allowAppend: false,
          currentValue: lEl.value,
          esc,
          onApply: (item) => {
            const omitBox = find('[data-q-omit="LIGHTING"]');
            if (omitBox) omitBox.checked = false;
            lEl.value = item.prompt;
            invalidate();
          },
        });
      };
    }

    const qBrowseProps = find("#q-browse-props");
    if (qBrowseProps) {
      qBrowseProps.onclick = () => {
        const eqEl = find("#q-field-EQUIPMENT");
        openSceneLibraryPicker({
          slot: "props",
          allowAppend: false,
          currentValue: eqEl.value,
          esc,
          onApply: (item) => {
            const omitBox = find('[data-q-omit="EQUIPMENT"]');
            if (omitBox) omitBox.checked = false;
            eqEl.value = item.prompt;
            quickEquipmentEdited = true;
            invalidate();
          },
        });
      };
    }

    // Quick Scene Preview & Queue button
    find("#preview").onclick = safe(() => preview(draft("quick")));
  }

  find("#open-character-gallery").onclick = () => {
    const c = activeCharacter();
    if (c) openGallery?.({ collection: c.name });
  };

  find("#new-character").onclick = () => {
    if (typeof onNewCharacter === "function") {
      onNewCharacter({ library, reload });
      return;
    }
    const existing = chars;
    const srcDefault = activeCharacter();
    modal(`<section class="creative" id="new-char-modal">
      <form id="new-char-form" class="fields">
        <div class="full button-row" style="margin:0">
          <label><input style="width:auto" type="radio" name="mode" value="blank" checked> Blank starter</label>
          <label><input style="width:auto" type="radio" name="mode" value="duplicate"> Duplicate from existing character</label>
        </div>
        <div class="field full" id="dup-source-wrap" hidden>
          <div class="field-heading"><label for="dup-source">Source character</label>${tipBadge("Source character", "Copies art style, negative prompt, outfits, presets, and default scene modules from this character.")}</div>
          <select id="dup-source">${existing.map((c) => option(c.key, c.name)).join("")}</select>
        </div>
        ${fieldWrap({
          id: "nc-name",
          label: FIELD_META.name.label,
          tip: FIELD_META.name.tip,
          full: true,
          body: `<input id="nc-name" required maxlength="80" placeholder="e.g. Silver Ranger">`,
        })}
        ${fieldWrap({
          id: "nc-identity",
          label: FIELD_META.identity.label + " (keep {expression})",
          tip: FIELD_META.identity.tip,
          full: true,
          body: `<textarea id="nc-identity" rows="3" required placeholder="Describe fixed facial features, hair, build, and {expression}."></textarea>`,
        })}
        ${fieldWrap({
          id: "nc-traits",
          label: FIELD_META.traits.label,
          tip: FIELD_META.traits.tip,
          full: true,
          body: `<textarea id="nc-traits" rows="3" placeholder="e.g. Silver hair&#10;Pointed ears&#10;Blue cloak clasp"></textarea>`,
        })}
        <div id="blank-fields" class="fields full" style="grid-column:1/-1">
          ${fieldWrap({
            id: "nc-style",
            label: FIELD_META.style.label,
            tip: FIELD_META.style.tip,
            full: true,
            body: `<textarea id="nc-style" rows="2">Crisp painterly illustration, natural lighting, clean anatomy.</textarea>`,
          })}
          ${fieldWrap({
            id: "nc-negative",
            label: FIELD_META.negative.label,
            tip: FIELD_META.negative.tip,
            full: true,
            body: `<textarea id="nc-negative" rows="2">blurry, deformed hands, extra limbs, duplicate face, text, watermark</textarea>`,
          })}
          ${fieldWrap({
            id: "nc-neutral",
            label: FIELD_META.neutralPose.label,
            tip: FIELD_META.neutralPose.tip,
            full: true,
            body: `<textarea id="nc-neutral">Standing upright facing the viewer in a relaxed neutral pose, arms at sides, empty hands.</textarea>`,
          })}
          ${fieldWrap({
            id: "nc-w01",
            label: "Starter Outfit (W01)",
            tip: FIELD_META.wardrobe.tip,
            body: `<textarea id="nc-w01" rows="2">Practical travel tunic, dark trousers, leather belt and boots.</textarea>`,
          })}
          ${fieldWrap({
            id: "nc-p01-pose",
            label: "Starter Pose Preset (P01)",
            tip: FIELD_META.presetPose.tip,
            body: `<textarea id="nc-p01-pose" rows="2">Standing upright, calm posture, hands relaxed at sides.</textarea>`,
          })}
          ${fieldWrap({
            id: "nc-p01-expr",
            label: "Starter Expression (P01)",
            tip: FIELD_META.presetExpression.tip,
            full: true,
            body: `<input id="nc-p01-expr" value="calm composed expression">`,
          })}
          ${fieldWrap({
            id: "nc-setting",
            label: FIELD_META["fields.SETTING"].label,
            tip: FIELD_META["fields.SETTING"].tip,
            full: true,
            body: `<textarea id="nc-setting" rows="2">Sunlit forest clearing with soft depth of field.</textarea>`,
          })}
        </div>
        <div id="nc-craft-warnings" class="full" aria-live="polite"></div>
        <p id="nc-error" class="hint amber full" role="alert" hidden></p>
        <div class="button-row full"><button type="submit" class="primary">Create character</button></div>
      </form>
    </section>`, { title: "New character", dismissOnBackdrop: false });
    const form = document.querySelector("#new-char-form");
    const dupWrap = form.querySelector("#dup-source-wrap");
    const dupSelect = form.querySelector("#dup-source");
    const blankFields = form.querySelector("#blank-fields");
    const craftBox = form.querySelector("#nc-craft-warnings");
    const errEl = form.querySelector("#nc-error");
    if (srcDefault) dupSelect.value = srcDefault.key;
    const updateModalAdvisories = () => {
      const dup = form.mode.value === "duplicate";
      const identity = form.querySelector("#nc-identity").value;
      let candidateProfile;
      if (dup) {
        const srcChar = chars.find((c) => c.key === dupSelect.value);
        const srcRev = library.revisions.find(
          (r) => r.id === srcChar?.defaultRevision,
        );
        candidateProfile = srcRev?.value
          ? { ...structuredClone(srcRev.value), identity }
          : { identity };
      } else {
        candidateProfile = {
          name: form.querySelector("#nc-name").value.trim(),
          identity,
          style: form.querySelector("#nc-style").value,
          negative: form.querySelector("#nc-negative").value,
          neutralPose: form.querySelector("#nc-neutral").value,
          fields: {
            EQUIPMENT: NEUTRAL_EQUIPMENT,
            SETTING: form.querySelector("#nc-setting").value,
          },
          wardrobes: {
            W01: form.querySelector("#nc-w01").value,
          },
          presets: {
            P01: {
              pose: form.querySelector("#nc-p01-pose").value,
              expression: form.querySelector("#nc-p01-expr").value,
            },
          },
        };
      }
      const advisories = analyzeCharacterCraft(
        { profile: candidateProfile, template: t },
        { hasApprovedReference: false },
      );
      const { warnCount } = summarizeCraftWarnings(advisories);
      craftBox.innerHTML = renderCraftList(advisories, {
        title: "Character craft advisories",
        open: warnCount > 0,
      });
    };
    const syncMode = () => {
      const dup = form.mode.value === "duplicate";
      dupWrap.hidden = !dup;
      blankFields.hidden = dup;
      if (dup) {
        const srcChar = chars.find((c) => c.key === dupSelect.value);
        const srcRev = library.revisions.find(
          (r) => r.id === srcChar?.defaultRevision,
        );
        if (srcRev?.value && !form.querySelector("#nc-identity").value.trim()) {
          form.querySelector("#nc-identity").value = srcRev.value.identity || "";
        }
      }
      updateModalAdvisories();
    };
    form.querySelectorAll("[name=mode]").forEach((r) => (r.onchange = syncMode));
    dupSelect.onchange = () => {
      if (form.mode.value === "duplicate") {
        const srcChar = chars.find((c) => c.key === dupSelect.value);
        const srcRev = library.revisions.find(
          (r) => r.id === srcChar?.defaultRevision,
        );
        if (srcRev?.value)
          form.querySelector("#nc-identity").value = srcRev.value.identity || "";
      }
      updateModalAdvisories();
    };
    form.oninput = updateModalAdvisories;
    updateModalAdvisories();
    form.onsubmit = async (e) => {
      e.preventDefault();
      errEl.hidden = true;
      try {
        const name = form.querySelector("#nc-name").value.trim();
        if (!name) throw Error("Enter a character name.");
        if (chars.some((c) => c.key === characterKey(name)))
          throw Error("A character with that name already exists.");
        const identity = form.querySelector("#nc-identity").value.trim();
        if (!identity.includes("{expression}"))
          throw Error("Identity description must include {expression}.");
        const traitsRaw = form
          .querySelector("#nc-traits")
          .value.split("\n")
          .map((s) => s.trim())
          .filter(Boolean);
        const cleanedTraits = normalizeTraits(traitsRaw);
        let newProfile;
        if (form.mode.value === "duplicate") {
          const srcChar = chars.find((c) => c.key === dupSelect.value);
          const srcRev = library.revisions.find(
            (r) => r.id === srcChar?.defaultRevision,
          );
          if (!srcRev?.value) throw Error("Source character not found.");
          newProfile = {
            ...structuredClone(srcRev.value),
            name,
            identity,
          };
          if (cleanedTraits?.length) newProfile.traits = cleanedTraits;
          else delete newProfile.traits;
        } else {
          newProfile = {
            name,
            identity,
            style: form.querySelector("#nc-style").value.trim(),
            negative: form.querySelector("#nc-negative").value.trim(),
            neutralPose: form.querySelector("#nc-neutral").value.trim(),
            fields: {
              EQUIPMENT: NEUTRAL_EQUIPMENT,
              SETTING: form.querySelector("#nc-setting").value.trim(),
            },
            wardrobes: {
              W01: form.querySelector("#nc-w01").value.trim(),
            },
            presets: {
              P01: {
                pose: form.querySelector("#nc-p01-pose").value.trim(),
                expression: form.querySelector("#nc-p01-expr").value.trim(),
              },
            },
            seeds: [123456790, 123456791, 123456792],
          };
          if (cleanedTraits?.length) newProfile.traits = cleanedTraits;
        }
        const firstPreset = Object.keys(newProfile.presets)[0];
        const firstWardrobe = Object.keys(newProfile.wardrobes)[0];
        await post("save", {
          id: crypto.randomUUID(),
          config: {
            profile: newProfile,
            template: t,
            axes: {
              preset: [firstPreset],
              neutral: [true],
              wardrobe: [firstWardrobe],
            },
            seeds: [...newProfile.seeds],
          },
        });
        selectedCharacterKey = characterKey(name);
        document.querySelector("#modal").close();
        toast("Character “" + name + "” created.");
        await reload();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      }
    };
  };

  find("#promote").onclick = safe(async () => {
    const selected = Number(find("#profile").value);
    const charName = activeCharacter()?.name || m.name;
    if (
      !confirm(
        "Make saved revision " +
          selected +
          " the default for " +
          charName +
          "? Unsaved edits are not included. Other characters and existing runs stay unchanged.",
      )
    )
      return;
    const promoted = await post("promote", { revision: selected });
    const c = activeCharacter();
    if (c) c.defaultRevision = promoted;
    if (library.characterDefaults && c)
      library.characterDefaults[c.key] = promoted;
    if (characterKey(ownerOfGlobal?.value?.name) === c?.key)
      library.defaultProfile = promoted;
    const selector = find("#profile");
    selector.innerHTML = versions("profile");
    selector.value = String(selected);
    describeProfile();
    updateStatusStrip();
    toast("Default revision updated for " + charName);
  });

  function load() {
    m = revision("profile");
    renderValidationControls();
    const root = document.createElement("div");
    find("#visual-reference").replaceChildren(root);
    const modeRoot = document.createElement("div");
    find("#conditioning").replaceChildren(modeRoot);
    if (library.evaluationConditioning) {
      picker = modePicker({
        root: modeRoot,
        profileId: Number(find("#profile").value),
        library,
        post,
        station,
        esc,
        safe,
        invalidate,
      });
    } else {
      modeRoot.className = "mode-picker";
      modeRoot.innerHTML = `<fieldset><legend>Conditioning</legend><p class="hint">Text only (default). Experimental non-commercial reference conditioning modes are disabled on this instance. Enable <code>STATION_EVAL_CONDITIONING=1</code> on an isolated evaluation instance to test them.</p></fieldset>`;
      picker = { refresh() {}, read: () => null };
    }
    referencePicker({
      onApproved: (id) => {
        picker.refresh(id);
        updateBuilderAdvisories();
      },
      root,
      revision: Number(find("#profile").value),
      library,
      post,
      safe,
      esc,
      toast,
    });
    describeProfile();
    t = revision("template");
    find("#import-template").value = "";

    // Render Quick Scene tab
    renderQuickScene();

    // Render Advanced & Matrix modules
    const traitLines = Array.isArray(m.traits) ? m.traits.join("\n") : "";
    const presetKeys = Object.keys(m.presets || {});
    const wardrobeKeys = Object.keys(m.wardrobes || {});
    const axisKeys = ["WARDROBE", "POSE", "expression", ...Object.keys(m.fields || {}), "style"];

    find("#modules").innerHTML = `<div class="fields section-space">
      ${fieldWrap({
        id: "preset",
        label: FIELD_META.preset.label,
        tip: FIELD_META.preset.tip,
        body: `<select id="preset">${presetKeys.map((k) => option(k, `${k} — ${summarizeSnippet(m.presets[k].pose, 52)}`)).join("")}</select>`,
      })}
      ${fieldWrap({
        id: "neutral",
        label: FIELD_META.neutral.label,
        tip: FIELD_META.neutral.tip,
        body: `<select id="neutral">${option("yes", "Neutral standing · empty hands")}${option("no", "As saved in preset (pose & props)")}</select>`,
      })}
    </div>

    <div class="section-space">
      <div class="field-heading">
        <span class="field-label">${esc(FIELD_META.wardrobes.label)}</span>
        ${tipBadge(FIELD_META.wardrobes.label, FIELD_META.wardrobes.tip)}
        <span class="field-heading-actions">
          <button type="button" id="adv-outfits-all" class="link-btn">Select all</button>
          <button type="button" id="adv-outfits-first" class="link-btn">First only</button>
        </span>
      </div>
      <div class="wardrobe-check-grid">
        ${wardrobeKeys
          .map(
            (k) =>
              `<label class="wardrobe-check-item"><input type="checkbox" name="outfit" checked value="${esc(k)}"><span><strong>${esc(k)}</strong><small>${esc(summarizeSnippet(m.wardrobes[k], 72))}</small></span></label>`,
          )
          .join("")}
      </div>
    </div>

    <div class="section-space">
      ${fieldWrap({
        id: "seeds",
        label: FIELD_META.seeds.label,
        tip: FIELD_META.seeds.tip,
        body: `<div class="quick-seeds-controls"><input id="seeds" value="${esc(m.seeds.join(", "))}"><button type="button" id="random">Randomize seeds</button></div>`,
      })}
    </div>

    <details class="section-space"><summary>Batch variation axes (optional overrides)</summary>
      <p>Enter one alternative per line in any field below to override its default. Multiple lines across fields combine into a Cartesian matrix (up to 96 jobs).</p>
      <div class="fields" id="axes" style="padding-bottom:16px">
        ${axisKeys.map((k) => editField(k, "", { rows: 2, context: "axis" })).join("")}
      </div>
    </details>

    <details><summary>Edit character profile &amp; saved modules</summary>
      <p>Keep <code>{expression}</code> in Core Appearance &amp; Identity. Use <code>{cloakMotion}</code> in poses for optional cloak movement. Saved revisions never modify earlier runs.</p>
      <h4 class="profile-group-title">Core Character Identity</h4>
      <div class="fields">
        ${editField("name", m.name, { rows: 1 })}
        ${editField("neutralPose", m.neutralPose, { rows: 2 })}
        <div class="field full">
          <div class="field-heading"><label for="ed-profile-identity">${esc(FIELD_META.identity.label)}</label>${tipBadge(FIELD_META.identity.label, FIELD_META.identity.tip)}</div>
          <textarea id="ed-profile-identity" rows="4" data-key="identity">${esc(m.identity)}</textarea>
        </div>
        ${editField("style", m.style, { rows: 3 })}
        ${editField("negative", m.negative, { rows: 3 })}
        ${fieldWrap({
          id: "profile-traits",
          label: FIELD_META.traits.label,
          tip: FIELD_META.traits.tip,
          full: true,
          body: `<textarea rows="3" id="profile-traits" placeholder="Leave blank to use default rubric">${esc(traitLines)}</textarea>`,
        })}
      </div>

      <h4 class="profile-group-title">Default Scene Modules</h4>
      <div class="fields">
        ${Object.entries(m.fields || {})
          .map(([k, v]) => editField("fields." + k, v, { rows: 2 }))
          .join("")}
      </div>

      <div class="profile-group-head">
        <h4 class="profile-group-title">Saved Outfits (Wardrobes)</h4>
        <button type="button" id="adv-add-outfit-open" class="small quiet">+ Add saved outfit</button>
      </div>
      <div id="adv-add-outfit-form" class="inline-add-box" hidden>
        <div class="fields">
          ${fieldWrap({
            id: "adv-new-outfit-key",
            label: "Outfit code or name",
            tip: "Short label like W04 or Tavern Dress.",
            body: `<input id="adv-new-outfit-key" maxlength="32" value="${esc(nextModuleKey(m.wardrobes, "W"))}">`,
          })}
          ${fieldWrap({
            id: "adv-new-outfit-text",
            label: "Outfit description",
            tip: FIELD_META.wardrobe.tip,
            full: true,
            body: `<textarea id="adv-new-outfit-text" rows="2" placeholder="Describe clothing, footwear, and accessories."></textarea>`,
          })}
        </div>
        <div class="button-row" style="margin-top:10px">
          <button type="button" id="adv-add-outfit-save" class="small primary">Save new outfit</button>
          <button type="button" id="adv-add-outfit-cancel" class="small quiet">Cancel</button>
        </div>
      </div>
      <div class="fields">
        ${Object.entries(m.wardrobes || {})
          .map(([k, v]) =>
            editField("wardrobes." + k, v, {
              rows: 3,
              labelOverride: `Outfit ${k}`,
              tipOverride: FIELD_META.wardrobe.tip,
            }),
          )
          .join("")}
      </div>

      <div class="profile-group-head">
        <h4 class="profile-group-title">Saved Pose &amp; Expression Presets</h4>
        <button type="button" id="adv-add-preset-open" class="small quiet">+ Add saved preset</button>
      </div>
      <div id="adv-add-preset-form" class="inline-add-box" hidden>
        <div class="fields">
          ${fieldWrap({
            id: "adv-new-preset-key",
            label: "Preset code or name",
            tip: "Short label like P03 or Action.",
            body: `<input id="adv-new-preset-key" maxlength="32" value="${esc(nextModuleKey(m.presets, "P"))}">`,
          })}
          ${fieldWrap({
            id: "adv-new-preset-expr",
            label: FIELD_META.presetExpression.label,
            tip: FIELD_META.presetExpression.tip,
            body: `<input id="adv-new-preset-expr" placeholder="e.g. determined smile">`,
          })}
          ${fieldWrap({
            id: "adv-new-preset-pose",
            label: FIELD_META.presetPose.label,
            tip: FIELD_META.presetPose.tip,
            full: true,
            body: `<textarea id="adv-new-preset-pose" rows="2" placeholder="Describe body posture and camera-facing action."></textarea>`,
          })}
        </div>
        <div class="button-row" style="margin-top:10px">
          <button type="button" id="adv-add-preset-save" class="small primary">Save new preset</button>
          <button type="button" id="adv-add-preset-cancel" class="small quiet">Cancel</button>
        </div>
      </div>
      <div class="fields" style="padding-bottom:16px">
        ${Object.entries(m.presets || {})
          .map(
            ([k, p]) =>
              editField("presets." + k + ".pose", p.pose, {
                rows: 3,
                labelOverride: `Preset ${k} · Pose`,
                tipOverride: FIELD_META.presetPose.tip,
              }) +
              editField("presets." + k + ".expression", p.expression, {
                rows: 2,
                labelOverride: `Preset ${k} · Expression`,
                tipOverride: FIELD_META.presetExpression.tip,
              }),
          )
          .join("")}
      </div>
    </details>`;

    find("#adv-outfits-all").onclick = () => {
      host
        .querySelectorAll("[name=outfit]")
        .forEach((cb) => (cb.checked = true));
      invalidate();
    };
    find("#adv-outfits-first").onclick = () => {
      host
        .querySelectorAll("[name=outfit]")
        .forEach((cb, idx) => (cb.checked = idx === 0));
      invalidate();
    };
    find("#random").onclick = () => {
      invalidate();
      find("#seeds").value = Array.from(
        crypto.getRandomValues(new Uint32Array(Math.max(1, m.seeds?.length || 3))),
      ).join(", ");
      updateBuilderAdvisories();
    };

    // Advanced inline "+ Add saved outfit"
    find("#adv-add-outfit-open").onclick = () => {
      find("#adv-new-outfit-key").value = nextModuleKey(m.wardrobes, "W");
      find("#adv-add-outfit-form").hidden = false;
      find("#adv-new-outfit-text").focus();
    };
    find("#adv-add-outfit-cancel").onclick = () => {
      find("#adv-add-outfit-form").hidden = true;
    };
    find("#adv-add-outfit-save").onclick = safe(async () => {
      const { profile: updated, key } = addSavedWardrobe(
        advancedConfig().profile,
        find("#adv-new-outfit-key").value,
        find("#adv-new-outfit-text").value,
      );
      await saveUpdatedProfile(
        updated,
        `Saved outfit "${key}" as a new revision. Default revision is unchanged.`,
      );
    });

    // Advanced inline "+ Add saved preset"
    find("#adv-add-preset-open").onclick = () => {
      find("#adv-new-preset-key").value = nextModuleKey(m.presets, "P");
      find("#adv-add-preset-form").hidden = false;
      find("#adv-new-preset-pose").focus();
    };
    find("#adv-add-preset-cancel").onclick = () => {
      find("#adv-add-preset-form").hidden = true;
    };
    find("#adv-add-preset-save").onclick = safe(async () => {
      const { profile: updated, key } = addSavedPreset(
        advancedConfig().profile,
        find("#adv-new-preset-key").value,
        {
          pose: find("#adv-new-preset-pose").value,
          expression: find("#adv-new-preset-expr").value,
        },
      );
      await saveUpdatedProfile(
        updated,
        `Saved preset "${key}" as a new revision. Default revision is unchanged.`,
      );
    });

    invalidate();
  }

  load();
  find("#character-select").onchange = safe(async (e) => {
    selectedCharacterKey = e.target.value;
    const revSelect = find("#profile");
    revSelect.innerHTML = versions("profile");
    revSelect.value = String(
      activeDefaultId() || characterRevisions()[0]?.id || "",
    );
    find("#runs").innerHTML = runOptions();
    load();
    await show();
  });
  find("#profile").onchange = load;
  find("#template").onchange = () => {
    t = revision("template");
    find("#import-template").value = "";
    invalidate();
  };
  find("#import-template").onchange = safe(async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    invalidate();
    const parsed = JSON.parse(await file.text());
    if (!parsed || typeof parsed !== "object" || !parsed.graph || !parsed.name)
      throw Error("Expected a workflow template JSON with name and graph.");
    t = parsed;
    toast("Loaded " + t.name + " · save to keep revision");
  });
  host.firstElementChild.oninput = invalidate;
  host.firstElementChild.addEventListener("change", updateBuilderAdvisories);

  const reload = () =>
    mountCharacters(host, {
      station,
      esc,
      toast,
      modal,
      openGallery,
      creatorOnly,
      onNewCharacter,
    });
  find("#save").onclick = safe(async () => {
    const cfg = advancedConfig();
    await post("save", { config: cfg, id: crypto.randomUUID() });
    selectedCharacterKey = characterKey(cfg.profile.name);
    toast("Revision saved. Default is unchanged.");
    await reload();
  });

  function draft(mode = activeTab) {
    if (mode === "quick") {
      const settings = quickConfig();
      const choice = picker.read();
      if (choice) settings.conditioning = choice;
      return settings;
    }
    if (mode === "advanced") {
      const settings = advancedConfig();
      const choice = picker.read();
      if (choice) settings.conditioning = choice;
      return settings;
    }
    // Validation mode
    const savedProfile = revision("profile");
    const seeds = advancedConfig().seeds;
    const controlPreset = find("#val-preset")?.value;
    const controlWardrobe = find("#val-wardrobe")?.value;
    const altWardrobe = find("#val-alt-wardrobe")?.value || null;
    const poseText = find("#val-pose")?.value.trim();
    const expressionText = find("#val-expression")?.value.trim();
    const settingText = find("#val-setting")?.value.trim();
    const settings = characterValidationSuite(savedProfile, t, seeds, {
      controlPreset,
      controlWardrobe,
      altWardrobe,
      ...(poseText ? { poseText } : {}),
      ...(expressionText ? { expressionText } : {}),
      ...(settingText ? { settingText } : {}),
    });
    const choice = picker.read();
    if (choice) settings.conditioning = choice;
    return settings;
  }

  find("#preview-advanced").onclick = safe(() => preview(draft("advanced")));
  find("#validate-identity").onclick = safe(() =>
    preview(draft("validation")),
  );

  async function preview(settings, source) {
    invalidate();
    const revToken = previewRevision;
    const draftMode = settings.validation ? "validation" : activeTab;
    const data = { id: crypto.randomUUID(), config: settings };
    const { plans, resume, warnings } = await post("preview", data);
    if (revToken !== previewRevision) return;
    if (
      source
        ? find("#runs").value !== source
        : JSON.stringify(data.config) !== JSON.stringify(draft(draftMode))
    )
      return;
    const craftWarnings = Array.isArray(warnings)
      ? warnings
      : analyzeCharacterCraft(settings, {
          hasApprovedReference: library.approvals.some(
            (a) => a.profile === Number(find("#profile")?.value),
          ),
        });
    const { warnCount: previewWarnCount } =
      summarizeCraftWarnings(craftWarnings);
    const changed = Object.keys(plans[0].values).filter((k) =>
      plans.some((p) => p.values[k] !== plans[0].values[k]),
    );
    const trial = settings.identityTrial;
    let change = "";
    if (trial?.kind === "reference") {
      change = "Prompts and seeds unchanged.";
    }
    const applied = plans[0].conditioning;
    let blocked = "";
    if (applied && !resume)
      find("#preview-panel").textContent =
        "Checking conditioning requirements…";
    if (applied && !resume) {
      try {
        await post("adapterStatus", {
          mode: applied.mode,
          framing: applied.framing,
          pose: applied.pose?.key,
        });
      } catch (error) {
        blocked = error.message;
      }
      if (revToken !== previewRevision) return;
    }
    find("#preview-panel").innerHTML =
      `<div class="divider"></div><h3>${settings.validation ? "Combined identity check · " : ""}${plans.length} ${plans.length === 1 ? "job" : "jobs"} · ${esc(settings.template.name)}</h3><p style="overflow-wrap:anywhere">${esc(describeConditioning(applied))}</p>${blocked ? `<p class="hint amber" role="alert">${esc(blocked)} Nothing queued.</p>` : ""}${renderCraftList(craftWarnings, { title: "Preflight craft advisories", open: previewWarnCount > 0 })}${source ? `<p>${esc(settings.profile.name)} trial ${esc(settings.identityTrial.variant)} · frozen run ${esc(source.slice(0, 8))}. ${esc(change)} New output paths are used. Builder edits above are not used.</p>` : ""}<p>Varying: ${esc([...changed, ...(data.config.seeds.length > 1 ? ["seed"] : [])].join(", ") || "none")}</p>
 ${plans.map((p, i) => `<details ${i ? "" : "open"}><summary>${p.check ? esc(p.check) + " · " : ""}${esc(p.prefix)}</summary><pre style="white-space:pre-wrap">${esc(p.positive)}\n\nNegative: ${esc(p.negative)}</pre></details>`).join("")}
 <button class="primary" id="start" ${blocked ? "disabled" : ""}>${resume ? "Resume matching run · verify existing images" : "Queue " + plans.length + (plans.length === 1 ? " job" : " jobs")}</button>`;
    find("#start").onclick = safe(async (e) => {
      e.target.disabled = true;
      try {
        if (resume) {
          await post("resume", { id: resume });
          find("#runs").value = resume;
          await show();
          find("#results").scrollIntoView();
        } else {
          await selectRun(await post("start", data));
        }
      } finally {
        e.target.disabled = false;
      }
    });
  }

  async function selectRun(id) {
    invalidate();
    const latest = await request();
    library.runs = latest.runs;
    library.revisions = latest.revisions;
    library.characters = latest.characters;
    library.characterDefaults = latest.characterDefaults;
    chars = charactersList();
    find("#character-select").innerHTML = characterOptions();
    find("#character-select").value = selectedCharacterKey;
    for (const kind of ["profile", "template"]) {
      const select = find("#" + kind),
        selected = select.value;
      select.innerHTML = versions(kind);
      select.value = selected;
    }
    find("#runs").innerHTML = runOptions();
    find("#runs").value = id;
    await show();
    find("#results").scrollIntoView({ block: "start" });
  }

  let refreshTimer;
  async function show() {
    clearTimeout(refreshTimer);
    const id = find("#runs").value;
    if (!id) {
      find("#results").innerHTML =
        '<p class="muted-small">No experiment runs for this character yet.</p>';
      return;
    }
    const [run, references] = await Promise.all([
      request("/" + id),
      request("/references"),
    ]);
    if (!host.isConnected || find("#runs").value !== id) return;
    const summary = library.runs.find((item) => item.id === id);
    if (summary && summary.active !== run.active) {
      summary.active = run.active;
      find("#runs").innerHTML = runOptions();
      find("#runs").value = id;
    }
    if (run.active) {
      const refreshWhenIdle = () => {
        if (!host.isConnected || find("#runs").value !== id) return;
        if (
          find("#results details[open]") ||
          document.querySelector("#modal").open
        ) {
          refreshTimer = setTimeout(refreshWhenIdle, 8000);
          return;
        }
        safe(show)();
      };
      refreshTimer = setTimeout(refreshWhenIdle, 8000);
    }
    const ratings = [
      "Facial resemblance",
      "Hair & silhouette",
      "Proportions",
      "Outfit adherence",
      "Unwanted gear",
    ];
    const leakageKeys = ["Unwanted gear / leakage"];
    const seeds = run.config.seeds;
    const image = (job) => "/api/characters/" + job + "/image";
    find("#results").innerHTML =
      `<p>${run.cells.filter((c) => c.verified).length} / ${run.cells.length} verified · ${run.active ? "Active" : run.cells.every((c) => c.verified) ? "Complete" : "Stopped"} · ${esc(run.error || "")}</p>
 <div class="button-row"><button type="button" id="reuse-run-quick" class="primary">Reuse in Quick Scene</button><button type="button" id="resume">Resume & verify</button><button type="button" id="retry" ${run.active || !run.error ? "disabled" : ""}>Retry stopped cell</button><button type="button" id="fresh">Fresh run</button><button type="button" id="open-run-gallery" class="small quiet">Open run in Gallery →</button><a href="/api/characters/${id}/archive" download>Download ZIP</a></div>
 ${run.config.identityTrial?.controlRun ? `<p>Identity trial · control run ${esc(String(run.config.identityTrial.controlRun).slice(0, 8))}</p>` : ""}
 <p style="overflow-wrap:anywhere">${esc(describeConditioning(run.cells[0]?.plan.conditioning))}</p>
 <div id="benchmark"></div>
 <details><summary>Frozen settings</summary><pre>${esc(JSON.stringify({ profile: run.config.profile, axes: run.config.axes, template: run.config.template.name }, null, 2))}</pre></details>
 <div style="overflow:auto"><table style="width:100%"><thead><tr><th>Variation</th>${seeds.map((s) => `<th>${s}</th>`).join("")}</tr></thead><tbody>
 ${run.cells
   .map((c, i) => {
     const a = c.attempts.at(-1),
       review = c.review || {};
     const variation = describeRunVariation(c.plan);
     return (
       (i % seeds.length
         ? ""
         : `<tr><th>${esc(variation.title)}${variation.details ? `<br><span class="muted-small">${esc(variation.details)}</span>` : ""}</th>`) +
       `<td style="vertical-align:top;min-width:200px">${esc(a?.problem || a?.error || a?.status || "Waiting")} · ${c.attempts.length} attempts
 ${a?.events?.some((e) => e.type === "execution_cached" && e.nodes?.length) ? " · cached nodes" : ""}
 ${
   c.verified
     ? `<img loading="lazy" style="width:100%" src="${image(a.job)}" alt="Result ${i + 1}">
 <div class="button-row"><a href="${image(a.job)}" target="_blank" rel="noopener">Full size</a><button type="button" data-face="${a.job}">Face view</button><button type="button" data-reuse-cell="${i}">Tweak in Quick Scene</button></div>
 <details><summary>Review</summary><form data-review="${i}">${ratings.map((k) => `<label class="field">${k}<select name="${k}">${["", "1", "2", "3", "4", "5", "Unobservable"].map((v) => option(v).replace("<option ", review[k] === v ? "<option selected " : "<option ")).join("")}</select></label>`).join("")}
 ${leakageKeys.map((k) => `<label><input type="checkbox" name="${esc(k)}" ${review[k] ? "checked" : ""}> ${esc(k === "Unwanted gear / leakage" ? k : k + " leakage")}</label><br>`).join("")}<button>Save review</button></form></details>`
     : `<div class="button-row"><button type="button" data-reuse-cell="${i}">Tweak in Quick Scene</button></div>`
 }
 <details><summary>Resolved prompt</summary><p>${esc(c.plan.positive)}</p><p>${esc(c.plan.negative)}</p></details></td>` +
       ((i + 1) % seeds.length ? "" : "</tr>")
     );
   })
   .join("")}</tbody></table></div>`;
    find("#open-run-gallery").onclick = () =>
      openGallery?.({
        collection: run.config.profile.name,
        q: run.id.slice(0, 8),
      });
    const loadBackToQuick = safe(async (cellIdx) => {
      openQuickSceneFromRun({ runId: id, cellIndex: cellIdx });
      await reload();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    find("#reuse-run-quick").onclick = () => loadBackToQuick(null);
    for (const btn of host.querySelectorAll("[data-reuse-cell]")) {
      btn.onclick = () => loadBackToQuick(Number(btn.dataset.reuseCell));
    }
    benchmark({
      root: find("#benchmark"),
      run,
      references,
      post,
      safe,
      esc,
      image,
      toast,
    });
    if (
      !run.active &&
      run.cells.every((c) => c.verified) &&
      !run.config.conditioning &&
      !run.config.identityTrial &&
      !run.config.validation
    ) {
      if (library.evaluationConditioning) {
        const box = document.createElement("details");
        box.innerHTML = `<summary>Compare a conditioning mode with this run</summary>
          <label class="field">Control image<select data-cell>${run.cells.map((c) => option(c.n, c.plan.choice.preset + " · " + c.plan.choice.wardrobe + " · " + c.plan.seed + " · #" + (c.n + 1))).join("")}</select></label>
          <div data-matched-mode></div>
          <button type="button" data-preview>Preview one matched job</button>`;
        find("#benchmark").before(box);
        const trialPicker = modePicker({
          root: box.querySelector("[data-matched-mode]"),
          profileId: run.config.profileId,
          library,
          post,
          station,
          esc,
          safe,
          invalidate,
          matched: true,
        });
        box.querySelector("[data-cell]").onchange = invalidate;
        box.querySelector("[data-preview]").onclick = safe(async () => {
          const cell = run.cells[Number(box.querySelector("[data-cell]").value)];
          const { profileId, templateId, ...settings } = structuredClone(
            run.config,
          );
          settings.seeds = [cell.plan.seed];
          settings.axes = Object.fromEntries(
            Object.entries(cell.plan.choice).map(([key, value]) => [
              key,
              [value],
            ]),
          );
          const choice = trialPicker.read();
          settings.identityTrial = {
            kind: "reference",
            variant: modes[choice.mode].label + " · " + choice.guidance,
            controlRun: id,
            ...choice,
          };
          await preview(settings, id);
          find("#preview-panel").scrollIntoView();
        });
      }
    }
    find("#resume").onclick = safe(async () => {
      await post("resume", { id });
      await show();
    });
    find("#retry").onclick = safe(async () => {
      await post("retry", { id });
      await show();
    });
    find("#fresh").onclick = safe(async () => {
      if (confirm("Queue the frozen matrix again under a new path?")) {
        await selectRun(await post("fresh", { id }));
      }
    });
    for (const button of host.querySelectorAll("[data-face]"))
      button.onclick = () => {
        modal(
          `<p>Scroll to inspect at native resolution.</p><div id="crop" style="overflow:auto;height:55vh"><img style="max-width:none;width:auto" src="${image(button.dataset.face)}"></div>`,
          { title: "Inspect face crop" },
        );
        const crop = document.querySelector("#crop");
        crop.firstChild.onload = () =>
          (crop.scrollLeft = (crop.scrollWidth - crop.clientWidth) / 2);
      };
    for (const form of host.querySelectorAll("[data-review]"))
      form.onsubmit = safe(async (e) => {
        e.preventDefault();
        await post("review", {
          id,
          n: Number(form.dataset.review),
          review: Object.fromEntries(new FormData(form)),
        });
        toast("Review saved");
      });
  }
  find("#runs").onchange = safe(async () => {
    invalidate();
    await show();
  });
  find("#refresh").onclick = safe(show);
  await safe(show)();
}
