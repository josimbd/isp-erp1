import {Form,Link,useActionData,useLoaderData,useNavigation} from "react-router";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {useState,type ReactNode} from "react";
import {StudioTable} from "../components/StudioTable";
import {useUiLanguage} from "../lib/use-ui-language";
import type {AuthEnv} from "../lib/auth.server";
import {loadAccounting,mutateAccounting,type AccountingData,type Entry} from "../lib/accounting-entries.server";
import {ACCOUNT_HEADS,ACCOUNTING_PAGES,CATEGORY_SUGGESTIONS,HEAD_LABELS,SOURCE_LABELS,formatTaka,type AccountingPage,type EntryType} from "../lib/accounting-entries";
import "../styles/accounting.css";

function pageOf(request:Request):AccountingPage{
 const path=new URL(request.url).pathname.replace(/\/+$/,"");
 const page=(Object.keys(ACCOUNTING_PAGES) as AccountingPage[]).find(key=>ACCOUNTING_PAGES[key]===path);
 if(!page)throw new Response("Not found",{status:404});
 return page;
}
export async function loader({context,request}:LoaderFunctionArgs){return loadAccounting(context.cloudflare.env as AuthEnv,request,pageOf(request));}
export async function action({context,request}:ActionFunctionArgs){
 try{return await mutateAccounting(context.cloudflare.env as AuthEnv,request,pageOf(request));}
 catch(error){if(error instanceof Response&&error.status>=400&&error.status<500&&error.status!==401&&error.status!==403)return {error:await error.text()};throw error;}
}

function useL(){const {language}=useUiLanguage();return (en:string,bn:string)=>language==="bn"?bn:en;}
const titles:Record<AccountingPage,[string,string,string,string]>={
 overview:["Accounting Overview","হিসাবের সারসংক্ষেপ","Income, expense and balance by account","অ্যাকাউন্ট অনুযায়ী আয়, ব্যয় ও জের"],
 income:["Income","আয়","ISP bills, POS receipts and other income","ISP বিল, POS রসিদ ও অন্যান্য আয়"],
 expense:["Expense","ব্যয়","Office, bandwidth, salary and network costs","অফিস, ব্যান্ডউইথ, বেতন ও নেটওয়ার্ক খরচ"],
 daily:["Daily Account","দৈনিক হিসাব","Cashbook: opening, today's income and expense, closing","ক্যাশবুক: প্রারম্ভিক জের, আজকের আয়-ব্যয় ও সমাপনী জের"]
};
function Field({label,children}:{label:string;children:ReactNode}){return <label className="acc-field"><span>{label}</span>{children}</label>;}
function Save({children}:{children:ReactNode}){const n=useNavigation();return <button className="acc-btn acc-btn-primary" type="submit" disabled={n.state!=="idle"}>{children}</button>;}
function Kpi({label,value,tone}:{label:string;value:number;tone:"income"|"expense"|"net"|"cash"}){
 return <div className="acc-kpi" data-tone={tone}><span>{label}</span><strong>{formatTaka(value)}</strong></div>;
}
function HeadSelect({value=""}:{value?:string}){
 const l=useL();
 return <Field label={l("Account","অ্যাকাউন্ট")}><select name="account_head" required defaultValue={value||"Cash"}>{ACCOUNT_HEADS.map(h=><option key={h} value={h}>{l(HEAD_LABELS[h].en,HEAD_LABELS[h].bn)}</option>)}</select></Field>;
}

