import {useEffect,useRef,useState} from "react";
import {SuiteDialog,useCopy} from "./BranchSuite";
import "../styles/role-access.css";
import type {AccessRole} from "./RoleAccessEditor";

export type AppUser={id:number;name:string;email:string;phone:string|null;role:string;department:string|null;is_active:number;employee_code:string|null;login_id:string|null;login_enabled:number;has_password:number;employment:string;roles:string|null};
type Answer={success?:boolean;error?:string;message?:string;staff_id?:number;one_time_password?:string};
type Place={id:number;name:string;branch_id?:number};
export async function send(url:string,body:Record<string,unknown>):Promise<Answer>{
 const r=await fetch(url,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
 const answer=await r.json().catch(()=>({})) as Answer;
 if(!r.ok||!answer.success)throw Error(answer.error||"Request failed ("+r.status+")");
 return answer;
}
export function OneTimePassword({value}:{value:string}){
 const {copy}=useCopy(),[copied,setCopied]=useState(false);
 return <div className="bs-note" role="status">{copy("New password. Copy it now; it is shown only once.","নতুন পাসওয়ার্ড। এখনই কপি করুন, একবারই দেখা যাবে।")}<code className="ra-secret">{value}</code>
  <button type="button" className="bs-plain" onClick={()=>void navigator.clipboard?.writeText(value).then(()=>setCopied(true)).catch(()=>{})}>{copied?copy("Copied","কপি হয়েছে"):copy("Copy","কপি করুন")}</button></div>;
}
/** Login, employee and role in one pass. Finished parts are remembered, so a retry never creates a second employee. */
export function AppUserWizard({users,roles,selfId,start,onClose,onDone}:{users:AppUser[];roles:AccessRole[];selfId:number;start?:AppUser;onClose:()=>void;onDone:()=>void}){
 const {copy,number}=useCopy(),[step,setStep]=useState(1),[busy,setBusy]=useState(false),[error,setError]=useState(""),[password,setPassword]=useState<string|null>(null),[finished,setFinished]=useState(false);
 const [form,setForm]=useState({login:start?.login_id??"",active:start&&!start.login_enabled?"0":"1",staff:start?String(start.id):"",name:"",phone:"",department:"",designation:"",branch:"",pop:"",role:start?.roles?.split(",")[0]??""});
 const [places,setPlaces]=useState<{branches:Place[];pops:Place[];canCreate:boolean}|null>(null),done=useRef(new Set<string>()),created=useRef(0);
 useEffect(()=>{void fetch("/api/hrm/staff-onboarding",{credentials:"same-origin",cache:"no-store"}).then(async r=>r.ok?setPlaces(await r.json()):undefined).catch(()=>{});},[]);
 const set=(key:keyof typeof form)=>(e:{target:{value:string}})=>setForm(f=>({...f,[key]:e.target.value}));
 // Someone who resigned or was suspended comes back through Employment / Rejoin, never from here.
 const choices=users.filter(u=>u.id!==selfId&&!["admin","super_admin"].includes(u.role)&&["active","inactive"].includes(u.employment));
 const person=choices.find(u=>String(u.id)===form.staff),fresh=form.staff==="new",locked=busy||done.current.size>0;
 const steps=[copy("User info","ইউজার তথ্য"),copy("Employee","কর্মী"),copy("Role (group)","রোল (গ্রুপ)")];
 async function once(name:string,run:()=>Promise<unknown>){if(done.current.has(name))return;await run();done.current.add(name);}
 async function save(){
  setBusy(true);setError("");
  try{
   if(fresh)await once("create",async()=>{created.current=(await send("/api/hrm/staff-onboarding",{op:"create",name:form.name,phone:form.phone,office_phone:"",department:form.department,designation:form.designation,position_name:"",remarks:"",employee_code:"",branch_id:Number(form.branch),pop_id:form.pop?Number(form.pop):null})).staff_id??0;});
   const id=fresh?created.current:Number(form.staff),account=(operation:string,extra={})=>send("/api/hrm/staff-account",{staff_id:id,operation,...extra});
   if(form.login.trim().toLowerCase()!==(person?.login_id??""))await once("login",()=>account("set_login_id",{login_id:form.login}));
   // Assigning a role signs the person out, so an unchanged role is left alone.
   const newRole=!person||!person.roles?.split(",").includes(form.role),wantOn=form.active==="1";
   if(fresh||person?.employment==="inactive"&&(newRole||wantOn))await once("employ",()=>send("/api/hrm/staff-lifecycle",{staff_id:id,operation:"rejoin",effective_date:new Date(Date.now()+21600000).toISOString().slice(0,10),reason:"Activated with a new ERP login"}));
   if(newRole)await once("role",()=>send("/api/staff/roles",{staff_id:id,role_key:form.role}));
   if(!wantOn&&(!person||person.login_enabled))await once("off",()=>account("set_login_enabled",{enabled:false}));
   if(!person?.has_password)await once("password",async()=>setPassword((await account("reset_password")).one_time_password??null));
   if(wantOn&&(!person||!person.has_password||!person.login_enabled))await once("on",()=>account("set_login_enabled",{enabled:true}));
   setFinished(true);onDone();
  }catch(e){setError(e instanceof Error?e.message:String(e));}
  finally{setBusy(false);}
 }
 // The button sits inside the employee's profile form in HRM. React passes this
 // submit up to that form too, which would save the profile and close the wizard.
 function next(e:React.FormEvent){e.preventDefault();e.stopPropagation();if(step<3)setStep(step+1);else void save();}
 return <div className="branch-suite ra-scope"><SuiteDialog title={start?copy("App login and role","অ্যাপ লগইন ও রোল")+" · "+start.name:copy("New staff access","নতুন স্টাফ অ্যাক্সেস")} onClose={()=>{if(!busy){if(done.current.size)onDone();onClose();}}}>
  <ol className="ra-steps">{steps.map((name,i)=><li key={name} aria-current={step===i+1?"step":undefined} data-done={finished||step>i+1}>{number(i+1)}. {name}</li>)}</ol>
  {error&&<p className="bs-note" role="alert">{error}{done.current.size>0&&" "+copy("Finished parts are kept. Press Save again to continue.","যেটুকু হয়েছে তা রাখা আছে। বাকিটুকুর জন্য আবার সেভ চাপুন।")}</p>}
  {password&&<OneTimePassword value={password}/>}
  {finished?<div className="bs-login-panel"><p className="bs-note" role="status">{copy("The user is ready.","ইউজার তৈরি হয়েছে।")} {!password&&copy("The old password still works.","আগের পাসওয়ার্ডই চলবে।")}</p><div className="bs-actions"><button type="button" className="bs-3d" onClick={onClose}>{copy("Done","শেষ")}</button></div></div>:
  <form onSubmit={next}><div className="bs-form">
   {step===1&&<>
    <label>{copy("User name (login ID)","ইউজারনেম (লগইন আইডি)")}<input required autoComplete="off" pattern="[A-Za-z][A-Za-z0-9._\-]{3,31}" title={copy("4 to 32 English letters or numbers, starting with a letter","ইংরেজি অক্ষর দিয়ে শুরু, ৪ থেকে ৩২ অক্ষর বা সংখ্যা")} value={form.login} disabled={done.current.has("login")} onChange={set("login")}/></label>
    <label>{copy("Login status","লগইন অবস্থা")}<select value={form.active} disabled={locked} onChange={set("active")}><option value="1">{copy("Active","চালু")}</option><option value="0">{copy("Inactive","বন্ধ")}</option></select></label>
    <p className="bs-note ra-wide">{copy("A strong password is made when you save and shown once.","সেভ করলে শক্ত পাসওয়ার্ড তৈরি হবে, একবারই দেখা যাবে।")}</p></>}
   {step===2&&<>
    <label className="ra-wide">{copy("Employee","কর্মী")}<select required value={form.staff} disabled={locked} onChange={e=>{const u=choices.find(x=>String(x.id)===e.target.value);setForm(f=>({...f,staff:e.target.value,role:u?.roles?.split(",")[0]??f.role}));}}><option value="">{copy("Select employee","কর্মী বাছাই করুন")}</option>{places?.canCreate&&<option value="new">{copy("+ Add a new employee","+ নতুন কর্মী যোগ করুন")}</option>}{choices.map(u=><option key={u.id} value={u.id}>{u.name}{u.employee_code?" · "+u.employee_code:""}{u.has_password?" · "+copy("has login","লগইন আছে"):""}</option>)}</select></label>
    {fresh&&<><label>{copy("Full name","পুরো নাম")}<input required maxLength={150} value={form.name} disabled={locked} onChange={set("name")}/></label>
     <label>{copy("Mobile","মোবাইল")}<input inputMode="tel" pattern="01[3-9][0-9]{8}" maxLength={11} value={form.phone} disabled={locked} onChange={set("phone")}/></label>
     <label>{copy("Department","বিভাগ")}<input required maxLength={100} value={form.department} disabled={locked} onChange={set("department")}/></label>
     <label>{copy("Designation","পদবি")}<input maxLength={100} value={form.designation} disabled={locked} onChange={set("designation")}/></label>
     <label>{copy("Branch","শাখা")}<select required value={form.branch} disabled={locked} onChange={e=>setForm(f=>({...f,branch:e.target.value,pop:""}))}><option value="">{copy("Select branch","শাখা বাছাই করুন")}</option>{places?.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
     <label>POP<select value={form.pop} disabled={locked} onChange={set("pop")}><option value="">{copy("Whole branch","পুরো শাখা")}</option>{places?.pops.filter(p=>String(p.branch_id)===form.branch).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label></>}
    {(fresh||person?.employment==="inactive")&&<p className="bs-note ra-wide">{copy("Saving also marks this employee as active from today.","সেভ করলে এই কর্মী আজ থেকে সক্রিয় হবেন।")}</p>}</>}
   {step===3&&<><label className="ra-wide">{copy("Role (group)","রোল (গ্রুপ)")}<select required value={form.role} disabled={busy||done.current.has("role")} onChange={set("role")}><option value="">{copy("Select role","রোল বাছাই করুন")}</option>{roles.filter(r=>r.is_active).map(r=><option key={r.id} value={r.role_key}>{r.role_name}</option>)}</select></label>
    {person?.roles&&<p className="bs-note ra-wide">{copy("This replaces the current role:","এখনকার রোল বদলে যাবে:")} {person.roles.split(",").map(k=>roles.find(r=>r.role_key===k)?.role_name??k).join(", ")}</p>}</>}
  </div><div className="bs-actions ra-foot">{step>1&&<button type="button" className="bs-plain" disabled={busy} onClick={()=>setStep(step-1)}>{copy("Previous","আগের ধাপ")}</button>}<button className="bs-3d" disabled={busy}>{busy?copy("Saving…","সেভ হচ্ছে…"):step<3?copy("Next","পরের ধাপ"):copy("Save","সেভ করুন")}</button></div></form>}
 </SuiteDialog></div>;
}
