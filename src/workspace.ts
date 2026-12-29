import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  validateWorkflow,
  normalizeEndpoint,
  checkPortable,
} from "../dist/core.mjs";
import {
  parseLosslessJson,
  rawJsonToStrings,
  coerceGraphSeedsToRawJson,
} from "./gallery.ts";

export const WORKSPACE_DEFAULTS = {
  desktop: "GPU host",
  os: "Linux",
  gpu: "NVIDIA GPU",
  vram: "",
  cpu: "",
  laptop: "Client machine",
  endpoint: "",
  host: "",
  user: "",
  root: "/path/to/ComfyUI",
  output: "/path/to/ComfyUI/output",
  models: "/path/to/ComfyUI/models",
  port: "8188",
  notes:
    "Start with batch size 1. Benchmark each checkpoint and workflow before increasing resolution. Record custom-node versions alongside the workflow.",
} as const;

const MODEL_DEFAULT_KEYS = [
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
] as const;

const MAX_UINT64 = 18446744073709551615n;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const HEX64_RE = /^[a-f0-9]{64}$/;
const GROUP_RE = /^[a-f0-9]{12}$/;

export class WorkspaceError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function isPlainObject(v: unknown): v is Record<string, any> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function assertPortable(value: unknown) {
  try {
    return checkPortable(value);
  } catch (e) {
    throw new WorkspaceError(400, (e as Error).message);
  }
}

function normalizeText(
  value: unknown,
  label: string,
  maxLen: number,
  required = false,
): string {
  if (value === undefined || value === null) {
    if (required) throw new WorkspaceError(400, label + " is required.");
    return "";
  }
  if (typeof value !== "string")
    throw new WorkspaceError(400, label + " must be a string.");
  const trimmed = value.trim();
  if (required && !trimmed)
    throw new WorkspaceError(400, label + " is required.");
  if (trimmed.length > maxLen)
    throw new WorkspaceError(400, label + " exceeds maximum length.");
  return trimmed;
}

function normalizeId(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") return randomUUID();
  if (typeof raw !== "string" || !ID_RE.test(raw))
    throw new WorkspaceError(400, "Invalid record ID.");
  return raw;
}

function normalizeCreated(raw: unknown): string {
  if (typeof raw === "string" && Number.isFinite(Date.parse(raw))) {
    return new Date(Date.parse(raw)).toISOString();
  }
  return new Date().toISOString();
}

function normalizeSeedValue(value: unknown): number | string {
  if ((JSON as any).isRawJSON?.(value)) {
    const src = String((value as any).rawJSON);
    if (!/^\d{1,20}$/.test(src))
      throw new WorkspaceError(400, "Invalid seed value.");
    const bi = BigInt(src);
    if (bi < 0n || bi > MAX_UINT64)
      throw new WorkspaceError(400, "Seed out of 64-bit range.");
    return bi <= MAX_SAFE ? Number(bi) : src;
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new WorkspaceError(400, "Invalid seed value.");
    return value;
  }
  if (typeof value === "string" && /^\d{1,20}$/.test(value.trim())) {
    const src = value.trim();
    const bi = BigInt(src);
    if (bi < 0n || bi > MAX_UINT64)
      throw new WorkspaceError(400, "Seed out of 64-bit range.");
    return bi <= MAX_SAFE ? Number(bi) : src;
  }
  throw new WorkspaceError(400, "Invalid seed value.");
}

function normalizePresetValues(raw: unknown): Record<string, any> {
  if (!isPlainObject(raw))
    throw new WorkspaceError(400, "Preset values must be an object.");
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === "seed" && v !== undefined && v !== null && v !== "") {
      out[k] = normalizeSeedValue(v);
    } else {
      out[k] = rawJsonToStrings(v);
    }
  }
  assertPortable(out);
  return out;
}

function normalizeModelDefaultValues(raw: unknown): Record<string, any> {
  if (!isPlainObject(raw))
    throw new WorkspaceError(400, "Model defaults must be an object.");
  const out: Record<string, any> = {};
  for (const key of MODEL_DEFAULT_KEYS) {
    if (!Object.hasOwn(raw, key)) continue;
    const v = raw[key];
    if (typeof v === "string") {
      if (v.length > 512)
        throw new WorkspaceError(400, "Invalid model default value: " + key);
      out[key] = v;
    } else if (typeof v === "number" && Number.isFinite(v)) {
      out[key] = v;
    } else if (v === null || v === undefined) {
      continue;
    } else {
      throw new WorkspaceError(400, "Invalid model default value: " + key);
    }
  }
  assertPortable(out);
  return out;
}

