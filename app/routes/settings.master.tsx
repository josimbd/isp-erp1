import {slotInfo,slotDB,slots,activateSlot} from "../lib/demo-slots.server";
import {vatSettings,saveVatPreset} from "../lib/billing-vat.server";
import {committedSummaryChange} from "../../src/core/cacheLayer";
import {moduleAccess} from "../lib/module-access.server";
import {platformSettingsOwner,settingsAreaAccess,tenantSettingsAdmin} from "../lib/master-settings-access.server";
import {settingsTabAccess} from "../lib/payment-settings-access.server";
import {invoiceBrandPermission} from "../lib/invoice-presentation";
import {exportPolicy,setExportPolicy} from "../lib/export-guard.server";
import {canManageLicenses} from "../lib/commercial-license-registry.server";
import {loginLocationRequired,saveLoginLocation} from "../lib/login-location.server";
import {enterpriseFeatures,featureEnabled,canManageFeatures,saveFeature} from "../lib/enterprise-controls.server";
import {inventorySetupAccess,readInventorySetup} from "../lib/enterprise-inventory.server";
import {isSameOrigin} from "../lib/auth.server";
import {Form,useFetcher,data as routeData,type ActionFunctionArgs} from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import { useEffect, useState } from "react";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData, useLocation, useNavigate, useNavigation } from "react-router";
import { LoadingSubmitButton, useSubmissionGuard } from "../components/LoadingSubmitButton";
import { matchesSubmission } from "../lib/ui-loading";
import { MasterPanelLink as Link, settingsPath, useMasterDirectory, useSettingsMenu, useIspRolesLabel } from "../components/SettingsWorkspaceNav";

