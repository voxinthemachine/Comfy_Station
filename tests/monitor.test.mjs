import test from "node:test";
import assert from "node:assert/strict";
import {
  Feed,
  position,
  decodePreview,
  historyTiming,
  samplerPlan,
} from "../src/monitor.ts";

test("queue order uses heap priorities, exact receipt and client identity", () => {
  const q = {
    queue_running: [[1, "other"]],
    queue_pending: [
      [5, "third"],
      [4, "target", {}, { client_id: "owner" }],
      [2, "first"],
    ],
  };
  assert.equal(position(q, { id: "owner", promptId: "target" }), 2);
  assert.equal(position(q, { id: "other", promptId: "target" }), null);
  assert.equal(position(q, { id: "owner", promptId: "different" }), null);
});
test("event stream isolates prompts, resets node timing and estimates only current work", () => {
  const feed = new Feed();
  feed.promptId = "receipt";
  function progress(value, node = "sampler", id = "receipt") {
    feed.accept(
      JSON.stringify({
        type: "progress",
        data: { prompt_id: id, node, value, max: 10 },
      }),
      value * 500,
    );
  }
  progress(1);
  progress(2);
  progress(7, "sampler", "external");
  progress(12);
  assert.equal(feed.snapshot().eta, 4000);
  assert.equal(feed.snapshot().value, 2);
  progress(1, "second");
  assert.equal(feed.snapshot().eta, null);
  progress(10, "second");
  assert.equal(feed.snapshot().eta, null);
  feed.accept(
    JSON.stringify({
      type: "executing",
      data: { prompt_id: "receipt", node: "decode" },
    }),
    6000,
  );
  assert.equal(feed.snapshot().value, null);
});
test("only recognized prompt-tagged preview frames are accepted", () => {
  const meta = Buffer.from(
    JSON.stringify({ prompt_id: "p", image_type: "image/jpeg" }),
  );
  const bytes = Buffer.concat([
    Buffer.alloc(8),
    meta,
    Buffer.from([255, 216, 255, 1, 2]),
  ]);
  bytes.writeUInt32BE(4);
  bytes.writeUInt32BE(meta.length, 4);
  const frame = () => Uint8Array.from(bytes).buffer;
  assert.equal(decodePreview(frame(), "p").bytes.length, 5);
  assert.equal(decodePreview(frame(), "other"), undefined);
  bytes.writeUInt32BE(1);
  assert.equal(decodePreview(frame(), "p"), undefined);
  bytes.writeUInt32BE(4);
  bytes.writeUInt32BE(999, 4);
  assert.equal(decodePreview(frame(), "p"), undefined);
});

test("historyTiming extracts authoritative start, terminal, and durationMs across outcomes", () => {
  assert.deepEqual(
    historyTiming({
      status: {
        messages: [
          ["execution_start", { timestamp: 1000 }],
          ["execution_success", { timestamp: 3250 }],
        ],
      },
    }),
    { startedAt: 1000, finishedAt: 3250, durationMs: 2250 },
  );
  assert.deepEqual(
    historyTiming({
      status: {
        messages: [
          ["execution_start", { timestamp: 2000 }],
          ["execution_error", { timestamp: 2900 }],
        ],
      },
    }),
    { startedAt: 2000, finishedAt: 2900, durationMs: 900 },
  );
  assert.deepEqual(
    historyTiming({
      status: {
        messages: [
          ["execution_start", { timestamp: 4000 }],
          ["execution_interrupted", { timestamp: 4600 }],
        ],
      },
    }),
    { startedAt: 4000, finishedAt: 4600, durationMs: 600 },
  );
  assert.deepEqual(historyTiming({ status: { messages: [] } }), {
    startedAt: null,
    finishedAt: null,
    durationMs: null,
  });
  assert.deepEqual(
    historyTiming({
      status: {
        messages: [
          ["execution_start", { timestamp: 5000 }],
          ["execution_success", { timestamp: 4000 }],
        ],
      },
    }),
    { startedAt: 5000, finishedAt: 4000, durationMs: null },
  );
  assert.deepEqual(
    historyTiming({
      status: {
        messages: [
          ["execution_start", { timestamp: -1 }],
          ["execution_success", { timestamp: "bad" }],
        ],
      },
    }),
    { startedAt: null, finishedAt: null, durationMs: null },
  );
});

