// Real registry, authorization helpers, migration and in-memory SQLite transactions.
// No production data, network requests or network credentials are involved.
import assert from "node:assert/strict";
import {randomBytes, createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

const read = file => readFileSync(file, "utf8");
const loaded = new Map();
function load(file) {
  if (loaded.has(file)) return loaded.get(file);
  if (file.endsWith(".json")) return JSON.parse(read(file));
  const out = {};
  loaded.set(file, out);
  const js = ts.transpileModule(read(file), {compilerOptions: {
    module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022, esModuleInterop:true,
  }}).outputText;
  new Function("exports", "require", js)(out, id => {
    assert.ok(id.startsWith("."), "Only local modules may be loaded");
    return load(resolve(dirname(file), id.endsWith(".json") ? id : id + ".ts"));
  });
  return out;
}
const {canManageLicenses, manageLicenses, readLicense} = load(resolve("app/lib/commercial-license-registry.server.ts"));
const {authority} = JSON.parse(read("app/config/license-authority.json"));
const migration = read("migrations/2026-12-12-commercial-licenses.sql");
const limitsMigration = read("migrations/2026-12-31-commercial-license-scopes.sql");
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
 CREATE TABLE staff(id INTEGER PRIMARY KEY, name TEXT, email TEXT, is_active INTEGER, role TEXT);
 CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY, login_enabled INTEGER, revoked_after_ms INTEGER);
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER, action TEXT, module TEXT, entity_type TEXT, entity_id TEXT, before_json TEXT, after_json TEXT);
 CREATE TABLE pops(id INTEGER PRIMARY KEY); INSERT INTO pops VALUES(12);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT);
 CREATE TABLE roles(id INTEGER PRIMARY KEY,is_active INTEGER);
 CREATE TABLE role_permissions(role_id,permission_id,allowed);
 CREATE TABLE staff_role_assignments(staff_id,role_id);
 CREATE TABLE hrm_staff_permission_overrides(staff_id,permission_id,allowed);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER, branch_id INTEGER, pop_id INTEGER);
 INSERT INTO staff VALUES(1,'Owner','owner@example.invalid',1,'super_admin'),(2,'Admin','admin@example.invalid',1,'admin');
 INSERT INTO hrm_staff_account_controls VALUES(1,1,0);
 INSERT INTO roles VALUES(1,1); INSERT INTO permissions VALUES(1,'customers.view');
 INSERT INTO role_permissions VALUES(1,1,1); INSERT INTO staff_role_assignments VALUES(1,1),(2,1);
 CREATE TABLE staff_geo_active_sessions(session_digest TEXT PRIMARY KEY,staff_id INTEGER,last_verified_ms INTEGER);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT);
 INSERT INTO customers VALUES(1,'Unchanged');
