import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

// ComfyUI appends LoadImage's source digest when embedding the API prompt.
// Ignore only this verified runtime annotation, not graph inputs or other metadata.
export function matchesSnapshot(graph, snapshot) {
  if (isDeepStrictEqual(graph, snapshot.graph)) return true;
  if (!snapshot.conditioning) return false;
  const normalized = structuredClone(graph);
  for (const [key, digest] of [
    ["station_reference", snapshot.conditioning.reference?.sha256],
    ["pose_input", snapshot.conditioning.pose?.sha256],
  ]) {
    const node = normalized?.[key];
    if (!node || !Object.hasOwn(node, "is_changed")) continue;
    if (
      !digest ||
      node.class_type !== "LoadImage" ||
      !isDeepStrictEqual(node.is_changed, [digest])
    )
      return false;
    delete node.is_changed;
  }
  return isDeepStrictEqual(normalized, snapshot.graph);
}

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Append-only approval history. A later choice must not move a previous run's reference.
export function visualReferences({
  db,
  upstream,
  root,
  original,
  inspect,
  cache,
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS visual_approvals(
   id INTEGER PRIMARY KEY,host TEXT,root TEXT,profile INTEGER,job TEXT,sha256 TEXT,approved TEXT,source TEXT
 );
 CREATE INDEX IF NOT EXISTS approval_scope ON visual_approvals(host,root,profile,id)`);
  db.exec("CREATE INDEX IF NOT EXISTS outputs_by_job ON outputs(job)");
  const sql = (s) => db.prepare(s);
  function history() {
    return sql(
      "SELECT id,profile,job,sha256,approved,source FROM visual_approvals WHERE host=? AND root=? ORDER BY id DESC",
    )
      .all(upstream, root)
      .map(({ source, ...r }) => ({ ...r, ...JSON.parse(source) }));
  }
  function candidates(profile) {
    const row = sql(
      "SELECT value FROM revisions WHERE kind='profile' AND id=?",
    ).get(profile);
    if (!row) throw Error("Unknown profile");
    const m = JSON.parse(row.value);
    const identities = Object.values(m.presets).map(
      (p) => m.identity.replace("{expression}", () => p.expression) + "\n\n",
    );
    // Include the standalone Jobs experiments that predate profile-level approval.
    const rows =
      sql(`SELECT j.id job,j.snapshot,o.id output,j.promptId FROM jobs j JOIN outputs o ON o.job=j.id
    WHERE j.host=? AND j.root=? AND j.status='Completed' AND lower(o.filename) LIKE '%.png'
    AND (SELECT count(*) FROM outputs WHERE job=j.id)=1 ORDER BY j.rowid DESC`).all(
        upstream,
        root,
      );
    return rows.flatMap(({ job, snapshot, output, promptId }) => {
      const s = JSON.parse(snapshot);
      if (!/^[a-f0-9-]{36}$/.test(job) || !s.graph) return [];
      const nodes = Object.values(s.graph);
      if (
        s.config?.profileId != null
          ? s.config.profileId !== profile
          : !nodes.some(
              (n) =>
                typeof n.inputs?.text === "string" &&
                identities.some((i) => n.inputs.text.startsWith(i)),
            )
      )
        return [];
      return [
        {
          job,
          output,
          promptId,
          name: s.name,
          seed:
            s.seed ??
            nodes.find((n) => n.class_type === "KSampler")?.inputs.seed,
          created: s.created,
        },
      ];
    });
  }
  async function approve({ revision, job, sha256, previous }) {
    const source = candidates(revision).find((r) => r.job === job);
    if (!source) throw Error("Choose a completed image from this revision");
    const { bytes } = await original(source.output);
    if (
      digest(bytes) !== sha256 ||
      bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a"
    )
      throw Error("Image changed. Preview the original again.");
    const info = JSON.parse(await inspect(bytes));
    const snapshot = JSON.parse(
      sql("SELECT snapshot FROM jobs WHERE id=?").get(job).snapshot,
    );
    if (!info.prompt || !matchesSnapshot(JSON.parse(info.prompt), snapshot))
      throw Error("PNG workflow does not match the saved job");
    try {
      await writeFile(cache(job), bytes, { flag: "wx", mode: 0o600 });
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (digest(await readFile(cache(job))) !== sha256)
        throw Error("Existing cached image differs; approval cancelled");
    }
    const current = history().find((x) => x.profile === revision);
    if (current?.job === job && current.sha256 === sha256) return current;
    if ((current?.id ?? null) !== previous)
      throw Error("Reference changed. Refresh and review it first.");
    const { job: ignored, ...metadata } = source;
    sql(
      "INSERT INTO visual_approvals(host,root,profile,job,sha256,approved,source) VALUES(?,?,?,?,?,?,?)",
    ).run(
      upstream,
      root,
      revision,
      job,
      sha256,
      new Date().toISOString(),
      JSON.stringify({ ...metadata, width: info.width, height: info.height }),
    );
    return history()[0];
  }
  return { history, candidates, approve, digest };
}
