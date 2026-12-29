import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { Feed, samplerPlan } from "../src/monitor.ts";
import {
  freePort,
  makeTempDir,
  startStation as startStationFixture,
  waitFor,
} from "./helpers/station-fixture.mjs";

import { once } from "node:events";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeWsFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

function attachWsServer(server, onConnection) {
  const sockets = new Set();
  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (!key || Array.isArray(key)) {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1")
      .update(key + WS_GUID)
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.on("error", () => {});
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const url = new URL(req.url || "/", "http://127.0.0.1");
    onConnection({
      clientId: url.searchParams.get("clientId") || "",
      sendJson: (obj) => socket.write(encodeWsFrame(0x1, JSON.stringify(obj))),
      sendBinary: (buf) => socket.write(encodeWsFrame(0x2, buf)),
      drop: () => socket.destroy(),
      close: () => {
        try {
          socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
        } catch {}
        socket.end();
      },
    });
  });
  return () => {
    for (const s of sockets) s.destroy();
    sockets.clear();
  };
}

function previewPacket(promptId) {
  const meta = Buffer.from(
    JSON.stringify({ prompt_id: promptId, image_type: "image/jpeg" }),
  );
  const pkt = Buffer.concat([
    Buffer.alloc(8),
    meta,
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]),
  ]);
  pkt.writeUInt32BE(4, 0);
  pkt.writeUInt32BE(meta.length, 4);
  return pkt;
}

async function startStation(cwd, root, stationPort, comfyPort) {
  return startStationFixture({
    cwd,
    output: root,
    port: stationPort,
    comfyPort,
  });
}

test(
  "5A: durable startedAt survives restart, missed start labels observedAt, and terminal history persists durationMs",
  { timeout: 30000 },
  async (t) => {
    const cwd = makeTempDir("station-phase5a-");
    const root = cwd + "/output";
    mkdirSync(root, { recursive: true });
    mkdirSync(cwd + "/.station", { recursive: true });

    const jobA = randomUUID();
    const jobB = randomUUID();
    const promptA = "prompt-5a-captured";
    const promptB = "prompt-5a-missed";
    const t0 = 1_700_000_000_000;
    const tEndA = t0 + 4250;
    const tStartB = 1_700_000_010_000;
    const tEndB = tStartB + 3100;

    let wsA;
    let queueRunning = [];
    const historyMap = new Map();
    const mock = createServer(async (req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url === "/prompt" && req.method === "POST") {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        if (body.client_id === jobA) {
          assert.ok(wsA, "WS must connect before POST /prompt completes");
          queueRunning = [[1, promptA, body.prompt, { client_id: jobA }]];
          wsA.sendJson({
            type: "execution_start",
            data: { prompt_id: promptA, timestamp: t0 },
          });
          return res.end(JSON.stringify({ prompt_id: promptA }));
        }
        return res.end(JSON.stringify({ prompt_id: "unexpected" }));
      }
      if (req.url === "/queue") {
        return res.end(
          JSON.stringify({ queue_running: queueRunning, queue_pending: [] }),
        );
      }
      if (req.url?.startsWith("/history/")) {
        const id = decodeURIComponent(req.url.slice("/history/".length));
        const entry = historyMap.get(id);
        return res.end(JSON.stringify(entry ? { [id]: entry } : {}));
      }
      res.end("{}");
    });
    const closeWs = attachWsServer(mock, (conn) => {
      if (conn.clientId === jobA) wsA = conn;
    });
    mock.listen(0, "127.0.0.1");
    await once(mock, "listening");
    const comfyPort = mock.address().port;
    const stationPort = await freePort();
    const upstream = `http://127.0.0.1:${comfyPort}`;

    let s;
    t.after(async () => {
      s?.child.kill();
      closeWs();
      mock.close();
      rmSync(cwd, { recursive: true, force: true });
    });

    s = await startStation(cwd, root, stationPort, comfyPort);
    const graph = {
      s1: { class_type: "KSampler", inputs: { steps: 10, seed: 1 } },
    };
    assert.equal(
      (await s.post("/api/jobs", { id: jobA, name: "Job A", graph })).status,
      200,
    );
    await waitFor(async () => {
      const m = await s.get("/api/monitor");
      return m.active.find((a) => a.id === jobA)?.startedAt === t0;
    }, 5000, "startedAt persisted in monitor");

    // Stop Station and restart mid-run; also seed Job B already Running with startedAt = NULL.
    s.child.kill();
    await once(s.child, "exit");
    wsA = undefined;
    const db = new DatabaseSync(cwd + "/.station/jobs.sqlite");
    db.prepare(
      "INSERT INTO jobs(id,snapshot,host,root,status,promptId,error,checkedAt,startedAt,observedAt,finishedAt,durationMs) VALUES(?,?,?,?,'Running',?,NULL,NULL,NULL,NULL,NULL,NULL)",
    ).run(
      jobB,
      JSON.stringify({ name: "Job B", graph, created: new Date().toISOString() }),
      upstream,
      root,
      promptB,
    );
    db.close();
    queueRunning = [
      [1, promptA, graph, { client_id: jobA }],
      [2, promptB, graph, { client_id: jobB }],
    ];

    s = await startStation(cwd, root, stationPort, comfyPort);
    await waitFor(async () => {
      const m = await s.get("/api/monitor");
      const a = m.active.find((x) => x.id === jobA);
      const b = m.active.find((x) => x.id === jobB);
      return (
        a?.startedAt === t0 &&
        b?.startedAt === null &&
        typeof b?.observedAt === "number"
      );
    }, 8000, "post-restart startedAt vs observedAt");

    // Complete both jobs with authoritative /history timestamps.
    queueRunning = [];
    historyMap.set(promptA, {
      status: {
        status_str: "success",
        messages: [
          ["execution_start", { timestamp: t0 }],
          ["execution_success", { timestamp: tEndA }],
        ],
      },
      outputs: {},
    });
    historyMap.set(promptB, {
      status: {
        status_str: "success",
        messages: [
          ["execution_start", { timestamp: tStartB }],
          ["execution_success", { timestamp: tEndB }],
        ],
      },
      outputs: {},
    });

    await waitFor(async () => {
      const jobs = await s.get("/api/jobs");
      const a = jobs.find((j) => j.id === jobA);
      const b = jobs.find((j) => j.id === jobB);
      return a?.status === "Completed" && b?.status === "Completed";
    }, 8000, "both jobs Completed");

    const jobs = await s.get("/api/jobs");
    const a = jobs.find((j) => j.id === jobA);
    const b = jobs.find((j) => j.id === jobB);
    assert.equal(a.startedAt, t0);
    assert.equal(a.finishedAt, tEndA);
    assert.equal(a.durationMs, 4250);
    assert.equal(b.startedAt, tStartB);
    assert.equal(b.finishedAt, tEndB);
    assert.equal(b.durationMs, 3100);
  },
);

