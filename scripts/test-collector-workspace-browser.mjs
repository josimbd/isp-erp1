// Real CollectorHosts component against isolated browser fixtures; no host, device or production writes.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {spawn,spawnSync,execFileSync} from "node:child_process";
import {build} from "esbuild";
// BEGIN isolated collector navigation readiness helper
function createCollectorNavigationReadiness(send,sessionId,{setTimer=setTimeout,clearTimer=clearTimeout}={}){
 let active=null,closed=false;
 const finish=(state,error)=>{
  if(state.settled)return;
  state.settled=true;clearTimer(state.timer);
  if(active===state)active=null;
  error?state.reject(error):state.resolve(state.navigation);
 };
 const ready=state=>{
  const result=state.navigation;
  if(result&&state.seen.has(JSON.stringify([result.frameId,result.loaderId])))finish(state);
 };
 return {
  onEvent(message){
   const state=active,event=message.params;
   if(!state||message.sessionId!==sessionId||message.method!=="Page.lifecycleEvent"||!event||
      !["DOMContentLoaded","load"].includes(event.name)||typeof event.frameId!=="string"||!event.frameId||
      typeof event.loaderId!=="string"||!event.loaderId)return;
   state.seen.add(JSON.stringify([event.frameId,event.loaderId]));
   if(state.seen.size>64)state.seen.delete(state.seen.values().next().value);
   ready(state);
  },
  navigate(url){
   if(closed||active)return Promise.reject(Error("Collector navigation is unavailable"));
   return new Promise((resolve,reject)=>{
    const state={resolve,reject,navigation:null,seen:new Set(),settled:false,timer:null};
    active=state;
    // One existing 20-second CDP budget covers the response and its lifecycle.
    state.timer=setTimer(()=>finish(state,Error("Collector navigation readiness timed out")),20000);
    Promise.resolve().then(()=>send("Page.navigate",{url})).then(result=>{
     if(state.settled)return;
     if(!result||result.errorText||result.isDownload||typeof result.frameId!=="string"||!result.frameId||
        typeof result.loaderId!=="string"||!result.loaderId){
      finish(state,Error("Collector navigation did not commit a fixture document"));return;
     }
     state.navigation=result;ready(state);
    }).catch(error=>finish(state,error||Error("Collector navigation command failed")));
   });
  },
  dispose(){closed=true;if(active)finish(active,Error("Collector navigation was disposed"))}
 };
}
// END isolated collector navigation readiness helper

// BEGIN bounded collector checkpoint reporter
const collectorCases=["1440-normal","1440-dark","390-normal","390-dark","empty","foreign"];
const collectorPhases=new Set(["navigation","scenario","matrix","master","device","nodes","onboarding","backups","alerts","tabs","matrix-return","empty","foreign","capture"]);
const collectorCheckIds=new Set(["setup","suite",...collectorCases.flatMap(id=>[...collectorPhases].map(phase=>id+"-"+phase))]);
const collectorChecksSent=new Set();let collectorCheckFailures=0,collectorCheckWarning=false;
function reportCollectorCheck(outcome,detail){
 const directory=process.env.STATE_DIRECTORY,sha=process.env.VITE_JUPITERBD_RELEASE_SHA;
 if(directory!=="/var/lib/jupiter-oracle-qa"||!/^[a-f0-9]{40}$/.test(sha||""))return;
 if(!["started","passed","failed"].includes(outcome)||!collectorCheckIds.has(detail)||
    detail.length>120||!/^[A-Za-z0-9_./-]+$/.test(detail))return;
 const key=outcome+":"+detail;
 if(collectorChecksSent.has(key)||collectorChecksSent.size>=48||outcome==="failed"&&collectorCheckFailures>=6)return;
 collectorChecksSent.add(key);if(outcome==="failed")collectorCheckFailures++;
 try{
  execFileSync("/usr/bin/python3",["-I","/usr/local/lib/jupiter-oracle-deploy/events.py",directory,sha,"collector-check",outcome,detail],{timeout:2500,stdio:"ignore"});
 }catch{
  if(!collectorCheckWarning){collectorCheckWarning=true;console.warn("Oracle collector checkpoint unavailable.")}
 }
}
// END bounded collector checkpoint reporter

