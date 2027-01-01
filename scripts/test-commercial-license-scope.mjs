// Real licence issue, activation, gate, module and client-limit code. Two in-memory databases
// and an in-process authority: no network, production data or credentials.
import assert from "node:assert/strict";
import {createHash, randomBytes} from "node:crypto";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {buildSync} from "esbuild";

const bundle = buildSync({stdin:{contents:`
  export {commercialGate,requireLicensedAction} from "./app/lib/commercial-license.server";
  export {moduleAccess,moduleGate} from "./app/lib/module-access.server";
  export * from "./app/lib/commercial-license-scope.server";
  export {moduleKeys} from "./app/config/modules.registry";`, resolveDir:process.cwd(), loader:"ts"},
  bundle:true, write:false, format:"esm", platform:"node"}).outputFiles[0].text;
const lib = await import("data:text/javascript;base64," + Buffer.from(bundle).toString("base64"));
const {commercialGate, requireLicensedAction, moduleAccess, moduleGate, moduleKeys} = lib;

const {authority} = JSON.parse(readFileSync("app/config/license-authority.json", "utf8"));
const secret = () => randomBytes(32).toString("hex");
const d1 = sqlite => {
  const prepare = (sql, args = []) => ({
    bind: (...next) => prepare(sql, next),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    all: async () => ({results: sqlite.prepare(sql).all(...args)}),
    run: async () => ({meta: sqlite.prepare(sql).run(...args)}),
  });
  return {prepare, async batch(list) {
    sqlite.exec("BEGIN");
    try { const out = []; for (const s of list) out.push(await s.run()); sqlite.exec("COMMIT"); return out; }
    catch (error) { sqlite.exec("ROLLBACK"); throw error; }
  }};
};
const registry = new DatabaseSync(":memory:"), isp = new DatabaseSync(":memory:"), copy = new DatabaseSync(":memory:");
for (const file of ["2026-12-12-commercial-licenses", "2026-12-31-commercial-license-scopes"])
  registry.exec(readFileSync("migrations/" + file + ".sql", "utf8"));