test("samplerPlan orders samplers, traces latent size, and marks sameResolution conservatively", () => {
  const single = samplerPlan({
    l: { class_type: "EmptyLatentImage", inputs: { width: 832, height: 1216 } },
    s1: {
      class_type: "KSampler",
      inputs: { latent_image: ["l", 0], steps: 24 },
    },
  });
  assert.equal(single.sameResolution, true);
  assert.deepEqual(single.samplers, [
    { id: "s1", classType: "KSampler", steps: 24, latentSize: "832x1216" },
  ]);

  const twoStageSameRes = samplerPlan({
    lat: {
      class_type: "EmptySD3LatentImage",
      inputs: { width: 832, height: 1216 },
    },
    second: {
      class_type: "KSamplerAdvanced",
      inputs: {
        latent_image: ["first", 0],
        steps: 30,
        start_at_step: 12,
        end_at_step: 30,
      },
    },
    first: {
      class_type: "KSamplerAdvanced",
      inputs: {
        latent_image: ["lat", 0],
        steps: 30,
        start_at_step: 0,
        end_at_step: 12,
      },
    },
  });
  assert.equal(twoStageSameRes.sameResolution, true);
  assert.deepEqual(
    twoStageSameRes.samplers.map((s) => [s.id, s.steps, s.latentSize]),
    [
      ["first", 12, "832x1216"],
      ["second", 18, "832x1216"],
    ],
  );

  const crossRes = samplerPlan({
    lat: {
      class_type: "EmptyLatentImage",
      inputs: { width: 832, height: 1216 },
    },
    s1: {
      class_type: "KSampler",
      inputs: { latent_image: ["lat", 0], steps: 20 },
    },
    up: {
      class_type: "LatentUpscale",
      inputs: { samples: ["s1", 0], width: 1280, height: 1856 },
    },
    s2: {
      class_type: "KSampler",
      inputs: { latent_image: ["up", 0], steps: 10 },
    },
  });
  assert.equal(crossRes.sameResolution, false);
  assert.deepEqual(
    crossRes.samplers.map((s) => [s.id, s.latentSize]),
    [
      ["s1", "832x1216"],
      ["s2", null],
    ],
  );

  const dynamicSteps = samplerPlan({
    lat: {
      class_type: "EmptyLatentImage",
      inputs: { width: 512, height: 512 },
    },
    s1: {
      class_type: "KSampler",
      inputs: { latent_image: ["lat", 0], steps: ["dyn", 0] },
    },
  });
  assert.equal(dynamicSteps.sameResolution, false);
  assert.equal(dynamicSteps.samplers[0].steps, null);
});

