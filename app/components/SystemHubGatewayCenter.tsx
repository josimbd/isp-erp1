import {useMemo,useState} from "react";
import {Link} from "react-router";
import type {GatewayCenter,GatewayRow} from "../lib/system-hub-gateways.server";

/** Owner view of every payment and SMS gateway of this installation.
 * The data is already redacted on the server. Mode switches and test runs open
 * the module that owns the gateway, so its own permission and safety checks apply. */
export function SystemHubGatewayCenter({data,bn,busy,onRefresh}:{data:GatewayCenter;bn:boolean;busy:boolean;onRefresh:()=>void}){
 const tr=(en:string,bangla:string)=>bn?bangla:en;
 const [filter,setFilter]=useState(""),[notice,setNotice]=useState("");
 const when=(v:string|null)=>v?new Date(v).toLocaleString(bn?"bn-BD":"en-GB"):"—";
 const modeTone=(mode:string)=>mode.startsWith("Live")||mode==="On"?"is-live":mode==="Sandbox"||mode==="Review only"?"is-test":"is-off";
 const modeText=(mode:string)=>({"Live":tr("Live","লাইভ"),"Live (customers off)":tr("Live (customers off)","লাইভ (গ্রাহকের জন্য বন্ধ)"),"Sandbox":tr("Sandbox","স্যান্ডবক্স"),"Off":tr("Off","বন্ধ"),"On":tr("On","চালু"),"Not set":tr("Not set","সেট করা নেই"),"Review only":tr("Review only","শুধু যাচাই")} as Record<string,string>)[mode]??mode;
 const setupText=(s:string)=>({"Live merchant verified":tr("Live merchant verified","লাইভ মার্চেন্ট যাচাই হয়েছে"),"Saved, not verified":tr("Saved, not verified","সেভ আছে, যাচাই হয়নি"),"Not set up":tr("Not set up","সেটআপ হয়নি"),"Saved":tr("Saved","সেভ আছে")} as Record<string,string>)[s]??s;
 const gateways=useMemo(()=>[...new Set(data.errors.map(e=>e.gateway))].sort(),[data.errors]);
 const errors=filter?data.errors.filter(e=>e.gateway===filter):data.errors;
 const missing=data.serverSettings.filter(s=>!s.present);

 // Plain-text report for sharing. Every field is already redacted server-side.
 const report=()=>[
  "Gateway Center report · "+data.generatedAt,
  "",
  ...data.rows.map(r=>[r.label,r.mode,r.setup,"last: "+(r.lastResult??"-")+" @ "+(r.lastActivity??"-"),"errors 7d: "+(r.errors7d??"-"),"held: "+(r.held??"-")].join(" | ")),
  "",
  "Errors (newest first):",
  ...(errors.length?errors.map(e=>[e.at,e.gateway,e.environment,e.operation,e.code,e.http??""].join(" | ")):["none"]),
  "",
  "Server settings missing: "+(missing.length?missing.map(s=>s.name).join(", "):"none"),
 ].join("\n");
 async function copy(){
  try{await navigator.clipboard.writeText(report());setNotice(tr("Report copied. Paste it where you want to share it.","রিপোর্ট কপি হয়েছে। যেখানে শেয়ার করবেন সেখানে পেস্ট করুন।"));}
  catch{setNotice(tr("Copy is blocked in this browser. Use Download instead.","এই ব্রাউজারে কপি বন্ধ। Download ব্যবহার করুন।"));}
 }
 function download(){
  const url=URL.createObjectURL(new Blob([report()],{type:"text/plain;charset=utf-8"}));
  const a=document.createElement("a");a.href=url;a.download="gateway-report-"+data.generatedAt.slice(0,10)+".txt";a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 const row=(r:GatewayRow)=><tr key={r.id}>
  <th scope="row">{r.label}</th>
  <td><span className={"hub-gw-mode "+modeTone(r.mode)}>{modeText(r.mode)}</span></td>
  <td>{setupText(r.setup)}</td>
  <td>{r.lastResult??"—"}<br/><small>{when(r.lastActivity)}</small></td>
  <td className={r.errors7d?"hub-gw-bad":undefined}>{r.errors7d??"—"}</td>
  <td>{r.held??"—"}</td>
  <td>{r.manage?<Link className="hub-3d" to={r.manage}>{tr("Tests & mode","টেস্ট ও মোড")}</Link>:"—"}</td>
 </tr>;
 const table=(group:"payment"|"sms",caption:string)=>{
  const list=data.rows.filter(r=>r.group===group);
  return <div className="hub-table-wrap"><table className="hub-table hub-gw-table"><caption>{caption}</caption>
   <thead><tr><th scope="col">{tr("Gateway","গেটওয়ে")}</th><th scope="col">{tr("Mode","মোড")}</th><th scope="col">{tr("Setup","সেটআপ")}</th><th scope="col">{tr("Last test or call","শেষ টেস্ট বা কল")}</th><th scope="col">{tr("Errors (7 days)","এরর (৭ দিন)")}</th><th scope="col">{tr("Held orders","আটকে থাকা অর্ডার")}</th><th scope="col"><span className="sr-only">{tr("Open","খুলুন")}</span></th></tr></thead>
   <tbody>{list.length?list.map(row):<tr><td colSpan={7}>{group==="sms"?tr("No SMS gateway is saved yet.","এখনো কোনো SMS গেটওয়ে সেভ করা নেই।"):"—"}</td></tr>}</tbody></table></div>;
 };
 return <section className="hub-gw" aria-label={tr("Gateway Center","গেটওয়ে সেন্টার")}>
  <p>{tr("Each gateway's mode switch and test runner opens in its own module, with that module's permission and safety checks. No credential is shown here.","প্রতিটা গেটওয়ের মোড বদল ও টেস্ট তার নিজের মডিউলে খোলে, সেই মডিউলের অনুমতি ও নিরাপত্তা যাচাই মেনে। এখানে কোনো পাসওয়ার্ড বা কী দেখানো হয় না।")}</p>
  <div className="hub-gw-actions">
   <Link className="hub-3d" to="/system-hub?section=gateways#resend">{tr("Resend & OTP channels","Resend ও OTP চ্যানেল")}</Link>
   <button type="button" className="hub-3d" disabled={busy} onClick={onRefresh}>{tr("Refresh","রিফ্রেশ")}</button>
   <button type="button" className="hub-3d" onClick={()=>void copy()}>{tr("Copy report","রিপোর্ট কপি")}</button>
   <button type="button" className="hub-3d" onClick={download}>{tr("Download report","রিপোর্ট ডাউনলোড")}</button>
   <button type="button" className="hub-3d" onClick={()=>window.print()}>{tr("Print / save PDF","প্রিন্ট / PDF")}</button>
  </div>
  {notice&&<p className="hub-notice" role="status">{notice}</p>}
  {table("payment",tr("Payment gateways","পেমেন্ট গেটওয়ে"))}
  {table("sms",tr("SMS gateways","SMS গেটওয়ে"))}
  <h3>{tr("Error log (last 7 days)","এরর লগ (শেষ ৭ দিন)")}</h3>
  <label className="hub-gw-filter">{tr("Gateway","গেটওয়ে")} <select value={filter} onChange={e=>setFilter(e.target.value)}><option value="">{tr("All","সব")}</option>{gateways.map(g=><option key={g} value={g}>{g}</option>)}</select></label>
  {errors.length?<div className="hub-table-wrap"><table className="hub-table"><thead><tr><th scope="col">{tr("Time","সময়")}</th><th scope="col">{tr("Gateway","গেটওয়ে")}</th><th scope="col">{tr("Mode","মোড")}</th><th scope="col">{tr("Step","ধাপ")}</th><th scope="col">{tr("Code","কোড")}</th><th scope="col">HTTP</th></tr></thead>
   <tbody>{errors.map((e,i)=><tr key={i}><td>{when(e.at)}</td><td>{e.gateway}</td><td>{modeText(e.environment)}</td><td>{e.operation}</td><td><code>{e.code}</code></td><td>{e.http??"—"}</td></tr>)}</tbody></table></div>
   :<p>{tr("No errors in the last 7 days.","শেষ ৭ দিনে কোনো এরর নেই।")}</p>}
  <h3>{tr("Server settings","সার্ভার সেটিং")}</h3>
  <p>{tr("Only whether each setting exists is shown. Missing ones are added in Cloudflare by the owner.","শুধু সেটিং আছে কি না দেখানো হয়। যেগুলো নেই, মালিক Cloudflare-এ যোগ করেন।")}</p>
  <ul className="hub-gw-settings">{data.serverSettings.map(s=><li key={s.name} className={s.present?"is-ok":"is-missing"}><code>{s.name}</code> · {s.purpose} · {s.present?tr("Present","আছে"):tr("Missing","নেই")}</li>)}</ul>
 </section>;
}
