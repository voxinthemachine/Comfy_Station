import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  mkdtempSync,
  writeFileSync,
  rmSync,
  mkdirSync,
  symlinkSync,
  renameSync,
  linkSync,
} from "node:fs";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { metadata } from "../src/gallery.ts";
import { makeTempDir } from "./helpers/station-fixture.mjs";

test("sensitive, malformed and out-of-range integer metadata never become reusable graphs; uint64 seeds stay lossless", () => {
  for (const raw of [
    "not-json",
    '{"x":{"class_type":"Fixture","inputs":{"token":"private"}}}',
    '{"x":{"class_type":"Fixture","inputs":{"seed":18446744073709551616}}}',
    '{"x":{"class_type":"Fixture","inputs":{"seed":99999999999999999999999}}}',
  ])
    assert.equal(metadata(raw).graph, null);
  const valid = metadata(
    '{"s":{"class_type":"KSampler","inputs":{"seed":18446744073709551615}}}',
  );
  assert.ok(valid.graph.includes('"seed":18446744073709551615'));
  assert.ok(!valid.graph.includes("18446744073709552000"));
  assert.equal(valid.info.seed, "18446744073709551615");
});

test(
  "desktop gallery: nested index, original integrity, filters, restart, replacement and permissions",
  { timeout: 30000 },
  async (t) => {
    const cwd = makeTempDir("station-gallery-"),
      root = cwd + "/output",
      sub = root + "/Nested folder";
    mkdirSync(sub, { recursive: true });
    const graph = {
      reader: {
        class_type: "CheckpointLoaderSimple",
        inputs: { ckpt_name: "Fixture.safetensors" },
      },
      text: {
        class_type: "CLIPTextEncode",
        inputs: { text: "Mountain sunrise" },
      },
      sampler: {
        class_type: "KSampler",
        inputs: { positive: ["text", 0], seed: 0 },
      },
    };
    const png = execFileSync(
      "/usr/bin/python3",
      [
        "-I",
        "-c",
        `from PIL import Image,PngImagePlugin
import sys
info=PngImagePlugin.PngInfo()
info.add_text("prompt",sys.stdin.read())
Image.new("RGB",(600,500)).save(sys.stdout.buffer,format="PNG",pnginfo=info)`,
      ],
      { input: JSON.stringify(graph) },
    );
    const valid = sub + "/a b.png";
    writeFileSync(valid, png);
    writeFileSync(root + "/bad.png", "not an image");
    writeFileSync(cwd + "/outside.png", png);
    symlinkSync(cwd + "/outside.png", root + "/escape.png");
    symlinkSync(cwd, root + "/loop");
    linkSync(cwd + "/outside.png", root + "/hard.png");
    let child;
    t.after(() => {
      child?.kill();
      rmSync(cwd, { recursive: true, force: true });
    });
    const probe = createServer();
    probe.listen(0, "127.0.0.1");
    await once(probe, "listening");
    const port = probe.address().port;
    probe.close();
    const origin = "http://127.0.0.1:" + port;
    const request = (suffix = "", options = {}) =>
      fetch(origin + "/api/library" + suffix, options);
    const post = (suffix, data, source = origin) =>
      request(suffix, {
        method: "POST",
        headers: { origin: source, "content-type": "application/json" },
        body: JSON.stringify(data),
      });
    async function settled() {
      for (let i = 0; i < 100; i++) {
        const data = await (await request()).json();
        if (!data.scanning) return data;
        await wait(50);
      }
      assert.fail("scan timeout");
    }
    async function start() {
      child = spawn(process.execPath, [resolve("src/server.ts")], {
        cwd,
        env: { ...process.env, STATION_PORT: String(port), COMFY_OUTPUT: root, STATION_TICK_MS: "100" },
        stdio: ["ignore", "pipe", "inherit"],
      });
      await once(child.stdout, "data");
      return settled();
    }
    const first = await start();
    assert.equal(first.all, 1);
    const item = "/" + first.rows[0].id;
    assert.equal(
      (await request(item + "/thumb")).headers.get("content-type"),
      "image/jpeg",
    );
    assert.deepEqual(
      Buffer.from(await (await request(item + "/download")).arrayBuffer()),
      png,
    );
    const details = await (await request(item + "/details")).json();
    assert.deepEqual(details.graph, graph);
    assert.equal(details.info.seed, 0);
    assert.equal(details.info.positive, "Mountain sunrise");
    const edit = { favorite: true, collection: "Reference" };
    assert.equal(
      (await post(item + "/organize", edit, "https://example.org")).status,
      403,
    );
    assert.equal((await post(item + "/organize", edit)).status, 200);
    child.kill();
    await once(child, "exit");
    assert.equal((await start()).rows[0].favorite, 1);
    for (const query of [
      "q=SUNRISE",
      "q=fixture",
      "q=KSampler",
      "folder=Nested%20folder",
      "favorite=1&collection=Reference",
    ])
      assert.equal((await (await request("?" + query)).json()).total, 1);
    assert.equal((await (await request("?until=1")).json()).total, 0);
    renameSync(valid, root + "/changed.png");
    symlinkSync(cwd + "/outside.png", valid);
    for (const action of ["thumb", "details", "original", "download"])
      assert.equal((await request(item + "/" + action)).status, 404);
    await post("/refresh", {});
    const updated = await settled();
    assert.equal(updated.all, 1);
    assert.equal(updated.rows[0].name, "changed.png");
    assert.equal(updated.rows[0].favorite, 1);
    assert.deepEqual(updated.rows[0].collections, ["Reference"]);
  },
);
