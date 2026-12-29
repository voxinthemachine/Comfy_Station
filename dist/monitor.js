const duration = (ms) => {
  if (ms == null) return "—";
  const seconds = Math.max(0, Math.round(ms / 1000));
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
};
export const monitorView = ({ compact = false } = {}) => `<section class="card live-panel${compact ? " live-compact" : ""}" id="live" data-compact="${compact ? "1" : "0"}">
<div class="card-head"><h2>${compact ? "Active generations" : "Live monitor"}</h2><span class="pill" id="queue-state">Connecting…</span></div>
<div id="telemetry"${compact ? " hidden" : ""}></div><div id="live-jobs"></div>
<p id="live-message" role="status"></p></section>`;

export function mountMonitor(host, { station, esc, toast, refreshJobs }) {
  if (host.dataset.bound) return;
  host.dataset.bound = "1";
  const el = (id) => host.querySelector("#" + id);
  const message = el("live-message");
  let active = [],
    pending = false,
    hadActive = false;
  function meter(label, value, limit, unit) {
    const available =
      Number.isFinite(value) && Number.isFinite(limit) && limit > 0;
    return `<div class="metric"><span>${label}</span><b>${available ? value + unit : "—"}</b>${available ? `<progress value="${value}" max="${limit}" aria-label="${label}"></progress>` : ""}</div>`;
  }
  function device(d) {
    const memory =
      d.used != null && d.total
        ? (d.used / 1024).toFixed(1) +
          " / " +
          (d.total / 1024).toFixed(1) +
          " GiB"
        : "—";
    return `<div class="gpu-line"><div><small>GPU host · all processes</small><h3>${esc(d.name)}</h3></div>
 ${meter("Utilization", d.utilization, 100, "%")}
 <div class="metric"><span>VRAM</span><b>${memory}</b>${d.total && d.used != null ? `<progress aria-label="VRAM" value="${d.used}" max="${d.total}"></progress>` : ""}</div>
 ${meter("Temperature", d.temperature == null ? null : Math.round(d.temperature), 100, " °C")}</div>`;
  }
  function draw(row, j) {
    const waiting = j.place > 0;
    if (!row.children.length)
      row.innerHTML = `<div class="preview"></div><div class="live-info"></div><button class="small" type="button"></button>`;
    const preview = row.querySelector(".preview");
    preview.hidden = waiting;
    if (!waiting && preview.dataset.version !== (j.preview || "none")) {
      preview.dataset.version = j.preview || "none";
      if (j.preview) {
        const image = new Image();
        image.alt = "Temporary sampling preview";
        image.onerror = () => {
          if (preview.contains(image)) {
            preview.textContent = "Preview unavailable";
            delete preview.dataset.version;
          }
        };
        image.src = "/api/jobs/" + j.id + "/preview";
        preview.replaceChildren(image);
      } else preview.textContent = "No preview yet";
    }
    const stale = j.lastStep && Date.now() - j.lastStep > 15000;
    const baseStage = j.stage || (j.node ? "Node " + j.node : "Executing");
    const stage =
      j.samplerCount > 1 && j.samplerIndex != null
        ? `Sampler ${j.samplerIndex} of ${j.samplerCount} · ${baseStage}`
        : baseStage;
    const connText = !j.connected
      ? "Reconnecting to events…"
      : j.value == null
        ? `Running ${esc(baseStage)} · Waiting for stage completion`
        : "Live events";
    const runtimeText =
      j.startedAt != null
        ? "Execution time " + duration(Date.now() - j.startedAt)
        : j.observedAt != null
          ? "Observed elapsed " +
            duration(Date.now() - j.observedAt) +
            " (started before Station connected)"
          : "Elapsed —";
    let etaText = "";
    if (!stale) {
      if (j.workflowEtaKind === "samplers_only" && j.workflowEta != null)
        etaText =
          " · ~" +
          duration(j.nodeEta) +
          " left in this sampler · ~" +
          duration(j.workflowEta) +
          " est. remaining (samplers only; excludes load/decode)";
      else if (j.workflowEtaKind === "node_only_multi_stage") {
        if (j.nodeEta != null)
          etaText += " · ~" + duration(j.nodeEta) + " left in this sampler";
        if (j.remainingSamplers > 0)
          etaText +=
            " · " +
            j.remainingSamplers +
            " more sampler" +
            (j.remainingSamplers === 1 ? "" : "s") +
            " remaining";
      } else if (j.eta != null)
        etaText = " · ~" + duration(j.eta) + " left in this node";
    }
    const progress =
      j.value != null && j.max > 0
        ? `<div class="live-step"><strong>Step ${j.value} / ${j.max}</strong> · ${Math.round((100 * j.value) / j.max)}%</div><progress aria-label="Node progress" value="${j.value}" max="${j.max}"></progress>`
        : "";
    row.querySelector(".live-info").innerHTML = `<h3>${esc(j.name)}</h3>${
      waiting
        ? `<p>Waiting · #${j.place} in the pending queue</p>`
        : `<p>${esc(stage)} · ${connText}</p>${progress}
 <small>${runtimeText}${etaText}${stale ? " · Waiting for next step" : ""}</small>`
    }`;
    const button = row.querySelector("button");
    button.disabled = j.cancelling || pending;
    button.textContent = j.cancelling
      ? "Cancellation requested"
      : waiting
        ? "Cancel queued job"
        : "Stop this job";
  }
  function show(data) {
    const { running, pending: queued, devices } = data;
    el("queue-state").textContent =
      running == null
        ? "Queue unavailable"
        : running + " running · " + queued + " waiting";
    el("telemetry").innerHTML = devices.length
      ? devices.map(device).join("")
      : "<p>GPU telemetry unavailable</p>";
    active = data.active;
    const list = el("live-jobs");
    for (const row of [...list.children])
      if (!active.some((j) => j.id === row.dataset.jobId)) row.remove();
    active.forEach((j, index) => {
      let row = list.querySelector(`[data-job-id="${CSS.escape(j.id)}"]`);
      if (!row) {
        row = document.createElement("article");
        row.dataset.jobId = j.id;
      }
      if (list.children[index] !== row)
        list.insertBefore(row, list.children[index] || null);
      draw(row, j);
    });
    message.textContent =
      running == null
        ? "ComfyUI queue unavailable. Saved job states are retained."
        : running + queued > active.length
          ? "Queue counts include other clients. Only Station jobs are shown here."
          : active.length
            ? "Previews are temporary. Estimates exclude model loading and decode."
            : "No active generations.";
    if (running != null) {
      if (hadActive && !active.length) refreshJobs(true);
      hadActive = active.length > 0;
    }
  }
  el("live-jobs").onclick = async (e) => {
    const button = e.target.closest("button");
    if (!button || pending) return;
    const job = active.find((j) => j.id === button.parentElement.dataset.jobId);
    if (!job || job.cancelling) return;
    if (
      !confirm(
        `Cancel “${job.name}”? This removes it if queued or interrupts it if running. Other jobs are unaffected.`,
      )
    )
      return;
    pending = true;
    button.disabled = true;
    try {
      const response = await station("jobs/" + job.id + "/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      toast(await response.json());
    } catch (e) {
      toast(e.message);
    } finally {
      pending = false;
    }
  };
  async function update() {
    if (!host.isConnected) return;
    if (!document.hidden || active.length || !el("telemetry").textContent) {
      try {
        const response = await station("monitor", {
          signal: AbortSignal.timeout(9500),
        });
        const data = await response.json();
        if (host.isConnected) show(data);
      } catch {
        active = [];
        el("queue-state").textContent = "Disconnected";
        el("live-jobs").replaceChildren();
        el("telemetry").replaceChildren();
        message.textContent =
          "Station unavailable. Reconnecting without resubmitting…";
      }
    }
    if (host.isConnected) setTimeout(update, active.length && !document.hidden ? 950 : 2500);
  }
  update();
}
