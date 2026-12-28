import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import { Form,Link,useActionData,useLoaderData,useNavigation } from "react-router";
import {useState} from "react";
import {LoadingSubmitButton,useSubmissionGuard} from "../components/LoadingSubmitButton";
import {useUiLanguage} from "../lib/use-ui-language";
import {opticalScope,opticalFail,mutationReceipt,type OpticalEnv} from "../lib/optical/optical-identity.server";
import "../styles/settings-workspace.css";
import "../components/optical/optical-distribution.css";
export async function loader({context,request}:LoaderFunctionArgs){
 const s=await opticalScope(context.cloudflare.env as OpticalEnv,request,"configure");
 const ready=!!await s.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='optical_workspace_settings'").first().catch(()=>null);
 return {settings:s.settings,ready,requestId:crypto.randomUUID()};
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as OpticalEnv;const {isSameOrigin}=await import("../lib/auth.server");
 if(request.method!=="POST"||!isSameOrigin(request))opticalFail("Cross-origin request blocked",403);
 const s=await opticalScope(env,request,"configure"),f=await request.formData(),enabled=f.get("enabled")==="on"?1:0,auto=enabled&&f.get("auto_sync_enabled")==="on"?1:0;
 const ref=f.get("request_id");return mutationReceipt(s,{request_id:ref,enabled,auto_sync_enabled:auto},s.tenant,[s.db.prepare("INSERT INTO optical_workspace_settings(tenant_id,enabled,auto_sync_enabled) VALUES(?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET enabled=excluded.enabled,auto_sync_enabled=excluded.auto_sync_enabled,updated_at=CURRENT_TIMESTAMP").bind(s.tenant,enabled,auto)],"settings");
}
type OpticalSettingsData=Awaited<ReturnType<typeof loader>>;
function OpticalSettingsForm({settings,requestId}:{settings:OpticalSettingsData["settings"];requestId:string}){
 const {language}=useUiLanguage(),bn=language==="bn";
 const result=useActionData<typeof action>(),navigation=useNavigation(),guard=useSubmissionGuard();
 const [enabled,setEnabled]=useState(!!settings.enabled),[auto,setAuto]=useState(!!settings.auto_sync_enabled);
 const busy=navigation.state!=="idle",changed=enabled!==!!settings.enabled||auto!==!!settings.auto_sync_enabled;
 const options=[
  {id:"enabled",title:bn?"অপটিক্যাল ডিস্ট্রিবিউশন":"Show Optical Distribution",description:bn?"বন্ধ রাখলে অপটিক্যাল মেনু এবং ডেটা অ্যাক্সেস লুকানো থাকবে।":"When off, the module is hidden and all data access is denied.",value:enabled,update:setEnabled},
  {id:"auto_sync_enabled",title:bn?"স্বয়ংক্রিয় ডিভাইস শনাক্তকরণ":"Allow automatic discovery projection",description:bn?"আগে সংগৃহীত টেলিমেট্রি থেকে ONU ও নেটওয়ার্ক তথ্য পড়বে। ডিভাইসে কোনো কমান্ড পাঠাবে না।":"Reads previously committed telemetry only. It does not send device commands.",value:auto,update:setAuto}
 ];
 return <Form method="post" onSubmit={event=>guard(event,busy)} className="optical-settings-form">
  <input type="hidden" name="request_id" value={requestId}/>
  {options.map(option=><div key={option.id} className="login-location-setting" data-section-key={"optical-"+option.id}>
   {option.value&&<input type="hidden" name={option.id} value="on"/>}
   <div><strong>{option.title}</strong><p id={option.id+"-help"}>{option.description}</p></div>
   <div className="login-location-actions"><button type="button" role="switch" aria-label={option.title} aria-describedby={option.id+"-help"} aria-checked={option.value} disabled={busy} onClick={()=>option.update(v=>!v)}>{option.value?"ON":"OFF"}</button></div>
  </div>)}
  {!enabled&&auto&&<p className="optical-setting-notice" role="status">{bn?"মডিউল OFF থাকলে অটো-সিঙ্কও OFF হিসেবে সেভ হবে।":"Auto-sync will be saved as OFF while the module is off."}</p>}
  <div className="optical-settings-footer login-location-actions">
    <p role="status">{changed?(bn?"পরিবর্তন কার্যকর করতে সেভ করুন।":"Save to apply changes."):result?.success?(bn?"সেটিংস সেভ হয়েছে।":"Settings saved."):""}</p>
    <LoadingSubmitButton type="submit" pending={busy} disabled={!changed}>{bn?"সেভ করুন":"Save settings"}</LoadingSubmitButton>
  </div>
 </Form>;
}
export default function OpticalSettingsPage(){
 const {settings,ready,requestId}=useLoaderData<typeof loader>(),{language}=useUiLanguage(),bn=language==="bn";
 return <main className="master-settings optical-settings-workspace">
  <header className="optical-settings-heading">
   <div><p>{bn?"মাস্টার সেটিংস / নেটওয়ার্ক ও এলাকা":"Master Settings / Network & Area Configuration"}</p><h1>{bn?"অপটিক্যাল ডিস্ট্রিবিউশন সেটিংস":"Optical Distribution Settings"}</h1><p>{bn?"মডিউল নিয়ন্ত্রণ, ডিভাইস শনাক্তকরণ ও ফাইবার ডিস্ট্রিবিউশন।":"Manage module visibility, device discovery and fiber distribution."}</p></div>
   <span className="optical-settings-state" data-enabled={ready&&!!settings.enabled?"yes":"no"}>{ready&&settings.enabled?"ON":"OFF"}</span>
  </header>
  <nav className="settings-workspace-tabs" aria-label={bn?"সেটিংস বিভাগ":"Settings sections"}>
   <Link to="/settings/network-connectors">{bn?"নেটওয়ার্ক ও কানেক্টর":"Network & Connectors"}</Link>
   <Link to="/settings/optical-distribution" aria-current="page">{bn?"অপটিক্যাল সেটিংস":"Optical Distribution Settings"}</Link>
  </nav>
  {!ready?<section className="login-location-setting"><div><strong>{bn?"অপটিক্যাল মডিউল প্রস্তুত নয়":"Optical module unavailable"}</strong><p>{bn?"অনুমোদিত অপটিক্যাল মাইগ্রেশন এখনও ইনস্টল হয়নি। ফিচার বন্ধ থাকবে।":"Reviewed optical migration is not installed. The feature remains off."}</p></div></section>:<>
   <h2 className="optical-settings-section-title">{bn?"মডিউল ও অটোমেশন":"Module & automation"}</h2>
   <OpticalSettingsForm key={requestId} settings={settings} requestId={requestId}/>
   {settings.enabled&&<section className="login-location-setting optical-settings-open"><div><strong>{bn?"অপটিক্যাল নেটওয়ার্ক ওয়ার্কস্পেস":"Optical network workspace"}</strong><p>{bn?"PON প্রোফাইল, স্প্লিটার, লস বাজেট ও TJ Box পরিচালনা করুন।":"Manage PON profiles, splitters, loss budgets and TJ boxes."}</p></div><div className="master-settings-shortcuts"><Link to="/network/optical-distribution">{bn?"অপটিক্যাল ডিস্ট্রিবিউশন খুলুন →":"Open Optical Distribution & configure PON and loss profiles"}</Link></div></section>}
  </>}
 </main>;
}
