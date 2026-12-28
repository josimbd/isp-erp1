import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { DatabaseSync } from "node:sqlite";

// Execute the real route and policy SQL with isolated credentials and SQLite.
const policy = new Function(stripTypeScriptTypes(readFileSync("app/lib/collector-policy.server.ts", "utf8"))
  .replace(/^export /gm, "") + "\nreturn {collectionPermitted,collectionDeviceSql,collectorControlDefaults};")();
const db = new DatabaseSync(":memory:");
db.exec(`
  CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
  CREATE TABLE nms_agent_registrations(id INTEGER PRIMARY KEY,token_hash TEXT,is_active INTEGER);
  CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name TEXT,management_host TEXT,ip_address TEXT,device_type TEXT,type TEXT,status TEXT,mikrotik_router_id INTEGER);
  CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER);
  INSERT INTO erp_mikrotik_routers VALUES(10,1);
  CREATE TABLE nms_agent_device_map(agent_id INTEGER,device_id INTEGER);
  CREATE TABLE nms_device_settings(device_id INTEGER PRIMARY KEY,snmp_port INTEGER,snmp_version TEXT,
    snmp_credential_ciphertext TEXT,connection_mode TEXT,polling_enabled INTEGER);
  INSERT INTO network_devices(id,name,management_host,ip_address) VALUES
    (1,'router one','192.0.2.1',NULL),(2,'switch two','192.0.2.2',NULL),
    (3,'other agent','192.0.2.3',NULL),(4,'paused device','192.0.2.4',NULL),
    (5,'direct transport','192.0.2.5',NULL),(6,'unconfigured secret','192.0.2.6',NULL),
    (7,'invalid host','not/a/host',NULL),(8,'invalid secret','192.0.2.8',NULL);
  UPDATE network_devices SET device_type='router',mikrotik_router_id=10 WHERE id=1;
  UPDATE network_devices SET device_type='switch',status='online' WHERE id=2;
  INSERT INTO nms_device_settings VALUES
    (1,161,'v2c','fixture-one','outbound_agent',1),(2,1161,'v3','fixture-two','outbound_agent',1),
    (3,161,'v2c','fixture-three','outbound_agent',1),(4,161,'v2c','fixture-four','outbound_agent',0),
    (5,161,'v2c','fixture-five','direct_snmp',1),(6,161,'v2c',NULL,'outbound_agent',1),
    (7,161,'v2c','fixture-seven','outbound_agent',1),(8,161,'v2c','bad-ciphertext','outbound_agent',1);
  INSERT INTO nms_agent_device_map VALUES(1,1),(1,2),(1,4),(1,5),(1,6),(1,7),(1,8),(2,3);
`);
const hash = value => createHash("sha256").update(value).digest("hex");
const tokenOne = "a".repeat(64), tokenTwo = "b".repeat(64), inactiveToken = "c".repeat(64);
for (const [id, token, active] of [[1, tokenOne, 1], [2, tokenTwo, 1], [3, inactiveToken, 0]])
  db.prepare("INSERT INTO nms_agent_registrations VALUES(?,?,?)").run(id, hash(token), active);
const queries = [], decryptions = [], delegations = [];
const DB = {
  prepare(sql) {
    return { bind(...params) {
      queries.push(sql);
      const stmt = db.prepare(sql);
      return { first: async () => stmt.get(...params), all: async () => ({ results: stmt.all(...params) }) };
    } };
  },
};
const source = stripTypeScriptTypes(readFileSync("app/routes/api.nms.agent-config.tsx", "utf8"))
  .replace(/^import .*$/gm, "").replace(/^export /gm, "")
  .replace('const {billPreferences}=await import("../lib/billing-portal.server");', "const billPreferences=testBillPreferences;");
