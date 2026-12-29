// Visual inspection only: no reference image is sent to the sampler.
export const faceTraits = [
  "Cheekbone width and contour",
  "Jaw taper and chin",
  "Eye shape and tilt",
  "Eye spacing",
  "Brow height and arch",
  "Nose shape",
  "Mouth shape and proportions",
];
export const bodyTraits = [
  "Head size relative to body",
  "Shoulder width and upper frame",
  "Torso length and waist position",
  "Waist-to-hip silhouette",
  "Leg length and thigh proportions",
  "Arm length and joint placement",
  "Requested camera framing",
  "Requested pose",
];
export const genericTraits = [
  "Face shape & structure",
  "Eyes",
  "Hair style & color",
  "Distinctive markings / features",
  "Body proportions",
  "Overall identity match",
];
export function normalizeTraits(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw))
    throw Error("Custom benchmark traits must be a list of strings.");
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string")
      throw Error("Custom benchmark traits must be strings.");
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (/[\x00-\x1f]/.test(trimmed))
      throw Error("Custom benchmark traits cannot contain control characters.");
    if (trimmed.length > 80)
      throw Error("Each custom benchmark trait must be 80 characters or fewer.");
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  if (out.length > 20)
    throw Error("Maximum 20 custom benchmark traits per character.");
  return out.length ? out : undefined;
}
export function identityTraitsFor(profile) {
  try {
    const custom = normalizeTraits(profile?.traits);
    if (custom?.length) return custom;
  } catch {}
  return genericTraits;
}
export const marks = ["Match", "Different", "Unobservable"];
export function summarize(reviews, dimensions = genericTraits) {
  return dimensions.map((trait) => {
    const count = (mark) => reviews.filter((r) => r[trait] === mark).length;
    const matched = count("Match"),
      observed = matched + count("Different");
    return { trait, matched, observed, hidden: count("Unobservable") };
  });
}