test("Feed tracks execution_start callback, cached/executed samplers, and conservative multi-stage ETA", () => {
  const starts = [];
  const feed = new Feed();
  feed.promptId = "p1";
  feed.onStart = (ts) => starts.push(ts);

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

  feed.accept(
    JSON.stringify({
      type: "execution_start",
      data: { prompt_id: "p1", timestamp: 123456 },
    }),
    999999,
  );
  // Duplicate execution_start must not overwrite or re-fire callback.
  feed.accept(
    JSON.stringify({
      type: "execution_start",
      data: { prompt_id: "p1", timestamp: 777777 },
    }),
    999999,
  );
  assert.deepEqual(starts, [123456]);
  assert.equal(feed.snapshot(plan).startedAt, 123456);

  feed.accept(
    JSON.stringify({
      type: "executing",
      data: { prompt_id: "p1", node: "s1" },
    }),
    1000,
  );
  feed.accept(
    JSON.stringify({
      type: "progress",
      data: { prompt_id: "p1", node: "s1", value: 1, max: 10 },
    }),
    1500,
  );
  feed.accept(
    JSON.stringify({
      type: "progress",
      data: { prompt_id: "p1", node: "s1", value: 2, max: 10 },
    }),
    2000,
  );
  const snap1 = feed.snapshot(plan);
  assert.equal(snap1.samplerIndex, 1);
  assert.equal(snap1.samplerCount, 2);
  assert.equal(snap1.remainingSamplers, 1);
  assert.equal(snap1.nodeEta, 4000);
  assert.equal(snap1.workflowEta, 9000);
  assert.equal(snap1.workflowEtaKind, "samplers_only");

  // Cross-resolution plan falls back to node_only_multi_stage.
  const crossPlan = { ...plan, sameResolution: false };
  const snapCross = feed.snapshot(crossPlan);
  assert.equal(snapCross.nodeEta, 4000);
  assert.equal(snapCross.workflowEta, null);
  assert.equal(snapCross.workflowEtaKind, "node_only_multi_stage");

  // Caching s1 collapses active sampler count to 1.
  feed.accept(
    JSON.stringify({
      type: "execution_cached",
      data: { prompt_id: "p1", nodes: ["s1"] },
    }),
    2100,
  );
  feed.accept(
    JSON.stringify({
      type: "executing",
      data: { prompt_id: "p1", node: "s2" },
    }),
    2200,
  );
  const snapCached = feed.snapshot(plan);
  assert.equal(snapCached.samplerCount, 1);
  assert.equal(snapCached.samplerIndex, 1);
  assert.equal(snapCached.workflowEta, null);
  assert.equal(snapCached.workflowEtaKind, "single_node");
});

test("Feed parses ComfyUI progress_state events and replays buffered pre-bind events", () => {
  const starts = [];
  const feed = new Feed();
  feed.onStart = (ts) => starts.push(ts);

  const plan = samplerPlan({
    lat: {
      class_type: "EmptyLatentImage",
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

  // Simulate events arriving before bind("p-buf").
  feed.pendingEvents = [
    {
      data: JSON.stringify({
        type: "execution_start",
        data: { prompt_id: "p-buf", timestamp: 5000 },
      }),
      time: 5000,
    },
    {
      data: JSON.stringify({
        type: "progress_state",
        data: {
          prompt_id: "p-buf",
          nodes: {
            s1: { node_id: "s1", state: "running", value: 1, max: 10 },
          },
        },
      }),
      time: 5500,
    },
    {
      data: JSON.stringify({
        type: "progress_state",
        data: {
          prompt_id: "p-buf",
          nodes: {
            s1: { node_id: "s1", state: "running", value: 2, max: 10 },
          },
        },
      }),
      time: 6000,
    },
  ];
  feed.bind("p-buf");
  assert.deepEqual(starts, [5000]);
  const s1 = feed.snapshot(plan);
  assert.equal(s1.startedAt, 5000);
  assert.equal(s1.samplerIndex, 1);
  assert.equal(s1.samplerCount, 2);
  assert.equal(s1.value, 2);
  assert.equal(s1.nodeEta, 4000);
  assert.equal(s1.workflowEta, 9000);
  assert.equal(s1.workflowEtaKind, "samplers_only");

  // Transition via progress_state: s1 finished, s2 running.
  feed.accept(
    JSON.stringify({
      type: "progress_state",
      data: {
        prompt_id: "p-buf",
        nodes: {
          s1: { node_id: "s1", state: "finished", value: 10, max: 10 },
          s2: { node_id: "s2", state: "running", value: 1, max: 10 },
        },
      },
    }),
    6500,
  );
  const s2 = feed.snapshot(plan);
  assert.equal(s2.node, "s2");
  assert.equal(s2.samplerIndex, 2);
  assert.equal(s2.remainingSamplers, 0);
  assert.equal(s2.value, 1);
});
