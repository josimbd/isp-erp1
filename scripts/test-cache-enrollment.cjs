const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const ts=require('typescript'),{DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'..'),src=path.join(root,'app/lib'),sha=async v=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(v))).toString('hex');
const stub={
 [path.join(src,'auth.server.ts')]:{digestHex:sha,isSameOrigin:r=>r.headers.get('Origin')===new URL(r.url).origin,getStaffSession:async e=>e.actor,hasPermission:(a,p)=>a.permissions.includes(p)},
 [path.join(src,'installation-identity.server.ts')]:{installationTenant:async e=>e.tenant},
 [path.join(src,'enterprise-controls.server.ts')]:{centralControls:async e=>e.policy,featureEnabled:async()=>true},
 [path.join(src,'module-access.server.ts')]:{moduleAccess:async e=>({has:k=>e.entitled&&k==='mikrotik'})},
 [path.join(src,'cascade.server.ts')]:{cascade:async e=>({pathLevel:()=>e.level,permission:p=>!e.denied?.includes(p)})},
 [path.join(src,'master-settings-access.server.ts')]:{tenantSettingsAdmin:async e=>e.admin,platformSettingsOwner:async e=>e.platformOwner},
 [path.join(src,'hardware-permissions.server.ts')]:{hardwareAccess:async()=>({head:true})},
 [path.join(src,'hardware-permissions.ts')]:{hardwareAllowed:()=>true},
 [path.join(src,'device-visibility.server.ts')]:{deviceOverrides:async()=>[]},
};
Module._extensions['.ts']=function(m,file){if(stub[file]){m.exports=stub[file];return;}const out=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true,fileName:file});assert.equal(out.diagnostics.length,0,file);m._compile(out.outputText,file);};
const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
for(let n=0;n<2;n++){db.exec(fs.readFileSync(path.join(root,'migrations/add_cache_server_module.sql'),'utf8'));db.exec(fs.readFileSync(path.join(root,'migrations/add_cache_enrollment_intents.sql'),'utf8'));}
let queue=Promise.resolve();
const D1={prepare(sql){return {async first(){return db.prepare(sql).get()||null},async all(){return {success:true,meta:{size_after:500000},results:db.prepare(sql).all()}},bind(...v){return {async run(){return {success:true,meta:{changes:Number(db.prepare(sql).run(...v).changes)}}},async all(){return {results:db.prepare(sql).all(...v)}},async first(){return db.prepare(sql).get(...v)||null}}}}},batch(statements){const run=queue.then(async()=>{db.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());db.exec('COMMIT');return out;}catch(error){db.exec('ROLLBACK');throw error;}});queue=run.catch(()=>{});return run;}};
const routes={owner:require(path.join(root,'app/routes/api.superadmin.cache-enrollment.ts')),agent:require(path.join(root,'app/routes/api.cache.enroll.ts')),download:require(path.join(root,'app/routes/api.cache.download.$os.ts')),licenses:require(path.join(root,'app/routes/api.superadmin.cache-licenses.ts'))};
const env={DB:D1,tenant:'owner_standalone',PAYMENT_POLICY_MODE:'owner_standalone',entitled:true,admin:true,platformOwner:true,level:3,policy:{},actor:{staffId:7,role:'super_admin',permissions:['cache.server.view','cache.server.manage','cache.server.license']}};
const ids=Array.from({length:7},()=>crypto.randomUUID());
db.exec("CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER);CREATE TABLE hrm_staff_account_controls(staff_id INTEGER,login_enabled INTEGER);CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);CREATE TABLE staff_branch_scopes(staff_id INTEGER);CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER);INSERT INTO staff VALUES(7,'super_admin',1);");
db.prepare("INSERT INTO cache_module_settings(isp_id) VALUES(?)").run(env.tenant);
for(const id of ids)db.prepare("INSERT INTO cache_nodes(isp_id,id,name) VALUES(?,?,'Fixture')").run(env.tenant,id);
const issue=node_id=>({operation:'issue',node_id,expires_at:new Date(Date.now()+600000).toISOString(),license_expires_at:new Date(Date.now()+86400000).toISOString(),license_mode:'standalone'});
async function call(route,body,e=env,headers={},url='https://erp.fixture.net/api/cache/enroll',params={os:'windows'}){
 const request=new Request(url,body===undefined?{headers}:{method:'POST',body:JSON.stringify(body),headers:{Origin:new URL(url).origin,'Content-Type':'application/json',...headers}});
 const response=await routes[route][body===undefined?'loader':'action']({request,context:{cloudflare:{env:e}},params});
 return {status:response.status,data:await response.json(),headers:response.headers};
}
const agentEnv={...env,actor:null};
const auth=grant=>({Authorization:'Bearer '+grant});
(async()=>{let pass=0;const check=async(name,fn)=>{await fn();console.log('PASS '+name);pass++};let grant,stage,intent;
 await check('schema additive and default OFF; owner RBAC, CSRF and central HOLD',async()=>{
  assert.equal(db.prepare('SELECT enabled FROM cache_module_settings').get().enabled,0);
  assert.equal((await call('owner',issue(ids[0]),{...env,platformOwner:false})).status,403);
  assert.equal((await call('owner',issue(ids[0]),{...env,actor:{...env.actor,permissions:[]}})).status,403);
  assert.equal((await call('owner',issue(ids[0]),env,{Origin:'https://other.fixture.net'})).status,403);
  assert.equal((await call('owner',issue(ids[0]),{...env,PAYMENT_POLICY_MODE:'central_managed',policy:{'feature.cache_server_module':'allow'}})).status,403);
  assert.equal((await call('owner',{...issue(ids[0]),tenant_id:'other'})).status,400);
 });
 await check('issue one-time random grant; at rest hash only, metadata safe',async()=>{
  const result=await call('owner',issue(ids[0]));assert.equal(result.status,200,result.data.error);grant=result.data.enrollment_grant;intent=result.data.intent_id;
  assert.match(grant,/^enroll_[0-9a-f]{64}$/);
  assert.equal(db.prepare('SELECT grant_hash FROM cache_enrollment_intents WHERE intent_id=?').get(intent).grant_hash,await sha(grant));
  const metadata=(await call('owner')).data;
  assert(!JSON.stringify(metadata).includes(grant));assert(!JSON.stringify(metadata).includes('grant_hash'));assert(!JSON.stringify(metadata).includes('fingerprint_digest'));
  assert.equal((await call('owner',{...issue(ids[1]),expires_at:new Date(Date.now()+16*60000).toISOString()})).status,400);
 });
 await check('UUID never sufficient; bearer tenant binding, no client-controlled authority',async()=>{
  const device_id=crypto.randomUUID();
  assert.equal((await call('agent',{device_id},agentEnv)).status,401);
  assert.equal((await call('agent',{device_id},agentEnv,auth('enroll_'+ '0'.repeat(64)))).status,401);
  assert.equal((await call('agent',{device_id,isp_id:'other'},agentEnv,auth(grant))).status,400);
  assert.equal((await call('agent',{device_id},{...agentEnv,tenant:'other'},auth(grant))).status,401);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_licenses').get().n,0);
 });
 await check('consume grant atomically; scoped fingerprint hash; no stage secret replay',async()=>{
  const device_id=crypto.randomUUID(),result=await call('agent',{device_id},agentEnv,auth(grant));assert.equal(result.status,200,result.data.error);stage=result.data.stage_key;
  assert.match(stage,/^cache_[0-9a-f]{64}$/);assert.equal(result.data.node_id,ids[0]);
  const row=db.prepare('SELECT * FROM cache_enrollment_intents WHERE intent_id=?').get(intent),license=db.prepare('SELECT * FROM cache_licenses WHERE key_id=?').get(row.stage_key_id);
  assert(row.consumed_at_ms!==null);assert.equal(row.fingerprint_digest,await sha(JSON.stringify(['cache-enrollment-device-v1',env.tenant,device_id])));
  assert.equal(license.key_hash,await sha(stage));assert.equal(license.node_id,ids[0]);assert.equal(license.license_mode,'standalone');
  assert(!JSON.stringify(row).includes(device_id));assert(!JSON.stringify(row).includes(grant));assert(!JSON.stringify(license).includes(stage));assert(!JSON.stringify(db.prepare('SELECT * FROM cache_system_logs').all()).includes(stage));
  const replay=await call('agent',{device_id},agentEnv,auth(grant));assert.equal(replay.status,409);assert(!JSON.stringify(replay.data).includes(stage));assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_licenses').get().n,1);
  assert.equal(db.prepare('SELECT enabled FROM cache_module_settings').get().enabled,0);
 });
 await check('owner must revoke unreleased license, no old credential recovery',async()=>{
  assert.equal((await call('owner',issue(ids[0]))).status,409);
  const key=db.prepare('SELECT key_id,revision FROM cache_licenses WHERE node_id=?').get(ids[0]);
  assert.equal((await call('licenses',{operation:'suspend',key_id:key.key_id,revision:key.revision})).status,200);
  assert.equal((await call('owner',issue(ids[0]))).status,409);
  assert.equal((await call('licenses',{operation:'revoke',key_id:key.key_id,revision:key.revision+1})).status,200);
  const fresh=await call('owner',issue(ids[0]));assert.equal(fresh.status,200);assert.notEqual(fresh.data.enrollment_grant,grant);
 });
 await check('expired and revoked grants deny; superseded grant cannot be redeemed',async()=>{
  const expired=await call('owner',issue(ids[1]));assert.equal(expired.status,200);
  const realNow=Date.now;Date.now=()=>realNow()+11*60000;try{assert.equal((await call('agent',{device_id:crypto.randomUUID()},agentEnv,auth(expired.data.enrollment_grant))).status,401);}finally{Date.now=realNow;}
  const a=await call('owner',issue(ids[2])),b=await call('owner',issue(ids[2]));assert.equal(a.status,200);assert.equal(b.status,200);
  assert.equal((await call('agent',{device_id:crypto.randomUUID()},agentEnv,auth(a.data.enrollment_grant))).status,401);
  assert.equal((await call('owner',{operation:'revoke',intent_id:b.data.intent_id,revision:1})).status,200);
  assert.equal((await call('agent',{device_id:crypto.randomUUID()},agentEnv,auth(b.data.enrollment_grant))).status,401);
 });
 await check('grant ceases authorizing when issuer is no longer an active unscoped owner',async()=>{
  const issued=await call('owner',issue(ids[6]));assert.equal(issued.status,200);
  const tryEnroll=()=>call('agent',{device_id:crypto.randomUUID()},agentEnv,auth(issued.data.enrollment_grant));
  db.prepare('UPDATE staff SET is_active=0 WHERE id=7').run();assert.equal((await tryEnroll()).status,401);
  db.prepare('UPDATE staff SET is_active=1 WHERE id=7').run();db.prepare('INSERT INTO staff_branch_scopes VALUES(7)').run();assert.equal((await tryEnroll()).status,401);
  db.prepare('DELETE FROM staff_branch_scopes WHERE staff_id=7').run();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_licenses WHERE node_id=?').get(ids[6]).n,0);
 });
 await check('concurrent consume exactly one succeeds and no duplicate credential',async()=>{
  const a=await call('owner',issue(ids[3]));assert.equal(a.status,200);
  const results=await Promise.all([call('agent',{device_id:crypto.randomUUID()},agentEnv,auth(a.data.enrollment_grant)),call('agent',{device_id:crypto.randomUUID()},agentEnv,auth(a.data.enrollment_grant))]);
  assert.deepEqual(results.map(x=>x.status).sort(),[200,409]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_licenses WHERE node_id=?').get(ids[3]).n,1);
  assert.equal(results.filter(r=>Object.hasOwn(r.data,'stage_key')).length,1);
 });
 await check('authenticated HTTPS descriptor POST only; current origin, no raw token in URL',async()=>{
  const count=()=>db.prepare('SELECT COUNT(*) AS n FROM cache_enrollment_intents').get().n;
  const before=count();assert.equal((await call('download')).status,405);assert.equal(count(),before);
  assert.equal((await call('download',issue(ids[4]),env,{},'http://erp.fixture.net/api/cache/download/windows')).status,403);assert.equal(count(),before);
  const result=await call('download',issue(ids[4]),env,{},'https://erp.fixture.net/api/cache/download/windows');
  assert.equal(result.status,200,result.data.error);assert.equal(result.data.erp_origin,'https://erp.fixture.net');assert.equal(result.data.enrollment_endpoint,'/api/cache/enroll');assert.equal(result.data.os,'windows');
  assert.match(result.headers.get('content-disposition'),/attachment/);assert.match(result.headers.get('cache-control'),/no-store/);assert(!result.data.erp_origin.includes(result.data.enrollment_grant));
  assert.equal((await call('download',issue(ids[5]),env,{},'https://erp.fixture.net/api/cache/download/other',{os:'other'})).status,404);
 });
 console.log(pass+' isolated provisioning cases PASS; no real grants, credentials or network calls.');
})().catch(error=>{console.error(error);process.exitCode=1});