function normalizeGraphJson(
  graphInput: unknown,
  graphRawInput?: unknown,
): string {
  try {
    let parsed: any;
    if (typeof graphRawInput === "string" && graphRawInput.trim()) {
      parsed = parseLosslessJson(graphRawInput);
    } else {
      parsed = graphInput;
    }
    const graph = coerceGraphSeedsToRawJson(
      validateWorkflow(assertPortable(parsed)),
    );
    return JSON.stringify(graph);
  } catch (e) {
    if (e instanceof WorkspaceError) throw e;
    throw new WorkspaceError(
      400,
      "Export a credential-free ComfyUI API-format workflow, not editor JSON.",
    );
  }
}

function validateSettings(
  input: unknown,
  base: Record<string, string> = WORKSPACE_DEFAULTS,
): Record<string, string> {
  if (!isPlainObject(input))
    throw new WorkspaceError(400, "Settings must be an object.");
  const next: Record<string, string> = { ...base };
  for (const key of Object.keys(WORKSPACE_DEFAULTS)) {
    if (!Object.hasOwn(input, key)) continue;
    const raw = input[key];
    if (typeof raw !== "string")
      throw new WorkspaceError(400, "Invalid setting: " + key);
    const maxLen = key === "notes" ? 4000 : 256;
    const value = raw.trim();
    if (value.length > maxLen)
      throw new WorkspaceError(400, "Setting too long: " + key);
    next[key] = value;
  }
  if (
    next.port &&
    (!/^\d+$/.test(next.port) ||
      Number(next.port) < 1 ||
      Number(next.port) > 65535)
  ) {
    throw new WorkspaceError(400, "Use a port between 1 and 65535.");
  }
  if (next.endpoint) {
    try {
      next.endpoint = normalizeEndpoint(next.endpoint, "http:");
    } catch (e) {
      throw new WorkspaceError(400, (e as Error).message);
    }
  }
  assertPortable(next);
  return next;
}

function validateChecks(input: unknown): Record<string, boolean> {
  if (!isPlainObject(input))
    throw new WorkspaceError(400, "Checks must be an object.");
  const entries = Object.entries(input);
  if (entries.length > 64)
    throw new WorkspaceError(400, "Too many checklist entries.");
  const out: Record<string, boolean> = {};
  for (const [k, v] of entries) {
    if (!k || k.length > 64)
      throw new WorkspaceError(400, "Invalid checklist key.");
    if (typeof v !== "boolean")
      throw new WorkspaceError(400, "Checklist values must be booleans.");
    out[k] = v;
  }
  return out;
}

function validatePins(input: unknown): string[] {
  if (!isPlainObject(input) || !Array.isArray(input.pins))
    throw new WorkspaceError(400, "Expected { pins: string[] }.");
  if (input.pins.length > 500)
    throw new WorkspaceError(400, "Too many pinned models (maximum 500).");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input.pins) {
    const name = normalizeText(item, "Model pin", 256, true);
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  assertPortable(out);
  return out;
}

function normalizeModelVersions(raw: unknown): Record<string, string> | null {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw))
    throw new WorkspaceError(400, "modelVersions must be an object.");
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string" && k.length <= 512 && v.length <= 128) {
      out[k] = v;
    }
  }
  return Object.keys(out).length ? out : null;
}

function presentGraph(graphJson: string | null) {
  if (!graphJson) return { graph: null, graphRaw: null };
  const parsed = parseLosslessJson(graphJson);
  return {
    graph: rawJsonToStrings(parsed),
    graphRaw: JSON.stringify(parsed),
  };
}

function presentRun(runJson: string) {
  const parsed = parseLosslessJson(runJson);
  return {
    name: String(parsed.name || ""),
    graph: rawJsonToStrings(parsed.graph),
    graphRaw: JSON.stringify(parsed.graph),
  };
}

