import {RestoreSectionDefaults} from "../components/RestoreSectionDefaults";
import {StudioShell} from "../components/StudioShell";
import {settingsAreaAccess,tenantSettingsAdmin} from "../lib/master-settings-access.server";
import {TenantLocalizationEditor} from "../components/TenantLocalizationEditor";
import { SettingsWorkspaceNav } from "../components/SettingsWorkspaceNav";
import {readTenantLocalization,saveTenantLocalization,saveTenantTaxDraft} from "../lib/tenant-localization.server";
import {localizationKeys} from "../lib/tenant-localization";
import {hasPermission} from "../lib/auth.server";
import {useEffect,useRef,useState} from "react";
import {Link,useLoaderData,useRevalidator,type LoaderFunctionArgs,type ActionFunctionArgs} from "react-router";
import {canonicalMenu} from "../lib/sidebar-menu";
import {editPage,requireUi,type UiEnv} from "../lib/ui-settings.server";
import {BillReceiveDesignEditor,BillReceiveDesignPreview} from "../components/BillReceiveDesignEditor";
import {assertBillReceiveDesign} from "../lib/bill-receive-design";
import {UiEditor} from "../components/UiEditor";
import {paintStyle} from "../components/PublishedUi";
import {LoginDesignPreview} from "../components/LoginDesignPreview";
import {defaultUi,imageUrl} from "../lib/ui-catalog";
import {useUiLanguage} from "../lib/use-ui-language";
import {downloadSettings,readSettings} from "../lib/ui-files.client";
import {RolesPanel} from "../components/UiRoles";
import type {UiConfig} from "../lib/ui-types";
const initialTabFor=(tab:string|null)=>tab==="menu"?2:tab==="login"?8:tab==="bill-receive"?9:tab==="localization"?10:tab==="contact"?11:0;
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as UiEnv,actor=await requireUi(env,request,"ui.customize");
 const canLocalize=["admin","super_admin"].includes(actor.role)&&hasPermission(actor,"ui.publish");
 const urlTab=new URL(request.url).searchParams.get("tab");
 if(!await settingsAreaAccess(env,actor,"ui_studio")){
  if(urlTab!=="localization"||!canLocalize||!await tenantSettingsAdmin(env,actor))throw new Response("Platform settings access required",{status:403});
  // Keep the existing tenant localization form without loading the full UI draft or history.
  return {tenantLocalizationOnly:true as const,localization:await readTenantLocalization(env).catch(()=>null)};
 }
 const requested=initialTabFor(urlTab);
 return {tenantLocalizationOnly:false as const,...await editPage(env,actor),initialTab:requested===10&&!canLocalize?0:requested,canLocalize,localization:canLocalize?await readTenantLocalization(env).catch(()=>null):null};
}
export async function action({request,context}:ActionFunctionArgs){
 const env=context.cloudflare.env as UiEnv,actor=await requireUi(env,request,"ui.publish");
 if(!["admin","super_admin"].includes(actor.role)||!hasPermission(actor,"ui.customize")||!await tenantSettingsAdmin(env,actor))throw new Response("Permission required",{status:403});
 if(!request.headers.get("Content-Type")?.startsWith("application/x-www-form-urlencoded")||Number(request.headers.get("Content-Length")||0)>16000)throw new Response("Invalid profile request",{status:400});
 const raw=await request.text();if(raw.length>16000)throw new Response("Profile too large",{status:413});
 const form=new URLSearchParams(raw);
 if(form.get("intent")==="save-tax-draft"){
  const on=form.get("tax_enabled")==="1",off=form.get("tax_enabled")==="0";
  const keys=["intent","revision","tax_enabled",...(on?["tax_label","tax_rate","tax_registration_no","tax_inclusive"]:[])];
  if((!on&&!off)||[...form.keys()].length!==keys.length||keys.some(k=>form.getAll(k).length!==1)||!/^\d{1,15}$/.test(form.get("revision")??"")||
     on&&form.get("tax_inclusive")!=="0"&&form.get("tax_inclusive")!=="1")throw new Response("Invalid tax draft request",{status:400});
  try{
   await saveTenantTaxDraft(env,actor,Number(form.get("revision")),on?{enabled:true,label:form.get("tax_label"),rate:form.get("tax_rate"),registrationNo:form.get("tax_registration_no"),inclusive:form.get("tax_inclusive")==="1"}:{enabled:false});
   return {saved:true,message:"Tax preferences saved as a draft. Billing remains unchanged."};
  }catch(e){return {saved:false,message:e instanceof Response&&e.status===409?"Profile changed; reload before saving.":"Tax draft could not be saved. Verify migration and fields."};}
 }
 const expected=["intent","revision",...localizationKeys];
 if([...form.keys()].length!==expected.length||expected.some(k=>form.getAll(k).length!==1)||form.get("intent")!=="save-localization-profile"||!/^\d{1,15}$/.test(form.get("revision")??""))throw new Response("Invalid profile request",{status:400});
 const profile:Record<string,unknown>=Object.fromEntries(localizationKeys.map(k=>[k,form.get(k)]));
 for(const k of ["currency_decimals","fiscal_year_start_month"]){const value=profile[k];profile[k]=typeof value==="string"&&/^\d{1,2}$/.test(value)?Number(value):null;}
 try{await saveTenantLocalization(env,actor,Number(form.get("revision")),profile);return {saved:true,message:"Localization profile saved (preview only)."};}
 catch(e){return {saved:false,message:e instanceof Response&&e.status===409?"Profile changed; reload before saving.":"Profile could not be saved. Verify fields, installation identity and migration."};}
}
const modules=[
 ["Brand identity","ব্র্যান্ড পরিচিতি",["branding"]],["Dashboard cards","ড্যাশবোর্ড কার্ড",["widgets"]],["Navigation","মেনু ও নেভিগেশন",["navigation","actions"]],
 ["Theme & typography","থিম ও ফন্ট",["theme","appearanceOverrides"]],["Roles & access","রোল ও অনুমতি",[]],["Forms & tables","ফর্ম ও তালিকা",["forms","tables"]],
 ["Invoices & receipts","ইনভয়েস ও রসিদ",["documents"]],["Backup & history","ব্যাকআপ ও ইতিহাস",[]],["Login page","লগইন পেজ",["branding"]],["Bill Receive","বিল গ্রহণ",[]],["Localization profile","লোকালাইজেশন প্রোফাইল",[]],
 ["Contact information","যোগাযোগের তথ্য",[]],
] as const;
export default function Customizer(){
 const data=useLoaderData<typeof loader>();
 if(data.tenantLocalizationOnly)return <main className="uc"><TenantLocalizationEditor state={data.localization}/></main>;
 return <PlatformCustomizer data={data}/>;
}
function PlatformCustomizer({data}:{data:Extract<Awaited<ReturnType<typeof loader>>,{tenantLocalizationOnly:false}>}){
 const {language}=useUiLanguage(),bn=language==="bn",l=(en:string,bd:string)=>bn?bd:en;
 const revalidator=useRevalidator(),[tab,setTab]=useState(data.initialTab),[config,setConfig]=useState(data.config),[version,setVersion]=useState(data.version),[base,setBase]=useState(data.base),[dirty,setDirty]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[night,setNight]=useState(false);
 const [billLanguage,setBillLanguage]=useState<"bn"|"en">(language==="bn"?"bn":"en");
 useEffect(()=>setTab(data.initialTab),[data.initialTab]);
 const previousRequest=useRef({signature:"",id:""});
 const can=(p:string)=>data.permissions.includes("*")||data.permissions.includes(p);
 const changed=(c:UiConfig)=>{setConfig(c);setDirty(true);setMessage("");};
 const designError=(()=>{try{if(config.billReceiveDesign!==undefined)assertBillReceiveDesign(config.billReceiveDesign);return false;}catch{return true;}})();
 async function save(op:string,next=config,restore?:number){
  if(busy||((op==="draft"||op==="publish")&&designError))return;setBusy(true);setMessage("");
  try{
   const payload={op,config:next,version,base,restore};const signature=JSON.stringify(payload);
   if(previousRequest.current.signature!==signature)previousRequest.current={signature,id:crypto.randomUUID()};
   const res=await fetch("/api/ui-settings",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...payload,requestId:previousRequest.current.id})});
   if(!res.ok){const raw=await res.text();let error=raw;try{error=JSON.parse(raw).error||raw;}catch{}throw Error(error);}
   const result=await res.json() as {revision:number;version:number};
   if(op==="reset"||op==="restore"){window.location.reload();return;}
   setConfig({...next,navigation:{...next.navigation,items:canonicalMenu(next.navigation.items)}});setVersion(result.version);if(op!=="draft")setBase(result.revision);setDirty(false);
   setMessage(op==="draft"?l("Draft saved","খসড়া সংরক্ষিত"):l("Published","প্রকাশিত"));await revalidator.revalidate();
  }catch(e){setMessage(String(e instanceof Error?e.message:e));}finally{setBusy(false);}
 }
 async function exportFile(format:"xlsx"|"json"){try{const response=await fetch("/api/ui-settings");if(!response.ok)throw Error(await response.text());await downloadSettings(await response.json(),format);}catch(e){setMessage(String(e));}}

 const preset=config.theme.presets.find(v=>v.key===config.theme.activePreset)||config.theme.presets[0];
 const palette=preset?.[night?"dark":"light"],logo=imageUrl(config.branding.logoMode,config.branding.logoAsset,"/jupiter-logo.svg");
 const [uploading,upload]=useState(false);
 const latest=useRef(config);
 latest.current=config;
 async function replaceImage(purpose:"logo"|"favicon",file:File){
  if(!can("ui.brand.assets")||busy||uploading)return;
  upload(true);setMessage("");
  try{
   const body=new FormData();body.set("file",file);body.set("purpose",purpose);
   const response=await fetch("/api/ui-settings/assets",{method:"POST",body});
   if(!response.ok)throw Error();
   const {asset}=await response.json() as {asset:string};
   if(!asset)throw Error();
   const current=latest.current;
   changed({...current,branding:{...current.branding,[purpose+"Asset"]:asset,[purpose+"Mode"]:"uploaded"}});
  }catch{setMessage(l("Could not upload this image. Try another file.","ছবিটি আপলোড হয়নি। অন্য ছবি বেছে নিন।"));}
  finally{upload(false);}
 }
 const customizeColor=(key:"primary"|"header"|"sidebar"|"button",value:string)=>{
  const mode=night?"dark":"light";
  const presets=config.theme.presets.map(item=>item.key!==preset?.key?item:
   {...item,[mode]:{...item[mode],[key]:value}});
  changed({...config,theme:{...config.theme,presets}});
 };
 const restoreSection=()=>{
  const defaults=defaultUi();
  const previous=latest.current;
  if(tab===0){
   const {companyName,logoMode,logoAsset,faviconMode,faviconAsset}=defaults.branding;
   return save("publish",{...previous,branding:{...previous.branding,companyName,logoMode,logoAsset,faviconMode,faviconAsset},theme:defaults.theme});
  }
  if(tab===3)return save("publish",{...previous,theme:defaults.theme,appearanceOverrides:defaults.appearanceOverrides});
  if(tab===9)return save("publish",{...previous,billReceiveDesign:defaults.billReceiveDesign});
  if(tab===2)return save("publish",{...previous,navigation:defaults.navigation});
  if(tab===1)return save("publish",{...previous,widgets:defaults.widgets});
 };
 const showSave=![4,7,10].includes(tab)||dirty;
 const preview=tab===9?<BillReceiveDesignPreview config={config.billReceiveDesign??{}} bn={billLanguage==="bn"} night={night}/>:palette&&(
   <section className="brand-sample" aria-label={l("Live preview","সরাসরি দেখুন")} style={{background:palette.background,color:palette.text,fontFamily:config.theme.typography.fontFamily}}>
    <header className="studio-tools" style={{background:palette.header,color:palette.headerText}}>
      {logo&&<img src={logo} alt=""/>}<b>{config.branding.companyName}</b>
    </header>
    <div>
      <aside style={{background:palette.sidebar,color:palette.sidebarText}}>{l("Dashboard","ড্যাশবোর্ড")}</aside>
      <article style={{...Object.assign({background:palette.card},paintStyle(config.widgets.find(w=>w.visible)?.style||config.theme.defaultCard))}}>
        <small style={{color:palette.primary}}>{l("Monthly bill","মাসিক বিল")}</small>
        <strong style={{fontSize:config.theme.typography.cardNumber.size,fontWeight:config.theme.typography.cardNumber.weight}}>৳ 525</strong>
        <span style={{display:"inline-block",padding:"5px 9px",borderRadius:6,background:palette.button,color:palette.buttonText}}>{l("View bill","বিল দেখুন")}</span>
      </article>
    </div>
   </section>);
 return <StudioShell active="brand" dirty={dirty||uploading} title={tab===0?undefined:modules[tab][bn?1:0]}
  extra={<details className="studio-more"><summary>{l("More settings","আরও সেটিংস")}</summary>
    <div className="studio-tools">{modules.map(([en,bd],i)=>i===10&&!data.canLocalize?null:
      <button type="button" key={en} aria-pressed={i===tab} onClick={()=>setTab(i)}>{l(en,bd)}</button>)}</div>
    <SettingsWorkspaceNav visible={{payments:can("payment.view")||can("payment.configure"),mfs:can("sms.manage"),roles:can("staff.roles.manage")||can("roles.manage"),settlements:can("payments.settlement.view")||can("payments.settlement.settings")}}/>
  </details>}
  actions={showSave&&<div className="studio-tools">
   {can("ui.publish")&&<button disabled={busy||uploading||!dirty||designError} onClick={()=>save("draft")}>{l("Save draft","খসড়া রাখুন")}</button>}
   <button className="pg-primary" disabled={busy||uploading||(!dirty&&(!version||!can("ui.publish")))||designError} onClick={()=>save(can("ui.publish")?"publish":"draft")}>
    {busy?l("Saving…","সংরক্ষণ হচ্ছে…"):can("ui.publish")?l("Save Changes","পরিবর্তন সংরক্ষণ করুন"):l("Save draft","খসড়া রাখুন")}
   </button>
  </div>}>
 <div className="uc">
 {designError&&<p className="uc-status" role="alert">{l("Check Bill Receive labels and contrast before saving. The preview uses safe defaults.","সংরক্ষণের আগে বিল গ্রহণের লেখা ও রঙের কনট্রাস্ট দেখুন। প্রিভিউতে নিরাপদ রং ও লেখা ব্যবহার হচ্ছে।")}</p>}
 {message&&<p className="uc-status" role="status">{message}</p>}
 <section className="uc-panel">
 {tab===0&&<>
  <div className="pg-workspace">
   <div className="pg-left">
    <div className="studio-grid">
     <label>{l("Company name","প্রতিষ্ঠানের নাম")}
      <input value={config.branding.companyName} onChange={e=>changed({...config,branding:{...config.branding,companyName:e.target.value}})}/>
     </label>
    </div>
    {can("ui.brand.assets")&&<div className="studio-grid">{(["logo","favicon"] as const).map(purpose=>{
      const url=purpose==="logo"?logo:imageUrl(config.branding.faviconMode,config.branding.faviconAsset,"/favicon.ico");
      return <label key={purpose}>{purpose==="logo"?l("Logo","লোগো"):l("Browser icon (favicon)","ব্রাউজারের আইকন")}
       {url&&<img alt="" src={url}/>}
       <input type="file" accept="image/png,image/webp,image/jpeg,image/x-icon" disabled={busy||uploading} onChange={e=>{
        const file=e.currentTarget.files?.[0];e.currentTarget.value="";if(file)void replaceImage(purpose,file);
       }}/>
      </label>;
    })}</div>}
    <h3>{l("Choose a theme","রঙের ধরন বেছে নিন")}</h3>
    <div className="studio-tools">{config.theme.presets.map(item=>
     <button type="button" key={item.key} aria-pressed={preset?.key===item.key} onClick={()=>changed({...config,theme:{...config.theme,activePreset:item.key}})}>
       <span className="swatch" style={{background:item[night?"dark":"light"].primary}}/>{item.label[language]}
     </button>)}</div>
    {palette&&<div className="studio-grid">{(["primary","header","sidebar","button"] as const).map((key,i)=>
     <label key={key}>{[l("Main color","মূল রং"),l("Top bar","উপরের বার"),l("Sidebar","পাশের মেনু"),l("Buttons","বাটন")][i]}
      <input type="color" value={palette[key]} onChange={e=>customizeColor(key,e.target.value)}/>
     </label>)}</div>}
   </div>
   <div className="pg-right">
    <div className="studio-row"><h3>{l("Live preview","সরাসরি দেখুন")}</h3>
     <button type="button" aria-pressed={night} onClick={()=>setNight(!night)}>{night?l("Dark","গাঢ়"):l("Light","হালকা")}</button>
    </div>{preview}<small>{l("Sample data","নমুনা তথ্য")}</small>
    {can("settings.appearance.manage")&&<button type="button" onClick={()=>window.dispatchEvent(new Event("erp-open-appearance-studio"))}>{l("Fonts and display","ফন্ট ও পর্দা")}</button>}
   </div>
  </div>
  <details className="studio-group"><summary>{l("More brand options","ব্র্যান্ডের আরও সেটিংস")}</summary>
   <UiEditor section="branding" config={config} bn={bn} canUpload={can("ui.brand.assets")} onChange={changed}/>
  </details>
 </>}
 {tab===11&&<div className="studio-grid">
   <label>{l("Helpline","হেল্পলাইন")}<input type="tel" maxLength={45} value={config.branding.helpline}
     onChange={e=>changed({...config,branding:{...config.branding,helpline:e.target.value}})}/></label>
   <label>{l("Office address","অফিসের ঠিকানা")}<textarea maxLength={500} rows={3} value={config.branding.address}
     onChange={e=>changed({...config,branding:{...config.branding,address:e.target.value}})}/></label>
 </div>}
 {tab===8&&<LoginDesignPreview branding={config.branding} theme={config.theme} bn={bn} night={night}/>}
 {tab!==0&&<>{modules[tab][2].map(section=><UiEditor key={section} section={section} loginPage={tab===8} config={config} bn={bn} canUpload={can("ui.brand.assets")} onChange={changed}/>)}</>}
 {can("ui.publish")&&can("ui.reset")&&[0,1,2,3,9].includes(tab)&&
   <RestoreSectionDefaults busy={busy||dirty||uploading||!!version}
    description={["Reset only "+modules[tab][0]+". Saved business records are kept.", "শুধু "+modules[tab][1]+" আগের অবস্থায় ফিরবে। সংরক্ষিত রেকর্ড থাকবে।"]} restore={restoreSection}/>}
 {tab===10&&data.canLocalize&&<TenantLocalizationEditor key={data.localization?.revision??0} state={data.localization}/>}
 {tab===9&&<BillReceiveDesignEditor config={config.billReceiveDesign??{}} bn={bn} night={night} lang={billLanguage} onLanguage={setBillLanguage} onChange={v=>changed({...config,billReceiveDesign:v})}/>}
 {tab===4&&<RolesPanel bn={bn} administrator={["admin","super_admin"].includes(data.role)}/>}
 {tab===6&&can("settings.invoice_brand.manage")&&<div className="uc-tools"><Link to="/settings/invoice-brand">{l("Upload or change invoice logo","ইনভয়েসের লোগো আপলোড বা পরিবর্তন করুন")}</Link></div>}
 {tab===5&&<div className="uc-tools"><Link to="/settings/list-layout/clients">{l("Client List columns & actions","গ্রাহক তালিকার কলাম ও অ্যাকশন")}</Link><Link to="/settings/list-layout/billing">{l("Billing List columns & actions","বিল তালিকার কলাম ও অ্যাকশন")}</Link><Link to="/customers/new">{l("Client form","গ্রাহক ফর্ম")}</Link></div>}
 {tab===7&&<><div className="uc-tools">{can("ui.settings.export")&&<><button onClick={()=>exportFile("json")}>JSON ↓</button><button onClick={()=>exportFile("xlsx")}>Excel ↓</button></>}
 {can("ui.settings.import")&&can("ui.publish")&&<label className="uc-field">{l("Import settings","সেটিংস আমদানি")}<input type="file" accept=".json,.xlsx" onChange={async e=>{const f=e.target.files?.[0];if(!f)return;try{const next=await readSettings(f);if(window.confirm(l("Publish imported settings?","আমদানি করা সেটিংস প্রকাশ করবেন?")))await save("import",next);}catch(err){setMessage(String(err));}}}/></label>}
 <Link to="/backup-settings">{l("Database backups","ডেটাবেস ব্যাকআপ")}</Link></div><h3>{l("Publication history","প্রকাশের ইতিহাস")}</h3>{data.history.map(h=><div className="uc-log" key={h.id}><b>#{h.id} · {h.operation}</b><span>{h.name} · {h.created_at} UTC</span>{can("ui.publish")&&<button disabled={busy} onClick={()=>window.confirm(l("Restore this revision?","এই সংস্করণ ফিরিয়ে আনবেন?"))&&save("restore",config,h.id)}>{l("Restore","ফিরিয়ে আনুন")}</button>}</div>)}
 </>}
 {tab!==0&&![4,7,10,11].includes(tab)&&<details className="studio-group" open={tab===9}>
  <summary>{l("Preview","প্রিভিউ")}</summary>
  <button onClick={()=>setNight(!night)}>{night?l("Dark","গাঢ়"):l("Light","হালকা")}</button>{preview}
 </details>}
 </section></div></StudioShell>;
}
