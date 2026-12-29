const { app, BrowserWindow, session } = require("electron");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

// Self-contained offline UI smoke runner backed by an isolated temporary Station
// instance + loopback mock ComfyUI server. Never touches live services or GPUs.

const repoRoot = path.resolve(__dirname, "..");

function safetensorsHeader(header) {
  const data = Buffer.from(JSON.stringify(header));
  const len = Buffer.alloc(8);
  len.writeBigUInt64LE(BigInt(data.length));
  return Buffer.concat([len, data]);
}

function findNodeBinary() {
  const local = path.join(repoRoot, ".tools", "bin", "node");
  if (fs.existsSync(local)) return local;
  return "node";
}

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "station-smoke-"));
  const outputDir = path.join(dir, "output");
  const modelsDir = path.join(dir, "models");
  for (const sub of [
    "checkpoints",
    "diffusion_models",
    "text_encoders",
    "vae",
    "loras",
  ]) {
    fs.mkdirSync(path.join(modelsDir, sub), { recursive: true });
  }
  fs.mkdirSync(outputDir, { recursive: true });

  fs.writeFileSync(
    path.join(modelsDir, "checkpoints", "sdxl-smoke.safetensors"),
    safetensorsHeader({
      "input_blocks.0.0.weight": { shape: [320, 4] },
      "label_emb.0.0.weight": { shape: [1280, 2816] },
      "input_blocks.4.1.transformer_blocks.0.attn2.to_k.weight": {
        shape: [640, 2048],
      },
    }),
  );
  fs.writeFileSync(
    path.join(modelsDir, "checkpoints", "sdxl-alt.safetensors"),
    safetensorsHeader({
      "input_blocks.0.0.weight": { shape: [320, 4] },
      "label_emb.0.0.weight": { shape: [1280, 2816] },
      "input_blocks.4.1.transformer_blocks.0.attn2.to_k.weight": {
        shape: [640, 2048],
      },
    }),
  );
  fs.writeFileSync(
    path.join(modelsDir, "diffusion_models", "anima-smoke.safetensors"),
    safetensorsHeader({
      "blocks.0.mlp.layer1.weight": { shape: [2] },
      "llm_adapter.blocks.0.cross_attn.q_proj.weight": { shape: [1] },
    }),
  );
  fs.writeFileSync(
    path.join(modelsDir, "text_encoders", "qwen_smoke.safetensors"),
    safetensorsHeader({
      "model.embed_tokens.weight": { shape: [1] },
      "model.layers.0.self_attn.q_norm.weight": { shape: [1] },
      "model.layers.0.self_attn.k_norm.weight": { shape: [1] },
    }),
  );
  fs.writeFileSync(
    path.join(modelsDir, "vae", "vae_smoke.safetensors"),
    safetensorsHeader({
      "conv1.weight": { shape: [1] },
      "decoder.head.0.gamma": { shape: [1] },
      "decoder.middle.0.residual.0.gamma": { shape: [1] },
    }),
  );

  for (const name of ["src", "dist", "package.json"]) {
    fs.symlinkSync(path.join(repoRoot, name), path.join(dir, name));
  }

  const sdxlGraph = {
    4: {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: "sdxl-smoke.safetensors" },
    },
    5: {
      class_type: "EmptyLatentImage",
      inputs: { width: 832, height: 1216, batch_size: 1 },
    },
    6: { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["4", 1] } },
    7: { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["4", 1] } },
    3: {
      class_type: "KSampler",
      inputs: {
        seed: 42,
        steps: 20,
        cfg: 5.5,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 1,
        model: ["4", 0],
        positive: ["6", 0],
        negative: ["7", 0],
        latent_image: ["5", 0],
      },
    },
    8: { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
    9: {
      class_type: "SaveImage",
      inputs: { filename_prefix: "ComfyStation/Generation", images: ["8", 0] },
    },
  };

  const animaGraph = {
    1: {
      class_type: "UNETLoader",
      inputs: {
        unet_name: "anima-smoke.safetensors",
        weight_dtype: "default",
      },
    },
    2: {
      class_type: "CLIPLoader",
      inputs: {
        clip_name: "qwen_smoke.safetensors",
        type: "qwen_image",
        device: "default",
      },
    },
    3: { class_type: "VAELoader", inputs: { vae_name: "vae_smoke.safetensors" } },
    4: {
      class_type: "EmptySD3LatentImage",
      inputs: { width: 832, height: 1216, batch_size: 1 },
    },
    5: { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["2", 0] } },
    6: { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["2", 0] } },
    7: {
      class_type: "KSampler",
      inputs: {
        seed: 42,
        steps: 28,
        cfg: 4,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 1,
        model: ["1", 0],
        positive: ["5", 0],
        negative: ["6", 0],
        latent_image: ["4", 0],
      },
    },
    8: { class_type: "VAEDecode", inputs: { samples: ["7", 0], vae: ["3", 0] } },
    9: {
      class_type: "SaveImage",
      inputs: { filename_prefix: "ComfyStation/Generation", images: ["8", 0] },
    },
  };

  fs.writeFileSync(
    path.join(dir, "baseline-api.json"),
    JSON.stringify(sdxlGraph, null, 2),
  );
  fs.writeFileSync(
    path.join(dir, "separate-api.json"),
    JSON.stringify(animaGraph, null, 2),
  );
  const { spawnSync } = require("node:child_process");
  for (const [idx, color] of [
    [1, "#446699"],
    [2, "#558866"],
    [3, "#885577"],
  ]) {
    const promptObj = structuredClone(sdxlGraph);
    promptObj["3"].inputs.seed = 100 + idx;
    promptObj["6"].inputs.text = "smoke test image " + idx;
    const pngRes = spawnSync(
      "/usr/bin/python3",
      [
        "-I",
        "-c",
        `import sys
from PIL import Image, PngImagePlugin
info = PngImagePlugin.PngInfo()
info.add_text("prompt", sys.stdin.read())
Image.new("RGB", (320, 480), sys.argv[1]).save(sys.stdout.buffer, format="PNG", pnginfo=info)`,
        color,
      ],
      { input: JSON.stringify(promptObj) },
    );
    assert.equal(pngRes.status, 0, pngRes.stderr?.toString());
    fs.writeFileSync(
      path.join(outputDir, `Smoke_${idx}_00001_.png`),
      pngRes.stdout,
    );
  }
  return { dir, outputDir, modelsDir };
}

