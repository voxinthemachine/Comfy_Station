import { modelDefaults, saveDefaults } from "./models.js";
import {
  buildGraph,
  defaultsFor,
  rollSeed,
  variationPair,
  mergePrompts,
} from "./recipe.mjs";
import { checkPortable } from "./core.mjs";

const draftKey = "station-studio-tab-v1";
let draft,
  stored = true;
try {
  draft = JSON.parse(sessionStorage.getItem(draftKey) || "null");
} catch {}
function remember(values) {
  draft = values;
  stored = true;
  try {
    sessionStorage.removeItem(draftKey);
    if (values)
      sessionStorage.setItem(draftKey, JSON.stringify(checkPortable(values)));
  } catch {
    stored = false;
  }
}

let choice;
let pendingComparison = null;
export function chooseModel(m) {
  choice = {
    family: m.category === "diffusion_models" ? "separate" : "checkpoint",
    name: m.name,
    id: m.id,
  };
}
export function useSettings(values) {
  choice = undefined;
  remember(values);
}
export function openComparisonSet(set) {
  pendingComparison = set;
  choice = { family: set.family === "separate" ? "separate" : "checkpoint" };
}
export async function mountStudio(
  host,
  {
    station,
    esc,
    submit,
    toast,
    retryConnection,
    remount,
    modal,
    submitPair,
    browseModel,
    workspace,
    onComparisonSaved,
  },
) {
  const error = host.querySelector("#submission-message");
  try {
    const inventory = await (await station("recipe")).json();
    const family =
      pendingComparison?.family ??
      choice?.family ??
      (draft?.clip_name != null
        ? "separate"
        : inventory.templates?.checkpoint?.graph
          ? "checkpoint"
          : inventory.templates?.separate?.graph
            ? "separate"
            : "checkpoint");
    delete host.dataset.noRecipe;
    const separate = family === "separate";
    const recipe = inventory.templates[family];
    if (!recipe?.graph)
      throw Error(
        "Template unavailable: " + (recipe?.missing?.join(", ") || family),
      );
    const primaryCategory = separate ? "diffusion_models" : "checkpoints";
    const primary = (name) =>
      inventory.models.find(
        (m) => m.category === primaryCategory && m.name === name && m.available,
      );
    const verified = defaultsFor(recipe.graph);
    if (!host.isConnected) return;
    const { schema } = recipe;
    const initial = {
      ...verified,
      lora_name: "",
      strength_model: 1,
      strength_clip: 1,
      random: true,
      name: "New generation",
    };
    const openingSaved = pendingComparison;
    pendingComparison = null;
    if (choice && !openingSaved) {
      const selected = choice.name ?? initial.ckpt_name;
      const m = primary(selected);
      const keep = draft
        ? {
            positive: draft.positive,
            negative: draft.negative,
            name: draft.name,
            seed: draft.seed,
            random: draft.random,
          }
        : {};
      remember({
        ...initial,
        ...(m && modelDefaults(m.id)),
        ...keep,
        ckpt_name: selected,
        sourceVersions: choice.id
          ? { [primaryCategory + "/" + selected]: choice.id }
          : {},
      });
      choice = undefined;
    } else if (openingSaved) {
      choice = undefined;
    }
    const getPresets = () => workspace?.snapshot().presets || [];
    const options = (list) =>
      list
        .map((value) => `<option value="${esc(value)}">${esc(value)}</option>`)
        .join("");
    const field = (key, label, html, wide = false) =>
      `<div class="field ${wide ? "full" : ""}"><label for="s-${key}">${label}</label>${html.replace("FIELD", `id="s-${key}" name="${key}"`)}</div>`;
    const select = (key, label, wide = false) =>
      field(
        key,
        label,
        `<select FIELD ${key === "lora_name" ? "" : "required"}>${key === "lora_name" ? '<option value="">None</option>' : '<option value="">Choose an installed option</option>'}${options(schema[key][0])}</select>`,
        wide,
      );
    const number = (key, label, step = 1, wide = false) => {
      const { min, max } = schema[key][1];
      return field(
        key,
        label,
        `<input type="number" required FIELD min="${min}" max="${max}" step="${step}">`,
        wide,
      );
    };
    const form = host.querySelector("form");
    form.modelVersions = inventory.versions;
    form.innerHTML = `<div class="card recipe-choice">
    <label>Workflow<select id="recipe-family"><option value="checkpoint" ${separate ? "" : "selected"}>SDXL · Checkpoint</option><option value="separate" ${separate ? "selected" : ""} ${inventory.templates.separate?.graph ? "" : "disabled"}>Anima · Separate loaders</option></select></label>
    <button type="button" class="small" id="refresh-models">Refresh models</button>
    <button type="button" class="small" id="save-defaults">Save model defaults</button>
    <small id="model-advice"></small></div><div class="grid2">
 <section class="card"><div class="card-head"><h2>Image brief</h2><button type="button" class="small quiet" id="clear-prompts">Clear prompts</button></div>
 <div class="card-body fields">
 <div class="model-line full">${select("ckpt_name", separate ? "Diffusion model" : "Checkpoint")}<button type="button" class="small" id="model-browser">Browse models</button></div>
 ${separate ? select("clip_name", "Text encoder", true) + select("vae_name", "VAE", true) + select("type", "Encoder type") + select("weight_dtype", "Weight dtype") : ""}
 <div class="prompt-actions full"><button type="button" class="small" id="prompt-library">Prompt library</button><button type="button" class="small quiet" id="save-prompts">Save prompts</button></div>
 ${field("positive", "Positive prompt", '<textarea FIELD rows="6" placeholder="Describe the image you want"></textarea>', true)}
 ${field("negative", "Negative prompt", '<textarea FIELD rows="3" placeholder="What should the image avoid?"></textarea>', true)}
 ${field("name", "Job name", '<input FIELD required maxlength="120">', true)}
 ${schema.lora_name[0].length || draft?.lora_name ? select("lora_name", "LoRA", true) : '<input type="hidden" name="lora_name" value="">'}
 ${number("strength_model", "Model strength", "any")}${number("strength_clip", "CLIP strength", "any")}
 </div>
 <details class="preset-tools"><summary>Presets <span id="preset-count"></span></summary>
 <div class="fields">
 <div class="field full"><label for="preset">Saved on server</label><select id="preset"></select></div>
 <div class="field full"><label for="preset-name">New preset name</label><input id="preset-name" maxlength="90" placeholder="Name this setup"></div>
 <div class="button-row full no-margin"><button type="button" id="save-preset">Save preset</button><button type="button" id="remove-preset">Remove</button></div>
 </div></details></section>
 <section class="card"><div class="card-head"><h2>Generation settings</h2><button type="button" class="small quiet" id="reset-recipe">Reset</button></div>
 <div class="card-body fields">
 ${field("ratio", "Aspect ratio", '<select FIELD><option value="">Custom</option><option value="832x1216">Portrait · 13:19</option><option value="1216x832">Landscape · 19:13</option><option value="1024x1024">Square · 1:1</option><option value="768x1024">Portrait · 3:4</option><option value="1024x768">Landscape · 4:3</option><option value="720x1280">Portrait · 9:16</option><option value="1280x720">Landscape · 16:9</option></select>', true)}
 ${number("width", "Width (px)", 8)}${number("height", "Height (px)", 8)}
 <button type="button" id="swap-size" class="small quiet full">⇄ Swap width and height</button>
 ${number("steps", "Steps")}${number("cfg", "CFG", "any")}
 ${select("sampler_name", "Sampler")}${select("scheduler", "Scheduler")}
 ${number("batch_size", "Batch size")}${field("seed", "Seed", '<input type="text" inputmode="numeric" pattern="[0-9]{1,20}" required FIELD autocomplete="off">')}
 <div class="seed-options full"><label><input style="width:auto" type="checkbox" name="random"> Randomize each run</label><button class="small quiet" type="button" id="roll-seed">New fixed seed</button></div>
 <small class="field full" id="cost"></small>
 </div></section></div>
 <div class="studio-actions"><div class="studio-context"><strong id="output-summary"></strong><small id="draft-status"></small></div>
 <button type="button" id="compare-runs">A/B test</button><button type="submit" value="plan" title="Save plan without sending a job">Save plan</button><button type="submit" class="primary" value="live" title="Generate from a prompt with Ctrl+Enter" aria-keyshortcuts="Control+Enter Meta+Enter">Generate</button></div>`;
    const refreshTimer = setInterval(async () => {
      if (!host.isConnected) {
        clearInterval(refreshTimer);
        return;
      }
      if (document.hidden) return;
      try {
        const latest = await (await station("models")).json();
        const files = latest.models.filter((m) => m.available);
        if (
          files.length !== Object.keys(inventory.versions).length ||
          files.some(
            (m) => inventory.versions[m.category + "/" + m.name] !== m.id,
          )
        ) {
          form.querySelector("#refresh-models").textContent =
            "Inventory changed · Refresh";
        }
      } catch {}
    }, 30000);
    let sourceVersions = draft?.sourceVersions || {};
    function selectedVersions(v) {
      const sources = [
        [primaryCategory, v.ckpt_name],
        ["text_encoders", v.clip_name],
        ["vae", v.vae_name],
        ["loras", v.lora_name],
      ];
      return Object.fromEntries(
        sources
          .filter(([, name]) => name)
          .map(([category, name]) => {
            const key = category + "/" + name;
            return [key, sourceVersions[key] || inventory.versions[key]];
          }),
      );
    }
    function replacements(v) {
      return Object.entries(selectedVersions(v))
        .filter(
          ([key, old]) =>
            old && inventory.versions[key] && inventory.versions[key] !== old,
        )
        .map(([key]) => key);
    }
    function reviewChanges(v) {
      const changedFiles = replacements(v);
      if (!changedFiles.length) return true;
      if (
        !confirm(
          "The following files changed since this setup was saved:\n" +
            changedFiles.join("\n") +
            "\nUse the current GPU host files instead?",
        )
      )
        return false;
      sourceVersions = {};
      changed();
      update();
      return true;
    }
    const bar = form.querySelector(".studio-actions");
    bar.prepend(error);
    const summary = form.querySelector("#output-summary");
    const draftStatus = form.querySelector("#draft-status");
    const writeStatus = () => {
      draftStatus.textContent = stored
        ? "Draft kept in this tab"
        : "Unsaved draft · keep this page open";
    };
    function snapshot() {
      const v = read();
      return { ...v, sourceVersions: selectedVersions(v) };
    }
    function changed() {
      remember(snapshot());
      writeStatus();
      error.textContent = "";
    }
    const control = (key) => form.elements.namedItem(key);
    const preset = form.querySelector("#preset");

    const remove = form.querySelector("#remove-preset");
    function list() {
      const presets = getPresets();
      form.querySelector("#preset-count").textContent = presets.length
        ? "(" + presets.length + ")"
        : "";
      remove.disabled = true;
      preset.innerHTML =
        '<option value="">Choose a preset</option>' +
        presets
          .map(
            (p) =>
              `<option value="${esc(p.id)}">${esc(p.name)}</option>`,
          )
          .join("");
    }
    list();
    function read() {
      return Object.fromEntries(
        Object.keys(initial).map((key) => {
          const c = control(key);
          return [
            key,
            key === "seed"
              ? c.value.trim()
              : c.type === "number"
                ? c.valueAsNumber
                : c.type === "checkbox"
                  ? c.checked
                  : c.value,
          ];
        }),
      );
    }
    function update() {
      const v = read();
      summary.textContent = [v.width, v.height, v.batch_size, v.steps].every(
        Number.isFinite,
      )
        ? v.width +
          " × " +
          v.height +
          " · " +
          v.steps +
          " steps · " +
          v.batch_size +
          (v.batch_size === 1 ? " image" : " images")
        : "Check generation settings";
      const m = primary(v.ckpt_name);
      const hints = [];
      if (replacements(v).length)
        hints.push("Saved model files have changed. Review before submitting.");
      if (!m) hints.push("Model unavailable. Refresh or choose a replacement.");
      else {
        if (m.stats) {
          hints.push(
            m.stats.runs +
              " measured runs · " +
              m.stats.seconds +
              "s average" +
              (m.stats.peak ? " · " + m.stats.peak + " MiB peak" : "") +
              (m.stats.scope === "hash" ? " (by SHA-256)" : " (by filename)"),
          );
          if (v.width * v.height * v.batch_size > m.stats.pixels)
            hints.push(
              "Above previous successful pixel count. Start with batch 1.",
            );
        }
        const comboList = Array.isArray(inventory.combos)
          ? inventory.combos
          : [];
        const matchedCombo = comboList.find(
          (c) =>
            c.primaryCategory === primaryCategory &&
            c.primaryName === v.ckpt_name &&
            c.clipName === (separate ? v.clip_name || "" : "") &&
            c.vaeName === (separate ? v.vae_name || "" : "") &&
            c.loraName === (v.lora_name || ""),
        );
        if (matchedCombo) {
          hints.push(
            "Hardware-verified combination (" +
              matchedCombo.runs +
              " run" +
              (matchedCombo.runs === 1 ? "" : "s") +
              " · " +
              matchedCombo.seconds +
              "s avg" +
              (matchedCombo.peak ? " · " + matchedCombo.peak + " MiB peak" : "") +
              ")",
          );
        } else {
          hints.push(
            "Untested combination on this GPU host — start with batch 1.",
          );
        }
        if (modelDefaults(m.id)) hints.push("Saved defaults available");
        if (separate && v.ckpt_name !== verified.ckpt_name)
          hints.push(
            "New diffusion model: verify the encoder and VAE before generation.",
          );

        if (
          separate &&
          ["clip_name", "type", "weight_dtype", "vae_name"].some(
            (k) => v[k] !== verified[k],
          )
        )
          hints.push(
            "Component combination differs from the verified template. Check compatibility.",
          );
        if (v.lora_name)
          hints.push("Confirm LoRA compatibility with this model.");
      }
      if (
        [...form.querySelectorAll("select")].some(
          (c) => c.selectedOptions[0]?.dataset.missing,
        )
      )
        hints.push("Unavailable selection. Choose a replacement explicitly.");
      form.querySelector("#model-advice").textContent =
        hints.join(" · ") ||
        "Start with the verified template settings and batch size 1.";
      const size = v.width + "x" + v.height;
      control("ratio").value = [...control("ratio").options].some(
        (o) => o.value === size,
      )
        ? size
        : "";
      control("seed").readOnly = v.random;
      for (const k of ["strength_clip", "strength_model"]) {
        control(k).disabled = !v.lora_name;
        control(k).parentElement.style.display = v.lora_name ? "" : "none";
      }
      form.querySelector("#cost").textContent =
        v.width * v.height * v.batch_size > 1100000
          ? "Higher VRAM demand. Reduce batch size or dimensions if memory runs out."
          : "Batch size 1 is recommended for the first run.";
    }
    function load(v) {
      for (const [k, value] of Object.entries({ ...initial, ...v })) {
        if (!Object.hasOwn(initial, k)) continue;
        const c = control(k);
        if (c.type === "checkbox") c.checked = value;
        else {
          if (c.tagName === "SELECT") {
            c.querySelector("[data-missing]")?.remove();
            if (
              value &&
              !Array.from(c.options).some((o) => o.value === value)
            ) {
              const missing = new Option(
                "Unavailable: " + value,
                String(value),
              );
              missing.dataset.missing = "yes";
              c.add(missing);
            }
          }
          c.value = value ?? "";
        }
      }
      update();
    }
    function selectModel(value) {
      const m = primary(value);
      const settings = m && modelDefaults(m.id);
      if (settings) {
        load({ ...read(), ...settings, ckpt_name: value });
        toast("Model defaults applied.");
      } else control("ckpt_name").value = value;
      update();
      changed();
    }
    control("ckpt_name").onchange = () =>
      selectModel(control("ckpt_name").value);
    form.querySelector("#recipe-family").onchange = (e) => {
      choice = { family: e.target.value };
      if (draft == null) remember(snapshot());
      remount();
    };
    form.querySelector("#refresh-models").onclick = () => {
      remember(snapshot());
      remount();
    };
    form.querySelector("#save-defaults").onclick = async () => {
      if (!form.reportValidity()) return;
      try {
        const v = read();
        buildGraph(recipe, v);
        const m = primary(v.ckpt_name);
        if (!m)
          throw Error(
            "Model metadata unavailable. Refresh models and try again.",
          );
        await saveDefaults(m.id, v);
        update();
        toast(
          "Model defaults saved on server. Prompts and seed excluded.",
        );
      } catch (e) {
        error.textContent = e.message;
      }
    };
    form.oninput = (e) => {
      if (!e.target.name) return;
      update();
      changed();
    };
    form.querySelector("#swap-size").onclick = () => {
      const width = control("width"),
        height = control("height");
      [width.value, height.value] = [height.value, width.value];
      update();
      changed();
    };
    const clear = form.querySelector("#clear-prompts");
    let undo;
    function cancelUndo() {
      undo = null;
      clear.textContent = "Clear prompts";
    }
    form.addEventListener("input", cancelUndo);
    clear.onclick = () => {
      if (undo) {
        control("positive").value = undo.positive;
        control("negative").value = undo.negative;
        cancelUndo();
      } else {
        undo = read();
        control("positive").value = control("negative").value = "";
        clear.textContent = "Undo clear";
      }
      changed();
      control("positive").focus();
    };
    const prompts = () => ({
      positive: control("positive").value,
      negative: control("negative").value,
    });
    function applyPrompts(saved, append) {
      const before = prompts();
      const next = mergePrompts(before, saved, append);
      for (const key of ["positive", "negative"])
        control(key).value = next[key];
      undo = before;
      clear.textContent = "Undo remix";
      changed();
      control("positive").focus();
    }
    const openPrompts = (save) =>
      promptDialog({
        modal,
        esc,
        toast,
        workspace,
        pair: prompts(),
        apply: applyPrompts,
        save,
      });
    form.querySelector("#prompt-library").onclick = () => openPrompts(false);
    form.querySelector("#save-prompts").onclick = () => openPrompts(true);
    form.querySelector("#model-browser").onclick = () =>
      modelDialog({
        modal,
        esc,
        station,
        workspace,
        browseModel,
        models: schema.ckpt_name[0],
        current: control("ckpt_name").value,
        choose: selectModel,
      });
    form.querySelector("#roll-seed").onclick = () => {
      control("seed").value = rollSeed();
      control("random").checked = false;
      update();
      changed();
    };
    form.querySelector("#compare-runs").onclick = () => {
      if (!form.reportValidity()) return;
      const base = read();
      if (!reviewChanges(base)) return;
      if (base.random) base.seed = rollSeed();
      comparisonDialog({
        modal,
        esc,
        recipe,
        family,
        base,
        submitPair: (runs, intent) => submitPair(form, runs, intent),
        saveComparison: workspace
          ? (payload) => workspace.createComparison(payload)
          : null,
        onSaved: () => {
          toast("Comparison set saved. Nothing was sent to the GPU host.");
          onComparisonSaved?.();
        },
      });
    };
    // Apply size before input handling resets the ratio selector.
    control("ratio").oninput = (e) => {
      if (e.target.value)
        [control("width").value, control("height").value] =
          e.target.value.split("x");
    };
    preset.onchange = () => {
      const p = getPresets().find((p) => p.id === preset.value);
      remove.disabled = !p;
      if (p) {
        if (
          (p.values.clip_name != null) !== separate ||
          (!schema.lora_name[0].length && p.values.lora_name)
        ) {
          useSettings(p.values);
          remount();
          return;
        }
        sourceVersions = p.values.sourceVersions || {};
        load(p.values);
        changed();
      }
    };
    form.querySelector("#reset-recipe").onclick = () => {
      cancelUndo();
      preset.value = "";
      remove.disabled = true;
      sourceVersions = {};
      load(initial);
      remember(null);
      draftStatus.textContent = "Server defaults restored";
      error.textContent = "";
    };
    form.querySelector("#save-preset").onclick = async () => {
      if (!form.reportValidity()) return;
      const input = form.querySelector("#preset-name");
      const name = input.value.trim();
      if (!name) {
        input.focus();
        error.textContent = "Enter a name for this preset.";
        return;
      }
      try {
        if (!workspace)
          throw Error("Workspace unavailable. Check the server connection.");
        const values = checkPortable(snapshot());
        const saved = await workspace.createPreset({ name, values });
        list();
        preset.value = saved.id;
        remove.disabled = false;
        input.value = "";
        error.textContent = "";
        toast("Preset saved on server.");
      } catch (e) {
        error.textContent = e.message;
      }
    };
    form.querySelector("#remove-preset").onclick = async () => {
      const found = getPresets().find((p) => p.id === preset.value);
      if (found && confirm("Remove “" + found.name + "” from the server?")) {
        try {
          await workspace.deletePreset(found.id);
          list();
          toast("Preset removed.");
        } catch (e) {
          error.textContent = e.message;
        }
      }
    };
    load(draft || initial);
    if (draft) writeStatus();
    else draftStatus.textContent = "Save plan keeps this job unqueued";
    error.textContent = "";
    if (
      [...form.querySelectorAll("select[required]")].some(
        (s) => !s.value || s.selectedOptions[0]?.dataset.missing,
      ) ||
      form.querySelector("[data-missing]")
    )
      error.textContent =
        "An option is no longer installed. Choose a replacement before generating.";
    form.onkeydown = (e) => {
      if (e.isComposing) return;
      if (
        e.key === "Enter" &&
        e.target.matches("textarea") &&
        (e.ctrlKey || e.metaKey)
      ) {
        if (e.repeat) {
          e.preventDefault();
          return;
        }
        e.preventDefault();
        const live = bar.querySelector("[value=live]");
        if (!live.disabled) form.requestSubmit(live);
      } else if (e.key === "Enter" && e.target.id === "preset-name") {
        e.preventDefault();
        form.querySelector("#save-preset").click();
      }
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const v = read();
        if (!v.name.trim()) throw Error("Enter a job name.");
        if (!reviewChanges(v)) return;
        if (v.random) {
          v.seed = rollSeed();
          control("seed").value = v.seed;
        }
        const graph = buildGraph(recipe, v);
        update();
        changed();
        await submit(form, e.submitter?.value || "plan", graph);
      } catch (e) {
        error.textContent = e.message;
      }
    };
    if (openingSaved) {
      comparisonDialog({
        modal,
        esc,
        recipe,
        family,
        base: { ...initial, ...openingSaved.base },
        saved: openingSaved,
        submitPair: (runs, intent) => submitPair(form, runs, intent),
        saveComparison: workspace
          ? (payload) => workspace.createComparison(payload)
          : null,
        onSaved: () => {
          toast("Comparison set saved. Nothing was sent to the GPU host.");
          onComparisonSaved?.();
        },
      });
    }
  } catch (e) {
    if (e.status === 404) {
      host.dataset.noRecipe = "1";
      error.textContent =
        "No baseline workflow template is configured yet. Copy examples/baseline-api.example.json to baseline-api.json (or export your own from ComfyUI), or use API JSON.";
    } else {
      error.textContent =
        "Could not load GPU host models. " +
        e.message +
        " You can still save a plan in API JSON.";
    }
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "small";
    retry.textContent = e.status === 404 ? "Check again" : "Retry connection";
    retry.onclick = () => {
      delete host.dataset.noRecipe;
      retry.disabled = true;
      error.textContent = "Checking GPU host…";
      retryConnection();
    };
    error.append(" ", retry);
  }
}

