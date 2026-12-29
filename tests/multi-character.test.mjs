import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  defaultSeed,
  matrix,
  resolveCell,
} from "../src/characters.mjs";
import { sampleSeed, sampleTemplate } from "./helpers/character-fixture.mjs";
import { runs } from "../src/runs.mjs";
import {
  genericTraits,
  identityTraitsFor,
  normalizeTraits,
} from "../dist/identity.mjs";
import {
  characterValidationSuite,
  defaultCharacterProbes,
} from "../dist/validation.mjs";

const png1x1 = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082",
  "hex",
);

function silverRangerProfile(extra = {}) {
  return {
    name: "Silver Ranger",
    identity: "Tall elf archer with silver hair, pointed ears, and {expression}.",
    style: "Crisp painterly illustration, natural lighting.",
    negative: "blurry, extra limbs",
    neutralPose: "Standing upright facing forward, arms at sides, empty hands.",
    fields: {
      EQUIPMENT: "Empty hands, no carried gear.",
      SETTING: "Sunlit pine valley.",
    },
    wardrobes: {
      W01: "Forest green cloak and leather armor.",
      W02: "Navy wool tunic and dark trousers.",
    },
    presets: {
      P01: {
        pose: "Standing upright, calm posture.",
        expression: "calm confident expression",
      },
    },
    seeds: [101, 102],
    ...extra,
  };
}

const template = sampleTemplate();

