import { StudioTable } from "../components/StudioTable";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { useEffect, useState } from "react";
import { Form, Link, useActionData, useLoaderData, useSearchParams } from "react-router";
import { requestList, saveRequest } from "../lib/request-intake.server";
import { useUiLanguage } from "../lib/use-ui-language";

export const loader=requestList;
export const action=saveRequest;
const states=["pending","assigned","completed","cancelled"],physical=["pending","connected","unavailable"];
const otc=["unverified","unpaid","reported_paid","not_required"];
const columns=["SN","Customer Name","Mobile Number","Address","Zone","Sub Zone","Client Type","Connection Type","Package","Monthly Bill","Billing day","Connection charge","Physical connectivity","Created By","Created On","Setup status","Assigned to","Setup time","Duration","Request No.","Request Type","Status"];
const cap=(s:string)=>s.replaceAll("_"," ").replace(/\b\w/g,c=>c.toUpperCase());
const parse=(s:string)=>new Date(s.replace(" ","T")+(s.includes("Z")?"":"Z"));
function Duration({start,end}:{start:string;end:string}){
 const [now,setNow]=useState<number|null>(null);
 useEffect(()=>{setNow(Date.now());if(end)return;const timer=setInterval(()=>setNow(Date.now()),60000);return()=>clearInterval(timer);},[end]);
 const mins=Math.max(0,Math.floor(((end?+parse(end):now||+parse(start))-(+parse(start)))/60000));
 return <span>{Math.floor(mins/1440)}d {Math.floor(mins%1440/60)}h {mins%60}m</span>;
}
type Data=ReturnType<typeof useLoaderData<typeof loader>>;
type Result=ReturnType<typeof useActionData<typeof action>>;
type Opt={id:string|number;name:string};
const assignedIds=(row:any):string[]=>{
 try{const ids=JSON.parse(row.assigned_staff_json);return Array.isArray(ids)?ids.map(String):[];}catch{return row.assigned_to?[String(row.assigned_to)]:[];}
};
function useRequestWords(){
 const {t,language}=useUiLanguage();
 const tr=(en:string,bn:string)=>language==="bn"?bn:t(en);
 const setup=(s:string)=>s==="assigned"?tr("Processing","প্রক্রিয়াধীন"):t(cap(s));
 const otcLabel=(s:string)=>({
  unverified:tr("Unverified","যাচাই হয়নি"),unpaid:tr("Unpaid (reported)","অপরিশোধিত (রিপোর্ট)"),
  reported_paid:tr("Reported paid — not settled","পরিশোধের রিপোর্ট — সেটেলমেন্ট নয়"),not_required:tr("Not required","প্রযোজ্য নয়")
 }[s]??s);
 return {t,tr,language,setup,otcLabel};
}
function HiddenRevision({row,intent}:{row:any;intent:string}){
 return <><input type="hidden" name="intent" value={intent}/><input type="hidden" name="id" value={row.id}/><input type="hidden" name="revision" value={row.revision}/></>;
}
const coverageWords:Record<string,[string,string]>={covered:["Service available","সার্ভিস আছে"],nearby:["Nearby, needs survey","কাছাকাছি, সার্ভে দরকার"],outside:["No service yet","এখনো সার্ভিস নেই"],unknown:["Check coverage","কভারেজ যাচাই করুন"]};
function coverageCell(c:{coverage:string;area_name:string|null;distance_m:number|null;latitude:number|null;longitude:number|null}|undefined,tr:(en:string,bn:string)=>string){
 if(!c)return null;
 return <>{tr(...(coverageWords[c.coverage]??coverageWords.unknown))}{c.area_name?" · "+c.area_name:""}{c.distance_m!=null?" · "+c.distance_m+" m":""}{c.latitude!=null&&c.longitude!=null&&<> <a href={"https://www.google.com/maps?q="+c.latitude+","+c.longitude} target="_blank" rel="noopener noreferrer">{tr("Map","ম্যাপ")}</a></>}</>;
}
function RequestWizard({d,row,result,onClose}:{d:Data;row:any;result:Result;onClose?:()=>void}){
 const {t,tr}=useRequestWords();
 const [step,setStep]=useState(0),[zone,setZone]=useState(String(row?.zone_id??"")),[sub,setSub]=useState(String(row?.subzone_id??"")),[rate,setRate]=useState(String(row?.monthly_bill??"")),[sameAddress,setSameAddress]=useState(false),[present,setPresent]=useState(String(row?.address??"")),[permanent,setPermanent]=useState(String(row?.permanent_address??""));
 const steps=[tr("Personal information","ব্যক্তিগত তথ্য"),tr("Contact & address","যোগাযোগ ও ঠিকানা"),tr("Network & location","নেটওয়ার্ক ও এলাকা"),tr("Service & charges","সেবা ও চার্জ")];
 const groups=[["applicant_name","gender","occupation","birth_date","father_name","mother_name","document_number","document_type","registration_number","notes"],["phone","alternate_phone","email","address","permanent_address","facebook","linkedin","district","upazila","road","house"],["zone_id","subzone_id","client_type","connection_type"],["requested_package_id","request_type","monthly_bill","billing_day","connection_charge","requested_billing_status","reference_name","reference_phone"]];
 useEffect(()=>{if(result?.field){const next=groups.findIndex(keys=>keys.includes(result.field));if(next>=0)setStep(next);}},[result]);
 const error=(k:string)=>result?.field===k?<small role="alert">{t(result.error)}</small>:null;
 const input=(key:string,label:string,type="text",max=150,required=false)=><label>{label}{required?" *":""}<input name={key} type={type} defaultValue={row?.[key]??""} maxLength={max} required={required} min={key==="billing_day"?1:type==="number"?0:undefined} max={key==="billing_day"?31:undefined} step={key==="connection_charge"?"0.01":undefined}/>{error(key)}</label>;
 const select=(key:string,label:string,options:Opt[],value=String(row?.[key]??""))=><label>{label}<select name={key} defaultValue={value}><option value="">{t("Select")}</option>{value&&!options.some(o=>String(o.id)===value)&&<option value={value}>{value} ({tr("existing","বিদ্যমান")})</option>}{options.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select>{error(key)}</label>;
 const configured=(category:string)=>d.zones.filter(z=>z.category===category).map(z=>({id:z.name,name:z.name}));
 const opts=(values:string[])=>values.map(id=>({id,name:t(cap(id))}));
 const visible=(index:number)=>({display:step===index?"grid":"none",border:0,padding:0,margin:0,minWidth:0});
 return <section aria-label={tr("Request form","আবেদন ফর্ম")}><h2>{row?tr("Edit request","আবেদন সম্পাদনা"):t("Client Request")}</h2>
  <nav aria-label={tr("Request steps","আবেদনের ধাপ")} style={{display:"flex",flexWrap:"wrap",gap:8,marginBottom:12}}>
   {steps.map((label,i)=><button key={label} type="button" aria-current={step===i?"step":undefined} aria-pressed={step===i} onClick={()=>setStep(i)}>{i+1}. {label}</button>)}
  </nav>
  <Form method="post" noValidate onSubmit={e=>{if(step!==3){e.preventDefault();setStep(step+1);}}}>
   {row?<HiddenRevision row={row} intent="edit"/>:<input type="hidden" name="intent" value="create"/>}
   <fieldset className="rq-fields" style={visible(0)}>
    {input("applicant_name",t("Applicant Name"),"text",150,true)}
    {select("gender",tr("Gender","লিঙ্গ"),[{id:"male",name:tr("Male","পুরুষ")},{id:"female",name:tr("Female","নারী")},{id:"other",name:tr("Other","অন্যান্য")}])}
    {input("occupation",tr("Occupation","পেশা"),"text",100)}{input("birth_date",tr("Date of birth","জন্মতারিখ"),"date",10)}
    {input("father_name",tr("Father's name","পিতার নাম"))}{input("mother_name",tr("Mother's name","মাতার নাম"))}
    {select("document_type",tr("Identity document type","পরিচয়পত্রের ধরন"),[{id:"nid",name:tr("National ID","জাতীয় পরিচয়পত্র")},{id:"birth_certificate",name:tr("Birth certificate","জন্ম নিবন্ধন")}])}
    <label>{tr("Identity number (encrypted)","পরিচয়পত্র নম্বর (এনক্রিপ্টেড)")}<input name="document_number" type="password" autoComplete="off" maxLength={40} placeholder={row?.document_present?tr("Already stored; leave blank to keep","সংরক্ষিত আছে; রাখতে ফাঁকা রাখুন"):""}/>{error("document_number")}</label>
    {input("registration_number",tr("Registration form number","রেজিস্ট্রেশন ফর্ম নম্বর"),"text",100)}
    <label>{t("Notes")}<textarea name="notes" rows={2} maxLength={2000} defaultValue={row?.notes??""}/></label>
    <p>{tr("Photo and document files are collected only through the secure customer onboarding form after approval.","অনুমোদনের পরে নিরাপদ গ্রাহক অনবোর্ডিং ফর্মে ছবি ও নথির ফাইল সংগ্রহ করুন।")}</p>
   </fieldset>
   <fieldset className="rq-fields" style={visible(1)}>
    {input("phone",t("Mobile Number"),"tel",30,true)}{input("alternate_phone",tr("Alternative phone","অতিরিক্ত ফোন"),"tel",30)}{input("email",t("Email"),"email")}
    {input("facebook","Facebook","text",200)}{input("linkedin","LinkedIn","text",200)}
    {select("district",tr("District","জেলা"),configured("district"))}{select("upazila",tr("Upazila","উপজেলা"),configured("upazila"))}
    {input("road",tr("Road","রোড"))}{input("house",tr("House","বাড়ি"),"text",100)}
    <label>{tr("Present address","বর্তমান ঠিকানা")}<textarea name="address" value={present} onChange={e=>setPresent(e.target.value)} maxLength={500} rows={2}/></label>
    <label><input type="checkbox" checked={sameAddress} onChange={e=>setSameAddress(e.target.checked)}/>{tr("Permanent address is the same as present","স্থায়ী ঠিকানা বর্তমান ঠিকানার মতো")}</label>
    <label>{tr("Permanent address","স্থায়ী ঠিকানা")}<textarea name="permanent_address" value={sameAddress?present:permanent} readOnly={sameAddress} onChange={e=>setPermanent(e.target.value)} maxLength={500} rows={2}/>{error("permanent_address")}</label>
   </fieldset>
   <fieldset className="rq-fields" style={visible(2)}>
    <label>{t("Zone")}<select name="zone_id" value={zone} onChange={e=>{setZone(e.target.value);setSub("");}}><option value="">{t("Select")}</option>{d.zones.filter(x=>x.category==="zone").map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>{error("zone_id")}</label>
    <label>{t("Sub Zone")}<select name="subzone_id" value={sub} onChange={e=>setSub(e.target.value)}><option value="">{t("Select")}</option>{d.zones.filter(x=>x.category==="sub-zone"&&String(x.parent_id)===zone).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>{error("subzone_id")}</label>
    {select("client_type",t("Client Type"),configured("client-type"))}{select("connection_type",t("Connection Type"),configured("connection-type"))}
   </fieldset>
   <fieldset className="rq-fields" style={visible(3)}>
    {select("request_type",t("Request Type"),opts(["new_connection","change_package","relocation","disconnection","other"]),row?.request_type||"new_connection")}
    <label>{t("Package")}<select name="requested_package_id" defaultValue={row?.requested_package_id??""} onChange={e=>{const pkg=d.packages.find(p=>String(p.id)===e.target.value);setRate(pkg?String(pkg.price):"");}}><option value="">{t("Select")}</option>{d.packages.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>{error("requested_package_id")}</label>
    <label>{t("Monthly Bill")}<input type="number" name="monthly_bill" min="0" step=".01" value={rate} onChange={e=>setRate(e.target.value)}/>{error("monthly_bill")}</label>
    {input("billing_day",t("Billing day"),"number",2)}{input("connection_charge",t("Connection charge"),"number",12)}
    {select("requested_billing_status",tr("Requested billing status (not applied)","আবেদনের বিলিং অবস্থা (কার্যকর নয়)"),["Active","Inactive","Personal","Free","Left"].map(id=>({id,name:t(id)})))}
    {input("reference_name",tr("Reference by","রেফারেন্স প্রদানকারী"))}{input("reference_phone",tr("Reference phone","রেফারেন্স ফোন"),"tel",30)}
    <p>{tr("Saving a request does not start billing, provision a router or send SMS.","আবেদন সংরক্ষণে বিলিং চালু, রাউটার প্রভিশন বা এসএমএস পাঠানো হয় না।")}</p>
   </fieldset>
   <div style={{display:"flex",flexWrap:"wrap",gap:8,marginTop:12}}>
    {step>0&&<button type="button" onClick={()=>setStep(step-1)}>{t("Previous")}</button>}
    {step<3?<button type="button" onClick={()=>setStep(step+1)}>{t("Next")}</button>:<button type="submit">{t("Save Request")}</button>}
    {onClose&&<button type="button" onClick={onClose}>{t("Cancel")}</button>}
   </div>
  </Form>
 </section>;
}
function RequestSetup({row,d,onClose}:{row:any;d:Data;onClose:()=>void}){
 const {t,tr,setup}=useRequestWords();
 const [department,setDepartment]=useState(String(row.assigned_department??"")),[selected,setSelected]=useState(assignedIds(row));
 const departments=[...new Set(d.people.filter(p=>p.is_active&&p.department).map(p=>p.department!))].sort();
 const choices=d.people.filter(p=>p.is_active&&(!department||p.department===department));
 return <section><h2>{t("Update setup")} · {row.applicant_name}</h2>
  <Form method="post" className="rq-fields"><HiddenRevision row={row} intent="setup"/>
   <label>{tr("Department","বিভাগ")}<select name="department" value={department} onChange={e=>{setDepartment(e.target.value);setSelected([]);}}><option value="">{t("All")}</option>{departments.map(x=><option key={x} value={x}>{x}</option>)}</select></label>
   <label>{tr("Employees (up to 10)","কর্মী (সর্বোচ্চ ১০)")}<select name="assigned_staff_ids" multiple size={Math.min(6,Math.max(2,choices.length))} value={selected} onChange={e=>setSelected(Array.from(e.target.selectedOptions,o=>o.value))}>{choices.map(p=><option key={p.id} value={p.id}>{p.name}{p.department?" · "+p.department:""}</option>)}</select></label>
   <label>{t("Setup status")}<select name="setup_status" defaultValue={row.setup_status}>{(row.setup_status==="pending"?["pending","assigned","cancelled"]:["assigned","completed","cancelled"]).map(id=><option key={id} value={id}>{setup(id)}</option>)}</select></label>
   <label>{t("Physical connectivity")}<select name="connectivity" defaultValue={row.connectivity}>{physical.map(id=><option key={id} value={id}>{t(cap(id))}</option>)}</select></label>
   <button type="submit">{t("Save")}</button><button type="button" onClick={onClose}>{t("Cancel")}</button>
  </Form>
 </section>;
}
function ReviewPanel({row,d,onClose}:{row:any;d:Data;onClose:()=>void}){
 const {t,tr,otcLabel}=useRequestWords();
 return <section><h2>{tr("Request review","আবেদন যাচাই")} · {row.request_number}</h2>
  {row.status==="pending"&&<Form method="post" className="rq-fields"><HiddenRevision row={row} intent="decision"/>
   {row.setup_status!=="cancelled"&&<button type="submit" name="decision" value="approved">{tr("Approve request","আবেদন অনুমোদন")}</button>}
   <button type="submit" name="decision" value="rejected">{tr("Reject request","আবেদন প্রত্যাখ্যান")}</button>
  </Form>}
  {["pending","approved"].includes(row.status)&&<Form method="post" className="rq-fields"><HiddenRevision row={row} intent="otc"/>
   <label>{tr("Reported connection charge status","সংযোগ চার্জের রিপোর্ট করা অবস্থা")}<select name="otc_state" defaultValue={row.otc_state}>{otc.map(id=><option key={id} value={id}>{otcLabel(id)}</option>)}</select></label>
   <p>{tr("This is tracking only; it does not record, collect or settle a payment.","এটি শুধু ট্র্যাকিং; পেমেন্ট গ্রহণ, হিসাব বা সেটেলমেন্ট করে না।")}</p><button>{t("Save")}</button>
  </Form>}
  {d.canAdd&&row.status==="approved"&&row.request_type==="new_connection"&&row.setup_status==="completed"&&row.connectivity==="connected"&&(row.branch_id!=null||row.pop_id!=null)&&<>
   <p>{tr("Complete normal, authorized onboarding first, including secure document handling. Then link its exact customer code; this request will be marked Converted only if the customer mobile and location match.","প্রথমে স্বাভাবিক অনুমোদিত গ্রাহক অনবোর্ডিং ও নিরাপদ নথি প্রক্রিয়া সম্পন্ন করুন। তারপর সঠিক গ্রাহক কোড যুক্ত করুন; মোবাইল ও এলাকা মিললেই আবেদন রূপান্তরিত হবে।")}</p>
   <Link to="/customers/new">{tr("Open normal customer onboarding","গ্রাহক অনবোর্ডিং খুলুন")}</Link>
   <Form method="post" className="rq-fields"><HiddenRevision row={row} intent="link_customer"/>
    <label>{tr("Exact customer code","সঠিক গ্রাহক কোড")}<input name="customer_code" maxLength={60} required/></label>
    <label><input type="checkbox" name="confirm_link" value="yes" required/>{tr("Confirm link to existing customer; do not create another customer","বিদ্যমান গ্রাহক সংযুক্ত করার নিশ্চয়তা; নতুন গ্রাহক তৈরি নয়")}</label>
    <button type="submit">{tr("Link completed onboarding","সম্পন্ন অনবোর্ডিং যুক্ত করুন")}</button>
   </Form>
  </>}
  <button type="button" onClick={onClose}>{t("Close")}</button>
 </section>;
}
export default function CustomerRequestsPage(){
 const d=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),{t,tr,language,setup,otcLabel}=useRequestWords(),[params]=useSearchParams();
 const [creating,setCreating]=useState(false),[editing,setEditing]=useState<number|null>(null),[review,setReview]=useState<number|null>(null);
 useEffect(()=>{if(!result){setCreating(false);setEditing(null);setReview(null);}},[d.requests,result]);
 const filterSelect=(key:string,label:string,options:Opt[],value:string,placeholder="All")=><label>{label}<select name={key} defaultValue={value}><option value="">{t(placeholder)}</option>{options.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>;
 const withParams=(patch:Record<string,string|null>)=>{const u=new URLSearchParams(params);for(const [k,v] of Object.entries(patch)){if(v===null)u.delete(k);else u.set(k,v);}return "?"+u;};
 const timestamp=(s:string)=>s?parse(s).toLocaleString(language==="bn"?"bn-BD":"en-GB",{timeZone:"Asia/Dhaka",dateStyle:"medium",timeStyle:"short"}):"—";
 const item=d.requests.find(r=>r.id===editing),reviewItem=d.requests.find(r=>r.id===review);
 const names=(r:any)=>assignedIds(r).map(id=>d.people.find(p=>String(p.id)===id)?.name).filter(Boolean).join(", ")||r.technician;
 return <main className="rq-page"><header><h1>{t("New Client Request")}</h1>{d.canAdd&&<button type="button" aria-expanded={creating} onClick={()=>{setCreating(!creating);setEditing(null);setReview(null);}}>{creating?t("Close"):"+ "+t("Client Request")}</button>}
  {d.canExport&&<a href={withParams({format:"csv",edit:null,page:null})}>{tr("CSV Export (Excel-compatible)","CSV এক্সপোর্ট")}</a>}</header>
  {result?.error&&<p role="alert">{t(result.error)}</p>}
  {d.editRecord&&!creating?<><RequestWizard key={"edit-"+d.editRecord.id} d={d} row={d.editRecord} result={result}/><Link to={withParams({edit:null})}>{t("Close")}</Link></>:creating&&<RequestWizard key="create" d={d} row={null} result={result} onClose={()=>setCreating(false)}/>}
  <section><Form method="get" className="rq-fields" aria-label={t("Filter requests")} key={params.toString()}>
   <label>{t("From Date")}<input name="from" type="date" defaultValue={d.filters.from}/></label><label>{t("To Date")}<input name="to" type="date" defaultValue={d.filters.to}/></label>
   {filterSelect("state",t("Setup status"),states.map(id=>({id,name:setup(id)})),d.filters.state)}
   {filterSelect("assigned",t("Assigned to"),d.people,d.filters.assigned)}{filterSelect("creator",t("Created By"),d.people,d.filters.creator)}
   {filterSelect("otc",tr("Connection charge status","সংযোগ চার্জের অবস্থা"),otc.map(id=>({id,name:otcLabel(id)})),d.filters.otc)}
   <label>{t("Search")}<UnifiedSearchBar name="q" defaultValue={d.filters.q}/></label>
   {filterSelect("size",t("Show entries"),["10","25","50","100","all"].map(id=>({id,name:id==="all"?tr("All (up to 1000)","সব (সর্বোচ্চ ১০০০)"):id})),d.size,"Select")}
   <button>{t("Apply filters")}</button><Link to="/customers/requests">{t("Reset")}</Link>
  </Form></section>
  {item&&d.canAssign&&["pending","assigned"].includes(item.setup_status)&&<RequestSetup key={item.id} row={item} d={d} onClose={()=>setEditing(null)}/>}
  {reviewItem&&d.canApprove&&<ReviewPanel key={reviewItem.id} row={reviewItem} d={d} onClose={()=>setReview(null)}/>}
  <section><h2>{t("Client requests")} · {d.total}</h2><div className="rq-scroll"><table><thead><tr>{columns.map(c=><th key={c}>{t(c)}</th>)}<th>{tr("OTC reporting","সংযোগ চার্জ রিপোর্ট")}</th><th>{tr("Actions","কার্যক্রম")}</th></tr></thead>
   <tbody>{d.requests.map((r,i)=><tr key={r.id}>{[d.offset+i+1,r.applicant_name,r.phone,d.coverage?.[r.id]?<>{r.address}<small style={{display:"block",whiteSpace:"normal"}}>{coverageCell(d.coverage[r.id],tr)}</small></>:r.address,r.zone,r.subzone,r.client_type,r.connection_type,r.package_name,r.monthly_bill,r.billing_day,r.connection_charge,t(cap(r.connectivity)),r.creator,timestamp(r.created_at),setup(r.setup_status),names(r),timestamp(r.setup_time),<Duration start={r.created_at} end={r.setup_time||(r.setup_status==="cancelled"?r.updated_at:"")}/>,r.request_number,t(cap(r.request_type)),t(cap(r.status)),otcLabel(r.otc_state)].map((v,j)=><td key={j}>{v??"—"}</td>)}
   <td style={{whiteSpace:"nowrap"}}>
    {d.canEdit&&r.status==="pending"&&r.setup_status==="pending"&&!r.assigned_to&&!assignedIds(r).length&&<Link to={withParams({edit:String(r.id)})} onClick={()=>{setCreating(false);setEditing(null);setReview(null);}}>{t("Edit")}</Link>}
    {d.canAssign&&["pending","approved"].includes(r.status)&&["pending","assigned"].includes(r.setup_status)&&<button type="button" onClick={()=>{setEditing(r.id);setReview(null);setCreating(false);}}>{t("Assign")}</button>}
    {d.canApprove&&["pending","approved"].includes(r.status)&&<button type="button" onClick={()=>{setReview(r.id);setEditing(null);setCreating(false);}}>{tr("Review","যাচাই")}</button>}
   </td></tr>)}</tbody></table></div>{!d.requests.length&&<p>{t("No requests yet.")}</p>}
   <nav>{d.page>1&&<Link to={withParams({page:String(d.page-1),edit:null})}>{t("Previous")}</Link>} {d.offset+(d.total?1:0)}–{d.offset+d.requests.length} / {d.total} {d.page<d.pages&&<Link to={withParams({page:String(d.page+1),edit:null})}>{t("Next")}</Link>}</nav>
  </section>
  {d.showWeb&&<details><summary>{t("New Website Connection Requests")} · {d.webRequests.length}</summary><div className="rq-scroll"><StudioTable tableId="t2"><thead><tr>{["Request","Name","Phone","Address","Package","IP","Location","Status","Time"].map(k=><th key={k}>{t(k)}</th>)}</tr></thead><tbody>{d.webRequests.map(r=><tr key={r.request_number}>{[r.request_number,r.applicant_name,r.phone,r.address,r.package_name,r.ip_address,r.latitude!=null&&r.longitude!=null?<a href={"https://www.google.com/maps?q="+r.latitude+","+r.longitude} target="_blank" rel="noopener noreferrer">{r.latitude}, {r.longitude}</a>:null,t(cap(r.status)),timestamp(r.created_at)].map((v,i)=><td key={i}>{v??"—"}</td>)}</tr>)}</tbody></StudioTable></div></details>}
 </main>;
}