function promptDialog({ modal, esc, toast, workspace, pair, apply, save }) {
  modal(`<section class="creative" id="prompts">
 <p>Save positive and negative text together, without changing model or sampling settings. Stored on the server.</p>
 <details ${save ? "open" : ""}><summary>Save current prompts</summary>
 <form class="clip-save"><input aria-label="Prompt name" required maxlength="80" placeholder="Name this prompt pair"><button class="primary">Save pair</button></form></details>
 <p role="status"></p><input type="search" placeholder="Search names or prompt text" aria-label="Search prompt library"><div class="creative-list"></div></section>`, { title: "Prompt library" });
  const dialog = document.querySelector("#modal");
  const root = dialog.querySelector("#prompts"),
    list = root.querySelector(".creative-list"),
    search = root.querySelector("[type=search]"),
    form = root.querySelector("form"),
    notice = root.querySelector("[role=status]");
  const allPrompts = () => workspace?.snapshot().prompts || [];
  function draw() {
    try {
      const all = allPrompts();
      const matches = all.filter((v) =>
        [v.name, v.positive, v.negative]
          .join(" ")
          .toLowerCase()
          .includes(search.value.toLowerCase().trim()),
      );
      list.innerHTML =
        matches
          .map(
            (v) => `<article><h3>${esc(v.name)}</h3>
 <p>${esc(v.positive || "No positive prompt")}</p>${v.negative ? `<p><b>Negative:</b> ${esc(v.negative)}</p>` : ""}
 <div class="clip-actions" data-clip="${esc(v.id)}"><button class="small" data-mode="replace">Replace</button><button class="small" data-mode="append">Append</button><button class="small quiet" data-mode="remove">Remove</button></div></article>`,
          )
          .join("") ||
        `<p>${all.length ? "No matching prompts." : "No saved prompts yet. Save the current pair above."}</p>`;
    } catch (e) {
      notice.textContent = e.message;
    }
  }
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      if (!workspace)
        throw Error("Workspace unavailable. Check the server connection.");
      const name = form.querySelector("input").value.trim();
      if (!name || !(pair.positive.trim() || pair.negative.trim()))
        throw Error("Enter a name and at least one prompt.");
      await workspace.createPrompt({ name, ...pair });
      form.reset();
      search.value = "";
      draw();
      notice.textContent = "Prompt pair saved on server.";
    } catch (e) {
      notice.textContent = e.message;
    }
  };
  list.onclick = async (e) => {
    const button = e.target.closest("[data-mode]");
    if (!button) return;
    try {
      const all = allPrompts(),
        saved = all.find((v) => v.id === button.parentElement.dataset.clip);
      if (!saved) {
        draw();
        return;
      }
      if (button.dataset.mode === "remove") {
        if (confirm("Remove “" + saved.name + "” from the server?")) {
          await workspace.deletePrompt(saved.id);
          notice.textContent = "Prompt pair removed.";
          draw();
        }
        return;
      }
      dialog.close();
      apply(saved, button.dataset.mode === "append");
      toast("Prompts updated. Use Undo remix to restore your previous text.");
    } catch (err) {
      notice.textContent = err.message;
    }
  };
  search.oninput = draw;
  draw();
  if (!list.querySelector("article")) root.querySelector("details").open = true;
  (save ? form.querySelector("input") : search).focus();
}

