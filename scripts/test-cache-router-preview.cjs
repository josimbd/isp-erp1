// Actual preview route on isolated SQLite; auth and deployment entitlement edges
// are synthetic, no router or provider accessed. D1 writes deliberately forbidden.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const ts=require('typescript'),{DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'..'),src=path.join(root,'app/lib');
const stub={
 [path.join(src,'auth.server.ts')]:{isSameOrigin:r=>r.headers.get('Origin')===new URL(r.url).origin,getStaffSession:async e=>e.actor,hasPermission:(a,p)=>a.permissions.includes(p)},
 [path.join(src,'installation-identity.server.ts')]:{installationTenant:async e=>e.tenant},
 [path.join(src,'enterprise-controls.server.ts')]:{centralControls:async e=>e.policy,featureEnabled:async e=>e.mikrotikFeature},
 [path.join(src,'module-access.server.ts')]:{moduleAccess:async e=>({has:k=>e.entitled&&k==='mikrotik'})},
 [path.join(src,'cascade.server.ts')]:{cascade:async e=>({pathLevel:()=>e.level,permission:p=>!e.denied?.includes(p)})},
 [path.join(src,'master-settings-access.server.ts')]:{tenantSettingsAdmin:async e=>e.admin,platformSettingsOwner:async e=>e.admin},
 [path.join(src,'hardware-permissions.server.ts')]:{hardwareAccess:async(db,actor)=>({head:actor.head,grants:actor.grants??[]})},
 [path.join(src,'device-visibility.server.ts')]:{deviceOverrides:async(db,tenant)=>db.overrides??[]},
};
Module._extensions['.ts']=function(m,file){
 if(stub[file]){m.exports=stub[file];return;}
 const r=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true,fileName:file});assert.equal(r.diagnostics.length,0,file);m._compile(r.outputText,file);
};
const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
db.exec(fs.readFileSync(path.join(root,'migrations/add_cache_server_module.sql'),'utf8'));
db.exec(`
 INSERT INTO cache_module_settings(isp_id) VALUES('tenant-a'),('tenant-b');
 INSERT INTO cache_nodes(isp_id,id,name,approved_router_id,approved_dns_ipv4,local_ip) VALUES('tenant-a','a','Synthetic A',1,'192.168.22.1','192.168.99.1'),('tenant-a','unapproved','Synthetic U',1,NULL,'192.168.99.2'),('tenant-b','b','Synthetic B',1,'192.168.33.1','192.168.99.3'),('tenant-a','router-mismatch','Mismatch',2,'192.168.22.1',NULL),('tenant-a','self','Self',4,'192.168.22.1',NULL);
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
 INSERT INTO reseller_wallet_installation VALUES(1,'tenant-a');
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,host TEXT,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
 INSERT INTO erp_mikrotik_routers VALUES(1,'192.168.10.1',1,1,1),(2,'192.168.10.2',1,1,1),(3,'192.168.10.3',1,1,0),(4,'192.168.22.1',1,1,1);
 CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
 INSERT INTO mikrotik_managed_routers VALUES(1,'tenant-a'),(2,'tenant-b'),(3,'tenant-a'),(4,'tenant-a');
`);
let readCount=0;
const D1={prepare(sql){
 assert.match(sql,/^\s*SELECT/i);readCount++;
 return {bind(...v){return {async run(){throw Error('Writes forbidden')},async all(){return {results:db.prepare(sql).all(...v)}},async first(){return db.prepare(sql).get(...v)||null}}}}
},async batch(){throw Error('Batch writes forbidden')}};
const route=require(path.join(root,'app/routes/api.cache.router-script.ts'));
const env={DB:D1,tenant:'tenant-a',policy:{'feature.cache_server_module':'allow'},entitled:true,admin:true,level:3,mikrotikFeature:true,
 actor:{staffId:7,role:'admin',head:true,permissions:['cache.server.view','cache.server.manage']},PAYMENT_POLICY_MODE:'central_managed'};
const sample={node_id:'a',router_id:1,version:'v7',ingress_interface_list:'SUBSCRIBERS',client_cidrs:['100.64.0.0/16'],bypass_addresses:[],dns_port:5353};
function args(input,environment=env,headers={}){return {context:{cloudflare:{env:environment}},request:new Request('https://synthetic.example/api/cache/router-script',{method:'POST',body:JSON.stringify(input),headers:{Origin:'https://synthetic.example','Content-Type':'application/json',...headers}})}}
async function invoke(input,e=env,h){const res=await route.action(args(input,e,h));return [res.status,await res.json()]}
(async()=>{
 let ok=await invoke(sample);assert.equal(ok[0],200);assert.ok(ok[1].success);
 assert.ok(ok[1].preview.setup.includes("to-addresses=192.168.22.1 to-ports=5353"));
 assert.ok(!JSON.stringify(ok).includes('192.168.99.1'));
 assert.ok(ok[1].preview.warnings[0].includes('agent-reported IPv4 differs'));
 assert.equal(ok[1].preview.boostPlan.status,'HOLD'); // agent telemetry is never a trusted target
 assert.equal((await invoke({...sample,node_id:'unapproved'}))[0],409);
 assert.equal((await invoke({...sample,node_id:'b'}))[0],403);
 assert.equal((await invoke({...sample,router_id:2}))[0],403); // foreign owner
 assert.equal((await invoke({...sample,router_id:3}))[0],403); // inactive
 assert.equal((await invoke({...sample,node_id:'self',router_id:4}))[0],409); // router's own address
 assert.equal((await invoke({...sample,node_id:'router-mismatch'}))[0],409); // not owner-associated
 assert.equal((await invoke({...sample,approved_dns_ipv4:'192.168.99.1'}))[0],400);
 assert.equal((await invoke({...sample,isp_id:'tenant-b'}))[0],400);
 assert.equal((await invoke(sample,{...env,actor:null}))[0],401);
 assert.equal((await invoke(sample,{...env,admin:false}))[0],403);
 assert.equal((await invoke(sample,{...env,level:1}))[0],403);
 assert.equal((await invoke(sample,{...env,denied:['cache.server.manage']}))[0],403);
 assert.equal((await invoke(sample,{...env,policy:{}}))[0],403);
 assert.equal((await invoke(sample,{...env,mikrotikFeature:false}))[0],403);
 assert.equal((await invoke(sample,{...env,actor:{...env.actor,head:false,grants:[]}}))[0],403);
 assert.equal((await invoke(sample,{...env,DB:{...D1,overrides:['action.edit']}}))[0],403);
 assert.equal((await invoke(sample,env,{Origin:'https://wrong.example'}))[0],403);
 assert.equal((await invoke({...sample,ingress_interface_list:'ALL'}))[0],400);
 assert.equal((await route.loader({})).status,405);
 assert.ok(readCount>0);
 console.log('PASS exact preview route authentication, tenant/foreign/inactive router scope, RBAC, origin, approved node address (not telemetry), raw field and injection rejection; '+readCount+' SELECT-only SQLite reads; no writes.');
})().catch(e=>{console.error(e);process.exitCode=1});