export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,request);
 if(!actor||request.method!=="POST"||!isSameOrigin(request))throw new Response("Unauthorized",{status:403});
 const form=await request.formData();
 if(form.get("intent")==="isp-demo-activate"){
  if(!await platformSettingsOwner(env,actor))throw new Response("Forbidden",{status:403});
  try{
   if(form.has("slot")){
    const key=String(form.get("slot"));
    const db=slotDB(env,key),slot=await slotInfo(db,key);
    if(!slot||slot.origin===new URL(request.url).origin||slot.account!==form.get("account")||form.get("verified")!=="on")return {saved:false};
    return {saved:await activateSlot(db,slot,actor.staffId,String(form.get("retention")))};
   }
   const origin=new URL(String(form.get("origin")));
   if(origin.protocol!=="https:"||origin.href!==origin.origin+"/"||origin.origin===new URL(request.url).origin||form.get("verified")!=="on")return {saved:false};
   const result=await env.DB.prepare("UPDATE isp_demo_upgrades SET live_origin=?,activated=?,approved_by=? WHERE account=? AND live_origin IS NULL").bind(origin.origin,Date.now(),actor.staffId,String(form.get("account"))).run();
   return {saved:result.meta.changes===1};
  }catch{return {saved:false};}
 }
 if(form.get("intent")==="isp-demo-policy"){
  if(!await platformSettingsOwner(env,actor))throw new Response("Forbidden",{status:403});
  const fields=["days","session_minutes","attempts","window_seconds","client_limit"];
  const values=fields.map(name=>Number(form.get(name)));
  const enabled=form.get("signup")==="on"?1:0;
  if(values.some(n=>!Number.isSafeInteger(n)||n<1)||!Number.isFinite(new Date(Date.now()+values[0]*86400000).getTime())||
    !Number.isSafeInteger(Date.now()+values[1]*60000)||!Number.isSafeInteger(Date.now()+values[3]*1000))return {saved:false};
  try{
   await env.DB.batch([
    env.DB.prepare("INSERT INTO isp_demo_policy(id,signup,days,session_minutes,attempts,window_seconds,client_limit) VALUES(1,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET signup=excluded.signup,days=excluded.days,session_minutes=excluded.session_minutes,attempts=excluded.attempts,window_seconds=excluded.window_seconds,client_limit=excluded.client_limit").bind(enabled,...values),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'demo.policy.updated','settings','isp_demo_policy','1',?)").bind(actor.staffId,JSON.stringify({signup:enabled,...Object.fromEntries(fields.map((f,i)=>[f,values[i]]))}))
   ]);
   for(const slot of await slots(env)){
    if(!slot.activated)await slotDB(env,slot.key).prepare("INSERT INTO isp_demo_policy(id,signup,days,session_minutes,attempts,window_seconds,client_limit) VALUES(1,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET signup=excluded.signup,days=excluded.days,session_minutes=excluded.session_minutes,attempts=excluded.attempts,window_seconds=excluded.window_seconds,client_limit=excluded.client_limit").bind(enabled,...values).run();
   }
   return {saved:true};
  }catch{return {saved:false};}
 }
 if(form.get("intent")==="billing-vat-preset"){
  try{if(!(await moduleAccess(env)).has("billing"))throw new Response("Billing access required",{status:403});await saveVatPreset(env,actor,form);await committedSummaryChange(env,"SETTINGS_SAVED");return {saved:true};}
  catch(error){const status=error instanceof Response?error.status:400;return routeData({saved:false,status},{status,headers:{"Cache-Control":"no-store"}});}
 }
 if(form.get("intent")==="login-location"){
   try {
     await saveLoginLocation(env,actor,form.get("mode"),form.get("expected"));
     return {saved:true,required:form.get("mode")==="on"};
   } catch(error) {
     const status=error instanceof Response?error.status:503;
     return routeData({saved:false,status},{status,headers:{"Cache-Control":"no-store"}});
   }
 }
 if(form.get("intent")==="export-policy"){await setExportPolicy(env,actor,String(form.get("mode")));return {saved:true};}await saveFeature(env,actor,String(form.get("feature")),String(form.get("mode")));
 return {saved:true};
}
export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request,false,{throwOnError:true}).catch(()=>{
    throw new Response("Session verification temporarily unavailable",{status:503,headers:{"Retry-After":"10","Cache-Control":"no-store"}});
  });
  if(!session) throw new Response("Staff login required",{status:401});
  const admin=session.role==="admin"||session.role==="super_admin"||session.permissions.includes("*");
  const access=await moduleAccess(env);
  const tabs=await settingsTabAccess(context.cloudflare.env,session);
  const platform=await platformSettingsOwner(env,session);
  const studio=platform||await settingsAreaAccess(env,session,"ui_studio");
  const scope=await env.DB.prepare("SELECT staff_id FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first()
    .then(row => row ? "scoped" : "global").catch((error:unknown) => {
      if (/no such (table|view): (enterprise_staff_scopes|staff_direct_pop_scopes|staff_branch_scopes)/i.test(String(error))) return "unavailable";
      throw new Response("Settings temporarily unavailable",{status:503,headers:{"Retry-After":"10"}});
    });
  const head=scope==="global" && await tenantSettingsAdmin(env,session) && await canManageFeatures(context.cloudflare.env,session);
  const showLicenses=head && session.role==="super_admin" && await canManageLicenses(env,request,session).catch(()=>false);
  const showInventorySetup=access.has("inventory")&&head&&await tenantSettingsAdmin(env,session)&&await inventorySetupAccess(env)
    .then(tenant=>readInventorySetup(env.DB,tenant)).then(setup=>setup!==undefined).catch(()=>false);
  const [exportSettings,locationRequired]=head?await Promise.all([exportPolicy(env),loginLocationRequired(env)]):[null,null];
  const exportAlerts=exportSettings?.tenant?(await (context.cloudflare.env as AuthEnv).DB.prepare("SELECT actor_staff_id,created_at FROM erp_audit_logs WHERE action='export.owner_alert' AND entity_id=? ORDER BY id DESC LIMIT 10").bind(exportSettings.tenant).all<{actor_staff_id:number;created_at:string}>()).results:[];
  const securityAlerts=platform?(await env.DB.prepare("SELECT count(*) n FROM platform_security_audit WHERE tenant_id=? AND enabled=1 AND last_alert_ms>0").bind("owner_standalone").first<{n:number}>().catch(()=>null))?.n??0:0;
  return {
    demoSlots:platform?await slots(env):[],
    demoRequests:platform?await env.DB.prepare("SELECT a.id,a.company,a.email FROM isp_demo_upgrades u JOIN isp_demo_accounts a ON a.id=u.account WHERE u.live_origin IS NULL ORDER BY u.requested").all<{id:string,company:string,email:string}>().then(x=>x.results).catch(()=>[]):[],
    demoPolicy:platform?(await env.DB.prepare("SELECT * FROM isp_demo_policy WHERE id=1").first<Record<string,number>>().catch(()=>null)??{} as Record<string,number>):null,
    vatPreset:access.has("billing")?await vatSettings(env,session):null,securityAlerts,canManageLicenses:showLicenses,showInventorySetup,loginLocationRequired:locationRequired,exportSettings,exportAlerts,canManageLists:hasPermission(session,"settings.list_layout.manage"),
    enterprise:head?(await enterpriseFeatures(context.cloudflare.env)).filter(f=>!f.locked&&(platform||f.enabled)):[],
    canUseTurbo:["customers.view","customers.update","network.mikrotik.manage"].every(p=>hasPermission(session,p))&&await featureEnabled(context.cloudflare.env,"night_boost"),
    canUseRetention:hasPermission(session,"customers.retention.manage")&&await featureEnabled(context.cloudflare.env,"churn_optical"),
    canPostJournal:access.has("accounting")&&(hasPermission(session,"finance.journal.manage")&&scope==="global"),
    canSetShifts:access.has("hrm")&&(["admin","super_admin"].includes(session.role)&&hasPermission(session,"hrm.devices.manage")&&scope==="global"),
    canUseField:access.has("support")&&(hasPermission(session,"field.dispatch.manage")||hasPermission(session,"field.dispatch.work")),
    canConfigureWallets:access.pathAllowed("/finance/reseller-wallets")&&((["admin","super_admin"].includes(session.role)&&hasPermission(session,"payments.settlement.settings"))||
      (hasPermission(session,"payments.branch_ledger.view")&&scope==="scoped")),
    canConfigureUpstream:["admin","super_admin"].includes(session.role)&&hasPermission(session,"network.nms.devices.manage")&&scope==="global",
    canConfigureConnectors:session.role==="admin"||session.role==="super_admin",
    sections:[
      {title:"General & Tenant Setup",description:"Core installation settings and ISP identity.",to:"/modules/settings",show:admin||hasPermission(session,"settings.manage")||hasPermission(session,"settings.view")},
      {title:"My ISP & Roles",description:"Staff, roles and granular module permissions.",to:"/staff-permissions",show:tabs.roles&&head},
      {title:"Appearance & Display",description:"Brand, navigation visibility, icons, dashboard cards and theme.",to:"/settings/customizer",show:studio&&hasPermission(session,"ui.customize")},
      {title:"Billing & Documents",description:"Invoice branding and billing grace-period settings.",to:"/settings/invoice-brand",show:hasPermission(session,invoiceBrandPermission)},
      {title:"AI & System Rules",description:"Private owner-only constitution",to:"/settings/ai-constitution",show:platform},
      {title:"Platform Security Audit Monitor",description:"Read-only GitHub and Cloudflare security metadata.",to:"/settings/security-audit-monitor",show:platform},
      {title:"Storage & Compliance",description:"Backup, storage governance and BTRC collection settings.",to:"/storage-governance",show:platform&&(tabs.roles||hasPermission(session,"backup.view"))},
    ].filter(item=>access.pathAllowed(item.to))
  };
}
function LoginLocationSetting({required}:{required:boolean}){
  const {language}=useUiLanguage();
  const bn=language==="bn";
  const fetcher=useFetcher<{saved:boolean;required?:boolean;status?:number}>();
  const guardSubmit=useSubmissionGuard();
  const [enabled,setEnabled]=useState(required);
  useEffect(()=>setEnabled(required),[required]);
  const busy=fetcher.state!=="idle",changed=enabled!==required;
  const label=bn?"লগইনের জন্য লোকেশন বাধ্যতামূলক":"Require location at login";
  const result=fetcher.data;
  return <fetcher.Form className="login-location-setting" data-section-key="login-location" method="post" id="login-location" onSubmit={event=>guardSubmit(event,busy)}>
    <input type="hidden" name="intent" value="login-location"/>
    <input type="hidden" name="expected" value={required?"on":"off"}/>
    <input type="hidden" name="mode" value={enabled?"on":"off"}/>
    <div>
      <strong>{label}</strong>
      <p id="login-location-help">{bn
        ?"OFF করলে স্টাফ ও গ্রাহক লোকেশন ছাড়াই লগইন করতে পারবেন। কর্মীর জন্য নির্ধারিত এলাকার বাধ্যবাধকতা ও হাজিরার নিয়ম বহাল থাকবে।"
        :"OFF lets staff and customers sign in without location. Individual duty-area blocks and attendance rules still apply."}</p>
    </div>
    <div className="login-location-actions">
      <button type="button" role="switch" aria-checked={enabled} aria-label={label} aria-describedby="login-location-help"
        disabled={busy} onClick={()=>setEnabled(v=>!v)}>{enabled?"ON":"OFF"}</button>
      <LoadingSubmitButton type="submit" pending={busy} disabled={!changed}>{bn?"সেভ করুন":"Save"}</LoadingSubmitButton>
    </div>
    {!busy&&result?.saved===false?<p role="alert">{result.status===409
      ?(bn?"সেটিং বদলেছে। পেজ রিফ্রেশ করে আবার চেষ্টা করুন।":"Settings changed. Reload the page and try again.")
      :(bn?"সেটিং সেভ হয়নি। অনুমতি ও সংযোগ যাচাই করুন।":"Could not save. Check your access and connection.")}</p>
      :<p role="status">{changed?(bn?"সেভ করলে পরের লগইন থেকে এই নিয়ম কার্যকর হবে।":"Save to apply this change at the next login.")
        :!busy&&result?.saved&&result.required===required?(bn?"সেটিং সেভ হয়েছে।":"Setting saved."):""}</p>}
  </fetcher.Form>;
}
function DemoActivation({account,slot}:{slot?:string,account:{id:string,company:string,email:string}}){
 const f=useFetcher<{saved:boolean}>();
 return <details><summary>লাইভ আবেদন · {account.company} · {account.email}</summary>
 <f.Form method="post" className="login-location-setting">
 <input type="hidden" name="intent" value="isp-demo-activate"/><input type="hidden" name="account" value={account.id}/>
 {slot?<><input type="hidden" name="slot" value={slot}/><label>ডেমোর ক্লায়েন্ট ও বিল<select required name="retention" defaultValue=""><option value="">বেছে নিন</option><option value="keep">আলাদা সংরক্ষণ</option><option value="clear">স্থায়ীভাবে মুছুন</option></select></label></>:<label>লাইভ ERP ঠিকানা<input name="origin" type="url" required placeholder="https://isp.example.com"/></label>}
 <label><input type="checkbox" required name="verified"/> পরিচয়, আলাদা ISP, লাইসেন্স ও ওই ইমেইলের লগইন যাচাই করেছি</label>
 <button disabled={f.state!=="idle"}>ডেমো থেকে লাইভ লগইন যুক্ত করুন</button>
 {f.data&&!f.data.saved&&<p role="alert">লিংক যুক্ত হয়নি। ঠিকানা ও আবেদন যাচাই করুন।</p>}
 </f.Form></details>;
}
function DemoSettings({policy}:{policy:Record<string,number>}){
 const f=useFetcher<{saved:boolean}>();
 const fields={days:"ডেমোর মেয়াদ (দিন)",client_limit:"প্রতি ISP ক্লায়েন্ট সীমা",session_minutes:"লগইনের মেয়াদ (মিনিট)",attempts:"প্রতি IP থেকে সর্বোচ্চ চেষ্টা",window_seconds:"চেষ্টা গণনার সময় (সেকেন্ড)"};
 return <details id="isp-demo-policy" data-section-key="isp-demo-policy"><summary>ISP Demo Registration</summary>
 <f.Form method="post" className="login-location-setting">
  <input type="hidden" name="intent" value="isp-demo-policy"/>
  <label><input type="checkbox" name="signup" defaultChecked={policy.signup===1}/> নতুন ISP নিবন্ধন চালু</label>
  {Object.entries(fields).map(([name,label])=><label key={name}>{label}<input name={name} type="number" required min="1" step="1" defaultValue={policy[name]??""}/></label>)}
  <p>মেয়াদ নতুন নিবন্ধনে প্রযোজ্য। নিবন্ধন বন্ধ করলেও আগের ডেমো মেয়াদ পর্যন্ত চলবে।</p>
  <button type="submit" disabled={f.state!=="idle"}>সংরক্ষণ করুন</button>
  {f.state==="idle"&&f.data&&<p role="status">{f.data.saved?"সংরক্ষিত হয়েছে":"সেটিংস সংরক্ষণ হয়নি"}</p>}
  {policy.signup===1&&<a href="/isp-demo/register">নিবন্ধন পেজ</a>}
 </f.Form></details>;
}

