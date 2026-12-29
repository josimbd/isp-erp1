import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import { Form, Link, useActionData, useLoaderData } from "react-router";
import { tenantSettingsAdmin } from "../lib/master-settings-access.server";
import { getStaffSession,isSameOrigin } from "../lib/auth.server";
import { assistantConfig,supportTenant,supportError,type SupportEnv } from "../lib/support-assistant.server";
import { useUiLanguage } from "../lib/use-ui-language";

async function administrator(env:SupportEnv,request:Request) {
  const user=await getStaffSession(env,request,false,{throwOnError:true});
  if(!user || !await tenantSettingsAdmin(env,user))throw supportError(user?403:401,"Tenant administrator access required");
  return user;
}
export async function loader({context,request}:LoaderFunctionArgs){
  const env=context.cloudflare.env as SupportEnv;
  const actor=await administrator(env,request);
  const config=await assistantConfig(env.DB,await supportTenant(env));
  const opticalAvailable=await import("../lib/optical/optical-identity.server").then(m=>m.opticalScopeForActor(env,actor,"configure")).then(()=>true).catch(()=>false);
  const technicians=await env.DB.prepare("SELECT id,name FROM staff WHERE is_active=1 AND lower(role)='technician' ORDER BY name,id").all<{id:number;name:string}>();
  return {config,opticalAvailable,technicians:technicians.results,bindings:{acs:!!env.GENIEACS_WIFI,cpe:!!env.ONU_CPE_WIFI}};
}
export async function action({context,request}:ActionFunctionArgs){
  const env=context.cloudflare.env as SupportEnv;
  const staff=await administrator(env,request);
  if(request.method!=="POST"||!isSameOrigin(request))return supportError(403,"Invalid request");
  const tenant=await supportTenant(env), form=await request.formData();
  const on=(key:string)=>form.get(key)==="on"?1:0;
  if(on("acs")&&!env.GENIEACS_WIFI||on("cpe")&&!env.ONU_CPE_WIFI)return supportError(409,"Connect the installation adapter before enabling it");
  const guide=String(form.get("guide")??"").trim(),rules=String(form.get("rules")??"").trim();
  if(guide.length>1600||rules.length>4000||rules.split("\n").some(line=>line.trim()&&!/^.{1,80}=>.{1,600}$/u.test(line)))return supportError(400,"Check the guide and knowledge rules");
  const tech=Number(form.get("technician")||0);
  if(!Number.isSafeInteger(tech)||tech<0||tech&&!await env.DB.prepare("SELECT id FROM staff WHERE id=? AND is_active=1 AND lower(role)='technician'").bind(tech).first())return supportError(400,"Select an active technician");
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO support_assistant_settings(tenant_id,portal_enabled,app_enabled,acs_enabled,cpe_enabled,technician_id,guide,knowledge_rules,notify_sms,notify_whatsapp) VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(tenant_id) DO UPDATE SET portal_enabled=excluded.portal_enabled,app_enabled=excluded.app_enabled,acs_enabled=excluded.acs_enabled,cpe_enabled=excluded.cpe_enabled,technician_id=excluded.technician_id,guide=excluded.guide,knowledge_rules=excluded.knowledge_rules,notify_sms=excluded.notify_sms,notify_whatsapp=excluded.notify_whatsapp`)
      .bind(tenant,on("portal"),on("app"),on("acs"),on("cpe"),tech||null,guide,rules,on("sms"),on("whatsapp")),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'support.connectors.update','support','tenant',?,?)")
      .bind(staff.staffId,tenant,JSON.stringify({acs:on("acs"),cpe:on("cpe"),technician:tech||null,portal:on("portal"),app:on("app")}))
  ]);
  return {saved:true};
}
export default function NetworkConnectors(){
  const {config:c,technicians,bindings,opticalAvailable}=useLoaderData<typeof loader>(),saved=useActionData<typeof action>();
  const {language}=useUiLanguage(),bn=language==="bn";
  return <main className="support-workspace"><nav aria-label="Settings"><Link to="/settings">Settings</Link> / <Link to="/settings/network-connectors" aria-current="page">Network &amp; Connectors</Link></nav>
    <h1>Network &amp; Connectors</h1>{opticalAvailable&&<div className="master-settings-shortcuts"><Link to="/settings/optical-distribution">{bn?"অপটিক্যাল সেটিংস":"Optical Distribution Settings"}</Link></div>}<Form method="post"><fieldset><legend>WiFi Password Change</legend>
      <p>{bn?"প্রথমে GenieACS, তারপর ONU/CPE। কোনোটিতে সহায়তা না পেলে রাউটার গাইড ও টেকনিশিয়ানের টিকিট চালু থাকে।":"Try GenieACS, then ONU/CPE. Unsupported or unconfigured devices use the router guide and technician ticket."}</p>
      <label><input type="checkbox" name="acs" disabled={!bindings.acs} defaultChecked={!!c.acs_enabled&&bindings.acs}/> ACS / TR-069 (GenieACS) {bindings.acs?"":"· "+(bn?"সংযোগ স্থাপন করা হয়নি":"Adapter unconfigured")}</label>
      <label><input type="checkbox" name="cpe" disabled={!bindings.cpe} defaultChecked={!!c.cpe_enabled&&bindings.cpe}/> ONU / CPE Management API {bindings.cpe?"":"· "+(bn?"সংযোগ স্থাপন করা হয়নি":"Adapter unconfigured")}</label>
      <label>{bn?"অগ্রাধিকারপ্রাপ্ত টেকনিশিয়ান":"Preferred technician"}<select name="technician" defaultValue={c.technician_id??""}><option value="">{bn?"শাখা ও POP অনুযায়ী অটো বরাদ্দ":"Assign by branch and POP"}</option>{technicians.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label>{bn?"রাউটার গাইডে ISP-র অতিরিক্ত নির্দেশনা":"Additional ISP router instructions"}<textarea name="guide" maxLength={1600} defaultValue={c.guide}/></label>
    </fieldset><fieldset><legend>Support Assistant</legend>
      <label><input name="portal" type="checkbox" defaultChecked={!!c.portal_enabled}/> Client portal</label>
      <label><input name="app" type="checkbox" defaultChecked={!!c.app_enabled}/> Customer app</label>
      <label><input name="sms" type="checkbox" defaultChecked={!!c.notify_sms}/> SMS · Android SIM relay</label>
      <label><input name="whatsapp" type="checkbox" defaultChecked={!!c.notify_whatsapp}/> WhatsApp · tenant relay</label>
      <label>{bn?"প্রতি লাইনে একটি নিয়ম (শব্দ => উত্তর)":"One knowledge rule per line (keyword => answer)"}<textarea name="rules" maxLength={4000} defaultValue={c.knowledge_rules}/></label>
    </fieldset><button type="submit">{bn?"সেভ করুন":"Save settings"}</button>{saved?.saved&&<p role="status">{bn?"সেটিংস সেভ হয়েছে":"Settings saved"}</p>}</Form>
  </main>;
}
