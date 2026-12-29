import { StudioTable } from "../components/StudioTable";
import {authorizeExport,markCsv} from "../lib/export-guard.server";
import {featureEnabled} from "../lib/enterprise-controls.server";
import {Form,Link,useActionData,useLoaderData} from "react-router";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {useState} from "react";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {installationTenant} from "../lib/installation-identity.server";
const kinds=["income","expense","vendor_invoice","vendor_payment","output_increase","input_increase"] as const;
const labels=["Income received","Paid expense","Vendor invoice","Vendor payment","Output tax adjustment","Input tax adjustment"];
async function access(env:AuthEnv,request:Request){
 const actor=await getStaffSession(env,request,false,{throwOnError:true});if(!actor||!hasPermission(actor,"finance.journal.manage")||await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId,actor.staffId).first())throw new Response("Installation finance permission required",{status:actor?403:401});
 return {actor,tenant:await installationTenant(env)};
}
type Row={id:number;reference:string;posted_on:string;kind:string;counterparty:string;net_minor:number;vat_minor:number;sd_minor:number;return_note:string|null;source_entry:number|null;vendor_invoice:number|null;posting_sign:number;reverses_reference:string|null;reversed_by_reference:string|null;corrects_reference:string|null;evidence_entry:number|null;correction_reason:string|null};
const money=(n:number)=>(n/100).toFixed(2);
function csv(rows:(string|number|null)[][]){
 return rows.map(r=>r.map(v=>{const s=String(v??"");return '"'+(/^[\s]*[=+@-]/.test(s)&&typeof v!=="number"?"'":"")+s.replaceAll('"','""')+'"'}).join(",")).join("\r\n");
}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,{tenant,actor}=await access(env,request),u=new URL(request.url);
 const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
 const month=u.searchParams.get("month")||today.slice(0,7);
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw new Response("Invalid month",{status:400});
 const bind=[tenant,month],where=" WHERE v.tenant_id=? AND substr(v.posted_on,1,7)=? ";
 const [vouchers,totals,vat,payables,cash]=await Promise.all([
 env.DB.prepare("SELECT v.* FROM accounting_journal_documents v"+where+"ORDER BY v.posted_on DESC,v.id DESC LIMIT 250").bind(...bind).all<Row>(),
 env.DB.prepare("SELECT p.account,sum(p.amount_minor) amount FROM accounting_postings p JOIN accounting_vouchers v ON v.id=p.voucher_id"+where+"GROUP BY p.account").bind(...bind).all<{account:string;amount:number}>(),
 env.DB.prepare("SELECT v.kind,v.return_note,sum(v.net_minor*v.posting_sign) base,sum(v.vat_minor*v.posting_sign) vat,sum(v.sd_minor*v.posting_sign) sd,count(*) documents,sum(CASE WHEN v.posting_sign=-1 THEN 1 ELSE 0 END) reversals FROM accounting_journal_documents v"+where+"AND v.return_note IS NOT NULL GROUP BY v.kind,v.return_note ORDER BY v.kind,v.return_note").bind(...bind).all<{kind:string;return_note:string;base:number;vat:number;sd:number;documents:number;reversals:number}>(),
 env.DB.prepare("SELECT v.id,v.reference,v.counterparty,v.net_minor+v.vat_minor+v.sd_minor-coalesce(sum(p.net_minor*p.posting_sign),0) balance FROM accounting_journal_documents v LEFT JOIN accounting_journal_documents p ON p.vendor_invoice=v.id AND p.tenant_id=v.tenant_id WHERE v.kind='vendor_invoice' AND v.tenant_id=? AND v.posting_sign=1 AND v.reversed_by_reference IS NULL GROUP BY v.id HAVING balance>0 ORDER BY v.id DESC LIMIT 1000").bind(tenant).all<{id:number;reference:string;counterparty:string;balance:number}>(),
 env.DB.prepare("SELECT e.id,e.direction,e.reference_id,e.amount,e.entry_type FROM finance_ledger_entries e WHERE e.currency='BDT' AND substr(e.created_at,1,7)=? AND NOT EXISTS(SELECT 1 FROM accounting_vouchers v WHERE v.tenant_id=? AND v.source_entry=e.id) ORDER BY e.id DESC LIMIT 250").bind(month,tenant).all<{id:number;direction:string;reference_id:string;amount:number;entry_type:string}>()]);
 const handoverEnabled=await featureEnabled(env,"cash_handover");
 const handovers=handoverEnabled?(await env.DB.prepare(`SELECT p.id,s.name collector,ROUND((p.amount+coalesce(p.advance_amount,0))*100) expected,
   h.received_minor,h.note,h.accepted_at,a.name accepted_by FROM payments p JOIN staff s ON s.id=coalesce(p.received_by,p.entry_by)
   LEFT JOIN collector_cash_handovers h ON h.payment_id=p.id AND h.tenant_id=? LEFT JOIN staff a ON a.id=h.accepted_by
   WHERE p.payment_status='completed' AND lower(p.payment_method)='cash' AND substr(p.payment_date,1,7)=?
   ORDER BY p.id DESC LIMIT 300`).bind(tenant,month).all<{id:number;collector:string;expected:number;received_minor:number|null;note:string|null;accepted_at:string|null;accepted_by:string|null}>()).results:null;
 const result={month,today,canCorrect:hasPermission(actor,"finance.journal.correct"),handovers,vouchers:vouchers.results,totals:totals.results,vat:vat.results,payables:payables.results,cash:cash.results};
 if(u.searchParams.get("format")==="csv"){
 const fingerprint=await authorizeExport(env,actor,"finance.journal");
 // Keep signed amounts numeric so spreadsheet formula protection applies only
 // to text cells; a legitimate reversal must remain a summable negative value.
 const rows=[["Period","Voucher class","Mushak 9.1 note","Taxable value BDT","SD BDT","VAT BDT","Documents including reversals","Reversal documents"],...result.vat.map(v=>[month,v.kind,v.return_note,v.base/100,v.sd/100,v.vat/100,v.documents,v.reversals])];
 return new Response("\uFEFF"+markCsv(csv(rows),fingerprint),{headers:{"X-ERP-Document":fingerprint,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="mushak-9.1-workpaper-'+month+'.csv"',"Cache-Control":"no-store"}});
 }
 return result;
}
function minor(s:unknown){const val=String(s||"0").trim();if(!/^\d{1,9}(\.\d{1,2})?$/.test(val))throw new Response("Invalid BDT amount",{status:400});const [n,f=""]=val.split(".");return Number(n)*100+Number(f.padEnd(2,"0"))}
function validDate(date:string){return /^\d{4}-\d\d-\d\d$/.test(date)&&Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date}
function id(value:FormDataEntryValue|null,required=false){
 const text=String(value||"").trim();if(!text&&!required)return null;
 if(!/^[1-9]\d*$/.test(text)||!Number.isSafeInteger(Number(text)))throw new Response("Invalid document identifier",{status:400});return Number(text);
}
type Voucher={reference:string;posted_on:string;kind:string;counterparty:string;net_minor:number;vat_minor:number;sd_minor:number;return_note:string|null;source_entry:number|null;vendor_invoice:number|null};
const voucherFields=["reference","posted_on","kind","counterparty","net_minor","vat_minor","sd_minor","return_note","source_entry","vendor_invoice"] as const;
function sameVoucher(row:Voucher|null,voucher:Voucher){return !!row&&voucherFields.every(key=>row[key]===voucher[key])}
function voucherInput(f:FormData,reference:string,date:string,kind=String(f.get("kind")),invoice?:number|null):Voucher{
 const customer=String(f.get("party")||"").trim(),note=String(f.get("note")||"").trim()||null;
 const net=minor(f.get("net")),vat=minor(f.get("vat")),sd=minor(f.get("sd"));
 const source=invoice===undefined?id(f.get("source")):null,vendor=kind==="vendor_payment"?(invoice===undefined?id(f.get("invoice"),true):invoice):null;
 if(!kinds.some(k=>k===kind)||!reference||reference.length>80||!customer||customer.length>140||!validDate(date)||net+vat+sd===0||note&&note.length>45||(vat+sd>0&&!note)||(kind==="vendor_payment"&&(vat+sd>0||note||!vendor))||kind.endsWith("_increase")&&(net||source)||kind==="vendor_invoice"&&source)throw new Response("Invalid voucher or missing return note",{status:400});
 return {reference,posted_on:date,kind,counterparty:customer,net_minor:net,vat_minor:vat,sd_minor:sd,return_note:note,source_entry:source,vendor_invoice:vendor};
}
function postStatement(env:AuthEnv,tenant:string,actor:number,v:Voucher){
 return env.DB.prepare("INSERT INTO accounting_vouchers(tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,return_note,source_entry,vendor_invoice,actor_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
 .bind(tenant,...voucherFields.map(key=>v[key]),actor);
}
function journalConflict(error:unknown){return /journal (?:reference|reversal|correction)|vendor payment exceeds|cash evidence and voucher must match|UNIQUE constraint|FOREIGN KEY constraint|CHECK constraint|invalid journal voucher/i.test(String(error))}
function conflict():never{throw new Response("Reference already used, source evidence changed, or voucher conflicts with an active payable. Refresh and review the original document.",{status:409})}
async function originalById(env:AuthEnv,tenant:string,original:number){
 const row=await env.DB.prepare("SELECT * FROM accounting_journal_documents WHERE id=? AND tenant_id=?").bind(original,tenant).first<Row>();
 if(!row||row.posting_sign!==1)throw new Response("Original voucher unavailable",{status:404});return row;
}
async function correctVoucher(env:AuthEnv,tenant:string,actor:number,f:FormData,intent:"reverse"|"correct"){
 const original=id(f.get("original"),true)!,ref=String(f.get("ref")||"").trim(),date=String(f.get("date")||""),reason=String(f.get("reason")||"").trim();
 if(!ref||ref.length>(intent==="correct"?76:80)||!reason||reason.length>500||!validDate(date))throw new Response("A valid date, unique reference and correction reason are required",{status:400});
 const row=await originalById(env,tenant,original);
 if(date<row.posted_on)throw new Response("A correction cannot predate its original voucher",{status:400});
 const reversalRef=intent==="correct"?ref+":R":ref;
 const replacement=intent==="correct"?voucherInput(f,ref+":C",date,row.kind,row.vendor_invoice):null;
 const isReplay=async()=>{
  const reversal=await env.DB.prepare("SELECT original_voucher_id,posted_on,reason FROM accounting_journal_reversals WHERE tenant_id=? AND reference=?").bind(tenant,reversalRef).first<{original_voucher_id:number;posted_on:string;reason:string}>();
  if(!reversal||reversal.original_voucher_id!==original||reversal.posted_on!==date||reversal.reason!==reason)return false;
  if(!replacement)return true;
  const correction=await env.DB.prepare("SELECT v.* FROM accounting_journal_corrections c JOIN accounting_vouchers v ON v.id=c.replacement_voucher_id AND v.tenant_id=c.tenant_id WHERE c.tenant_id=? AND c.reference=? AND c.original_voucher_id=? AND c.reason=?").bind(tenant,ref,original,reason).first<Voucher>();
  return sameVoucher(correction,replacement);
 };
 if(await isReplay())return {message:"This correction is already recorded. No duplicate entries were created."};
 if(row.reversed_by_reference)conflict();
 const reversal=env.DB.prepare("INSERT INTO accounting_journal_reversals(tenant_id,reference,original_voucher_id,posted_on,reason,actor_id) VALUES(?,?,?,?,?,?)").bind(tenant,reversalRef,original,date,reason,actor);
 try{
  if(replacement){
   await env.DB.batch([reversal,postStatement(env,tenant,actor,replacement),env.DB.prepare(`INSERT INTO accounting_journal_corrections(tenant_id,reference,original_voucher_id,replacement_voucher_id,evidence_entry,reason,actor_id)
    SELECT ?,?,?,v.id,?,?,? FROM accounting_vouchers v WHERE v.tenant_id=? AND v.reference=?`)
    .bind(tenant,ref,original,row.evidence_entry,reason,actor,tenant,replacement.reference)]);
  }else await reversal.run();
 }catch(error){if(!journalConflict(error))throw error;if(await isReplay())return {message:"This correction is already recorded. No duplicate entries were created."};conflict()}
 return {message:replacement?"Original retained, reversal posted and linked replacement recorded atomically.":"Reversal posted. The original voucher and its audit history remain available."};
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,{actor,tenant}=await access(env,request);
 if(!isSameOrigin(request)||request.method!=="POST")throw new Response("Invalid request",{status:403});
 const f=await request.formData(),kind=String(f.get("kind")),intent=String(f.get("intent")||"post");
 if(intent==="reverse"||intent==="correct"){
  if(!hasPermission(actor,"finance.journal.correct"))throw new Response("Journal correction permission required",{status:403});
  return correctVoucher(env,tenant,actor.staffId,f,intent);
 }
 if(intent!=="post")throw new Response("Invalid journal action",{status:400});
 if(kind==="cash_handover"){
  if(!await featureEnabled(env,"cash_handover"))throw new Response("Feature unavailable",{status:404});
  const id=Number(f.get("payment_id")),value=String(f.get("received")||""),reason=String(f.get("mismatch_note")||"").trim();
  if(!Number.isSafeInteger(id)||id<1||!/^\d{1,9}(?:\.\d{1,2})?$/.test(value)||reason.length>500)throw new Response("Invalid receipt",{status:400});
  const received=Math.round(Number(value)*100);
  const result=await env.DB.prepare(`INSERT INTO collector_cash_handovers(tenant_id,payment_id,collector_id,accepted_by,expected_minor,received_minor,note)
   SELECT ?,p.id,coalesce(p.received_by,p.entry_by),?,ROUND((p.amount+coalesce(p.advance_amount,0))*100),?,?
   FROM payments p WHERE p.id=? AND p.payment_status='completed' AND lower(p.payment_method)='cash' AND coalesce(p.received_by,p.entry_by)<>?
   AND ROUND((p.amount+coalesce(p.advance_amount,0))*100)>0 AND (ROUND((p.amount+coalesce(p.advance_amount,0))*100)=? OR length(?)>0)
   ON CONFLICT(tenant_id,payment_id) DO NOTHING`).bind(tenant,actor.staffId,received,reason,id,actor.staffId,received,reason).run();
  return {message:result.meta.changes?"Cash handover recorded.":"No handover posted. Check the payment, collector, discrepancy note and prior receipt."};
 }

 const voucher=voucherInput(f,String(f.get("ref")||"").trim(),String(f.get("date")||""));
 const previous=()=>env.DB.prepare("SELECT * FROM accounting_vouchers WHERE tenant_id=? AND reference=?").bind(tenant,voucher.reference).first<Voucher>();
 const prior=await previous();if(prior){if(sameVoucher(prior,voucher))return {message:"This voucher is already posted. No duplicate entries were created."};conflict()}
 if(voucher.source_entry){
  const entry=await env.DB.prepare("SELECT amount,direction FROM finance_ledger_entries WHERE id=? AND currency='BDT' AND substr(created_at,1,10)=?").bind(voucher.source_entry,voucher.posted_on).first<{amount:number;direction:string}>();
  if(!entry||Math.round(entry.amount*100)!==voucher.net_minor+voucher.vat_minor+voucher.sd_minor||entry.direction!==(kind==="income"?"in":"out"))throw new Response("Cash evidence and voucher must match",{status:409});
 }
 try{await postStatement(env,tenant,actor.staffId,voucher).run()}catch(error){if(!journalConflict(error))throw error;if(sameVoucher(await previous(),voucher))return {message:"This voucher is already posted. No duplicate entries were created."};conflict()}
 return {message:"Balanced voucher posted"};
}
import "../components/expired-portal.css";
export default function Journal(){
 const d=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),[kind,setKind]=useState<string>("expense"),[selected,select]=useState("");
 const [operation,setOperation]=useState("reverse"),[originalId,setOriginalId]=useState("");
 const correctable=d.vouchers.filter(v=>v.posting_sign===1&&!v.reversed_by_reference),original=correctable.find(v=>String(v.id)===originalId);
 const account=(key:string)=>d.totals.find(v=>v.account===key)?.amount||0;
 const revenue=-account("revenue"),expense=account("expense"),paying=kind==="vendor_payment",adjust=kind.endsWith("_increase");
 return <main className="support-workspace"><h1>Accounting journal</h1><p>Posted vouchers are permanent. Use a dated reversal or linked correction to retain the original document and its audit trail.</p><Form method="get"><label>Financial period <input name="month" type="month" defaultValue={d.month}/></label><button>View period</button></Form>
 {d.handovers&&<section><h2>Collector cash handover / কালেক্টরের নগদ জমা</h2><p>Record cash counted against each approved receipt. A different staff member must accept the handover.</p>
 <StudioTable tableId="t1"><thead><tr>{["Receipt","Collector","Expected","Accepted","Received by"].map(v=><th key={v}>{v}</th>)}</tr></thead><tbody>{d.handovers.map(r=><tr key={r.id}><td>{r.id}</td><td>{r.collector}</td><td>{money(r.expected)}</td><td>{r.received_minor===null?<Form method="post">
 <input type="hidden" name="kind" value="cash_handover"/><input type="hidden" name="payment_id" value={r.id}/><input aria-label="Counted amount" name="received" type="number" step=".01" min="0" required/>
 <input aria-label="Reason for difference" name="mismatch_note" placeholder="Reason for difference" maxLength={500}/><button>Accept cash</button></Form>:money(r.received_minor)}</td><td>{r.accepted_by} {r.note}</td></tr>)}</tbody></StudioTable></section>}
 <section><h2>Profit &amp; loss · BDT</h2><p><span id="income">Recognized revenue {money(revenue)}</span> · <span id="expense">Expenses {money(expense)}</span> · Net {money(revenue-expense)}</p><p><span id="cash">Cash movement {money(account("cash"))}</span> · Output VAT {money(-account("vat_output"))} · Eligible input VAT {money(account("vat_input"))}</p></section>
 <details><summary>Post voucher</summary><Form method="post" className="expired-grid"><label>Voucher<select name="kind" value={kind} onChange={e=>setKind(e.target.value)}>{kinds.map((k,i)=><option key={k} value={k}>{labels[i]}</option>)}</select></label><label>Date<input type="date" name="date" required/></label><label>Document reference<input name="ref" required/></label>{paying&&<label>Outstanding vendor invoice<select name="invoice" required value={selected} onChange={e=>select(e.target.value)}><option value="">Select invoice</option>{d.payables.map(p=><option value={p.id} key={p.id}>{p.reference} · {p.counterparty} · {money(p.balance)}</option>)}</select></label>}
 <label>Counterparty{paying?<input name="party" readOnly value={d.payables.find(p=>String(p.id)===selected)?.counterparty||""}/>:<input name="party" required/>}</label>{!adjust&&<label>{paying?"Payment":"Net value"} (BDT)<input type="number" min="0" step=".01" name="net" required/></label>}
 {!paying&&<><label>VAT (BDT)<input type="number" min="0" step=".01" name="vat"/></label><label>SD (BDT)<input type="number" min="0" step=".01" name="sd"/></label><label>Mushak 9.1 note / sub-form<input name="note" maxLength={45}/></label></>}
 {!adjust&&kind!=="vendor_invoice"&&<label>Existing cash evidence<select name="source"><option value="">Separate documented transaction</option>{d.cash.filter(c=>c.direction===(kind==="income"?"in":"out")).map(c=><option key={c.id} value={c.id}>#{c.id} · {c.reference_id} · {c.amount}</option>)}</select></label>}<button>Post voucher</button></Form></details>{result&&<p role="status">{result.message}</p>}
 {d.canCorrect&&<details id="journal-corrections"><summary>Reverse or correct a posted voucher</summary><p>Select an original from this period. A correction posts its reversal and replacement together. Reference suffixes :R and :C identify the two documents. Reverse active vendor payments before correcting their invoice.</p>
 <Form name="journal_correction" method="post" className="expired-grid"><label>Action<select name="intent" value={operation} onChange={e=>setOperation(e.target.value)}><option value="reverse">Reverse only</option><option value="correct">Reverse and replace</option></select></label>
 <label>Original voucher<select name="original" required value={originalId} onChange={e=>setOriginalId(e.target.value)}><option value="">Select original</option>{correctable.map(v=><option key={v.id} value={v.id}>{v.reference} · {v.counterparty} · {money(v.net_minor+v.vat_minor+v.sd_minor)}</option>)}</select></label>
 <label>Correction date<input key={originalId+"-date"} name="date" type="date" required min={original?.posted_on} defaultValue={d.today< (original?.posted_on||"")?original?.posted_on:d.today}/></label>
 <label>Unique {operation==="correct"?"correction":"reversal"} reference<input name="ref" required maxLength={operation==="correct"?76:80}/></label>
 <label>Reason<textarea name="reason" required maxLength={500}/></label>
 {operation==="correct"&&original&&<fieldset key={original.id}><legend>Replacement · {labels[kinds.indexOf(original.kind as typeof kinds[number])]}</legend>
 <label>Counterparty<input name="party" required maxLength={140} defaultValue={original.counterparty} readOnly={original.kind==="vendor_payment"}/></label>
 {!original.kind.endsWith("_increase")&&<label>Net value (BDT)<input name="net" type="number" min="0" step=".01" required defaultValue={money(original.net_minor)}/></label>}
 {original.kind!=="vendor_payment"&&<><label>VAT (BDT)<input name="vat" type="number" min="0" step=".01" defaultValue={money(original.vat_minor)}/></label><label>SD (BDT)<input name="sd" type="number" min="0" step=".01" defaultValue={money(original.sd_minor)}/></label><label>Mushak 9.1 note / sub-form<input name="note" maxLength={45} defaultValue={original.return_note||""}/></label></>}
 {original.evidence_entry&&<p>Cash evidence #{original.evidence_entry} remains linked to the original. Keep its gross amount and cash direction; you may correct its tax split and return note.</p>}</fieldset>}
 <button name="journal_correction_submit" disabled={!original}>{operation==="correct"?"Post reversal and replacement":"Post reversal"}</button></Form></details>}
 <section><h2>Mushak 9.1 workpaper</h2><p>Use the applicable NBR return notes and eligible input amounts from the source documents. Reversals reduce this workpaper in their posting period; earlier periods retain their original entries. Review unmapped vouchers and opening balances before filing.</p><Link to={"?month="+d.month+"&format=csv"} reloadDocument>Download VAT workpaper (CSV)</Link></section>
 <StudioTable tableId="t2"><caption>Recent journal vouchers in the selected period</caption><thead><tr>{["Date","Reference","Party","Type","Net","VAT","SD","Return note","Correction history"].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{d.vouchers.map(v=><tr key={v.id}><td>{v.posted_on}</td><td>{v.reference}</td><td>{v.counterparty}</td><td>{v.kind}</td><td>{money(v.net_minor*v.posting_sign)}</td><td>{money(v.vat_minor*v.posting_sign)}</td><td>{money(v.sd_minor*v.posting_sign)}</td><td>{v.return_note||"—"}</td><td>{v.reverses_reference?"Reverses "+v.reverses_reference:v.corrects_reference?"Corrects "+v.corrects_reference:"Original"}{v.reversed_by_reference&&" · Reversed by "+v.reversed_by_reference}{v.correction_reason&&<p>{v.correction_reason}</p>}</td></tr>)}</tbody></StudioTable></main>
}
