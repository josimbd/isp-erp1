// Execute the actual Test Connection, monitoring and discovery receipt writers
// against SQLite. Only device I/O and the authenticated request boundary are
// synthetic; deterministic milliseconds reproduce settings/response races.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),ts=require("typescript");
module.exports=async function connectionEvidenceCases(sql,db,env,tenant){
 const {legacyPolicy}=require("../app/lib/mikrotik-workspace.ts"),{routerConnectionState,routerOverallOnline,routerTimestamp}=require("../app/lib/router-card.ts");
 const cascade=require("../app/lib/mikrotik-cascade.server.ts"),workspace=require("../app/lib/mikrotik-workspace.server.ts");
 const base=Math.floor(Date.now()/1000)*1000-2000,at=milliseconds=>new Date(base+milliseconds).toISOString();
 let clock=base+600,onRead=()=>{};
 class Clock extends Date{constructor(...args){super(...(args.length?args:[clock]));}static now(){return clock;}}
 const policy=legacyPolicy([],false);policy.routes.forEach(route=>route.enabled=route.key==="api");policy.metrics=[];policy.neighbors=false;
 const io=async resource=>{onRead(resource);return resource.startsWith("/system/resource")?[{version:"7.24.5",uptime:"1d","cpu-load":"7"}]:resource.startsWith("/system/identity")?[{name:"verified fixture"}]:[];};
 const native={withNativeApi:async(_,__,work,options)=>{options?.onIdentity?.(null);return work(io);}};
 const rest={...cascade,withRest:async(_,__,___,work)=>work(io)};
 function compile(file,overrides={}){
  const exported={};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
   exports:exported,require:name=>overrides[name]??require(path.resolve(path.dirname(file),name)+".ts"),Date:Clock,Request,Response,URL,Error,Number,Map,Set,crypto,console
  },{filename:file});return exported;
 }
 const monitor=compile("app/lib/mikrotik-monitor.server.ts",{"./mikrotik-native.server":native,"./mikrotik-cascade.server":rest});
 const discovery=compile("app/lib/mikrotik-workspace.server.ts",{"./mikrotik-native.server":native,"./mikrotik-cascade.server":rest});
 const action=compile("app/routes/api.mikrotik.workspace.ts",{
  "../lib/auth.server":{getStaffSession:async()=>({staffId:41,role:"admin",permissions:["*"]}),hasPermission:()=>true,isSameOrigin:()=>true},
  "../lib/hardware-permissions":{hardwareAllowed:()=>true},
  "../lib/mikrotik-workspace.server":{...workspace,workspacePolicy:async()=>({policy,revision:1,legacy:[]}),routerAccess:async()=>({tenant,router:{id:1,branch_id:1,pop_id:2},access:{head:true}})},
  "../lib/mikrotik-native.server":native,"../lib/mikrotik-cascade.server":rest,
  "../lib/mikrotik-monitor.server":monitor,"../lib/mikrotik-transport-identity.server":{verifyTransportIdentity:async()=>null}
 }).action;
 const request=()=>action({request:new Request("https://fixture.invalid/api/mikrotik/workspace",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({op:"test",router_id:1})}),context:{cloudflare:{env}}});
 const health=mode=>sql.prepare("SELECT checked_at,status FROM mikrotik_sync_health WHERE tenant_id=? AND router_id=1 AND mode=?").get(tenant,mode);
 const state=(observation,boundary=at(500))=>routerConnectionState([observation],{notBefore:boundary,now:base+1000}).status;
 assert.equal(routerTimestamp("2026-01-01T12:34:56"),routerTimestamp("2026-01-01T12:34:56Z"),"Legacy timezone-less ISO timestamp is UTC");
 assert.equal(routerConnectionState([{at:at(600),verified:false}],{now:base+301000}).status,"Standby","An expired failure is not current Offline evidence");
 assert.equal(routerConnectionState([{at:at(600),verified:true}],{now:base+301000}).status,"Standby","An expired success is not current Online evidence");
 assert.equal(routerOverallOnline({api:"Standby",outbound_agent:"Offline"}),null,"An unknown direct path must not be conflated with an offline agent");
 assert.equal(routerOverallOnline({api:"Active",outbound_agent:"Offline"}),true,"An authenticated API receipt independently certifies the router");
 assert.equal(routerOverallOnline({api_ssl:"Offline",direct_rest:"Offline"}),false);
 assert.equal(routerOverallOnline({},false),null);
 for(const mode of ["api","api_ssl","direct_rest"]){
  policy.routes.forEach(route=>route.enabled=route.key===mode);
  clock=base+600;onRead=()=>{clock=Math.max(clock,base+900);};
  const result=await request();assert.equal(result.status,200,await result.text());
  assert.equal(health(mode).checked_at,at(600),"Test Connection retains milliseconds from before endpoint lookup");
  assert.equal(state({at:health(mode).checked_at,verified:health(mode).status==="verified"}),"Active","A genuine recheck after settings saved in the same second qualifies");
  assert.equal(state({at:health(mode).checked_at,verified:true},at(800)),"Standby","A response from an operation begun before a settings change cannot certify that change");
 }
 policy.routes.forEach(route=>route.enabled=route.key==="api");
 sql.prepare("UPDATE mikrotik_sync_health SET checked_at=?,status='failed' WHERE tenant_id=? AND router_id=1 AND mode='api'").run(at(850),tenant);
 clock=base+600;await request();assert.equal(health("api").status,"failed","An older in-flight success cannot overwrite a later failure");assert.equal(health("api").checked_at,at(850));
 clock=base+950;await request();assert.equal(health("api").status,"verified","A new recheck can replace the older failure");
 clock=base+600;onRead=()=>{clock=base+900;};
 sql.prepare("DELETE FROM mikrotik_sync_monitor WHERE tenant_id=? AND router_id=1").run(tenant);
 const measurement=await monitor.monitorInPriorityOrder(env,tenant,1,policy);
 assert.equal(measurement.startedAt,at(600));assert.equal(measurement.checkedAt,at(900),"Measurement time stays distinct from verification start");
 assert.equal(state({at:measurement.checkedAt,startedAt:measurement.startedAt,verified:true}),"Active");
 assert.equal(state({at:measurement.checkedAt,startedAt:measurement.startedAt,verified:true},at(800)),"Standby");
 assert.equal(routerConnectionState([{at:measurement.checkedAt,startedAt:measurement.startedAt,verified:true},{at:at(850),verified:false}],{now:base+1000}).status,"Offline","A later failed Test wins over an older monitor request that completes later");
 sql.prepare("UPDATE mikrotik_sync_monitor SET measurement=? WHERE tenant_id=? AND router_id=1").run(JSON.stringify({...measurement,startedAt:at(850),checkedAt:at(950)}),tenant);
 clock=base+600;await monitor.monitorInPriorityOrder(env,tenant,1,policy);
 assert.equal(JSON.parse(sql.prepare("SELECT measurement FROM mikrotik_sync_monitor WHERE tenant_id=? AND router_id=1").get(tenant).measurement).startedAt,at(850),"A delayed older poll cannot replace a newer poll");
 clock=base+600;await discovery.discoverRouter(env,tenant,1,policy);
 const snapshot=sql.prepare("SELECT collected_at FROM mikrotik_sync_snapshots WHERE tenant_id=? AND router_id=1").get(tenant);
 assert.equal(snapshot.collected_at,at(600).replace("T"," ").slice(0,-1),"Discovery keeps its precise pre-read timestamp in the frozen Agent reader's SQL shape");
 assert.equal(state({at:snapshot.collected_at,verified:true}),"Active");assert.equal(state({at:snapshot.collected_at,verified:true},at(800)),"Standby");
 const generation=sql.prepare("SELECT generation FROM mikrotik_sync_snapshots WHERE tenant_id=? AND router_id=1").get(tenant).generation;
 assert.deepEqual(await workspace.recordMikrotikAgentInventory(db,tenant,1,{version:1,complete:true,pppoe:[],hotspot:[],profile:[],pool:[],queue:[]}),{accepted:false,reason:"not_due"},"The frozen Agent reader retains its five-minute deduplication after a precise direct snapshot");
 assert.equal(sql.prepare("SELECT generation FROM mikrotik_sync_snapshots WHERE tenant_id=? AND router_id=1").get(tenant).generation,generation);
 console.log("PASS real connection receipt writers: same-second API/API-SSL/REST rechecks, precise discovery, separate monitor sample/start timestamps, configuration-change and late-response fences.");
};
