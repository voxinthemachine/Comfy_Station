import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
type Entry = [number, string, unknown, { client_id?: string }];
type Queue = { queue_running: Entry[]; queue_pending: Entry[] };
type Job = { id: string; promptId: string };
type Preview = { bytes: Buffer; mime: string; version: string };

export function decodePreview(
  frame: ArrayBuffer,
  promptId: string,
): Preview | undefined {
  const b = Buffer.from(frame);
  if (b.length < 12 || b.length > 4 * 1024 * 1024 || b.readUInt32BE(0) !== 4)
    return;
  const end = 8 + b.readUInt32BE(4);
  if (end > 65544 || end >= b.length) return;
  try {
    const meta = JSON.parse(b.toString("utf8", 8, end));
    if (meta.prompt_id !== promptId) return;
    const bytes = b.subarray(end);
    const mime = meta.image_type;
    if (
      mime === "image/jpeg"
        ? bytes.toString("hex", 0, 3) !== "ffd8ff"
        : mime !== "image/png" ||
          bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a"
    )
      return;
    return { bytes, mime, version: crypto.randomUUID() };
  } catch {
    return;
  }
}

export function position(queue: Queue, job: Job) {
  const owns = (entry: Entry) =>
    entry[1] === job.promptId && entry[3]?.client_id === job.id;
  if (queue.queue_running.some(owns)) return 0;
  const index = [...queue.queue_pending]
    .sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]))
    .findIndex(owns);
  return index < 0 ? null : index + 1;
}

export function remaining(
  steps: { value: number; time: number }[],
  max: number,
) {
  if (steps.length < 2) return null;
  const first = steps[0],
    last = steps.at(-1)!;
  if (last.value <= first.value || last.value >= max || last.time <= first.time)
    return null;
  return Math.round(
    ((max - last.value) * (last.time - first.time)) /
      (last.value - first.value),
  );
}

export type HistoryTiming = {
  startedAt: number | null;
  finishedAt: number | null;
  durationMs: number | null;
};

export type SamplerStepInfo = {
  id: string;
  classType: string;
  steps: number | null;
  latentSize: string | null;
};

export type SamplerPlan = {
  samplers: SamplerStepInfo[];
  sameResolution: boolean;
};

const validTimestamp = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : null;

export function historyTiming(historyEntry: any): HistoryTiming {
  const messages = historyEntry?.status?.messages;
  if (!Array.isArray(messages))
    return { startedAt: null, finishedAt: null, durationMs: null };
  let startedAt: number | null = null;
  let finishedAt: number | null = null;
  for (const entry of messages) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const [kind, data] = entry;
    const ts = validTimestamp(data?.timestamp);
    if (ts == null) continue;
    if (kind === "execution_start" && startedAt == null) startedAt = ts;
    else if (
      finishedAt == null &&
      (kind === "execution_success" ||
        kind === "execution_error" ||
        kind === "execution_interrupted")
    )
      finishedAt = ts;
  }
  const durationMs =
    startedAt != null && finishedAt != null && finishedAt >= startedAt
      ? finishedAt - startedAt
      : null;
  return { startedAt, finishedAt, durationMs };
}

function isSamplerType(classType: unknown): classType is string {
  return classType === "KSampler" || classType === "KSamplerAdvanced";
}

function staticSamplerSteps(node: any): number | null {
  const inputs = node?.inputs;
  if (!inputs || typeof inputs !== "object") return null;
  if (node.class_type === "KSampler") {
    return Number.isSafeInteger(inputs.steps) && inputs.steps > 0
      ? inputs.steps
      : null;
  }
  if (node.class_type === "KSamplerAdvanced") {
    const steps = inputs.steps;
    const start = inputs.start_at_step ?? 0;
    const end = inputs.end_at_step ?? steps;
    if (
      !Number.isSafeInteger(steps) ||
      steps <= 0 ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end)
    )
      return null;
    const diff = Math.max(0, Math.min(steps, end) - Math.max(0, start));
    return diff > 0 ? diff : null;
  }
  return null;
}

