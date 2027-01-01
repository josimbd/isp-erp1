import {useState} from "react";
import {Form,Link,useActionData,useLoaderData,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {Save,SetupPending,SuiteDialog,SuiteFilter,SuitePage,SuitePages,SuiteTable,SuiteTabs,useCopy} from "../components/BranchSuite";
import {isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {answer,PAGE_SIZE,suiteActor,suiteFilter,suitePops} from "../lib/branch-suite.server";
import {monthlyBills,recharge,rechargeRows,saveTerms,walletBranches,walletRows,type WalletRow} from "../lib/pop-wallet.server";
import {branchCash,createCashAccount,decideHandover,submitHandover} from "../lib/branch-cash.server";

const tabs=["pops","sub","branches","bills","history","cash"] as const;
const permission="payments.branch_ledger.view";
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await suiteActor(env,request,permission),{url,page,pop}=suiteFilter(request);
 const tab=tabs.find(x=>x===url.searchParams.get("tab"))??"pops";
 const showMode=s.can("payments.wallet.mode.view"),showCredit=showMode&&s.can("payments.wallet.credit.view");
 const showCommission=s.can("payments.wallet.commission.view"),showTotals=s.can("billing.summary.view");
 const showHistory=s.can("payments.wallet.history.view"),showBills=showMode&&s.can("payments.wallet.bills.view");
 if(!s.can("payments.wallet.view")||(tab==="history"&&!showHistory)||(tab==="bills"&&!showBills))
   throw new Response("Wallet permission required",{status:403});
 const asked=url.searchParams.get("month")??"",month=/^20\d{2}-(0[1-9]|1[0-2])$/.test(asked)?asked:new Date(Date.now()+6*3600_000).toISOString().slice(0,7);
 const [pops,branches,wallets,bills,history,cash]=await Promise.all([suitePops(s),walletBranches(s),walletRows(env,s),tab==="bills"?monthlyBills(env,s,month):[],tab==="history"?rechargeRows(env,s,page,pop):[],tab==="cash"?branchCash(s):null]);
 if(!s.can("branches.type.view"))for(const row of pops)Reflect.deleteProperty(row,"pop_mode");
 for(const wallet of wallets??[]){
  for(const key of Object.keys(wallet)){
   if(!["id","scope","enabled","revision","balance",...(showMode?["mode"]:[]),...(showCredit?["credit_limit_minor","credit_expires_ms"]:[]),...(showCommission?["rate_bps"]:[])].includes(key))Reflect.deleteProperty(wallet,key);
  }
 }
 const manager=s.headOffice&&s.can("payments.settlement.settings");
 return {showMode,showCredit,showCommission,showTotals,showHistory,showBills,canReturn:manager&&s.can("payments.wallet.return"),canRecharge:manager&&s.can("payments.wallet.recharge"),tab,page,recharge:Number(url.searchParams.get("recharge"))||0,terms:Number(url.searchParams.get("terms"))||0,pops,branches,wallets,month,bills,history:history.slice(0,PAGE_SIZE),more:history.length>PAGE_SIZE,cash,staffId:s.actor.staffId,
  canManage:manager&&showCredit&&showCommission&&s.can("payments.wallet.terms"),superAdmin:s.superAdmin,canHandover:s.can("payments.transfer.request"),
  canReceive:s.headOffice&&s.can("payments.transfer.approve"),canRegister:s.headOffice&&s.can("branches.manage"),canCreateCash:s.headOffice&&s.can("payments.accounts.manage"),
  nextRef:crypto.randomUUID().slice(0,8).toUpperCase()};
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await suiteActor(env,request,permission);
 if(request.method!=="POST"||!isSameOrigin(request))throw new Response("Permission required",{status:403});
 const f=await request.formData(),intent=String(f.get("intent"));
 return answer(async()=>{
  // Wallet keys gate only recharge and terms; cash handover keeps its own transfer permissions.
  if((intent==="recharge"||intent==="terms")&&!s.can("payments.wallet.view")||(intent==="recharge"&&!s.can("payments.wallet.recharge"))||
    (intent==="terms"&&!["terms","mode.view","credit.view","commission.view"].every(k=>s.can("payments.wallet."+k))))
   throw new Response("Permission required for this wallet action",{status:403});
  if(intent==="recharge")return recharge(env,s,f);
  if(intent==="terms")return saveTerms(env,s,f);
  if(intent==="cash-account")return createCashAccount(s,f);
  if(intent==="handover")return submitHandover(s,f);
  if(intent==="decide")return decideHandover(s,f);
  throw new Response("Unknown action.",{status:400});
 });
}
type Data=Awaited<ReturnType<typeof loader>>;
const modeName=(mode?:string):[string,string]=>mode==="postpaid"?["Postpaid","পোস্টপেইড"]:mode==="prepaid"?["Prepaid","প্রিপেইড"]:["Not set","ঠিক করা হয়নি"];
function Wallets({d}:{d:Data}){
 const {copy,money,number}=useCopy(),[open,setOpen]=useState<{id:number;form:"recharge"|"terms"}|null>(d.canRecharge&&d.recharge?{id:d.recharge,form:"recharge"}:d.canManage&&d.terms&&(d.tab!=="branches"||d.superAdmin)?{id:d.terms,form:"terms"}:null);
 const branch=d.tab==="branches",kind=branch?"branch":"pop",walletOf=new Map(d.wallets?.map(w=>[w.scope,w])),byOwner=(id:number)=>walletOf.get(kind+":"+id);
 const owners=branch?d.branches.map(b=>({id:b.id,name:b.name,status:b.status,note:b.branch_code}))
  :d.pops.filter(p=>Boolean(p.parent_pop_id)===(d.tab==="sub")).map(p=>({id:p.id,name:p.name,status:p.status,note:[p.pop_code,p.parent_name?copy("Parent ","প্যারেন্ট ")+p.parent_name:p.branch_name].filter(Boolean).join(" · ")}));
 const total=owners.reduce((n,p)=>n+(byOwner(p.id)?.balance??0),0),due=owners.reduce((n,p)=>n+Math.min(0,byOwner(p.id)?.balance??0),0);
 const picked=open&&owners.find(p=>p.id===open.id),wallet=picked?byOwner(picked.id):undefined;
 return <><dl className="bs-cards"><div><dt>{copy("Wallets","ওয়ালেট")}</dt><dd>{number(owners.filter(p=>byOwner(p.id)).length)}</dd></div>{d.showTotals&&<><div><dt>{copy("Total balance","মোট ব্যালেন্স")}</dt><dd>{money(total)}</dd></div><div><dt>{copy("Credit used","ব্যবহৃত ক্রেডিট")}</dt><dd>{money(-due)}</dd></div></>}</dl>
 <section className="bs-panel"><SuiteTable id={branch?"branch-wallets":d.tab==="sub"?"sub-pop-wallets":"pop-wallets"} empty={d.tab==="sub"?["No Sub-POP yet. Choose a parent POP when you add a POP.","এখনো কোনো Sub-POP নেই। POP যোগ করার সময় প্যারেন্ট POP বাছাই করুন।"]:undefined}
  columns={[branch?["Own Branch","নিজস্ব শাখা"]:["POP / Reseller","POP / রিসেলার"],...(d.showMode?[["Billing mode","বিলিং মোড"] as [string,string]]:[]),["Balance","ব্যালেন্স",true],...(d.showCredit?[["Credit limit","ক্রেডিট লিমিট",true],["Available","খরচ করা যাবে",true]] as [string,string,boolean][]:[]),...(d.showCommission?[["Commission","কমিশন",true] as [string,string,boolean]]:[]),["Action","কাজ"]]}
  rows={owners.map(p=>{const w=byOwner(p.id),balance=w?.balance??0,credit=w?.mode==="postpaid"?w.credit_limit_minor:0;return {key:p.id,cells:[
   <><strong>{p.name}</strong><small>{p.note}</small></>,
   ...(d.showMode?[w&&!w.enabled?copy("Off","বন্ধ"):copy(...modeName(w?.mode??(branch?undefined:"prepaid")))]:[]),
   <span className={balance<0?"bs-out":undefined}>{money(balance)}</span>,...(d.showCredit?[money(credit),money(Math.max(0,balance+credit))]:[]),...(d.showCommission?[number((w?.rate_bps??0)/100)+"%"]:[]),
   (d.canManage||d.canRecharge)?<span className="bs-actions">{d.canRecharge&&<button type="button" className="bs-3d" disabled={p.status!=="active"||w?.enabled===0||(branch&&!w)} onClick={()=>setOpen({id:p.id,form:"recharge"})}>{copy("Recharge","রিচার্জ")}</button>}{d.canManage&&(!branch||d.superAdmin)&&<button type="button" className="bs-plain" onClick={()=>setOpen({id:p.id,form:"terms"})}>{d.superAdmin?copy("Billing mode","বিলিং মোড"):copy("Settings","সেটিংস")}</button>}</span>:"—"]};})}/></section>
 {picked&&open&&<SuiteDialog title={picked.name} onClose={()=>setOpen(null)}><Form method="post" className="bs-form" onSubmit={()=>setTimeout(()=>setOpen(null))}>
  <input type="hidden" name={kind+"_id"} value={picked.id}/><input type="hidden" name="intent" value={open.form}/>
  {open.form==="recharge"?<><label>{copy("Amount (৳)","টাকা (৳)")}<input name="amount" type="number" min=".01" step=".01" required autoFocus/></label><label>{copy("Reference","রেফারেন্স")}<input name="reference" defaultValue={"RC-"+d.nextRef} maxLength={72} required/></label>
   {(wallet?.balance??0)<0&&<p className="bs-note">{copy(`The credit used (${money(-(wallet?.balance??0))}) is adjusted first.`,`ব্যবহৃত ক্রেডিট (${money(-(wallet?.balance??0))}) আগে সমন্বয় হবে।`)}</p>}</>
  :<Terms wallet={wallet} branch={branch} superAdmin={d.superAdmin}/>}
  <Save>{open.form==="recharge"?copy("Recharge","রিচার্জ করুন"):copy("Save","সেভ করুন")}</Save></Form></SuiteDialog>}
 </>;
}
function Terms({wallet,branch,superAdmin}:{wallet?:WalletRow;branch:boolean;superAdmin:boolean}){
 const {copy,money}=useCopy(),[mode,setMode]=useState(wallet?.mode??"prepaid"),limit=wallet?.mode==="postpaid"?wallet.credit_limit_minor:0,due=-(wallet?.balance??0);
 return <><input type="hidden" name="revision" value={wallet?.revision??0}/>
  {superAdmin?<><label>{copy("Billing mode","বিলিং মোড")}<select name="mode" value={mode} onChange={e=>setMode(e.target.value)}><option value="prepaid">{copy("Prepaid (wallet balance)","প্রিপেইড (ওয়ালেট ব্যালেন্স)")}</option><option value="postpaid">{copy("Postpaid (monthly bill with credit)","পোস্টপেইড (ক্রেডিটসহ মাসিক বিল)")}</option></select></label>
   {mode==="postpaid"&&<label>{copy("Credit limit (৳)","ক্রেডিট লিমিট (৳)")}<input name="limit" type="number" min="1" step=".01" defaultValue={limit?limit/100:""} required/></label>}
   {mode==="prepaid"&&due>0&&<p className="bs-note">{copy(`${money(due)} is still due. It is taken from the next recharge first.`,`এখনো ${money(due)} বাকি আছে। পরের রিচার্জ থেকে এটি আগে কাটা হবে।`)}</p>}</>
  :<input type="hidden" name="limit" value={limit/100}/>}
  {branch?<><input type="hidden" name="commission" value={(wallet?.rate_bps??0)/100}/><p className="bs-note">{copy("After this is saved, online payments of this branch's clients use the branch wallet and its plan rates.","সেভ করার পর এই শাখার গ্রাহকদের অনলাইন পেমেন্ট শাখার ওয়ালেট ও প্ল্যানের রেট অনুযায়ী হিসাব হবে।")}</p></>
  :<><label>{copy("Auto commission (%)","অটো কমিশন (%)")}<input name="commission" type="number" min="0" max="100" step=".01" defaultValue={(wallet?.rate_bps??0)/100} required/></label>
   <label className="bs-check"><input name="enabled" type="checkbox" defaultChecked={wallet?!!wallet.enabled:true}/>{copy("Wallet is on","ওয়ালেট চালু")}</label></>}</>;
}
function Bills({d}:{d:Data}){
 const {copy,money}=useCopy(),due=(minor:number)=>minor<0?<span className="bs-out">{money(-minor)}</span>:money(0);
 return <section className="bs-panel"><Form method="get" className="bs-filter"><input type="hidden" name="tab" value="bills"/><label>{copy("Month","মাস")}<input name="month" type="month" defaultValue={d.month} key={d.month} required/></label><button className="bs-3d">{copy("Show","দেখুন")}</button><button type="button" className="bs-plain" onClick={()=>window.print()}>{copy("Print","প্রিন্ট")}</button></Form>
  <SuiteTable id="postpaid-bills" empty={["No postpaid Branch or POP yet.","এখনো কোনো পোস্টপেইড শাখা বা POP নেই।"]} columns={[["Branch / POP","শাখা / POP"],["Earlier due","আগের বাকি",true],["Bill of this month","এই মাসের বিল",true],["Paid and adjusted","পরিশোধ ও সমন্বয়",true],["Due at month end","মাস শেষে বাকি",true]]}
   rows={d.bills.map(b=>({key:b.scope,cells:[<><strong>{b.name}</strong><small>{b.code}</small></>,due(b.opening),money(b.charged),money(b.paid),due(b.opening-b.charged+b.paid)]}))}/></section>;
}
const states:Record<string,[string,string]>={pending:["Waiting for Head Office","Head Office-এর অপেক্ষায়"],completed:["Received","গ্রহণ হয়েছে"],rejected:["Rejected","বাতিল"],cancelled:["Cancelled","বাতিল"],approved:["Approved","অনুমোদিত"]};
function Cash({d}:{d:Data}){
 const {copy,money,when}=useCopy(),c=d.cash,minor=(n:number)=>Math.round(n*100);
 if(!c)return <SetupPending/>;
 return <><dl className="bs-cards">{c.accounts.map(a=><div key={a.id}><dt>{a.branch_name}{a.pop_name?" · "+a.pop_name:""} · {copy("Cash-in-Hand","হাতে নগদ")}</dt><dd>{money(minor(a.balance))}</dd></div>)}</dl>
 {!c.accounts.length&&<p className="bs-note" role="status">{copy("No branch cash account yet.","এখনো কোনো শাখার নগদ অ্যাকাউন্ট নেই।")}</p>}
 {d.canCreateCash&&c.branches.length>0&&<section className="bs-panel"><h2>{copy("Open a branch cash account","শাখার নগদ অ্যাকাউন্ট খুলুন")}</h2><Form method="post" className="bs-form" key={"a"+d.nextRef}><input type="hidden" name="intent" value="cash-account"/>
  <label>{copy("Own Branch","নিজস্ব শাখা")}<select name="branch_id" required defaultValue=""><option value="">{copy("Select","বাছাই করুন")}</option>{c.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
  <label>{copy("Cash in hand now (৳)","এখন হাতে নগদ (৳)")}<input name="opening" type="number" min="0" step=".01" defaultValue="0" required/></label><Save>{copy("Open account","অ্যাকাউন্ট খুলুন")}</Save></Form></section>}
 {d.canHandover&&c.accounts.length>0&&<section className="bs-panel"><h2>{copy("Head Office Handover","Head Office হ্যান্ডওভার")}</h2>{c.head.length?<Form method="post" className="bs-form" key={"h"+d.nextRef}><input type="hidden" name="intent" value="handover"/><input type="hidden" name="reference" value={"HO-"+d.nextRef}/>
  <label>{copy("From cash","যে নগদ থেকে")}<select name="from" required>{c.accounts.map(a=><option key={a.id} value={a.id}>{a.account_name}</option>)}</select></label>
  <label>{copy("Head Office account","Head Office অ্যাকাউন্ট")}<select name="to" required>{c.head.map(a=><option key={a.id} value={a.id}>{a.account_name}</option>)}</select></label>
  <label>{copy("Amount (৳)","টাকা (৳)")}<input name="amount" type="number" min=".01" step=".01" required/></label><label>{copy("Note","নোট")}<input name="note" maxLength={300}/></label><Save>{copy("Send handover","হ্যান্ডওভার পাঠান")}</Save></Form>:<p className="bs-note">{copy("Create a Head Office account in Finance first.","আগে Finance-এ একটি Head Office অ্যাকাউন্ট তৈরি করুন।")}</p>}</section>}
 <section className="bs-panel"><h2>{copy("Handover ledger","হ্যান্ডওভার লেজার")}</h2><SuiteTable id="branch-handovers" columns={[["Date","তারিখ"],["Branch","শাখা"],["To","যেখানে জমা"],["Amount","টাকা",true],["Status","অবস্থা"],["By","করেছেন"],["Action","কাজ"]]}
  rows={c.handovers.map(h=>({key:h.id,cells:[<>{when(h.created_at)}<small>{h.request_number}</small></>,h.branch_name,h.to_account,money(minor(h.amount)),copy(...(states[h.status]??[h.status,h.status])),<>{h.requester}<small>{h.approver}</small></>,
   d.canReceive&&h.status==="pending"&&h.requested_by!==d.staffId?<Form method="post" className="bs-actions"><input type="hidden" name="intent" value="decide"/><input type="hidden" name="id" value={h.id}/><Save name="decision" value="approved">{copy("Receive","গ্রহণ করুন")}</Save><button className="bs-plain" name="decision" value="rejected">{copy("Reject","বাতিল")}</button></Form>:"—"]}))}/></section>
 <section className="bs-panel"><h2>{copy("Cash ledger","নগদ লেজার")}</h2><SuiteTable id="branch-cash" columns={[["Date","তারিখ"],["Account","অ্যাকাউন্ট"],["Details","বিবরণ"],["In","জমা",true],["Out","খরচ",true]]}
  rows={c.lines.map(l=>({key:l.id,cells:[when(l.created_at),l.account_name,l.description||l.entry_type,l.direction==="in"?<span className="bs-in">{money(minor(l.amount))}</span>:"",l.direction==="out"?<span className="bs-out">{money(minor(l.amount))}</span>:""]}))}/></section></>;
}
export default function PopWallets(){
 const d=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),{copy,money,when}=useCopy();
 return <SuitePage title={["Wallets & Recharge","ওয়ালেট ও রিচার্জ"]} note={["Prepaid or postpaid wallets for own branches, POPs and Sub-POPs, and branch cash.","নিজস্ব শাখা, POP ও Sub-POP-এর প্রিপেইড বা পোস্টপেইড ওয়ালেট এবং শাখার নগদ হিসাব।"]} result={result}
  action={d.canReturn&&<Link className="bs-3d" to="/finance/reseller-wallets">{copy("Returns & refunds","ফেরত ও সমন্বয়")}</Link>}>
  <SuiteTabs current={d.tab} tabs={[["pops","POP/Reseller Wallets","POP/রিসেলার ওয়ালেট"],["sub","Sub-Reseller Wallets","সাব-রিসেলার ওয়ালেট"],["branches","Own Branch Wallets","নিজস্ব শাখার ওয়ালেট"],...(d.showBills?[["bills","Postpaid Monthly Bills","পোস্টপেইড মাসিক বিল"] as [string,string,string]]:[]),...(d.showHistory?[["history","Recharge History","রিচার্জের ইতিহাস"] as [string,string,string]]:[]),["cash","Own Branch Cash","নিজস্ব শাখার নগদ"]]}/>
  {d.tab==="cash"?<Cash d={d}/>:!d.wallets?<SetupPending/>:d.tab==="history"?<section className="bs-panel"><SuiteFilter pops={d.pops} search={false}/>
   <SuiteTable id="pop-recharges" columns={[["Date","তারিখ"],["POP / Reseller","POP / রিসেলার"],["Reference","রেফারেন্স"],["Amount","টাকা",true],["By","করেছেন"]]}
    rows={d.history.map(h=>({key:h.id,cells:[when(h.noted_at),h.pop_name,h.ref.replace(/^operator:/,""),money(h.delta_minor),h.actor_name||"—"]}))}/><SuitePages page={d.page} more={d.more}/></section>
  :d.tab==="bills"?<Bills d={d}/>:<Wallets key={d.tab} d={d}/>}
  {d.canRegister&&<nav className="bs-tabs" aria-label={copy("Earlier registers","আগের রেজিস্টার")}><Link to="/pop/funding?view=register">{copy("Branch funding register","শাখার ফান্ডিং রেজিস্টার")}</Link><Link to="/pop/payments">{copy("Client PGW payments","গ্রাহকের PGW পেমেন্ট")}</Link><Link to="/pop/settlement">{copy("PGW settlement","PGW সেটেলমেন্ট")}</Link></nav>}
 </SuitePage>;
}
