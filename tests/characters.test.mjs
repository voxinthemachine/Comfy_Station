import { matchesSnapshot } from "../src/visual-reference.mjs";
import {
  adapter,
  checkAdapter,
  conditionedPlan,
  stageReference,
} from "../src/conditioning.mjs";
import { createHash } from "node:crypto";
import { PassThrough } from "node:stream";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  writeFileSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { makeTempDir } from "./helpers/station-fixture.mjs";
const cwd = process.cwd();
import {
  defaultSeed,
  starterProfile as profile,
  starterTemplate as template,
  resolveCell,
  matrix,
} from "../src/characters.mjs";
import { runs } from "../src/runs.mjs";
import { inspect } from "../src/gallery.ts";
import {
  genericTraits,
  summarize,
  faceTraits,
  bodyTraits,
} from "../dist/identity.mjs";

const config = {
  profile,
  template,
  axes: {
    preset: ["P01"],
    neutral: [true],
    wardrobe: Object.keys(profile.wardrobes),
  },
  seeds: profile.seeds,
};
for (const seed of profile.seeds)
  for (const preset of Object.keys(profile.presets)) {
    test("deterministic graph " + preset + " " + seed, () => {
      const prefix = "ComfyStation/Characters/test/" + preset + "-" + seed;
      const a = resolveCell(profile, template, { preset, wardrobe: "W00" }, seed, prefix);
      const b = resolveCell(profile, template, { preset, wardrobe: "W00" }, seed, prefix);
      assert.deepEqual(a.graph, b.graph);
      assert.equal(a.graph["7"].inputs.seed, seed);
      assert.equal(a.graph["9"].inputs.filename_prefix, prefix);
      assert.ok(a.graph["4"].inputs.text.includes(profile.presets[preset].expression));
      assert.equal(a.graph["5"].inputs.text, profile.negative);
    });
  }