function startMockComfy(modelsDir) {
  let promptCalls = 0;
  const schema = {
    CheckpointLoaderSimple: {
      input: {
        required: {
          ckpt_name: [["sdxl-smoke.safetensors", "sdxl-alt.safetensors"]],
        },
      },
    },
    UNETLoader: {
      input: {
        required: {
          unet_name: [["anima-smoke.safetensors"]],
          weight_dtype: [["default", "fp8_e4m3fn"]],
        },
      },
    },
    CLIPLoader: {
      input: {
        required: {
          clip_name: [["qwen_smoke.safetensors"]],
          type: [["qwen_image", "stable_diffusion"]],
        },
      },
    },
    VAELoader: { input: { required: { vae_name: [["vae_smoke.safetensors"]] } } },
    LoraLoader: {
      input: {
        required: {
          lora_name: [[]],
          strength_model: ["FLOAT", { min: -2, max: 2, step: 0.05 }],
          strength_clip: ["FLOAT", { min: -2, max: 2, step: 0.05 }],
        },
      },
    },
    CLIPTextEncode: { input: { required: { text: ["STRING", {}] } } },
    EmptyLatentImage: {
      input: {
        required: {
          width: ["INT", { min: 64, max: 4096, step: 8 }],
          height: ["INT", { min: 64, max: 4096, step: 8 }],
          batch_size: ["INT", { min: 1, max: 8, step: 1 }],
        },
      },
    },
    EmptySD3LatentImage: {
      input: {
        required: {
          width: ["INT", { min: 64, max: 4096, step: 8 }],
          height: ["INT", { min: 64, max: 4096, step: 8 }],
          batch_size: ["INT", { min: 1, max: 8, step: 1 }],
        },
      },
    },
    KSampler: {
      input: {
        required: {
          seed: ["INT", { min: 0, max: 18446744073709551615, step: 1 }],
          steps: ["INT", { min: 1, max: 150, step: 1 }],
          cfg: ["FLOAT", { min: 0, max: 30, step: 0.5 }],
          sampler_name: [["euler", "er_sde"]],
          scheduler: [["simple", "normal"]],
        },
      },
    },
    VAEDecode: { input: { required: {} } },
    SaveImage: { input: { required: {} } },
  };
  const server = http.createServer((req, res) => {
    const url = req.url || "/";
    if (url.startsWith("/prompt")) {
      promptCalls++;
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify("Unexpected /prompt call during smoke test"));
      return;
    }
    res.setHeader("Content-Type", "application/json");
    if (url === "/system_stats") {
      return res.end(
        JSON.stringify({ system: { comfyui_version: "smoke-0.1" }, devices: [] }),
      );
    }
    if (url === "/queue") {
      return res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
    }
    if (url.startsWith("/history")) {
      return res.end(JSON.stringify({}));
    }
    if (url === "/experiment/models") {
      return res.end(
        JSON.stringify([
          "checkpoints",
          "diffusion_models",
          "text_encoders",
          "vae",
          "loras",
        ].map((name) => ({ name, folders: [path.join(modelsDir, name)] }))),
      );
    }
    if (url.startsWith("/object_info/")) {
      const cls = decodeURIComponent(url.slice("/object_info/".length));
      return res.end(JSON.stringify(schema[cls] ? { [cls]: schema[cls] } : {}));
    }
    res.writeHead(404);
    res.end(JSON.stringify("Not found"));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        server,
        port: server.address().port,
        getPromptCalls: () => promptCalls,
      });
    });
  });
}

