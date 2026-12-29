import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  mkdtempSync,
  writeFileSync,
  unlinkSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { modelCatalog, architecture, executionStats } from "../src/models.ts";
import { makeTempDir } from "./helpers/station-fixture.mjs";
const anima = {
  "blocks.0.mlp.layer1.weight": { shape: [2] },
  "llm_adapter.blocks.0.cross_attn.q_proj.weight": { shape: [1] },
};
function file(header) {
  const data = Buffer.from(JSON.stringify(header)),
    length = Buffer.alloc(8);
  length.writeBigUInt64LE(BigInt(data.length));
  return Buffer.concat([length, data]);
}
test("identify by tensor layout rather than advertised filenames or titles", () => {
  assert.equal(architecture(anima), "Anima");
  assert.equal(
    architecture({
      "input_blocks.0.0.weight": { shape: [320, 4] },
      "label_emb.0.0.weight": { shape: [1280, 2816] },
      "input_blocks.4.1.transformer_blocks.0.attn2.to_k.weight": {
        shape: [640, 2048],
      },
    }),
    "SDXL",
  );
  assert.equal(
    architecture({ __metadata__: { "modelspec.title": "Anima" } }),
    "Unknown",
  );
});
test("catalog handles additions, stale loader options, replacement, hash invalidation, removal and symlinks", async (t) => {
  const dir = makeTempDir("station-models-");
  const db = new DatabaseSync(":memory:");
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const choices = [];
  const get = async (url) => {
    if (url === "/experiment/models")
      return [{ name: "diffusion_models", folders: [dir] }];
    const type = url.split("/").at(-1);
    return {
      [type]: {
        input: {
          required: type === "UNETLoader" ? { unet_name: [choices] } : {},
        },
      },
    };
  };
  const cat = modelCatalog(db, get, "local");
  const name = "nested-name.safetensors";
  const graph = {
    model: { class_type: "UNETLoader", inputs: { unet_name: name } },
  };
  assert.equal((await cat.inventory()).models.length, 0);
  choices.push(name);
  assert.equal((await cat.inventory()).models[0].available, false);
  writeFileSync(dir + "/" + name, file(anima));
  const first = (await cat.inventory()).models[0];
  assert.equal(first.architecture, "Anima");
  const { issues, versions } = await cat.check(graph);
  assert.deepEqual(issues, []);
  const hash = await cat.hash(first.id);
  assert.equal(hash, createHash("sha256").update(file(anima)).digest("hex"));
  assert.equal((await cat.inventory()).models[0].hash, hash);
  assert.equal(
    (await cat.check(graph)).hashes["diffusion_models/" + name],
    hash,
  );
  writeFileSync(dir + "/" + name, file({ ...anima, extra: true }));
  assert.equal((await cat.inventory()).models[0].hash, null);
  assert.match((await cat.check(graph, versions)).issues[0], /changed/);
  await assert.rejects(cat.hash(first.id));
  unlinkSync(dir + "/" + name);
  assert.match((await cat.check(graph)).issues[0], /Missing/);
  choices.length = 0;
  assert.equal((await cat.inventory()).models.length, 0);
  assert.equal(cat.records(await cat.inventory()).models[0].available, false);
  choices.push(name, "../escape.safetensors");
  symlinkSync(resolve("package.json"), dir + "/" + name);
  const items = (await cat.inventory()).models;
  assert.equal(items.length, 1);
  assert.equal(items[0].location, null);
  await assert.rejects(cat.hash(items[0].id));
});
test("execution measurements exclude cached samplers and failures", () => {
  const history = {
    status: {
      status_str: "success",
      messages: [
        ["execution_start", { timestamp: 100 }],
        ["execution_success", { timestamp: 1100 }],
      ],
    },
    prompt: [
      0,
      "receipt",
      {
        sampler: {
          class_type: "KSampler",
          inputs: { steps: 24, latent_image: ["size", 0] },
        },
        size: { inputs: { width: 512, height: 512, batch_size: 1 } },
      },
    ],
  };
  assert.equal(executionStats(history).ms, 1000);
  history.status.messages.push(["execution_cached", { nodes: ["sampler"] }]);
  assert.equal(executionStats(history), null);
  history.status.status_str = "error";
  assert.equal(executionStats(history), null);
});

import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
test(
  "live catalog add, replacement, removal and idempotent receipt without a Station restart",
  { timeout: 18000 },
  async (t) => {
    const dir = makeTempDir("station-models-");
    const name = "test.safetensors",
      path = dir + "/" + name;
    const choices = [];
    let posts = 0,
      child;
    const mock = createServer((req, res) => {
      const send = (value) => res.end(JSON.stringify(value));
      if (req.url === "/experiment/models")
        return send([{ name: "diffusion_models", folders: [dir] }]);
      if (req.url.startsWith("/object_info/")) {
        const type = req.url.split("/").at(-1);
        return send({
          [type]: {
            input: {
              required: type === "UNETLoader" ? { unet_name: [choices] } : {},
            },
          },
        });
      }
      if (req.url === "/prompt") {
        posts++;
        return send({ prompt_id: "confirmed" });
      }
      return send({});
    });
    t.after(() => {
      child?.kill();
      mock.close();
      rmSync(dir, { recursive: true, force: true });
    });
    async function listen(server) {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      return server.address().port;
    }
    const probe = createServer(),
      port = await listen(probe),
      upstream = await listen(mock);
    probe.close();
    child = spawn(process.execPath, [resolve("src/server.ts")], {
      cwd: dir,
      env: {
        ...process.env,
        COMFY_OUTPUT: dir,
        STATION_PORT: String(port),
        COMFY_PORT: String(upstream),
        STATION_TICK_MS: "100",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    await once(child.stdout, "data");
    const origin = "http://127.0.0.1:" + port;
    const models = async () =>
      (await (await fetch(origin + "/api/models")).json()).models;
    const post = (job) =>
      fetch(origin + "/api/jobs", {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify(job),
      });
    assert.deepEqual(await models(), []);
    choices.push(name);
    writeFileSync(path, file(anima));
    const [current] = await models();
    const job = {
      name: "fixture",
      id: crypto.randomUUID(),
      graph: {
        node: { class_type: "UNETLoader", inputs: { unet_name: name } },
      },
      modelVersions: { ["diffusion_models/" + name]: current.id },
    };
    assert.equal((await (await post(job)).json()).promptId, "confirmed");
    writeFileSync(path, file({ ...anima, extra: true }));
    assert.equal((await post({ ...job, id: crypto.randomUUID() })).status, 422);
    unlinkSync(path);
    choices.pop();
    assert.equal((await models())[0].available, false);
    assert.equal((await post({ ...job, id: crypto.randomUUID() })).status, 422);
    assert.equal((await (await post(job)).json()).promptId, "confirmed");
    assert.equal(posts, 1);
  },
);
