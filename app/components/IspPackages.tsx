import {useEffect,useState,type FormEvent,type ReactNode} from "react";
import {moduleNames} from "../config/module-names";
import {displayCalendarDate} from "../lib/display-format";
import {termTotal,type IspStatus} from "../lib/isp-packages/price";
import type {Catalog,Isp} from "../lib/isp-packages/registry.server";
import {isCatalog} from "../lib/isp-packages/state-shape";

type Audit={id:number;actor:string;tenantId:string;action:string;at:string;before:string|null;after:string|null};
type Answer={ok?:boolean;connected?:boolean;publicKey?:string|null;error?:string;data?:unknown};
type ReadResult<T>={key:string;data:T;error?:never}|{key:string;data?:never;error:string;publicKey?:string|null};
type IspPage={isps:Isp[];next:string|null};
type AuditPage={audit:Audit[];next:number|null};
type Save=(op:string,data:unknown,pin:string)=>Promise<boolean>;
type T=(en:string,bn:string)=>string;
const api="/api/system-hub/isp-packages";
const errors:Record<string,[string,string]>={
 locked:["Unlock System Hub again.","সিস্টেম হাব আবার আনলক করুন।"],
 unreachable:["JOSLink did not answer. Nothing is known to have changed; reload to check.","JOSLink থেকে উত্তর আসেনি। পরিবর্তন হয়েছে কি না দেখতে আবার লোড করুন।"],
 not_connected:["JOSLink is not connected yet.","JOSLink এখনো সংযুক্ত নয়।"],
 changed_elsewhere:["This changed elsewhere. Reload and try again.","অন্য কোথাও বদলেছে। আবার লোড করে চেষ্টা করুন।"],
 id_taken:["This ISP ID is already used.","এই ISP আইডি আগে থেকেই আছে।"],
 domain_taken:["This domain is already used.","এই ডোমেইন আগে থেকেই আছে।"],
 invalid_domain:["Enter a valid domain.","সঠিক ডোমেইন দিন।"],
 slab_order:["Client limits must increase from row to row.","প্রতি সারিতে গ্রাহক সীমা আগের চেয়ে বেশি হতে হবে।"],
 choose_package_first:["Choose a package for this ISP first.","আগে এই ISP-এর প্যাকেজ বাছুন।"],
 not_in_free_period:["This ISP is not in a free period.","এই ISP ফ্রি মেয়াদে নেই।"],
 lifetime_licence:["A lifetime licence needs no renewal.","লাইফটাইম লাইসেন্স নবায়ন লাগে না।"],
 pin:["The PIN was not accepted.","পিন গ্রহণ হয়নি।"],
 invalid_mobile:["Enter an 11-digit mobile number.","১১ সংখ্যার মোবাইল নম্বর দিন।"],
 invalid_email:["Enter a valid email.","সঠিক ইমেইল দিন।"],
 contact_taken:["This mobile or email belongs to another ISP.","এই মোবাইল বা ইমেইল অন্য ISP-র।"],
 no_node:["That account is not available.","অ্যাকাউন্টটি এখন চালু নেই।"],
 origin_taken:["This address is already on another account.","এই ঠিকানা আরেকটি অ্যাকাউন্টে দেওয়া আছে।"],
 invalid_origin:["Enter only the Worker's https:// address.","শুধু Worker-এর https:// ঠিকানা দিন।"],
 invalid_id:["Use a-z, 0-9 and - in the ID.","আইডিতে a-z, 0-9 ও - ব্যবহার করুন।"],
 no_vault_key:["JOSLink has no vault key set.","JOSLink-এ vault key দেওয়া নেই।"],
 database_already_placed:["This ISP's database is already placed and is not moved.","এই ISP-এর ডাটাবেস আগেই বসানো হয়েছে, সরানো যায় না।"]
};
const statuses:Record<IspStatus,[string,string]>={pending:["Pending","অপেক্ষমাণ"],free:["Free period","ফ্রি মেয়াদ"],active:["Active","সক্রিয়"],expired:["Expired","মেয়াদ শেষ"],suspended:["Off","বন্ধ"]};
const units:Record<string,[string,string]>={day:["days","দিন"],week:["weeks","সপ্তাহ"],month:["months","মাস"],year:["years","বছর"]};
const actions:Record<string,[string,string]>={
 "portal.texts":["Portal wording changed","পোর্টালের লেখা বদলানো"],
 "portal.set":["Billing portal switched","বিল পোর্টাল চালু/বন্ধ"],"isp.paid":["Paid online","অনলাইনে পরিশোধ"],
 "package.save":["Package changed","প্যাকেজ বদল"],"prices.save":["Prices changed","দাম বদল"],"terms.save":["Free period or discounts changed","ফ্রি মেয়াদ বা ছাড় বদল"],
 "isp.create":["ISP added","ISP যোগ"],"node.save":["Cloudflare account saved","Cloudflare অ্যাকাউন্ট সংরক্ষণ"],"node.key":["Account key shown","অ্যাকাউন্টের কী দেখা হয়েছে"],"isp.node":["Database account chosen","ডাটাবেসের অ্যাকাউন্ট বাছাই"],"isp.plan":["Package or price changed","প্যাকেজ বা দাম বদল"],"isp.modules":["Modules changed","মডিউল বদল"],
 "isp.on":["Licence ON","লাইসেন্স ON"],"isp.off":["Licence OFF","লাইসেন্স OFF"],"isp.free.extend":["Free period extended","ফ্রি মেয়াদ বাড়ানো"],"isp.renew":["Renewed by hand","হাতে নবায়ন"]
};
const taka=(minor:number|null)=>minor===null?"—":"৳"+(minor/100).toLocaleString("en-US");
const minor=(value:FormDataEntryValue|null)=>String(value??"").trim()===""?null:Math.round(Number(value)*100);
const day=(ms:number|null)=>ms===null?"—":displayCalendarDate(new Date(ms).toISOString());
const moduleName=(key:string,bn:boolean)=>moduleNames[key as keyof typeof moduleNames]?.[bn?1:0]??key;

