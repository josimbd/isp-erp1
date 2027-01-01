import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import {DatabaseSync} from 'node:sqlite';
import {renderToStaticMarkup} from 'react-dom/server';
import React from 'react';
// Execute actual route action and logo implementation. Only session lookup and
// Cloudflare bindings are substituted; SQL runs against isolated SQLite DBs.
const read=p=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
const compile=(p,imports={})=>{
 const js=ts.transpileModule(read(p),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}}).outputText;
 const exports={};
 new Function('exports','require','React',js)(exports,id=>{if(!(id in imports))throw Error('Unexpected import '+id);return imports[id]},React);
 return exports;
};
// Render the shared tab with successive root-loader values to cover tenant changes and fallback.
let tenantBrand, hiddenMenuPaths=[];
const {SettingsWorkspaceNav} = compile('app/components/SettingsWorkspaceNav.tsx', {
  react: React,
  './StudioWorkspace': compile('app/components/StudioWorkspace.tsx', {react:React,'react-router':{},'../lib/use-ui-language':{}}),
  'react-router': {
    useRouteLoaderData: () => ({brand: tenantBrand,hiddenMenuPaths}),
    useLocation: () => ({pathname: '/payments', search: '?tab=permissions'}),
    Link: ({to, children, ...props}) => React.createElement('a', {...props, href: to}, children),
  },
});
const renderRolesTab = () => renderToStaticMarkup(React.createElement(SettingsWorkspaceNav, {
  paymentView: true, visible: {roles: true, payments:true, settlements:true},
}));
for (const name of ['Fixture North', 'Fixture South', '  ']) {
  tenantBrand = {companyName: name};
  const html = renderRolesTab();
  assert.doesNotMatch(html, /&amp; Roles|tab=permissions|staff-permissions/);
  assert.match(html, /Payment Gateways/);
  assert.match(html, /View Payment Settlements/);
  assert.doesNotMatch(html, /MFS SMS/);
}
hiddenMenuPaths=["/staff-permissions"];
assert.doesNotMatch(renderRolesTab(),/staff-permissions|tab=permissions/);
hiddenMenuPaths=[];
const paymentRoute=read('app/routes/settings-payments.tsx');
assert.doesNotMatch(paymentRoute, /ISP & Roles|ISP \/ Tenant Gateway &amp; Feature Access|Staff Role Payment Permissions|tab === "permissions"/);
assert.match(paymentRoute, /<PersonalMfsPanel\/>/);
assert.match(paymentRoute, /Manual collection settings/);
const logo=compile('app/lib/payment-logo.server.ts');
const component=compile('app/lib/payment-provider-logo.tsx');
const policy=compile('app/lib/payment-tenant-policy.server.ts');
const auth={getStaffSession:async env=>env.testSession,hasPermission:(s,p)=>s.permissions.includes(p)||s.permissions.includes('*'),isSameOrigin:r=>r.headers.get('Origin')===new URL(r.url).origin};
const settingsAccess=compile('app/lib/payment-settings-access.server.ts',{'./auth.server':auth,'./payment-tenant-policy.server':policy});
// Optional settings navigation may hide MFS during an outage but cannot grant
// payment access or make the other permission-derived tabs fail to load.
const navStaff={staffId:1,role:'admin',permissions:['payment.view','payment.configure','payments.settlement.settings','payments.settlement.view']};
const navEnv=scope=>({PAYMENT_POLICY_MODE:'owner_standalone',DB:{prepare:()=>({bind:()=>({all:async()=>{
 if(scope instanceof Error)throw scope;
 return {results:scope};
}})})}});
const unavailable=new Error('D1_ERROR: temporarily unavailable');
const navigation={payments:true,mfs:false,roles:true,settlements:true};
for(const error of [unavailable,new Error('no such table: staff_branch_scopes')]){
 assert.deepEqual(await settingsAccess.settingsTabAccess(navEnv(error),navStaff),navigation);
}
assert.deepEqual(await settingsAccess.settingsTabAccess(navEnv([]),navStaff),{...navigation,mfs:true});
assert.deepEqual(await settingsAccess.settingsTabAccess(navEnv([{branch_id:1,pop_id:2}]),navStaff),navigation);
assert.deepEqual(await settingsAccess.settingsTabAccess({...navEnv([]),PAYMENT_POLICY_MODE:'central_managed'},navStaff),navigation);
assert.deepEqual(await settingsAccess.settingsTabAccess({...navEnv([]),PAYMENT_POLICY_MODE:'central_managed',PAYMENT_POLICY_TENANT_ID:'fixture',PAYMENT_POLICY_DB:navEnv(unavailable).DB},{...navStaff,role:'super_admin'}),navigation);
assert.deepEqual(await settingsAccess.settingsTabAccess(navEnv(unavailable),{...navStaff,role:'super_admin'}),{...navigation,mfs:true});
assert.deepEqual(await settingsAccess.settingsTabAccess(navEnv(unavailable),{...navStaff,role:'manager'}),{...navigation,roles:false});
assert.deepEqual(await settingsAccess.settingsTabAccess(navEnv(unavailable),{...navStaff,permissions:['payments.settlement.view']}),{...navigation,payments:false});
assert.deepEqual(await settingsAccess.settingsTabAccess(navEnv(unavailable),{...navStaff,permissions:['payment.view','payments.settlement.view']}),navigation);
await assert.rejects(settingsAccess.paymentBranchScope(navEnv(unavailable),navStaff),/temporarily unavailable/);
console.log('PASS optional MFS navigation failure isolation, verified recovery, role and tenant denial, direct scope still fails closed');
let paymentTab="permissions",paymentCanEdit=true;
const paymentFixture=()=>({success:true,canEdit:paymentCanEdit,canManageMfs:true,globalAllowed:false,globalReady:false,globalDrafts:[],globalModes:{},paymentLogos:{},extendedScopes:[],extendedScopesReady:false,resellers:[],allowedProviders:process.env.PAYMENT_UI_PREVIEW_FILE?["bkash","BKASH_PAYBILL","nagad","NAGAD_PAYBILL","UPAY_CHECKOUT","sslcommerz","rocket","merchant_webhook","cash"]:["cash"],branches:[{id:1,name:"Fixture",branch_code:"F"}],pops:[],scopes:[],merchants:[],modes:[{gateway:"cash",settlement_mode:"manual"}],credentialStorageReady:false,callbackOrigin:"https://fixture.invalid"});
const route=compile('app/routes/settings-payments.tsx',{
 '../components/NagadSandboxRunner':{},
 '../components/UniformPaymentTestPanel':compile('app/components/UniformPaymentTestPanel.tsx',{react:React}),
 '../components/UpayPaymentPanel':compile('app/components/UpayPaymentPanel.tsx',{react:React,'react-router':{}}),
 '../components/PaymentsSuitePanels':compile('app/components/PaymentsSuitePanels.tsx',{react:React,'react-router':{},'./GatewayRelayPanel':compile('app/components/GatewayRelayPanel.tsx',{react:React}),'./PaymentIntegrationKeys':compile('app/components/PaymentIntegrationKeys.tsx',{react:React}),'./PaymentBackupInstaller':compile('app/components/PaymentBackupInstaller.tsx',{react:React,'../../containers/payment-backup/bootstrap.py?raw':{default:read('containers/payment-backup/bootstrap.py')}})}),
 '../components/UnifiedSearchBar':compile('app/components/UnifiedSearchBar.tsx',{react:React,'../lib/use-ui-language':{useUiLanguage:()=>({t:value=>value})}}),
 '../components/SettingsWorkspaceNav':{},
 '../lib/payment-settings-access.server':settingsAccess,
 '../lib/payment-provider-logo':component,'../lib/payment-logo.server':logo,'../lib/payment-tenant-policy.server':policy,
 '../lib/nagad-checkout-provider.server':{},'../lib/nagad-checkout.constants':compile('app/lib/nagad-checkout.constants.ts'),
 '../lib/payment-validity':compile('app/lib/payment-validity.ts'),
 '../lib/payment-merchant-validity.server':compile('app/lib/payment-merchant-validity.server.ts'),
 '../lib/payment-global-profile.server':{},
 '../lib/payment-provider-transport.server':{},
  '../lib/payment-merchant-vault.server':{},'../lib/use-ui-language':{useUiLanguage:()=>({t:s=>s})},'react-router':{
  useLocation:()=>({pathname:"/payments"}),useNavigate:()=>()=>{},useSearchParams:()=>[new URLSearchParams(paymentTab?{tab:paymentTab}:{}),()=>{}],
  useLoaderData:paymentFixture,useActionData:()=>undefined,useRevalidator:()=>({revalidate:()=>{}}),
  Form:({children,...props})=>React.createElement("form",props,children),Link:({to,children,...props})=>React.createElement("a",{href:to,...props},children)
 },react:React,'../lib/auth.server':auth,
 '../lib/payment-settlement.constants':{SETTLEMENT_GATEWAYS:['bkash','nagad','rocket','sslcommerz','cash','manual_send_money'],SETTLEMENT_GATEWAY_LABELS:{}}
});
for(const tab of ["permissions",""]){
 paymentTab=tab;paymentCanEdit=true;
 const html=renderToStaticMarkup(React.createElement(route.PaymentGatewaysWorkspace));
 assert.doesNotMatch(html,/ISP &amp; Roles|Vendor Gateway &amp; Feature Access|Staff Role Payment Permissions/);
 assert.match(html,/Payment Gateways/);assert.match(html,/MFS SMS/);assert.match(html,/View Payment Settlements/);assert.match(html,/Manual collection settings/);
 if(tab===""&&process.env.PAYMENT_UI_PREVIEW_FILE)fs.writeFileSync(process.env.PAYMENT_UI_PREVIEW_FILE,`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Synthetic Payment settings preview</title></head><body>${html}</body></html>`);
 paymentCanEdit=false;
 const readOnly=renderToStaticMarkup(React.createElement(route.PaymentGatewaysWorkspace));
 assert.doesNotMatch(readOnly,/Manual collection settings|ISP &amp; Roles/);
}
console.log("PASS Payment Gateways renders without ISP roles on default and legacy tab URL; existing controls and permission boundary retained");
function db(){
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT)");
 function prepare(sql,args=[]){return {bind:(...v)=>prepare(sql,v),first:async()=>sqlite.prepare(sql).get(...args)||null,run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}})}}
 return {sqlite,prepare,batch:async stmts=>{sqlite.exec('BEGIN');try{const r=[];for(const s of stmts)r.push(await s.run());sqlite.exec('COMMIT');return r}catch(e){sqlite.exec('ROLLBACK');throw e}}};
}
const objects=new Map();
const bucket={put:async(k,v)=>objects.set(k,Uint8Array.from(v)),get:async k=>{const v=objects.get(k);return v?{size:v.length,arrayBuffer:async()=>v.buffer.slice(v.byteOffset,v.byteOffset+v.byteLength)}:null},delete:async k=>objects.delete(k)};
const registry={prepare:()=>({bind:id=>({all:async()=>({results:id==='denied'?[]:['gateway.bkash','feature.configure_credentials'].map(grant_key=>({grant_key}))})})})};
const env=id=>({DB:db(),BRAND_ASSETS:bucket,PAYMENT_POLICY_MODE:'central_managed',PAYMENT_POLICY_TENANT_ID:id,PAYMENT_POLICY_DB:registry,testSession:{staffId:1,role:'admin',permissions:['payment.configure','payments.settlement.settings']}});
const a=env('synthetic-a'),b=env('synthetic-b');
const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M1 1L9 9" stroke="#E2136E"/></svg>';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
const webp=Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA','base64');
const upload=(bytes,type='image/svg+xml')=>new File([bytes],'test-logo',{type});
async function post(e,file,intent='logo_upload',origin='https://test.invalid'){
 const form=new FormData();form.set('intent',intent);form.set('provider','bkash');if(file)form.set('logo',file);
 return route.action({context:{cloudflare:{env:e}},request:new Request('https://test.invalid/settings/payments',{method:'POST',headers:{Origin:origin},body:form})});
}
const sources=e=>logo.logoSources(e,['bkash']);
const render=src=>renderToStaticMarkup(React.createElement(component.PaymentProviderLogo,{provider:'bkash',src}));
for(const [bytes,mime] of [[png,'image/png'],[webp,'image/webp'],[svg,'image/svg+xml']]){
 assert.equal((await post(a,upload(bytes,mime))).status,200);
 const src=(await sources(a)).bkash;assert.ok(src.startsWith('data:'+mime+';base64,'));
 assert.match(render(src),/<img/);assert.equal(objects.size,1);
}
assert.equal((await post(a,null,'logo_remove')).status,200);assert.deepEqual(await sources(a),{});assert.equal(objects.size,0);assert.match(render(undefined),/<svg/);
assert.deepEqual(a.DB.sqlite.prepare('SELECT action FROM erp_audit_logs ORDER BY rowid').all().map(x=>x.action),['payments.logo.upload','payments.logo.replace','payments.logo.replace','payments.logo.remove']);
console.log('PASS payment logo lifecycle: route upload PNG/WebP/SVG, replacement, removal, audit and rendered default fallback');
for(const payload of ['<svg><script>alert(1)</script></svg>','<svg onload="alert(1)"></svg>','<svg><path onclick="alert(1)" d="M1 1"/></svg>','<svg><path href="https://example.invalid/logo.svg"/></svg>','<svg><image src="https://example.invalid/a.png"/></svg>','<svg><path fill="url(https://example.invalid/x)"/></svg>']){
 assert.equal((await post(a,upload(payload))).status,400);assert.equal(objects.size,0);assert.deepEqual(await sources(a),{});
}
assert.equal((await post(a,upload(new Uint8Array(2*1024*1024+1),'image/png'))).status,400);
console.log('PASS payment logo malicious SVG and oversized upload rejected without storage mutation');
assert.equal((await post(a,upload(svg))).status,200);
const aSrc=(await sources(a)).bkash;
assert.deepEqual(await sources(b),{});
assert.equal((await post(b,upload(png,'image/png'))).status,200);
assert.equal((await sources(a)).bkash,aSrc);assert.notEqual((await sources(b)).bkash,aSrc);
// Inject a foreign mapping into B; the shared bucket must not expose A.
const foreign=a.DB.sqlite.prepare('SELECT key,value FROM settings').get();
b.DB.sqlite.prepare('UPDATE settings SET value=? WHERE key=?').run(foreign.value,foreign.key);
assert.deepEqual(await sources(b),{});
const denied=env('denied');assert.equal((await post(denied,upload(svg))).status,403);
b.testSession.permissions=['payments.settlement.settings'];assert.equal((await post(b,upload(svg))).status,403);assert.equal((await post(b,null,'logo_remove')).status,403);
b.testSession=null;assert.equal((await post(b,upload(svg))).status,401);
assert.equal((await post(a,upload(svg),'logo_upload','https://foreign.invalid')).status,403);
assert.equal((await sources(a)).bkash,aSrc);
assert.deepEqual(await logo.logoSources(a,[]),{});
console.log('PASS payment logo tenant isolation, foreign mapping denial, RBAC, central deny, unauthenticated and CSRF rejection');
