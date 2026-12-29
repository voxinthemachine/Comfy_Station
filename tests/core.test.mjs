import test from "node:test";
import assert from "node:assert/strict";
import {
  validateWorkflow,
  normalizeEndpoint,
  classifyJob,
  outputImages,
  safeFilename,
} from "../dist/core.mjs";
const graph = {
  4: {
    class_type: "CheckpointLoaderSimple",
    inputs: { ckpt_name: "installed.safetensors" },
  },
};
test("API graph validation preserves graph and accepts a prompt envelope", () => {
  assert.equal(validateWorkflow(graph), graph);
  assert.equal(validateWorkflow({ prompt: graph }), graph);
});
test("editor JSON and malformed or empty graph are rejected", () => {
  for (const x of [{ nodes: [] }, {}, [], null, { 3: { inputs: {} } }])
    assert.throws(() => validateWorkflow(x));
});
test("HTTPS hosting rejects mixed-content endpoint and unsafe URL forms", () => {
  for (const x of [
    "http://desktop.local:8188",
    "file:///tmp/comfy",
    "https://u:p@desktop.local",
    "https://desktop.local/?token=secret",
  ])
    assert.throws(() => normalizeEndpoint(x));
  assert.equal(
    normalizeEndpoint("https://desktop.local:8188/"),
    "https://desktop.local:8188",
  );
});
test("local HTTP deployment permits a local tunnel endpoint", () => {
  assert.equal(
    normalizeEndpoint("http://127.0.0.1:8188/", "http:"),
    "http://127.0.0.1:8188",
  );
});
test("queue membership uses exact prompt ID", () => {
  assert.equal(
    classifyJob(
      {},
      { queue_running: [[1, "a"]], queue_pending: [[2, "b"]] },
      "a",
    ),
    "Running",
  );
  assert.equal(
    classifyJob(
      {},
      { queue_running: [[1, "a"]], queue_pending: [[2, "b"]] },
      "b",
    ),
    "Queued",
  );
});
test("history error takes precedence over completion", () => {
  assert.equal(
    classifyJob(
      { a: { status: { completed: true, status_str: "error" } } },
      {},
      "a",
    ),
    "Failed",
  );
});
test("history success is evidence for completion; missing is unknown", () => {
  assert.equal(
    classifyJob(
      { a: { status: { completed: true, status_str: "success" } } },
      {},
      "a",
    ),
    "Completed",
  );
  assert.equal(classifyJob({}, {}, "a"), "Unknown");
  assert.equal(classifyJob({ a: { outputs: {} } }, {}, "a"), "Unknown");
});
test("gallery only collects permanent image outputs", () => {
  const history = {
    a: {
      outputs: {
        9: {
          images: [
            { filename: "a.png", type: "output" },
            { filename: "preview.png", type: "temp" },
            { type: "output" },
          ],
        },
        10: { audio: [{ filename: "x.wav", type: "output" }] },
      },
    },
  };
  assert.deepEqual(outputImages(history, "a"), [
    { filename: "a.png", type: "output" },
  ]);
  assert.deepEqual(outputImages({}, "none"), []);
});
test("download filenames remove path separators and controls", () => {
  assert.equal(safeFilename("folder/image.png"), "folder_image.png");
  assert.equal(safeFilename("a\u0000.png"), "a_.png");
});
import { checkPortable } from "../dist/core.mjs";
test("portable records retain unknowns and reject recognizable secrets", () => {
  const record = { model: null, extra: "unknown" };
  assert.deepEqual(JSON.parse(JSON.stringify(checkPortable(record))), record);
  for (const value of [
    { inputs: { api_key: "private" } },
    { notes: "https://example.org/?token=x" },
    { password: "private" },
  ])
    assert.throws(() => checkPortable(value));
});

import { filterJobs } from "../dist/core.mjs";
test("job filters distinguish active and ambiguous states and search receipts or files", () => {
  const rows = [
    { status: "Completed", outputs: [{ filename: "Example.png" }] },
    { status: "Running", promptId: "ABC" },
    { status: "Queued" },
    { status: "Planned" },
    { status: "Submission unknown" },
    { status: "Unknown" },
  ];
  assert.equal(filterJobs(rows, "Active", "").length, 2);
  assert.equal(filterJobs(rows, "Unknown", "").length, 2);
  assert.deepEqual(filterJobs(rows, "Active", " abc "), [rows[1]]);
  assert.deepEqual(filterJobs(rows, "All", "example"), [rows[0]]);
  assert.deepEqual(filterJobs(rows, "Planned", "ABC"), []);
});

import {
  terminalChanges,
  UI_MODE_KEY,
  getUiMode,
  setUiMode,
  defaultPageForMode,
  isPowerOnlyPage,
  mapPageForMode,
} from "../dist/preferences.mjs";

test("dual-mode UI preferences default to creator, persist per device, and map pages safely", () => {
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
  };
  assert.equal(getUiMode(storage), "creator");
  assert.equal(defaultPageForMode("creator"), "create");
  assert.equal(defaultPageForMode("power"), "overview");
  assert.equal(setUiMode("power", storage), "power");
  assert.equal(mem.get(UI_MODE_KEY), "power");
  assert.equal(getUiMode(storage), "power");
  assert.equal(setUiMode("invalid", storage), "creator");
  assert.equal(getUiMode(storage), "creator");

  assert.equal(isPowerOnlyPage("studio"), true);
  assert.equal(isPowerOnlyPage("models"), true);
  assert.equal(isPowerOnlyPage("create"), false);
  assert.equal(isPowerOnlyPage("gallery"), false);

  assert.equal(mapPageForMode("studio", "creator"), "create");
  assert.equal(mapPageForMode("jobs", "creator"), "activity");
  assert.equal(mapPageForMode("gallery", "creator"), "gallery");
  assert.equal(mapPageForMode("create", "power"), "studio");
  assert.equal(mapPageForMode("activity", "power"), "jobs");
  assert.equal(mapPageForMode("characters", "power"), "characters");
});

test("alerts skip history, repeat polls and cancellations; catch jobs finished between polls", () => {
  const completed = { id: "old", status: "Completed" };
  assert.deepEqual(terminalChanges(null, [completed]), []);
  const previous = new Map([
    ["old", "Completed"],
    ["live", "Running"],
    ["waiting", "Queued"],
  ]);
  const changed = [
    { id: "live", status: "Failed" },
    { id: "fast", status: "Completed" },
  ];
  assert.deepEqual(
    terminalChanges(previous, [
      completed,
      ...changed,
      { id: "waiting", status: "Cancelled" },
      { id: "missing", status: "Unknown" },
    ]),
    changed,
  );
});