async function freePort() {
  return new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

async function waitForHealth(port) {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/activity`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error("Station fixture did not start in time");
}

app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "station-userdata-")));
app.enableSandbox();

app
  .whenReady()
  .then(async () => {
    const fixture = makeFixture();
    const comfy = await startMockComfy(fixture.modelsDir);
    const stationPort = await freePort();
    fs.writeFileSync(
      path.join(fixture.dir, "station.json"),
      JSON.stringify(
        {
          version: 1,
          output: fixture.outputDir,
          port: stationPort,
          comfyPort: comfy.port,
        },
        null,
        2,
      ),
    );
    const child = spawn(findNodeBinary(), ["src/server.ts"], {
      cwd: fixture.dir,
      env: { ...process.env, STATION_CHARACTER_SEED: "starter" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const baseUrl = `http://127.0.0.1:${stationPort}`;

    let w;
    try {
      await waitForHealth(stationPort);
      const isolated = session.fromPartition("station-usability-test");
      w = new BrowserWindow({
        width: 1320,
        height: 860,
        show: false,
        webPreferences: {
          session: isolated,
          sandbox: true,
          contextIsolation: true,
        },
      });
      let offline = true;
      isolated.webRequest.onBeforeRequest((d, done) => {
        done({
          cancel: offline && /api\/(recipe|health)$/.test(d.url),
        });
      });
      const js = (s) => w.webContents.executeJavaScript(s);
      const wait = async (s) => {
        for (let i = 0; i < 80; i++) {
          if (await js(s)) return;
          await new Promise((r) => setTimeout(r, 100));
        }
        const diag = await js(`({
          url: location.href,
          modalOpen: document.querySelector('#modal')?.open,
          pickerOpen: document.querySelector('#scene-library-dialog')?.open,
          lightboxHtml: document.querySelector('#lightbox')?.innerHTML?.slice(0, 400),
          modalHtml: document.querySelector('#modal-content')?.innerHTML?.slice(0, 300),
        })`).catch((e) => ({ diagError: e.message }));
        console.error("[wait timeout diag]", JSON.stringify(diag));
        throw Error("Timed out waiting for: " + s);
      };
      const reload = () =>
        new Promise((resolve) => {
          w.webContents.once("did-finish-load", resolve);
          w.reload();
        });

      await w.loadURL(baseUrl + "/#studio");
      await wait('!!document.querySelector("#submission-message button")');
      offline = false;
      await js('document.querySelector("#submission-message button").click()');
      await wait(
        '!!document.querySelector("#s-positive") && !document.querySelector("[value=live]").disabled',
      );
      console.log("Offline retry recovered");

      // Milestone 1: Fresh device defaults to Creator Mode, deep-linking #studio shows
      // Power deep-link banner, Create mounts creator-only Quick Scene, and Power switch persists.
      assert.equal(
        await js("document.querySelector('[data-ui-mode=creator]')?.getAttribute('aria-pressed')"),
        "true",
      );
      assert.ok(await js("!!document.querySelector('.power-deeplink-bar')"));
      assert.equal(await js("document.querySelector('[data-nav=models]')"), null);
      await js("document.querySelector('[data-nav=create]').click()");
      await wait("!!document.querySelector('#creator-studio .creator-composer')");
      assert.ok(await js("!!document.querySelector('#cs-generate')"));
      assert.ok(await js("!!document.querySelector('#creator-studio .creator-sticky-bar #cs-generate')"));
      // Verify shortPillLabel renders descriptive snippets on generated W## outfit pills
      assert.ok(
        await js("document.querySelector('#cs-outfit-pills [data-outfit^=\"W\"]').textContent.includes('·')"),
      );
      // Verify dark-mode active choice pill background differs from inactive pill background
      await js(`(() => {
        localStorage.setItem('station-theme', 'dark');
        dispatchEvent(new Event('station-theme'));
      })()`);
      const darkPillCheck = await js(`(() => {
        const active = document.querySelector('#cs-outfit-pills .choice-pill.active');
        const inactive = document.querySelector('#cs-outfit-pills .choice-pill:not(.active)');
        return {
          theme: document.documentElement.dataset.theme,
          activeBg: getComputedStyle(active).backgroundColor,
          inactiveBg: getComputedStyle(inactive).backgroundColor,
        };
      })()`);
      assert.equal(darkPillCheck.theme, "dark");
      assert.notEqual(
        darkPillCheck.activeBg,
        darkPillCheck.inactiveBg,
        "Dark-mode active choice pill should stand out from inactive pills",
      );
      // Milestone 3: Creator Scene Studio controls, auto match-setting lighting, and Freeform switch
      await js(`(() => {
        document.querySelector('[data-outfit="custom"]').click();
        const oc = document.querySelector('#cs-outfit-custom');
        oc.value = 'Dark hooded travel cloak';
        oc.dispatchEvent(new Event('input', { bubbles: true }));
        const st = document.querySelector('#cs-setting');
        st.value = 'Rainy neon alley at night';
        st.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('[data-framing="waist_up"]').click();
        document.querySelector('[data-var="2"]').click();
      })()`);
      await wait("document.querySelector('#cs-job-pill').textContent.includes('2 jobs')");
      assert.equal(
        await js("document.querySelector('[data-lighting=\"match_setting\"]').classList.contains('active')"),
        true,
      );
      assert.equal(
        await js("document.querySelector('#cs-inspect-body').textContent.includes('LIGHTING:')"),
        false,
      );
      assert.ok(
        await js("document.querySelector('#cs-inspect-body').textContent.includes('Waist-up medium portrait')"),
      );
      // Test Scene Library Holiday Pack selective apply & multi-variation setting picker
      await js("document.querySelector('#cs-open-holiday-packs').click()");
      await wait("document.querySelector('#scene-library-dialog').open");
      await js("document.querySelector('[data-hp-select=\"halloween\"]').click()");
      await wait("document.querySelector('#hp-detail h4').textContent.includes('Halloween')");
      await js("document.querySelector('#hp-apply-outfit').click()");
      await wait("document.querySelector('#hp-apply-outfit').checked === false");
      await js("document.querySelector('#hp-apply-btn').click()");
      await wait("!document.querySelector('#scene-library-dialog').open");
      assert.ok(
        await js("document.querySelector('#cs-setting').value.includes('porch')"),
      );
      assert.ok(
        await js("document.querySelector('#cs-outfit-custom').value.includes('Dark hooded travel cloak')"),
      );
      await js("document.querySelector('#cs-browse-setting').click()");
      await wait("document.querySelector('#scene-library-dialog').open");
      await js("document.querySelector('[data-sl-append]').click()");
      await wait("document.querySelector('#sl-status').textContent.includes('Added')");
      await js("document.querySelector('#sl-done').click()");
      await wait("!document.querySelector('#scene-library-dialog').open");
      await wait("document.querySelector('#cs-job-pill').textContent.includes('4 jobs')");

      // Test Freeform Image tab inside Create
      await js("document.querySelector('[data-create-mode=\"freeform\"]').click()");
      await wait("!!document.querySelector('#ff-positive')");
      assert.ok(await js("!!document.querySelector('#creator-freeform .creator-sticky-bar #ff-generate')"));
      await js("document.querySelector('[data-aspect=\"landscape\"]').click()");
      assert.ok(
        await js("document.querySelector('#ff-model-note').textContent.includes('Landscape')"),
      );
      await js("document.querySelector('[data-create-mode=\"character\"]').click()");
      await wait("!!document.querySelector('#cs-generate')");

      // Milestone 2: Creator Mode Visual Roster & 3-Step Guided Character Wizard
      await js("document.querySelector('[data-nav=characters]').click()");
      await wait("!!document.querySelector('#roster-grid .roster-card')");
      await js("document.querySelector('#roster-new-character').click()");
      await wait("!!document.querySelector('#character-wizard')");
      assert.equal(
        await js("document.querySelector('#modal-title')?.textContent"),
        "Create a Character",
      );
      await js(`(() => {
        const w = document.querySelector('#character-wizard');
        w.querySelector('#wiz-name').value = 'Silver Ranger';
        w.querySelector('#wiz-name').dispatchEvent(new Event('input', { bubbles: true }));
        w.querySelector('#wiz-next').click();
      })()`);
      await wait("!document.querySelector('[data-wpane=\"2\"]').hidden");
      await js(`(() => {
        const w = document.querySelector('#character-wizard');
        w.querySelector('#wiz-who').value = 'Adult female scout in her late twenties, athletic build';
        w.querySelector('#wiz-face').value = 'Warm fair skin, amber eyes';
        w.querySelector('#wiz-hair').value = 'Short wavy silver hair';
        w.querySelector('#wiz-features').value = 'Pointed ears, no glasses';
        w.querySelector('#wiz-who').dispatchEvent(new Event('input', { bubbles: true }));
        w.querySelector('#wiz-next').click();
      })()`);
      await wait("!document.querySelector('[data-wpane=\"3\"]').hidden");
      assert.ok(
        await js("document.querySelector('#wiz-compiled-body').textContent.includes('{expression}')"),
      );
      // Verify stacked Scene Library picker inside Wizard Step 3 leaves #modal open
      await js("document.querySelector('#wiz-browse-w01').click()");
      await wait("document.querySelector('#scene-library-dialog').open");
      assert.equal(await js("document.querySelector('#modal').open"), true);
      await js("document.querySelector('[data-sl-use=\"w_fantasy_ranger_tunic\"]').click()");
      await wait("!document.querySelector('#scene-library-dialog').open");
      assert.equal(await js("document.querySelector('#modal').open"), true);
      assert.ok(
        await js("document.querySelector('#wiz-w01').value.includes('Forest-green wool ranger tunic')"),
      );
      await js("document.querySelector('#wiz-submit').click()");
      await wait("!document.querySelector('#modal').open");
      await wait("!!document.querySelector('[data-char-card=\"silver ranger\"]')");
      // Click "Create scene ->" from the new Roster card -> opens Creator Studio preselected on Silver Ranger
      await js("document.querySelector('[data-roster-scene=\"silver ranger\"]').click()");
      await wait("document.querySelector('[data-select-char=\"silver ranger\"].active') !== null");
      // Milestone 4: Creator Gallery simplified lightbox, compact Queue, and 390x844 mobile viewport check
      await js("document.querySelector('[data-nav=gallery]').click()");
      await wait("document.querySelectorAll('#tiles article').length === 3");
      assert.equal(await js("document.querySelector('#prune-hidden').hidden"), true);
      await js("document.querySelector('#tiles .artwork').click()");
      await wait("!!document.querySelector('#lightbox .tech-details')");
      assert.equal(
        await js("document.querySelector('#lightbox .tech-details').open"),
        false,
      );
      assert.notEqual(
        await js("document.querySelector('#modal-title')?.textContent"),
        "Comfy Station",
      );
      // Verify Favorite toggle & saving collections keep Lightbox open
      assert.ok(await js("!!document.querySelector('#lightbox [data-lightbox-star=\"0\"]')"));
      await js("document.querySelector('#lightbox [data-lightbox-star=\"0\"]').click()");
      await wait("document.querySelector('#lightbox [data-lightbox-star=\"0\"]').getAttribute('aria-pressed') === 'true'");
      await js(`(() => {
        const input = document.querySelector('#lightbox .organize input');
        input.value = 'UXSmokeTag';
        document.querySelector('#lightbox .organize').requestSubmit();
      })()`);
      await wait("document.querySelector('#lightbox .organize-chips').textContent.includes('UXSmokeTag')");
      assert.equal(await js("document.querySelector('#modal').open"), true);
      await js("document.querySelector('#lightbox [data-lightbox-star=\"0\"]').click()");
      await wait("document.querySelector('#lightbox [data-lightbox-star=\"0\"]').getAttribute('aria-pressed') === 'false'");
      await js("document.querySelector('#close-modal').click()");
      await wait("!document.querySelector('#modal').open");
      await js("document.querySelector('[data-nav=activity]').click()");
      await wait("!!document.querySelector('#live.live-compact')");
      assert.equal(await js("document.querySelector('#telemetry').hidden"), true);

      // Mobile 390x844 viewport responsiveness check across Creator Mode pages
      w.setContentSize(390, 844);
      for (const navKey of ["create", "characters", "gallery", "activity"]) {
        await js(`document.querySelector('[data-nav=${navKey}]').click()`);
        await new Promise((r) => setTimeout(r, 180));
        const overflow = await js(
          "document.documentElement.scrollWidth - document.documentElement.clientWidth",
        );
        assert.ok(
          overflow <= 4,
          `Unexpected horizontal overflow (${overflow}px) on mobile ${navKey}`,
        );
      }
      // Verify mobile drawer opens and keeps Creator/Power mode switch accessible
      await js("document.querySelector('.mobile-menu').click()");
      await wait("document.querySelector('.sidebar').classList.contains('open')");
      assert.ok(
        await js("document.querySelector('.sidebar.open [data-ui-mode=power]').getBoundingClientRect().height > 0"),
      );
      w.setContentSize(1320, 860);
      await js("document.querySelector('[data-ui-mode=power]').click()");
      await wait("!!document.querySelector('[data-nav=models]')");
      await reload();
      await wait("!!document.querySelector('[data-nav=models]')");
      assert.equal(
        await js("localStorage.getItem('station-ui-mode')"),
        "power",
      );
      await js("document.querySelector('[data-nav=studio]').click()");
      await wait(
        '!!document.querySelector("#s-positive") && !document.querySelector("[value=live]").disabled',
      );
      const height = await js("document.querySelector('#s-height').value");
      console.log("Passed: Creator Mode default, Create/Queue views, and Power Mode persistence");

      // Draft persistence, swap, undo clear, and server-backed plan with uint64 seed.
      await js(`
        window.findEl=s=>document.querySelector(s);
        window.fill=(id,v)=>{const el=findEl(id);el.value=v;el.dispatchEvent(new Event("input",{bubbles:true}))};
        fill('#s-positive','QA, purple clouds over the mountains at sunset');
        fill('#s-negative','blur');
        fill('#s-name','Draft QA');
        findEl('[name=random]').checked=false;
        findEl('[name=random]').dispatchEvent(new Event('input',{bubbles:true}));
        fill('#s-seed','12345678901234567890');
        findEl('#swap-size').click();
        findEl('#clear-prompts').click();
        findEl('#clear-prompts').click();
      `);
      await reload();
      await wait('document.querySelector("#s-name")?.value==="Draft QA"');
      await js("window.findEl=s=>document.querySelector(s);true");
      assert.deepEqual(
        await js(
          `[findEl('#s-width').value,findEl('#s-positive').value,findEl('#s-negative').value,findEl('#s-seed').value]`,
        ),
        [
          height,
          "QA, purple clouds over the mountains at sunset",
          "blur",
          "12345678901234567890",
        ],
      );

      // Save preset (server SQLite) and verify across reload.
      await js(`
        findEl('.preset-tools').open=true;
        findEl('#preset-name').value='Smoke Preset';
        findEl('#save-preset').click();
      `);
      await wait(
        `Array.from(document.querySelectorAll('#preset option')).some(o=>o.textContent==='Smoke Preset')`,
      );

      // Save plan to server SQLite and verify across reload + fixed-seed reuse.
      await js(`
        findEl('[data-nav=jobs]').click();
        findEl('#job-filter').value='Failed';
        findEl('#job-filter').dispatchEvent(new Event('change'));
        findEl('[data-nav=studio]').click();
      `);
      await wait("!!findEl('#s-positive')");
      await js("findEl('[value=plan]').click()");
      await wait("!!findEl('[data-job]')");
      assert.equal(await js("findEl('#job-filter').value"), "All");
      await reload();
      await wait("!!document.querySelector('[data-job]')");
      await js(`
        window.findEl=s=>document.querySelector(s);
        findEl('#job-search').value='Draft QA';
        findEl('#job-search').dispatchEvent(new Event('input'));
        findEl('[data-job]').click();
        findEl('[data-action=reuse-job]').click();
      `);
      await wait("!!findEl('#s-seed')");
      assert.equal(await js("findEl('[name=random]').checked"), false);
      assert.equal(await js("findEl('#s-seed').value"), "12345678901234567890");
      assert.equal(
        await js("localStorage.getItem('comfy-station-v1')"),
        null,
      );
      console.log("Passed: server-backed plan, uint64 preset, reload, and reuse");

      // Prompt library save/append, model pin, and saved A/B comparison set.
      const model = await js("findEl('#s-ckpt_name').value");
      await js(`
        findEl('#save-prompts').click();
        findEl('.clip-save input').value='Evening';
        findEl('.clip-save button').click();
      `);
      await wait(
        `document.querySelector('#prompts [role=status]').textContent.includes('saved')`,
      );
      await js(`
        findEl('#close-modal').click();
        findEl('#s-positive').value='Sketch';
        findEl('#prompt-library').click();
        findEl('[data-mode=append]').click();
      `);
      assert.equal(
        await js("findEl('#s-positive').value"),
        "Sketch, QA, purple clouds over the mountains at sunset",
      );
      assert.equal(await js("findEl('#s-ckpt_name').value"), model);
      assert.equal(await js("findEl('#s-seed').value"), "12345678901234567890");

      await js(
        "findEl('#clear-prompts').click();findEl('#model-browser').click();findEl('[data-do=pin]').click()",
      );
      await wait("findEl('[data-do=pin]').getAttribute('aria-pressed')==='true'");
      await js("findEl('[data-do=examples]').click()");
      await wait("!!findEl('[data-do=browse]')");

      // Save A/B comparison set (6B) and verify reopen after reload.
      await js(`
        findEl('#close-modal').click();
        findEl('#compare-runs').click();
        findEl('#axis').value='seed';
        findEl('#axis').dispatchEvent(new Event('change'));
        findEl('#plan-pair').click();
      `);
      await wait("!!findEl('#saved-comparisons [data-open-comparison]')");
      await reload();
      await wait("!!document.querySelector('#saved-comparisons [data-open-comparison]')");
      await js("document.querySelector('#saved-comparisons [data-open-comparison]').click()");
      await wait("!!document.querySelector('#experiment #alternative input')");
      assert.equal(
        await js("document.querySelector('#experiment #axis').value"),
        "seed",
      );
      assert.equal(
        await js("document.querySelector('#experiment #alternative input').value"),
        "12345678901234567891",
      );
      await js("document.querySelector('#close-modal').click()");
      console.log("Passed: prompt pair, model pin, and saved A/B comparison set reopen");

      // Anima model selection, server-backed defaults, refresh, 9-node plan, and reuse.
      await js("document.querySelector('[data-nav=models]').click()");
      await wait("!!document.querySelector('.model-record')");
      assert.ok(
        await js("document.querySelector('#model-list').textContent.includes('Text Encoder (Qwen3)')"),
      );
      assert.ok(
        await js("document.querySelector('#model-list').textContent.includes('VAE (Qwen / Wan)')"),
      );
      assert.ok(
        await js("!document.querySelector('#hash-all').hidden"),
      );
      await js(
        `Array.from(document.querySelectorAll('.model-record')).find(r=>r.querySelector('b').innerText==='Anima').querySelector('[data-do=use]').click()`,
      );
      await wait("!!document.querySelector('#s-clip_name')");
      assert.equal(
        await js("document.querySelector('#recipe-family').value"),
        "separate",
      );
      await js("document.querySelector('#save-defaults').click()");
      await wait(
        `document.querySelector('#model-advice').textContent.includes('Saved defaults')`,
      );
      await js("document.querySelector('#refresh-models').click()");
      await wait("!!document.querySelector('#s-clip_name')");
      assert.ok(
        await js(
          "document.querySelector('#model-advice').textContent.includes('Saved defaults')",
        ),
      );
      console.log("Passed: Anima selection and server-backed model defaults");

      // Opt-in legacy browser migration UI in Settings (must not auto-import).
      await js(`
        localStorage.setItem('station-theme', 'dark');
        localStorage.setItem('station-pinned-checkpoints-v1', JSON.stringify(['legacy-pin.safetensors']));
        localStorage.setItem('station-prompt-pairs-v1', JSON.stringify([{id:'leg-1',name:'Legacy Prompt',positive:'sunlit hills',negative:''}]));
        document.querySelector('[data-nav=settings]').click();
      `);
      await wait("!!document.querySelector('#legacy-migration')");
      assert.ok(
        !(await js("(async () => (await (await fetch('/api/workspace')).json()).pins.includes('legacy-pin.safetensors'))()")),
      );
      await js("document.querySelector('[data-action=import-legacy]').click()");
      await wait(
        `document.querySelector('#legacy-status').textContent.includes('merged')`,
      );
      assert.ok(
        await js("(async () => (await (await fetch('/api/workspace')).json()).pins.includes('legacy-pin.safetensors'))()"),
      );
      await js("window.confirm=()=>true;document.querySelector('[data-action=clear-legacy]').click()");
      await wait("!document.querySelector('#legacy-migration')");
      assert.equal(await js("localStorage.getItem('station-theme')"), "dark");
      assert.equal(await js("localStorage.getItem('station-ui-mode')"), "power");
      assert.equal(
        await js("localStorage.getItem('station-pinned-checkpoints-v1')"),
        null,
      );
      console.log("Passed: opt-in legacy migration & clear preserved theme");

      // Confirm #browser view is gone, #gallery has no stray Browser copies button,
      // Characters switcher + Gallery deep-link work, and zero /prompt calls ever fired.
      assert.equal(
        await js("document.querySelector('[data-nav=browser]')"),
        null,
      );
      await js("document.querySelector('[data-nav=gallery]').click()");
      await wait("!!document.querySelector('#library')");
      assert.equal(
        await js("document.querySelector('[data-nav=browser]')"),
        null,
      );
      await wait("document.querySelectorAll('#tiles article').length === 3");
      assert.equal(await js("document.querySelector('#gallery-selection-bar').hidden"), true);
      // Select 2 images -> floating selection bar + synchronized zoom + split view check
      await js(`
        const picks = [...document.querySelectorAll('#tiles [data-do=pick]')];
        picks[0].click();
        picks[1].click();
      `);
      await wait("!document.querySelector('#gallery-selection-bar').hidden");
      await wait("document.querySelector('#review').textContent === 'Compare (2)'");
      await js("document.querySelector('#review').click()");
      await wait("document.querySelectorAll('#lightbox .zoom-stage').length === 2");
      assert.equal(
        await js("document.querySelector('#modal-title')?.textContent"),
        "Compare 2 images",
      );
      assert.equal(
        await js("document.querySelectorAll('#lightbox [data-lightbox-star]').length"),
        2,
      );
      assert.ok(await js("!!document.querySelector('#compare-split')"));
      assert.ok(await js("!!document.querySelector('#compare-export')"));
      await js("document.querySelector('[data-zoom=\"2\"]').click()");
      await wait("document.querySelector('#compare-zoom-readout').textContent === '2.0×'");
      assert.equal(
        await js(
          "[...document.querySelectorAll('#lightbox .zoom-stage img')].every(img => /scale\\(2(?:\\.0+)?\\)/.test(img.style.transform))",
        ),
        true,
      );
      await js("document.querySelector('#compare-split').click()");
      await wait("!!document.querySelector('#lightbox .wipe')");
      await js("document.querySelector('#compare-split').click()");
      await wait("!document.querySelector('#lightbox .wipe')");
      await js("document.querySelector('#close-modal').click()");
      await wait("!document.querySelector('#modal').open");
      // Add 3rd image -> 3-up synchronized zoom comparator check
      await js("document.querySelectorAll('#tiles [data-do=pick]')[2].click()");
      await wait("document.querySelector('#review').textContent === 'Compare (3)'");
      await js("document.querySelector('#review').click()");
      await wait("document.querySelectorAll('#lightbox .zoom-stage').length === 3");
      assert.equal(
        await js("document.querySelector('#lightbox').dataset.compareCount"),
        "3",
      );
      assert.equal(await js("document.querySelector('#compare-split')"), null);
      await js("document.querySelector('[data-zoom=\"4\"]').click()");
      await wait("document.querySelector('#compare-zoom-readout').textContent === '4.0×'");
      assert.equal(
        await js(
          "[...document.querySelectorAll('#lightbox .zoom-stage img')].every(img => /scale\\(4(?:\\.0+)?\\)/.test(img.style.transform))",
        ),
        true,
      );
      await js("document.querySelector('#compare-sync').click()");
      await wait("document.querySelector('#compare-sync').textContent === 'Sync: Off'");
      await js("document.querySelector('#compare-reset').click()");
      await wait("document.querySelector('#compare-zoom-readout').textContent === '1.0×'");
      await js("document.querySelector('#close-modal').click()");
      await wait("!document.querySelector('#modal').open");
      console.log(
        "Passed: synchronized 2-up/3-up zoom comparator, split view, and sync controls",
      );
      await js("document.querySelector('[data-nav=characters]').click()");
      await wait("!!document.querySelector('#character-select')");
      // Confirm character created in Creator Mode wizard persisted in SQLite & appears in Power Mode
      assert.equal(
        await js("Array.from(document.querySelectorAll('#character-select option')).some(o => o.value === 'silver ranger')"),
        true,
      );
      assert.ok(await js("!!document.querySelector('#new-character')"));
      assert.ok(await js("!!document.querySelector('#open-character-gallery')"));
      assert.ok(await js("!!document.querySelector('#craft-advisories')"));
      // Verify Power Mode Quick Scene has Holiday Packs + Browse Wardrobe pickers
      assert.ok(await js("!!document.querySelector('#q-open-holiday-packs')"));
      await js("document.querySelector('#q-browse-wardrobe').click()");
      await wait("document.querySelector('#scene-library-dialog').open");
      await js("document.querySelector('[data-sl-use=\"w_everyday_trench\"]').click()");
      await wait("!document.querySelector('#scene-library-dialog').open");
      assert.equal(await js("document.querySelector('#q-outfit-mode').value"), "custom");
      assert.ok(
        await js("document.querySelector('#q-outfit-custom').value.includes('trench coat')"),
      );
      // Quick Scene tab is default, Advanced tab hidden, tooltips present, random seed prefilled
      assert.equal(await js("document.querySelector('#tab-quick').hidden"), false);
      assert.equal(await js("document.querySelector('#tab-advanced').hidden"), true);
      assert.ok(await js("document.querySelectorAll('.help-tip-btn').length >= 6"));
      const initialSeed = await js("document.querySelector('#q-seeds').value");
      assert.match(initialSeed, /^\d+$/);
      await js("document.querySelector('#q-roll-seed').click()");
      assert.match(await js("document.querySelector('#q-seeds').value"), /^\d+$/);
      // Multi-line custom outfit + custom pose in Quick Scene -> 4 jobs live count & preview
      await js(`(() => {
        const om = document.querySelector('#q-outfit-mode');
        om.value = 'custom';
        om.dispatchEvent(new Event('change', { bubbles: true }));
        const oc = document.querySelector('#q-outfit-custom');
        oc.value = 'Red velvet tavern dress\\nBlue travel cloak';
        oc.dispatchEvent(new Event('input', { bubbles: true }));
        const pm = document.querySelector('#q-pose-mode');
        pm.value = 'custom';
        pm.dispatchEvent(new Event('change', { bubbles: true }));
        const pc = document.querySelector('#q-pose-custom');
        pc.value = 'Leaning on a wooden rail\\nWalking through a market';
        pc.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await wait("document.querySelector('#q-job-summary').textContent.includes('4 jobs')");
      // Setting override triggers lighting conflict alert -> Omit default lighting removes LIGHTING from live prompt
      await js(`(() => {
        const s = document.querySelector('#q-setting');
        s.value = 'Torch-lit stone dungeon';
        s.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await wait("!document.querySelector('#q-lighting-conflict').hidden");
      await js("document.querySelector('#q-omit-lighting-now').click()");
      await wait("document.querySelector('#q-lighting-conflict').hidden");
      assert.equal(
        await js("document.querySelector('#q-live-prompt-body').textContent.includes('LIGHTING:')"),
        false,
      );
      await js("document.querySelector('#preview').click()");
      await wait("!!document.querySelector('#preview-panel #start')");
      assert.equal(
        await js("document.querySelector('#preview-panel #start').disabled"),
        false,
      );
      assert.ok(
        await js("document.querySelector('#preview-panel #start').textContent.includes('Queue 4 jobs')"),
      );
      // Save custom outfit back to character (inline bar) without changing default
      await js(`(() => {
        const oc = document.querySelector('#q-outfit-custom');
        oc.value = 'Emerald wool cape and dark riding boots.';
        oc.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#q-save-outfit-open').click();
      })()`);
      await wait("!document.querySelector('#q-save-outfit-bar').hidden");
      await js(`(() => {
        document.querySelector('#q-save-outfit-key').value = 'Tavern';
        document.querySelector('#q-save-outfit-confirm').click();
      })()`);
      await wait("document.querySelector('#q-outfit-mode')?.value === 'Tavern'");
      // Switch to Advanced & Matrix tab and verify full granularity & descriptive labels
      await js("document.querySelector('#tab-btn-advanced').click()");
      await wait("!document.querySelector('#tab-advanced').hidden");
      assert.equal(await js("document.querySelector('#tab-quick').hidden"), true);
      assert.ok(await js("!!document.querySelector('#axes [data-key=WARDROBE]')"));
      assert.ok(await js("!!document.querySelector('#preview-advanced')"));
      await js("document.querySelector('#tab-btn-quick').click()");
      await wait("!document.querySelector('#tab-quick').hidden");
      // Verify live non-blocking craft advisories in + New character modal
      await js("document.querySelector('#new-character').click()");
      await wait("!!document.querySelector('#new-char-form')");
      await js(`
        const f = document.querySelector('#new-char-form');
        f.querySelector('#nc-name').value = 'Craft Advisory Smoke';
        f.querySelector('#nc-identity').value = "Adult scout with (braid:1.4) on the viewer's right, no tail, {expression}.";
        f.dispatchEvent(new Event('input', { bubbles: true }));
      `);
      await wait("document.querySelectorAll('#nc-craft-warnings .craft-item').length >= 3");
      assert.equal(
        await js("document.querySelector('#new-char-form button[type=submit]').disabled"),
        false,
      );
      await js("document.querySelector('#modal').close()");
      await wait("!document.querySelector('#modal').open");
      await js("document.querySelector('#open-character-gallery').click()");
      await wait("!!document.querySelector('#active-collections')");
      assert.ok(
        await js(
          "document.querySelector('#active-collections').textContent.includes('Sample Character')",
        ),
      );
      assert.equal(comfy.getPromptCalls(), 0);
      console.log(
        "Passed: isolated Phase 6 + Multi-Character smoke test with 0 /prompt calls",
      );
    } finally {
      child.kill("SIGTERM");
      comfy.server.closeAllConnections?.();
      comfy.server.close();
      fs.rmSync(fixture.dir, { recursive: true, force: true });
    }

    // Option B auth-gate UI smoke check on a second isolated instance.
    const authFixture = makeFixture();
    const authComfy = await startMockComfy(authFixture.modelsDir);
    const authPort = await freePort();
    const authPass = "smoke-test-passphrase-2026";
    fs.writeFileSync(
      path.join(authFixture.dir, "station.json"),
      JSON.stringify({
        version: 1,
        output: authFixture.outputDir,
        port: authPort,
        comfyPort: authComfy.port,
        remoteAccess: {
          enabled: true,
          trustedOrigins: [],
          authMode: "session",
          requireAuthOnLoopback: true,
        },
      }),
    );
    const { spawnSync } = require("node:child_process");
    const cliRun = spawnSync(
      findNodeBinary(),
      [path.join(repoRoot, "src/auth-cli.ts"), "set-password"],
      {
        cwd: authFixture.dir,
        input: authPass + "\n",
        encoding: "utf8",
      },
    );
    assert.equal(cliRun.status, 0, cliRun.stderr);
    const authChild = spawn(findNodeBinary(), ["src/server.ts"], {
      cwd: authFixture.dir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      let authReady = false;
      for (let i = 0; i < 80; i++) {
        try {
          const r = await fetch(`http://127.0.0.1:${authPort}/api/auth/status`);
          if (r.ok) {
            authReady = true;
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!authReady) throw Error("Auth Station fixture did not start in time");
      const authWin = new BrowserWindow({
        show: false,
        width: 1280,
        height: 900,
        webPreferences: {
          session: session.fromPartition("smoke-auth-" + Date.now()),
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      });
      await authWin.loadURL(`http://127.0.0.1:${authPort}/`);
      const ajs = (code) => authWin.webContents.executeJavaScript(code, true);
      const awaitFor = async (expr) => {
        for (let i = 0; i < 80; i++) {
          if (await ajs(expr)) return;
          await new Promise((r) => setTimeout(r, 100));
        }
        throw Error("Auth smoke timed out waiting for: " + expr);
      };
      await awaitFor("!!document.querySelector('#auth-login-form')");
      assert.equal(await ajs("document.querySelector('.sidebar')"), null);
      await ajs(`
        document.querySelector('#auth-passphrase').value = 'wrong-passphrase-123';
        document.querySelector('#auth-login-form button[type=submit]').click();
      `);
      await awaitFor(
        "document.querySelector('#auth-error') && !document.querySelector('#auth-error').hidden",
      );
      assert.equal(await ajs("document.querySelector('.sidebar')"), null);
      await ajs(`
        document.querySelector('#auth-passphrase').value = ${JSON.stringify(authPass)};
        document.querySelector('#auth-label').value = 'Smoke Laptop';
        document.querySelector('#auth-login-form button[type=submit]').click();
      `);
      await awaitFor("!!document.querySelector('.sidebar')");
      await ajs("document.querySelector('[data-nav=settings]').click()");
      await awaitFor(
        "document.querySelector('#sessions-list') && document.querySelector('#sessions-list').textContent.includes('Smoke Laptop')",
      );
      await ajs("document.querySelector('.top-actions [data-action=logout]').click()");
      await awaitFor("!!document.querySelector('#auth-login-form')");
      assert.equal(authComfy.getPromptCalls(), 0);
      console.log(
        "Passed: Option B auth-gate UI smoke test (login, sessions, sign out, 0 /prompt calls)",
      );
      authWin.close();
      w.close();
    } finally {
      authChild.kill("SIGTERM");
      authComfy.server.closeAllConnections?.();
      authComfy.server.close();
      fs.rmSync(authFixture.dir, { recursive: true, force: true });
    }
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
app.on("window-all-closed", () => app.quit());
