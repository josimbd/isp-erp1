import {useEffect,useState,type FormEvent} from "react";
import {PublicAuthFrame} from "../components/PublicAuthFrame";
import {useUiLanguage} from "../lib/use-ui-language";

type Answer={success?:boolean;error?:string;message?:string;request_id?:string};
const bangla:Record<string,string>={
 "Enter your user ID, mobile number or email.":"ইউজার আইডি, মোবাইল নম্বর বা ইমেইল দিন।",
 "Self-service recovery is not switched on yet. Please contact your ISP office.":"নিজে পাসওয়ার্ড রিসেট করার ব্যবস্থা এখনো চালু হয়নি। আপনার ISP অফিসে যোগাযোগ করুন।",
 "Too many requests. Try again after 15 minutes.":"অনেকবার চেষ্টা হয়েছে। ১৫ মিনিট পর আবার চেষ্টা করুন।",
 "If the details match an account, a 6-digit code is on its way to its registered email, mobile or Telegram.":"তথ্য মিললে নিবন্ধিত ইমেইল, মোবাইল বা টেলিগ্রামে ৬ সংখ্যার কোড যাচ্ছে।",
 "If the details match an account, its login ID is on its way to you.":"তথ্য মিললে আপনার লগইন আইডি পাঠানো হচ্ছে।",
 "Use a password of at least 12 characters.":"অন্তত ১২ অক্ষরের পাসওয়ার্ড দিন।",
 "This code is wrong or has expired. Check it, or request a new one.":"কোড ভুল বা মেয়াদ শেষ। আবার দেখুন, না হলে নতুন কোড নিন।",
 "Password updated. Please sign in again.":"পাসওয়ার্ড বদলানো হয়েছে। আবার লগইন করুন।",
 "Passwords do not match.":"দুটি পাসওয়ার্ড মেলেনি।","Could not connect. Please try again.":"সংযোগ হয়নি। আবার চেষ্টা করুন।"
};
export default function ForgotPasswordPage(){
 const {language,t}=useUiLanguage(),bn=language==="bn",l=(en:string,b:string)=>bn?b:en;
 const [purpose,setPurpose]=useState<"password"|"login_id">("password"),[identity,setIdentity]=useState(""),[requestId,setRequestId]=useState("");
 const [code,setCode]=useState(""),[password,setPassword]=useState(""),[confirm,setConfirm]=useState(""),[busy,setBusy]=useState(false);
 const [notice,setNotice]=useState<{text:string;error:boolean}|null>(null),[ways,setWays]=useState<{sms:boolean;email:boolean;telegram:boolean}|null>(null);
 useEffect(()=>{void fetch("/api/password-reset/request",{cache:"no-store"}).then(async r=>{if(r.ok)setWays(await r.json() as {sms:boolean;email:boolean;telegram:boolean});}).catch(()=>{});},[]);
 const step=requestId?"code":"ask",off=!!ways&&!ways.sms&&!ways.email&&!ways.telegram;
 const shown=(text:string)=>bn?bangla[text]??t(text):text;
 async function submit(event:FormEvent){
  event.preventDefault();if(busy)return;
  if(step==="code"&&password!==confirm){setNotice({text:"Passwords do not match.",error:true});return;}
  setBusy(true);setNotice(null);
  try{
   const response=await fetch(step==="code"?"/api/password-reset/complete":"/api/password-reset/request",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},
    body:JSON.stringify(step==="code"?{request_id:requestId,code,password}:{purpose,identity})});
   const answer=await response.json() as Answer,ok=response.ok&&!!answer.success;
   setNotice({text:answer.message||answer.error||"Could not connect. Please try again.",error:!ok});
   if(ok&&step==="code")window.setTimeout(()=>window.location.assign("/login"),1500);
   else if(ok&&answer.request_id)setRequestId(answer.request_id);
  }catch{setNotice({text:"Could not connect. Please try again.",error:true});}finally{setBusy(false);}
 }
 return <PublicAuthFrame styleKey="password-recovery" title={step==="code"?l("Set a new password","নতুন পাসওয়ার্ড দিন"):l("Recover your account","অ্যাকাউন্ট পুনরুদ্ধার")}>
  <form method="post" action="/api/password-reset/request" onSubmit={submit}>
   {step==="ask"&&<>
    <div className="recovery-channels" role="group" aria-label={l("What did you forget?","কী ভুলে গেছেন?")}>
     <button type="button" aria-pressed={purpose==="password"} onClick={()=>{setPurpose("password");setNotice(null);}}>{l("Forgot password","পাসওয়ার্ড ভুলে গেছি")}</button>
     <button type="button" aria-pressed={purpose==="login_id"} onClick={()=>{setPurpose("login_id");setNotice(null);}}>{l("Forgot user ID","ইউজার আইডি ভুলে গেছি")}</button>
    </div>
    <label htmlFor="recovery-identity">{purpose==="password"?l("User ID, mobile number or email","ইউজার আইডি, মোবাইল নম্বর বা ইমেইল"):l("Registered mobile number or email","নিবন্ধিত মোবাইল নম্বর বা ইমেইল")}</label>
    <input id="recovery-identity" required autoComplete="username" maxLength={254} value={identity} onChange={e=>setIdentity(e.target.value)}/>
    {off&&<p className="entry-message" role="status">{shown("Self-service recovery is not switched on yet. Please contact your ISP office.")}</p>}
   </>}
   {step==="code"&&<>
    <label htmlFor="recovery-code">{l("6-digit code","৬ সংখ্যার কোড")}</label><input id="recovery-code" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={e=>setCode(e.target.value)}/>
    <label htmlFor="recovery-password">{l("New password (at least 12 characters)","নতুন পাসওয়ার্ড (অন্তত ১২ অক্ষর)")}</label><input id="recovery-password" required type="password" autoComplete="new-password" minLength={12} maxLength={256} value={password} onChange={e=>setPassword(e.target.value)}/>
    <label htmlFor="recovery-confirm">{l("Confirm password","পাসওয়ার্ড আবার দিন")}</label><input id="recovery-confirm" required type="password" autoComplete="new-password" minLength={12} maxLength={256} value={confirm} onChange={e=>setConfirm(e.target.value)}/>
   </>}
   {notice&&<p className={"entry-message"+(notice.error?" error":"")} role={notice.error?"alert":"status"}>{shown(notice.text)}</p>}
   <button type="submit" disabled={busy||step==="ask"&&off} className="entry-submit">{busy?t("Please wait…"):step==="code"?l("Save password","পাসওয়ার্ড সংরক্ষণ"):purpose==="password"?l("Send code","কোড পাঠান"):l("Send my user ID","আমার ইউজার আইডি পাঠান")}</button>
   {step==="code"&&<button type="button" className="entry-return" onClick={()=>{setRequestId("");setCode("");setNotice(null);}}>{l("No code? Try again","কোড পাননি? আবার চেষ্টা করুন")}</button>}
  </form>
  <a className="entry-return" href="/login">{l("← Back to sign in","← লগইনে ফিরুন")}</a>
 </PublicAuthFrame>;
}