function modelDialog({
  modal,
  esc,
  station,
  workspace,
  browseModel,
  models,
  current,
  choose,
}) {
  modal(`<section class="creative" id="models">
 <p>Pin frequently used models or inspect previous outputs. Selecting a model leaves your prompts untouched.</p>
 <input type="search" aria-label="Search models" placeholder="Filter ${models.length} compatible models"><p role="status"></p><div class="creative-list"></div></section>`, { title: "Compatible models" });
  const dialog = document.querySelector("#modal"),
    root = dialog.querySelector("#models");
  const search = root.querySelector("input"),
    list = root.querySelector(".creative-list");
  const getPins = () => workspace?.snapshot().pins || [];
  function draw() {
    try {
      const pins = getPins();
      const sorted = models
        .filter((m) =>
          m.toLowerCase().includes(search.value.trim().toLowerCase()),
        )
        .sort((a, b) => Number(pins.includes(b)) - Number(pins.includes(a)));
      list.innerHTML =
        sorted
          .map(
            (m) => `<article data-model="${esc(m)}">
 <h3>${esc(m)}</h3>
 <div class="clip-actions">
 <button class="small" data-do="choose" ${m === current ? "disabled" : ""}>${m === current ? "Selected" : "Use model"}</button>
 <button class="small" data-do="pin" aria-pressed="${pins.includes(m)}">${pins.includes(m) ? "★ Pinned" : "☆ Pin"}</button>
 <button class="small quiet" data-do="examples">View examples</button>
 </div><div class="examples"></div></article>`,
          )
          .join("") || "<p>No installed model matches.</p>";
    } catch (e) {
      root.querySelector("[role=status]").textContent = e.message;
    }
  }
  list.onclick = async (e) => {
    const b = e.target.closest("button"),
      item = b?.closest("article");
    if (!item) return;
    const model = item.dataset.model,
      examples = item.querySelector(".examples");
    try {
      switch (b.dataset.do) {
        case "choose":
          dialog.close();
          choose(model);
          break;
        case "pin": {
          if (!workspace)
            throw Error("Workspace unavailable. Check the server connection.");
          const pins = getPins();
          await workspace.savePins(
            pins.includes(model)
              ? pins.filter((v) => v !== model)
              : [...pins, model],
          );
          draw();
          [...list.querySelectorAll("article")]
            .find((el) => el.dataset.model === model)
            ?.querySelector("[data-do=pin]")
            .focus();
          break;
        }
        case "browse":
          dialog.close();
          browseModel(model);
          break;
        case "examples": {
          if (examples.children.length) {
            examples.replaceChildren();
            b.textContent = "View examples";
            return;
          }
          b.disabled = true;
          examples.textContent = "Checking the gallery…";
          const { rows } = await (
            await station("library?q=" + encodeURIComponent(model))
          ).json();
          const images = rows
            .filter((r) => JSON.parse(r.models || "[]").includes(model))
            .slice(0, 4);
          examples.innerHTML =
            (images.length
              ? images
                  .map(
                    (r) =>
                      `<img src="/api/library/${r.id}/thumb" alt="${esc(r.name)}">`,
                  )
                  .join("")
              : "<small>No recent examples identified.</small>") +
            '<button class="small" data-do="browse">Search gallery →</button>';
          b.textContent = "Hide examples";
          break;
        }
      }
    } catch (err) {
      examples.textContent = err.message;
    } finally {
      if (b.dataset.do === "examples") b.disabled = false;
    }
  };
  search.oninput = draw;
  draw();
  search.focus();
}

