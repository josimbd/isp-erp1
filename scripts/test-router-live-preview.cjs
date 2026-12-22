// Actual preview reader, route and component lifecycles; no production calls.
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),ts=require("typescript");
const {harness,response,deferred,plain,text}=require("./fixtures/phase1-api-ui.cjs");
const {legacyPolicy,orderedPaths}=require("../app/lib/mikrotik-workspace.ts");
const {effectiveRouterPolicy}=require("../app/lib/device-visibility.server.ts");
const preview=require("../app/lib/router-live-preview.ts");
const compile=(file,imports)=>{
 const module={exports:{}};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,"utf8"),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
  {module,exports:module.exports,require:name=>imports[name]??{},Request,Response,URL,Date,Number,AbortSignal,console:{error(){}},Set,Map},{filename:file});
 return module.exports;
};
let policy,collection,off,staff,denied,maintenance,calls=[],reads=0,writes=0,rows,traffic,transportFailure=false;
const fail=(status,error)=>{throw Response.json({error},{status});};
const reset=()=>{
 policy=legacyPolicy([],"api");policy.routes.forEach(row=>row.enabled=row.key==="api");
 collection={monitoring:true,graph:true,ping:true,discovery:true};off=[];staff={staffId:1,role:"admin"};denied=false;maintenance=false;calls=[];reads=0;writes=0;transportFailure=false;
 rows=[{name:"ether-live",type:"ether",disabled:"false",running:"true",password:"synthetic-secret"},{name:"subscriber",type:"pppoe-in",disabled:"false",running:"true"}];
 traffic=[{name:"ether-live","rx-bits-per-second":"1250000","tx-bits-per-second":"0",password:"synthetic-secret"}];
};
const db={prepare(sql){
 if(sql.startsWith("SELECT expires_ms FROM erp_reliability_state WHERE tenant_id=? AND kind='router' AND event_key=? AND failures=3"))return {bind(tenant,id){assert.equal(tenant,"fixture-tenant");assert.equal(id,"7");return {first:async()=>null}}};
 return {bind(){return this;},run(){writes++;throw Error("Unexpected D1 write");},first(){throw Error("Unexpected query outside authorization fixture");},all(){throw Error("Unexpected query outside authorization fixture");}};},batch(){writes++;throw Error("Unexpected D1 batch");}};
const env={DB:db};
const observations=compile("app/lib/mikrotik-api-observations.server.ts",{
 "../../src/core/circuitBreaker":require("../src/core/circuitBreaker.ts"),
 "./mikrotik-cascade.server":{routerTransportTenant:async(_,id)=>{assert.equal(id,7);if(denied)throw Error("foreign router");return "fixture-tenant";}},
 "./mikrotik-workspace.server":{workspacePolicy:async()=>({policy})},"./mikrotik-workspace":{orderedPaths},
 "./mikrotik-direct-operations.server":{withDirectTransport:async(_,tenant,id,transport,work,options)=>{
   assert.equal(tenant,"fixture-tenant");assert.equal(id,7);assert(options.signal instanceof AbortSignal);assert.equal(options.signal.aborted,false);reads++;
   assert(policy.routes.some(row=>row.key===transport&&row.enabled));assert(!off.includes("mode."+transport));
   if(transportFailure)throw Error("synthetic-secret must never be returned");
   return work(async(path,method)=>{assert(!method||method==="GET");calls.push(path);return path.startsWith("/interface?")?rows:traffic;});
 }}
});
const route=compile("app/routes/api.mikrotik.workspace.ts",{
 "../lib/auth.server":{getStaffSession:async()=>staff,hasPermission:()=>true},
 "../lib/hardware-permissions":{hardwareAllowed:()=>true},
 "../lib/device-visibility.server":{deviceOverrides:async()=>off,effectiveRouterPolicy},
 "../lib/mikrotik-workspace.server":{routerAccess:async(_,actor,id)=>{assert.equal(id,7);if(denied)fail(403,"outside permissions");return {tenant:"fixture-tenant",router:{id,branch_id:null,pop_id:null},access:{head:true},mayWrite:true};},
  workspacePolicy:async()=>({policy,revision:1,legacy:[]}),requireTab:(p,tab)=>{if(!p.tabs.includes(tab))fail(403,"hidden tab");},unavailable:fail},
 "../lib/mikrotik-workspace":{workspaceTabs:{routers:"Routers"}},
 "../lib/mikrotik-collection.server":{routerCollection:async()=>collection},
 "../lib/router-maintenance.server":{routerMaintenance:async()=>({paused:maintenance})},
 "../lib/mikrotik-api-observations.server":observations,
});
const request=async(query,signal)=>{
 const result=await route.loader({request:new Request("https://fixture.invalid/api/mikrotik/workspace?tab=routers&router_id=7&"+query,{signal}),context:{cloudflare:{env}}});
 return {status:result.status,body:await result.json()};
};
const interfaces=id=>({success:true,routerId:id,transport:"api",interfaces:[{name:"ether-live",type:"ether",running:true},{name:"ether-down",type:"ether",running:false}],truncated:false});
const sample=(id=7,at=Date.now())=>({success:true,routerId:id,interface:"ether-live",transport:"api",traffic:{rx_bps:0,tx_bps:1200,observed_at:new Date(at).toISOString()}});
const settle=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
function clock(handler){
 let now=Date.parse("2026-12-03T00:00:00Z"),sequence=0,visible=true;const timers=new Map(),requests=[];
 const runtime={now:()=>now,visible:()=>visible,schedule(fn,delay){const id=++sequence;timers.set(id,{at:now+delay,fn});return id;},cancel:id=>timers.delete(id),
  request:async(url,options)=>{requests.push({url,options});return handler(requests.length,now);}};
 return {runtime,timers,requests,setVisible:value=>visible=value,async tick(ms){now+=ms;const due=[...timers].filter(([,timer])=>timer.at<=now).sort((a,b)=>a[1].at-b[1].at);for(const [id,timer] of due){if(!timers.has(id))continue;timers.delete(id);timer.fn();await settle();}},get now(){return now;}};
}

