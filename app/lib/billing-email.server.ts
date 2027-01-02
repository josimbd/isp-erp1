import { invoiceReportingDueSql, sandboxPaymentSql } from "./provider-payment-history.server";

// The billing email lane is deliberately separate from OTP and SMS credentials.
// No new storage/migration: recorded consent is an address-specific setting on
// this installation; a missing grant or a changed email is a denial.
export type BillingEmailEnv = {
  DB:D1Database; PAYMENT_POLICY_MODE?:string; PAYMENT_POLICY_TENANT_ID?:string;
  PAYMENT_POLICY_DB?:D1Database; JOSLINK_HOSTED_TENANT?:string;
  BILLING_EMAIL_ENABLED?:string; BILLING_EMAIL_RESEND_KEY?:string;
  BILLING_EMAIL_FROM?:string; BILLING_EMAIL_FROM_NAME?:string;
  BILLING_EMAIL_START_AT?:string; BILLING_EMAIL_DAILY_CAP?:string; BILLING_EMAIL_CONSENT_KEY?:string;
  PUBLIC_APP_URL?:string;
};
export type BillingEmailResult={success:boolean;error?:string};
const category="billing-email:owner_standalone:claim";
const emailPattern=/^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const validEmail=(s:string)=>s.length<=254&&emailPattern.test(s);
const escape=(s:unknown)=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
export function billingEmailManaged(env:BillingEmailEnv) {
  return [env.BILLING_EMAIL_ENABLED,env.BILLING_EMAIL_RESEND_KEY,env.BILLING_EMAIL_FROM,
    env.BILLING_EMAIL_START_AT,env.BILLING_EMAIL_DAILY_CAP,env.BILLING_EMAIL_CONSENT_KEY].some(value=>value!==undefined);
}
export function billingEmailConfig(env:BillingEmailEnv,now=Date.now()){
  if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||
    env.PAYMENT_POLICY_DB||env.JOSLINK_HOSTED_TENANT||env.BILLING_EMAIL_ENABLED!=="true")return null;
  const from=env.BILLING_EMAIL_FROM?.trim()??"",key=env.BILLING_EMAIL_RESEND_KEY?.trim()??"";
  const name=env.BILLING_EMAIL_FROM_NAME?.trim()??"",start=env.BILLING_EMAIL_START_AT??"";
  const cap=Number(env.BILLING_EMAIL_DAILY_CAP),time=Date.parse(start),consentKey=env.BILLING_EMAIL_CONSENT_KEY??"";
  if(!validEmail(from)||!key||key.length>200||/[\r\n]/.test(key)||
    !/^[a-f0-9]{64}$/.test(consentKey)||name.length>120||/[\r\n<>]/.test(name)||!Number.isFinite(time)||
    new Date(time).toISOString()!==start||time>now||!Number.isSafeInteger(cap)||cap<1||cap>40)return null;
  let portal="";
  try{
    const origin=new URL(env.PUBLIC_APP_URL??"");
    if(origin.protocol==="https:"&&!origin.username&&!origin.password)
      portal=new URL("/client/login",origin).href;
  }catch{}
  return {from,key,name,start,cap,portal,consentKey};
}
type Config=NonNullable<ReturnType<typeof billingEmailConfig>>;
type Row={id:number;customer_id:number;email:string;name:string;invoice_number:string;amount:number;due_date:string|null;grant:string};
type Kind="invoice"|"paid"|`due:${string}`;
type Source={from:string;where:string;args:(string|number)[];id:string;amount:string;kind:Kind};
const recipient="nullif(trim(c.email),'')";
const eligible=`c.archived_at IS NULL AND lower(trim(coalesce(c.billing_status,'')))<>'left' AND lower(trim(coalesce(c.status,'')))<>'left'
  AND i.archived_at IS NULL AND ${recipient} IS NOT NULL
  AND EXISTS(SELECT 1 FROM settings s WHERE s.key='billing.email.consent.'||c.id
    AND length(s.value)=64 AND s.value NOT GLOB '*[^0-9a-f]*')
  AND NOT EXISTS(SELECT 1 FROM customer_notification_consent n
    WHERE n.customer_id=c.id AND n.opted_out_at IS NOT NULL)`;