function makeHarness(t, seed = sampleSeed()) {
  const dir = mkdtempSync(join(tmpdir(), "station-mc-test-"));
  const output = join(dir, "output");
  const prevCwd = process.cwd();
  mkdirSync(join(dir, ".station", "renders"), { recursive: true });
  mkdirSync(output, { recursive: true });
  for (const name of ["src", "dist", "package.json"]) {
    symlinkSync(resolve(name), join(dir, name));
  }
  const dbPath = join(dir, ".station", "jobs.sqlite");
  let db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,snapshot TEXT,host TEXT,root TEXT,status TEXT,promptId TEXT,error TEXT,checkedAt TEXT);
    CREATE TABLE IF NOT EXISTS outputs(id TEXT PRIMARY KEY,job TEXT,node TEXT,filename TEXT,subfolder TEXT);
  `);
  process.chdir(dir);
  const makeManager = () =>
    runs({
      db,
      root: output,
      upstream: "http://127.0.0.1:8188",
      get: async () => ({}),
      api: async () => ({ ok: true }),
      catalog: { check: async () => ({ issues: [], versions: {}, hashes: {} }) },
      submit: async () => {},
      original: async () => ({ bytes: png1x1 }),
      inspect: async () => JSON.stringify({ width: 1, height: 1 }),
      seed,
    });
  let manager = makeManager();
  t.after(() => {
    process.chdir(prevCwd);
    try {
      db.close();
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    output,
    getDb: () => db,
    getManager: () => manager,
    restart: () => {
      db.close();
      db = new DatabaseSync(dbPath);
      manager = makeManager();
      return manager;
    },
  };
}

test("MC-1: idempotent character_defaults backfill, isolated per-character promotion, and restart persistence", async (t) => {
  const starter = defaultSeed("starter");
  assert.equal(starter.isLegacy, false);
  assert.equal(starter.profiles.length, 1);
  assert.equal(starter.profiles[0].name, "Sample Character");

  const h = makeHarness(t);
  const initial = h.getManager().list();
  assert.equal(initial.characters.length, 1);
  assert.equal(initial.characters[0].name, "Sample Hero");
  assert.equal(initial.characters[0].defaultRevision, initial.defaultProfile);
  assert.equal(
    initial.characterDefaults["sample hero"],
    initial.defaultProfile,
  );
  const heroDefault = initial.defaultProfile;

  // Create Character B ("Silver Ranger") — must initialize its own default without touching Sample Hero.
  const b1 = silverRangerProfile();
  await h.getManager().action({
    op: "save",
    id: randomUUID(),
    config: {
      profile: b1,
      template,
      axes: { preset: ["P01"], neutral: [true], wardrobe: ["W01"] },
      seeds: [101],
    },
  });
  let afterB1 = h.getManager().list();
  assert.equal(afterB1.defaultProfile, heroDefault);
  assert.equal(afterB1.characterDefaults["sample hero"], heroDefault);
  const b1RevId = afterB1.characterDefaults["silver ranger"];
  assert.ok(Number.isInteger(b1RevId));
  assert.notEqual(b1RevId, heroDefault);
  assert.equal(afterB1.characters.length, 2);

  // Saving a second revision for Character B must NOT silently promote it.
  const b2 = silverRangerProfile({
    style: "Soft watercolor illustration, overcast lighting.",
  });
  await h.getManager().action({
    op: "save",
    id: randomUUID(),
    config: {
      profile: b2,
      template,
      axes: { preset: ["P01"], neutral: [true], wardrobe: ["W01"] },
      seeds: [101],
    },
  });
  let afterB2 = h.getManager().list();
  const b2RevId = afterB2.revisions.find(
    (r) =>
      r.kind === "profile" &&
      r.value.name === "Silver Ranger" &&
      r.id !== b1RevId,
  ).id;
  assert.equal(afterB2.characterDefaults["silver ranger"], b1RevId);
  assert.equal(afterB2.characterDefaults["sample hero"], heroDefault);
  assert.equal(afterB2.defaultProfile, heroDefault);

  // Promoting Character B's revision 2 must update ONLY Silver Ranger's default.
  const promoted = await h
    .getManager()
    .action({ op: "promote", revision: b2RevId });
  assert.equal(promoted, b2RevId);
  const afterRestart = h.restart().list();
  assert.equal(afterRestart.characterDefaults["silver ranger"], b2RevId);
  assert.equal(afterRestart.characterDefaults["sample hero"], heroDefault);
  assert.equal(afterRestart.defaultProfile, heroDefault);

  // Start a Character B run and verify runs[].characterName and grouped runCount.
  const runId = randomUUID();
  await h.getManager().action({
    op: "start",
    id: runId,
    config: {
      profile: b2,
      template,
      axes: { preset: ["P01"], neutral: [true], wardrobe: ["W01"] },
      seeds: [101],
    },
  });
  const withRun = h.getManager().list();
  assert.equal(withRun.runs[0].characterName, "Silver Ranger");
  assert.equal(
    withRun.characters.find((c) => c.key === "silver ranger").runCount,
    1,
  );
  assert.equal(
    withRun.characters.find((c) => c.key === "sample hero").runCount,
    0,
  );

  // Verify node src/backup.ts captures character_defaults cleanly.
  execFileSync(process.execPath, ["src/backup.ts"], { cwd: h.dir });
  const backups = readdirSync(join(h.dir, ".station", "backups")).filter((f) =>
    f.endsWith(".sqlite"),
  );
  assert.ok(backups.length >= 1);
  const bdb = new DatabaseSync(
    join(h.dir, ".station", "backups", backups.at(-1)),
  );
  assert.equal(
    bdb.prepare("PRAGMA integrity_check").get().integrity_check,
    "ok",
  );
  assert.equal(
    bdb
      .prepare(
        "SELECT revision FROM character_defaults WHERE character_key='silver ranger'",
      )
      .get().revision,
    b2RevId,
  );
  bdb.close();
});

test("MC-2: generic and custom traits never alter prompts and are enforced by assess", async (t) => {
  const plain = silverRangerProfile();
  assert.deepEqual(identityTraitsFor(plain), genericTraits);

  const customTraits = ["Silver hair", "Pointed ears", "Blue cloak clasp"];
  const withTraits = silverRangerProfile({ traits: customTraits });
  assert.deepEqual(identityTraitsFor(withTraits), customTraits);

  // Prompt and graph output must be bit-for-bit identical with or without traits.
  const cellPlain = resolveCell(
    plain,
    template,
    { preset: "P01", neutral: true, wardrobe: "W01" },
    101,
    "prefix",
  );
  const cellTraits = resolveCell(
    withTraits,
    template,
    { preset: "P01", neutral: true, wardrobe: "W01" },
    101,
    "prefix",
  );
  assert.equal(cellTraits.positive, cellPlain.positive);
  assert.equal(cellTraits.negative, cellPlain.negative);
  assert.deepEqual(cellTraits.graph, cellPlain.graph);

  // Reject invalid traits
  assert.throws(() => normalizeTraits(["a".repeat(81)]), /80 characters/);
  assert.throws(
    () => normalizeTraits(Array.from({ length: 21 }, (_, i) => "t" + i)),
    /Maximum 20/,
  );

  // Server assess accepts complete custom trait maps and rejects incomplete/secret payloads.
  const h = makeHarness(t);
  const mgr = h.getManager();
  const runId = randomUUID();
  await mgr.action({
    op: "start",
    id: runId,
    config: {
      profile: withTraits,
      template,
      axes: { preset: ["P01"], neutral: [true], wardrobe: ["W01", "W02"] },
      seeds: [101],
    },
  });
  const db = h.getDb();
  const jobA = randomUUID();
  const jobB = randomUUID();
  for (const [n, job] of [
    [0, jobA],
    [1, jobB],
  ]) {
    db.prepare(
      "INSERT INTO jobs(id,snapshot,host,root,status) VALUES(?,?,?,?,'Completed')",
    ).run(job, JSON.stringify({ name: "j" + n }), "http://127.0.0.1:8188", h.output);
    db.prepare("INSERT INTO attempts(job,run,n,started) VALUES(?,?,?,?)").run(
      job,
      runId,
      n,
      Date.now(),
    );
    db.prepare("UPDATE cells SET verified=1 WHERE run=? AND n=?").run(runId, n);
  }
  await mgr.action({ op: "reference", id: runId, job: jobA });
  const customRatings = {
    "Silver hair": "Match",
    "Pointed ears": "Match",
    "Blue cloak clasp": "Unobservable",
  };
  const saved = await mgr.action({
    op: "assess",
    id: runId,
    job: jobB,
    reference: jobA,
    ratings: customRatings,
  });
  assert.deepEqual(saved, customRatings);

  await assert.rejects(
    mgr.action({
      op: "assess",
      id: runId,
      job: jobB,
      reference: jobA,
      ratings: { "Silver hair": "Match" },
    }),
    /Rate every trait/,
  );

  await assert.rejects(
    mgr.action({
      op: "save",
      id: randomUUID(),
      config: {
        profile: silverRangerProfile({ traits: ["Bearer secret.token"] }),
        template,
        axes: { preset: ["P01"], neutral: [true], wardrobe: ["W01"] },
        seeds: [101],
      },
    }),
    /credentials/,
  );
});

test("MC-3: character-identity-v1 isolates single axes across 1- and 2-wardrobe characters while preserving fox-identity-v1", () => {
  const seeds = [201, 202];
  const twoW = silverRangerProfile();
  const suite2 = characterValidationSuite(twoW, template, seeds, {
    poseText: "Standing on a stone balcony looking out over mountains.",
    expressionText: "quiet determined frown, brows slightly knitted",
    settingText: "Snowy citadel courtyard at dawn, stone banners fluttering.",
  });
  assert.equal(suite2.validation, "character-identity-v1");
  const plans2 = matrix(suite2, "char-val");
  assert.equal(plans2.length, 10); // 5 checks × 2 seeds
  for (let c = 1; c < suite2.validationSpec.checks.length; c++) {
    const chk = suite2.validationSpec.checks[c];
    for (let s = 0; s < seeds.length; s++) {
      const plan = plans2[c * seeds.length + s];
      const control = plans2[s];
      const diff = Object.keys(plan.values).filter(
        (k) => plan.values[k] !== control.values[k],
      );
      assert.deepEqual(diff, [chk.axis]);
    }
  }

  // Single-wardrobe character skips wardrobe check cleanly (4 checks × 2 seeds = 8).
  const oneW = silverRangerProfile({ wardrobes: { W01: "Only outfit." } });
  const suite1 = characterValidationSuite(oneW, template, seeds);
  assert.equal(suite1.validationSpec.altWardrobe, null);
  assert.equal(matrix(suite1, "char-val-1").length, 8);

  // Reject no-op probe text matching the control value.
  const noOp = characterValidationSuite(twoW, template, seeds, {
    settingText: twoW.fields.SETTING,
  });
  assert.throws(() => matrix(noOp, "noop"), /SETTING/);

  // Reject >96 jobs, duplicate seeds, and conflicting identityTrial.
  assert.throws(
    () =>
      matrix(
        characterValidationSuite(
          twoW,
          template,
          Array.from({ length: 20 }, (_, i) => i),
        ),
        "big",
      ),
    /Maximum 96/,
  );
  assert.throws(
    () =>
      matrix(characterValidationSuite(twoW, template, [5, 5]), "dup"),
    /distinct seeds/,
  );
  assert.throws(
    () => matrix({ ...suite2, identityTrial: { kind: "face" } }, "conflict"),
    /conflicting/,
  );
  assert.ok(defaultCharacterProbes.POSE.length > 0);
});
