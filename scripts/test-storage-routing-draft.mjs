import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
const exports={};
const compiled=ts.transpileModule(readFileSync("app/lib/storage-routing-draft.server.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
assert.deepEqual(compiled.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error),[]);
runInNewContext(compiled.outputText,{exports,require:id=>{
 if(id==="./installation-identity.server")return {installationTenant:async env=>{if(!env.tenant)throw Error("Installation unavailable");return env.tenant;}};
 throw Error("Unexpected dependency: "+id);
},crypto,Request,Response,URL,AbortSignal,TextDecoder,TextEncoder});
const {defaultStorageRoutingDraft,parseStorageRoutingRules,destinationAllowed,loadStorageRoutingDraft,saveStorageRoutingDraft,parseStorageRoutingRequest,parseStorageProviderProfiles,providerDestinations}=exports;
const json=v=>JSON.parse(JSON.stringify(v));
const catalog=[{id:"cf:d1",label:"D1",kind:"cloudflare",online:null},{id:"cf:r2",label:"R2",kind:"cloudflare",online:null},{id:"collector:node-1",label:"Node",kind:"collector",online:true},{id:"log:node-2",label:"Log",kind:"log",online:false}];
const fresh=()=>defaultStorageRoutingDraft().rules;
let r=fresh();assert.deepEqual(json(parseStorageRoutingRules(r,catalog)),json(r));
r.ping={enabled:true,mode:"failover",destinations:["collector:node-1","cf:d1"]};
r.graph={enabled:true,mode:"mirror",destinations:["cf:r2","collector:node-1"]};
r.btrc={enabled:true,mode:"mirror",destinations:["log:node-2"]};
assert.deepEqual(json(parseStorageRoutingRules(r,catalog)),json(r));
assert.equal(destinationAllowed("ping",catalog[3]),false);
for(const bad of [
 {...fresh(),ping:{enabled:true,mode:"failover",destinations:[]}},
 {...fresh(),ping:{enabled:true,mode:"mirror",destinations:["cf:d1","cf:d1"]}},
 {...fresh(),ping:{enabled:true,mode:"mirror",destinations:["collector:other-tenant"]}},
 {...fresh(),ping:{enabled:true,mode:"mirror",destinations:["log:node-2"]}},
 {...fresh(),ping:{enabled:true,mode:"mirror",destinations:["https://example.test"]}},
 {...fresh(),ping:{enabled:1,mode:"mirror",destinations:["cf:d1"]}},
 {...fresh(),ping:{enabled:true,mode:"unknown",destinations:["cf:d1"]}},
 {...fresh(),billing:{enabled:false,mode:"mirror",destinations:[]}},
])assert.throws(()=>parseStorageRoutingRules(bad,catalog));
console.log("Storage routing draft validation PASS");

const sql=new DatabaseSync(":memory:");
sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
CREATE TABLE collector_hosts(tenant_id TEXT,id TEXT,name TEXT,enabled INTEGER,token_hash TEXT,last_seen_at TEXT);
CREATE TABLE tenant_log_servers(tenant_id TEXT,id TEXT,server_name TEXT,pairing_token_digest TEXT,status TEXT,last_heartbeat_at TEXT);
CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
INSERT INTO collector_hosts VALUES('isp-a','node-a','Node A',1,'fixture',CURRENT_TIMESTAMP),('isp-b','node-b','Node B',1,'fixture',CURRENT_TIMESTAMP);
INSERT INTO tenant_log_servers VALUES('isp-a','log-a','Log A','fixture','online',CURRENT_TIMESTAMP);
`);
const db={prepare(query){const statement=sql.prepare(query);let args=[];return{bind(...values){args=values;return this;},async first(){return statement.get(...args)??null;},async all(){return {results:statement.all(...args)};},async run(){const result=statement.run(...args);return {success:true,meta:{changes:Number(result.changes)}};}};},async batch(items){sql.exec("BEGIN");try{const results=[];for(const item of items)results.push(await item.run());sql.exec("COMMIT");return results;}catch(error){sql.exec("ROLLBACK");throw error;}}};
const env={DB:db,tenant:"isp-a"};
const initial=await loadStorageRoutingDraft(env);
assert.equal(initial.applied,false);assert.equal(initial.draft.revision,null);
assert.ok(initial.destinations.some(d=>d.id==="collector:node-a"));assert.ok(!initial.destinations.some(d=>d.id==="collector:node-b"));
const rules=fresh();rules.ping={enabled:true,mode:"failover",destinations:["collector:node-a","cf:d1"]};
const saved=await saveStorageRoutingDraft(env,9,{revision:null,rules});
assert.equal(saved.success,true);assert.equal(saved.applied,false);
assert.deepEqual(json((await loadStorageRoutingDraft(env)).draft),json(saved.draft));
assert.equal(sql.prepare("SELECT count(*) AS n FROM erp_audit_logs").get().n,1);
assert.equal((await saveStorageRoutingDraft(env,9,{revision:null,rules})).conflict,true);
const denied=fresh();denied.ping={enabled:true,mode:"mirror",destinations:["collector:node-b"]};
await assert.rejects(()=>saveStorageRoutingDraft(env,9,{revision:saved.draft.revision,rules:denied}));
assert.equal((await loadStorageRoutingDraft({...env,tenant:"isp-b"})).draft.revision,null);
assert.equal(sql.prepare("SELECT count(*) AS n FROM erp_audit_logs").get().n,1);
const request=new Request("https://erp.invalid/storage-governance",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({revision:null,rules})});
assert.deepEqual(json(await parseStorageRoutingRequest(request)),json({revision:null,rules}));
await assert.rejects(()=>parseStorageRoutingRequest(new Request("https://erp.invalid/storage-governance",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({revision:null,rules,tenant:"isp-b"})})));
const profile={id:"11111111-1111-4111-8111-111111111111",kind:"cloudflare_r2",label:"Second account",accountRef:"a".repeat(32),resourceRef:"private-media",credentialRef:"vault:second-r2"};
const profiles=parseStorageProviderProfiles([profile]);assert.deepEqual(json(profiles),[profile]);
assert.throws(()=>parseStorageProviderProfiles([{...profile,accountRef:"not-an-account"}]));
assert.throws(()=>parseStorageProviderProfiles([{...profile,credentialRef:"raw-token"}]));
assert.throws(()=>parseStorageProviderProfiles([{...profile,resourceRef:"https://user:password@example.test"}]));
assert.throws(()=>parseStorageProviderProfiles([profile,profile]));
assert.equal(destinationAllowed("ping",providerDestinations(profiles)[0]),true);
const next=fresh();next.media={enabled:true,mode:"mirror",destinations:["external:"+profile.id,"cf:r2"]};
const second=await saveStorageRoutingDraft(env,9,{revision:saved.draft.revision,rules:next,profiles});
assert.equal(second.success,true);assert.equal(second.applied,false);
assert.deepEqual(json((await loadStorageRoutingDraft(env)).draft.profiles),[profile]);
assert.equal((await loadStorageRoutingDraft({...env,tenant:"isp-b"})).draft.profiles.length,0);
const legacyRules={ping:fresh().ping,graph:fresh().graph,monitoring:fresh().monitoring,btrc:fresh().btrc};
sql.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run("storage.history-routing-draft.v1.isp-legacy",JSON.stringify({version:1,revision:profile.id,rules:legacyRules}));
const legacy=(await loadStorageRoutingDraft({...env,tenant:"isp-legacy"})).draft;
assert.equal(legacy.rules.media.enabled,false);assert.equal(legacy.rules.backup.enabled,false);assert.equal(legacy.profiles.length,0);
console.log("PASS persisted draft, isolated destination catalog, atomic audit, stale revision, provider validation, v1 upgrade and bounded request checks; no live writer activation.");

// Provider setup remains usable before optional host registries are installed.
// Unavailable destinations never become valid, and identity/settings failures
// still reject the operation instead of producing a fresh writable draft.
const withoutCatalog={...env,tenant:"isp-unconnected",DB:{...db,prepare(query){
 if(/FROM (collector_hosts|tenant_log_servers)\b/.test(query))throw Error("Optional registry unavailable");
 return db.prepare(query);
}}};
const unconnected=await loadStorageRoutingDraft(withoutCatalog);
assert.deepEqual(json(unconnected.unavailableCatalog),["collector","log"]);
assert.deepEqual(json(unconnected.destinations.map(x=>x.id)),["cf:d1","cf:r2"]);
assert.ok(Object.values(unconnected.draft.rules).every(rule=>rule.enabled===false&&rule.destinations.length===0));
const unconnectedSaved=await saveStorageRoutingDraft(withoutCatalog,9,{revision:null,rules:fresh(),profiles:[{...profile,credentialRef:""}]});
assert.equal(unconnectedSaved.success,true);assert.equal(unconnectedSaved.applied,false);
assert.equal((await loadStorageRoutingDraft(withoutCatalog)).draft.profiles.length,1);
const absentDestination=fresh();absentDestination.ping={enabled:true,mode:"failover",destinations:["collector:node-a"]};
await assert.rejects(()=>saveStorageRoutingDraft(withoutCatalog,9,{revision:unconnectedSaved.draft.revision,rules:absentDestination}));
await assert.rejects(()=>loadStorageRoutingDraft({...withoutCatalog,tenant:undefined}),/Installation unavailable/);
await assert.rejects(()=>saveStorageRoutingDraft({...withoutCatalog,tenant:undefined},9,{revision:null,rules:fresh()}),/Installation unavailable/);
await assert.rejects(()=>loadStorageRoutingDraft({...withoutCatalog,DB:{...db,prepare(query){
 if(query.includes("FROM settings"))throw Error("Stored configuration unavailable");
 return withoutCatalog.DB.prepare(query);
}}}),/Stored configuration unavailable/);
const partial=await loadStorageRoutingDraft({...env,DB:{...db,prepare(query){
 if(query.includes("FROM collector_hosts"))throw Error("Collector registry unavailable");
 return db.prepare(query);
}}});
assert.deepEqual(json(partial.unavailableCatalog),["collector"]);
assert.ok(partial.destinations.some(d=>d.id==="log:log-a"));
assert.ok(!partial.destinations.some(d=>d.kind==="collector"));
console.log("PASS disconnected setup, optional catalog degradation, unresolved destination denial and closed installation/settings failures.");

// Exercise the actual route's authorization and save path without any provider
// credentials, external fetches, live D1 data or authentication bypass in product code.
sql.exec("CREATE TABLE staff_branch_scopes(staff_id INTEGER); CREATE TABLE enterprise_staff_scopes(staff_id INTEGER); INSERT INTO staff_branch_scopes VALUES(42); INSERT INTO enterprise_staff_scopes VALUES(43);");
const authState={session:null,error:false};let credentialCalls=0,dynamicCalls=0;
const route={};
const routeCompiled=ts.transpileModule(readFileSync("app/routes/storage-governance.tsx","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});
assert.deepEqual(routeCompiled.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error),[]);
runInNewContext(routeCompiled.outputText,{exports:route,require:id=>{
 if(id==="react/jsx-runtime")return {jsx(){},jsxs(){}};
 if(id==="react-router")return {redirect:location=>new Response(null,{status:302,headers:{Location:location}})};
 if(id==="../lib/use-ui-language")return {};
 if(id==="../components/StorageRoutingDraftPanel"||id==="../components/StorageProviderRoutingPanel")return {};
 if(id==="../lib/storage-dynamic.server")return {loadDynamicStorage:async()=>({ready:true,providers:[],rules:[]}),dynamicStorageAction:async()=>{dynamicCalls++;return {ok:true};}};
 if(id==="../lib/auth.server")return {
  getStaffSession:async()=>{if(authState.error)throw Error("Session unavailable");return authState.session;},
  hasPermission:(session,permission)=>session.permissions.includes(permission),
  isSameOrigin:request=>request.headers.get("Origin")===new URL(request.url).origin,
 };
 if(id==="../lib/storage-governance.server")return {D1_STORAGE_GUARD_BYTES:450000000,readStorageGovernance:async()=>({status:"unknown"}),readAccountStorageUsage:async()=>null,readD1BindingBytes:async()=>null};
 if(id==="../lib/storage-routing-draft.server")return exports;
 if(id==="../lib/storage-provider-vault.server")return {testAndSaveProviderCredentials:async()=>{credentialCalls++;throw Error("No provider call expected");}};
 throw Error("Unexpected route dependency: "+id);
},Request,Response,URL,Promise});
const routeEnv={...withoutCatalog,tenant:"isp-route"};
const routeArgs=(request,environment=routeEnv)=>({request,context:{cloudflare:{env:environment}}});
const readRequest=()=>new Request("https://erp.invalid/storage-governance");
const writeRequest=(body,origin="https://erp.invalid",suffix="")=>new Request("https://erp.invalid/storage-governance"+suffix,{method:"POST",headers:{Origin:origin,"content-type":"application/json"},body:JSON.stringify(body)});
await assert.rejects(()=>route.loader(routeArgs(readRequest())),error=>error instanceof Response&&error.status===302);
authState.error=true;
await assert.rejects(()=>route.loader(routeArgs(readRequest())),error=>error instanceof Response&&error.status===503);
authState.error=false;
authState.session={staffId:41,role:"staff",permissions:[]};
await assert.rejects(()=>route.loader(routeArgs(readRequest())),error=>error instanceof Response&&error.status===403);
for(const [staffId,permissions] of [[41,[]],[42,["backup.manage"]],[43,["backup.manage"]]]){
 authState.session={staffId,role:"admin",permissions};
 const loaded=await route.loader(routeArgs(readRequest()));
 assert.equal(loaded.canManage,false);assert.equal(loaded.routing,null);
 assert.equal((await route.action(routeArgs(writeRequest({},"https://erp.invalid","?credentialTest=1")))).status,403);
 assert.equal((await route.action(routeArgs(writeRequest({},"https://erp.invalid","?dynamicStorage=1")))).status,403);
}
authState.session={staffId:41,role:"admin",permissions:["backup.manage"]};
const loaded=await route.loader(routeArgs(readRequest()));
assert.equal(loaded.canManage,true);assert.equal(loaded.routing.applied,false);
assert.deepEqual(json(loaded.routing.unavailableCatalog),["collector","log"]);
const configSaved=await route.action(routeArgs(writeRequest({revision:null,rules:fresh(),profiles:[]})));
assert.equal(configSaved.status,200);assert.equal((await configSaved.json()).applied,false);
assert.equal((await route.action(routeArgs(writeRequest({},"https://untrusted.invalid")))).status,403);
assert.equal((await route.action(routeArgs(readRequest()))).status,403);
const noIdentity={...routeEnv,tenant:undefined};
assert.equal((await route.loader(routeArgs(readRequest(),noIdentity))).routing,null);
assert.equal((await route.action(routeArgs(writeRequest({revision:null,rules:fresh(),profiles:[]}),noIdentity))).status,400);
const noScopeRegistry={...routeEnv,DB:{...db,prepare(query){
 if(/FROM (staff_branch_scopes|enterprise_staff_scopes)\b/.test(query))throw Error("Scope verification unavailable");
 return routeEnv.DB.prepare(query);
}}};
assert.equal((await route.loader(routeArgs(readRequest(),noScopeRegistry))).canManage,false);
assert.equal((await route.action(routeArgs(writeRequest({}),noScopeRegistry))).status,403);
authState.session=null;
assert.equal((await route.action(routeArgs(writeRequest({})))).status,401);
assert.equal(credentialCalls,0);
assert.equal(dynamicCalls,0);
authState.session={staffId:41,role:"admin",permissions:["backup.manage"]};
assert.equal((await route.action(routeArgs(writeRequest({},"https://erp.invalid","?dynamicStorage=1")))).status,200);
assert.equal(dynamicCalls,1);
console.log("PASS actual route authentication, scope denial, same-origin protection and inactive configuration save with no provider credentials.");

{

 // Render the actual provider workspace with local hook/JSX fixtures. Tests use
 // synthetic profiles and never send a provider request, write credentials, or
 // read production data. Backend admission is separately exercised by the
 // canonical dynamic-storage regression.
 const panelCompiled=ts.transpileModule(readFileSync("app/components/StorageProviderRoutingPanel.tsx","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});
 assert.deepEqual(panelCompiled.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error),[]);
 const panelModule={},hooks=[];let hookIndex=0;
 const makeNode=(type,props,key)=>({type,props,key});
 const requests=[];
 const active={id:"on-1",kind:"cloudflare_r2",label:"Active fixture",enabled:true,revision:"r1",families:["backup","media"],configured:true};
 const off={id:"off-1",kind:"cloudflare_r2",label:"Disabled fixture",enabled:false,revision:"r2",families:["backup","media"],configured:true};
 const initialPanel={ready:true,providers:[active,off],rules:[{family:"backup",providerIds:["on-1","off-1"],enabled:true,revision:"rr"}],queue:{pending:0,dispatching:0,review:3,verified:9},alerts:[{id:"off-1",revision:"r2",label:"Disabled fixture",status:"unavailable",checkedAtMs:Date.now()},{id:"on-1",revision:"old",label:"Stale revision fixture",status:"unavailable",checkedAtMs:Date.now()}]};
 runInNewContext(panelCompiled.outputText,{exports:panelModule,require:id=>{
  if(id==="react/jsx-runtime")return {jsx:makeNode,jsxs:makeNode,Fragment:"fragment"};
  if(id==="react")return {
   useState(initial){const index=hookIndex++;if(!(index in hooks))hooks[index]=typeof initial==="function"?initial():initial;return [hooks[index],v=>{hooks[index]=typeof v==="function"?v(hooks[index]):v;}];},
   useRef(initial){const index=hookIndex++;if(!(index in hooks))hooks[index]={current:initial};return hooks[index];},
   useEffect(){},
  };
  if(id==="../lib/use-ui-language")return {useUiLanguage:()=>({t:v=>v,language:"en"})};
  throw Error("Unexpected provider workspace dependency: "+id);
 },TextEncoder,AbortController,Date,Intl,Promise,URL,fetch:async (_path,opts)=>{
   const data=JSON.parse(opts.body);requests.push(data);
   if(data.op==="probe")return {ok:true,json:async()=>({ok:false,revision:"r1",usedBytes:null,limitBytes:null,checkedAtMs:null,status:"unavailable",latencyMs:42})};
   if(data.op==="set_enabled")return {ok:true,json:async()=>({ok:true,state:{...initialPanel,providers:[{...active,enabled:false,revision:"r3"},off]}})};
   throw Error("Unexpected provider action");
 }});
 function panelRender(){hookIndex=0;return panelModule.default({initial:initialPanel,routingPanel:makeNode("div",{children:"Legacy routing slot"}),capacityPanel:makeNode("div",{children:"Capacity slot"}),backupPanel:makeNode("div",{children:"Existing backup slot"})});}
 function walkNodes(tree){if(!tree)return [];if(Array.isArray(tree))return tree.flatMap(walkNodes);if(typeof tree!=="object"||!tree.props)return [];return [tree,...walkNodes(tree.props.children)];}
 function nodeText(tree){if(tree===false||tree===true||tree==null)return "";if(Array.isArray(tree))return tree.map(nodeText).join(" ");if(typeof tree==="object")return tree.props?nodeText(tree.props.children):"";return String(tree);}
 function findButton(tree,label){const found=walkNodes(tree).find(n=>n.type==="button"&&nodeText(n).trim()===label);assert.ok(found,"button not found: "+label);return found;}
 let rendered=panelRender();
 assert.ok(nodeText(rendered).includes("Active fixture"));
 assert.ok(!nodeText(rendered).includes("Disabled fixture"));
 const disclosure=walkNodes(rendered).find(n=>n.type==="details");assert.ok(disclosure);disclosure.props.onToggle({currentTarget:{open:true}});
 rendered=panelRender();
 assert.ok(nodeText(rendered).includes("Disabled fixture"));
 assert.ok(!nodeText(rendered).includes("Test Ping / Live Usage"));
 findButton(rendered,"Routing & Failover Mode").props.onClick();rendered=panelRender();
 assert.ok(nodeText(rendered).includes("Active fixture"));
 assert.ok(!nodeText(rendered).includes("Disabled fixture"));
 assert.ok(nodeText(rendered).includes("Selective Multi-Save"));
 assert.ok(nodeText(rendered).includes("Legacy routing slot"));
 findButton(rendered,"Live Ping & IP Diagnostics").props.onClick();rendered=panelRender();
 assert.ok(nodeText(rendered).includes("Active fixture"));
 assert.ok(!nodeText(rendered).includes("Disabled fixture"));
 assert.equal(walkNodes(rendered).filter(n=>n.props["data-storage-active-probe"]).length,1);
 assert.ok(nodeText(rendered).includes("Capacity slot"));
 findButton(rendered,"Test Ping / Live Usage").props.onClick();
 await new Promise(resolve=>setTimeout(resolve,0));
 assert.equal(requests.length,1);assert.equal(requests[0].id,"on-1");
 rendered=panelRender();assert.ok(nodeText(rendered).includes("Verification failed"));assert.ok(nodeText(rendered).includes("42 ms"));
 findButton(rendered,"Failover Alerts & Logs").props.onClick();rendered=panelRender();
 assert.match(nodeText(rendered),/\[STORAGE_ALERT\]\s+Active fixture/);
 assert.ok(!nodeText(rendered).includes("Disabled fixture"));assert.ok(!nodeText(rendered).includes("Stale revision fixture"));
 findButton(rendered,"Storage Providers & Presets").props.onClick();rendered=panelRender();
 findButton(rendered,"Disable").props.onClick();rendered=panelRender();
 const confirmForm=walkNodes(rendered).find(n=>n.type==="form");assert.ok(confirmForm);
 const pass=walkNodes(confirmForm).find(n=>n.type==="input"&&n.props.type==="password");assert.ok(pass);pass.props.onChange({target:{value:"synthetic-password"}});
 rendered=panelRender();walkNodes(rendered).find(n=>n.type==="form").props.onSubmit({preventDefault(){}});
 await new Promise(resolve=>setTimeout(resolve,0));
 rendered=panelRender();findButton(rendered,"Failover Alerts & Logs").props.onClick();rendered=panelRender();
 assert.ok(!nodeText(rendered).includes("[STORAGE_ALERT]"));assert.ok(!nodeText(rendered).includes("Active fixture"));
 findButton(rendered,"Live Ping & IP Diagnostics").props.onClick();rendered=panelRender(); assert.equal(walkNodes(rendered).filter(n=>n.props["data-storage-active-probe"]).length,0);assert.match(nodeText(rendered),/Active providers\s*:\s*0/);
 findButton(rendered,"Auto-Backup & Snapshots").props.onClick();rendered=panelRender();assert.ok(nodeText(rendered).includes("Existing backup slot"));
 console.log("PASS vertical storage workspace: all five views, disabled-only management disclosure, strict OFF diagnostics/routing/alerts, synthetic latency, protected backup link.");

}
