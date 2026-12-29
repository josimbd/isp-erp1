import { Form, Link, useLoaderData,useRevalidator } from "react-router";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {useEffect} from "react";
import {getStaffSession,hasPermission,isSameOrigin,readActiveRoles} from "../lib/auth.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
import {assistantConfig,supportTenant,supportError,type SupportEnv} from "../lib/support-assistant.server";
import {useUiLanguage} from "../lib/use-ui-language";

const unscoped = `NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=noc_staff.id)
  AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=noc_staff.id)
  AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=noc_staff.id)`;
const globalAdmin = `noc_staff.role IN ('admin','super_admin') AND ${unscoped}`;
function currentNocScope(activeRoles:string){
  return `EXISTS(SELECT 1 FROM staff noc_staff LEFT JOIN hrm_staff_account_controls account ON account.staff_id=noc_staff.id
    WHERE noc_staff.id=? AND noc_staff.is_active=1 AND COALESCE(account.login_enabled,1)=1
      AND COALESCE(account.revoked_after_ms,0)<?
      AND CASE WHEN noc_staff.role IN ('admin','super_admin') AND NOT (${unscoped}) THEN 'scoped_admin' ELSE noc_staff.role END=?
      AND ((${globalAdmin}) OR noc_staff.role='technician' OR (
        NOT EXISTS(SELECT 1 FROM hrm_staff_permission_overrides denied JOIN permissions perm ON perm.id=denied.permission_id
          WHERE denied.staff_id=noc_staff.id AND denied.allowed=0 AND perm.permission_key='tickets.manage')
        AND EXISTS(SELECT 1 FROM permissions perm WHERE perm.permission_key IN ('tickets.manage','*') AND (
          EXISTS(SELECT 1 FROM hrm_staff_permission_overrides ov WHERE ov.staff_id=noc_staff.id AND ov.permission_id=perm.id AND ov.allowed=1)
          OR (NOT EXISTS(SELECT 1 FROM hrm_staff_permission_overrides ov WHERE ov.staff_id=noc_staff.id AND ov.permission_id=perm.id)
            AND EXISTS(SELECT 1 FROM staff_role_assignments sa JOIN roles r ON r.id=sa.role_id AND ${activeRoles}
              JOIN role_permissions rp ON rp.role_id=r.id AND rp.permission_id=perm.id AND rp.allowed=1 WHERE sa.staff_id=noc_staff.id))))))
      AND ((${globalAdmin}) OR ${STAFF_CUSTOMER_SCOPE_SQL})
      AND NOT EXISTS(SELECT 1 FROM support_assistant_settings cfg WHERE cfg.tenant_id=? AND cfg.app_enabled=0 AND cfg.portal_enabled=0))`;
}
async function scope(env:SupportEnv,request:Request) {
  const authorizedAt=Date.now();
  const actor=await getStaffSession(env,request,false,{throwOnError:true});
  if(!actor)return supportError(401,"Staff login required");
  const admin=["admin","super_admin"].includes(actor.role);
  if(!admin && actor.role!=="technician" && !hasPermission(actor,"tickets.manage"))return supportError(403,"Ticket management required");
  const tenant=await supportTenant(env);
  const config=await assistantConfig(env.DB,tenant);
  if(!config.app_enabled&&!config.portal_enabled)return supportError(404,"Unavailable");
  // Reuse the authentication role-lifecycle compatibility check. The fallback
  // predicate remains in the write, so a concurrent role migration fails closed.
  const activeRoles=await readActiveRoles(async predicate=>{
    await env.DB.prepare(`SELECT 1 FROM roles r WHERE ${predicate} LIMIT 1`).first();
    return predicate;
  });
  return {actor,tenant,admin,filter:currentNocScope(activeRoles),args:[actor.staffId,authorizedAt,actor.role,actor.staffId,tenant]};
}
export async function loader({context,request}:LoaderFunctionArgs){
  const env=context.cloudflare.env as SupportEnv, {tenant,filter,args,admin}=await scope(env,request);
  const id=Number(new URL(request.url).searchParams.get("customer"));
  const [chats,tickets]=await Promise.all([
    env.DB.prepare(`SELECT c.id,c.name,max(m.created_at) AS latest FROM support_assistant_messages m JOIN customers c ON c.id=m.customer_id
      WHERE m.tenant_id=? AND c.archived_at IS NULL AND ${filter} GROUP BY c.id,c.name ORDER BY latest DESC,c.id LIMIT 75`).bind(tenant,...args).all<{id:number;name:string;latest:string}>(),
    env.DB.prepare(`SELECT DISTINCT t.id,t.subject,t.ticket_number,t.status,t.assigned_to,c.name FROM tickets t JOIN customers c ON c.id=t.customer_id
      JOIN support_assistant_requests req ON req.ticket_id=t.id AND req.tenant_id=? WHERE c.archived_at IS NULL AND ${filter} AND t.status IN ('open','pending','in_progress')
      ORDER BY t.id DESC LIMIT 100`).bind(tenant,...args).all<{id:number;subject:string;ticket_number:string;status:string;assigned_to:number|null;name:string}>()
  ]);
  const messages=id>0?await env.DB.prepare(`SELECT m.sender,m.request_id,m.original_message,m.flagged,m.created_at,r.id AS revision,r.body AS edited_message FROM support_assistant_messages m
    LEFT JOIN support_assistant_revisions r ON m.sender='customer' AND r.id=(SELECT max(rev.id) FROM support_assistant_revisions rev
      WHERE rev.tenant_id=m.tenant_id AND rev.customer_id=m.customer_id AND rev.request_id=m.request_id)
    JOIN customers c ON c.id=m.customer_id WHERE m.tenant_id=? AND c.id=? AND c.archived_at IS NULL AND ${filter} ORDER BY m.rowid DESC LIMIT 50`)
    .bind(tenant,id,...args).all<{sender:string;request_id:string;original_message:string;flagged:number;created_at:string;revision:number|null;edited_message:string|null}>():{results:[]};
  return {id,admin,chats:chats.results,tickets:tickets.results,messages:messages.results.reverse()};
}
export async function action({context,request}:ActionFunctionArgs){
  const env=context.cloudflare.env as SupportEnv;
  if(request.method!=="POST"||!isSameOrigin(request))return supportError(403,"Invalid request");
  const {actor,tenant,filter,args,admin}=await scope(env,request);
  const f=await request.formData(),op=f.get("op"),id=Number(f.get("id"));
  if(!Number.isSafeInteger(id)||id<=0)return supportError(400,"Invalid selection");
  if(op==="claim"||op==="close"){
    const claim=op==="claim",status=claim?"in_progress":"closed";
    const result=await env.DB.prepare(`UPDATE tickets SET status=?,assigned_to=coalesce(assigned_to,?),updated_at=datetime('now'),
      resolved_at=CASE WHEN ?='closed' THEN datetime('now') ELSE NULL END
      WHERE id=? AND status IN ('open','pending','in_progress') AND (assigned_to IS NULL OR assigned_to=? OR ?=1)
      AND EXISTS(SELECT 1 FROM support_assistant_requests req JOIN customers c ON c.id=req.customer_id
        WHERE req.ticket_id=tickets.id AND tickets.customer_id=c.id AND req.tenant_id=? AND c.archived_at IS NULL AND ${filter})`)
      .bind(status,actor.staffId,status,id,actor.staffId,admin&&!claim?1:0,tenant,...args).run();
    if(!result.meta.changes)return supportError(409,"Ticket is unavailable or already claimed");
  }else{
    const customer=await env.DB.prepare(`SELECT c.id FROM customers c WHERE c.id=? AND c.archived_at IS NULL AND ${filter} AND EXISTS(SELECT 1 FROM support_assistant_messages m WHERE m.tenant_id=? AND m.customer_id=c.id)`)
      .bind(id,...args,tenant).first();
    if(!customer)return supportError(404,"Conversation unavailable");
    if(op==="takeover"||op==="release"){
      const current=op==="takeover"?actor.staffId:null;
      const result=await env.DB.prepare(`INSERT INTO support_assistant_conversations(tenant_id,customer_id,operator_id)
        SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM customers c WHERE c.id=? AND c.archived_at IS NULL AND ${filter}
          AND EXISTS(SELECT 1 FROM support_assistant_messages m WHERE m.tenant_id=? AND m.customer_id=c.id))
        ON CONFLICT(tenant_id,customer_id) DO UPDATE SET operator_id=excluded.operator_id
        WHERE operator_id IS NULL OR operator_id=? OR ?=1`)
        .bind(tenant,id,current,id,...args,tenant,actor.staffId,admin?1:0).run();
      if(!result.meta.changes)return supportError(409,"Conversation changed or is unavailable");
    }else if(op==="reply"){
      const body=String(f.get("message")??"").trim();
      if(!body||body.length>1600)return supportError(400,"Enter a reply under 1600 characters");
      const result=await env.DB.prepare(`INSERT INTO support_assistant_messages(tenant_id,customer_id,request_id,sender,staff_id,original_message,ip_address)
        SELECT ?,?,?,'staff',?,?,? WHERE EXISTS(SELECT 1 FROM support_assistant_conversations WHERE tenant_id=? AND customer_id=? AND operator_id=?)
        AND EXISTS(SELECT 1 FROM customers c WHERE c.id=? AND c.archived_at IS NULL AND ${filter})`)
        .bind(tenant,id,crypto.randomUUID(),actor.staffId,body,request.headers.get("CF-Connecting-IP"),tenant,id,actor.staffId,id,...args).run();
      if(!result.meta.changes)return supportError(409,"Conversation changed or requires takeover");
    }else return supportError(400,"Unknown operation");
  }
  return {ok:true};
}
export default function SupportNoc(){
 const d=useLoaderData<typeof loader>(),{language}=useUiLanguage(),bn=language==="bn",r=useRevalidator();
 useEffect(()=>{const timer=setInterval(()=>{if(!document.hidden&&r.state==="idle")void r.revalidate()},30000);return()=>clearInterval(timer)},[r]);
 const actions=(id:number,buttons:[string,string][]) => <Form method="post" className="support-pills"><input type="hidden" name="id" value={id}/>{buttons.map(([op,label])=><button key={op} name="op" value={op}>{label}</button>)}</Form>;
 return <main className="support-workspace"><nav>{d.admin&&<Link to="/support">Support tickets</Link>} <Link aria-current="page" to="/support/noc">Smart NOC &amp; Live Chat</Link>{d.admin&&<Link to="/settings/network-connectors">Network &amp; Connectors</Link>}</nav>
 <h1>Smart NOC &amp; Live Chat</h1><h2>{bn?"টেকনিশিয়ানের টিকিট":"Technician queue"}</h2>{d.tickets.map(t=><article key={t.id}><b>{t.ticket_number} · {t.subject}</b><p>{t.name} · {t.status}</p>{actions(t.id,[["claim","Take / Claim"],["close","Close"]])}</article>)}
 <h2>{bn?"চ্যাট":"Conversations"}</h2><div className="support-pills">{d.chats.map(c=><Link key={c.id} to={"?customer="+c.id}>{c.name}</Link>)}</div>
 {d.messages.length>0&&<section>{actions(d.id,[["takeover","Take Over Chat"],["release","Return to assistant"]])}<ol className="support-chat">{d.messages.map(m=><li key={m.request_id+m.sender}><b>{m.sender} {m.flagged?"· Flagged/Abusive":""}</b><p>{m.revision ? m.edited_message ?? (bn?"বার্তা সরানো হয়েছে":"Message removed") : m.original_message}</p>
      {m.revision && <details><summary>{bn?"সম্পাদিত (মূল দেখুন)":"Edited (View Original)"}</summary><p>{m.original_message}</p></details>}<small>{m.created_at}</small></li>)}</ol><Form method="post"><input type="hidden" name="id" value={d.id}/><label>{bn?"উত্তর":"Reply"}<textarea name="message" required maxLength={1600}/></label><button name="op" value="reply">{bn?"পাঠান":"Send reply"}</button></Form></section>}
 </main>;
}
