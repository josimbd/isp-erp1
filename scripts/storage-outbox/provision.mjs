// Internal, explicit maintenance operation. No HTTP handler, cron, CLI or DB fallback.
// Trust only the publisher's resolved D1 inventory and authenticated recovery evidence.
// A Worker binding object by itself does not attest a physical database UUID.
import { installationTenant } from "../../app/lib/installation-identity.server.ts";
import { D1_TELEMETRY_ADMISSION_BYTES, readD1BindingBytes } from "../../app/lib/storage-governance.server.ts";
import { sha256 } from "../../app/lib/storage-provider-native.server.mjs";

const binding = "STORAGE_DYNAMIC_OUTBOX";
const baseHash = "ef08945b048d21dd5197240736dd275f049504a066788c9a87a9f1c31037c960";
const migrationHash = "1f38a5ecf4014dcbe18c3a49aaf43150379d6e174a3148e46c7aaaadc67d2f3b";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function requireCheck(condition, reason) {
  if (!condition) throw new Error("Archive provisioning stopped: " + reason);
}

function target(env, inventory, approvedId) {
  const db = env[binding];
  requireCheck(env.DB && db && typeof db.prepare === "function" && typeof db.batch === "function"
    && !Object.entries(env).some(([name, handle]) => name !== binding && handle === db), "binding");
  requireCheck(Array.isArray(inventory) && typeof approvedId === "string" && uuid.test(approvedId), "inventory");
  const ids = new Map();
  for (const item of inventory) {
    const {binding: name, database_id: id, handle} = item;
    requireCheck(typeof name === "string" && name && !ids.has(name) && Object.hasOwn(env, name)
      && handle && handle === env[name] && typeof id === "string" && uuid.test(id), "inventory");
    ids.set(name, id);
  }
  requireCheck(ids.has("DB") && ids.get(binding) === approvedId
    && [...ids.values()].filter(id => id === approvedId).length === 1
    && Object.entries(env).every(([name, handle]) =>
      !(handle && typeof handle.prepare === "function") || ids.has(name)), "physical binding");
  return db;
}

// Only the two pinned files are parsed. Never pass arbitrary text to D1.
async function statements(source, digest) {
  requireCheck(typeof source === "string", "missing SQL");
  const sql = source.replaceAll("\r\n", "\n");
  requireCheck(await sha256(sql) === digest, "SQL fingerprint");
  return sql.replace(/^--.*$/gm, "").split(";").map(s => s.trim()).filter(Boolean);
}
function catalog(statements) {
  const expected = new Map();
  for (const sql of statements) {
    const match = /^CREATE (?:TABLE|INDEX) IF NOT EXISTS (storage_dynamic_\w+)\b/.exec(sql);
    requireCheck(match && !expected.has(match[1]), "unexpected DDL");
    // sqlite_master drops IF NOT EXISTS. Retain CHECK literals and all other text.
    expected.set(match[1], sql.replace(" IF NOT EXISTS", ""));
  }
  return expected;
}

export async function provisionArchive(env, {inventory, approvedId, recovery, baseSQL, mirrorSQL}) {
  const db = target(env, inventory, approvedId);
  requireCheck([undefined, "0"].includes(env.STORAGE_DYNAMIC_ROUTING_ENABLED), "pause routing first");
  const tenant = await installationTenant(env);
  requireCheck(recovery?.binding === binding && recovery.databaseId === approvedId &&
    recovery.tenant === tenant && recovery.encrypted === true && recovery.integrity === "ok" &&
    typeof recovery.sourceDigest === "string" && /^[a-f0-9]{64}$/.test(recovery.sourceDigest) &&
    recovery.restoredDigest === recovery.sourceDigest, "verified isolated restore required");

  const base = catalog(await statements(baseSQL, baseHash));
  const [guard, ...ddl] = await statements(mirrorSQL, migrationHash);
  const additions = catalog(ddl);
  const full = new Map([...base, ...additions]);
  requireCheck(base.size === 6 && additions.size === 3 && full.size === 9, "object count");
  const current = await db.prepare(
    "SELECT name,sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' AND NOT (type='table' AND name='_cf_KV') LIMIT 10"
  ).all();
  requireCheck(current.success === true && Array.isArray(current.results), "catalog unavailable");
  const before = new Map(current.results.map(row => [row.name, row.sql]));
  requireCheck(before.size === current.results.length && [...before].every(([k,v]) =>
    full.has(k) && full.get(k) === v) && [...base.keys()].every(k => before.has(k)), "foreign or incompatible schema");
  const check = schema => db.prepare(guard).bind(JSON.stringify(Object.fromEntries(schema)), tenant);
  const verification = await check(before).first("archive_ok");
  requireCheck(verification === 1, "identity or schema");
  if (before.size === full.size) return {state:"verified", created:[]};

  const used = await readD1BindingBytes(db);
  // Conservative schema headroom in addition to the shared telemetry reserve.
  requireCheck(used !== null && used + 100_000 < D1_TELEMETRY_ADMISSION_BYTES, "capacity");
  const missing = [...additions.keys()].filter(name => !before.has(name));
  const batch = [check(before), ...ddl.map(sql => db.prepare(sql)), check(full)];
  // Both assertions raise a SQL error inside the same transaction on drift.
  // Never retry an ambiguous result or issue individual DDL as a fallback.
  const results = await db.batch(batch);
  requireCheck(Array.isArray(results) && results.length === batch.length &&
    results.every(r => r?.success === true) && results[0].results?.[0]?.archive_ok === 1 &&
    results.at(-1).results?.[0]?.archive_ok === 1, "verify batch outcome before retry");
  requireCheck(await check(full).first("archive_ok") === 1, "postflight");
  return {state:"verified", created:missing};
}
