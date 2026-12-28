// Inert SSR fixture of the actual Client List, grouping, billing controls and
// frozen timer components. All customers, router metadata and dates are synthetic.
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const ts=require("typescript"),React=require("react"),ReactDOMServer=require("react-dom/server");
const root=path.resolve(__dirname,"../.."),cache=new Map(),at="2026-12-03T06:00:00Z";
let routeData,language="en";
class FixtureDate extends Date{constructor(...args){super(...(args.length?args:[at]));}static now(){return Date.parse(at);}}
const denied=()=>{throw Error("Inert Client List fixture cannot submit, fetch or navigate");};
const router={
 useNavigation:()=>({state:"idle"}),
 Link:({to,children,...props})=>React.createElement("a",{...props,href:typeof to==="string"?to:to.pathname},children),
 Form:({children,navigate,reloadDocument,...props})=>React.createElement("form",props,children),
 useSearchParams:()=>[new URLSearchParams(),denied],useLoaderData:()=>routeData,useRouteLoaderData:()=>({ui:null,language}),useNavigate:()=>denied,
 useRevalidator:()=>({state:"idle",revalidate:denied}),
 useFetcher:()=>({state:"idle",data:undefined,load:denied,submit:denied,reset(){}}),
};
function load(file){
 const absolute=path.resolve(root,file);if(cache.has(absolute))return cache.get(absolute);
 const module={exports:{}};cache.set(absolute,module.exports);
 const output=ts.transpileModule(fs.readFileSync(absolute,"utf8"),{fileName:absolute,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 vm.runInNewContext(output,{module,exports:module.exports,console,Date:FixtureDate,URL,URLSearchParams,Intl,Response,structuredClone,crypto:require("node:crypto").webcrypto,fetch:denied,require(id){
  if(id.endsWith(".css")||id.endsWith(".server")||["../lib/db","../lib/customer-presence-summary","../lib/sms"].includes(id))return {};
  if(["react","react/jsx-runtime","react-dom"].includes(id))return require(id);
  if(id==="react-router")return router;
  if(id.endsWith("use-ui-language"))return {useUiLanguage:()=>({language,t:text=>text})};
  if(!id.startsWith("."))throw Error("Unexpected Client List dependency: "+id);
  const base=path.resolve(path.dirname(absolute),id);
  if(base.endsWith(".json"))return {default:JSON.parse(fs.readFileSync(base,"utf8"))};
  const target=[base,base+".ts",base+".tsx",path.join(base,"index.ts")].find(candidate=>fs.existsSync(candidate)&&fs.statSync(candidate).isFile());
  if(!target)throw Error("Missing Client List fixture dependency: "+id);
  return load(target);
 }},{filename:absolute});
 return module.exports;
}
function fixture(overrides={}){
 const {initialItems}=load("app/lib/list-layout.ts"),now=Date.parse(at),iso=offset=>new Date(now-offset).toISOString();
 const data=[
  {id:101,name:"Fixture Subscriber A",username:"fixture-pppoe-a",connection_status:"online",online_since:iso((2*86400+14*3600+35*60+10)*1000),connection_history:{state:"connected",lastConnectedAt:iso(10000),lastDisconnectedAt:null},due:0,received:700,list_payment_status:"paid",live_traffic:{is_fresh:true,live_pppoe_ip:"192.0.2.101",live_pppoe_mac:"02:00:00:00:01:01",ip_state:"live",download_bps:14_200_000,upload_bps:2_100_000,sampled_at:at,rate_history:[8,15,11,14].map((n,i)=>({sampled_at:iso((3-i)*30000),download_bps:n*1_000_000,upload_bps:n*150_000}))}},
  {id:102,name:"Fixture Subscriber B",username:"fixture-pppoe-b",connection_status:"offline",offline_since:iso((3*3600+4*60+10)*1000),connection_history:{state:"connected",lastConnectedAt:iso(86400000),lastDisconnectedAt:iso((3*3600+4*60+10)*1000)},due:700,received:0,list_payment_status:"unpaid"},
  {id:103,name:"Fixture New Subscriber",username:"fixture-pppoe-new",connection_status:"offline",connection_history:{state:"never",lastConnectedAt:null,lastDisconnectedAt:null},due:0,received:0,list_payment_status:"no-invoice"},
 ].map((row,index)=>({client_code:"FIX-"+(1001+index),phone:"",mobile_number:"",address:"Fixture Lane, Demo Zone",present_address:"Fixture Lane, Demo Zone",status:"active",billing_status:"active",package_name:"Fixture Fiber 30 Mbps",speed_mbps:30,monthly_bill:700,advance:0,expire_date:"2026-12-31",zone_name:"Fixture Zone",sub_zone_name:"Fixture South",box_name:"Fixture Box",client_type:"Home",connection_type:"PPPoE",device_serial:"02:00:00:00:01:0"+(index+1),directory_router_id:51,directory_router_name:"Fixture Core Router",branch_name:"Fixture Branch",pop_name:"Fixture POP",server_name:"Fixture Core Router",mikrotik_profile:"fixture-30m",listFields:{},...row}));
 return {
  listView:{revision:0,canManage:true,items:initialItems("clients")},data,search:"",status:"",page:1,total:3,totalPages:1,pageSize:100,limit:"100",sort:"default",direction:"desc",
  filters:{server:"",protocol:"",profile:"",zone:"",subZone:"",box:"",packageId:"",routerId:"",branchId:"",popId:"",attention:"",clientType:"",connectionType:"",billingStatus:"",connectionStatus:"",assignedTo:"",paymentStatus:"",internetState:"",expireFrom:"",expireTo:""},
  filterOptions:{staff:[],boxes:[],zones:[{id:1,name:"Fixture Zone"}],subZones:[{id:2,parent_id:1,name:"Fixture South"}],packages:[{id:3,name:"Fixture Fiber 30 Mbps",speed_mbps:30,price:700}],servers:[],protocols:[],profiles:[],clientTypes:[],connectionTypes:[],billingStatuses:[],routers:[{id:51,name:"Fixture Core Router",branch_id:4,pop_id:5}],branches:[{id:4,name:"Fixture Branch"}],pops:[{id:5,branch_id:4,name:"Fixture POP"}]},
  stats:{active:3,disabled:0,expiredDue:1,due:1,newThisMonth:1,presence:{available:true,total:3,online:1,offline:2,unknown:0}},
  canBulk:true,canSync:true,canNotify:false,canPay:true,canBillingView:true,canViewPayments:true,canEditPayment:true,canNetworkDetails:true,canFilterServer:true,canFilterConnection:true,canRevealSecret:true,canSearchMac:true,canFilterAttention:true,networkSearchAvailable:true,filterPayments:true,filterInternet:true,smsConfigured:false,emailConfigured:false,staff:[],boxes:[],...overrides,
 };
}
function renderClients(data=fixture(),lang="en"){
 routeData=data;language=lang;
 return ReactDOMServer.renderToStaticMarkup(React.createElement(load("app/routes/customers._index.tsx").default));
}
function previewDocument(mode="light"){
 const {themeVariables}=load("app/components/PublishedUi.tsx"),theme=load("app/lib/ui-catalog.ts").defaultUi().theme;
 const {appearanceTokens,DEFAULT_APPEARANCE_CONFIG}=load("app/lib/erp-appearance.ts");
 // This owner-requested brand sample is a fixture only. Saved tenant appearance
 // remains authoritative in production.
 for(const preset of theme.presets)for(const name of ["light","dark"]){preset[name].primary="#0088CC";preset[name].accent="#7A2382";preset[name].secondary="#7A2382";}
 const css=["app/styles/jupiter-brand.css","app/styles/erp-responsive.css","app/styles/client-list-shell.css","app/styles/unified-search.css","app/styles/client-roster.css","app/styles/customers.css","app/styles/brand-icon.css","app/styles/billing-status-action.css","app/components/customer-connection-control.css","app/styles/customer-workspace.css"].map(file=>fs.readFileSync(path.join(root,file),"utf8")).join("\n");
 // UnifiedAppShell installs these field tokens even when no Appearance Studio
 // override was saved. Reproduce that real provider instead of browser Canvas
 // fallback, which otherwise gives the isolated Dark preview a white input.
 const style=Object.entries({...themeVariables(theme,mode),...appearanceTokens(DEFAULT_APPEARANCE_CONFIG,mode)}).map(([key,value])=>key+":"+value).join(";");
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; form-action \'none\'; base-uri \'none\'"><title>Phase 2 Client List · '+mode+'</title><style>'+css+'\n*{box-sizing:border-box}body{margin:0;font:14px/1.5 system-ui,sans-serif;background:'+(mode==="dark"?'#111a28':'#f1f5fa')+'}.phase2-client-preview.j-shell{display:block;min-height:100vh;padding:20px;max-width:1600px;margin:auto;background:var(--erp-background);color:var(--erp-text)}.phase2-client-preview .j-content{margin:0;padding:0;width:100%}.preview-note{font-size:11px;margin:0 0 14px;color:var(--erp-mutedText)}@media(max-width:600px){.phase2-client-preview.j-shell{padding:10px}}</style><body><main class="phase2-client-preview j-shell" data-theme="'+mode+'" data-list-page="clients" data-customized="yes" style="'+style+'"><p class="preview-note">Synthetic local preview · actual Client List and frozen timers · controls inert, desired ON/OFF waits for verified router state · no live data or secret requests.</p><div class="j-content" inert>'+renderClients()+'</div></main></body></html>';
}
module.exports={root,load,fixture,renderClients,previewDocument};