function unitName(d:AccountingData,key:string,l:(en:string,bn:string)=>string){
 const u=d.units.find(x=>x.key===key);
 return !u?key:u.kind==="head"?l("Head Office","হেড অফিস"):(u.kind==="branch"?l("Branch","ব্রাঞ্চ"):l("POP","পপ"))+" · "+u.name;
}
function UnitSelect({d}:{d:AccountingData}){
 const l=useL();
 if(d.units.length<2)return <input type="hidden" name="unit" value={d.units[0]?.key??""}/>;
 return <Field label={l("Office","অফিস")}><select name="unit" required defaultValue={d.unit||d.units[0].key}>{d.units.map(u=><option key={u.key} value={u.key}>{unitName(d,u.key,l)}</option>)}</select></Field>;
}
function ByUnit({d}:{d:AccountingData}){
 const l=useL();
 if(d.units.length<2||d.unit)return null;
 return <section className="acc-card"><h2>{l("Profit and loss by office this month","এ মাসে অফিস অনুযায়ী লাভ-ক্ষতি")}</h2><div className="acc-table"><StudioTable tableId="accounting-units"><thead><tr>
  <th>{l("Office","অফিস")}</th><th className="acc-num">{l("Income","আয়")}</th><th className="acc-num">{l("Expense","ব্যয়")}</th><th className="acc-num">{l("Net","নিট")}</th></tr></thead>
  <tbody>{d.units.map(u=>{const r=d.byUnit.find(x=>x.unit===u.key),income=r?.income??0,expense=r?.expense??0;
   return <tr key={u.key}><td><Link to={"?month="+d.month+"&unit="+encodeURIComponent(u.key)}>{unitName(d,u.key,l)}</Link></td><td className="acc-num acc-in">{formatTaka(income)}</td><td className="acc-num acc-out">{formatTaka(expense)}</td><td className="acc-num"><strong>{formatTaka(income-expense)}</strong></td></tr>;})}</tbody></StudioTable></div></section>;
}

function EntryForm({d,type}:{d:AccountingData;type:EntryType}){
 const l=useL(),listId="acc-categories-"+type;
 const suggestions=[...new Set([...CATEGORY_SUGGESTIONS[type].map(c=>c.en),...d.categories])];
 return <Form method="post" className="acc-form" key={d.requestId}>
  <input type="hidden" name="intent" value="entry.create"/><input type="hidden" name="request_id" value={d.requestId}/><input type="hidden" name="entry_type" value={type}/>
  <div className="acc-grid">
   <UnitSelect d={d}/>
   <Field label={l("Category","খাত")}><input name="category" list={listId} required maxLength={80} placeholder={type==="EXPENSE"?l("e.g. Office Rent","যেমন: অফিস ভাড়া"):l("e.g. Connection Fee","যেমন: সংযোগ ফি")}/></Field>
   <datalist id={listId}>{suggestions.map(c=><option key={c} value={c}/>)}</datalist>
   <HeadSelect/>
   <Field label={l("Amount (৳)","টাকার পরিমাণ (৳)")}><input name="amount" inputMode="decimal" required maxLength={18} pattern="[0-9,]+(\.[0-9]{1,2})?"/></Field>
   <Field label={l("Date","তারিখ")}><input name="entry_date" type="date" required max={d.today} defaultValue={d.today}/></Field>
   <Field label={l("Note","নোট")}><input name="note" maxLength={500}/></Field>
  </div>
  <Save>{type==="EXPENSE"?l("Save expense","খরচ সংরক্ষণ করুন"):l("Save income","আয় সংরক্ষণ করুন")}</Save>
 </Form>;
}

function VoidForm({entry}:{entry:Entry}){
 const l=useL();
 return <details className="acc-void"><summary>{l("Void","বাতিল")}</summary><Form method="post" className="acc-inline">
  <input type="hidden" name="intent" value="entry.void"/><input type="hidden" name="id" value={entry.id}/>
  <input name="reason" required maxLength={300} aria-label={l("Reason","কারণ")} placeholder={l("Reason","কারণ")}/>
  <button className="acc-btn acc-btn-danger" type="submit">{l("Confirm void","বাতিল নিশ্চিত করুন")}</button>
 </Form></details>;
}