export function workspaceStore(db: DatabaseSync) {
  db.exec(`
CREATE TABLE IF NOT EXISTS workspace_state(
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS studio_presets(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  valuesJson TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS prompt_pairs(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  positive TEXT NOT NULL,
  negative TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS model_pins(
  name TEXT PRIMARY KEY,
  createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS model_defaults(
  modelId TEXT PRIMARY KEY,
  valuesJson TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS saved_workflows(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  notes TEXT NOT NULL,
  graphJson TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS plans(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  notes TEXT NOT NULL,
  dependencies TEXT NOT NULL,
  graphJson TEXT,
  modelVersionsJson TEXT,
  createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS comparison_sets(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  groupCode TEXT NOT NULL,
  family TEXT NOT NULL,
  axis TEXT NOT NULL,
  baseJson TEXT NOT NULL,
  alternativeValue TEXT NOT NULL,
  runAJson TEXT NOT NULL,
  runBJson TEXT NOT NULL,
  createdAt TEXT NOT NULL
);`);

  function getState(key: string): Record<string, any> | null {
    const row = db
      .prepare("SELECT value FROM workspace_state WHERE key=?")
      .get(key) as { value: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value);
    } catch {
      return null;
    }
  }

  function snapshot() {
    const savedSettings = getState("settings");
    const settings = { ...WORKSPACE_DEFAULTS, ...(savedSettings || {}) };
    const checks = getState("checks") || {};
    const presets = (
      db
        .prepare(
          "SELECT id,name,valuesJson,createdAt,updatedAt FROM studio_presets ORDER BY rowid DESC",
        )
        .all() as {
        id: string;
        name: string;
        valuesJson: string;
        createdAt: string;
        updatedAt: string;
      }[]
    ).map((r) => ({
      id: r.id,
      name: r.name,
      values: rawJsonToStrings(parseLosslessJson(r.valuesJson)),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
    const prompts = db
      .prepare(
        "SELECT id,name,positive,negative,createdAt FROM prompt_pairs ORDER BY rowid DESC",
      )
      .all() as {
      id: string;
      name: string;
      positive: string;
      negative: string;
      createdAt: string;
    }[];
    const pins = (
      db.prepare("SELECT name FROM model_pins ORDER BY rowid ASC").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    const modelDefaults: Record<string, Record<string, unknown>> = {};
    for (const r of db
      .prepare("SELECT modelId,valuesJson FROM model_defaults")
      .all() as { modelId: string; valuesJson: string }[]) {
      modelDefaults[r.modelId] = JSON.parse(r.valuesJson);
    }
    const workflows = (
      db
        .prepare(
          "SELECT id,name,notes,graphJson,createdAt FROM saved_workflows ORDER BY rowid DESC",
        )
        .all() as {
        id: string;
        name: string;
        notes: string;
        graphJson: string;
        createdAt: string;
      }[]
    ).map((r) => ({
      id: r.id,
      name: r.name,
      notes: r.notes,
      ...presentGraph(r.graphJson),
      createdAt: r.createdAt,
    }));
    const plans = (
      db
        .prepare(
          "SELECT id,name,notes,dependencies,graphJson,modelVersionsJson,createdAt FROM plans ORDER BY rowid DESC",
        )
        .all() as {
        id: string;
        name: string;
        notes: string;
        dependencies: string;
        graphJson: string | null;
        modelVersionsJson: string | null;
        createdAt: string;
      }[]
    ).map((r) => ({
      id: r.id,
      name: r.name,
      notes: r.notes,
      dependencies: r.dependencies,
      ...presentGraph(r.graphJson),
      modelVersions: r.modelVersionsJson
        ? JSON.parse(r.modelVersionsJson)
        : undefined,
      created: r.createdAt,
      status: "Planned",
      desktopJob: false,
      outputs: [],
    }));
    const comparisons = (
      db
        .prepare(
          "SELECT id,name,groupCode,family,axis,baseJson,alternativeValue,runAJson,runBJson,createdAt FROM comparison_sets ORDER BY rowid DESC",
        )
        .all() as {
        id: string;
        name: string;
        groupCode: string;
        family: string;
        axis: string;
        baseJson: string;
        alternativeValue: string;
        runAJson: string;
        runBJson: string;
        createdAt: string;
      }[]
    ).map((r) => ({
      id: r.id,
      name: r.name,
      groupCode: r.groupCode,
      family: r.family,
      axis: r.axis,
      base: rawJsonToStrings(parseLosslessJson(r.baseJson)),
      alternativeValue: r.alternativeValue,
      runA: presentRun(r.runAJson),
      runB: presentRun(r.runBJson),
      createdAt: r.createdAt,
    }));

    return {
      schema: "comfy-station-v2" as const,
      settings,
      checks,
      presets,
      prompts,
      pins,
      modelDefaults,
      workflows,
      plans,
      comparisons,
    };
  }

  function saveSettings(input: unknown) {
    const existing = getState("settings") || WORKSPACE_DEFAULTS;
    const next = validateSettings(input, { ...WORKSPACE_DEFAULTS, ...existing });
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO workspace_state(key,value,updatedAt) VALUES('settings',?,?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updatedAt=excluded.updatedAt`,
    ).run(JSON.stringify(next), now);
    return next;
  }

  function saveChecks(input: unknown) {
    const next = validateChecks(input);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO workspace_state(key,value,updatedAt) VALUES('checks',?,?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updatedAt=excluded.updatedAt`,
    ).run(JSON.stringify(next), now);
    return next;
  }

  function createPreset(input: unknown) {
    if (!isPlainObject(input))
      throw new WorkspaceError(400, "Preset must be an object.");
    const id = normalizeId(input.id);
    const name = normalizeText(input.name, "Preset name", 90, true);
    const values = normalizePresetValues(input.values);
    const createdAt = normalizeCreated(input.createdAt);
    const updatedAt = normalizeCreated(input.updatedAt ?? createdAt);
    const existing = db
      .prepare(
        "SELECT 1 FROM studio_presets WHERE name=? COLLATE NOCASE OR id=?",
      )
      .get(name, id);
    if (existing)
      throw new WorkspaceError(409, "Choose a different preset name.");
    db.prepare(
      "INSERT INTO studio_presets(id,name,valuesJson,createdAt,updatedAt) VALUES(?,?,?,?,?)",
    ).run(id, name, JSON.stringify(values), createdAt, updatedAt);
    return { id, name, values, createdAt, updatedAt };
  }

  function deletePreset(id: string) {
    if (!ID_RE.test(id)) return false;
    return db.prepare("DELETE FROM studio_presets WHERE id=?").run(id).changes > 0;
  }

  function createPrompt(input: unknown) {
    if (!isPlainObject(input))
      throw new WorkspaceError(400, "Prompt pair must be an object.");
    const id = normalizeId(input.id);
    const name = normalizeText(input.name, "Prompt name", 80, true);
    const positive =
      typeof input.positive === "string" ? input.positive : "";
    const negative =
      typeof input.negative === "string" ? input.negative : "";
    if (positive.length > 16000 || negative.length > 16000)
      throw new WorkspaceError(400, "Prompt text exceeds maximum length.");
    if (!positive.trim() && !negative.trim())
      throw new WorkspaceError(400, "Enter at least one prompt.");
    assertPortable({ name, positive, negative });
    const createdAt = normalizeCreated(input.createdAt);
    const existing = db
      .prepare(
        "SELECT 1 FROM prompt_pairs WHERE name=? COLLATE NOCASE OR id=?",
      )
      .get(name, id);
    if (existing)
      throw new WorkspaceError(409, "That prompt name is already in use.");
    db.prepare(
      "INSERT INTO prompt_pairs(id,name,positive,negative,createdAt) VALUES(?,?,?,?,?)",
    ).run(id, name, positive, negative, createdAt);
    return { id, name, positive, negative, createdAt };
  }

  function deletePrompt(id: string) {
    if (!ID_RE.test(id)) return false;
    return db.prepare("DELETE FROM prompt_pairs WHERE id=?").run(id).changes > 0;
  }

  function savePins(input: unknown) {
    const pins = validatePins(input);
    const now = new Date().toISOString();
    db.exec("BEGIN");
    try {
      db.exec("DELETE FROM model_pins");
      const ins = db.prepare(
        "INSERT INTO model_pins(name,createdAt) VALUES(?,?)",
      );
      for (const name of pins) ins.run(name, now);
      db.exec("COMMIT");
    } catch (e) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw e;
    }
    return pins;
  }

  function saveModelDefaults(modelId: string, input: unknown) {
    if (!HEX64_RE.test(modelId))
      throw new WorkspaceError(400, "Invalid model ID.");
    const values = normalizeModelDefaultValues(input);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO model_defaults(modelId,valuesJson,updatedAt) VALUES(?,?,?)
       ON CONFLICT(modelId) DO UPDATE SET valuesJson=excluded.valuesJson, updatedAt=excluded.updatedAt`,
    ).run(modelId, JSON.stringify(values), now);
    return { modelId, values, updatedAt: now };
  }

  function deleteModelDefaults(modelId: string) {
    if (!HEX64_RE.test(modelId)) return false;
    return (
      db.prepare("DELETE FROM model_defaults WHERE modelId=?").run(modelId)
        .changes > 0
    );
  }

  function createWorkflow(input: unknown) {
    if (!isPlainObject(input))
      throw new WorkspaceError(400, "Workflow must be an object.");
    const id = normalizeId(input.id);
    const name = normalizeText(input.name, "Workflow name", 120, true);
    const notes = normalizeText(input.notes, "Workflow notes", 4000, false);
    assertPortable({ name, notes });
    const graphJson = normalizeGraphJson(input.graph, input.graphRaw);
    const createdAt = normalizeCreated(input.createdAt);
    const existing = db
      .prepare("SELECT 1 FROM saved_workflows WHERE id=?")
      .get(id);
    if (existing) throw new WorkspaceError(409, "Workflow ID already exists.");
    db.prepare(
      "INSERT INTO saved_workflows(id,name,notes,graphJson,createdAt) VALUES(?,?,?,?,?)",
    ).run(id, name, notes, graphJson, createdAt);
    return { id, name, notes, ...presentGraph(graphJson), createdAt };
  }

  function deleteWorkflow(id: string) {
    if (!ID_RE.test(id)) return false;
    return (
      db.prepare("DELETE FROM saved_workflows WHERE id=?").run(id).changes > 0
    );
  }

  function createPlan(input: unknown) {
    if (!isPlainObject(input))
      throw new WorkspaceError(400, "Plan must be an object.");
    const id = normalizeId(input.id);
    const name = normalizeText(input.name, "Plan name", 120, true);
    const notes = normalizeText(input.notes, "Notes", 8000, false);
    const dependencies = normalizeText(
      input.dependencies,
      "Dependencies",
      2000,
      false,
    );
    assertPortable({ name, notes, dependencies });
    const hasGraph =
      (typeof input.graphRaw === "string" && input.graphRaw.trim()) ||
      input.graph != null;
    const graphJson = hasGraph
      ? normalizeGraphJson(input.graph, input.graphRaw)
      : null;
    const modelVersions = normalizeModelVersions(input.modelVersions);
    const createdAt = normalizeCreated(input.created ?? input.createdAt);
    const existing = db.prepare("SELECT 1 FROM plans WHERE id=?").get(id);
    if (existing) throw new WorkspaceError(409, "Plan ID already exists.");
    db.prepare(
      "INSERT INTO plans(id,name,notes,dependencies,graphJson,modelVersionsJson,createdAt) VALUES(?,?,?,?,?,?,?)",
    ).run(
      id,
      name,
      notes,
      dependencies,
      graphJson,
      modelVersions ? JSON.stringify(modelVersions) : null,
      createdAt,
    );
    return {
      id,
      name,
      notes,
      dependencies,
      ...presentGraph(graphJson),
      modelVersions: modelVersions ?? undefined,
      created: createdAt,
      status: "Planned",
      desktopJob: false,
      outputs: [],
    };
  }

  function deletePlan(id: string) {
    if (!ID_RE.test(id)) return false;
    return db.prepare("DELETE FROM plans WHERE id=?").run(id).changes > 0;
  }

  function validateRunEntry(raw: unknown, label: string) {
    if (!isPlainObject(raw))
      throw new WorkspaceError(400, label + " must be an object.");
    const name = normalizeText(raw.name, label + " name", 120, true);
    const graphJson = normalizeGraphJson(raw.graph, raw.graphRaw);
    const parsedGraph = parseLosslessJson(graphJson);
    return JSON.stringify({ name, graph: parsedGraph });
  }

  function prepareComparison(input: unknown) {
    if (!isPlainObject(input))
      throw new WorkspaceError(400, "Comparison set must be an object.");
    const id = normalizeId(input.id);
    const name = normalizeText(input.name, "Comparison name", 120, true);
    const groupCode =
      typeof input.groupCode === "string" ? input.groupCode.trim() : "";
    if (!GROUP_RE.test(groupCode))
      throw new WorkspaceError(400, "Invalid comparison group code.");
    if (input.family !== "checkpoint" && input.family !== "separate")
      throw new WorkspaceError(400, "Invalid workflow family.");
    if (
      input.axis !== "ckpt_name" &&
      input.axis !== "seed" &&
      input.axis !== "positive"
    )
      throw new WorkspaceError(400, "Invalid comparison axis.");
    const base = normalizePresetValues(input.base);
    if (typeof input.alternativeValue !== "string")
      throw new WorkspaceError(400, "alternativeValue must be a string.");
    if (input.alternativeValue.length > 16000)
      throw new WorkspaceError(400, "alternativeValue exceeds maximum length.");
    const alternativeValue =
      input.axis === "seed"
        ? String(normalizeSeedValue(input.alternativeValue))
        : input.alternativeValue;
    assertPortable({ name, alternativeValue, base });
    const runAJson = validateRunEntry(input.runA, "Run A");
    const runBJson = validateRunEntry(input.runB, "Run B");
    const createdAt = normalizeCreated(input.createdAt);
    return {
      id,
      name,
      groupCode,
      family: input.family as string,
      axis: input.axis as string,
      baseJson: JSON.stringify(base),
      alternativeValue,
      runAJson,
      runBJson,
      createdAt,
    };
  }

  function createComparison(input: unknown) {
    const row = prepareComparison(input);
    const existing = db
      .prepare("SELECT 1 FROM comparison_sets WHERE id=?")
      .get(row.id);
    if (existing)
      throw new WorkspaceError(409, "Comparison set ID already exists.");
    db.prepare(
      "INSERT INTO comparison_sets(id,name,groupCode,family,axis,baseJson,alternativeValue,runAJson,runBJson,createdAt) VALUES(?,?,?,?,?,?,?,?,?,?)",
    ).run(
      row.id,
      row.name,
      row.groupCode,
      row.family,
      row.axis,
      row.baseJson,
      row.alternativeValue,
      row.runAJson,
      row.runBJson,
      row.createdAt,
    );
    return {
      id: row.id,
      name: row.name,
      groupCode: row.groupCode,
      family: row.family,
      axis: row.axis,
      base: rawJsonToStrings(parseLosslessJson(row.baseJson)),
      alternativeValue: row.alternativeValue,
      runA: presentRun(row.runAJson),
      runB: presentRun(row.runBJson),
      createdAt: row.createdAt,
    };
  }

  function deleteComparison(id: string) {
    if (!ID_RE.test(id)) return false;
    return (
      db.prepare("DELETE FROM comparison_sets WHERE id=?").run(id).changes > 0
    );
  }

  function importWorkspace(input: unknown) {
    assertPortable(input);
    if (!isPlainObject(input))
      throw new WorkspaceError(400, "Invalid workspace backup.");
    const schema = input.schema;
    if (schema !== "comfy-station-v1" && schema !== "comfy-station-v2")
      throw new WorkspaceError(400, "Choose a Comfy Station workspace backup.");
    const data = input.data;
    if (!isPlainObject(data))
      throw new WorkspaceError(400, "Workspace backup is missing data.");

    // Validate every section completely before starting the transaction.
    const nextSettings =
      data.settings !== undefined
        ? validateSettings(data.settings, WORKSPACE_DEFAULTS)
        : null;
    const nextChecks =
      data.checks !== undefined ? validateChecks(data.checks) : null;

    const incomingPresets: {
      id: string;
      name: string;
      valuesJson: string;
      createdAt: string;
      updatedAt: string;
    }[] = [];
    if (data.presets !== undefined) {
      if (!Array.isArray(data.presets))
        throw new WorkspaceError(400, "Invalid presets in backup.");
      for (const p of data.presets) {
        if (!isPlainObject(p))
          throw new WorkspaceError(400, "Invalid preset record.");
        const id = normalizeId(p.id);
        const name = normalizeText(p.name, "Preset name", 90, true);
        const values = normalizePresetValues(p.values);
        const createdAt = normalizeCreated(p.createdAt);
        const updatedAt = normalizeCreated(p.updatedAt ?? createdAt);
        incomingPresets.push({
          id,
          name,
          valuesJson: JSON.stringify(values),
          createdAt,
          updatedAt,
        });
      }
    }

    const incomingPrompts: {
      id: string;
      name: string;
      positive: string;
      negative: string;
      createdAt: string;
    }[] = [];
    if (data.prompts !== undefined) {
      if (!Array.isArray(data.prompts))
        throw new WorkspaceError(400, "Invalid prompt pairs in backup.");
      for (const p of data.prompts) {
        if (!isPlainObject(p))
          throw new WorkspaceError(400, "Invalid prompt pair record.");
        const id = normalizeId(p.id);
        const name = normalizeText(p.name, "Prompt name", 80, true);
        const positive = typeof p.positive === "string" ? p.positive : "";
        const negative = typeof p.negative === "string" ? p.negative : "";
        if (positive.length > 16000 || negative.length > 16000)
          throw new WorkspaceError(400, "Prompt text exceeds maximum length.");
        if (!positive.trim() && !negative.trim())
          throw new WorkspaceError(400, "Prompt pair cannot be empty.");
        incomingPrompts.push({
          id,
          name,
          positive,
          negative,
          createdAt: normalizeCreated(p.createdAt),
        });
      }
    }

    const incomingPins =
      data.pins !== undefined ? validatePins({ pins: data.pins }) : [];

    const incomingDefaults: { modelId: string; valuesJson: string }[] = [];
    if (data.modelDefaults !== undefined) {
      if (!isPlainObject(data.modelDefaults))
        throw new WorkspaceError(400, "Invalid modelDefaults in backup.");
      for (const [modelId, values] of Object.entries(data.modelDefaults)) {
        if (!HEX64_RE.test(modelId))
          throw new WorkspaceError(400, "Invalid modelDefaults ID.");
        incomingDefaults.push({
          modelId,
          valuesJson: JSON.stringify(normalizeModelDefaultValues(values)),
        });
      }
    }

    const incomingWorkflows: {
      id: string;
      name: string;
      notes: string;
      graphJson: string;
      createdAt: string;
    }[] = [];
    if (data.workflows !== undefined) {
      if (!Array.isArray(data.workflows))
        throw new WorkspaceError(400, "Invalid workflows in backup.");
      for (const w of data.workflows) {
        if (!isPlainObject(w))
          throw new WorkspaceError(400, "Invalid workflow record.");
        const id = normalizeId(w.id);
        const name = normalizeText(w.name, "Workflow name", 120, true);
        const notes = normalizeText(w.notes, "Workflow notes", 4000, false);
        const graphJson = normalizeGraphJson(w.graph, w.graphRaw);
        incomingWorkflows.push({
          id,
          name,
          notes,
          graphJson,
          createdAt: normalizeCreated(w.createdAt),
        });
      }
    }

    const rawPlans =
      schema === "comfy-station-v1" ? data.jobs : data.plans;
    const incomingPlans: {
      id: string;
      name: string;
      notes: string;
      dependencies: string;
      graphJson: string | null;
      modelVersionsJson: string | null;
      createdAt: string;
    }[] = [];
    let skippedNonPlanned = 0;
    if (rawPlans !== undefined) {
      if (!Array.isArray(rawPlans))
        throw new WorkspaceError(400, "Invalid plans in backup.");
      for (const p of rawPlans) {
        if (!isPlainObject(p))
          throw new WorkspaceError(400, "Invalid plan record.");
        if (schema === "comfy-station-v1" && p.status !== "Planned") {
          skippedNonPlanned++;
          continue;
        }
        const id = normalizeId(p.id);
        const name = normalizeText(p.name, "Plan name", 120, true);
        const notes = normalizeText(p.notes, "Notes", 8000, false);
        const dependencies = normalizeText(
          p.dependencies,
          "Dependencies",
          2000,
          false,
        );
        const hasGraph =
          (typeof p.graphRaw === "string" && p.graphRaw.trim()) ||
          p.graph != null;
        const graphJson = hasGraph
          ? normalizeGraphJson(p.graph, p.graphRaw)
          : null;
        const mv = normalizeModelVersions(p.modelVersions);
        incomingPlans.push({
          id,
          name,
          notes,
          dependencies,
          graphJson,
          modelVersionsJson: mv ? JSON.stringify(mv) : null,
          createdAt: normalizeCreated(p.created ?? p.createdAt),
        });
      }
    }

    const incomingComparisons: ReturnType<typeof prepareComparison>[] = [];
    if (data.comparisons !== undefined) {
      if (!Array.isArray(data.comparisons))
        throw new WorkspaceError(400, "Invalid comparisons in backup.");
      for (const c of data.comparisons) {
        incomingComparisons.push(prepareComparison(c));
      }
    }

    const imported = {
      settings: 0,
      checks: 0,
      presets: 0,
      prompts: 0,
      pins: 0,
      modelDefaults: 0,
      workflows: 0,
      plans: 0,
      comparisons: 0,
    };
    const skipped = {
      settings: 0,
      checks: 0,
      presets: 0,
      prompts: 0,
      pins: 0,
      modelDefaults: 0,
      workflows: 0,
      plans: skippedNonPlanned,
      comparisons: 0,
    };
    const now = new Date().toISOString();

    db.exec("BEGIN");
    try {
      if (nextSettings) {
        const res = db
          .prepare(
            "INSERT OR IGNORE INTO workspace_state(key,value,updatedAt) VALUES('settings',?,?)",
          )
          .run(JSON.stringify(nextSettings), now);
        if (res.changes) imported.settings++;
        else skipped.settings++;
      }

      if (nextChecks) {
        const existingChecks = getState("checks") || {};
        const merged: Record<string, boolean> = { ...existingChecks };
        for (const [k, v] of Object.entries(nextChecks)) {
          if (v && !existingChecks[k]) {
            merged[k] = true;
            imported.checks++;
          } else {
            if (!Object.hasOwn(merged, k)) merged[k] = Boolean(v);
            skipped.checks++;
          }
        }
        db.prepare(
          `INSERT INTO workspace_state(key,value,updatedAt) VALUES('checks',?,?)
           ON CONFLICT(key) DO UPDATE SET value=excluded.value, updatedAt=excluded.updatedAt`,
        ).run(JSON.stringify(merged), now);
      }

      const insPreset = db.prepare(
        "INSERT OR IGNORE INTO studio_presets(id,name,valuesJson,createdAt,updatedAt) VALUES(?,?,?,?,?)",
      );
      for (const p of incomingPresets) {
        const res = insPreset.run(
          p.id,
          p.name,
          p.valuesJson,
          p.createdAt,
          p.updatedAt,
        );
        if (res.changes) imported.presets++;
        else skipped.presets++;
      }

      const insPrompt = db.prepare(
        "INSERT OR IGNORE INTO prompt_pairs(id,name,positive,negative,createdAt) VALUES(?,?,?,?,?)",
      );
      for (const p of incomingPrompts) {
        const res = insPrompt.run(
          p.id,
          p.name,
          p.positive,
          p.negative,
          p.createdAt,
        );
        if (res.changes) imported.prompts++;
        else skipped.prompts++;
      }

      const insPin = db.prepare(
        "INSERT OR IGNORE INTO model_pins(name,createdAt) VALUES(?,?)",
      );
      for (const name of incomingPins) {
        const res = insPin.run(name, now);
        if (res.changes) imported.pins++;
        else skipped.pins++;
      }

      const insDefault = db.prepare(
        "INSERT OR IGNORE INTO model_defaults(modelId,valuesJson,updatedAt) VALUES(?,?,?)",
      );
      for (const d of incomingDefaults) {
        const res = insDefault.run(d.modelId, d.valuesJson, now);
        if (res.changes) imported.modelDefaults++;
        else skipped.modelDefaults++;
      }

      const insWf = db.prepare(
        "INSERT OR IGNORE INTO saved_workflows(id,name,notes,graphJson,createdAt) VALUES(?,?,?,?,?)",
      );
      for (const w of incomingWorkflows) {
        const res = insWf.run(w.id, w.name, w.notes, w.graphJson, w.createdAt);
        if (res.changes) imported.workflows++;
        else skipped.workflows++;
      }

      const insPlan = db.prepare(
        "INSERT OR IGNORE INTO plans(id,name,notes,dependencies,graphJson,modelVersionsJson,createdAt) VALUES(?,?,?,?,?,?,?)",
      );
      for (const p of incomingPlans) {
        const res = insPlan.run(
          p.id,
          p.name,
          p.notes,
          p.dependencies,
          p.graphJson,
          p.modelVersionsJson,
          p.createdAt,
        );
        if (res.changes) imported.plans++;
        else skipped.plans++;
      }

      const insComp = db.prepare(
        "INSERT OR IGNORE INTO comparison_sets(id,name,groupCode,family,axis,baseJson,alternativeValue,runAJson,runBJson,createdAt) VALUES(?,?,?,?,?,?,?,?,?,?)",
      );
      for (const c of incomingComparisons) {
        const res = insComp.run(
          c.id,
          c.name,
          c.groupCode,
          c.family,
          c.axis,
          c.baseJson,
          c.alternativeValue,
          c.runAJson,
          c.runBJson,
          c.createdAt,
        );
        if (res.changes) imported.comparisons++;
        else skipped.comparisons++;
      }

      db.exec("COMMIT");
    } catch (e) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw e;
    }

    return { imported, skipped, workspace: snapshot() };
  }

  return {
    snapshot,
    saveSettings,
    saveChecks,
    createPreset,
    deletePreset,
    createPrompt,
    deletePrompt,
    savePins,
    saveModelDefaults,
    deleteModelDefaults,
    createWorkflow,
    deleteWorkflow,
    createPlan,
    deletePlan,
    createComparison,
    deleteComparison,
    importWorkspace,
  };
}
