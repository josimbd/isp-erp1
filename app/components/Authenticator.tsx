import { useEffect, useState, type FormEvent } from "react";
import qrcode from "qrcode-generator";
import { useUiLanguage } from "../lib/use-ui-language";

type Reply={success?:boolean;error?:string;enabled?:boolean;superAdmin?:boolean;secret?:string;uri?:string;backupCodes?:string[];telegramReady?:boolean;telegramLinked?:boolean;link?:string};
async function send(fields:Record<string,string>){
  const body=new FormData();
  for(const [key,value] of Object.entries(fields))body.set(key,value);
  const response=await fetch("/api/my-profile",{method:"POST",body,credentials:"same-origin",cache:"no-store"});
  const data=await response.json() as Reply;
  if(!response.ok||!data.success)throw Error(data.error||"Please try again.");
  return data;
}
function Qr({text}:{text:string}){
  const qr=qrcode(0,"M");qr.addData(text);qr.make();
  const size=qr.getModuleCount();let path="";
  for(let y=0;y<size;y++)for(let x=0;x<size;x++)if(qr.isDark(y,x))path+="M"+x+" "+y+"h1v1h-1z";
  return <svg className="totp-qr" role="img" aria-label="QR code" viewBox={"-4 -4 "+(size+8)+" "+(size+8)}><rect x="-4" y="-4" width={size+8} height={size+8} fill="#fff"/><path d={path} fill="#000"/></svg>;
}
/** 2FA with an authenticator app, on My Profile. */
export function Authenticator(){
  const {language,t}=useUiLanguage(),bn=language==="bn";
  const [state,setState]=useState<Reply|null>(null),[setup,setSetup]=useState<Reply|null>(null),[codes,setCodes]=useState<string[]>([]);
  const [link,setLink]=useState("");
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[done,setDone]=useState("");
  const load=()=>send({intent:"totp_status"}).then(setState).catch(e=>setError(e.message));
  useEffect(()=>{load();},[]);
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(busy)return;
    const form=event.currentTarget,fields=Object.fromEntries(new FormData(form,(event.nativeEvent as SubmitEvent).submitter)) as Record<string,string>;
    setBusy(true);setError("");setDone("");
    try{
      const result=await send(fields);
      if(fields.intent==="totp_begin")setSetup(result);
      else if(fields.intent==="totp_telegram_link")setLink(result.link!);
      else if(fields.intent.startsWith("totp_telegram_")){setLink("");setDone(bn?"সংরক্ষণ হয়েছে।":"Saved.");await load();}
      else if(result.backupCodes){setCodes(result.backupCodes);setSetup(null);await load();}
      else{setDone(bn?"2FA বন্ধ করা হয়েছে।":"2FA is now off.");await load();}
      form.reset();
    }catch(e){setError(e instanceof Error?e.message:"Please try again.");}finally{setBusy(false);}
  }
  const password=<label>{bn?"বর্তমান পাসওয়ার্ড":"Current password"}<input name="current_password" type="password" autoComplete="current-password" required maxLength={256}/></label>;
  const code=<label>{bn?"অ্যাপের ৬ সংখ্যার কোড":"6-digit app code"}<input name="code" inputMode="numeric" autoComplete="one-time-code" required maxLength={16}/></label>;
  return <section className="totp-setup">
    <h3>{bn?"2FA: Authenticator অ্যাপ":"2FA: authenticator app"} {state&&<span>{state.enabled?(bn?"চালু আছে":"On"):(bn?"বন্ধ":"Off")}</span>}</h3>
    <p>{bn?"চালু করলে লগইনে পাসওয়ার্ডের পর ফোনের অ্যাপের কোড লাগবে। Google Authenticator বা যেকোনো authenticator অ্যাপ চলবে, খরচ নেই।":"Once on, signing in needs your password and then a code from your phone. Google Authenticator or any authenticator app works, at no cost."}</p>
    {error&&<p role="alert">{t(error)}</p>}
    {done&&<p role="status">{done}</p>}
    {codes.length>0&&<div role="status"><strong>{bn?"এই ৮টি ব্যাকআপ কোড এখনই লিখে রাখুন। আর দেখানো হবে না।":"Save these 8 backup codes now. They are not shown again."}</strong><textarea className="totp-codes" readOnly rows={8} value={codes.join("\n")}/></div>}
    {setup?.uri&&<form className="profile-form" onSubmit={submit}>
      <p>{bn?"১. অ্যাপে এই QR স্ক্যান করুন। একই ফোনে থাকলে নিচের লিংকে চাপ দিন।":"1. Scan this QR in the app. On the same phone, tap the link below."}</p>
      <Qr text={setup.uri}/>
      <p><a href={setup.uri}>{bn?"অ্যাপে যোগ করুন":"Add to the app"}</a> · <code>{setup.secret}</code></p>
      <p>{bn?"২. অ্যাপে যে কোড দেখাচ্ছে সেটি লিখুন।":"2. Type the code the app shows."}</p>
      <input type="hidden" name="intent" value="totp_confirm"/>
      {password}{code}
      <button type="submit" disabled={busy}>{bn?"2FA চালু করুন":"Turn on 2FA"}</button>
    </form>}
    {state&&!state.enabled&&!setup&&<form className="profile-form" onSubmit={submit}>
      <input type="hidden" name="intent" value="totp_begin"/>
      {password}
      <button type="submit" disabled={busy}>{bn?"শুরু করুন":"Start setup"}</button>
    </form>}
    {state?.enabled&&<form className="profile-form" onSubmit={submit}>
      <input type="hidden" name="intent" value="totp_remove"/>
      {password}{code}
      <button type="submit" disabled={busy}>{bn?"2FA বন্ধ করুন":"Turn off 2FA"}</button>
    </form>}
    {state?.telegramReady&&<div className="telegram-link">
      <h3>{bn?"Telegram-এ পাসওয়ার্ড রিসেট কোড":"Reset codes on Telegram"} <span>{state.telegramLinked?(bn?"যুক্ত আছে":"Linked"):(bn?"যুক্ত নেই":"Not linked")}</span></h3>
      {link?<form className="profile-form" onSubmit={submit}>
        <p><a href={link} target="_blank" rel="noreferrer">{bn?"১. Telegram খুলে Start চাপুন":"1. Open Telegram and press Start"}</a></p>
        <input type="hidden" name="intent" value="totp_telegram_confirm"/>
        <button type="submit" disabled={busy}>{bn?"২. Start চেপেছি":"2. I pressed Start"}</button>
      </form>:<form className="profile-form" onSubmit={submit}>
        <input type="hidden" name="intent" value={state.telegramLinked?"totp_telegram_unlink":"totp_telegram_link"}/>
        {password}
        <button type="submit" disabled={busy}>{state.telegramLinked?(bn?"Telegram বাদ দিন":"Remove Telegram"):(bn?"Telegram যুক্ত করুন":"Link Telegram")}</button>
      </form>}
    </div>}
    {state?.superAdmin&&<details>
      <summary>{bn?"কোনো স্টাফ ফোন হারালে তার 2FA বন্ধ করুন":"Turn off 2FA for a colleague who lost the phone"}</summary>
      <form className="profile-form" onSubmit={submit}>
        <input type="hidden" name="intent" value="totp_reset_staff"/>
        <label>{bn?"স্টাফের ইউজার আইডি":"Colleague's user ID"}<input name="login_id" required maxLength={254}/></label>
        {password}{state.enabled&&code}
        <button type="submit" disabled={busy}>{bn?"তার 2FA বন্ধ করুন":"Turn off their 2FA"}</button>
      </form>
    </details>}
  </section>;
}
