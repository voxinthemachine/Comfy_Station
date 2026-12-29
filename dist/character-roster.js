import {
  STYLE_PRESETS,
  getStylePreset,
  compileCharacterProfile,
  buildCharacterRosterCards,
} from "./creator-prompt.mjs";
import {
  analyzeCharacterCraft,
  summarizeCraftWarnings,
} from "./character-craft.mjs";
import { openSceneLibraryPicker } from "./scene-picker.js";

const characterKey = (name) => String(name ?? "").trim().toLowerCase();

function renderWizardAdvisories(advisories, esc) {
  const list = Array.isArray(advisories) ? advisories : [];
  if (!list.length) return "";
  const { warnCount, tipCount } = summarizeCraftWarnings(list);
  const parts = [];
  if (warnCount) parts.push(`${warnCount} warning${warnCount === 1 ? "" : "s"}`);
  if (tipCount) parts.push(`${tipCount} tip${tipCount === 1 ? "" : "s"}`);
  return `<details class="craft-advisories" ${warnCount ? "open" : ""}>
    <summary><span class="craft-summary-title">Character tips</span> <span class="pill ${warnCount ? "amber" : ""}">${esc(parts.join(" · "))}</span> <span class="muted-small">Optional guidance · never blocks creation</span></summary>
    <ul class="craft-list">${list
      .map(
        (item) =>
          `<li class="craft-item craft-${esc(item.severity)}" data-craft-id="${esc(item.id)}"><span class="pill ${item.severity === "warn" ? "amber" : ""}">${item.severity === "warn" ? "Warning" : "Tip"}</span><div><strong>${esc(item.title)}</strong><p>${esc(item.detail)}</p></div></li>`,
      )
      .join("")}</ul>
  </details>`;
}

