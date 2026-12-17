// Exercise the real authenticated accounting handler against isolated SQLite.
// No router calls, production D1 access, token changes or billing mutations.
// Run: node scripts/test-pppoe-accounting-customer-scope.mjs
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const transpile = source => ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const collection = {};
const collectionModel = {};
const collectorPolicy = {};
runInNewContext(transpile(read("app/lib/mikrotik-collection.ts")), {exports:collectionModel});
runInNewContext(transpile(read("app/lib/collector-policy.server.ts")), {exports:collectorPolicy,Response});
runInNewContext(transpile(read("app/lib/mikrotik-collection.server.ts")), {exports:collection,require:n=>{if(n==="./collector-policy.server")return collectorPolicy;assert.equal(n,"./mikrotik-collection");return collectionModel;}});
const grace = {};
runInNewContext(transpile(read("app/lib/customer-grace.ts")), { exports: grace });
const workspace = {}, tenantPolicy = {};
runInNewContext(transpile(read("app/lib/mikrotik-workspace.ts")), {exports:workspace});
runInNewContext(transpile(read("app/lib/payment-tenant-policy.server.ts")), {exports:tenantPolicy});
const storage = {};
runInNewContext(transpile(read("app/lib/storage-governance.server.ts")), {exports:storage});
const localAccounting = [];
class CollectorTelemetryConflict extends Error {}
const exports = {};
runInNewContext(transpile(read("workers/lib/mikrotik-agent.ts")), {
  exports, module: { exports }, crypto: webcrypto, TextEncoder,
  Request, Response, URL, Date, Intl,
  console: { warn() {}, error() {}, log() {} },
  require(name) {
    if (name === "../../app/lib/storage-governance.server") return storage;
    if (name.endsWith("collector-telemetry.server")) return {CollectorTelemetryConflict, async storeCollectorSample(_env,family,source,eventId,payload){
      localAccounting.push({family,source,eventId,payload});
      return {meta:{changes:1}};
    }};
    if (name.endsWith("turbo-boost.server")) return {turboDeliveryProfile:()=>assert.fail("Accounting attempted to select a boost"),acknowledgeTurboBoost:()=>assert.fail("Accounting attempted to acknowledge a boost")};
    if (name.endsWith("/mikrotik-workspace")) return workspace;
    if (name.endsWith("/payment-tenant-policy.server")) return tenantPolicy;
    if (name.endsWith("ipam-router-binding.server")) return {
      claimAddressBinding:()=>assert.fail("Accounting attempted to claim an IP binding"),
      acknowledgeAddressBinding:()=>assert.fail("Accounting attempted to acknowledge an IP binding"),
    };
    if (name.endsWith("mikrotik-collection.server")) return collection;
    if (name.endsWith("mikrotik-agent-operations-schema.server")) return {mikrotikOperationSchema:()=>assert.fail("Accounting must not change PPPoE operations"),mikrotikOperationMetadataSchema:()=>assert.fail("Accounting must not query operation receipts")};
    if (name.endsWith("customer-grace")) return grace;
    if (name.endsWith("pppoe-secret.server")) return { decryptPppoeSecret: async () => { throw new Error("Accounting must not decrypt secrets"); } };
    if (name.endsWith("olt-router-discovery.server")) return { recordRouterOltNeighbors: async () => { throw new Error("Accounting must not change discovery"); } };
    if (name.endsWith("network-discovery.server")) return { recordNetworkDiscovery: async () => { throw new Error("Accounting must not change discovery"); } };
    if (name.endsWith("mikrotik-cascade.server")) return { modesFor: async () => [] };
    if (name.endsWith("onu-bridge.server")) return { recordBridgeObservations: async () => { throw new Error("Accounting must not change ONU mappings"); } };
    if (name.endsWith("router-maintenance.server")) return {routerMaintenance:async()=>({paused:0})};
    throw new Error("Unexpected import " + name);
  },
}, { timeout: 3000 });

const tokenA = "josmt_" + "a".repeat(64);
const tokenB = "josmt_" + "b".repeat(64);
const hash = token => createHash("sha256").update(token).digest("hex");

