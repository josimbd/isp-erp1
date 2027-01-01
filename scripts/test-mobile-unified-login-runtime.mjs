// Real unified/staff/client handlers and authentication helpers against isolated
// SQLite + an in-memory KV double. No credentials, requests or writes leave this
// process; this does not claim physical Android or production login acceptance.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const ts = createRequire(import.meta.url)('typescript');
const {moduleAccess,transferAccess,accessLevels,cascade}=createRequire(import.meta.url)("./fixtures/cascade-route-fixture.cjs");
const context = vm.createContext({ Response, Request, Headers, URL, Date, crypto, TextEncoder, TextDecoder, Uint8Array, console, setTimeout, atob, btoa });
const modules = new Map();
function sourceModule(file) {
  const absolute = path.resolve(file);
  if (modules.has(absolute)) return modules.get(absolute);
  // Transpile the real server module graph, including TypeScript parameter properties.
  const source = ts.transpileModule(fs.readFileSync(absolute, 'utf8'), {
    fileName: absolute,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    reportDiagnostics: true,
  });
  assert.equal(source.diagnostics?.length || 0, 0, 'TypeScript syntax in ' + absolute);
  const module = new vm.SourceTextModule(source.outputText, { context, identifier: absolute,
    async importModuleDynamically(specifier){
      if(!['./cascade.server','../lib/cascade.server'].includes(specifier))throw Error('Unexpected dynamic login dependency: '+specifier);
      const imported=new vm.SyntheticModule(['cascade'],function(){this.setExport('cascade',cascade);},{context});
      await imported.link(()=>{});await imported.evaluate();return imported;
    }
  });
  modules.set(absolute, module);
  return module;
}
async function load(file) {
  const module=sourceModule(file);
  // Let the VM link the full graph once. Both login handlers share the
  // installation policy and must not race two recursive link operations.
  if(module.status==='unlinked')await module.link((specifier, parent) => {
    const target = path.resolve(path.dirname(parent.identifier), specifier);
    assert.ok(specifier.startsWith('.'), 'Unexpected external dependency: ' + specifier);
    const resolved = [target, target + '.ts', target + '.tsx', target + '.mjs', path.join(target, 'index.ts'), path.join(target, 'index.tsx')].find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
    assert.ok(resolved, 'Cannot resolve ' + specifier + ' from ' + parent.identifier);
    return sourceModule(resolved);
  });
  return module;
}
const unified = await load('app/routes/api.mobile.unified-login.tsx');
await unified.evaluate();
const auth = modules.get(path.resolve('app/lib/auth.server.ts')).namespace;
const clientAuth = modules.get(path.resolve('app/lib/client-auth.server.ts')).namespace;
const staffRoute = modules.get(path.resolve('app/routes/api.login.tsx')).namespace;
assert.deepEqual(Object.keys(staffRoute), ['action'], 'Server-only login helpers must not become extra route exports in the client build');
const clientRoute = modules.get(path.resolve('app/routes/api.client.login.tsx')).namespace;
const portalRoute=await load('app/routes/api.portal.login.tsx');await portalRoute.evaluate();
const heartbeatRoute=await load('app/routes/api.session-heartbeat.tsx');await heartbeatRoute.evaluate();
const sessionRoute = await load('app/routes/api.mobile.session.tsx'); await sessionRoute.evaluate();
const masterSettingsGroups = await load('app/lib/master-settings-groups.ts'); await masterSettingsGroups.evaluate();
// Use the full real Worker boundary as well as the real route. Only the final
// framework dispatcher and unused platform/router dependencies are doubles.
// This catches a login handler that is correct but unreachable before sign-in.
const workerSource = fs.readFileSync('workers/app.ts', 'utf8')
  .replaceAll('import.meta.env', '({MODE:"test",VITE_JUPITERBD_RELEASE_SHA:""})');
