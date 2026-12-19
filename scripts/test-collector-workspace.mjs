// SSR and real loader checks, isolated from production, complement the Chromium interaction suite.
import assert from "node:assert/strict";
import {build} from "esbuild";
import {createRequire,Module} from "node:module";
import path from "node:path";
const require=createRequire(import.meta.url),React=require("react"),{renderToStaticMarkup}=require("react-dom/server"),{MemoryRouter}=require("react-router");
function evaluate(source,name){const mod=new Module(path.resolve(name));mod.filename=path.resolve(name);mod.paths=Module._nodeModulePaths(process.cwd());mod._compile(source,mod.filename);return mod.exports}
const built=await build({stdin:{contents:'export {default as CollectorHosts,collectorEvidenceRows,collectorView,CollectorDiskForm} from "./app/components/CollectorHosts"; export {default as NetworkConfigBackups} from "./app/components/NetworkConfigBackups"; export {default as CollectorHostAlerts} from "./app/components/CollectorHostAlerts"; export {default as NetworkBackupSchedules} from "./app/components/NetworkBackupSchedules";',loader:"tsx",resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"cjs",packages:"external",jsx:"automatic",loader:{".css":"empty"},plugins:[{name:"ui-fixture",setup(b){b.onResolve({filter:/\/use-ui-language$|\/CollectorAutomation$/},a=>({path:a.path,namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},a=>({contents:a.path.endsWith("CollectorAutomation")?'export const useCollectorAutomation=(view,isp)=>{globalThis.__collectorAutomationScope=isp;return {data:globalThis.__collectorAutomationSsr?.[view]??null,error:"",notice:"",busy:false,save(){throw Error("SSR must not save")}}};':'export const useUiLanguage=()=>({language:"en",t:s=>s});'}))}}]});
const ui=evaluate(built.outputFiles[0].text,"collector-ssr-fixture.cjs");
const render=(element,search="")=>renderToStaticMarkup(React.createElement(MemoryRouter,{initialEntries:["/network/collector/ubuntu"+search]},element));
for(const view of ["matrix","nodes","onboarding","backups","alerts","retention","inspector"]){
 const html=render(React.createElement(ui.CollectorHosts,{canViewCatalog:true,backupUnavailable:"Network configuration backups are off.",backups:React.createElement(ui.NetworkConfigBackups,{data:{available:false,message:"Network configuration backups are off."}})}),"?isp=fixture-a&view="+view);
 assert.equal((html.match(/data-menu-key="collector-view-/g)||[]).length,7,"One complete navigation rail");
 assert.equal((html.match(/class="cw-stat cw-stat-/g)||[]).length,4,"Four evidence summaries");
 const menus=[...html.matchAll(/<a\b[^>]*data-menu-key="collector-view-[^"]+"[^>]*>/g)].map(x=>x[0].match(/href="([^"]+)"/)[1].replaceAll("&amp;","&"));
 assert.equal(menus.length,7);assert.ok(menus.every(href=>new URL(href,"https://fixture.invalid").searchParams.get("isp")==="fixture-a"),"Scope retained across sections");
 assert.ok(html.includes(`data-menu-key="collector-view-${view}" aria-current="page"`),"Active section has accessible state");
 assert.ok(!html.includes('data-menu-key="collector-master-polling"'),"Unloaded data does not authorize a master switch");
 assert.ok(!html.includes('data-device-key='),"Unloaded data does not fabricate devices");
 if(view==="backups")assert.match(html,/Network configuration backups are off\./,"Real backup prerequisite state is embedded");
 if(view==="onboarding"){assert.match(html,/Enrollment remains pending/);assert.match(html,/One-Click ISP Collector Setup/)}
}
const qaUnavailable=render(React.createElement(ui.CollectorHosts,{canViewDevelopmentQa:true,developmentQaReceipt:null}),"?view=inspector&controls=qa-receipt");
assert.match(qaUnavailable,/No verified development receipt is available/);
assert.match(qaUnavailable,/This does not qualify a release/);
const typedReceipt={candidate:"f".repeat(40),attempt:2,lane:"development-only",observedAt:"2026-12-18T00:00:00.000Z",
 plan:{mode:"module",baseSha:"b".repeat(40),module:"billing-date-modes"},
 checks:[{id:"billing-date-modes",label:"Billing date modes",status:"Reused Evidence",evidenceAttempt:1}]};
const qaVisible=render(React.createElement(ui.CollectorHosts,{canViewDevelopmentQa:true,developmentQaReceipt:typedReceipt}),"?view=inspector&controls=qa-receipt");
assert.match(qaVisible,/Module QA/);assert.match(qaVisible,/Base commit/);assert.match(qaVisible,/does not start jobs/);
assert.match(qaVisible,/Reused Evidence/);assert.match(qaVisible,/Original attempt/);
assert.doesNotMatch(render(React.createElement(ui.CollectorHosts,{canViewDevelopmentQa:false,developmentQaReceipt:typedReceipt}),"?view=inspector&controls=qa-receipt"),/Reused Evidence/);
const error=render(React.createElement(ui.CollectorHosts,{error:"This ISP is outside the authenticated installation."}),"?isp=foreign");
assert.match(error,/role="alert"/);assert.match(error,/outside the authenticated installation/);assert.ok(!error.includes('data-device-key='));
for(const [view,key,hiddenPath] of [["matrix","collector-ip-management","/network/ip-management"],["nodes","collector-upstream-failover","/settings/upstream-failover"]]){
 const allowed=render(React.createElement(ui.CollectorHosts,{contextualLinks:{ip:true,upstream:true}}),"?view="+view);
 assert.ok(allowed.includes('data-menu-key="'+key+'"'),"Authorized contextual destination is discoverable");
 for(const props of [{contextualLinks:{ip:false,upstream:false}},{contextualLinks:{ip:true,upstream:true},hiddenMenuPaths:[hiddenPath]}]){
  const hidden=render(React.createElement(ui.CollectorHosts,props),"?view="+view);
  assert.ok(!hidden.includes('data-menu-key="'+key+'"'),"Contextual links respect permission and published visibility");
 }
}
const disk={log_module_enabled:1,local_btrc_disk_log_enabled:1,max_local_log_gb:27,retention_days:1095,retention_mode:"preset",disk_threshold_percent:83,auto_purge_enabled:0,alert_on_server_offline:1};
const on=render(React.createElement(ui.CollectorDiskForm,{initial:disk,saved(){}}));
assert.match(on,/name="max_local_log_gb"[^>]*value="27"/);assert.match(on,/<option value="1095" selected="">/);assert.match(on,/value="83"/);assert.match(on,/data-menu-key="archive-retention"/);
assert.doesNotMatch(on,/name="auto_purge_enabled"[^>]*checked/);
const off=render(React.createElement(ui.CollectorDiskForm,{initial:{...disk,local_btrc_disk_log_enabled:0},saved(){}}));
assert.doesNotMatch(off,/name="max_local_log_gb"/);assert.doesNotMatch(off,/data-menu-key="archive-retention"/);assert.match(off,/Save retention settings/);
globalThis.__collectorAutomationSsr={alerts:{available:true,enabled:false,threshold_seconds:180,rule_ids:[],revision:0,rules:[{id:11,channel:"telegram",pop_name:"Fixture POP",configured:1}],events:[]},backups:{available:true,canManage:true,devices:[],schedules:[]}};
const hostAlerts=render(React.createElement(ui.CollectorHostAlerts,{isp:"fixture-a"}));
assert.equal(globalThis.__collectorAutomationScope,"fixture-a","Host automation retains authenticated scope");
assert.match(hostAlerts,/data-menu-key="collector.host-alert.enabled"/);assert.doesNotMatch(hostAlerts,/data-menu-key="collector.host-alert.enabled"[^>]*checked/);
assert.match(hostAlerts,/name="threshold"[^>]*value="3"/);assert.match(hostAlerts,/telegram #11/);
const schedules=render(React.createElement(ui.NetworkBackupSchedules,{isp:"fixture-a"}));
assert.match(schedules,/Schedules start OFF/);assert.match(schedules,/No verified automatic capture adapter is ready/);assert.doesNotMatch(schedules,/data-menu-key="backup.schedule.save"/);
globalThis.__collectorAutomationSsr={alerts:{available:false,message:"Collector automation migration is unavailable."},backups:{available:false,message:"Automatic device backup is off or its migration is unavailable."}};
for(const component of [ui.CollectorHostAlerts,ui.NetworkBackupSchedules]){const unavailable=render(React.createElement(component));assert.match(unavailable,/migration is unavailable/);assert.doesNotMatch(unavailable,/name="enabled"/)}
delete globalThis.__collectorAutomationSsr;delete globalThis.__collectorAutomationScope;
assert.equal(ui.collectorView(new URLSearchParams("controls=devices")),"inspector");assert.equal(ui.collectorView(new URLSearchParams("controls=inspector")),"inspector");assert.equal(ui.collectorView(new URLSearchParams("view=unknown")),"matrix");
const row={id:1,kind:"router",name:"jos-erp-telemetry-heartbeat",collection_active:true,last_ingest_at:"2026-12-01 01:00:00",identity_key:"mikrotik:7",control_kind:"inventory",control_id:7};
const rows=ui.collectorEvidenceRows([row,{...row,last_ingest_at:"2026-12-02 01:00:00"},{...row,id:2,identity_key:"mikrotik:8",control_id:8},{...row,id:3,kind:"collector",control_kind:"collector",control_id:3}]);
assert.equal(rows.length,3,"Only verified same-control identity may deduplicate");assert.equal(rows[0].source_count,2);assert.equal(rows[0].last_ingest_at,"2026-12-02 01:00:00");assert.ok(rows.some(r=>r.control_id===8),"Same label must not hide a distinct device");
let reads=0,qaReads=0,actor={staffId:1,role:"super_admin"},inventoryError=null;
globalThis.__collectorLoaderFixture={staff:()=>{if(!actor)throw new Response("Unauthorized",{status:401});return actor},context:async()=>{reads++;if(inventoryError)throw inventoryError;return{grant:()=>true,disabled:[]}},devices:async()=>({devices:[],vendors:[],canAdd:[]}),inspector:async()=>({devices:[],grant:()=>true,disabled:[]}),backup:async()=>{reads++;return{available:false,message:"Backup disabled"}},tenant:()=>"fixture-a",owner:staff=>staff.role==="super_admin",qa:async()=>{qaReads++;return null}};
const loaderBuild=await build({stdin:{contents:'export {loader} from "./app/routes/network-ubuntu-collector";',resolveDir:process.cwd(),loader:"tsx"},bundle:true,write:false,platform:"node",format:"cjs",packages:"external",jsx:"automatic",loader:{".css":"empty"},plugins:[{name:"loader-fixture",setup(b){b.onResolve({filter:/^(?:\.\/network-devices|\.\/network-olt-switch|\.\.\/components\/)/},a=>({path:a.path,namespace:"ui-stub"}));b.onLoad({filter:/.*/,namespace:"ui-stub"},()=>({contents:"export default ()=>null;export const DeviceWorkspace=()=>null,OltSwitchInspector=()=>null;"}));b.onResolve({filter:/\.server$/},a=>a.path.endsWith("collector-policy.server")?undefined:({path:a.path,namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},a=>({contents:({"../lib/device-workspace.server":'export const deviceContext=(...a)=>globalThis.__collectorLoaderFixture.context(...a),deviceInventory=(...a)=>globalThis.__collectorLoaderFixture.devices(...a);',"../lib/olt-switch-inventory.server":'export const inventory=(...a)=>globalThis.__collectorLoaderFixture.inspector(...a);',"../lib/collector-profiles.server":'export const requireCollectorOperator=(...a)=>globalThis.__collectorLoaderFixture.staff(...a),canManageCollector=()=>true;',"../lib/installation-identity.server":'export const installationTenant=()=>globalThis.__collectorLoaderFixture.tenant();',"../lib/auth.server":'export const hasPermission=()=>true;',"../lib/upstream-failover.server":'export const upstreamAdmin=()=>Promise.resolve({});',"../lib/master-settings-access.server":'export const platformSettingsOwner=(_env,actor)=>globalThis.__collectorLoaderFixture.owner(actor);',"../lib/collector-telemetry.server":'export const readCollectorDevelopmentQaReceipt=()=>globalThis.__collectorLoaderFixture.qa();',"../lib/network-config-backup.server":'export const networkBackupBoard=(...a)=>globalThis.__collectorLoaderFixture.backup(...a);'}[a.path]??'export const unused=()=>{};')}))}}]});
const {loader}=evaluate(loaderBuild.outputFiles[0].text,"collector-loader-fixture.cjs");
const call=search=>loader({request:new Request("https://fixture.invalid/network/collector/ubuntu"+search),context:{cloudflare:{env:{}}}});
assert.equal((await call("?isp=fixture-a")).panel,null);
const qaPath="?view=inspector&controls=qa-receipt";
assert.equal(qaReads,0,"Ordinary Collector views must not fetch private QA receipts");
actor={staffId:2,role:"admin"};
await assert.rejects(call(qaPath),error=>error instanceof Response&&error.status===403);
actor={staffId:1,role:"super_admin"};
await assert.rejects(call(qaPath+"&isp=foreign"),error=>error instanceof Response&&error.status===403);
assert.equal(qaReads,0,"Tenant or foreign scope cannot read QA evidence");
assert.equal((await call(qaPath+"&isp=fixture-a")).data.qaReceipt,null);
assert.equal(qaReads,1,"Authorized owner fetches only upon opening evidence view");
await assert.rejects(call("?isp=foreign&controls=devices"),error=>error instanceof Response&&error.status===403);assert.equal(reads,0,"Foreign scope rejected before inventory access");
actor=null;await assert.rejects(call("?controls=devices"),error=>error.status===401);assert.equal(reads,0,"Login enforced before inventory access");actor={staffId:1,role:"super_admin"};
const devices=await call("?controls=devices&isp=fixture-a");assert.ok(devices.devices);assert.equal(devices.panel,"devices");
const inspected=await call("?view=inspector&isp=fixture-a");assert.ok(inspected.inspector,"New inspector tab preserves existing authorized inspector");
const backup=await call("?view=backups&isp=fixture-a");assert.equal(backup.networkBackups.available,false,"Canonical backup board is reused");
inventoryError=new Response("Forbidden",{status:403});assert.match((await call("?controls=devices")).error,/unavailable/);
inventoryError=new Response("Backend unavailable",{status:503});await assert.rejects(call("?controls=devices"),error=>error.status===503);
delete globalThis.__collectorLoaderFixture;
console.log("PASS Collector SSR and loader: seven sections; scoped links; four unknown-aware cards; permission/published contextual visibility; actual backup prerequisite; automation OFF defaults/scope/unavailable states; retention defaults/strict OFF; verified identity dedup; legacy aliases; authenticated tenant isolation; 403/503 handling.");
