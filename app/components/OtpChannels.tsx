import {useEffect,useRef,useState} from "react";

const kinds=[
 {kind:"email",title:["Email (Resend)","ইমেইল (Resend)"],fields:[["apiKey","API key","password"],["from","Sender address","text"]]},
 {kind:"whatsapp",title:["WhatsApp (Cloud API)","WhatsApp (Cloud API)"],fields:[["token","Access token","password"],["phoneId","Phone number ID","text"],["template","Code template name","text"]]},
 {kind:"sms",title:["SMS gateway","SMS gateway"],fields:[["url","HTTPS address","url"],["token","Token","password"]]},
 {kind:"telegram",title:["Telegram bot (free)","Telegram bot (ফ্রি)"],fields:[["botToken","Bot token","password"],["botName","Bot username","text"]]}
] as const;
type Saved=Record<string,boolean>;
type ManagedEmail={enabled:boolean;resendOn:boolean;cloudflareOn:boolean;dailyCap:number;resendReady:boolean;cloudflareReady:boolean;revision:number;senderName:string;valid?:boolean};
type ChannelState={ready:boolean;saved:Saved;managedEmail?:ManagedEmail;legacyEmailAllowed?:boolean};
type ManagedDraft=Pick<ManagedEmail,"enabled"|"resendOn"|"cloudflareOn"|"revision"|"senderName">&{dailyCap:string};
type ChannelReply=Partial<ChannelState>&{error?:string};
const senderNameValid=(value:string)=>value.length<=100&&/^[\p{L}\p{N}\p{M} .&'()_-]*$/u.test(value.trim());
const dailyCapValid=(value:number)=>Number.isInteger(value)&&value>=1&&value<=40;
const draftFrom=(value:ManagedEmail):ManagedDraft=>({enabled:value.enabled,resendOn:value.resendOn,cloudflareOn:value.cloudflareOn,dailyCap:String(value.dailyCap),revision:value.revision,senderName:value.senderName});
function validManaged(value:ManagedEmail|undefined):value is ManagedEmail{
 return !!value&&[value.enabled,value.resendOn,value.cloudflareOn,value.resendReady,value.cloudflareReady].every(v=>typeof v==="boolean")&&dailyCapValid(value.dailyCap)&&typeof value.senderName==="string"&&senderNameValid(value.senderName)&&Number.isSafeInteger(value.revision)&&value.revision>=0;
}

/** Channels for one-time codes. Saved values are never shown again. */
export function OtpChannels({bn}:{bn:boolean}){
 const t=(en:string,value:string)=>bn?value:en;
 const [state,setState]=useState<ChannelState|null>(null),[note,setNote]=useState(""),[busy,setBusy]=useState(false);
 const [managedDraft,setManagedDraft]=useState<ManagedDraft|null>(null),[reloadRequired,setReloadRequired]=useState(false);
 const inFlight=useRef(false);
 function accept(reply:ChannelState){
  // The server publishes managedEmail only to authorized owners. An invalid
  // managed reply is not permission to reveal the legacy email form.
  if(reply.managedEmail!==undefined&&!validManaged(reply.managedEmail))throw new Error("Invalid managed email state");
  setState(reply);setManagedDraft(reply.managedEmail?draftFrom(reply.managedEmail):null);setReloadRequired(false);
 }
 useEffect(()=>{let active=true;fetch("/api/otp-channels",{credentials:"same-origin"}).then(async r=>{if(r.ok){const value=await r.json() as ChannelState;if(active)accept(value);}}).catch(()=>{});return ()=>{active=false;};},[]);
 async function send(kind:string,values:Record<string,string>|null,form?:HTMLFormElement){
  if(inFlight.current)return;
  inFlight.current=true;setBusy(true);setNote("");
  try{
   const r=await fetch("/api/otp-channels",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({kind,values})});
   const answer=await r.json() as ChannelReply;
   if(r.ok&&answer.saved){accept({ready:answer.ready===true,saved:answer.saved,legacyEmailAllowed:answer.legacyEmailAllowed,managedEmail:answer.managedEmail});form?.reset();setNote(t("Saved.","সংরক্ষণ হয়েছে।"));}
   else setNote(t(answer.error??"Could not save.","সংরক্ষণ হয়নি। মানগুলো দেখুন।"));
  }catch{setNote(t("Could not connect.","সংযোগ হয়নি।"));}finally{inFlight.current=false;setBusy(false);}
 }
 const managed=state?.managedEmail;
 const cap=Number(managedDraft?.dailyCap);
 const validDraft=!!managedDraft&&!!managed&&managed.valid!==false&&senderNameValid(managedDraft.senderName)&&dailyCapValid(cap)&&(!managedDraft.enabled||(
  (managedDraft.resendOn||managedDraft.cloudflareOn)&&(!managedDraft.resendOn||managed.resendReady)&&(!managedDraft.cloudflareOn||managed.cloudflareReady)
 ));
 const invalidPolicy=managed?.valid===false;
 const dirty=!!managedDraft&&!!managed&&(managedDraft.enabled!==managed.enabled||managedDraft.resendOn!==managed.resendOn||managedDraft.cloudflareOn!==managed.cloudflareOn||cap!==managed.dailyCap||managedDraft.senderName.trim()!==managed.senderName);
 async function saveManaged(){
  if(inFlight.current||!managedDraft||!validDraft||!dirty||reloadRequired)return;
  inFlight.current=true;setBusy(true);setNote("");
  try{
   const {enabled,resendOn,cloudflareOn,revision,senderName}=managedDraft;
   const r=await fetch("/api/otp-channels",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({kind:"managed_email",values:{enabled,resendOn,cloudflareOn,dailyCap:cap,revision,senderName:senderName.trim()}})});
   const answer=await r.json() as ChannelReply;
   if(r.ok&&answer.saved&&validManaged(answer.managedEmail)){
    accept({...state!,...answer,saved:answer.saved,managedEmail:answer.managedEmail});setNote(t("Email settings saved.","ইমেইল সেটিংস সংরক্ষণ হয়েছে।"));
   }else{
    setReloadRequired(true);setNote(t("Email settings could not be confirmed. Reload the current settings before trying again.","ইমেইল সেটিংস নিশ্চিত করা যায়নি। আবার চেষ্টা করার আগে বর্তমান সেটিংস দেখুন।"));
   }
  }catch{setReloadRequired(true);setNote(t("Could not confirm the save. Reload the current settings before trying again.","সংরক্ষণ নিশ্চিত করা যায়নি। আবার চেষ্টা করার আগে বর্তমান সেটিংস দেখুন।"));}
  finally{inFlight.current=false;setBusy(false);}
 }
 async function reloadManaged(){
  if(inFlight.current)return;
  inFlight.current=true;setBusy(true);setNote("");
  try{
   const r=await fetch("/api/otp-channels",{credentials:"same-origin"});
   if(!r.ok)throw new Error("Unavailable");
   accept(await r.json() as ChannelState);setNote(t("Current settings loaded.","বর্তমান সেটিংস লোড হয়েছে।"));
  }catch{setNote(t("Could not load the current settings.","বর্তমান সেটিংস লোড হয়নি।"));}finally{inFlight.current=false;setBusy(false);}
 }
 if(!state)return null;
 const showLegacyEmail=state.legacyEmailAllowed!==false&&!managed;
 const toggleStyle={width:20,height:20,minHeight:20,margin:0,padding:0,accentColor:"var(--jos-logo-cyan)"};
 return <section className="otp-channels">
  <h3>{t("Where verification codes are sent from","যাচাই কোড (OTP) কোথা থেকে যাবে")}</h3>
  <p>{managed?t("Manage email delivery here. Other channels keep their own settings.","এখান থেকে ইমেইল পাঠানো নিয়ন্ত্রণ করুন। অন্য মাধ্যমের সেটিংস আলাদা থাকবে।"):t("Add your own channels. Without them the main default is used, for codes only.","নিজের মাধ্যম যোগ করুন। না দিলে main-এর ডিফল্ট থেকে শুধু কোড যাবে।")}</p>
  {managed&&managedDraft&&<details open data-section-key="otp-managed-email">
   <summary>{t("Email Settings","ইমেইল সেটিংস")} — {managed.enabled?"ON":"OFF"}</summary>
   <p>{t("Changes take effect only after saving. Provider availability does not confirm email delivery.","সংরক্ষণের পর পরিবর্তন কার্যকর হবে। প্রোভাইডার প্রস্তুত থাকলেও ইমেইল পৌঁছানোর নিশ্চয়তা নয়।")}</p>
   {invalidPolicy&&<p role="alert">{t("Email settings are unavailable. Reload before using them.","ইমেইল সেটিংস পাওয়া যাচ্ছে না। ব্যবহারের আগে রিলোড করুন।")}</p>}
   <form onSubmit={event=>{event.preventDefault();void saveManaged();}}>
    <label style={{display:"flex",alignItems:"center",gap:8}}><input type="checkbox" style={toggleStyle} checked={managedDraft.enabled} disabled={busy||reloadRequired||invalidPolicy} onChange={e=>setManagedDraft(old=>old?{...old,enabled:e.target.checked}:old)}/><span>{t("Email sending","ইমেইল পাঠানো")} — {managedDraft.enabled?"ON":"OFF"}</span></label>
    {([{key:"resendOn",name:"Resend",ready:managed.resendReady},{key:"cloudflareOn",name:"Cloudflare",ready:managed.cloudflareReady}] as const).map(provider=><div key={provider.key} style={{flex:"1 1 220px",minWidth:0,display:"grid",gap:4}}>
     <label style={{display:"flex",alignItems:"center",gap:8}}><input type="checkbox" style={toggleStyle} checked={managedDraft[provider.key]} disabled={busy||reloadRequired||invalidPolicy||(!provider.ready&&!managedDraft[provider.key])} onChange={e=>setManagedDraft(old=>old?{...old,[provider.key]:e.target.checked}:old)}/><span>{provider.name} — {managedDraft[provider.key]?"ON":"OFF"}</span></label>
     <p>{provider.ready?t("Configuration available","কনফিগারেশন প্রস্তুত"):t("Configuration unavailable","কনফিগারেশন প্রস্তুত নয়")}</p>
     {provider.key==="cloudflareOn"&&<p>{t("Verified destination addresses only.","শুধু যাচাইকৃত গন্তব্য ইমেইল ঠিকানা।")}</p>}
    </div>)}
    <label>{t("From display name","প্রেরকের নাম (From)")}<input type="text" maxLength={100} value={managedDraft.senderName} disabled={busy||reloadRequired||invalidPolicy} onChange={e=>setManagedDraft(old=>old?{...old,senderName:e.target.value}:old)}/><small>{t("The verified sender address stays unchanged.","যাচাইকৃত প্রেরকের ইমেইল ঠিকানা অপরিবর্তিত থাকবে।")}</small></label>
    <label>{t("Daily email limit (1–40)","দৈনিক ইমেইল সীমা (১–৪০)")}<input type="number" min={1} max={40} step={1} required value={managedDraft.dailyCap} disabled={busy||reloadRequired||invalidPolicy} onChange={e=>setManagedDraft(old=>old?{...old,dailyCap:e.target.value}:old)}/></label>
    <button type="submit" disabled={busy||reloadRequired||!validDraft||!dirty}>{t("Save","সংরক্ষণ")}</button>
    {(reloadRequired||invalidPolicy)&&<button type="button" disabled={busy} onClick={()=>void reloadManaged()}>{t("Reload current settings","বর্তমান সেটিংস দেখুন")}</button>}
   </form>
   {!validDraft&&managedDraft.enabled&&<p role="status">{t("Check the provider, display name and a limit from 1 to 40.","প্রোভাইডার, প্রেরকের নাম ও ১ থেকে ৪০-এর মধ্যে সীমা যাচাই করুন।")}</p>}
  </details>}
  {!state.ready&&<p role="alert">{t("Secure storage is not set up on this installation yet.","এই ইনস্টলেশনে নিরাপদ স্টোরেজ এখনো সেট করা হয়নি।")}</p>}
  {kinds.filter(item=>item.kind!=="email"||showLegacyEmail).map(item=><details key={item.kind}><summary>{t(item.title[0],item.title[1])} — {state.saved[item.kind]?t("Added","যোগ করা আছে"):t("Default","ডিফল্ট")}</summary>
   <form onSubmit={event=>{event.preventDefault();const form=event.currentTarget;void send(item.kind,Object.fromEntries(new FormData(form)) as Record<string,string>,form);}}>
    {item.fields.map(([name,label,type])=><label key={name}>{label}<input name={name} type={type} required autoComplete="off" disabled={busy||!state.ready}/></label>)}
    <button type="submit" disabled={busy||!state.ready}>{t("Save","সংরক্ষণ")}</button>
    {state.saved[item.kind]&&<button type="button" disabled={busy} onClick={()=>void send(item.kind,null)}>{t("Remove","মুছুন")}</button>}
   </form>
  </details>)}
  {note&&<p role="status">{note}</p>}
 </section>;
}
