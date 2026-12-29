import { checkPortable } from "./core.mjs";
const labels = {
  checkpoints: "Checkpoint",
  diffusion_models: "Diffusion model",
  text_encoders: "Text encoder",
  vae: "VAE",
  loras: "LoRA",
  upscale_models: "Upscaler",
};
const DEFAULT_KEYS = [
  "width",
  "height",
  "batch_size",
  "cfg",
  "steps",
  "scheduler",
  "sampler_name",
  "clip_name",
  "vae_name",
  "weight_dtype",
  "type",
];
let workspaceClient = null;
export function setWorkspaceClient(client) {
  workspaceClient = client;
}
export function modelDefaults(id) {
  if (!id || !workspaceClient) return null;
  return workspaceClient.snapshot().modelDefaults?.[id] || null;
}
export async function saveDefaults(id, values) {
  if (!workspaceClient)
    throw Error("Workspace unavailable. Check the server connection.");
  const settings = Object.fromEntries(
    DEFAULT_KEYS.filter((k) => Object.hasOwn(values, k)).map((k) => [
      k,
      values[k],
    ]),
  );
  return workspaceClient.saveModelDefaults(id, checkPortable(settings));
}
export function modelView(header) {
  return (
    header(
      "Model library",
      "Live ComfyUI loader choices and GPU host file details.",
      '<div class="button-row" style="margin:0"><button type="button" id="hash-all" class="small quiet" hidden>Hash unhashed</button><button type="button" id="scan-models">Refresh models</button></div>',
    ) +
    `
 <section id="catalog"><div class="card catalog-tools">
 <input type="search" aria-label="Search models" placeholder="Search by name, architecture or path">
 <select id="category" aria-label="Model type"><option value="">All types</option>${Object.entries(
   labels,
 )
   .map(([v, t]) => `<option value="${v}">${t}</option>`)
   .join("")}</select>
 <select id="architecture" aria-label="Architecture"><option value="">All architectures</option></select>
 <button id="pinned" aria-pressed="false">☆ Pinned</button></div>
 <p id="hash-progress" class="muted-small" role="status" hidden></p>
 <p role="status">Reading installed models…</p><div id="model-list"></div>
 <section id="verified-combos" class="section-space"></section>
 <p>Run times exclude cached sampling. Stats show <code>by SHA-256</code> once hashed runs exist for a file version, or <code>by filename · unhashed</code> for legacy/unhashed history. VRAM is peak whole-device usage sampled during Station jobs. Layout hints are informational only; unknown architectures stay available for API JSON.</p></section>`
  );
}
export function mountModels(
  host,
  { station, esc, toast, choose, browse, workspace },
) {
  const client = workspace || workspaceClient;
  const find = (s) => host.querySelector(s);
  const search = find("[type=search]"),
    category = find("#category"),
    arch = find("#architecture"),
    list = find("#model-list"),
    combosHost = find("#verified-combos"),
    hashProgress = find("#hash-progress"),
    status = find("[role=status]:not(#hash-progress)"),
    pin = find("#pinned"),
    hashAllBtn = document.querySelector("#hash-all");
  let rows = [],
    combos = [],
    busy = false,
    batchHashing = false,
    stopBatch = false,
    onlyPinned = false,
    absent = [];
  const pins = () => client?.snapshot().pins || [];
  const unhashedQueue = () =>
    rows.filter((m) => m.available && m.location && !m.hash);
  function syncHashAll() {
    if (!hashAllBtn) return;
    if (batchHashing) {
      hashAllBtn.hidden = false;
      hashAllBtn.textContent = stopBatch ? "Stopping…" : "Stop hashing";
      hashAllBtn.disabled = stopBatch;
      return;
    }
    const q = unhashedQueue();
    hashAllBtn.hidden = q.length === 0;
    hashAllBtn.disabled = false;
    hashAllBtn.textContent = `Hash unhashed (${q.length})`;
  }
  function drawCombos() {
    if (!combosHost) return;
    if (!combos.length) {
      combosHost.replaceChildren();
      return;
    }
    combosHost.innerHTML = `<details class="card card-body"><summary>Hardware-verified combinations (${combos.length})</summary>
      <div class="section-space">${combos
        .map((c) => {
          const parts = [
            c.primaryName,
            c.clipName ? "Encoder: " + c.clipName : "",
            c.vaeName ? "VAE: " + c.vaeName : "",
            c.loraName ? "LoRA: " + c.loraName : "",
          ].filter(Boolean);
          const hashed =
            Boolean(c.primaryHash) &&
            (!c.clipName || Boolean(c.clipHash)) &&
            (!c.vaeName || Boolean(c.vaeHash)) &&
            (!c.loraName || Boolean(c.loraHash));
          return `<div class="list-row"><div class="list-row-main"><h3>${esc(parts.join(" · "))}</h3><p>${c.runs} uncached run${c.runs === 1 ? "" : "s"} · ${c.seconds}s avg${c.peak ? " · " + c.peak + " MiB peak" : ""}${c.pixels ? " · up to " + (c.pixels / 1000000).toFixed(2) + " MP" : ""} · ${hashed ? "hashed" : "unhashed"}</p></div><span class="pill green">Verified</span></div>`;
        })
        .join("")}</div></details>`;
  }
  function draw() {
    const favorites = pins();
    const matches = rows.filter(
      (m) =>
        (!category.value || category.value === m.category) &&
        (!arch.value || arch.value === m.architecture) &&
        (!onlyPinned || favorites.includes(m.name)) &&
        [m.name, m.architecture, m.location, labels[m.category]]
          .join(" ")
          .toLowerCase()
          .includes(search.value.trim().toLowerCase()),
    );
    status.textContent =
      rows.filter((m) => m.available).length +
      " installed · " +
      matches.length +
      " shown" +
      (absent.length ? " · Missing nodes: " + absent.join(", ") : "");
    list.innerHTML =
      matches
        .map((m) => {
          const canUse =
            m.available &&
            ((m.category === "checkpoints" && m.architecture === "SDXL") ||
              (m.category === "diffusion_models" &&
                m.architecture === "Anima"));
          const s = m.stats;
          const scopeLabel =
            s?.scope === "hash" ? "by SHA-256" : "by filename · unhashed";
          return `<article class="card model-record" data-index="${rows.indexOf(m)}"><div class="card-body">
 <div class="model-heading"><span class="pill ${m.available ? "purple" : "amber"}">${esc(labels[m.category])}</span><b>${esc(m.architecture)}</b><span>${m.size ? (m.size / 1073741824).toFixed(2) + " GiB" : ""}</span></div>
 <h3>${esc(m.name)}</h3><p>${esc(m.available ? m.location || "No verified physical path" : "Unavailable · saved references retained")}</p>
 ${s ? `<p>${s.runs} measured runs · ${s.seconds}s average${s.peak ? " · " + s.peak + " MiB peak" : ""} · <span>${scopeLabel}</span>${m.filenameStats ? ` <small>(${m.filenameStats.runs} total by filename)</small>` : ""}</p>` : ""}
 <div class="clip-actions">${canUse ? '<button class="small primary" data-do="use">Use in Studio</button>' : ""}
 <button class="small" data-do="pin">${favorites.includes(m.name) ? "★ Unpin" : "☆ Pin"}</button>
 <button class="small" data-do="gallery">Gallery</button>
 ${m.location && !m.hash ? '<button class="small quiet" data-do="hash">Calculate SHA-256</button>' : ""}
 ${m.id && modelDefaults(m.id) ? '<button class="small quiet" data-do="forget">Clear defaults</button>' : ""}</div>
 ${m.hash ? `<p><code>SHA-256 · ${esc(m.hash)}</code></p>` : ""}</div></article>`;
        })
        .join("") ||
      "<p>No matching models. Check filters or refresh after adding files.</p>";
    syncHashAll();
    drawCombos();
  }
  async function refresh() {
    if (busy || !host.isConnected) return;
    busy = true;
    const button = document.querySelector("#scan-models");
    button.disabled = true;
    try {
      const result = await (await station("models")).json();
      if (!host.isConnected) return;
      rows = result.models;
      combos = Array.isArray(result.combos) ? result.combos : [];
      absent = result.absent;
      const before = arch.value;
      arch.length = 1;
      for (const value of new Set(rows.map((m) => m.architecture)))
        arch.add(new Option(value, value));
      arch.value = Array.from(arch.options).some((o) => o.value === before)
        ? before
        : "";
      draw();
    } catch {
      status.textContent =
        "Cannot verify models right now. Check ComfyUI and refresh.";
      list.replaceChildren();
    } finally {
      button.disabled = false;
      busy = false;
    }
  }
  if (hashAllBtn) {
    hashAllBtn.onclick = async () => {
      if (batchHashing) {
        stopBatch = true;
        if (hashProgress) {
          hashProgress.hidden = false;
          hashProgress.textContent = "Stopping after current file…";
        }
        syncHashAll();
        return;
      }
      const queue = unhashedQueue();
      if (!queue.length) return;
      batchHashing = true;
      stopBatch = false;
      syncHashAll();
      let done = 0;
      try {
        for (let i = 0; i < queue.length; i++) {
          if (stopBatch || !host.isConnected) break;
          const m = queue[i];
          if (hashProgress) {
            hashProgress.hidden = false;
            hashProgress.textContent = `Hashing ${i + 1} of ${queue.length}: ${m.name}…`;
          }
          const res = await (
            await station("models/" + m.id + "/hash", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
              signal: AbortSignal.timeout(300000),
            })
          ).json();
          m.hash = res.hash;
          done++;
          if (host.isConnected) draw();
        }
        if (hashProgress && host.isConnected) {
          hashProgress.hidden = false;
          hashProgress.textContent = stopBatch
            ? `Stopped after hashing ${done} of ${queue.length} model(s).`
            : `Hashed ${done} model(s).`;
        }
      } catch (err) {
        if (hashProgress && host.isConnected) {
          hashProgress.hidden = false;
          hashProgress.textContent = `Stopped after ${done} model(s): ${err.message}`;
        }
        toast(err.message);
      } finally {
        batchHashing = false;
        stopBatch = false;
        syncHashAll();
        if (host.isConnected) await refresh();
      }
    };
  }
  search.oninput = category.onchange = arch.onchange = draw;
  pin.onclick = () => {
    onlyPinned = !onlyPinned;
    pin.setAttribute("aria-pressed", String(onlyPinned));
    draw();
  };
  list.onclick = async (e) => {
    const b = e.target.closest("[data-do]");
    if (!b) return;
    const m = rows[Number(b.closest("article").dataset.index)];
    try {
      switch (b.dataset.do) {
        case "use":
          choose(m);
          return;
        case "gallery":
          browse(m.name);
          return;
        case "forget":
          if (!client)
            throw Error("Workspace unavailable. Check the server connection.");
          await client.deleteModelDefaults(m.id);
          break;
        case "pin": {
          if (!client)
            throw Error("Workspace unavailable. Check the server connection.");
          const p = pins();
          await client.savePins(
            p.includes(m.name)
              ? p.filter((n) => n !== m.name)
              : [...p, m.name],
          );
          break;
        }
        case "hash": {
          b.disabled = true;
          b.textContent = "Reading file…";
          try {
            m.hash = (
              await (
                await station("models/" + m.id + "/hash", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: "{}",
                  signal: AbortSignal.timeout(300000),
                })
              ).json()
            ).hash;
          } finally {
            b.disabled = false;
            b.textContent = "Calculate SHA-256";
          }
          await refresh();
          return;
        }
      }
      draw();
    } catch (err) {
      toast(err.message);
    }
  };
  document.querySelector("#scan-models").onclick = refresh;
  refresh();
  const interval = setInterval(() => {
    if (!host.isConnected) clearInterval(interval);
    else if (
      !batchHashing &&
      !document.hidden &&
      !host.contains(document.activeElement)
    )
      refresh();
  }, 30000);
}
