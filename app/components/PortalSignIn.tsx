import {useRouteLoaderData} from "react-router";
import {defaultLoginDesign} from "../lib/ui-catalog";
import type {UiBrand} from "../lib/ui-types";
import {PublicAuthFrame} from "./PublicAuthFrame";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import {authenticateBrowserPasskey} from "../lib/passkey-browser";
type Notice = { text: string; error: boolean } | null;
export function PortalSignIn({previewBrand}:{previewBrand?:UiBrand}) {
 const publishedBrand=useRouteLoaderData<{brand:UiBrand|null}>("root")?.brand;
 const design=(previewBrand??publishedBrand)?.loginDesign??defaultLoginDesign;
  const {language,t}=useUiLanguage();
 const [notice,setNotice]=useState<Notice>(null);const [busy,setBusy]=useState(false);
 const [demo,setDemo]=useState<boolean|null>(null);
 useEffect(()=>{
   if(previewBrand)return;
   const controller=new AbortController();
   fetch("/isp-demo/status",{cache:"no-store",redirect:"error",signal:controller.signal})
     .then(res=>res.ok?res.json():null)
     .then(value=>{if(value && typeof value==="object" && "signup" in value && typeof value.signup==="boolean")setDemo(value.signup);})
     .catch(()=>{});
   return ()=>controller.abort();
 },[previewBrand]);
 const submitting=useRef(false);
 async function login(event:FormEvent<HTMLFormElement>){
   event.preventDefault();
   if(previewBrand||submitting.current)return;
   const form=new FormData(event.currentTarget);
   submitting.current=true;
   setBusy(true);
   setNotice(null);
   try{
     const needsFix=await fetch("/api/portal/login",{cache:"no-store",credentials:"same-origin"})
       .then(async response=>!response.ok||(await response.json() as {locationRequired?:boolean}).locationRequired!==false)
       .catch(()=>true);
     const getFix=async()=>{
       if(!navigator.geolocation)throw {code:"unsupported"};
       const position=await new Promise<GeolocationPosition>((ok,fail)=>navigator.geolocation.getCurrentPosition(ok,fail,{enableHighAccuracy:false,maximumAge:60000,timeout:15000}));
       const {latitude,longitude,accuracy}=position.coords;
       return {latitude,longitude,accuracy};
     };
     let fix=needsFix?await getFix():undefined;
     const base={identifier:form.get("identifier"),password:form.get("password"),rememberMe:form.has("rememberMe")};
     const post=async(mfa?:unknown)=>fetch("/api/portal/login",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({...base,...fix,...(mfa?{mfa}:{})})});
     const code=String(form.get("recovery_code")||"").trim();
     type Result={success?:boolean;error?:string;next?:string;locationRequired?:boolean;mfaRequired?:boolean;challenge?:string;rpId?:string;credentialId?:string};
     const recovery=code?{method:"recovery",code}:undefined;
     let response=await post(recovery),result=await response.json() as Result;
     if(!fix&&(response.status===400||response.status===428)&&result.locationRequired===true){
       fix=await getFix();
       response=await post(recovery);
       result=await response.json() as Result;
     }
     if(response.status===428&&result.mfaRequired===true&&result.challenge&&result.rpId&&result.credentialId){
       try{
         const assertion=await authenticateBrowserPasskey({challenge:result.challenge,rpId:result.rpId,credentialId:result.credentialId});
         response=await post({method:"passkey",challenge:result.challenge,assertion});
         result=await response.json() as Result;
       }catch{setNotice({text:"Passkey verification cancelled or unavailable. You can enter a single-use recovery code below.",error:true});return;}
     }
     if(!response.ok||!result.success){setNotice({text:result.error||"Request failed. Please try again.",error:true});return;}
     window.location.assign(["/","/network/nms","/client","/pop/list","/my-profile","/internet-expired"].includes(result.next||"")?result.next!:"/");
   }catch(error){
     const code=typeof error==="object"&&error!==null&&"code" in error?error.code:undefined;
     if(code==="unsupported"){setNotice({text:"This browser does not support location verification. Please use a supported browser.",error:true});return;}
     const detail=code===1?"Location permission is required. Allow location access in your browser settings, then try again.":code===2?"Your location could not be determined. Enable device location and try again.":code===3?"Location verification timed out. Please try again.":"Could not connect to the server. Please try again.";
     setNotice({text:detail,error:true});
   }finally{
     submitting.current=false;
     setBusy(false);
   }
 }
 const bn=language==="bn";
 const [visiblePassword,setVisiblePassword]=useState(false);
 return <PublicAuthFrame styleKey="staff-login" previewBrand={previewBrand}>
       {notice&&<p className={"entry-message"+(notice.error?" error":"")} role={notice.error?"alert":"status"}>{t(notice.text)}</p>}
       <form id="j-staff-login" method="post" action="/api/portal/login" onSubmit={login}>
         <label htmlFor="j-login-email">{bn?"ইউজার আইডি":"User ID"}</label><input id="j-login-email" name="identifier" placeholder={bn?"আপনার ইউজার আইডি":"Your user ID"} autoComplete="username" required maxLength={254}/>
         <label htmlFor="j-login-password">{t("Password")}</label><div className="login-password"><input id="j-login-password" name="password" type={visiblePassword?"text":"password"} autoComplete="current-password" enterKeyHint="go" required maxLength={256}/><button type="button" className="login-eye" aria-label={visiblePassword?(bn?"পাসওয়ার্ড লুকান":"Hide password"):(bn?"পাসওয়ার্ড দেখুন":"Show password")} aria-pressed={visiblePassword} onClick={()=>setVisiblePassword(v=>!v)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>{visiblePassword&&<path d="m3 3 18 18"/>}</svg></button></div>
         <details><summary>{bn?"রিকভারি কোড দিয়ে প্রবেশ":"Use a recovery code"}</summary><label htmlFor="j-login-recovery">{bn?"একবার ব্যবহারযোগ্য রিকভারি কোড":"Single-use recovery code"}</label><input id="j-login-recovery" name="recovery_code" type="password" maxLength={32} autoComplete="off" spellCheck={false}/></details>
         <div className="entry-options"><label><input type="checkbox" name="rememberMe"/>{t("Remember me")}</label><a href="/forgot-password">{t("Forgot password?")}</a></div>
         <button data-erp-style="staff-login-submit" className="entry-submit" type="submit" disabled={busy}>{busy?t("Signing in…"):design.submitButton.buttonLabel[language]||t("Sign in")}</button>
       </form>
       {demo!==null&&<nav className="entry-options" data-erp-style="isp-demo-links">
         {demo&&<a href="/isp-demo/register">{bn?"নতুন ISP নিবন্ধন":"Register ISP"}</a>}
         <a href="/isp-demo/login">{bn?"ডেমো লগইন":"Demo login"}</a>
       </nav>}
 </PublicAuthFrame>;
}