function EntryTable({d,showType}:{d:AccountingData;showType:boolean}){
 const l=useL();
 if(!d.entries.length)return <p className="acc-empty">{l("No entries for this period yet.","এই সময়ের জন্য এখনো কোনো এন্ট্রি নেই।")}</p>;
 return <div className="acc-table"><StudioTable tableId={"accounting-"+d.page}><thead><tr>
  <th>{l("Date","তারিখ")}</th>{showType&&<th>{l("Type","ধরন")}</th>}<th>{l("Category","খাত")}</th><th>{l("Account","অ্যাকাউন্ট")}</th>
  {d.units.length>1&&<th>{l("Office","অফিস")}</th>}<th>{l("Source","উৎস")}</th><th className="acc-num">{l("Amount","পরিমাণ")}</th><th>{l("Note","নোট")}</th><th>{l("Entered by","এন্ট্রি করেছেন")}</th><th>{l("Action","অ্যাকশন")}</th>
 </tr></thead><tbody>{d.entries.map(e=>{
  const source=SOURCE_LABELS[e.reference_type]??SOURCE_LABELS.manual;
  return <tr key={e.id} data-voided={e.voided_at?"true":undefined}>
   <td>{e.entry_date}</td>{showType&&<td><span className="acc-chip" data-type={e.entry_type}>{e.entry_type==="INCOME"?l("Income","আয়"):l("Expense","ব্যয়")}</span></td>}
   <td>{e.category}</td><td>{l(HEAD_LABELS[e.account_head].en,HEAD_LABELS[e.account_head].bn)}</td>{d.units.length>1&&<td>{unitName(d,e.unit,l)}</td>}<td>{l(source.en,source.bn)}</td>
   <td className="acc-num">{formatTaka(e.amount)}</td><td className="acc-note">{e.note??""}{e.voided_at&&<em> · {l("Voided","বাতিল")}</em>}</td>
   <td>{e.created_by_name??(e.reference_type==="manual"||e.reference_type==="opening"?"—":l("Automatic","স্বয়ংক্রিয়"))}</td>
   <td>{d.canManage&&!e.voided_at&&(e.reference_type==="manual"||e.reference_type==="opening")?<VoidForm entry={e}/>:null}</td>
  </tr>;})}</tbody></StudioTable>{d.truncated&&<p className="acc-empty">{l("Showing the latest 500 entries. Narrow the filter to see the rest.","সর্বশেষ ৫০০টি এন্ট্রি দেখানো হচ্ছে। বাকিগুলো দেখতে ফিল্টার ছোট করুন।")}</p>}</div>;
}

function Filters({d}:{d:AccountingData}){
 const l=useL(),withCategory=d.page==="income"||d.page==="expense";
 return <Form method="get" className="acc-toolbar">
  {d.page==="daily"?<Field label={l("Date","তারিখ")}><input type="date" name="date" defaultValue={d.day} max={d.today}/></Field>
   :<Field label={l("Month","মাস")}><input type="month" name="month" defaultValue={d.month}/></Field>}
  {withCategory&&<Field label={l("Category","খাত")}><select name="category" defaultValue={d.category}><option value="">{l("All categories","সব খাত")}</option>{d.categories.map(c=><option key={c} value={c}>{c}</option>)}</select></Field>}
  {d.page!=="overview"&&<Field label={l("Account","অ্যাকাউন্ট")}><select name="head" defaultValue={d.head}><option value="">{l("All accounts","সব অ্যাকাউন্ট")}</option>{ACCOUNT_HEADS.map(h=><option key={h} value={h}>{l(HEAD_LABELS[h].en,HEAD_LABELS[h].bn)}</option>)}</select></Field>}
  {d.units.length>1&&<Field label={l("Office","অফিস")}><select name="unit" defaultValue={d.unit}><option value="">{l("All my offices","আমার সব অফিস")}</option>{d.units.map(u=><option key={u.key} value={u.key}>{unitName(d,u.key,l)}</option>)}</select></Field>}
  <button className="acc-btn" type="submit">{l("Show","দেখুন")}</button>
 </Form>;
}

function Balances({d}:{d:AccountingData}){
 const l=useL(),sum=(k:"opening"|"income"|"expense"|"closing")=>d.heads.reduce((s,h)=>s+h[k],0);
 return <div className="acc-table"><StudioTable tableId="accounting-balances"><thead><tr><th>{l("Account","অ্যাকাউন্ট")}</th>
  <th className="acc-num">{l("Opening balance","প্রারম্ভিক জের")}</th><th className="acc-num">{l("Income","আয়")}</th><th className="acc-num">{l("Expense","ব্যয়")}</th><th className="acc-num">{l("Closing balance","সমাপনী জের")}</th></tr></thead>
  <tbody>{d.heads.map(h=><tr key={h.account_head}><td>{l(HEAD_LABELS[h.account_head].en,HEAD_LABELS[h.account_head].bn)}</td><td className="acc-num">{formatTaka(h.opening)}</td>
   <td className="acc-num acc-in">{formatTaka(h.income)}</td><td className="acc-num acc-out">{formatTaka(h.expense)}</td><td className="acc-num"><strong>{formatTaka(h.closing)}</strong></td></tr>)}
   <tr className="acc-total"><td>{l("Total","মোট")}</td><td className="acc-num">{formatTaka(sum("opening"))}</td><td className="acc-num">{formatTaka(sum("income"))}</td><td className="acc-num">{formatTaka(sum("expense"))}</td><td className="acc-num">{formatTaka(sum("closing"))}</td></tr>
  </tbody></StudioTable></div>;
}

