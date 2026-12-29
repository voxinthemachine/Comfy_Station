import {
  adapter,
  conditionedPlan,
  checkAdapter,
  checkPose,
  checkSingleStage,
  checkTransition,
  stageReference,
} from "./conditioning.mjs";
import {
  normalizeTransition,
  poseGuide,
  posePatch,
  poseTemplateVersion,
  targetFrameNode,
  validateWeightManifest,
} from "./framing.mjs";
import {
  checkCharacterLora,
  loraPlan,
  loraSweepPlans,
  normalizeLoraSpec,
  validateLoraManifest,
} from "./lora.mjs";
import {
  checkInpaint,
  inpaintPlan,
  inpaintSweepPlans,
  normalizeInpaintSpec,
  stageInpaintInputs,
} from "./inpaint.mjs";
import {
  checkUpscale,
  normalizeUpscaleSpec,
  stageUpscaleSource,
  upscalePlan,
  upscaleSweepPlans,
  validateUpscalerManifest,
} from "./upscale.mjs";
import { isDeepStrictEqual } from "node:util";
import { visualReferences } from "./visual-reference.mjs";
import { analyzeCharacterCraft } from "../dist/character-craft.mjs";
import {
  genericTraits,
  faceTraits,
  bodyTraits,
  identityTraitsFor,
  normalizeTraits,
  marks,
} from "../dist/identity.mjs";
import {
  defaultSeed,
  matrix,
  resolveCell,
} from "./characters.mjs";
import { checkPortable } from "../dist/core.mjs";
import { mkdirSync } from "node:fs";
import { readFile, writeFile, rename, unlink } from "node:fs/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const json = JSON.stringify;
const cache = (id) => ".station/renders/" + id + ".png";
const characterKey = (name) => String(name ?? "").trim().toLowerCase();
export function runs({
  db,
  root,
  upstream,
  get,
  api,
  catalog,
  submit,
  original,
  inspect,
  evaluationConditioning = false,
  seed,
  retryDelayMs = 5000,
}) {
  function requireEvaluation() {
    if (!evaluationConditioning)
      throw Error(
        "Experimental conditioning is disabled on this Station instance. Set STATION_EVAL_CONDITIONING=1 for local evaluation.",
      );
  }
  mkdirSync(".station/renders", { recursive: true });
  db.exec(`CREATE TABLE IF NOT EXISTS revisions(kind TEXT,id INTEGER PRIMARY KEY,value TEXT);
 CREATE TABLE IF NOT EXISTS profile_default(slot INTEGER PRIMARY KEY CHECK(slot=1),revision INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS character_defaults(character_key TEXT PRIMARY KEY,name TEXT NOT NULL,revision INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,host TEXT,root TEXT,config TEXT,created TEXT,active INTEGER,error TEXT);
 CREATE TABLE IF NOT EXISTS cells(run TEXT,n INTEGER,plan TEXT,verified INTEGER DEFAULT 0,review TEXT,retryBase INTEGER DEFAULT 0,PRIMARY KEY(run,n));
 CREATE TABLE IF NOT EXISTS run_approval(run TEXT PRIMARY KEY,approval TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS conditioning_sources(host TEXT,root TEXT,job TEXT PRIMARY KEY,sha256 TEXT,name TEXT,width INTEGER,height INTEGER,UNIQUE(host,root,sha256));
 CREATE TABLE IF NOT EXISTS identity_refs(run TEXT PRIMARY KEY,job TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS identity_scores(run TEXT,job TEXT,reference TEXT,ratings TEXT NOT NULL,PRIMARY KEY(run,job,reference));
 CREATE TABLE IF NOT EXISTS attempts(job TEXT PRIMARY KEY,run TEXT,n INTEGER,started INTEGER,finished INTEGER,events TEXT,problem TEXT);`);
  db.exec("CREATE INDEX IF NOT EXISTS attempts_cell ON attempts(run,n)");
  const sql = (s) => db.prepare(s);
  function revision(kind, value) {
    const raw = json(value);
    const old = sql("SELECT id FROM revisions WHERE kind=? AND value=?").get(
      kind,
      raw,
    );
    return (
      old?.id ??
      sql("INSERT INTO revisions(kind,value) VALUES(?,?)").run(kind, raw)
        .lastInsertRowid
    );
  }
  const activeSeed = seed ?? defaultSeed();
  const seedProfiles = Array.isArray(activeSeed.profiles)
    ? activeSeed.profiles
    : activeSeed.profile
      ? [activeSeed.profile]
      : [];
  if (!seedProfiles.length || !activeSeed.template)
    throw Error("Character seed requires at least one profile and a template");
  const initialProfile = seedProfiles[0];
  for (const [kind, value] of Object.entries({
    profile: initialProfile,
    template: activeSeed.template,
  }))
    if (!sql("SELECT id FROM revisions WHERE kind=?").get(kind))
      revision(kind, value);
  // Initialize once. A profile edited or selected on another installation wins.
  const defaultId = () =>
    sql("SELECT revision FROM profile_default WHERE slot=1").get()?.revision;
  if (defaultId() === undefined) {
    const latest = sql(
      "SELECT id,value FROM revisions WHERE kind='profile' ORDER BY id DESC LIMIT 1",
    ).get();
    let selected = latest.id;
    if (seedProfiles.length > 1 && latest.value === json(initialProfile)) {
      const ids = [latest.id];
      for (const extra of seedProfiles.slice(1)) {
        ids.push(revision("profile", extra));
      }
      const idx =
        typeof activeSeed.defaultIndex === "number" &&
        activeSeed.defaultIndex >= 0 &&
        activeSeed.defaultIndex < ids.length
          ? activeSeed.defaultIndex
          : ids.length - 1;
      selected = ids[idx];
    }
    sql("INSERT INTO profile_default VALUES(1,?)").run(selected);
  }
  // Idempotently backfill per-character defaults without altering existing rows or profile_default.
  {
    const globalDef = defaultId();
    const byChar = new Map();
    for (const row of sql(
      "SELECT id,value FROM revisions WHERE kind='profile' ORDER BY id DESC",
    ).all()) {
      const parsed = JSON.parse(row.value);
      const name = String(parsed?.name ?? "").trim();
      const key = characterKey(name);
      if (!key) continue;
      if (!byChar.has(key)) byChar.set(key, { name, latestId: row.id });
      if (row.id === globalDef) byChar.get(key).defaultId = row.id;
    }
    const seedDefault = sql(
      "INSERT OR IGNORE INTO character_defaults(character_key,name,revision) VALUES(?,?,?)",
    );
    for (const [key, entry] of byChar.entries()) {
      seedDefault.run(key, entry.name, entry.defaultId ?? entry.latestId);
    }
  }
  const visuals = visualReferences({
    db,
    upstream,
    root,
    original,
    inspect,
    cache,
  });
  // Input-only sources do not approve or replace a character's visual benchmark.
  function sources() {
    return sql(
      "SELECT job,job AS id,sha256,name,width,height,'upload' AS kind FROM conditioning_sources WHERE host=? AND root=? ORDER BY rowid DESC",
    ).all(upstream, root);
  }
  async function storePngSource(bytes, name) {
    if (
      bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
      bytes.toString("hex", bytes.length - 8) !== "49454e44ae426082"
    )
      throw Error("Select a complete PNG");
    const { width, height } = JSON.parse(await inspect(bytes));
    if (
      ![width, height].every(
        (v) => Number.isSafeInteger(v) && v >= 32 && v <= 16384,
      )
    )
      throw Error("Invalid PNG dimensions");
    const sha256 = visuals.digest(bytes);
    const existing = sources().find((s) => s.sha256 === sha256);
    if (existing) return existing;
    const job = crypto.randomUUID();
    await writeFile(cache(job), bytes, { flag: "wx", mode: 0o600 });
    sql("INSERT OR IGNORE INTO conditioning_sources VALUES(?,?,?,?,?,?,?)").run(
      upstream,
      root,
      job,
      sha256,
      name,
      width,
      height,
    );
    return sources().find((s) => s.sha256 === sha256);
  }
  async function addSource(bytes, name) {
    requireEvaluation();
    return storePngSource(bytes, name);
  }
  async function addInpaintAsset(bytes, name) {
    return storePngSource(bytes, name);
  }
  async function addUpscaleAsset(bytes, name) {
    return storePngSource(bytes, name);
  }
  function sourceFor(options, profileId) {
    if (typeof options.approvalId === "string") {
      const src = sources().find((s) => s.id === options.approvalId);
      if (!src) throw Error("Conditioning PNG not available");
      return src;
    }
    return visuals.history().find((a) => a.profile === profileId);
  }
  function references() {
    // A regenerated cell must not inherit a score for its previous image.
    const results =
      sql(`SELECT a.job,a.run,a.n,json_extract(r.config,'$.profile.name') AS name,
      json_extract(r.config,'$.profileId') AS profileId,
      json_extract(c.plan,'$.choice.neutral') AS neutral,
      json_extract(c.plan,'$.choice.preset') AS preset,json_extract(c.plan,'$.choice.wardrobe') AS wardrobe,
      json_extract(c.plan,'$.seed') AS seed
      FROM cells c JOIN runs r ON r.id=c.run JOIN attempts a ON a.run=c.run AND a.n=c.n
      WHERE r.host=? AND r.root=? AND c.verified=1
      AND a.rowid=(SELECT max(b.rowid) FROM attempts b WHERE b.run=c.run AND b.n=c.n)
      ORDER BY r.rowid DESC,c.n`).all(upstream, root);
    for (const ref of visuals.history()) {
      if (!results.some((r) => r.job === ref.job))
        results.push({ ...ref, profileId: ref.profile, run: null });
    }
    return results;
  }
  const list = () => {
    const allRevisions = sql("SELECT * FROM revisions ORDER BY id DESC")
      .all()
      .map((r) => ({ ...r, value: JSON.parse(r.value) }));
    const allApprovals = visuals.history();
    const allRuns = sql(
      `SELECT id,created,active,error,json_extract(config,'$.profileId') AS profileId,json_extract(config,'$.profile.name') AS characterName,json_extract(config,'$.identityTrial.variant') AS variant,json_extract(config,'$.validation') AS validation,json_extract(config,'$.conditioning.mode') AS mode,
       json_extract(config,'$.axes.preset[0]') AS preset,json_extract(config,'$.axes.neutral[0]') AS neutral
       FROM runs WHERE host=? AND root=? ORDER BY rowid DESC`,
    ).all(upstream, root);
    const globalDef = defaultId();
    const characterDefaults = {};
    const charMeta = new Map();
    for (const row of sql(
      "SELECT character_key,name,revision FROM character_defaults",
    ).all()) {
      characterDefaults[row.character_key] = row.revision;
      charMeta.set(row.character_key, {
        key: row.character_key,
        name: row.name,
        defaultRevision: row.revision,
        revisionIds: [],
        runCount: 0,
        approvalCount: 0,
      });
    }
    const profileKeyById = new Map();
    for (const r of allRevisions) {
      if (r.kind !== "profile") continue;
      const name = String(r.value?.name ?? "").trim();
      const key = characterKey(name);
      if (!key) continue;
      profileKeyById.set(r.id, key);
      if (!charMeta.has(key)) {
        charMeta.set(key, {
          key,
          name,
          defaultRevision: r.id,
          revisionIds: [],
          runCount: 0,
          approvalCount: 0,
        });
        characterDefaults[key] = r.id;
      }
      charMeta.get(key).revisionIds.push(r.id);
    }
    for (const r of allRuns) {
      const key =
        characterKey(r.characterName) || profileKeyById.get(r.profileId);
      if (key && charMeta.has(key)) charMeta.get(key).runCount++;
    }
    for (const a of allApprovals) {
      const key = profileKeyById.get(a.profile);
      if (key && charMeta.has(key)) charMeta.get(key).approvalCount++;
    }
    const globalCharKey = profileKeyById.get(globalDef) || "";
    const characters = [...charMeta.values()].sort((a, b) => {
      if (a.key === globalCharKey && b.key !== globalCharKey) return -1;
      if (b.key === globalCharKey && a.key !== globalCharKey) return 1;
      return a.name.localeCompare(b.name);
    });
    return {
      evaluationConditioning: Boolean(evaluationConditioning),
      approvals: allApprovals,
      sources: sources(),
      defaultProfile: globalDef,
      characterDefaults,
      characters,
      revisions: allRevisions,
      runs: allRuns,
    };
  };
  function detail(id) {
    const run = sql("SELECT * FROM runs WHERE id=? AND host=? AND root=?").get(
      id,
      upstream,
      root,
    );
    if (!run) throw Error("Unknown run");
    const cells = sql("SELECT * FROM cells WHERE run=? ORDER BY n")
      .all(id)
      .map((c) => ({
        ...c,
        plan: JSON.parse(c.plan),
        review: JSON.parse(c.review),
        attempts: [],
      }));
    for (const a of sql(
      "SELECT attempts.*,status,promptId,error,snapshot FROM attempts JOIN jobs ON jobs.id=job WHERE run=? ORDER BY attempts.rowid",
    ).all(id))
      cells[a.n].attempts.push({
        ...a,
        snapshot: JSON.parse(a.snapshot),
        events: JSON.parse(a.events),
      });
    return {
      id,
      approval: JSON.parse(
        sql("SELECT approval FROM run_approval WHERE run=?").get(id)
          ?.approval ?? "null",
      ),
      reference:
        sql("SELECT job FROM identity_refs WHERE run=?").get(id)?.job ?? null,
      assessments: sql(
        "SELECT job,reference,ratings FROM identity_scores WHERE run=?",
      )
        .all(id)
        .map((a) => ({ ...a, ratings: JSON.parse(a.ratings) })),
      created: run.created,
      active: run.active,
      error: run.error,
      config: JSON.parse(run.config),
      cells,
    };
  }
  // Match on the full choice and seed, not row number: a trial may select
  // just one wardrobe from a larger control matrix.
  function buildPlans(settings, key) {
    const trial = settings.identityTrial;
    if (settings.upscale !== undefined) {
      if (
        settings.conditioning !== undefined ||
        settings.lora !== undefined ||
        settings.inpaint !== undefined ||
        trial
      )
        throw Error("Choose one conditioning, LoRA, inpaint, or upscale mode per run");
      const spec = settings.upscale;
      if (spec?.upscaler) {
        const um = validateUpscalerManifest(spec.upscaler);
        if (!um.commercialCleared) requireEvaluation();
      }
      if (spec?.lora) {
        const lm = validateLoraManifest(spec.lora?.manifest);
        if (!lm.commercialCleared) requireEvaluation();
      }
      const prefixBase = "ComfyStation/Characters/" + key;
      return Array.isArray(spec?.denoises)
        ? upscaleSweepPlans(settings.template, spec, prefixBase)
        : [upscalePlan(settings.template, spec, prefixBase + "-upscale")];
    }
    if (settings.inpaint !== undefined) {
      if (settings.conditioning !== undefined || settings.lora !== undefined || trial)
        throw Error("Choose one conditioning, LoRA, or inpaint mode per run");
      const spec = settings.inpaint;
      if (spec?.lora) {
        const manifest = validateLoraManifest(spec.lora?.manifest);
        if (!manifest.commercialCleared) requireEvaluation();
      }
      const prefixBase = "ComfyStation/Characters/" + key;
      return Array.isArray(spec?.denoises)
        ? inpaintSweepPlans(settings.template, spec, prefixBase)
        : [inpaintPlan(settings.template, spec, prefixBase + "-inpaint")];
    }
    if (settings.lora !== undefined) {
      if (settings.conditioning !== undefined || trial)
        throw Error("Choose one conditioning or LoRA mode per run");
      const manifest = validateLoraManifest(settings.lora?.manifest);
      if (!manifest.commercialCleared) requireEvaluation();
      const basePlans = matrix(settings, key);
      return Array.isArray(settings.lora.strengths)
        ? loraSweepPlans(basePlans, settings.template, settings.lora)
        : basePlans.map((p) => loraPlan(p, settings.template, settings.lora));
    }
    if (settings.conditioning !== undefined) {
      requireEvaluation();
      const options = settings.conditioning;
      if (trial || !options?.mode) throw Error("Choose one conditioning mode");
      const source = sourceFor(options, options.profileId);
      if (source?.kind !== "upload") {
        const revision = sql(
          "SELECT value FROM revisions WHERE kind='profile' AND id=?",
        ).get(options.profileId);
        if (
          !revision ||
          !isDeepStrictEqual(JSON.parse(revision.value), settings.profile)
        )
          throw Error(
            "Use the saved profile for its approved image, or select a separate PNG for edited drafts.",
          );
      }
      return matrix(settings, key).map((p) =>
        conditionedPlan(p, settings.template, source, options),
      );
    }
    if (!trial) return matrix(settings, key);
    if (trial.kind !== "reference")
      throw Error("Unsupported trial kind: " + String(trial.kind));
    requireEvaluation();
    const control = detail(trial.controlRun);
    if (
      control.active ||
      control.config.identityTrial ||
      !isDeepStrictEqual(control.config.profile, settings.profile) ||
      !isDeepStrictEqual(control.config.template, settings.template)
    )
      throw Error("Choose an unchanged completed control profile and template");
    const approval = sourceFor(trial, control.config.profileId);
    const identity = settings.profile.identity;
    const plans = matrix(
      { ...settings, profile: { ...settings.profile, identity } },
      key,
    );
    for (const plan of plans) {
      const cell = control.cells.find(
        (c) =>
          c.plan.seed === plan.seed &&
          isDeepStrictEqual(c.plan.choice, plan.choice),
      );
      const attempt = cell?.attempts.at(-1);
      if (!cell?.verified || attempt?.status !== "Completed")
        throw Error("No verified control for this seed and variation");
      const expected = resolveCell(
        settings.profile,
        settings.template,
        plan.choice,
        plan.seed,
        cell.plan.prefix,
      );
      if (!isDeepStrictEqual(expected.graph, attempt.snapshot.graph))
        throw Error(
          "Control graph has changed; cannot isolate the requested change",
        );
      plan.controlJob = attempt.job;
      plan.controlModels = attempt.snapshot.modelVersions;
      plan.resolvedIdentity = identity;
    }
    return plans.map((p) => conditionedPlan(p, settings.template, approval, trial));
  }
  async function preflight(conditioning, info, template) {
    requireEvaluation();
    if (!isDeepStrictEqual(conditioning.adapter, adapter))
      throw Error("Pinned adapter version unavailable");
    const bytes = await readFile(cache(conditioning.reference.job)).catch(
      () => null,
    );
    if (!bytes || visuals.digest(bytes) !== conditioning.reference.sha256)
      throw Error("Approved reference PNG unavailable or changed");
    if (conditioning.crop && info.ImageCrop?.output?.[0] !== "IMAGE")
      throw Error("ImageCrop node unavailable");
    const version = await checkAdapter(info, catalog);
    const totalSteps =
      template?.graph?.[template?.bindings?.seed?.[0]]?.inputs?.steps ?? 30;
    checkTransition(info, conditioning, totalSteps);
    const pose =
      conditioning.mode === "single_stage"
        ? await checkSingleStage(info, catalog, conditioning)
        : conditioning.pose
          ? await checkPose(info, catalog, conditioning.pose)
          : null;
    return { version, bytes, pose };
  }
  async function action(input) {
    checkPortable(input);
    const { op, id, config } = input;
    if (op === "adapterStatus") {
      requireEvaluation();
      const info = await get("/object_info");
      await checkAdapter(info, catalog);
      if (input.mode === "hybrid")
        await checkPose(info, catalog, poseGuide(input.pose).meta);
      if (input.mode === "split_control")
        checkTransition(info, {
          mode: input.mode,
          pose: null,
          templateVersion: poseTemplateVersion,
          transition: normalizeTransition({
            ...input.poseSpec,
            mode: "no_pose_control",
          }),
        });
      if (input.mode === "single_stage") {
        const weights = validateWeightManifest(
          input.targetFrame?.weights ?? posePatch,
        );
        const targetFrame = {
          nodeClass: input.targetFrame?.nodeClass ?? targetFrameNode.className,
          weights,
        };
        const cond = {
          mode: input.mode,
          pose: { ...poseGuide(input.pose).spec, patch: weights },
          templateVersion: poseTemplateVersion,
          targetFrame,
          transition: normalizeTransition({
            ...input.poseSpec,
            mode: "single_stage_target_frame",
          }),
        };
        checkTransition(info, cond);
        await checkSingleStage(info, catalog, cond);
      }
      if (
        input.framing &&
        input.framing !== "full" &&
        info.ImageCrop?.output?.[0] !== "IMAGE"
      )
        throw Error("ImageCrop unavailable");
      return { adapter };
    }
    if (op === "upscaleStatus") {
      const spec = normalizeUpscaleSpec(input.upscale);
      const info = await get("/object_info");
      const verified = await checkUpscale(info, catalog, spec, {
        evaluationConditioning,
      });
      return {
        version: verified.version,
        mode: verified.mode,
        sourceFilename: verified.sourceFilename,
        targetWidth: verified.targetWidth,
        targetHeight: verified.targetHeight,
        upscaler: verified.upscaler,
        lora: verified.lora,
      };
    }
    if (op === "inpaintStatus") {
      const spec = normalizeInpaintSpec(input.inpaint);
      const info = await get("/object_info");
      const verified = await checkInpaint(info, catalog, spec, {
        evaluationConditioning,
      });
      return {
        version: verified.version,
        target: spec.target,
        sourceFilename: verified.sourceFilename,
        maskFilename: verified.maskFilename,
        lora: verified.lora,
      };
    }
    if (op === "loraStatus") {
      const spec = normalizeLoraSpec(input.lora);
      const info = await get("/object_info");
      const verified = await checkCharacterLora(info, catalog, spec, {
        evaluationConditioning,
      });
      return {
        loader: spec.loader,
        manifest: spec.manifest,
        version: verified?.version ?? null,
        sha256: verified?.sha256 ?? null,
      };
    }
    if (op === "approveVisual") return visuals.approve(input);
    if (op === "visualCandidates") return visuals.candidates(input.revision);
    if (op === "promote") {
      if (!Number.isSafeInteger(input.revision))
        throw Error("Select a saved profile revision");
      const target = sql(
        "SELECT id,value FROM revisions WHERE kind='profile' AND id=?",
      ).get(input.revision);
      if (!target) throw Error("Select a saved profile revision");
      const targetName = String(JSON.parse(target.value)?.name ?? "").trim();
      const targetKey = characterKey(targetName);
      if (!targetKey) throw Error("Profile is missing a character name");
      sql(
        `INSERT INTO character_defaults(character_key,name,revision) VALUES(?,?,?)
         ON CONFLICT(character_key) DO UPDATE SET name=excluded.name, revision=excluded.revision`,
      ).run(targetKey, targetName, input.revision);
      const currentGlobal = sql(
        "SELECT value FROM revisions WHERE kind='profile' AND id=?",
      ).get(defaultId());
      const currentGlobalKey = currentGlobal
        ? characterKey(JSON.parse(currentGlobal.value)?.name)
        : "";
      if (input.setGlobalDefault === true || currentGlobalKey === targetKey) {
        sql("UPDATE profile_default SET revision=? WHERE slot=1").run(
          input.revision,
        );
      }
      return input.revision;
    }
    if (op === "reference" || op === "assess") {
      const run = detail(id);
      const { job, reference, ratings } = input;
      const available = references();
      if (!available.some((r) => r.job === job))
        throw Error("Select a verified image");
      if (op === "reference") {
        sql("INSERT OR REPLACE INTO identity_refs VALUES(?,?)").run(id, job);
        return true;
      }
      if (
        !available.some((r) => r.run === id && r.job === job) ||
        job === reference ||
        !reference ||
        reference !== run.reference ||
        !available.some((r) => r.job === reference)
      )
        throw Error("Reference or candidate changed. Refresh the run.");
      const complete = (keys) =>
        ratings &&
        Array.isArray(keys) &&
        keys.length > 0 &&
        Object.keys(ratings).length === keys.length &&
        keys.every((k) => marks.includes(ratings[k]));
      const customTraits = identityTraitsFor(run.config.profile);
      if (
        !complete(customTraits) &&
        !complete(genericTraits) &&
        !complete(faceTraits) &&
        !complete(bodyTraits)
      )
        throw Error("Rate every trait in the selected review");
      const previous = run.assessments.find(
        (a) => a.job === job && a.reference === reference,
      );
      const saved = { ...previous?.ratings, ...ratings };
      sql("INSERT OR REPLACE INTO identity_scores VALUES(?,?,?,?)").run(
        id,
        job,
        reference,
        json(saved),
      );
      return saved;
    }
    if (op === "review") {
      detail(id);
      sql("UPDATE cells SET review=? WHERE run=? AND n=?").run(
        json(input.review),
        id,
        input.n,
      );
      return true;
    }
    if (op === "retry") {
      const run = detail(id);
      if (run.active) throw Error("Wait until stopped");
      const c = run.cells.find((c) => !c.verified);
      const a = c?.attempts.at(-1);
      if (!a || !["Failed", "Completed", "Cancelled"].includes(a.status))
        throw Error("No confirmed terminal attempt");
      sql("UPDATE cells SET retryBase=? WHERE run=? AND n=?").run(
        c.attempts.length,
        id,
        c.n,
      );
      sql("UPDATE runs SET active=1,error=NULL WHERE id=?").run(id);
      return id;
    }
    if (op === "resume") {
      detail(id);
      sql("UPDATE cells SET verified=0 WHERE run=?").run(id);
      sql("UPDATE runs SET active=1,error=NULL WHERE id=?").run(id);
      return id;
    }
    if (!["preview", "save", "start", "fresh"].includes(op))
      throw Error("Unknown action");
    const previous = op === "fresh" ? detail(id) : null;
    const frozen = previous?.config ?? structuredClone(config);
    if (!previous && frozen?.profile) {
      if (typeof frozen.profile.name === "string")
        frozen.profile.name = frozen.profile.name.trim();
      if (frozen.profile.traits !== undefined) {
        const cleanedTraits = normalizeTraits(frozen.profile.traits);
        if (cleanedTraits?.length) frozen.profile.traits = cleanedTraits;
        else delete frozen.profile.traits;
      }
    }
    const key = op === "fresh" ? crypto.randomUUID() : id;
    if (!/^[a-f0-9-]{36}$/.test(key)) throw Error("Invalid key");
    // Only the output binding changes on a fresh run, even if prompt logic evolves.
    const plans = previous
      ? previous.cells.map(({ plan }) => {
          const [node, , field] = frozen.template.bindings.prefix;
          plan.prefix = plan.prefix.replace(previous.id, key);
          plan.graph[node].inputs[field] = plan.prefix;
          if (typeof plan.controlPrefix === "string")
            plan.controlPrefix = plan.controlPrefix.replace(previous.id, key);
          return plan;
        })
      : buildPlans(frozen, key);
    if (plans.some((p) => p.upscale) && op !== "preview") {
      if (op === "save")
        throw Error("An upscaling run is not a new character revision");
      const info = await get("/object_info");
      for (const p of plans) {
        if (p.upscale) {
          await checkUpscale(info, catalog, p.upscale, {
            evaluationConditioning,
          });
        }
      }
      const first = plans[0].upscale;
      const srcBytes = await readFile(cache(first.source.job));
      if (visuals.digest(srcBytes) !== first.source.sha256)
        throw Error("Upscale source PNG checksum mismatch");
    }
    if (plans.some((p) => p.inpaint) && op !== "preview") {
      if (op === "save")
        throw Error("An inpainting run is not a new character revision");
      const info = await get("/object_info");
      const first = plans[0].inpaint;
      await checkInpaint(info, catalog, first, { evaluationConditioning });
      const srcBytes = await readFile(cache(first.source.job));
      if (visuals.digest(srcBytes) !== first.source.sha256)
        throw Error("Inpaint source PNG checksum mismatch");
      const maskBytes = await readFile(cache(first.mask.job));
      if (visuals.digest(maskBytes) !== first.mask.sha256)
        throw Error("Inpaint mask PNG checksum mismatch");
    }
    if (plans.some((p) => p.lora && !p.inpaint && !p.upscale) && op !== "preview") {
      if (op === "save")
        throw Error("A character LoRA trial is not a new character revision");
      const info = await get("/object_info");
      const activePlan = plans.find((p) => p.lora?.active) ?? plans.find((p) => p.lora);
      await checkCharacterLora(info, catalog, activePlan.lora, {
        evaluationConditioning,
      });
    }
    if (plans[0]?.conditioning && op !== "preview") {
      if (op === "save")
        throw Error("A conditioning trial is not a new character revision");
      await preflight(plans[0].conditioning, await get("/object_info"), frozen.template);
      if (
        !previous &&
        plans[0].conditioning.reference.kind !== "upload" &&
        visuals
          .history()
          .find((r) => r.profile === plans[0].conditioning.reference.profile)
          ?.id !== plans[0].conditioning.reference.id
      )
        throw Error("Approved reference changed during preflight");
    }
    const { profileId: _pid, templateId: _tid, ...normalizedFrozen } = frozen;
    const normalizedJson = json(normalizedFrozen);
    if (op === "preview" || op === "start") {
      const match = sql(
        "SELECT id,config FROM runs WHERE host=? AND root=? ORDER BY rowid DESC",
      )
        .all(upstream, root)
        .find((row) => {
          const { profileId, templateId, ...saved } = JSON.parse(row.config);
          return json(saved) === normalizedJson;
        });
      if (op === "preview") {
        const matchedProfile = sql(
          "SELECT id FROM revisions WHERE kind='profile' AND value=?",
        ).get(json(frozen.profile));
        const hasApprovedReference = matchedProfile
          ? visuals.history().some((a) => a.profile === matchedProfile.id)
          : false;
        const warnings = analyzeCharacterCraft(frozen, {
          hasApprovedReference,
        });
        return match
          ? {
              plans: detail(match.id).cells.map((c) => c.plan),
              resume: match.id,
              warnings,
            }
          : { plans, warnings };
      }
      if (match && match.id !== key)
        throw Error(
          "Matching run exists. Preview again to resume or choose Fresh run.",
        );
    }
    if (op === "start") {
      const existing = list().runs.find((r) => r.id === key);
      if (existing) {
        const { profileId, templateId, ...saved } = detail(key).config;
        if (json(saved) !== normalizedJson) throw Error("Run inputs changed");
        return key;
      }
    }
    db.exec("BEGIN");
    try {
      frozen.profileId = revision("profile", frozen.profile);
      frozen.templateId = revision("template", frozen.template);
      const frozenCharName = String(frozen.profile?.name ?? "").trim();
      const frozenCharKey = characterKey(frozenCharName);
      if (frozenCharKey) {
        sql(
          "INSERT OR IGNORE INTO character_defaults(character_key,name,revision) VALUES(?,?,?)",
        ).run(frozenCharKey, frozenCharName, frozen.profileId);
      }
      if (op !== "save") {
        sql("INSERT INTO runs VALUES(?,?,?,?,?,1,NULL)").run(
          key,
          upstream,
          root,
          json(frozen),
          new Date().toISOString(),
        );
        const approval =
          (plans[0]?.conditioning?.reference.kind === "upload"
            ? null
            : plans[0]?.conditioning?.reference) ??
          visuals.history().find((r) => r.profile === frozen.profileId);
        if (approval) {
          sql("INSERT INTO run_approval VALUES(?,?)").run(key, json(approval));
          sql("INSERT INTO identity_refs VALUES(?,?)").run(key, approval.job);
        }
        plans.forEach((p, n) =>
          sql("INSERT INTO cells(run,n,plan) VALUES(?,?,?)").run(
            key,
            n,
            json(p),
          ),
        );
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return key;
  }
  async function valid(bytes) {
    if (
      !bytes ||
      bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
      bytes.toString("hex", bytes.length - 8) !== "49454e44ae426082"
    )
      return false;
    try {
      await inspect(bytes);
      return true;
    } catch (e) {
      if (e.code !== 1) throw e;
      return false;
    }
  }
  async function recover(a, plan, t) {
    if (
      await valid(
        await readFile(cache(a.job)).catch((e) => {
          if (e.code !== "ENOENT") throw e;
        }),
      )
    )
      return true;
    const node = String(t.bindings.prefix[0]);
    async function store(bytes) {
      if (!(await valid(bytes))) return false;
      await writeFile(cache(a.job) + ".part", bytes);
      await rename(cache(a.job) + ".part", cache(a.job));
      return true;
    }
    const matches = (o) =>
      o.filename?.endsWith(".png") &&
      o.subfolder + "/" + o.filename.slice(0, -4).split("_")[0] === plan.prefix;
    const outputs = sql("SELECT * FROM outputs WHERE job=? AND node=?").all(
      a.job,
      node,
    );
    // Local originals remain usable when the upstream is offline.
    for (const o of outputs) {
      if (
        matches(o) &&
        (await store((await original(o.id).catch(() => null))?.bytes))
      )
        return true;
    }
    const history = await get("/history/" + encodeURIComponent(a.promptId));
    for (const image of history[a.promptId]?.outputs?.[node]?.images ?? []) {
      if (
        image.type === "output" &&
        !outputs.some(
          (o) =>
            o.filename === image.filename && o.subfolder === image.subfolder,
        )
      )
        outputs.push(image);
    }
    for (const o of outputs) {
      if (!matches(o)) continue;
      const response = await api(
        "/view?" +
          new URLSearchParams({
            type: "output",
            filename: o.filename,
            subfolder: o.subfolder,
          }),
      );
      if (response.status === 404) continue;
      if (!response.ok) throw Error("Output retrieval unavailable");
      if (await store(Buffer.from(await response.arrayBuffer()))) return true;
    }
    return false;
  }
  async function reconcile(a) {
    const queue = await get("/queue");
    const history = await get("/history");
    const entries = [
      ...queue.queue_running,
      ...queue.queue_pending,
      ...Object.values(history).map((h) => h.prompt),
    ];
    const receipt = entries.find(
      (p) =>
        p?.[3]?.client_id === a.job || (a.promptId && p?.[1] === a.promptId),
    );
    if (receipt)
      sql(
        "UPDATE jobs SET promptId=?,status='Queued',error=NULL WHERE id=? AND status IN ('Submission unknown','Unknown')",
      ).run(receipt[1], a.job);
    else
      pause(
        a.run,
        "Receipt uncertain. Check ComfyUI, then resume to reconcile.",
      );
  }
  const pause = (id, error) =>
    sql("UPDATE runs SET active=0,error=? WHERE id=?").run(error, id);
  async function advance(run) {
    const { config, id } = run;
    const cell = run.cells.find((c) => !c.verified);
    if (!cell) {
      pause(id, null);
      return;
    }
    const { plan, n, attempts } = cell;
    const a = attempts.at(-1);
    if (a) {
      if (["Submission unknown", "Unknown"].includes(a.status))
        return reconcile(a);
      if (["Submitting", "Running", "Queued"].includes(a.status)) return;
      if (
        a.status === "Completed" &&
        (await recover(a, plan, config.template))
      ) {
        sql("UPDATE cells SET verified=1 WHERE run=? AND n=?").run(id, n);
        sql("UPDATE runs SET error=NULL WHERE id=?").run(id);
        return;
      }
      const problem =
        a.status === "Completed"
          ? "Missing or invalid PNG"
          : a.error || a.status;
      const transient =
        a.status === "Completed" ||
        (a.status === "Failed" &&
          (a.events?.some((e) => e.transient) ||
            /timeout|temporar|connection|busy|out of memory|resource exhausted/i.test(
              json(a.events),
            )));
      if (attempts.length > cell.retryBase) {
        if (!transient || attempts.length - cell.retryBase >= 3) {
          sql("UPDATE attempts SET problem=? WHERE job=?").run(problem, a.job);
          pause(id, problem + " · review before retry");
          return;
        }
        if (!a.problem) {
          sql("UPDATE attempts SET problem=?,finished=? WHERE job=?").run(
            problem,
            Date.now(),
            a.job,
          );
          return;
        }
        if (
          Date.now() - a.finished <
          retryDelayMs * 2 ** (attempts.length - cell.retryBase - 1)
        )
          return;
      }
    }
    // A missing file is not evidence of a failed submission while it is still queued.
    if (a?.status === "Completed") {
      const queue = await get("/queue");
      if (
        [...queue.queue_running, ...queue.queue_pending].some(
          (row) => row[1] === a.promptId,
        )
      )
        return;
    }
    const info = await get("/object_info");
    try {
      if (!plan.inpaint && !plan.upscale) {
        resolveCell(
          config.profile,
          config.template,
          plan.choice,
          plan.seed,
          plan.prefix,
          info,
        );
      }
    } catch (e) {
      pause(id, e.message);
      return;
    }
    const checked = await catalog.check(plan.graph);
    if (checked.issues.length) {
      pause(id, checked.issues.join(" · "));
      return;
    }
    // Adapter versions are part of the first attempt, so populate them
    // before comparing versions on the next cell of a conditioned batch.
    let staged;
    if (plan.conditioning) {
      try {
        staged = await preflight(plan.conditioning, info, run.config.template);
        const modelKey = "loras/" + adapter.filename;
        checked.versions[modelKey] = staged.version;
        checked.hashes[modelKey] = adapter.sha256;
        if (staged.pose) {
          const patch = plan.conditioning.pose.patch;
          checked.versions["model_patches/" + patch.name] = staged.pose.version;
          checked.hashes["model_patches/" + patch.name] = patch.sha256;
        }
      } catch (error) {
        pause(id, "Reference check failed: " + error.message);
        return;
      }
    }
    let upscaleStaged;
    if (plan.upscale) {
      try {
        const verifiedUpscale = await checkUpscale(info, catalog, plan.upscale, {
          evaluationConditioning,
        });
        if (verifiedUpscale.upscaler) {
          checked.versions[verifiedUpscale.upscaler.modelKey] =
            verifiedUpscale.upscaler.version;
          checked.hashes[verifiedUpscale.upscaler.modelKey] =
            verifiedUpscale.upscaler.sha256;
        }
        if (verifiedUpscale.lora) {
          checked.versions[verifiedUpscale.lora.modelKey] =
            verifiedUpscale.lora.version;
          checked.hashes[verifiedUpscale.lora.modelKey] =
            verifiedUpscale.lora.sha256;
        }
        const sourceBytes = await readFile(cache(plan.upscale.source.job));
        if (visuals.digest(sourceBytes) !== plan.upscale.source.sha256)
          throw Error("Upscale source PNG checksum mismatch");
        upscaleStaged = { sourceBytes };
      } catch (error) {
        pause(id, "Upscale check failed: " + error.message);
        return;
      }
    }
    let inpaintStaged;
    if (plan.inpaint) {
      try {
        const verifiedInpaint = await checkInpaint(info, catalog, plan.inpaint, {
          evaluationConditioning,
        });
        if (verifiedInpaint.lora) {
          checked.versions[verifiedInpaint.lora.modelKey] =
            verifiedInpaint.lora.version;
          checked.hashes[verifiedInpaint.lora.modelKey] =
            verifiedInpaint.lora.sha256;
        }
        const sourceBytes = await readFile(cache(plan.inpaint.source.job));
        if (visuals.digest(sourceBytes) !== plan.inpaint.source.sha256)
          throw Error("Inpaint source PNG checksum mismatch");
        const maskBytes = await readFile(cache(plan.inpaint.mask.job));
        if (visuals.digest(maskBytes) !== plan.inpaint.mask.sha256)
          throw Error("Inpaint mask PNG checksum mismatch");
        inpaintStaged = { sourceBytes, maskBytes };
      } catch (error) {
        pause(id, "Inpaint check failed: " + error.message);
        return;
      }
    }
    if (plan.lora && !plan.inpaint && !plan.upscale) {
      try {
        const verifiedLora = await checkCharacterLora(info, catalog, plan.lora, {
          evaluationConditioning,
        });
        if (verifiedLora) {
          checked.versions[verifiedLora.modelKey] = verifiedLora.version;
          checked.hashes[verifiedLora.modelKey] = verifiedLora.sha256;
        }
      } catch (error) {
        pause(id, "Character LoRA check failed: " + error.message);
        return;
      }
    }
    const prior =
      plan.controlModels ??
      run.cells.find((c) => c.attempts.length)?.attempts[0].snapshot
        .modelVersions;
    const priorActiveLora = plan.lora?.active
      ? run.cells.find((c) => c.plan.lora?.active && c.attempts.length)
          ?.attempts[0].snapshot.modelVersions
      : null;
    if (
      (prior &&
        Object.entries(prior).some(([name, version]) => {
          if (plan.lora && !plan.lora.active && name.startsWith("loras/"))
            return false;
          return checked.versions[name] !== version;
        })) ||
      (priorActiveLora &&
        Object.entries(priorActiveLora).some(
          ([name, version]) => checked.versions[name] !== version,
        ))
    ) {
      pause(
        id,
        "Installed model changed during run. Review before starting a fresh run.",
      );
      return;
    }
    if (plan.conditioning) {
      try {
        await stageReference(plan.conditioning, staged.bytes, api);
      } catch (error) {
        pause(id, "Reference check failed: " + error.message);
        return;
      }
    }
    if (plan.upscale) {
      try {
        await stageUpscaleSource(plan.upscale, upscaleStaged.sourceBytes, api);
      } catch (error) {
        pause(id, "Upscale staging failed: " + error.message);
        return;
      }
    }
    if (plan.inpaint) {
      try {
        await stageInpaintInputs(
          plan.inpaint,
          inpaintStaged.sourceBytes,
          inpaintStaged.maskBytes,
          api,
        );
      } catch (error) {
        pause(id, "Inpaint staging failed: " + error.message);
        return;
      }
    }
    const stats = await get("/system_stats");
    const job = crypto.randomUUID();
    const snapshot = {
      name: plan.upscale
        ? "Upscale " +
          id.slice(0, 8) +
          " · " +
          plan.upscale.mode +
          " " +
          plan.upscale.targetWidth +
          "x" +
          plan.upscale.targetHeight +
          (plan.upscale.refine ? " d=" + plan.upscale.refine.denoise : "")
        : plan.inpaint
          ? "Inpaint " +
            id.slice(0, 8) +
            " · " +
            plan.inpaint.target +
            " d=" +
            plan.inpaint.denoise +
            " · " +
            plan.seed
          : "Character " +
            id.slice(0, 8) +
            " · " +
            plan.choice.preset +
            " " +
            plan.choice.wardrobe +
            " · " +
            plan.seed,
      created: new Date().toISOString(),
      modelVersions: checked.versions,
      modelHashes: checked.hashes,
      serverVersion: stats.system?.comfyui_version ?? null,
      run: id,
      config,
      ...plan,
    };
    db.exec("BEGIN");
    try {
      sql(
        "INSERT INTO jobs(id,snapshot,host,root,status) VALUES(?,?,?,?,'Submitting')",
      ).run(job, json(snapshot), upstream, root);
      sql("INSERT INTO attempts(job,run,n,started) VALUES(?,?,?,?)").run(
        job,
        id,
        n,
        Date.now(),
      );
      sql("UPDATE runs SET error=NULL WHERE id=?").run(id);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    await submit(job, plan.graph);
  }
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const run = sql(
        "SELECT id FROM runs WHERE active=1 AND host=? AND root=? ORDER BY rowid LIMIT 1",
      ).get(upstream, root);
      if (run)
        try {
          await advance(detail(run.id));
        } catch (e) {
          sql("UPDATE runs SET error=? WHERE id=?").run(e.message, run.id);
        }
    } finally {
      busy = false;
    }
  }
  function finish(job, history) {
    const events = (
      Array.isArray(history?.status?.messages) ? history.status.messages : []
    )
      .filter(Array.isArray)
      .map(([type, data]) => ({
        type,
        time: data?.timestamp,
        nodes: data?.nodes,
        error: data?.exception_type,
        transient:
          /timeout|temporar|connection|busy|out of memory|resource exhausted/i.test(
            data?.exception_message ?? "",
          ),
      }));
    sql(
      "UPDATE attempts SET finished=?,events=? WHERE job=? AND finished IS NULL",
    ).run(Date.now(), json(events), job);
  }
  function archive(id, res) {
    const data = detail(id);
    const child = spawn("/usr/bin/python3", [
      "-I",
      fileURLToPath(new URL("./archive.py", import.meta.url)),
    ]);
    res.writeHead(200, {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="' + id + '.zip"',
    });
    child.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify("Archive helper unavailable"));
      } else {
        res.destroy();
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(json(data));
    child.stdout.pipe(res, { end: false });
    child.on("close", (code) => {
      if (code) {
        res.destroy();
      } else if (!res.writableEnded) {
        res.end();
      }
    });
    res.on("close", () => child.kill());
  }
  return {
    list,
    references,
    detail,
    action,
    tick,
    finish,
    archive,
    addSource,
    addInpaintAsset,
    addUpscaleAsset,
    async image(job) {
      const approved =
        visuals.history().find((a) => a.job === job) ??
        sources().find((s) => s.job === job);
      if (approved) {
        const bytes = await readFile(cache(job));
        if (visuals.digest(bytes) !== approved.sha256)
          throw Error("Approved image changed");
        return bytes;
      }
      if (
        !sql(
          "SELECT 1 FROM attempts JOIN runs ON runs.id=run WHERE job=? AND host=? AND root=?",
        ).get(job, upstream, root)
      )
        throw Error();
      return readFile(cache(job));
    },
    async deleteImage(job, deleteOutputFile) {
      if (typeof job !== "string" || !/^[a-f0-9-]{36}$/.test(job)) {
        const err = Error("Invalid job ID");
        err.code = "NOT_FOUND";
        throw err;
      }
      const attempt = sql(
        "SELECT a.run, a.n FROM attempts a JOIN runs r ON r.id=a.run WHERE a.job=? AND r.host=? AND r.root=?",
      ).get(job, upstream, root);
      if (!attempt) {
        const err = Error("Character render not found");
        err.code = "NOT_FOUND";
        throw err;
      }
      if (
        visuals.history().some((a) => a.job === job) ||
        sources().some((s) => s.job === job)
      ) {
        const err = Error(
          "Cannot delete an approved visual reference or conditioning source",
        );
        err.code = "PROTECTED";
        throw err;
      }
      const outs = sql(
        "SELECT o.filename, o.subfolder FROM outputs o JOIN jobs j ON j.id=o.job WHERE o.job=? AND j.host=? AND j.root=?",
      ).all(job, upstream, root);
      if (deleteOutputFile) {
        for (const out of outs) {
          await deleteOutputFile(String(out.filename), String(out.subfolder));
        }
      }
      await unlink(cache(job)).catch((e) => {
        if (e?.code !== "ENOENT") throw e;
      });
      sql("UPDATE cells SET verified=0 WHERE run=? AND n=?").run(
        attempt.run,
        attempt.n,
      );
      return { deleted: true };
    },
  };
}
