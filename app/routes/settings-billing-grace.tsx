import {presetOptions,savePresets} from "../lib/onboarding-settings.server";
import {syncNext} from "../lib/onboarding-sync.server";
import {PresetSettings,BillingPolicy,ExpirationPolicy} from "../components/ClientPresetSettings";
import {readBillingSchedule} from "../lib/billing-schedule.server";
import {billPreferences} from "../lib/billing-portal.server";
import {Form,useActionData,useLoaderData,type LoaderFunctionArgs,type ActionFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,readActiveRoles,type AuthEnv} from "../lib/auth.server";
import {defaultGraceRules} from "../lib/customer-grace";
import {installationTenant} from "../lib/installation-identity.server";
import {useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";

const graceSchemaReady=new WeakSet<D1Database>();
async function ensureGraceLimits(db:D1Database){
 if(graceSchemaReady.has(db))return;
 await db.prepare(`CREATE TABLE IF NOT EXISTS staff_grace_limits (
  tenant_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  can_grant_grace_period INTEGER NOT NULL CHECK (can_grant_grace_period IN (0,1)),
  max_days INTEGER CHECK (max_days >= 0),
  max_per_cycle INTEGER CHECK (max_per_cycle >= 0),
  revision INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, subject)
)`).run();
 graceSchemaReady.add(db);
}
async function manager({context,request}:LoaderFunctionArgs|ActionFunctionArgs){
  const env=context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,request);
  if(!actor||!hasPermission(actor,"settings.billing_grace.manage"))throw new Response("Grace settings permission required",{status:403});
  const owner=["admin","super_admin"].includes(actor.role)&&!await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first();
  return {db:env.DB,env,actor,owner};
}
export async function loader(input:LoaderFunctionArgs){
  const {db,env,owner,actor}=await manager(input);
  const wide=owner&&!await db.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first();
  const presets=wide?await presetOptions(env,actor):null;
  const schedule=wide&&hasPermission(actor,"billing.view")&&hasPermission(actor,"billing.create_invoice")?await readBillingSchedule(db).catch(()=>null):null;
  const canRestrict=wide&&hasPermission(actor,"network.mikrotik.view")&&hasPermission(actor,"network.mikrotik.manage")&&hasPermission(actor,"payments.settlement.settings")&&(actor.role==="super_admin"||hasPermission(actor,"payment.configure"));
  const rows=await db.prepare("SELECT key,value FROM settings WHERE key IN ('auto_off_grace_days','suspend_grace_days','auto_off_enabled','auto_off_time_dhaka')").all<{key:string;value:string}>();
  let subjects:{key:string;name:string}[]=[],limits:Limit[]=[];
  if(owner){
    const tenant=await installationTenant(env);
    await ensureGraceLimits(db);
    const [people,rows]=await Promise.all([
      readActiveRoles(predicate=>db.prepare(`SELECT 'staff:'||id key,name FROM staff WHERE is_active=1 UNION ALL
        SELECT 'role:'||id,role_key FROM roles WHERE ${predicate} ORDER BY name`).all<{key:string;name:string}>(),false),
      db.prepare("SELECT * FROM staff_grace_limits WHERE tenant_id=?").bind(tenant).all<Limit>()]);
    subjects=people.results;limits=rows.results;
  }
  const values=Object.fromEntries(rows.results.map(r=>[r.key,r.value])) as Record<string,string>;
  const prefs=canRestrict?await billPreferences(env):null;
  const profiles=prefs?(await db.prepare("SELECT r.id,r.name,p.profile_name,p.remote_address FROM mikrotik_ppp_profiles p JOIN erp_mikrotik_routers r ON r.id=p.router_id WHERE r.is_active=1 AND length(trim(p.remote_address)) BETWEEN 1 AND 128 ORDER BY r.name,p.profile_name").all<{id:number;name:string;profile_name:string;remote_address:string}>()).results.filter(p=>!/^([\d.:/,\-]+)$|[\x00-\x1f]/.test(p.remote_address)):[];
  const saved=prefs?(await db.prepare("SELECT router_id,profile_name,pool_name,radius_enabled,hotspot_enabled FROM billing_expired_access WHERE tenant_id=?").bind(prefs.tenant).all<{router_id:number;profile_name:string;pool_name:string;radius_enabled:number;hotspot_enabled:number}>()).results:[];
  const expiry=wide?{automatic:values.auto_off_enabled==="true",time:values.auto_off_time_dhaka||"00:05",grace:Number(values.auto_off_grace_days??7),redirect:!!prefs?.redirect,restrict:canRestrict,profiles,saved}:null;
  return {presets,expiry,schedule,values,owner,subjects,limits};
}
export async function action(input:ActionFunctionArgs){
  if(input.request.method!=="POST"||!isSameOrigin(input.request))throw new Response("Invalid request",{status:403});
  const {db,actor,env,owner}=await manager(input), form=await input.request.formData(), rule=String(form.get("rule")||""), value=String(form.get("days")??""), previous=String(form.get("previous")??"");
  if(form.get("intent")==="presets")return savePresets(env,actor,form);
  if(form.get("intent")==="sync-comments")return syncNext(env,actor,input.request,form);
  if(form.get("intent")==="limits"){
    if(!owner)throw new Response("Installation owner required",{status:403});
    await ensureGraceLimits(db);
    const tenant=await installationTenant(env),subject=String(form.get("subject")||"");
    const [kind,id]=subject.split(":");
    const sources={staff:"SELECT id FROM staff WHERE id=? AND is_active=1",
      role:"SELECT id FROM roles WHERE id=? AND is_active=1"};
    if(!Object.hasOwn(sources,kind)||!id||subject!==kind+":"+id||
       !(kind==="role"?await readActiveRoles(p=>db.prepare("SELECT id FROM roles WHERE id=? AND "+p).bind(id).first(),false):await db.prepare(sources.staff).bind(id).first()))throw new Response("Unknown staff or role",{status:400});
    const limit=(key:string)=>{const raw=String(form.get(key)??"").trim();if(!raw)return null;
      if(!/^\d{1,5}$/.test(raw))throw new Response("Invalid limit",{status:400});return Number(raw);};
    const days=limit("maxDays"),count=limit("maxCount"),allowed=form.get("can_grant_grace_period")==="on"?1:0;
    const revision=Number(form.get("revision"));
    if(!Number.isSafeInteger(revision)||revision<0)throw new Response("Invalid revision",{status:400});
    const save=revision===0?db.prepare("INSERT OR IGNORE INTO staff_grace_limits(tenant_id,subject,can_grant_grace_period,max_days,max_per_cycle) VALUES(?,?,?,?,?)").bind(tenant,subject,allowed,days,count):
      db.prepare("UPDATE staff_grace_limits SET can_grant_grace_period=?,max_days=?,max_per_cycle=?,revision=revision+1 WHERE tenant_id=? AND subject=? AND revision=?").bind(allowed,days,count,tenant,subject,revision);
    const [res]=await db.batch([save,db.prepare("INSERT INTO system_logs(level,category,message,entity_type,staff_id) SELECT 'info','billing',?,'grace_policy',? WHERE changes()=1")
        .bind(JSON.stringify({subject,allowed,days,count,revision:revision+1}),actor.staffId)]);
    if(!res.meta.changes)return Response.json({error:"Settings changed. Reload before saving."},{status:409});
    return {error:""};
  }
  if(!Object.hasOwn(defaultGraceRules,rule)||!/^\d{1,2}$/.test(value)||Number(value)>90)return Response.json({error:"Choose 0–90 days."},{status:400});
  const update=db.prepare(`INSERT INTO settings(key,value) SELECT ?,? WHERE COALESCE((SELECT value FROM settings WHERE key=?),'')=?
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')`).bind(rule,String(Number(value)),rule,previous);
  const audit=db.prepare("INSERT INTO system_logs(level,category,message,entity_type,staff_id) SELECT 'info','billing',?,'automatic_activity',? WHERE changes()=1")
    .bind(rule+" changed from "+(previous||"default")+" to "+value,actor.staffId);
  const [saved]=await db.batch([update,audit]);
  return saved.meta.changes?{error:""}:Response.json({error:"Record changed or unavailable. Reload and try again."},{status:409});
}
type Limit={subject:string;can_grant_grace_period:number;max_days:number|null;max_per_cycle:number|null;revision:number};
function LimitEditor({subjects,limits}:{subjects:{key:string;name:string}[];limits:Limit[]}){
 const [key,setKey]=useState(subjects[0]?.key||""),current=limits.find(l=>l.subject===key);
 return <section><h2>Staff grace limits · স্টাফ গ্রেস সীমা</h2>
   <Form method="post"><input type="hidden" name="intent" value="limits"/>
    <label>Role or staff · রোল বা স্টাফ<select name="subject" value={key} onChange={e=>setKey(e.target.value)}>
      {subjects.map(s=><option key={s.key} value={s.key}>{s.name}</option>)}</select></label>
    <fieldset key={key+":"+(current?.revision||0)}>
     <input type="hidden" name="revision" value={current?.revision||0}/>
     <label><input type="checkbox" name="can_grant_grace_period" defaultChecked={!!current?.can_grant_grace_period}/>Allow grace · গ্রেস দেওয়ার অনুমতি</label>
     <label>Max allowed days · সর্বোচ্চ দিন<input type="number" name="maxDays" min="0" max="99999" defaultValue={current?.max_days??""}/></label>
     <label>Max grants per customer per billing cycle · প্রতি গ্রাহকের প্রতি চক্রে সর্বোচ্চ বার<input type="number" name="maxCount" min="0" max="99999" defaultValue={current?.max_per_cycle??""}/></label>
     <small>Blank means unlimited. A staff rule takes precedence over role limits. The billing permission is also required.
       খালি রাখলে সীমাহীন। স্টাফের নিজস্ব সীমা অগ্রাধিকার পাবে। বিলিং অনুমতিও প্রয়োজন।</small>
    </fieldset><button>Save limits · সীমা সংরক্ষণ</button>
   </Form></section>;
}
export default function BillingGraceSettings(){
  const {presets,schedule,expiry,values,owner,subjects,limits}=useLoaderData<typeof loader>(),result=useActionData<{error:string}>(),{t}=useUiLanguage();
  return <main className="subscription-settings"><h1>{t("Billing & Client Form Presets")}</h1>
    {presets&&<PresetSettings key={presets.p.revision} data={presets}/>}
    {schedule&&<BillingPolicy key={JSON.stringify(schedule)} data={schedule}/>}
    {expiry&&<ExpirationPolicy data={expiry}/>}
    <h2>{t("Default grace period")}</h2>
    {Object.entries(defaultGraceRules).map(([rule,label])=><Form method="post" key={rule+values[rule]}>
      <input type="hidden" name="rule" value={rule}/><input type="hidden" name="previous" value={values[rule]||""}/>
      <label>{t(label)} · {t("Days")}<input type="number" name="days" min={0} max={90} step={1} required defaultValue={values[rule]??7}/></label>
      <button type="submit">{t("Save")}</button></Form>)}
    {owner&&<LimitEditor subjects={subjects} limits={limits}/>}
    {result&&<p role="status">{t(result.error||"Saved")}</p>}</main>;
}