function Breakdown({d}:{d:AccountingData}){
 const l=useL();
 return <div className="acc-split">{(["INCOME","EXPENSE"] as const).map(type=>{
  const rows=d.byCategory.filter(r=>r.entry_type===type),peak=Math.max(1,...rows.map(r=>r.amount));
  return <section key={type} className="acc-card"><h2>{type==="INCOME"?l("Income by category","খাত অনুযায়ী আয়"):l("Expense by category","খাত অনুযায়ী ব্যয়")}</h2>
   {rows.length?<ol className="acc-bars">{rows.map(r=><li key={r.category} data-type={type}><span>{r.category}</span><i style={{inlineSize:Math.max(2,100*r.amount/peak)+"%"}}/><b>{formatTaka(r.amount)}</b></li>)}</ol>
   :<p className="acc-empty">{l("Nothing recorded this month.","এ মাসে কিছু রেকর্ড হয়নি।")}</p>}</section>;
 })}</div>;
}

export default function AccountingPage(){
 const d=useLoaderData<typeof loader>() as AccountingData,result=useActionData<typeof action>() as {message?:string;error?:string}|undefined,l=useL();
 const [title,titleBn,sub,subBn]=titles[d.page];
 const tabs:[AccountingPage,string,string][]=[["overview","Overview","সারসংক্ষেপ"],["income","Income","আয়"],["expense","Expense","ব্যয়"],["daily","Daily Account","দৈনিক হিসাব"]];
 const [showStart,setShowStart]=useState(false);
 return <main className="acc-page">
  <header className="acc-hero"><div><h1>{l(title,titleBn)}</h1><p>{l(sub,subBn)}</p></div>
   <p className="acc-start">{l("Ledger records from","হিসাব শুরু")} <strong>{d.startDate}</strong>{d.canManage&&d.headOffice&&d.page==="overview"&&<button type="button" className="acc-btn acc-btn-ghost" onClick={()=>setShowStart(v=>!v)}>{l("Change","পরিবর্তন")}</button>}</p>
  </header>
  <nav className="acc-tabs" aria-label={l("Accounting pages","হিসাবের পাতা")}>{tabs.map(([key,en,bn])=><Link key={key} to={ACCOUNTING_PAGES[key]} aria-current={d.page===key?"page":undefined}>{l(en,bn)}</Link>)}</nav>
  {result&&<p role="status" className={"acc-notice"+(result.error?" acc-error":"")}>{result.error??result.message}</p>}
  {showStart&&d.canManage&&<Form method="post" className="acc-card acc-inline"><input type="hidden" name="intent" value="start.update"/>
   <Field label={l("Mirror ISP bills and POS receipts from","ISP বিল ও POS রসিদ যে তারিখ থেকে হিসাবে আসবে")}><input type="date" name="start_date" required max={d.today} defaultValue={d.startDate}/></Field>
   <Save>{l("Update start date","শুরুর তারিখ হালনাগাদ করুন")}</Save>
   <p className="acc-hint">{l("Earlier ISP bills and POS receipts are added once; nothing is counted twice.","আগের ISP বিল ও POS রসিদ একবারই যোগ হবে; কোনো কিছু দুবার গণনা হবে না।")}</p></Form>}
  <Filters d={d}/>

  {d.page==="overview"&&<>
   <div className="acc-kpis"><Kpi label={l("Income this month","এ মাসের আয়")} value={d.totals.income} tone="income"/><Kpi label={l("Expense this month","এ মাসের ব্যয়")} value={d.totals.expense} tone="expense"/>
    <Kpi label={l("Net","নিট")} value={d.totals.income-d.totals.expense} tone="net"/><Kpi label={l("Cash on hand today","আজ হাতে নগদ")} value={d.heads.find(h=>h.account_head==="Cash")?.closing??0} tone="cash"/></div>
   <section className="acc-card"><h2>{l("Balance by account today","আজ অ্যাকাউন্ট অনুযায়ী জের")}</h2><Balances d={d}/></section>
   <ByUnit d={d}/>
   <Breakdown d={d}/>
   <section className="acc-card"><h2>{l("This month's entries","এ মাসের এন্ট্রি")}</h2><EntryTable d={d} showType/></section>
  </>}

  {(d.page==="income"||d.page==="expense")&&<>
   <div className="acc-kpis"><Kpi label={d.page==="income"?l("Total income","মোট আয়"):l("Total expense","মোট ব্যয়")} value={d.page==="income"?d.totals.income:d.totals.expense} tone={d.page==="income"?"income":"expense"}/></div>
   {d.canManage&&<details className="acc-card acc-add"><summary>{d.page==="income"?l("Add income","আয় যোগ করুন"):l("Add expense","খরচ যোগ করুন")}</summary><EntryForm d={d} type={d.page==="income"?"INCOME":"EXPENSE"}/></details>}
   {d.page==="income"&&<p className="acc-hint">{l("Paid ISP bills and POS cash receipts appear here automatically.","পরিশোধিত ISP বিল ও POS নগদ রসিদ এখানে নিজে থেকেই যোগ হয়।")}</p>}
   {d.page==="expense"&&<p className="acc-hint">{l("Salary, salary advances, bandwidth bills and stock purchases appear here automatically once their payment is recorded. Do not add them again by hand.","বেতন, অগ্রিম বেতন, ব্যান্ডউইথ বিল ও মালামাল কেনার টাকা পেমেন্ট লেখা হলেই এখানে আসে। হাতে আবার লিখবেন না।")}</p>}
   <section className="acc-card"><EntryTable d={d} showType={false}/></section>
  </>}

  {d.page==="daily"&&<>
   <div className="acc-kpis"><Kpi label={l("Opening balance","প্রারম্ভিক জের")} value={d.heads.reduce((s,h)=>s+h.opening,0)} tone="net"/><Kpi label={l("Today's income","আজকের আয়")} value={d.heads.reduce((s,h)=>s+h.income,0)} tone="income"/>
    <Kpi label={l("Today's expense","আজকের ব্যয়")} value={d.heads.reduce((s,h)=>s+h.expense,0)} tone="expense"/><Kpi label={l("Closing balance","সমাপনী জের")} value={d.heads.reduce((s,h)=>s+h.closing,0)} tone="cash"/></div>
   <section className="acc-card"><h2>{l("Cashbook","ক্যাশবুক")} · {d.day}</h2><Balances d={d}/></section>
   {d.canManage&&<details className="acc-card acc-add"><summary>{l("Set opening balance","প্রারম্ভিক জের যোগ করুন")}</summary>
    <Form method="post" className="acc-form" key={d.requestId}><input type="hidden" name="intent" value="opening.create"/><input type="hidden" name="request_id" value={d.requestId}/>
     <div className="acc-grid"><UnitSelect d={d}/><HeadSelect/><Field label={l("Amount (৳)","টাকার পরিমাণ (৳)")}><input name="amount" inputMode="decimal" required maxLength={18} pattern="[0-9,]+(\.[0-9]{1,2})?"/></Field>
      <Field label={l("Date","তারিখ")}><input name="entry_date" type="date" required max={d.today} defaultValue={d.startDate}/></Field><Field label={l("Note","নোট")}><input name="note" maxLength={500}/></Field></div>
     <p className="acc-hint">{l("Use this once per account for the cash, bKash, Nagad or bank money you already hold. It is not counted as income.","হাতে থাকা নগদ, বিকাশ, নগদ বা ব্যাংকের টাকার জন্য প্রতিটি অ্যাকাউন্টে একবার দিন। এটি আয় হিসেবে গণনা হয় না।")}</p>
     <Save>{l("Save opening balance","প্রারম্ভিক জের সংরক্ষণ করুন")}</Save></Form></details>}
   <section className="acc-card"><h2>{l("Entries on this day","এই দিনের এন্ট্রি")}</h2><EntryTable d={d} showType/></section>
  </>}
 </main>;
}
