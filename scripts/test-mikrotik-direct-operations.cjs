// Real production orchestration, SQLite ownership/CAS and synthetic RouterOS
// HTTP responses. No production credentials, sessions or devices are touched.
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {DatabaseSync}=require("node:sqlite");
const ts=require("typescript");
require.extensions[".ts"]=(module,file)=>module._compile(ts.transpileModule(readFileSync(file,"utf8"),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,file);
const {legacyPolicy}=require("../app/lib/mikrotik-workspace.ts");
const {encryptRouterPassword,routerEndpointCredentialScope}=require("../app/lib/mikrotik-credentials.server.ts");
const {routerFor,modesFor,withRest,dispatchPppoe,dispatchLeaseSeconds,withCustomerDispatch,endpointUrl}=require("../app/lib/mikrotik-cascade.server.ts");
const {verifyTransportIdentity}=require("../app/lib/mikrotik-transport-identity.server.ts");
const {directClientSessions,kickDirectSession,directSessionUptime,synchronizeDirectSecrets,provisionCreatedPppoeCustomer,withDirectTransport}=require("../app/lib/mikrotik-direct-operations.server.ts");
const {encryptPppoeSecret}=require("../app/lib/pppoe-secret.server.ts");

const sql=new DatabaseSync(":memory:");
const db={prepare(query){const stmt=sql.prepare(query);let args=[];return {
 bind(...values){args=values;return this;},async first(key){const r=stmt.get(...args);return key?r?.[key]??null:r??null;},
 async all(){return {results:stmt.all(...args)};},async run(){const results=stmt.all(...args);return {results,meta:{changes:sql.prepare("SELECT changes() n").get().n}};},
};},async batch(statements){sql.exec("BEGIN");try{const results=[];for(const s of statements)results.push(await s.run());sql.exec("COMMIT");return results;}catch(e){sql.exec("ROLLBACK");throw e;}}};
sql.exec(`CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
 INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,host TEXT,username TEXT,password_ciphertext TEXT,connection_mode TEXT,is_active INTEGER,branch_id INTEGER,pop_id INTEGER,timeout_seconds INTEGER);
 CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER,is_active INTEGER,last_seen_at TEXT);
 CREATE TABLE mikrotik_managed_routers(tenant_id TEXT,router_id INTEGER UNIQUE,created_operation TEXT);
 CREATE TABLE mikrotik_sync_policy(tenant_id TEXT,router_id INTEGER,config_json TEXT,revision INTEGER DEFAULT 1);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 CREATE TABLE customer_connection_control(customer_id INTEGER PRIMARY KEY,version INTEGER,desired_state TEXT,requested_pppoe_username TEXT,requested_by_staff_id INTEGER);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,protocol_type TEXT,archived_at TEXT,mikrotik_router_id INTEGER,package_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
 INSERT INTO customers VALUES(11,'fixture-client','pppoe',NULL,1,NULL,3,4);
 INSERT INTO customer_connection_control(customer_id,version) VALUES(11,2);
 INSERT INTO erp_mikrotik_routers VALUES(1,'Fixture','direct.fixture.example','fixture','legacy','router_agent',1,3,4,10);`);
sql.exec(readFileSync("migrations/0157_mikrotik_connection_mode_health.sql","utf8"));
sql.exec(`ALTER TABLE customers ADD COLUMN status TEXT DEFAULT 'active';
 ALTER TABLE customers ADD COLUMN pppoe_secret_ciphertext TEXT;
 ALTER TABLE customers ADD COLUMN mikrotik_profile TEXT;
 ALTER TABLE packages ADD COLUMN mikrotik_profile_name TEXT;
 CREATE TABLE customer_mikrotik_service_desired(customer_id INTEGER PRIMARY KEY,desired_enabled INTEGER,manual_override INTEGER,last_error TEXT);
 CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY,router_id INTEGER,customer_id INTEGER,operation TEXT,status TEXT);
 CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE scope_hardware_permissions(scope TEXT,grants_json TEXT);`);

async function main(){
 assert.equal(directSessionUptime("2w3d04:05:06"),1483506);
 assert.equal(directSessionUptime("2d3h4m5s"),183845);
 assert.equal(directSessionUptime("3s500ms"),3);
 for(const value of ["",null,"0",":10", "1:99:12","1m-private", "999999999999999999s"])assert.equal(directSessionUptime(value),null);
 const tenant="owner_standalone",creation="11111111-1111-4111-8111-111111111111",actor={staffId:41,role:"admin",permissions:["*"]};
 const env={DB:db,PAYMENT_POLICY_MODE:"owner_standalone",NID_ENCRYPTION_KEY:"ab".repeat(32),PPPOE_ENCRYPTION_KEY:Buffer.alloc(32,15).toString("base64")};
 const client={id:11,name:"fixture-client",control_version:2};
 const policy=legacyPolicy([
  {mode_key:"direct_rest",enabled:1,priority:1},{mode_key:"tunnel_rest",enabled:1,priority:2},{mode_key:"outbound_agent",enabled:0,priority:3},
 ],false);
 // This fixture exercises exactly two REST paths; absent production
 // preferences now remain selectable/open without changing this scenario.
 for(const route of policy.routes)route.enabled=["direct_rest","tunnel_rest"].includes(route.key);
 sql.prepare("INSERT INTO mikrotik_managed_routers VALUES(?,?,?)").run(tenant,1,creation);
 sql.prepare("INSERT INTO mikrotik_sync_policy(tenant_id,router_id,config_json) VALUES(?,?,?)").run(tenant,1,JSON.stringify(policy));
 for(const [mode,host,priority] of [["direct_rest","direct.fixture.example",1],["tunnel_rest","tunnel.fixture.example",2]]){
  const secret=await encryptRouterPassword("fixture-credential",env.NID_ENCRYPTION_KEY,routerEndpointCredentialScope(tenant,1,creation,mode));
  sql.prepare("INSERT INTO mikrotik_router_connection_modes(router_id,mode_key,enabled,priority,endpoint_url,rest_username,rest_ciphertext) VALUES(1,?,1,?,?,?,?)")
   .run(mode,priority,"https://"+host+"/rest","fixture",secret);
 }
 let started=Date.now()-600000,active=true,record="*A",session="SESSION-ONE",deletes=0,failDirect=false,loseDelete=false,replaceOnRead=false,deferredRemovalReads=0,pendingRemovalReads=0;
 let trafficReply=[{name:"ether1","rx-bits-per-second":"1280","tx-bits-per-second":"2560",password:"must-be-discarded"}];
 let calls=[];
 global.fetch=async(url,options)=>{
  const u=new URL(url);calls.push({host:u.hostname,path:u.pathname,method:options.method});
  assert.equal(options.redirect,"error");
  assert.equal(options.headers.Authorization,"Basic "+Buffer.from("fixture:fixture-credential").toString("base64"));
  if(failDirect&&u.hostname==="direct.fixture.example")throw Error("fixture unavailable");
  if(u.pathname.endsWith("/system/resource"))return Response.json([{version:"7.24.5","board-name":"CHR"}]);
  if(u.pathname.endsWith("/system/identity"))return Response.json([{name:"native-fixture"}]);
  if(u.pathname.endsWith("/system/routerboard"))return Response.json([]);
  if(u.pathname.endsWith("/system/license"))return Response.json([{"system-id":"DIRECT-CHR-ONE"}]);
  if(u.pathname.endsWith("/ping")){
   assert.equal(options.method,"POST");assert.deepEqual(JSON.parse(options.body),{address:"198.51.100.1",count:"4"});
   return Response.json([{sent:"4",received:"4","packet-loss":"0"}]);
  }
  if(u.pathname.endsWith("/interface/monitor-traffic")){
   assert.equal(options.method,"POST");assert.deepEqual(JSON.parse(options.body),{interface:"ether1",once:"true"});
   return Response.json(trafficReply);
  }
  if(options.method==="DELETE"){
   assert.equal(decodeURIComponent(u.pathname.split("/").at(-1)),record);
   deletes++;pendingRemovalReads=deferredRemovalReads;if(!pendingRemovalReads)active=false;if(loseDelete)throw Error("fixture lost response");return new Response(null,{status:204});
  }
  assert(u.pathname.endsWith("/ppp/active"),"Every fixture read uses an approved resource");
  if(replaceOnRead){started=Date.now()-4000;replaceOnRead=false;}
  const reply=active?[{".id":record,name:client.name,service:"pppoe","session-id":session,uptime:Math.floor((Date.now()-started)/1000)+"s"}]:[];
  if(pendingRemovalReads&&!--pendingRemovalReads)active=false;
  return Response.json(reply);
 };
 const capabilities=()=>directClientSessions(env,tenant,1,policy,actor.staffId,[client]);
 const request=(proof,requestId=crypto.randomUUID(),extra={})=>({op:"pppoe-kick",customer_id:11,expected_version:2,request_id:requestId,api_session_proof:proof,...extra});
 const invoke=async(input,who=actor,whichTenant=tenant,whichRouter=1)=>{
  try{return await kickDirectSession(env,whichTenant,whichRouter,policy,who,false,input);}catch(e){if(e instanceof Response)return e;throw e;}
 };
 let result=await capabilities();assert.equal(result.directOperations.available,true,"A scoped authenticated API needs no manual serial enrollment");assert.equal(deletes,0);
 assert.equal(sql.prepare("SELECT count(*) n FROM settings").get().n,0,"Read-only capability checks never enroll the router");
 const router=await routerFor(db,1,tenant),route=(await modesFor(db,1,tenant)).find(r=>r.mode_key==="direct_rest");
 const cancelled=new AbortController();cancelled.abort();const beforeCancelled=calls.length;
 await assert.rejects(withDirectTransport(env,tenant,1,"direct_rest",call=>call("/interface/monitor-traffic?interface=ether1&once=true"),{signal:cancelled.signal}),/request cancelled/);
 assert.equal(calls.length,beforeCancelled,"Cancelled REST preview sends no request");
 const originalFetch=global.fetch,inFlight=new AbortController();let transportSignal;
 try{
  global.fetch=async(_url,options)=>new Promise((_resolve,reject)=>{
   transportSignal=options.signal;options.signal.addEventListener("abort",()=>reject(Error("fixture abort")),{once:true});inFlight.abort();
  });
  await assert.rejects(withDirectTransport(env,tenant,1,"direct_rest",call=>call("/interface/monitor-traffic?interface=ether1&once=true"),{signal:inFlight.signal}),/request cancelled/);
  assert.equal(transportSignal.aborted,true,"Preview cancellation reaches the actual REST fetch controller");
 }finally{global.fetch=originalFetch;}
 assert.equal(endpointUrl("https://10.20.30.40:8443/rest"),"https://10.20.30.40:8443/rest","Configured private HTTPS endpoints are allowed by default");
 assert.equal(endpointUrl("https://198.51.100.17/rest"),"https://198.51.100.17/rest","Host class does not authenticate an endpoint");
 const normalFetch=global.fetch;
 try{
  for(const status of [206,200]){
   global.fetch=async(url,options)=>new URL(url).pathname.endsWith("/ppp/active")
    ?Response.json([],{status,headers:{"Content-Range":"items 0-0/2"}}):normalFetch(url,options);
   await assert.rejects(withRest(env,router,route,call=>call("/ppp/active?.proplist=name,service&service=pppoe"),tenant),/Incomplete PPPoE session response/);
  }
 }finally{global.fetch=normalFetch;}
 const beforeBinding=calls.length;
 sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?").run(JSON.stringify({...policy,ipBinding:{enabled:true,cidrs:["10.20.30.0/24"]}}));
 await assert.rejects(withRest(env,router,route,call=>call("/system/identity?.proplist=name"),tenant),/IP binding/);
 assert.equal(calls.length,beforeBinding,"Opt-in IP binding rejects an unresolvable DDNS host before transmitting credentials");
 sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?").run(JSON.stringify({...policy,ipBinding:{enabled:false,cidrs:["10.20.30.0/24"]}}));
 await withRest(env,router,route,call=>call("/system/identity?.proplist=name"),tenant);
 sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?").run(JSON.stringify(policy));
 sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?").run(JSON.stringify({...policy,push:false}));
 const ping=()=>withRest(env,router,route,call=>call("/ping?address=198.51.100.1&count=4"),tenant);
 assert.equal((await ping())[0].received,"4","Read-only REST ping works when router writes are disabled");
 const traffic=()=>withRest(env,router,route,call=>call("/interface/monitor-traffic?interface=ether1&once=true"),tenant);
 assert.deepEqual(await traffic(),[{name:"ether1","rx-bits-per-second":"1280","tx-bits-per-second":"2560"}],"One actual rate sample is preserved; unexpected data is discarded");
 trafficReply=[];assert.deepEqual(await traffic(),[],"Unavailable sample is not replaced by invented zero rates");
 trafficReply=[{name:"ether1"},{name:"ether2"}];await assert.rejects(traffic(),/exceeds the supported limit/);
 const beforePullOff=calls.length;
 sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?").run(JSON.stringify({...policy,pull:false}));
 await assert.rejects(ping(),/collection is off/);assert.equal(calls.length,beforePullOff);
 await assert.rejects(traffic(),/collection is off/);assert.equal(calls.length,beforePullOff);
 sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?").run(JSON.stringify(policy));
 await assert.rejects(withRest(env,router,route,call=>call("/ping?address=198.51.100.1&count=4&command=other"),tenant),/Unsupported read-only router probe/);
 const beforeUnsupported=calls.length;
 for(const path of ["/interface/monitor-traffic?interface=all&once=true","/interface/monitor-traffic?interface=ether1,ether2&once=true","/interface/monitor-traffic?interface=ether1&once=false","/interface/monitor-traffic?interface=ether1&once=true&duration=5"])
  await assert.rejects(withRest(env,router,route,call=>call(path),tenant),/Unsupported/);
 await assert.rejects(withRest(env,router,route,call=>call("/system/script?.proplist=source"),tenant),/Unsupported/);
 await assert.rejects(withRest(env,router,route,call=>call("/ppp/secret?.proplist=password"),tenant),/Unsupported/);
 await assert.rejects(withRest(env,router,route,call=>call("/system/reboot","POST"),tenant),/Unsupported/);
 await assert.rejects(withRest(env,router,route,call=>call("/interface/monitor-traffic","POST",{interface:"ether1",once:"true"}),tenant),/Unsupported/);
 assert.equal(calls.length,beforeUnsupported,"Arbitrary commands, read privileges, extra parameters and caller-generated POST cannot bypass the canonical contract");
 await withRest(env,router,route,call=>verifyTransportIdentity(env,tenant,1,"direct_rest",call,{enrollActorId:actor.staffId}),tenant);
 result=await capabilities();assert.equal(result.directOperations.available,true);assert.equal(result.directOperations.transport,"direct_rest");
 const proof=result.rows[0].api_session.proof;assert(proof.startsWith("mas1."));
 assert(!proof.includes("fixture-credential"));
 const before=calls.length;
 assert.equal((await invoke(request(proof),{...actor,staffId:42})).status,403);
 assert.equal((await invoke(request(proof),actor,"foreign")).status,403);
 assert.equal((await invoke(request(proof),actor,tenant,2)).status,403);
 assert.equal((await invoke(request(proof,undefined,{expected_version:3}))).status,403);
 await assertInvalidProofEncodings(proof,invoke,request);
 assert.equal(calls.length,before,"Scope/signature rejection performs no device request");
 const originalNow=Date.now;Date.now=()=>originalNow()+121000;
 try{assert.equal((await invoke(request(proof))).status,409);}finally{Date.now=originalNow;}
 const requestId=crypto.randomUUID(),first=request(proof,requestId);
 assert.equal((await invoke(first)).status,200);assert.equal(deletes,1);
 const after=calls.length;
 assert.equal((await invoke(first)).status,200);assert.equal(deletes,1);assert.equal(calls.length,after,"Same request returns its verified receipt without reconnecting");
 assert.equal((await invoke(request(proof))).status,409);assert.equal(deletes,1,"A different request ID cannot replay the same observed proof");
 assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_dispatch_locks").get().n,0);

 active=true;started=Date.now()-800000;session="SESSION-TWO";record="*B";
 const changed=(await capabilities()).rows[0].api_session.proof;
 replaceOnRead=true;const previousDeletes=deletes;
 assert.equal((await invoke(request(changed))).status,409);assert.equal(deletes,previousDeletes,"A reused RouterOS ID/session ID with reset uptime cannot be kicked");
 active=true;started=Date.now()-900000;session="SESSION-THREE";record="*C";
 const lost=(await capabilities()).rows[0].api_session.proof,lostRequest=request(lost);loseDelete=true;calls=[];
 assert.equal((await invoke(lostRequest)).status,409);assert.equal(deletes,previousDeletes+1);
 assert(!calls.some(c=>c.host==="tunnel.fixture.example"),"A possibly applied DELETE is never replayed on the fallback route");
 const afterLost=calls.length;assert.equal((await invoke(lostRequest)).status,409);assert.equal(calls.length,afterLost);
 assert.equal((await invoke(request(lost))).status,409);assert.equal(calls.length,afterLost);
 loseDelete=false;

 active=true;started=Date.now()-700000;session="SESSION-FOUR";record="*D";failDirect=true;
 const fallback=await capabilities();assert.equal(fallback.directOperations.transport,"tunnel_rest");
 calls=[];assert.equal((await invoke(request(fallback.rows[0].api_session.proof))).status,200);
 assert(calls.every(c=>c.host==="tunnel.fixture.example"),"A proof binds the exact verified fallback endpoint");
 failDirect=false;
 active=true;started=Date.now()-700000;session="SESSION-FIVE";record="*E";deferredRemovalReads=2;
 const delayed=(await capabilities()).rows[0].api_session.proof,deleteBefore=deletes;calls=[];
 assert.equal((await invoke(request(delayed))).status,200,"RouterOS asynchronous PPP teardown is confirmed by bounded read-only follow-up");
 assert.equal(deletes,deleteBefore+1);assert.equal(calls.filter(c=>c.method==="DELETE").length,1,"Confirmation polling never repeats the Kick");
 deferredRemovalReads=0;
 // A denied API read or Kick must retain its sanitized transport diagnosis.
 // The actual orchestration still owns proofs, intent fences and replay guards;
 // only native sockets / REST responses are supplied by this isolated fixture.
 const diagnosticNative=require("../app/lib/mikrotik-native.server.ts"),originalDiagnosticNative=diagnosticNative.withNativeApi,sessionFetch=global.fetch;
 const {RouterApiCommandError}=require("../app/lib/mikrotik-wire.server.ts");
 try{
  for(const mode of ["api","api_ssl","direct_rest"]){
   const selectedPolicy={...policy,routes:policy.routes.map(row=>({...row,enabled:row.key===mode}))};
   sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?").run(JSON.stringify(selectedPolicy));
   let failure=null,attempts=0,contacts=0;
   const failureMessage=()=>failure.reason==="permission"?"not enough permissions":failure.reason==="authentication"?"authentication failed":"private fixture-credential raw diagnostic";
   diagnosticNative.withNativeApi=async(_env,_id,work,options)=>{
    contacts++;assert.equal(options.mode,mode);assert.equal(options.tenantId,tenant);
    return work(async(path,method="GET")=>{
     const stage=method==="DELETE"?"delete":"read";if(stage==="delete")attempts++;
     if(failure?.stage===stage)throw failure.reason==="raw"?Error(failureMessage()):new RouterApiCommandError(stage==="delete"?"/ppp/active/remove":"/ppp/active/print",failure.reason,"0");
     assert(path.startsWith("/ppp/active"));
     return [{".id":record,name:client.name,service:"pppoe","session-id":session,uptime:Math.floor((Date.now()-started)/1000)+"s"}];
    });
   };
   global.fetch=async(url,options)=>{
    contacts++;const pathname=new URL(url).pathname,stage=options.method==="DELETE"?"delete":"read";
    if(stage==="delete")attempts++;
    if(pathname.startsWith("/rest/ppp/active")&&failure?.stage===stage)
     return Response.json({message:failureMessage(),password:"fixture-credential"},{status:failure.reason==="permission"?403:failure.reason==="authentication"?401:500});
    return sessionFetch(url,options);
   };
   const selectedCapabilities=()=>directClientSessions(env,tenant,1,selectedPolicy,actor.staffId,[client]);
   failure={stage:"read",reason:"permission"};
   const unavailable=(await selectedCapabilities()).directOperations;
   assert.equal(unavailable.available,false);assert.match(unavailable.reason,/permission denied/,"Capability read denial keeps its specific sanitized reason");
   assert(!JSON.stringify(unavailable).includes("fixture-credential"));assert.equal(attempts,0);
   for(const scenario of [{stage:"delete",reason:"permission"},{stage:"read",reason:"authentication"},{stage:"delete",reason:"raw"}]){
    active=true;started=Date.now()-700000;record="*F";session="DENIED-"+mode+"-"+scenario.reason;failure=null;attempts=0;
    const proof=(await selectedCapabilities()).rows[0].api_session.proof;
    assert(proof);failure=scenario;
    const deniedRequest=request(proof),response=await kickDirectSession(env,tenant,1,selectedPolicy,actor,false,deniedRequest),body=await response.json();
    assert.equal(response.status,409);assert.equal(body.success,false);assert.equal(body.transport,mode);
    assert.equal(body.phase,scenario.stage==="delete"?"delete":"session-read");
    const expectedDiagnostic=scenario.reason==="permission"?/permission denied/:scenario.reason==="authentication"?/authentication failed/:mode==="direct_rest"?/Router REST HTTP 500: command rejected/:/Router did not confirm the requested operation/;
    assert.match(body.error,expectedDiagnostic);
    if(mode==="direct_rest"&&scenario.reason!=="raw")assert.match(body.error,new RegExp("HTTP "+(scenario.reason==="permission"?403:401)));
    assert(!JSON.stringify(body).includes("fixture-credential"));assert.equal(attempts,scenario.stage==="delete"?1:0);
    if(scenario.stage==="delete")assert.match(body.error,/outcome unknown.*No fallback or replay/);
    const receipt=JSON.parse(sql.prepare("SELECT after_json FROM erp_audit_logs WHERE action='router.api.kick.unconfirmed' ORDER BY rowid DESC LIMIT 1").get().after_json);
    assert.equal(receipt.mutation_started,scenario.stage==="delete");assert.match(receipt.error,expectedDiagnostic);
    assert(!JSON.stringify(receipt).includes("fixture-credential"));
    const contacted=contacts;
    assert.equal((await kickDirectSession(env,tenant,1,selectedPolicy,actor,false,deniedRequest)).status,409);
    assert.equal(contacts,contacted,"A diagnostic response cannot permit replay of an unconfirmed Kick");
    assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_agent_commands").get().n,0,"An API-only failure cannot queue Agent delivery");
   }
  }
 }finally{
  diagnosticNative.withNativeApi=originalDiagnosticNative;global.fetch=sessionFetch;
  sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?").run(JSON.stringify(policy));
 }
 sql.prepare("UPDATE mikrotik_managed_routers SET tenant_id='foreign'").run();calls=[];
 const foreign=await capabilities();assert.equal(foreign.directOperations.available,false);assert.equal(calls.length,0);
 assert.deepEqual(await modesFor(db,1,tenant),[]);
 sql.prepare("UPDATE mikrotik_managed_routers SET tenant_id=?").run(tenant);
 // The selected secret sync uses production dispatch. It never rotates an
 // existing secret, and a missing secret is provisioned only from encrypted
 // ERP credentials after the configured RouterOS profile is actually read.
 const cipher=await encryptPppoeSecret("saved-pppoe-password",env.PPPOE_ENCRYPTION_KEY);
 sql.prepare("UPDATE customers SET pppoe_secret_ciphertext=?,mikrotik_profile='Home' WHERE id=11").run(cipher);
 sql.prepare("UPDATE customer_connection_control SET desired_state='on',requested_pppoe_username='fixture-client',requested_by_staff_id=41 WHERE customer_id=11").run();
 let secret={".id":"*E",name:client.name,service:"pppoe",profile:"Original",disabled:"true"},secretWrites=[],missing=false,ambiguousSync=false,profileExists=true,changedScope=false;
 global.fetch=async(url,options)=>{
  const u=new URL(url);calls.push({host:u.hostname,path:u.pathname,method:options.method});
  if(u.pathname.endsWith("/system/resource"))return Response.json([{version:"7.24.5","board-name":"CHR"}]);
  if(u.pathname.endsWith("/system/identity"))return Response.json([{name:"native-fixture"}]);
  if(u.pathname.endsWith("/system/routerboard"))return Response.json([]);
  if(u.pathname.endsWith("/system/license"))return Response.json([{"system-id":"DIRECT-CHR-ONE"}]);
  if(u.pathname.endsWith("/ppp/profile"))return Response.json(profileExists?[{name:u.searchParams.get("name")}]:[]);
  if(options.method==="PATCH"||options.method==="PUT"){
   const body=JSON.parse(options.body);secretWrites.push({method:options.method,body});
   if(options.method==="PATCH")secret={...secret,...body};else{secret={".id":"*F",...body};missing=false;}
   if(ambiguousSync)throw Error("fixture sync reply lost");
   return Response.json(secret);
  }
  assert(u.pathname.endsWith("/ppp/secret"));
  if(changedScope){sql.prepare("UPDATE customers SET mikrotik_router_id=99 WHERE id=11").run();changedScope=false;}
  return Response.json(missing?[]:[secret]);
 };
 const sync=async(input)=>{try{return await synchronizeDirectSecrets(env,tenant,1,policy,actor,true,input)}catch(e){if(e instanceof Response)return e;throw e}};
 const syncRequest=()=>({ids:[11],request_id:crypto.randomUUID(),api_sync:true});
 const existingRequest=syncRequest(),existingSync=await(await sync(existingRequest)).json();
 assert.equal(existingSync.outcomes[0].outcome,"applied");
 assert.deepEqual(secretWrites,[{method:"PATCH",body:{disabled:"false"}}],"Existing RouterOS password and profile are not overwritten");
 const syncBefore=calls.length;await sync(existingRequest);assert.equal(calls.length,syncBefore,"A previously verified sync request returns its receipt");
 missing=true;secretWrites=[];
 const provisioned=await(await sync(syncRequest())).json();assert.equal(provisioned.outcomes[0].outcome,"applied");
 assert.equal(secretWrites.length,1);assert.equal(secretWrites[0].method,"PUT");assert.equal(secretWrites[0].body.password,"saved-pppoe-password");assert.equal(secretWrites[0].body.profile,"Home");
 missing=true;profileExists=false;secretWrites=[];
 assert.equal((await(await sync(syncRequest())).json()).outcomes[0].outcome,"failed");assert.equal(secretWrites.length,0,"No absent profile is guessed");
 profileExists=true;missing=false;secret.disabled="true";ambiguousSync=true;secretWrites=[];calls=[];
 const uncertainRequest=syncRequest();assert.equal((await(await sync(uncertainRequest)).json()).outcomes[0].outcome,"failed");
 assert.equal(secretWrites.length,1);assert(!calls.some(c=>c.host==="tunnel.fixture.example"));
 const uncertainBefore=calls.length;await sync(uncertainRequest);assert.equal(calls.length,uncertainBefore,"An ambiguous sync is never repeated automatically");
 ambiguousSync=false;secret.disabled="true";secretWrites=[];changedScope=true;
 assert.equal((await(await sync(syncRequest())).json()).outcomes[0].outcome,"failed");assert.equal(secretWrites.length,0,"Mapping is rechecked immediately before a direct write");
 sql.prepare("UPDATE customers SET mikrotik_router_id=1 WHERE id=11").run();
 calls=[];
 const callbackRefusal=new Response("scope changed",{status:403});
 await assert.rejects(dispatchPppoe(env,router,await modesFor(db,1,tenant),{customerId:11,username:client.name,enabled:true,create:false},async()=>false,policy,
  {beforeWrite:async()=>{throw callbackRefusal}}),e=>e===callbackRefusal);
 assert.equal(secretWrites.length,0,"Revoked authority rejects immediately before the device mutation");
 assert(!calls.some(c=>c.host==="tunnel.fixture.example"),"Authorization denial cannot trigger transport fallback");
 sql.prepare("UPDATE erp_mikrotik_routers SET timeout_seconds=300 WHERE id=1").run();
 assert.equal(await dispatchLeaseSeconds(env,1,policy),630,"The lease covers every configured transport timeout plus completion time");
 await withCustomerDispatch(db,11,async assertLease=>{
  assert(sql.prepare("SELECT unixepoch(expires_at)-unixepoch() n FROM mikrotik_dispatch_locks WHERE customer_id=11").get().n>=629);
  await assertLease();let ran=false;
  assert.equal((await withCustomerDispatch(db,11,async()=>{ran=true;return Response.json({})})).status,409);assert.equal(ran,false);
  sql.prepare("UPDATE mikrotik_dispatch_locks SET token='replacement-owner' WHERE customer_id=11").run();
  await assert.rejects(assertLease(),/lease expired or changed/);
  return Response.json({});
 },630);
 assert.equal(sql.prepare("SELECT token FROM mikrotik_dispatch_locks WHERE customer_id=11").get().token,"replacement-owner","A stale owner cannot release its replacement's lease");
 sql.prepare("DELETE FROM mikrotik_dispatch_locks WHERE customer_id=11").run();
 sql.prepare("UPDATE erp_mikrotik_routers SET timeout_seconds=10 WHERE id=1").run();
 sql.prepare("UPDATE customer_connection_control SET desired_state='off',requested_by_staff_id=NULL WHERE customer_id=11").run();
 assert.equal((await sync(syncRequest())).status,409);assert.equal(secretWrites.length,0,"Selected export cannot bypass automatic OFF delivery eligibility");
 assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_dispatch_locks").get().n,0,"All direct operation leases are released by their owner");
 // New-customer provisioning follows a saved API-only policy even when the
 // old REST mode table is empty, the historical silent-no-provision case.
 sql.prepare("UPDATE customer_connection_control SET desired_state='on',requested_by_staff_id=41 WHERE customer_id=11").run();
 sql.prepare("UPDATE customers SET mikrotik_profile=NULL WHERE id=11").run();
 const apiOnly={...policy,routes:policy.routes.map(route=>({...route,enabled:route.key==="api"}))};
 sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?").run(JSON.stringify(apiOnly));
 sql.prepare("DELETE FROM mikrotik_router_connection_modes").run();
 sql.prepare("UPDATE erp_mikrotik_routers SET connection_mode='direct_api' WHERE id=1").run();
 const native=require("../app/lib/mikrotik-native.server.ts"),originalNative=native.withNativeApi;
 let selectedNative=[],onboardingAuthority=0;
 native.withNativeApi=async(_env,routerId,work,options)=>{
  selectedNative.push(options.mode);assert.equal(routerId,1);assert.equal(options.tenantId,tenant);
  return work(async(path,method="GET",body)=>{
   const response=await global.fetch("https://direct.fixture.example/rest"+path,{method,body:body?JSON.stringify(body):undefined});
   return response.json();
  });
 };
 try{
  missing=true;profileExists=true;secretWrites=[];
  const authority=async(routerId,packageId)=>{assert.equal(routerId,1);assert.equal(packageId,null);onboardingAuthority++;};
  assert.equal(await provisionCreatedPppoeCustomer(env,11,actor,authority),"applied");
  assert.deepEqual(selectedNative,["api"]);assert.equal(onboardingAuthority,1);
  assert.equal(secretWrites[0].body.profile,"default","A missing mapped profile uses only a router-confirmed RouterOS default");
  assert.equal(secretWrites[0].body.comment,"JupiterBD ERP customer 11");
  secret.comment="unrelated existing account";secret.disabled="true";secretWrites=[];
  assert.equal(await provisionCreatedPppoeCustomer(env,11,actor,authority),"failed");assert.equal(secretWrites.length,0,"Onboarding cannot adopt an unrelated same-name secret");
  missing=true;secretWrites=[];
  await assert.rejects(provisionCreatedPppoeCustomer(env,11,actor,async()=>{throw new Response("staff scope revoked",{status:403})}),e=>e.status===403);
  assert.equal(secretWrites.length,0,"Onboarding revalidates the staff's current form-network authority before writing");
  const callsBeforeOff=selectedNative.length;
  sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?").run(JSON.stringify({...apiOnly,push:false}));
  assert.equal(await provisionCreatedPppoeCustomer(env,11,actor,authority),"failed");assert.equal(selectedNative.length,callsBeforeOff,"Saved ERP-to-router OFF prevents provisioning");
  const agentOnly={...policy,routes:policy.routes.map(route=>({...route,enabled:route.key==="outbound_agent"}))};
  sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?").run(JSON.stringify(agentOnly));
  assert.equal(await provisionCreatedPppoeCustomer(env,11,actor,authority),"queued");
  assert.equal(selectedNative.length,callsBeforeOff,"Offline Agent onboarding keeps its existing durable pending command flow");
  assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_agent_commands WHERE customer_id=11 AND status='pending'").get().n,1);
 }finally{native.withNativeApi=originalNative;}
 const audits=sql.prepare("SELECT action,after_json FROM erp_audit_logs").all();
 assert(audits.some(a=>a.action==="router.api.kick.verified"));assert(audits.some(a=>a.action==="router.api.kick.unconfirmed"));
 assert(!JSON.stringify(audits).includes("fixture-credential"));assert(!JSON.stringify(audits).includes("saved-pppoe-password"));
 console.log("PASS direct API operations: scoped exact-session proof, verified Kick, replay/reconnect guards, selected secret creation/state sync, preserved existing credentials/profile, encrypted provisioning, scope race denial, automatic OFF safeguard, idempotency, no ambiguous-write fallback and audited outcomes");
}
async function assertInvalidProofEncodings(proof,invoke,request){
 const before=sql.prepare("SELECT count(*) n FROM settings").get().n;
 const [version,body,encodedSignature]=proof.split(".");
 const alteredSignature=Buffer.from(encodedSignature,"base64url");
 alteredSignature[0]^=1;
 const invalidSignature=[version,body,alteredSignature.toString("base64url")].join(".");
 assert.equal((await invoke(request(invalidSignature))).status,409);
 const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
 const nonCanonicalSignature=encodedSignature.slice(0,-1)+alphabet[alphabet.indexOf(encodedSignature.at(-1))+1];
 assert.notEqual(nonCanonicalSignature,encodedSignature);
 assert.equal((await invoke(request([version,body,nonCanonicalSignature].join(".")))).status,409,"Reject noncanonical proof encoding");
 assert.equal(sql.prepare("SELECT count(*) n FROM settings").get().n,before,"Malformed proofs create no receipt or one-use claim");
}
main().catch(async e=>{console.error(e instanceof Response?await e.text():e);process.exitCode=1;});
