/** Real auth + location API SQL in isolated SQLite/KV. No production data, GPS or network. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {webcrypto} from 'node:crypto';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
const ts=createRequire(import.meta.url)('typescript');
let now=1_800_000_000_000;
class Clock extends Date {static now(){return now}}
function loadTs(file,imports={},source=readFileSync(file,'utf8')){
 const code=ts.transpileModule(source,{fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const exports={};
 runInNewContext(code,{exports,require(id){assert.ok(Object.hasOwn(imports,id),'Unexpected import '+id);return imports[id]},crypto:webcrypto,TextEncoder,TextDecoder,URL,Request,Response,Headers,Date:Clock,console,setTimeout},{filename:file,timeout:5000});
 return exports;
}
const access=createRequire(import.meta.url)('./fixtures/cascade-route-fixture.cjs');
const auth=loadTs('app/lib/auth.server.ts',{'./cascade.server':{cascade:access.cascade}});
const continuity=loadTs('app/lib/session-continuity.server.ts');
const geo=loadTs('app/lib/hrm-login-geofence.ts');
const route=loadTs('app/routes/api.session-location.tsx',{'../lib/auth.server':auth,'../lib/hrm-login-geofence':geo});
// Retain the existing sign-in GPS gate while improving its session regressions.
assert.ok(readFileSync('app/lib/staff-login.server.ts','utf8').includes('Location permission and a valid location fix are required to sign in.'));
assert.ok(readFileSync('app/routes/api.login.tsx','utf8').includes('return handleStaffLogin(args);'),'The web route must retain the shared server-side login policy');
// Exercise the entire real Worker fetch boundary. Only the framework dispatcher
// and unused external modules are doubles; staff auth and location route are real.
let dispatched=0;
const workerSource=readFileSync('workers/app.ts','utf8');
const workerImports={};
for(const statement of ts.createSourceFile('workers/app.ts',workerSource,ts.ScriptTarget.Latest,true).statements){
 if(ts.isImportDeclaration(statement)){
  const name=statement.moduleSpecifier.text;
  workerImports[name]=new Proxy({},{get(_target,key){return()=>{throw Error('Unexpected Worker dependency '+name+':'+String(key))}}});
 }
}
workerImports['../app/lib/hardware-permissions']=loadTs('app/lib/hardware-permissions.ts');
workerImports['../app/lib/master-settings-groups']=loadTs('app/lib/master-settings-groups.ts');
workerImports['../app/lib/commercial-license.server']={commercialGate:async()=>null};
workerImports['../app/lib/installation-guard.server']={installationGate:async()=>null};
workerImports['../app/lib/auth.server']=auth;
workerImports['../app/lib/module-access.server']=access.moduleAccess;
workerImports['../app/lib/pop-view.server']={popView:async()=>null};
workerImports['../app/lib/access-levels']=access.accessLevels;
workerImports['../app/lib/cascade.server']={cascade:access.cascade};
workerImports['../app/lib/transfer-access.server']=access.transferAccess;
workerImports['../app/lib/session-continuity.server']=continuity;
workerImports['react-router']={createRequestHandler:()=>async(request,context)=>{
 dispatched++;
 assert.equal(new URL(request.url).pathname,'/api/session-location','Only the tested self-location route may reach this dispatcher');
 return(request.method==='GET'?route.loader:route.action)({request,context});
}};
const worker=loadTs('workers/app.ts',workerImports,workerSource.replaceAll('import.meta.env','({MODE:"test",VITE_JUPITERBD_RELEASE_SHA:""})')).default;
const token='a'.repeat(64),sessionKey='auth:session:'+token;
const origin='https://erp.example.invalid';
const digest=await auth.digestHex(token);
const cases=[];
function test(name,run){cases.push({name,run})}
async function fixture({mode='alert',role='staff',age=300_000,geoEnforced=true,geoRow=true}={}){
 now=1_800_000_000_000;
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec(`
  CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,role TEXT,is_active INTEGER);
  CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER);
  CREATE TABLE staff_geo_login_policies(staff_id INTEGER PRIMARY KEY,mode TEXT);
  CREATE TABLE staff_geo_active_sessions(session_digest TEXT PRIMARY KEY,staff_id INTEGER,last_verified_ms INTEGER);
  CREATE TABLE staff_role_assignments(staff_id INTEGER,role_id INTEGER);
  CREATE TABLE roles(id INTEGER PRIMARY KEY);
  CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER);
  CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT);
  CREATE TABLE hrm_staff_permission_overrides(staff_id INTEGER,permission_id INTEGER,allowed INTEGER);
  CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  ${readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
  CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
  CREATE TABLE hrm_attendance_locations(id INTEGER PRIMARY KEY,name TEXT,latitude REAL,longitude REAL,radius_m REAL,is_active INTEGER,branch_id INTEGER);
  CREATE TABLE staff_geo_session_checkpoints(id INTEGER PRIMARY KEY,staff_id INTEGER,event_type TEXT,verdict TEXT,latitude REAL,longitude REAL,accuracy_m REAL,nearest_location_id INTEGER,ip_address TEXT);
  CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
  INSERT INTO staff VALUES(11,'Fixture staff','fixture@example.invalid','staff',1);
  INSERT INTO hrm_staff_account_controls VALUES(11,1,0);
  INSERT INTO roles VALUES(1);
  INSERT INTO permissions VALUES(1,'customers.view'),(2,'invoices.view'),(3,'reports.view');
  INSERT INTO staff_role_assignments VALUES(11,1);
  INSERT INTO role_permissions VALUES(1,1,1),(1,2,1);
  INSERT INTO hrm_staff_permission_overrides VALUES(11,2,0),(11,3,1);
  INSERT INTO staff_branch_scopes VALUES(11,1,10);
  INSERT INTO hrm_attendance_locations VALUES(1,'Assigned office',23.71,90.41,200,1,1),(2,'Other branch',24,91,200,1,2);
 `);
 sqlite.exec(readFileSync('migrations/2026-11-29-role-active-status.sql', 'utf8'));
 sqlite.prepare('UPDATE staff SET role=? WHERE id=11').run(role);
 if(mode!==null)sqlite.prepare('INSERT INTO staff_geo_login_policies VALUES(11,?)').run(mode);
 if(geoRow)sqlite.prepare('INSERT INTO staff_geo_active_sessions VALUES(?,11,?)').run(digest,now-age);
 const original=JSON.stringify({staffId:11,createdAt:now-86_400_000,geoEnforced,rememberMe:true});
 const cache=new Map([[sessionKey,original]]),puts=[],deletes=[],queries=[];
 const failures={sql:null,kv:false,beforeGet:null};
 function statement(sql,args=[]){return{
  bind(...values){return statement(sql,values)},
  async first(){queries.push(sql);if(failures.sql?.(sql))throw Error('Fixture private DB outage');return sqlite.prepare(sql).get(...args)??null},
  async all(){queries.push(sql);if(failures.sql?.(sql))throw Error('Fixture private DB outage');return{results:sqlite.prepare(sql).all(...args)}},
  async run(){queries.push(sql);if(failures.sql?.(sql))throw Error('Fixture private DB outage');const result=sqlite.prepare(sql).run(...args);return{success:true,meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}}}
 }}
 const env={PAYMENT_POLICY_MODE:"owner_standalone",DB:{prepare:statement},CACHE:{
  async get(key){if(failures.kv)throw Error('Fixture private KV outage');if(failures.beforeGet)failures.beforeGet(key);return cache.get(key)??null},
  async put(key,value,options){puts.push({key,value,options});cache.set(key,value)},
  async delete(key){deletes.push(key);cache.delete(key)}
 }};
 function request({method='GET',payload,body,requestOrigin=origin,credential=token,headers={},query=''}={}){
  const h={...(credential?{Authorization:'Bearer '+credential}:{}),...headers};
  if(method!=='GET'){h.Origin=requestOrigin;h['Content-Type']??='application/json'}
  return new Request(origin+'/api/session-location'+query,{method,headers:h,...(method==='GET'?{}:{body:body??JSON.stringify(payload??{latitude:23.71,longitude:90.41,accuracy:20,captured_at:now})})});
 }
 async function call(options={}){
  const req=request(options),response=await(options.method&&options.method!=='GET'?route.action:route.loader)({request:req,context:{cloudflare:{env}}});
  assert.equal(response.headers.get('Cache-Control'),'no-store');
  return{status:response.status,body:await response.json()};
 }
 async function workerCall(options={}){
  const req=request(options);
  const routed=options.path?new Request(new URL(options.path,origin),req):req;
  const response=await worker.fetch(routed,env,{waitUntil(){throw Error('Unexpected background work')}});
  assert.equal(response.headers.get('Cache-Control'),'no-store');
  assert.equal(response.headers.get('X-Content-Type-Options'),'nosniff');
  assert.equal(response.headers.get('X-Frame-Options'),'DENY');
  return{status:response.status,body:await response.json()};
 }
 const verified=()=>sqlite.prepare('SELECT last_verified_ms FROM staff_geo_active_sessions WHERE session_digest=?').get(digest)?.last_verified_ms;
 const events=()=>sqlite.prepare('SELECT * FROM staff_geo_session_checkpoints ORDER BY id').all();
 const unchangedSession=(expectedDeletes=[])=>{assert.equal(cache.get(sessionKey),original);assert.deepEqual(deletes,expectedDeletes);assert.equal(puts.filter(p=>p.key===sessionKey).length,0,'GPS must not extend or recreate the auth KV session')};
 return{sqlite,env,cache,puts,deletes,queries,failures,request,call,workerCall,verified,events,unchangedSession,close:()=>sqlite.close()};
}
test('alert and default policy survive five stale minutes, preserve RBAC, then refresh fresh GPS',async()=>{
 for(const mode of ['alert',null]){
  const f=await fixture({mode});try{
   const session=await auth.getStaffSession(f.env,f.request());
   assert.equal(session?.staffId,11);assert.deepEqual([...session.permissions].sort(),['customers.view','reports.view']);
   assert.equal(await auth.staffGeoPolicyMode(f.env,11),'alert');
   const probe=await f.call();assert.equal(probe.status,200);assert.equal(probe.body.required,true);assert.equal(probe.body.mode,'alert');assert.equal(probe.body.timeout_enforced,false);
   assert.equal(f.verified(),now-300_000,'A probe cannot fabricate a fresh fix');
   const result=await f.call({method:'POST'});assert.equal(result.status,200);assert.equal(result.body.mode,'alert');assert.equal(result.body.timeout_enforced,false);assert.equal(f.verified(),now);
   assert.equal(f.events()[0].event_type,'location_verified');f.unchangedSession();
  }finally{f.close()}
 }
});
test('alert outside records evidence without revoking or treating request flags as policy',async()=>{
 const f=await fixture();try{
  const r=await f.call({method:'POST',payload:{latitude:24,longitude:91,accuracy:20,captured_at:now,mode:'disabled',allowStale:true,geoEnforced:false}});
  assert.equal(r.status,200);assert.equal(r.body.decision,'alert');assert.equal(r.body.timeout_enforced,false);assert.equal(r.body.verdict,'outside','Other-branch office is not an approved staff site');
  assert.equal(f.events()[0].event_type,'geofence_alert');assert.equal(f.verified(),now);f.unchangedSession();
 }finally{f.close()}
});
test('current policy changes apply to the same monitored session without replacing its token',async()=>{
 const f=await fixture();try{
  let r=await f.call();assert.equal(r.status,200);assert.equal(r.body.required,true);assert.equal(r.body.mode,'alert');
  f.sqlite.exec("UPDATE staff_geo_login_policies SET mode='disabled' WHERE staff_id=11");
  r=await f.call({method:'POST',payload:{}});assert.equal(r.status,200);assert.equal(r.body.required,false);assert.equal(r.body.timeout_enforced,false);assert.equal(await auth.staffGeoPolicyMode(f.env,11),'disabled');
  f.unchangedSession();assert.equal(f.verified(),now-300_000,'Disabling monitoring does not fabricate a GPS fix');
  f.sqlite.exec("UPDATE staff_geo_login_policies SET mode='alert' WHERE staff_id=11");
  r=await f.call();assert.equal(r.status,200);assert.equal(r.body.required,true);assert.equal(r.body.mode,'alert');f.unchangedSession();
  f.sqlite.exec("UPDATE staff_geo_login_policies SET mode='block' WHERE staff_id=11");assert.equal(await auth.staffGeoPolicyMode(f.env,11),'block');
  r=await f.call();assert.equal(r.status,401);assert.equal(r.body.should_logout,true);assert.equal(f.cache.has(sessionKey),false);
  assert.equal(f.verified(),undefined);assert.equal(f.events().length,0);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM erp_audit_logs WHERE action='security.geofence.location_timeout'").get().n,1);
 }finally{f.close()}
});
test('current admin promotion and disabled policy immediately stop the GPS requirement',async()=>{
 for(const options of [{role:'admin',mode:'block'},{role:'super_admin',mode:'block'},{mode:'disabled'}]){
  const f=await fixture(options);try{
   if(options.role)f.sqlite.exec('DELETE FROM staff_branch_scopes WHERE staff_id=11');
   assert.equal((await auth.getStaffSession(f.env,f.request()))?.staffId,11);
   for(const request of [{},{method:'POST',payload:{}}]){const r=await f.call(request);assert.equal(r.status,200);assert.equal(r.body.required,false);assert.equal(r.body.timeout_enforced,false)}
   assert.equal(f.verified(),now-300_000);assert.equal(f.events().length,0);f.unchangedSession();
   assert.equal(f.queries.filter(q=>q.includes('SELECT last_verified_ms')).length,0,'Exempt accounts must not depend on geo metadata');
  }finally{f.close()}
 }
});
test('scoped administrator retains explicit geofence restrictions',async()=>{
 for(const role of ['admin','super_admin']){
  const active=await fixture({mode:'block',role,age:30_000});
  try{
   assert.equal((await auth.getStaffSession(active.env,active.request()))?.role,'scoped_admin');
   const response=await active.call();assert.equal(response.body.required,true);assert.equal(response.body.timeout_enforced,true);
  }finally{active.close()}
  const expired=await fixture({mode:'block',role});
  try{assert.equal(await auth.getStaffSession(expired.env,expired.request()),null)}finally{expired.close()}
 }
});
test('sessions originally without GPS retain their existing contract',async()=>{
 const f=await fixture({geoEnforced:false,geoRow:false,mode:'block'});try{
  const r=await f.call({method:'POST',payload:{}});assert.equal(r.status,200);assert.equal(r.body.required,false);assert.equal(r.body.timeout_enforced,false);f.unchangedSession();
 }finally{f.close()}
});
test('explicit block permits fresh inside fixes and preserves conservative accuracy behavior',async()=>{
 const f=await fixture({mode:'block',age:30_000});try{
  const probe=await f.call();assert.equal(probe.status,200);assert.equal(probe.body.mode,'block');assert.equal(probe.body.timeout_enforced,true);
  const inside=await f.call({method:'POST'});assert.equal(inside.status,200);assert.equal(inside.body.timeout_enforced,true);assert.equal(f.verified(),now);
  const r=await f.call({method:'POST',payload:{latitude:24,longitude:91,accuracy:500,captured_at:now}});
  assert.equal(r.status,200);assert.equal(r.body.verdict,'low_accuracy');assert.equal(r.body.decision,'alert');assert.equal(r.body.timeout_enforced,true);f.unchangedSession();
 }finally{f.close()}
});
test('explicit block outside revokes and audits; subsequent session use is rejected',async()=>{
 const f=await fixture({mode:'block',age:30_000});try{
  const r=await f.call({method:'POST',payload:{latitude:24,longitude:91,accuracy:20,captured_at:now,mode:'alert',allowStale:true}});
  assert.equal(r.status,403);assert.equal(r.body.should_logout,true);assert.equal(f.cache.has(sessionKey),false);assert.equal(f.verified(),undefined);
  assert.equal(f.events()[0].event_type,'geofence_block');const next=await f.call();assert.equal(next.status,401);assert.equal(next.body.should_logout,true);
 }finally{f.close()}
});
test('explicit block timeout cannot be bypassed by body, query or header flags',async()=>{
 const f=await fixture({mode:'block'});try{
  const r=await f.call({method:'POST',query:'?allowStale=true&mode=alert',headers:{'X-Geo-Mode':'alert'},payload:{latitude:23.71,longitude:90.41,accuracy:20,captured_at:now,allowStale:true,mode:'alert'}});
  assert.equal(r.status,401);assert.equal(r.body.should_logout,true);assert.equal(f.cache.has(sessionKey),false);assert.equal(f.verified(),undefined);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM erp_audit_logs WHERE action='security.geofence.location_timeout'").get().n,1);
  assert.equal(f.events().length,0);
 }finally{f.close()}
});
test('account active, login-enabled and revoked-after checks remain authoritative before geo',async()=>{
 for(const [change,role] of [["UPDATE staff SET is_active=0",'staff'],["UPDATE hrm_staff_account_controls SET login_enabled=0",'admin'],["UPDATE hrm_staff_account_controls SET revoked_after_ms="+now,'staff']]){
  const f=await fixture({mode:'block',role});try{
   f.sqlite.exec(change);const r=await f.call();assert.equal(r.status,401);assert.equal(r.body.should_logout,true);assert.equal(f.cache.has(sessionKey),false);
   assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM erp_audit_logs').get().n,0,'Account revocation is not a GPS timeout');
  }finally{f.close()}
 }
});
test('transient DB reads fail closed normally but return retryable API 503 without KV deletion',async()=>{
 for(const fragment of ['FROM staff s','FROM staff_geo_login_policies','FROM staff_role_assignments','FROM staff_geo_active_sessions']){
  const f=await fixture({mode:fragment.includes('active_sessions')?'block':'alert',age:20_000});try{
   f.failures.sql=sql=>sql.includes(fragment);
   assert.equal(await auth.getStaffSession(f.env,f.request()),null);
   await assert.rejects(()=>auth.getStaffSession(f.env,f.request(),false,{throwOnError:true}),/Fixture private DB outage/);
   for(const request of [{},{method:'POST'}]){const r=await f.call(request);assert.equal(r.status,503);assert.equal(r.body.retryable,true);assert.equal(r.body.should_logout,undefined);assert.doesNotMatch(JSON.stringify(r.body),/private|SELECT|Fixture/)}
   f.unchangedSession();
  }finally{f.close()}
 }
});
test('transient KV and checkpoint outages are retryable without ending a valid session',async()=>{
 for(const failure of ['kv','checkpoint','refresh']){
  const f=await fixture({age:20_000});try{
   if(failure==='kv')f.failures.kv=true;
   else f.failures.sql=sql=>sql.includes(failure==='checkpoint'?'INSERT INTO staff_geo_session_checkpoints':'UPDATE staff_geo_active_sessions');
   const r=await f.call({method:'POST'});assert.equal(r.status,503);assert.equal(r.body.retryable,true);assert.equal(r.body.should_logout,undefined);f.unchangedSession();
  }finally{f.close()}
 }
});
test('missing or rejected GPS yields 400 without expiry, evidence, or verification refresh',async()=>{
 for(const mode of ['alert','block']){
  const f=await fixture({mode,age:mode==='block'?20_000:300_000});try{
   const before=f.verified(),valid={latitude:23.71,longitude:90.41,accuracy:20,captured_at:now};
   // Number(null), Number(false) and Number([]) coerce to 0/1; those
   // malformed fixes must never trigger geofence revocation in block mode.
   for(const payload of [{},{...valid,latitude:null},{...valid,longitude:null},{...valid,latitude:false},{...valid,longitude:true},{...valid,latitude:[]},{...valid,longitude:{}},{...valid,latitude:""},{...valid,longitude:"   "},{...valid,accuracy:null},{...valid,accuracy:true},{...valid,captured_at:null},{...valid,latitude:91},{...valid,longitude:-181},{...valid,accuracy:0},{...valid,accuracy:10001},{...valid,captured_at:now-31_000},{...valid,captured_at:now+31_000}]){
    const r=await f.call({method:'POST',payload});assert.equal(r.status,400);assert.equal(r.body.should_logout,undefined);
   }
   assert.equal((await f.call({method:'POST',body:'{bad JSON'})).status,400);
   assert.equal(f.events().length,0);assert.equal(f.verified(),before);f.unchangedSession();
  }finally{f.close()}
 }
});
test('finite numeric-string GPS fixes remain accepted for existing clients',async()=>{
 for(const mode of ['alert','block']){
  const f=await fixture({mode,age:20_000});try{
   const r=await f.call({method:'POST',payload:{latitude:'23.71',longitude:'90.41',accuracy:'20',captured_at:String(now)}});
   assert.equal(r.status,200);
   assert.equal(r.body.verdict,'inside');
   assert.equal(f.verified(),now);
   f.unchangedSession();
  }finally{f.close()}
 }
});
test('generic method/origin/content errors do not instruct logout',async()=>{
 const f=await fixture();try{
  for(const [options,status] of [[{method:'POST',requestOrigin:'https://foreign.example.invalid'},403],[{method:'PUT'},403],[{method:'POST',headers:{'Content-Type':'text/plain'}},415]]){
   const r=await f.call(options);assert.equal(r.status,status);assert.equal(r.body.should_logout,undefined);
  }
  f.unchangedSession();assert.equal(f.events().length,0);
 }finally{f.close()}
});
test('missing, malformed, evicted and corrupt sessions still return authoritative 401',async()=>{
 const f=await fixture();try{
  for(const credential of [null,'invalid','b'.repeat(64)]){const r=await f.call({credential});assert.equal(r.status,401);assert.equal(r.body.should_logout,true)}
  for(const stored of ['{bad JSON','null','{}']){
   f.cache.set(sessionKey,stored);const r=await f.call();assert.equal(r.status,401);assert.equal(r.body.should_logout,true);
  }
  f.cache.delete(sessionKey);const r=await f.call({method:'POST'});assert.equal(r.status,401);assert.equal(r.body.should_logout,true);
 }finally{f.close()}
});
test('trusted stale refresh updates only existing metadata and never recreates an auth session',async()=>{
 const f=await fixture();try{
  assert.equal(await auth.refreshStaffGeoVerification(f.env,f.request()),false);assert.equal(f.verified(),now-300_000);
  assert.equal(await auth.refreshStaffGeoVerification(f.env,f.request(),{allowStale:true}),true);assert.equal(f.verified(),now);f.unchangedSession();
  f.sqlite.prepare('DELETE FROM staff_geo_active_sessions').run();
  assert.equal(await auth.refreshStaffGeoVerification(f.env,f.request(),{allowStale:true}),false);
  const r=await f.call({method:'POST'});assert.equal(r.status,503);assert.equal(r.body.should_logout,undefined);assert.equal(f.verified(),undefined);f.unchangedSession();
  f.cache.delete(sessionKey);assert.equal(await auth.refreshStaffGeoVerification(f.env,f.request(),{allowStale:true}),false);assert.equal(f.cache.has(sessionKey),false);
 }finally{f.close()}
});
test('concurrent KV eviction during a fresh location POST cannot revive the session',async()=>{
 const f=await fixture();try{
  let reads=0;f.failures.beforeGet=key=>{if(key===sessionKey&&++reads===3)f.cache.delete(sessionKey)};
  const r=await f.call({method:'POST'});assert.equal(r.status,401);assert.equal(r.body.should_logout,true);assert.equal(f.cache.has(sessionKey),false);
  assert.equal(f.puts.filter(p=>p.key===sessionKey).length,0);
 }finally{f.close()}
});
test('the existing explicit activity heartbeat still refreshes its finite TTL',async()=>{
 const f=await fixture();try{
  const session=await auth.getStaffSession(f.env,f.request(),true);assert.equal(session?.staffId,11);
  const write=f.puts.find(p=>p.key===sessionKey);assert.ok(write);assert.equal(write.options.expirationTtl,auth.REMEMBER_SESSION_TTL_SECONDS);
  const parsed=JSON.parse(write.value);assert.equal(parsed.createdAt,now-86_400_000);assert.equal(parsed.lastActivityAt,now);assert.equal(f.verified(),now-300_000);
 }finally{f.close()}
});
test('real Worker lets authenticated staff verify only their own location and retains origin/RBAC gates',async()=>{
 const f=await fixture();try{
  let before=dispatched;
  for(const options of [{},{method:'POST'}]){const r=await f.workerCall(options);assert.equal(r.status,200);assert.equal(r.body.mode,'alert')}
  assert.equal(dispatched,before+2,'Worker must route valid non-admin location requests');f.unchangedSession();
  before=dispatched;
  for(const options of [{method:'POST',requestOrigin:'https://foreign.example.invalid'},{path:'/api/session-location-extra'},{path:'/api/unknown-admin-route'},{path:'/staff-permissions'}]){
   const r=await f.workerCall(options);assert.equal(r.status,403);assert.equal(r.body.should_logout,undefined);
  }
  assert.equal(dispatched,before,'Self-location exception cannot weaken other route or origin checks');f.unchangedSession();
 }finally{f.close()}
});
test('real Worker keeps protected API and menu navigation on retryable session-store outages',async()=>{
 for(const kind of ['DB','RBAC','KV']){
  const f=await fixture();try{
   if(kind==='DB')f.failures.sql=sql=>sql.includes('FROM staff s');
   else if(kind==='RBAC')f.failures.sql=sql=>sql.includes('FROM staff_role_assignments');
   else f.failures.kv=true;
   const before=dispatched;
   for(const options of [{},{method:'POST'}]){
    const r=await f.workerCall(options);
    assert.equal(r.status,503);assert.equal(r.body.retryable,true);assert.equal(r.body.should_logout,undefined);
   }
   const api=await f.workerCall({path:'/api/unknown-admin-route'});
   assert.equal(api.status,503,'A transient auth query failure must not appear as 401 on menu API requests');
   assert.equal(api.body.retryable,true);assert.equal(api.body.should_logout,undefined);
   const documentResponse=await worker.fetch(
    new Request(origin+'/staff-permissions',f.request()),f.env,{waitUntil(){throw Error('No background work expected')}}
   );
   assert.equal(documentResponse.status,503,'A transient session outage must not redirect a protected page to login');
   assert.equal(documentResponse.headers.get('Location'),null);
   assert.equal(documentResponse.headers.get('X-Remix-Redirect'),null);
   assert.equal(documentResponse.headers.get('Cache-Control'),'no-store');
   assert.match(await documentResponse.text(),/Session verification temporarily unavailable/);
   assert.equal(dispatched,before,'Unavailable auth never reaches a protected route handler');
   f.unchangedSession();
  }finally{f.close()}
 }
 const expired=await fixture();try{
  const api=await expired.workerCall({path:'/api/unknown-admin-route',credential:'b'.repeat(64)});
  assert.equal(api.status,401,'Missing/revoked sessions still return actual 401');
  assert.equal(api.body.should_logout,true,'All protected staff APIs signal a confirmed invalid session');
  const protectedPage=await worker.fetch(new Request(origin+'/staff-permissions',{headers:{Authorization:'Bearer '+'b'.repeat(64)}}),expired.env,{waitUntil(){}});
  assert.equal(protectedPage.status,302,'Invalid sessions must still redirect protected pages');
  assert.match(protectedPage.headers.get('Location')||'',/\/login$/);
  expired.unchangedSession();
 }finally{expired.close()}
});
test('real Worker confirms invalid and block-expired sessions as 401 before route dispatch',async()=>{
 for(const staleBlock of [false,true]){
  const f=await fixture({mode:staleBlock?'block':'alert'});try{
   const before=dispatched;
   const r=await f.workerCall(staleBlock?{}:{credential:'b'.repeat(64)});
   assert.equal(r.status,401);assert.equal(r.body.should_logout,true);assert.equal(dispatched,before);
   if(staleBlock)assert.equal(f.cache.has(sessionKey),false);else f.unchangedSession();
  }finally{f.close()}
 }
});
test('real Worker retains explicit outside-area block enforcement and account revocation',async()=>{
 const f=await fixture({mode:'block',age:20_000});try{
  const r=await f.workerCall({method:'POST',payload:{latitude:24,longitude:91,accuracy:20,captured_at:now}});
  assert.equal(r.status,403);assert.equal(r.body.should_logout,true);assert.equal(f.cache.has(sessionKey),false);assert.equal(f.events()[0].event_type,'geofence_block');
 }finally{f.close()}
 const revoked=await fixture();try{
  revoked.sqlite.exec('UPDATE hrm_staff_account_controls SET login_enabled=0');
  const r=await revoked.workerCall();assert.equal(r.status,401);assert.equal(r.body.should_logout,true);assert.equal(revoked.cache.has(sessionKey),false);
 }finally{revoked.close()}
});
test('transient D1 read retries recover without weakening authorization',async()=>{
 const f=await fixture();try{
  let attempts=0;f.failures.sql=null;
  const original=f.env.DB.prepare;
  f.env.DB.prepare=function(sql){const statement=original(sql);if(!sql.includes('FROM staff s'))return statement;return {...statement,bind(...args){const bound=statement.bind(...args);return {...bound,async first(){if(++attempts<=2)throw Error('D1 temporarily unavailable');return bound.first()}}}}};
  assert.equal((await auth.getStaffSession(f.env,f.request(),false,{throwOnError:true}))?.staffId,11);assert.equal(attempts,3);
  f.sqlite.exec('UPDATE hrm_staff_account_controls SET login_enabled=0');
  assert.equal(await auth.getStaffSession(f.env,f.request()),null,'Revocation must remain authoritative');
 }finally{f.close()}
});
test('activity writes are throttled for three minutes without caching authorization',async()=>{
 const f=await fixture();try{
  await auth.getStaffSession(f.env,f.request(),true);const writes=f.puts.length;
  now+=120_000;await auth.getStaffSession(f.env,f.request(),true);assert.equal(f.puts.length,writes);
  now+=60_000;await auth.getStaffSession(f.env,f.request(),true);assert.equal(f.puts.length,writes+1);
 }finally{f.close()}
});
test('explicit GET scope deduplicates reads but never shares across requests or bindings',async()=>{
 const f=await fixture();try{
  const req=f.request();auth.beginStaffVerification(f.env,req);
  const before=f.queries.length;
  const [a,b]=await Promise.all([auth.getStaffSession(f.env,req),auth.getStaffSession(f.env,req)]);
  assert.equal(a?.staffId,11);assert.equal(b?.staffId,11);
  assert.equal(f.queries.slice(before).filter(q=>q.includes('FROM staff s')).length,1);
  a.permissions.push('fixture-only');assert.ok(!b.permissions.includes('fixture-only'));
  f.sqlite.exec('UPDATE hrm_staff_account_controls SET login_enabled=0');
  assert.equal(await auth.getStaffSession(f.env,f.request()),null);
 }finally{f.close()}
});
test('diagnostic reasons never expose raw database or token details',async()=>{
 assert.equal(auth.sessionVerifyReason(Error('D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.')),'D1_OVERLOAD');
 assert.equal(auth.sessionVerifyReason(Error('D1_ERROR: LIKE or GLOB pattern too complex: SQLITE_ERROR')),'D1_PATTERN_LIMIT');
});
test('signed continuity survives two transient read retries without granting route access or extending its deadline',async()=>{
 const f=await fixture();
 try{
  f.env.SESSION_GRACE_HMAC_KEY='b'.repeat(64);f.env.PAYMENT_POLICY_MODE='owner_standalone';
  const doc=(path,cookie,method='GET')=>new Request(origin+path,{method,headers:{Cookie:cookie}});
  const base='jupiter_session='+token,headers=new Headers();
  await continuity.issueContinuity(f.env,doc('/',base),'staff',token,headers);
  const proof=headers.get('Set-Cookie').split(';')[0],cookie=base+'; '+proof;
  assert.match(headers.get('Set-Cookie'),/Secure; HttpOnly; SameSite=Strict; Max-Age=300/);
  assert.ok(await continuity.hasContinuity(f.env,doc('/',cookie),'staff',token));
  assert.equal(await continuity.hasContinuity(f.env,doc('/',cookie),'client',token),false);
  assert.equal(await continuity.hasContinuity(f.env,doc('/',cookie),'staff','e'.repeat(64)),false);
  const read=f.env.CACHE.get.bind(f.env.CACHE);let tries=0;
  f.env.CACHE.get=async key=>{if(key===sessionKey){tries++;throw Error('KV network timeout')}return read(key)};
  const before=dispatched,start=Date.now(),res=await worker.fetch(doc('/staff-permissions',cookie),f.env,{});
  assert.equal(res.status,200);assert.equal(res.headers.get('X-Session-State'),'grace');assert.match(await res.text(),/http-equiv="refresh"/);
  assert.equal(tries,3);assert.ok(Date.now()-start>=675);assert.equal(res.headers.get('Set-Cookie'),null);assert.equal(dispatched,before);
  const api=await worker.fetch(doc('/api/unknown-admin-route',cookie,'POST'),f.env,{});assert.equal(api.status,503);assert.equal(dispatched,before);
  const transport=await worker.fetch(doc('/staff-permissions.data',cookie),f.env,{});assert.equal(transport.headers.get('X-Remix-Reload-Document'),'true');
  f.env.CACHE.get=async key=>key==='auth:revoked:'+token?'1':read(key);
  const revoked=await worker.fetch(doc('/staff-permissions',cookie),f.env,{});assert.equal(revoked.status,302);assert.equal(revoked.headers.get('X-Session-State'),null);
  const initial=now;try{now+=300000;assert.equal(await continuity.hasContinuity(f.env,doc('/',cookie),'staff',token),false)}finally{now=initial}
 }finally{f.close()}
});
test('a superseded D1 activity heartbeat cannot log out a still-valid staff session',async()=>{
 const heartbeat=loadTs('app/routes/api.session-heartbeat.tsx',{
  '../lib/auth.server':auth,'../lib/session-continuity.server':continuity,
  '../lib/client-auth.server':new Proxy({},{get(){return()=>{throw Error('Unexpected client authentication')}}})
 });
 for(const outcome of ['normal','newer','revoked','expired','disabled','permission-change','block','read-failure','transient-recovered','transient-exhausted','foreign-identity','other-tenant','role-disabled','grace-exhausted']){
  const f=await fixture();try{
   f.env.STAFF_SESSION_D1_MODE='authoritative';
   f.env.PAYMENT_POLICY_MODE='owner_standalone';
   f.sqlite.exec('CREATE TABLE staff_auth_session_records(tenant_id TEXT,session_digest TEXT,staff_id INTEGER,created_at_ms INTEGER,last_activity_at_ms INTEGER,expires_at_ms INTEGER,geo_enforced INTEGER,remember_me INTEGER,revoked_at_ms INTEGER,PRIMARY KEY(tenant_id,session_digest))');
   f.sqlite.prepare('INSERT INTO staff_auth_session_records VALUES(?,?,?,?,?,?,?,?,NULL)').run('owner_standalone',digest,11,now-86400000,now-181000,now+86400000,1,1);
   if(outcome==='foreign-identity'){
    f.sqlite.exec("INSERT INTO staff VALUES(12,'Other fixture','other@example.invalid','staff',1); INSERT INTO hrm_staff_account_controls VALUES(12,1,0)");
   }
   const original=f.env.DB.prepare;let touches=0,reads=0,unavailable=false,remainingReadFailures=0;
   f.env.DB.batch=async statements=>{f.sqlite.exec('BEGIN');try{const results=[];for(const s of statements)results.push(await s.run());f.sqlite.exec('COMMIT');return results;}catch(error){f.sqlite.exec('ROLLBACK');throw error;}};
   f.env.DB.prepare=sql=>{
    const stmt=original(sql);
    return {...stmt,bind(...args){const bound=stmt.bind(...args);return {...bound,
     async first(){if(sql.includes('FROM staff_auth_session_records')){reads++;if(unavailable)throw Error('Fixture private session read failure');if(remainingReadFailures>0){remainingReadFailures--;throw Error('D1_ERROR: temporarily unavailable');}}return bound.first()},
     async run(){
      if(sql.startsWith('UPDATE staff_auth_session_records SET last_activity_at_ms=')){
       touches++;
       if(outcome!=='normal'){
        // Another request's newer heartbeat commits before this older write.
        f.sqlite.prepare('UPDATE staff_auth_session_records SET last_activity_at_ms=?,expires_at_ms=? WHERE tenant_id=? AND session_digest=?').run(now+50,now+86400050,'owner_standalone',digest);
        if(outcome==='revoked')f.sqlite.prepare('UPDATE staff_auth_session_records SET revoked_at_ms=?').run(now);
        if(outcome==='expired')f.sqlite.prepare('UPDATE staff_auth_session_records SET expires_at_ms=?').run(now-1);
        if(outcome==='disabled')f.sqlite.exec('UPDATE hrm_staff_account_controls SET login_enabled=0');
        if(outcome==='permission-change')f.sqlite.exec('UPDATE hrm_staff_permission_overrides SET allowed=0 WHERE permission_id=3');
        if(outcome==='block')f.sqlite.exec("UPDATE staff_geo_login_policies SET mode='block'");
        if(outcome==='read-failure')unavailable=true;
        if(outcome==='transient-recovered')remainingReadFailures=1;
        if(outcome==='transient-exhausted'||outcome==='grace-exhausted')remainingReadFailures=3;
        if(outcome==='foreign-identity')f.sqlite.prepare('UPDATE staff_auth_session_records SET staff_id=12 WHERE tenant_id=? AND session_digest=?').run('owner_standalone',digest);
        if(outcome==='other-tenant')f.sqlite.prepare("UPDATE staff_auth_session_records SET tenant_id='other' WHERE tenant_id=? AND session_digest=?").run('owner_standalone',digest);
        if(outcome==='role-disabled')f.sqlite.exec('UPDATE roles SET is_active=0 WHERE id=1');
       }
      }
      return bound.run();
     }
    }}};
   };
   let cookie='jupiter_session='+token;
   const makeRequest=()=>new Request(origin+'/api/session-heartbeat',{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},body:'{}'});
   if(outcome==='grace-exhausted'){
    f.env.SESSION_GRACE_HMAC_KEY='b'.repeat(64);
    const headers=new Headers();
    await continuity.issueContinuity(f.env,makeRequest(),'staff',token,headers);
    cookie+='; '+headers.get('Set-Cookie').split(';')[0];
   }
   const request=makeRequest();
   const response=await heartbeat.action({request,context:{cloudflare:{env:f.env}}});
   const result=await response.json();
   const valid=['normal','newer','permission-change','transient-recovered','role-disabled','grace-exhausted'].includes(outcome);
   const retryable=['read-failure','transient-exhausted'].includes(outcome);
   assert.equal(response.status,valid?200:retryable?503:401,outcome);
   assert.equal(Boolean(result.should_logout),!valid&&!retryable,outcome);
   assert.equal(touches,1,'Never retry the activity mutation');
   assert.equal(reads,outcome==='normal'?1:outcome==='transient-recovered'?3:['transient-exhausted','grace-exhausted'].includes(outcome)?4:2,'Only ambiguous zero-row activity needs re-verification; retry transient reads only');
   const row=f.sqlite.prepare('SELECT * FROM staff_auth_session_records').get();
   assert.equal(row.last_activity_at_ms,outcome==='normal'?now:now+50,'An older heartbeat must not overwrite newer activity');
   if(outcome==='permission-change'||outcome==='role-disabled'){
    const session=await auth.getStaffSession(f.env,f.request(),false,{throwOnError:true});
    assert.ok(session);assert.deepEqual([...session.permissions].sort(),outcome==='permission-change'?['customers.view']:['reports.view']);
   }
   if(outcome==='grace-exhausted'){
    assert.equal(result.session_state,'grace');
    assert.equal(response.headers.get('Set-Cookie'),null,'An unverified heartbeat must not renew the continuity receipt or session');
   }
   if(outcome==='revoked'||outcome==='disabled'||outcome==='block')assert.notEqual(row.revoked_at_ms,null);
   if(retryable)assert.equal(result.retryable,true);
   assert.equal(f.puts.length,0,'D1 sessions never fall back to KV');
  }finally{f.close()}
 }
});

test('client heartbeat rejects corrupt stored sessions without confusing them with storage outages',async()=>{
 const clientAuth=loadTs('app/lib/client-auth.server.ts',{'./auth.server':auth});
 const heartbeat=loadTs('app/routes/api.session-heartbeat.tsx',{
  '../lib/auth.server':auth,'../lib/session-continuity.server':continuity,'../lib/client-auth.server':clientAuth
 });
 const scenarios=[
  ...['{bad JSON','null','true','1','"fixture"','[]','{}','{"customerId":true}','{"customerId":[1]}','{"customerId":{}}','{"customerId":null}','{"customerId":0}','{"customerId":-1}','{"customerId":1.5}','{"customerId":""}','{"customerId":"invalid"}'].map(raw=>({raw,status:401,reads:0,writes:0})),
  {raw:null,status:401,reads:0,writes:0},
  {raw:'{"customerId":1}',status:401,reads:0,writes:0,revoked:true},
  {raw:'{"customerId":1}',status:401,reads:1,writes:0,disabled:true},
  {raw:'{"customerId":1}',status:503,reads:1,writes:0,fail:'db'},
  {raw:'{"customerId":1}',status:503,reads:0,writes:0,fail:'kv'},
  {raw:'{"customerId":1}',status:200,reads:1,writes:1},
  {raw:'{"customerId":"1"}',status:200,reads:1,writes:1}
 ];
 for(const scenario of scenarios){
  const f=await fixture();try{
   f.sqlite.exec("CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,client_code TEXT,status TEXT); CREATE TABLE customer_portal_auth(customer_id INTEGER PRIMARY KEY,is_enabled INTEGER); INSERT INTO customers VALUES(1,'Synthetic customer','FIXTURE','active'); INSERT INTO customer_portal_auth VALUES(1,1)");
   const key='client-auth:session:'+token,revokedKey='client-auth:revoked:'+token;
   if(scenario.raw!==null)f.cache.set(key,scenario.raw);
   if(scenario.revoked)f.cache.set(revokedKey,'1');
   if(scenario.disabled)f.sqlite.exec('UPDATE customer_portal_auth SET is_enabled=0 WHERE customer_id=1');
   if(scenario.fail==='db')f.failures.sql=sql=>sql.includes('FROM customers c');
   if(scenario.fail==='kv')f.failures.kv=true;
   const req=new Request(origin+'/api/client/session-heartbeat',{method:'POST',headers:{Origin:origin,Cookie:'jupiter_client_session='+token,'Content-Type':'application/json'},body:'{}'});
   const response=await heartbeat.action({request:req,context:{cloudflare:{env:f.env}}});
   const result=await response.json();
   assert.equal(response.status,scenario.status,JSON.stringify(scenario));
   assert.equal(Boolean(result.should_logout),scenario.status===401);
   assert.equal(Boolean(result.retryable),scenario.status===503);
   assert.equal(f.queries.filter(sql=>sql.includes('FROM customers c')).length,scenario.reads);
   assert.equal(f.puts.filter(p=>p.key===key).length,scenario.writes);
   assert.equal((response.headers.get('Set-Cookie')||'').includes('jupiter_client_session='),scenario.status===200);
   assert.equal(response.headers.get('Cache-Control'),'no-store');
   // Authoritative disabled-account verification removes only its client KV session.
   // Corrupt, missing, revoked and unavailable reads must not delete any session.
   assert.equal(f.cache.get(key),scenario.disabled||scenario.raw===null?undefined:scenario.raw,JSON.stringify(scenario));
   f.unchangedSession(scenario.disabled?[key]:[]);
  }finally{f.close()}
 }
});

test('corrupt client receipts cannot abort password-change revocation across KV pages',async()=>{
 const clientAuth=loadTs('app/lib/client-auth.server.ts',{'./auth.server':auth});
 const f=await fixture();try{
  f.sqlite.exec("CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,client_code TEXT,status TEXT); CREATE TABLE customer_portal_auth(customer_id INTEGER PRIMARY KEY,password_hash TEXT,password_salt TEXT,iterations INTEGER,is_enabled INTEGER,password_changed_at TEXT,updated_at TEXT); INSERT INTO customers VALUES(1,'Synthetic A','FIXTURE-A','active'),(2,'Synthetic B','FIXTURE-B','active'); INSERT INTO customer_portal_auth VALUES(1,'old-a','salt',1,1,NULL,NULL),(2,'old-b','salt',1,1,NULL,NULL)");
  const prefix='client-auth:session:',rev='client-auth:revoked:';
  const id=n=>String(n).padStart(64,'0');
  const receipts=['null','{broken','{"customerId":true}','{"customerId":[1]}','{"customerId":1}','{"customerId":"1"}','{"customerId":2}','[]','{"customerId":0}','{"customerId":"2"}'];
  for(let n=1;n<=receipts.length;n++)f.cache.set(prefix+id(n),receipts[n-1]);
  const cursors=[];
  f.env.CACHE.list=async({prefix:requested,cursor})=>{
   assert.equal(requested,prefix);cursors.push(cursor);
   const nums=cursor?[6,7,8,9,10,11]:[1,2,3,4,5];
   return {keys:nums.map(n=>({name:prefix+id(n)})),list_complete:Boolean(cursor),cursor:cursor?undefined:'fixture-next-page'};
  };
  const password=['synthetic','password','only'].join('-');
  await clientAuth.setClientPassword(f.env,1,password);
  assert.deepEqual(cursors,[undefined,'fixture-next-page']);
  for(const n of [1,2,3,4,8,9]){
   assert.equal(f.cache.has(prefix+id(n)),false);
   assert.equal(f.cache.has(rev+id(n)),false);
  }
  for(const n of [5,6]){
   assert.equal(f.cache.has(prefix+id(n)),false);
   assert.equal(f.cache.get(rev+id(n)),'1');
   assert.equal(await clientAuth.getClientSession(f.env,new Request(origin,{headers:{Cookie:'jupiter_client_session='+id(n)}})),null);
  }
  for(const n of [7,10]){
   assert.equal(f.cache.get(prefix+id(n)),receipts[n-1]);
   assert.equal(f.cache.has(rev+id(n)),false);
   assert.equal((await clientAuth.getClientSession(f.env,new Request(origin,{headers:{Cookie:'jupiter_client_session='+id(n)}})))?.customerId,2);
  }
  const changed=f.sqlite.prepare('SELECT password_hash,password_salt,iterations FROM customer_portal_auth WHERE customer_id=1').get();
  assert.equal(await auth.verifyPassword(password,changed.password_hash,changed.password_salt,changed.iterations),true);
  assert.equal(f.sqlite.prepare('SELECT password_hash FROM customer_portal_auth WHERE customer_id=2').get().password_hash,'old-b');
  assert.equal(f.cache.get(sessionKey),JSON.stringify({staffId:11,createdAt:now-86_400_000,geoEnforced:true,rememberMe:true}));
  assert.equal(f.deletes.includes(sessionKey),false);
 }finally{f.close()}
});
let failed=0;
for(const {name,run} of cases){try{await run();console.log('PASS '+name)}catch(error){failed++;console.error('FAIL '+name+'\n  '+error.message)}}
console.log(`${cases.length-failed}/${cases.length} real session/location policy regressions passed`);
if(failed)process.exitCode=1;

