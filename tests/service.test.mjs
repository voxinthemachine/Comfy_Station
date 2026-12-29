import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { makeTempDir } from "./helpers/station-fixture.mjs";

test(
  "single submission, restart recovery, restricted original and ambiguous receipt",
  { timeout: 25000 },
  async (t) => {
    const cwd = makeTempDir("station-service-"),
      output = cwd + "/output";
    mkdirSync(output);
    symlinkSync(resolve("dist"), cwd + "/dist");
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
      "base64",
    );
    writeFileSync(cwd + "/outside.png", png);
    symlinkSync(cwd + "/outside.png", output + "/link.png");
    writeFileSync(output + "/bad.png", "not an image");
    let cancellations = 0;
    let posts = 0,
      mode = "running",
      child;
    const mock = createServer(async (req, res) => {
      const json = (x) => res.end(JSON.stringify(x));
      if (req.url === "/system_stats") return json({ devices: [], system: {} });
      if (req.url === "/prompt") {
        posts++;
        if (posts === 3) return json({ prompt_id: "queued" });
        if (posts > 1) return res.destroy();
        return json({ prompt_id: "receipt" });
      }
      if (req.url === "/api/jobs/queued/cancel" && req.method === "POST") {
        cancellations++;
        mode = "removed";
        return json({ cancelled: true });
      }
      if (req.url === "/history/queued") return json({});
      if (req.url === "/queue")
        return json({
          queue_pending:
            mode === "pending" || mode === "other"
              ? [
                  [
                    2,
                    "queued",
                    {},
                    { client_id: mode === "pending" ? third.id : "other" },
                  ],
                  [1, "external", {}, {}],
                ]
              : [],
          queue_running: mode === "running" ? [[42, "receipt"]] : [],
        });
      if (req.url === "/history/receipt") {
        if (mode === "offline") {
          res.writeHead(503);
          return res.end();
        }
        return json(
          mode === "done"
            ? {
                receipt: {
                  status: { completed: true },
                  outputs: {
                    save: {
                      images: [
                        ...[
                          "a b.png",
                          "link.png",
                          "bad.png",
                          "../outside.png",
                          "/outside.png",
                        ].map((filename) => ({ filename, type: "output" })),
                        { type: "temp", filename: "preview.png" },
                      ],
                    },
                  },
                },
              }
            : {},
        );
      }
      res.writeHead(404);
      res.end();
    });
    t.after(() => {
      child?.kill();
      mock.close();
      rmSync(cwd, { recursive: true, force: true });
    });
    async function listen(server) {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      return server.address().port;
    }
    const upstream = await listen(mock),
      probe = createServer(),
      port = await listen(probe);
    probe.close();
    const origin = "http://127.0.0.1:" + port;
    async function start() {
      child = spawn(process.execPath, [resolve("src/server.ts")], {
        cwd,
        env: {
          ...process.env,
          COMFY_OUTPUT: output,
          STATION_PORT: String(port),
          COMFY_PORT: String(upstream),
          STATION_TICK_MS: "100",
        },
        stdio: ["ignore", "pipe", "inherit"],
      });
      await Promise.race([
        once(child.stdout, "data"),
        once(child, "exit").then(() => {
          throw Error("startup failed");
        }),
      ]);
    }
    async function restart() {
      child.kill();
      await once(child, "exit");
      await start();
    }
    const post = (value, source = origin) =>
      fetch(origin + "/api/jobs", {
        method: "POST",
        headers: { origin: source, "content-type": "application/json" },
        body: JSON.stringify(value),
      });
    const job = {
      id: crypto.randomUUID(),
      graph: { fixture: { class_type: "Fixture", inputs: {} } },
      name: "test",
    };
    async function current(check) {
      for (let i = 0; i < 100; i++) {
        const [row] = await (await fetch(origin + "/api/jobs")).json();
        if (check(row)) return row;
        await wait(60);
      }
      assert.fail("state timeout");
    }
    await start();
    assert.equal((await fetch(origin + "/")).status, 200);
    assert.equal((await fetch(origin + "/api/health")).status, 200);
    assert.equal((await post(job, "https://invalid.example")).status, 403);
    assert.equal((await post({ ...job, graph: { nodes: [] } })).status, 400);
    assert.equal(
      (await post({ ...job, notes: "x".repeat(1048576) })).status,
      413,
    );
    assert.equal((await (await post(job)).json()).promptId, "receipt");
    await restart();
    await current((j) => j.status === "Running");
    mode = "offline";
    await restart();
    assert.equal((await current((j) => j.error)).status, "Running");
    mode = "missing";
    await restart();
    await current((j) => j.status === "Unknown");
    mode = "done";
    await restart();
    const done = await current((j) => j.status === "Completed");
    assert.equal(done.promptId, "receipt");
    assert.equal(done.outputs.length, 5);
    assert.deepEqual(await (await fetch(origin + "/api/activity")).json(), [
      { id: job.id, status: "Completed", images: 5 },
    ]);
    const download = (o) =>
      fetch(origin + "/api/outputs/" + o.id + "/download");
    for (const o of done.outputs) assert.equal((await download(o)).status, 404);
    writeFileSync(output + "/a b.png", png);
    assert.deepEqual(
      Buffer.from(await (await download(done.outputs[0])).arrayBuffer()),
      png,
    );
    assert.equal((await (await post(job)).json()).status, "Completed");
    assert.equal(posts, 1);
    const second = { ...job, id: crypto.randomUUID() };
    assert.equal(
      (await (await post(second)).json()).status,
      "Submission unknown",
    );
    await restart();
    assert.equal(
      (await (await post(second)).json()).status,
      "Submission unknown",
    );
    assert.equal(posts, 2);
    const third = { ...job, id: crypto.randomUUID() };
    mode = "other";
    assert.equal((await (await post(third)).json()).promptId, "queued");
    const cancel = (id, source = origin) =>
      fetch(origin + "/api/jobs/" + id + "/cancel", {
        method: "POST",
        headers: { origin: source, "content-type": "application/json" },
        body: "{}",
      });
    assert.equal((await cancel(third.id)).status, 409);
    mode = "pending";
    assert.equal((await cancel(job.id)).status, 409);
    assert.equal((await cancel(third.id, "https://example.org")).status, 403);
    assert.equal(cancellations, 0);
    const monitor = await (await fetch(origin + "/api/monitor")).json();
    assert.equal(monitor.pending, 2);
    assert.deepEqual(
      monitor.active.map((j) => j.place),
      [2],
    );
    assert.equal((await cancel(third.id)).status, 202);
    assert.equal((await cancel(third.id)).status, 409);
    await restart();
    await current((j) => j.status === "Cancelled");
    assert.equal(cancellations, 1);
    assert.equal(posts, 3);
  },
);
