import { DatabaseSync, backup } from "node:sqlite";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  unlinkSync,
} from "node:fs";

process.umask(0o077);
const source = ".station/jobs.sqlite";
const dir = ".station/backups";
if (existsSync(source)) {
  mkdirSync(dir, { recursive: true });
  const file = dir + "/jobs-" + Date.now() + ".sqlite";
  const partial = file + ".partial";
  const db = new DatabaseSync(source, { readOnly: true });
  db.exec("PRAGMA busy_timeout = 5000;");
  try {
    await backup(db, partial);
  } catch (e) {
    try {
      unlinkSync(partial);
    } catch {}
    throw e;
  } finally {
    db.close();
  }
  const copy = new DatabaseSync(partial, { readOnly: true });
  try {
    if (copy.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok")
      throw Error("Station backup integrity check failed");
  } catch (e) {
    try {
      unlinkSync(partial);
    } catch {}
    throw e;
  } finally {
    copy.close();
  }
  renameSync(partial, file);
  for (const old of readdirSync(dir)
    .filter((n) => /^jobs-\d{13}\.sqlite$/.test(n))
    .sort()
    .slice(0, -7))
    unlinkSync(dir + "/" + old);
}