export function benchmark({
  root,
  run,
  references,
  post,
  safe,
  esc,
  image,
  toast,
}) {
  const trialKind = run.config.identityTrial?.kind;
  const suite = !!run.config.validation;
  const paired =
    suite ||
    trialKind === "reference" ||
    run.cells.some((c) => Boolean(c.plan?.controlJob));
  const label = (r) =>
    !r.run
      ? "Approved · r" + r.profileId + " · " + r.name
      : [
          r.name,
          "r" + r.profileId,
          r.preset + (r.neutral ? " neutral" : " saved pose"),
          (r.run === run.id && run.cells[r.n].plan.check) || r.wardrobe,
          r.seed,
          r.run.slice(0, 8),
          "#" + (r.n + 1),
        ].join(" · ");
  let dirty = false;
  const current = references.filter((r) => r.run === run.id);
  if (!current.length) return;
  const reference = references.find((r) => r.job === run.reference);
  const scores = new Map(
    run.assessments
      .filter((a) => a.reference === run.reference)
      .map((a) => [a.job, a.ratings]),
  );
  const candidates = current.filter((r) => r.job !== reference?.job);
  const activeIdentityTraits = identityTraitsFor(run.config.profile);
  const knownKeys = new Set([
    ...activeIdentityTraits,
    ...faceTraits,
    ...bodyTraits,
  ]);
  const legacyTraits = [
    ...new Set(
      run.assessments.flatMap((a) =>
        Object.keys(a.ratings || {}).filter((k) => !knownKeys.has(k)),
      ),
    ),
  ];
  const groups = {
    body: bodyTraits,
    face: faceTraits,
    identity: activeIdentityTraits,
    ...(legacyTraits.length ? { saved: legacyTraits } : {}),
  };
  const focusLabels = {
    body: "Body and framing",
    face: "Facial structure",
    identity: "Full identity",
    saved: "Saved historical traits",
  };
  root.innerHTML = `<details class="section-space" ${reference && !run.active ? "open" : ""}><summary>Identity benchmark</summary>
 <p>Choose a visual reference from any verified run. This does not change prompts or start generation. Each reference keeps separate ratings.</p>
 <label class="field">Reference<select id="anchor"><option value="">Select an image</option>${references.map((r) => `<option value="${r.job}" ${r === reference ? "selected" : ""}>${esc(label(r))}</option>`).join("")}</select></label>
 <div class="button-row"><button id="pin">Set reference</button></div>
 <div id="inspection"></div></details>`;
  const find = (s) => root.querySelector(s);
  find("#pin").onclick = safe(async () => {
    const job = find("#anchor").value;
    if (!job) throw Error("Select a verified image");
    if (
      dirty &&
      !confirm("Switch reference? Unsaved ratings will be discarded.")
    )
      return;
    await post("reference", { id: run.id, job });
    run.reference = job;
    benchmark({ root, run, references, post, safe, esc, image, toast });
  });
  if (!reference) return;
  find("#inspection").innerHTML = `<p>Reference: ${esc(label(reference))}</p>
 <label class="field">Review focus<select id="focus">${Object.keys(groups)
   .map((k) => `<option value="${k}">${focusLabels[k]}</option>`)
   .join("")}</select></label>
 <div id="summary"></div>
 ${
   !candidates.length
     ? "Choose a reference from a different run to compare this result."
     : `
 <label class="field">Compare against<select id="candidate">${candidates.map((r) => `<option value="${r.job}">${esc(label(r))}</option>`).join("")}</select></label>
 <div class="button-row"><button id="zoom">Show full frames</button></div>
 <div id="identity-frames" style="display:grid;grid-template-columns:repeat(${paired ? 3 : 2},minmax(190px,1fr));gap:10px;overflow:auto">
 ${(paired ? ["Reference", "Same-seed original", "Trial"] : ["Reference", "Candidate"]).map((name, i) => `<div style="min-width:0"><strong>${name}</strong><div style="overflow:auto;aspect-ratio:1.2"><img alt="${name}" style="display:block;width:160%;max-width:none" id="frame${i}"></div></div>`).join("")}</div>
 <p>Scroll each view to align faces. Compare the candidate with the reference, allowing for pose and expression. Mark hidden features unobservable. Distinctive markings are separate from facial structure.</p>
 <p id="body-guide" hidden>Compare visible proportions, allowing for perspective and clothing. Mark hidden or cropped anatomy unobservable, not a match. Rate the shot and pose against the request, separately from anatomy.</p>
 <form class="fields"></form>`
 }`;
  let focus =
    suite || trialKind === "reference"
      ? "identity"
      : run.approval
        ? "face"
        : "identity";
  if (!Object.hasOwn(groups, focus)) focus = "identity";
  find("#focus").value = focus;
  let dimensions = groups[focus];
  const reviewed = (job) =>
    dimensions.every((k) => marks.includes(scores.get(job)?.[k]));
  function summary() {
    const reviews = candidates
      .filter((r) => reviewed(r.job))
      .map((r) => scores.get(r.job));
    find("#summary").innerHTML =
      `<p>${reviews.length} / ${candidates.length} comparisons rated · Matches / observable</p><div class="fields">${summarize(
        reviews,
        dimensions,
      )
        .map(
          (s) =>
            `<div>${esc(s.trait)}: <strong>${s.observed ? s.matched + "/" + s.observed : "—"}</strong> · ${s.hidden} unobservable</div>`,
        )
        .join("")}</div>`;
  }
  summary();
  if (!candidates.length) {
    find("#focus").disabled = true;
    return;
  }
  let zoom = true;
  const candidate = find("#candidate"),
    form = find("form");
  function align(img) {
    img.style.width = zoom
      ? focus === "face"
        ? "210%"
        : "160%"
      : "100%";
    img.parentElement.style.aspectRatio = zoom ? "1.2" : "auto";
    img.parentElement.scrollLeft =
      (img.scrollWidth - img.parentElement.clientWidth) / 2;
    img.parentElement.scrollTop = zoom
      ? img.scrollHeight * (focus === "face" ? 0.08 : 0)
      : 0;
  }
  for (const img of root.querySelectorAll("img")) img.onload = () => align(img);
  find("#frame0").src = image(reference.job);
  find("#zoom").onclick = (e) => {
    zoom = !zoom;
    e.target.textContent = zoom ? "Show full frames" : "Inspect faces";
    root.querySelectorAll("img").forEach(align);
  };
  let selected;
  function flagReviewed() {
    for (const option of candidate.options) {
      const entry = candidates.find((r) => r.job === option.value);
      option.textContent =
        (reviewed(entry.job) ? "Rated · " : "") + label(entry);
    }
  }
  flagReviewed();
  candidate.value = (
    candidates.find((r) => !reviewed(r.job)) ?? candidates[0]
  ).job;
  function render() {
    if (dirty && !confirm("Discard unsaved ratings?")) {
      candidate.value = selected;
      return;
    }
    dirty = false;
    selected = candidate.value;
    find("#body-guide").hidden = focus !== "body";
    if (paired) {
      const cell = run.cells[candidates.find((r) => r.job === selected).n];
      const index = cell.plan.controlIndex;
      const control = suite
        ? index == null
          ? null
          : run.cells[index].attempts.at(-1)?.job
        : cell.plan.controlJob;
      const frame = find("#frame1");
      frame.parentElement.parentElement.hidden = !control;
      find("#identity-frames").style.gridTemplateColumns =
        "repeat(" + (control ? 3 : 2) + ",minmax(190px,1fr))";
      if (control) frame.src = image(control);
      else frame.removeAttribute("src");
      align(find("#frame0"));
    }
    find(paired ? "#frame2" : "#frame1").src = image(selected);
    const ratings = scores.get(selected) || {};
    const readOnly = focus === "saved";
    form.innerHTML =
      dimensions
        .map(
          (k) =>
            `<label class="field">${esc(k)}<select ${readOnly ? "disabled" : "required"} name="${esc(k)}"><option value="">Not rated</option>${marks.map((m) => `<option ${ratings[k] === m ? "selected" : ""}>${m}</option>`).join("")}</select></label>`,
        )
        .join("") +
      (readOnly
        ? `<p class="hint">Historical saved ratings are read-only.</p>`
        : `<button class="primary">Save ${focus} review</button>`);
  }
  find("#focus").onchange = (e) => {
    if (dirty && !confirm("Discard unsaved ratings?")) {
      e.target.value = focus;
      return;
    }
    dirty = false;
    focus = e.target.value;
    zoom = focus !== "body";
    find("#zoom").textContent = zoom ? "Show full frames" : "Inspect faces";
    dimensions = groups[focus];
    root.querySelectorAll("img").forEach(align);
    flagReviewed();
    summary();
    render();
  };
  candidate.onchange = render;
  form.oninput = () => {
    dirty = true;
  };
  form.onsubmit = safe(async (e) => {
    e.preventDefault();
    const job = selected,
      ratings = Object.fromEntries(new FormData(form));
    const saved = await post("assess", {
      id: run.id,
      job,
      reference: reference.job,
      ratings,
    });
    run.assessments = run.assessments.filter(
      (a) => a.job !== job || a.reference !== reference.job,
    );
    run.assessments.push({ job, reference: reference.job, ratings: saved });
    scores.set(job, saved);
    flagReviewed();
    if (job === selected) dirty = false;
    summary();
    toast("Identity review saved");
  });
  render();
}

