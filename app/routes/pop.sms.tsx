import {Form,useActionData,useLoaderData,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {Save,SetupPending,SuiteFilter,SuitePage,SuitePages,SuiteTable,SuiteTabs,useCopy} from "../components/BranchSuite";
import {isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {answer,audit,inScope,minor,optional,PAGE_SIZE,reference,suiteActor,suiteFilter,suitePops,wholeNumber,type SuiteActor} from "../lib/branch-suite.server";
import {popWallet} from "../lib/pop-wallet.server";

type Entry={id:number;pop_name:string;ref:string;kind:string;units:number;rate_minor:number;note:string|null;actor_name:string|null;created_at:string};
const permission="payments.branch_ledger.view";
const manages=(s:SuiteActor)=>s.headOffice&&s.can("payments.settlement.settings");
export async function loader({context,request}:LoaderFunctionArgs){
 const s=await suiteActor(context.cloudflare.env as AuthEnv,request,permission),{url,page,pop}=suiteFilter(request),tab=url.searchParams.get("tab")==="pricing"?"pricing":"ledger";
 const [pops,saved]=await Promise.all([suitePops(s),optional(Promise.all([
  s.db.prepare(`SELECT e.pop_id,SUM(e.units) AS units FROM pop_sms_entries e JOIN pops p ON p.id=e.pop_id WHERE ${inScope("p.branch_id","p.id")} GROUP BY e.pop_id`).bind(...s.binds).all<{pop_id:number;units:number}>(),
  s.db.prepare("SELECT scope,rate_minor FROM pop_sms_rates").all<{scope:string;rate_minor:number}>(),
  s.db.prepare(`SELECT e.id,p.name AS pop_name,e.ref,e.kind,e.units,e.rate_minor,e.note,staff.name AS actor_name,e.created_at FROM pop_sms_entries e JOIN pops p ON p.id=e.pop_id LEFT JOIN staff ON staff.id=e.actor_id
   WHERE ${inScope("p.branch_id","p.id")} AND (?=0 OR p.id=?) ORDER BY e.id DESC LIMIT ? OFFSET ?`).bind(...s.binds,pop,pop,PAGE_SIZE+1,(page-1)*PAGE_SIZE).all<Entry>()
 ]))]);
 const ids=new Set(pops.map(p=>"pop:"+p.id));
 return {tab,page,pops,ready:saved!==null,balances:saved?.[0].results??[],rates:(saved?.[1].results??[]).filter(r=>r.scope==="global"||ids.has(r.scope)),
  entries:(saved?.[2].results??[]).slice(0,PAGE_SIZE),more:(saved?.[2].results.length??0)>PAGE_SIZE,canManage:manages(s),nextRef:"SMS-"+crypto.randomUUID().slice(0,8).toUpperCase()};
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await suiteActor(env,request,permission);
 if(request.method!=="POST"||!isSameOrigin(request)||!manages(s))throw new Response("Permission required",{status:403});
 const f=await request.formData(),intent=String(f.get("intent"));
 return answer(async()=>{
  const pops=await suitePops(s);
  if(intent==="rate"){
   const scope=String(f.get("scope")),rate=minor(f.get("rate"));
   if(scope!=="global"&&!pops.some(p=>"pop:"+p.id===scope))throw new Response("Select a POP.",{status:404});
   if(!rate||rate>100000)throw new Response("Enter a valid amount.",{status:400});
   await s.db.batch([s.db.prepare("INSERT INTO pop_sms_rates(scope,rate_minor,updated_by) VALUES(?,?,?) ON CONFLICT(scope) DO UPDATE SET rate_minor=excluded.rate_minor,updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP").bind(scope,rate,s.actor.staffId),
    audit(s,"pop.sms.rate","sms_rate",scope,{rate_minor:rate})]);
   return "Saved.";
  }
  const pop=pops.find(p=>p.id===Number(f.get("pop_id"))),ref=reference(f.get("reference")),units=wholeNumber(f.get("units"),1000000),kind=intent==="purchase"||intent==="grant"||intent==="usage"?intent:null;
  if(!pop)throw new Response("Select a POP.",{status:404});
  if(!kind)throw new Response("Unknown action.",{status:400});
  const signed=kind==="usage"?-units:units,old=await s.db.prepare("SELECT pop_id,kind,units,actor_id FROM pop_sms_entries WHERE ref=?").bind(ref).first<{pop_id:number;kind:string;units:number;actor_id:number}>();
  if(old){if(old.pop_id===pop.id&&old.kind===kind&&old.units===signed&&old.actor_id===s.actor.staffId)return "Saved.";throw new Response("This reference is already used.",{status:409});}
  let rate=0,wallet:number|null=null;
  if(kind==="purchase"){
   rate=Number(await s.db.prepare("SELECT rate_minor FROM pop_sms_rates WHERE scope IN (?,'global') ORDER BY scope='global' LIMIT 1").bind("pop:"+pop.id).first<number>("rate_minor")||0);
   if(!rate)throw new Response("Set the SMS price first.",{status:409});
   const row=await popWallet(env,pop.id);
   if(!row?.enabled)throw new Response("Recharge this POP wallet first.",{status:409});
   wallet=row.id;
  }
  await s.db.batch([s.db.prepare("INSERT INTO pop_sms_entries(pop_id,ref,kind,units,rate_minor,wallet_id,note,actor_id) VALUES(?,?,?,?,?,?,?,?)").bind(pop.id,ref,kind,signed,rate,wallet,String(f.get("note")||"").trim().slice(0,200)||null,s.actor.staffId),
   audit(s,"pop.sms."+kind,"pop",pop.id,{reference:ref,units:signed,rate_minor:rate})]);
  return "Saved.";
 });
}
const kinds:Record<string,[string,string]>={purchase:["Bought from wallet","ওয়ালেট থেকে কেনা"],grant:["Free SMS","ফ্রি SMS"],usage:["Used","ব্যবহার"]};
export default function PopSms(){
 const d=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),{copy,money,number,when}=useCopy();
 const units=new Map(d.balances.map(b=>[b.pop_id,b.units])),rates=new Map(d.rates.map(r=>[r.scope,r.rate_minor])),global=rates.get("global");
 return <SuitePage title={["SMS Wallet & Pricing","SMS ওয়ালেট ও মূল্য"]} note={["SMS balance and price for each POP.","প্রতিটি POP-এর SMS ব্যালেন্স ও মূল্য।"]} result={result}>
  <SuiteTabs current={d.tab} tabs={[["ledger","SMS Balance & Ledger","SMS ব্যালেন্স ও লেজার"],["pricing","SMS Pricing","SMS মূল্য"]]}/>
  {!d.ready?<SetupPending/>:d.tab==="ledger"?<>
   <dl className="bs-cards">{d.pops.map(p=><div key={p.id}><dt>{p.name}</dt><dd>{number(units.get(p.id)??0)} SMS</dd></div>)}</dl>
   {d.canManage&&<section className="bs-panel"><h2>{copy("Update SMS balance","SMS ব্যালেন্স পরিবর্তন")}</h2><Form method="post" className="bs-form" key={d.nextRef}><input type="hidden" name="reference" value={d.nextRef}/>
    <label>POP<select name="pop_id" required defaultValue=""><option value="">{copy("Select a POP","POP বাছাই করুন")}</option>{d.pops.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <label>{copy("Type","ধরন")}<select name="intent">{Object.entries(kinds).map(([id,text])=><option key={id} value={id}>{copy(...text)}</option>)}</select></label>
    <label>{copy("Number of SMS","SMS সংখ্যা")}<input name="units" type="number" min="1" max="1000000" required/></label><label>{copy("Note","নোট")}<input name="note" maxLength={200}/></label><Save>{copy("Save","সেভ করুন")}</Save></Form>
    <p className="bs-note" style={{marginTop:12}}>{copy("Sent SMS are not deducted automatically yet. Record them here as Used.","পাঠানো SMS এখনো নিজে থেকে কাটা হয় না। এখানে 'ব্যবহার' হিসেবে লিখুন।")}</p></section>}
   <section className="bs-panel"><h2>{copy("SMS ledger","SMS লেজার")}</h2><SuiteFilter pops={d.pops} search={false}/><SuiteTable id="pop-sms-ledger" columns={[["Date","তারিখ"],["POP","POP"],["Type","ধরন"],["SMS","SMS",true],["Price","মূল্য",true],["Total","মোট",true],["Note","নোট"],["By","করেছেন"]]}
    rows={d.entries.map(e=>({key:e.id,cells:[<>{when(e.created_at)}<small>{e.ref}</small></>,e.pop_name,copy(...(kinds[e.kind]??[e.kind,e.kind])),<span className={e.units<0?"bs-out":"bs-in"}>{number(e.units)}</span>,e.rate_minor?money(e.rate_minor):"—",e.rate_minor?money(e.units*e.rate_minor):"—",e.note||"—",e.actor_name]}))}/><SuitePages page={d.page} more={d.more}/></section></>
  :<section className="bs-panel"><h2>{copy("Price per SMS","প্রতি SMS-এর মূল্য")}</h2>{d.canManage&&<Form method="post" className="bs-form" style={{marginBottom:14}}><input type="hidden" name="intent" value="rate"/>
    <label>{copy("For","কার জন্য")}<select name="scope"><option value="global">{copy("All POPs (default)","সব POP (ডিফল্ট)")}</option>{d.pops.map(p=><option key={p.id} value={"pop:"+p.id}>{p.name}</option>)}</select></label>
    <label>{copy("Price (৳)","মূল্য (৳)")}<input name="rate" type="number" min=".01" max="1000" step=".01" required/></label><Save>{copy("Save price","মূল্য সেভ করুন")}</Save></Form>}
    <SuiteTable id="pop-sms-prices" columns={[["POP / Reseller","POP / রিসেলার"],["Price","মূল্য",true],["Source","উৎস"]]} rows={d.pops.map(p=>{const own=rates.get("pop:"+p.id),rate=own??global;return {key:p.id,cells:[p.name,rate?money(rate):copy("Not set","সেট করা হয়নি"),own?copy("Own price","নিজস্ব মূল্য"):copy("Default","ডিফল্ট")]};})}/></section>}
 </SuitePage>;
}