export async function openCharacterWizard({
  station,
  esc,
  modal,
  toast,
  library: initialLibrary = null,
  onCreated,
}) {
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

  const library = initialLibrary || (await request());
  const cards = buildCharacterRosterCards(library, []);
  const templateRev = library.revisions.find((r) => r.kind === "template");
  if (!templateRev?.value) {
    toast("No workflow template available yet. Add one in Power Mode first.");
    return;
  }
  const activeTemplate = structuredClone(templateRev.value);
  const existingKeys = new Set(cards.map((c) => c.key));

  modal(`<section class="wizard-shell" id="character-wizard">
    <div class="wizard-head">
      <p class="muted-small">Describe your character in plain English — Comfy Station builds the structured prompt and negative guards automatically.</p>
      <ol class="wizard-steps" aria-label="Creation steps">
        <li data-wstep="1" class="active"><span>1</span> Basics &amp; Style</li>
        <li data-wstep="2"><span>2</span> Appearance</li>
        <li data-wstep="3"><span>3</span> Outfit &amp; Setting</li>
      </ol>
    </div>

    <form id="wizard-form" novalidate>
      <div class="wizard-pane" data-wpane="1">
        <div class="fields">
          <div class="field full">
            <label for="wiz-name">Character Name</label>
            <input id="wiz-name" required maxlength="80" placeholder="e.g. Silver Ranger, Aria, Captain Ren">
            <small>Used to organize scenes and automatically tag this character's images in Gallery.</small>
          </div>
          <div class="field full">
            <span class="field-label">Art Style</span>
            <div class="style-preset-grid" role="radiogroup" aria-label="Art style">
              ${STYLE_PRESETS.map(
                (p, idx) => `<label class="style-preset-card">
                  <input type="radio" name="stylePreset" value="${esc(p.id)}" ${idx === 0 ? "checked" : ""}>
                  <strong>${esc(p.label)}</strong>
                  <span>${esc(p.tagline)}</span>
                </label>`,
              ).join("")}
            </div>
          </div>
          <div class="field full" id="wiz-custom-style-wrap">
            <label for="wiz-style-text">Style Description (editable)</label>
            <textarea id="wiz-style-text" rows="2" placeholder="Describe the visual medium, linework, and shading.">${esc(STYLE_PRESETS[0].prompt)}</textarea>
            <small>Pre-filled from your selected style. Keep world/background themes in Step 3 so this character works in any setting.</small>
          </div>
        </div>
      </div>

      <div class="wizard-pane" data-wpane="2" hidden>
        <p class="hint" style="margin-top:0">Describe permanent features that stay consistent across every scene. Leave outfits and held items for Step 3.</p>
        <div class="fields">
          <div class="field full">
            <label for="wiz-who">Who are they? (Age, role, build)</label>
            <input id="wiz-who" placeholder="e.g. Adult female scout in her late twenties, tall athletic build">
          </div>
          <div class="field">
            <label for="wiz-face">Face &amp; Eyes</label>
            <textarea id="wiz-face" rows="2" placeholder="e.g. Warm tan skin, amber almond eyes, soft arched brows, defined jawline"></textarea>
          </div>
          <div class="field">
            <label for="wiz-hair">Hair</label>
            <textarea id="wiz-hair" rows="2" placeholder="e.g. Shoulder-length wavy dark hair with a small silver hairclip"></textarea>
          </div>
          <div class="field">
            <label for="wiz-features">Signature Features (optional)</label>
            <textarea id="wiz-features" rows="2" placeholder="e.g. Light freckles across the cheeks, small crescent birthmark, silver earring"></textarea>
          </div>
          <div class="field">
            <label for="wiz-avoid">Always Avoid (optional)</label>
            <textarea id="wiz-avoid" rows="2" placeholder="e.g. glasses, beard, hats, heavy armor"></textarea>
            <small>Automatically added to the negative prompt so ComfyUI avoids these traits.</small>
          </div>
          <div id="wiz-craft-box" class="full" aria-live="polite"></div>
        </div>
      </div>

      <div class="wizard-pane" data-wpane="3" hidden>
        <div class="fields">
          <div class="field full">
            <div class="field-heading">
              <label for="wiz-w01">Starter Outfit (W01)</label>
              <button type="button" id="wiz-browse-w01" class="link-btn">Browse…</button>
            </div>
            <textarea id="wiz-w01" rows="2" placeholder="e.g. Tailored navy travel jacket, cream linen shirt, dark trousers, leather boots">Practical travel tunic, dark fitted trousers, leather belt and tall boots.</textarea>
          </div>
          <div class="field full">
            <div class="field-heading">
              <label for="wiz-w02">Second Outfit (W02, optional)</label>
              <button type="button" id="wiz-browse-w02" class="link-btn">Browse…</button>
            </div>
            <textarea id="wiz-w02" rows="2" placeholder="Optional contrasting look, e.g. Casual charcoal knit sweater, dark pants, ankle boots"></textarea>
            <small>Adding a second outfit lets you swap looks immediately in Create.</small>
          </div>
          <div class="field">
            <div class="field-heading">
              <label for="wiz-setting">Favorite Setting / Background</label>
              <button type="button" id="wiz-browse-setting" class="link-btn">Browse…</button>
            </div>
            <textarea id="wiz-setting" rows="2" placeholder="e.g. Sunlit stone courtyard with blooming trees">Quiet sunlit courtyard with soft stone architecture in the background.</textarea>
          </div>
          <div class="field">
            <div class="field-heading">
              <label for="wiz-props">Default Held Items / Props (optional)</label>
              <button type="button" id="wiz-browse-props" class="link-btn">Browse…</button>
            </div>
            <textarea id="wiz-props" rows="2" placeholder="Leave blank for empty hands, or describe carried gear"></textarea>
          </div>
        </div>
        <details id="wiz-compiled-preview" class="section-space">
          <summary>Inspect compiled prompt</summary>
          <pre id="wiz-compiled-body"></pre>
        </details>
      </div>

      <p id="wiz-error" class="hint amber" role="alert" hidden></p>

      <div class="button-row wizard-footer">
        <button type="button" id="wiz-back" hidden>← Back</button>
        <button type="button" id="wiz-next" class="primary">Next →</button>
        <button type="submit" id="wiz-submit" class="primary" hidden>Create Character</button>
      </div>
    </form>
  </section>`, { title: "Create a Character", dismissOnBackdrop: false });

  const root = document.querySelector("#character-wizard");
  const form = root.querySelector("#wizard-form");
  const errEl = root.querySelector("#wiz-error");
  const backBtn = root.querySelector("#wiz-back");
  const nextBtn = root.querySelector("#wiz-next");
  const submitBtn = root.querySelector("#wiz-submit");
  const styleText = root.querySelector("#wiz-style-text");
  const craftBox = root.querySelector("#wiz-craft-box");
  const compiledBody = root.querySelector("#wiz-compiled-body");

  let step = 1;

  function collectInput() {
    const selectedStyle =
      form.querySelector('input[name="stylePreset"]:checked')?.value ||
      "anime_2d";
    return {
      name: root.querySelector("#wiz-name").value,
      stylePreset: selectedStyle,
      customStyle: styleText.value,
      who: root.querySelector("#wiz-who").value,
      face: root.querySelector("#wiz-face").value,
      hair: root.querySelector("#wiz-hair").value,
      features: root.querySelector("#wiz-features").value,
      avoid: root.querySelector("#wiz-avoid").value,
      wardrobe: root.querySelector("#wiz-w01").value,
      secondWardrobe: root.querySelector("#wiz-w02").value,
      setting: root.querySelector("#wiz-setting").value,
      props: root.querySelector("#wiz-props").value,
    };
  }

  function refreshLiveDiagnostics() {
    const data = collectInput();
    try {
      const candidate = compileCharacterProfile({
        ...data,
        name: data.name.trim() || "Preview Character",
        wardrobe: data.wardrobe.trim() || "Simple travel outfit.",
        setting: data.setting.trim() || "Quiet courtyard.",
        who:
          data.who.trim() ||
          data.face.trim() ||
          data.hair.trim()
            ? data.who
            : "Adult traveler",
      });
      const advisories = analyzeCharacterCraft(
        { profile: candidate, template: activeTemplate },
        { hasApprovedReference: false },
      );
      craftBox.innerHTML = renderWizardAdvisories(advisories, esc);
      compiledBody.textContent =
        "Identity:\n" +
        candidate.identity +
        "\n\nStyle:\n" +
        candidate.style +
        "\n\nNegative prompt (auto-guarded):\n" +
        candidate.negative;
    } catch {
      compiledBody.textContent =
        "Fill in the character details above to preview the compiled prompt.";
    }
  }

  function showStep(nextStep) {
    step = nextStep;
    errEl.hidden = true;
    root.querySelectorAll("[data-wpane]").forEach((pane) => {
      pane.hidden = Number(pane.dataset.wpane) !== step;
    });
    root.querySelectorAll("[data-wstep]").forEach((li) => {
      const n = Number(li.dataset.wstep);
      li.classList.toggle("active", n === step);
      li.classList.toggle("done", n < step);
    });
    backBtn.hidden = step === 1;
    nextBtn.hidden = step === 3;
    submitBtn.hidden = step !== 3;
    refreshLiveDiagnostics();
  }

  function validateStep(n) {
    const data = collectInput();
    if (n === 1) {
      const name = data.name.trim();
      if (!name) return "Enter a character name.";
      if (existingKeys.has(characterKey(name)))
        return `A character named "${name}" already exists.`;
      if (!data.customStyle.trim())
        return "Choose an art style or enter a style description.";
    }
    if (n === 2) {
      if (!data.who.trim() && !data.face.trim() && !data.hair.trim()) {
        return "Describe at least basic appearance details (who they are, face, or hair).";
      }
    }
    if (n === 3) {
      if (!data.wardrobe.trim()) return "Describe a starter outfit (W01).";
      if (!data.setting.trim()) return "Describe a favorite setting / background.";
    }
    return "";
  }

  form.querySelectorAll('input[name="stylePreset"]').forEach((radio) => {
    radio.onchange = () => {
      const preset = getStylePreset(radio.value);
      if (preset.id !== "custom") {
        styleText.value = preset.prompt;
      } else {
        styleText.focus();
      }
      refreshLiveDiagnostics();
    };
  });

  form.addEventListener("input", () => {
    errEl.hidden = true;
    refreshLiveDiagnostics();
  });

  backBtn.onclick = () => showStep(Math.max(1, step - 1));
  nextBtn.onclick = () => {
    const err = validateStep(step);
    if (err) {
      errEl.textContent = err;
      errEl.hidden = false;
      return;
    }
    showStep(Math.min(3, step + 1));
  };

  // Stacked Scene Library pickers for Step 3 (never closes #modal)
  const bindWizardPicker = (btnSel, inputSel, slot, title) => {
    const btn = root.querySelector(btnSel);
    const input = root.querySelector(inputSel);
    if (!btn || !input) return;
    btn.onclick = () => {
      openSceneLibraryPicker({
        slot,
        title,
        allowAppend: false,
        currentValue: input.value,
        esc,
        onApply: (item) => {
          input.value = item.prompt;
          errEl.hidden = true;
          refreshLiveDiagnostics();
        },
      });
    };
  };
  bindWizardPicker("#wiz-browse-w01", "#wiz-w01", "wardrobe", "Choose Starter Outfit (W01)");
  bindWizardPicker("#wiz-browse-w02", "#wiz-w02", "wardrobe", "Choose Second Outfit (W02)");
  bindWizardPicker("#wiz-browse-setting", "#wiz-setting", "setting", "Choose Favorite Setting");
  bindWizardPicker("#wiz-browse-props", "#wiz-props", "props", "Choose Default Held Items / Props");

  form.onsubmit = async (e) => {
    e.preventDefault();
    errEl.hidden = true;
    for (const s of [1, 2, 3]) {
      const err = validateStep(s);
      if (err) {
        showStep(s);
        errEl.textContent = err;
        errEl.hidden = false;
        return;
      }
    }
    submitBtn.disabled = true;
    try {
      const profile = compileCharacterProfile(collectInput());
      const firstPreset = Object.keys(profile.presets)[0];
      const firstWardrobe = Object.keys(profile.wardrobes)[0];
      await request("", {
        op: "save",
        id: crypto.randomUUID(),
        config: {
          profile,
          template: activeTemplate,
          axes: {
            preset: [firstPreset],
            neutral: [true],
            wardrobe: [firstWardrobe],
          },
          seeds: [...profile.seeds],
        },
      });
      document.querySelector("#modal")?.close();
      toast(`Character “${profile.name}” created.`);
      await onCreated?.(characterKey(profile.name), profile.name);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    } finally {
      if (submitBtn.isConnected) submitBtn.disabled = false;
    }
  };

  showStep(1);
  root.querySelector("#wiz-name")?.focus();
}

