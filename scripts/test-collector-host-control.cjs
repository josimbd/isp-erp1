// Exercise the real control routes and SQLite constraints with an isolated installation.
// The authenticator primitive has its own cryptographic suite; here the fixture controls UV success.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
const { DatabaseSync } = require("node:sqlite"),
  ts = require("typescript"),
  { createHash } = require("node:crypto");
const sql = new DatabaseSync(":memory:"),
  digest = async (x) => createHash("sha256").update(x).digest("hex");
const session = "1".repeat(64),
  password = "2".repeat(64),
  tenant = "one",
  origin = "https://erp.example.test";
let actor = { staffId: 1, role: "super_admin" },
  boundTenant = tenant,
  uv = true;
const db = {
  prepare(q) {
    const statement = sql.prepare(q);
    function bound(args) {
      return {
        bind: (...values) => bound(values),
        first: () => statement.get(...args) || null,
        run: () => ({ meta: { changes: Number(statement.run(...args).changes) } }),
        all: () => {
          const results = statement.all(...args);
          return { results, meta: { changes: Number(sql.prepare("SELECT changes() AS c").get().c) } };
        },
      };
    }
    return bound([]);
  },
  async batch(stmts) {
    sql.exec("BEGIN");
    try {
      const result = stmts.map((s) => s.all());
      sql.exec("COMMIT");
      return result;
    } catch (e) {
      sql.exec("ROLLBACK");
      throw e;
    }
  },
};
const read = (p) => fs.readFileSync(p, "utf8");
const mocks = {
  "./auth.server": {
    digestHex: digest,
    isSameOrigin: (r) => r.headers.get("Origin") === origin,
    readSessionToken: () => session,
  },
  "./collector-profiles.server": {
    requireCollectorOperator: () => {
      if (actor.role !== "super_admin") throw new Response(null, { status: 403 });
      return actor;
    },
  },
  "./installation-identity.server": { installationTenant: () => boundTenant },
  "./staff-webauthn.server": {
    configuredPasskeyScope: () => ({ tenantId: boundTenant, origin, rpId: "erp.example.test" }),
    loadStaffPasskey: () => ({ origin, credential_id: "test", sign_count: 0 }),
    toBase64Url: (x) => Buffer.from(x).toString("base64url"),
    verifyNativeAssertion: () => {
      if (!uv) throw Error("invalid assertion");
      return 0;
    },
  },
  "../../scripts/mikrotik/oracle-host-health.py?raw": { default: "fixture" },
  "../../scripts/mikrotik/oracle-inspector-snmp.py?raw": { default: "fixture" },
  "../../tools/oracle-receiver/app/receiver.py?raw": { default: read("tools/oracle-receiver/app/receiver.py") },
  "../../scripts/mikrotik/collector-node-windows.ps1?raw": { default: read("scripts/mikrotik/collector-node-windows.ps1") },
  "../../scripts/mikrotik/collector-node.py?raw": { default: "fixture" },
};
function compile(name) {
  const js = ts.transpileModule(read("app/lib/" + name + ".ts"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const mod = { exports: {} };
  Function(
    "module",
    "exports",
    "require",
    js,
  )(mod, mod.exports, (k) => {
    if (!(k in mocks)) throw Error(k);
    return mocks[k];
  });
  return mod.exports;
}
sql.exec(
  "PRAGMA foreign_keys=ON; CREATE TABLE pops(id INTEGER PRIMARY KEY,status TEXT,name TEXT); INSERT INTO pops VALUES(1,'active','One'),(2,'active','Two'); CREATE TABLE staff(id INTEGER PRIMARY KEY); INSERT INTO staff VALUES(1); CREATE TABLE staff_auth(staff_id INTEGER PRIMARY KEY,password_hash TEXT); CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,staff_passkey_required INTEGER); INSERT INTO hrm_staff_account_controls VALUES(1,1); CREATE TABLE staff_passkey_credentials(tenant_id,staff_id,credential_id,sign_count); INSERT INTO staff_passkey_credentials VALUES('one',1,'test',0); CREATE TABLE staff_auth_session_records(tenant_id,staff_id,session_digest,revoked_at_ms,expires_at_ms); CREATE TABLE network_devices(id INTEGER PRIMARY KEY,pop_id,status,name,management_host,ip_address); INSERT INTO network_devices VALUES(1,1,'active','A','192.0.2.1',NULL),(2,2,'active','B','192.0.2.2',NULL);",
);
const ddl = read("migrations/2026-12-09-collector-host-control.sql");
sql.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)");
for (const table of [
  "network_router_ping_samples",
  "network_traffic_samples",
  "network_router_link_events",
  "network_accounting_events",
])
  sql.exec("CREATE TABLE " + table + "(router_id,received_at)");
sql.exec(ddl);
sql.exec(ddl);
sql.prepare("INSERT INTO staff_auth VALUES(1,?)").run(password);
async function call(fn, body, bearer, otherHeaders = {}) {
  const req = new Request(origin + "/api/test", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
      ...(bearer ? { Authorization: "Bearer " + bearer } : {}),
      ...otherHeaders,
    },
    body: JSON.stringify(body),
  });
  try {
    return await fn(req, { DB: db });
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
(async () => {
  mocks["./nms-ingest-body.server.mjs"] = await import("../app/lib/nms-ingest-body.server.mjs");
  mocks["./mikrotik-collection"] = compile("mikrotik-collection");
  mocks["./collector-policy.server"] = compile("collector-policy.server");
  mocks["./mikrotik-collection.server"] = compile("mikrotik-collection.server");
  mocks["./collector-operations"] = compile("collector-operations");
  mocks["./mikrotik-workspace"] = compile("mikrotik-workspace");
  mocks["./mikrotik-ip-binding"] = compile("mikrotik-ip-binding");
  mocks["./mikrotik-credentials.server"] = compile("mikrotik-credentials.server");
  mocks["./nms-snmp-secret.server"] = compile("nms-snmp-secret.server");
  const { hostAdmin, hostMachine, collectionEvidence } = compile("collector-operations.server");
  const admin = (b, h) => call(hostAdmin, b, null, h);
  const begin = async (i) => {
    const r = await admin({ ...i, phase: "challenge" });
    assert.equal(r.status, 200, await r.clone().text());
    return (await r.json()).challenge;
  };
  const confirm = (i, challenge) => admin({ ...i, phase: "confirm", challenge, assertion: {} });
  const enroll = { op: "enroll", node: "", target: "Node A", pop: 1 };
  sql
    .prepare("INSERT INTO staff_auth_session_records VALUES('one',1,?,NULL,?)")
    .run(await digest(session), Date.now() + 600000);
  actor.role = "staff";
  assert.equal((await admin({ ...enroll, phase: "challenge" })).status, 403);
  actor.role = "super_admin";
  assert.equal(
    (await admin({ ...enroll, phase: "challenge" }, { Origin: "https://other.test" })).status,
    403,
  );
  let challenge = await begin(enroll);
  uv = false;
  assert.equal((await confirm(enroll, challenge)).status, 403);
  uv = true;
  assert.equal((await confirm({ ...enroll, pop: 2 }, challenge)).status, 409);
  const issuedAfter = Date.now();
  const issued = await confirm(enroll, challenge);
  assert.equal(issued.status, 200, await issued.clone().text());
  assert.equal((await confirm(enroll, challenge)).status, 409);
  const { id, enrollment: expired, enrollment_expires_at: expiry, windows_installer_sha256: windowsDigest } = await issued.json(),
    key = "3".repeat(64);
  assert.equal(windowsDigest, await digest(read("scripts/mikrotik/collector-node-windows.ps1").replace("__JUPITER_RECEIVER_BASE64__",
    Buffer.from(read("tools/oracle-receiver/app/receiver.py")).toString("base64"))));
  assert.ok(expiry >= issuedAfter + 15 * 60000 && expiry <= Date.now() + 15 * 60000);
  assert.equal(sql.prepare("SELECT enrollment_until FROM collector_hosts WHERE id=?").get(id).enrollment_until, expiry);
  assert.equal((await confirm(enroll, await begin(enroll))).status, 409);
  sql.prepare("UPDATE collector_hosts SET enrollment_until=? WHERE id=?").run(Date.now() - 1000, id);
  const reissue = await confirm(enroll, await begin(enroll));
  assert.equal(reissue.status, 200);
  const { id: retriedId, enrollment } = await reissue.json();
  assert.equal(retriedId, id);
  assert.notEqual(enrollment, expired);
  const machine = (b, k = key) => call(hostMachine, { node: id, ...b }, k);
  assert.equal((await machine({ op: "identify" })).status, 401);
  const activate = { op: "activate", key_hash: await digest(key) };
  assert.equal((await machine(activate, expired)).status, 403);
  assert.equal((await machine(activate, enrollment)).status, 200);
  assert.equal((await machine(activate, enrollment)).status, 403);
  assert.equal((await machine({ op: "identify" })).status, 200);
  boundTenant = "two";
  assert.equal((await machine({ op: "identify" })).status, 401);
  boundTenant = tenant;
  const poll = async () => {
    const r = await machine({ op: "poll", capabilities: ["ping"] });
    assert.equal(r.status, 200);
    return (await r.json()).job;
  };
  assert.equal(await poll(), null);
  const ping = { op: "ping", node: id, target: "1" };
  assert.equal((await admin({ ...ping, target: "2", phase: "challenge" })).status, 404);
  assert.equal((await admin({ ...ping, op: "restart", target: "chr", phase: "challenge" })).status, 409);
  assert.equal((await confirm(ping, await begin(ping))).status, 200);
  sql.exec("UPDATE collector_hosts SET last_seen_at=datetime('now','-5 minutes')");
  assert.equal((await machine({ op: "heartbeat", metrics: { cpu_percent: 12.5, platform: { name: "Ubuntu", version: "24.04" } },
    resource_capacity: {ram_total_bytes: 8192, ram_used_bytes: 0, root_disk_total_bytes: 100, root_disk_used_bytes: 101, token: "never store"} })).status, 200);
  const measured = JSON.parse(sql.prepare("SELECT metrics FROM collector_hosts WHERE name=? AND tenant_id=?").get("Node A", tenant).metrics);
  assert.deepEqual(measured.resource_capacity, {ram_total_bytes: 8192, ram_used_bytes: 0});
  assert.equal(measured.cpu_percent, 12.5);
  assert.deepEqual(JSON.parse(sql.prepare("SELECT metrics FROM collector_hosts").get().metrics).platform,
    {name:"Ubuntu",version:"24.04"});
  assert.equal(
    JSON.parse(sql.prepare("SELECT metrics FROM collector_hosts").get().metrics).cpu_percent,
    12.5,
  );
  assert.equal(sql.prepare("SELECT status FROM collector_host_actions").get().status, "pending");
  const job = await poll();
  assert.equal(job.address, "192.0.2.1");
  assert.equal(await poll(), null);
  const ack = { op: "ack", id: job.id, lease: job.lease, ok: true, result: "fixture" };
  assert.equal((await machine(ack)).status, 200);
  assert.equal((await machine(ack)).status, 200);
  assert.equal((await machine({ ...ack, ok: false })).status, 409);
  const servicePoll = async (targets) => (await (await machine({op:"poll",capabilities:["restart","ping"],targets})).json()).job;
  assert.equal(await servicePoll(["collector"]), null);
  const serviceRead=await machine({op:"poll",capabilities:["restart","ping"],targets:["collector","chr","radius"],
    service_health:{collector:"active",chr:"not a service state",radius:"active",neighbor:"active"}});
  assert.equal(serviceRead.status,200);
  const storedHealth=JSON.parse(sql.prepare("SELECT metrics FROM collector_hosts WHERE name=? AND tenant_id=?").get("Node A", tenant).metrics);
  assert.deepEqual(storedHealth.service_health,{collector:"active"});
  assert.equal(storedHealth.workload_inventory,undefined);
  const storagePoll=async wire=>{
    sql.exec("UPDATE collector_hosts SET last_seen_at=datetime('now','-5 minutes')");
    const response=await machine({op:"poll",capabilities:["ping"],selected_storage:wire});
    assert.equal(response.status,200);
    return JSON.parse(sql.prepare("SELECT metrics FROM collector_hosts WHERE name=? AND tenant_id=?").get("Node A",tenant).metrics).selected_storage;
  };
  const storage={observed_at_ms:Date.now()-10,total_bytes:100,used_bytes:90,cleanup:{receipt:"a".repeat(64),removed_files:3}};
  assert.deepEqual(await storagePoll({...storage,raw_path:"not persisted"}),storage);
  assert.equal(await storagePoll({...storage,observed_at_ms:Date.now()-126000}),undefined);
  assert.equal(await storagePoll({...storage,used_bytes:101}),undefined);
  assert.deepEqual(await storagePoll({...storage,cleanup:{receipt:"invalid",removed_files:2}}),{
    observed_at_ms:storage.observed_at_ms,total_bytes:100,used_bytes:90});
  const workloadPoll=async (targets,chr,workload_inventory)=>{
    sql.exec("UPDATE collector_hosts SET last_seen_at=datetime('now','-5 minutes')");
    const response=await machine({op:"poll",capabilities:["restart","ping"],targets,service_health:{chr},workload_inventory});
    assert.equal(response.status,200);
    return JSON.parse(sql.prepare("SELECT metrics FROM collector_hosts WHERE name=? AND tenant_id=?").get("Node A", tenant).metrics).workload_inventory;
  };
  const reported={chr:{runtime:"qemu",architecture:"aarch64",process_id:42,executable:"not persisted"},other:{runtime:"docker"}};
  assert.deepEqual(await workloadPoll(["chr"],"active",reported),{chr:{runtime:"qemu",architecture:"aarch64"}});
  assert.equal(await workloadPoll(["chr"],"inactive",reported),undefined);
  assert.equal(await workloadPoll(["collector"],"active",reported),undefined);
  assert.equal(await workloadPoll(["chr"],"active",{chr:{runtime:"qemu",architecture:"unexpected"}}),undefined);

  assert.equal(await servicePoll(["collector"]),null);

  const service = {op:"restart",node:id,target:"collector"};
  assert.equal((await confirm(service,await begin(service))).status,200);
  assert.equal(await servicePoll(["chr"]),null,"A queued action must wait for the exact offered target");
  const typed = await servicePoll(["collector"]);
  assert.equal(typed.target,"collector");
  assert.equal(typed.operation,"restart");
  assert.equal((await machine({op:"ack",id:typed.id,lease:typed.lease,ok:true,result:"fixture"})).status,200);
  assert.equal((await confirm(ping,await begin(ping))).status,200);
  sql.prepare("UPDATE network_devices SET pop_id=2 WHERE id=1").run();
  assert.equal(await servicePoll([]),null,"A changed POP invalidates a pending diagnostic lease");
  sql.prepare("UPDATE network_devices SET pop_id=1 WHERE id=1").run();
  const samePop=await servicePoll([]);
  assert.equal(samePop.address,"192.0.2.1");
  assert.equal((await machine({op:"ack",id:samePop.id,lease:samePop.lease,ok:true,result:"fixture"})).status,200);

  const sync = { op: "config-sync" };
  assert.equal((await machine(sync, enrollment)).status, 401);
  const activeConfig = await (await machine(sync)).json();
  assert.equal(activeConfig.collection_enabled, true);
  assert.equal(activeConfig.heartbeat_interval_seconds, 30);
  const configPolicy = mocks["./collector-policy.server"];
  sql.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run(configPolicy.collectorControlKey,
    JSON.stringify({ ...configPolicy.collectorControlDefaults(), enabled: false, offline_after_seconds: 60 }));
  const pausedConfig = await (await machine(sync)).json();
  assert.equal(pausedConfig.collection_enabled, false);
  assert.equal(pausedConfig.heartbeat_interval_seconds, 20);
  sql.prepare("DELETE FROM settings WHERE key=?").run(configPolicy.collectorControlKey);
  const revoke = { op: "revoke", node: id, target: "host" };
  assert.equal((await confirm(revoke, await begin(revoke))).status, 200);
  assert.equal((await machine({ op: "identify" })).status, 401);
  assert.equal((await machine(sync)).status, 401);
  boundTenant = "owner_standalone";
  sql
    .prepare("INSERT INTO staff_auth_session_records VALUES(?,1,?,NULL,?)")
    .run(boundTenant, await digest(session), Date.now() + 600000);
  sql.prepare("INSERT INTO staff_passkey_credentials VALUES(?,1,'test',0)").run(boundTenant);
  const bootstrapId = crypto.randomUUID(),
    fingerprint = await digest(key);
  const pair = { op: "pair", node: bootstrapId + "." + fingerprint, target: "Oracle fixture", pop: 1 };
  const pairingChallenge = await begin(pair);
  assert.equal((await confirm({ ...pair, pop: 2 }, pairingChallenge)).status, 409);
  assert.equal((await confirm(pair, pairingChallenge)).status, 200);
  const paired = (body) => call(hostMachine, { node: bootstrapId, ...body }, key);
  assert.equal((await paired({ op: "identify" })).status, 200);
  const event = {
    op: "deploy-event",
    id: crypto.randomUUID(),
    event: "deploy 2026-12-01T12:00:00Z " + "a".repeat(40) + " regression failed scripts/test-fixture.py",
  };
  assert.equal((await paired(event)).status, 200);
  assert.equal((await paired(event)).status, 200);
  assert.equal(
    sql.prepare("SELECT count(*) AS n FROM collector_host_audit WHERE action_id=?").get(event.id).n,
    1,
  );
  assert.equal((await paired({ ...event, event: "unexpected raw terminal text" })).status, 400);
  assert.equal((await paired({ op: "poll", capabilities: ["deploy-now", "port-check"] })).status, 200);
  const deploy = { op: "deploy-now", node: bootstrapId, target: "host" };
  assert.equal((await confirm(deploy, await begin(deploy))).status, 200);
  assert.equal(
    (await (await paired({ op: "poll", capabilities: ["deploy-now"] })).json()).job.operation,
    "deploy-now",
  );
  boundTenant = tenant;
  assert.throws(() => sql.exec("DELETE FROM collector_host_audit"), /immutable/);
  assert.throws(() => sql.exec("UPDATE collector_host_audit SET event='edit'"), /immutable/);
  sql.exec(
    "CREATE TABLE network_ingest_routers(id,name,is_active,mikrotik_router_id,last_seen_at); CREATE TABLE erp_mikrotik_routers(id,is_active,name); CREATE TABLE network_router_telemetry(router_id,received_at); CREATE TABLE network_ingest_events(router_id,received_at); CREATE TABLE nms_agent_registrations(id,agent_name,is_active,router_device_id); CREATE TABLE nms_ingest_events(agent_id,rejected_reason,received_at); INSERT INTO network_ingest_routers VALUES(1,'new',1,NULL,'2099-01-01'),(2,'retired',0,NULL,NULL); INSERT INTO nms_agent_registrations VALUES(1,'agent',1,1); INSERT INTO nms_ingest_events VALUES(1,'invalid','2099-01-01');",
  );
  const evidence = async () =>
    (await (await collectionEvidence(new Request(origin), { DB: db })).json()).profiles;
  let rows = await evidence();
  assert.equal(rows[0].collection_active, true);
  assert.equal(rows[0].last_ingest_at, null);
  assert.equal(rows[1].collection_active, false);
  assert.equal(rows[2].last_ingest_at, null);
  sql.exec(
    "INSERT INTO network_router_telemetry VALUES(1,'2026-11-26'); INSERT INTO network_ingest_events VALUES(1,'2026-11-27'); INSERT INTO nms_ingest_events VALUES(1,NULL,'2026-11-28');",
  );
  rows = await evidence();
  assert.equal(rows[0].last_ingest_at, "2026-11-27");
  assert.equal(rows[2].last_ingest_at, "2026-11-28");
  sql.exec("INSERT INTO nms_agent_registrations VALUES(2,'agent',1,2)");
  const mappedAgents = (await evidence()).filter(row => row.kind === "collector");
  assert.deepEqual(mappedAgents.map(row => [row.name,row.agent_name,row.router_device_id]), [["A","agent",1],["B","agent",2]]);
  assert.equal(new Set(mappedAgents.map(row => row.identity_key)).size,2);
  // Master/device pause gates the actual read policy and preserves saved feature choices.
  const policy = mocks["./collector-policy.server"], routersPolicy = mocks["./mikrotik-collection.server"];
  const defaults = policy.collectorControlDefaults(), controlKey = policy.collectorControlKey;
  assert.equal(await policy.collectionPermitted(db), true);
  const settings = (body) => admin({ op: "collection-settings", isp: tenant, ...body });
  assert.equal((await settings({ settings: defaults })).status, 400);
  assert.equal((await settings({ settings: defaults, expected: null, isp: "other" })).status, 403);
  assert.equal((await settings({ settings: defaults, expected: null, tenant_id: "other" })).status, 400);
  assert.equal((await settings({ settings: { ...defaults, primary_node_id: bootstrapId }, expected: null })).status, 409);
  assert.equal(await policy.collectionPermitted(db), true);
  const off = { ...defaults, enabled: false };
  const disabled = await settings({ settings: off, expected: null });
  assert.equal(disabled.status, 200, await disabled.clone().text());
  const offVersion = (await disabled.json()).version;
  const revisionFor = key => sql.prepare("SELECT value FROM settings WHERE key=?").get(policy.collectorPolicyRevisionKey(key))?.value;
  const offRevision = revisionFor(controlKey);
  assert.match(offRevision, /^[a-f0-9-]{36}$/);
  assert.equal(await policy.collectionPermitted(db), false);
  assert.equal((await evidence())[0].collection_active, false);
  assert.deepEqual(await routersPolicy.routerCollection(db, "telemetry", 1), mocks["./mikrotik-collection"].collectionPreset(false));
  assert.equal((await settings({ settings: defaults, expected: null })).status, 409);
  assert.equal(revisionFor(controlKey), offRevision, "failed CAS must not rotate the revision");
  assert.equal((await settings({ settings: defaults, expected: offVersion })).status, 200);
  assert.notEqual(revisionFor(controlKey), offRevision);
  const custom = { discovery: false, ping: true, graph: false, monitoring: true };
  sql.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run("network.mikrotik.collection.telemetry.1", JSON.stringify(custom));
  const deviceSwitch = (body) => admin({ op: "collection-device", kind: "telemetry", id: 1, isp: tenant, ...body });
  // A saved NULL is not the default ON, and evidence must agree with the ingest gate.
  for (const [kind, id] of [["telemetry", 1], ["collector", 1]]) {
    const key = policy.collectorDevicePrefix + kind + "." + id;
    sql.prepare("INSERT INTO settings(key,value) VALUES(?,NULL)").run(key);
    const row = (await evidence()).find(r => r.control_kind === kind && r.control_id === id);
    assert.equal(row.control_version, null);
    assert.equal(row.configured_enabled, false);
    assert.equal(row.collection_active, false);
    assert.equal(await policy.collectionPermitted(db, [[kind,id]]), false);
    sql.prepare("DELETE FROM settings WHERE key=?").run(key);
    assert.equal((await evidence()).find(r => r.control_kind === kind && r.control_id === id).configured_enabled, true);
  }
  assert.equal((await deviceSwitch({ enabled: false, expected: null })).status, 200);
  const devicePolicyKey=policy.collectorDevicePrefix+"telemetry.1";
  const deviceOffRevision=revisionFor(devicePolicyKey);
  assert.match(deviceOffRevision, /^[a-f0-9-]{36}$/);
  assert.equal((await evidence())[0].configured_enabled, false);
  assert.equal((await evidence())[0].last_ingest_at, "2026-11-27");
  assert.equal(await policy.collectionPermitted(db, [["telemetry", 1]]), false);
  assert.deepEqual(await routersPolicy.routerCollection(db, "telemetry", 1), mocks["./mikrotik-collection"].collectionPreset(false));
  assert.equal((await deviceSwitch({ enabled: true, expected: null })).status, 409);
  assert.equal(revisionFor(devicePolicyKey), deviceOffRevision);
  assert.equal((await deviceSwitch({ enabled: true, expected: "0" })).status, 200);
  assert.notEqual(revisionFor(devicePolicyKey), deviceOffRevision);
  assert.deepEqual(await routersPolicy.routerCollection(db, "telemetry", 1), custom);
  assert.equal((await deviceSwitch({ id: 2, enabled: true, expected: null })).status, 409);
  assert.equal(sql.prepare("SELECT value FROM settings WHERE key=?").get("network.mikrotik.collection.telemetry.1").value, JSON.stringify(custom));
  for (const broken of ["invalid", "{}", '{"enabled":true}', ...[
    { ...defaults, enabled: "yes" }, { ...defaults, extra: true },
    { ...defaults, primary_node_id: "not-a-uuid" },
    { ...defaults, primary_node_id: bootstrapId, backup_node_id: bootstrapId },
    { ...defaults, failover_enabled: true }, { ...defaults, offline_after_seconds: 59 },
  ].map(value => JSON.stringify(value))]) {
    sql.prepare("UPDATE settings SET value=? WHERE key=?").run(broken, controlKey);
    assert.equal(await policy.collectionPermitted(db), false);
    assert.equal((await policy.readCollectorControl(db)).enabled, false);
  }
  sql.prepare("UPDATE settings SET value=? WHERE key=?").run(JSON.stringify(defaults), controlKey);
  let foreign;
  try { foreign = await collectionEvidence(new Request(origin + "/?isp=other"), { DB: db }); } catch (e) { foreign = e; }
  assert.equal(foreign.status, 403);
  const localBoard = await (await hostAdmin(new Request(origin + "/?isp=all"), { DB: db })).json();
  const combined = async (scope = "all", refresh) => {
    try { return await hostAdmin(new Request(origin + "/?with=evidence&isp=" + scope), { DB: db, COLLECTOR_DASHBOARD_POLL_SECONDS: refresh }); }
    catch (e) { if (e instanceof Response) return e; throw e; }
  };
  const withEvidence = await combined("all", "45");
  assert.equal(withEvidence.headers.get("Cache-Control"), "private, no-store");
  const bundle = await withEvidence.json();
  assert.equal(bundle.evidence_status, "available");
  assert.deepEqual(bundle.evidence.profiles, await evidence());
  assert.equal(bundle.refresh_seconds, 45);
  assert.equal((await (await combined("all", "1")).json()).refresh_seconds, 30);
  assert.equal((await combined("other")).status, 403);
  assert.equal(Object.hasOwn(localBoard, "evidence"), false);
  assert.equal(localBoard.scope.multiTenant, false);
  assert.equal(localBoard.scope.options.length, 1);
  assert.equal(localBoard.health.enrollment_required, true);
  assert.equal(localBoard.control.automatic_handover_available, false);
  assert.equal(localBoard.control.selection_only, false);
  const primaryId = crypto.randomUUID(), backupId = crypto.randomUUID();
  for (const [id,name,key] of [[primaryId,"Primary","e".repeat(64)],[backupId,"Backup","f".repeat(64)]])
    sql.prepare("INSERT INTO collector_hosts(tenant_id,id,name,pop_id,enrollment_until,created_by,token_hash,capabilities) VALUES(?,?,?,1,0,1,?,'[\"inspector-snmp-read\"]')").run(tenant,id,name,await digest(key));
  const assigned = { ...defaults, primary_node_id: primaryId, backup_node_id: backupId, failover_enabled: true };
  // The assignment guard must match runtime capability selection: scalar and
  // object JSON are not capabilities arrays, even if they contain the name.
  for (const invalidCaps of ['"inspector-snmp-read"', '{"cap":"inspector-snmp-read"}', 'invalid', '[]']) {
    sql.prepare("UPDATE collector_hosts SET capabilities=? WHERE id=?").run(invalidCaps, backupId);
    assert.equal((await settings({settings:assigned,expected:JSON.stringify(defaults)})).status,409);
    assert.equal(sql.prepare("SELECT value FROM settings WHERE key=?").get(controlKey).value,JSON.stringify(defaults));
  }
  sql.prepare("UPDATE collector_hosts SET capabilities=? WHERE id=?").run(JSON.stringify(["inspector-snmp-read"]), backupId);
  const assignment = await settings({settings:assigned,expected:JSON.stringify(defaults)});
  assert.equal(assignment.status,200);
  const assignedVersion = (await assignment.json()).version;
  const nodeSync = async (id,key) => (await call(hostMachine,{node:id,op:"config-sync"},key)).json();
  sql.prepare("UPDATE collector_hosts SET last_seen_at=CURRENT_TIMESTAMP WHERE id IN (?,?)").run(primaryId,backupId);
  assert.deepEqual((await nodeSync(primaryId,"e".repeat(64))).read_only_snmp,
    {role:"primary",selected:true,failover_enabled:true,offline_after_seconds:180});
  assert.equal((await nodeSync(backupId,"f".repeat(64))).read_only_snmp.selected,false);
  sql.prepare("UPDATE collector_hosts SET last_seen_at=datetime('now','-4 minutes') WHERE id=?").run(primaryId);
  assert.deepEqual((await nodeSync(backupId,"f".repeat(64))).read_only_snmp,
    {role:"standby",selected:true,failover_enabled:true,offline_after_seconds:180});
  sql.prepare("UPDATE collector_hosts SET last_seen_at=CURRENT_TIMESTAMP WHERE id=?").run(primaryId);
  assert.equal((await nodeSync(primaryId,"e".repeat(64))).read_only_snmp.selected,true);

  sql.prepare("UPDATE collector_hosts SET capabilities='[]' WHERE id=?").run(primaryId);
  const pausedAssigned = await settings({settings:{...assigned,enabled:false},expected:assignedVersion});
  assert.equal(pausedAssigned.status,200); // pausing remains possible after a worker stops
  sql.prepare("UPDATE collector_hosts SET enabled=0,token_hash=NULL WHERE id=?").run(primaryId);
  const pausedVersion = (await pausedAssigned.json()).version;
  assert.equal((await settings({settings:{...assigned,enabled:false},expected:pausedVersion})).status,200);
  // First-boot provisioning uses the validated network while keeping secrets private.
  const guideCode = ts.transpileModule(read("app/components/CollectorSetupGuide.tsx"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const guideModule = {exports:{}};
  Function("module","exports","require",guideCode)(guideModule,guideModule.exports,id => id === "../lib/use-ui-language" ? {} : require(id));
  const cloud = guideModule.exports.cloudConfig(origin,"a".repeat(64),"b".repeat(64),null,
    {id:primaryId,enrollment:"c".repeat(64),installer_sha256:"d".repeat(64)},["10.22.0.0/24"]);
  const files = JSON.parse(cloud.split("\n").find(line => line.startsWith("write_files: ")).slice(13));
  const localPolicy = files.find(file => file.path === "/etc/jupiter-collector-node/policy.json");
  assert.deepEqual(JSON.parse(localPolicy.content),{diagnostic_networks:["10.22.0.0/24"],slots:[],allow_public_snmp_v3:false});
  assert.equal(localPolicy.owner,"root:root");assert.equal(localPolicy.permissions,"0644");
  assert.ok(!localPolicy.content.includes("c".repeat(64)));
  assert.ok(files.filter(file => file.path !== localPolicy.path).every(file => file.permissions === "0600"));
  const dbId = crypto.randomUUID(),
    day = "2026-12-01",
    secret = "9".repeat(64),
    encrypted = "isolated ciphertext";
  const folder = "host-vault-v1/" + dbId + "/" + day + "/";
  const manifest = JSON.stringify({
    format: "host-vault-v1",
    database: dbId,
    day,
    ciphertext_sha256: await digest(encrypted),
  });
  const objects = new Map([
    [folder + "database.sql.age", encrypted],
    [folder + "receipt.json", manifest],
    [folder + "verified.sha256", await digest(manifest)],
  ]);
  const vaultEnv = {
    DB: db,
    COLLECTOR_VAULT_DATABASE_ID: dbId,
    BACKUPS: {
      get: async (k) => {
        const text = objects.get(k);
        return text === undefined ? null : { size: text.length, text: async () => text, body: text };
      },
    },
  };
  async function download() {
    const request = new Request(origin + "/api/collector/hosts", {
      method: "POST",
      headers: { Origin: origin },
      body: new URLSearchParams({ ticket: secret }),
    });
    try {
      return await hostAdmin(request, vaultEnv);
    } catch (e) {
      if (e instanceof Response) return e;
      throw e;
    }
  }
  const issueTicket = async (binding) =>
    sql
      .prepare("INSERT INTO collector_vault_downloads VALUES(?,?,?,?,?,?)")
      .run(await digest(secret), "owner_standalone", actor.staffId, binding, day, Date.now() + 60000);
  await issueTicket(await digest(session));
  assert.equal((await download()).status, 403);
  boundTenant = "owner_standalone";
  const saved = actor;
  actor = { ...actor, staffId: 2 };
  assert.equal((await download()).status, 403);
  actor = saved;
  const archive = await download();
  assert.equal(archive.status, 200);
  assert.equal(await archive.text(), encrypted);
  assert.equal(archive.headers.get("X-Content-SHA256"), await digest(encrypted));
  assert.equal((await download()).status, 403);
  await issueTicket(await digest("another-session"));
  assert.equal((await download()).status, 403);
  sql.exec("DELETE FROM collector_vault_downloads");
  await issueTicket(await digest(session));
  objects.set(folder + "verified.sha256", "0".repeat(64));
  assert.equal((await download()).status, 409);
  console.log(
    "PASS renewable enrollment, tenant/POP isolation, session/action-bound UV, busy heartbeat, single claim, ACK replay, revocation, immutable audit, one-time verified vault downloads and ingest evidence.",
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