for (const db of [isp, copy]) db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at TEXT);
  CREATE TABLE tenant_installation_state(tenant_id TEXT); INSERT INTO tenant_installation_state VALUES('isp-one');
  CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,status TEXT,billing_status TEXT,archived_at TEXT)`);

const domain = "isp.example.test", origin = "https://" + domain, licenseKey = "JOS-" + randomBytes(32).toString("base64url");
registry.prepare("INSERT INTO commercial_licenses(domain,id,customer_name,key_hash,expiry_date,status,revision) VALUES(?,?,'Fixture',?,'2099-01-01','active',?)")
  .run(domain, crypto.randomUUID(), createHash("sha256").update(licenseKey).digest("hex"), crypto.randomUUID());
const master = {DB:d1(registry), MASTER_INSTALLATION:"true", STAFF_WEBAUTHN_ORIGIN:authority, PAYMENT_POLICY_MODE:"owner_standalone", LICENSE_SIGNING_SECRET:secret()};
const client = {DB:d1(isp), ERP_INSTALL_ORIGIN:origin, PAYMENT_POLICY_MODE:"owner_standalone", PAYMENT_POLICY_TENANT_ID:"isp-one", LICENSE_STORAGE_SECRET:secret()};
const bind = (tenant, modules, limit) => registry.prepare(`INSERT INTO commercial_license_scopes(domain,tenant_id,modules_json,client_limit) VALUES(?,?,?,?)
  ON CONFLICT(domain) DO UPDATE SET tenant_id=excluded.tenant_id,modules_json=excluded.modules_json,client_limit=excluded.client_limit`)
  .run(domain, tenant, modules && JSON.stringify(modules), limit);

let clock = Date.now(), checks = 0, reachable = true;
Date.now = () => clock;
globalThis.fetch = async (url, init) => {
  assert.equal(url, authority + "/api/license/verify");
  checks++;
  if (!reachable) throw Error("offline");
  return commercialGate(master, new Request(url, init));
};
const open = (path = "/", env = client, site = origin) => commercialGate(env, new Request(site + path));
const activate = (env = client, site = origin) => commercialGate(env, new Request(site + "/api/license/activate", {
  method:"POST", headers:{"Content-Type":"application/json", Origin:site}, body:JSON.stringify({licenseKey})}));
const later = seconds => { clock += seconds * 1000; };
const stored = db => db.prepare("SELECT count(*) n FROM settings").get().n;

// A copy cannot run on another domain or for another tenant, with a real key or without one.
for (const [env, site] of [[client, origin], [{...client, DB:d1(copy), ERP_INSTALL_ORIGIN:"https://copied.example.test"}, "https://copied.example.test"]]) {
  const page = await open("/customers", env, site);
  assert.equal(page.status, 403);
  assert.match(await page.text(), /Unlicensed Domain[\s\S]+Activation Required[\s\S]+Enter License Key/);
  assert.equal((await open("/api/customers", env, site)).headers.get("X-ERP-License"), "locked");
}
assert.equal((await activate({...client, DB:d1(copy), ERP_INSTALL_ORIGIN:"https://copied.example.test"}, "https://copied.example.test")).status, 403);
bind("isp-two", null, null);
assert.equal((await activate()).status, 403, "another tenant's licence");
assert.deepEqual([stored(isp), stored(copy)], [0, 0]);
bind("isp-one", null, null);
assert.equal((await activate()).status, 200);
assert.equal(await open(), null);
console.log("PASS licence bound to one domain and one tenant");

// All modules and no limit: nothing extra is read and nothing changes.
assert.equal(await moduleGate(client, "/hrm"), null);
assert.deepEqual(await lib.clientLimit(client), {full:null, guard:[]});
const allowed = moduleKeys.filter(key => !["hrm", "vas", "payments"].includes(key));
bind("isp-one", allowed, 2);
later(50);
assert.equal(await open(), null);
for (const path of ["/hrm", "/api/hrm/attendance", "/hrm.data", "/modules/vas", "/API/HRM", "/api/bkash/callback"])
  assert.equal((await moduleGate(client, path))?.status, 403, path);
for (const path of ["/", "/customers", "/api/customers", "/billing", "/login", "/modules/settings"]) assert.equal(await moduleGate(client, path), null, path);
let access = await moduleAccess(client);
assert.deepEqual(moduleKeys.filter(key => !access.has(key)).sort(), ["hrm", "payments", "vas"]);
assert.deepEqual([["hrm", "attendance.view"], ["customers", "customers.view"], ["payments", "bkash.manage"]].map(p => access.permissionAllowed(...p)), [false, true, false]);
assert.deepEqual([access.capabilityAllowed("hrm.export"), access.capabilityAllowed("billing.export")], [false, true]);
// The central registry and the licence must both allow a module.
const central = new DatabaseSync(":memory:");
central.exec(`CREATE TABLE saas_enterprise_controls(tenant_id,control_key,policy);
  CREATE TABLE saas_module_grants(tenant_id,module_key,enabled); CREATE TABLE saas_tenants(tenant_id,state); CREATE TABLE saas_licenses(tenant_id,starts_at_ms,expires_at_ms);
  INSERT INTO saas_tenants VALUES('isp-one','active'); INSERT INTO saas_licenses VALUES('isp-one',0,NULL);
  INSERT INTO saas_module_grants VALUES('isp-one','dashboard',1),('isp-one','billing',1),('isp-one','hrm',1),('isp-one','clients',0)`);
const policyDb = d1(central), prepare = policyDb.prepare;
policyDb.prepare = sql => /saas_enterprise_controls|saas_module_grants/.test(sql) ? prepare(sql) : {bind() { return this; }, all:async () => ({results:[]}), first:async () => null};
access = await moduleAccess({...client, PAYMENT_POLICY_MODE:"central_managed", PAYMENT_POLICY_DB:policyDb});
assert.deepEqual(["dashboard", "billing", "hrm", "clients"].map(access.has), [true, true, false, false]);
console.log("PASS licence modules on pages, APIs and permissions, alone and with the central registry");

// Existing clients are never touched. Only the write that would pass the limit is refused.
const add = async (name, status = "active") => client.DB.batch([
  client.DB.prepare("INSERT INTO customers(name,status) VALUES(?,?)").bind(name, status), ...(await lib.clientLimit(client)).guard]);
const full = async () => (await lib.clientLimit(client)).full;
const names = () => isp.prepare("SELECT name FROM customers ORDER BY id").all().map(row => row.name);
isp.exec("INSERT INTO customers(name,status,billing_status,archived_at) VALUES('left','LEFT ',NULL,NULL),('left bill','active','Left',NULL),('archived','active',NULL,'2026-01-01')");
await add("one");
assert.equal(await full(), null);
await add("two");
assert.match(await full(), /allows 2 clients[\s\S]+ক্লায়েন্ট/u);
const failure = await add("three").then(() => null, error => error);
assert.match(lib.clientLimitFailure(client, failure), /allows 2 clients/);
assert.equal(lib.clientLimitFailure(client, Error("UNIQUE constraint failed")), null);
assert.deepEqual(names(), ["left", "left bill", "archived", "one", "two"]);
await add("moved away", "left");
isp.exec("UPDATE customers SET name='renamed' WHERE name='one'");
bind("isp-one", allowed, 1);
later(50);
assert.equal(await open(), null, "a lower limit never locks the ISP");
assert.equal(names().length, 6);
assert.match(await full(), /allows 1 clients/);
await assert.rejects(add("four"));
await add("also left", "left");
bind("isp-one", allowed, 3);
later(50);
assert.equal(await open(), null);
await add("four");
console.log("PASS client limit: active clients only, atomic refusal, data kept, new limit applies by itself");

// Suspension locks. Reactivation by the Master Admin opens the same data without a new key.
const before = names();
registry.exec("UPDATE commercial_licenses SET status='suspended'");
assert.equal((await requireLicensedAction(client, new Request(origin + "/api/payments"))).status, 403);
assert.equal((await open()).status, 403);
registry.exec("UPDATE commercial_licenses SET status='active'");
later(31);
assert.equal(await open(), null);
registry.exec("UPDATE commercial_licenses SET expiry_date='2020-01-01'");
later(50);
assert.equal((await open()).status, 403);
registry.exec("UPDATE commercial_licenses SET expiry_date='2099-01-01'");
later(31);
assert.equal(await open(), null);
bind("isp-two", null, null);
later(50);
assert.equal((await open()).status, 403, "a licence moved to another tenant");
bind("isp-one", null, null);
later(31);
assert.equal(await open(), null);
assert.equal(await moduleGate(client, "/hrm"), null);
assert.deepEqual(names(), before);
// The authority down: a signed lease lasts 90 seconds, then the installation locks.
reachable = false;
later(50);
assert.equal(await open(), null);
later(50);
assert.equal((await open()).status, 403);
reachable = true;
assert.equal(await open(), null);
console.log("PASS suspend, expiry and authority outage lock access; reactivation reopens the same data without a key");

// The owner's own ERP is never locked or limited, even when signing is not configured.
const count = checks;
lib.rememberLicenseScope(authority, {tenantId:"isp-one", expiryDate:"2020-01-01", modules:["dashboard"], clientLimit:1});
for (const env of [master, {...master, LICENSE_SIGNING_SECRET:undefined}]) {
  assert.equal(await commercialGate(env, new Request(authority + "/customers")), null);
  assert.equal(await requireLicensedAction(env, new Request(authority + "/api/payments")), null);
  assert.equal(await moduleGate(env, "/hrm"), null);
  assert.deepEqual(await lib.clientLimit(env), {full:null, guard:[]});
}
assert.equal(checks, count);
// Claims: an older authority sends none, a newer one may name an unknown module, a malformed one is refused.
const none = {tenantId:null, expiryDate:null, modules:null, clientLimit:null};
assert.deepEqual(lib.readLicenseClaim(undefined), none);
const claim = {tenant_id:"isp-one", expiry_date:"2099-01-01", module_flags:["dashboard", "future"], client_limit:5};
assert.deepEqual(lib.readLicenseClaim(claim), {tenantId:"isp-one", expiryDate:"2099-01-01", modules:["dashboard"], clientLimit:5});
for (const bad of [null, 5, {}, {...claim, tenant_id:"No Good"}, {...claim, expiry_date:"soon"}, {...claim, module_flags:"all"}, {...claim, module_flags:[1]},
  {...claim, client_limit:0}, {...claim, client_limit:"5"}, {...claim, client_limit:undefined}]) assert.throws(() => lib.readLicenseClaim(bad), /Invalid license scope/, JSON.stringify(bad));
console.log("PASS owner installation exempt, older and newer claims, malformed claims refused");
for (const db of [registry, isp, copy, central]) db.close();