function SaveForm({t,busy,label,onSave,children,danger}:{t:T;busy:boolean;label:string;onSave:(values:FormData,pin:string)=>Promise<boolean>;children?:ReactNode;danger?:boolean}){
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const form=event.currentTarget,values=new FormData(form);
  if(await onSave(values,String(values.get("pin")??"")))form.reset();
  else (form.elements.namedItem("pin") as HTMLInputElement).value="";
 }
 return <form className="isp-form" onSubmit={submit}>{children}
  <div className="isp-confirm">
   <label>{t("Security PIN","সিকিউরিটি পিন")}<input name="pin" type="password" inputMode="numeric" autoComplete="off" pattern="[0-9]{8,16}" maxLength={16} required/></label>
   <button type="submit" className={danger?"isp-button isp-danger":"isp-button"} disabled={busy}>{label}</button>
  </div>
 </form>;
}
function Modules({all,selected,bn}:{all:string[];selected:string[];bn:boolean}){
 return <fieldset className="isp-modules"><legend>{bn?"মডিউল":"Modules"}</legend>{all.map(key=><label key={key}>
  <input type="checkbox" name="module" value={key} defaultChecked={key==="dashboard"||selected.includes(key)} disabled={key==="dashboard"}/>{moduleName(key,bn)}</label>)}</fieldset>;
}

function PackageCard({pack,catalog,t,bn,busy,save}:{pack:Catalog["packages"][number];catalog:Catalog;t:T;bn:boolean;busy:boolean;save:Save}){
 const [slabs,setSlabs]=useState(()=>pack.slabs.map(s=>({limit:String(s.limit),price:String(s.priceMinor/100)})));
 const change=(i:number,key:"limit"|"price",value:string)=>setSlabs(rows=>rows.map((row,n)=>n===i?{...row,[key]:value}:row));
 return <details className="isp-card"><summary><strong>{bn?pack.nameBn:pack.nameEn}</strong>
   <span>{pack.slabs[0]?taka(pack.slabs[0].priceMinor)+t(" / month from"," / মাস থেকে"):"—"}</span>
   <span className={"isp-badge "+(pack.enabled?"is-active":"is-suspended")}>{pack.enabled?"ON":"OFF"}</span></summary>
  <h4>{t("Price by active clients","সক্রিয় গ্রাহক অনুযায়ী দাম")}</h4>
  <SaveForm t={t} busy={busy} label={t("Save prices","দাম সংরক্ষণ")} onSave={(_,pin)=>save("prices.save",{serviceId:pack.serviceId,revision:pack.revision,slabs:slabs.map(s=>({limit:Number(s.limit),priceMinor:Math.round(Number(s.price)*100)}))},pin)}>
   <div className="isp-table-wrap"><table className="isp-table"><thead><tr><th>{t("Up to clients","সর্বোচ্চ গ্রাহক")}</th><th>{t("Monthly ৳","মাসিক ৳")}</th><th>{t("Yearly","বার্ষিক")}</th><th><span className="sr-only">{t("Remove","বাদ")}</span></th></tr></thead>
    <tbody>{slabs.map((row,i)=><tr key={i}>
     <td><input aria-label={t("Up to clients","সর্বোচ্চ গ্রাহক")} type="number" min={1} max={10000000} required value={row.limit} onChange={e=>change(i,"limit",e.target.value)}/></td>
     <td><input aria-label={t("Monthly ৳","মাসিক ৳")} type="number" min={0} step="0.01" required value={row.price} onChange={e=>change(i,"price",e.target.value)}/></td>
     <td>{taka(Math.round(Number(row.price)*1200))}</td>
     <td><button type="button" className="isp-link" disabled={slabs.length<2} onClick={()=>setSlabs(rows=>rows.filter((_,n)=>n!==i))}>{t("Remove","বাদ")}</button></td>
    </tr>)}</tbody></table></div>
   <button type="button" className="isp-link" disabled={slabs.length>=24} onClick={()=>setSlabs(rows=>[...rows,{limit:"",price:""}])}>{t("+ Add slab","+ স্ল্যাব যোগ")}</button>
  </SaveForm>
  <h4>{t("Package details","প্যাকেজের বিবরণ")}</h4>
  <SaveForm t={t} busy={busy} label={t("Save package","প্যাকেজ সংরক্ষণ")} onSave={(v,pin)=>save("package.save",{serviceId:pack.serviceId,revision:pack.revision,nameEn:v.get("nameEn"),nameBn:v.get("nameBn"),branchLimit:v.get("branchLimit")?Number(v.get("branchLimit")):null,enabled:v.get("enabled")==="on",modules:v.getAll("module")},pin)}>
   <div className="isp-grid">
    <label>{t("Name (English)","নাম (ইংরেজি)")}<input name="nameEn" defaultValue={pack.nameEn} maxLength={120} required/></label>
    <label>{t("Name (Bangla)","নাম (বাংলা)")}<input name="nameBn" defaultValue={pack.nameBn} maxLength={120} required/></label>
    <label>{t("Branch limit (empty = unlimited)","ব্রাঞ্চ সীমা (খালি = সীমাহীন)")}<input name="branchLimit" type="number" min={1} max={10000} defaultValue={pack.branchLimit??""}/></label>
    <label className="isp-check"><input name="enabled" type="checkbox" defaultChecked={pack.enabled}/>{t("Offered to ISPs","ISP-দের জন্য চালু")}</label>
   </div>
   <Modules all={catalog.modules} selected={pack.modules} bn={bn}/>
  </SaveForm>
 </details>;
}

