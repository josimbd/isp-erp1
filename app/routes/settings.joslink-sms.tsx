import {data,useActionData,useLoaderData,Form,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import {clientView,clientChange,type ClientEnv,type HostView} from "../lib/joslink-sms-client.server";
import {useUiLanguage} from "../lib/use-ui-language";

/** ISP page for JOSLink SMS: own balance, rates and report, plus SMS accounts
 * for its branches and POPs. The owner's gateway is never shown here. */
const headers={"Cache-Control":"private, no-store"};
async function admin(env:AuthEnv,request:Request){
 const actor=await getStaffSession(env,request);
 if(!actor)throw new Response("Unauthorized",{status:401,headers});
 if(!hasPermission(actor,"roles.manage")||!await tenantSettingsAdmin(env,actor))throw new Response("Forbidden",{status:403,headers});
 return actor;
}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv&ClientEnv;await admin(env,request);
 const {token:_hidden,...view}=await clientView(env);
 return data(view,{headers});
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv&ClientEnv;await admin(env,request);
 if(request.method!=="POST"||!isSameOrigin(request))throw new Response("Forbidden",{status:403,headers});
 const f=await request.formData(),op=String(f.get("op")??"");
 const taka=(k:string)=>Math.round(Number(f.get(k))*100);
 const result=await clientChange(env,{op,account_id:String(f.get("account_id")??"").trim().toLowerCase(),label:String(f.get("label")??"").trim(),sms_type:String(f.get("sms_type")??""),rate_paisa:taka("rate"),amount_paisa:taka("amount"),reference:String(f.get("reference")??"").trim()});
 // A new POP token is returned once for the person who created it.
 return data({ok:result.ok,error:result.error,token:op==="child-create"?result.token:undefined,account_id:result.account_id},{headers});
}
const money=(p?:number)=>p===undefined?"—":"৳"+(p/100).toFixed(2);
export default function JoslinkSmsPage(){
 const v=useLoaderData<typeof loader>() as HostView,done=useActionData<typeof action>() as {ok:boolean;error?:string;token?:string;account_id?:string}|undefined;
 const bn=useUiLanguage().language==="bn",tr=(en:string,b:string)=>bn?b:en;
 if(!v.ok)return <main className="page"><h1>JOSLink SMS</h1><p>{v.error==="NOT_LINKED"?tr("Add the JOSLink SMS gateway in SMS & WhatsApp settings first (custom HTTP gateway with your account ID and token).","আগে SMS ও WhatsApp সেটিং-এ JOSLink SMS গেটওয়ে যোগ করুন (আপনার অ্যাকাউন্ট আইডি ও টোকেনসহ কাস্টম HTTP গেটওয়ে)।"):tr("SMS balance is unavailable right now. Try again shortly.","এখন SMS ব্যালান্স পাওয়া যাচ্ছে না। একটু পরে আবার চেষ্টা করুন।")}</p></main>;
 const rate=(t:string)=>money(v.rates?.find(r=>r.sms_type===t)?.rate_paisa);
 return <main className="page">
  <h1>JOSLink SMS</h1>
  <section aria-label={tr("Balance","ব্যালান্স")}>
   <p><strong style={{fontSize:"2em"}}>{money(v.balance_paisa)}</strong> {v.low_balance&&<span role="alert" style={{color:"var(--erp-danger,#dc2626)",fontWeight:700}}>{tr("Low balance","ব্যালান্স কম")}</span>}</p>
   <p>{tr("Rate per SMS part","প্রতি SMS অংশের রেট")}: {tr("Non-masking","নন-মাস্কিং")} {rate("non_masking")} · {tr("Masking","মাস্কিং")} {rate("masking")}</p>
   <p>{tr("To add balance, pay your JOSLink account by bKash, Nagad or cash. The balance is added automatically once the payment is confirmed.","ব্যালান্স যোগ করতে আপনার JOSLink অ্যাকাউন্টে bKash, Nagad বা ক্যাশে পেমেন্ট করুন। পেমেন্ট নিশ্চিত হলে ব্যালান্স নিজে যোগ হবে।")}</p>
  </section>
  {done&&<p role="status">{done.ok?tr("Saved.","সেভ হয়েছে।"):tr("Not saved: ","সেভ হয়নি: ")+(done.error??"")}</p>}
  {done?.token&&<p role="alert">{tr("Token for ","টোকেন: ")}<strong>{done.account_id}</strong> <code>{done.token}</code> · {tr("Copy it now; it is not shown again.","এখনই কপি করুন, আর দেখানো হবে না।")}</p>}
  <h2>{tr("SMS report (latest 100)","SMS রিপোর্ট (শেষ ১০০টি)")}</h2>
  <div className="hub-table-wrap"><table className="hub-table"><thead><tr><th scope="col">{tr("Time","সময়")}</th><th scope="col">{tr("To","প্রাপক")}</th><th scope="col">{tr("Parts","অংশ")}</th><th scope="col">{tr("Cost","খরচ")}</th><th scope="col">{tr("Status","অবস্থা")}</th></tr></thead>
   <tbody>{(v.report??[]).length?(v.report??[]).map((r,i)=><tr key={i}><td>{new Date(Number(r.updated_at_ms)).toLocaleString(bn?"bn-BD":"en-GB")}</td><td>{String(r.recipient??"—")}</td><td>{String(r.parts??"—")}</td><td>{r.status==="rejected"?"৳0.00":money(Number(r.cost_paisa))}</td><td>{String(r.status)}</td></tr>):<tr><td colSpan={5}>{tr("No SMS yet.","এখনো কোনো SMS নেই।")}</td></tr>}</tbody></table></div>
  <h2>{tr("Branch and POP SMS accounts","ব্রাঞ্চ ও POP-এর SMS অ্যাকাউন্ট")}</h2>
  <div className="hub-table-wrap"><table className="hub-table"><thead><tr><th scope="col">{tr("Account","অ্যাকাউন্ট")}</th><th scope="col">{tr("Balance","ব্যালান্স")}</th><th scope="col">{tr("Status","অবস্থা")}</th></tr></thead>
   <tbody>{(v.children??[]).length?(v.children??[]).map(c=><tr key={c.account_id}><td>{c.label} <code>{c.account_id}</code></td><td>{money(c.balance_paisa)}</td><td>{c.enabled?tr("On","চালু"):tr("Off","বন্ধ")}</td></tr>):<tr><td colSpan={3}>{tr("None yet.","এখনো নেই।")}</td></tr>}</tbody></table></div>
  <Form method="post" className="hub-form"><input type="hidden" name="op" value="child-create"/><h3>{tr("Add branch or POP","ব্রাঞ্চ বা POP যোগ")}</h3>
   <label>{tr("Account ID","অ্যাকাউন্ট আইডি")}<input name="account_id" required maxLength={63} pattern="[a-z0-9][a-z0-9-]*[a-z0-9]"/></label><label>{tr("Name","নাম")}<input name="label" required maxLength={120}/></label><button className="hub-3d">{tr("Create","তৈরি")}</button></Form>
  <Form method="post" className="hub-form"><input type="hidden" name="op" value="child-rate"/><h3>{tr("Your rate for a branch or POP","ব্রাঞ্চ বা POP-এর জন্য আপনার রেট")}</h3>
   <label>{tr("Account","অ্যাকাউন্ট")}<select name="account_id" required>{(v.children??[]).map(c=><option key={c.account_id} value={c.account_id}>{c.label}</option>)}</select></label>
   <label>{tr("Type","ধরন")}<select name="sms_type"><option value="non_masking">{tr("Non-masking","নন-মাস্কিং")}</option><option value="masking">{tr("Masking","মাস্কিং")}</option></select></label>
   <label>{tr("Rate (৳)","রেট (৳)")}<input name="rate" type="number" step="0.01" min="0.01" required/></label><button className="hub-3d">{tr("Save","সেভ")}</button></Form>
  <Form method="post" className="hub-form"><input type="hidden" name="op" value="child-credit"/><h3>{tr("Add balance to a branch or POP","ব্রাঞ্চ বা POP-এ ব্যালান্স যোগ")}</h3>
   <label>{tr("Account","অ্যাকাউন্ট")}<select name="account_id" required>{(v.children??[]).map(c=><option key={c.account_id} value={c.account_id}>{c.label}</option>)}</select></label>
   <label>{tr("Amount (৳)","টাকা (৳)")}<input name="amount" type="number" step="0.01" min="0.01" required/></label>
   <label>{tr("Reference (receipt or TrxID)","রেফারেন্স (রসিদ বা TrxID)")}<input name="reference" required maxLength={100}/></label><button className="hub-3d">{tr("Add","যোগ")}</button></Form>
 </main>;
}
