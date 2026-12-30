import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { useUiLanguage } from "../lib/use-ui-language";
import { useFetcher, useLoaderData, useRevalidator, useSearchParams } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { Fragment, useEffect, useMemo, useState } from "react";

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as Env & AuthEnv;
 let session:Awaited<ReturnType<typeof getStaffSession>>;
 try{session=await getStaffSession(env,request,false,{throwOnError:true});}
 catch{throw new Response("Session verification temporarily unavailable; retry shortly",{status:503,headers:{"Cache-Control":"private, no-store"}});}
 if(!session||!["admin","super_admin"].includes(session.role))throw new Response("Administrator access required",{status:403});
 const db=env.DB;
 const selectedTicket=Number(new URL(request.url).searchParams.get("ticket")) || 0;
 const queue=new URL(request.url).searchParams.get("queue");
 const queueFilter=queue==="waiting"?"WHERE lower(trim(t.status)) IN ('open','pending')":
   queue==="active"?"WHERE lower(trim(t.status)) IN ('open','pending','in_progress')":
   queue==="in_progress"?"WHERE lower(trim(t.status))='in_progress'":"";
 const [tickets,customers]=await Promise.all([
  db.prepare(`SELECT t.id,t.ticket_number,t.customer_id,t.subject,t.description,t.priority,t.status,t.assigned_to,t.created_at,t.updated_at,c.name AS customer_name,c.phone AS customer_phone FROM tickets t LEFT JOIN customers c ON c.id=t.customer_id ${queueFilter} ORDER BY (t.id=?) DESC, CASE t.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'pending' THEN 2 ELSE 3 END, CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,t.created_at DESC LIMIT 200`).bind(selectedTicket).all(),
  db.prepare("SELECT id,name,phone FROM customers WHERE status != 'left' ORDER BY name LIMIT 500").all()
 ]);
 const staff = await db.prepare("SELECT id,name,role FROM staff WHERE is_active = 1 ORDER BY name LIMIT 200").all();
 let messages:any[]=[];
 try{const result=await db.prepare("SELECT id,ticket_id,customer_id,sender_type,sender_name,body,created_at FROM customer_ticket_messages ORDER BY created_at DESC,id DESC LIMIT 1000").all();messages=Array.isArray(result.results)?result.results:[];}
 catch(error){console.warn("Support conversation history is unavailable until its additive migration is applied",error);}
 const supportAvailable=await import("../lib/support-assistant.server").then(async m=>{const settings=await m.assistantConfig(db,await m.supportTenant(env));return !!(settings.portal_enabled||settings.app_enabled);}).catch(()=>false);
 return {supportAvailable,tickets:tickets.results||[],customers:customers.results||[],staff:staff.results||[],messages};
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return Response.json({success:false,message:"Invalid request"},{status:403,headers:{"Cache-Control":"no-store"}});
 const env=context.cloudflare.env as Env & AuthEnv;
 const session=await getStaffSession(env,request);
 if(!session||!["admin","super_admin"].includes(session.role))return Response.json({success:false,message:"Administrator access required"},{status:403,headers:{"Cache-Control":"no-store"}});
 let form:FormData;try{form=await request.formData();}catch{return Response.json({success:false,message:"Invalid request body"},{status:400,headers:{"Cache-Control":"no-store"}});}
 const ticketId=Number(form.get("ticket_id"));
 const message=String(form.get("message")||"").trim();
 if(!Number.isSafeInteger(ticketId)||ticketId<=0||!message||message.length>2000)return Response.json({success:false,message:"Enter a reply under 2,000 characters"},{status:400,headers:{"Cache-Control":"no-store"}});
 const ticket=await env.DB.prepare("SELECT id,customer_id FROM tickets WHERE id=? AND lower(status) IN ('open','in_progress','pending')").bind(ticketId).first<{id:number;customer_id:number}>();
 if(!ticket)return Response.json({success:false,message:"Active ticket not found"},{status:404,headers:{"Cache-Control":"no-store"}});
 await env.DB.batch([
  env.DB.prepare("INSERT INTO customer_ticket_messages(ticket_id,customer_id,sender_type,sender_staff_id,sender_name,body) VALUES(?,?,'staff',?,?,?)").bind(ticketId,ticket.customer_id,session.staffId,session.name||"Support",message),
  env.DB.prepare("UPDATE tickets SET updated_at=datetime('now') WHERE id=?").bind(ticketId),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'support.ticket.reply','support','ticket',?,?)").bind(session.staffId,String(ticketId),JSON.stringify({sender_type:"staff",message_length:message.length})),
 ]);
 return Response.json({success:true,message:"Reply sent to customer"},{headers:{"Cache-Control":"no-store"}});
}
export default function SupportPage(){
   const { t } = useUiLanguage();
const {supportAvailable,tickets,customers,staff,messages}=useLoaderData<typeof loader>();
 const fetcher=useFetcher<any>();
 const replyFetcher=useFetcher<any>();
 const revalidator=useRevalidator();
 const [customerId,setCustomerId]=useState("");
 const [subject,setSubject]=useState("");
 const [description,setDescription]=useState("");
 const [priority,setPriority]=useState("medium");
 const [params,setParams]=useSearchParams();
 const queue=params.get("queue")||"all";
 const filter=["waiting","active","open","in_progress","pending","resolved","closed"].includes(queue)?queue:"all";
 function setFilter(next:string){
   const query=new URLSearchParams(params);
   if(next==="all")query.delete("queue");else query.set("queue",next);
   setParams(query);
 }
 const [query,setQuery]=useState("");
 const [notice,setNotice]=useState("");
 useEffect(()=>{if(fetcher.data){setNotice(fetcher.data.success?(fetcher.data.message||"Ticket updated successfully."):(fetcher.data.message||"Ticket could not be updated."));if(fetcher.data.success){if(fetcher.data.message==="Ticket created"){setCustomerId("");setSubject("");setDescription("");setPriority("medium");}revalidator.revalidate();}}},[fetcher.data]);
 useEffect(()=>{if(replyFetcher.data){setNotice(replyFetcher.data.success?(replyFetcher.data.message||"Reply sent to customer"):(replyFetcher.data.message||"Could not send reply"));if(replyFetcher.data.success)revalidator.revalidate();}},[replyFetcher.data]);
 const visible=useMemo(()=>tickets.filter((t:any)=>{
   const status=String(t.status||"").trim().toLowerCase();
   const matches=filter==="waiting"?["open","pending"].includes(status):
     filter==="active"?["open","pending","in_progress"].includes(status):filter==="all"||status===filter;
   return matches&&(!query||[t.ticket_number,t.customer_name,t.customer_phone,t.subject].some(v=>String(v||"").toLowerCase().includes(query.toLowerCase())));}),[tickets,filter,query]);
 const create=(e:React.FormEvent)=>{e.preventDefault();setNotice("");fetcher.submit({customer_id:Number(customerId),subject,description,priority},{method:"post",action:"/api/tickets-new",encType:"application/json"});};
 const updateTicket=(ticketId:number, change:Record<string,unknown>)=>{setNotice("");fetcher.submit({ticket_id:ticketId,...change},{method:"post",action:"/api/tickets-update",encType:"application/json"});};
 const messagesByTicket=(messages as any[]).reduce((map:Record<number,any[]>,entry:any)=>{(map[Number(entry.ticket_id)]??=[]).push(entry);return map;},{});
 const badge=(v:string)=>({display:"inline-block",padding:"4px 8px",borderRadius:20,fontSize:10,background:v==="open"?"#dbeafe":v==="resolved"||v==="closed"?"#dcfce7":"#fff7ed",color:v==="open"?"#941b81":v==="resolved"||v==="closed"?"#166534":"#9a5b12"} as const);
 return <div className="support-page"><style>{`
 .support-page{color:#1e293b}.sp-head{display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:18px}.sp-head h1{font-size:24px;margin:0}.sp-muted{font-size:12px;color:#718096}.sp-grid{display:grid;grid-template-columns:320px minmax(0,1fr);gap:14px;align-items:start}.sp-card{background:white;border:1px solid #e2e8f0;border-radius:11px;padding:15px;min-width:0}.sp-card h2{font-size:16px;margin:0 0 13px}.sp-form label{display:block;font-size:12px;font-weight:700;margin:10px 0 5px}.sp-form input,.sp-form select,.sp-form textarea,.sp-tools input,.sp-tools select{width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#1e293b}.sp-form button{width:100%;padding:11px;border:0;border-radius:7px;background:#941b81;color:white;font-weight:700;margin-top:12px}.sp-tools{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}.sp-tools input{flex:1;min-width:140px}.sp-tools select{width:auto}.sp-tablewrap{overflow:auto}.sp-table{width:100%;min-width:650px;border-collapse:collapse;font-size:12px}.sp-table th{text-align:left;background:#f8fafc;padding:10px;color:#475569}.sp-table td{padding:10px;border-bottom:1px solid #edf0f4;vertical-align:top}.sp-notice{padding:10px;background:#eff6ff;color:#1e40af;border-radius:7px;font-size:12px;margin-top:10px}.sp-desc{max-width:260px;white-space:pre-wrap;overflow-wrap:anywhere;color:#64748b}.sp-empty{text-align:center;padding:24px;color:#94a3b8}@media(max-width:850px){.sp-grid{grid-template-columns:1fr}}@media(max-width:500px){.sp-card{padding:12px}}`}</style>
 {supportAvailable&&<nav className="settings-workspace-tabs"><a href="/support" aria-current="page">Support tickets</a><a href="/support/noc">Smart NOC &amp; Live Chat</a></nav>}<header className="sp-head"><div><h1>{t("Support & Ticketing")}</h1><div className="sp-muted">{t("Customer complaints and support request queue")}</div></div><span className="sp-muted">{tickets.length} latest tickets</span></header>
 <div className="sp-grid"><section className="sp-card"><h2>{t("Create Support Ticket")}</h2><form className="sp-form" onSubmit={create}><label>Customer *</label><select required value={customerId} onChange={e=>setCustomerId(e.target.value)}><option value="">{t("Select customer")}</option>{customers.map((c:any)=><option key={c.id} value={c.id}>{c.name} · {c.phone||"No phone"}</option>)}</select><label>Subject *</label><input required maxLength={200} value={subject} onChange={e=>setSubject(e.target.value)} placeholder="Internet connection problem"/><label>Description *</label><textarea required rows={5} maxLength={5000} value={description} onChange={e=>setDescription(e.target.value)} placeholder="Describe the customer's issue"/><label>{t("Priority")}</label><select value={priority} onChange={e=>setPriority(e.target.value)}><option value="low">Low</option><option value="medium">{t("Medium")}</option><option value="high">{t("High")}</option><option value="urgent">{t("Urgent")}</option></select><button disabled={fetcher.state!=="idle"||!customerId||!subject.trim()||!description.trim()}>{fetcher.state!=="idle"?"Saving...":"Create Ticket"}</button></form>{notice&&<div className="sp-notice" role="status">{t(notice)}</div>}<p className="sp-muted">Ticket creation, staff assignment and status updates are available.</p></section>
 <section className="sp-card"><h2>{t("Ticket Queue")}</h2><div className="sp-tools"><UnifiedSearchBar value={query} onQuery={value => setQuery(value)} placeholder="Search ticket, customer, phone" /><select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">{t("All statuses")}</option><option value="waiting">{t("Open")} + {t("Pending")}</option><option value="active">{t("Active Support Tickets")}</option><option value="open">{t("Open")}</option><option value="in_progress">{t("In progress")}</option><option value="pending">{t("Pending")}</option><option value="resolved">{t("Resolved")}</option><option value="closed">{t("Closed")}</option></select></div><div className="sp-tablewrap"><table className="sp-table"><thead><tr><th>{t("Ticket")}</th><th>{t("Customer")}</th><th>{t("Issue")}</th><th>{t("Priority")}</th><th>{t("Assigned Staff")}</th><th>Status / Action</th><th>Created</th></tr></thead><tbody>{visible.map((ticket:any)=>{const conversation=messagesByTicket[Number(ticket.id)]||[];return <Fragment key={ticket.id}><tr id={"ticket-"+ticket.id}><td><b>{ticket.ticket_number}</b><div className="sp-muted">#{ticket.id}</div></td><td>{ticket.customer_name||"—"}<div className="sp-muted">{ticket.customer_phone||""}</div></td><td><b>{ticket.subject}</b><div className="sp-desc">{ticket.description}</div></td><td>{ticket.priority}</td><td><select aria-label={t("Assign staff for")+" "+ticket.ticket_number} value={ticket.assigned_to||""} disabled={fetcher.state!=="idle"} onChange={e=>updateTicket(Number(ticket.id),{assigned_to:e.target.value||null})}><option value="">{t("Unassigned")}</option>{staff.map((s:any)=><option key={s.id} value={s.id}>{s.name}</option>)}</select></td><td><span style={badge(ticket.status)}>{t(String(ticket.status))}</span><select aria-label={t("Update status for")+" "+ticket.ticket_number} value={ticket.status} disabled={fetcher.state!=="idle"} onChange={e=>updateTicket(Number(ticket.id),{status:e.target.value})}><option value="open">{t("Open")}</option><option value="in_progress">{t("In progress")}</option><option value="pending">{t("Pending")}</option><option value="resolved">{t("Resolved")}</option><option value="closed">{t("Closed")}</option></select></td><td>{ticket.created_at||"—"}</td></tr><tr><td colSpan={7}><details><summary style={{cursor:"pointer",fontWeight:700,color:"#24465e"}}>{t("Conversation")} · {conversation.length} {t("replies")}</summary><div style={{display:"grid",gap:7,padding:"10px 0"}}>{conversation.length?conversation.slice().reverse().map((entry:any)=><div key={entry.id} style={{padding:8,background:entry.sender_type==="staff"?"#eff6ff":"#f4f6f8",borderRadius:6}}><strong>{entry.sender_name}</strong><small style={{float:"right",color:"#718096"}}>{String(entry.created_at||"").replace("T"," ").slice(0,16)}</small><div style={{whiteSpace:"pre-wrap",marginTop:4}}>{entry.body}</div></div>):<small style={{color:"#718096"}}>{t("No replies yet.")}</small>}{["open","in_progress","pending"].includes(String(ticket.status))?<replyFetcher.Form method="post" action="/support" style={{display:"flex",gap:8,flexWrap:"wrap"}}><input type="hidden" name="ticket_id" value={ticket.id}/><textarea name="message" required maxLength={2000} rows={2} aria-label={t("Reply to customer")} placeholder={t("Reply to customer")} style={{flex:"1 1 240px",padding:9,border:"1px solid #cbd5e1",borderRadius:6}}/><button type="submit" disabled={replyFetcher.state!=="idle"} style={{padding:"8px 12px",border:0,borderRadius:6,background:"#21465e",color:"white",fontWeight:700}}>{replyFetcher.state!=="idle"?t("Sending…"):t("Send reply")}</button></replyFetcher.Form>:<small style={{color:"#718096"}}>{t("Ticket is not active; new replies are disabled.")}</small>}</div></details></td></tr></Fragment>})}</tbody></table>{!visible.length&&<div className="sp-empty">{t("No matching tickets found.")}</div>}</div></section></div></div>;
}
