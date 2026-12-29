import { modes, poseGuides, referenceCrop } from "./reference-framing.mjs";

// Shared by new matrices and matched, single-cell trials. Only the server
// resolves file paths, adapter identities and ComfyUI wiring.
export function modePicker({
  root,
  profileId,
  library,
  post,
  station,
  esc,
  safe,
  invalidate,
  matched = false,
}) {
  const find = (s) => root.querySelector(s);
  const options = (entries) =>
    entries
      .map(
        ([key, label]) =>
          `<option value="${esc(String(key))}">${esc(label)}</option>`,
      )
      .join("");
  const choices = Object.entries(modes).filter(
    ([key]) => !matched || key !== "text",
  );
  const group = "mode-" + crypto.randomUUID();
  root.className = "mode-picker";
  root.innerHTML = `<fieldset><legend>Conditioning</legend><div class="mode-list">${choices.map(([key, m], i) => `<label><input type="radio" name="${group}" value="${key}" ${!i ? "checked" : ""}><strong>${m.label}</strong><span>${m.use}</span></label>`).join("")}</div></fieldset>
 <p data-help aria-live="polite"></p>
 <div data-settings hidden>
 <div class="mode-layout">
  <div class="mode-thumbs"><div class="mode-image" hidden><img alt="Selected source"><i hidden></i></div><img data-guide-image hidden alt="Hybrid pose guide"></div>
  <div class="mode-fields">
   <label class="field">Reference input<select data-source></select></label>
   <label class="field">Add another PNG · 16 MiB max<input type="file" accept="image/png" data-upload></label>
   <small>Saved privately on Station. This does not replace the approved identity. The complete PNG, including metadata, goes to local ComfyUI on execution.</small>
   <label class="field" data-head>Source framing<select data-crop><option value="head">Near portrait · head crop</option><option value="tight">Standing figure · tighter head crop</option></select></label>
   <label class="field" data-pose-label hidden>Pose guide<select data-pose>${options(Object.entries(poseGuides))}</select></label>
   <label class="field">Reference guidance<select data-guidance><option value="1">1.0 · light</option><option value="2.5" selected>2.5 · tested</option><option value="4.5">4.5 · stronger</option></select></label>
   <small data-region-info></small>
  </div>
 </div>
 <p class="hint amber">Non-commercial, non-production evaluation only. The input crop does not set the output composition.</p>
 <div class="button-row"><button data-check>Check compatibility</button><span role="status" data-status></span></div>
 </div>`;
  let sources = [],
    busy = false,
    version = 0;
  function source() {
    return sources.find((s) => String(s.id) === find("[data-source]").value);
  }
  function refresh(preferred, initial = false) {
    const approved = library.approvals.find((a) => a.profile === profileId);
    sources = [...(approved ? [approved] : []), ...library.sources];
    const selector = find("[data-source]");
    const previous = preferred ?? selector.value;
    selector.innerHTML = options([
      ...(approved ? [] : [["", "Choose a PNG or approve a reference"]]),
      ...sources.map((s) => [
        s.id,
        (s.kind === "upload" ? "PNG · " : "Approved · ") +
          s.name +
          " · " +
          s.width +
          "×" +
          s.height,
      ]),
    ]);
    if (sources.some((s) => String(s.id) === String(previous)))
      selector.value = String(previous);
    update(initial);
  }
  const mode = () => find('input[type="radio"]:checked').value;
  const framing = () =>
    ["head", "hybrid"].includes(mode()) ? find("[data-crop]").value : mode();
  const pose = () => find("[data-pose]").value;
  function update(initial = false) {
    version++;
    if (!initial) invalidate();
    const key = mode();
    find("[data-help]").textContent = modes[key].detail;
    find("[data-settings]").hidden = key === "text";
    find("[data-status]").textContent = "";
    if (key === "text") return;
    const hybrid = key === "hybrid";
    find("[data-head]").hidden = !["head", "hybrid"].includes(key);
    find("[data-pose-label]").hidden = !hybrid;
    const guide = find("[data-guide-image]");
    guide.hidden = !hybrid;
    if (hybrid) guide.src = "/pose-guides/" + pose() + ".png";
    const ref = source();
    const area = find(".mode-image");
    area.hidden = !ref;
    const info = find("[data-region-info]");
    if (!ref) {
      info.textContent =
        "An input image is required. Use Text only to generate without one.";
      return;
    }
    const img = find(".mode-image img");
    img.src = "/api/characters/" + ref.job + "/image";
    const crop = referenceCrop(framing(), ref);
    const rect = find(".mode-image i");
    rect.hidden = !crop;
    if (crop)
      Object.assign(rect.style, {
        left: (100 * crop.x) / ref.width + "%",
        top: (100 * crop.y) / ref.height + "%",
        width: (100 * crop.width) / ref.width + "%",
        height: (100 * crop.height) / ref.height + "%",
      });
    info.textContent =
      (crop
        ? "Outlined region: " +
          crop.width +
          " × " +
          crop.height +
          " px. Check that the desired features fit."
        : "Entire source. For full body, choose an image that includes both boots.") +
      (hybrid
        ? " The pose map guides the first 12 steps. Match the pose text to the guide."
        : "");
  }
  root.onchange = (e) => {
    if (!e.target.matches("[data-upload]")) update();
  };
  find("[data-upload]").onchange = safe(async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = "";
    if (file.size > 16 * 1024 * 1024) throw Error("Maximum 16 MiB");
    busy = true;
    invalidate();
    e.target.disabled = true;
    try {
      const response = await station("characters/source", {
        method: "POST",
        headers: {
          "Content-Type": "image/png",
          "X-Source-Name": encodeURIComponent(file.name),
        },
        body: file,
      });
      const item = await response.json();
      if (!library.sources.some((s) => s.id === item.id))
        library.sources.unshift(item);
      refresh(item.id);
      find("[data-status]").textContent = "PNG saved as a separate input.";
    } finally {
      busy = false;
      e.target.disabled = false;
    }
  });
  find("[data-source]").onfocus = () => {
    if (
      sources.filter((s) => s.kind === "upload").length !==
      library.sources.length
    )
      refresh();
  };
  const check = find("[data-check]");
  check.onclick = async () => {
    const current = version;
    check.disabled = true;
    const status = find("[data-status]");
    status.textContent = "Checking local nodes and weights…";
    try {
      await post("adapterStatus", {
        mode: mode(),
        framing: framing(),
        pose: pose(),
      });
      if (current === version)
        status.textContent = "Required nodes and weights verified.";
    } catch (e) {
      if (current === version) status.textContent = e.message;
    } finally {
      check.disabled = false;
    }
  };
  refresh(undefined, true);
  return {
    refresh,
    read() {
      if (mode() === "text") return null;
      if (busy) throw Error("Wait for the input to finish uploading");
      const ref = source();
      if (!ref) throw Error("Choose an input PNG or an approved reference");
      return {
        profileId,
        mode: mode(),
        framing: framing(),
        approvalId: ref.id,
        guidance: Number(find("[data-guidance]").value),
        ...(mode() === "hybrid" ? { pose: pose() } : {}),
      };
    },
  };
}
