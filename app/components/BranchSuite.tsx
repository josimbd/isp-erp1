import {useEffect,useRef,type ReactNode} from "react";
import {Form,Link,useNavigation,useSearchParams} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import {StudioTable} from "./StudioTable";
import "../styles/branch-suite.css";

export function useCopy(){
 const {language}=useUiLanguage(),locale=language==="bn"?"bn-BD":"en-BD";
 return {language,copy:(en:string,bn:string)=>language==="bn"?bn:en,
  number:(n:number)=>n.toLocaleString(locale),
  // Saved times are UTC. Show Bangladesh time.
  when:(utc:string)=>new Date(utc.replace(" ","T")+"Z").toLocaleString("sv-SE",{timeZone:"Asia/Dhaka"}).slice(0,16),
  money:(minor:number)=>(minor<0?"−":"")+"৳"+(Math.abs(minor)/100).toLocaleString(locale,{minimumFractionDigits:2,maximumFractionDigits:2})};
}
export const answersBn:Record<string,string>={
 "Choose Prepaid or Postpaid.":"প্রিপেইড বা পোস্টপেইড বাছাই করুন।",
 "Choose Prepaid or Postpaid for this branch first.":"আগে এই শাখার জন্য প্রিপেইড বা পোস্টপেইড ঠিক করুন।",
 "Only the ISP Super Admin can set the billing mode or a credit limit.":"শুধু ISP Super Admin বিলিং মোড বা ক্রেডিট লিমিট ঠিক করতে পারেন।",
 "Postpaid needs a credit limit.":"পোস্টপেইডের জন্য ক্রেডিট লিমিট দিতে হবে।",
 "This branch is off. Activate it before a recharge.":"এই শাখা বন্ধ আছে। রিচার্জের আগে চালু করুন।",
 "Select a branch.":"একটি শাখা বাছাই করুন।",
 "Another POP already uses this prefix.":"অন্য একটি POP এই প্রিফিক্স ব্যবহার করছে।",
 "The prefix can have letters, numbers, dots, dashes and underscores, such as jtr_.":"প্রিফিক্সে অক্ষর, সংখ্যা, ডট, ড্যাশ ও আন্ডারস্কোর দেওয়া যাবে, যেমন jtr_।",
 "This POP already has a login.":"এই POP-এর লগইন আগে থেকেই আছে।",
 "The National ID number must have 10, 13 or 17 digits.":"NID নম্বর ১০, ১৩ বা ১৭ সংখ্যার হতে হবে।",
 "The National ID photo must be a JPG, PNG or WebP image.":"NID-র ছবি JPG, PNG বা WebP হতে হবে।",
 "Choose a National ID photo under 5 MB.":"৫ MB-র কম সাইজের NID ছবি দিন।",
 "National ID encryption is not configured.":"NID গোপন রাখার কী সেট করা নেই।",
 "Document storage is not configured.":"ফাইল স্টোরেজ সেট করা নেই।",
 "Choose an image under 2 MB":"২ MB-র কম সাইজের ছবি দিন।",
 "Unsupported image":"এই ধরনের ছবি নেওয়া যায় না।",
 "Only the ISP Super Admin can open a POP view.":"শুধু ISP Super Admin POP হিসেবে ঢুকতে পারেন।",
 "This POP has no login yet. Create one in Edit POP first.":"এই POP-এর লগইন নেই। আগে POP এডিট থেকে লগইন তৈরি করুন।",
 "This POP login is locked. Unlock it first.":"এই POP-এর লগইন লক আছে। আগে লক খুলুন।",
 "This POP login has no menu yet. Give it a role first.":"এই POP-এর লগইনে কোনো মেনু নেই। আগে একটি রোল দিন।",
 "Move this POP's routers and clients to another POP first.":"আগে এই POP-এর রাউটার ও গ্রাহক অন্য POP-এ সরান।",
 "Move this POP's OLT and switch devices to another POP first.":"আগে এই POP-এর OLT ও সুইচ অন্য POP-এ সরান।",
 "This POP has a Sub-POP. Move or delete the Sub-POP first.":"এই POP-এর অধীনে Sub-POP আছে। আগে সেটি সরান বা ডিলিট করুন।",
 "This POP still has a wallet balance or due. Settle it first.":"এই POP-এর ওয়ালেটে ব্যালেন্স বা বকেয়া আছে। আগে হিসাব মেটান।",
 "This POP still has cash in its account. Transfer it first.":"এই POP-এর অ্যাকাউন্টে নগদ টাকা আছে। আগে ট্রান্সফার করুন।",
 "POP changed. Refresh and review.":"POP-এর তথ্য বদলে গেছে। পেজ রিফ্রেশ করে আবার দেখুন।",
 "POP not found.":"POP পাওয়া যায়নি।",
 "This POP's login is switched off or has other areas. Check it in Staff.":"এই POP-এর লগইন বন্ধ আছে বা অন্য এলাকাও যুক্ত আছে। Staff থেকে দেখে নিন।",
 "Turn on the POP Admin role first, or create a login in Edit POP.":"আগে POP Admin রোল চালু করুন, অথবা POP এডিট থেকে লগইন তৈরি করুন।",
 "Tariff settings saved.":"ট্যারিফ সেভ হয়েছে।","This rate is already deleted.":"এই রেট আগেই ডিলিট হয়েছে।",
 "A Branch or POP follows this default rate. Delete or change that rate first.":"কোনো শাখা বা POP এই ডিফল্ট রেট ব্যবহার করছে। আগে সেই রেট বদলান বা ডিলিট করুন।",
 "Sell price must be positive and cover the buy rate.":"বিক্রি মূল্য শূন্যের বেশি এবং কেনা রেটের সমান বা বেশি হতে হবে।",
 "No POP view is open.":"কোনো POP View খোলা নেই।",
 "The wallet balance and credit limit do not cover this amount.":"ওয়ালেটের ব্যালেন্স ও ক্রেডিট লিমিটে এই টাকা কুলায় না।",
 "The amount is below the minimum recharge of this POP.":"টাকার পরিমাণ এই POP-এর সর্বনিম্ন রিচার্জের চেয়ে কম।",
 "This POP wallet is off.":"এই POP-এর ওয়ালেট বন্ধ আছে।",
 "The client changed. Reload and try again.":"গ্রাহকের তথ্য বদলেছে। পেজ রিলোড করে আবার চেষ্টা করুন।",
 "The SMS balance is too low.":"SMS ব্যালেন্স কম।",
 "This reference is already used.":"এই রেফারেন্স আগে ব্যবহার হয়েছে।",
 "Setup is pending. Apply the Branch & POPs database update first.":"সেটআপ বাকি আছে। আগে Branch & POPs ডাটাবেস আপডেট প্রয়োগ করুন।",
 "Enter a valid email address.":"সঠিক ইমেইল দিন।","Enter an email address for the login.":"লগইনের জন্য ইমেইল দিন।",
 "The username must start with a letter and have 4 to 32 letters, numbers, dots, dashes or underscores.":"ইউজারনেম ইংরেজি অক্ষর দিয়ে শুরু হবে এবং ৪ থেকে ৩২ অক্ষর, সংখ্যা, ডট, ড্যাশ বা আন্ডারস্কোরে হবে।",
 "The password must have at least 10 characters.":"পাসওয়ার্ড কমপক্ষে ১০ অক্ষরের হতে হবে।","The two passwords do not match.":"দুটি পাসওয়ার্ড মেলেনি।",
 "Select a role for the login.":"লগইনের জন্য রোল বাছাই করুন।","This email or username is already used.":"এই ইমেইল বা ইউজারনেম আগে ব্যবহার হয়েছে।",
 "Only the ISP Super Admin can set a credit limit.":"শুধু ISP Super Admin ক্রেডিট লিমিট দিতে পারবেন।","Select plan rates that are saved.":"সেভ করা প্ল্যানের রেট বাছাই করুন।",
 "Permission required":"অনুমতি নেই","Enter a valid amount.":"সঠিক টাকার পরিমাণ দিন।","Enter a valid number.":"সঠিক সংখ্যা দিন।",
 "Enter a reason.":"কারণ লিখুন।","Select a POP.":"একটি POP বাছাই করুন।","Saved.":"সেভ হয়েছে।",
 "Client not found.":"গ্রাহক পাওয়া যায়নি।","Client transferred.":"গ্রাহক স্থানান্তর হয়েছে।",
 "Recharge saved.":"রিচার্জ হয়েছে।","Client renewed.":"গ্রাহকের মেয়াদ বাড়ানো হয়েছে।",
 "The account does not have enough cash.":"অ্যাকাউন্টে যথেষ্ট নগদ নেই।",
};
export type Answer={message?:string;error?:string}|undefined;
export function SuitePage({title,note,action,result,children}:{title:[string,string];note:[string,string];action?:ReactNode;result?:Answer;children:ReactNode}){
 const {copy,language}=useCopy(),text=result?.error??result?.message;
 return <main className="branch-suite" data-erp-style="branch-suite">
  <header className="bs-mast"><div><h1>{copy(...title)}</h1><p>{copy(...note)}</p></div>{action&&<div className="bs-actions">{action}</div>}</header>
  {text&&<p className="bs-note" role={result?.error?"alert":"status"}>{language==="bn"?answersBn[text]??text:text}</p>}
  {children}
 </main>;
}
export function SetupPending(){
 const {copy}=useCopy();
 return <p className="bs-note" role="status">{copy("Setup is pending. This part opens after the Branch & POPs database update is applied.","সেটআপ বাকি আছে। Branch & POPs ডাটাবেস আপডেট প্রয়োগের পর এই অংশ চালু হবে।")}</p>;
}
/** Tabs are links, so a tab can be bookmarked and opened directly. */
export function SuiteTabs({tabs,current}:{tabs:readonly (readonly [string,string,string])[];current:string}){
 const {copy}=useCopy();
 return <nav className="bs-tabs" aria-label={copy("Sections","বিভাগ")}>{tabs.map(([id,en,bn])=>
  <Link key={id} to={"?tab="+id} aria-current={id===current?"page":undefined}>{copy(en,bn)}</Link>)}</nav>;
}
export type Column=readonly [en:string,bn:string,numeric?:boolean];
export function SuiteTable({id,columns,rows,empty}:{id:string;columns:readonly Column[];rows:{key:string|number;cells:ReactNode[]}[];empty?:[string,string]}){
 const {copy}=useCopy();
 if(!rows.length)return <p className="bs-empty" role="status">{copy(...(empty??["No records yet.","এখনো কোনো রেকর্ড নেই।"]))}</p>;
 return <div className="bs-table" tabIndex={0} role="region" aria-label={copy("Records","রেকর্ড")}><StudioTable tableId={id} columnKeys={columns.map(c=>c[0])}><thead><tr>{columns.map(([en,bn,numeric])=>
  <th key={en} scope="col" className={numeric?"bs-num":undefined}>{copy(en,bn)}</th>)}</tr></thead>
  <tbody>{rows.map(row=><tr key={row.key}>{row.cells.map((cell,i)=><td key={i} className={columns[i][2]?"bs-num":undefined}>{cell}</td>)}</tr>)}</tbody></StudioTable></div>;
}
export function SuiteFilter({pops,search=true}:{pops:{id:number;name:string}[];search?:boolean}){
 const {copy}=useCopy(),[params]=useSearchParams();
 return <Form method="get" className="bs-filter" key={params.toString()}>{params.get("tab")&&<input type="hidden" name="tab" value={params.get("tab")!}/>}
  {search&&<label>{copy("Search client","গ্রাহক খুঁজুন")}<input type="search" name="q" defaultValue={params.get("q")??""} placeholder={copy("Name, phone or ID","নাম, ফোন বা আইডি")}/></label>}
  <label>POP<select name="pop" defaultValue={params.get("pop")??""}><option value="">{copy("All POPs","সব POP")}</option>{pops.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
  <button className="bs-plain">{copy("Show","দেখুন")}</button></Form>;
}
export function SuitePages({page,more}:{page:number;more:boolean}){
 const {copy,number}=useCopy(),[params]=useSearchParams();
 if(page===1&&!more)return null;
 const to=(n:number)=>{const next=new URLSearchParams(params);next.set("page",String(n));return "?"+next;};
 return <nav className="bs-pages" aria-label={copy("Pages","পাতা")}>{page>1&&<Link className="bs-plain" to={to(page-1)}>{copy("Previous","আগের")}</Link>}<span>{number(page)}</span>{more&&<Link className="bs-plain" to={to(page+1)}>{copy("Next","পরের")}</Link>}</nav>;
}
export function Save({children,name,value}:{children:ReactNode;name?:string;value?:string}){
 const busy=useNavigation().state!=="idle";
 return <button className="bs-3d" name={name} value={value} disabled={busy}>{children}</button>;
}
export function SuiteDialog({title,onClose,children}:{title:string;onClose:()=>void;children:ReactNode}){
 const ref=useRef<HTMLDialogElement>(null),{copy}=useCopy();
 useEffect(()=>{const d=ref.current;d?.showModal();return()=>d?.close();},[]);
 return <dialog ref={ref} className="bs-dialog" aria-label={title} onCancel={e=>{e.preventDefault();onClose();}}>
  <header><h2>{title}</h2><button type="button" className="bs-plain" onClick={onClose}>{copy("Close","ফিরে যান")}</button></header>{children}</dialog>;
}
