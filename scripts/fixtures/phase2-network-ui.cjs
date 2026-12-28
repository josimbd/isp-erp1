// Synthetic, inert fixtures render the actual components and appearance tokens.
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const ts=require("typescript"),React=require("react"),ReactDOMServer=require("react-dom/server");
const root=path.resolve(__dirname,"../.."),cache=new Map();
function load(file){
 const absolute=path.resolve(root,file);if(cache.has(absolute))return cache.get(absolute);
 const module={exports:{}};cache.set(absolute,module.exports);
 const output=ts.transpileModule(fs.readFileSync(absolute,"utf8"),{fileName:absolute,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 vm.runInNewContext(output,{module,exports:module.exports,console,Date,URL,URLSearchParams,Intl,Response,structuredClone,crypto:require("node:crypto").webcrypto,require(id){
   if(id.endsWith(".css")||id.endsWith(".server")||id.endsWith("/mikrotik-frozen-ingest"))return {};
   if(id==="react"||id==="react/jsx-runtime")return require(id);
   if(id.endsWith("/GlobalLoadingProvider"))return {useBeginUiAction:()=>()=>()=>{}};
  if(id==="react-router")return {useRevalidator:()=>({revalidate:async()=>{throw Error("Inert preview cannot revalidate");}})};
   if(id.endsWith("use-ui-language"))return {useUiLanguage:()=>({language:"en",t:text=>text})};
   if(!id.startsWith("."))throw Error("Unexpected fixture dependency: "+id);
   const base=path.resolve(path.dirname(absolute),id);if(base.endsWith(".json"))return {default:JSON.parse(fs.readFileSync(base,"utf8"))};
   const target=[...(/\.tsx?$/.test(base)?[base]:[]),base+".ts",base+".tsx",path.join(base,"index.ts")].find(fs.existsSync);if(!target)throw Error("Missing fixture dependency "+id);
   return load(target);
 }},{filename:absolute});
 return module.exports;
}
const h=React.createElement,render=element=>ReactDOMServer.renderToStaticMarkup(element);
const at="2026-12-03T06:00:00Z",modes=[{key:"outbound_agent",label:"Router Agent"},{key:"api",label:"API"},{key:"api_ssl",label:"API-SSL"},{key:"direct_rest",label:"HTTPS / REST"},{key:"tunnel_rest",label:"VPN / Tunnel"},{key:"snmp",label:"SNMP (read-only)"}];
const card={counts:{total:1583,online:1436,offline:147,disabled:38},countsBasis:"accounts",states:{outbound_agent:"Active",api:"Standby",api_ssl:"Active",direct_rest:"Standby",tunnel_rest:"Standby",snmp:"Standby"},online:true,seen:at,metrics:{RouterOS:"7.24.5","Public IP":"192.0.2.25","Tunnel IP":"10.10.1.8","CPU %":14,"RAM used / total":"294 / 1024 MiB",Uptime:"2d14h35m10s","Last Poll":at}};
const traffic={rx_bps:248_640_000,tx_bps:87_420_000,observed_at:at};
const readings={traffic,history:[82,125,104,170,136,192,162,214,176,232,208,248].map((mbps,index)=>({rx_bps:mbps*1_000_000,tx_bps:(mbps/3+index)*1_000_000,observed_at:new Date(Date.parse(at)-(11-index)*30000).toISOString()})),pings:[
 {target_key:"custom_fixture_upstream",target_label:"Fixture Upstream",latency_ms:8.4,packet_loss:0,status:"online",observed_at:at},
 {target_key:"custom_fixture_cache",target_label:"speedtest.cache.fixture.example.invalid",latency_ms:2.1,packet_loss:0,status:"online",observed_at:at},
 {target_key:"custom_fixture_exchange",target_label:"Fixture Exchange",latency_ms:13.8,packet_loss:0,status:"online",observed_at:at},
 {target_key:"custom_fixture_resolver",target_label:"Fixture Resolver",latency_ms:null,packet_loss:null,status:"unknown",observed_at:null}
]};
function previewContent(){
 const {RouterCardReadings}=load("app/components/RouterCardReadings.tsx"),{RouterTrafficPreview,RouterPingSummary}=load("app/components/RouterLiveReadings.tsx"),{RouterActionFeedback}=load("app/components/RouterActionFeedback.tsx");
 const cards=[{id:7,name:"Fixture Core Router",role:"Main ISP",card,readings,result:{tone:"success",title:"Connected via API-SSL • 18 ms",detail:"Synthetic authenticated fixture receipt."}},
 {id:9,name:"Fixture POP Router",role:"POP",card:{...card,states:{...card.states,outbound_agent:"Offline",api_ssl:"Offline"},online:false,counts:{total:640,online:0,offline:640,disabled:12}},readings:{traffic:null,history:[],pings:readings.pings.map(p=>({...p,latency_ms:null,packet_loss:null,status:"unknown"}))},result:{tone:"error",title:"Connection test failed",detail:"API-SSL timed out."}}];
 return h("section",{className:"mk-workspace","data-erp-style":"network.all-devices"},
  h("header",{className:"mk-w-head"},h("div",null,h("h1",null,"All Devices"),h("span",null,"Network management workspace")),h("button",{disabled:true,className:"mk-w-primary"},"+ Add Device")),
  h("nav",{className:"mk-w-category-tabs","aria-label":"Device categories"},["All Devices","MikroTik","Switches / routers","OLTs"].map((label,index)=>h("button",{key:label,disabled:true,"aria-current":index===0?"page":undefined},label))),
  h(RouterPingSummary,{routers:cards.map(row=>({id:row.id,name:row.name,readings:row.readings}))}),
  h("div",{className:"mk-w-grid mk-w-wide-grid"},cards.map(row=>h("article",{key:row.id,className:"router-wide-card","data-section-key":"network.device.card"},
   h(RouterCardReadings,{data:row.card,modes,interval:30,layout:"wide",renderHeader:current=>h("header",null,h("div",null,h("span",{className:"router-role-badge"},row.role),h("h3",null,row.name),h("small",null,"Router ID: #"+row.id+" · Location: Fixture Branch / POP")),h("strong",{className:"device-pill","data-status":current.online?"Active":"Offline"},current.online?"Online":"Offline")),telemetry:h(RouterTrafficPreview,{id:row.id,data:row.readings})}),
   h(RouterActionFeedback,{feedback:row.result}),h("footer",null,["Test Connection","1-Line Installer","Discovery & Monitoring","Modes & Priorities","VPN / Tunnel Setup","Auto-Discovery","Edit","Sync Now"].map(label=>h("button",{disabled:true,key:label,className:label==="Sync Now"?"mk-w-primary":undefined},label)))
  )))
 );
}
function previewDocument(mode="light",width=1440){
 const {themeVariables}=load("app/components/PublishedUi.tsx"),theme=load("app/lib/ui-catalog.ts").defaultUi().theme;
 // The owner requested this brand sample. Production still inherits whichever
 // palette a tenant saved; the fixture does not change the application's preset.
 for(const preset of theme.presets)for(const mode of ["light","dark"]){preset[mode].primary="#0088CC";preset[mode].accent="#7A2382";preset[mode].secondary="#7A2382";}
 const css=["app/styles/theme-tokens.css","app/components/mikrotik-workspace.css"].map(file=>fs.readFileSync(path.join(root,file),"utf8")).join("\n");
 const markup=render(h("main",{className:"phase2-preview","data-theme":mode,style:{...themeVariables(theme,mode),maxWidth:width}},previewContent()));
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; form-action \'none\'; base-uri \'none\'"><title>Phase 2 Network workspace · '+mode+'</title><style>'+css+'\n*{box-sizing:border-box}body{margin:0;background:'+(mode==="dark"?"#111a28":"#eef3f8")+';font:14px/1.5 system-ui,sans-serif}.phase2-preview{margin:auto;padding:20px;color:var(--erp-text);background:var(--erp-background)}.preview-note{font:12px/1.5 system-ui,sans-serif;padding:10px 20px;margin:0;color:'+(mode==="dark"?"#d5e0ea":"#41566b")+'}@media(max-width:600px){.phase2-preview{padding:10px}}</style><body><p class="preview-note">Synthetic local preview · actual components and tenant appearance tokens · controls inert, no live router data or operations.</p>'+markup+'</body></html>';
}
module.exports={load,h,render,card,readings,modes,previewContent,previewDocument,root};