(async()=>{
 reset();let result=await request("live_traffic=interfaces");assert.equal(result.status,200);assert.equal(result.body.interfaces.length,1);assert.equal(result.body.interfaces[0].name,"ether-live");assert(!JSON.stringify(result.body).includes("synthetic-secret"));
 result=await request("live_traffic=sample&interface=ether-live");assert.equal(result.status,200);assert.equal(result.body.traffic.rx_bps,1250000);assert.equal(result.body.traffic.tx_bps,0);assert(Number.isFinite(Date.parse(result.body.traffic.observed_at)));
 assert.deepEqual(calls,["/interface?.proplist=name,type,disabled,running","/interface/monitor-traffic?interface=ether-live&once=true"]);assert.equal(writes,0);
 for(const invalid of ["","all","*","ether-live,ether-down","ether%00live"]){const before=reads;assert.equal((await request("live_traffic=sample&interface="+invalid)).status,400);assert.equal(reads,before);}
 for(const bad of [[],[...traffic,...traffic],[{...traffic[0],name:"different"}],[{...traffic[0],"tx-bits-per-second":""}],[{...traffic[0],"rx-bits-per-second":-1}]]){traffic=bad;assert.equal((await request("live_traffic=sample&interface=ether-live")).status,502);}
 for(const [name,change,status] of [
   ["signed-out",()=>staff=null,401],["foreign tenant/location",()=>denied=true,403],["family OFF",()=>off=["family.mikrotik"],404],
   ["tab OFF",()=>off=["tab.setup"],403],["mode OFF",()=>off=["mode.api"],409],["graph OFF",()=>collection.graph=false,404],
   ["monitoring OFF",()=>collection.monitoring=false,404],["pull OFF",()=>policy.pull=false,409],["maintenance",()=>maintenance=true,409]]){
   reset();change();assert.equal((await request("live_traffic=sample&interface=ether-live")).status,status,name);assert.equal(reads,0,name+" denies before transport");assert.equal(writes,0);
 }
 reset();transportFailure=true;result=await request("live_traffic=sample&interface=ether-live");assert.equal(result.status,502);assert(!JSON.stringify(result.body).includes("synthetic-secret"));
 reset();const aborted=new AbortController();aborted.abort();assert.equal((await request("live_traffic=sample&interface=ether-live",aborted.signal)).status,502);assert.equal(reads,0);assert.equal(writes,0);
 console.log("PASS live preview API: actual loader and allowlisted reader, exact interface/zero samples, scoped mode intersection, tenant/RBAC/visibility/pull/maintenance denial, bounded abort and zero D1 writes.");

 const measured=[],ended=[],c=clock((_,now)=>Response.json(sample(7,now)));
 preview.startRouterLivePreview({routerId:7,interfaceName:"ether-live",onSample:value=>measured.push(value),onEnd:(...args)=>ended.push(args)},c.runtime);
 await settle();assert.equal(measured.length,1);assert.equal(measured[0].traffic.rx_bps,0);await c.tick(999);assert.equal(c.requests.length,1);await c.tick(1);assert.equal(c.requests.length,2);
 for(let i=0;i<29;i++)await c.tick(1000);assert.equal(c.requests.length,30);assert.equal(measured.length,30);assert.equal(ended.length,1);assert.equal(c.timers.size,0);assert(c.requests.every(row=>row.options.cache==="no-store"));
 const pending=deferred(),waiting=[],slow=clock(()=>pending.promise),stop=preview.startRouterLivePreview({routerId:7,interfaceName:"ether-live",onSample:value=>waiting.push(value),onEnd(){}},slow.runtime);
 await slow.tick(5000);assert.equal(slow.requests.length,1,"No read overlaps a pending sample");stop();assert.equal(slow.requests[0].options.signal.aborted,true);pending.resolve(Response.json(sample()));await settle();assert.equal(waiting.length,0,"A stopped response cannot create a graph point");assert.equal(slow.timers.size,0);
 const oldPending=deferred(),oldEnds=[],old=clock(()=>oldPending.promise),newer=clock((_,now)=>Response.json(sample(8,now)));
 preview.startRouterLivePreview({routerId:7,interfaceName:"ether-live",onSample:()=>assert.fail("Old router published"),onEnd:message=>oldEnds.push(message)},old.runtime);
 const stopNew=preview.startRouterLivePreview({routerId:8,interfaceName:"ether-live",onSample(){},onEnd(){}},newer.runtime);await settle();assert.equal(oldEnds.length,1);assert(old.requests[0].options.signal.aborted);oldPending.resolve(Response.json(sample()));await settle();stopNew();
 const timed=clock(()=>new Promise(()=>{})),timeouts=[];preview.startRouterLivePreview({routerId:7,interfaceName:"ether-live",onSample(){},onEnd:message=>timeouts.push(message)},timed.runtime);await timed.tick(30000);assert.equal(timeouts.length,1);assert(timed.requests[0].options.signal.aborted);assert.equal(timed.timers.size,0);
 const hidden=clock(()=>assert.fail("Hidden tab cannot sample"));hidden.setVisible(false);preview.startRouterLivePreview({routerId:7,interfaceName:"ether-live",onSample(){},onEnd(){}},hidden.runtime);assert.equal(hidden.requests.length,0);assert.equal(hidden.timers.size,0);
 await assert.rejects(preview.previewJson(Response.json({error:"synthetic-secret"},{status:502})),error=>!error.message.includes("synthetic-secret"));
 assert.equal(preview.validPreviewSample({...sample(),routerId:8},7,"ether-live"),false);assert.equal(preview.validPreviewSample({...sample(),traffic:{rx_bps:0,tx_bps:0}},7,"ether-live"),false);
 console.log("PASS live preview controller: one active router per page, target cadence, no overlap, 30s/count bounds, real zero/timestamps, late-response disposal, hidden/cancel cleanup and secret-free errors.");

 async function openUI(h,id=7){await h.settle();h.named("router_live_open_"+id).props.onClick();await h.settle();h.named("router_live_interface_"+id).props.onChange({target:{value:"ether-live"}});await h.settle();}
 const props={id:7,scope:{revision:1},data:{traffic:null,history:[]},ping:false,graph:true};
 const list=deferred(),reading=deferred(),ui=harness("traffic-preview",props,(_,index)=>index===0?list.promise:reading.promise);
 await ui.settle();assert.equal(ui.requests.length,0,"Rendering a card cannot poll any router");const open=ui.named("router_live_open_7").props.onClick;open();open();await ui.settle();assert.equal(ui.requests.length,1,"Double Open reads interfaces once");
 list.resolve(response(interfaces(7)));await ui.settle();assert.equal(ui.named("router_live_start_7").props.disabled,true,"An interface must be explicitly selected");ui.named("router_live_interface_7").props.onChange({target:{value:"ether-live"}});await ui.settle();
 const start=ui.named("router_live_start_7").props.onClick;start();start();await ui.settle();assert.equal(ui.requests.length,2,"Double Start cannot open another sampler");ui.visibility("hidden");await ui.settle();assert(ui.requests[1].options.signal.aborted);assert.equal(ui.timers.size,0);reading.resolve(response(sample()));await ui.settle();assert(!text(ui.tree).includes("1 measured samples"));ui.unmount();assert.equal(ui.writes(),0);
 const pendingSample=deferred(),revoke=harness("traffic-preview",props,request=>new URL(request.url,"https://fixture.invalid").searchParams.get("live_traffic")==="interfaces"?response(interfaces(7)):pendingSample.promise);
 await openUI(revoke);revoke.named("router_live_start_7").props.onClick();await revoke.settle();revoke.setProps({...props,graph:false});await revoke.settle();assert.equal(revoke.tree,null);assert(revoke.requests.at(-1).options.signal.aborted);pendingSample.resolve(response(sample()));await revoke.settle();assert.equal(revoke.tree,null);revoke.unmount();assert.equal(revoke.writes(),0);
 for(const status of [401,403,404]){const h=harness("traffic-preview",props,request=>new URL(request.url,"https://fixture.invalid").searchParams.get("live_traffic")==="interfaces"?response(interfaces(7)):response({error:"revoked"},status));await openUI(h);h.named("router_live_start_7").props.onClick();await h.settle();assert.equal(h.tree,null,"Access revocation clears the entire graph and preview controls");assert.equal(h.timers.size,0);h.unmount();}
 const dying=deferred(),unmounted=harness("traffic-preview",props,()=>dying.promise);await unmounted.settle();unmounted.named("router_live_open_7").props.onClick();await unmounted.settle();unmounted.unmount();dying.resolve(response(interfaces(7)));await unmounted.settle();assert.equal(unmounted.writes(),0);assert(unmounted.requests[0].options.signal.aborted);
 console.log("PASS actual preview UI: no automatic polling, explicit interface selection, immediate double-click fencing, hidden/OFF/HTTP revocation erasure and unmount cleanup.");
})().catch(error=>{console.error(error);process.exitCode=1;});