test(
  "5B: loopback RFC 6455 WS drop/reconnect preserves stage context, clears stale preview/steps, and handles multi-stage workflow",
  { timeout: 25000 },
  async (t) => {
    const promptId = "prompt-5b-ws";
    const connections = [];
    const mock = createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    const closeWs = attachWsServer(mock, (conn) => connections.push(conn));
    mock.listen(0, "127.0.0.1");
    await once(mock, "listening");
    const url = `http://127.0.0.1:${mock.address().port}`;

    const feed = new Feed(50);
    feed.promptId = promptId;
    t.after(() => {
      feed.close();
      closeWs();
      mock.close();
    });

    const plan = samplerPlan({
      lat: {
        class_type: "EmptySD3LatentImage",
        inputs: { width: 832, height: 1216 },
      },
      s1: {
        class_type: "KSamplerAdvanced",
        inputs: {
          latent_image: ["lat", 0],
          steps: 20,
          start_at_step: 0,
          end_at_step: 10,
        },
      },
      s2: {
        class_type: "KSamplerAdvanced",
        inputs: {
          latent_image: ["s1", 0],
          steps: 20,
          start_at_step: 10,
          end_at_step: 20,
        },
      },
    });

    feed.connect(url, "client-5b");
    await waitFor(() => connections.length === 1, 5000, "WS connection #1");
    connections[0].sendJson({
      type: "execution_cached",
      data: { prompt_id: promptId, nodes: ["lat"] },
    });
    connections[0].sendJson({
      type: "executing",
      data: { prompt_id: promptId, node: "s1" },
    });
    connections[0].sendJson({
      type: "progress",
      data: { prompt_id: promptId, node: "s1", value: 1, max: 10 },
    });
    connections[0].sendBinary(previewPacket(promptId));
    await wait(80);
    connections[0].sendJson({
      type: "progress",
      data: { prompt_id: promptId, node: "s1", value: 2, max: 10 },
    });
    await waitFor(
      () => feed.snapshot(plan).workflowEtaKind === "samplers_only",
      3000,
      "samplers_only ETA on s1",
    );
    assert.equal(feed.snapshot(plan).samplerIndex, 1);
    assert.ok(feed.snapshot(plan).preview);

    // Drop #1 mid-sampler-1: node preserved, stale steps/preview cleared, auto-reconnect triggered.
    connections[0].drop();
    await waitFor(() => !feed.snapshot(plan).connected, 3000, "disconnect #1");
    const dropped1 = feed.snapshot(plan);
    assert.equal(dropped1.node, "s1");
    assert.equal(dropped1.value, null);
    assert.equal(dropped1.preview, null);
    assert.equal(dropped1.reconnecting, true);

    await waitFor(() => connections.length === 2, 5000, "auto reconnect #2");
    await waitFor(() => feed.snapshot(plan).connected, 3000, "connected #2");
    connections[1].sendJson({
      type: "executing",
      data: { prompt_id: promptId, node: "s2" },
    });
    connections[1].sendJson({
      type: "progress",
      data: { prompt_id: promptId, node: "s2", value: 1, max: 10 },
    });
    await waitFor(() => feed.snapshot(plan).samplerIndex === 2, 3000, "s2 active");

    // Drop #2 mid-sampler-2, reconnect and enter silent VAEDecode.
    connections[1].drop();
    await waitFor(() => connections.length === 3, 6000, "auto reconnect #3");
    await waitFor(() => feed.snapshot(plan).connected, 3000, "connected #3");
    assert.ok(feed.snapshot(plan).reconnects >= 2);
    connections[2].sendJson({
      type: "executing",
      data: { prompt_id: promptId, node: "decode" },
    });
    await waitFor(() => feed.snapshot(plan).node === "decode", 3000, "decode node");
    const snapDecode = feed.snapshot(plan);
    assert.equal(snapDecode.value, null);
    assert.equal(snapDecode.connected, true);
  },
);

