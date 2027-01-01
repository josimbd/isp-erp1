import {useEffect,useRef,useState} from "react";
import {data as reply,useFetcher,useLoaderData,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {savedChannels,type OtpEnv} from "../lib/otp-settings.server";
import {signupHeaders,signupPage,signupSubmit,type SignupEnv,type SignupResult} from "../lib/isp-packages/signup.server";
import {moduleNames} from "../config/module-names";
import {useUiLanguage} from "../lib/use-ui-language";
import "../styles/signup.css";

export const headers=()=>signupHeaders;
export const meta=()=>[{title:"JOSLink — ISP registration"}];
// Channels saved in System Hub count as well as deployment secrets.
const signupEnv=async(env:unknown)=>({...env as SignupEnv,...await savedChannels(env as OtpEnv)}) as SignupEnv;
export async function loader({context}:LoaderFunctionArgs){return signupPage(await signupEnv(context.cloudflare.env));}
export async function action({context,request}:ActionFunctionArgs){
 const result=await signupSubmit(await signupEnv(context.cloudflare.env),request);
 return reply(result.body,{status:result.status,headers:signupHeaders});
}
const errors:Record<string,[string,string]>={
 name:["Please tell us your ISP name and your name.","আপনার ISP-র নাম আর আপনার নামটা লিখুন।"],
 mobile:["That mobile number does not look right. Write all 11 digits.","মোবাইল নম্বরটা ঠিক মনে হচ্ছে না। ১১টা সংখ্যা লিখুন।"],
 email:["That email does not look right.","ইমেইলটা ঠিক মনে হচ্ছে না।"],
 send_failed:["We could not send the code. Please try again.","কোড পাঠানো যায়নি। আবার চেষ্টা করুন।"],
 wrong_code:["That code does not match. Check it and try again.","কোডটা মিলছে না। দেখে আবার লিখুন।"],
 code_expired:["This code has expired. Please register again.","কোডের সময় শেষ। আবার রেজিস্ট্রেশন করুন।"],
 no_more_codes:["No more codes can be sent. Please register again later.","আর কোড পাঠানো যাবে না। কিছুক্ষণ পরে আবার রেজিস্ট্রেশন করুন।"],
 subdomain:["Try another address: 3 to 32 English letters or numbers.","অন্য একটা ঠিকানা দিন: ৩ থেকে ৩২টা ইংরেজি অক্ষর বা সংখ্যা।"],
 taken:["Someone already has this address. Try another.","এই ঠিকানাটা আগেই কেউ নিয়েছেন। অন্যটা দিন।"],
 registered:["You are already registered with this mobile or email.","এই মোবাইল বা ইমেইলে আপনার রেজিস্ট্রেশন আগেই আছে।"],
 package:["Please choose a package.","একটা প্যাকেজ বেছে নিন।"],
 robot:["Please finish the security check and press the button again.","নিরাপত্তা যাচাইটা শেষ করে আবার বোতাম চাপুন।"],
 too_many:["Too many tries. Please try again in an hour.","অনেকবার চেষ্টা হয়েছে। এক ঘণ্টা পরে আবার চেষ্টা করুন।"]
};
const fieldFor:Record<string,string>={name:"company",mobile:"mobile",email:"email",subdomain:"subdomain",taken:"subdomain"};
const address=(name:string)=>name.toLowerCase().replace(/[^a-z0-9]+/g,"-").slice(0,32).replace(/^-+|-+$/g,"");
const units:Record<string,[string,string]>={day:["days","দিন"],week:["weeks","সপ্তাহ"],month:["months","মাস"],year:["years","বছর"]};
const sentBy:Record<string,[string,string]>={email:["to your email","আপনার ইমেইলে"],whatsapp:["to your WhatsApp","আপনার WhatsApp-এ"],sms:["by SMS to your mobile","আপনার মোবাইলে SMS-এ"]};
type Turnstile={render:(el:HTMLElement,o:{sitekey:string})=>string;reset:(id?:string)=>void};

export default function Signup(){
 const page=useLoaderData<typeof loader>(),fetcher=useFetcher<SignupResult>(),{language,toggle}=useUiLanguage(),bn=language==="bn";
 const t=(en:string,value:string)=>bn?value:en;
 const box=useRef<HTMLDivElement>(null),widget=useRef<string|undefined>(undefined);
 const [chosen,setChosen]=useState(page.packages[0]?.serviceId??""),[company,setCompany]=useState(""),[typed,setTyped]=useState<string|null>(null),[owner,setOwner]=useState("");
 const subdomain=typed??address(company),number=(value:number)=>value.toLocaleString(bn?"bn-BD":"en-US");
 useEffect(()=>{
  const render=()=>{const api=(window as {turnstile?:Turnstile}).turnstile;if(api&&box.current&&widget.current===undefined)widget.current=api.render(box.current,{sitekey:page.siteKey});};
  const script=document.createElement("script");
  script.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";script.async=true;script.onload=render;
  document.head.appendChild(script);
  return()=>{script.remove();widget.current=undefined;};
 },[page.siteKey]);
 // The code step stays open while a wrong code or a resend is answered.
 const [waiting,setWaiting]=useState<{id:string;channel:string}|null>(null);
 useEffect(()=>{const answer=fetcher.data;
  if(answer?.ok&&answer.stage==="code")setWaiting({id:answer.id,channel:answer.channel});
  else if(answer&&(answer.ok||answer.error==="code_expired"||answer.error==="registered"||answer.error==="taken"))setWaiting(null);
 },[fetcher.data]);
 // A token works once, so every answered attempt needs a new one.
 useEffect(()=>{if(!fetcher.data||fetcher.data.ok)return;
  (window as {turnstile?:Turnstile}).turnstile?.reset(widget.current);
  document.querySelector<HTMLInputElement>(".signup-form input[name="+(fieldFor[fetcher.data.error]??"company")+"]")?.focus();
 },[fetcher.data]);
 const done=fetcher.data?.ok&&fetcher.data.stage==="done"?fetcher.data:null,error=fetcher.data&&!fetcher.data.ok?errors[fetcher.data.error]??["Registration is not available now.","এখন রেজিস্ট্রেশন করা যাচ্ছে না।"]:null;
 return <main className="signup">
  <header><h1>{t("Run your ISP the easy way","আপনার ISP চালান সহজে")}</h1><button type="button" onClick={toggle}>{bn?"EN":"বাংলা"}</button></header>
  {done?<section className="signup-card" role="status"><h2>{t("Thank you","ধন্যবাদ")}{owner&&", "+owner}!</h2>
    <p>{done.active?t("Your ISP is switched on and the free period has started. Your software address is","আপনার ISP চালু হয়ে গেছে, ফ্রি মেয়াদ শুরু হয়েছে। আপনার সফটওয়্যারের ঠিকানা"):t("We have your registration. Your software address will be","আপনার রেজিস্ট্রেশন পেয়ে গেছি। আপনার সফটওয়্যারের ঠিকানা হবে")} <strong>{done.domain}</strong></p>
    {done.active&&<p><a href={"https://"+done.domain+"/forgot-password"}>{t("Set your password","আপনার পাসওয়ার্ড দিন")}</a>. {t("Choose Mobile OTP and enter your mobile number. The code comes to your email or phone.","মোবাইল ওটিপি বেছে মোবাইল নম্বর দিন। কোড আপনার ইমেইল বা ফোনে যাবে।")}</p>}</section>:null}
  {!done&&waiting&&<section className="signup-form">
   <fetcher.Form method="post" className="signup-code"><input type="hidden" name="step" value="code"/><input type="hidden" name="id" value={waiting.id}/>
    <label>{t("We sent a 6-digit code","৬ সংখ্যার একটা কোড পাঠিয়েছি")} {t(...sentBy[waiting.channel])}<input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus/></label>
    {error&&<p className="signup-error" role="alert">{t(...error)}</p>}
    <button type="submit" className="signup-submit" disabled={fetcher.state!=="idle"}>{t("Confirm","নিশ্চিত করুন")}</button>
   </fetcher.Form>
   <fetcher.Form method="post"><input type="hidden" name="step" value="again"/><input type="hidden" name="id" value={waiting.id}/>
    <button type="submit" disabled={fetcher.state!=="idle"}>{t("No code? Send it another way","কোড পাননি? অন্যভাবে পাঠান")}</button></fetcher.Form>
  </section>}
  <fetcher.Form method="post" className="signup-form" hidden={!!done||!!waiting}>
   <p className="signup-hello">{page.free.count>0?<>{t("Use it free for the first ","প্রথম ")}<strong>{number(page.free.count)} {t(...units[page.free.unit])}</strong>{t(". No money needed now."," ফ্রি চালিয়ে দেখুন। এখন কোনো টাকা লাগবে না।")}</>:t("Tell us a little about your ISP. It takes about a minute.","আপনার ISP সম্পর্কে একটু বলুন। এক মিনিটেই হয়ে যাবে।")}</p>
   <label>{t("What is your ISP called?","আপনার ISP-র নাম কী?")}<input name="company" value={company} onChange={e=>setCompany(e.target.value)} maxLength={120} required autoComplete="organization"/></label>
   <label>{t("Your name","আপনার নাম")}<input name="owner" value={owner} onChange={e=>setOwner(e.target.value)} maxLength={120} required autoComplete="name"/></label>
   <label>{t("Your mobile number","আপনার মোবাইল নম্বর")}<input name="mobile" type="tel" inputMode="tel" placeholder="01XXXXXXXXX" maxLength={17} required autoComplete="tel"/></label>
   <label>{t("Email (the code comes here)","ইমেইল (কোড এখানে যাবে)")}<input name="email" type="email" maxLength={254} required autoComplete="email"/></label>
   <label>{t("Your software address (filled for you, change it if you like)","আপনার সফটওয়্যারের ঠিকানা (নাম থেকে নিজেই বসবে, চাইলে বদলান)")}<span className="signup-address"><input name="subdomain" value={subdomain} onChange={e=>setTyped(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g,""))} placeholder="myisp" minLength={3} maxLength={32} required autoCapitalize="none"/><span>.{page.base}</span></span></label>
   <fieldset className="signup-packages"><legend>{t("Which package suits you?","কোন প্যাকেজটা আপনার জন্য?")}</legend>
    {page.packages.map(pack=><label key={pack.serviceId} data-chosen={chosen===pack.serviceId||undefined}>
     <input type="radio" name="serviceId" value={pack.serviceId} checked={chosen===pack.serviceId} onChange={()=>setChosen(pack.serviceId)}/>
     <strong>{bn?pack.nameBn:pack.nameEn}</strong>
     {pack.fromMinor!==null&&<span>৳{number(pack.fromMinor/100)}{t(" / month from"," / মাস থেকে")}</span>}
     <small>{t("Branches","ব্রাঞ্চ")}: {pack.branchLimit===null?t("unlimited","যত খুশি"):number(pack.branchLimit)}</small>
     <details><summary>{t("What is inside","কী কী পাবেন")}</summary><small>{pack.modules.filter(key=>key!=="dashboard").map(key=>moduleNames[key as keyof typeof moduleNames]?.[bn?1:0]??key).join(", ")}</small></details>
    </label>)}
   </fieldset>
   <div ref={box} className="signup-check"/>
   {error&&<p className="signup-error" role="alert">{t(...error)}</p>}
   <button type="submit" className="signup-submit" disabled={fetcher.state!=="idle"}>{fetcher.state!=="idle"?t("Sending…","পাঠানো হচ্ছে…"):t("Start now","শুরু করুন")}</button>
  </fetcher.Form>
 </main>;
}