function Terms({catalog,t,busy,save}:{catalog:Catalog;t:T;busy:boolean;save:Save}){
 const [rows,setRows]=useState(()=>catalog.discounts.filter(d=>d.enabled).map(d=>({months:String(d.months),percent:String(d.discountBp/100)})));
 const change=(i:number,key:"months"|"percent",value:string)=>setRows(list=>list.map((row,n)=>n===i?{...row,[key]:value}:row));
 const sample=catalog.packages[0]?.slabs[0]?.priceMinor??0;
 return <SaveForm t={t} busy={busy} label={t("Save","সংরক্ষণ")} onSave={(v,pin)=>save("terms.save",{revision:catalog.free.revision,freeCount:Number(v.get("freeCount")),freeUnit:v.get("freeUnit"),discounts:rows.map(r=>({months:Number(r.months),discountBp:Math.round(Number(r.percent)*100),enabled:true}))},pin)}>
  <h4>{t("Free period for a new ISP","নতুন ISP-এর ফ্রি মেয়াদ")}</h4>
  <div className="isp-grid">
   <label>{t("Length","পরিমাণ")}<input name="freeCount" type="number" min={0} max={3650} defaultValue={catalog.free.count} required/></label>
   <label>{t("Unit","একক")}<select name="freeUnit" defaultValue={catalog.free.unit}>{Object.entries(units).map(([key,label])=><option key={key} value={key}>{t(...label)}</option>)}</select></label>
  </div>
  <h4>{t("Terms and discounts","মেয়াদ ও ছাড়")}</h4>
  <div className="isp-table-wrap"><table className="isp-table"><thead><tr><th>{t("Months","মাস")}</th><th>{t("Discount %","ছাড় %")}</th><th>{t("Example","উদাহরণ")} ({taka(sample)})</th><th><span className="sr-only">{t("Remove","বাদ")}</span></th></tr></thead>
   <tbody>{rows.map((row,i)=><tr key={i}>
    <td><input aria-label={t("Months","মাস")} type="number" min={1} max={120} required value={row.months} onChange={e=>change(i,"months",e.target.value)}/></td>
    <td><input aria-label={t("Discount %","ছাড় %")} type="number" min={0} max={100} step="0.01" required value={row.percent} onChange={e=>change(i,"percent",e.target.value)}/></td>
    <td>{taka(termTotal(sample,Number(row.months),Math.round(Number(row.percent)*100)))}</td>
    <td><button type="button" className="isp-link" onClick={()=>setRows(list=>list.filter((_,n)=>n!==i))}>{t("Remove","বাদ")}</button></td>
   </tr>)}</tbody></table></div>
  <button type="button" className="isp-link" disabled={rows.length>=36} onClick={()=>setRows(list=>[...list,{months:"",percent:"0"}])}>{t("+ Add term","+ মেয়াদ যোগ")}</button>
 </SaveForm>;
}