function traceLatentSize(
  graph: Record<string, any>,
  link: unknown,
  seen = new Set<string>(),
): string | null {
  if (!Array.isArray(link) || typeof link[0] !== "string") return null;
  const id = link[0];
  if (seen.has(id)) return null;
  seen.add(id);
  const node = graph[id];
  if (!node || typeof node !== "object") return null;
  if (
    node.class_type === "EmptyLatentImage" ||
    node.class_type === "EmptySD3LatentImage"
  ) {
    const w = node.inputs?.width;
    const h = node.inputs?.height;
    if (
      Number.isSafeInteger(w) &&
      w > 0 &&
      Number.isSafeInteger(h) &&
      h > 0
    )
      return `${w}x${h}`;
    return null;
  }
  if (isSamplerType(node.class_type))
    return traceLatentSize(graph, node.inputs?.latent_image, seen);
  return null;
}

export function samplerPlan(
  graph: Record<string, any> | null | undefined,
): SamplerPlan {
  if (!graph || typeof graph !== "object")
    return { samplers: [], sameResolution: false };
  const ids = Object.keys(graph)
    .filter((id) => isSamplerType(graph[id]?.class_type))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!ids.length) return { samplers: [], sameResolution: false };
  const idSet = new Set(ids);
  const deps = new Map<string, Set<string>>();
  for (const id of ids) {
    const found = new Set<string>();
    const visited = new Set<string>();
    const stack: unknown[] = Object.values(graph[id]?.inputs ?? {});
    while (stack.length) {
      const value = stack.pop();
      if (!Array.isArray(value) || typeof value[0] !== "string") continue;
      const target = value[0];
      if (target === id || visited.has(target)) continue;
      visited.add(target);
      if (idSet.has(target)) found.add(target);
      const targetNode = graph[target];
      if (targetNode?.inputs && typeof targetNode.inputs === "object") {
        for (const v of Object.values(targetNode.inputs)) stack.push(v);
      }
    }
    deps.set(id, found);
  }
  const ordered: string[] = [];
  const state = new Map<string, number>();
  const visit = (id: string) => {
    const s = state.get(id) ?? 0;
    if (s === 2 || s === 1) return;
    state.set(id, 1);
    const list = [...(deps.get(id) ?? [])].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true }),
    );
    for (const d of list) visit(d);
    state.set(id, 2);
    ordered.push(id);
  };
  for (const id of ids) visit(id);
  const samplers: SamplerStepInfo[] = ordered.map((id) => ({
    id,
    classType: graph[id].class_type,
    steps: staticSamplerSteps(graph[id]),
    latentSize: traceLatentSize(graph, graph[id].inputs?.latent_image),
  }));
  const sameResolution = samplers.every(
    (s) =>
      s.latentSize != null &&
      s.steps != null &&
      s.steps > 0 &&
      s.latentSize === samplers[0].latentSize,
  );
  return { samplers, sameResolution };
}

