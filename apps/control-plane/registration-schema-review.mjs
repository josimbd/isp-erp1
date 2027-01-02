// Offline qualification only. The reviewed SQL stays with the private service.
import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";

const digest = "e2f4ece3993587063a9f6c8520f2b50626737fee5ad7bc386b9a5657c8de3bc8";
const objects = db => db.prepare(
  "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name"
).all();

export function rehearseRegistration(sql) {
  if (createHash("sha256").update(sql).digest("hex") !== digest) {
    throw new Error("Registration schema differs from approved revision");
  }
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=ON");
    db.exec(readFileSync(new URL("./migrations/joslink-license/0001_license_control.sql", import.meta.url), "utf8"));
    const before = objects(db);
    const known = new Set(before.map(row => row.name));
    db.exec(sql);
    const after = objects(db);
    assert.deepEqual(after.filter(row => known.has(row.name)), before);
    const added = after.filter(row => !known.has(row.name));
    assert.equal(added.length, 12);
    assert.equal(added.filter(row => row.type === "table").length, 8);
    assert.equal(added.filter(row => row.type === "index").length, 4);
    db.exec(sql);
    assert.deepEqual(objects(db), after);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    return {tables: 8, indexes: 4, digest};
  } finally {
    db.close();
  }
}
