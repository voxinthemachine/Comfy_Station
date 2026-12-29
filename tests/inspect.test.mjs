import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const INSPECT_PY = resolve("src/inspect.py");

function runInspect(bytes) {
  return spawnSync("/usr/bin/python3", ["-I", INSPECT_PY], {
    input: bytes,
    maxBuffer: 4 * 1024 * 1024,
  });
}

function makeImage(pythonSnippet) {
  const res = spawnSync("/usr/bin/python3", ["-I", "-c", pythonSnippet], {
    maxBuffer: 8 * 1024 * 1024,
  });
  assert.equal(res.status, 0, res.stderr?.toString());
  return res.stdout;
}

function imageSize(bytes) {
  const res = spawnSync(
    "/usr/bin/python3",
    [
      "-I",
      "-c",
      "import io, json, sys; from PIL import Image; im = Image.open(io.BytesIO(sys.stdin.buffer.read())); print(json.dumps([im.format, im.width, im.height]))",
    ],
    { input: bytes, encoding: "utf8" },
  );
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
}

test("inspect.py decodes PNG with embedded prompt, JPEG, and WebP and caps thumbnails at 480px", () => {
  const promptJson = JSON.stringify({
    7: { class_type: "KSampler", inputs: { seed: 42 } },
  });
  const png = makeImage(`
import sys
from PIL import Image, PngImagePlugin
info = PngImagePlugin.PngInfo()
info.add_text("prompt", ${JSON.stringify(promptJson)})
Image.new("RGB", (1200, 600), "navy").save(sys.stdout.buffer, format="PNG", pnginfo=info)
`);
  const pngRes = runInspect(png);
  assert.equal(pngRes.status, 0, pngRes.stderr?.toString());
  const parsedPng = JSON.parse(pngRes.stdout.toString("utf8"));
  assert.equal(parsedPng.width, 1200);
  assert.equal(parsedPng.height, 600);
  assert.equal(parsedPng.prompt, promptJson);
  const thumbBytes = Buffer.from(parsedPng.thumbnail, "base64");
  assert.deepEqual(imageSize(thumbBytes), ["JPEG", 480, 240]);

  const jpeg = makeImage(`
import sys
from PIL import Image
Image.new("RGB", (300, 200), "teal").save(sys.stdout.buffer, format="JPEG")
`);
  const jpgRes = runInspect(jpeg);
  assert.equal(jpgRes.status, 0, jpgRes.stderr?.toString());
  const parsedJpg = JSON.parse(jpgRes.stdout.toString("utf8"));
  assert.equal(parsedJpg.width, 300);
  assert.equal(parsedJpg.height, 200);
  assert.equal(parsedJpg.prompt, undefined);

  const webp = makeImage(`
import sys
from PIL import Image
Image.new("RGBA", (200, 400), (40, 80, 120, 200)).save(sys.stdout.buffer, format="WEBP")
`);
  const webpRes = runInspect(webp);
  assert.equal(webpRes.status, 0, webpRes.stderr?.toString());
  const parsedWebp = JSON.parse(webpRes.stdout.toString("utf8"));
  assert.equal(parsedWebp.width, 200);
  assert.equal(parsedWebp.height, 400);
  assert.deepEqual(
    imageSize(Buffer.from(parsedWebp.thumbnail, "base64")),
    ["JPEG", 200, 400],
  );
});

test("inspect.py applies EXIF orientation to thumbnails and skips >1MB prompt text", () => {
  const rotatedJpeg = makeImage(`
import sys
from PIL import Image
im = Image.new("RGB", (400, 200), "crimson")
exif = im.getexif()
exif[274] = 6  # Rotate 90 CW
im.save(sys.stdout.buffer, format="JPEG", exif=exif)
`);
  const rotRes = runInspect(rotatedJpeg);
  assert.equal(rotRes.status, 0, rotRes.stderr?.toString());
  const parsedRot = JSON.parse(rotRes.stdout.toString("utf8"));
  assert.deepEqual(
    imageSize(Buffer.from(parsedRot.thumbnail, "base64")),
    ["JPEG", 200, 400],
  );

  const hugePromptPng = makeImage(`
import sys
from PIL import Image, PngImagePlugin
info = PngImagePlugin.PngInfo()
info.add_text("prompt", "x" * 1_000_005)
Image.new("RGB", (64, 64), "gray").save(sys.stdout.buffer, format="PNG", pnginfo=info)
`);
  const hugeRes = runInspect(hugePromptPng);
  assert.equal(hugeRes.status, 0, hugeRes.stderr?.toString());
  const parsedHuge = JSON.parse(hugeRes.stdout.toString("utf8"));
  assert.equal(parsedHuge.prompt, undefined);
});

test("inspect.py rejects >40MP pixel bombs, unsupported formats, and corrupt bytes", () => {
  // Craft a minimal PNG header declaring 7000x6000 (42 MP > 40 MP) so Pillow fails fast before allocating pixels.
  const bombPng = makeImage(`
import struct, sys, zlib
def chunk(tag, data):
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)
ihdr = struct.pack(">IIBBBBB", 7000, 6000, 8, 2, 0, 0, 0)
sys.stdout.buffer.write(b"\\x89PNG\\r\\n\\x1a\\n" + chunk(b"IHDR", ihdr) + chunk(b"IEND", b""))
`);
  const bombRes = runInspect(bombPng);
  assert.notEqual(bombRes.status, 0);
  assert.match(bombRes.stderr.toString("utf8"), /Pixel limit exceeded/);

  const gif = makeImage(`
import sys
from PIL import Image
Image.new("P", (32, 32)).save(sys.stdout.buffer, format="GIF")
`);
  assert.notEqual(runInspect(gif).status, 0);
  assert.notEqual(runInspect(Buffer.from("not an image at all")).status, 0);
  assert.notEqual(runInspect(Buffer.alloc(0)).status, 0);
});