export async function mountCharacterRoster(
  host,
  {
    station,
    esc,
    toast,
    modal,
    onCreateScene,
    onOpenGallery,
    onOpenPower,
  },
) {
  const request = async (path = "") => (await station("characters" + path)).json();
  let library, references;
  try {
    [library, references] = await Promise.all([
      request(),
      request("/references").catch(() => []),
    ]);
  } catch {
    host.innerHTML = `<section class="card card-body"><p class="hint amber">Connect to Station to load your characters.</p></section>`;
    return;
  }
  if (!host.isConnected) return;

  const allCards = buildCharacterRosterCards(library, references);
  let query = "";

  function renderCards() {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? allCards.filter(
          (c) =>
            c.name.toLowerCase().includes(q) ||
            c.identitySnippet.toLowerCase().includes(q) ||
            c.settingSnippet.toLowerCase().includes(q),
        )
      : allCards;

    const grid = host.querySelector("#roster-grid");
    if (!grid) return;
    if (!filtered.length) {
      grid.innerHTML = `<div class="gallery-empty" style="grid-column:1/-1"><div class="empty"><h3>${allCards.length ? "No matching characters" : "No characters yet"}</h3><p>${allCards.length ? "Try a different search term." : "Create your first character with the guided builder, then place them in any outfit, pose, and setting."}</p><button type="button" class="primary" data-roster-new>+ Create Character</button></div></div>`;
      grid
        .querySelector("[data-roster-new]")
        ?.addEventListener("click", launchWizard);
      return;
    }

    grid.innerHTML = filtered
      .map(
        (c) => `<article class="card roster-card" data-char-card="${esc(c.key)}">
          <div class="roster-portrait ${c.portraitUrl ? "" : "roster-monogram"}">
            ${
              c.portraitUrl
                ? `<img loading="lazy" src="${esc(c.portraitUrl)}" alt="${esc(c.name)}">`
                : `<span aria-hidden="true">${esc(c.initials)}</span>`
            }
            <span class="pill ${c.portraitKind === "approved" ? "green" : ""} roster-badge">${
              c.portraitKind === "approved"
                ? "Approved portrait"
                : c.portraitKind === "latest"
                  ? "Latest render"
                  : "New character"
            }</span>
          </div>
          <div class="roster-body">
            <div class="roster-title-row">
              <h3>${esc(c.name)}</h3>
              <span class="muted-small">${c.wardrobeCount} outfit${c.wardrobeCount === 1 ? "" : "s"} · ${c.runCount} run${c.runCount === 1 ? "" : "s"}</span>
            </div>
            <p class="roster-desc">${esc(c.identitySnippet)}</p>
            ${c.settingSnippet ? `<p class="roster-meta"><strong>Default setting:</strong> ${esc(c.settingSnippet)}</p>` : ""}
            <div class="tag-list">
              ${c.wardrobeKeys
                .slice(0, 4)
                .map((k) => `<span class="tag-chip">${esc(k)}</span>`)
                .join("")}
              ${c.wardrobeKeys.length > 4 ? `<span class="tag-chip more">+${c.wardrobeKeys.length - 4}</span>` : ""}
            </div>
            <div class="button-row roster-actions">
              <button type="button" class="primary" data-roster-scene="${esc(c.key)}">Create scene →</button>
              <button type="button" class="small" data-roster-gallery="${esc(c.name)}">Gallery</button>
              <button type="button" class="small quiet" data-roster-power="${esc(c.key)}">Power editor</button>
            </div>
          </div>
        </article>`,
      )
      .join("");

    grid.querySelectorAll("[data-roster-scene]").forEach((btn) => {
      btn.onclick = () => onCreateScene?.(btn.dataset.rosterScene);
    });
    grid.querySelectorAll("[data-roster-gallery]").forEach((btn) => {
      btn.onclick = () => onOpenGallery?.({ collection: btn.dataset.rosterGallery });
    });
    grid.querySelectorAll("[data-roster-power]").forEach((btn) => {
      btn.onclick = () => onOpenPower?.(btn.dataset.rosterPower);
    });
  }

  const launchWizard = () =>
    openCharacterWizard({
      station,
      esc,
      modal,
      toast,
      library,
      onCreated: async () => {
        await mountCharacterRoster(host, {
          station,
          esc,
          toast,
          modal,
          onCreateScene,
          onOpenGallery,
          onOpenPower,
        });
      },
    });

  host.innerHTML = `<div class="roster-toolbar">
    <div class="roster-search-wrap" ${allCards.length < 2 ? "hidden" : ""}>
      <input id="roster-search" type="search" placeholder="Search characters by name, look, or setting…" aria-label="Search characters">
    </div>
    <button type="button" id="roster-new-character" class="primary">+ Create Character</button>
  </div>
  <div id="roster-grid" class="roster-grid"></div>`;

  host.querySelector("#roster-new-character").onclick = launchWizard;
  const searchEl = host.querySelector("#roster-search");
  if (searchEl) {
    searchEl.oninput = (e) => {
      query = e.target.value;
      renderCards();
    };
  }
  renderCards();
}