`);
sqlite.exec(read("migrations/2026-12-02-direct-pop-scopes.sql"));
sqlite.exec(read("migrations/2026-11-29-staff-session-d1-authority.sql"));
sqlite.exec(migration);
const randomHex = () => randomBytes(32).toString("hex");
const sha = value => createHash("sha256").update(value).digest("hex");
const owner = randomHex(), admin = randomHex();
for (const [id, token] of [[1, owner],[2, admin]]) {
  const now = Date.now();
  sqlite.prepare("INSERT INTO staff_auth_session_records VALUES('owner_standalone',?,?,?,?,?,0,0,NULL)")
    .run(sha(token), id, now, now, now+600_000);
}
let beforeBatch;
const statement = (sql, args = []) => ({
  bind: (...params) => statement(sql, params),
  first: async () => sqlite.prepare(sql).get(...args) ?? null,
  all: async () => ({results:sqlite.prepare(sql).all(...args)}),
  run: async () => ({meta:sqlite.prepare(sql).run(...args)}),
});
const env = {
  PAYMENT_POLICY_MODE:"owner_standalone", STAFF_SESSION_D1_MODE:"authoritative",
  STAFF_WEBAUTHN_ORIGIN:authority, MASTER_INSTALLATION:"true",
  LICENSE_SIGNING_SECRET:randomHex(),
  DB:{prepare:statement, async batch(queries) {
    beforeBatch?.();
    beforeBatch = null;
    sqlite.exec("BEGIN");
    try {
      const results = [];
      for (const query of queries) results.push(await query.run());
      sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  }},
};
const route = "/api/license/manage";
const request = (data, {site=authority, token=owner, origin=site, method=data?"POST":"GET", query="", type="application/json"} = {}) =>
  new Request(site+route+query, {
    method, headers:{Cookie:"jupiter_session="+token, "Content-Type":type, ...(origin?{Origin:origin}:{})},
    body: data ? JSON.stringify(data) : undefined,
  });
async function api(status, data, options, overrides) {
  const result = await manageLicenses({...env, ...overrides}, request(data, options));
  const body = await result.json();
  assert.equal(result.status,status,body.error ?? "Unexpected HTTP response");
  assert.match(result.headers.get("Cache-Control"), /no-store/);
  assert.equal(body.success,status===200);
  if (!body.success) assert.deepEqual(Object.keys(body).sort(),["error","success"]);
  return body;
}
const domain = "isp.example.test";
const create = {action:"create", domain, customerName:"পরীক্ষা আইএসপি", expiryDate:"2032-02-29", status:"active"};
const site = "https://" + domain;
await api(401, null, {token:randomHex()});
await api(403, null, {token:admin});
await api(403, create, {token:admin});
await api(403, create, {origin:site});
await api(403, create, {origin:null});
await api(404, create, {site});
await api(404, null, {}, {MASTER_INSTALLATION:"false"});
await api(404, create, {}, {STAFF_WEBAUTHN_ORIGIN:site});
await api(405, create, {method:"PUT"});
await api(415, create, {type:"text/plain"});
await api(400, create, {query:"?domain=unexpected"});
await api(400, null, {query:"?key=unexpected"});
await api(503, create, {}, {LICENSE_SIGNING_SECRET:""});
const actor = {staffId:1,role:"super_admin",permissions:["*"]};
assert.equal(await canManageLicenses(env, request(), actor), true);
assert.equal(await canManageLicenses({...env,PAYMENT_POLICY_MODE:"central_managed"}, request(), actor), false);
sqlite.exec("INSERT INTO staff_branch_scopes VALUES(1,1,NULL)");
await api(403, create);
sqlite.exec("DELETE FROM staff_branch_scopes; INSERT INTO staff_direct_pop_scopes(staff_id,pop_id) VALUES(1,12)");
await api(403);
sqlite.exec("DELETE FROM staff_direct_pop_scopes");
for (const bad of [
  {domain:"*.example.test"},{domain:"example.test/path"},{domain:"customer:pass@foo.example.test"},
  {domain:"https://invalid.test"},{domain:"192.0.2.5"},{domain:new URL(authority).hostname},
  {expiryDate:"2031-02-29"},{expiryDate:"2030-04-31"},{status:"paid"},
  {customerName:" "},{customerName:"a".repeat(5000)},{customerName:"bad\nname"},
  {licenseKey:"injected"},{revision:crypto.randomUUID()},{action:"rotate"},{action:"delete"},
]) await api(400,{...create,...bad});
const empty = await api(200);
assert.deepEqual(empty.licenses,[]);
assert.equal(empty.limitsReady,false,"limits wait for their own migration");
const tenantId = "isp-example", limits = {tenantId, modules:["clients","dashboard","billing"], clientLimit:300};
await api(503,{...create,...limits});
console.log("PASS master origin, Super Admin, scope, CSRF, signing and input checks");

const issued = await api(200, {...create,domain:domain.toUpperCase()});
assert.match(issued.licenseKey, /^JOS-[A-Za-z0-9_-]{43}$/);
assert.equal(Buffer.from(issued.licenseKey.slice(4),"base64url").length, 32);
assert.equal(issued.license.domain, domain);
assert.equal(issued.license.customerName, create.customerName);
const noLimits = {tenantId:null, modules:null, clientLimit:null};
assert.deepEqual(Object.keys(issued.license).sort(), ["clientLimit","customerName","domain","expiryDate","modules","revision","status","tenantId"]);
assert.deepEqual({...issued.license,...noLimits},issued.license);
const digest = sha(issued.licenseKey);
sqlite.exec(migration); // safe re-application, including issued keys
const dbRow = () => sqlite.prepare("SELECT * FROM commercial_licenses WHERE domain=?").get(domain);
const audit = () => sqlite.prepare("SELECT * FROM erp_audit_logs").all();
assert.equal(dbRow().key_hash,digest);
assert.equal(JSON.stringify(dbRow()).includes(issued.licenseKey),false);
assert.deepEqual(await readLicense(env,domain), {
  keyHash:digest,status:"active",expiresAt:Date.parse("2032-02-29T18:00:00.000Z"),
  scope:{...noLimits,expiryDate:"2032-02-29"},
});
assert.equal(await readLicense({...env,MASTER_INSTALLATION:"false"},domain),null);
assert.equal(await readLicense(env,"wrong.example.test"),null);
await api(409,create);
assert.deepEqual((await api(200)).licenses,[issued.license]);
assert.equal(audit().length,1,"duplicate attempts log no successful write");
const suspend = {action:"update",...issued.license,status:"suspended"};
const suspended = await api(200,suspend);
assert.equal(suspended.licenseKey,undefined);
assert.equal((await readLicense(env,domain)).status,"suspended");
assert.equal(dbRow().key_hash,digest);
await api(409,suspend);
await api(409,{...suspend,domain:"a.example.test"});
await api(400,{action:"rotate",...suspended.license,status:"active"});
const rotate = {action:"rotate",domain,revision:suspended.license.revision};
await api(503,rotate,{}, {LICENSE_SIGNING_SECRET:"short"});
const rotated = await api(200,rotate);
assert.notEqual(rotated.licenseKey,issued.licenseKey);
assert.equal(dbRow().key_hash,sha(rotated.licenseKey));
assert.equal(rotated.license.status,"suspended");
const renewed = await api(200,{...rotated.license,action:"update",status:"active",expiryDate:"2032-05-01"});
assert.equal((await readLicense(env,domain)).status,"active");
assert.notEqual(renewed.license.revision,rotated.license.revision);
assert.equal(dbRow().key_hash,sha(rotated.licenseKey));
assert.deepEqual(audit().map(row=>row.action), ["license.create","license.update","license.rotate","license.update"]);
for (const secret of [domain,create.customerName,digest,issued.licenseKey,rotated.licenseKey,sha(rotated.licenseKey)])
  assert.equal(JSON.stringify(audit()).includes(secret),false,"no keys, verifier or customer details in staff reports");
console.log("PASS one-time 256-bit key, digest-only storage, inclusive Dhaka expiry, suspend, rotate, renew and audit");

const next = {action:"rotate",...renewed.license};
const unchanged = dbRow();
sqlite.exec(`CREATE TRIGGER audit_down BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(ABORT,'audit unavailable'); END`);
await api(503,next);
sqlite.exec("DROP TRIGGER audit_down");
assert.deepEqual(dbRow(),unchanged,"failed audit must roll back key and revision");
beforeBatch = () => sqlite.exec("INSERT INTO staff_branch_scopes VALUES(1,1,NULL)");
await api(409,next);
sqlite.exec("DELETE FROM staff_branch_scopes");
beforeBatch = () => sqlite.exec("UPDATE staff_auth_session_records SET revoked_at_ms=created_at_ms WHERE staff_id=1");
await api(409,next);
sqlite.exec("UPDATE staff_auth_session_records SET revoked_at_ms=NULL WHERE staff_id=1");
assert.deepEqual(dbRow(),unchanged);
assert.equal(audit().length,4);
const results = await Promise.all([manageLicenses(env,request(next)), manageLicenses(env,request(next))]);
assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
assert.equal(audit().length,5);
assert.equal(sqlite.prepare("SELECT name FROM customers").get().name,"Unchanged");
console.log("PASS compare-and-set races, revoked sessions, changed scope, audit rollback and data preservation");

// Apply the additive limits table on top of licences that already exist.
const before = sqlite.prepare("SELECT * FROM commercial_licenses").all();
sqlite.exec(limitsMigration);
sqlite.exec(limitsMigration);
assert.deepEqual(sqlite.prepare("SELECT * FROM commercial_licenses").all(),before);
const scopes = () => sqlite.prepare("SELECT domain,tenant_id,modules_json,client_limit FROM commercial_license_scopes").all().map(row => ({...row}));
for (const bad of [["Upper",null,1],["-start",null,1],["end-",null,1],["",null,1],["a_b",null,1],["ok","{}",1],["ok","broken",1],["ok",null,0],["ok",null,1.5],["ok",null,1000001]])
  assert.throws(() => sqlite.prepare("INSERT INTO commercial_license_scopes(domain,tenant_id,modules_json,client_limit) VALUES(?,?,?,?)").run(domain,...bad), /constraint/i, JSON.stringify(bad));
const legacy = await api(200);
assert.equal(legacy.limitsReady,true);
const current = legacy.licenses.find(row => row.domain===domain);
assert.deepEqual({...current,...noLimits},current,"an older licence stays unlimited");
const edit = {action:"update",...current};
// A page opened before the update sends no limits. It must keep working and invent nothing.
const {tenantId:_tenant,modules:_modules,clientLimit:_limit,...older} = edit;
const kept = (await api(200,older)).license;
assert.deepEqual(scopes(),[]);
for (const bad of [
  {tenantId:"Not Valid"},{tenantId:"-isp"},{tenantId:"a".repeat(64)},{tenantId:null},{modules:[]},{modules:["billing"]},
  {modules:["dashboard","unknown"]},{modules:["dashboard","dashboard"]},{modules:"dashboard"},{clientLimit:0},{clientLimit:-1},
  {clientLimit:1.5},{clientLimit:"300"},{clientLimit:1000001},{maxClients:5},
]) await api(400,{action:"update",...kept,...limits,...bad});
assert.deepEqual(scopes(),[]);
const bound = (await api(200,{action:"update",...kept,...limits})).license;
assert.deepEqual([bound.tenantId,bound.modules,bound.clientLimit],[tenantId,["dashboard","clients","billing"],300]);
assert.deepEqual(scopes(),[{domain,tenant_id:tenantId,modules_json:'["dashboard","clients","billing"]',client_limit:300}]);
assert.deepEqual((await readLicense(env,domain)).scope,{tenantId,modules:["dashboard","clients","billing"],clientLimit:300,expiryDate:"2032-05-01"});
await api(400,{action:"update",...bound,tenantId:"another-isp"});
await api(400,{action:"update",...bound,...noLimits});
await api(400,{action:"rotate",...bound,clientLimit:900});
const reissued = (await api(200,{action:"rotate",domain,revision:bound.revision})).license;
assert.deepEqual([reissued.tenantId,reissued.modules,reissued.clientLimit],[tenantId,bound.modules,300],"a new key keeps the limits");
sqlite.exec(`CREATE TRIGGER audit_down BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(ABORT,'audit unavailable'); END`);
await api(503,{action:"update",...reissued,clientLimit:900});
sqlite.exec("DROP TRIGGER audit_down");
assert.equal(scopes()[0].client_limit,300,"limits roll back with the audit");
const race = await Promise.all([600,900].map(clientLimit => manageLicenses(env,request({action:"update",...reissued,clientLimit}))));
assert.deepEqual(race.map(r => r.status).sort(),[200,409]);
const won = (await race.find(r => r.status===200).json()).license;
assert.equal(scopes()[0].client_limit,won.clientLimit,"the losing edit writes no limit");
const open = (await api(200,{action:"update",...won,modules:null,clientLimit:null})).license;
assert.deepEqual([open.modules,open.clientLimit,scopes()[0].modules_json],[null,null,null]);
await api(400,{...create,domain:"second.example.test"});
const second = await api(200,{...create,...limits,domain:"second.example.test"});
assert.equal(second.license.tenantId,tenantId);
assert.equal(scopes().length,2);
assert.ok(audit().some(row => JSON.parse(row.after_json).clientLimit===300));
assert.equal(JSON.stringify(audit()).includes(tenantId),false,"the tenant stays out of staff reports");
sqlite.prepare("UPDATE commercial_license_scopes SET modules_json=? WHERE domain=?").run('["dashboard","clients","future_module"]',domain);
assert.deepEqual((await readLicense(env,domain)).scope.modules,["dashboard","clients"],"a rollback skips a module it does not know");
sqlite.exec("DELETE FROM commercial_license_scopes WHERE domain='second.example.test'; DELETE FROM commercial_licenses WHERE domain='second.example.test'");
console.log("PASS tenant, module and client limits: additive migration, validation, fixed tenant, rotation, races, rollback and audit");

const insert = sqlite.prepare(`INSERT INTO commercial_licenses(domain,id,customer_name,key_hash,expiry_date,status,revision)
    VALUES(?,?,'Fixture',?,'2032-02-29','active',?)`);
for(let i=0;i<500;i++) insert.run("customer-"+i+".example.test",crypto.randomUUID(),randomHex(),crypto.randomUUID());
const first = await api(200);
assert.equal(first.licenses.length,500);
const last = await api(200,null,{query:"?after="+encodeURIComponent(first.nextCursor)});
assert.equal(last.licenses.length,1);
assert.equal(last.nextCursor,null);
assert.equal(new Set([...first.licenses,...last.licenses].map(r=>r.domain)).size,501);
console.log("PASS bounded keyset pagination without missing or duplicated domains");
sqlite.close();