test(
  "5C: prompt-scoped cancellation contract enforces ownership, race precedence, and zero /interrupt fallback",
  { timeout: 30000 },
  async (t) => {
    const cwd = makeTempDir("station-phase5c-");
    const root = cwd + "/output";
    mkdirSync(root, { recursive: true });
    mkdirSync(cwd + "/.station", { recursive: true });

    let queueRunning = [];
    let queuePending = [];
    const historyMap = new Map();
    const cancelCalls = [];
    let cancelHttpStatus = 200;
    let interruptCalled = false;

    const mock = createServer(async (req, res) => {
      if (req.url?.includes("/interrupt")) {
        interruptCalled = true;
        res.writeHead(500);
        return res.end("FORBIDDEN /interrupt");
      }
      if (req.url === "/queue") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(
          JSON.stringify({
            queue_running: queueRunning,
            queue_pending: queuePending,
          }),
        );
      }
      if (req.url?.startsWith("/history/")) {
        const id = decodeURIComponent(req.url.slice("/history/".length));
        const entry = historyMap.get(id);
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify(entry ? { [id]: entry } : {}));
      }
      const match = req.url?.match(/^\/api\/jobs\/([^/]+)\/cancel$/);
      if (match && req.method === "POST") {
        const promptId = decodeURIComponent(match[1]);
        cancelCalls.push(promptId);
        if (cancelHttpStatus !== 200) {
          res.writeHead(cancelHttpStatus, { "content-type": "text/plain" });
          return res.end("upstream error");
        }
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ cancelled: true }));
      }
      if (req.url === "/prompt" && req.method === "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ prompt_id: "unused" }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    mock.listen(0, "127.0.0.1");
    await once(mock, "listening");
    const comfyPort = mock.address().port;
    const stationPort = await freePort();
    const upstream = `http://127.0.0.1:${comfyPort}`;

    const jobRun = randomUUID();
    const jobQueued = randomUUID();
    const jobForeign = randomUUID();
    const jobRace = randomUUID();
    const jobFail = randomUUID();
    const graph = {
      s: { class_type: "KSampler", inputs: { steps: 10, seed: 1 } },
    };
    const snap = (name) =>
      JSON.stringify({ name, graph, created: new Date().toISOString() });

    const db = new DatabaseSync(cwd + "/.station/jobs.sqlite");
    db.exec(`CREATE TABLE jobs(id TEXT PRIMARY KEY,snapshot TEXT,host TEXT,root TEXT,status TEXT,promptId TEXT,error TEXT,checkedAt TEXT);
      CREATE TABLE outputs(id TEXT PRIMARY KEY,job TEXT,node TEXT,filename TEXT,subfolder TEXT);
      CREATE TABLE cancellations(job TEXT PRIMARY KEY, prompt TEXT, requested INTEGER);`);
    const ins = db.prepare(
      "INSERT INTO jobs VALUES(?,?,?,?,'Running',?,NULL,NULL)",
    );
    ins.run(jobRun, snap("Run"), upstream, root, "p-run");
    db.prepare(
      "INSERT INTO jobs VALUES(?,?,?,?,'Queued',?,NULL,NULL)",
    ).run(jobQueued, snap("Queued"), upstream, root, "p-queued");
    ins.run(jobForeign, snap("Foreign"), upstream, root, "p-foreign");
    ins.run(jobRace, snap("Race"), upstream, root, "p-race");
    ins.run(jobFail, snap("Fail"), upstream, root, "p-fail");
    db.close();

    queueRunning = [
      [1, "p-run", graph, { client_id: jobRun }],
      [2, "p-foreign", graph, { client_id: "someone-else" }],
      [3, "p-race", graph, { client_id: jobRace }],
      [4, "p-fail", graph, { client_id: jobFail }],
    ];
    queuePending = [[5, "p-queued", graph, { client_id: jobQueued }]];

    let s;
    t.after(() => {
      s?.child.kill();
      mock.close();
      rmSync(cwd, { recursive: true, force: true });
    });
    s = await startStation(cwd, root, stationPort, comfyPort);

    // 1. Foreign client_id rejected (409), zero upstream cancel calls.
    assert.equal((await s.post(`/api/jobs/${jobForeign}/cancel`, {})).status, 409);
    assert.deepEqual(cancelCalls, []);

    // 2. Queued job cancelled behind running job; running job untouched.
    assert.equal((await s.post(`/api/jobs/${jobQueued}/cancel`, {})).status, 202);
    assert.deepEqual(cancelCalls, ["p-queued"]);
    // Duplicate cancel rejected idempotently (409), still 1 call.
    assert.equal((await s.post(`/api/jobs/${jobQueued}/cancel`, {})).status, 409);
    assert.deepEqual(cancelCalls, ["p-queued"]);
    queuePending = [];

    // 3. Running job cancelled -> execution_interrupted -> Cancelled + durationMs.
    assert.equal((await s.post(`/api/jobs/${jobRun}/cancel`, {})).status, 202);
    queueRunning = queueRunning.filter((e) => e[1] !== "p-run");
    historyMap.set("p-run", {
      status: {
        status_str: "error",
        messages: [
          ["execution_start", { timestamp: 1000 }],
          ["execution_interrupted", { timestamp: 1800 }],
        ],
      },
      outputs: {},
    });

    // 4. Completed in /history beats late cancel.
    assert.equal((await s.post(`/api/jobs/${jobRace}/cancel`, {})).status, 202);
    queueRunning = queueRunning.filter((e) => e[1] !== "p-race");
    historyMap.set("p-race", {
      status: {
        status_str: "success",
        messages: [
          ["execution_start", { timestamp: 2000 }],
          ["execution_success", { timestamp: 3500 }],
        ],
      },
      outputs: {},
    });

    // 5. Upstream 404/500 returns 503, writes NO cancellation row, and never hits /interrupt.
    for (const status of [404, 500]) {
      cancelHttpStatus = status;
      assert.equal((await s.post(`/api/jobs/${jobFail}/cancel`, {})).status, 503);
    }

    await waitFor(async () => {
      const list = await s.get("/api/jobs");
      const get = (id) => list.find((j) => j.id === id);
      return (
        get(jobQueued)?.status === "Cancelled" &&
        get(jobRun)?.status === "Cancelled" &&
        get(jobRace)?.status === "Completed"
      );
    }, 8000, "cancel reconciliation");

    const list = await s.get("/api/jobs");
    assert.equal(list.find((j) => j.id === jobRun).durationMs, 800);
    assert.equal(list.find((j) => j.id === jobRace).durationMs, 1500);
    assert.equal(list.find((j) => j.id === jobFail).status, "Running");
    assert.equal(interruptCalled, false);

    const dbCheck = new DatabaseSync(cwd + "/.station/jobs.sqlite", {
      readOnly: true,
    });
    const failRow = dbCheck
      .prepare("SELECT 1 FROM cancellations WHERE job=?")
      .get(jobFail);
    dbCheck.close();
    assert.equal(failRow, undefined);
  },
);