function comparisonDialog({
  modal,
  esc,
  recipe,
  family,
  base,
  saved = null,
  submitPair,
  saveComparison,
  onSaved,
}) {
  const group = saved?.groupCode || crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const installedModels = recipe.schema.ckpt_name[0];
  const baseModelMissing = !installedModels.includes(base.ckpt_name);
  const otherModels = installedModels.filter((m) => m !== base.ckpt_name);
  modal(`<section class="creative" id="experiment">
 <p>A uses your current settings. Change one input for B. Each run requests one image, regardless of the Studio batch size.</p>
 <label>Change for B<select id="axis"><option value="ckpt_name" ${otherModels.length || saved?.axis === "ckpt_name" ? "" : "disabled"}>Model</option><option value="seed">Seed</option><option value="positive">Positive prompt</option></select></label>
 <div class="variants"><section><b>A · Original</b><p id="original-value"></p></section><section><b>B · Variation</b><div id="alternative"></div></section></div>
 <p id="fixed"></p>
 <details><summary>Review shared settings</summary><p id="review-settings"></p></details>
 <p role="status"></p><div class="clip-actions"><button id="plan-pair">Save comparison set</button><button class="primary" id="queue-pair">Queue 2 jobs</button></div></section>`, { title: saved ? "Saved comparison set" : "Compare two variations" });
  const dialog = document.querySelector("#modal"),
    root = dialog.querySelector("#experiment"),
    find = (s) => root.querySelector(s);
  const axis = find("#axis"),
    error = find("[role=status]"),
    queueBtn = find("#queue-pair");
  if (saved?.axis) axis.value = saved.axis;
  const nextSeed = (s) => {
    try {
      const n = BigInt(String(s).trim());
      return (n >= 18446744073709551615n ? 0n : n + 1n).toString();
    } catch {
      return "1";
    }
  };
  let initialAxisRender = true;
  function checkMissingModels() {
    const missing = [];
    if (baseModelMissing) missing.push(base.ckpt_name);
    if (axis.value === "ckpt_name") {
      const field = find("#alternative").firstElementChild;
      if (field && field.value && !installedModels.includes(field.value))
        missing.push(field.value);
    }
    if (missing.length) {
      error.textContent =
        "Saved model is no longer installed: " +
        [...new Set(missing)].join(", ") +
        ". Review or choose an installed model before queueing.";
      queueBtn.disabled = true;
    } else {
      error.textContent = "";
      queueBtn.disabled = false;
    }
  }
  function change() {
    const key = axis.value;
    const useSavedAlt = initialAxisRender && saved && saved.axis === key;
    initialAxisRender = false;
    find("#original-value").textContent = String(base[key]) || "(empty)";
    if (key === "ckpt_name") {
      const altOptions = [...otherModels];
      if (
        useSavedAlt &&
        saved.alternativeValue &&
        !altOptions.includes(saved.alternativeValue)
      ) {
        altOptions.unshift(saved.alternativeValue);
      }
      find("#alternative").innerHTML =
        `<select aria-label="Model B">${altOptions.map((m) => `<option value="${esc(m)}" ${installedModels.includes(m) ? "" : 'data-missing="yes"'}>${esc(installedModels.includes(m) ? m : "Unavailable: " + m)}</option>`).join("")}</select>`;
      if (useSavedAlt && saved.alternativeValue)
        find("#alternative select").value = saved.alternativeValue;
      find("#alternative select").onchange = checkMissingModels;
    } else if (key === "seed") {
      const val = useSavedAlt ? saved.alternativeValue : nextSeed(base.seed);
      find("#alternative").innerHTML =
        `<input type="text" inputmode="numeric" pattern="[0-9]{1,20}" aria-label="Seed B" required value="${esc(val)}" autocomplete="off">`;
    } else {
      find("#alternative").innerHTML =
        '<textarea rows="6" aria-label="Positive prompt B"></textarea>';
      find("textarea").value = useSavedAlt
        ? saved.alternativeValue
        : base.positive;
    }
    find("#fixed").textContent =
      base.width +
      " × " +
      base.height +
      " · " +
      base.steps +
      " steps" +
      (key === "seed" ? "" : " · Fixed seed " + base.seed);
    find("#review-settings").textContent = [
      key !== "ckpt_name" && "Model: " + base.ckpt_name,
      base.lora_name &&
        "LoRA: " +
          base.lora_name +
          " · " +
          base.strength_model +
          " / " +
          base.strength_clip,
      "Sampler: " +
        base.sampler_name +
        " · " +
        base.scheduler +
        " · CFG " +
        base.cfg,
      key !== "positive" && "Positive: " + base.positive,
      "Negative: " + base.negative,
    ]
      .filter(Boolean)
      .join("\n");
    checkMissingModels();
  }
  async function run(intent) {
    try {
      const field = find("#alternative").firstElementChild;
      if (!field.reportValidity()) return;
      const altValue =
        axis.value === "seed" ? field.value.trim() : field.value;
      const targetGroup =
        intent === "plan" && saved
          ? crypto.randomUUID().replaceAll("-", "").slice(0, 12)
          : group;
      const runs = checkPortable(
        variationPair(recipe, base, axis.value, altValue, targetGroup),
      );
      if (intent === "plan") {
        if (!saveComparison)
          throw Error("Workspace unavailable. Check the server connection.");
        await saveComparison({
          name: base.name.trim(),
          groupCode: targetGroup,
          family,
          axis: axis.value,
          base: checkPortable(base),
          alternativeValue: String(altValue),
          runA: runs[0],
          runB: runs[1],
        });
        dialog.close();
        onSaved?.();
        return;
      }
      if (
        !confirm(
          "Submit A and B as two separate GPU host jobs? The second is submitted only after the first receipt.",
        )
      )
        return;
      dialog.close();
      await submitPair(runs, "live");
    } catch (e) {
      error.textContent = e.message;
    }
  }
  axis.onchange = change;
  change();
  find("#plan-pair").onclick = () => run("plan");
  find("#queue-pair").onclick = () => run("live");
}
