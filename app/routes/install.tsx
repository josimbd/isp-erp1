import {useMemo,useState,type FormEvent} from "react";
import {Link,type LoaderFunctionArgs} from "react-router";
import {installationReady,type InstallationEnv} from "../lib/tenant-installation.server";
import {formatTenantPhone,localizationKeys,localizationPresetCountries,regionHints,suggestTenantLocalization,validateTenantLocalization,type TenantLocalization} from "../lib/tenant-localization";
import {useUiLanguage} from "../lib/use-ui-language";
export const headers=()=>({"Cache-Control":"private, no-store"});
export async function loader({request,context}:LoaderFunctionArgs){
 if(!await installationReady(context.cloudflare.env as InstallationEnv,request))throw new Response("Installation unavailable",{status:404,headers:{"Cache-Control":"private, no-store"}});
 return null;
}
const names:Record<keyof TenantLocalization,string>={
 country_code:"Country code",phone_dial_code:"Dial code",address_region_label:"Address region label",kyc_id_label:"Identity document label",
 default_locale:"Locale",number_grouping:"Number grouping",timezone:"IANA time zone",date_format:"Date format",time_format:"Time format",week_start_day:"Week starts",
 currency_code:"Currency code",currency_symbol:"Currency symbol",currency_position:"Currency position",currency_decimals:"Decimal places",fiscal_year_start_month:"Fiscal year starts"
};
const choices:Partial<Record<keyof TenantLocalization,string[]>>={
 number_grouping:["south_asian","international"],date_format:["DD/MM/YYYY","MM/DD/YYYY","YYYY-MM-DD"],time_format:["12h","24h"],week_start_day:["saturday","sunday","monday"],currency_position:["before","after"],currency_decimals:["0","2"],fiscal_year_start_month:Array.from({length:12},(_,i)=>String(i+1))
};
type Step=0|1|2;
const stepNames=["Organization and country","Administrator","Authorize and finish"];
// Server field names map back to the step that shows them.
const stepOf:Record<string,Step>={organization_name:0,localization:0,name:1,email:1,phone:1,password:1,confirm:1,setupToken:2,license:2};
const emptyForm={organization_name:"",name:"",email:"",phone:"",password:"",confirm:"",setupToken:"",license:""};
const isPreset=(code:string)=>(localizationPresetCountries as readonly string[]).includes(code);
const css=`.jos-setup{min-height:100dvh;background:var(--jos-brand-chrome);color:var(--jos-ink);font:15px/1.5 system-ui,sans-serif;padding:24px 14px;box-sizing:border-box}
.jos-setup-card{max-width:720px;margin:0 auto;background:var(--jos-paper);border:1px solid var(--jos-brand-stroke);border-radius:14px;overflow:hidden}
.jos-setup-head{padding:18px 22px;background:linear-gradient(120deg,var(--jos-logo-cyan),var(--jos-logo-plum));color:var(--jos-action-text)}
.jos-setup-head h1{margin:0;font-size:21px}.jos-setup-head p{margin:4px 0 0;font-size:13px}
.jos-setup-steps{display:flex;gap:6px;list-style:none;margin:0;padding:12px 22px;border-bottom:1px solid var(--jos-line)}
.jos-setup-steps li{flex:1;font-size:12px;font-weight:700;color:var(--jos-muted);border-bottom:3px solid var(--jos-line);padding-bottom:6px}
.jos-setup-steps li[aria-current=step]{color:var(--jos-nav-current);border-color:var(--jos-logo-plum)}.jos-setup-steps li.done{color:var(--jos-action);border-color:var(--jos-logo-cyan)}
.jos-setup form,.jos-setup-done{display:grid;gap:14px;padding:20px 22px}
.jos-setup label{display:grid;gap:4px;font-weight:600;font-size:13px}
.jos-setup input,.jos-setup select,.jos-setup textarea{font:inherit;padding:9px 11px;border:1px solid var(--jos-line);border-radius:10px;background:var(--jos-paper);color:var(--jos-ink)}
.jos-setup textarea{min-height:96px;font-family:ui-monospace,monospace;font-size:12px}
.jos-setup [aria-invalid=true]{border-color:var(--jos-due);outline:1px solid var(--jos-due)}
.jos-setup-phone{display:flex}.jos-setup-phone b{padding:9px 11px;border:1px solid var(--jos-line);border-right:0;border-radius:10px 0 0 10px;background:var(--jos-wash)}.jos-setup-phone input{flex:1;min-width:0;border-radius:0 10px 10px 0}
.jos-setup-summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin:0;padding:12px;border-radius:10px;background:var(--jos-wash)}
.jos-setup-summary dt{font-size:12px;color:var(--jos-muted)}.jos-setup-summary dd{margin:0;font-weight:700;overflow-wrap:anywhere}
.jos-setup details summary{cursor:pointer;font-weight:700;color:var(--jos-action)}.jos-setup details[open]{display:grid;gap:10px}
.jos-setup-actions{display:flex;justify-content:space-between;gap:10px}
.jos-setup-btn{border:0;border-radius:10px;padding:10px 18px;font:700 14px/1.2 system-ui,sans-serif;cursor:pointer;text-decoration:none;text-align:center;color:var(--jos-action-text);background:linear-gradient(180deg,var(--jos-logo-cyan),var(--jos-brand-action));box-shadow:0 3px 0 var(--jos-action);transition:transform .08s}
.jos-setup-btn:active{transform:translateY(2px);box-shadow:0 1px 0 var(--jos-action)}.jos-setup-btn[disabled]{opacity:.6;cursor:wait}
.jos-setup-btn.secondary{color:var(--jos-nav-current);background:var(--jos-paper);box-shadow:0 3px 0 var(--jos-line);border:1px solid var(--jos-line)}
.jos-setup-error{margin:0;padding:10px 12px;border-radius:10px;border-left:4px solid var(--jos-due);background:var(--jos-wash);font-weight:600}
.jos-setup-hint{margin:0;font-size:12px;color:var(--jos-muted)}
@media(prefers-color-scheme:dark){.jos-setup{background:var(--jos-brand-chrome-dark)}.jos-setup-card,.jos-setup input,.jos-setup select,.jos-setup textarea{background:var(--jos-brand-paper-dark);color:var(--jos-action-text);border-color:var(--jos-brand-stroke-dark)}.jos-setup,.jos-setup-summary dd{color:var(--jos-action-text)}.jos-setup-summary,.jos-setup-phone b,.jos-setup-error{background:var(--jos-brand-stroke-dark)}.jos-setup-hint,.jos-setup-summary dt{color:var(--jos-brand-blue-light)}}`;
export default function Install(){
 const {t,language}=useUiLanguage();
 const [step,setStep]=useState<Step>(0);
 const [form,setForm]=useState<Record<string,string>>(emptyForm);
 const [values,setValues]=useState<Record<string,string>>({}),[custom,setCustom]=useState(false);
 const [busy,setBusy]=useState(false),[complete,setComplete]=useState(false),[message,setMessage]=useState(""),[field,setField]=useState("");
 const country=values.country_code??"";
 const hints=useMemo(()=>regionHints(country),[country]);
 const regionName=useMemo(()=>{
  let display:Intl.DisplayNames|null=null;try{display=new Intl.DisplayNames([language],{type:"region"});}catch{}
  return (code:string)=>{try{return display?.of(code)??code;}catch{return code;}};
 },[language]);
 const set=(key:string)=>(e:{target:{value:string}})=>setForm(old=>({...old,[key]:e.target.value}));
 function pick(code:string){
  const upper=code.trim().toUpperCase();
  const suggestion=suggestTenantLocalization(upper);
  if(suggestion){setValues(Object.fromEntries(localizationKeys.map(k=>[k,String(suggestion[k])])));return;}
  // No preset: fill what the runtime knows and leave currency and dial code to the owner.
  const hint=regionHints(upper);
  setValues({country_code:upper,...(hint.locale?{default_locale:hint.locale}:{}),...(hint.timezones.length===1?{timezone:hint.timezones[0]}:{}),...(hint.week_start_day?{week_start_day:hint.week_start_day}:{})});
 }
 const profile=()=>validateTenantLocalization({...Object.fromEntries(localizationKeys.map(k=>[k,values[k]??""])),currency_decimals:Number(values.currency_decimals),fiscal_year_start_month:Number(values.fiscal_year_start_month)});
 function fail(key:string,text:string){setField(key);setMessage(t(text));if(key in stepOf)setStep(stepOf[key]);return false;}
 function check(at:Step):boolean{
  setMessage("");setField("");
  if(at===0){
   if(!form.organization_name.trim())return fail("organization_name","Enter the organization name (up to 80 characters).");
   if(!/^[A-Z]{2}$/.test(country))return fail("localization","Choose your country.");
   try{profile();}catch{return fail("localization","Check the country settings: time zone, language, currency and dial code.");}
  }
  if(at===1){
   if(!form.name.trim())return fail("name","Enter the administrator's name.");
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim()))return fail("email","Enter a valid email address.");
   if(form.phone.trim())try{formatTenantPhone(form.phone.trim(),profile());}catch{return fail("phone","Check the phone number. Enter it without the country code.");}
   if(form.password.length<12)return fail("password","Use a password of at least 12 characters.");
   if(form.password!==form.confirm)return fail("confirm","The two passwords do not match.");
  }
  if(at===2){
   if(!form.setupToken)return fail("setupToken","Paste the setup token.");
   if(!form.license.trim())return fail("license","Paste the signed license.");
  }
  return true;
 }
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(busy||complete)return;
  if(step<2){if(check(step))setStep((step+1) as Step);return;}
  if(!check(0)||!check(1)||!check(2))return;
  setBusy(true);
  try{
   const local=profile();
   const response=await fetch("/api/bootstrap-admin",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({setupToken:form.setupToken,license:form.license.trim(),organization_name:form.organization_name.trim(),name:form.name.trim(),email:form.email.trim(),phone:form.phone.trim()?formatTenantPhone(form.phone.trim(),local):"",password:form.password,localization:local})});
   const result=await response.json().catch(()=>({})) as {success?:boolean;message?:string;field?:string};
   if(!response.ok||!result.success){
    if(result.field){fail(result.field,result.message||"Setup unavailable.");return;}
    setMessage(t(result.message||"Setup unavailable."));return;
   }
   setForm(emptyForm);setValues({});setComplete(true);setMessage(t(result.message||"Setup complete."));
  }catch{setMessage(t("The server could not be reached. Check the connection and try again."));}
  finally{setBusy(false);}
 }
 const invalid=(key:string)=>field===key||undefined;
 return <main className="jos-setup"><style>{css}</style><div className="jos-setup-card">
  <header className="jos-setup-head"><h1>{t("ERP first-time setup")}</h1><p>{t("Three short steps. This page works only on a new, empty installation and never changes an existing one.")}</p></header>
  {complete?<section className="jos-setup-done" role="status"><p>{message}</p><Link className="jos-setup-btn" to="/login">{t("Sign in")}</Link></section>:<>
  <ol className="jos-setup-steps">{stepNames.map((name,i)=><li key={name} aria-current={i===step?"step":undefined} className={i<step?"done":undefined}>{i+1}. {t(name)}</li>)}</ol>
  <form method="post" action="/api/bootstrap-admin" onSubmit={submit} autoComplete="off" noValidate>
   {step===0&&<>
    <label>{t("Organization name")}<input name="organization_name" value={form.organization_name} onChange={set("organization_name")} maxLength={80} aria-invalid={invalid("organization_name")}/></label>
    <label>{t("Country")}<select value={custom?"other":isPreset(country)?country:""} aria-invalid={invalid("localization")} onChange={e=>{const v=e.target.value;setCustom(v==="other");if(v==="other")setValues({});else pick(v);}}>
     <option value="">{t("Select")}</option>{localizationPresetCountries.map(code=><option key={code} value={code}>{regionName(code)}</option>)}<option value="other">{t("Another country")}</option></select></label>
    {custom&&<label>{t("Two-letter country code")}<input value={country} maxLength={2} onChange={e=>pick(e.target.value)} placeholder="NP"/>{/^[A-Z]{2}$/.test(country)&&<span className="jos-setup-hint">{regionName(country)}</span>}</label>}
    {hints.timezones.length>1&&<label>{t("Time zone")}<select value={values.timezone??""} onChange={e=>setValues(old=>({...old,timezone:e.target.value}))}><option value="">{t("Select")}</option>{hints.timezones.map(z=><option key={z} value={z}>{z}</option>)}</select></label>}
    {country&&<dl className="jos-setup-summary">{(["phone_dial_code","currency_code","timezone","date_format"] as const).map(k=><div key={k}><dt>{t(names[k])}</dt><dd>{values[k]||"—"}</dd></div>)}</dl>}
    {country&&<details open={field==="localization"||!values.currency_code||!values.phone_dial_code}><summary>{t("Change details")}</summary>
     <p className="jos-setup-hint">{t("Filled in from the country. Change anything that is different for your business.")}</p>
     {localizationKeys.filter(k=>k!=="country_code").map(key=><label key={key}>{t(names[key])}{choices[key]?<select value={values[key]??""} onChange={e=>setValues(old=>({...old,[key]:e.target.value}))}><option value="">{t("Select")}</option>{choices[key]!.map(x=><option key={x} value={x}>{x}</option>)}</select>:<input value={values[key]??""} maxLength={100} onChange={e=>setValues(old=>({...old,[key]:e.target.value}))}/>}</label>)}
    </details>}
   </>}
   {step===1&&<>
    <label>{t("Administrator name")}<input name="name" value={form.name} onChange={set("name")} maxLength={150} aria-invalid={invalid("name")}/></label>
    <label>{t("Email")}<input type="email" name="email" value={form.email} onChange={set("email")} maxLength={254} aria-invalid={invalid("email")}/></label>
    <label>{t("Mobile number (optional)")}<span className="jos-setup-phone"><b>{values.phone_dial_code||"+"}</b><input type="tel" name="phone" value={form.phone} onChange={set("phone")} maxLength={20} inputMode="tel" aria-invalid={invalid("phone")}/></span></label>
    <p className="jos-setup-hint">{t("The country code is added for you. Leave out the leading 0.")}</p>
    <label>{t("New password")}<input type="password" name="password" value={form.password} onChange={set("password")} minLength={12} maxLength={256} autoComplete="new-password" aria-invalid={invalid("password")}/></label>
    <label>{t("Confirm password")}<input type="password" value={form.confirm} onChange={set("confirm")} maxLength={256} autoComplete="new-password" aria-invalid={invalid("confirm")}/></label>
   </>}
   {step===2&&<>
    <label>{t("Setup token")}<input type="password" name="setupToken" value={form.setupToken} onChange={set("setupToken")} maxLength={1024} autoComplete="off" aria-invalid={invalid("setupToken")}/></label>
    <label>{t("Signed license")}<textarea name="license" value={form.license} onChange={set("license")} maxLength={24000} autoComplete="off" spellCheck={false} aria-invalid={invalid("license")}/></label>
    <dl className="jos-setup-summary"><div><dt>{t("Organization name")}</dt><dd>{form.organization_name}</dd></div><div><dt>{t("Country")}</dt><dd>{regionName(country)}</dd></div><div><dt>{t("Email")}</dt><dd>{form.email}</dd></div></dl>
   </>}
   {message&&<p className="jos-setup-error" role="alert">{message}</p>}
   <div className="jos-setup-actions">
    {step>0?<button type="button" className="jos-setup-btn secondary" onClick={()=>{setMessage("");setField("");setStep((step-1) as Step);}}>{t("Back")}</button>:<span/>}
    <button type="submit" className="jos-setup-btn" disabled={busy}>{step<2?t("Next"):busy?t("Creating installation…"):t("Create installation")}</button>
   </div>
  </form></>}
 </div></main>;
}
