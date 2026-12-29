// Reusable stacked picker dialog for the shared Scene Library & Holiday Packs.
// Uses its own top-layer <dialog id="scene-library-dialog"> so it stacks cleanly
// on top of the app's primary #modal (for example, inside the Character Wizard)
// without resetting underlying form state.

import {
  SCENE_SLOTS,
  listSceneCategories,
  filterSceneItems,
  listHolidayPacks,
  getHolidayPack,
} from "./scene-library.mjs";

const defaultEsc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

function ensureDialog() {
  let dlg = document.querySelector("#scene-library-dialog");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "scene-library-dialog";
    dlg.className = "scene-library-dialog";
    dlg.setAttribute("aria-modal", "true");
    dlg.addEventListener("cancel", (e) => {
      e.preventDefault();
      e.stopPropagation();
      dlg.close();
    });
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) {
        e.stopPropagation();
        dlg.close();
      }
    });
    document.body.appendChild(dlg);
  }
  return dlg;
}

function itemBadges(item, esc) {
  const pills = [`<span class="pill">${esc(item.category)}</span>`];
  if (item.meta?.airborne) {
    pills.push(`<span class="pill amber">Airborne</span>`);
  }
  if (item.meta?.twoHanded) {
    pills.push(`<span class="pill">Two-handed</span>`);
  }
  return pills.join(" ");
}

/**
 * Open the searchable Scene Library picker for a given slot.
 */
