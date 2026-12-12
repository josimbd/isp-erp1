import { StudioTable } from "../components/StudioTable";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import {useEffect,useState} from "react";
import {Form,Link,useActionData,useLoaderData,useSearchParams} from "react-router";
import {requestList,saveRequest} from "../lib/request-intake.server";
import {useUiLanguage} from "../lib/use-ui-language";
export const loader=requestList;
export const action=saveRequest;
const states=["pending","assigned","completed","cancelled"],physical=["pending","connected","unavailable"];
const columns=["SN","Customer Name","Mobile Number","Address","Zone","Sub Zone","Client Type","Connection Type","Package","Monthly Bill","Billing day","Connection charge","Physical connectivity","Created By","Created On","Setup status","Assigned to","Setup time","Duration","Request No.","Request Type","Status"];
const cap=(s:string)=>s.replaceAll("_"," ").replace(/\b\w/g,c=>c.toUpperCase());
const parse=(s:string)=>new Date(s.replace(" ","T")+(s.includes("Z")?"":"Z"));
function Duration({start,end}:{start:string;end:string}){
  const [now,setNow]=useState<number|null>(null);
  useEffect(()=>{setNow(Date.now());if(end)return;const timer=setInterval(()=>setNow(Date.now()),60000);return()=>clearInterval(timer);},[end]);
  const mins=Math.max(0,Math.floor(((end?+parse(end):now||+parse(start))-(+parse(start)))/60000));
  return <span>{Math.floor(mins/1440)}d {Math.floor(mins%1440/60)}h {mins%60}m</span>;
}
export default function CustomerRequestsPage(){
  const d=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),{t,language}=useUiLanguage(),[params]=useSearchParams();
  const [creating,setCreating]=useState(false),[editing,setEditing]=useState<number|null>(null),[zone,setZone]=useState(""),[rate,setRate]=useState("");
  useEffect(()=>{if(!result){setCreating(false);setEditing(null);}},[d.requests,result]);
  const error=(key:string)=>result?.field===key?<small role="alert">{t(result.error)}</small>:null;
  const select=(key:string,label:string,options:any[],value="",all="Select")=><label>{t(label)}<select name={key} defaultValue={value}><option value="">{t(all)}</option>{options.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select>{error(key)}</label>;
  const people=d.people,opts=(values:string[])=>values.map(id=>({id,name:t(cap(id))}));
  const input=(key:string,label:string,type="text",required=false)=><label>{t(label)}{required?" *":""}<input name={key} type={type} required={required} min={key==="billing_day"?1:type==="number"?0:undefined} max={key==="billing_day"?31:undefined} step={key==="connection_charge"?"0.01":undefined}/>{error(key)}</label>;
  const url=(n:number)=>{const next=new URLSearchParams(params);next.set("page",String(n));return "?"+next;};
  const timestamp=(s:string)=>s?parse(s).toLocaleString(language==="bn"?"bn-BD":"en-GB",{timeZone:"Asia/Dhaka",dateStyle:"medium",timeStyle:"short"}):"—";
  const item=d.requests.find(r=>r.id===editing);
  return <main className="rq-page"><header><h1>{t("New Client Request")}</h1>{d.canAdd&&<button type="button" aria-expanded={creating} onClick={()=>{setCreating(!creating);setEditing(null);}}>{creating?t("Close"):"+ "+t("Client Request")}</button>}</header>
    {creating&&<section><h2>{t("Client Request")}</h2><Form method="post" className="rq-fields" aria-label={t("Client Request")}>
      {input("applicant_name","Applicant Name","text",true)}{input("phone","Mobile Number","tel",true)}{input("address","Address")}{input("email","Email","email")}
      {select("request_type","Request Type",opts(["new_connection","change_package","relocation","disconnection","other"]),"new_connection")}
      <label>{t("Zone")}<select name="zone_id" value={zone} onChange={e=>setZone(e.target.value)}><option value="">{t("Select")}</option>{d.zones.filter(x=>x.category==="zone").map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>{error("zone_id")}</label>
      <div key={zone}>{select("subzone_id","Sub Zone",d.zones.filter(x=>x.category==="sub-zone"&&String(x.parent_id)===zone))}</div>
      {input("client_type","Client Type")}{input("connection_type","Connection Type")}
      <label>{t("Package")}<select name="requested_package_id" onChange={e=>{const pkg=d.packages.find(p=>String(p.id)===e.target.value);setRate(pkg?String(pkg.price):"");}}><option value="">{t("Select")}</option>{d.packages.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>{error("requested_package_id")}</label>
      <label>{t("Monthly Bill")}<input type="number" name="monthly_bill" min="0" step=".01" value={rate} onChange={e=>setRate(e.target.value)}/>{error("monthly_bill")}</label>
      {input("billing_day","Billing day","number")}{input("connection_charge","Connection charge","number")}<label>{t("Notes")}<textarea name="notes" rows={2} maxLength={2000}/></label><button>{t("Save Request")}</button></Form></section>}
    <section><Form method="get" className="rq-fields" aria-label={t("Filter requests")} key={params.toString()}>
      <label>{t("From Date")}<input name="from" type="date" defaultValue={d.filters.from}/></label><label>{t("To Date")}<input name="to" type="date" defaultValue={d.filters.to}/></label>
      {select("state","Setup status",opts(states),d.filters.state,"All")}{select("assigned","Assigned to",people,d.filters.assigned,"All")}{select("creator","Created By",people,d.filters.creator,"All")}
      <label>{t("Search")}<UnifiedSearchBar name="q" defaultValue={d.filters.q} /></label>{select("size","Show entries",["10","25","50","100","all"].map(id=>({id,name:id==="all"?t("All"):id})),d.size)}
      <button>{t("Apply filters")}</button><Link to="/customers/requests">{t("Reset")}</Link></Form></section>
    {item&&d.canAssign&&<section><h2>{t("Update setup")} · {item.applicant_name}</h2><Form method="post" key={item.id} className="rq-fields">
      {Object.entries({intent:"setup",id:item.id,previous_state:item.setup_status,previous_staff:item.assigned_to||0,previous_connectivity:item.connectivity}).map(([k,v])=><input key={k} type="hidden" name={k} value={String(v)}/>)}
      {select("assigned_to","Assigned to",people.filter(p=>p.is_active),String(item.assigned_to||""))}{select("setup_status","Setup status",opts(states),item.setup_status)}{select("connectivity","Physical connectivity",opts(physical),item.connectivity)}
      <button>{t("Save")}</button><button type="button" onClick={()=>setEditing(null)}>{t("Cancel")}</button></Form></section>}
    <section><h2>{t("Client requests")} · {d.total}</h2><div className="rq-scroll"><table><thead><tr>{columns.map(c=><th key={c}>{t(c)}</th>)}</tr></thead>
      <tbody>{d.requests.map((r,i)=><tr key={r.id}>{[d.offset+i+1,r.applicant_name,r.phone,r.address,r.zone,r.subzone,r.client_type,r.connection_type,r.package_name,r.monthly_bill,r.billing_day,r.connection_charge,t(cap(r.connectivity)),r.creator,timestamp(r.created_at),t(cap(r.setup_status)),d.canAssign?<button type="button" onClick={()=>{setEditing(r.id);setCreating(false);}}>{r.technician||t("Assign")}</button>:r.technician,timestamp(r.setup_time),<Duration start={r.created_at} end={r.setup_time||(r.setup_status==="cancelled"?r.updated_at:"")}/>,r.request_number,t(cap(r.request_type)),t(cap(r.status))].map((v,j)=><td key={j}>{v??"—"}</td>)}</tr>)}</tbody></table></div>{!d.requests.length&&<p>{t("No requests yet.")}</p>}
      <nav>{d.page>1&&<Link to={url(d.page-1)}>{t("Previous")}</Link>} {d.offset+(d.total?1:0)}–{d.offset+d.requests.length} / {d.total} {d.page<d.pages&&<Link to={url(d.page+1)}>{t("Next")}</Link>}</nav></section>
    <details><summary>{t("New Website Connection Requests")} · {d.webRequests.length}</summary><div className="rq-scroll"><StudioTable tableId="t2"><thead><tr>{["Request","Name","Phone","Address","Package","IP","Location","Status","Time"].map(k=><th key={k}>{t(k)}</th>)}</tr></thead><tbody>{d.webRequests.map(r=><tr key={r.request_number}>{[r.request_number,r.applicant_name,r.phone,r.address,r.package_name,r.ip_address,r.latitude!=null&&r.longitude!=null?<a href={"https://www.google.com/maps?q="+r.latitude+","+r.longitude} target="_blank" rel="noopener noreferrer">{r.latitude}, {r.longitude}</a>:null,t(cap(r.status)),timestamp(r.created_at)].map((v,i)=><td key={i}>{v??"—"}</td>)}</tr>)}</tbody></StudioTable></div></details>
  </main>;
}
