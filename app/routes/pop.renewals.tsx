import {Form,Link,useActionData,useLoaderData,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {Save,SetupPending,SuiteFilter,SuitePage,SuitePages,SuiteTable,SuiteTabs,useCopy} from "../components/BranchSuite";
import {isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {answer,PAGE_SIZE,suiteActor,suiteFilter,suitePops} from "../lib/branch-suite.server";
import {commissionHistory,maxRenewDays,renewalHistory,renewalQuote,renewClient} from "../lib/pop-renewal.server";

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await suiteActor(env,request,"customers.expiry.extend"),{url,page,pop}=suiteFilter(request);
 const tab=url.searchParams.get("tab")==="commissions"?"commissions":"renew",client=(url.searchParams.get("client")||"").trim().slice(0,120),days=Number(url.searchParams.get("days"));
 const [pops,renewals,commissions]=await Promise.all([suitePops(s),renewalHistory(s,page,pop),tab==="commissions"?commissionHistory(env,s,page,pop):[]]);
 let quote:Awaited<ReturnType<typeof renewalQuote>>|null=null,problem="";
 if(tab==="renew"&&renewals&&client&&Number.isSafeInteger(days)&&days>0&&days<=maxRenewDays){
  const checked=await answer(async()=>{quote=await renewalQuote(env,s,client,days);return "";});problem=checked.error??"";
 }
 const rows=tab==="commissions"?commissions:renewals??[];
 return {tab,page,pops,client,days:Number.isSafeInteger(days)&&days>0?days:1,problem,quote:quote as Awaited<ReturnType<typeof renewalQuote>>|null,ready:renewals!==null,
  renewals:(renewals??[]).slice(0,PAGE_SIZE),commissions:commissions.slice(0,PAGE_SIZE),more:rows.length>PAGE_SIZE,
  nextRef:"DR-"+crypto.randomUUID().slice(0,8).toUpperCase(),canSetRates:s.headOffice&&s.can("payments.settlement.settings")};
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await suiteActor(env,request,"customers.expiry.extend");
 if(request.method!=="POST"||!isSameOrigin(request))throw new Response("Permission required",{status:403});
 const f=await request.formData();
 return answer(()=>renewClient(env,s,f));
}
export default function PopRenewals(){
 const d=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),{copy,money,number,when}=useCopy(),q=d.quote;
 return <SuitePage title={["Day Renew & Auto Commissions","দিনভিত্তিক রিনিউ ও অটো কমিশন"]} note={["Renew a client for a few days from the POP wallet. Commission is added automatically.","POP ওয়ালেট থেকে গ্রাহককে কয়েক দিনের জন্য রিনিউ করুন। কমিশন নিজে থেকেই যোগ হয়।"]} result={result??(d.problem?{error:d.problem}:undefined)}
  action={d.canSetRates&&<Link className="bs-3d" to="/pop/wallets">{copy("Set commission","কমিশন সেট করুন")}</Link>}>
  <SuiteTabs current={d.tab} tabs={[["renew","Day Renew","দিনভিত্তিক রিনিউ"],["commissions","Auto Commissions","অটো কমিশন"]]}/>
  {!d.ready&&<SetupPending/>}
  {d.ready&&d.tab==="renew"&&<><section className="bs-panel"><h2>{copy("Renew a client","গ্রাহক রিনিউ করুন")}</h2>
   <Form method="get" className="bs-form" key={d.client+d.days}><label>{copy("Client code, PPPoE ID or phone","গ্রাহকের কোড, PPPoE আইডি বা ফোন")}<input name="client" defaultValue={d.client} required maxLength={120}/></label>
    <label>{copy("Days","দিন")}<input name="days" type="number" min="1" max="365" defaultValue={d.days} required/></label><button className="bs-plain">{copy("Check cost","খরচ দেখুন")}</button></Form>
   {q&&<Form method="post" className="bs-form" style={{marginTop:14}} key={d.nextRef}><input type="hidden" name="reference" value={d.nextRef}/><input type="hidden" name="client" value={d.client}/><input type="hidden" name="days" value={q.days}/><input type="hidden" name="charge" value={q.charge}/>
    <dl className="bs-cards" style={{gridColumn:"1/-1"}}><div><dt>{q.client.package_name} · {q.client.pop_name}</dt><dd>{q.client.name}</dd></div><div><dt>{copy("From POP wallet","POP ওয়ালেট থেকে কাটবে")}</dt><dd>{money(q.charge)}</dd></div>
     {q.commission>0&&<div><dt>{copy("Commission to ","কমিশন পাবে ")}{q.parentName}</dt><dd>{money(q.commission)}</dd></div>}<div><dt>{copy("New expiry","নতুন মেয়াদ")}</dt><dd>{q.after}</dd></div></dl>
    {q.wallet?<Save>{copy("Confirm renew","রিনিউ নিশ্চিত করুন")}</Save>:<p className="bs-note" role="alert">{copy("Recharge this POP wallet first.","আগে এই POP-এর ওয়ালেট রিচার্জ করুন।")}</p>}</Form>}</section>
   <section className="bs-panel"><h2>{copy("Renew history","রিনিউর ইতিহাস")}</h2><SuiteFilter pops={d.pops} search={false}/><SuiteTable id="pop-renewals" columns={[["Date","তারিখ"],["Client","গ্রাহক"],["POP","POP"],["Days","দিন",true],["Charge","কাটা টাকা",true],["Parent commission","প্যারেন্টের কমিশন",true],["New expiry","নতুন মেয়াদ"],["By","করেছেন"]]}
    rows={d.renewals.map(r=>({key:r.id,cells:[<>{when(r.created_at)}<small>{r.reference}</small></>,<>{r.name}<small>{r.client_code}</small></>,r.pop_name,number(r.days),money(r.charge_minor),money(r.commission_minor),r.expiry_after,r.actor_name]}))}/><SuitePages page={d.page} more={d.more}/></section></>}
  {d.tab==="commissions"&&<section className="bs-panel"><p className="bs-note" style={{marginBottom:12}}>{copy("Online payments add the wallet's commission. A Sub-POP renewal adds the rate difference to its parent POP.","অনলাইন পেমেন্টে ওয়ালেটের কমিশন যোগ হয়। Sub-POP রিনিউ করলে রেটের পার্থক্য প্যারেন্ট POP পায়।")}</p><SuiteFilter pops={d.pops} search={false}/>
   <SuiteTable id="pop-commissions" columns={[["Date","তারিখ"],["POP / Reseller","POP / রিসেলার"],["Source","উৎস"],["Collected","আদায়",true],["Rate","হার",true],["Commission","কমিশন",true]]}
    rows={d.commissions.map(c=>({key:c.id,cells:[when(c.noted_at),c.pop_name,c.ref.startsWith("day-renew")?copy("Sub-POP renewal","Sub-POP রিনিউ"):copy("Online payment","অনলাইন পেমেন্ট"),c.gross_minor?money(c.gross_minor):"—",c.rate_bps==null?copy("Tariff margin","ট্যারিফ মার্জিন"):number(c.rate_bps/100)+"%",money(c.delta_minor)]}))}/><SuitePages page={d.page} more={d.more}/></section>}
 </SuitePage>;
}
