import { studioValues, compareMetadata } from "./recipe.mjs";
import {
  MAX_COMPARE,
  MIN_COMPARE,
  ZOOM_PRESETS,
  compareLabel,
  compareSheetLayout,
  createCompareState,
  nativeZoomFor,
  panCompareState,
  paneTransform,
  resetCompareState,
  visibleSourceRect,
  zoomCompareState,
} from "./compare.mjs";
import { useSettings } from "./studio.js";
import { extractFreeformDraft } from "./creator-prompt.mjs";

const selection = new Map();
const filters = {
  q: "",
  folder: "",
  collections: [],
  favorite: false,
  from: "",
  to: "",
  offset: 0,
};
let latestId, pairFolder;
export function openLibrary(q, folder = "") {
  openLatest(undefined);
  filters.q = q;
  filters.folder = folder;
  pairFolder = folder;
  if (folder) selection.clear();
}
export function openLibraryCollection(collection, q = "") {
  openLatest(undefined);
  filters.collections = collection ? [String(collection).trim()] : [];
  filters.q = String(q || "");
  selection.clear();
}
export function openLatest(id) {
  latestId = id;
  pairFolder = null;
  Object.assign(filters, {
    q: "",
    folder: "",
    collections: [],
    favorite: false,
    from: "",
    to: "",
    offset: 0,
  });
}
const MAX_SELECTION = 50;
const MAX_COLLECTIONS = 20;
const rowCollections = (row) =>
  Array.isArray(row.collections)
    ? row.collections
    : row.collection
      ? [row.collection]
      : [];
const normalizedTagList = (list) =>
  [...new Set(list.map((s) => String(s).trim()).filter(Boolean))].sort();
const path = (row, action) => "/api/library/" + row.id + "/" + action;
const date = (row) => new Date(row.modified).toLocaleDateString();
const model = (row) => JSON.parse(row.models || "[]")[0] || "Model unknown";

export function libraryView({ header, ico }) {
  return (
    header("Image gallery", "Host originals · Newest first", "") +
    `<section id="library">
<form class="card library-tools">
<label>Search<input name="q" type="search" placeholder="Prompt, model, job, node or file"></label>
<label>Folder<select name="folder"><option value="">All folders</option></select></label>
<label>Collection<select name="collection"><option value="">Add collection filter…</option></select></label>
<details><summary>Date range</summary><div class="dates"><label>From<input type="date" name="from"></label><label>Through<input type="date" name="to"></label></div></details>
<button class="quiet small" type="reset">Clear filters</button>
<div id="active-collections" class="filter-chips" hidden></div>
</form>
<div class="library-bar"><button id="stars" aria-pressed="false">☆ Favorites</button><span role="status">Reading host gallery…</span>
<button id="prune-hidden" class="small quiet" hidden>Prune hidden (0)</button><button id="rescan">${ico("refresh")} Refresh</button></div>
<div id="tiles"></div><div class="library-bar" id="pages"></div>
<div id="gallery-selection-bar" class="gallery-selection-bar" hidden><strong id="selection-count"></strong><div class="button-row no-margin"><button id="clear-picks" class="small quiet">Clear selection</button><button id="bulk-tag" class="small">Tag selected (0)</button><button id="bulk-delete" class="small danger" hidden>Delete selected (0)</button><button id="review" disabled>Compare (0/2–4)</button></div></div></section>`
  );
}

