import {useState,type FormEvent} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
type Staff={id:number;name:string;department:string|null};
type Member={staff_id:number;staff_name:string};
export type KioskPins={required:boolean;staff:number[]};
export function AttendanceKioskAdmin({name,uid,staff,members,registration,pins,busy,act}:{name:string;uid:string;staff:Staff[];members:Member[];registration:{enabled:number;expires_at_ms:number}|null;pins:KioskPins|null;busy:boolean;act:(body:Record<string,unknown>)=>Promise<void>}){
 const {language}=useUiLanguage(),bn=language==="bn",L=(en:string,bangla:string)=>bn?bangla:en;
 const [adding,setAdding]=useState(0),[editing,setEditing]=useState(0),[pin,setPin]=useState("");
 const active=Boolean(registration?.enabled&&registration.expires_at_ms>Date.now()),withPin=new Set(pins?.staff);
 const savePin=(event:FormEvent)=>{event.preventDefault();const secret=pin,id=editing;setPin("");setEditing(0);void act({operation:"kiosk_pin_set",staff_id:id,pin:secret});};
 return <div className="kiosk-admin">
  <section><header><h2>{L("Shared attendance kiosk","শেয়ার্ড হাজিরা কিয়স্ক")}</h2><span data-state={active?"on":"off"}>{active?L("Registered until ","নিবন্ধিত, মেয়াদ ")+new Date(registration!.expires_at_ms).toLocaleDateString(bn?"bn-BD":"en-GB"):L("Not registered","নিবন্ধিত নয়")}</span></header>
   <p>{name} · {uid}</p>
   <p>{L("Open this page on the shared office browser and register it. Employees then choose their name or enter a PIN on the kiosk screen; no ERP sign-in is needed. Selfie and office location are still verified.","অফিসের শেয়ার্ড ব্রাউজারে এই পেজটি খুলে নিবন্ধন করুন। এরপর কর্মীরা কিয়স্ক স্ক্রিনে নিজের নাম বেছে বা PIN দিয়ে হাজিরা দেবেন, ERP-তে লগইন লাগবে না। সেলফি ও অফিসের লোকেশন আগের মতোই যাচাই হবে।")}</p>
   <div className="kiosk-admin-actions"><button type="button" className="btn-3d" data-variant="plum" disabled={busy||!members.length} onClick={()=>void act({operation:"kiosk_bind"})}>{L("Register this browser","এই ব্রাউজার নিবন্ধন করুন")}</button>
    <a className="btn-3d" href="/attendance/kiosk">{L("Open kiosk screen","কিয়স্ক স্ক্রিন খুলুন")}</a>
    <button type="button" className="btn-3d" data-variant="danger" disabled={busy||!registration?.enabled} onClick={()=>void act({operation:"kiosk_disable"})}>{L("Disable kiosk","কিয়স্ক বন্ধ করুন")}</button></div>
   <small>{L("Registering a new browser signs out the previous one.","নতুন ব্রাউজার নিবন্ধন করলে আগেরটির নিবন্ধন বাতিল হবে।")}</small></section>
  <section><header><h2>{L("Kiosk access list","কিয়স্ক অনুমতি তালিকা")}</h2>{pins?<label className="kiosk-admin-switch"><input type="checkbox" role="switch" checked={pins.required} disabled={busy} onChange={e=>void act({operation:"kiosk_pin_require",required:e.target.checked})}/>{L("PIN required for everyone","সবার জন্য PIN বাধ্যতামূলক")}</label>:null}</header>
   {!pins?<p role="status">{L("PIN sign-in becomes available after the kiosk PIN database update is applied.","কিয়স্ক PIN-এর ডাটাবেস আপডেট প্রয়োগ হলে PIN সুবিধা চালু হবে।")}</p>:null}
   <form onSubmit={e=>{e.preventDefault();if(adding){void act({operation:"kiosk_allow",staff_id:adding});setAdding(0);}}}><label>{L("Add employee","কর্মী যোগ করুন")}<select value={adding} onChange={e=>setAdding(Number(e.target.value))}><option value={0}>{L("Choose employee","কর্মী বেছে নিন")}</option>{staff.filter(s=>!members.some(m=>m.staff_id===s.id)).map(s=><option value={s.id} key={s.id}>{s.name} · #{s.id}</option>)}</select></label><button type="submit" className="btn-3d" data-variant="success" disabled={busy||!adding}>{L("Add","যোগ করুন")}</button></form>
   <ul>{members.map(m=><li key={m.staff_id}><div><strong>{m.staff_name}</strong><small>#{m.staff_id}{pins?" · "+(withPin.has(m.staff_id)?L("PIN set","PIN আছে"):L("No PIN","PIN নেই")):""}</small></div>
    {editing===m.staff_id?<form onSubmit={savePin}><label>{L("New PIN (4–8 digits)","নতুন PIN (৪–৮ সংখ্যা)")}<input type="password" inputMode="numeric" autoComplete="new-password" name="new-kiosk-pin" minLength={4} maxLength={8} pattern="[0-9]{4,8}" required autoFocus value={pin} onChange={e=>setPin(e.target.value.replace(/\D/g,""))}/></label><button type="submit" className="btn-3d" data-variant="plum" disabled={busy||pin.length<4}>{L("Save PIN","PIN সংরক্ষণ")}</button><button type="button" className="btn-3d" data-variant="plain" onClick={()=>{setEditing(0);setPin("");}}>{L("Cancel","বাতিল")}</button></form>
    :<div className="kiosk-admin-actions">{pins?<><button type="button" className="btn-3d" disabled={busy} onClick={()=>{setPin("");setEditing(m.staff_id);}}>{withPin.has(m.staff_id)?L("Reset PIN","PIN বদলান"):L("Set PIN","PIN দিন")}</button>{withPin.has(m.staff_id)?<button type="button" className="btn-3d" data-variant="plain" disabled={busy} onClick={()=>void act({operation:"kiosk_pin_clear",staff_id:m.staff_id})}>{L("Clear PIN","PIN মুছুন")}</button>:null}</>:null}
     <button type="button" className="btn-3d" data-variant="danger" disabled={busy} onClick={()=>void act({operation:"kiosk_remove",staff_id:m.staff_id})}>{L("Remove","সরান")}</button></div>}</li>)}</ul>
   {!members.length?<p role="status">{L("No employee is authorized yet.","এখনো কোনো কর্মীকে অনুমতি দেওয়া হয়নি।")}</p>:null}</section>
 </div>;
}