export class Feed {
  socket?: WebSocket;
  promptId = "";
  started = 0;
  observed = 0;
  node = "";
  max = 0;
  steps: { value: number; time: number }[] = [];
  preview?: Preview;
  cachedNodes = new Set<string>();
  completedNodes = new Set<string>();
  lastEvent = 0;
  reconnects = 0;
  reconnecting = false;
  onStart?: (time: number) => void;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private readonly initialBackoffMs: number;
  private backoffMs: number;
  private url = "";
  private clientId = "";
  private closed = false;
  private pendingEvents: { data: string | ArrayBuffer; time: number }[] = [];
  private readyWaiters: (() => void)[] = [];
  constructor(initialBackoffMs = 1500) {
    this.initialBackoffMs = Math.max(10, Math.min(5000, Math.round(initialBackoffMs)));
    this.backoffMs = this.initialBackoffMs;
  }
  private flushReady() {
    const waiters = this.readyWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }
  ready(timeoutMs = 400): Promise<void> {
    if (this.socket?.readyState === 1 || this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        const idx = this.readyWaiters.indexOf(done);
        if (idx >= 0) this.readyWaiters.splice(idx, 1);
        resolve();
      }, timeoutMs);
      timer.unref?.();
      this.readyWaiters.push(done);
    });
  }
  bind(promptId: string) {
    this.promptId = promptId;
    if (!promptId || !this.pendingEvents.length) return;
    const buffered = this.pendingEvents.splice(0);
    for (const ev of buffered) this.accept(ev.data, ev.time);
  }
  connect(url: string, id: string) {
    this.url = url;
    this.clientId = id;
    this.closed = false;
    if (this.socket || this.reconnectTimer) return;
    const socket = new WebSocket(
      url.replace(/^http:/, "ws:") + "/ws?clientId=" + encodeURIComponent(id),
    );
    this.socket = socket;
    socket.binaryType = "arraybuffer";
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.backoffMs = this.initialBackoffMs;
      this.reconnecting = false;
      socket.send(
        JSON.stringify({
          type: "feature_flags",
          data: { supports_preview_metadata: true },
        }),
      );
      this.flushReady();
    };
    socket.onerror = () => {
      this.flushReady();
      socket.close();
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.steps = [];
      this.preview = undefined;
      this.flushReady();
      if (this.closed) return;
      this.reconnecting = true;
      this.reconnects++;
      const delay = this.backoffMs;
      this.backoffMs = Math.min(5000, Math.round(this.backoffMs * 1.6));
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = undefined;
        if (!this.closed && this.url && this.clientId)
          this.connect(this.url, this.clientId);
      }, delay);
      this.reconnectTimer.unref?.();
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      const now = Date.now();
      if (!this.promptId) {
        if (this.pendingEvents.length < 64)
          this.pendingEvents.push({ data: event.data, time: now });
        return;
      }
      this.accept(event.data, now);
    };
  }
  accept(message: string | ArrayBuffer, time: number) {
    if (typeof message !== "string") {
      const frame = decodePreview(message, this.promptId);
      if (frame) {
        this.preview = frame;
        this.lastEvent = time;
      }
      return;
    }
    let event;
    try {
      event = JSON.parse(message);
    } catch {
      return;
    }
    const data = event?.data;
    if (!data || data.prompt_id !== this.promptId) return;
    this.lastEvent = time;
    if (event.type === "execution_start") {
      const startTs = validTimestamp(data.timestamp) ?? time;
      if (!this.started) {
        this.started = startTs;
        this.onStart?.(startTs);
      }
      return;
    }
    if (event.type === "execution_cached") {
      if (Array.isArray(data.nodes)) {
        for (const n of data.nodes)
          if (typeof n === "string" && n) this.cachedNodes.add(n.slice(0, 100));
      }
      return;
    }
    if (event.type === "executed") {
      if (typeof data.node === "string" && data.node)
        this.completedNodes.add(data.node.slice(0, 100));
      return;
    }
    if (event.type === "progress_state") {
      const nodes = data.nodes;
      if (nodes && typeof nodes === "object") {
        let runningId = "";
        let runningEntry: any = null;
        for (const [id, entry] of Object.entries<any>(nodes)) {
          const nodeId = String(entry?.node_id ?? id).slice(0, 100);
          if (entry?.state === "finished" && nodeId) {
            this.completedNodes.add(nodeId);
          } else if (entry?.state === "running" && nodeId) {
            runningId = nodeId;
            runningEntry = entry;
          }
        }
        if (runningId) {
          if (runningId !== this.node) {
            if (this.node) this.completedNodes.add(this.node);
            this.node = runningId;
            this.steps = [];
          }
          const val = Number(runningEntry?.value);
          const max = Number(runningEntry?.max);
          if (
            Number.isSafeInteger(val) &&
            Number.isSafeInteger(max) &&
            val >= 0 &&
            max > 0 &&
            val <= max
          ) {
            if (this.max !== max || val < (this.steps.at(-1)?.value ?? 0))
              this.steps = [];
            if (this.steps.at(-1)?.value !== val) {
              this.max = max;
              this.steps.push({ value: val, time });
              if (this.steps.length > 9) this.steps.shift();
            }
          }
        }
      }
      return;
    }
    if (!["progress", "executing"].includes(event.type)) return;
    if (event.type === "executing" && data.node == null) {
      if (this.node) this.completedNodes.add(this.node);
      this.node = "";
      this.steps = [];
      return;
    }
    const node = String(data.node ?? "").slice(0, 100);
    if (node !== this.node) {
      if (event.type === "executing" && this.node)
        this.completedNodes.add(this.node);
      this.node = node;
      this.steps = [];
    }
    if (event.type !== "progress") return;
    if (
      !Number.isSafeInteger(data.value) ||
      !Number.isSafeInteger(data.max) ||
      data.value < 0 ||
      data.max <= 0 ||
      data.value > data.max
    )
      return;
    if (this.max !== data.max || data.value < (this.steps.at(-1)?.value ?? 0))
      this.steps = [];
    if (this.steps.at(-1)?.value === data.value) return;
    this.max = data.max;
    this.steps.push({ value: data.value, time });
    if (this.steps.length > 9) this.steps.shift();
  }
  snapshot(plan?: SamplerPlan) {
    const step = this.steps.at(-1);
    const nodeEta = remaining(this.steps, this.max);
    const activeSamplers = (plan?.samplers ?? []).filter(
      (s) => !this.cachedNodes.has(s.id),
    );
    const samplerCount = activeSamplers.length;
    const currentIdx = this.node
      ? activeSamplers.findIndex((s) => s.id === this.node)
      : -1;
    const samplerIndex = currentIdx >= 0 ? currentIdx + 1 : null;
    const futureSamplers = activeSamplers.filter(
      (s, idx) =>
        s.id !== this.node &&
        !this.completedNodes.has(s.id) &&
        (currentIdx < 0 || idx > currentIdx),
    );
    const remainingSamplers = futureSamplers.length;
    let workflowEta: number | null = null;
    let workflowEtaKind:
      | "samplers_only"
      | "node_only_multi_stage"
      | "single_node" = "single_node";
    if (samplerCount > 1) {
      const first = this.steps[0];
      const last = this.steps.at(-1);
      if (
        samplerIndex != null &&
        nodeEta != null &&
        plan?.sameResolution &&
        first &&
        last &&
        last.value > first.value &&
        last.time > first.time
      ) {
        const msPerStep = (last.time - first.time) / (last.value - first.value);
        const futureSteps = futureSamplers.reduce(
          (sum, s) => sum + (s.steps ?? 0),
          0,
        );
        workflowEta = nodeEta + Math.round(futureSteps * msPerStep);
        workflowEtaKind = "samplers_only";
      } else {
        workflowEtaKind = "node_only_multi_stage";
      }
    }
    return {
      connected: this.socket?.readyState === 1,
      reconnecting: this.reconnecting,
      reconnects: this.reconnects,
      node: this.node,
      started: this.started || this.observed || null,
      startedAt: this.started || null,
      observedAt: this.observed || null,
      value: step?.value ?? null,
      max: step ? this.max : null,
      eta: nodeEta,
      nodeEta,
      workflowEta,
      workflowEtaKind,
      samplerIndex,
      samplerCount,
      remainingSamplers,
      preview: this.preview?.version ?? null,
      lastStep: step?.time ?? null,
      lastEvent: this.lastEvent || null,
    };
  }
  close() {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.reconnecting = false;
    this.pendingEvents = [];
    this.flushReady();
    this.socket?.close();
    this.socket = undefined;
    this.preview = undefined;
  }
}

export function cached<T>(fn: () => Promise<T>, ms: number) {
  let until = 0,
    pending: Promise<T> | undefined,
    active = false;
  return () => {
    if (!pending || (!active && Date.now() >= until)) {
      active = true;
      pending = fn().finally(() => {
        active = false;
        until = Date.now() + ms;
      });
    }
    return pending;
  };
}
export const gpu = cached(async () => {
  try {
    const { stdout } = await run(
      "/usr/bin/nvidia-smi",
      [
        "--query-gpu=name,memory.total,memory.used,temperature.gpu,utilization.gpu",
        "--format=csv,noheader,nounits",
      ],
      { timeout: 2500, maxBuffer: 16384 },
    );
    return stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [name, ...metrics] = line.split(/,\s*/);
        const [total, used, temperature, utilization] = metrics.map((v) =>
          Number.isFinite(Number(v)) ? Number(v) : null,
        );
        return { name, total, used, temperature, utilization };
      });
  } catch {
    return [];
  }
}, 2000);
