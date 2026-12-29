// Execute the actual worker staff-control handler with real SQLite ownership,
// canonical connection intent and dispatch helpers. Only authentication and
// the native socket boundary are synthetic; no live customers are touched.
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),ts=require("typescript");
const {DatabaseSync}=require("node:sqlite");
require.extensions[".ts"]=(module,file)=>module._compile(ts.transpileModule(fs.readFileSync(file,"utf8"),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,file);
const cascade=require("../app/lib/mikrotik-cascade.server.ts"),workspace=require("../app/lib/mikrotik-workspace.server.ts"),control=require("../app/lib/customer-connection.server.ts");
const {legacyPolicy}=require("../app/lib/mikrotik-workspace.ts"),native=require("../app/lib/mikrotik-native.server.ts");
const source=ts.createSourceFile("workers/app.ts",fs.readFileSync("workers/app.ts","utf8"),ts.ScriptTarget.Latest,true);
function declaration(name){const found=source.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert.equal(found.length,1);return found[0].getText(source);}
const code=ts.transpileModule(declaration("networkBranchPopAllowed")+"\n"+declaration("handleStaffConnectionControl")+"\nexports.handle=handleStaffConnectionControl;",{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const exported={};
vm.runInNewContext(code,{exports:exported,require(id){
 assert.equal(id,"../src/core/idempotency");return require("../src/core/idempotency.ts");
 },...cascade,...workspace,...control,Response,Request,URL,console,
 hasPermission:(actor,key)=>actor.permissions.includes("*")||actor.permissions.includes(key),
 isSameOrigin:request=>request.headers.get("Origin")===new URL(request.url).origin,
 getStaffSession:async env=>env.session,
 enqueueMikrotikAgentCommand:async()=>{throw Error("This native-only fixture must not enter legacy Agent delivery");},
});

function fixture(){
 const sql=new DatabaseSync(":memory:");let beforeBatch=null;
 const db={prepare(query){const statement=sql.prepare(query);let args=[];return {
  bind(...values){args=values;return this;},async first(key){const row=statement.get(...args);return key?row?.[key]??null:row??null;},
  async all(){return {results:statement.all(...args)};},async run(){const results=statement.all(...args);return {results,meta:{changes:sql.prepare("SELECT changes() n").get().n}};},
 };},async batch(statements){if(beforeBatch){const callback=beforeBatch;beforeBatch=null;callback();}sql.exec("BEGIN");try{const rows=[];for(const statement of statements)rows.push(await statement.run());sql.exec("COMMIT");return rows;}catch(e){sql.exec("ROLLBACK");throw e;}}};
 sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,host TEXT,username TEXT,password_ciphertext TEXT,connection_mode TEXT,is_active INTEGER,branch_id INTEGER,pop_id INTEGER,timeout_seconds INTEGER);
 INSERT INTO erp_mikrotik_routers VALUES(1,'Fixture','dynamic.fixture.example','user','encrypted','direct_api',1,3,4,10),(2,'Other','other.fixture.example','user','encrypted','direct_api',1,5,6,10);
 CREATE TABLE mikrotik_managed_routers(tenant_id TEXT,router_id INTEGER,created_operation TEXT);
 INSERT INTO mikrotik_managed_routers VALUES('owner_standalone',1,'fixture-one'),('owner_standalone',2,'fixture-two');
 CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER,is_active INTEGER,last_seen_at TEXT);
 CREATE TABLE mikrotik_sync_policy(tenant_id TEXT,router_id INTEGER,config_json TEXT,revision INTEGER DEFAULT 1);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,protocol_type TEXT,archived_at TEXT,mikrotik_router_id INTEGER,package_id INTEGER);
 INSERT INTO customers VALUES(11,'fixture-client','pppoe',NULL,1,NULL);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);
 INSERT INTO network_ingest_routers VALUES(91,1,1),(92,2,1);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,archived_at TEXT,status TEXT,due_date TEXT,amount REAL);
 CREATE TABLE payments(customer_id INTEGER,invoice_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT);
 ALTER TABLE customers ADD COLUMN is_vip INTEGER DEFAULT 0;
 ALTER TABLE customers ADD COLUMN expire_date TEXT;
 CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY,router_id INTEGER,customer_id INTEGER,operation TEXT,status TEXT);
 CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE customer_connection_control(customer_id INTEGER PRIMARY KEY,desired_state TEXT,sync_state TEXT,version INTEGER,requested_pppoe_username TEXT,
 requested_by_staff_id INTEGER,requested_at TEXT,last_error TEXT,next_retry_at TEXT,retry_count INTEGER,last_attempt_at TEXT,last_synced_at TEXT,last_synced_state TEXT);
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);`);
 sql.exec(fs.readFileSync("migrations/2026-12-22-worker-reliability.sql","utf8"));
 sql.exec(fs.readFileSync("migrations/0157_mikrotik_connection_mode_health.sql","utf8"));
 const policy=legacyPolicy([],"api");
 sql.prepare("INSERT INTO mikrotik_sync_policy(tenant_id,router_id,config_json) VALUES('owner_standalone',1,?)").run(JSON.stringify(policy));
 const actor={staffId:41,role:"admin",permissions:["customers.update","network.mikrotik.manage"]};
 const env={DB:db,CACHE:{},PAYMENT_POLICY_MODE:"owner_standalone",session:actor};
 const writePolicy=p=>sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?,revision=revision+1 WHERE router_id=1").run(JSON.stringify(p));
 const request=(values={})=>new Request("https://erp.example.test/api/customer-connection",{method:"POST",headers:{Origin:"https://erp.example.test","Content-Type":"application/json"},body:JSON.stringify({customer_id:11,desired_state:"off",expected_version:0,...values})});
 const run=async(values={})=>{try{return await exported.handle(request(values),env,actor)}catch(error){if(error instanceof Response)return error;throw error;}};
 return {sql,db,env,actor,policy,writePolicy,run,setBeforeBatch(callback){beforeBatch=callback;}};
}
async function main(){
 const original=native.withNativeApi;
 try{
  for(const scenario of ["applied","priority-failover","mapping-before-write","policy-before-write","revoked-before-write","readback-remap","ambiguous-response","preferred-agent"]){
   const f=fixture();let disabled="false",reads=0;const modes=[],writes=[];
   if(scenario==="priority-failover")f.writePolicy({...f.policy,routes:[{key:"api_ssl",enabled:true},...f.policy.routes.filter(route=>route.key!=="api_ssl")]});
   if(scenario==="preferred-agent"){
    f.writePolicy({...f.policy,routes:[{key:"outbound_agent",enabled:true},...f.policy.routes.filter(route=>route.key!=="outbound_agent")]});
    f.sql.prepare("INSERT INTO mikrotik_router_agent_tokens VALUES(1,1,datetime('now'))").run();
   }
   native.withNativeApi=async(_env,id,work,options)=>{
    assert.equal(id,1);assert.equal(options.tenantId,"owner_standalone");modes.push(options.mode);
    if(scenario==="priority-failover"&&options.mode==="api_ssl")throw Error("fixture unavailable before operation");
    return work(async(path,method="GET",body)=>{
     if(method!=="GET"){writes.push({path,method,body});disabled=body.disabled;if(scenario==="ambiguous-response")throw Error("fixture lost response after possible write");return null;}
     if(path.startsWith("/ppp/active"))return [];
     assert(path.startsWith("/ppp/secret"));reads++;
     if(reads===1){
      if(scenario==="mapping-before-write")f.sql.prepare("UPDATE customers SET mikrotik_router_id=2 WHERE id=11").run();
      if(scenario==="policy-before-write")f.writePolicy({...f.policy,push:false});
      if(scenario==="revoked-before-write")f.env.session={...f.actor,permissions:[]};
     }
     if(reads===2&&scenario==="readback-remap")f.sql.prepare("UPDATE customers SET mikrotik_router_id=2 WHERE id=11").run();
     return [{".id":"*A",name:"fixture-client",service:"pppoe",profile:"Home",disabled}];
    });
   };
   const response=await f.run(),body=await response.json();
   if(scenario==="applied"||scenario==="priority-failover"){
    assert.equal(response.status,200,JSON.stringify(body));assert.equal(body.sync_state,"synced");assert.equal(writes.length,1);
    assert.deepEqual(modes,scenario==="applied"?["api"]:["api_ssl","api"]);
    assert.equal(f.sql.prepare("SELECT desired_state FROM customer_connection_control").get().desired_state,"off");
   }else if(scenario==="preferred-agent"){
    assert.equal(response.status,200);assert.equal(body.sync_state,"pending");assert.equal(writes.length,0);assert.deepEqual(modes,[]);
    assert.equal(f.sql.prepare("SELECT requested_pppoe_username FROM customer_connection_control").get().requested_pppoe_username,"fixture-client","A legitimate preferred Agent queue retains its current canonical intent");
    assert.equal(f.sql.prepare("SELECT count(*) n FROM mikrotik_agent_commands WHERE status='pending'").get().n,1);
   }else{
    assert.equal(response.status,scenario==="revoked-before-write"?403:scenario==="ambiguous-response"?502:409,JSON.stringify(body));
    assert.equal(writes.length,["readback-remap","ambiguous-response"].includes(scenario)?1:0);
    assert.notEqual(f.sql.prepare("SELECT sync_state FROM customer_connection_control").get().sync_state,"synced","A race cannot be falsely recorded as a verified result");
    assert.deepEqual(modes,["api"],"Scope/policy rejection cannot trigger another transport");
    assert.equal(f.sql.prepare("SELECT requested_pppoe_username FROM customer_connection_control").get().requested_pppoe_username,null);
    for(const ingestId of [91,92])assert.deepEqual((await(await control.pullConnectionCommands(f.db,ingestId)).json()).commands,[],"Frozen legacy delivery cannot implicitly replay the unconfirmed API intent");
    assert.equal(f.sql.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='customer.connection.direct-unconfirmed'").get().n,1);
   }
   assert.equal(f.sql.prepare("SELECT count(*) n FROM mikrotik_dispatch_locks").get().n,0);
  }
  for(const route of ["api","outbound_agent"]){
   const f=fixture();let disabled="false";const contacted=[],writes=[];
   f.sql.exec("UPDATE erp_mikrotik_routers SET connection_mode='router_agent',host='router-agent.fixture.invalid' WHERE id=1; UPDATE customers SET mikrotik_router_id=NULL WHERE id=11; INSERT INTO customer_network_devices VALUES(11,1,'active'); INSERT INTO mikrotik_router_agent_tokens VALUES(1,1,datetime('now'))");
   f.writePolicy({...f.policy,routes:f.policy.routes.map(item=>({...item,enabled:item.key===route}))});
   native.withNativeApi=async(_env,id,work,options)=>{
    contacted.push(options.mode);assert.equal(id,1);
    return work(async(path,method="GET",body)=>{
     if(method!=="GET"){writes.push(path);disabled=body.disabled;return null;}
     if(path.startsWith("/ppp/active"))return [];
     return [{".id":"*A",name:"fixture-client",service:"pppoe",profile:"Home",disabled}];
    });
   };
   const response=await f.run(),body=await response.json();
   if(route==="api"){
    assert.equal(response.status,200,JSON.stringify(body));assert.equal(body.sync_state,"synced");
    assert.deepEqual(contacted,["api"]);assert.equal(writes.length,1);assert.equal(disabled,"true");
   }else{
    assert.equal(response.status,409,JSON.stringify(body));assert.match(body.error,/Client Router Agent mapping does not match/);
    assert.deepEqual(contacted,[]);assert.equal(writes.length,0);assert.equal(disabled,"false");
   }
   assert.equal(f.sql.prepare("SELECT count(*) n FROM mikrotik_agent_commands").get().n,0,"API-only device mapping never depends on Agent; Agent still requires its canonical mapping");
  }
  {
   const f=fixture();let writes=0;
   f.writePolicy({...f.policy,routes:f.policy.routes.map(item=>({...item,enabled:item.key==="api"}))});
   native.withNativeApi=async(_env,_id,work)=>work(async(path,method="GET")=>{
    if(method!=="GET"){writes++;throw new (require("../app/lib/mikrotik-wire.server.ts").RouterApiCommandError)("/ppp/secret/set","permission","0");}
    return [{".id":"*A",name:"fixture-client",service:"pppoe",profile:"Home",disabled:"false"}];
   });
   const response=await f.run(),body=await response.json();
   assert.equal(response.status,502);assert.equal(body.transport,"api");assert.equal(writes,1);
   assert.match(body.error,/API: Router API permission denied: \/ppp\/secret\/set/);
   assert.match(body.error,/account needs write permission/);
   const receipt=f.sql.prepare("SELECT sync_state,last_error,requested_pppoe_username FROM customer_connection_control").get();
   assert.equal(receipt.sync_state,"failed");assert.equal(receipt.last_error,body.error);assert.equal(receipt.requested_pppoe_username,null);
   assert.equal(f.sql.prepare("SELECT count(*) n FROM mikrotik_agent_commands").get().n,0,"Permission denial is never replayed through disabled Agent");
  }
  for(const change of [sql=>sql.prepare("UPDATE mikrotik_managed_routers SET tenant_id='foreign' WHERE router_id=1").run(),
    sql=>sql.prepare("UPDATE customers SET mikrotik_router_id=2 WHERE id=11").run(),
    sql=>sql.prepare("UPDATE reseller_wallet_installation SET tenant_id='foreign'").run()]){
   const f=fixture();let contacted=false;
   native.withNativeApi=async()=>{contacted=true;throw Error("No socket is authorized");};
   f.setBeforeBatch(()=>change(f.sql));
   assert.equal((await f.run()).status,409);
   assert.equal(f.sql.prepare("SELECT count(*) n FROM customer_connection_control").get().n,0,"Atomic router/tenant/mapping fence prevents a foreign canonical intent");assert.equal(contacted,false);
  }
  {
   const f=fixture();let contacted=false;native.withNativeApi=async()=>{contacted=true;};
   f.sql.prepare("UPDATE mikrotik_managed_routers SET tenant_id='foreign' WHERE router_id=1").run();
   await assert.rejects(f.run(),/outside this installation/);assert.equal(contacted,false);
   assert.equal(f.sql.prepare("SELECT count(*) n FROM customer_connection_control").get().n,0);
  }
  {
   const f=fixture();let contacted=false;native.withNativeApi=async()=>{contacted=true;};
   f.sql.prepare("INSERT INTO customer_connection_control(customer_id,desired_state,sync_state,version,requested_pppoe_username,requested_by_staff_id) VALUES(11,'off','synced',1,'fixture-client',41)").run();
   const response=await f.run({expected_version:1});assert.equal(response.status,200);assert.equal(contacted,false);
   assert.equal(f.sql.prepare("SELECT version FROM customer_connection_control").get().version,1,"Existing unchanged verified intent remains idempotent");
  }
  console.log("PASS actual staff control handler: API-only operation, saved-order safe failover, current permission/mapping/policy guards, atomic tenant intent fence, readback scope CAS, unchanged idempotence and owned lease release");
 }finally{native.withNativeApi=original;}
}
main().catch(async error=>{console.error(error instanceof Response?await error.text():error);process.exitCode=1;});
