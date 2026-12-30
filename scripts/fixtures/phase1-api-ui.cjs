// Run the actual component functions and event handlers with deterministic hook
// lifecycles. Only network/browser APIs and unrelated child components are fixtures.
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),assert=require("node:assert/strict");
const ts=require("typescript"),jsx=require("react/jsx-runtime"),ReactDOMServer=require("react-dom/server");
const root=path.resolve(__dirname,"../..");
require.extensions[".ts"]=(module,file)=>module._compile(ts.transpileModule(fs.readFileSync(file,"utf8"),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const policyModule=require(path.join(root,"app/lib/mikrotik-workspace.ts"));
const bindingModule=require(path.join(root,"app/lib/mikrotik-ip-binding.ts"));
const response=(body,status=200)=>({ok:status>=200&&status<300,status,json:async()=>body});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const plain=value=>JSON.parse(JSON.stringify(value));
function nodes(value,out=[]){
 if(Array.isArray(value)){for(const item of value)nodes(item,out);return out;}
 if(!value||typeof value!=="object")return out;
 if(value.props){out.push(value);nodes(value.props.children,out);}return out;
}
function text(value){if(Array.isArray(value))return value.map(text).join("");if(value?.props)return text(value.props.children);return value==null||typeof value==="boolean"?"":String(value);}

function harness(kind,initialProps,handler,{clipboard=async()=>{},formData=FormData}={}){
 let cursor=0,mounted=true,dirty=false,tree,props=initialProps,postUnmountWrites=0,uuid=0;
 const slots=[],effects=[],requests=[],timers=new Map(),copied=[],documentListeners=new Map();let timerSequence=0;
 const react={useState(initial){const at=cursor++;if(!slots[at])slots[at]={state:typeof initial==="function"?initial():initial};
  return [slots[at].state,value=>{if(!mounted)postUnmountWrites++;const next=typeof value==="function"?value(slots[at].state):value;
   if(!Object.is(next,slots[at].state)){slots[at].state=next;dirty=true;}}];},
 useRef(initial){const at=cursor++;if(!slots[at])slots[at]={ref:{current:initial}};return slots[at].ref;},
 useEffect(fn,deps){const at=cursor++,old=slots[at],changed=!old||!deps||deps.length!==old.deps?.length||deps.some((value,index)=>!Object.is(value,old.deps[index]));
  if(changed){old?.cleanup?.();slots[at]={deps};effects.push(()=>{slots[at].cleanup=fn();});}}
 };
 const files=kind==="keys"?"MikrotikSystemApiKeys.tsx":kind==="tunnel"?"RouterTunnelSetup.tsx":["readings","traffic-preview"].includes(kind)?"RouterLiveReadings.tsx":kind==="router-form"?"MikrotikRouterForm.tsx":"MikrotikWorkspace.tsx";
 const source=fs.readFileSync(path.join(root,"app/components",files),"utf8");
 const compiled=ts.transpileModule(source,{fileName:files,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
 assert.equal(compiled.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);
 const module={exports:{}},children=new Map();
 const child=name=>{if(!children.has(name))children.set(name,()=>null);return children.get(name);};
 const sandbox={module,exports:module.exports,require(id){
  if(id==="react")return react;if(id==="react/jsx-runtime")return jsx;
  if(id.endsWith("/GlobalLoadingProvider"))return {useBeginUiAction:()=>()=>()=>{}};
  if(id==="react-router")return {Link:child("Link")};
  if(id==="./ReferenceDesign")return {MetricTile:child("MetricTile"),ReferenceIcon:child("ReferenceIcon")};
  if(id==="../lib/joslink-license-client")return require(path.join(root,"app/lib/joslink-license-client.ts"));
  if(id==="../lib/use-ui-language")return {useUiLanguage:()=>({t:value=>value})};
  if(id==="../lib/mikrotik-tunnel")return require(path.join(root,"app/lib/mikrotik-tunnel.ts"));
  if(id==="../lib/mikrotik-workspace")return policyModule;if(id==="../lib/mikrotik-ip-binding")return bindingModule;
  if(id==="../lib/router-workspace-display")return require(path.join(root,"app/lib/router-workspace-display.ts"));
  if(id==="../../src/core/eventBus")return require(path.join(root,"src/core/eventBus.ts"));
  if(id==="../lib/router-live-preview")return require(path.join(root,"app/lib/router-live-preview.ts"));
  if(id==="../lib/mikrotik-router-form")return require(path.join(root,"app/lib/mikrotik-router-form.ts"));
  if(id.endsWith(".css"))return {};
  if(id==="./MikrotikRouterForm")return {MikrotikRouterForm:child("MikrotikRouterForm"),routerJson:()=>{throw Error("Unrequested installer/form action");}};
  if(id==="./RouterObservationAge")return {RouterObservationAge:child("RouterObservationAge"),useRouterDisplayTime:()=>null};
  if(id.startsWith("./")){const name=id.slice(2);return {[name]:child(name),default:child(name)};}
  throw Error("Unexpected component dependency: "+id);
 },AbortController,FormData:formData,HTMLInputElement:class HTMLInputElement{},URL,URLSearchParams,Date,Intl,console,
 crypto:{randomUUID:()=>"11111111-1111-4111-8111-"+String(++uuid).padStart(12,"0")},
 window:{location:{search:""},confirm:()=>true},document:{visibilityState:"visible",addEventListener(name,callback){if(!documentListeners.has(name))documentListeners.set(name,new Set());documentListeners.get(name).add(callback);},removeEventListener(name,callback){documentListeners.get(name)?.delete(callback);}},
 setTimeout(fn,delay){const id=++timerSequence;fn.fixtureDelay=delay;timers.set(id,fn);return id;},clearTimeout:id=>timers.delete(id),
 navigator:{clipboard:{async writeText(value){copied.push(value);return clipboard(value);}}},
 fetch:async(url,options={})=>{const request={url:String(url),options};requests.push(request);return handler(request,requests.length-1);},
 };
 vm.runInNewContext(compiled.outputText+(kind==="policy"?"\nmodule.exports.PolicyEditor=PolicyEditor;":""),sandbox,{filename:files});
 const Component=module.exports[kind==="keys"?"MikrotikSystemApiKeys":kind==="tunnel"?"RouterTunnelSetup":kind==="policy"?"PolicyEditor":kind==="readings"?"RouterLiveReadings":kind==="traffic-preview"?"RouterTrafficPreview":kind==="router-form"?"MikrotikRouterForm":"MikrotikWorkspace"];
 function render(){cursor=0;dirty=false;tree=Component(props);while(effects.length)effects.shift()();return tree;}
 const settle=async()=>{for(let i=0;i<80;i++){await Promise.resolve();if(mounted&&dirty)render();}};
 render();
 return {render,settle,slots,requests,copied,children,get tree(){return tree;},timers,
  all:predicate=>nodes(tree).filter(predicate),named:name=>nodes(tree).find(node=>node.props.name===name),
  button:label=>nodes(tree).find(node=>node.type==="button"&&text(node)===label),
  setProps(next){props=next;render();},unmount(){mounted=false;for(const slot of slots)slot?.cleanup?.();},
  visibility(value){sandbox.document.visibilityState=value;for(const callback of documentListeners.get("visibilitychange")??[])callback();},
  writes:()=>postUnmountWrites,html:()=>ReactDOMServer.renderToStaticMarkup(tree),
 };
}
const routers=[{id:1,name:"Fixture East",branch_id:null,pop_id:null,host:"router-one.example.invalid",is_active:1,can_edit:true,routeros_version:"7.24.5",telemetry_online:0,telemetry_last_seen_at:null},
 {id:2,name:"Fixture West",branch_id:null,pop_id:null,host:"router-two.example.invalid",is_active:1,can_edit:true,routeros_version:null,telemetry_online:0,telemetry_last_seen_at:null}];
function snapshot({direct=true,proof=true,agent=false,rows=1,update=true}={}){
 const policy=policyModule.legacyPolicy([],"api_ssl");policy.routes.forEach(route=>{route.enabled=["api_ssl","direct_rest"].includes(route.key)||agent&&route.key==="outbound_agent";});
 return {snmp:null,monitor:null,policy,revision:1,rights:{assign:true,accounting:true,edit:true,profiles:true,clients:true,create:true,update},
  collection:{monitoring:true,ping:false,graph:false,discovery:true},telemetry:null,collector:null,activeCount:1,health:[],legacy:[],packages:[],hasMore:false,
  directOperations:{available:direct,transport:direct?"api_ssl":null},agentOperations:{available:agent,reason:"Fixture Agent standby"},
  rows:Array.from({length:rows},(_,i)=>({id:11+i,name:"Fixture client "+(i+1),status:"Active",kind:"pppoe",control_version:2,
   ...(agent?{session_id:"fixture-agent-session",session_incarnation:"fixture-agent-incarnation"}:{}),
   ...(direct&&proof?{api_session:{session_id:"fixture-session",proof:"mas1.fixture.signature",observed_at:"2026-12-03T00:00:00Z",transport:"api_ssl"}}:{})})),
 };
}
const workspaceProps={routers,recordForm:null,setRecordForm(){},canAdd:true,canManage:true,canManageSystemApi:true,onAdd(){},onEdit(){},onScripts(){},onRadius(){},onRecord(){},filter:null,branches:[],pops:[],onRefresh:async()=>{}};
const keys=[{id:5,name:"Billing automation",is_active:1,created_at:"2026-12-03 00:00:00",last_used_at:null,router_ids:[1],actions:["set_service"],scope_available:true}];
async function clients(h){await h.settle();h.button("ERP Clients").props.onClick();await h.settle();return h;}
module.exports={harness,response,deferred,plain,nodes,text,routers,workspaceProps,snapshot,keys,clients,root,jsx,ReactDOMServer};
