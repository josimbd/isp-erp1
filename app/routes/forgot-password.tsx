import {PublicAuthFrame} from "../components/PublicAuthFrame";
import {useState} from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import {useSearchParams} from "react-router";
export default function ForgotPasswordPage(){
 const {language,t}=useUiLanguage();
 const [params]=useSearchParams();const token=params.get("token")||"";
 const [channel,setChannel]=useState<"email"|"mobile">("email");const [client,setClient]=useState(params.get("account")==="client");const [identity,setIdentity]=useState("");const [otp,setOtp]=useState("");const [otpSent,setOtpSent]=useState(false);const [password,setPassword]=useState("");const [confirm,setConfirm]=useState("");const [busy,setBusy]=useState(false);const [notice,setNotice]=useState("");
 async function submit(e:React.FormEvent){e.preventDefault();setBusy(true);setNotice("");try{
  const completing=!!token||otpSent;
  if(completing&&password!==confirm){setNotice("Passwords do not match.");return;}
  const path=completing?"/api/password-reset/complete":"/api/password-reset/request";
  const payload=completing?(client?{account:"client",identity,otp,password}:channel==="mobile"&&!token?{channel:"mobile",identity,otp,password}:{token,password}):client?{account:"client",identity}:{channel,identity};
  const r=await fetch(path,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
  const d=await r.json() as any;setNotice(d.message||d.error||"Request completed.");
  if(r.ok&&(client||channel==="mobile")&&!completing)setOtpSent(true);
  if(r.ok&&completing)window.setTimeout(()=>window.location.assign(client?"/client/login":"/login"),1200);
 }catch{setNotice("Could not connect. Please try again.");}finally{setBusy(false);}}
 const completing=!!token||otpSent;
 const bn=language==="bn";
 return <PublicAuthFrame styleKey="password-recovery" title={completing?(bn?"নতুন পাসওয়ার্ড দিন":"Set a new password"):(bn?"পাসওয়ার্ড পুনরুদ্ধার":"Recover your password")}>
  <form method="post" action="/api/password-reset/request" onSubmit={submit}>
   {!completing&&<>
    <div className="recovery-channels" role="group" aria-label={bn?"কার অ্যাকাউন্ট":"Account type"}>
      <button type="button" aria-pressed={!client} onClick={()=>setClient(false)}>{bn?"স্টাফ / অ্যাডমিন":"Staff / Admin"}</button>
      <button type="button" aria-pressed={client} onClick={()=>setClient(true)}>{bn?"গ্রাহক":"Client"}</button>
    </div>
    {client?<><label htmlFor="recovery-identity">{bn?"আপনার ইউজার আইডি":"Your user ID"}</label><input id="recovery-identity" required autoComplete="username" maxLength={40} value={identity} onChange={e=>setIdentity(e.target.value)}/></>:<>
    <div className="recovery-channels" role="group" aria-label={bn?"যাচাইয়ের মাধ্যম":"Recovery method"}>
      <button type="button" aria-pressed={channel==="email"} onClick={()=>setChannel("email")}>{bn?"ইমেইল":"Email"}</button>
      <button type="button" aria-pressed={channel==="mobile"} onClick={()=>setChannel("mobile")}>{bn?"মোবাইল ওটিপি":"Mobile OTP"}</button>
    </div>
    <label htmlFor="recovery-identity">{channel==="email"?(bn?"নিবন্ধিত ইমেইল":"Registered email"):(bn?"নিবন্ধিত মোবাইল নম্বর":"Registered mobile number")}</label>
    <input id="recovery-identity" required type={channel==="email"?"email":"tel"} autoComplete={channel==="email"?"email":"tel"} maxLength={254} value={identity} onChange={e=>setIdentity(e.target.value)}/>
    </>}
   </>}
   {completing&&<>
    {otpSent&&<><label htmlFor="recovery-otp">{bn?"৬ সংখ্যার ওটিপি":"6-digit verification code"}</label><input id="recovery-otp" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={otp} onChange={e=>setOtp(e.target.value.replace(/[^0-9]/g,""))}/></>}
    <label htmlFor="recovery-password">{bn?"নতুন পাসওয়ার্ড (অন্তত ১২ অক্ষর)":"New password (at least 12 characters)"}</label>
    <input id="recovery-password" required type="password" autoComplete="new-password" minLength={12} maxLength={256} value={password} onChange={e=>setPassword(e.target.value)}/>
    <label htmlFor="recovery-confirm">{bn?"পাসওয়ার্ড আবার দিন":"Confirm password"}</label>
    <input id="recovery-confirm" required type="password" autoComplete="new-password" minLength={12} maxLength={256} value={confirm} onChange={e=>setConfirm(e.target.value)}/>
   </>}
   {notice&&<p className="entry-message" role="status">{t(notice)}</p>}
   <button type="submit" disabled={busy} className="entry-submit">{busy?t("Please wait…"):completing?(bn?"পাসওয়ার্ড সংরক্ষণ":"Save password"):(bn?"পুনরুদ্ধারের নির্দেশনা পাঠান":"Send recovery instructions")}</button>
  </form>
  <a className="entry-return" href={client?"/client/login":"/login"}>{bn?"← লগইনে ফিরুন":"← Back to sign in"}</a>
 </PublicAuthFrame>;
}
