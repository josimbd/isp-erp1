import { useFetcher, Link, useLoaderData } from "react-router";
import { useEffect, useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { readDailyBillingPreflight } from "../lib/daily-billing-preflight";

async function readSettings(db:D1Database) {
  const rows=await db.prepare("SELECT key,value FROM settings WHERE key IN ('auto_off_enabled','auto_off_time_dhaka','auto_off_grace_days')").all<{key:string;value:string}>();
  const values=Object.fromEntries((rows.results||[]).map(row=>[row.key,row.value]));
  const time=/^(?:[01]\d|2[0-3]):(?:[0-5]\d)$/.test(values.auto_off_time_dhaka||"")?values.auto_off_time_dhaka:"00:05";
  const grace=Number(values.auto_off_grace_days);
  return { auto_off_enabled: values.auto_off_enabled==="true", auto_off_time_dhaka: time,
    auto_off_grace_days: Number.isInteger(grace)&&grace>=0&&grace<=90?grace:7 };
}
const isAdmin=(role:string)=>role==="admin"||role==="super_admin";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session)throw new Response("Authentication required",{status:401});
  if(!isAdmin(session.role))throw new Response("Administrator access required",{status:403});
  const [settings,preview]=await Promise.all([readSettings(env.DB),readDailyBillingPreflight(env.DB,new Date())]);
  return {settings,preview};
}

export async function action({context,request}:ActionFunctionArgs) {
  if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed"},{status:405});
  if(!isSameOrigin(request))return Response.json({success:false,error:"Invalid origin"},{status:403});
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session)return Response.json({success:false,error:"Authentication required"},{status:401});
  if(!isAdmin(session.role))return Response.json({success:false,error:"Administrator access required"},{status:403});
  let input:Record<string,unknown>;
  try {
    const value:unknown=await request.json();
    if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Invalid data");
    input=value as Record<string,unknown>;
  }catch{return Response.json({success:false,error:"Invalid JSON data"},{status:400});}
  const time=String(input.auto_off_time_dhaka||"");
  const grace=input.auto_off_grace_days;
  if(typeof input.auto_off_enabled!=="boolean"||!(/^(?:[01]\d|2[0-3]):(?:00|05|10|15|20|25|30|35|40|45|50|55)$/.test(time))
     ||typeof grace!=="number"||!Number.isInteger(grace)||grace<0||grace>90
     ||(input.auto_off_enabled&&input.confirmed!==true))
    return Response.json({success:false,error:"Choose a five-minute Bangladesh time, grace period 0–90 days and confirm before enabling."},{status:400});
  const entries=[["auto_off_enabled",input.auto_off_enabled?"true":"false"],["auto_off_time_dhaka",time],["auto_off_grace_days",String(grace)]];
  const updates=entries.map(([key,value])=>env.DB.prepare(
    "INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at"
  ).bind(key,value));
  updates.push(env.DB.prepare(
    "INSERT INTO system_logs(level,category,message,entity_type,staff_id) VALUES('info','billing',?,'automatic_activity',?)"
  ).bind("Automatic Activity updated: Auto OFF "+(input.auto_off_enabled?"ON":"OFF")+", Dhaka "+time+", grace "+grace+"d",session.staffId));
  await env.DB.batch(updates);
  return Response.json({success:true,message:"Automatic Activity settings saved."},{headers:{"Cache-Control":"no-store"}});
}

