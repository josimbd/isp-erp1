import {useState} from "react";
import {useRevalidator} from "react-router";
import {SuiteDialog,useCopy} from "./BranchSuite";

export type PopLogin={pop_id:number;staff_id:number;login_id:string;login_enabled:number};
/** Uses the same account service as Staff & HR, with its own checks and audit log. */
export function PopLoginDialog({name,login,onClose}:{name:string;login:PopLogin;onClose:()=>void}){
 const {copy}=useCopy(),{revalidate}=useRevalidator(),[busy,setBusy]=useState(false),[result,setResult]=useState<{text:string;error?:boolean;password?:string}|null>(null),[enabled,setEnabled]=useState(!!login.login_enabled);
 async function run(change:{operation:"set_login_enabled";enabled:boolean}|{operation:"reset_password"}){
  setBusy(true);setResult(null);
  try{
   const answer=await (await fetch("/api/hrm/staff-account",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({staff_id:login.staff_id,...change})})).json() as {success:boolean;error?:string;one_time_password?:string};
   if(!answer.success)setResult({text:answer.error??copy("Could not save.","সেভ হয়নি।"),error:true});
   else{
    if("enabled" in change)setEnabled(change.enabled);
    setResult({text:answer.one_time_password?copy("New password. Copy it now; it is shown only once.","নতুন পাসওয়ার্ড। এখনই কপি করুন, একবারই দেখানো হবে।"):copy("Saved.","সেভ হয়েছে।"),password:answer.one_time_password});
    void revalidate();
   }
  }catch{setResult({text:copy("Could not save. Try again.","সেভ হয়নি। আবার চেষ্টা করুন।"),error:true});}
  setBusy(false);
 }
 return <SuiteDialog title={name} onClose={onClose}><div className="bs-login-panel">
  <p>{copy("Username","ইউজারনেম")}: <strong>{login.login_id}</strong> · {enabled?copy("Login is open","লগইন চালু"):copy("Login is locked","লগইন লক করা")}</p>
  <div className="bs-actions"><button type="button" className="bs-3d" disabled={busy} onClick={()=>void run({operation:"set_login_enabled",enabled:!enabled})}>{enabled?copy("Lock login","লগইন লক করুন"):copy("Unlock login","লগইন খুলুন")}</button>
   <button type="button" className="bs-plain" disabled={busy} onClick={()=>void run({operation:"reset_password"})}>{copy("Create new password","নতুন পাসওয়ার্ড তৈরি")}</button></div>
  <p>{copy("Both actions sign this user out everywhere.","দুটি কাজেই এই ইউজার সব জায়গা থেকে লগআউট হবে।")}</p>
  {result&&<p className="bs-note" role={result.error?"alert":"status"}>{result.text}{result.password&&<code>{result.password}</code>}</p>}
 </div></SuiteDialog>;
}