const fixture=String.raw`
import React from "react";import {createRoot} from "react-dom/client";
import {createMemoryRouter,RouterProvider} from "react-router";
import CollectorHosts,{collectorEvidenceRows,collectorView} from "./app/components/CollectorHosts";
import NetworkConfigBackups from "./app/components/NetworkConfigBackups";
const query=new URLSearchParams(location.search),empty=query.has("empty");
window.requests=[];
let receiverPair="";
const control={enabled:true,version:"v1",primary_node_id:"node-a",backup_node_id:"node-b",failover_enabled:true,offline_after_seconds:180,selected_node_id:"node-a",selection_only:true,automatic_handover_available:false,valid:true};
const nodes=empty?[]:[{id:"node-a",name:"Primary fixture",pop_id:1,enabled:1,enrolled:1,online:1,last_seen_at:"2026-12-02 02:03:00",version:"abc123",capabilities:JSON.stringify(["inspector-snmp-read","start","stop","restart","ping","vault-sync","vault-restore-drill","rotate-logs","clean-cache","instance-create","instance-start","instance-stop"]),targets:JSON.stringify(["collector","messaging-bridge","radius"]),metrics:JSON.stringify({cpu_percent:12.5,ram_percent:33,disk_percent:90,uptime_seconds:300,disk_basis:"selected_data",selected_storage:{observed_at_ms:Date.now(),used_bytes:90,total_bytes:100,threshold_percent:87},service_health:{observed_at_ms:Date.now(),states:{collector:"active","messaging-bridge":"failed"}}})},{id:"node-b",name:"Backup fixture",pop_id:1,enabled:1,enrolled:1,online:0,last_seen_at:null,version:null,capabilities:JSON.stringify(["inspector-snmp-read"]),targets:JSON.stringify(["collector"]),metrics:JSON.stringify({cpu_percent:99,selected_storage:{observed_at_ms:Date.now(),used_bytes:10,total_bytes:100,threshold_percent:90},service_health:{observed_at_ms:Date.now(),states:{collector:"active"}}})}];
let profiles=empty?[]:[{id:7,kind:"router",name:"Fixture router",identity_key:"mikrotik:4",control_kind:"inventory",control_id:4,configured_enabled:true,control_version:null,can_toggle:true,enabled:1,collection_active:true,last_ingest_at:"2026-12-02 02:02:00",edit_href:"/modules/mikrotik?router_id=4",policy:{discovery:false,ping:true,graph:false,monitoring:true}}];
const board=()=>({nodes,actions:[],releases:[],pops:[{id:1,name:"Fixture POP"}],devices:[{id:4,name:"Fixture router",pop_id:1}],vaultDownloads:false,scope:{selected:"fixture-a",options:[{id:"fixture-a",label:"Fixture ISP"}],multiTenant:false},control,health:{enrollment_required:empty,enrolled:nodes.length,online:nodes.filter(n=>n.online).length},reports:{btrc_href:"/btrc",dis_href:"/api/v1/billing/export-btrc-csv?month=2026-12&vat_mode=without_vat"}});
const disk={log_module_enabled:1,local_btrc_disk_log_enabled:1,max_local_log_gb:20,retention_days:1095,retention_mode:"preset",disk_threshold_percent:80,auto_purge_enabled:1,alert_on_server_offline:1};
const alertEvents=[];
const backupBoard={routerHistory:[],available:true,enabled:true,storageReady:true,canProfiles:false,budget:null,vendors:[{key:"fixture_olt",label:"Fixture vendor",family:"olt"}],profiles:[{vendor_key:"fixture_olt",enabled:1,source_kind:"collector",file_format:"text",max_bytes:1048576,adapter_key:"fixture_export",revision:1}],devices:[{id:9,name:"Fixture OLT",vendor:"Fixture vendor",vendor_key:"fixture_olt",canCapture:true}],history:[]};
const automation={alerts:{available:true,enabled:false,threshold_seconds:180,rule_ids:[],revision:0,rules:[{id:11,channel:"telegram",pop_id:1,pop_name:"Fixture POP",branch_id:null,branch_name:null,configured:1}],events:[],checked_every_minutes:5,canManage:true},backups:{available:true,canManage:true,devices:[{family:"device",device_id:9,name:"Fixture OLT",kind:"olt"}],schedules:[],checked_every_minutes:5,requires_verified_capture:true,respect_collection_pause:true}};
window.fetch=async(input,options={})=>{
 const url=new URL(String(input),location.protocol==="file:"?"https://fixture.invalid":location.origin),body=options.body instanceof FormData?Object.fromEntries(options.body):options.body?JSON.parse(options.body):null;
 window.requests.push({path:url.pathname,search:url.search,method:options.method||"GET",body});
 const response=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{"Content-Type":"application/json"}});
 if(url.searchParams.has("isp")&&!["all","fixture-a"].includes(url.searchParams.get("isp")))return response({error:"This ISP is outside the authorized collector scope."},403);
 if(url.pathname==="/api/collector/hosts"){
  if(url.searchParams.get("origins")==="receiver"){
   if(body)receiverPair=body.pair;
   return response({selected:receiverPair,pairs:[{id:"fixture-pair",primary:"https://primary.example.test",standby:"https://standby.example.test"}]});
  }
  if(url.searchParams.get("retention")==="receiver")return response(body||{retention_days:30,max_mib:120,reserve_mib:256});
  if(url.searchParams.get("telemetry")==="ping")return response({family:"ping",rows:[{received_at:"2026-12-11",source:"router:7",event_id:"sample-1",payload:{latency_ms:4}}]});
  if(!body)return response(board());
  if(body.op==="collection-settings"){
   if(Object.keys(body.settings).length!==5)return response({error:"Only saved control fields may be posted"},400);
   if(body.expected!==control.version)return response({error:"Settings changed. Refresh before saving."},409);
   Object.assign(control,body.settings,{version:control.version+"x"});return response({ok:true});
  }
  if(body.op==="collection-device"){
   const p=profiles.find(p=>p.control_id===body.id&&p.control_kind===body.kind);
   if(!p||body.expected!==p.control_version)return response({error:"Device changed. Refresh before saving."},409);
   Object.assign(p,{configured_enabled:body.enabled,control_version:"p1"});return response({ok:true});
  }
  if(body.phase==="challenge")return response({challenge:"fixture-only",rpId:"fixture.invalid",credentialId:"fixture"});
  if(body.phase==="confirm")return response({id:"00000000-0000-4000-8000-000000000001"});
 }
 if(url.pathname==="/api/collector/evidence")return response({master_enabled:control.enabled,profiles:profiles.flatMap(p=>[{...p,collection_active:control.enabled&&p.configured_enabled}, {...p,last_ingest_at:"2026-12-02 02:03:00",collection_active:control.enabled&&p.configured_enabled}])});
 if(url.pathname==="/api/nms"){if(body){if(body.operation!=="save_alert_rule")throw Error("Unexpected NMS operation");return response({success:true,id:1})}return response({success:true,permissions:{manageAlerts:true},alerts:alertEvents})}
 if(url.pathname==="/api/dnsb-collectors"){if(body){Object.assign(disk,body);return response({success:true})}return response({success:true,settings:disk,servers:[]})}
 if(url.pathname==="/api/collector/automation"){
  const view=url.searchParams.get("view"),board=automation[view];if(!board)throw Error("Unexpected automation view");
  if(!body)return response(board);
  if(view==="alerts"&&body.operation==="host-alert-settings"){if(body.revision!==board.revision)return response({error:"Policy changed"},409);Object.assign(board,{enabled:body.enabled,threshold_seconds:body.threshold_seconds,rule_ids:body.rule_ids,revision:board.revision+1});return response({success:true,message:"Host alert policy saved; no delivery attempted."})}
  if(view==="backups"&&body.operation==="backup-schedule"){board.schedules=[{...body,enabled:body.enabled?1:0,revision:body.revision+1,next_due_ms:Date.now()+body.interval_minutes*60000,last_status:null,error_code:null}];return response({success:true,message:"Schedule saved; no capture requested."})}
  throw Error("Unexpected automation mutation");
 }
 if(url.pathname==="/api/backup-settings"){if(body?.intent==="network-request"){backupBoard.history.push({id:"fixture-capture",device_id:9,vendor_key:"fixture_olt",source_kind:"manual",status:"pending",requested_ms:Date.now(),canUpload:true,canCancel:true});return response({success:true,message:"Capture request reserved. Upload an exported file."})}throw Error("Unexpected backup operation")}
 throw Error("Unexpected fixture request: "+url.pathname);
};
window.collectorHelpers={rows:collectorEvidenceRows,view:collectorView};
function Page(){return <CollectorHosts canViewCatalog backups={<NetworkConfigBackups data={backupBoard} autoSchedules/>} setup={<p>Existing host setup fixture</p>} inspector={<p data-testid="inspector">Existing inspector fixture</p>} deviceControls={query.get("controls")==="devices"?<p data-testid="devices">Existing device controls fixture</p>:undefined}/>}
const router=createMemoryRouter([{path:"/network/collector/ubuntu",Component:Page}],{initialEntries:["/network/collector/ubuntu"+location.search]});
createRoot(document.getElementById("root")).render(<RouterProvider router={router}/>);
`;
const bundled=await build({stdin:{contents:fixture,resolveDir:process.cwd(),loader:"tsx"},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'},plugins:[{name:"isolated-collector-fixture",setup(b){b.onResolve({filter:/\/use-ui-language$|\/passkey-browser$/},a=>({path:a.path,namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},a=>({contents:a.path.endsWith("use-ui-language")?'export const useUiLanguage=()=>({t:s=>s,language:"en"})':'export const authenticateBrowserPasskey=async()=>({fixture:true})'}))}}]});
const script=bundled.outputFiles[0].text,css=fs.readFileSync("app/components/collector-workspace.css","utf8")+fs.readFileSync("app/components/network-config-backup.css","utf8");
if(process.env.COLLECTOR_PREVIEW_HTML){const file=path.resolve(process.env.COLLECTOR_PREVIEW_HTML);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Collector workspace — synthetic preview</title><style>body{margin:0;padding:24px;background:#f4f7fa;font-family:Arial,sans-serif}#root{max-width:1400px;margin:auto}@media(max-width:600px){body{padding:12px}}'+css+'</style></head><body class="j-shell" data-theme="normal"><aside style="font:12px Arial;color:#64748b;margin-bottom:16px">Synthetic local preview · no production data or host actions</aside><div id="root"></div><script>'+script.replace(/<\/script/gi,"<\\/script")+'</script></body></html>');console.log("Standalone preview: "+file)}
const server=http.createServer((request,response)=>{
 const url=new URL(request.url,"http://fixture.invalid");
 if(url.pathname==="/app.js"){response.setHeader("Content-Type","text/javascript");response.end(script);return}
 if(url.pathname.startsWith("/api/")){response.writeHead(500);response.end("Fixture leaked an API request");return}
 const dark=url.searchParams.get("theme")==="dark";
 response.setHeader("Content-Type","text/html");response.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Collector workspace — synthetic preview</title><style>body{margin:0;padding:24px;background:'+(dark?'#101c2b':'#f4f7fa')+';font-family:Arial,sans-serif}#root{max-width:1400px;margin:auto}@media(max-width:600px){body{padding:12px}}'+css+'</style></head><body class="j-shell" data-theme="'+(dark?'dark':'normal')+'"><div id="root"></div><script src="/app.js"></script></body></html>');
});
await new Promise(resolve=>server.listen(Number(process.env.COLLECTOR_PREVIEW_PORT)||0,process.env.COLLECTOR_PREVIEW_ONLY?"0.0.0.0":"127.0.0.1",resolve));
const origin="http://127.0.0.1:"+server.address().port;
if(process.env.COLLECTOR_PREVIEW_ONLY){console.log("Collector synthetic preview ready: "+origin+"/network/collector/ubuntu")}else{
// The canonical lane installs a pinned headless shell beside the full Chrome path supplied by Playwright.
const ci=process.env.GITHUB_ACTIONS==="true",explicit=process.env.BROWSER_BIN;
const chromeDir=path.dirname(path.dirname(explicit||"")),revision=/^chromium-(\d+)$/.exec(path.basename(chromeDir))?.[1];
const cache=ci&&revision?path.dirname(chromeDir):process.env.PLAYWRIGHT_BROWSERS_PATH||path.join(os.homedir(),".cache","ms-playwright");
const shellDirs=ci?(revision?["chromium_headless_shell-"+revision]:[]):fs.existsSync(cache)?fs.readdirSync(cache).filter(name=>name.startsWith("chromium_headless_shell-")).sort():[];
const shells=shellDirs.flatMap(name=>["chrome-headless-shell-linux64/chrome-headless-shell","chrome-linux/headless_shell","chrome-headless-shell-win64/chrome-headless-shell.exe"].map(file=>path.join(cache,name,file)));
const candidates=ci?shells:[explicit,...shells,"/usr/bin/chromium","/usr/bin/chromium-browser","/usr/bin/google-chrome"];
const browser=candidates.find(file=>file&&fs.existsSync(file)&&spawnSync(file,["--version"],{encoding:"utf8",timeout:5000}).status===0);
if(!browser){server.closeAllConnections();server.close();throw Error(ci?"Pinned Playwright Chromium headless shell missing from the CI browser cache.":"Set BROWSER_BIN to an installed Chromium browser.")}
const profile=fs.mkdtempSync(path.join(os.tmpdir(),"collector-workspace-"));
console.log("Collector fixture browser:",path.basename(browser));
const proc=spawn(browser,["--headless=new","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--disable-extensions","--disable-background-networking","--remote-debugging-pipe","--user-data-dir="+profile,"about:blank"],{stdio:["ignore","ignore","pipe","pipe","pipe"]});
let seq=0,session,buffer="",navigation,transportError=null,closed=false,stderr="";
proc.stderr.on("data",chunk=>{stderr=(stderr+chunk.toString()).slice(-4096)});
const pending=new Map();
const closedPromise=new Promise(resolve=>proc.once("close",()=>{closed=true;resolve()}));
function broken(error){
 if(transportError)return;
 transportError=Error("Collector Chromium CDP transport ended: "+error.message);
 for(const done of [...pending.values()])done(null,transportError);
}
proc.on("error",broken);
proc.on("exit",(code,signal)=>broken(Error("exit "+code+" / "+signal)));
for(const fd of [3,4])proc.stdio[fd].on("error",broken);
proc.stdio[4].on("data",chunk=>{
 buffer+=chunk.toString();let end;
 while((end=buffer.indexOf("\0"))!==-1){
  let msg;try{msg=JSON.parse(buffer.slice(0,end))}catch(error){broken(error);return}
  buffer=buffer.slice(end+1);
  if(msg.method==="Page.lifecycleEvent")navigation?.onEvent(msg);
  pending.get(msg.id)?.(msg);
 }
});
function call(method,params={},timeout=20000){
 return new Promise((resolve,reject)=>{
  if(transportError)return reject(transportError);
  const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error(method+" timed out"))},timeout);
  pending.set(id,(msg,error)=>{clearTimeout(timer);pending.delete(id);error?reject(error):msg.error?reject(Error(msg.error.message)):resolve(msg.result)});
  proc.stdio[3].write(JSON.stringify({id,method,params,sessionId:session})+"\0",error=>{if(error)broken(error)});
 });
}
async function evaluate(fn,arg){const result=await call("Runtime.evaluate",{expression:"("+fn.toString()+")("+JSON.stringify(arg)+")",returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result.value}
let cases=0,activeCase="setup",activePhase="setup";
try{
 reportCollectorCheck("started","setup");
 const {targetId}=await call("Target.createTarget",{url:"about:blank"});session=(await call("Target.attachToTarget",{targetId,flatten:true})).sessionId;
 navigation=createCollectorNavigationReadiness((method,params)=>call(method,params),session);
 await call("Page.enable");await call("Page.setLifecycleEventsEnabled",{enabled:true});await call("Network.enable");
 await call("Network.setBlockedURLs",{urls:["https://*"]});
 reportCollectorCheck("passed","setup");
 for(const width of [1440,390])for(const theme of ["normal","dark"]){
  await call("Emulation.setDeviceMetricsOverride",{width,height:1000,deviceScaleFactor:1,mobile:width<500});
  activeCase=width+"-"+theme;activePhase="navigation";reportCollectorCheck("started",activeCase+"-navigation");
  await navigation.navigate(origin+"/network/collector/ubuntu?isp=fixture-a&theme="+theme);
  reportCollectorCheck("passed",activeCase+"-navigation");
  activePhase="scenario";reportCollectorCheck("started",activeCase+"-scenario");
  await evaluate(async({width,theme})=>{
   globalThis.__collectorFixturePhase="matrix";
   const one=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)];
   const wait=async(fn,label)=>{for(let i=0;i<200;i++){if(fn())return;await new Promise(resolve=>setTimeout(resolve,25))}throw Error(label)};
   const check=(ok,label)=>{if(!ok)throw Error(label)};
   await wait(()=>one('[data-menu-key="collector-master-polling"]')&&one("[data-device-key]")&&one('[data-menu-key="collector-device-toggle-inventory"]'),"Matrix did not load");
   const telemetry=one('[data-section-key="collector-local-telemetry"]');
   telemetry.querySelector("button").click();
   await wait(()=>telemetry.textContent.includes("router:7"),"Local telemetry sample missing");
   for(const format of ["csv","json"]) {
    check(!!telemetry.querySelector('a[href$="format='+format+'"]'),"Telemetry export link missing");
   }
   check(all(".cw-stat").length===4,"Four summary cards missing");
   check(all(".cw-rail nav a").length===8,"Expected eight workspace menus");
   check(all('.cw-rail nav [data-menu-key="collector-view-sync"]').length===1,"Expected one scoped Sync Logs entry");
   check(all("[data-device-key]").length===1,"Verified duplicate source row was not deduplicated");
   check(one('[data-section-key="collector-summary-isps"] strong').textContent==="1","Cross-ISP count fabricated");
   check(one('[data-section-key="collector-scope-note"]').textContent.includes("Fixture ISP"),"Scope label absent");
   check(all(".cw-rail nav a").every(a=>new URL(a.href).searchParams.get("isp")==="fixture-a"),"Tab navigation dropped ISP scope");
   check(one('[data-menu-key="collector-device-edit"]').getAttribute("href")==="/modules/mikrotik?router_id=4","Existing edit destination lost");
   check(document.documentElement.scrollWidth<=window.innerWidth+1,"Viewport horizontal overflow");
   if(width>1000)check(Math.round(one(".cw-rail").getBoundingClientRect().width)===220,"Desktop rail is not 220px");
   const paper=getComputedStyle(one(".cw-panel")).backgroundColor;check(theme==="dark"?paper!=="rgb(255, 255, 255)":paper==="rgb(255, 255, 255)","Theme surface not applied");
   globalThis.__collectorFixturePhase="master";
   one('[data-menu-key="collector-master-polling"]').click();await wait(()=>one('[data-menu-key="collector-master-polling"]')?.getAttribute("aria-checked")==="false"&&one('[data-menu-key="collector-device-toggle-inventory"]')&&!one('[data-menu-key="collector-device-toggle-inventory"]').disabled,"Master polling did not pause");
   const master=window.requests.filter(r=>r.body?.op==="collection-settings").at(-1);
   check(master.body.expected==="v1"&&master.body.isp==="fixture-a"&&master.body.settings.primary_node_id==="node-a","Master update lost CAS, scope or node preferences");
   check(one('[data-menu-key="collector-device-toggle-inventory"]').getAttribute("aria-checked")==="true","ISP pause erased device preference");
   globalThis.__collectorFixturePhase="device";
   one('[data-menu-key="collector-device-toggle-inventory"]').click();await wait(()=>one('[data-menu-key="collector-device-toggle-inventory"]')?.getAttribute("aria-checked")==="false","Device pause did not save");
   const device=window.requests.filter(r=>r.body?.op==="collection-device").at(-1);
   check(device.body.id===4&&device.body.kind==="inventory"&&device.body.enabled===false&&device.body.expected===null&&!('policy'in device.body),"Device toggle rewrote feature policy or lost identity");
   globalThis.__collectorFixturePhase="nodes";
   one('[data-menu-key="collector-view-nodes"]').click();await wait(()=>one('[data-section-key="collector-failover"]'),"Nodes tab failed");
   await wait(()=>one('[data-section-key="collector-receiver-origins"] select'),"Receiver origins missing");
   one('[data-section-key="collector-receiver-origins"] select').value="fixture-pair";
   one('[data-section-key="collector-receiver-origins"] button').click();
   await wait(()=>window.requests.some(r=>r.search==="?origins=receiver"&&r.method==="POST"&&r.body?.pair==="fixture-pair"),"Receiver pair save missing");
   check(all('.cw-table-scroll tbody tr').length===2,"Node list missing");
   one('[data-field-key="collector-selected-node"] select').value="node-a";one('[data-field-key="collector-selected-node"] select').dispatchEvent(new Event("change",{bubbles:true}));
   await wait(()=>one(".cw-health dd"),"Host metrics missing");check(one(".cw-health dd").textContent==="12.5%","Host metric was fabricated or lost");
   check(one('[data-field-key="collector-selected-storage"]').textContent.includes("90 / 100"),"Selected volume observation missing");
   check(one('[data-field-key="collector-selected-storage"]').textContent.includes("87%")&&one('[data-field-key="collector-selected-storage"]').textContent.includes("At or above threshold"),"Configured storage threshold not reflected");
   check(one('[data-field-key="collector-selected-storage"]').textContent.includes("cleanup is not verified"),"Capacity was presented as cleanup proof");
   check(one('[data-field-key="collector-service-state-collector"]').textContent==="Running"&&one('[data-field-key="collector-service-state-messaging-bridge"]').textContent==="Failed","Observed service states missing");
   one('[data-field-key="collector-selected-node"] select').value="node-b";one('[data-field-key="collector-selected-node"] select').dispatchEvent(new Event("change",{bubbles:true}));
   await wait(()=>one('[data-field-key="collector-selected-storage"]')?.textContent.includes("Not reported"),"Offline evidence should be unknown");
   check(one('[data-field-key="collector-service-state-collector"]').textContent==="Unknown","Offline service state must not look live");
   check(all(".cw-service button").length===0,"Offline controls must be unavailable");
   one('[data-field-key="collector-selected-node"] select').value="node-a";one('[data-field-key="collector-selected-node"] select').dispatchEvent(new Event("change",{bubbles:true}));
   await wait(()=>one('[data-field-key="collector-service-state-collector"]')?.textContent==="Running","Online host did not recover current evidence");
   all(".cw-service button").find(b=>b.textContent==="Restart").click();await wait(()=>window.requests.some(r=>r.body?.op==="restart"&&r.body.phase==="confirm"),"Existing passkey host action did not run");
   globalThis.__collectorFixturePhase="onboarding";
   one('[data-menu-key="collector-view-onboarding"]').click();await wait(()=>one('[data-section-key="collector-enrollment"]'),"Onboarding tab failed");
   check(one('[data-section-key="collector-enrollment"]').textContent.includes("pending until"),"Enrollment falsely implies connected host");
   check(one('[name="pairing"]')&&one('[name="pop"]'),"Pairing/POP workflow lost");
   globalThis.__collectorFixturePhase="backups";
   one('[data-menu-key="collector-view-backups"]').click();await wait(()=>one('[data-menu-key="backup.schedule.device"]'),"Automatic backup settings did not load");
   one('[data-menu-key="backup.schedule.device"]').value="device:9";one('[data-menu-key="backup.schedule.device"]').dispatchEvent(new Event("change",{bubbles:true}));
   await wait(()=>one('[data-menu-key="backup.schedule.interval"]'),"Schedule fields did not render");
   check(!one('[data-section-key="collector-backup-schedules"] input[name="enabled"]').checked,"New schedule must start OFF");
   check(one('[data-menu-key="backup.schedule.interval"]').value==="1440","Daily schedule default lost");
   check(document.documentElement.scrollWidth<=window.innerWidth+1,"Overflow in backups");
   globalThis.__collectorFixturePhase="alerts";
   one('[data-menu-key="collector-view-alerts"]').click();await wait(()=>one('[data-menu-key="collector.host-alert.enabled"]'),"Host offline settings did not load");
   check(!one('[data-menu-key="collector.host-alert.enabled"]').checked,"Host alerts must start OFF");
   check(window.requests.some(r=>r.path==="/api/collector/automation"&&r.search.includes("view=alerts")&&r.search.includes("isp=fixture-a")),"Host alert request dropped authorized ISP scope");
   check(!window.requests.some(r=>r.body?.operation==="host-alert-settings"||r.body?.operation==="backup-schedule"),"Reading settings caused automation mutation");
   globalThis.__collectorFixturePhase="tabs";
   one('[data-menu-key="collector-view-retention"]').click();
   const receiverPanel='[data-section-key="collector-receiver-retention"]';
   await wait(()=>one(receiverPanel+" button"),"Receiver policy controls missing");
   one(receiverPanel+" button").click();
   await wait(()=>one(receiverPanel+" form"),"Receiver retention did not load");
   check(one(receiverPanel+' input[type="number"]').value==="30","Receiver policy default mismatch");
   one(receiverPanel+" form").requestSubmit();
   await wait(()=>window.requests.some(r=>r.search.includes("retention=receiver")&&r.method==="POST"&&r.body?.max_mib===120),"Receiver policy save missing");
   one('[data-menu-key="collector-view-inspector"]').click();
   await wait(()=>one('[data-menu-key="collector-view-inspector"]').getAttribute("aria-current")==="page","Inspector navigation failed");
   check(document.documentElement.scrollWidth<=window.innerWidth+1,"Inspector overflow");
   check(one('[data-section-key="collector-action-log"]').textContent.includes("No recorded host actions"),"Empty action evidence was fabricated");
   check(one('[data-section-key="collector-report-links"] a[href^="/api/v1/billing/export-btrc-csv"]'),"DIS export missing");
   check(!window.requests.some(r=>r.path.includes("/deploy")||r.path.includes("/payment")),"Unrelated remote action");
   globalThis.__collectorFixturePhase="matrix-return";
   one('[data-menu-key="collector-view-matrix"]').click();await wait(()=>one('[data-device-key]'),"Matrix return failed");
   return true;
  },{width,theme});
  reportCollectorCheck("passed",activeCase+"-scenario");cases++;
  activePhase="capture";
  if(process.env.COLLECTOR_PREVIEW_DIR){
   fs.mkdirSync(process.env.COLLECTOR_PREVIEW_DIR,{recursive:true});
   const screenshot=await call("Page.captureScreenshot",{format:"png",captureBeyondViewport:true});fs.writeFileSync(path.join(process.env.COLLECTOR_PREVIEW_DIR,`collector-${width}-${theme}.png`),Buffer.from(screenshot.data,"base64"));
   await evaluate(async()=>{
    const wait=async(fn)=>{for(let i=0;i<200;i++){if(fn())return;await new Promise(r=>setTimeout(r,25))}throw Error("Selected storage preview unavailable")};
    document.querySelector('[data-menu-key="collector-view-nodes"]').click();
    await wait(()=>document.querySelector('[data-field-key="collector-selected-node"] select'));
    const select=document.querySelector('[data-field-key="collector-selected-node"] select');
    select.value="node-a";select.dispatchEvent(new Event("change",{bubbles:true}));
    await wait(()=>document.querySelector('[data-field-key="collector-selected-storage"]')?.textContent.includes("90 / 100"));
   });
   const nodesShot=await call("Page.captureScreenshot",{format:"png",captureBeyondViewport:true});
   fs.writeFileSync(path.join(process.env.COLLECTOR_PREVIEW_DIR,`collector-nodes-${width}-${theme}.png`),Buffer.from(nodesShot.data,"base64"));
  }
 }
 for(const [query,label] of [["?empty=1&view=nodes","empty"],["?isp=foreign","foreign"]]){
  activeCase=label;activePhase="navigation";reportCollectorCheck("started",activeCase+"-navigation");
  await navigation.navigate(origin+"/network/collector/ubuntu"+query);
  reportCollectorCheck("passed",activeCase+"-navigation");
  activePhase="scenario";reportCollectorCheck("started",activeCase+"-scenario");
  await evaluate(async(label)=>{globalThis.__collectorFixturePhase=label;const wait=async(fn)=>{for(let i=0;i<200;i++){if(fn())return;await new Promise(r=>setTimeout(r,25))}throw Error("Scenario did not load: "+label)};
   if(label==="empty"){await wait(()=>document.body.textContent.includes("No collector node is enrolled"));if(!document.querySelector('.cw-empty a[href*="view=onboarding"]'))throw Error("Missing actionable enrollment link");if(document.querySelector('[data-section-key="collector-summary-nodes"] strong').textContent!=="0")throw Error("Empty node count not zero")}
   else{await wait(()=>document.querySelector('[role="alert"]'));if(document.querySelector('[data-device-key]')||document.querySelector('[data-menu-key="collector-master-polling"]'))throw Error("Foreign ISP exposed controls");if(!document.querySelector('[role="alert"]').textContent.includes("outside"))throw Error("Wrong foreign-scope error")}
  },label);reportCollectorCheck("passed",activeCase+"-scenario");cases++;
 }
 if(transportError)throw transportError;
 console.log(`PASS Collector browser: ${cases} scenarios; desktop/mobile Normal/Dark, 220px rail, eight tabs, scoped totals, identity dedup, CAS master/device toggles, passkey service action, automation OFF defaults/scope, pending enrollment, empty/foreign scope and exports.`);
 console.log("Synthetic preview: "+origin+"/network/collector/ubuntu");
 }catch(error){
  if(activePhase==="scenario"){
   // Read only a fixed test phase on failure; never forward exceptions or DOM.
   try{
    const marker=await call("Runtime.evaluate",{expression:"globalThis.__collectorFixturePhase",returnByValue:true},1000);
    if(!marker.exceptionDetails&&collectorPhases.has(marker.result?.value))activePhase=marker.result.value;
   }catch{}
  }
  reportCollectorCheck("failed",activeCase==="setup"?"setup":activeCase+"-"+activePhase);
  if(transportError&&stderr)console.error("Collector Chromium stderr (tail):",stderr);
  throw error;
 }finally{
 navigation?.dispose();
 if(!closed){
  const force=setTimeout(()=>proc.kill(),4000);
  try{await call("Browser.close",{},1500).catch(()=>{});await closedPromise}finally{clearTimeout(force)}
 }
 fs.rmSync(profile,{recursive:true,force:true,maxRetries:12,retryDelay:150});
 if(!process.env.COLLECTOR_PREVIEW_PORT){server.closeAllConnections();server.close()}
}
reportCollectorCheck("passed","suite");

}