export default function AutomaticActivityPage() {
  const {t}=useUiLanguage();
  const {settings,preview}=useLoaderData<typeof loader>();
  const fetcher=useFetcher<{success?:boolean;message?:string;error?:string}>();
  const [enabled,setEnabled]=useState(settings.auto_off_enabled);
  const [time,setTime]=useState(settings.auto_off_time_dhaka);
  const [grace,setGrace]=useState(settings.auto_off_grace_days);
  const [confirmed,setConfirmed]=useState(false);
  useEffect(()=>{if(fetcher.data?.success)setConfirmed(false);},[fetcher.data]);
  const save=(event:React.FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    fetcher.submit({auto_off_enabled:enabled,auto_off_time_dhaka:time,auto_off_grace_days:grace,confirmed},{method:"POST",encType:"application/json"});
  };
  const field:React.CSSProperties={display:"block",fontSize:13,fontWeight:700,color:"var(--color-text-main,var(--jos-ink))",marginBottom:6};
  const input:React.CSSProperties={width:"100%",maxWidth:320,border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:8,padding:10,fontSize:14,color:"#0f172a",background:"var(--bg-surface,var(--jos-paper))"};
  return <main className="erp-fluid-workspace" style={{color:"var(--color-text-main,var(--jos-ink))"}}>
    <h1 style={{fontSize:24,margin:"4px 0 6px"}}>{t("Automatic Activity")}</h1>
    <p style={{fontSize:13,color:"var(--jos-muted)",marginBottom:18}}>{t("Bangladesh time (Asia/Dhaka) · Admin-controlled billing and expiry activity.")}</p>
    <section style={{background:"var(--bg-surface,var(--jos-paper))",border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:12,padding:18,marginBottom:16}}>
      <h2 style={{fontSize:17,margin:"0 0 8px"}}>{t("Daily Billing & Expiry Preview")}</h2>
      <p style={{fontSize:13,color:"var(--jos-muted)"}}>{t("Preview runs at 12:05 AM Bangladesh time. It never disables a client or changes payments.")}</p>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))",gap:9,marginBottom:12}}>
        {([["Active PPPoE",preview.active_pppoe],["Expired",preview.expired_candidates],["Expire today",preview.expiring_today],["Expire in 3 days",preview.three_day_warning_candidates],["VIP exempt",preview.exempt_vip]] as const).map(([name,value])=><div key={name} style={{padding:12,borderRadius:9,background:"var(--workspace-soft-surface,color-mix(in srgb,var(--bg-surface,var(--jos-paper)) 94%,var(--color-text-main,var(--jos-ink))))"}}><small>{t(name)}</small><strong style={{display:"block",fontSize:23}}>{value}</strong></div>)}
      </div>
      <Link to="/billing/daily-operations" style={{color:"#1466a3",fontWeight:700}}>{t("Open full expiry preview →")}</Link>
    </section>
    <section style={{background:"var(--bg-surface,var(--jos-paper))",border:"1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))",borderRadius:12,padding:18}}>
      <h2 style={{fontSize:17,margin:"0 0 8px"}}>{t("Automatic PPPoE OFF")}</h2>
      <p style={{fontSize:13,color:"var(--jos-muted)"}}>{t("Only active, non-VIP PPPoE clients with active billing and an expired date after the grace period are candidates. Existing manual ON/OFF overrides are preserved. Router Agent acknowledgement is required to confirm a successful OFF. Invoice history is unchanged.")}</p>
      <fetcher.Form method="post" onSubmit={save} style={{display:"grid",gap:16,maxWidth:520}}>
        <div><label htmlFor="auto-off-enabled" style={field}>{t("Auto OFF")}</label>
          <select id="auto-off-enabled" value={enabled?"on":"off"} onChange={e=>{setEnabled(e.target.value==="on");setConfirmed(false);}} style={input}>
            <option value="off">{t("OFF — Disabled")}</option><option value="on">{t("ON — Enabled")}</option>
          </select>
        </div>
        <div><label htmlFor="auto-off-time" style={field}>{t("Daily OFF time · Asia/Dhaka")}</label>
          <select id="auto-off-time" value={time} onChange={e=>setTime(e.target.value)} style={input}>
            {Array.from({length:288},(_,i)=>{const value=`${String(Math.floor(i/12)).padStart(2,"0")}:${String(i%12*5).padStart(2,"0")}`;return <option key={value} value={value}>{value}</option>;})}
          </select>
        </div>
        <div><label htmlFor="auto-off-grace" style={field}>{t("Grace period · days (0–90)")}</label>
          <input id="auto-off-grace" type="number" min={0} max={90} step={1} value={grace} onChange={e=>setGrace(Number(e.target.value))} style={input}/>
        </div>
        {enabled&&<label style={{display:"flex",gap:8,alignItems:"flex-start",fontSize:13,color:"#92400e"}}>
          <input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
          {t("I authorize scheduled OFF requests for eligible PPPoE connections; payment restore and Router Agent ACK must be verified separately.")}
        </label>}
        <button type="submit" disabled={fetcher.state!=="idle"||(enabled&&!confirmed)} style={{width:"fit-content",padding:"10px 18px",border:0,borderRadius:8,background:"#12344a",color:"#fff",fontWeight:700,cursor:"pointer"}}>
          {fetcher.state==="idle"?t("Save Automatic Activity"):t("Saving…")}
        </button>
      </fetcher.Form>
      {fetcher.data&&<p role="status" style={{fontSize:13,color:fetcher.data.success?"#166534":"#b91c1c"}}>{t(fetcher.data.success?fetcher.data.message||"":fetcher.data.error||"")}</p>}
      <p style={{fontSize:12,color:"var(--jos-muted)",marginTop:14}}>{t("OFF begins at the selected time, in bounded batches over up to one hour. Switching the schedule OFF stops new requests; requests already delivered to routers are not automatically restored. Existing invoices, billing cycles and the 12:05 AM read-only preview remain unchanged.")}</p>
    </section>
  </main>;
}
