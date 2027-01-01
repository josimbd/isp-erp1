import {hiddenPortalSections} from "../lib/portal-sections.server";
import {ClientBypassControl} from "../components/cache-management/ClientBypassControl";
import {customerDiscountBreakdown} from "../lib/permanent-discount.server";
import {nagadAvailable} from "../lib/nagad-checkout.server";
import {androidDownloadLink} from "../lib/android-download.server";
import {PaymentProviderLogo} from "../lib/payment-provider-logo";
import {logoSources} from "../lib/payment-logo.server";
import {approvedPayBills,dueForPortal,portalPppoeName} from "../lib/billing-portal.server";
import { useUiLanguage } from "../lib/use-ui-language";
import { useEffect, useState } from "react";
import { redirect, useFetcher, useLoaderData, useRevalidator } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { getClientSession } from "../lib/client-auth.server";

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getClientSession(env,request);
  if(!session) throw redirect("/client/login");
  if(new URL(request.url).searchParams.get("view")!=="billing"&&await dueForPortal(env,session.customerId).catch(()=>false)){
    // Rehydrate expiry only from the authenticated portal's fresh eligibility check.
    const {createEventBus}=await import("../../src/core/eventBus");
    const scope=Symbol(),bus=createEventBus(scope);
    let due:Response|undefined;
    bus.on("CLIENT_EXPIRED","UI_PORTAL",event=>{
      if(event.customerId===session.customerId)due=redirect("/internet-expired");
    });
    await bus.publish(scope,"CLIENT_EXPIRED",{customerId:session.customerId});
    throw due??redirect("/internet-expired");
  }
  const customer=await env.DB.prepare(`
    SELECT c.id,c.name,c.client_code,${await portalPppoeName(env.DB)} AS pppoe_username,c.phone,c.email,c.address,c.status,
      c.connection_date,c.created_at,c.monthly_bill,c.expire_date,c.billing_status,
      c.client_type,c.reference_by,c.customer_photo_key,p.name AS package_name,p.display_on_profile
    FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=? LIMIT 1
  `).bind(session.customerId).first<any>();
  if(!customer) throw redirect("/client/login");
  const hidden=await hiddenPortalSections(env.DB);
  let audit:any[]=[];
  if(!hidden.includes("changes")) try {
    const rows=await env.DB.prepare(`
      SELECT a.id,a.action,a.changes_json,a.created_at,s.name AS staff_name
      FROM customer_audit_logs a
      LEFT JOIN staff s ON s.id=CAST(json_extract(a.changes_json,'$.created_by_staff_id') AS INTEGER)
      WHERE a.customer_id=? ORDER BY a.created_at DESC,a.id DESC LIMIT 50
    `).bind(session.customerId).all();
    audit=Array.isArray(rows.results)?rows.results:[];
  } catch(error) { console.error("Client portal change log unavailable",error); }
  const hasCreated=audit.some((a:any)=>a.action==="customer_created");
  if(!hidden.includes("changes") && !hasCreated && customer.created_at) audit.unshift({id:"created-fallback",action:"customer_created",created_at:customer.created_at,staff_name:null,changes_json:"{}"});
  const graphAccess=await env.DB.prepare("SELECT is_enabled FROM customer_usage_graph_access WHERE customer_id=?").bind(session.customerId).first<{is_enabled:number}>();
  const safeRows=async (label:string,sql:string,values:unknown[]=[])=>{
    try{const result=await env.DB.prepare(sql).bind(...values).all();return Array.isArray(result.results)?result.results:[];}
    catch(error){console.error("Customer portal optional data unavailable",{label,error});return [];}
  };
  const [announcements,tickets,ticketMessages]=await Promise.all([
    safeRows("announcements",`SELECT a.id,a.title,a.body,a.severity,a.scope_type,a.created_at
      FROM customer_portal_announcements a
      JOIN customers c ON c.id=?
      LEFT JOIN config_options b ON b.id=c.box_id AND lower(b.category)='box'
      LEFT JOIN config_options sz ON sz.id=b.parent_id AND lower(sz.category)='sub-zone'
      LEFT JOIN config_options z ON z.id=sz.parent_id AND lower(z.category)='zone'
      WHERE a.is_active=1 AND (a.starts_at IS NULL OR julianday(a.starts_at)<=julianday('now'))
        AND (a.ends_at IS NULL OR julianday(a.ends_at)>=julianday('now'))
        AND (a.scope_type='global' OR (a.scope_type='zone' AND a.scope_id=z.id)
          OR (a.scope_type='sub-zone' AND a.scope_id=sz.id) OR (a.scope_type='box' AND a.scope_id=b.id))
      ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,a.created_at DESC LIMIT 20`,[session.customerId]),
    hidden.includes("support")?[]:safeRows("active tickets","SELECT id,ticket_number,subject,status,created_at,updated_at FROM tickets WHERE customer_id=? AND lower(status) IN ('open','in_progress','pending') ORDER BY created_at DESC,id DESC LIMIT 30",[session.customerId]),
    hidden.includes("support")?[]:safeRows("ticket messages",`SELECT m.id,m.ticket_id,m.sender_type,m.sender_name,m.body,m.created_at
      FROM customer_ticket_messages m JOIN tickets t ON t.id=m.ticket_id
      WHERE m.customer_id=? AND t.customer_id=? AND lower(t.status) IN ('open','in_progress','pending')
      ORDER BY m.created_at DESC,m.id DESC LIMIT 300`,[session.customerId,session.customerId]),
  ]);

  const approved=(await approvedPayBills(env,session.customerId).catch(()=>[])).filter(m=>["BKASH_PAYBILL","NAGAD_PAYBILL"].includes(m.provider));
  const paymentProviders=[...new Set(approved.map(row=>row.provider))];
  const hosted=Object.fromEntries(paymentProviders.map(provider=>[provider,approved.find(r=>r.provider===provider&&r.url)?.url??null]));
  const nagadCheckout=await nagadAvailable(env,session.customerId);
  const paymentLogos=await logoSources(env,paymentProviders);
  return {hidden,invoiceDiscountBreakdown:await customerDiscountBreakdown(env.DB,session.customerId),androidDownload:await androidDownloadLink(context.cloudflare.env,request).catch(()=>null),paymentLogos,paymentProviders,hosted,nagadCheckout,customer,audit,canViewUsageGraph:!hidden.includes("usage")&&(!graphAccess||Number(graphAccess.is_enabled)===1),announcements,tickets,ticketMessages};
}
export async function action({request,context}:ActionFunctionArgs){
  const headers={"Cache-Control":"no-store"};
  if(request.method!=="POST"||!isSameOrigin(request))return Response.json({success:false,error:"Invalid request"},{status:403,headers});
  const env=context.cloudflare.env as AuthEnv;
  const session=await getClientSession(env,request);
  if(!session)return Response.json({success:false,error:"Customer login required"},{status:401,headers});
  let form:FormData;try{form=await request.formData();}catch{return Response.json({success:false,error:"Invalid request body"},{status:400,headers});}
  if((await hiddenPortalSections(env.DB)).includes("support"))return Response.json({success:false,error:"Support chat is switched off. Please call your ISP office."},{status:403,headers});
  const ticketId=Number(form.get("ticket_id"));
  const message=String(form.get("message")||"").trim();
  if(form.get("intent")!=="reply"||!Number.isSafeInteger(ticketId)||ticketId<=0||!message||message.length>2000)return Response.json({success:false,error:"Enter a reply under 2,000 characters"},{status:400,headers});
  const inserted=await env.DB.prepare(`INSERT INTO customer_ticket_messages(ticket_id,customer_id,sender_type,sender_staff_id,sender_name,body)
    SELECT ?,?,'customer',NULL,?,? WHERE EXISTS(SELECT 1 FROM tickets WHERE id=? AND customer_id=? AND lower(status) IN ('open','in_progress','pending'))`).bind(ticketId,session.customerId,session.name,message,ticketId,session.customerId).run();
  if(Number(inserted.meta?.changes||0)!==1)return Response.json({success:false,error:"Active ticket not found"},{status:404,headers});
  try{await env.DB.batch([
    env.DB.prepare("UPDATE tickets SET updated_at=datetime('now') WHERE id=? AND customer_id=?").bind(ticketId,session.customerId),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(NULL,'customer.ticket.reply','support','ticket',?,?)").bind(String(ticketId),JSON.stringify({customer_id:session.customerId,sender_type:"customer",message_length:message.length})),
  ]);}catch(error){console.error("Customer ticket reply audit/update failed",{ticketId,error});}
  return Response.json({success:true,message:"Your reply was added to the ticket"},{headers});
}
export default function ClientPortalPage() {
    const { t } = useUiLanguage();
const {hidden,invoiceDiscountBreakdown,androidDownload,paymentLogos,paymentProviders,hosted,nagadCheckout,customer,audit,canViewUsageGraph,announcements,tickets,ticketMessages}=useLoaderData<typeof loader>();
  const chatFetcher=useFetcher<any>();
  const revalidator=useRevalidator();
  const [drafts,setDrafts]=useState<Record<number,string>>({});
  const [busy,setBusy]=useState(false);
  const [nid,setNid]=useState("Loading…");
  const [nidAvailable,setNidAvailable]=useState(false);
  const [password,setPassword]=useState("");
  const [revealed,setRevealed]=useState(false);
  const [nidError,setNidError]=useState("");
  const [locationStatus,setLocationStatus]=useState("");
  const [locationBusy,setLocationBusy]=useState(false);
  useEffect(()=>{if(chatFetcher.data?.success){setDrafts({});revalidator.revalidate();}},[chatFetcher.data]);
  const messagesByTicket=(ticketMessages as any[]).reduce((map:Record<number,any[]>,item:any)=>{(map[Number(item.ticket_id)]??=[]).push(item);return map;},{});
  for(const items of Object.values(messagesByTicket))items.reverse();
  useEffect(()=>{
    let active=true;
    fetch("/api/client/nid",{credentials:"same-origin",cache:"no-store"})
      .then(async response=>({ok:response.ok,data:await response.json() as any}))
      .then(({ok,data})=>{if(!active)return;if(!ok||!data.success){setNid("Unavailable");setNidError(data.error||"NID unavailable");return;}setNidAvailable(Boolean(data.available));setNid(data.maskedNid||"Not added yet");})
      .catch(()=>{if(active){setNid("Unavailable");setNidError("Could not load NID details.");}});
    return ()=>{active=false;};
  },[]);
  function updateMyLocation(){
    setLocationStatus("");
    if(!navigator.geolocation){setLocationStatus(t("GPS and location services are not available in this browser."));return;}
    setLocationBusy(true);
    setLocationStatus(t("Requesting GPS permission… Please allow it."));
    navigator.geolocation.getCurrentPosition(async position=>{
      try{
        const response=await fetch("/api/client/location",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({latitude:position.coords.latitude,longitude:position.coords.longitude,accuracy:position.coords.accuracy})});
        const data=await response.json() as any;
        setLocationStatus(response.ok&&data.success?t("Your PPPoE connection was verified. Your location was updated securely."):(data.error||t("Could not update the location.")));
      }catch{setLocationStatus(t("Could not connect to the server. Please try again."));}
      finally{setLocationBusy(false);}
    },error=>{
      setLocationBusy(false);
      setLocationStatus(error.code===1?t("Location permission is required. Allow it in your browser settings."):error.code===2?t("Turn on your phone's location/GPS and try again."):t("GPS location timed out. Please try again."));
    },{enableHighAccuracy:true,maximumAge:0,timeout:20000});
  }
  async function logout() {
    setBusy(true);
    try { await fetch("/api/client/logout",{method:"POST",credentials:"same-origin"}); }
    finally { window.location.assign("/client/login"); }
  }
  async function revealNid(){
    setNidError("");
    if(!password){setNidError("Enter your portal password to verify your identity.");return;}
    setBusy(true);
    try{
      const response=await fetch("/api/client/nid",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({password})});
      const data=await response.json() as any;
      if(!response.ok||!data.success){setNidError(data.error||"NID verification failed.");return;}
      setNid(String(data.nid));setRevealed(true);setPassword("");
    }catch{setNidError("Could not verify your identity. Please try again.");}
    finally{setBusy(false);}
  }
  return <main style={{maxWidth:900,margin:"40px auto",padding:20,color:"#243448"}}>
    {announcements.length?<section aria-label={t("Service announcements")} style={{marginTop:16,padding:16,border:"1px solid #f3d17a",borderRadius:10,background:"#fff9e7",display:"grid",gap:9}}><h2 style={{fontSize:16,margin:0}}>{t("Service & Maintenance Notices")}</h2>{announcements.map((notice:any)=><article key={notice.id} style={{borderLeft:`4px solid ${notice.severity==="critical"?"#c62828":notice.severity==="warning"?"#df8b00":"#2582a5"}`,padding:"7px 10px",background:"#fff",borderRadius:5}}><strong>{notice.title}</strong><div style={{fontSize:13,whiteSpace:"pre-wrap",marginTop:4}}>{notice.body}</div><small style={{color:"#64748b"}}>{t(String(notice.severity))} · {String(notice.created_at||"").replace("T"," ").slice(0,19)}</small></article>)}</section>:null}
    <header style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"center",flexWrap:"wrap"}}>
      <div><h1 style={{fontSize:24,margin:0}}>{t("Customer Portal")}</h1><p style={{color:"#64748b"}}>Welcome, {customer.name}</p></div>
      <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>{androidDownload && <a href={androidDownload} style={{padding:"9px 14px",borderRadius:6,background:"#e8f3f8",color:"#21465e",fontWeight:700,textDecoration:"none"}}>{t("Download Android App")}</a>}<button onClick={logout} disabled={busy} style={{padding:"9px 14px",border:0,borderRadius:6,background:"#21465e",color:"#fff"}}>{busy?"Please wait…":"Logout"}</button></div>
    </header>
    <section style={{marginTop:18,display:"grid",gridTemplateColumns:"minmax(220px,300px) minmax(0,1fr)",gap:16,alignItems:"start"}}>
      <aside style={{background:"#fff",border:"1px solid #dbe3eb",borderRadius:10,overflow:"hidden",boxShadow:"0 2px 8px #0f172a0d"}}>
        <div style={{height:76,background:"#21465e"}}/>
        <div style={{padding:"0 18px 18px",marginTop:-34}}>
          <div style={{width:72,height:72,borderRadius:"50%",border:"3px solid #fff",background:"#e8eef3",display:"grid",placeItems:"center",fontSize:28,color:"#21465e",fontWeight:800}}>{String(customer.name||"C").trim().charAt(0).toUpperCase()}</div>
          <h2 style={{fontSize:19,fontWeight:600,margin:"12px 0 4px"}}>{customer.name}</h2>
          <div style={{fontSize:12,color:"#64748b",marginBottom:14}}>{t("Customer Profile")}</div>
          {[["Client Code",customer.client_code],["Client ID / PPPoE",customer.pppoe_username],["Billing Status",customer.billing_status||customer.status],["Creation Date",customer.created_at]].map(([label,value])=><div key={label} style={{display:"flex",justifyContent:"space-between",gap:8,padding:"9px 0",borderTop:"1px solid #edf0f3",fontSize:12}}><b>{label}</b><span style={{textAlign:"right",overflowWrap:"anywhere"}}>{value?String(value).replace("T"," ").slice(0,19):"—"}</span></div>)}
        </div>
      </aside>
      <div style={{display:"grid",gap:14,minWidth:0}}>
        <section style={{background:"#fff",border:"1px solid #dbe3eb",borderRadius:10,overflow:"hidden"}}>
          <h2 style={{margin:0,padding:"12px 15px",background:"#21465e",color:"#fff",fontSize:14}}>{t("Internet Service Information")}</h2>
          <div style={{display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))"}}>
            {[
              ["Package",customer.package_name],["Joining Date",customer.connection_date],
              ...(customer.display_on_profile===0?[]:[["Profile",customer.package_name]]),["Client Type",customer.client_type],
              ["Username / IP",customer.pppoe_username],["Expire Date",customer.expire_date],
              ["Monthly Bill",customer.monthly_bill==null?"—":"৳"+Number(customer.monthly_bill).toLocaleString("en-BD")],
              ["Phone",customer.phone],["Email",customer.email],["Address",customer.address]
            ].map(([label,value],i)=><div key={label} style={{padding:"12px 14px",background:i%4<2?"#f0f3f6":"#fff",borderBottom:"1px solid #e7ebef",fontSize:12,minWidth:0}}><div style={{color:"#64748b",marginBottom:4}}>{label}</div><b style={{overflowWrap:"anywhere"}}>{value?String(value):"—"}</b></div>)}
          </div>
          <p style={{fontSize:11,color:"#64748b",padding:"0 14px"}}>{t("Creation Date/Time is system-generated and cannot be edited from Customer Portal. Joining Date is the service activation date.")}</p>
        </section>
        <ClientBypassControl portal/>
        <section id="billing-payment" style={{background:"#fff",border:"1px solid #dbe3eb",borderRadius:10,padding:16,overflow:"hidden"}}>
          <h2 style={{fontSize:16}}>{t("Billing & Payment")}</h2>
          {invoiceDiscountBreakdown.map((i,index)=><p key={i.billing_period+index}>{i.billing_period} · {t("Package Price")} ৳{i.base_amount.toFixed(2)} − {t("Permanent Discount")} ৳{i.discount_amount.toFixed(2)} = {t("Net Monthly Bill")} ৳{i.net_amount.toFixed(2)} + VAT ৳{i.vat_amount.toFixed(2)} · {t("Total Amount")} ৳{i.amount.toFixed(2)}</p>)}
          {nagadCheckout&&<p style={{marginBottom:12}}><a href="/client/pay/nagad" className="inline-block rounded bg-orange-600 px-4 py-2 font-semibold text-white">Pay with Nagad Checkout</a></p>}
          {!nagadCheckout&&paymentProviders.length===0&&<p style={{fontSize:12}}>{t("Online payment is not available. Contact support for verified payment instructions.")}</p>}
          {paymentProviders.length>0&&<div style={{marginBottom:14}}><h2 style={{fontSize:16}}>{t("Available PayBill providers")}</h2>{paymentProviders.map(p=><p key={p} style={{display:"flex",alignItems:"center",gap:8}}><PaymentProviderLogo provider={p} src={paymentLogos[p]} size={32}/>{hosted[p]?<a href={hosted[p]!} target="_blank" rel="noopener noreferrer">{p==="BKASH_PAYBILL"?"Pay with bKash":"Pay with Nagad"}</a>:(p==="BKASH_PAYBILL"?"bKash PayBill":"Nagad PayBill")}</p>)}<small>{t("Use your client code in the provider app.")}</small></div>}
          {!hidden.includes("support")&&<><h2 style={{fontSize:16,margin:"0 0 5px"}}>{t("Support Chat")}</h2><p style={{fontSize:12,color:"#64748b",margin:"0 0 12px"}}>{t("Reply to your currently open support tickets. Messages are visible to you and authorized support staff.")}</p>
          {tickets.length?(tickets as any[]).map((ticket:any)=>{const conversation=messagesByTicket[Number(ticket.id)]||[];return <article key={ticket.id} style={{border:"1px solid #e3eaf0",borderRadius:9,padding:11,marginTop:9}}><div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}><strong>{ticket.ticket_number||`Ticket #${ticket.id}`} · {ticket.subject}</strong><span style={{fontSize:11,color:"#64748b"}}>{t(String(ticket.status))}</span></div><div style={{display:"grid",gap:7,margin:"10px 0"}}>{conversation.length?conversation.map((entry:any)=><div key={entry.id} style={{padding:8,borderRadius:7,background:entry.sender_type==="customer"?"#edf7fc":"#f3f5f8",fontSize:12}}><b>{entry.sender_name}</b><small style={{float:"right",color:"#718096"}}>{String(entry.created_at||"").replace("T"," ").slice(0,16)}</small><div style={{whiteSpace:"pre-wrap",marginTop:4}}>{entry.body}</div></div>):<div style={{fontSize:12,color:"#718096"}}>{t("No replies yet.")}</div>}</div><chatFetcher.Form method="post" action="/client" style={{display:"flex",gap:8,flexWrap:"wrap"}}><input type="hidden" name="intent" value="reply"/><input type="hidden" name="ticket_id" value={ticket.id}/><textarea aria-label={t("Message to support")} name="message" maxLength={2000} required value={drafts[Number(ticket.id)]||""} onChange={event=>setDrafts(current=>({...current,[Number(ticket.id)]:event.target.value}))} placeholder={t("Write a message")} style={{flex:"1 1 220px",minWidth:0,padding:10,border:"1px solid #cbd5e1",borderRadius:7}}/><button disabled={chatFetcher.state!=="idle"} style={{padding:"9px 12px",border:0,borderRadius:7,background:"#21465e",color:"#fff",fontWeight:700}}>{chatFetcher.state!=="idle"?t("Sending…"):t("Send reply")}</button></chatFetcher.Form>{chatFetcher.data?.error&&<p role="alert" style={{fontSize:12,color:"#b42318"}}>{t(chatFetcher.data.error)}</p>}</article>;}):<div style={{padding:10,background:"#f8fafc",borderRadius:7,fontSize:12,color:"#64748b"}}>{t("There are no active tickets. Contact support to open a ticket.")}</div>}</>}
        </section>
        {!hidden.includes("changes")&&<section style={{background:"#fff",border:"1px solid #dbe3eb",borderRadius:10,overflow:"hidden"}}>
          <h2 style={{margin:0,padding:"12px 15px",background:"#21465e",color:"#fff",fontSize:14}}>{t("Customer Change Log")}</h2>
          <div style={{padding:14,display:"grid",gap:10}}>
            {audit.length?audit.map((entry:any)=><div key={entry.id} style={{borderBottom:"1px solid #edf0f3",paddingBottom:9,fontSize:12}}>
              <b>{entry.action==="customer_created"?"Customer Created":String(entry.action||"Customer Updated").replaceAll("_"," ")}</b>
              <div style={{color:"#64748b",marginTop:4}}>{entry.created_at?String(entry.created_at).replace("T"," ").slice(0,19):"—"}</div>
              {entry.action==="customer_created"&&<div style={{marginTop:4}}>Created by: {entry.staff_name||"Historical creator information unavailable"}</div>}
            </div>):<div style={{fontSize:12,color:"#64748b"}}>{t("No change history available.")}</div>}
          </div>
        </section>}
      </div>
    </section>
    {canViewUsageGraph?<section style={{marginTop:16,padding:20,border:"1px solid #dbe7ef",borderRadius:10}}>
      <h2 style={{fontSize:16,marginTop:0}}>{t("My Internet Usage Graph")}</h2>
      <p style={{fontSize:13,color:"#64748b"}}>{t("View your download and upload usage history. Other customers' or network devices' data are not shown here.")}</p>
      <a href="/client/usage" style={{display:"inline-block",padding:"10px 15px",borderRadius:8,background:"#21465e",color:"#fff",fontSize:13,fontWeight:700}}>{t("View My Usage Graph")}</a>
    </section>:null}
    {!hidden.includes("location")&&<section style={{marginTop:16,padding:20,border:"1px solid #dbe7ef",borderRadius:10}}>
      <h2 style={{fontSize:16,marginTop:0}}>{t("My Internet Connection Location")}</h2>
      <p style={{fontSize:13,color:"#64748b"}}>{t("GPS permission is required to update your location. For security, your location is saved only when your PPPoE username is found in a live MikroTik active session.")}</p>
      <button type="button" onClick={updateMyLocation} disabled={locationBusy||busy} style={{padding:"10px 14px",border:0,borderRadius:7,background:"#21465e",color:"#fff"}}>{locationBusy?t("Checking…"):t("Verify & Update My Location")}</button>
      {locationStatus&&<p role="status" style={{fontSize:13,color:"#475569",marginBottom:0}}>{locationStatus}</p>}
    </section>}
    <section style={{marginTop:24,padding:20,border:"1px solid #e2e8f0",borderRadius:10}}>
      <h2 style={{fontSize:16,marginTop:0}}>{t("Account")}</h2>
      <p>Customer Code: <strong>{customer.client_code}</strong></p>
    </section>
    {!hidden.includes("nid")&&<section style={{marginTop:16,padding:20,border:"1px solid #e2e8f0",borderRadius:10}}>
      <h2 style={{fontSize:16,marginTop:0}}>{t("My National ID (NID)")}</h2>
      <p style={{fontSize:13,color:"#64748b"}}>Only the NID attached to your authenticated customer account can be shown. Re-enter your portal password to reveal the full number. Each full reveal is recorded.</p>
      <p style={{fontSize:18,fontWeight:700,letterSpacing:1,margin:"14px 0"}}>{nid}</p>
      {nidAvailable&&!revealed&&<div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
        <input type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete="current-password" placeholder={t("Re-enter portal password")} style={{flex:"1 1 220px",padding:10,border:"1px solid #cbd5e1",borderRadius:6}}/>
        <button type="button" onClick={revealNid} disabled={busy} style={{padding:"10px 14px",border:0,borderRadius:6,background:"#21465e",color:"#fff"}}>{t("Verify & Reveal")}</button>
      </div>}
      {revealed&&<button type="button" onClick={()=>{setRevealed(false);setNid(nid.replace(/\d(?=\d{4})/g,"•"));}} style={{marginTop:8,padding:"8px 12px",border:"1px solid #cbd5e1",borderRadius:6,background:"#fff"}}>{t("Hide NID")}</button>}
      {nidError&&<p role="alert" style={{fontSize:12,color:"#b91c1c"}}>{nidError}</p>}
      {!nidAvailable&&!revealed&&<p style={{fontSize:12,color:"#64748b"}}>{t("Your NID has not yet been securely added to the portal.")}</p>}
    </section>}
  </main>;
}