test("defaultSeed always returns generic starter profile and template", () => {
  const autoSeed = defaultSeed("auto");
  const starterSeed = defaultSeed("starter");
  assert.equal(autoSeed.isLegacy, false);
  assert.equal(autoSeed.defaultIndex, 0);
  assert.equal(autoSeed.profiles.length, 1);
  assert.equal(autoSeed.profiles[0].name, "Sample Character");
  assert.deepEqual(autoSeed, starterSeed);
});
test("neutral wardrobe sweep and independently selected axes", () => {
  const cells = matrix(config, "test");
  assert.equal(cells.length, 9);
  for (const cell of cells) {
    const control = resolveCell(
      profile,
      template,
      { ...cell.choice, wardrobe: "W00" },
      cell.seed,
      cell.prefix,
    );
    assert.equal(cell.values.EQUIPMENT, "Empty hands, no carried gear.");
    cell.graph["4"].inputs.text = cell.positive.replace(
      profile.wardrobes[cell.choice.wardrobe],
      profile.wardrobes.W00,
    );
    assert.deepEqual(cell.graph, control.graph);
  }
  assert.equal(
    matrix(
      {
        ...config,
        axes: { ...config.axes, expression: ["a", "b"], LIGHTING: ["c", "d"] },
      },
      "test",
    ).length,
    36,
  );
  assert.throws(() => matrix({ ...config, seeds: [-1] }, "test"));
  const bad = structuredClone(config);
  bad.template.bindings.positive[1] = "Wrong";
  assert.throws(() => matrix(bad, "test"), /binding/);
});
function setup(t, overrides = {}) {
  const prevCwd = process.cwd(),
    dir = makeTempDir("station-run-");
  process.chdir(dir);
  let db = new DatabaseSync("test.sqlite");
  t.after(() => {
    db.close();
    process.chdir(prevCwd);
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec(
    "CREATE TABLE jobs(id TEXT PRIMARY KEY,snapshot TEXT,host TEXT,root TEXT,status TEXT,promptId TEXT,error TEXT); CREATE TABLE outputs(id TEXT,job TEXT,node TEXT,filename TEXT,subfolder TEXT)",
  );
  const info = {
    CLIPTextEncode: { input: { required: { text: ["STRING"] } } },
    KSampler: { input: { required: { seed: ["INT"] } } },
    SaveImage: { input: { required: { filename_prefix: ["STRING"] } } },
  };
  const posted = [],
    queue = { queue_pending: [], queue_running: [] };
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  let available = true;
  const open = () =>
    runs({
      db,
      root: dir,
      upstream: "mock",
      inspect,
      get: async (path) =>
        path === "/object_info" ? info : path === "/queue" ? queue : {},
      api: async () =>
        new Response(available ? png : null, { status: available ? 200 : 404 }),
      original: async () => null,
      catalog: {
        check: async () => ({ issues: [], versions: {}, hashes: {} }),
      },
      ...overrides,
      submit: async (job, graph) => {
        posted.push(job);
        db.prepare(
          "UPDATE jobs SET status='Completed',promptId=? WHERE id=?",
        ).run(job, job);
        const prefix = graph["9"].inputs.filename_prefix,
          cut = prefix.lastIndexOf("/");
        db.prepare("INSERT INTO outputs VALUES(?,?,?,?,?)").run(
          job,
          job,
          "9",
          prefix.slice(cut + 1) + "_00001_.png",
          prefix.slice(0, cut),
        );
      },
    });
  return {
    open,
    posted,
    queue,
    get db() {
      return db;
    },
    offline() {
      available = false;
    },
    restart() {
      db.close();
      db = new DatabaseSync("test.sqlite");
      return open();
    },
  };
}
const single = {
  ...config,
  axes: { ...config.axes, wardrobe: ["W00"] },
  seeds: [12],
};
test("restart, cached PNG recovery, frozen edits, bounded missing-output retries and fresh run", async (t) => {
  const mock = setup(t);
  let manager = mock.open();
  const start = { op: "start", id: crypto.randomUUID(), config: single };
  const id = await manager.action(start);
  await manager.action(start);
  assert.equal(
    (await manager.action({ ...start, op: "preview", id: crypto.randomUUID() }))
      .resume,
    id,
  );
  await manager.tick();
  manager = mock.restart();
  await manager.tick();
  assert.equal(manager.detail(id).cells[0].verified, 1);
  await manager.action({
    op: "save",
    id: crypto.randomUUID(),
    config: { ...single, profile: { ...profile, identity: "revised" } },
  });
  assert.equal(manager.detail(id).config.profile.identity, profile.identity);
  const archive = new PassThrough();
  archive.writeHead = () => {};
  manager.archive(id, archive);
  const parts = [];
  for await (const chunk of archive) parts.push(chunk);
  writeFileSync("run.zip", Buffer.concat(parts));
  await promisify(execFile)(
    "/usr/bin/python3",
    [
      "-I",
      "-c",
      `import sys,io,zipfile,json
z=zipfile.ZipFile('run.zip')
assert z.testzip() is None
a=json.loads(z.read('run.json'))['cells'][0]['attempts'][0]
assert json.loads(z.read(a['job']+'.json'))==a['snapshot']['graph']
assert z.read(a['job']+'.png').startswith(b'\\x89PNG')`,
    ],
    { timeout: 5000 },
  );
  const file = ".station/renders/" + mock.posted[0] + ".png";
  unlinkSync(file);
  await manager.action({ op: "resume", id });
  await manager.tick();
  assert.equal(manager.detail(id).cells[0].verified, 1);
  assert.equal(mock.posted.length, 1);
  await manager.tick();
  const fresh = await manager.action({ op: "fresh", id });
  await manager.tick();
  assert.notEqual(
    manager.detail(id).cells[0].plan.prefix,
    manager.detail(fresh).cells[0].plan.prefix,
  );
  assert.equal(mock.posted.length, 2);
  mock.offline();
  for (let i = 0; i < 7; i++) {
    await manager.tick();
    mock.db.exec("UPDATE attempts SET finished=0");
  }
  assert.equal(mock.posted.length, 4);
  assert.match(manager.detail(fresh).error, /Missing/);
  assert.equal(manager.detail(id).cells[0].verified, 1);
});
test("ambiguous receipt reconciles by client ID without another POST", async (t) => {
  const mock = setup(t),
    manager = mock.open();
  await manager.action({
    op: "start",
    id: crypto.randomUUID(),
    config: single,
  });
  await manager.tick();
  mock.db.exec("UPDATE jobs SET status='Submission unknown',promptId=NULL");
  await manager.tick();
  await manager.action({ op: "resume", id: manager.list().runs[0].id });
  mock.queue.queue_pending.push([
    0,
    "found",
    {},
    { client_id: mock.posted[0] },
  ]);
  await manager.tick();
  assert.equal(
    mock.db.prepare("SELECT promptId FROM jobs").get().promptId,
    "found",
  );
  assert.equal(mock.posted.length, 1);
});

test("confirmed transient errors back off, validation errors stop", async (t) => {
  const mock = setup(t),
    manager = mock.open();
  const id = await manager.action({
    op: "start",
    id: crypto.randomUUID(),
    config: single,
  });
  await manager.tick();
  const fail = (exception_type) => {
    const job = mock.posted.at(-1);
    mock.db.prepare("UPDATE jobs SET status='Failed' WHERE id=?").run(job);
    manager.finish(job, {
      status: { messages: [["execution_error", { exception_type }]] },
    });
  };
  fail("TimeoutError");
  await manager.tick();
  await manager.tick();
  assert.equal(mock.posted.length, 1);
  mock.db.exec("UPDATE attempts SET finished=0");
  await manager.tick();
  assert.equal(mock.posted.length, 2);
  fail("ValueError");
  await manager.tick();
  assert.equal(manager.detail(id).active, 0);
  await manager.action({ op: "retry", id });
  await manager.tick();
  assert.equal(mock.posted.length, 3);
});

test("identity reviews survive restart, isolate references and preserve existing reviews", async (t) => {
  const mock = setup(t);
  let manager = mock.open();
  const id = await manager.action({
    op: "start",
    id: crypto.randomUUID(),
    config: { ...single, seeds: [12, 13, 14] },
  });
  for (let i = 0; i < 7; i++) await manager.tick();
  const [reference, job, other] = mock.posted;
  assert.equal(manager.references().length, 3);
  const review = { "Facial resemblance": "4" };
  await manager.action({ op: "review", id, n: 1, review });
  await manager.action({ op: "reference", id, job: reference });
  const ratings = Object.fromEntries(genericTraits.map((k) => [k, "Match"]));
  const score = { op: "assess", id, reference, job, ratings };
  await assert.rejects(manager.action({ ...score, job: reference }), /changed/);
  await assert.rejects(manager.action({ ...score, ratings: {} }), /Rate/);
  await assert.rejects(
    manager.action({ op: "reference", id, job: "unknown" }),
    /verified/,
  );
  await manager.action(score);
  manager = mock.restart();
  const run = manager.detail(id);
  assert.equal(run.reference, reference);
  assert.deepEqual(run.assessments, [{ job, reference, ratings }]);
  assert.deepEqual(run.cells[1].review, review);
  const bodyInitial = Object.fromEntries(bodyTraits.map((k) => [k, "Unobservable"]));
  bodyInitial[bodyTraits[0]] = "Different";
  await manager.action({ ...score, ratings: bodyInitial });
  await manager.action(score);
  manager = mock.restart();
  assert.deepEqual(manager.detail(id).assessments[0].ratings, {
    ...ratings,
    ...bodyInitial,
  });
  assert.equal(summarize([bodyInitial], bodyTraits)[0].observed, 1);
  assert.equal(summarize([bodyInitial], bodyTraits)[1].observed, 0);
  await assert.rejects(
    manager.action({ ...score, ratings: { ...bodyInitial, Other: "Match" } }),
    /Rate/,
  );
  await manager.action({ op: "reference", id, job: other });
  await assert.rejects(manager.action(score), /changed/);
  await manager.action({ ...score, reference: other });
  assert.equal(manager.detail(id).assessments.length, 2);
  const facial = Object.fromEntries(faceTraits.map((k) => [k, "Different"]));
  const merged = await manager.action({
    ...score,
    reference: other,
    ratings: facial,
  });
  assert.deepEqual(merged, { ...ratings, ...facial });
  const body = Object.fromEntries(bodyTraits.map((k) => [k, "Unobservable"]));
  await manager.action({ ...score, reference: other, ratings: body });
  const restored = mock
    .restart()
    .detail(id)
    .assessments.find((a) => a.reference === other);
  assert.deepEqual(restored.ratings, { ...ratings, ...facial, ...body });
  assert.equal(mock.posted.length, 3);
});

test("unobservable traits and missing reviews are not mismatches", () => {
  const key = genericTraits[0];
  const [first, second] = summarize(
    ["Match", "Different", "Unobservable", undefined].map((value) => ({
      [key]: value,
    })),
  );
  assert.deepEqual(first, { trait: key, matched: 1, observed: 2, hidden: 1 });
  assert.equal(second.observed, 0);
});

test("saving and running experiments cannot silently promote default revision", async (t) => {
  const mock = setup(t);
  let manager = mock.open();
  const { defaultProfile, revisions } = manager.list();
  const initial = revisions.find((r) => r.id === defaultProfile);
  assert.deepEqual(initial.value, profile);
  const run = await manager.action({
    op: "start",
    id: crypto.randomUUID(),
    config: single,
  });
  await manager.action({
    op: "save",
    id: crypto.randomUUID(),
    config: { ...single, profile: { ...profile, identity: "draft {expression}" } },
  });
  assert.equal(manager.list().defaultProfile, defaultProfile);
  const draftRev = manager
    .list()
    .revisions.find((r) => r.kind === "profile" && r.value.identity === "draft {expression}");
  await assert.rejects(
    manager.action({
      op: "promote",
      revision: revisions.find((r) => r.kind === "template").id,
    }),
    /saved profile/,
  );
  await manager.action({ op: "promote", revision: draftRev.id });
  manager = mock.restart();
  assert.equal(manager.list().defaultProfile, draftRev.id);
  await manager.action({ op: "promote", revision: initial.id });
  assert.equal(manager.detail(run).config.profileId, initial.id);
  assert.deepEqual(manager.detail(run).config.profile, profile);
  assert.equal(mock.posted.length, 0);
});

test("visual approval checks PNG and graph, scopes by revision and freezes new runs only", async (t) => {
  const bytes = Buffer.from("89504e470d0a1a0a", "hex");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const graph = matrix(single, "test")[0].graph;
  let prompt = "{}";
  const mock = setup(t, {
    original: async () => ({ bytes }),
    inspect: async () => JSON.stringify({ prompt, width: 832, height: 1216 }),
  });
  let manager = mock.open();
  const revision = manager
    .list()
    .revisions.find(
      (r) => r.kind === "profile" && r.value.identity === profile.identity,
    ).id;
  const create = (seeds) =>
    manager.action({
      op: "start",
      id: crypto.randomUUID(),
      config: { ...single, seeds },
    });
  const prior = await create([1]);
  const job = crypto.randomUUID();
  mock.db
    .prepare("INSERT INTO jobs VALUES(?,?,?,?,?,?,?)")
    .run(
      job,
      JSON.stringify({ graph, name: "standalone" }),
      "mock",
      process.cwd(),
      "Completed",
      "receipt",
      null,
    );
  mock.db
    .prepare("INSERT INTO outputs VALUES(?,?,?,?,?)")
    .run(crypto.randomUUID(), job, "9", "render.png", "");
  const input = { op: "approveVisual", revision, job, sha256, previous: null };
  assert.equal(
    (await manager.action({ op: "visualCandidates", revision }))[0].job,
    job,
  );
  const otherRevId = manager
    .list()
    .revisions.find((r) => r.kind === "profile" && r.id === revision).id;
  await manager.action({
    op: "save",
    id: crypto.randomUUID(),
    config: { ...single, profile: { ...profile, identity: "different character {expression}" } },
  });
  const differentRevision = manager
    .list()
    .revisions.find((r) => r.kind === "profile" && r.id !== otherRevId).id;
  await assert.rejects(
    manager.action({ ...input, revision: differentRevision }),
    /completed image/,
  );
  await assert.rejects(
    manager.action({ ...input, sha256: "wrong" }),
    /Image changed/,
  );
  await assert.rejects(manager.action(input), /workflow/);
  prompt = JSON.stringify(graph);
  const approved = await manager.action(input);
  assert.equal(approved.sha256, sha256);
  assert.equal((await manager.action(input)).id, approved.id);
  const next = await create([2]);
  manager = mock.restart();
  assert.equal(manager.detail(prior).reference, null);
  assert.equal(manager.detail(next).reference, job);
  assert.equal(manager.detail(next).approval.sha256, sha256);
  assert.deepEqual(manager.detail(next).config.profile, profile);
  assert.deepEqual(await manager.image(job), bytes);
  assert.equal(
    manager.references().find((r) => r.job === job).profileId,
    revision,
  );
  writeFileSync(".station/renders/" + job + ".png", "changed");
  await assert.rejects(manager.image(job), /changed/);
  assert.equal(mock.posted.length, 0);
});

test("unsupported legacy identityTrial kinds fail explicitly instead of running unconditioned matrix", async (t) => {
  const mock = setup(t);
  const manager = mock.open();
  const controlRun = await manager.action({
    op: "start",
    id: crypto.randomUUID(),
    config: single,
  });
  for (let i = 0; i < 3; i++) await manager.tick();
  for (const kind of ["face", "markings"]) {
    await assert.rejects(
      manager.action({
        op: "preview",
        id: crypto.randomUUID(),
        config: { ...single, identityTrial: { kind, controlRun, variant: "F" } },
      }),
      /Unsupported trial kind/,
    );
  }
});

function adapterFixture() {
  const info = {
    LoadImage: { input: { required: { image: [[]] } } },
    CLIPTextEncode: { input: { required: { text: ["STRING"] } } },
    KSampler: { input: { required: { seed: ["INT"] } } },
    SaveImage: { input: { required: { filename_prefix: ["STRING"] } } },
    AnimaRefAdapter: {
      output: ["MODEL"],
      input: {
        required: {
          model: ["MODEL"],
          vae: ["VAE"],
          image: ["IMAGE"],
          lora_name: [[adapter.filename]],
          ref_guidance: ["FLOAT"],
          correction: [["apg"]],
        },
        optional: {
          strength: ["FLOAT"],
          ref_end: ["FLOAT"],
          ref_megapixels: ["FLOAT"],
        },
      },
    },
  };
  const weights = {
    id: "verified-version",
    category: "loras",
    location: "local",
    available: true,
    name: adapter.filename,
  };
  const catalog = {
    inventory: async () => ({ models: [weights] }),
    hash: async () => adapter.sha256,
    check: async () => ({ versions: {}, hashes: {}, issues: [] }),
  };
  return { info, weights, catalog };
}
test("reference conditioning patches only the model path, keeping the control immutable", () => {
  const control = matrix(single, "control")[0],
    approval = { id: 1, sha256: "a".repeat(64) };
  const trial = { approvalId: 1, guidance: 2.5 };
  const p = conditionedPlan(control, template, approval, trial);
  assert.deepEqual(
    p.graph.station_adapter.inputs.model,
    control.graph["7"].inputs.model,
  );
  assert.deepEqual(
    p.graph.station_adapter.inputs.vae,
    control.graph["8"].inputs.vae,
  );
  assert.deepEqual(p.graph["7"].inputs.model, ["station_adapter", 0]);
  assert.equal(p.graph.station_adapter.inputs.ref_guidance, 2.5);
  assert.deepEqual(p.graph.station_adapter.inputs.image, [
    "station_reference",
    0,
  ]);
  assert.equal(p.graph.station_reference.inputs.image, p.conditioning.filename);
  const restored = structuredClone(p.graph);
  restored["7"].inputs.model = restored.station_adapter.inputs.model;
  delete restored.station_adapter;
  delete restored.station_reference;
  assert.deepEqual(restored, control.graph);
  assert.deepEqual(control, matrix(single, "control")[0]);
  assert.throws(
    () => conditionedPlan(control, template, null, trial),
    /Approved/,
  );
  assert.throws(
    () =>
      conditionedPlan(control, template, approval, { ...trial, guidance: -1 }),
    /guidance/,
  );
  assert.throws(
    () =>
      conditionedPlan(
        control,
        {
          ...template,
          graph: {
            ...template.graph,
            extra: { class_type: "CheckpointLoaderSimple", inputs: {} },
          },
        },
        approval,
        trial,
      ),
    /separate-loader/,
  );
});
test("reference preflight rejects advertised-only weights and wrong hashes", async () => {
  const { info, catalog, weights } = adapterFixture();
  await assert.rejects(checkAdapter({}, catalog), /not installed/);
  await assert.rejects(
    checkAdapter(info, { ...catalog, hash: async () => "different" }),
    /mismatch/,
  );
  weights.available = false;
  await assert.rejects(checkAdapter(info, catalog), /Install/);
  weights.available = true;
  info.AnimaRefAdapter.input.optional.strength = ["STRING"];
  await assert.rejects(checkAdapter(info, catalog), /schema/);
});
test("input staging is content-addressed, no overwrite and no duplicate upload", async () => {
  const bytes = Buffer.from("test input");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const c = { filename: "station-" + sha256 + ".png", reference: { sha256 } };
  let input,
    uploads = 0;
  const api = async (path, form) => {
    if (!form)
      return input ? new Response(input) : new Response(null, { status: 404 });
    assert.equal(path, "/upload/image");
    assert.equal(form.has("overwrite"), false);
    const file = form.get("image");
    input = Buffer.from(await file.arrayBuffer());
    uploads++;
    return Response.json({ name: file.name, type: "input", subfolder: "" });
  };
  await stageReference(c, bytes, api);
  await stageReference(c, bytes, api);
  input = Buffer.from("modified");
  await assert.rejects(stageReference(c, bytes, api), /does not match/);
  await assert.rejects(stageReference(c, input, api), /checksum/);
  assert.equal(uploads, 1);
});
test("approved-reference trial requires local weights and rechecks PNG before submission", async (t) => {
  const { info, catalog, weights } = adapterFixture();
  const mock = setup(t, {
    evaluationConditioning: true,
    catalog,
    get: async (path) => (path === "/object_info" ? info : {}),
  });
  const manager = mock.open();
  const start = (config) =>
    manager.action({ op: "start", id: crypto.randomUUID(), config });
  const controlRun = await start(single);
  for (let i = 0; i < 3; i++) await manager.tick();
  const source = mock.posted[0],
    bytes = readFileSync(".station/renders/" + source + ".png");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const profileId = manager.detail(controlRun).config.profileId;
  mock.db
    .prepare("INSERT INTO visual_approvals VALUES(1,?,?,?,?,?,?,?)")
    .run("mock", process.cwd(), profileId, source, hash, "date", "{}");
  const config = {
    ...single,
    identityTrial: {
      kind: "reference",
      variant: "Anima v2",
      controlRun,
      approvalId: 1,
      guidance: 1,
    },
  };
  const preview = await manager.action({
    op: "preview",
    id: crypto.randomUUID(),
    config,
  });
  assert.equal(preview.plans[0].controlJob, source);
  assert.equal(mock.posted.length, 1);
  weights.available = false;
  await assert.rejects(start(config), /Install/);
  assert.equal(manager.list().runs.length, 1);
  weights.available = true;
  const id = await start(config);
  writeFileSync(".station/renders/" + source + ".png", "wrong");
  await manager.tick();
  assert.match(manager.detail(id).error, /PNG/);
  assert.equal(mock.posted.length, 1);
  writeFileSync(".station/renders/" + source + ".png", bytes);
  await manager.action({ op: "resume", id });
  await manager.tick();
  const attempt = manager.detail(id).cells[0].attempts[0];
  assert.equal(attempt.snapshot.conditioning.reference.sha256, hash);
  assert.equal(
    attempt.snapshot.modelHashes["loras/" + adapter.filename],
    adapter.sha256,
  );
  assert.equal(mock.posted.length, 2);
});

test("head framing preserves the source and validates only the known LoadImage digest annotation", () => {
  const control = matrix(single, "framing")[0];
  const approval = { id: 3, width: 832, height: 1216, sha256: "a".repeat(64) };
  const opts = { approvalId: 3, framing: "head", guidance: 2.5 };
  const trial = conditionedPlan(control, template, approval, opts);
  assert.deepEqual(trial.conditioning.crop, {
    x: 208,
    y: 0,
    width: 416,
    height: 364,
  });
  assert.deepEqual(trial.graph.station_crop.inputs.image, [
    "station_reference",
    0,
  ]);
  assert.deepEqual(trial.graph.station_adapter.inputs.image, [
    "station_crop",
    0,
  ]);
  assert.match(trial.conditioning.adapter.weightsLicense, /Non-Commercial/);
  assert.equal(trial.positive, control.positive);
  assert.throws(
    () => conditionedPlan(control, template, { ...approval, width: 0 }, opts),
    /dimensions/,
  );
  const embedded = structuredClone(trial.graph);
  embedded.station_reference.is_changed = [approval.sha256];
  assert(matchesSnapshot(embedded, trial));
  assert(!matchesSnapshot(embedded, { graph: trial.graph }));
  embedded.station_reference.is_changed = ["b".repeat(64)];
  assert(!matchesSnapshot(embedded, trial));
  embedded.station_reference.is_changed = [approval.sha256];
  embedded.station_crop.inputs.y = 1;
  assert(!matchesSnapshot(embedded, trial));
});

test("builder modes keep prompts and source stable and hybrid handles the second cell, resume and fresh runs", async (t) => {
  const { info, catalog } = adapterFixture();
  const staged = new Map();
  const png = Buffer.from("89504e470d0a1a0a0000000049454e44ae426082", "hex");
  const mock = setup(t, {
    evaluationConditioning: true,
    catalog,
    inspect: async () => JSON.stringify({ width: 832, height: 1216 }),
    get: async (path) => (path === "/object_info" ? info : {}),
    api: async (path, form) => {
      if (form) {
        const f = form.get("image");
        staged.set(f.name, Buffer.from(await f.arrayBuffer()));
        return Response.json({ type: "input", name: f.name });
      }
      if (path.includes("type=input")) {
        const file = new URL(path, "http://localhost").searchParams.get(
          "filename",
        );
        return staged.has(file)
          ? new Response(staged.get(file))
          : new Response(null, { status: 404 });
      }
      return new Response(png);
    },
  });
  let manager = mock.open();
  const src = await manager.addSource(png, "standing.png");
  assert.equal((await manager.addSource(png, "duplicate.png")).id, src.id);
  assert.equal(manager.list().approvals.length, 0);
  await assert.rejects(manager.addSource(Buffer.from("bad"), "bad.png"), /PNG/);
  const settings = { ...single, seeds: [10, 20] };
  const request = (op, conditioning) =>
    manager.action({
      op,
      id: crypto.randomUUID(),
      config: { ...settings, conditioning },
    });
  const textOnly = await request("preview", undefined);
  const options = { approvalId: src.id, guidance: 2.5 };
  for (const [mode, framing] of [
    ["head", "head"],
    ["head", "tight"],
    ["upper", "upper"],
    ["full", "full"],
  ]) {
    const { plans } = await request("preview", { ...options, mode, framing });
    assert.equal(plans[0].conditioning.mode, mode);
    assert.equal(plans[0].conditioning.reference.sha256, src.sha256);
    assert.equal(plans[0].positive, textOnly.plans[0].positive);
    assert.equal(plans[0].negative, textOnly.plans[0].negative);
  }
  assert.equal(staged.size, 0);
  await assert.rejects(
    request("preview", { ...options, mode: "upper", framing: "head" }),
    /Invalid conditioning/,
  );
  const hybrid = {
    ...options,
    mode: "hybrid",
    framing: "head",
    pose: "walking",
  };
  info.ImageCrop = { output: ["IMAGE"] };
  await assert.rejects(request("start", hybrid), /Hybrid needs/);
  assert.equal(mock.posted.length, 0);
  const { posePatch } = await import("../src/framing.mjs");
  info.ModelPatchLoader = { input: { required: { name: [[posePatch.name]] } } };
  info.AnimaLLLiteApply = { output: ["MODEL"] };
  info.KSamplerAdvanced = { output: ["LATENT"] };
  catalog.verifyPatch = async (name, hash) => {
    assert.equal(name, posePatch.name);
    assert.equal(hash, posePatch.sha256);
    return "pose-v1";
  };
  const id = await request("start", hybrid);
  for (let i = 0; i < 5; i++) await manager.tick();
  assert.equal(mock.posted.length, 2);
  assert.equal(staged.size, 2);
  manager = mock.restart();
  const run = manager.detail(id);
  assert.equal(run.approval, null);
  assert.equal(run.cells[1].verified, 1);
  const plan = run.cells[1].plan;
  assert.equal(plan.graph.pose_stage.inputs.noise_seed, 20);
  assert.equal(plan.graph["7"].inputs.noise_seed, 20);
  assert.equal(plan.conditioning.pose.key, "walking");
  assert.equal(
    run.cells[1].attempts[0].snapshot.modelHashes[
      "model_patches/" + posePatch.name
    ],
    posePatch.sha256,
  );
  assert.equal((await request("preview", hybrid)).resume, id);
  assert.equal(
    (await request("preview", { ...hybrid, pose: "action" })).resume,
    undefined,
  );
  await manager.action({ op: "resume", id });
  for (let i = 0; i < 3; i++) await manager.tick();
  assert.equal(mock.posted.length, 2);
  const fresh = await manager.action({ op: "fresh", id });
  assert.deepEqual(
    manager.detail(fresh).cells[1].plan.conditioning,
    plan.conditioning,
  );
  assert.notEqual(manager.detail(fresh).cells[1].plan.prefix, plan.prefix);
});