const { loader } = new Function("digestHex", "decryptNmsSnmpCredential", "oracleSyncMachine", "oracleRouterMachine",
  "collectionPermitted", "collectionDeviceSql", "testBillPreferences", source + "\nreturn {loader};")(
  hash,
  async ciphertext => {
    decryptions.push(ciphertext);
    if (ciphertext === "bad-ciphertext") throw new Error("Invalid fixture ciphertext");
    return { fixture: ciphertext };
  },
  async request => { delegations.push(["oracle", request.url]); return Response.json({ delegated: "oracle" }); },
  async request => { delegations.push(["oracle-router", request.url]); return Response.json({ delegated: "oracle-router" }); },
  policy.collectionPermitted, policy.collectionDeviceSql, async () => ({ redirect: false, tenant: "fixture" }),
);
const request = (token = tokenOne, query = "", method = "GET") => loader({
  request: new Request("https://fixture.invalid/api/nms/agent-config" + query, {
    method, headers: token === null ? {} : { Authorization: "Bearer " + token },
  }), context: { cloudflare: { env: { DB } } },
});
const set = (key, value) => db.prepare("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
const remove = key => db.prepare("DELETE FROM settings WHERE key=?").run(key);
const ids = body => body.devices.map(device => device.device_id);
const controlKey = "network.collector.control.v1";

for (const token of [null, "invalid", "d".repeat(64), inactiveToken]) {
  queries.length = 0; decryptions.length = 0;
  assert.equal((await request(token)).status, 401);
  assert.equal(decryptions.length, 0, "unauthorized agent cannot obtain credentials");
  assert.ok(queries.every(sql => sql.includes("token_hash=?")), "reject before collection or device lookup");
}
assert.equal((await request(tokenOne, "", "POST")).status, 405);
let body = await (await request()).json();
assert.deepEqual(ids(body), [1, 2], "default policy preserves active assigned outbound devices only");
assert.equal(body.devices[1].port, 1161);
assert.equal(body.devices[1].version, "v3");
assert.deepEqual(ids(await (await request(tokenTwo)).json()), [3], "agent cannot receive another agent's inventory");
db.exec("UPDATE erp_mikrotik_routers SET is_active=0 WHERE id=10");
assert.deepEqual(ids(await (await request()).json()), [2], "inactive router credentials are never distributed");
db.exec("UPDATE erp_mikrotik_routers SET is_active=1 WHERE id=10");
for(const status of [" inactive ","ARCHIVED","disabled","retired"]){
 db.prepare("UPDATE network_devices SET status=? WHERE id=2").run(status);
 assert.deepEqual(ids(await (await request()).json()), [1], "inactive switch is excluded");
}
db.exec("UPDATE network_devices SET status='offline' WHERE id=2");
assert.deepEqual(ids(await (await request()).json()), [1,2], "offline is not inactive: polling can recover");
assert.equal(db.prepare("SELECT snmp_credential_ciphertext FROM nms_device_settings WHERE device_id=1").get().snmp_credential_ciphertext,"fixture-one");


set(controlKey, JSON.stringify({ ...policy.collectorControlDefaults(), enabled: false }));
decryptions.length = 0;
assert.deepEqual(await (await request()).json(), { success: true, devices: [], paused: true });
assert.equal(decryptions.length, 0, "master OFF returns no SNMP credentials");
assert.deepEqual(await (await request(tokenOne, "?view=expired-pppoe-policy")).json(), { success: true, policy: null },
  "collection OFF preserves the independent billing-policy control channel");
for (const malformed of ["not-json", "{}", JSON.stringify({ ...policy.collectorControlDefaults(), offline_after_seconds: 0 })]) {
  set(controlKey, malformed);
  assert.equal((await (await request()).json()).paused, true, "malformed stored policy fails closed");
}
remove(controlKey);
set("network.collector.device.collector.1", "0");
assert.equal((await (await request()).json()).paused, true);
assert.deepEqual(ids(await (await request(tokenTwo)).json()), [3], "one collector pause does not affect another agent");
remove("network.collector.device.collector.1");
set("network.collector.device.device.2", "0");
assert.deepEqual(ids(await (await request()).json()), [1], "device OFF removes only that device from config");
set("network.collector.device.device.1", "invalid");
assert.deepEqual(ids(await (await request()).json()), [], "malformed device switch fails closed");
set("network.collector.device.device.1", "1");
set("network.collector.device.device.2", "1");
assert.deepEqual(ids(await (await request()).json()), [1, 2], "resume retains original assignments and encrypted settings");
assert.equal(db.prepare("SELECT snmp_credential_ciphertext FROM nms_device_settings WHERE device_id=2").get().snmp_credential_ciphertext, "fixture-two");

// Oracle bootstrap/manifests keep their separate authentication and existing protocols.
queries.length = 0;
for (const collector of ["oracle", "oracle-router"])
  assert.deepEqual(await (await request(null, "?collector=" + collector)).json(), { delegated: collector });
assert.equal(queries.length, 0);
assert.equal(delegations.length, 2);
db.close();
console.log("PASS NMS agent config: real SQLite pause filtering, auth-before-inventory, assignment isolation, credential preservation, Oracle and billing control compatibility");