const open="i.status IN ('unpaid','overdue','partial') AND i.amount>0";
const balance=invoiceReportingDueSql("i");
const sourceColumns=(s:Source)=>`${s.id} id,c.id customer_id,${recipient} email,c.name,i.invoice_number,${s.amount} amount,i.due_date,(SELECT s.value FROM settings s WHERE s.key='billing.email.consent.'||c.id) grant`;
async function read(env:BillingEmailEnv,s:Source){
  return env.DB.prepare(`SELECT ${sourceColumns(s)} ${s.from} WHERE ${s.where} AND ${eligible}`)
    .bind(...s.args).first<Row>();
}
async function hasAddressConsent(cfg:Config,row:Row) {
  const bytes=Uint8Array.from(cfg.consentKey.match(/../g)!,part=>parseInt(part,16));
  const key=await crypto.subtle.importKey("raw",bytes,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const value=new TextEncoder().encode(JSON.stringify(["billing.email.consent.v1","owner_standalone",row.customer_id,row.email]));
  const mac=Array.from(new Uint8Array(await crypto.subtle.sign("HMAC",key,value)),n=>n.toString(16).padStart(2,"0")).join("");
  return mac===row.grant;
}
// Single D1 INSERT ... SELECT is the claim. The original eligibility, consent,
// address and record identity must still match; no auto retry of an uncertain
// provider response, including crash after the claim. Daily cap is atomic.
async function claim(env:BillingEmailEnv,cfg:Config,s:Source,row:Row){
  if(!validEmail(row.email)||!Number.isFinite(row.amount)||row.amount<=0||!await hasAddressConsent(cfg,row))return false;
  const result=await env.DB.prepare(`INSERT INTO system_logs(level,category,message,entity_type,entity_id)
    SELECT 'info',?,'Email claimed',?,${s.id} ${s.from} WHERE ${s.where} AND ${eligible}
    AND ${s.id}=? AND c.id=? AND ${recipient}=? AND ${s.amount}=?
    AND EXISTS(SELECT 1 FROM settings s WHERE s.key='billing.email.consent.'||c.id AND s.value=?)
    AND NOT EXISTS(SELECT 1 FROM system_logs l WHERE l.category=? AND l.entity_type=? AND l.entity_id=${s.id})
    AND (SELECT count(*) FROM system_logs l WHERE l.category=? AND date(l.created_at)=date('now'))<?`)
    .bind(category,s.kind,...s.args,row.id,row.customer_id,row.email,row.amount,row.grant,category,s.kind,category,cfg.cap).run();
  return Number(result.meta?.changes??0)===1;
}
function body(cfg:Config,kind:Kind,row:Row){
  const paid=kind==="paid",due=kind.startsWith("due:");
  const subject=paid?"Bill paid":due?"Unpaid bill reminder":"Invoice ready";
  const amount=new Intl.NumberFormat("en-BD",{style:"currency",currency:"BDT"}).format(row.amount);
  const detail=paid?`Your internet service bill ${row.invoice_number} is paid. Payment amount: ${amount}.`
    :due?`Your bill ${row.invoice_number} is due. Remaining balance: ${amount}.`
    :`Your internet service invoice ${row.invoice_number} is ready. Amount: ${amount}.`;
  const date=!paid&&row.due_date?` Due date: ${row.due_date}.`:"";
  const text=`Dear ${row.name},\n${detail}${date}${cfg.portal?"\nSign in: "+cfg.portal:""}`;
  return {subject,html:`<p>Dear ${escape(row.name)},</p><p>${escape(detail+date)}</p>${cfg.portal?`<p><a href="${escape(cfg.portal)}">Sign in to view your bill</a></p>`:""}`,text};
}
async function submit(env:BillingEmailEnv,cfg:Config,s:Source,row:Row,transport:typeof fetch):Promise<BillingEmailResult>{
  const id=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(cfg.from+":"+s.kind+":"+row.id))),n=>n.toString(16).padStart(2,"0")).join("");
  let outcome="acceptance_unconfirmed";
  try{
    const response=await transport("https://api.resend.com/emails",{method:"POST",headers:{
      Authorization:"Bearer "+cfg.key,"Content-Type":"application/json","Idempotency-Key":"billing-email/"+id},
      body:JSON.stringify({from:cfg.name?`${cfg.name} <${cfg.from}>`:cfg.from,to:[row.email],...body(cfg,s.kind,row)}),
      signal:AbortSignal.timeout(8000)});
    outcome=response.ok?"accepted":([400,401,403,404,422,429].includes(response.status)?"rejected":"acceptance_unconfirmed");
  }catch{}
  // Keep provider details, recipient and message bodies out of operational logs.
  await env.DB.prepare("INSERT INTO system_logs(level,category,message,entity_type,entity_id) VALUES(?,?,?,?,?)")
    .bind(outcome==="accepted"?"info":"warning","billing-email:owner_standalone:outcome",outcome,s.kind,row.id).run().catch(()=>{});
  return outcome==="accepted"?{success:true}:{success:false,error:"Email "+outcome+"; no automatic replay"};
}
async function deliver(env:BillingEmailEnv,cfg:Config,s:Source,transport:typeof fetch){
  const row=await read(env,s);
  if(!row||!await claim(env,cfg,s,row))return {success:false,error:"Email consent, eligibility, capacity or claim unavailable"};
  return submit(env,cfg,s,row,transport);
}
export async function sendManagedInvoiceEmail(env:BillingEmailEnv,invoiceNumber:string,to:string,transport:typeof fetch=fetch){
  const cfg=billingEmailConfig(env);
  if(!cfg)return {success:false,error:"Email provider not configured or billing email disabled"};
  // Only an invoice actually committed after activation, never a signed bearer URL.
  const s:Source={kind:"invoice",id:"i.id",amount:"i.amount",
    from:"FROM invoices i JOIN customers c ON c.id=i.customer_id",
    where:`${open} AND i.invoice_number=? AND ${recipient}=? AND julianday(i.created_at)>julianday(?)
      AND EXISTS(SELECT 1 FROM settings s WHERE s.key='billing.email.consent.'||c.id AND julianday(s.updated_at)<=julianday(i.created_at))`,
    args:[invoiceNumber,to,cfg.start]};
  return deliver(env,cfg,s,transport);
}
export async function dispatchBillingEmailQueue(env:BillingEmailEnv,transport:typeof fetch=fetch){
  const cfg=billingEmailConfig(env); if(!cfg)return;
  const from="FROM invoice_notification_queue q JOIN invoices i ON i.id=q.invoice_id JOIN customers c ON c.id=i.customer_id";
  const where=`${open} AND q.channel='email' AND q.status='queued' AND q.attempts=0
    AND julianday(q.created_at)>julianday(?) AND julianday(i.created_at)>julianday(?)
    AND EXISTS(SELECT 1 FROM settings s WHERE s.key='billing.email.consent.'||c.id AND julianday(s.updated_at)<=julianday(q.created_at))`;
  // A terminated invocation cannot prove that it did not submit the email.
  // Old queue work remains untouched; only claims made by this managed lane can expire.
  await env.DB.prepare(`UPDATE invoice_notification_queue SET status='failed',attempts=4,
    last_error='Email acceptance unconfirmed; no automatic replay',next_attempt_at=NULL,updated_at=datetime('now')
    WHERE id IN (SELECT q.id FROM invoice_notification_queue q
      WHERE q.channel='email' AND q.status='sending' AND q.attempts=1 AND julianday(q.created_at)>julianday(?)
      AND q.updated_at<datetime('now','-30 minutes')
      AND EXISTS(SELECT 1 FROM system_logs l WHERE l.category=? AND l.entity_type='invoice' AND l.entity_id=q.invoice_id)
      ORDER BY q.id LIMIT 5)`).bind(cfg.start,category).run();
  const rows=await env.DB.prepare(`SELECT q.id queue_id ${from} WHERE ${where} AND ${eligible}
    AND NOT EXISTS(SELECT 1 FROM system_logs l WHERE l.category=? AND l.entity_type='invoice' AND l.entity_id=i.id)
    AND NOT EXISTS(SELECT 1 FROM invoice_notifications n WHERE n.invoice_id=i.id AND n.channel='email' AND n.status='sent')
    ORDER BY q.id LIMIT 5`).bind(cfg.start,cfg.start,category).all<{queue_id:number}>();
  for(const {queue_id} of rows.results){
    const s:Source={kind:"invoice",id:"i.id",amount:"i.amount",from,
      where:`${where} AND q.id=? AND NOT EXISTS(SELECT 1 FROM invoice_notifications n WHERE n.invoice_id=i.id AND n.channel='email' AND n.status='sent')`,
      args:[cfg.start,cfg.start,queue_id]};
    const row=await read(env,s);
    if(!row||!await claim(env,cfg,s,row))continue;
    const won=await env.DB.prepare("UPDATE invoice_notification_queue SET status='sending',attempts=1,updated_at=datetime('now') WHERE id=? AND channel='email' AND status='queued' AND attempts=0")
      .bind(queue_id).run();
    if(won.meta.changes!==1)continue;
    const fresh=await read(env,{...s,where:s.where.replace("q.status='queued' AND q.attempts=0","q.status='sending' AND q.attempts=1")});
    const result=fresh&&fresh.id===row.id&&fresh.customer_id===row.customer_id&&fresh.email===row.email&&fresh.amount===row.amount&&fresh.grant===row.grant&&await hasAddressConsent(cfg,fresh)?
      await submit(env,cfg,s,fresh,transport):{success:false,error:"Email eligibility changed after claim; no automatic replay"};
    const status=result.success?"sent":"failed";
    await env.DB.batch([
      env.DB.prepare("INSERT INTO invoice_notifications(invoice_id,channel,recipient,status,detail) VALUES(?,'email',?,?,?)")
        .bind(row.id,row.email,status,result.error??null),
      env.DB.prepare("UPDATE invoice_notification_queue SET status=?,last_error=?,next_attempt_at=NULL,attempts=4,updated_at=datetime('now') WHERE id=? AND channel='email' AND status='sending' AND attempts=1")
        .bind(status,result.error??null,queue_id)
    ]);
  }
}
export async function sendVerifiedBillPaidEmail(env:BillingEmailEnv,event:{id:number;paymentId:number;customerId:number;invoiceId:number;invoiceStatus:string},transport:typeof fetch=fetch){
  // Caller is the existing verified PAYMENT receipt poll, after it won the
  // canonical audit claim. Revalidate current paid state and same customer's payment.
  const cfg=billingEmailConfig(env); if(!cfg||event.invoiceStatus!=="paid")return;
  const s:Source={kind:"paid",id:"p.id",amount:"p.amount",
    from:"FROM erp_audit_logs a JOIN payments p ON a.entity_id=CAST(p.id AS TEXT) JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id JOIN customers c ON c.id=i.customer_id",
    where:`a.id=? AND p.id=? AND c.id=? AND i.id=? AND a.module='payments' AND a.entity_type='payment'
      AND a.action IN ('payment.settlement.auto_settled','payment.completed','payment.settlement.manual_settled')
      AND julianday(a.created_at)>julianday(?) AND a.created_at>=datetime('now','-15 minutes')
      AND p.payment_status='completed' AND i.status='paid' AND p.amount>0 AND ${balance}=0 AND NOT ${sandboxPaymentSql("p")}
      AND EXISTS(SELECT 1 FROM system_logs l WHERE l.category='receipt-events:owner_standalone'
        AND l.entity_type='payment:'||p.id AND l.entity_id=a.id)
      AND EXISTS(SELECT 1 FROM settings s WHERE s.key='billing.email.consent.'||c.id AND julianday(s.updated_at)<=julianday(a.created_at))`,
    args:[event.id,event.paymentId,event.customerId,event.invoiceId,cfg.start]};
  await deliver(env,cfg,s,transport);
}
export async function pollUnpaidBillingEmails(env:BillingEmailEnv,transport:typeof fetch=fetch){
  const cfg=billingEmailConfig(env); if(!cfg)return;
  const today="date('now','+6 hours')";
  const date=(await env.DB.prepare(`SELECT ${today} today`).first<{today:string}>())?.today;
  if(!date||!/^\d{4}-\d{2}-\d{2}$/.test(date))return;
  const kind:Kind=`due:${date}`;
  const from="FROM invoices i JOIN customers c ON c.id=i.customer_id JOIN monthly_billing_settings b ON b.id=1";
  const where=`${open} AND ${balance}>0 AND i.due_date=${today} AND i.due_date>date(?,'+6 hours')
    AND b.enabled=1 AND b.notify_email=1 AND time('now','+6 hours')>=printf('%02d:%02d:00',b.billing_hour,b.billing_minute)
    AND lower(trim(coalesce(c.status,'')))='active' AND lower(trim(coalesce(c.billing_status,'')))='active'
    AND lower(trim(coalesce(c.client_type,''))) NOT IN ('free','personal') AND coalesce(c.is_vip,0)=0
    AND NOT EXISTS(SELECT 1 FROM settings g WHERE g.key='billing.customer_grace_until.'||c.id
      AND (length(g.value)=10 AND g.value>=${today} OR length(g.value)<>10 AND julianday(g.value)>julianday('now')))
    AND NOT EXISTS(SELECT 1 FROM system_logs l JOIN invoices j ON j.id=l.entity_id
      WHERE l.category='billing-email:owner_standalone:claim' AND l.entity_type='invoice' AND j.customer_id=c.id
        AND j.due_date=${today} AND date(l.created_at,'+6 hours')=${today})
    AND NOT EXISTS(SELECT 1 FROM invoice_notification_queue q JOIN invoices j ON j.id=q.invoice_id
      WHERE q.channel='email' AND q.status IN ('queued','sending') AND j.customer_id=c.id
        AND j.due_date=${today} AND date(q.created_at,'+6 hours')=${today})
    AND i.id=(SELECT min(j.id) FROM invoices j WHERE j.customer_id=c.id AND j.archived_at IS NULL
      AND j.status IN ('unpaid','partial','overdue') AND j.due_date=${today}
      AND ${invoiceReportingDueSql("j")}>0)`;
  const rows=await env.DB.prepare(`SELECT i.id ${from} WHERE ${where} AND ${eligible}
    AND NOT EXISTS(SELECT 1 FROM system_logs l WHERE l.category=? AND l.entity_type=? AND l.entity_id=c.id)
    ORDER BY i.id LIMIT 5`).bind(cfg.start,category,kind).all<{id:number}>();
  for(const {id} of rows.results){
    const s:Source={kind,id:"c.id",amount:balance,from,where:`${where} AND i.id=?`,args:[cfg.start,id]};
    await deliver(env,cfg,s,transport);
  }
}
