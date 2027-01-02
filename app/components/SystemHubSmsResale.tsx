import {useEffect,useState,type FormEvent} from "react";

type Account={account_id:string;label:string;parent_account_id:string|null;enabled:number;balance_paisa:number;low_balance_paisa:number;signed:number;topup_customer_id:number|null;rates:Record<string,number>};
type Overview={ok:boolean;error?:string;provider?:string|null;accounts?:Account[]};
const api="/api/system-hub/joslink-sms";
const taka=(paisa:number)=>"৳"+(paisa/100).toFixed(2);

/** Owner page for JOSLink SMS resale. Each change asks for the System Hub PIN.
 * A new or rotated account token is shown once, here only. */
export function SystemHubSmsResale({bn}:{bn:boolean}){
 const tr=(en:string,bangla:string)=>bn?bangla:en;
 const [data,setData]=useState<Overview|null>(null),[notice,setNotice]=useState(""),[token,setToken]=useState<{account:string;token:string}|null>(null),[busy,setBusy]=useState(false);
 const load=async()=>{try{const r=await fetch(api,{credentials:"same-origin",cache:"no-store"});setData(await r.json() as Overview);}catch{setData({ok:false,error:"UNAVAILABLE"});}};
 useEffect(()=>{void load();},[]);
 async function change(body:Record<string,unknown>,done:string){
  if(busy)return;setBusy(true);setNotice("");
  try{
   const r=await fetch(api,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
   const d=await r.json() as {ok:boolean;error?:string;token?:string;account_id?:string};
   if(!r.ok||!d.ok){setNotice(tr("Not saved: ","সংরক্ষণ হয়নি: ")+(d.error??"ERROR"));return;}
   if(d.token&&d.account_id)setToken({account:d.account_id,token:d.token});
   setNotice(done);await load();
  }catch{setNotice(tr("Not saved. Try again.","সংরক্ষণ হয়নি। আবার চেষ্টা করুন।"));}
  finally{setBusy(false);}
 }
 const submit=(build:(v:FormData)=>Record<string,unknown>,done:string)=>(event:FormEvent<HTMLFormElement>)=>{
  event.preventDefault();const form=event.currentTarget,v=new FormData(form);
  void change({...build(v),pin:String(v.get("pin")??"")},done).then(()=>form.reset());
 };
 const pin=<label>{tr("Hub PIN","হাব PIN")}<input name="pin" type="password" autoComplete="off" inputMode="numeric" pattern="[0-9]{8,16}" minLength={8} maxLength={16} required/></label>;
 if(!data)return <p role="status">{tr("Loading…","লোড হচ্ছে…")}</p>;
 if(!data.ok)return <div className="hub-native"><p>{data.error==="SMS_RESALE_OFF"?tr("JOSLink SMS resale is off on this installation. Set JOSLINK_SMS_HOST to on in Cloudflare to use it.","এই ইনস্টলেশনে JOSLink SMS বিক্রি বন্ধ। চালু করতে Cloudflare-এ JOSLINK_SMS_HOST=on দিন।"):tr("SMS resale is unavailable right now.","SMS বিক্রি এখন পাওয়া যাচ্ছে না।")}</p></div>;
 const accounts=data.accounts??[];
 return <section className="hub-gw" aria-label={tr("JOSLink SMS resale","JOSLink SMS বিক্রি")}>
  <p>{tr("Your SMS gateway stays in this installation. Client ISPs and their POPs only get an account token and see their own balance, rates and report.","আপনার SMS গেটওয়ে এই ইনস্টলেশনেই থাকে। ক্লায়েন্ট ISP ও তাদের POP শুধু একটা অ্যাকাউন্ট টোকেন পায়, আর নিজের ব্যালান্স, রেট ও রিপোর্ট দেখে।")}</p>
  {notice&&<p className="hub-notice" role="status">{notice}</p>}
  {token&&<div className="hub-notice" role="alert"><p>{tr("New token for ","নতুন টোকেন: ")}<strong>{token.account}</strong>. {tr("Copy it now; it is not shown again.","এখনই কপি করুন, আর দেখানো হবে না।")}</p><code>{token.token}</code> <button type="button" className="hub-3d" onClick={()=>{void navigator.clipboard?.writeText(token.token);}}>{tr("Copy","কপি")}</button> <button type="button" className="hub-3d" onClick={()=>setToken(null)}>{tr("Done","শেষ")}</button></div>}
  <form className="hub-form" onSubmit={submit(v=>({op:"host-provider",provider:String(v.get("provider")??"")}),tr("Gateway saved.","গেটওয়ে সেভ হয়েছে।"))}>
   <h3>{tr("Your sending gateway","আপনার পাঠানোর গেটওয়ে")}: {data.provider??tr("not selected","বাছাই হয়নি")}</h3>
   <label>{tr("Gateway ID from SMS & WhatsApp","SMS ও WhatsApp থেকে গেটওয়ে আইডি")}<input name="provider" required maxLength={64} pattern="[a-z0-9_-]+"/></label>{pin}<button className="hub-3d" disabled={busy}>{tr("Save","সেভ")}</button>
  </form>
  <div className="hub-table-wrap"><table className="hub-table"><caption>{tr("Accounts","অ্যাকাউন্ট")}</caption>
   <thead><tr><th scope="col">{tr("Account","অ্যাকাউন্ট")}</th><th scope="col">{tr("Under","অধীনে")}</th><th scope="col">{tr("Balance","ব্যালান্স")}</th><th scope="col">{tr("Non-masking rate","নন-মাস্কিং রেট")}</th><th scope="col">{tr("Masking rate","মাস্কিং রেট")}</th><th scope="col">{tr("Status","অবস্থা")}</th></tr></thead>
   <tbody>{accounts.length?accounts.map(a=><tr key={a.account_id}><th scope="row">{a.label}<br/><small><code>{a.account_id}</code></small></th><td>{a.parent_account_id??"—"}</td><td className={a.balance_paisa<=a.low_balance_paisa?"hub-gw-bad":undefined}>{taka(a.balance_paisa)}</td><td>{a.rates.non_masking!==undefined?taka(a.rates.non_masking):"—"}</td><td>{a.rates.masking!==undefined?taka(a.rates.masking):"—"}</td><td>{a.enabled?tr("On","চালু"):tr("Off","বন্ধ")}</td></tr>)
    :<tr><td colSpan={6}>{tr("No accounts yet.","এখনো কোনো অ্যাকাউন্ট নেই।")}</td></tr>}</tbody></table></div>
  <form className="hub-form" onSubmit={submit(v=>({op:"create",account_id:String(v.get("account_id")??""),label:String(v.get("label")??"")}),tr("Account created.","অ্যাকাউন্ট তৈরি হয়েছে।"))}>
   <h3>{tr("Add client ISP","ক্লায়েন্ট ISP যোগ")}</h3>
   <label>{tr("Account ID (a-z, 0-9, -)","অ্যাকাউন্ট আইডি (a-z, 0-9, -)")}<input name="account_id" required maxLength={63} pattern="[a-z0-9][a-z0-9-]*[a-z0-9]"/></label>
   <label>{tr("Name","নাম")}<input name="label" required maxLength={120}/></label>{pin}<button className="hub-3d" disabled={busy}>{tr("Create","তৈরি")}</button>
  </form>
  <form className="hub-form" onSubmit={submit(v=>({op:"rate",account_id:String(v.get("account_id")??""),sms_type:String(v.get("sms_type")??""),rate_paisa:Math.round(Number(v.get("rate"))*100)}),tr("Rate saved.","রেট সেভ হয়েছে।"))}>
   <h3>{tr("Set rate per SMS","প্রতি SMS-এর রেট")}</h3>
   <label>{tr("Account","অ্যাকাউন্ট")}<select name="account_id" required>{accounts.filter(a=>!a.parent_account_id).map(a=><option key={a.account_id} value={a.account_id}>{a.label}</option>)}</select></label>
   <label>{tr("Type","ধরন")}<select name="sms_type"><option value="non_masking">{tr("Non-masking","নন-মাস্কিং")}</option><option value="masking">{tr("Masking","মাস্কিং")}</option></select></label>
   <label>{tr("Rate (৳)","রেট (৳)")}<input name="rate" type="number" step="0.01" min="0.01" max="1000" required/></label>{pin}<button className="hub-3d" disabled={busy}>{tr("Save","সেভ")}</button>
  </form>
  <form className="hub-form" onSubmit={submit(v=>({op:"credit",account_id:String(v.get("account_id")??""),amount_paisa:Math.round(Number(v.get("amount"))*100),reference:String(v.get("reference")??"")}),tr("Balance added.","ব্যালান্স যোগ হয়েছে।"))}>
   <h3>{tr("Add balance","ব্যালান্স যোগ")}</h3>
   <label>{tr("Account","অ্যাকাউন্ট")}<select name="account_id" required>{accounts.filter(a=>!a.parent_account_id).map(a=><option key={a.account_id} value={a.account_id}>{a.label}</option>)}</select></label>
   <label>{tr("Amount (৳)","টাকা (৳)")}<input name="amount" type="number" step="0.01" min="0.01" required/></label>
   <label>{tr("Payment reference (bKash/Nagad TrxID)","পেমেন্ট রেফারেন্স (bKash/Nagad TrxID)")}<input name="reference" required maxLength={120}/></label>{pin}<button className="hub-3d" disabled={busy}>{tr("Add","যোগ")}</button>
  </form>
  <form className="hub-form" onSubmit={submit(v=>({op:"link-customer",account_id:String(v.get("account_id")??""),customer_id:Number(v.get("customer_id"))}),tr("Automatic top-up linked.","স্বয়ংক্রিয় টপআপ যুক্ত হয়েছে।"))}>
   <h3>{tr("Automatic top-up","স্বয়ংক্রিয় টপআপ")}</h3>
   <p>{tr("Make one customer record for the ISP in this ERP. Every bKash, Nagad or cash payment on that customer from now on is added to the ISP's SMS balance once.","এই ERP-তে ISP-এর জন্য একটা গ্রাহক রেকর্ড রাখুন। এখন থেকে সেই গ্রাহকের প্রতিটা bKash, Nagad বা ক্যাশ পেমেন্ট একবার করে ISP-এর SMS ব্যালান্সে যোগ হবে।")}</p>
   <label>{tr("Account","অ্যাকাউন্ট")}<select name="account_id" required>{accounts.filter(a=>!a.parent_account_id).map(a=><option key={a.account_id} value={a.account_id}>{a.label}{a.topup_customer_id?" · #"+a.topup_customer_id:""}</option>)}</select></label>
   <label>{tr("Customer ID","গ্রাহক আইডি")}<input name="customer_id" type="number" min="1" step="1" required/></label>{pin}<button className="hub-3d" disabled={busy}>{tr("Link","যুক্ত করুন")}</button>
  </form>
  <form className="hub-form" onSubmit={submit(v=>v.get("action")==="rotate"?{op:"rotate",account_id:String(v.get("account_id")??"")}:{op:"enabled",account_id:String(v.get("account_id")??""),enabled:v.get("action")==="on"},tr("Saved.","সেভ হয়েছে।"))}>
   <h3>{tr("Account access","অ্যাকাউন্টের প্রবেশ")}</h3>
   <label>{tr("Account","অ্যাকাউন্ট")}<select name="account_id" required>{accounts.map(a=><option key={a.account_id} value={a.account_id}>{a.label}</option>)}</select></label>
   <label>{tr("Action","কাজ")}<select name="action"><option value="off">{tr("Turn off","বন্ধ")}</option><option value="on">{tr("Turn on","চালু")}</option><option value="rotate">{tr("New token","নতুন টোকেন")}</option></select></label>{pin}<button className="hub-3d" disabled={busy}>{tr("Save","সেভ")}</button>
  </form>
 </section>;
}
