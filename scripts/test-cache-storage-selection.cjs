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
routes.storage=require(path.join(root,'app/routes/api.cache.storage.ts'));
routes.licenses=require(path.join(root,'app/routes/api.superadmin.cache-licenses.ts'));
const env={DB:D1,tenant:'owner_standalone',policy:{'feature.cache_server_module':'allow'},entitled:true,admin:true,platformOwner:true,level:3,actor:{staffId:7,permissions:['cache.server.view','cache.server.manage','cache.server.license']},PAYMENT_POLICY_MODE:'owner_standalone'};
const call=async(route,body,e=env,headers={},query='')=>{
 const response=await routes[route][body===undefined?'loader':'action']({request:new Request('https://erp.fixture.net/api/'+route+query,body===undefined?{headers}:{method:'POST',body:JSON.stringify(body),headers:{Origin:'https://erp.fixture.net','Content-Type':'application/json',...headers}}),context:{cloudflare:{env:e}}});
 return {status:response.status,data:await response.json()};
};
const ids={system:'1'.repeat(64),ssd:'2'.repeat(64),hdd:'3'.repeat(64),unmounted:'4'.repeat(64)};
const disks=[
 {disk_id:ids.system,label:'System drive',mount_path:'C:\\',total_bytes:100,free_bytes:25,disk_type:'SSD',is_system:true,selectable:false},
 {disk_id:ids.ssd,label:'Data SSD',mount_path:'D:\\',total_bytes:300,free_bytes:200,disk_type:'SSD',is_system:false,selectable:true},
 {disk_id:ids.hdd,label:'Data HDD',mount_path:'E:\\',total_bytes:1000,free_bytes:800,disk_type:'HDD',is_system:false,selectable:true},
 {disk_id:ids.unmounted,label:'Unmounted volume',mount_path:null,total_bytes:200,free_bytes:100,disk_type:'UNKNOWN',is_system:false,selectable:false},
];
const telemetry={request_id:'base-heartbeat',record_date:new Date().toISOString().slice(0,10),telemetry_only:true,total_disk_gb:100,used_disk_gb:20,local_ip:'192.168.6.2',local_dashboard_port:443,os_type:'Windows',storage_path:'D:\\cache'};
(async()=>{let pass=0,node,key;
 const check=async(name,fn)=>{await fn();console.log('PASS '+name);pass++};
 const storage=()=>call('storage',undefined,env,{},'?node_id='+node.id);
 const sync=(payload,e=env,token=key)=>call('sync',payload,e,{Authorization:'Bearer '+token});
 const fresh=()=>db.prepare('UPDATE cache_nodes SET last_accepted_sync_ms=? WHERE id=?').run(Date.now()-61000,node.id);
 await check('optional absent migration preserves old sync; new field fails closed before writes',async()=>{
  let r=await call('nodes',{operation:'create',name:'Disk fixture'});assert.equal(r.status,200);node=r.data.nodes[0];
  r=await call('licenses',{operation:'issue',node_id:node.id,expires_at:new Date(Date.now()+3600000).toISOString()});assert.equal(r.status,200);key=r.data.stage_key;
  assert.equal((await call('nodes',{operation:'module',revision:1,enabled:1})).status,200);
  r=await storage();assert.equal(r.status,200);assert.equal(r.data.installed,false);
  r=await sync({...telemetry,available_disks:disks});assert.equal(r.status,503);assert.match(r.data.error,/Storage inventory schema/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_sync_receipts').get().n,0);
  r=await sync(telemetry);assert.equal(r.status,200);assert(!Object.hasOwn(r.data,'storage_selection'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_sync_receipts').get().n,1);
 });
 await check('fresh licensed inventory only; additive migration idempotent; stale/system/unverified nonselectable',async()=>{
  const sql=fs.readFileSync(path.join(root,'migrations/add_cache_storage_selection.sql'),'utf8');db.exec(sql);db.exec(sql);
  fresh();let r=await sync({...telemetry,request_id:'disks-1',available_disks:disks});assert.equal(r.status,200,r.data.error);assert.equal(r.data.storage_selection.managed,false);assert.deepEqual(r.data.storage_selection.desired_disk_ids,[]);
  assert(!JSON.stringify(r.data.storage_selection).includes('mount_path'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_storage_inventory').get().n,1);
  r=await storage();assert.equal(r.status,200);assert.equal(r.data.inventory_revision,1);assert(r.data.inventory_valid_until);
  assert.equal(r.data.inventory.filter(d=>d.eligible).length,2);assert.equal(r.data.inventory.find(d=>d.disk_id===ids.system).reason_code,'SYSTEM');
  assert.equal(r.data.inventory.find(d=>d.disk_id===ids.unmounted).eligible,false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_daily_metrics').get().n,0);
 });
 await check('exact replay leaves timestamp and revision, changed replay denied, schema remains latest-only',async()=>{
  const before=db.prepare('SELECT observed_at_ms,revision FROM cache_storage_inventory').get();
  let r=await sync({...telemetry,request_id:'disks-1',available_disks:disks});assert.equal(r.status,200);assert(r.data.replayed);
  assert.deepEqual(db.prepare('SELECT observed_at_ms,revision FROM cache_storage_inventory').get(),before);
  r=await sync({...telemetry,request_id:'disks-1',available_disks:[]});assert.equal(r.status,409);
  r=await sync({...telemetry,request_id:'disks-fast',available_disks:[]});assert.equal(r.status,429);
  assert.deepEqual(db.prepare('SELECT observed_at_ms,revision FROM cache_storage_inventory').get(),before);
 });
 await check('owner-only read and multi-disk metadata CAS; no actual path change or applied claim',async()=>{
  assert.equal((await call('storage',undefined,{...env,actor:null},{},'?node_id='+node.id)).status,401);
  assert.equal((await call('storage',undefined,{...env,admin:false},{},'?node_id='+node.id)).status,403);
  assert.equal((await call('storage',undefined,{...env,tenant:'other'},{},'?node_id='+node.id)).status,403);
  db.prepare("INSERT INTO cache_module_settings(isp_id,enabled) VALUES('other',1)").run();
  assert.equal((await call('storage',undefined,{...env,tenant:'other'},{},'?node_id='+node.id)).status,404);
  const post={node_id:node.id,revision:0,inventory_revision:1,desired_disk_ids:[ids.ssd,ids.hdd]};
  assert.equal((await call('storage',{...post,mount_path:'D:\\'})).status,400);
  assert.equal((await call('storage',{...post,desired_disk_ids:[ids.ssd,ids.ssd]})).status,400);
  for(const invalid of [ids.system,ids.unmounted,'f'.repeat(64)])assert.equal((await call('storage',{...post,desired_disk_ids:[invalid]})).status,409);
  assert.equal((await call('storage',post,{...env,tenant:'other'})).status,404);
  const r=await call('storage',post);assert.equal(r.status,200,r.data.error);assert.deepEqual(r.data.selection.desired_disk_ids,[ids.ssd,ids.hdd]);assert.equal(r.data.selection.revision,1);assert.equal(r.data.selection.status,'HOLD');assert.equal(r.data.selection.applied_state,'UNVERIFIED');
  assert.equal((await call('storage',post)).status,409);
  assert.equal(db.prepare('SELECT storage_path FROM cache_nodes WHERE id=?').get(node.id).storage_path,'D:\\cache');
  let response=await sync({...telemetry,request_id:'disks-1',available_disks:disks});assert.deepEqual(response.data.storage_selection.desired_disk_ids,[ids.ssd,ids.hdd]);assert(!JSON.stringify(response.data.storage_selection).includes('mount_path'));
 });
 await check('disabled cache module denies owner disk inventory and desired selection; no leakage or mutation',async()=>{
  let current=(await call('nodes')).data.settings;
  assert.equal((await call('nodes',{operation:'module',revision:current.revision,enabled:0})).status,200);
  let denied=await storage();assert.equal(denied.status,403);assert(!Object.hasOwn(denied.data,'inventory'));
  assert.equal((await call('storage',{node_id:node.id,revision:1,inventory_revision:1,desired_disk_ids:[]})).status,403);
  assert.equal(db.prepare('SELECT revision FROM cache_storage_selection WHERE node_id=?').get(node.id).revision,1);
  current=(await call('nodes')).data.settings;
  assert.equal((await call('nodes',{operation:'module',revision:current.revision,enabled:1})).status,200);
  assert.equal((await storage()).status,200);
 });
 await check('unsafe, duplicate, system-claimed selectable and credential-shaped inventory rejected',async()=>{
  const broken=[
   [disks[1],disks[1]],
   [disks[1],{...disks[2],mount_path:'d:/'}],
   [{...disks[0],selectable:true}],
   [{...disks[3],selectable:true}],
   [{...disks[1],disk_type:'UNKNOWN'}],
   [{...disks[1],mount_path:'\\\\remote\\share'}],
   [{...disks[1],label:'cache_'+ 'a'.repeat(64)}],
   [{...disks[1],label:crypto.randomUUID()}],
   [{...disks[1],free_bytes:5000}],
  ];
  for(const available_disks of broken){const r=await sync({...telemetry,request_id:'invalid-'+crypto.randomUUID(),available_disks});assert.equal(r.status,400,r.data.error);}
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_storage_inventory').get().n,1);
 });
 await check('new inventory revision invalidates stale owner form; unavailable desired IDs remain unverified',async()=>{
  fresh();let r=await sync({...telemetry,request_id:'disks-2',available_disks:[disks[0],disks[1],disks[3]]});assert.equal(r.status,200,r.data.error);
  assert.deepEqual(r.data.storage_selection.unavailable_desired_ids,[ids.hdd]);
  r=await storage();assert.equal(r.data.inventory_revision,2);assert.equal(r.data.inventory.length,3);
  assert.equal((await call('storage',{node_id:node.id,revision:1,inventory_revision:1,desired_disk_ids:[ids.ssd]})).status,409);
  r=await call('storage',{node_id:node.id,revision:1,inventory_revision:2,desired_disk_ids:[ids.ssd]});assert.equal(r.status,200);assert.equal(r.data.selection.revision,2);
  db.prepare('UPDATE cache_storage_inventory SET observed_at_ms=? WHERE node_id=?').run(Date.now()-300001,node.id);
  r=await storage();assert.equal(r.data.inventory.find(d=>d.disk_id===ids.ssd).reason_code,'STALE');
  assert.equal((await call('storage',{node_id:node.id,revision:2,inventory_revision:2,desired_disk_ids:[ids.ssd]})).status,409);
  assert.equal((await call('storage',{node_id:node.id,revision:2,inventory_revision:2,desired_disk_ids:[]})).status,200);
 });
 await check('D1 guard and cadence apply to inventory; explicit empty snapshot and omitted field differ',async()=>{
  fresh();observedD1Bytes=399000000;const before=db.prepare('SELECT revision,observed_at_ms FROM cache_storage_inventory').get();
  assert.equal((await sync({...telemetry,request_id:'disks-nearcap',available_disks:[]})).status,503);
  assert.deepEqual(db.prepare('SELECT revision,observed_at_ms FROM cache_storage_inventory').get(),before);
  observedD1Bytes=500000;let r=await sync({...telemetry,request_id:'disks-omitted'});assert.equal(r.status,200);
  assert.deepEqual(db.prepare('SELECT revision,observed_at_ms FROM cache_storage_inventory').get(),before);
  fresh();r=await sync({...telemetry,request_id:'disks-empty',available_disks:[]});assert.equal(r.status,200);
  r=await storage();assert.equal(r.data.inventory_revision,3);assert.deepEqual(r.data.inventory,[]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cache_storage_inventory').get().n,1);
 });
 await check('Ubuntu mount safety; separate node receives only own pending selection',async()=>{
  const created=await call('nodes',{operation:'create',name:'Ubuntu storage fixture'});assert.equal(created.status,200);
  const other=created.data.nodes.find(d=>d.name==='Ubuntu storage fixture');
  const lic=await call('licenses',{operation:'issue',node_id:other.id,expires_at:new Date(Date.now()+3600000).toISOString()});assert.equal(lic.status,200);
  const data={...telemetry,request_id:'linux-disks',os_type:'Ubuntu',storage_path:'/mnt/cache',available_disks:[
   {...disks[0],mount_path:'/',is_system:true,selectable:false},{...disks[1],mount_path:'/mnt/data',selectable:true}]};
  const r=await sync(data,env,lic.data.stage_key);assert.equal(r.status,200,r.data.error);assert.deepEqual(r.data.storage_selection.desired_disk_ids,[]);
  assert.equal((await sync({...data,request_id:'linux-unsafe',available_disks:[{...disks[1],mount_path:'/boot',selectable:true}]},env,lic.data.stage_key)).status,400);
  assert.equal((await sync({...data,request_id:'linux-unsafe2',available_disks:[{...disks[1],mount_path:'/mnt/../etc'}]},env,lic.data.stage_key)).status,400);
  assert.equal((await call('storage',undefined,env,{},'?node_id='+other.id)).data.inventory.filter(d=>d.eligible).length,1);
 });
 console.log(pass+' isolated storage selection cases PASS; no actual disk, mount, network or production operations.');
})().catch(error=>{console.error(error);process.exitCode=1});
