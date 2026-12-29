const alertsKey = "station-alerts-v1";
const themeKey = "station-theme";
const seenKey = "station-notified-v1";
export const UI_MODE_KEY = "station-ui-mode";
export const CREATOR_PAGES = [
  "create",
  "characters",
  "gallery",
  "activity",
  "settings",
];
export const POWER_ONLY_PAGES = [
  "overview",
  "studio",
  "generate",
  "jobs",
  "models",
  "workflows",
  "connections",
  "setup",
  "troubleshooting",
];

export function getUiMode(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(UI_MODE_KEY) === "power" ? "power" : "creator";
  } catch {
    return "creator";
  }
}

export function setUiMode(mode, storage = globalThis.localStorage) {
  const normalized = mode === "power" ? "power" : "creator";
  try {
    storage?.setItem(UI_MODE_KEY, normalized);
  } catch {}
  return normalized;
}

export function defaultPageForMode(mode) {
  return mode === "power" ? "overview" : "create";
}

export function isPowerOnlyPage(page) {
  return POWER_ONLY_PAGES.includes(page);
}

export function mapPageForMode(currentPage, targetMode) {
  if (targetMode === "creator") {
    if (CREATOR_PAGES.includes(currentPage)) return currentPage;
    if (currentPage === "jobs") return "activity";
    return "create";
  }
  if (currentPage === "create") return "studio";
  if (currentPage === "activity") return "jobs";
  if (
    CREATOR_PAGES.includes(currentPage) ||
    POWER_ONLY_PAGES.includes(currentPage)
  ) {
    return currentPage;
  }
  return "overview";
}

export function terminalChanges(previous, rows) {
  return previous === null
    ? []
    : rows.filter(
        (row) =>
          ["Completed", "Failed"].includes(row.status) &&
          row.status !== previous.get(row.id),
      );
}
function enabled() {
  return (
    localStorage.getItem(alertsKey) === "yes" &&
    "Notification" in window &&
    Notification.permission === "granted"
  );
}
function deliver(row) {
  const seen = JSON.parse(localStorage.getItem(seenKey) || "[]");
  if (seen.includes(row.id) || !enabled()) return;
  const note = new Notification(
    row.status === "Failed" ? "Generation failed" : "Generation complete",
    {
      body:
        row.status === "Failed"
          ? "Open Queue for details."
          : row.images
            ? row.images +
              " image" +
              (row.images === 1 ? "" : "s") +
              " ready. Open Queue to view."
            : "Job finished without image outputs.",
      tag: "station-" + row.id,
      icon: "/station.svg",
      silent: true,
    },
  );
  localStorage.setItem(seenKey, JSON.stringify([...seen, row.id].slice(-256)));
  note.onclick = () => {
    window.focus();
    location.hash = getUiMode() === "creator" ? "activity" : "jobs";
    note.close();
  };
}
let previous = null,
  checking = false;
export async function pollAlerts() {
  if (checking) return;
  checking = true;
  try {
    if (!enabled()) {
      previous = null;
      return;
    }
    const response = await fetch("/api/activity", {
      redirect: "error",
      signal: AbortSignal.timeout(7000),
    });
    if (!response.ok) return;
    const rows = await response.json();
    const changes = terminalChanges(previous, rows);
    previous = new Map(rows.map((r) => [r.id, r.status]));
    for (const row of changes) {
      if (navigator.locks)
        await navigator.locks.request("station-notifications", () =>
          deliver(row),
        );
      else deliver(row);
    }
  } catch {
    /* Offline or this client does not support OS notifications. */
  } finally {
    checking = false;
  }
}
export function preferences() {
  return `<section class="card preferences"><div class="card-head"><h2>Appearance, mode &amp; notifications</h2><span class="pill">This device</span></div>
 <div class="card-body fields"><div class="field"><label for="palette">Theme</label><select id="palette"><option value="system">Follow system</option><option value="light">Light</option><option value="dark">Dark</option></select></div>
 <div class="field"><label for="ui-mode-select">Interface mode</label><select id="ui-mode-select"><option value="creator">Creator mode (simplified)</option><option value="power">Power mode (full workbench)</option></select><small>Creator hides ComfyUI technical settings for streamlined character &amp; scene generation. Power unlocks all models, matrices, and API tools.</small></div>
 <div class="field full"><label for="alerts">Generation notifications</label><button type="button" id="alerts"></button><small id="alerts-note" role="status"></small></div></div></section>`;
}
export function bindPreferences(toast, onUiModeChange) {
  const palette = document.querySelector("#palette");
  if (!palette) return;
  palette.value = localStorage.getItem(themeKey) || "system";
  palette.onchange = () => {
    localStorage.setItem(themeKey, palette.value);
    dispatchEvent(new Event("station-theme"));
  };
  const modeSelect = document.querySelector("#ui-mode-select");
  if (modeSelect) {
    modeSelect.value = getUiMode();
    modeSelect.onchange = () => {
      const next = setUiMode(modeSelect.value);
      onUiModeChange?.(next);
    };
  }
  const button = document.querySelector("#alerts"),
    info = document.querySelector("#alerts-note");
  function update() {
    const supported = "Notification" in window;
    button.textContent = enabled()
      ? "Turn off notifications"
      : "Enable notifications";
    button.disabled = !supported || Notification.permission === "denied";
    info.textContent = !supported
      ? "Notifications are not supported here."
      : button.disabled
        ? "Allow notifications in your browser permissions first."
        : "Receive completion and failure alerts while Station is open. Prompts and job names stay private.";
  }
  button.onclick = async () => {
    try {
      if (enabled()) {
        localStorage.removeItem(alertsKey);
        previous = null;
      } else if ((await Notification.requestPermission()) === "granted") {
        localStorage.setItem(alertsKey, "yes");
        await pollAlerts();
        toast("Notifications enabled for this profile.");
      }
    } catch {
      toast(
        "Notifications unavailable. Check your desktop or browser permissions.",
      );
    }
    update();
  };
  update();
}
