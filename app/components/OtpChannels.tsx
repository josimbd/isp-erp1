import {useEffect,useState} from "react";

const kinds=[
 {kind:"email",title:["Email (Resend)","ইমেইল (Resend)"],fields:[["apiKey","API key","password"],["from","Sender address","text"]]},
 {kind:"whatsapp",title:["WhatsApp (Cloud API)","WhatsApp (Cloud API)"],fields:[["token","Access token","password"],["phoneId","Phone number ID","text"],["template","Code template name","text"]]},
 {kind:"sms",title:["SMS gateway","SMS gateway"],fields:[["url","HTTPS address","url"],["token","Token","password"]]},
 {kind:"telegram",title:["Telegram bot (free)","Telegram bot (ফ্রি)"],fields:[["botToken","Bot token","password"],["botName","Bot username","text"]]}
] as const;
type Saved=Record<string,boolean>;

/** Channels for one-time codes. Saved values are never shown again. */
export function OtpChannels({bn}:{bn:boolean}){
 const t=(en:string,value:string)=>bn?value:en;
 const [state,setState]=useState<{ready:boolean;saved:Saved}|null>(null),[note,setNote]=useState(""),[busy,setBusy]=useState(false);
 useEffect(()=>{fetch("/api/otp-channels",{credentials:"same-origin"}).then(async r=>{if(!r.ok){setNote(t("Could not load OTP settings.","OTP সেটিংস লোড হয়নি।"));return;}setState(await r.json() as {ready:boolean;saved:Saved});}).catch(()=>setNote(t("Could not connect.","সংযোগ হয়নি।")));},[]);
 async function send(kind:string,values:Record<string,string>|null,form?:HTMLFormElement){
  setBusy(true);setNote("");
  try{
   const r=await fetch("/api/otp-channels",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({kind,values})});
   const answer=await r.json() as {saved?:Saved;error?:string};
   if(answer.saved){setState({ready:true,saved:answer.saved});form?.reset();setNote(t("Saved.","সংরক্ষণ হয়েছে।"));}
   else setNote(t(answer.error??"Could not save.","সংরক্ষণ হয়নি। মানগুলো দেখুন।"));
  }catch{setNote(t("Could not connect.","সংযোগ হয়নি।"));}finally{setBusy(false);}
 }
 if(!state)return note?<p role="alert">{note}</p>:null;
 return <section className="otp-channels">
  <h3>{t("Where verification codes are sent from","যাচাই কোড (OTP) কোথা থেকে যাবে")}</h3>
  <p>{t("Add your own channels. Without them the main default is used, for codes only.","নিজের মাধ্যম যোগ করুন। না দিলে main-এর ডিফল্ট থেকে শুধু কোড যাবে।")}</p>
  {!state.ready&&<p role="alert">{t("Secure storage is not set up on this installation yet.","এই ইনস্টলেশনে নিরাপদ স্টোরেজ এখনো সেট করা হয়নি।")}</p>}
  {kinds.map(item=><details key={item.kind} id={item.kind==="email"?"resend":undefined} open={item.kind==="email"&&window.location.hash==="#resend"?true:undefined}><summary>{t(item.title[0],item.title[1])} — {state.saved[item.kind]?t("Added","যোগ করা আছে"):t("Default","ডিফল্ট")}</summary>
   <form onSubmit={event=>{event.preventDefault();const form=event.currentTarget;void send(item.kind,Object.fromEntries(new FormData(form)) as Record<string,string>,form);}}>
    {state.saved[item.kind]&&<p>{t("Enter the new key or token. Blank non-secret fields retain their saved values.","নতুন কী বা টোকেন দিন। অন্য ঘর খালি রাখলে আগের মান থাকবে।")}</p>}
    {item.fields.map(([name,label,type])=><label key={name}>{label}<input name={name} type={type} required={type==="password"||!state.saved[item.kind]} autoComplete="off" disabled={!state.ready}/></label>)}
    <button type="submit" disabled={busy||!state.ready}>{state.saved[item.kind]?t("Update credentials","কী বা টোকেন বদলান"):t("Save","সংরক্ষণ")}</button>
    {state.saved[item.kind]&&<button type="button" disabled={busy} onClick={()=>{if(window.confirm(t("Remove saved settings for ","সেভ করা সেটিংস মুছবেন? ")+item.title[bn?1:0]))void send(item.kind,null);}}>{t("Remove","মুছুন")}</button>}
   </form>
  </details>)}
  {note&&<p role="status">{note}</p>}
 </section>;
}