// Hash the exact bytes shown to the reviewer. The controller independently
// checks the original and embedded workflow again before recording approval.
export function referencePicker({
  onApproved,
  root,
  revision,
  library,
  post,
  safe,
  esc,
  toast,
}) {
  const approved = library.approvals.find((a) => a.profile === revision);
  root.innerHTML = `<details><summary>Visual reference · ${approved ? "Approved" : "Not selected"}</summary>
 <p>Choose an image for saved revision ${revision}. New runs use it for visual review only. Approval does not change prompts, condition the model or replace earlier reviews.</p>
 ${approved ? `<div class="fields"><img style="width:100%;max-width:230px" src="/api/characters/${approved.job}/image" alt="Approved reference"><div><strong>${esc(approved.name)}</strong><p>${esc(new Date(approved.approved).toLocaleString())} · ${approved.width} × ${approved.height}</p><small style="overflow-wrap:anywhere">SHA-256 · ${esc(approved.sha256)}</small></div></div>` : ""}
 <div class="button-row"><button id="choose-visual">${approved ? "Compare alternatives" : "Choose reference"}</button></div><div id="visual-options"></div></details>`;
  const panel = root.querySelector("#visual-options");
  root.querySelector("#choose-visual").onclick = safe(async () => {
    const candidates = await post("visualCandidates", { revision });
    panel.innerHTML = candidates.length
      ? `<p>Completed single-PNG jobs matching this profile. Inspect the face and hair before approving.</p>
  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr));gap:14px">
  ${candidates.map((c, i) => `<article><img loading="lazy" style="width:100%;aspect-ratio:1;object-fit:cover;object-position:top" src="/api/outputs/${c.output}/download" alt="Candidate ${i + 1}"><p>${esc(c.name)} · ${esc(c.seed)}</p><button data-inspect="${i}">Inspect original</button></article>`).join("")}</div><div id="visual-preview"></div>`
      : "<p>No matching single-image jobs found.</p>";
    for (const btn of panel.querySelectorAll("[data-inspect]"))
      btn.onclick = safe(async () => {
        const candidate = candidates[Number(btn.dataset.inspect)];
        const preview = panel.querySelector("#visual-preview");
        const wrapper = document.createElement("div");
        preview.replaceChildren(wrapper);
        wrapper.textContent = "Checking original…";
        const r = await fetch(
          "/api/outputs/" + candidate.output + "/download",
          { redirect: "error" },
        );
        if (!r.ok) throw Error("Original unavailable");
        const bytes = await r.arrayBuffer();
        const sha256 = Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
          (x) => x.toString(16).padStart(2, "0"),
        ).join("");
        wrapper.innerHTML = `<h3>${esc(candidate.name)}</h3><div style="max-height:64vh;overflow:auto"><img style="width:auto;max-width:none" alt="Candidate at native size"></div><button disabled class="primary">Approve for revision ${revision}</button>`;
        const img = wrapper.querySelector("img"),
          approve = wrapper.querySelector("button");
        const url = URL.createObjectURL(
          new Blob([bytes], { type: "image/png" }),
        );
        try {
          img.src = url;
          await img.decode();
        } finally {
          URL.revokeObjectURL(url);
        }
        img.parentElement.scrollLeft =
          (img.width - img.parentElement.clientWidth) / 2;
        wrapper.scrollIntoView({ block: "center" });
        approve.disabled = approved?.job === candidate.job;
        approve.onclick = safe(async () => {
          if (
            !confirm(
              "Use this image as the approved visual reference for saved revision " +
                revision +
                "? Existing runs will not change.",
            )
          )
            return;
          approve.disabled = true;
          try {
            const result = await post("approveVisual", {
              revision,
              job: candidate.job,
              sha256,
              previous: approved?.id ?? null,
            });
            library.approvals.unshift(result);
            onApproved?.(result.id);
            if (root.isConnected) {
              referencePicker({
                onApproved,
                root,
                revision,
                library,
                post,
                safe,
                esc,
                toast,
              });
              root.querySelector("details").open = true;
            }
            toast("Visual reference approved");
          } finally {
            approve.disabled = false;
          }
        });
      });
  });
}