type Node=Catalog["nodes"][number];
type ShowKey=(nodeId:string,pin:string)=>Promise<boolean>;
const mainAccount=(t:T)=>t("JOSLink account","JOSLink অ্যাকাউন্ট");
function NodeSelect({nodes,t,value}:{nodes:Node[];t:T;value?:string}){
 return <label>{t("Database in","ডাটাবেস থাকবে")}<select name="nodeId" defaultValue={value}><option value="">{mainAccount(t)}</option>{nodes.filter(n=>n.enabled||n.nodeId===value).map(n=><option key={n.nodeId} value={n.nodeId}>{n.name}</option>)}</select></label>;
}
function NodeForm({node,t,busy,save}:{node?:Node;t:T;busy:boolean;save:Save}){
 return <SaveForm t={t} busy={busy} label={node?t("Save","সংরক্ষণ"):t("Add account","অ্যাকাউন্ট যোগ করুন")} onSave={(v,pin)=>save("node.save",{nodeId:node?.nodeId??v.get("nodeId"),revision:node?.revision??0,name:v.get("name"),origin:String(v.get("origin")).trim(),enabled:v.get("enabled")==="on",isDefault:v.get("isDefault")==="on"},pin)}>
  <div className="isp-grid">
   {!node&&<label>{t("Account ID (a-z, 0-9, -)","অ্যাকাউন্ট আইডি (a-z, 0-9, -)")}<input name="nodeId" pattern="[a-z0-9](?:[a-z0-9\-]{0,38}[a-z0-9])?" maxLength={40} required/></label>}
   <label>{t("Name","নাম")}<input name="name" defaultValue={node?.name} maxLength={120} required/></label>
   <label>{t("Worker address","Worker-এর ঠিকানা")}<input name="origin" type="url" defaultValue={node?.origin} placeholder="https://joslink-node.example.workers.dev" maxLength={200} required/></label>
   <label className="isp-check"><input name="enabled" type="checkbox" defaultChecked={node?.enabled??true}/>{t("In use","চালু")}</label>
   <label className="isp-check"><input name="isDefault" type="checkbox" defaultChecked={node?.isDefault??false}/>{t("New ISPs and registrations go here","নতুন ISP ও রেজিস্ট্রেশন এখানে যাবে")}</label>
  </div>
 </SaveForm>;
}
function Accounts({nodes,t,busy,save,showKey,shown}:{nodes:Node[];t:T;busy:boolean;save:Save;showKey:ShowKey;shown:{nodeId:string;key:string}|null}){
 return <>
  <p>{t("Each ISP's database is kept in the account chosen for it, before it is first switched on. Another account needs the JOSLink node Worker installed once.","প্রতিটি ISP প্রথমবার চালুর আগে যে অ্যাকাউন্ট বাছবেন, তার ডাটাবেস সেখানেই থাকবে। অন্য অ্যাকাউন্টে একবার JOSLink node Worker বসাতে হবে।")}</p>
  {nodes.map(node=><details className="isp-card" key={node.nodeId+":"+node.revision}><summary>
    <strong>{node.name}<small>{node.origin}</small></strong><span>{t("ISPs","ISP")}: {node.isps}<small>{node.isDefault?t("For new ISPs","নতুনদের জন্য"):node.nodeId}</small></span>
    <span className={"isp-badge "+(node.enabled?"is-active":"is-suspended")}>{node.enabled?"ON":"OFF"}</span></summary>
   <NodeForm node={node} t={t} busy={busy} save={save}/>
   <h4>{t("Key for this account","এই অ্যাকাউন্টের কী")}</h4>
   <SaveForm t={t} busy={busy} label={t("Show key","কী দেখান")} onSave={(_,pin)=>showKey(node.nodeId,pin)}>
    {shown?.nodeId===node.nodeId&&<p>{t("Set these on that Worker. Keep the key secret.","ওই Worker-এ এগুলো দিন। কী গোপন রাখুন।")}<code>JOSLINK_NODE_ID = {node.nodeId}</code><code>JOSLINK_NODE_SECRET = {shown.key}</code></p>}
   </SaveForm>
  </details>)}
  <details className="isp-card"><summary><strong>{t("+ Add Cloudflare account","+ নতুন Cloudflare অ্যাকাউন্ট")}</strong></summary><NodeForm t={t} busy={busy} save={save}/></details>
 </>;
}
function IspCard({isp,catalog,t,bn,busy,save}:{isp:Isp;catalog:Catalog;t:T;bn:boolean;busy:boolean;save:Save}){
 const pack=catalog.packages.find(p=>p.serviceId===isp.serviceId),target={tenantId:isp.tenantId,revision:isp.revision};
 const options=catalog.packages.map(p=><option key={p.serviceId} value={p.serviceId}>{bn?p.nameBn:p.nameEn}</option>);
 return <details className="isp-card"><summary>
   <strong>{isp.name}<small>{isp.domain??isp.tenantId}</small></strong>
   <span>{pack?(bn?pack.nameBn:pack.nameEn):t("No package","প্যাকেজ নেই")}<small>{taka(isp.monthlyMinor)}{t(" / month"," / মাস")}</small></span>
   <span>{t("Clients","গ্রাহক")}: {isp.activeClients??"—"}<small>{t("Expires","মেয়াদ")}: {day(isp.expiresAt)}</small></span>
   <span className={"isp-badge is-"+isp.status}>{t(...statuses[isp.status])}</span></summary>
  {isp.contact&&<p>{t("Registered by","রেজিস্ট্রেশন করেছেন")}: {isp.contact.name} · <a href={"tel:"+isp.contact.mobile}>{isp.contact.mobile}</a>{isp.contact.email&&" · "+isp.contact.email}</p>}
  <h4>{t("Billing portal (crm)","বিল পোর্টাল (crm)")}</h4>
  <SaveForm t={t} busy={busy} label={isp.portalOn?t("Close for this ISP","এই ISP-র জন্য বন্ধ করুন"):t("Open for this ISP","এই ISP-র জন্য চালু করুন")} onSave={(_,pin)=>save("portal.set",{tenantId:isp.tenantId,on:!isp.portalOn},pin)}/>
  <h4>{t("Package and price","প্যাকেজ ও দাম")}</h4>
  <SaveForm t={t} busy={busy} label={t("Save","সংরক্ষণ")} onSave={(v,pin)=>save("isp.plan",{...target,serviceId:v.get("serviceId"),customPriceMinor:minor(v.get("price"))},pin)}>
   <div className="isp-grid">
    <label>{t("Package","প্যাকেজ")}<select name="serviceId" defaultValue={isp.serviceId??""} required><option value="" disabled>—</option>{options}</select></label>
    <label>{t("Custom monthly ৳ (empty = slab price)","নিজস্ব মাসিক ৳ (খালি = স্ল্যাবের দাম)")}<input name="price" type="number" min={0} step="0.01" defaultValue={isp.customPriceMinor===null?"":isp.customPriceMinor/100}/></label>
   </div>
  </SaveForm>
  {isp.serviceId&&<>
   <h4>{t("Database account","ডাটাবেসের অ্যাকাউন্ট")}</h4>
   {isp.databasePlaced?<p>{catalog.nodes.find(n=>n.nodeId===isp.nodeId)?.name??mainAccount(t)}</p>:
    <SaveForm t={t} busy={busy} label={t("Save","সংরক্ষণ")} onSave={(v,pin)=>save("isp.node",{...target,nodeId:v.get("nodeId")||null},pin)}>
     <div className="isp-grid"><NodeSelect nodes={catalog.nodes} t={t} value={isp.nodeId??""}/></div>
    </SaveForm>}
   <h4>{t("Licence","লাইসেন্স")}</h4>
   <SaveForm t={t} busy={busy} danger={isp.on} label={isp.on?t("Turn licence OFF","লাইসেন্স OFF করুন"):t("Turn licence ON","লাইসেন্স ON করুন")} onSave={(_,pin)=>save("isp.license",{...target,on:!isp.on},pin)}>
    {!isp.term&&<p>{t("The first ON starts the free period.","প্রথমবার ON করলে ফ্রি মেয়াদ শুরু হবে।")}</p>}
   </SaveForm>
   {isp.term==="trial"&&<><h4>{t("Extend free period","ফ্রি মেয়াদ বাড়ান")}</h4>
    <SaveForm t={t} busy={busy} label={t("Extend","বাড়ান")} onSave={(v,pin)=>save("isp.free",{...target,count:Number(v.get("count")),unit:v.get("unit"),note:v.get("note")},pin)}>
     <div className="isp-grid"><label>{t("Length","পরিমাণ")}<input name="count" type="number" min={1} max={3650} required/></label>
      <label>{t("Unit","একক")}<select name="unit">{Object.entries(units).map(([key,label])=><option key={key} value={key}>{t(...label)}</option>)}</select></label>
      <label>{t("Reason","কারণ")}<input name="note" maxLength={200} required/></label></div>
    </SaveForm></>}
   <h4>{t("Extend or renew (any length)","মেয়াদ বাড়ান বা নবায়ন (যেকোনো সময়)")}</h4>
   <SaveForm t={t} busy={busy} label={t("Extend","বাড়ান")} onSave={(v,pin)=>save("isp.renew",{...target,count:Number(v.get("count")),unit:v.get("unit"),note:v.get("note")},pin)}>
    <div className="isp-grid"><label>{t("Length","পরিমাণ")}<input name="count" type="number" min={1} max={3650} defaultValue={1} required/></label>
     <label>{t("Unit","একক")}<select name="unit" defaultValue="month">{Object.entries(units).map(([key,label])=><option key={key} value={key}>{t(...label)}</option>)}</select></label>
     <label>{t("Payment note or reference","পেমেন্টের নোট বা রেফারেন্স")}<input name="note" maxLength={200} required/></label></div>
   </SaveForm>
   <h4>{t("Modules for this ISP","এই ISP-এর মডিউল")}</h4>
   <SaveForm t={t} busy={busy} label={t("Save modules","মডিউল সংরক্ষণ")} onSave={(v,pin)=>save("isp.modules",{...target,modules:v.get("follow")==="on"?null:v.getAll("module")},pin)}>
    <label className="isp-check"><input type="checkbox" name="follow" defaultChecked={isp.modules===null}/>{t("Follow the package (ticks below are ignored)","প্যাকেজ অনুযায়ী থাকবে (নিচের টিক ধরা হবে না)")}</label>
    <Modules all={catalog.modules} selected={isp.modules??pack?.modules??[]} bn={bn}/>
   </SaveForm>
  </>}
 </details>;
}

