// Real API handlers and SQL, isolated SQLite D1 adapter, synthetic sessions only.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {DatabaseSync}=require('node:sqlite'),esbuild=require('esbuild');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cache-bypass-fixture-'));
const sqlite=new DatabaseSync(':memory:');sqlite.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE customers(id INTEGER PRIMARY KEY,status TEXT,archived_at TEXT,package_id INTEGER,mikrotik_router_id INTEGER);
CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER);
CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER,access_level TEXT);
CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER,pop_id INTEGER);
CREATE VIEW enterprise_staff_scopes AS SELECT staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT staff_id,NULL,pop_id FROM staff_direct_pop_scopes;
CREATE TABLE customer_portal_auth(customer_id INTEGER,is_enabled INTEGER);
INSERT INTO customers VALUES(1,'active',NULL,NULL,11),(2,'active',NULL,NULL,12),(3,'active',NULL,NULL,13),(4,'active','2026-01-01',NULL,11),(5,'left',NULL,NULL,11);
INSERT INTO erp_mikrotik_routers VALUES(11,1,10,101),(12,1,20,201),(13,1,NULL,301);
INSERT INTO staff VALUES(7,'staff',1),(8,'staff',1),(9,'admin',1),(10,'staff',1),(11,'admin',1);
INSERT INTO staff_branch_scopes VALUES(7,10,101,'write'),(8,10,101,'read'),(11,10,101,'write');
INSERT INTO staff_direct_pop_scopes VALUES(10,301);
INSERT INTO customer_portal_auth VALUES(1,1),(2,1),(3,1),(4,1),(5,1);`);
sqlite.exec(fs.readFileSync(path.join(root,'migrations/add_cache_server_module.sql'),'utf8'));
let changes=0;
const DB={prepare(sql){return {bind(...args){return {first:async()=>sqlite.prepare(sql).get(...args)??null,all:async()=>({success:true,results:sqlite.prepare(sql).all(...args)}),run:async()=>{let r=sqlite.prepare(sql).run(...args);changes+=Number(r.changes);return {success:true,meta:{changes:Number(r.changes)}};}}}}}};
const env={DB,isp:'a',grants:['mikrotik','customer_portal'],PAYMENT_POLICY_MODE:'central_managed',feature:'allow',permissions:['customers.view','customers.update','cache.server.bypass'],level:3};
const stubs={
 'auth.server':`export const getStaffSession=async(env,req)=>{const id=Number(req.headers.get('x-staff'));return id?{staffId:id,role:[9,11].includes(id)?'admin':'staff',permissions:env.permissions}:null};export const hasPermission=(s,p)=>s.permissions.includes(p);export const isSameOrigin=r=>r.headers.get('Origin')===new URL(r.url).origin;`,
 'client-auth.server':`export const getClientSession=async(env,req)=>{const id=Number(req.headers.get('x-client'));return id?{customerId:id}:null};`,
 'installation-identity.server':`export const installationTenant=async env=>env.isp;`,
 'module-access.server':`export const moduleAccess=async env=>({has:k=>env.grants.includes(k)});`,
 'enterprise-controls.server':`export const centralControls=async env=>({'feature.cache_server_module':env.feature});`,
 'cascade.server':`export const cascade=async(env)=>({permission:k=>!env.denied?.includes(k),pathLevel:()=>env.level});`,
 'master-settings-access.server':`export const platformSettingsOwner=async()=>false;export const tenantSettingsAdmin=async()=>false;`
};
(async()=>{
 try{
  const outfile=path.join(tmp,'api.cjs');
  await esbuild.build({stdin:{contents:`export * as staff from './app/routes/api.cache.client-bypass'; export * as client from './app/routes/api.client.cache-bypass'; export * as core from './app/lib/cache-server/client-bypass.server';`,loader:'ts',resolveDir:root},outfile,bundle:true,platform:'node',format:'cjs',plugins:[{name:'synthetic-auth-only',setup(b){b.onResolve({filter:/\.server$/},args=>{const name=path.basename(args.path);return Object.hasOwn(stubs,name)?{path:name,namespace:'fixture'}:undefined;});b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:stubs[a.path],loader:'ts'}));}}]});
  const {staff,client,core}=require(outfile);
  const call=async(kind,{id,actor=7,method='GET',origin='https://erp.invalid',body,query,override={}}={})=>{
   const api=kind==='staff'?staff:client, route=kind==='staff'?'/api/cache/client-bypass':'/api/client/cache-bypass';
   const search=query??(kind==='staff'&&id!=null?'?customerId='+id:'');
   const req=new Request('https://erp.invalid'+route+search,{method,headers:{[kind==='staff'?'x-staff':'x-client']:String(actor),'Content-Type':'application/json',...(origin?{Origin:origin}:{})},body:method==='GET'?undefined:JSON.stringify(body)});
   const res=await api[method==='GET'?'loader':'action']({request:req,context:{cloudflare:{env:{...env,...override}}}});
   assert.equal(res.headers.get('Cache-Control')?.includes('no-store'),true);return [res.status,await res.json()];
  };
  const post=(kind,id,actor,enabled,revision,more={})=>call(kind,{id,actor,method:'POST',body:{enabled,revision},...more});
  const status=async(p,n)=>{const v=await p;assert.equal(v[0],n,JSON.stringify(v));return v[1];};
  assert.equal(sqlite.prepare('SELECT count(*) n FROM cache_bypass_clients').get().n,0);
  await status(call('staff',{id:1}),404);await status(post('client',null,1,true,0),404);
  sqlite.exec(`INSERT INTO cache_module_settings(isp_id,enabled) VALUES('a',1),('b',1)`);
  await status(call('staff',{id:1,actor:0}),401);await status(call('client',{actor:0}),401);
  await status(call('staff',{id:1,override:{permissions:['customers.view','customers.update']}}),403);
  await status(call('staff',{id:1,override:{denied:['cache.server.bypass']}}),403);
  await status(call('staff',{id:1,override:{feature:'locked'}}),403);
  await status(call('client',{actor:1,override:{grants:['mikrotik']}}),403);
  await status(call('staff',{id:2}),404);await status(call('staff',{id:2,actor:11}),404);
  await status(call('staff',{id:4,actor:9}),404);await status(call('client',{actor:5}),404);
  await status(call('staff',{id:1,query:'?customerId=1&customerId=2'}),400);
  await status(call('client',{actor:1,query:'?customerId=2'}),400);
  await status(post('client',null,1,true,0,{body:{enabled:true,revision:0,isp_id:'b'}}),400);
  await status(post('client',null,1,true,0,{origin:null}),403);
  await status(post('staff',1,7,true,0,{origin:'https://other.invalid'}),403);
  await status(post('staff',1,8,true,0),404);
  assert.equal((await status(call('staff',{id:1,actor:8}),200)).bypass.can_request,false);
  const a=(await status(post('staff',1,7,true,0),200)).bypass;
  assert.deepEqual([a.desired_enabled,a.applied_enabled,a.verified,a.state,a.revision],[true,null,false,'PENDING',1]);
  assert.equal(sqlite.prepare("SELECT actor_staff_id FROM cache_bypass_clients WHERE isp_id='a' AND client_id='1'").get().actor_staff_id,7);
  const count=changes;assert.equal((await status(post('staff',1,7,true,0),200)).bypass.revision,1);assert.equal(changes,count);
  await status(post('staff',1,7,false,0),409);
  assert.equal((await status(post('client',null,1,false,1),200)).bypass.revision,2);
  assert.deepEqual(Object.values(sqlite.prepare("SELECT actor_kind,actor_staff_id,desired_enabled,state FROM cache_bypass_clients WHERE isp_id='a' AND client_id='1'").get()),['CUSTOMER',null,0,'PENDING']);
  assert.equal((await status(call('client',{actor:2}),200)).bypass.revision,0);
  assert.equal((await status(call('client',{actor:1,override:{isp:'b'}}),200)).bypass.revision,0);
  assert.equal((await status(post('staff',3,10,true,0),200)).bypass.state,'PENDING');
  await status(post('staff',3,7,true,0),404);
  sqlite.exec(`UPDATE cache_bypass_clients SET state='APPLIED',applied_enabled=1 WHERE isp_id='a' AND client_id='1'`);
  const unver=(await status(call('client',{actor:1}),200)).bypass;assert.deepEqual([unver.verified,unver.applied_enabled,unver.state],[false,null,'UNKNOWN']);
  sqlite.exec(`UPDATE cache_module_settings SET emergency_paused=1 WHERE isp_id='a'`);
  await status(post('client',null,1,true,2),403);assert.equal((await status(call('client',{actor:1}),200)).bypass.can_request,false);
  sqlite.exec(`UPDATE cache_module_settings SET enabled=0 WHERE isp_id='a'`);
  await status(call('client',{actor:1}),404);
  assert.equal(sqlite.prepare("SELECT desired_enabled FROM cache_bypass_clients WHERE isp_id='a' AND client_id='1'").get().desired_enabled,0);
  console.log('PASS actual client bypass API: tenant and customer isolation, strict CSRF and request fields, staff RBAC/cascade/read-only Branch & direct POP, owner scope, module OFF/pause, CAS/idempotent requests, actor separation and verified ACK fail-closed. No RouterOS actions.');
 } finally{sqlite.close();fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
