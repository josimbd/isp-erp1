const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const ts=require('typescript'),{DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'..'),src=path.join(root,'app/lib');
const sha=async v=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(v))).toString('hex');
const stub={
 [path.join(src,'auth.server.ts')]:{digestHex:sha,isSameOrigin:r=>r.headers.get('Origin')===new URL(r.url).origin,getStaffSession:async e=>e.actor,hasPermission:(a,p)=>a.permissions.includes(p)},
 [path.join(src,'installation-identity.server.ts')]:{installationTenant:async e=>e.tenant},
 [path.join(src,'enterprise-controls.server.ts')]:{centralControls:async e=>e.policy,featureEnabled:async()=>true},
 [path.join(src,'module-access.server.ts')]:{moduleAccess:async e=>({has:k=>e.entitled&&k==='mikrotik'})},
 [path.join(src,'cascade.server.ts')]:{cascade:async e=>({pathLevel:()=>e.level,permission:p=>!e.denied?.includes(p)})},
 [path.join(src,'hardware-permissions.server.ts')]:{hardwareAccess:async()=>({head:true})},
 [path.join(src,'hardware-permissions.ts')]:{hardwareAllowed:()=>true},
 [path.join(src,'device-visibility.server.ts')]:{deviceOverrides:async()=>[]},
 [path.join(src,'master-settings-access.server.ts')]:{tenantSettingsAdmin:async e=>e.admin,platformSettingsOwner:async e=>e.platformOwner},
};
Module._extensions['.ts']=function(m,file){if(stub[file]){m.exports=stub[file];return;}
 const r=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true,fileName:file});assert.equal(r.diagnostics.length,0,file);m._compile(r.outputText,file);
};
const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
const migration=fs.readFileSync(path.join(root,'migrations/add_cache_server_module.sql'),'utf8');db.exec(migration);db.exec(migration);
let observedD1Bytes=500000;const asD1=db=>({prepare(sql){return {async all(){return {success:true,meta:{size_after:observedD1Bytes},results:db.prepare(sql).all()}},bind(...v){return {async run(){return {success:true,meta:{changes:Number(db.prepare(sql).run(...v).changes)}}},async all(){return {results:db.prepare(sql).all(...v)}},async first(){return db.prepare(sql).get(...v)||null}}}}},async batch(statements){db.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());db.exec('COMMIT');return out}catch(e){db.exec('ROLLBACK');throw e;}}});const D1=asD1(db);
const identity=require(path.join(src,'cache-server/identity.server.ts')),backend=require(path.join(src,'cache-server/backend.server.ts'));
const routes=Object.fromEntries(['nodes','rules','stats','sync'].map(n=>[n,require(path.join(root,'app/routes/api.cache.'+n+'.ts'))]));
routes.licenses=require(path.join(root,'app/routes/api.superadmin.cache-licenses.ts'));
const env={DB:D1,tenant:'owner_standalone',policy:{'feature.cache_server_module':'allow'},entitled:true,admin:true,platformOwner:true,level:3,actor:{staffId:7,permissions:['cache.server.view','cache.server.manage','cache.server.license']},PAYMENT_POLICY_MODE:'owner_standalone'};
const args=(r,body,e=env,headers={})=>({context:{cloudflare:{env:e}},request:new Request('https://erp.fixture.net/api/'+r,body===undefined?{headers}:{method:'POST',body:JSON.stringify(body),headers:{Origin:'https://erp.fixture.net','Content-Type':'application/json',...headers}})});
const invoke=(r,body,e=env,headers)=>routes[r][body===undefined?'loader':'action'](args(r,body,e,headers));
const expiry=()=>new Date(Date.now()+3600000).toISOString();
let key,node,license;
const telemetry={request_id:'day1-1',record_date:new Date().toISOString().slice(0,10),total_hit_bytes:1200,total_miss_bytes:500,total_requests:5,peak_speed_mbps:32,total_disk_gb:100,used_disk_gb:20,local_ip:'192.168.6.2',local_dashboard_port:443,os_type:'Windows',storage_path:'D:\\cache',services:[{service:'apt-cache',total_hit_bytes:200,total_miss_bytes:100,total_requests:2}]};
(async()=>{let pass=0;
 const check=async(name,fn)=>{await fn();console.log('PASS '+name);pass++};
 const body=async(r,b,e,h)=>{const v=await invoke(r,b,e,h);return [v.status,await v.json()]};
 await check('migration idempotent; default module off; unauthorized access closed',async()=>{
  let [status,j]=await body('nodes');assert.equal(status,200);assert.equal(j.enabled,false);assert.equal(j.settings.emergency_paused,0);assert.deepEqual(j.nodes,[]);
  assert.equal((await body('nodes',undefined,{...env,actor:null}))[0],401);
  assert.equal((await body('nodes',undefined,{...env,admin:false}))[0],403);
  assert.equal((await body('nodes',undefined,{...env,PAYMENT_POLICY_MODE:'central_managed',policy:{}}))[0],403);
 });
 await check('create node while off; no fabricated telemetry/evidence',async()=>{
  let [status,j]=await body('nodes',{operation:'create',name:'Synthetic cache'});assert.equal(status,200);node=j.nodes[0];assert.equal(node.last_seen_at,null);assert.equal(node.total_disk_gb,null);assert.equal(node.status,'MODULE_OFF');
  assert.equal((await body('nodes',{operation:'update',id:node.id,revision:node.revision,isp_id:'other',name:'X'}))[0],400);
  assert.equal((await body('nodes',{operation:'update',id:node.id,revision:node.revision,name:'X'},env,{Origin:'https://not-same.fixture.net'}))[0],403);
 });
 await check('platform-only issue; return key once, hash at rest; cross-tenant HOLD',async()=>{
  assert.equal((await body('licenses',{operation:'issue',node_id:node.id,expires_at:expiry()},{...env,platformOwner:false}))[0],403);
  assert.equal((await body('licenses',{operation:'issue',node_id:node.id,expires_at:expiry(),tenant_id:'other'}))[0],400);
  let [status,j]=await body('licenses',{operation:'issue',node_id:node.id,expires_at:expiry()});assert.equal(status,200);key=j.stage_key;license=j.key_id;assert.match(key,/^cache_[a-f0-9]{64}$/);
  assert.equal(db.prepare('SELECT key_hash FROM cache_licenses').get().key_hash,await sha(key));
  const read=await body('licenses');assert(!JSON.stringify(read).includes(key));assert(!JSON.stringify(read).includes('key_hash'));assert.equal(read[1].crossTenantSupported,false);
 });
 await check('sync refused while module off, then activation accepts authenticated snapshot',async()=>{
  const auth={Authorization:'Bearer '+key};
  assert.equal((await body('sync',telemetry,env,auth))[0],401);
  let r=await body('nodes',{operation:'module',revision:1,enabled:1});assert.equal(r[0],200);
  assert.equal((await body('sync',telemetry,env,{Authorization:'Bearer cache_'+ 'a'.repeat(64)}))[0],401);
  r=await body('sync',telemetry,env,auth);assert.equal(r[0],200);assert(r[1].license_valid);assert.equal(r[1].settings.prefill_enabled,false);
  const stats=await body('stats');assert.equal(stats[1].stats[0].total_hit_bytes,1200);assert.equal(stats[1].totalNodes,1);
  const rows=(await body('nodes'))[1].nodes;assert.equal(rows[0].storage_path,'D:\\cache');assert.equal(rows[0].local_ip,'192.168.6.2');
 });
 await check('measurement-unavailable heartbeat polls policy and updates LAN without creating false zero daily metrics',async()=>{
  const created=await body('nodes',{operation:'create',name:'Heartbeat-only fixture'});assert.equal(created[0],200);
  const n=created[1].nodes.find(row=>row.name==='Heartbeat-only fixture');
  const issued=await body('licenses',{operation:'issue',node_id:n.id,expires_at:expiry()});assert.equal(issued[0],200);
  const auth={Authorization:'Bearer '+issued[1].stage_key};
  const heartbeat={request_id:'heartbeat-1',record_date:new Date().toISOString().slice(0,10),telemetry_only:true,total_disk_gb:50,used_disk_gb:12,local_ip:'192.168.7.9',local_dashboard_port:8080,os_type:'Ubuntu',storage_path:'/var/cache/fixture',services:[{name:'cache_engine',status:'UNKNOWN'}]};
  const result=await body('sync',heartbeat,env,auth);assert.equal(result[0],200);assert.equal(result[1].telemetry_only,true);assert.equal(result[1].license_valid,true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_daily_metrics WHERE node_id=?').get(n.id).n,0);
  const reported=db.prepare('SELECT local_ip,last_accepted_sync_ms,last_seen_at,total_disk_gb FROM cache_nodes WHERE id=?').get(n.id);
  assert.equal(reported.local_ip,'192.168.7.9');assert.equal(reported.total_disk_gb,50);assert(reported.last_seen_at);
  const again=await body('sync',heartbeat,env,auth);assert.equal(again[0],200);assert(again[1].replayed);
  assert.equal(db.prepare('SELECT last_accepted_sync_ms FROM cache_nodes WHERE id=?').get(n.id).last_accepted_sync_ms,reported.last_accepted_sync_ms);
  assert.equal((await body('sync',{...heartbeat,request_id:'false-metric',total_hit_bytes:0},env,auth))[0],400);
  assert.equal((await body('sync',{...heartbeat,request_id:'false-service',services:[{service:'cache_engine',total_hit_bytes:0,total_miss_bytes:0,total_requests:0}]},env,auth))[0],400);
  assert.equal((await body('sync',{...heartbeat,request_id:'too-soon',local_ip:'192.168.7.10'},env,auth))[0],429);
  db.prepare('UPDATE cache_nodes SET last_accepted_sync_ms=? WHERE id=?').run(Date.now()-61000,n.id);
  const measured={...telemetry,request_id:'measurement-available',local_ip:'192.168.7.9',os_type:'Ubuntu'};
  assert.equal((await body('sync',measured,env,auth))[0],200);
  assert.equal(db.prepare('SELECT total_hit_bytes FROM cache_daily_metrics WHERE node_id=?').get(n.id).total_hit_bytes,telemetry.total_hit_bytes);
  db.prepare('UPDATE cache_nodes SET last_accepted_sync_ms=? WHERE id=?').run(Date.now()-61000,n.id);
  assert.equal((await body('sync',{...heartbeat,request_id:'heartbeat-2',local_ip:'192.168.7.10'},env,auth))[0],200);
  assert.equal(db.prepare('SELECT total_hit_bytes FROM cache_daily_metrics WHERE node_id=?').get(n.id).total_hit_bytes,telemetry.total_hit_bytes);
  // Preserve the fixture-only rows until test completion while isolating all following aggregate checks to the original scenario.
  db.prepare('DELETE FROM cache_system_logs WHERE node_id=?').run(n.id);
  db.prepare('DELETE FROM cache_sync_receipts WHERE node_id=?').run(n.id);
  db.prepare('DELETE FROM cache_daily_metrics WHERE node_id=?').run(n.id);
  db.prepare('DELETE FROM cache_licenses WHERE node_id=?').run(n.id);
  db.prepare('DELETE FROM cache_nodes WHERE id=?').run(n.id);
 });
 await check('identical replay no double counting; changed replay rejected; regression is atomic',async()=>{
  const auth={Authorization:'Bearer '+key};const r=await body('sync',telemetry,env,auth);assert.equal(r[0],200);assert(r[1].replayed);
  assert.equal((await body('sync',{...telemetry,total_requests:6},env,auth))[0],409);
  assert.equal((await body('sync',{...telemetry,request_id:'fast',total_hit_bytes:1300},env,auth))[0],429);
  db.prepare('UPDATE cache_nodes SET last_accepted_sync_ms=? WHERE id=?').run(Date.now()-61000,node.id);
  assert.equal((await body('sync',{...telemetry,request_id:'regress',total_hit_bytes:100},env,auth))[0],409);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM cache_sync_receipts").get().n,1);
  assert.equal(db.prepare("SELECT total_hit_bytes FROM cache_daily_metrics").get().total_hit_bytes,1200);
  const forward=await body('sync',{...telemetry,request_id:'forward',total_hit_bytes:1300,total_requests:6},env,auth);assert.equal(forward[0],200);assert.equal(db.prepare("SELECT total_hit_bytes FROM cache_daily_metrics").get().total_hit_bytes,1300);
 });
 await check('D1 guard fail closed on unknown/near cap; bounded UTC dates, fresh changed IP and no duplicate heartbeat log',async()=>{
  const auth={Authorization:'Bearer '+key};const fresh={...telemetry,request_id:'fixture-next',total_hit_bytes:1400,total_requests:7};
  db.prepare('UPDATE cache_nodes SET last_accepted_sync_ms=? WHERE id=?').run(Date.now()-61000,node.id);
  const before=db.prepare('SELECT COUNT(*) AS n FROM cache_sync_receipts').get().n;
  for(const size of [undefined,399000000,400000000]){
   observedD1Bytes=size;assert.equal((await body('sync',fresh,env,auth))[0],503);
  }
  // Same accepted payload can still retrieve policy without writes near cap.
  assert.equal((await body('sync',telemetry,env,auth))[0],200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_sync_receipts').get().n,before);
  observedD1Bytes=500000;
  const oldDate=new Date(Date.now()-172800000).toISOString().slice(0,10);
  assert.equal((await body('sync',{...fresh,record_date:oldDate},env,auth))[0],400);
  const logsBefore=db.prepare('SELECT COUNT(*) AS n FROM cache_system_logs').get().n;
  assert.equal((await body('sync',fresh,env,auth))[0],200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_system_logs').get().n,logsBefore);
  db.prepare('UPDATE cache_nodes SET last_accepted_sync_ms=? WHERE id=?').run(Date.now()-61000,node.id);
  const changed={...fresh,request_id:'fixture-ip-change',local_ip:'192.168.6.3'};
  assert.equal((await body('sync',changed,env,auth))[0],200);
  assert.equal(db.prepare('SELECT local_ip FROM cache_nodes WHERE id=?').get(node.id).local_ip,'192.168.6.3');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_system_logs').get().n,logsBefore+1);
  const previous=db.prepare('SELECT last_accepted_sync_ms FROM cache_nodes WHERE id=?').get(node.id).last_accepted_sync_ms;
  assert.equal((await body('sync',changed,env,auth))[0],200);
  assert.equal(db.prepare('SELECT last_accepted_sync_ms FROM cache_nodes WHERE id=?').get(node.id).last_accepted_sync_ms,previous);
 });
 await check('scope isolation and input validation, no raw credentials',async()=>{
  const other={...env,tenant:'tenant-b',PAYMENT_POLICY_MODE:'central_managed',platformOwner:false};
  assert.deepEqual((await body('nodes',undefined,other))[1].nodes,[]);
  assert.equal((await body('sync',telemetry,other,{Authorization:'Bearer '+key}))[0],401);
  for(const payload of [{...telemetry,isp_id:'other'},{...telemetry,record_date:'2026-02-30'},{...telemetry,used_disk_gb:200},{...telemetry,local_ip:'https://bad.example.com/'},{...telemetry,storage_path:'../../passwd'},{...telemetry,services:[{service:'cache',password:'raw'}]}])
   assert.equal((await body('sync',payload,env,{Authorization:'Bearer '+key}))[0],400);
  assert(!JSON.stringify(db.prepare('SELECT * FROM cache_system_logs').all()).includes(key));
 });
 await check('rule metadata and prefill settings; emergency pause dominates',async()=>{
  let r=await body('rules',{operation:'create',node_id:node.id,pattern:'*.example.com',action:'CACHE',enabled:1});assert.equal(r[0],200);
  assert.equal((await body('rules',{operation:'create',node_id:node.id,pattern:'; reboot',action:'CACHE',enabled:1}))[0],400);
  const row=(await body('nodes'))[1].nodes[0];
  r=await body('nodes',{operation:'update',id:node.id,revision:row.revision,prefill_enabled:1,prefill_start_time:'02:00',prefill_end_time:'05:00',prefill_speed_limit_mbps:50,auto_cleanup_percent:80});assert.equal(r[0],200);
  r=await body('sync',telemetry,env,{Authorization:'Bearer '+key});assert.equal(r[1].settings.prefill_enabled,true);assert.equal(r[1].settings.service_rules.length,1);
  const current=(await body('nodes'))[1].settings;r=await body('nodes',{operation:'module',revision:current.revision,emergency_paused:1});assert.equal(r[0],200);
  r=await body('sync',telemetry,env,{Authorization:'Bearer '+key});assert(r[1].settings.is_paused);assert.equal(r[1].settings.prefill_enabled,false);assert.equal(r[1].settings.auto_cleanup_percent,null);assert.deepEqual(r[1].settings.service_rules,[]);
 });
 await check('license rotation, revoke, expiry fail closed',async()=>{
  let r=await body('licenses',{operation:'issue',node_id:node.id,expires_at:expiry()});assert.equal(r[0],200);const second=r[1].stage_key;
  assert.equal((await body('sync',telemetry,env,{Authorization:'Bearer '+key}))[0],401);
  assert.equal((await body('sync',telemetry,env,{Authorization:'Bearer '+second}))[0],200);
  db.prepare('UPDATE cache_licenses SET expires_at_ms=? WHERE key_id=?').run(Date.now()-1,r[1].key_id);
  assert.equal((await body('sync',telemetry,env,{Authorization:'Bearer '+second}))[0],401);
  r=await body('licenses',{operation:'issue',node_id:node.id,expires_at:expiry()});assert.equal(r[0],200);
  assert.equal((await body('licenses',{operation:'revoke',key_id:r[1].key_id,revision:1}))[0],200);
  assert.equal((await body('sync',telemetry,env,{Authorization:'Bearer '+r[1].stage_key}))[0],401);
 });
 await check('owner-approved DNS and router association stay distinct from telemetry; service policy persists',async()=>{
  db.exec("CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');INSERT INTO erp_mikrotik_routers VALUES(1,NULL,NULL,1),(2,NULL,NULL,1);INSERT INTO mikrotik_managed_routers VALUES(2,'other');");
  const row=(await body('nodes'))[1].nodes[0];
  assert.equal((await body('nodes',{operation:'update',id:row.id,revision:row.revision,approved_dns_ipv4:'127.0.0.1'}))[0],400);
  assert.equal((await body('nodes',{operation:'update',id:row.id,revision:row.revision,approved_router_id:2}))[0],403);
  const result=await body('nodes',{operation:'update',id:row.id,revision:row.revision,approved_dns_ipv4:'192.168.6.9',approved_router_id:1});assert.equal(result[0],200);
  assert.equal(result[1].nodes[0].approved_dns_ipv4,'192.168.6.9');assert.equal(result[1].nodes[0].local_ip,'192.168.6.3');assert.equal(result[1].nodes[0].approved_router_id,1);
  let rule=await body('rules',{operation:'create',node_id:node.id,pattern:'*.updates.example.com',action:'CACHE',enabled:1,service_name:'Updates',service_category:'Software',speed_limit_mbps:30,is_blocked:1});assert.equal(rule[0],200);const saved=rule[1].rules.find(x=>x.service_name==='Updates');assert.equal(saved.speed_limit_mbps,30);assert.equal(saved.is_blocked,1);
 });
 await check('licensed modes and revision-fenced suspension/reactivation/expiry extension',async()=>{
  let r=await body('licenses',{operation:'issue',node_id:node.id,expires_at:expiry(),license_mode:'erp_addon'});assert.equal(r[0],200);
  const token=r[1].stage_key,id=r[1].key_id;
  r=await body('licenses',{operation:'suspend',key_id:id,revision:1});assert.equal(r[0],200);
  assert.equal((await body('sync',telemetry,env,{Authorization:'Bearer '+token}))[0],401);
  r=await body('licenses',{operation:'reactivate',key_id:id,revision:2});assert.equal(r[0],200);
  assert.equal((await body('sync',telemetry,env,{Authorization:'Bearer '+token}))[0],200);
  r=await body('licenses',{operation:'extend',key_id:id,revision:3,expires_at:new Date(Date.now()+7200000).toISOString()});assert.equal(r[0],200);
  assert.equal((await body('licenses',{operation:'suspend',key_id:id,revision:2}))[0],409);
  r=await body('licenses',{operation:'issue',node_id:node.id,expires_at:expiry(),license_mode:'standalone'});assert.equal(r[0],200);assert.equal((await body('sync',telemetry,env,{Authorization:'Bearer '+r[1].stage_key}))[0],200);
 });
 await check('managed central stage-key validation uses trusted central scope only and never mirrors key hash',async()=>{
  const central=new DatabaseSync(':memory:');central.exec('PRAGMA foreign_keys=ON');central.exec(fs.readFileSync(path.join(root,'apps/control-plane/schema.sql'),'utf8'));central.exec(fs.readFileSync(path.join(root,'apps/control-plane/migrations/2026-12-27-cache-licenses.sql'),'utf8'));
  const tenant='managed-a',centralEnv={...env,tenant,PAYMENT_POLICY_MODE:'central_managed',PAYMENT_POLICY_DB:asD1(central),platformOwner:false};
  const now=Date.now();
  central.prepare("INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES(?,?,'active')").run(tenant,'Synthetic managed');
  central.prepare("INSERT INTO saas_licenses(tenant_id,term,starts_at_ms,expires_at_ms) VALUES(?,'monthly',?,?)").run(tenant,now-1000,now+7200000);
  central.prepare("INSERT INTO saas_module_grants(tenant_id,module_key,enabled) VALUES(?,'mikrotik',1)").run(tenant);
  central.prepare("INSERT INTO saas_enterprise_controls(tenant_id,control_key,policy,updated_by) VALUES(?,'feature.cache_server_module','allow','fixture-owner')").run(tenant);
  let r=await body('nodes',{operation:'create',name:'Managed fixture'},centralEnv);assert.equal(r[0],200);const n=r[1].nodes[0];
  assert.equal((await body('nodes',{operation:'module',revision:1,enabled:1},centralEnv))[0],200);
  const token='cache_'+ 'bc'.repeat(32),hash=await sha(token),id=crypto.randomUUID();
  central.prepare("INSERT INTO saas_resource_assignments(kind,resource_id,tenant_id) VALUES('credential_scope',?,?)").run('cache-node.'+n.id,tenant);
  central.prepare("INSERT INTO saas_cache_licenses(tenant_id,node_id,key_id,stage_key_hash,license_mode,state,issued_at_ms,expires_at_ms,revision,updated_at_ms,updated_by,change_id) VALUES(?,?,?,?,'erp_addon','active',?,?,1,?,?,?)").run(tenant,n.id,id,hash,now-1000,now+3600000,now,'fixture-owner',crypto.randomUUID());
  const auth={Authorization:'Bearer '+token},payload={...telemetry,request_id:'central-fixture-1'};
  r=await body('sync',payload,centralEnv,auth);assert.equal(r[0],200,r[1].error);assert(r[1].license_valid);
  assert.equal(db.prepare('SELECT license_authority,local_license_key_id FROM cache_sync_receipts WHERE isp_id=?').get(tenant).license_authority,'CENTRAL');assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_licenses WHERE isp_id=?').get(tenant).n,0);
  assert.equal((await body('sync',payload,{...centralEnv,tenant:'managed-b'},auth))[0],401);
  assert.equal((await body('sync',payload,{...centralEnv,PAYMENT_POLICY_DB:undefined},auth))[0],401);
  central.prepare("UPDATE saas_cache_licenses SET state='suspended',revision=2,updated_at_ms=?,change_id=? WHERE tenant_id=? AND node_id=?").run(now+1,crypto.randomUUID(),tenant,n.id);
  assert.equal((await body('sync',payload,centralEnv,auth))[0],401);
  central.prepare("UPDATE saas_cache_licenses SET state='active',revision=3,updated_at_ms=?,change_id=? WHERE tenant_id=? AND node_id=?").run(now+2,crypto.randomUUID(),tenant,n.id);
  assert.equal((await body('sync',payload,centralEnv,auth))[0],200);
  const realNow=Date.now;Date.now=()=>now+3600001;try{assert.equal((await body('sync',payload,centralEnv,auth))[0],401);}finally{Date.now=realNow;}
  const missing=crypto.randomUUID(),missingToken='cache_'+ 'de'.repeat(32);
  central.prepare("INSERT INTO saas_resource_assignments(kind,resource_id,tenant_id) VALUES('credential_scope',?,?)").run('cache-node.'+missing,tenant);
  central.prepare("INSERT INTO saas_cache_licenses(tenant_id,node_id,key_id,stage_key_hash,license_mode,state,issued_at_ms,expires_at_ms,revision,updated_at_ms,updated_by,change_id) VALUES(?,?,?,?,'erp_addon','active',?,?,1,?,?,?)").run(tenant,missing,crypto.randomUUID(),await sha(missingToken),now-1000,now+3600000,now,'fixture-owner',crypto.randomUUID());
  assert.equal((await body('sync',payload,centralEnv,{Authorization:'Bearer '+missingToken}))[0],401);
 });
 await check('30-day exact daily aggregation includes all nodes and excludes unobserved/out-of-window days',async()=>{
  const date=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10),today=date(0),first=date(-29),old=date(-30);
  const current=db.prepare('SELECT total_hit_bytes,total_miss_bytes,total_requests,peak_speed_mbps FROM cache_daily_metrics WHERE isp_id=? AND node_id=? AND record_date=?').get(env.tenant,node.id,today);
  const created=await body('nodes',{operation:'create',name:'Second aggregation fixture'});assert.equal(created[0],200);const n=created[1].nodes.find(row=>row.name==='Second aggregation fixture');
  const insert=db.prepare('INSERT INTO cache_daily_metrics(isp_id,node_id,record_date,total_hit_bytes,total_miss_bytes,total_requests,peak_speed_mbps,total_disk_gb,used_disk_gb) VALUES(?,?,?,?,?,?,?,?,?)');
  insert.run(env.tenant,n.id,today,25,10,4,99,100,25);
  insert.run(env.tenant,n.id,first,123,50,8,40,100,25);
  insert.run(env.tenant,n.id,old,777,10,5,90,100,25);
  const statsUrl=async query=>{const r=await routes.stats.loader({request:new Request('https://erp.fixture.net/api/cache/stats'+query),context:{cloudflare:{env}}});return [r.status,await r.json()]};
  const result=await statsUrl('?limit=1');assert.equal(result[0],200);assert.deepEqual(result[1].window,{from:first,to:today});assert.equal(result[1].daily.length,2);assert.deepEqual(result[1].stats,result[1].daily);
  const t=result[1].daily.find(row=>row.record_date===today);assert.equal(t.total_hit_bytes,current.total_hit_bytes+25);assert.equal(t.total_miss_bytes,current.total_miss_bytes+10);assert.equal(t.total_requests,current.total_requests+4);assert.equal(t.peak_speed_mbps,Math.max(current.peak_speed_mbps,99));assert.equal(t.nodes_reported,2);
  assert.equal(result[1].daily.find(row=>row.record_date===first).total_hit_bytes,123);assert(!result[1].daily.some(row=>row.record_date===old||row.record_date===date(-1)));
  const selected=await statsUrl('?node_id='+n.id);assert.equal(selected[1].daily.find(row=>row.record_date===today).total_hit_bytes,25);assert.equal(selected[1].totalNodes,1);
  assert.equal((await statsUrl('?from='+old+'&to='+today))[0],400);
  assert.equal((await statsUrl('?to='+date(1)))[0],400);
  assert.equal((await statsUrl('?from=2026-02-30'))[0],400);
 });
 console.log(pass+' cache backend synthetic cases PASS; SQLite and fixture credentials only.');
})().catch(e=>{console.error(e);process.exitCode=1});