function fixture(ipv6Columns = [], measuredBytes = 398_999_999) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    INSERT INTO settings VALUES('network.mikrotik.collection.inventory.27','{"discovery":false,"ping":false,"graph":false,"monitoring":false}');
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER,connection_mode TEXT);
    CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,token_hash TEXT,pending_token_hash TEXT,is_active INTEGER,profiles_synced_at TEXT);
    CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER,last_seen_at TEXT);
    CREATE TABLE btrc_accounting_router_settings(router_id INTEGER PRIMARY KEY,accounting_enabled INTEGER,session_enabled INTEGER,usage_enabled INTEGER,sampling_interval_seconds INTEGER);
    CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
    CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code TEXT,username TEXT,protocol_type TEXT,archived_at TEXT,mikrotik_router_id INTEGER,package_id INTEGER);
    INSERT INTO erp_mikrotik_routers VALUES(27,'Test router A',1,'router_agent'),(28,'Test router B',1,'router_agent');
    INSERT INTO network_ingest_routers VALUES(101,27,1,NULL),(102,28,1,NULL);
    INSERT INTO btrc_accounting_router_settings VALUES(101,1,1,1,60),(102,1,1,1,60);
    INSERT INTO packages VALUES(11,27),(22,28);
  `);
  sqlite.exec(read("migrations/0048_client_usage_btrc_accounting.sql"));
  sqlite.exec(read("migrations/0049_accounting_ingest_controls.sql"));
  // The default fixture is exactly the shipped accounting schema. Some existing
  // installations additionally carry either or both optional IPv6 columns.
  for (const column of ipv6Columns) {
    assert.ok(["ipv6_prefix", "ipv6_address"].includes(column));
    sqlite.exec("ALTER TABLE network_pppoe_sessions ADD COLUMN " + column + " TEXT;");
  }
  sqlite.prepare("INSERT INTO mikrotik_router_agent_tokens VALUES(?,?,NULL,1,NULL)").run(27, hash(tokenA));
  sqlite.prepare("INSERT INTO mikrotik_router_agent_tokens VALUES(?,?,NULL,1,NULL)").run(28, hash(tokenB));
  const statements = [];
  const DB = {
    prepare(sql) {
      return {
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() { statements.push(sql); return sqlite.prepare(sql).get(...this.values) ?? null; },
        async all() { statements.push(sql); return { results: sqlite.prepare(sql).all(...this.values), meta:{size_after:measuredBytes} }; },
        async run() { statements.push(sql); return { meta: sqlite.prepare(sql).run(...this.values) }; },
      };
    },
    async batch(batch) {
      sqlite.exec("BEGIN");
      try {
        const results = [];
        for (const statement of batch) results.push(await statement.run());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  function customer(id, username, router, { packageId = null, protocol = "pppoe", archived = null } = {}) {
    sqlite.prepare("INSERT INTO customers VALUES(?,?,?,?,?,?,?)")
      .run(id, "TEST-" + id, username, protocol, archived, router, packageId);
  }
  const rows = table => sqlite.prepare("SELECT * FROM " + table + " ORDER BY id").all().map(row => ({ ...row }));
  return { sqlite, env: { DB }, customer, rows, statements };
}

function record(username, sessionId = "test-session-1", address = "192.0.2.10") {
  return {
    pppoe_username: username, session_id: sessionId, remote_ip: address,
    upload_bytes_total: 200, download_bytes_total: 800, session_uptime: "1m",
  };
}
async function ingest(f, records, { token = tokenA, eventId = "test-event-0001", complete = false, timestamp = new Date().toISOString() } = {}) {
  const request = new Request("https://example.test/api/mikrotik/agent/accounting", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ event_id: eventId, timestamp, records, snapshot_complete: complete }),
  });
  const response = await exports.handleMikrotikAgentAccounting(request, f.env);
  return { status: response.status, body: await response.json() };
}

// Load the real quota guard. No sample, session or event may be persisted
// once the telemetry reserve is reached, even for a valid authenticated row.
{
  const f = fixture([],399_000_000);
  try {
    f.customer(1, "quota-check", 27);
    const response = await ingest(f,[record("quota-check")]);
    assert.equal(response.status,503);
    assert.equal(f.sqlite.prepare("SELECT request_count FROM network_accounting_ingest_rate_limits WHERE router_id=101").get().request_count,1);
    for(const table of ["network_accounting_events","network_pppoe_sessions","network_pppoe_usage_samples"])
      assert.equal(f.rows(table).length,0,table+" must remain empty above the storage guard");
  } finally { f.sqlite.close(); }
}

// A missing/unsupported RouterOS interface counter must never turn into a
// fabricated zero-byte sample, including when it shares a batch with valid data.
for (const invalidCounter of [null, "", " ", false, true, [], [0], {}, undefined, -1, 1.5, "1.5", "-1", "NaN", Number.MAX_SAFE_INTEGER + 1]) {
  for (const key of ["upload_bytes_total", "download_bytes_total"]) {
    const f = fixture();
    try {
      f.customer(1, "valid-counter", 27);
      f.customer(2, "missing-counter", 27);
      const response = await ingest(f, [record("valid-counter", "valid-session"), {
        ...record("missing-counter", "missing-session"), [key]: invalidCounter,
      }]);
      assert.equal(response.status, 400, `${key} ${JSON.stringify(invalidCounter)} is not a measured byte counter`);
      assert.equal(f.rows("network_pppoe_sessions").length, 0);
      assert.equal(f.rows("network_pppoe_usage_samples").length, 0);
      assert.equal(f.rows("network_accounting_events").length, 0, "Invalid counter batches are not acknowledged or partially stored");
    } finally { f.sqlite.close(); }
  }
}
for (const validCounter of [0, "0", 500, "500", Number.MAX_SAFE_INTEGER]) {
  const f = fixture();
  try {
    f.customer(1, "measured-counter", 27);
    const response = await ingest(f, [{ ...record("measured-counter"), upload_bytes_total: validCounter, download_bytes_total: validCounter }]);
    assert.equal(response.status, 200);
    assert.equal(response.body.accepted, 1);
    assert.equal(f.rows("network_pppoe_usage_samples")[0].upload_bytes_total, Number(validCounter));
    assert.equal(f.rows("network_pppoe_usage_samples")[0].download_bytes_total, Number(validCounter));
  } finally { f.sqlite.close(); }
}

for (const ipv6Columns of [[], ["ipv6_prefix"], ["ipv6_address"], ["ipv6_prefix", "ipv6_address"]]) {
  const f = fixture(ipv6Columns);
  try {
    f.customer(1, "schema-client-1", 27);
    f.customer(2, "schema-client-2", 27);
    const firstTime = new Date(Date.now() - 120000).toISOString();
    const secondTime = new Date(Date.parse(firstTime) + 60000).toISOString();
    const firstRecords = [1, 2].map(id => ({
      ...record("schema-client-" + id, "schema-session-" + id), session_uptime: "00:02:00",
      ipv6_prefix: "2001:db8:1::/64", ipv6_address: "2001:db8:1::" + id,
    }));
    let response = await ingest(f, firstRecords, { timestamp: firstTime });
    assert.equal(response.status, 200);
    assert.equal(response.body.accepted, 2);
    const sessionColumns = f.sqlite.prepare("PRAGMA table_info(network_pppoe_sessions)").all().map(column => column.name);
    assert.deepEqual(sessionColumns.filter(column => column.startsWith("ipv6_")), ipv6Columns,
      "Accounting must not add optional database columns");
    for (const session of f.rows("network_pppoe_sessions")) {
      if (ipv6Columns.includes("ipv6_prefix")) assert.equal(session.ipv6_prefix, "2001:db8:1::/64");
      if (ipv6Columns.includes("ipv6_address")) assert.equal(session.ipv6_address, "2001:db8:1::" + session.customer_id);
    }
    const secondRecords = firstRecords.map((row, index) => ({
      ...row, session_uptime: "00:03:00", upload_bytes_total: 500, download_bytes_total: 1400,
      ipv6_prefix: index === 0 ? "" : "2001:db8:2::/64", ipv6_address: "2001:db8:2::" + (index + 1),
    }));
    response = await ingest(f, secondRecords, { eventId: "test-event-0002", timestamp: secondTime });
    assert.equal(response.status, 200);
    assert.equal(response.body.accepted, 2);
    assert.equal(f.rows("network_pppoe_sessions").length, 2, "A later sample updates the same sessions");
    assert.equal(f.rows("network_pppoe_usage_samples").length, 4, "Both measured samples persist for each customer");
    assert.deepEqual(f.rows("network_pppoe_usage_samples").slice(2).map(row => [row.upload_bytes_delta, row.download_bytes_delta]), [[300, 600], [300, 600]]);
    for (const session of f.rows("network_pppoe_sessions")) {
      assert.equal(session.duration_seconds, 180);
      assert.equal(session.upload_bytes, 500);
      assert.equal(session.download_bytes, 1400);
      if (ipv6Columns.includes("ipv6_prefix")) assert.equal(session.ipv6_prefix, session.customer_id === 1 ? "2001:db8:1::/64" : "2001:db8:2::/64",
        "An absent prefix preserves prior metadata; a new prefix updates it");
      if (ipv6Columns.includes("ipv6_address")) assert.equal(session.ipv6_address, "2001:db8:2::" + session.customer_id);
    }
    assert.equal(f.statements.filter(sql => sql === "PRAGMA table_info(network_pppoe_sessions)").length, 2,
      "Schema discovery runs once per request, not once per customer");
    response = await ingest(f, secondRecords, { eventId: "test-event-0002", timestamp: new Date(Date.parse(secondTime) + 1000).toISOString() });
    assert.equal(response.body.duplicate, true);
    assert.equal(response.body.accepted, 0);
    response = await ingest(f, firstRecords, { eventId: "out-of-order-event", timestamp: firstTime });
    assert.equal(response.status, 409);
    assert.equal(f.rows("network_pppoe_usage_samples").length, 4);
    assert.equal(f.rows("network_accounting_events").length, 2);
    assert.equal(f.statements.filter(sql => sql === "PRAGMA table_info(network_pppoe_sessions)").length, 2,
      "Duplicate and out-of-order requests keep their existing checks before schema discovery");
  } finally { f.sqlite.close(); }
}
{
  const f = fixture();
  try {
    f.customer(1, "usage-only", 27);
    f.sqlite.exec("UPDATE btrc_accounting_router_settings SET session_enabled=0 WHERE router_id=101");
    assert.equal((await ingest(f, [record("usage-only")])).body.accepted, 1);
    assert.equal(f.rows("network_pppoe_sessions").length, 0);
    assert.equal(f.rows("network_pppoe_usage_samples").length, 1);
    assert.ok(!f.statements.some(sql => sql.startsWith("PRAGMA")), "Disabled session collection needs no session schema probe");
    assert.equal(f.sqlite.prepare("SELECT session_enabled FROM btrc_accounting_router_settings WHERE router_id=101").get().session_enabled, 0);
  } finally { f.sqlite.close(); }
}
for (const failure of ["schema", "usage"]) {
  const f = fixture();
  try {
    f.customer(1, "db-error", 27);
    if (failure === "schema") {
      const prepare = f.env.DB.prepare;
      f.env.DB.prepare = sql => sql === "PRAGMA table_info(network_pppoe_sessions)"
        ? { all: async () => { throw new Error("fixture schema read failed"); } } : prepare(sql);
    } else {
      f.sqlite.exec("CREATE TRIGGER fail_usage BEFORE INSERT ON network_pppoe_usage_samples BEGIN SELECT RAISE(ABORT,'fixture usage write failed'); END;");
    }
    await assert.rejects(ingest(f, [record("db-error")]), new RegExp("fixture " + failure + " (read|write) failed"));
    assert.equal(f.rows("network_pppoe_sessions").length, 0, "Real D1 errors must not leave a partial session write");
    assert.equal(f.rows("network_pppoe_usage_samples").length, 0);
    assert.equal(f.rows("network_accounting_events").length, 0, "Failed accounting must never be acknowledged as accepted");
  } finally { f.sqlite.close(); }
}

{
  const f = fixture();
  try {
    f.customer(1, " Shared.User ", 27);
    f.customer(2, "shared.user", 28);
    let response = await ingest(f, [record("SHARED.USER", "shared-session", "192.0.2.27")]);
    assert.equal(response.status, 200);
    assert.equal(response.body.accepted, 1, "another router's same username must not block this router's customer");
    response = await ingest(f, [record("shared.user", "shared-session", "192.0.2.28")], { token: tokenB });
    assert.equal(response.body.accepted, 1);
    assert.deepEqual(f.rows("network_pppoe_sessions").map(row => [row.router_id, row.customer_id, row.remote_ip]),
      [[101, 1, "192.0.2.27"], [102, 2, "192.0.2.28"]], "identical usernames and session IDs remain router-isolated");
    assert.deepEqual(f.rows("network_pppoe_usage_samples").map(row => [row.router_id, row.customer_id, row.customer_code]),
      [[101, 1, "TEST-1"], [102, 2, "TEST-2"]]);
  } finally { f.sqlite.close(); }
}
{
  const f = fixture();
  try {
    f.customer(2, "foreign-only", 28);
    assert.equal((await ingest(f, [record("foreign-only")], { token: tokenB })).body.accepted, 1);
    const beforeSessions = f.rows("network_pppoe_sessions"), beforeUsage = f.rows("network_pppoe_usage_samples");
    const response = await ingest(f, [record("foreign-only", "test-session-1", "192.0.2.250")]);
    assert.equal(response.status, 200);
    assert.equal(response.body.accepted, 0, "an authenticated router cannot report a different router's unique username");
    assert.deepEqual(f.rows("network_pppoe_sessions"), beforeSessions, "foreign session association and address are preserved");
    assert.deepEqual(f.rows("network_pppoe_usage_samples"), beforeUsage, "no foreign usage sample is inserted or overwritten");
  } finally { f.sqlite.close(); }
}
{
  const f = fixture();
  try {
    f.customer(1, "package-only", null, { packageId: 11, protocol: "PPPoE" });
    f.customer(2, "explicit-wins", 28, { packageId: 11 });
    f.customer(3, "zero-mapping", 0, { packageId: 11 });
    const response = await ingest(f, [record("package-only", "s-package"), record("explicit-wins", "s-explicit"), record("zero-mapping", "s-zero")]);
    assert.equal(response.status, 200);
    assert.equal(response.body.accepted, 1);
    assert.deepEqual(f.rows("network_pppoe_sessions").map(row => row.customer_id), [1], "NULL inherits package router; explicit foreign/zero IDs do not fall back, matching poll semantics");
    assert.equal((await ingest(f, [record("explicit-wins", "s-explicit")], { token: tokenB })).body.accepted, 1,
      "explicit customer router takes precedence over package router");
  } finally { f.sqlite.close(); }
}
{
  const f = fixture();
  try {
    f.customer(1, "archived", 27, { archived: "2026-01-01 00:00:00" });
    f.customer(2, "static-only", 27, { protocol: "static" });
    f.customer(3, "no-router", null);
    f.customer(4, "duplicate", 27);
    f.customer(5, " DUPLICATE ", null, { packageId: 11 });
    const response = await ingest(f, ["archived", "static-only", "no-router", "duplicate", "missing"].map((name, index) => record(name, "s-" + index)));
    assert.equal(response.status, 200);
    assert.equal(response.body.accepted, 0, "archived, non-PPPoE, unmapped, missing and same-router ambiguous customers fail closed");
    assert.deepEqual(f.rows("network_pppoe_sessions"), []);
    assert.deepEqual(f.rows("network_pppoe_usage_samples"), []);
  } finally { f.sqlite.close(); }
}
{
  const f = fixture();
  try {
    f.customer(1, "active-only", 27);
    f.customer(2, "active-only", 27, { archived: "2026-01-01 00:00:00" });
    f.customer(3, "active-only", 27, { protocol: "static" });
    assert.equal((await ingest(f, [record("active-only")])).body.accepted, 1, "ineligible duplicates do not suppress the one eligible mapped client");
    assert.equal(f.rows("network_pppoe_sessions")[0].customer_id, 1);
  } finally { f.sqlite.close(); }
}
{
  const f = fixture();
  try {
    f.customer(1, "mine", 27);
    let response = await ingest(f, [record("mine")], { token: "josmt_" + "c".repeat(64) });
    assert.equal(response.status, 401);
    assert.equal(f.statements.some(sql => /^\s*(?:INSERT|UPDATE|DELETE)/i.test(sql)), false, "unknown token cannot write accounting data");
    f.sqlite.exec("UPDATE mikrotik_router_agent_tokens SET is_active=0 WHERE router_id=27");
    response = await ingest(f, [record("mine")]);
    assert.equal(response.status, 401, "disabled agent credentials remain rejected");
    assert.deepEqual(f.rows("network_pppoe_sessions"), []);
    assert.deepEqual(f.rows("network_pppoe_usage_samples"), []);
  } finally { f.sqlite.close(); }
}
{
  const f = fixture();
  try {
    f.customer(1, "mine", 27);
    f.sqlite.exec("UPDATE btrc_accounting_router_settings SET accounting_enabled=0 WHERE router_id=101");
    const response = await ingest(f, [record("mine")]);
    assert.equal(response.status, 409, "this feature must not silently enable disabled accounting");
    assert.deepEqual(f.rows("network_pppoe_sessions"), []);
    assert.deepEqual(f.rows("network_pppoe_usage_samples"), []);
  } finally { f.sqlite.close(); }
}
{
  const f = fixture();
  try {
    f.env.COLLECTOR_TELEMETRY_MODE = "receiver-v1";
    f.customer(1,"mine",27);
    const response = await ingest(f,[record("mine")]);
    assert.equal(response.status,200);
    assert.equal(response.body.accepted,1);
    assert.equal(localAccounting.length,1);
    assert.equal(localAccounting[0].family,"pppoe");
    assert.equal(localAccounting[0].source,"agent-router:101");
    assert.equal(localAccounting[0].payload.records[0].customer.id,1);
    assert.deepEqual(f.rows("network_pppoe_sessions"),[]);
    assert.deepEqual(f.rows("network_pppoe_usage_samples"),[]);
    assert.deepEqual(f.rows("network_accounting_events"),[]);
  } finally {f.sqlite.close();}
}
console.log("PASS PPPoE accounting: shipped schema, optional IPv6 variants, successive samples, atomic failures, authenticated router, shared username, foreign rejection, package mapping, ambiguity and disabled sources");
