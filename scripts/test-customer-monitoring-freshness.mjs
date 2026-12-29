// Validate customer Monitoring freshness semantics without a production D1 connection.
// Run: node scripts/test-customer-monitoring-freshness.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

const code = readFileSync(new URL("../app/routes/customers.$customerId.tsx", import.meta.url), "utf8");
const helper = code.match(/function freshCustomerObservation\(value: unknown\): boolean \{[\s\S]*?\n\}/)?.[0];
assert.ok(helper, "freshness helper must exist");
const transpiled = ts.transpileModule(helper + "\nexports.freshCustomerObservation = freshCustomerObservation;", {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const exports = {};
runInNewContext(transpiled, { exports, Date, Number, String }, { timeout: 2000 });
const fresh = exports.freshCustomerObservation;
const stamp = ms => new Date(Date.now() - ms).toISOString().replace("T", " ").replace("Z", "");
assert.equal(fresh(stamp(25_000)), true, "fresh Router Agent observation is usable");
assert.equal(fresh(stamp(4 * 60_000)), true, "observation within 5-minute freshness is usable");
assert.equal(fresh(stamp(6 * 60_000)), false, "retained session older than 5 minutes is not live");
assert.equal(fresh(stamp(-2 * 60_000)), false, "far-future timestamp cannot claim live");
assert.equal(fresh("not-a-timestamp"), false);
assert.equal(fresh(null), false);
assert.ok(code.includes('customer.connection_status="unknown"'), "unknown until fresh status is checked");
assert.ok(code.includes('freshCustomerObservation(state.last_checked_at)'), "current customer state needs a fresh observation");
assert.ok(code.includes('customer.connection_status==="online"'), "router-state verification is required for online evidence");
assert.ok(code.includes('sessionFresh?"online":"stale / unverified"'), "historic active session must not invent an online device");
assert.ok(code.includes('monitoringDeviceStatus(d)'), "connected devices must indicate stale data");
assert.ok(code.includes('monitoringSessionStatus(s)'), "historic active session must not claim live status");
assert.ok(code.includes("Refresh Monitoring"), "staff need a manual refresh action");
console.log("PASS customer monitoring freshness: historical active session/device never equals verified live status");

// Exercise the actual profile effect with a controlled document and router.
// No browser, network request, customer mutation or production database is used.
const traffic={};
runInNewContext(ts.transpileModule(readFileSync(new URL("../app/lib/traffic-graph.ts",import.meta.url),"utf8"),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText,{exports:traffic,Date});
const displayFormat={};
runInNewContext(ts.transpileModule(readFileSync(new URL("../app/lib/display-format.ts",import.meta.url),"utf8"),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText,{exports:displayFormat,Intl,Date});
const compiled=ts.transpileModule(code+"\nexport {monitoringDate as monitoringDateForTest,date as dateForTest,Table as TableForTest,CustomerTrafficGraph as TrafficGraphForTest};",{
 fileName:"customers.$customerId.tsx",
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true,
});
assert.equal(compiled.diagnostics?.length||0,0);
const hookJs=ts.transpileModule(readFileSync(new URL("../app/components/use-staff-list-refresh.ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const busJs=ts.transpileModule(readFileSync(new URL("../src/core/eventBus.ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function profileFixture({tab="monitoring",visible=true,from="",to=""}={}){
 const timers=new Map(),listeners=new Set(),hooks=[],effects=[],calls=[];
 let nextTimer=0,cursor=0,hold=false,fail=false;
 let search=new URLSearchParams({tab});if(from)search.set("from",from);if(to)search.set("to",to);
 const inputs=new Map(),windowInputs=new Map(),root={isConnected:true,querySelector:()=>null,querySelectorAll:()=>[],contains:()=>false};
 const document={visibilityState:visible?"visible":"hidden",activeElement:null,querySelector(selector){return selector===".j-content"?root:null;},addEventListener(name,fn){if(name==="visibilitychange")listeners.add(fn);else inputs.set(name,fn);},removeEventListener(name,fn){if(name==="visibilitychange")listeners.delete(fn);else if(inputs.get(name)===fn)inputs.delete(name);}};
 const window={scrollY:0,innerHeight:844,setTimeout(fn,ms){timers.set(++nextTimer,{fn,ms});return nextTimer;},clearTimeout(id){timers.delete(id);},addEventListener(name,fn){windowInputs.set(name,fn);},removeEventListener(name,fn){if(windowInputs.get(name)===fn)windowInputs.delete(name);}};
 const runTimers=(onlyImmediate=false)=>{for(const [id,{fn,ms}] of [...timers]){if(!timers.has(id)||(onlyImmediate&&ms!==0))continue;timers.delete(id);fn();}};
 const immediate=()=>{for(let n=0;n<10&&[...timers.values()].some(t=>t.ms===0);n++)runTimers(true);};
 const navigation={state:"idle"};
 const revalidator={state:"idle",revalidate(){const call={};calls.push(call);return hold?new Promise(resolve=>{call.resolve=resolve;}):fail?Promise.reject(Error("Loader unavailable")):Promise.resolve();}};
 const data={customer:{id:7,name:"Sample Client",connection_status:"unknown"},extraRows:[],invoices:[],payments:[],tickets:[],usage:[],liveTrafficSamples:[],sessions:[],audit:[],messages:[],devices:[],deviceHistory:[],monitoringSources:{},routerAgentState:null,lastPppoeCommand:null,from,to,rangeValid:true};
 const unused=new Proxy({},{get(){return()=>{throw Error("Profile rendering must not invoke server or child-control handlers");};}});
 const useEffect=(effect,deps)=>{const index=cursor++,previous=hooks[index];if(!previous||deps.some((value,i)=>!Object.is(value,previous.deps[i]))){const slot=hooks[index]=previous||{};slot.deps=deps;effects.push(()=>{slot.cleanup?.();slot.cleanup=effect();});}};
 const react={useRef(value){const index=cursor++;return hooks[index]??={current:value};},useEffect,useLayoutEffect:useEffect,useContext:()=>null};
 const bus={},refresh={};
 runInNewContext(busJs,{exports:bus,Date,console});
 runInNewContext(hookJs,{exports:refresh,window,document,Date,console,require(name){
  if(name==="react")return react;
  if(name==="../lib/staff-auto-sync")return {AutoSyncContext:null,appliesCustomerEvent:()=>true};
  if(name==="../lib/customer-updates")return {subscribeCustomerUpdates:()=>()=>{}};
  if(name==="../../src/core/eventBus")return bus;
  throw Error("Unexpected refresh import "+name);
 }});
 const values={};
 runInNewContext(compiled.outputText,{
  exports:values,window,document,Date,URLSearchParams,console,
  require(name){
   if(name==="react")return react;
   if(name==="../components/use-staff-list-refresh")return refresh;
   if(name==="react/jsx-runtime")return jsxRuntime;
   if(name==="react-router")return {Link:props=>React.createElement("a",{href:props.to},props.children),useLoaderData:()=>data,useRevalidator:()=>revalidator,useNavigation:()=>navigation,useSearchParams:()=>[new URLSearchParams(search),next=>{search=new URLSearchParams(next);fixture.render();}]};
   if(name==="../lib/use-ui-language")return {useUiLanguage:()=>({t:value=>value})};
   if(name==="../lib/display-format")return displayFormat;
  if(name==="../lib/traffic-graph")return traffic;
   if(name.endsWith(".css"))return {};
   if(name.startsWith("../components/"))return new Proxy({},{get(){return()=>null;}});
   assert.ok(name.startsWith("../lib/")||name.startsWith("../components/"),"Unexpected profile import: "+name);
   return unused;
  },
 },{timeout:2000});
 const fixture={values,timers,listeners,calls,revalidator,navigation,data,tree:null,
  render(){cursor=0;fixture.tree=values.default();for(const effect of effects.splice(0))effect();},
  tab(value){search.set("tab",value);fixture.render();},
  params(){return new URLSearchParams(search);},
  visible(value){document.visibilityState=value?"visible":"hidden";for(const fn of [...listeners])fn();immediate();},
  tick(){runTimers();immediate();},
  hold(value){hold=value;},fail(value){fail=value;},
  unmount(){for(const hook of hooks)hook.cleanup?.();},
  async flush(){for(let i=0;i<12;i++){await Promise.resolve();immediate();}},
 };
 fixture.render();return fixture;
}

let f=profileFixture();
assert.equal(f.calls.length,0,"The initial loader result must not cause an immediate duplicate read");
assert.deepEqual([...f.timers.values()].map(timer=>timer.ms),[30_000]);
f.tick();await f.flush();assert.equal(f.calls.length,1,"Visible Monitoring refreshes on the 30-second cadence");
f.hold(true);f.tick();const pending=f.calls.at(-1),started=f.calls.length;
for(let i=0;i<5;i++)f.tick();f.visible(true);await f.flush();
assert.equal(f.calls.length,started,"Slow revalidation and visibility events cannot overlap requests");
f.visible(false);assert.equal(f.timers.size,0,"Backgrounding stops the timer");
f.tick();assert.equal(f.calls.length,started);
pending.resolve();await f.flush();f.hold(false);
f.visible(true);await f.flush();assert.equal(f.calls.length,started+1,"Returning to the foreground refreshes once");
assert.equal(f.timers.size,1);
f.revalidator.state="loading";f.tick();await f.flush();assert.equal(f.calls.length,started+1,"Manual or router-owned revalidation blocks a poll");
f.revalidator.state="idle";f.navigation.state="loading";f.render();f.tick();await f.flush();
assert.equal(f.calls.length,started+1,"Navigation blocks background revalidation");
f.navigation.state="idle";f.render();f.fail(true);f.tick();await f.flush();
const failed=f.calls.length;assert.deepEqual([...f.timers.values()].map(timer=>timer.ms),[60_000],"failed refresh backs off rather than hammering the listener");f.fail(false);f.tick();await f.flush();
assert.equal(f.calls.length,failed+1,"Router-owned loader failures do not leave the poll locked forever");
const oldTick=[...f.timers.values()][0].fn;
f.data.customer.id=8;f.render();oldTick();await f.flush();
assert.equal(f.calls.length,failed+1,"A queued callback from a departed customer stays stopped");
f.tab("usage");f.tick();await f.flush();assert.equal(f.calls.length,failed+2,"Usage & Sessions also refreshes");
f.tab("devices");f.tick();await f.flush();assert.equal(f.calls.length,failed+3,"Connected Devices shares the one Monitoring poll");assert.equal(f.timers.size,1);
for(const tab of ["service","personal","invoices"]){f.tab(tab);assert.equal(f.timers.size,0);assert.equal(f.listeners.size,0);}
f.tab("monitoring");const departedTick=[...f.timers.values()][0].fn;const beforeUnmount=f.calls.length;
f.unmount();assert.equal(f.timers.size,0);assert.equal(f.listeners.size,0);departedTick();await f.flush();assert.equal(f.calls.length,beforeUnmount);
f=profileFixture({visible:false});assert.equal(f.timers.size,0);f.tick();assert.equal(f.calls.length,0);f.visible(true);await f.flush();assert.equal(f.calls.length,1);f.unmount();
console.log("PASS customer monitoring refresh: 30-second visible-tab cadence, foreground resume, no overlap, manual/navigation guards, failure recovery and cleanup.");

{
 let time=0,counter=0,subscriber,profile=true,editor=true,reads=0;
 const timers=new Map(),effects=[],drawer={querySelector:()=>null,contains:()=>false};
 const root={querySelector:()=>null,querySelectorAll:()=>[],contains:()=>false,isConnected:true};
 const document={visibilityState:"visible",activeElement:null,querySelector(selector){
  if(selector===".fixture")return root;
  if(selector.startsWith("dialog[open].client-profile"))return profile?drawer:null;
  if(selector.startsWith("dialog[open]:not"))return editor?{}:null;
  if(selector.startsWith("dialog[open],"))return profile||editor?{}:null;
  return null;
 },addEventListener(){},removeEventListener(){}};
 const window={scrollY:0,innerHeight:800,setTimeout(fn,ms){timers.set(++counter,{fn,at:time+ms});return counter;},clearTimeout(id){timers.delete(id);},addEventListener(){},removeEventListener(){}};
 const context={key:"fixture",policy:{module:"clients",dedicated:true},ready:true,enabled:true,busy:false,interval:30000,manual:0,update(){}};
 const bus={},hook={};
 runInNewContext(busJs,{exports:bus});
 runInNewContext(hookJs,{exports:hook,window,document,Date:class extends Date{static now(){return time;}},require(name){
  if(name==="react")return {useContext:()=>context,useRef:value=>({current:value}),useEffect:fn=>effects.push(fn),useLayoutEffect:()=>{}};
  if(name.endsWith("staff-auto-sync"))return {AutoSyncContext:{},appliesCustomerEvent:()=>true};
  if(name.endsWith("customer-updates"))return {subscribeCustomerUpdates(fn){subscriber=fn;return()=>{};}};
  if(name.endsWith("eventBus"))return bus;
  throw Error(name);
 }});
 hook.useStaffListRefresh({root:".fixture",revision:0,navigation:{state:"idle"},revalidator:{state:"idle",revalidate:async()=>{reads++;}}});
 const cleanup=effects.map(fn=>fn()).find(value=>typeof value==="function");
 async function advance(ms){time+=ms;for(let i=0;i<12;i++){await Promise.resolve();for(const [id,timer] of [...timers])if(timer.at<=time&&timers.delete(id))timer.fn();}await Promise.resolve();}
 await advance(30000);await advance(1);assert.equal(reads,0,"Timer cannot interrupt the invoice editor");
 subscriber({customerId:1});await advance(50);assert.equal(reads,0,"Committed event waits for the invoice editor");
 editor=false;await advance(1500);assert.equal(reads,1,"Committed event outranks deferred polling when only the read-only profile remains open");
 await advance(30000);await advance(1);assert.equal(reads,1,"Ordinary polling stays deferred in an open profile");
 profile=false;await advance(1500);assert.equal(reads,2,"Polling resumes after the profile closes");
 cleanup();assert.equal(timers.size,0);
 console.log("PASS committed event refreshes read-only drawer; editors block refresh and timers cannot suppress committed changes");
}


const format=f.values.monitoringDateForTest;
const local=format("2026-11-23 15:58:06");
assert.ok(local.includes("23 Nov 2026")&&local.includes("21:58:06")&&local.endsWith("(Asia/Dhaka)"));
assert.equal(format("2026-11-23T15:58:06Z"),local);
assert.equal(format("2026-11-23T21:58:06+06:00"),local,"Explicit offsets and SQLite UTC timestamps describe the same instant");
assert.ok(format("2026-11-23T19:30:00Z").includes("24 Nov 2026"),"Dhaka midnight rolls over the displayed day");
assert.ok(format("2026-11-23 15:58:06",true).includes("21:58:06"),"Graph and monitoring tables use the same local clock");
assert.equal(format("2026-11-23"),"23-11-2026","Calendar dates remain calendar dates");
assert.equal(f.values.dateForTest("2026-11-23"),"23-11-2026","Customer dates use day-month-year without shifting the calendar day");
assert.equal(format(null),"—");assert.equal(format("invalid"),"—");
const table=props=>renderToStaticMarkup(React.createElement(f.values.TableForTest,props));
const empty=table({headers:["Start","End","Duration","Download","Upload","IP","Status"],rows:[],empty:"No MikroTik/RADIUS session history available."});
assert.ok(empty.includes('role="status"')&&empty.includes("No MikroTik/RADIUS session history available."));
assert.ok(!empty.includes("<table")&&!empty.includes("min-width:600"),"Empty-state text is outside the wide scrolling table");
assert.ok(empty.includes("max-width:100%")&&empty.includes("white-space:normal")&&empty.includes("overflow-wrap:anywhere"));
const populated=table({headers:["Date","Download"],rows:[{id:1,cells:["2026-11-23","2 MB"]}]});
assert.ok(populated.includes("<table")&&populated.includes("overflow-x:auto")&&populated.includes("min-width:600px"),"Recorded rows retain their full scrollable table");
assert.ok(populated.includes("2026-11-23")&&populated.includes("2 MB")&&!populated.includes('role="status"'));
console.log("PASS monitoring presentation: Dhaka UTC/offset agreement, midnight and calendar-date preservation, wrapping empty states and scrollable populated tables.");

const elements=(tree,predicate)=>{
 if(Array.isArray(tree))return tree.flatMap(child=>elements(child,predicate));
 if(!React.isValidElement(tree))return [];
 return [...(predicate(tree)?[tree]:[]),...elements(tree.props.children,predicate)];
};
const navLinks=(fixture,className)=>{
 const nav=elements(fixture.tree,node=>node.type==="nav"&&node.props.className===className);
 assert.equal(nav.length,1);return elements(nav[0],node=>node.type==="a");
};
for(const tab of ["monitoring","usage","devices"]){
 const view=profileFixture({tab,from:"2026-11-01",to:"2026-11-23"});
 const main=navLinks(view,"cp-tabs");
 assert.deepEqual(main.slice(0,3).map(link=>link.props.children),["Service Information","Monitoring","Network & Product Information"],"Monitoring is a single main tab immediately beside Service");
 assert.ok(!main.some(link=>["Usage & Sessions","Connected Devices"].includes(link.props.children)),"Child views must not remain top-level profile entries");
 assert.deepEqual(main.filter(link=>link.props["aria-current"]==="page").map(link=>link.props.children),["Monitoring"],"The Monitoring parent stays active for every legacy child URL");
 const children=navLinks(view,"cp-monitoring-nav");
 assert.deepEqual(children.map(link=>link.props.children),["Overview / Live Traffic","Usage & Sessions","Connected Devices"]);
 assert.equal(children.filter(link=>link.props["aria-current"]==="page").length,1);
 for(const child of children){
  const target=new URL(child.props.href,"https://example.test/customers/7");
  assert.equal(target.searchParams.get("from"),"2026-11-01");assert.equal(target.searchParams.get("to"),"2026-11-23");
  assert.equal(child.props["data-erp-style"],"item:"+child.props["data-menu-key"],"Appearance keys are stable across labels/languages");
 }
 const html=renderToStaticMarkup(view.tree);
 assert.equal((html.match(/>Network Monitoring<\/h2>/g)||[]).length,1,"Every child shares one Monitoring header");
 assert.equal((html.match(/>Refresh Monitoring<\/button>/g)||[]).length,1,"Every child shares one refresh action");
 if(tab==="monitoring"){
  assert.ok(html.includes("PPPoE Traffic Graph")&&html.includes("Monitoring Data Sources")&&html.includes("Monitoring Summary"));
  assert.ok(!html.includes('<h2 class="cp-bar">Session History')&&!html.includes('<h2 class="cp-bar">Connected Devices'),"Overview keeps summaries without duplicate detail tables");
 }else if(tab==="usage"){
  assert.ok(html.includes('<h2 class="cp-bar">Daily Data Usage')&&html.includes('<h2 class="cp-bar">Session History'));
  assert.ok(html.includes("No usage telemetry recorded for this customer.")&&html.includes("No MikroTik/RADIUS session history available."));
  assert.ok(!html.includes("PPPoE Traffic Graph"),"Traffic has its own Overview view and is not duplicated in usage history");
 }else{
  assert.ok(html.includes('<h2 class="cp-bar">Connected Devices')&&html.includes('<h2 class="cp-bar">Device Change History'));
  view.data.devices=[{id:1,hostname:"Test CPE",mac_address:"02:00:00:00:00:01",model:"Recorded model",serial_number:"Recorded serial",status:"online",last_seen_at:stamp(6*60_000)}];
  view.data.deviceHistory=[{id:1,event_type:"Recorded replacement",created_at:"2026-11-23 15:58:06"}];view.render();
  const recorded=renderToStaticMarkup(view.tree);
  assert.ok(recorded.includes("Recorded model")&&recorded.includes("Recorded serial")&&recorded.includes("Recorded replacement"),"Full device details and history survive consolidation");
  assert.ok(recorded.includes("Stale / unverified"),"Moving the device table cannot promote stale stored online data to a live claim");
 }
 if(tab==="usage")assert.ok(elements(view.tree,node=>node.type==="input"&&node.props.name==="tab").some(input=>input.props.value===tab),"Date filtering retains the Usage & Sessions view");
 if(tab==="monitoring"){
  assert.equal(elements(view.tree,node=>node.type==="form"&&node.props.method==="get").length,0,"Live overview is not preceded by historical date filters");
  const diagnostics=elements(view.tree,node=>node.type==="details"&&node.props["data-erp-style"]==="item:customer-monitoring-diagnostics");
  assert.equal(diagnostics.length,1);assert.ok(!diagnostics[0].props.open,"Technical source details are available on demand, collapsed initially");
  assert.ok(html.indexOf("Connectivity Information")<html.indexOf("PPPoE Traffic Graph"),"Compact connection information precedes the traffic graph");
  assert.ok(html.includes('class="cp-usage-summary"'),"Usage periods share a compact responsive grid");
  assert.ok(html.includes('id="customer-profile-monitoring"'),"Roster links can address Monitoring directly");
 }
 let prevented=false;
 children.find(link=>new URL(link.props.href,"https://example.test").searchParams.get("tab")==="usage").props.onClick({preventDefault(){prevented=true;}});
 assert.ok(prevented);assert.equal(view.params().get("tab"),"usage");assert.equal(view.params().get("from"),"2026-11-01");assert.equal(view.params().get("to"),"2026-11-23");
 assert.equal(view.timers.size,1,"Internal navigation replaces the timer instead of adding another");
 view.unmount();
}
console.log("PASS customer Monitoring navigation: one parent, three legacy child views, preserved date filters, single refresh lifecycle, nonduplicated details and complete device history.");

// Rates and session counters share the existing current-session freshness gate.
const monitoringView=profileFixture();
monitoringView.data.customer={id:7,name:"Visible Client",client_code:"C-7",username:"fixture-user",phone:"01700000000",connection_status:"online",connection_checked_at:stamp(10_000),online_since:stamp(10*60_000),connection_session_id:"session-live"};
monitoringView.data.networkObservation={live_pppoe_ip:"192.0.2.7",ip_state:"live"};
monitoringView.data.liveTrafficSamples=[{router_id:1,session_id:"session-live",sampled_at:stamp(30_000),prev_at:stamp(60_000),download_bps:65000,upload_bps:0,download_bytes_total:3*1024*1024,upload_bytes_total:1024*1024}];
monitoringView.render();
let currentHtml=renderToStaticMarkup(monitoringView.tree);
assert.ok(currentHtml.includes("192.0.2.7")&&currentHtml.includes("65.0 Kbps"),"The live address and small measured rates remain readable");
assert.ok(currentHtml.includes("Session downloaded: 3.00 MB")&&currentHtml.includes("Session uploaded: 1.00 MB"));
assert.ok(currentHtml.includes('data-current-rate="upload">0.00 Mbps'),"Measured idle traffic stays zero");
monitoringView.data.networkObservation={live_pppoe_ip:"192.0.2.7",ip_state:"stale"};
monitoringView.data.liveTrafficSamples[0].sampled_at=stamp(10*60_000);
monitoringView.data.liveTrafficSamples[0].prev_at=stamp(11*60_000);
monitoringView.render();currentHtml=renderToStaticMarkup(monitoringView.tree);
assert.ok(!currentHtml.includes("192.0.2.7")&&!currentHtml.includes("Session downloaded: 3.00 MB"),"Retained IP and session counters cannot look current after the sample expires");
assert.ok(currentHtml.includes("Stale accounting")&&currentHtml.includes("Historical / stale"));
for(const [state,label] of [["waiting","Waiting for accounting"],["stale","Stale accounting"],["offline","Session no longer current"],["ambiguous","Multiple active sessions"],["unavailable","Accounting unavailable"]]){
 monitoringView.data.networkObservation={live_pppoe_ip:"192.0.2.7",ip_state:state};monitoringView.render();
 const ipField=elements(monitoringView.tree,node=>node.props["data-erp-style"]==="item:customer-monitoring-ip");assert.equal(ipField.length,1);
 const ipHtml=renderToStaticMarkup(ipField[0]);
 assert.ok(ipHtml.includes(label)&&!ipHtml.includes("192.0.2.7"),"Missing live IP explains its actual "+state+" state without displaying retained addresses");
 if(state!=="waiting")assert.ok(!ipHtml.includes("Waiting for accounting"),"An unavailable or inactive session must not look like an in-progress sample");
}
monitoringView.unmount();
console.log("PASS compact Monitoring: verified subscriber address, adaptive rate units, measured zero and fresh-only session totals.");

// Exercise the real loader around the location-table fallback and the shared
// read-only observation service. No live D1, router or HTTP access is used.
async function loadProfileFixture({tab="monitoring",allowed=true,admin=true,scoped=true}={}){
 const calls=[],observations=[],histories=[],values={};
 const db={prepare(sql){const call={sql,args:[]};calls.push(call);return {bind(...args){call.args=args;return this;},async first(){
  if(sql.includes("SELECT c.id FROM customers c"))return scoped?{id:7}:null;
  if(sql.includes("LEFT JOIN config_options"))throw Error("no such table: config_options");
  if(sql.includes("SELECT c.*,CASE WHEN p.display_on_profile=1 THEN p.name END AS package_name"))return {id:7,name:"Fixture",package_name:"Saved 20 Mbps",speed_mbps:20,package_mikrotik_router_id:3,custom_form_data:"{}"};
  if(sql.includes("SELECT * FROM customers WHERE id"))throw Error("A missing optional location table must not discard the existing package");
  return null;
 },async all(){return {results:[]};},async run(){return {success:true};}};}};
 const staff={staffId:4,role:admin?"admin":"staff"};
 runInNewContext(compiled.outputText,{exports:values,Date,URL,URLSearchParams,Response,console:{error(){}},require(name){
  if(name.endsWith("/enterprise-controls.server"))return {featureEnabled:async()=>false};
  if(name==="react")return {useEffect(){throw Error("Loader must not render");}};
  if(name==="react/jsx-runtime")return jsxRuntime;
  if(name==="react-router"||name.endsWith(".css")||name.startsWith("../components/"))return {};
  if(name==="../lib/auth.server")return {getStaffSession:async()=>staff,hasPermission:(_staff,permission)=>allowed&&permission==="customers.view"};
  if(name==="../lib/customer-branch-scope.server")return {STAFF_CUSTOMER_SCOPE_SQL:"EXISTS (SELECT 1 FROM fixture_scope WHERE staff_id=?)"};
  if(name==="../lib/customer-entry-storage")return {attachEntryValues:async()=>{}};
  if(name==="../lib/customer-entry.server")return {readEntryLayout:async()=>({fields:[]})};
  if(name==="../lib/online-client-monitoring.server")return {
   loadClientNetworkObservations:async(_db,ids,actor,allocations)=>{observations.push({ids,actor,allocations});return {observations:new Map([[7,{live_pppoe_ip:"192.0.2.7",ip_state:"live"}]])};},
   loadClientConnectionHistory:async(_db,ids,actor)=>{histories.push({ids,actor});return new Map([[7,{state:"unknown",lastConnectedAt:null,lastDisconnectedAt:null}]]);},
  };
  if(name==="../lib/display-format")return displayFormat;
  if(name==="../lib/traffic-graph")return traffic;
  if(name==="../lib/pos-sales.server")return {saleScope:async()=>null};
  return {};
 }},{timeout:2000});
 const pending=values.loader({context:{cloudflare:{env:{DB:db}}},params:{customerId:"7"},request:{url:"https://example.invalid/customers/7?tab="+tab+"&from=2026-11-01&to=2026-11-15"}});
 if(!allowed||!scoped){await assert.rejects(pending,error=>error.status===(!allowed?403:404));return {calls,observations,histories};}
 return {data:await pending,calls,observations,histories};
}
const overviewLoader=await loadProfileFixture();
assert.equal(overviewLoader.data.customer.package_name,"Saved 20 Mbps");
assert.equal(overviewLoader.data.customer.package_mikrotik_router_id,3,"Router fallback survives an optional location lookup failure");
assert.equal(overviewLoader.observations.length,1);assert.deepEqual(Array.from(overviewLoader.observations[0].ids),[7]);
assert.equal(overviewLoader.observations[0].allocations,false,"No saved allocation is requested as a live subscriber IP");
assert.equal(overviewLoader.data.networkObservation.live_pppoe_ip,"192.0.2.7");
assert.equal(overviewLoader.data.customer.connection_history.state,"unknown","Optional unavailable history is not converted into Never connected by the loader");
assert.deepEqual(Array.from(overviewLoader.histories[0].ids),[7],"History lookup is limited to the authorized customer");
assert.deepEqual(Array.from(overviewLoader.calls.find(call=>call.sql.includes("FROM bandwidth_usage")).args),[7,null,null,null,null],"Historical URL filters do not hide current overview totals");
const historyLoader=await loadProfileFixture({tab:"usage",admin:false});
assert.equal(historyLoader.observations[0].actor.allBranches,false);assert.equal(historyLoader.observations[0].actor.staffId,4);
assert.equal(historyLoader.histories[0].actor.allBranches,false);assert.equal(historyLoader.histories[0].actor.staffId,4);
assert.deepEqual(Array.from(historyLoader.calls.find(call=>call.sql.includes("FROM bandwidth_usage")).args),[7,"2026-11-01","2026-11-01","2026-11-15","2026-11-15"],"Usage history retains date filters");
assert.equal((await loadProfileFixture({tab:"service"})).observations.length,0,"Other profile views do not add monitoring reads");
const deniedLoader=await loadProfileFixture({allowed:false});assert.equal(deniedLoader.calls.length,0);assert.equal(deniedLoader.observations.length,0);
assert.equal(deniedLoader.histories.length,0,"Denied profile reads cannot retrieve connection history");
assert.equal((await loadProfileFixture({admin:false,scoped:false})).observations.length,0,"Out-of-scope customers never reach the observation service");
assert.equal((await loadProfileFixture({admin:false,scoped:false})).histories.length,0,"Out-of-scope customers never reach the history service");
console.log("PASS profile loader: optional location fallback preserves packages/router, exact authorized customer observation, no allocation substitution and correct history filters.");


// Profile uses the actual shared roster control, not a second switch.
// Customer lifecycle remains informational here, and independent of Internet state.
{
 const view=profileFixture({tab:"service"});
 const history={state:"online",currentSessionStartedAt:stamp(60000)};
 view.data.canInternet=true;view.data.canToggle=true;
 Object.assign(view.data.customer,{id:7,name:"Fixture Client",client_code:"FIX-7",username:"fixture-pppoe",status:"active",billing_status:"active",connection_status:"online",connection_history:history,offline_since:null});
 for(const status of ["active","inactive"]){
  view.data.customer.status=status;view.render();
  const summary=elements(view.tree,node=>node.props.className==="cp-summary");
  assert.equal(summary.length,1);
  const connection=elements(summary[0],node=>node.props.className==="cp-connection-row");
  assert.equal(connection.length,1);
  const controls=elements(connection[0],node=>node.props.presentation==="list"&&node.props.customerId===7);
  assert.equal(controls.length,1,"Use one canonical compact roster connection control");
  const props=controls[0].props;
  assert.equal(props.compact,true);assert.equal(props.allowed,true);
  assert.equal(props.customerName,"Fixture Client");assert.equal(props.customerCode,"FIX-7");
  assert.equal(props.observedStatus,"online");assert.equal(props.connectionHistory,history);
  assert.equal(props.onlineSince,history.currentSessionStartedAt);
  assert.equal(elements(connection[0],node=>node.props.neverLabel!==undefined).length,0,"No duplicate duration below shared control");
  assert.equal(elements(summary[0],node=>node.props.id===7&&node.props.status===status).length,0,"No separate lifecycle mutation control");
  const html=renderToStaticMarkup(summary[0]);
  assert.match(html,/Client Status/);assert.match(html,new RegExp(">"+status+"<","i"));
 }
 view.data.canInternet=false;view.render();
 assert.equal(elements(view.tree,node=>node.props.className==="cp-connection-row").length,0,"Preserve Internet permission gating");
 view.unmount();
 assert.doesNotMatch(code,/CustomerStatusToggle/,"Profile must not import/render redundant lifecycle toggle");
 const profileCss=readFileSync(new URL("../app/styles/client-premium.css",import.meta.url),"utf8");
 assert.doesNotMatch(profileCss,/\.cp-summary\s+div\{|\.cp-summary>div:not\(\.cp-actions\)\s+span\{/,"Profile styles must not override nested shared switch geometry or typography");
 assert.match(code,/\.cp-summary>\.cp-connection-row\{align-items:flex-start;flex-wrap:wrap\}/);
 console.log("PASS profile uses one canonical list ON/OFF, one observed status and duration, read-only lifecycle display, permission gate and isolated CSS");
}