function VatPresetSetting({setting}:{setting:NonNullable<Awaited<ReturnType<typeof vatSettings>>>}){
 const {t}=useUiLanguage(),fetcher=useFetcher<{saved:boolean;status?:number}>();
 return <details id="billing-vat-preset"><summary>{t("VAT preset")}</summary><fetcher.Form method="post">
  <input type="hidden" name="intent" value="billing-vat-preset"/><input type="hidden" name="vat_previous" value={setting.stored??""}/>
  <label>{t("VAT (%)")} <input type="number" name="vat_rate" min="0" max="100" step="0.01" required defaultValue={setting.preset?.rate??""}/></label>
  <label>{t("VAT mode")} <select name="vat_mode" defaultValue={setting.preset?.mode??"excluded"}><option value="excluded">{t("VAT Excluded")}</option><option value="included">{t("VAT Included")}</option></select></label>
  <p>{t("The preset fills future VAT settings only. Existing package rates and issued invoices stay unchanged.")}</p>
  <LoadingSubmitButton pending={fetcher.state!=="idle"}>{t("Save")}</LoadingSubmitButton>
  {fetcher.state==="idle"&&fetcher.data&&<p role={fetcher.data.saved?"status":"alert"}>{t(fetcher.data.saved?"Settings saved.":"VAT preset could not be saved. Reload and try again.")}</p>}
 </fetcher.Form></details>;
}
export default function MasterSettings(){
  const data=useLoaderData<typeof loader>();
  const rolesLabel = useIspRolesLabel();
  const {t,language} = useUiLanguage(),bn=language==="bn";
  const {pathname,hash}=useLocation(),navigate=useNavigate();
  const navigation=useNavigation(),guardSubmit=useSubmissionGuard();
  const exportPending=matchesSubmission(navigation,pathname,["intent","export-policy"]);
  const enterprisePending=(feature:string)=>matchesSubmission(navigation,pathname,["feature",feature]);
  const master=pathname.replace(/\/$/,"")==="/settings/master";
  useEffect(()=>{
    // Keep previously shared bookmarks on the same login setting after the split.
    if(!master&&hash==="#login-location")void navigate("/settings/master#login-location",{replace:true});
  },[master,hash,navigate]);
  const [query,setQuery] = useState("");
  const {visible:menuVisible,token,smsHref} = useSettingsMenu();
  const directory=useMasterDirectory();
  const index=Boolean(master && directory);
  const showShortcut=(to:string) => menuVisible(to) && !(index && directory?.has(settingsPath(to)) && !/[?#]/.test(to));
  const needle = query.trim().toLocaleLowerCase();
  const rows = [...data.sections];

  const sections = rows.filter(section => section.show && !["/modules/sms","/settings/sms-management"].includes(section.to.split(/[?#]/,1)[0]) && showShortcut(section.to)).map(section => {
    const saved = token(section.to);
    const title = section.to === "/settings/payments" && saved ? saved[language] : t(section.title);
    return {...section,name:section.to === "/staff-permissions" ? rolesLabel : title,aliases:[saved?.en,saved?.bn]};
  }).filter(section => index || [section.name,section.title,section.to,section.description,...section.aliases].some(text => text?.toLocaleLowerCase().includes(needle)));
  return <section className="master-settings">
    {!index&&<header><h1>{master?(token("/settings/master")?.[language]??(bn?"মাস্টার সেটিংস":"Master Settings")):(token("/settings")?.[language]??t("General Settings"))}</h1></header>}
    {!index&&(!directory||data.canManageLicenses&&menuVisible("/settings/software-subscription"))&&<nav className="settings-workspace-tabs" aria-label={t("Settings")}>
      {!directory&&menuVisible("/settings")&&<Link to="/settings" aria-current={!master?"page":undefined}>{t("General Settings")}</Link>}
      {!directory&&typeof data.loginLocationRequired==="boolean"&&menuVisible("/settings/master")&&<Link to="/settings/master" aria-current={master?"page":undefined}>{bn?"মাস্টার সেটিংস":"Master Settings"}</Link>}
      {data.canManageLicenses&&menuVisible("/settings/software-subscription")&&<Link to="/settings/software-subscription#license-manager">{bn?"লাইসেন্স ম্যানেজার":"License Manager"}</Link>}
    </nav>}
    {master&&<div className="master-settings-controls">
    {data.securityAlerts>0&&menuVisible("/settings/security-audit-monitor")&&<p role="alert"><Link to="/settings/security-audit-monitor">{bn?"প্ল্যাটফর্ম নিরাপত্তা সতর্কতা":"Platform security alerts"} ({data.securityAlerts})</Link></p>}
    {data.showInventorySetup&&<Link to="/settings/enterprise-control" className="master-settings-card" data-menu-key="enterprise-control">{t("Enterprise Control & Setup")}</Link>}
    {typeof data.loginLocationRequired==="boolean"&&<LoginLocationSetting required={data.loginLocationRequired}/>}
    {data.demoSlots.map(s=><section key={s.key}><strong>{s.origin}</strong> · {s.activated?"Live":s.requested?"আবেদন এসেছে":s.account?"Demo":"খালি"}
      {s.requested&&!s.activated&&s.account&&s.company&&s.email?<DemoActivation slot={s.key} account={{id:s.account,company:s.company,email:s.email}}/>:null}</section>)}
    {data.demoRequests.map(account=><DemoActivation key={account.id} account={account}/>)}
    {data.demoPolicy&&<DemoSettings policy={data.demoPolicy}/>}
    {data.vatPreset&&<VatPresetSetting key={data.vatPreset.stored??""} setting={data.vatPreset}/>}
    {data.exportSettings&&<details id="report-export-controls"><summary>Report export controls</summary><Form method="post" onSubmit={event=>guardSubmit(event,exportPending)}><input type="hidden" name="intent" value="export-policy"/>
    <label>Mass export lock <select name="mode" defaultValue={data.exportSettings.locked?"on":"off"}><option value="off">OFF</option><option value="on">ON</option></select></label>
    <p>When enabled, staff need the bulk export permission for report and finance journal CSV downloads.</p><LoadingSubmitButton pending={exportPending}>Save</LoadingSubmitButton></Form>
    {data.exportAlerts.length>0&&<ul aria-label="Owner alerts">{data.exportAlerts.map((r,i)=><li key={i}>{r.created_at} · Blocked export by staff {r.actor_staff_id}</li>)}</ul>}</details>}
    {data.enterprise.length>0&&<details><summary>Enterprise features / এন্টারপ্রাইজ ফিচার</summary>
      {data.enterprise.map(f=><Form key={f.id+String(f.enabled)} method="post" onSubmit={event=>guardSubmit(event,enterprisePending(f.id))}><input type="hidden" name="feature" value={f.id}/>
       <label>{f.label} · {f.enabled?"ON":"OFF"} <select name="mode" defaultValue="inherit"><option value="inherit">Use ISP default</option><option value="on">ON</option><option value="off">OFF</option></select></label> <LoadingSubmitButton pending={enterprisePending(f.id)}>Save</LoadingSubmitButton></Form>)}</details>}
    </div>}
    {!index&&<div className="master-settings-shortcuts">
    {data.canManageLists && showShortcut("/settings/list-layout/clients") && <Link to="/settings/list-layout/clients" data-menu-key={token("/settings/list-layout/clients")?.key}>{t("Client List Settings")}</Link>}
    {data.canManageLists && showShortcut("/settings/list-layout/billing") && <Link to="/settings/list-layout/billing" data-menu-key={token("/settings/list-layout/billing")?.key}>{t("Billing List Settings")}</Link>}
    {data.canPostJournal&&showShortcut("/finance/journal")&&<Link to="/finance/journal">Accounting &amp; VAT journal</Link>}
    {data.canSetShifts&&showShortcut("/settings/attendance-shifts")&&<Link to="/settings/attendance-shifts">Attendance modes</Link>}
    {data.canUseField&&showShortcut("/field/tasks")&&<Link to="/field/tasks">Field dispatch</Link>}
    {data.canUseTurbo&&showShortcut("/customers/turbo-boost")&&<Link to="/customers/turbo-boost" data-menu-key="customers-turbo-boost">Turbo Boost</Link>}
    {data.canUseRetention&&showShortcut("/customer-retention")&&<Link to="/customer-retention" data-menu-key="customer-retention">Customer Retention &amp; Win-Back</Link>}
    {data.canConfigureWallets&&showShortcut("/finance/reseller-wallets")&&<Link to="/finance/reseller-wallets">POP &amp; reseller wallets</Link>}
    {data.canConfigureUpstream&&showShortcut("/settings/upstream-failover")&&<Link to="/settings/upstream-failover">Upstream traffic &amp; failover</Link>}
    </div>}
    {!index&&data.canConfigureConnectors&&showShortcut("/settings/network-connectors")&&<nav className="settings-workspace-tabs"><Link to="/settings/network-connectors">Network &amp; Connectors</Link></nav>}
    {!index&&<UnifiedSearchBar value={query} onQuery={setQuery} placeholder={t("Search settings")}/>}
    {!index&&<section className="master-settings-grid">{sections.map(section=><Link key={section.to} to={section.to === "/modules/sms" ? smsHref : section.to} className="master-settings-card" data-menu-key={token(section.to)?.key}><span><i aria-hidden="true">{token(section.to)?.icon}</i> {section.name}</span><p>{section.description}</p><b>Open section →</b></Link>)}</section>}
    {!index && !sections.length && <p role="status">{t("No matching sections")}</p>}
  </section>;
}

