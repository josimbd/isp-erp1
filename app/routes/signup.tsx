import {useEffect,useRef,useState} from "react";
import {data as reply,useFetcher,useLoaderData,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {signupHeaders,signupPage,signupSubmit,type SignupEnv,type SignupResult} from "../lib/isp-packages/signup.server";
import {moduleNames} from "../config/module-names";
import {useUiLanguage} from "../lib/use-ui-language";
import "../styles/signup.css";

export const headers=()=>signupHeaders;
export const meta=()=>[{title:"JOSLink — ISP registration"}];
export async function loader({context}:LoaderFunctionArgs){return signupPage(context.cloudflare.env as SignupEnv);}
export async function action({context,request}:ActionFunctionArgs){
 const result=await signupSubmit(context.cloudflare.env as SignupEnv,request);
 return reply(result.body,{status:result.status,headers:signupHeaders});
}
const errors:Record<string,[string,string]>={
 name:["Enter the company and owner names.","কোম্পানি ও মালিকের নাম দিন।"],
 mobile:["Enter an 11-digit mobile number.","১১ সংখ্যার মোবাইল নম্বর দিন।"],
 email:["Enter a valid email.","সঠিক ইমেইল দিন।"],
 subdomain:["Use 3–32 letters, numbers or hyphens, and another name if this one is reserved.","৩–৩২টি ইংরেজি অক্ষর, সংখ্যা বা হাইফেন দিন; সংরক্ষিত নাম চলবে না।"],
 taken:["This address is taken.","এই ঠিকানা আগে কেউ নিয়েছে।"],
 registered:["This mobile or email is already registered.","এই মোবাইল বা ইমেইলে আগেই রেজিস্ট্রেশন হয়েছে।"],
 package:["Choose a package.","একটি প্যাকেজ বাছুন।"],
 robot:["Complete the security check and try again.","নিরাপত্তা যাচাই শেষ করে আবার চেষ্টা করুন।"],
 too_many:["Too many tries. Try again in an hour.","অনেকবার চেষ্টা হয়েছে। এক ঘণ্টা পরে চেষ্টা করুন।"]
};
const units:Record<string,[string,string]>={day:["days","দিন"],week:["weeks","সপ্তাহ"],month:["months","মাস"],year:["years","বছর"]};
type Turnstile={render:(el:HTMLElement,o:{sitekey:string})=>string;reset:(id?:string)=>void};

export default function Signup(){
 const page=useLoaderData<typeof loader>(),fetcher=useFetcher<SignupResult>(),{language,toggle}=useUiLanguage(),bn=language==="bn";
 const t=(en:string,value:string)=>bn?value:en;
 const box=useRef<HTMLDivElement>(null),widget=useRef<string|undefined>(undefined);
 const [chosen,setChosen]=useState(page.packages[0]?.serviceId??""),[subdomain,setSubdomain]=useState("");
 useEffect(()=>{
  const render=()=>{const api=(window as {turnstile?:Turnstile}).turnstile;if(api&&box.current&&widget.current===undefined)widget.current=api.render(box.current,{sitekey:page.siteKey});};
  const script=document.createElement("script");
  script.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";script.async=true;script.onload=render;
  document.head.appendChild(script);
  return()=>{script.remove();widget.current=undefined;};
 },[page.siteKey]);
 // A token works once, so every answered attempt needs a new one.
 useEffect(()=>{if(fetcher.data)(window as {turnstile?:Turnstile}).turnstile?.reset(widget.current);},[fetcher.data]);
 const done=fetcher.data?.ok?fetcher.data:null,error=fetcher.data&&!fetcher.data.ok?errors[fetcher.data.error]??["Registration is not available now.","এখন রেজিস্ট্রেশন করা যাচ্ছে না।"]:null;
 return <main className="signup">
  <header><h1>{t("Start your ISP software","আপনার ISP সফটওয়্যার শুরু করুন")}</h1><button type="button" onClick={toggle}>{bn?"EN":"বাংলা"}</button></header>
  {done?<section className="signup-card" role="status"><h2>{t("Registration received","রেজিস্ট্রেশন পাওয়া গেছে")}</h2>
    <p>{t("Your address","আপনার ঠিকানা")}: <strong>{done.domain}</strong></p>
    <p>{t("We will call you and switch your software on.","আমরা যোগাযোগ করে আপনার সফটওয়্যার চালু করে দেব।")}</p></section>:
  <fetcher.Form method="post" className="signup-form">
   {page.free.count>0&&<p>{t("Free for the first","প্রথম")} {page.free.count} {t(...units[page.free.unit])}{t("."," ফ্রি।")}</p>}
   <fieldset className="signup-packages"><legend>{t("Choose a package","প্যাকেজ বাছুন")}</legend>
    {page.packages.map(pack=><label key={pack.serviceId} data-chosen={chosen===pack.serviceId||undefined}>
     <input type="radio" name="serviceId" value={pack.serviceId} checked={chosen===pack.serviceId} onChange={()=>setChosen(pack.serviceId)}/>
     <strong>{bn?pack.nameBn:pack.nameEn}</strong>
     {pack.fromMinor!==null&&<span>৳{(pack.fromMinor/100).toLocaleString("en-US")}{t(" / month from"," / মাস থেকে")}</span>}
     <small>{t("Branches","ব্রাঞ্চ")}: {pack.branchLimit??t("unlimited","সীমাহীন")}</small>
     <small>{pack.modules.filter(key=>key!=="dashboard").map(key=>moduleNames[key as keyof typeof moduleNames]?.[bn?1:0]??key).join(", ")}</small>
    </label>)}
   </fieldset>
   <label>{t("ISP company name","ISP কোম্পানির নাম")}<input name="company" maxLength={120} required autoComplete="organization"/></label>
   <label>{t("Owner name","মালিকের নাম")}<input name="owner" maxLength={120} required autoComplete="name"/></label>
   <label>{t("Mobile number","মোবাইল নম্বর")}<input name="mobile" type="tel" maxLength={17} required autoComplete="tel"/></label>
   <label>{t("Email","ইমেইল")}<input name="email" type="email" maxLength={254} required autoComplete="email"/></label>
   <label>{t("Your software address","আপনার সফটওয়্যারের ঠিকানা")}<span className="signup-address"><input name="subdomain" value={subdomain} onChange={e=>setSubdomain(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g,""))} minLength={3} maxLength={32} required autoCapitalize="none"/><span>.{page.base}</span></span></label>
   <div ref={box} className="signup-check"/>
   {error&&<p className="signup-error" role="alert">{t(...error)}</p>}
   <button type="submit" className="signup-submit" disabled={fetcher.state!=="idle"}>{t("Register free","ফ্রি রেজিস্ট্রেশন করুন")}</button>
  </fetcher.Form>}
 </main>;
}