export function openSceneLibraryPicker({
  slot,
  title,
  allowAppend = false,
  currentValue = "",
  esc = defaultEsc,
  onApply,
  onAppend,
}) {
  const meta = SCENE_SLOTS[slot];
  if (!meta) throw Error("Unknown scene library slot: " + slot);

  const dlg = ensureDialog();
  const categories = ["All", ...listSceneCategories(slot)];
  let activeCategory = "All";
  let query = "";
  let addedCount = 0;

  const heading = title || `Browse ${meta.label}`;
  const currentLines = new Set(
    String(currentValue ?? "")
      .split(/\r?\n/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );

  dlg.innerHTML = `<div class="scene-lib-shell">
    <div class="scene-lib-head">
      <div>
        <h3>${esc(heading)}</h3>
        <p class="muted-small">${esc(meta.description)}</p>
      </div>
      <button type="button" id="sl-close" class="quiet small" aria-label="Close library">Close</button>
    </div>

    <div class="scene-lib-tools">
      <input id="sl-search" type="search" placeholder="Search ${esc(meta.shortLabel.toLowerCase())} presets…" aria-label="Search presets">
      <span id="sl-count" class="muted-small"></span>
    </div>

    <div class="choice-pills compact-pills scene-lib-cats" role="tablist" aria-label="Filter by category">
      ${categories
        .map(
          (cat) =>
            `<button type="button" role="tab" class="choice-pill small ${cat === activeCategory ? "active" : ""}" data-sl-cat="${esc(cat)}" aria-selected="${cat === activeCategory}">${esc(cat)}</button>`,
        )
        .join("")}
    </div>

    <div id="sl-status" class="scene-lib-status" aria-live="polite" hidden></div>

    <div id="sl-grid" class="scene-lib-grid"></div>

    ${
      allowAppend
        ? `<div class="scene-lib-footer">
            <span class="muted-small">Click <strong>Use</strong> to replace, or <strong>+ Add variation</strong> to batch multiple options.</span>
            <button type="button" id="sl-done" class="primary small">Done</button>
          </div>`
        : ""
    }
  </div>`;

  const gridEl = dlg.querySelector("#sl-grid");
  const countEl = dlg.querySelector("#sl-count");
  const statusEl = dlg.querySelector("#sl-status");
  const searchEl = dlg.querySelector("#sl-search");

  function renderItems() {
    const items = filterSceneItems(slot, { category: activeCategory, query });
    countEl.textContent = `${items.length} preset${items.length === 1 ? "" : "s"}`;
    if (!items.length) {
      gridEl.innerHTML = `<div class="scene-lib-empty"><p class="muted-small">No matching presets. Try clearing your search or choosing All categories.</p></div>`;
      return;
    }
    gridEl.innerHTML = items
      .map((item) => {
        const isAdded = currentLines.has(item.prompt.trim().toLowerCase());
        return `<article class="scene-lib-card" data-sl-item="${esc(item.id)}">
          <div class="scene-lib-card-head">
            <strong>${esc(item.label)}</strong>
            <span class="scene-lib-badges">${itemBadges(item, esc)}</span>
          </div>
          <p class="scene-lib-prompt">${esc(item.prompt)}</p>
          <div class="scene-lib-actions">
            <button type="button" class="small primary" data-sl-use="${esc(item.id)}">Use</button>
            ${
              allowAppend
                ? `<button type="button" class="small" data-sl-append="${esc(item.id)}">${isAdded ? "Added" : "+ Add variation"}</button>`
                : ""
            }
          </div>
        </article>`;
      })
      .join("");

    gridEl.querySelectorAll("[data-sl-use]").forEach((btn) => {
      btn.onclick = () => {
        const item = items.find((i) => i.id === btn.dataset.slUse);
        if (!item) return;
        onApply?.(item);
        dlg.close();
      };
    });

    if (allowAppend) {
      gridEl.querySelectorAll("[data-sl-append]").forEach((btn) => {
        btn.onclick = () => {
          const item = items.find((i) => i.id === btn.dataset.slAppend);
          if (!item) return;
          onAppend?.(item);
          currentLines.add(item.prompt.trim().toLowerCase());
          addedCount += 1;
          statusEl.hidden = false;
          statusEl.textContent = `Added “${item.label}” (${addedCount} variation${addedCount === 1 ? "" : "s"} added).`;
          btn.textContent = "Added";
        };
      });
    }
  }

  dlg.querySelector("#sl-close").onclick = () => dlg.close();
  const doneBtn = dlg.querySelector("#sl-done");
  if (doneBtn) doneBtn.onclick = () => dlg.close();

  dlg.querySelectorAll("[data-sl-cat]").forEach((btn) => {
    btn.onclick = () => {
      activeCategory = btn.dataset.slCat;
      dlg.querySelectorAll("[data-sl-cat]").forEach((b) => {
        const active = b.dataset.slCat === activeCategory;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", String(active));
      });
      renderItems();
    };
  });

  searchEl.oninput = (e) => {
    query = e.target.value;
    renderItems();
  };

  renderItems();
  if (!dlg.open) dlg.showModal();
  searchEl.focus();
}

/**
 * Open the coordinated Holiday & Seasonal Scene Packs picker dialog.
 */
export function openHolidayPackPicker({
  esc = defaultEsc,
  hasStyleWorldBias = false,
  currentOutfitLabel = "current outfit",
  onApplyPack,
}) {
  const packs = listHolidayPacks();
  if (!packs.length) return;

  const dlg = ensureDialog();
  let selectedPackId = packs[0].id;
  let outfitVariantIndex = 0;

  const slotState = {
    applyOutfit: true,
    applySetting: true,
    applyProps: true,
    applyLighting: true,
    applyPose: false,
    applyExpression: false,
    neutralizeStyleBias: Boolean(hasStyleWorldBias),
  };

  dlg.innerHTML = `<div class="scene-lib-shell">
    <div class="scene-lib-head">
      <div>
        <h3>Holiday &amp; Seasonal Scene Packs</h3>
        <p class="muted-small">Apply a coordinated seasonal look in one click, or uncheck any slot to keep your character's own outfit, pose, or lighting.</p>
      </div>
      <button type="button" id="sl-close" class="quiet small" aria-label="Close holiday packs">Close</button>
    </div>

    <div class="holiday-pack-layout">
      <div class="holiday-pack-list" role="listbox" aria-label="Holiday packs">
        ${packs
          .map(
            (p) => `<button type="button" class="holiday-pack-item ${p.id === selectedPackId ? "active" : ""}" data-hp-select="${esc(p.id)}" role="option" aria-selected="${p.id === selectedPackId}">
              <span class="pill">${esc(p.season)}</span>
              <strong>${esc(p.label)}</strong>
              <small>${esc(p.tagline)}</small>
            </button>`,
          )
          .join("")}
      </div>

      <div class="holiday-pack-detail" id="hp-detail"></div>
    </div>

    <div class="scene-lib-footer">
      <span id="hp-summary" class="muted-small"></span>
      <div class="button-row" style="margin:0">
        <button type="button" id="hp-cancel" class="quiet small">Cancel</button>
        <button type="button" id="hp-apply-btn" class="primary small">Apply pack</button>
      </div>
    </div>
  </div>`;

  const detailEl = dlg.querySelector("#hp-detail");
  const summaryEl = dlg.querySelector("#hp-summary");
  const applyBtn = dlg.querySelector("#hp-apply-btn");

  function selectedSlotNames() {
    const names = [];
    if (slotState.applyOutfit) names.push("outfit");
    if (slotState.applySetting) names.push("setting");
    if (slotState.applyProps) names.push("props");
    if (slotState.applyLighting) names.push("lighting");
    if (slotState.applyPose) names.push("pose");
    if (slotState.applyExpression) names.push("expression");
    return names;
  }

  function syncSummary() {
    const names = selectedSlotNames();
    summaryEl.textContent = names.length
      ? `Will apply: ${names.join(", ")}.`
      : "Select at least one slot to apply.";
    applyBtn.disabled = names.length === 0;
  }

  function renderDetail() {
    const pack = getHolidayPack(selectedPackId) || packs[0];
    if (outfitVariantIndex >= pack.outfits.length) outfitVariantIndex = 0;
    const outfit = pack.outfits[outfitVariantIndex];

    detailEl.innerHTML = `<div class="holiday-detail-head">
        <div>
          <span class="pill purple">${esc(pack.season)}</span>
          <h4>${esc(pack.label)}</h4>
        </div>
        <p class="muted-small">${esc(pack.tagline)}</p>
      </div>

      <div class="holiday-slot-grid">
        <div class="holiday-slot-card ${slotState.applyOutfit ? "enabled" : ""}">
          <label class="holiday-slot-check">
            <input type="checkbox" id="hp-apply-outfit" ${slotState.applyOutfit ? "checked" : ""}>
            <strong>Outfit / Wardrobe</strong>
          </label>
          <div class="choice-pills compact-pills" style="margin:8px 0">
            ${pack.outfits
              .map(
                (v, idx) =>
                  `<button type="button" class="choice-pill small ${idx === outfitVariantIndex ? "active" : ""}" data-hp-variant="${idx}" ${slotState.applyOutfit ? "" : "disabled"}>${esc(v.label)}</button>`,
              )
              .join("")}
          </div>
          <p class="muted-small">${
            slotState.applyOutfit
              ? esc(outfit.prompt)
              : `Keeping ${esc(currentOutfitLabel || "current outfit")}.`
          }</p>
        </div>

        <label class="holiday-slot-card ${slotState.applySetting ? "enabled" : ""}">
          <span class="holiday-slot-check">
            <input type="checkbox" id="hp-apply-setting" ${slotState.applySetting ? "checked" : ""}>
            <strong>Setting &amp; Background</strong>
          </span>
          <p class="muted-small">${esc(pack.setting)}</p>
        </label>

        <label class="holiday-slot-card ${slotState.applyProps ? "enabled" : ""}">
          <span class="holiday-slot-check">
            <input type="checkbox" id="hp-apply-props" ${slotState.applyProps ? "checked" : ""}>
            <strong>Held Items &amp; Props</strong>
          </span>
          <p class="muted-small">${esc(pack.props)}</p>
        </label>

        <label class="holiday-slot-card ${slotState.applyLighting ? "enabled" : ""}">
          <span class="holiday-slot-check">
            <input type="checkbox" id="hp-apply-lighting" ${slotState.applyLighting ? "checked" : ""}>
            <strong>Lighting &amp; Mood</strong>
          </span>
          <p class="muted-small">${esc(pack.lighting)}</p>
        </label>

        <label class="holiday-slot-card ${slotState.applyPose ? "enabled" : ""}">
          <span class="holiday-slot-check">
            <input type="checkbox" id="hp-apply-pose" ${slotState.applyPose ? "checked" : ""}>
            <strong>Pose &amp; Action <span class="pill">Optional</span></strong>
          </span>
          <p class="muted-small">${esc(pack.pose)}</p>
        </label>

        <label class="holiday-slot-card ${slotState.applyExpression ? "enabled" : ""}">
          <span class="holiday-slot-check">
            <input type="checkbox" id="hp-apply-expression" ${slotState.applyExpression ? "checked" : ""}>
            <strong>Facial Expression <span class="pill">Optional</span></strong>
          </span>
          <p class="muted-small">${esc(pack.expression)}</p>
        </label>
      </div>

      ${
        hasStyleWorldBias
          ? `<label class="check-row creator-style-toggle" style="margin-top:12px">
              <input type="checkbox" id="hp-neutralize-style" ${slotState.neutralizeStyleBias ? "checked" : ""}>
              <span>Neutralize world/background tone in art style<small>Recommended so seasonal settings render accurately without medieval/default bias.</small></span>
            </label>`
          : ""
      }`;

    detailEl.querySelectorAll("[data-hp-variant]").forEach((btn) => {
      btn.onclick = () => {
        outfitVariantIndex = Number(btn.dataset.hpVariant) || 0;
        renderDetail();
      };
    });

    const bindCheck = (sel, key) => {
      const el = detailEl.querySelector(sel);
      if (!el) return;
      el.onchange = (e) => {
        slotState[key] = e.target.checked;
        renderDetail();
      };
    };
    bindCheck("#hp-apply-outfit", "applyOutfit");
    bindCheck("#hp-apply-setting", "applySetting");
    bindCheck("#hp-apply-props", "applyProps");
    bindCheck("#hp-apply-lighting", "applyLighting");
    bindCheck("#hp-apply-pose", "applyPose");
    bindCheck("#hp-apply-expression", "applyExpression");
    const neutEl = detailEl.querySelector("#hp-neutralize-style");
    if (neutEl) {
      neutEl.onchange = (e) => {
        slotState.neutralizeStyleBias = e.target.checked;
      };
    }

    syncSummary();
  }

  dlg.querySelectorAll("[data-hp-select]").forEach((btn) => {
    btn.onclick = () => {
      selectedPackId = btn.dataset.hpSelect;
      outfitVariantIndex = 0;
      dlg.querySelectorAll("[data-hp-select]").forEach((b) => {
        const active = b.dataset.hpSelect === selectedPackId;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", String(active));
      });
      renderDetail();
    };
  });

  dlg.querySelector("#sl-close").onclick = () => dlg.close();
  dlg.querySelector("#hp-cancel").onclick = () => dlg.close();
  applyBtn.onclick = () => {
    const pack = getHolidayPack(selectedPackId);
    if (!pack || !selectedSlotNames().length) return;
    onApplyPack?.({
      pack,
      options: {
        outfitVariantIndex,
        ...slotState,
      },
    });
    dlg.close();
  };

  renderDetail();
  if (!dlg.open) dlg.showModal();
}