export function mountLibrary(
  host,
  {
    station,
    esc,
    modal,
    toast,
    go,
    ico,
    openGraph,
    openQuickScene,
    openFreeform,
    creatorMode = false,
  },
) {
  const $ = (s) => host.querySelector(s),
    form = $("form"),
    status = $("[role=status]");
  let rows = [],
    knownCollections = [],
    hiddenCount = 0,
    serial = 0,
    last = "",
    timer,
    total = 0,
    viewing = false;
  const requestedLatest = latestId;
  let pendingPair = pairFolder;
  pairFolder = null;
  latestId = null;
  const selected = () => {
    const n = selection.size;
    $("#gallery-selection-bar").hidden = n === 0;
    $("#selection-count").textContent = `${n} image${n === 1 ? "" : "s"} selected`;
    $("#bulk-tag").textContent = "Tag selected (" + n + ")";
    $("#bulk-delete").hidden = !n;
    $("#bulk-delete").textContent = "Delete selected (" + n + ")";
    const canCompare = n >= MIN_COMPARE && n <= MAX_COMPARE;
    $("#review").disabled = !canCompare;
    $("#review").classList.toggle("primary", canCompare);
    $("#review").textContent = canCompare
      ? "Compare (" + n + ")"
      : n > MAX_COMPARE
        ? "Compare (2–4 max)"
        : "Compare (" + n + "/2–4)";
  };
  function renderFilterChips() {
    const box = $("#active-collections");
    box.hidden = !filters.collections.length;
    box.innerHTML = filters.collections
      .map(
        (c) =>
          `<span class="filter-chip">${esc(c)}<button type="button" class="chip-remove" data-unfilter="${esc(c)}" aria-label="Remove collection filter ${esc(c)}">×</button></span>`,
      )
      .join("");
  }
  function star() {
    $("#stars").setAttribute("aria-pressed", String(filters.favorite));
    $("#stars").textContent = (filters.favorite ? "★" : "☆") + " Favorites";
  }
  for (const k of ["q", "from", "to"]) form.elements[k].value = filters[k];
  renderFilterChips();
  star();
  selected();
  function choices(key, items) {
    const select = form.elements[key];
    if (key === "collection") {
      const available = items.filter((c) => !filters.collections.includes(c));
      if (JSON.stringify(available) !== select.dataset.items) {
        select.dataset.items = JSON.stringify(available);
        select.length = 1;
        for (const name of available) select.add(new Option(name, name));
      }
      select.value = "";
      return;
    }
    const values = [...new Set([...items, filters[key]])].filter(Boolean);
    if (JSON.stringify(values) !== select.dataset.items) {
      select.dataset.items = JSON.stringify(values);
      select.length = 1;
      for (const name of values) select.add(new Option(name, name));
    }
    select.value = filters[key];
  }
  function card(row) {
    const checked = selection.has(row.id);
    const cols = rowCollections(row);
    const chips = cols.length
      ? `<div class="tag-list">${cols
          .slice(0, 3)
          .map((c) => `<span class="tag-chip" title="${esc(c)}">${esc(c)}</span>`)
          .join("")}${cols.length > 3 ? `<span class="tag-chip more">+${cols.length - 3}</span>` : ""}</div>`
      : "";
    return `<article data-id="${row.id}" class="${checked ? "is-selected" : ""}">
 <button class="artwork" data-do="open" aria-label="View ${esc(row.name)}"><img loading="lazy" src="${path(row, "thumb")}" alt="${esc(row.name)}"></button>
 <button class="mark" data-do="star" aria-label="Favorite ${esc(row.name)}" aria-pressed="${!!row.favorite}">${row.favorite ? "★" : "☆"}</button>
 <div class="caption"><h3 title="${esc(row.name)}">${esc(row.name)}</h3><p title="${esc(model(row))}">${esc(model(row))}</p>
 <small>${row.width} × ${row.height} · ${date(row)}</small>
 ${chips}
 <div class="flex between"><button class="small quiet" data-do="pick" aria-pressed="${checked}">${checked ? "✓ Selected" : "Select"}</button>
 <a title="Download original" aria-label="Download ${esc(row.name)}" href="${path(row, "download")}" download>${ico("download")}</a></div></div></article>`;
  }
  function syncSelectionTiles() {
    for (const article of host.querySelectorAll("#tiles article[data-id]")) {
      const checked = selection.has(article.dataset.id);
      article.classList.toggle("is-selected", checked);
      const pickBtn = article.querySelector('[data-do="pick"]');
      if (pickBtn) {
        pickBtn.setAttribute("aria-pressed", String(checked));
        pickBtn.textContent = checked ? "✓ Selected" : "Select";
      }
    }
  }
  async function load() {
    if (!host.isConnected) return;
    if (filters.from && filters.to && filters.from > filters.to) {
      serial++;
      status.textContent = "Choose an end date on or after the start date.";
      return;
    }
    const request = ++serial;
    const params = new URLSearchParams({
      q: filters.q,
      folder: filters.folder,
      favorite: filters.favorite ? "1" : "0",
      offset: filters.offset,
    });
    for (const col of filters.collections) params.append("collection", col);
    for (const key of ["from", "to"])
      if (filters[key]) {
        const d = new Date(filters[key] + "T00:00:00");
        if (key === "to") d.setDate(d.getDate() + 1);
        params.set(key === "to" ? "until" : "from", d.getTime());
      }
    try {
      const data = await (await station("library?" + params)).json();
      if (!host.isConnected || request !== serial) return;
      total = data.total;
      filters.offset = data.offset;
      knownCollections = Array.isArray(data.collections)
        ? data.collections
        : [];
      hiddenCount = Number(data.hidden || 0);
      $("#prune-hidden").hidden = creatorMode || !hiddenCount;
      $("#prune-hidden").textContent = "Prune hidden (" + hiddenCount + ")";
      choices("folder", data.folders);
      choices("collection", knownCollections);
      renderFilterChips();
      status.textContent =
        `${data.total} of ${data.all} images` +
        (data.scanning ? " · Indexing…" : "") +
        (data.failed
          ? " · Scan unavailable"
          : data.skipped
            ? " · " + data.skipped + " skipped"
            : "");
      const key = JSON.stringify([data.rows, data.total, data.offset]);
      rows = data.rows;
      if (
        pendingPair &&
        filters.folder === pendingPair &&
        !document.querySelector("#modal").open
      ) {
        const pair = ["A", "B"].map((letter) =>
          rows.find((row) => row.name.startsWith(letter + "_")),
        );
        if (pair.every(Boolean)) {
          pendingPair = null;
          view(pair);
        } else
          status.textContent +=
            " · Waiting for both originals. Check Jobs if a run failed.";
      }
      if (key === last) {
        syncSelectionTiles();
        return;
      }
      last = key;
      const active = document.activeElement,
        focusId = active?.closest?.("[data-id]")?.dataset.id;
      $("#tiles").innerHTML = rows.length
        ? rows.map(card).join("")
        : `<div class="gallery-empty"><p>${data.scanning ? "Building thumbnails…" : data.all ? "No matches. Try clearing the filters." : "No host originals found yet."}</p></div>`;
      if (focusId && active?.dataset?.do)
        $(`[data-id="${CSS.escape(focusId)}"] [data-do="${CSS.escape(active.dataset.do)}"]`)?.focus({
          preventScroll: true,
        });
      $("#pages").innerHTML =
        data.total > 24
          ? `<button data-page="-24" ${!data.offset ? "disabled" : ""}>Previous</button><span>${data.offset + 1}–${data.offset + rows.length} of ${data.total}</span><button data-page="24" ${data.offset + 24 >= data.total ? "disabled" : ""}>Next</button>`
          : "";
    } catch {
      if (request === serial)
        status.textContent = "GPU host unavailable · Retrying…";
    }
  }
  $("summary").parentElement.open = !!(filters.from || filters.to);
  function change() {
    pendingPair = null;
    filters.offset = 0;
    load();
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    change();
  };
  form.oninput = (e) => {
    if (e.target.name === "collection") {
      const value = e.target.value;
      if (value && !filters.collections.includes(value)) {
        filters.collections.push(value);
        filters.collections.sort();
      }
      e.target.value = "";
      renderFilterChips();
      choices("collection", knownCollections);
      change();
      return;
    }
    filters[e.target.name] = e.target.value;
    clearTimeout(timer);
    timer = setTimeout(change, e.target.name === "q" ? 180 : 0);
  };
  $("#active-collections").onclick = (e) => {
    const col = e.target.dataset.unfilter;
    if (!col) return;
    filters.collections = filters.collections.filter((c) => c !== col);
    renderFilterChips();
    choices("collection", knownCollections);
    change();
  };
  form.onreset = () => {
    Object.assign(filters, {
      q: "",
      folder: "",
      collections: [],
      favorite: false,
      from: "",
      to: "",
    });
    renderFilterChips();
    star();
    setTimeout(change);
  };
  $("#stars").onclick = () => {
    filters.favorite = !filters.favorite;
    star();
    change();
  };
  $("#prune-hidden").onclick = async () => {
    if (
      !confirm(
        "Remove " +
          hiddenCount +
          " hidden metadata record(s) and thumbnail(s) from Station's database? Original files on disk are not modified.",
      )
    )
      return;
    try {
      const res = await (
        await station("library/prune", { method: "POST" })
      ).json();
      toast("Pruned " + res.pruned + " hidden record(s).");
      await load();
    } catch (e) {
      toast(e.message || "Could not prune hidden metadata.");
    }
  };
  $("#rescan").onclick = async () => {
    try {
      await station("library/refresh", { method: "POST" });
      await load();
      setTimeout(load, 1200);
    } catch (e) {
      toast(e.message);
    }
  };
  $("#pages").onclick = (e) => {
    if (e.target.dataset.page) {
      filters.offset += Number(e.target.dataset.page);
      load();
      host.scrollIntoView();
    }
  };
  async function organize(row, favorite, collections) {
    const list = normalizedTagList(collections);
    await station("library/" + row.id + "/organize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ favorite, collections: list }),
    });
    if (selection.has(row.id))
      selection.set(row.id, {
        ...row,
        favorite,
        collections: list,
        collection: list[0] ?? "",
      });
    await load();
  }
  async function view(items, move = false) {
    const dialog = document.querySelector("#modal");
    const compare = items.length >= MIN_COMPARE && items.length <= MAX_COMPARE;
    const modalTitle = compare
      ? `Compare ${items.length} images`
      : items[0]?.name || "Image details";
    let cleanupCompare = null;
    if (!move) {
      modal('<div id="lightbox"></div>', { title: modalTitle });
      dialog.addEventListener(
        "close",
        () => {
          cleanupCompare?.();
          cleanupCompare = null;
          dialog.onkeydown = null;
          dialog.querySelector("#lightbox")?.remove();
        },
        { once: true },
      );
    } else {
      const titleEl = dialog.querySelector("#modal-title");
      if (titleEl) titleEl.textContent = modalTitle;
    }
    const box = dialog.querySelector("#lightbox");
    box.className = compare ? "pair" : "";
    if (compare) box.dataset.compareCount = String(items.length);
    else delete box.dataset.compareCount;
    dialog.scrollTop = 0;
    box.textContent = "Loading original…";
    viewing = true;
    try {
      const details = await Promise.all(
        items.map(async (r) =>
          (await station("library/" + r.id + "/details")).json(),
        ),
      );
      if (!box.isConnected || !dialog.open) return;
      for (const { graph, info } of details) {
        const nodes = Object.values(graph || {});
        const encoder = nodes.find(
          (n) => n.class_type === "CLIPLoader",
        )?.inputs;
        const vae = nodes.find((n) => n.class_type === "VAELoader")?.inputs;
        if (encoder) info.encoder = encoder.clip_name + " · " + encoder.type;
        if (vae) info.vae = vae.vae_name;
      }
      const diff = compare
        ? compareMetadata(
            ...items.map((row, i) => ({
              ...details[i].info,
              width: row.width,
              height: row.height,
            })),
          )
        : null;
      box.innerHTML = items
        .map((row, i) => {
          const { info, graph } = details[i];
          const props = [
            ["Model", info.models?.join(" · ")],
            ["Encoder", info.encoder],
            ["VAE", info.vae],
            ["Seed", info.seed],
            ["Steps", info.steps],
            ["CFG", info.cfg],
            ["Sampler", info.sampler_name],
            ["Scheduler", info.scheduler],
            ["Denoise", info.denoise],
          ];
          const fields = props
            .filter(([, v]) => v != null && v !== "")
            .map(
              ([label, value]) =>
                `<div class="${diff?.changed.includes(label) ? "difference" : ""}"><dt>${label}</dt><dd>${esc(value)}</dd></div>`,
            )
            .join("");
          const badge = compare ? compareLabel(i) + " · " : "";
          const mediaHtml = compare
            ? `<div class="zoom-stage" data-pane="${i}" tabindex="0" aria-label="Zoomable image ${compareLabel(i)}: ${esc(row.name)}"><img src="${path(row, "original")}" alt="${esc(row.name)}" draggable="false"><span class="zoom-badge" hidden>1.0×</span><p class="zoom-error" hidden>Image failed to load.</p></div>`
            : `<a href="${path(row, "original")}" target="_blank" rel="noopener" title="Open full resolution"><img src="${path(row, "original")}" alt="${esc(row.name)}"></a>`;
          const charRun = details[i]?.characterRun;
          const canApprovePortrait =
            !compare &&
            charRun?.jobId &&
            Number.isSafeInteger(Number(charRun?.profileId));
          const freeformDraft =
            !compare && !charRun && openFreeform
              ? extractFreeformDraft({
                  info,
                  graph,
                  width: row.width,
                  height: row.height,
                })
              : null;
          const deleteButton = !compare
            ? `<button type="button" class="danger" data-delete-image="${i}">Delete image</button>`
            : "";
          const hasPrimaryCta =
            creatorMode && !compare
              ? Boolean((charRun && openQuickScene) || freeformDraft)
              : Boolean((charRun && openQuickScene) || graph);
          const downloadClass = `button-link${hasPrimaryCta ? " secondary" : ""}`;
          const starBtn = `<button type="button" class="small" data-lightbox-star="${i}" aria-pressed="${!!row.favorite}">${row.favorite ? "★ Favorited" : "☆ Favorite"}</button>`;
          const powerButtons = `${graph ? `<button class="${charRun && openQuickScene ? "" : "primary"}" data-reuse="${i}">Reuse settings</button><button data-inspect="${i}">Check dependencies</button>` : ""}${studioValues(graph) ? `<button data-shuffle data-reuse="${i}">Vary seed</button>` : ""}`;
          const creatorPrimaryRow = `<div class="button-row">${starBtn}<a class="${downloadClass}" href="${path(row, "download")}" download>Download original</a>${compare ? `<a class="button-link secondary small" href="${path(row, "original")}" target="_blank" rel="noopener">Open full</a>` : ""}${charRun && openQuickScene ? `<button class="primary" data-reuse-quick="${i}">Tweak in Create</button>` : freeformDraft ? `<button class="primary" data-reuse-freeform="${i}">Reuse prompt in Create</button>` : ""}${canApprovePortrait ? `<button data-approve-portrait="${i}">Set as Character Portrait</button>` : ""}${deleteButton}</div>`;
          const powerPrimaryRow = `<div class="button-row">${starBtn}<a class="${downloadClass}" href="${path(row, "download")}" download>Download original</a>${compare ? `<a class="button-link secondary small" href="${path(row, "original")}" target="_blank" rel="noopener">Open full</a>` : ""}${charRun && openQuickScene ? `<button class="primary" data-reuse-quick="${i}">Reuse in Quick Scene</button>` : ""}${canApprovePortrait ? `<button data-approve-portrait="${i}">Set as Character Portrait</button>` : ""}${powerButtons}${deleteButton}</div>`;
          const metadataBlock =
            creatorMode && !compare
              ? `<details class="tech-details section-space"><summary>Technical details &amp; Studio reuse</summary><div class="detail-content">${fields ? `<dl>${fields}</dl>` : "<p>No supported generation metadata.</p>"}${powerButtons ? `<div class="button-row">${powerButtons}</div>` : ""}</div></details>`
              : `${fields ? `<dl>${fields}</dl>` : "<p>No supported generation metadata.</p>"}`;
          return `<section class="compare-side"><h3>${badge}${esc(row.name)}</h3>${mediaHtml}
 <p>${esc(row.folder || "Output")} · ${row.width} × ${row.height} · ${(row.size / 1048576).toFixed(2)} MB · ${date(row)}</p>
 ${creatorMode && !compare ? creatorPrimaryRow : powerPrimaryRow}
 ${
   !compare
     ? `<form class="organize"><div class="organize-header"><label>Collections<div class="organize-add"><input maxlength="80" list="collections" placeholder="Add a collection name"><button type="button" data-add-tag>Add</button></div><datalist id="collections">${knownCollections
         .map((name) => `<option value="${esc(name)}"></option>`)
         .join("")}</datalist></label><button type="submit" class="primary">Save</button></div><div class="organize-chips"></div></form>`
     : ""
 }
 ${metadataBlock}
 ${["positive", "negative"].map((k) => (info[k] != null ? `<details ${k === "positive" && !creatorMode ? "open" : ""}><summary>${k === "positive" ? "Positive" : "Negative"} prompt${diff?.changed.includes(k === "positive" ? "Positive prompt" : "Negative prompt") ? " · changed" : ""}</summary><p>${esc(info[k])}</p></details>` : "")).join("")}</section>`;
        })
        .join("");
      if (compare) {
        const isPair = items.length === 2;
        const sameRatio =
          isPair &&
          items[0].width * items[1].height === items[0].height * items[1].width;
        const panel = document.createElement("div");
        panel.className = "compare-toolbar";
        panel.innerHTML = `<div class="compare-summary"><strong>${diff.changed.length ? "Changed: " + diff.changed.join(" · ") : "No differences in known settings"}</strong>
        ${diff.missing.length ? `<small>Unavailable: ${diff.missing.join(", ")}</small>` : ""}
        ${isPair && !sameRatio ? "<small>Different aspect ratios · synchronized zoom active, split view unavailable</small>" : ""}</div>
        <div class="compare-controls" role="toolbar" aria-label="Comparison zoom controls">
          ${ZOOM_PRESETS.map((z) => `<button type="button" class="small" data-zoom="${z}" aria-pressed="${z === 1 ? "true" : "false"}">${z === 1 ? "Fit" : z + "×"}</button>`).join("")}
          <button type="button" class="small" data-zoom="native" aria-pressed="false" title="Match 1:1 native pixels of image A">1:1</button>
          <span class="zoom-readout" id="compare-zoom-readout">1.0×</span>
          <button type="button" class="small" id="compare-sync" aria-pressed="true">Sync: On</button>
          <button type="button" class="small" id="compare-reset">Reset</button>
          ${sameRatio ? '<button type="button" class="small" id="compare-split" aria-pressed="false">Split view</button>' : ""}
          <button type="button" class="small" id="compare-export">Export sheet</button>
        </div>`;
        box.prepend(panel);

        const stages = [...box.querySelectorAll(".zoom-stage")];
        const originals = stages.map((stage) => stage.querySelector("img"));
        const badges = stages.map((stage) => stage.querySelector(".zoom-badge"));
        const errors = stages.map((stage) => stage.querySelector(".zoom-error"));
        const exportBtn = panel.querySelector("#compare-export");
        const syncBtn = panel.querySelector("#compare-sync");
        const resetBtn = panel.querySelector("#compare-reset");
        const readout = panel.querySelector("#compare-zoom-readout");
        const zoomButtons = [...panel.querySelectorAll("[data-zoom]")];
        let state = createCompareState(items.length);
        let splitActive = false;

        const paneMetrics = () =>
          stages.map((stage, i) => {
            const rect = stage.getBoundingClientRect();
            const img = originals[i];
            return {
              natW: img.naturalWidth || items[i].width || 1,
              natH: img.naturalHeight || items[i].height || 1,
              viewW: Math.max(1, rect.width || 320),
              viewH: Math.max(1, rect.height || 320),
            };
          });

        const updateExportAvailability = () => {
          const anyBroken = stages.some((s) => s.dataset.broken === "1");
          exportBtn.disabled = anyBroken;
        };

        const applyTransforms = () => {
          const metrics = paneMetrics();
          stages.forEach((stage, i) => {
            const pane = state.panes[i];
            const m = metrics[i];
            const tf = paneTransform(pane, m.natW, m.natH, m.viewW, m.viewH);
            originals[i].style.transform = tf.css;
            stage.classList.toggle("zoomed", tf.zoom > 1.001);
            badges[i].hidden = tf.zoom <= 1.001;
            badges[i].textContent = tf.zoom.toFixed(1) + "×";
          });
          const leadZoom = state.panes[0]?.zoom ?? 1;
          readout.textContent = leadZoom.toFixed(1) + "×";
          for (const zb of zoomButtons) {
            const val = zb.dataset.zoom;
            if (val === "native") {
              const m0 = metrics[0];
              const nz = nativeZoomFor(m0.natW, m0.natH, m0.viewW, m0.viewH);
              zb.setAttribute(
                "aria-pressed",
                String(Math.abs(leadZoom - nz) < 0.05 && nz > 1.05),
              );
            } else {
              zb.setAttribute(
                "aria-pressed",
                String(Math.abs(leadZoom - Number(val)) < 0.05),
              );
            }
          }
          syncBtn.setAttribute("aria-pressed", String(state.locked));
          syncBtn.textContent = state.locked ? "Sync: On" : "Sync: Off";
        };

        originals.forEach((img, i) => {
          img.onload = () => {
            stages[i].dataset.broken = "0";
            errors[i].hidden = true;
            updateExportAvailability();
            if (!splitActive) applyTransforms();
          };
          img.onerror = () => {
            stages[i].dataset.broken = "1";
            errors[i].hidden = false;
            updateExportAvailability();
          };
        });

        stages.forEach((stage, i) => {
          let dragging = false;
          let lastX = 0;
          let lastY = 0;
          stage.addEventListener("pointerdown", (e) => {
            if (splitActive || e.button !== 0 || state.panes[i].zoom <= 1.001)
              return;
            dragging = true;
            lastX = e.clientX;
            lastY = e.clientY;
            stage.classList.add("dragging");
            stage.setPointerCapture?.(e.pointerId);
            e.preventDefault();
          });
          stage.addEventListener("pointermove", (e) => {
            if (!dragging) return;
            const dx = e.clientX - lastX;
            const dy = e.clientY - lastY;
            lastX = e.clientX;
            lastY = e.clientY;
            state = panCompareState(state, i, dx, dy, paneMetrics());
            applyTransforms();
          });
          const endDrag = (e) => {
            if (!dragging) return;
            dragging = false;
            stage.classList.remove("dragging");
            if (e?.pointerId !== undefined)
              stage.releasePointerCapture?.(e.pointerId);
          };
          stage.addEventListener("pointerup", endDrag);
          stage.addEventListener("pointercancel", endDrag);
          stage.addEventListener(
            "wheel",
            (e) => {
              if (splitActive) return;
              e.preventDefault();
              const rect = stage.getBoundingClientRect();
              const ox = e.clientX - (rect.left + rect.width / 2);
              const oy = e.clientY - (rect.top + rect.height / 2);
              const factor = e.deltaY < 0 ? 1.25 : 0.8;
              const nextZoom = (state.panes[i]?.zoom ?? 1) * factor;
              state = zoomCompareState(state, i, nextZoom, paneMetrics(), {
                ox,
                oy,
              });
              applyTransforms();
            },
            { passive: false },
          );
          stage.addEventListener("dblclick", (e) => {
            if (splitActive) return;
            const rect = stage.getBoundingClientRect();
            const ox = e.clientX - (rect.left + rect.width / 2);
            const oy = e.clientY - (rect.top + rect.height / 2);
            const nextZoom = state.panes[i].zoom > 1.05 ? 1 : 2;
            state = zoomCompareState(state, i, nextZoom, paneMetrics(), {
              ox,
              oy,
            });
            applyTransforms();
          });
        });

        for (const zb of zoomButtons) {
          zb.onclick = () => {
            if (splitActive) return;
            const metrics = paneMetrics();
            const target =
              zb.dataset.zoom === "native"
                ? nativeZoomFor(
                    metrics[0].natW,
                    metrics[0].natH,
                    metrics[0].viewW,
                    metrics[0].viewH,
                  )
                : Number(zb.dataset.zoom);
            state = zoomCompareState(state, 0, target, metrics);
            applyTransforms();
          };
        }
        syncBtn.onclick = () => {
          state = { ...state, locked: !state.locked };
          applyTransforms();
        };
        resetBtn.onclick = () => {
          state = resetCompareState(state);
          applyTransforms();
        };

        exportBtn.onclick = async () => {
          const metrics = paneMetrics();
          if (
            originals.some(
              (img, idx) =>
                stages[idx].dataset.broken === "1" ||
                !img.complete ||
                !img.naturalWidth,
            )
          ) {
            toast("Wait for all images to finish loading before exporting.");
            return;
          }
          const tileW = 640;
          const aspect =
            (metrics[0].viewH || 640) / Math.max(1, metrics[0].viewW || 640);
          const tileH = Math.max(360, Math.min(900, Math.round(tileW * aspect)));
          const layout = compareSheetLayout(items.length, tileW, tileH);
          const canvas = document.createElement("canvas");
          canvas.width = layout.width;
          canvas.height = layout.height;
          const ctx = canvas.getContext("2d");
          if (!ctx) return toast("Canvas export unavailable in this browser.");
          ctx.fillStyle = "#14161e";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.font = "600 15px Inter, system-ui, sans-serif";
          ctx.textBaseline = "middle";
          for (const cell of layout.cells) {
            const idx = cell.index;
            const row = items[idx];
            const info = details[idx].info;
            const m = metrics[idx];
            const pane = state.panes[idx];
            ctx.fillStyle = "#1e212c";
            ctx.fillRect(cell.x, cell.y, cell.imageW, cell.headerHeight);
            ctx.fillStyle = "#eef0f7";
            const seedTxt =
              info.seed != null && info.seed !== "" ? " · seed " + info.seed : "";
            const zoomTxt =
              pane.zoom > 1.001 ? " · " + pane.zoom.toFixed(1) + "×" : "";
            const caption = `${cell.label} · ${row.name}${seedTxt}${zoomTxt}`;
            ctx.fillText(
              caption.slice(0, 74),
              cell.x + 12,
              cell.y + cell.headerHeight / 2,
            );
            ctx.fillStyle = "#0e1017";
            ctx.fillRect(cell.imageX, cell.imageY, cell.imageW, cell.imageH);
            const crop = visibleSourceRect(
              pane,
              m.natW,
              m.natH,
              m.viewW,
              m.viewH,
            );
            const drawScale = Math.min(
              cell.imageW / Math.max(1, crop.sw),
              cell.imageH / Math.max(1, crop.sh),
            );
            const dw = crop.sw * drawScale;
            const dh = crop.sh * drawScale;
            const dx = cell.imageX + (cell.imageW - dw) / 2;
            const dy = cell.imageY + (cell.imageH - dh) / 2;
            ctx.drawImage(
              originals[idx],
              crop.sx,
              crop.sy,
              crop.sw,
              crop.sh,
              dx,
              dy,
              dw,
              dh,
            );
          }
          const blob = await new Promise((res) =>
            canvas.toBlob(res, "image/png"),
          );
          if (!blob) return toast("Could not encode comparison sheet.");
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `comparison-sheet-${items.length}up.png`;
          document.body.append(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
          toast("Comparison sheet exported.");
        };

        if (sameRatio) {
          const toggle = panel.querySelector("#compare-split");
          toggle.onclick = () => {
            splitActive = box.classList.toggle("split");
            toggle.setAttribute("aria-pressed", String(splitActive));
            toggle.textContent = splitActive ? "Side by side" : "Split view";
            for (const el of [...zoomButtons, syncBtn, resetBtn])
              el.disabled = splitActive;
            if (!splitActive) {
              originals.forEach((img, idx) => stages[idx].prepend(img));
              box.querySelector(".wipe")?.remove();
              applyTransforms();
              return;
            }
            originals.forEach((img) => {
              img.style.transform = "";
            });
            const wipe = document.createElement("div");
            wipe.className = "wipe";
            wipe.innerHTML = `<div class="wipe-stage"><span></span></div>
            <label>A<input aria-label="Reveal image A" type="range" min="0" max="100" value="50">B</label>`;
            const stage = wipe.querySelector(".wipe-stage");
            stage.prepend(...originals);
            const ratio = items[0].width / items[0].height;
            wipe.style.width = "min(100%, " + 55 * ratio + "vh)";
            stage.style.aspectRatio = String(ratio);
            const slider = wipe.querySelector("input");
            slider.oninput = () =>
              wipe.style.setProperty("--cut", slider.value + "%");
            panel.after(wipe);
            slider.focus({ preventScroll: true });
          };
        }

        const ro =
          typeof ResizeObserver === "function"
            ? new ResizeObserver(() => {
                if (!splitActive) applyTransforms();
              })
            : null;
        if (ro) stages.forEach((s) => ro.observe(s));
        cleanupCompare = () => ro?.disconnect();

        dialog.onkeydown = (e) => {
          if (
            splitActive ||
            e.altKey ||
            e.ctrlKey ||
            e.metaKey ||
            e.target.closest("input,select,textarea")
          )
            return;
          if (e.key === "+" || e.key === "=") {
            e.preventDefault();
            state = zoomCompareState(
              state,
              0,
              (state.panes[0]?.zoom ?? 1) * 1.5,
              paneMetrics(),
            );
            applyTransforms();
          } else if (e.key === "-" || e.key === "_") {
            e.preventDefault();
            state = zoomCompareState(
              state,
              0,
              (state.panes[0]?.zoom ?? 1) / 1.5,
              paneMetrics(),
            );
            applyTransforms();
          } else if (e.key === "0") {
            e.preventDefault();
            state = resetCompareState(state);
            applyTransforms();
          } else if (
            state.panes[0]?.zoom > 1.001 &&
            ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)
          ) {
            e.preventDefault();
            const stepPx = 48;
            const dx =
              e.key === "ArrowLeft" ? stepPx : e.key === "ArrowRight" ? -stepPx : 0;
            const dy =
              e.key === "ArrowUp" ? stepPx : e.key === "ArrowDown" ? -stepPx : 0;
            state = panCompareState(state, 0, dx, dy, paneMetrics());
            applyTransforms();
          }
        };

        applyTransforms();
      }
      let draftCollections = [];
      let originalCollections = [];
      let orgInputEl = null;
      let renderOrganizeChips = () => {};
      let pendingTagValue = () => [];
      if (!compare) {
        originalCollections = normalizedTagList(rowCollections(items[0]));
        draftCollections = [...originalCollections];
        const orgForm = box.querySelector(".organize");
        const orgInput = orgForm.querySelector("input");
        orgInputEl = orgInput;
        const chipsBox = orgForm.querySelector(".organize-chips");
        pendingTagValue = () => {
          const v = orgInput.value.trim();
          return v ? normalizedTagList([...draftCollections, v]) : [...draftCollections];
        };
        renderOrganizeChips = () => {
          chipsBox.innerHTML = draftCollections.length
            ? draftCollections
                .map(
                  (c) =>
                    `<span class="tag-chip">${esc(c)}<button type="button" class="chip-remove" data-remove-tag="${esc(c)}" aria-label="Remove collection ${esc(c)}">×</button></span>`,
                )
                .join("")
            : '<small class="muted-small">No collections assigned.</small>';
        };
        const addDraftTag = () => {
          const v = orgInput.value.trim();
          if (!v) return false;
          if (/[\x00-\x1f]/.test(v) || v.length > 80) {
            toast("Collection name must be 1–80 printable characters.");
            return false;
          }
          if (!draftCollections.includes(v)) {
            if (draftCollections.length >= MAX_COLLECTIONS) {
              toast("Maximum " + MAX_COLLECTIONS + " collections per image.");
              return false;
            }
            draftCollections = normalizedTagList([...draftCollections, v]);
          }
          orgInput.value = "";
          renderOrganizeChips();
          return true;
        };
        renderOrganizeChips();
        orgForm.querySelector("[data-add-tag]").onclick = addDraftTag;
        orgInput.onkeydown = (e) => {
          if (e.key === "Enter" && orgInput.value.trim()) {
            e.preventDefault();
            addDraftTag();
          }
        };
        chipsBox.onclick = (e) => {
          const tag = e.target.dataset.removeTag;
          if (!tag) return;
          draftCollections = draftCollections.filter((c) => c !== tag);
          renderOrganizeChips();
        };
        const index = rows.findIndex((r) => r.id === items[0].id);
        const number = filters.offset + index;
        const controls = document.createElement("div");
        controls.className = "image-navigation";
        controls.innerHTML = `<button class="small" data-step="-1" ${number <= 0 ? "disabled" : ""}>← Previous</button><span>${number + 1} of ${total}</span><button class="small" data-step="1" ${number + 1 >= total ? "disabled" : ""}>Next →</button>`;
        box.prepend(controls);
        async function step(delta) {
          if (viewing || number + delta < 0 || number + delta >= total) return;
          const nextDraft = pendingTagValue();
          if (
            JSON.stringify(nextDraft) !== JSON.stringify(originalCollections) &&
            !confirm("Discard unsaved collection change?")
          )
            return;
          let next = index + delta;
          if (!rows[next]) {
            viewing = true;
            const before = filters.offset;
            filters.offset += delta * 24;
            await load();
            viewing = false;
            if (!dialog.open) return;
            if (
              !rows.length ||
              rows.some((r) => r.id === items[0].id) ||
              filters.offset === before
            ) {
              filters.offset = before;
              toast("Could not open another page. Refresh the gallery.");
              return;
            }
            next = delta > 0 ? 0 : rows.length - 1;
          }
          await view([rows[next]], true);
        }
        controls.onclick = (e) => {
          if (e.target.dataset.step) step(Number(e.target.dataset.step));
        };
        dialog.onkeydown = (e) => {
          if (
            e.altKey ||
            e.ctrlKey ||
            e.metaKey ||
            e.shiftKey ||
            e.target.closest("input,select,textarea")
          )
            return;
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            step(e.key === "ArrowLeft" ? -1 : 1);
          } else if (e.key === "f") {
            e.preventDefault();
            box.querySelector('[data-lightbox-star="0"]')?.click();
          }
        };
        if (move)
          dialog.querySelector("#close-modal").focus({ preventScroll: true });
      }
      if (!compare)
        box.querySelector("form").onsubmit = async (e) => {
          e.preventDefault();
          const finalCollections = pendingTagValue();
          if (finalCollections.length > MAX_COLLECTIONS) {
            toast("Maximum " + MAX_COLLECTIONS + " collections per image.");
            return;
          }
          const saveBtn = box.querySelector(".organize button[type=submit]");
          saveBtn.disabled = true;
          try {
            await organize(items[0], !!items[0].favorite, finalCollections);
            items[0].collections = [...finalCollections];
            items[0].collection = finalCollections[0] ?? "";
            originalCollections.splice(0, originalCollections.length, ...finalCollections);
            draftCollections = [...finalCollections];
            if (orgInputEl) orgInputEl.value = "";
            renderOrganizeChips();
            saveBtn.textContent = "Save";
            toast("Collections updated.");
          } catch {
            saveBtn.textContent = "Retry";
          } finally {
            if (saveBtn.isConnected) saveBtn.disabled = false;
          }
        };
      for (const b of box.querySelectorAll("[data-lightbox-star]"))
        b.onclick = async () => {
          const idx = Number(b.dataset.lightboxStar);
          const row = items[idx];
          if (!row) return;
          const nextFav = !row.favorite;
          b.disabled = true;
          try {
            await organize(row, nextFav, rowCollections(row));
            row.favorite = nextFav ? 1 : 0;
            const liveRow = rows.find((r) => r.id === row.id);
            if (liveRow) liveRow.favorite = row.favorite;
            b.setAttribute("aria-pressed", String(nextFav));
            b.textContent = nextFav ? "★ Favorited" : "☆ Favorite";
          } catch {
            toast("Could not update favorite.");
          } finally {
            if (b.isConnected) b.disabled = false;
          }
        };
      for (const b of box.querySelectorAll("[data-inspect]"))
        b.onclick = async () => {
          const note = document.createElement("p");
          note.setAttribute("role", "status");
          b.parentElement.after(note);
          b.disabled = true;
          try {
            const result = await (
              await station("check", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  graph: details[b.dataset.inspect].graph,
                  graphRaw: details[b.dataset.inspect].graphRaw,
                }),
              })
            ).json();
            note.textContent =
              result.issues.join(" · ") ||
              "Node classes and loader choices found. Model compatibility is not guaranteed.";
          } catch {
            note.textContent =
              "Cannot verify right now. Check the GPU host connection.";
          }
          b.disabled = false;
          b.textContent = "Recheck dependencies";
          b.checkNote?.remove();
          b.checkNote = note;
        };
      for (const b of box.querySelectorAll("[data-approve-portrait]"))
        b.onclick = async () => {
          const idx = Number(b.dataset.approvePortrait);
          const charRun = details[idx]?.characterRun;
          const row = items[idx];
          if (!charRun?.jobId || !charRun?.profileId) return;
          const labelName = charRun.characterName || "this character";
          if (
            !confirm(
              `Use this image as the portrait for ${labelName} (revision ${charRun.profileId})?`,
            )
          )
            return;
          b.disabled = true;
          try {
            const origRes = await fetch(path(row, "original"), {
              redirect: "error",
            });
            if (!origRes.ok) throw Error("Original image unavailable.");
            const bytes = await origRes.arrayBuffer();
            const sha256 = Array.from(
              new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
              (x) => x.toString(16).padStart(2, "0"),
            ).join("");
            const lib = await (await station("characters")).json();
            const current = (lib.approvals || []).find(
              (a) => a.profile === Number(charRun.profileId),
            );
            await station("characters", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                op: "approveVisual",
                revision: Number(charRun.profileId),
                job: charRun.jobId,
                sha256,
                previous: current?.id ?? null,
              }),
            });
            toast(`Portrait updated for ${labelName}.`);
          } catch (err) {
            toast(err.message);
          } finally {
            if (b.isConnected) b.disabled = false;
          }
        };
      for (const b of box.querySelectorAll("[data-reuse-quick]"))
        b.onclick = () => {
          const charRun = details[b.dataset.reuseQuick]?.characterRun;
          if (!charRun || !openQuickScene) return;
          dialog.close();
          openQuickScene({ runId: charRun.runId, cellIndex: charRun.n });
        };
      for (const b of box.querySelectorAll("[data-reuse-freeform]"))
        b.onclick = () => {
          const idx = Number(b.dataset.reuseFreeform);
          const draft = extractFreeformDraft({
            info: details[idx]?.info,
            graph: details[idx]?.graph,
            width: items[idx]?.width,
            height: items[idx]?.height,
          });
          if (!draft || !openFreeform) return;
          dialog.close();
          openFreeform(draft);
        };
      for (const b of box.querySelectorAll("[data-delete-image]"))
        b.onclick = async () => {
          const idx = Number(b.dataset.deleteImage);
          const row = items[idx];
          if (!row) return;
          if (
            !confirm(
              `Permanently delete “${row.name}” from the GPU host output folder and gallery?`,
            )
          )
            return;
          b.disabled = true;
          try {
            await station("library/" + row.id, { method: "DELETE" });
            selection.delete(row.id);
            selected();
            dialog.close();
            await load();
            toast("Image removed from gallery.");
          } catch (err) {
            toast(err.message || "Could not delete image.");
            if (b.isConnected) b.disabled = false;
          }
        };
      for (const b of box.querySelectorAll("[data-reuse]"))
        b.onclick = () => {
          const { graph, graphRaw } = details[b.dataset.reuse];
          dialog.close();
          const values = studioValues(graph);
          if (values) {
            useSettings({
              ...values,
              random: b.hasAttribute("data-shuffle"),
              name: "Variation · " + items[b.dataset.reuse].name.slice(0, 95),
            });
            go("studio");
            toast(
              b.hasAttribute("data-shuffle")
                ? "Random seed enabled. Review before generating."
                : "Settings loaded with a fixed seed. Review before generating.",
            );
          } else {
            openGraph(graph, graphRaw);
            toast(
              "Loaded the embedded workflow in API JSON. Review all nodes before submitting.",
            );
          }
        };
    } catch {
      box.textContent =
        "Original unavailable. Refresh the library and try again.";
    } finally {
      viewing = false;
    }
  }
  $("#clear-picks").onclick = () => {
    selection.clear();
    selected();
    syncSelectionTiles();
  };
  $("#bulk-tag").onclick = () => {
    if (!selection.size) return;
    const dialog = document.querySelector("#modal");
    modal(
      `<form class="bulk-form">
      <p>Update collections for ${selection.size} selected image(s). Favorites and other tags are kept.</p>
      <label>Add collections (comma-separated)<input name="add" list="bulk-collections" placeholder="e.g. Portraits, Approved"></label>
      <label>Remove collections (comma-separated)<input name="remove" list="bulk-collections" placeholder="Optional"></label>
      <datalist id="bulk-collections">${knownCollections
        .map((c) => `<option value="${esc(c)}"></option>`)
        .join("")}</datalist>
      <div class="button-row"><button type="submit" class="primary">Apply tags</button></div></form>`,
      { title: `Tag ${selection.size} selected image(s)` },
    );
    const bulkForm = dialog.querySelector(".bulk-form");
    const parseCsv = (raw) =>
      normalizedTagList(String(raw || "").split(","));
    bulkForm.onsubmit = async (e) => {
      e.preventDefault();
      const add = parseCsv(bulkForm.elements.add.value);
      const remove = parseCsv(bulkForm.elements.remove.value);
      if (!add.length && !remove.length) {
        toast("Enter at least one collection to add or remove.");
        return;
      }
      try {
        const res = await (
          await station("library/organize-batch", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ids: [...selection.keys()],
              add,
              remove,
            }),
          })
        ).json();
        dialog.close();
        await load();
        toast("Updated " + res.updated + " image(s).");
      } catch (err) {
        toast(err.message || "Could not update collections.");
      }
    };
  };
  $("#bulk-delete").onclick = async () => {
    const count = selection.size;
    if (!count) return;
    if (
      !confirm(
        `Permanently delete ${count} selected image(s) from the GPU host output folder and gallery? This cannot be undone.`,
      )
    )
      return;
    const btn = $("#bulk-delete");
    btn.disabled = true;
    try {
      const res = await (
        await station("library/delete-batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: [...selection.keys()] }),
        })
      ).json();
      selection.clear();
      selected();
      await load();
      toast(
        res.failed
          ? `Deleted ${res.deleted} image(s); ${res.failed} could not be deleted.`
          : `Deleted ${res.deleted} image(s) from gallery.`,
      );
    } catch (err) {
      toast(err.message || "Could not delete selected images.");
    } finally {
      if (btn.isConnected) btn.disabled = false;
    }
  };
  $("#review").onclick = () => view([...selection.values()]);
  $("#tiles").onclick = async (e) => {
    const button = e.target.closest("[data-do]");
    if (!button) return;
    const row = rows.find((r) => r.id === button.closest("article")?.dataset.id);
    if (!row) return;
    switch (button.dataset.do) {
      case "open":
        return view([row]);
      case "star":
        try {
          await organize(row, !row.favorite, rowCollections(row));
        } catch {
          toast("Could not update favorite.");
        }
        break;
      case "pick":
        if (selection.has(row.id)) selection.delete(row.id);
        else if (selection.size < MAX_SELECTION) selection.set(row.id, row);
        else return toast("Select up to " + MAX_SELECTION + " images at a time.");
        selected();
        syncSelectionTiles();
    }
  };
  load().then(() => {
    if (!host.isConnected || !requestedLatest) return;
    const row = rows.find((r) => r.id === requestedLatest);
    if (row) view([row]);
    else toast("That image is no longer in the latest results.");
  });
  const interval = setInterval(() => {
    if (!host.isConnected) clearInterval(interval);
    else if (!document.hidden && !document.querySelector("#modal").open) load();
  }, 5000);
}