async function read(query:Record<string,string>,controller:AbortController):Promise<Answer>{
 const timeout=setTimeout(()=>controller.abort(),12_000);
 try{
  const response=await fetch(api+"?"+new URLSearchParams(query),{credentials:"same-origin",cache:"no-store",signal:controller.signal});
  const parsed:unknown=await response.json().catch(()=>null);
  const answer=parsed&&typeof parsed==="object"&&!Array.isArray(parsed)?parsed as Answer:{};
  if(!response.ok)return response.status===403?{ok:false,error:"locked"}:{ok:false,error:answer.error??"unreachable",publicKey:answer.publicKey};
  return answer.ok===true||answer.ok===false?answer:{ok:false,error:"unreachable"};
 }finally{clearTimeout(timeout);}
}
const validPublicKey=(value:unknown)=>typeof value==="string"&&/^[\w-]{43}$/.test(value)?value:null;
function ReadFailure({error,t,retry,busy,publicKey}:{error:string;t:T;retry:()=>void;busy:boolean;publicKey?:string|null}){
 const detail=error==="locked"?errors.locked:["Could not load JOSLink data. Retry only reloads data.","JOSLink থেকে তথ্য লোড করা যায়নি। আবার লোড করলে শুধু তথ্য দেখা হবে।"] as [string,string];
 return <section className="isp-card" role="alert"><p>{t(...detail)}</p>{error!=="locked"&&publicKey&&<p>{t("Public pairing key for JOSLink (check the configured key)","JOSLink-এর জন্য পাবলিক পেয়ারিং কী (কনফিগার করা কী যাচাই করুন)")}<code>{publicKey}</code></p>}{error!=="locked"&&<button type="button" className="isp-button" disabled={busy} onClick={retry}>{t("Retry loading","আবার লোড করুন")}</button>}</section>;
}
function isIspPage(data:unknown):data is IspPage{
 const value=data as IspPage|null;return !!value&&Array.isArray(value.isps)&&(value.next===null||typeof value.next==="string");
}
function isAuditPage(data:unknown):data is AuditPage{
 const value=data as AuditPage|null;return !!value&&Array.isArray(value.audit)&&(value.next===null||typeof value.next==="number");
}
export function IspPackages({bn}:{bn:boolean}){
 const t:T=(en,value)=>bn?value:en;
 const [tab,setTab]=useState<"isps"|"packages"|"terms"|"accounts"|"history">("isps"),[shown,setShown]=useState<{nodeId:string;key:string}|null>(null);
 const [state,setState]=useState<ReadResult<{connected:boolean;publicKey:string|null;catalog:Catalog|null}>|null>(null);
 const [page,setPage]=useState<ReadResult<IspPage|AuditPage>|null>(null);
 const [filter,setFilter]=useState<{search:string;status:string;serviceId:string;after:string}>({search:"",status:"",serviceId:"",after:""});
 const [message,setMessage]=useState<[string,string]|null>(null),[busy,setBusy]=useState(false),[version,setVersion]=useState(0),[before,setBefore]=useState(0);
 const failed=(error?:string)=>setMessage(errors[error??""]??["The request was not completed.","কাজটি সম্পন্ন হয়নি।"]);
 const stateKey=String(version),current=state?.key===stateKey?state:null;
 const link=current?.data,catalog=link?.catalog;
 const pageKey=JSON.stringify([version,tab,filter,before]);
 const result=page?.key===pageKey?page:null;
 const isps=isIspPage(result?.data)?result.data:null,log=isAuditPage(result?.data)?result.data:null;
 const retry=()=>{setShown(null);setVersion(v=>v+1);};
 useEffect(()=>{let live=true;const controller=new AbortController();
  void read({view:"state"},controller).then(answer=>{
   if(!live)return;
   if(!answer.ok){setState({key:stateKey,error:answer.error??"unreachable",publicKey:answer.error==="locked"?null:validPublicKey(answer.publicKey)});return;}
   if(answer.connected===false){setState({key:stateKey,data:{connected:false,publicKey:validPublicKey(answer.publicKey),catalog:null}});return;}
   if(answer.connected!==true||!isCatalog(answer.data)){setState({key:stateKey,error:"unreachable"});return;}
   setState({key:stateKey,data:{connected:true,publicKey:null,catalog:answer.data}});
  }).catch(()=>{if(live)setState({key:stateKey,error:"unreachable"});});
  return()=>{live=false;controller.abort();};
 },[stateKey]);
 useEffect(()=>{let live=true;const controller=new AbortController();
  if(!link?.connected||(tab!=="isps"&&tab!=="history"))return;
  const query=tab==="history"?{view:"audit",...before?{before:String(before)}:{}}:{view:"isps",...Object.fromEntries(Object.entries(filter).filter(([,v])=>v))};
  void read(query as Record<string,string>,controller).then(answer=>{
   if(!live)return;
   if(!answer.ok){
    if(answer.error==="locked")setState({key:stateKey,error:"locked"});
    else setPage({key:pageKey,error:answer.error??"unreachable"});
    return;
   }
   if((tab==="history"&&isAuditPage(answer.data))||(tab==="isps"&&isIspPage(answer.data)))setPage({key:pageKey,data:answer.data as IspPage|AuditPage});
   else setPage({key:pageKey,error:"unreachable"});
  }).catch(()=>{if(live)setPage({key:pageKey,error:"unreachable"});});
  return()=>{live=false;controller.abort();};
 },[link?.connected,tab,filter,before,pageKey,stateKey]);
 const save=async(op:string,data:unknown,pin:string,made?:(data:unknown)=>void)=>{
  setBusy(true);setMessage(null);
  try{
   const response=await fetch(api,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({op,data,pin})});
   const answer=await response.json().catch(()=>({})) as Answer;
   if(!response.ok||!answer.ok){failed(answer.error??(response.status===403?"pin":undefined));return false;}
   if(made)made(answer.data);else{setMessage(["Saved.","সংরক্ষণ হয়েছে।"]);setVersion(v=>v+1);}return true;
  }catch{failed("unreachable");return false;}
  finally{setBusy(false);}
 };
 const tabs=[["isps",t("ISPs","ISP তালিকা")],["packages",t("Packages & prices","প্যাকেজ ও দাম")],["terms",t("Free period & discounts","ফ্রি ও ছাড়")],["accounts",t("Cloudflare accounts","Cloudflare অ্যাকাউন্ট")],["history",t("History","ইতিহাস")]] as const;
 return <div className="isp">
  {message&&<p className="isp-notice" role="status">{t(...message)}</p>}
  {current?.error?<ReadFailure error={current.error} publicKey={current.publicKey} t={t} busy={busy} retry={retry}/>:!link?<p role="status">{t("Loading…","লোড হচ্ছে…")}</p>:!link.connected?<section className="isp-card isp-off">
    <span className="isp-badge is-suspended">OFF</span>
    <h3>{t("JOSLink is not connected","JOSLink সংযুক্ত নয়")}</h3>
    <p>{t("Nothing here can change anything until the connection is set up with your approval.","আপনার অনুমতি নিয়ে সংযোগ চালু না করা পর্যন্ত এখান থেকে কিছু বদলাবে না।")}</p>
    {link.publicKey&&<p>{t("Public key for JOSLink","JOSLink-এর জন্য পাবলিক কী")}<code>{link.publicKey}</code></p>}
    <button type="button" className="isp-button" disabled={busy} onClick={retry}>{t("Retry loading","আবার লোড করুন")}</button>
   </section>:!catalog?<p role="status">{t("Loading…","লোড হচ্ছে…")}</p>:<>
   <nav className="isp-tabs" aria-label={t("ISPs & packages","ISP ও প্যাকেজ")}>{tabs.map(([key,label])=><button type="button" key={key} aria-pressed={tab===key} onClick={()=>{if(tab!==key)setPage(null);setTab(key);setMessage(null);setShown(null);}}>{label}</button>)}</nav>
   {tab==="packages"&&catalog.packages.map(pack=><PackageCard key={pack.serviceId+":"+pack.revision} pack={pack} catalog={catalog} t={t} bn={bn} busy={busy} save={save}/>)}
   {tab==="terms"&&<Terms key={catalog.free.revision} catalog={catalog} t={t} busy={busy} save={save}/>}
   {tab==="accounts"&&<Accounts nodes={catalog.nodes} t={t} busy={busy} save={save} shown={shown} showKey={(nodeId,pin)=>save("node.key",{nodeId},pin,data=>setShown(data as {nodeId:string;key:string}))}/>}
   {tab==="isps"&&(result?.error?<ReadFailure error={result.error} t={t} busy={busy} retry={retry}/>:<>
    <form className="isp-grid isp-filter" onSubmit={e=>{e.preventDefault();const v=new FormData(e.currentTarget);setPage(null);setFilter({search:String(v.get("search")),status:String(v.get("status")),serviceId:String(v.get("serviceId")),after:""});}}>
     <label>{t("Search","খুঁজুন")}<input name="search" maxLength={80} placeholder={t("Name, ID or domain","নাম, আইডি বা ডোমেইন")}/></label>
     <label>{t("Status","অবস্থা")}<select name="status"><option value="">{t("All","সব")}</option>{Object.entries(statuses).map(([key,label])=><option key={key} value={key}>{t(...label)}</option>)}</select></label>
     <label>{t("Package","প্যাকেজ")}<select name="serviceId"><option value="">{t("All","সব")}</option>{catalog.packages.map(p=><option key={p.serviceId} value={p.serviceId}>{bn?p.nameBn:p.nameEn}</option>)}</select></label>
     <button type="submit" className="isp-button">{t("Show","দেখান")}</button>
    </form>
    {isps&&<><details className="isp-card"><summary><strong>{t("Billing portal wording","বিল পোর্টালের লেখা")}</strong></summary>
     {(["login","expired","pay"] as const).map(key=><SaveForm key={key} t={t} busy={busy} label={t("Save","সংরক্ষণ")} onSave={(v,pin)=>save("portal.texts",{key,bn:String(v.get("bn")??""),en:String(v.get("en")??"")},pin)}>
      <h4>{({login:t("Login page","লগইন পেজ"),expired:t("Expired banner","মেয়াদ শেষের বার্তা"),pay:t("Payment section","পেমেন্ট অংশ")})[key]}</h4>
      <label>{t("Bangla","বাংলা")}<textarea name="bn" maxLength={400} defaultValue={catalog.texts?.[key]?.bn??""}/></label>
      <label>English<textarea name="en" maxLength={400} defaultValue={catalog.texts?.[key]?.en??""}/></label>
     </SaveForm>)}
    </details>
    <details className="isp-card"><summary><strong>{t("Billing portal (crm)","বিল পোর্টাল (crm)")}<small>{catalog.portalOn?t("On for every ISP","সব ISP-র জন্য চালু"):t("Off for every ISP","সব ISP-র জন্য বন্ধ")}</small></strong></summary>
     <SaveForm t={t} busy={busy} danger={catalog.portalOn} label={catalog.portalOn?t("Close the portal","পোর্টাল বন্ধ করুন"):t("Open the portal","পোর্টাল চালু করুন")} onSave={(_,pin)=>save("portal.set",{tenantId:null,on:!catalog.portalOn},pin)}/>
    </details>
    <details className="isp-card"><summary><strong>{t("+ Add ISP","+ নতুন ISP")}</strong></summary>
     <SaveForm t={t} busy={busy} label={t("Add ISP","ISP যোগ করুন")} onSave={(v,pin)=>save("isp.create",{name:v.get("name"),tenantId:v.get("tenantId"),domain:String(v.get("domain")).trim()||null,serviceId:v.get("serviceId"),nodeId:v.get("nodeId")??"",contact:{owner:v.get("owner"),mobile:String(v.get("mobile")).trim(),email:String(v.get("email")).trim()}},pin)}>
      <p>{t("Licence ON starts the ISP's ERP at its domain. The first Super Admin is made for the person below, who sets a password through password recovery.","লাইসেন্স ON করলে ডোমেইনে ISP-র ERP চালু হবে। নিচের ব্যক্তির নামে প্রথম Super Admin হবে, তিনি পাসওয়ার্ড রিকভারি দিয়ে পাসওয়ার্ড দেবেন।")}</p>
      <div className="isp-grid">
       <label>{t("ISP name","ISP-এর নাম")}<input name="name" maxLength={120} required/></label>
       <label>{t("ISP ID (a-z, 0-9, -)","ISP আইডি (a-z, 0-9, -)")}<input name="tenantId" pattern="[a-z0-9](?:[a-z0-9\-]{0,61}[a-z0-9])?" maxLength={63} required/></label>
       <label>{t("Domain (name.joslinkbd.com)","ডোমেইন (name.joslinkbd.com)")}<input name="domain" maxLength={253}/></label>
       <label>{t("Admin's name","Admin-এর নাম")}<input name="owner" maxLength={120} required/></label>
       <label>{t("Admin's mobile","Admin-এর মোবাইল")}<input name="mobile" inputMode="numeric" pattern="01[3-9][0-9]{8}" maxLength={11} required/></label>
       <label>{t("Admin's email","Admin-এর ইমেইল")}<input name="email" type="email" maxLength={254} required/></label>
       <label>{t("Package","প্যাকেজ")}<select name="serviceId" required>{catalog.packages.filter(p=>p.enabled).map(p=><option key={p.serviceId} value={p.serviceId}>{bn?p.nameBn:p.nameEn}</option>)}</select></label>
       <NodeSelect nodes={catalog.nodes} t={t} value={catalog.nodes.find(n=>n.isDefault)?.nodeId??""}/>
      </div>
     </SaveForm>
    </details>
    </>}
    {!isps?<p role="status">{t("Loading…","লোড হচ্ছে…")}</p>:isps.isps.length?isps.isps.map(isp=><IspCard key={isp.tenantId+":"+isp.revision} isp={isp} catalog={catalog} t={t} bn={bn} busy={busy} save={save}/>):<p>{t("No ISP found.","কোনো ISP পাওয়া যায়নি।")}</p>}
    {isps?.next&&<button type="button" className="isp-link" onClick={()=>{setPage(null);setFilter(f=>({...f,after:isps.next!}));}}>{t("Next page","পরের পাতা")}</button>}
   </>)}
   {tab==="history"&&(result?.error?<ReadFailure error={result.error} t={t} busy={busy} retry={retry}/>:!log?<p role="status">{t("Loading…","লোড হচ্ছে…")}</p>:<>
    {log.audit.length?log.audit.map(row=><details className="isp-card" key={row.id}><summary><strong>{actions[row.action]?t(...actions[row.action]):row.action}<small>{row.tenantId}</small></strong><span>{row.actor}<small>{row.at} UTC</small></span></summary>
     <p>{t("Before","আগে")}</p><code>{row.before??"—"}</code><p>{t("After","পরে")}</p><code>{row.after??"—"}</code></details>):<p>{t("No history yet.","এখনো কোনো ইতিহাস নেই।")}</p>}
    {log.next&&<button type="button" className="isp-link" onClick={()=>{setPage(null);setBefore(log.next!);}}>{t("Older","আরও পুরোনো")}</button>}
   </>)}
  </>}
 </div>;
}
