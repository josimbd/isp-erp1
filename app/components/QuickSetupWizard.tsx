import {Form,Link,useFetcher,useLoaderData,useLocation,useNavigation,useRevalidator} from "react-router";
import {useRef,useState,type FormEvent} from "react";
import {quickSetupPath,setupComplete} from "../lib/quick-setup";
import type {QuickSetupSnapshot} from "../lib/quick-setup.server";
import {useUiLanguage} from "../lib/use-ui-language";
import "../styles/quick-setup.css";

function RouterStep({present,verified}:{present:boolean;verified:boolean}){
 const {language}=useUiLanguage(),bn=language==="bn";
 const t=(en:string,bnText:string)=>bn?bnText:en;
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[failed,setFailed]=useState(false);
 const lock=useRef(false),revalidator=useRevalidator();
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(lock.current)return;lock.current=true;
  const form=event.currentTarget,fields=new FormData(form);
  setBusy(true);setFailed(false);setNotice("");
  try{
   // Reuse the existing protected API-SSL Save & Test operation.
   const response=await fetch("/api/mikrotik/routers",{method:"POST",body:fields,credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"}});
   const result=await response.json().catch(()=>({})) as {success?:boolean};
   if(!response.ok||!result.success)throw Error("Connection not verified");
   form.reset();setNotice(t("Router verified and saved.","রাউটার যাচাই ও সংরক্ষণ হয়েছে।"));await revalidator.revalidate();
  }catch{setFailed(true);setNotice(t("Connection not verified. Check the router settings and try again.","সংযোগ যাচাই হয়নি। রাউটার সেটিংস দেখে আবার চেষ্টা করুন।"));}
  finally{for(const input of form.querySelectorAll<HTMLInputElement>('input[type="password"]'))input.value="";fields.delete("password");lock.current=false;setBusy(false);}
 }
 return <>{verified?<p role="status">{t("A saved router has a successful connection test. Current online status is not checked here.","রাউটারের সংরক্ষিত সংযোগ পরীক্ষা সফল। বর্তমান অনলাইন অবস্থা এখানে যাচাই করা হয়নি।")}</p>:present?<p>{t("A router is already saved. Test it in the existing router manager; no settings will be overwritten here.","একটি রাউটার আগে থেকেই আছে। রাউটার ম্যানেজারে পরীক্ষা করুন; এখানে সেটিংস বদলানো হবে না।")}</p>:<form onSubmit={submit} className="quick-setup-form"><fieldset disabled={busy}><legend>{t("API-SSL router connection","API-SSL রাউটার সংযোগ")}</legend>
 <input type="hidden" name="op" value="save-test"/><input type="hidden" name="quick_setup" value="1"/>
 <label>{t("Router name","রাউটারের নাম")}<input name="name" maxLength={80} required/></label>
 <label>{t("IP address or domain","আইপি বা ডোমেইন")}<input name="host" maxLength={253} required autoComplete="off"/></label>
 <label>{t("API-SSL port","API-SSL পোর্ট")}<input type="number" name="port" min={1} max={65535} required/></label>
 <label>{t("Username","ইউজারনেম")}<input name="username" maxLength={128} required autoComplete="off"/></label>
 <label>{t("Password","পাসওয়ার্ড")}<input type="password" name="password" autoComplete="new-password" maxLength={256} required/></label>
 <label>{t("Timeout (seconds)","টাইমআউট (সেকেন্ড)")}<input type="number" name="timeoutSeconds" min={5} max={30} required/></label>
 <p>{t("This uses the existing verified router connection workflow. A successful test saves the encrypted credentials; no subscriber changes are requested.","বিদ্যমান রাউটার সংযোগ পদ্ধতিতে পরীক্ষা হবে। সফল হলে এনক্রিপ্ট করা তথ্য সেভ হবে; কোনো গ্রাহকের সংযোগ বদলানো হবে না।")}</p>
 <button className="quick-setup-primary" type="submit">{busy?t("Testing…","পরীক্ষা চলছে…"):t("Save & Test Connection","সেভ ও সংযোগ পরীক্ষা")}</button></fieldset></form>}
 {notice&&<p role={failed?"alert":"status"}>{notice}</p>}
 <Link to="/modules/mikrotik">{t("Open Router Manager","রাউটার ম্যানেজার খুলুন")}</Link></>;
}
function PackageStep({ready}:{ready:boolean}){
 const {language}=useUiLanguage(),bn=language==="bn",t=(en:string,bnText:string)=>bn?bnText:en;
 const fetcher=useFetcher<{ok?:boolean;error?:string}>();
 return <>{ready?<p role="status">{t("At least one active package is saved.","কমপক্ষে একটি সক্রিয় প্যাকেজ সেভ আছে।")}</p>:
 <fetcher.Form action="/configuration/package" method="post" className="quick-setup-form"><fieldset disabled={fetcher.state!=="idle"}><legend>{t("Create first service package","প্রথম ইন্টারনেট প্যাকেজ তৈরি করুন")}</legend>
 <input type="hidden" name="quick_setup" value="1"/><input type="hidden" name="intent" value="create"/><input type="hidden" name="status" value="active"/>
 <label>{t("Package name","প্যাকেজের নাম")}<input name="name" maxLength={120} required/></label>
 <label>{t("Speed (Mbps)","স্পিড (Mbps)")}<input name="speed_mbps" type="number" min={1} max={100000} required/></label>
 <label>{t("Monthly bill","মাসিক বিল")}<input name="price" type="number" min={0} max={100000000} step="0.01" required/></label>
 <label>{t("Duration (days)","মেয়াদ (দিন)")}<input name="duration_days" type="number" min={1} max={3650} required/></label>
 <button className="quick-setup-primary" type="submit">{t("Save package","প্যাকেজ সেভ করুন")}</button>
 </fieldset></fetcher.Form>}
 {fetcher.data?.error&&<p role="alert">{t("Package was not saved. Check the Package Manager for required fields.","প্যাকেজ সেভ হয়নি। প্যাকেজ ম্যানেজারে প্রয়োজনীয় ঘরগুলো দেখুন।")}</p>}
 <Link to="/configuration/package">{t("Open Package Manager (profiles and advanced fields)","প্যাকেজ ম্যানেজার (প্রোফাইল ও অন্যান্য তথ্য)")}</Link></>;
}

export default function QuickSetupWizard(){
 const d=useLoaderData<QuickSetupSnapshot>(),location=useLocation(),navigation=useNavigation();
 const {language}=useUiLanguage(),bn=language==="bn",t=(en:string,bnText:string)=>bn?bnText:en;
 const requested=Number(new URLSearchParams(location.search).get("step")),step=Number.isInteger(requested)&&requested>=1&&requested<=d.step?requested:d.step;
 const titles=[t("Company & support","প্রতিষ্ঠান ও সাপোর্ট"),t("Router connection","রাউটার সংযোগ"),t("Internet packages","ইন্টারনেট প্যাকেজ"),t("Optional integrations","ঐচ্ছিক ইন্টিগ্রেশন")];
 const busy=navigation.state!=="idle",complete=setupComplete(d.state);
 const unavailable=<p role="status">{t("This setup area is not currently available for your account. Continue later or ask your platform administrator.","এই সেটআপটি আপনার অ্যাকাউন্টে এখন চালু নেই। পরে করুন বা প্ল্যাটফর্ম অ্যাডমিনের সাথে যোগাযোগ করুন।")}</p>;
 return <main className="quick-setup" data-section-key="quick-setup"><nav aria-label={t("Settings","সেটিংস")}><Link to="/settings">{t("Settings","সেটিংস")}</Link> / {t("Quick Setup","দ্রুত সেটআপ")}</nav>
 <h1>{t("ISP Quick Setup Wizard","আইএসপি দ্রুত সেটআপ")}</h1>
 <p>{t("Four guided steps. Your existing settings remain available and can be edited later.","চারটি সহজ ধাপ। আগের সেটিংস অক্ষত থাকবে এবং পরে এডিট করতে পারবেন।")}</p>
 {complete&&<p role="status">{t("Setup marked complete. Integration readiness is managed separately.","সেটআপ সম্পন্ন হিসেবে চিহ্নিত। ইন্টিগ্রেশনের অবস্থা আলাদাভাবে দেখুন।")}</p>}
 <ol className="quick-setup-steps">{titles.map((title,i)=><li key={title} aria-current={step===i+1?"step":undefined}>
 {i+1<=d.step?<Link to={quickSetupPath+"?step="+(i+1)}>{i+1}. {title}</Link>:<span>{i+1}. {title}</span>}</li>)}</ol>
 <section className="quick-setup-card"><h2>{step}. {titles[step-1]}</h2>
 {step===1&&(d.brandAllowed&&d.brand?<Form method="post" encType="multipart/form-data" className="quick-setup-form"><fieldset disabled={busy}><legend>{t("Company information","প্রতিষ্ঠানের তথ্য")}</legend>
 <input type="hidden" name="intent" value="save-brand"/><input type="hidden" name="revision" value={d.brand.revision}/>
 <label>{t("Company name","প্রতিষ্ঠানের নাম")}<input defaultValue={d.brand.companyName} name="companyName" maxLength={150} required/></label>
 <label>{t("Support helpline","সাপোর্ট হেল্পলাইন")}<input defaultValue={d.brand.helpline} name="helpline" maxLength={45} required/></label>
 <label>{t("Office & support address","অফিস ও সাপোর্ট ঠিকানা")}<textarea defaultValue={d.brand.address} name="address" maxLength={500} required rows={3}/></label>
 {d.brand.logoAsset&&<img className="quick-setup-logo" alt={t("Saved company logo","সংরক্ষিত লোগো")} src={"/ui-assets/"+d.brand.logoAsset}/>}
 {d.canUpload&&<label>{t("Company logo","প্রতিষ্ঠানের লোগো")}<input type="file" accept="image/png,image/jpeg,image/webp" name="logo" required={!d.brand.logoAsset}/></label>}
 <button type="submit" className="quick-setup-primary" disabled={!d.brand.logoAsset&&!d.canUpload}>{t("Save & continue","সেভ ও পরবর্তী ধাপ")}</button>
 </fieldset><Link to="/settings/customizer">{t("Edit appearance in Settings","সেটিংসে ডিজাইন এডিট করুন")}</Link></Form>:unavailable)}
 {step===2&&(d.routerAllowed?<RouterStep present={d.routerPresent} verified={d.ready.router}/>:unavailable)}
 {step===3&&(d.packageAllowed?<PackageStep ready={d.ready.package}/>:unavailable)}
 {step===4&&<>
 <p>{t("Configure the gateways you are authorized to use. Credentials are entered only in their existing Settings pages. This wizard never sends a payment, SMS or WhatsApp message.","অনুমোদিত গেটওয়ে সেটিংস থেকে কনফিগার করুন। তথ্য বিদ্যমান সেটিংসেই দেওয়া হবে। উইজার্ড থেকে কোনো পেমেন্ট, এসএমএস বা হোয়াটসঅ্যাপ বার্তা পাঠানো হবে না।")}</p>
 {d.paymentAllowed&&<p><Link to="/settings/payments">{t("bKash / Nagad & payment gateways","বিকাশ / নগদ ও পেমেন্ট গেটওয়ে")}</Link></p>}
 {d.relayAllowed&&<p><Link to="/settings/network-connectors">{t("SMS / WhatsApp relay settings","এসএমএস / হোয়াটসঅ্যাপ রিলে সেটিংস")}</Link></p>}
 <p>{t("Unavailable gateways require separate platform authorization. Finishing does not activate or verify any integration.","অনুপলব্ধ গেটওয়ের জন্য প্ল্যাটফর্ম অনুমতি প্রয়োজন। উইজার্ড শেষ করলেই ইন্টিগ্রেশন চালু বা যাচাই হয় না।")}</p>
 <Form method="post" className="quick-setup-buttons"><input type="hidden" name="expected" value={d.expected??""}/>
 <button type="submit" name="intent" value="finish" className="quick-setup-primary" disabled={busy}>{t("Finish setup review","সেটআপ রিভিউ শেষ করুন")}</button>
 <button type="submit" name="intent" value="skip-integrations" disabled={busy}>{t("Skip optional integrations","ঐচ্ছিক ইন্টিগ্রেশন বাদ দিন")}</button></Form>
 </>}
 <footer className="quick-setup-buttons">{step>1&&<Link to={quickSetupPath+"?step="+(step-1)}>{t("Previous","আগের ধাপ")}</Link>}
 {step<d.step&&<Link className="quick-setup-primary" to={quickSetupPath+"?step="+(step+1)}>{t("Next","পরবর্তী ধাপ")}</Link>}
 <Form method="post"><input type="hidden" name="expected" value={d.expected??""}/><button type="submit" name="intent" value="later" disabled={busy}>{t("Continue later","পরে শেষ করুন")}</button></Form></footer>
 </section></main>;
}