const workerCode = ts.transpileModule(workerSource, { fileName: 'workers/app.ts', compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
let delegated = 0;
const workerExports = {};
vm.runInNewContext(workerCode, {
  exports: workerExports,
  require(id) {
    if(id==='../app/lib/module-access.server')return moduleAccess;
    if(id==='../app/lib/transfer-access.server')return transferAccess;
    if(id==='../app/lib/access-levels')return accessLevels;
    if(id==='../app/lib/pop-view.server')return {popView:async()=>null};
    if(id==='../app/lib/cascade.server')return {cascade};
    if (id === '../app/lib/auth.server') return auth;
    if (id === '../app/lib/client-auth.server') return clientAuth;
    if (id === '../app/lib/master-settings-groups') return masterSettingsGroups.namespace;
    if (id === 'react-router') return { createRequestHandler: () => async (request, context) => {
      delegated++;
      const pathname = new URL(request.url).pathname;
      const handler = pathname === '/api/mobile/unified-login' ? unified.namespace.action
        : pathname === '/api/portal/login' ? (request.method==='GET'?portalRoute.namespace.loader:portalRoute.namespace.action)
        : ['/api/session-heartbeat','/api/client/session-heartbeat'].includes(pathname) ? heartbeatRoute.namespace.action
        : pathname === '/api/login' ? staffRoute.action
        : pathname === '/api/client/login' ? clientRoute.action
        : pathname === '/api/mobile/session' ? sessionRoute.namespace.loader : null;
      assert.ok(handler, 'Unexpected route reached the isolated dispatcher: ' + pathname);
      return handler({ request, context, params: {} });
    } };
    if (id.endsWith('/hardware-permissions')) return createRequire(import.meta.url)('../app/lib/hardware-permissions.ts');
    if (id.endsWith('/commercial-license.server')) return {commercialGate:async()=>null};
    if (id.endsWith('/installation-guard.server')) return {installationGate:async()=>null};
    return new Proxy({}, { get: () => () => { throw Error('Unexpected Worker dependency: ' + id); } });
  },
  Request, Response, Headers, URL, console, crypto, TextEncoder, TextDecoder,
});
const worker = workerExports.default;

const sqlite = new DatabaseSync(':memory:');
sqlite.exec(`
  CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,role TEXT,is_active INTEGER);
  CREATE TABLE staff_auth(staff_id INTEGER,password_hash TEXT,password_salt TEXT,iterations INTEGER);
  CREATE TABLE hrm_staff_account_controls(staff_id INTEGER,login_id TEXT,login_enabled INTEGER,revoked_after_ms INTEGER);
  CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,client_code TEXT,status TEXT,phone TEXT,username TEXT,pppoe_username TEXT);
  CREATE TABLE customer_portal_auth(customer_id INTEGER,password_hash TEXT,password_salt TEXT,iterations INTEGER,is_enabled INTEGER);
  CREATE TABLE staff_login_activity(id INTEGER PRIMARY KEY,staff_id INTEGER,event_type TEXT,ip_address TEXT,user_agent TEXT,latitude REAL,longitude REAL,location_accuracy REAL,actor_type TEXT,actor_id TEXT,actor_label TEXT,actor_identifier TEXT);
  CREATE TABLE staff_geo_login_policies(staff_id INTEGER,mode TEXT);
  CREATE TABLE hrm_attendance_locations(id INTEGER,name TEXT,latitude REAL,longitude REAL,radius_m REAL,is_active INTEGER,branch_id INTEGER);
  CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  CREATE TABLE staff_geo_login_events(staff_id INTEGER,policy_mode TEXT,verdict TEXT,decision TEXT,latitude REAL,longitude REAL,accuracy_m REAL,nearest_location_id INTEGER,nearest_distance_m REAL,ip_address TEXT);
  CREATE TABLE staff_geo_active_sessions(session_digest TEXT,staff_id INTEGER,last_verified_ms INTEGER);
  CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT);
  CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER,pop_id INTEGER);
  CREATE VIEW enterprise_staff_scopes AS SELECT staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT staff_id,NULL AS branch_id,pop_id FROM staff_direct_pop_scopes;
  CREATE TABLE roles(id INTEGER);
  CREATE TABLE permissions(id INTEGER,permission_key TEXT);
  CREATE TABLE staff_role_assignments(staff_id INTEGER,role_id INTEGER);
  CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER);
  CREATE TABLE hrm_staff_permission_overrides(staff_id INTEGER,permission_id INTEGER,allowed INTEGER);
  INSERT INTO permissions VALUES(1,'billing.view'),(2,'customers.view'),(3,'support.view');
  INSERT INTO roles VALUES(1);
  INSERT INTO role_permissions VALUES(1,1,1),(1,2,1);
  INSERT INTO hrm_attendance_locations VALUES(1,'Fixture office',23.8,90.4,200,1,1);
`);
sqlite.exec(fs.readFileSync('migrations/2026-11-29-role-active-status.sql', 'utf8'));
const password = ' fixture-only correct password ';
const hash = await auth.hashPassword(password);
const staffFixtures = [
  [1, 'superadmin', 'super_admin', 1, 1], [2, 'admin', 'admin', 1, 1],
  [3, 'manager', 'manager', 1, 1], [4, 'employee', 'staff', 1, 1],
  [5, 'reseller', 'reseller', 1, 1], [6, 'locked', 'staff', 1, 0],
  [7, 'inactive', 'staff', 0, 1], [8, 'collision', 'staff', 1, 1],
  [9, 'blocked-geo', 'staff', 1, 1], [10, 'geo-staff', 'staff', 1, 1], [11, 'alert-staff', 'staff', 1, 1],
];
for (const [id, login, role, active, enabled] of staffFixtures) {
  sqlite.prepare('INSERT INTO staff VALUES(?,?,?,?,?)').run(id, `Fixture ${id}`, `${login}@example.invalid`, role, active);
  sqlite.prepare('INSERT INTO staff_auth VALUES(?,?,?,?)').run(id, hash.passwordHash, hash.passwordSalt, hash.iterations);
  sqlite.prepare('INSERT INTO hrm_staff_account_controls VALUES(?,?,?,0)').run(id, login, enabled);
  sqlite.prepare('INSERT INTO staff_geo_login_policies VALUES(?,?)').run(id, id === 9 || id === 10 ? 'block' : id === 11 ? 'alert' : 'disabled');
  if(role!=='admin'&&role!=='super_admin')sqlite.prepare('INSERT INTO staff_branch_scopes VALUES(?,1,100)').run(id);
  sqlite.prepare('INSERT INTO staff_role_assignments VALUES(?,1)').run(id);
}
sqlite.exec('INSERT INTO hrm_staff_permission_overrides VALUES(3,1,0),(3,3,1)');
for (const [id, code, status, enabled] of [[101, 'C100', 'active', 1], [102, 'COLLISION', 'active', 1], [103, 'CLIENT-LOCKED', 'active', 0], [104, 'CLIENT-INACTIVE', 'inactive', 1]]) {
  sqlite.prepare('INSERT INTO customers(id,name,client_code,status) VALUES(?,?,?,?)').run(id, `Customer ${id}`, code, status);
  sqlite.prepare('INSERT INTO customer_portal_auth VALUES(?,?,?,?,?)').run(id, hash.passwordHash, hash.passwordSalt, hash.iterations, enabled);
}

const cache = new Map();
const cacheWrites = [];
const sqlCalls = [];
let failSql = '';
function statement(sql, args = []) {
  return {
    bind(...values) { return statement(sql, values); },
    async first() { sqlCalls.push({ sql, args }); if (failSql && sql.includes(failSql)) throw Error('Fixture audit unavailable'); return sqlite.prepare(sql).get(...args) ?? null; },
    async all() { sqlCalls.push({ sql, args }); if (failSql && sql.includes(failSql)) throw Error('Fixture audit unavailable'); return { results: sqlite.prepare(sql).all(...args) }; },
    async run() { sqlCalls.push({ sql, args }); if (failSql && sql.includes(failSql)) throw Error('Fixture audit unavailable'); const result = sqlite.prepare(sql).run(...args); return { success: true, meta: { changes: Number(result.changes) } }; },
  };
}
const env = { PAYMENT_POLICY_MODE:'owner_standalone', DB: { prepare: statement }, CACHE: {
  async get(key) { return cache.get(key) ?? null; },
  async put(key, value, options) { cache.set(key, value); cacheWrites.push({ key, value, options }); },
  async delete(key) { cache.delete(key); },
} };
const makeRequest = (body, headers = {}, url = 'https://erp.example.invalid/api/mobile/unified-login') => new Request(url, {
  method: 'POST', headers: { Origin: 'https://erp.example.invalid', 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10', 'User-Agent': 'Isolated fixture', 'X-Jupiter-Mobile': '1', ...headers }, body: JSON.stringify(body),
});
const input = (identifier, extras = {}) => ({ identifier, password, latitude: 23.8, longitude: 90.4, accuracy: 10, ...extras });
const invoke = request => worker.fetch(request, env, { waitUntil() { throw Error('Unexpected background work'); } });
const signIn = (identifier, extras = {}, headers = {}) => invoke(makeRequest(input(identifier, extras), headers));
const auditRows = () => sqlite.prepare('SELECT * FROM staff_login_activity ORDER BY id').all();
const sessionKeys = () => [...cache.keys()].filter(key => key.startsWith('auth:session:') || key.startsWith('client-auth:session:'));
const reset = () => {
  cache.clear(); cacheWrites.length = 0; sqlCalls.length = 0; failSql = ''; delegated = 0;
  sqlite.exec('DELETE FROM staff_login_activity; DELETE FROM staff_geo_active_sessions; DELETE FROM staff_geo_login_events; DELETE FROM erp_audit_logs;');
};
const genericFailure = { success: false, error: 'Unable to sign in with these credentials. Contact support if needed.' };

// A correct password for both colliding accounts must never authenticate either.
// Case/whitespace aliases share the same existing identifier/IP and IP budgets.
reset();
const attemptsKey = 'auth:login-attempt:' + await auth.digestHex('198.51.100.10|collision');
const ipKey = 'auth:login-ip:' + await auth.digestHex('198.51.100.10');
for (let attempt = 1; attempt <= 8; attempt++) {
  const response = await signIn(attempt % 2 ? '  CoLLiSiOn  ' : 'collision', { kind: 'client', role: 'super_admin', denyAuthentication: false });
  assert.equal(response.status, 401);
  assert.equal(delegated, attempt, 'Exact anonymous login route must reach its handler');
  assert.deepEqual(await response.json(), genericFailure, 'Ambiguity must not disclose an account type');
  assert.equal(response.headers.get('Set-Cookie'), null);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(cache.get(attemptsKey), String(attempt)); assert.equal(cache.get(ipKey), String(attempt));
  assert.equal(auditRows().length, attempt, 'Every valid ambiguous credential attempt is audited');
  assert.equal(sessionKeys().length, 0, 'Even correct credentials cannot create an ambiguous session');
}
assert.equal(sqlCalls.some(({ sql }) => sql.includes('password_hash')), false, 'Ambiguity must skip all password lookups');
let response = await signIn('COLLISION');
assert.equal(response.status, 429); assert.equal(response.headers.get('Retry-After'), '900');
assert.deepEqual(await response.json(), { success: false, error: 'Too many login attempts. Try again in 15 minutes.' });
assert.equal(auditRows().length, 9, 'Throttled collision uses existing staff failure audit');
assert.equal(sessionKeys().length, 0);
assert.ok(cacheWrites.every(write => write.options.expirationTtl === 900));
assert.ok(auditRows().every(row => row.actor_identifier === 'collision' && row.staff_id === null && row.event_type === 'login_failed'));
assert.equal(JSON.stringify(auditRows()).includes(password), false, 'Passwords never enter failure audit');
assert.equal(JSON.stringify(cacheWrites).includes(password), false, 'Passwords never enter throttling storage');

// A saturated shared IP budget also blocks a new identifier without issuing a session.
reset(); cache.set(ipKey, '40'); response = await signIn('collision');
assert.equal(response.status, 429); assert.equal(auditRows().length, 1); assert.equal(sessionKeys().length, 0);

// Bad credentials remain neutral. Only a verified staff password discloses a disabled account.
const disabledFailure={success:false,code:"STAFF_ACCESS_DISABLED",error:"Your account or permissions are disabled. Please contact administrator."};
for(const identifier of ["locked","inactive"]){
  reset();response=await signIn(identifier);
  assert.equal(response.status,403,identifier);
  assert.deepEqual(await response.json(),disabledFailure);
  assert.equal(response.headers.get("Set-Cookie"),null);
  assert.equal(sessionKeys().length,0);
  assert.equal(auditRows().length,1);assert.equal(auditRows()[0].event_type,"login_failed");
}
for (const [identifier, extra] of [['unknown', {}], ['employee', { password: 'wrong' }], ['C100', { password: 'wrong' }], ['locked', { password:'wrong' }], ['inactive', { password:'wrong' }], ['CLIENT-LOCKED', {}], ['CLIENT-INACTIVE', {}]]) {
  reset(); response = await signIn(identifier, extra);
  assert.equal(response.status, 401, identifier); assert.deepEqual(await response.json(), genericFailure, identifier);
  assert.equal(response.headers.get('Set-Cookie'), null); assert.equal(sessionKeys().length, 0);
  assert.equal(auditRows().length, 1); assert.equal(auditRows()[0].event_type, 'login_failed');
}
reset(); cache.set('client-auth:attempt:' + await auth.digestHex('198.51.100.10|C100'), '8');
response = await signIn('C100', { password: 'wrong' });
assert.equal(response.status, 429); assert.deepEqual(await response.json(), { success: false, error: 'Too many login attempts. Try again in 15 minutes.' });
assert.equal(response.headers.get('Retry-After'), '900'); assert.equal(sessionKeys().length, 0);

// Success comes from stored identity and effective permissions, ignoring caller
// role/kind/denial flags; bearer and cookie restoration reuse real auth helpers.
for (const [id, identifier, role] of staffFixtures.slice(0, 5)) {
  reset(); response = await signIn(identifier, { kind: 'client', role: 'super_admin', denyAuthentication: true });
  assert.equal(response.status, 200); const body = await response.json();
  assert.equal(body.kind, 'staff'); assert.equal(body.user.role, role); assert.match(body.mobileToken, /^[0-9a-f]{64}$/);
  assert.match(response.headers.get('Set-Cookie'), /^jupiter_session=.*HttpOnly; Secure; SameSite=Strict/);
  const bearer = new Request('https://erp.example.invalid/api/mobile/session', { headers: { Authorization: `Bearer ${body.mobileToken}` } });
  const principal = await auth.getStaffSession(env, bearer);
  assert.equal(principal.staffId, id); assert.equal(principal.role, role);
  const identityResponse = await sessionRoute.namespace.loader({ request: bearer, context: { cloudflare: { env } }, params: {} });
  const identity = await identityResponse.json();
  assert.equal(identity.success, true); assert.equal(identity.user.role, role);
  assert.deepEqual(identity.permissions.sort(), [...principal.permissions].sort());
  if (role === 'admin' || role === 'super_admin') assert.deepEqual([...principal.permissions], ['*']);
  if (id === 3) assert.deepEqual([...principal.permissions].sort(), ['customers.view', 'support.view'], 'Server permission overrides remain effective');
  const cookieRequest = new Request('https://erp.example.invalid/', { headers: { Cookie: `jupiter_session=${body.mobileToken}` } });
  assert.equal((await auth.getStaffSession(env, cookieRequest)).staffId, id);
  await auth.destroyStaffSession(env, bearer);
  assert.equal(await auth.getStaffSession(env, bearer), null, 'Revoked session cannot restore');
}
// A branch assignment overrides the legacy administrator wildcard even for a
// newly authenticated session. The normal server session, not caller input,
// is the authorization identity used by subsequent API requests.
sqlite.exec('INSERT INTO staff_branch_scopes VALUES(2,1,100)');
try{
 reset(); response=await signIn('admin');
 assert.equal(response.status,200);
 const scopedBody=await response.json();
 const scopedBearer=new Request('https://erp.example.invalid/api/mobile/session',{headers:{Authorization:'Bearer '+scopedBody.mobileToken}});
 const scoped=await auth.getStaffSession(env,scopedBearer);
 assert.equal(scoped.role,'scoped_admin');
 assert.ok(!scoped.permissions.includes('*'));
 assert.deepEqual([...scoped.permissions].sort(),['billing.view','customers.view']);
 assert.equal((await (await sessionRoute.namespace.loader({request:scopedBearer,context:{cloudflare:{env}},params:{}})).json()).user.role,'scoped_admin');
}finally{sqlite.exec('DELETE FROM staff_branch_scopes WHERE staff_id=2');}
reset(); response = await signIn(' c100 ', { kind: 'staff', role: 'admin' });
let body = await response.json(); assert.equal(response.status, 200); assert.equal(body.kind, 'client'); assert.equal(body.user, undefined);
const clientBearer = new Request('https://erp.example.invalid/api/client/me', { headers: { Authorization: `Bearer ${body.mobileToken}` } });
assert.equal((await clientAuth.getClientSession(env, clientBearer)).customerId, 101);
const clientCookie = new Request('https://erp.example.invalid/', { headers: { Cookie: `jupiter_client_session=${body.mobileToken}` } });
assert.equal((await clientAuth.getClientSession(env, clientCookie)).customerId, 101);
sqlite.exec('UPDATE customer_portal_auth SET is_enabled=0 WHERE customer_id=101');
assert.equal(await clientAuth.getClientSession(env, clientBearer), null, 'Disabled customer sessions cannot restore');
sqlite.exec('UPDATE customer_portal_auth SET is_enabled=1 WHERE customer_id=101');

// Keep the original web endpoints successful and caller denial flags inert.
reset(); response = await invoke(makeRequest({ ...input('employee'), email: 'employee', denyAuthentication: true }, { 'X-Jupiter-Mobile': '0' }, 'https://erp.example.invalid/api/login'));
body = await response.json(); assert.equal(response.status, 200); assert.equal(body.kind, undefined); assert.equal(body.mobileToken, undefined);
reset(); response = await invoke(makeRequest({ ...input('C100'), customerCode: 'C100' }, { 'X-Jupiter-Mobile': '0' }, 'https://erp.example.invalid/api/client/login'));
body = await response.json(); assert.equal(response.status, 200); assert.equal(body.kind, undefined); assert.equal(body.mobileToken, undefined);

// The shared web form chooses the destination on the server and never exposes a mobile token.
sqlite.exec("INSERT INTO permissions VALUES(4,'branches.manage');INSERT INTO hrm_staff_permission_overrides VALUES(5,4,1)");
for(const [identifier,next] of [['C100','/client'],['admin','/'],['employee','/customers'],['reseller','/pop/list']]){
 reset();
 const request=makeRequest(input(identifier,{role:'admin',next:'/'}),{Cookie:'jupiter_client_session=previous; jupiter_session=previous'},'https://erp.example.invalid/api/portal/login');
 const res=await invoke(request);
 assert.equal(res.status,200);
 assert.deepEqual(await res.json(),{success:true,next});
 const [active,expired]=res.headers.getSetCookie();
 assert.match(expired,/Max-Age=0/);
 const customer=next==='/client';
 assert.ok(active.startsWith(customer?'jupiter_client_session=':'jupiter_session='));
 assert.ok(expired.startsWith(customer?'jupiter_session=':'jupiter_client_session='));
 const endpoint=customer?'/api/client/session-heartbeat':'/api/session-heartbeat';
 const beat=(path=endpoint,overrides={})=>invoke(makeRequest({}, {Cookie:active.split(';')[0],...overrides},'https://erp.example.invalid'+path));
 let tick=await beat();assert.equal(tick.status,200);assert.equal(tick.headers.get('Set-Cookie'),active);
 assert.equal((await beat(endpoint,{Origin:'https://other.example.invalid'})).status,403);
 assert.equal((await beat(customer?'/api/session-heartbeat':'/api/client/session-heartbeat')).status,401);
 failSql=customer?'JOIN customer_portal_auth':'LEFT JOIN hrm_staff_account_controls';
 tick=await beat();assert.equal(tick.status,503);assert.equal((await tick.json()).should_logout,undefined);failSql='';
 const cached=sessionKeys()[0],before=cache.get(cached);
 const actorRequest=new Request('https://erp.example.invalid',{headers:{Cookie:active.split(';')[0]}});
 await (customer?clientAuth.destroyClientSession(env,actorRequest):auth.destroyStaffSession(env,actorRequest));
 cache.set(cached,before); // Simulate a heartbeat completing after logout.
 assert.equal((await beat()).status,401);
}
reset();
response=await invoke(makeRequest(input('collision'),{},'https://erp.example.invalid/api/portal/login'));
assert.equal(response.status,401);assert.equal(sessionKeys().length,0);

// GPS validation remains before failed-credential accounting, exactly as in the
// existing handlers: malformed/missing location is a 400 validation failure and
// does not consume credentials or create an audit/session. No bypass is added.
for (const extras of [{ accuracy: 0 }, { latitude: 200 }, { longitude: undefined }]) {
  reset(); response = await signIn('collision', extras);
  assert.equal(response.status, 400); assert.equal(auditRows().length, 0); assert.equal(cacheWrites.length, 0); assert.equal(sessionKeys().length, 0);
}
reset(); response = await signIn('blocked-geo', { latitude: 0, longitude: 0 });
assert.equal(response.status, 403); assert.equal(sessionKeys().length, 0, 'Valid credentials cannot bypass geofence blocking');
sqlite.exec("UPDATE staff_geo_login_policies SET mode='block' WHERE staff_id=2");
reset(); response = await signIn('admin', { latitude: 0, longitude: 0 }); assert.equal(response.status, 200, 'Existing administrator geofence exemption is preserved');
sqlite.exec("UPDATE staff_geo_login_policies SET mode='disabled' WHERE staff_id=2");
reset(); response = await signIn('geo-staff'); body = await response.json();
assert.equal(response.status, 200);
const geoRequest = new Request('https://erp.example.invalid/api/mobile/session', { headers: { Authorization: `Bearer ${body.mobileToken}` } });
assert.equal((await auth.getStaffSession(env, geoRequest)).staffId, 10);
sqlite.prepare('UPDATE staff_geo_active_sessions SET last_verified_ms=? WHERE staff_id=10').run(Date.now() - 61_000);
assert.equal(await auth.getStaffSession(env, geoRequest), null, 'Explicit block-policy GPS expiry prevents session restoration');
assert.equal(sessionKeys().length, 0);
const deniedIdentity = await sessionRoute.namespace.loader({ request: geoRequest, context: { cloudflare: { env } }, params: {} });
assert.equal(deniedIdentity.status, 401);
reset(); response = await signIn('alert-staff'); body = await response.json();
assert.equal(response.status, 200);
const alertRequest = new Request('https://erp.example.invalid/api/mobile/session', { headers: { Authorization: `Bearer ${body.mobileToken}` } });
sqlite.prepare('UPDATE staff_geo_active_sessions SET last_verified_ms=? WHERE staff_id=11').run(Date.now() - 300_000);
assert.equal((await auth.getStaffSession(env, alertRequest)).staffId, 11, 'Alert-only GPS delays preserve the authenticated staff session');
assert.equal(sessionKeys().length, 1);
assert.equal(sqlite.prepare('SELECT COUNT(*) AS total FROM erp_audit_logs').get().total, 0, 'Alert delays do not create block-expiry events');
assert.equal((await invoke(alertRequest)).status, 200, 'Worker and identity route accept restored alert-policy staff');
reset(); response = await signIn('employee'); body = await response.json();
sqlite.prepare('UPDATE hrm_staff_account_controls SET revoked_after_ms=? WHERE staff_id=4').run(Date.now() + 1);
assert.equal(await auth.getStaffSession(env, new Request('https://erp.example.invalid/', { headers: { Authorization: `Bearer ${body.mobileToken}` } })), null, 'Revoked-after policy prevents stale staff restoration');
sqlite.exec('UPDATE hrm_staff_account_controls SET revoked_after_ms=0 WHERE staff_id=4');

// Origin/method/body gates precede database reads; audit failure never mints a token.
reset(); const noSession = await sessionRoute.namespace.loader({ request: new Request('https://erp.example.invalid/api/mobile/session'), context: { cloudflare: { env } }, params: {} });
assert.equal(noSession.status, 401); assert.equal(sqlCalls.length, 0);
for (const [request, status] of [
  [new Request('https://erp.example.invalid/api/mobile/unified-login'), 405],
  [makeRequest(input('collision'), { Origin: 'https://other.example.invalid' }), 403],
  [makeRequest(input('collision'), { 'Content-Type': 'text/plain' }), 415],
  [makeRequest({ identifier: '', password }), 400],
]) {
  reset(); response = await invoke(request); assert.equal(response.status, status); assert.equal(sqlCalls.length, 0); assert.equal(sessionKeys().length, 0);
}
for (const pathname of ['/api/mobile/session', '/api/mobile/staff', '/api/mobile/not-a-route', '/api/mobile/unified-login/extra', '/api/mobile/unified-login-extra', '/api/session-location']) {
  reset(); response = await invoke(new Request('https://erp.example.invalid' + pathname));
  assert.equal(response.status, 401, 'Adding public login must not expose ' + pathname);
  assert.equal(delegated, 0, 'Protected/unknown routes must be rejected at the Worker boundary');
  assert.equal(sqlCalls.length, 0); assert.equal(sessionKeys().length, 0);
}
reset(); failSql = 'INSERT INTO staff_login_activity';
await assert.rejects(signIn('collision'), /Fixture audit unavailable/);
assert.equal(sessionKeys().length, 0, 'Audit failure must fail closed');

// Real SQLite transactions, permissions and both server login paths.
reset();
env.DB.batch=async statements=>{sqlite.exec("BEGIN");try{const results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec("COMMIT");return results}catch(e){sqlite.exec("ROLLBACK");throw e}};
env.PAYMENT_POLICY_MODE="owner_standalone";
const policy=modules.get(path.resolve('app/lib/login-location.server.ts')).namespace;
const owner={staffId:1,role:'super_admin'},admin={staffId:2,role:'admin'};
const portalUrl='https://erp.example.invalid/api/portal/login';
const hint=async required=>{
  const response=await invoke(new Request(portalUrl));
  assert.equal(response.status,200);
  assert.match(response.headers.get('Cache-Control'),/no-store/);
  assert.deepEqual(await response.json(),{locationRequired:required});
};
const noFix={latitude:undefined,longitude:undefined,accuracy:undefined};
const webLogin=(identifier,extra={})=>invoke(makeRequest({identifier,password,...extra},{},portalUrl));
await hint(true);
for(const identifier of ['admin','C100']){
  for(const extra of [{locationRequired:false,mode:'off'},input(identifier,{latitude:null}),input(identifier,{longitude:' '}),input(identifier,{accuracy:true})]){
    const r=await webLogin(identifier,extra);
    assert.equal(r.status,400);
    assert.equal((await r.json()).locationRequired,true);
    assert.equal(r.headers.get('Set-Cookie'),null);
  }
}
const save=(actor,mode,expected)=>policy.saveLoginLocation(env,actor,mode,expected);
sqlite.exec('INSERT INTO staff_branch_scopes VALUES(2,1,100)');
await assert.rejects(save(admin,'off','on'),e=>e.status===403);
sqlite.exec('DELETE FROM staff_branch_scopes WHERE staff_id IN (1,2,3); INSERT INTO staff_direct_pop_scopes VALUES(2,22)');
await assert.rejects(save(admin,'off','on'),e=>e.status===403);
await assert.rejects(save({staffId:3,role:'manager'},'off','on'),e=>e.status===403);
await assert.rejects(save(owner,'false','on'),e=>e.status===400);
failSql='INSERT INTO erp_audit_logs';
await assert.rejects(save(owner,'off','on'),/Fixture audit unavailable/);
failSql='';
await hint(true);
await save(owner,'off','on');
await hint(false);
await assert.rejects(save(owner,'off','on'),e=>e.status===409);
const log=sqlite.prepare('SELECT * FROM erp_audit_logs').all();
assert.equal(log.length,1);
assert.equal(log[0].actor_staff_id,1);
assert.equal(log[0].entity_id,'owner_standalone');
assert.deepEqual(JSON.parse(log[0].before_json),{required:true});
assert.deepEqual(JSON.parse(log[0].after_json),{required:false});
sqlite.exec("CREATE TABLE tenant_installation_state(tenant_id TEXT); INSERT INTO tenant_installation_state VALUES('fixture-tenant')");
const managed={...env,PAYMENT_POLICY_MODE:'central_managed',PAYMENT_POLICY_DB:{},PAYMENT_POLICY_TENANT_ID:'fixture-tenant'};
assert.equal(await policy.loginLocationRequired(managed),true,'Another installation cannot inherit OFF');
await assert.rejects(policy.loginLocationRequired({...managed,PAYMENT_POLICY_TENANT_ID:'wrong'}),e=>e.status===403);
failSql='SELECT value FROM settings';
await hint(true);
assert.equal((await webLogin('admin')).status,400);
failSql='';
for(const identifier of ['superadmin','admin','employee','alert-staff','C100']){
  reset();
  const r=await webLogin(identifier);
  assert.equal(r.status,200);
  assert.match(r.headers.get('Set-Cookie'),/HttpOnly/);
  assert.deepEqual(auditRows().map(x=>[x.latitude,x.longitude,x.location_accuracy]),[[null,null,null]]);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM staff_geo_login_events').get().n,0);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM staff_geo_active_sessions').get().n,0);
  assert.equal((await signIn(identifier,{password:'wrong',...noFix})).status,401);
}
reset();
assert.equal((await signIn('admin')).status,200);
assert.equal(auditRows()[0].latitude,null,'Discard unsolicited coordinates when disabled');
assert.equal((await webLogin('collision')).status,401);
reset();
assert.equal((await webLogin('blocked-geo',{password:'wrong'})).status,401);
response=await webLogin('blocked-geo');
assert.equal(response.status,428);
assert.equal((await response.json()).locationRequired,true);
assert.equal(sessionKeys().length,0);
assert.equal((await signIn('blocked-geo',{latitude:0,longitude:0})).status,403);
assert.equal((await signIn('geo-staff')).status,200);
assert.equal(sqlite.prepare('SELECT count(*) n FROM staff_geo_active_sessions WHERE staff_id=10').get().n,1);
sqlite.exec('DELETE FROM staff_direct_pop_scopes WHERE staff_id=2');
await save(admin,'on','off');
await hint(true);
assert.equal((await webLogin('C100')).status,400);
assert.equal((await webLogin('admin')).status,400);
console.log('PASS login location switch, scoped access, isolation, audit rollback, OFF sessions, explicit staff blocks and ON restoration');

// Exercise the actual unified staff login while the KV binding is unavailable.
reset();
sqlite.exec(fs.readFileSync('migrations/2026-11-29-staff-session-d1-authority.sql','utf8'));
env.STAFF_SESSION_D1_MODE="authoritative";
const legacyCache=env.CACHE;
const unavailableKv=async()=>{throw Error("KV temporary timeout")};
env.CACHE={get:unavailableKv,put:unavailableKv,delete:unavailableKv};
response=await signIn("admin");
assert.equal(response.status,200);
const d1token=(await response.json()).mobileToken;
const d1request=new Request("https://erp.example.invalid/api/mobile/session",{headers:{Authorization:"Bearer "+d1token}});
assert.equal((await auth.getStaffSession(env,d1request,false,{throwOnError:true})).staffId,2);
assert.equal((await invoke(d1request)).status,200);
assert.equal(cache.size,0);
for(let n=0;n<8;n++)assert.equal((await signIn("employee",{password:"wrong"})).status,401);
assert.equal((await signIn("employee")).status,429);
const quotaDigest=await auth.digestHex("198.51.100.10|employee");
const ipDigest=await auth.digestHex("198.51.100.10");
const base=Date.now()+900001;
assert.equal(await auth.reserveStaffLoginQuota(env,quotaDigest,ipDigest,base),true);
assert.equal(sqlite.prepare("SELECT attempts FROM staff_auth_login_limits WHERE tenant_id=? AND bucket_key=?").get("owner_standalone","account:"+quotaDigest).attempts,1);
failSql="INSERT INTO staff_auth_login_limits";
response=await signIn("admin");
assert.equal(response.status,503);
assert.equal(response.headers.get("Set-Cookie"),null);
failSql="";
await auth.destroyAdminSession(env,d1request);
assert.equal(await auth.getStaffSession(env,d1request,false,{throwOnError:true}),null);

 // Verify the canonical unified login enforces the account-level MFA marker;
 // no password-only session is created and a missing origin is not a downgrade.
sqlite.exec(fs.readFileSync("migrations/2026-11-29-staff-passkey-recovery.sql","utf8"));
sqlite.exec("DELETE FROM staff_auth_login_limits; UPDATE hrm_staff_account_controls SET staff_passkey_required=1 WHERE staff_id=2;");
env.STAFF_WEBAUTHN_ORIGIN="https://erp.example.invalid";
const fixtureCode="a1".repeat(16),fixtureId="AQ";
sqlite.prepare("INSERT INTO staff_passkey_credentials(tenant_id,staff_id,credential_id,origin,public_key_x,public_key_y,sign_count,enrollment_id,created_at_ms) VALUES(?,?,?,?,?,?,0,?,?)").run("owner_standalone",2,fixtureId,env.STAFF_WEBAUTHN_ORIGIN,"A".repeat(43),"B".repeat(43),crypto.randomUUID(),Date.now());
const fixtureHash=await auth.digestHex(JSON.stringify(["staff-passkey-recovery","owner_standalone",2,fixtureCode]));
sqlite.prepare("INSERT INTO staff_passkey_recovery_codes(tenant_id,staff_id,code_hash,ordinal) VALUES(?,?,?,1)").run("owner_standalone",2,fixtureHash);
response=await signIn("admin");
assert.equal(response.status,428);
assert.equal(response.headers.get("Set-Cookie"),null);
const secondFactor=await response.json();
assert.equal(secondFactor.mfaRequired,true);
assert.equal(secondFactor.credentialId,fixtureId);
await save(owner,'off','on');
response=await signIn("admin",noFix);
assert.equal(response.status,428);
assert.equal((await response.json()).mfaRequired,true);
assert.equal(response.headers.get("Set-Cookie"),null);
await save(owner,'on','off');
response=await signIn("admin",{mfa:{method:"recovery",code:"f0".repeat(16)}});
assert.equal(response.status,401);
response=await signIn("admin",{mfa:{method:"recovery",code:fixtureCode}});
assert.equal(response.status,200);
const recoveryToken=(await response.json()).mobileToken;
assert.equal((await auth.getStaffSession(env,new Request("https://erp.example.invalid/api/mobile/session",{headers:{Authorization:"Bearer "+recoveryToken}}),false,{throwOnError:true})).staffId,2);
response=await signIn("admin",{mfa:{method:"recovery",code:fixtureCode}});
assert.equal(response.status,401);
delete env.STAFF_WEBAUTHN_ORIGIN;
response=await signIn("admin");
assert.equal(response.status,503);
assert.equal(response.headers.get("Set-Cookie"),null);
console.log("PASS canonical unified staff login requires enrolled factor, accepts one recovery code once and denies missing configuration");

// Diagnostic UX must distinguish only a verified-password factor failure.
// Existing account/role-neutral failures, throttles and session fencing remain.
env.STAFF_WEBAUTHN_ORIGIN="https://erp.example.invalid";
const factorFailure={success:false,code:"MFA_VERIFICATION_FAILED",error:"Passkey or recovery code verification failed. Use your registered passkey or an unused recovery code."};
const invalidFactor={method:"recovery",code:"f0".repeat(16)};
for(const [identifier,extra,expected] of [
  ["admin",{mfa:invalidFactor},factorFailure],
  ["admin",{mfa:{method:"passkey",challenge:"invalid",assertion:{}}},factorFailure],
  ["admin",{mfa:{method:"recovery",code:fixtureCode}},factorFailure],
  ["admin",{password:"wrong",mfa:invalidFactor,code:"MFA_VERIFICATION_FAILED"},genericFailure],
  ["unknown",{mfa:invalidFactor,code:"MFA_VERIFICATION_FAILED"},genericFailure],
  ["collision",{mfa:invalidFactor},genericFailure],
  ["locked",{mfa:invalidFactor},disabledFailure],
  ["locked",{password:"wrong",mfa:invalidFactor},genericFailure],
]){
  for(const endpoint of ["/api/mobile/unified-login","/api/portal/login"]){
    sqlite.exec("DELETE FROM staff_auth_login_limits");
    reset();
    const result=await invoke(makeRequest(input(identifier,extra),{},"https://erp.example.invalid"+endpoint));
    assert.equal(result.status,expected===disabledFailure?403:401,identifier+" "+endpoint);
    assert.deepEqual(await result.json(),expected);
    assert.equal(result.headers.get("Set-Cookie"),null);
    assert.equal(result.headers.get("Cache-Control"),"no-store");
    assert.equal(auditRows().length,1);
    assert.equal(auditRows()[0].event_type,"login_failed");
  }
}
sqlite.exec("DELETE FROM staff_auth_login_limits");
delete env.STAFF_WEBAUTHN_ORIGIN;
console.log("PASS verified-password factor diagnostics in web and mobile, neutral credential failures, audit and no session cookie");

// Authenticator 2FA for staff without a passkey, through the same sign-in path.
sqlite.exec("DELETE FROM staff_passkey_recovery_codes; DELETE FROM staff_passkey_credentials; UPDATE hrm_staff_account_controls SET staff_passkey_required=0 WHERE staff_id=2; DELETE FROM staff_auth_login_limits; CREATE TABLE IF NOT EXISTS erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT)");
env.SMS_VAULT_ROOT_KEY="ab".repeat(32);
const totpModule=await load('app/lib/totp.server.ts'); await totpModule.evaluate();
const totp=totpModule.namespace;
const app=await totp.beginTotp(env,2,"admin");
const backup=await totp.confirmTotp(env,2,await totp.totpCode(app.secret,Math.floor(Date.now()/30000)));
assert.equal(backup.length,8);
response=await signIn("admin");
assert.equal(response.status,428);
assert.equal((await response.json()).totpRequired,true);
assert.equal(response.headers.get("Set-Cookie"),null);
response=await signIn("admin",{mfa:{method:"totp",code:"0000000000"}});
assert.equal(response.status,401);
assert.equal(response.headers.get("Set-Cookie"),null);
response=await signIn("admin",{mfa:{method:"recovery",code:backup[0]}});
assert.equal(response.status,200);
response=await signIn("admin",{mfa:{method:"recovery",code:backup[0]}});
assert.equal(response.status,401);
await totp.removeTotp(env,2,2);
response=await signIn("admin");
assert.equal(response.status,200);
console.log("PASS authenticator 2FA gates staff sign-in and each backup code works once");


env.CACHE=legacyCache;
delete env.STAFF_SESSION_D1_MODE;
delete env.PAYMENT_POLICY_MODE;
console.log("PASS staff login with D1 quotas and sessions during KV outage; rate limit, reset, outage denial, logout");

// One sign-in box: clients may type a mobile number or username, only when it is theirs alone.
{
 const testPhone=tail=>['017','11000',tail].join('');
 reset();env.PAYMENT_POLICY_MODE='owner_standalone';
 sqlite.exec("UPDATE customers SET phone='"+testPhone('101')+"',username='rahim.home',pppoe_username='rahim-ppp' WHERE id=101");
 const add=(id,code,status,enabled,phone,username)=>{
  sqlite.prepare('INSERT INTO customers(id,name,client_code,status,phone,username) VALUES(?,?,?,?,?,?)').run(id,'Customer '+id,code,status,phone,username);
  sqlite.prepare('INSERT INTO customer_portal_auth VALUES(?,?,?,?,?)').run(id,hash.passwordHash,hash.passwordSalt,hash.iterations,enabled);
 };
 add(111,'D1','active',1,testPhone('111'),null);add(112,'D2','active',1,'88'+testPhone('111'),null);
 add(113,'D3','active',0,testPhone('113'),'off.user');add(114,'D4','active',1,testPhone('114'),'employee');
 const portal=id=>invoke(makeRequest(input(id),{},'https://erp.example.invalid/api/portal/login'));
 for(const id of ['C100',testPhone('101'),'+880 '+testPhone('101').slice(1,5)+'-'+testPhone('101').slice(5),'88'+testPhone('101'),'Rahim.Home','rahim-ppp']){
  const r=await portal(id);assert.equal(r.status,200,id);assert.equal((await r.json()).next,'/client',id);
 }
 for(const id of [testPhone('111'),testPhone('113'),'off.user',testPhone('999')]){
  const r=await portal(id);assert.equal(r.status,401,id);assert.equal(r.headers.get('Set-Cookie'),null);assert.deepEqual(await r.json(),genericFailure,id);
 }
 const staffWins=await portal('employee');assert.equal((await staffWins.json()).next,'/customers','A client username never blocks or replaces a staff login');
 console.log('PASS one sign-in box: client code, mobile and username; shared, disabled and unknown numbers refused');
}

sqlite.close();
console.log('PASS actual Worker + unified login: exact public route, protected siblings, collision throttle/audit, neutral failures, server roles/permissions, wrong/unknown/locked accounts, cookie/bearer restoration and revocation, explicit-block expiry versus alert GPS delay, web compatibility and fail-closed audit.');
