import {useEffect,useState,type FormEvent} from "react";

type ChannelRow={channel:string;payment:boolean;separate:boolean;single:boolean};
type Charge={percent_bp:number;fixed_paisa:number;fee_bearer:string};
type Isp={account_id:string;label:string;enabled:number;modes:Record<string,string>;charges:Record<string,Charge>;payout:{frequency:string;weekday:number|null;method:string;destination_label:string|null};payable_paisa:number;collected_paisa:number;charges_paisa:number};
type Batch={batch_id:number;account_id:string;amount_paisa:number;status:string;created_at_ms:number};
type MessageRate={account_id:string;channel:string;rate_paisa:number;daily_cap:number;sent_today:number};
type Route={trx_ref:string;biller_id:string;account_id:string;amount_minor:number;state:string};
type Paybill={enabled:boolean;vault_ready?:boolean;signing_ready?:boolean;billers?:{biller_id:string;enabled:number}[];isps?:{account_id:string;origin:string}[];sources?:string[];open_routes?:Route[]};
type Made={biller_id:string;credentials:{username:string;password:string;keyValue:string};endpoints:Record<string,string>};
type Overview={ok:boolean;error?:string;channels?:ChannelRow[];isps?:Isp[];batches?:Batch[];messaging?:{whatsapp_provider:string|null;email_ready:boolean;rates:MessageRate[]};paybill?:Paybill};
const api="/api/system-hub/joslink-shared";
const taka=(paisa:number)=>"৳"+(paisa/100).toFixed(2);
const names:Record<string,[string,string]>={
 bkash_checkout:["bKash Tokenized","bKash Tokenized"],nagad_checkout:["Nagad","Nagad"],bkash_paybill:["bKash PayBill","bKash PayBill"],nagad_paybill:["Nagad PayBill","Nagad PayBill"],
 portal:["Customer portal","গ্রাহক পোর্টাল"],sms:["SMS","SMS"],email:["Email","ইমেইল"],whatsapp:["WhatsApp","WhatsApp"],telegram:["Telegram","Telegram"],
};

/** Owner page: for each client ISP and each payment or message channel, the
 * ISP's own setup or the owner's. Each change asks for the System Hub PIN. */
export function SystemHubSharedChannels({bn}:{bn:boolean}){
 const tr=(en:string,bangla:string)=>bn?bangla:en;
 const name=(c:string)=>names[c]?.[bn?1:0]??c;
 const modeName=(m:string)=>m==="separate"?tr("Ours, separate","আমাদের, আলাদা"):m==="single"?tr("Ours, one shared","আমাদের, একটাই"):tr("Own","নিজের");
 const [data,setData]=useState<Overview|null>(null),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false),[made,setMade]=useState<Made|null>(null);
 const load=async()=>{try{const r=await fetch(api,{credentials:"same-origin",cache:"no-store"});setData(await r.json() as Overview);}catch{setData({ok:false,error:"UNAVAILABLE"});}};
 useEffect(()=>{void load();},[]);
 async function change(body:Record<string,unknown>,done:string){
  if(busy)return;setBusy(true);setNotice("");
  try{
   const r=await fetch(api,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
   const d=await r.json() as {ok:boolean;error?:string}&Partial<Made>;
   if(!r.ok||!d.ok){setNotice(tr("Not saved: ","সংরক্ষণ হয়নি: ")+(d.error??"ERROR"));return;}
   if(d.credentials&&d.endpoints&&d.biller_id)setMade({biller_id:d.biller_id,credentials:d.credentials,endpoints:d.endpoints});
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
 if(!data.ok)return <div className="hub-native"><p>{data.error==="SHARED_CHANNELS_OFF"?tr("Shared channels are off on this installation. They need JOSLINK_SMS_HOST and JOSLINK_SHARED_CHANNELS set to on in Cloudflare.","এই ইনস্টলেশনে শেয়ার্ড চ্যানেল বন্ধ। চালু করতে Cloudflare-এ JOSLINK_SMS_HOST ও JOSLINK_SHARED_CHANNELS দুটোই on দিন।"):tr("Shared channels are unavailable right now.","শেয়ার্ড চ্যানেল এখন পাওয়া যাচ্ছে না।")}</p></div>;
 const channels=data.channels??[],isps=data.isps??[],batches=data.batches??[],messaging=data.messaging;
 const payments=channels.filter(c=>c.payment),paybill=data.paybill;
 const ispSelect=<label>{tr("ISP","ISP")}<select name="account_id" required>{isps.map(a=><option key={a.account_id} value={a.account_id}>{a.label}</option>)}</select></label>;
 return <section className="hub-gw" aria-label={tr("Shared payments & messaging","শেয়ার্ড পেমেন্ট ও মেসেজিং")}>
  <p>{tr("Every ISP starts on its own setup. Turn an option on here first, then choose it for an ISP. Money received for an ISP is kept in its own ledger, and leaves only through a payout you approve.","প্রতিটা ISP শুরুতে নিজের সেটআপে থাকে। আগে এখানে অপশন চালু করুন, তারপর ISP-এর জন্য বাছুন। ISP-এর জন্য আসা টাকা তার নিজের খাতায় থাকে, আর শুধু আপনার অনুমোদিত পেআউটেই বের হয়।")}</p>
  {notice&&<p className="hub-notice" role="status">{notice}</p>}
  <div className="hub-table-wrap"><table className="hub-table"><caption>{tr("Options","অপশন")}</caption>
   <thead><tr><th scope="col">{tr("Channel","চ্যানেল")}</th><th scope="col">{tr("Ours, separate per ISP","আমাদের, প্রতি ISP আলাদা")}</th><th scope="col">{tr("Ours, one shared (by client code)","আমাদের, একটাই (ক্লায়েন্ট কোডে)")}</th></tr></thead>
   <tbody>{channels.map(c=><tr key={c.channel}><th scope="row">{name(c.channel)}</th><td>{c.separate?tr("On","চালু"):tr("Off","বন্ধ")}</td><td>{c.payment?(c.single?tr("On","চালু"):tr("Off","বন্ধ")):"—"}</td></tr>)}</tbody></table></div>
  <form className="hub-form" onSubmit={submit(v=>({op:"option",channel:String(v.get("channel")??""),option:String(v.get("option")??""),enabled:v.get("action")==="on"}),tr("Option saved.","অপশন সেভ হয়েছে।"))}>
   <h3>{tr("Turn an option on or off","অপশন চালু বা বন্ধ")}</h3>
   <label>{tr("Channel","চ্যানেল")}<select name="channel">{channels.map(c=><option key={c.channel} value={c.channel}>{name(c.channel)}</option>)}</select></label>
   <label>{tr("Option","অপশন")}<select name="option"><option value="separate">{modeName("separate")}</option><option value="single">{modeName("single")}</option></select></label>
   <label>{tr("Action","কাজ")}<select name="action"><option value="on">{tr("Turn on","চালু")}</option><option value="off">{tr("Turn off","বন্ধ")}</option></select></label>{pin}<button className="hub-3d" disabled={busy}>{tr("Save","সেভ")}</button>
  </form>
  <div className="hub-table-wrap"><table className="hub-table"><caption>{tr("ISPs","ISP")}</caption>
   <thead><tr><th scope="col">ISP</th>{channels.map(c=><th key={c.channel} scope="col">{name(c.channel)}</th>)}<th scope="col">{tr("Collected","আদায়")}</th><th scope="col">{tr("Charges","চার্জ")}</th><th scope="col">{tr("Owed to ISP","ISP পাবে")}</th></tr></thead>
   <tbody>{isps.length?isps.map(a=><tr key={a.account_id}><th scope="row">{a.label}{!a.enabled&&<><br/><small>{tr("Off","বন্ধ")}</small></>}</th>{channels.map(c=><td key={c.channel}>{modeName(a.modes[c.channel]??"own")}</td>)}<td>{taka(a.collected_paisa)}</td><td>{taka(a.charges_paisa)}</td><td className={a.payable_paisa<0?"hub-gw-bad":undefined}>{taka(a.payable_paisa)}</td></tr>)
    :<tr><td colSpan={channels.length+4}>{tr("No ISP accounts yet. Add them in JOSLink SMS resale.","এখনো কোনো ISP অ্যাকাউন্ট নেই। JOSLink SMS বিক্রি থেকে যোগ করুন।")}</td></tr>}</tbody></table></div>
  <form className="hub-form" onSubmit={submit(v=>({op:"mode",account_id:String(v.get("account_id")??""),channel:String(v.get("channel")??""),mode:String(v.get("mode")??"")}),tr("Setup saved.","সেটআপ সেভ হয়েছে।"))}>
   <h3>{tr("Choose an ISP's setup","ISP-এর সেটআপ বাছুন")}</h3>{ispSelect}
   <label>{tr("Channel","চ্যানেল")}<select name="channel">{channels.map(c=><option key={c.channel} value={c.channel}>{name(c.channel)}</option>)}</select></label>
   <label>{tr("Setup","সেটআপ")}<select name="mode"><option value="own">{modeName("own")}</option><option value="separate">{modeName("separate")}</option><option value="single">{modeName("single")}</option></select></label>{pin}<button className="hub-3d" disabled={busy||!isps.length}>{tr("Save","সেভ")}</button>
  </form>
  <form className="hub-form" onSubmit={submit(v=>({op:"charge",account_id:String(v.get("account_id")??""),channel:String(v.get("channel")??""),percent_bp:Math.round(Number(v.get("percent"))*100),fixed_paisa:Math.round(Number(v.get("fixed"))*100),fee_bearer:String(v.get("fee_bearer")??"")}),tr("Charge saved.","চার্জ সেভ হয়েছে।"))}>
   <h3>{tr("Charge per payment","প্রতি পেমেন্টে চার্জ")}</h3>
   <p>{tr("Percent and a fixed amount add up. New payments use the new charge; recorded ones keep theirs.","শতাংশ আর নির্দিষ্ট টাকা যোগ হয়। নতুন পেমেন্টে নতুন চার্জ কাটবে, আগের পেমেন্টে আগেরটাই থাকবে।")}</p>{ispSelect}
   <label>{tr("Channel","চ্যানেল")}<select name="channel">{payments.map(c=><option key={c.channel} value={c.channel}>{name(c.channel)}</option>)}</select></label>
   <label>{tr("Percent (%)","শতাংশ (%)")}<input name="percent" type="number" step="0.01" min="0" max="100" defaultValue="0" required/></label>
   <label>{tr("Fixed (৳)","নির্দিষ্ট (৳)")}<input name="fixed" type="number" step="0.01" min="0" defaultValue="0" required/></label>
   <label>{tr("bKash/Nagad fee is paid by","bKash/Nagad-এর ফি দেবে")}<select name="fee_bearer"><option value="isp">ISP</option><option value="owner">{tr("Us","আমরা")}</option></select></label>{pin}<button className="hub-3d" disabled={busy||!isps.length}>{tr("Save","সেভ")}</button>
  </form>
  <form className="hub-form" onSubmit={submit(v=>({op:"payout-settings",account_id:String(v.get("account_id")??""),frequency:String(v.get("frequency")??""),weekday:Number(v.get("weekday")),method:String(v.get("method")??""),destination_label:String(v.get("destination_label")??"")}),tr("Payout settings saved.","পেআউট সেটিং সেভ হয়েছে।"))}>
   <h3>{tr("Payout schedule","পেআউটের সময়")}</h3>
   <p>{tr("Each payout still needs your approval. Keep account numbers out of the name.","প্রতিটা পেআউটে আপনার অনুমোদন লাগবেই। নামে অ্যাকাউন্ট নম্বর লিখবেন না।")}</p>{ispSelect}
   <label>{tr("How often","কত দিন পরপর")}<select name="frequency"><option value="manual">{tr("When I ask","যখন আমি চাইব")}</option><option value="daily">{tr("Daily","প্রতিদিন")}</option><option value="weekly">{tr("Weekly","সাপ্তাহিক")}</option></select></label>
   <label>{tr("Day (weekly)","দিন (সাপ্তাহিক)")}<select name="weekday">{(bn?["রবি","সোম","মঙ্গল","বুধ","বৃহস্পতি","শুক্র","শনি"]:["Sun","Mon","Tue","Wed","Thu","Fri","Sat"]).map((d,i)=><option key={d} value={i}>{d}</option>)}</select></label>
   <label>{tr("Paid to","কোথায় যাবে")}<select name="method"><option value="bank">{tr("Bank","ব্যাংক")}</option><option value="bkash">bKash</option><option value="nagad">Nagad</option></select></label>
   <label>{tr("Short name","ছোট নাম")}<input name="destination_label" maxLength={80}/></label>{pin}<button className="hub-3d" disabled={busy||!isps.length}>{tr("Save","সেভ")}</button>
  </form>
  <h3>{tr("Messages through our setup","আমাদের সেটআপে মেসেজ")}</h3>
  <p>{tr("WhatsApp sends through your saved gateway; Email sends from your verified address with the ISP's name shown. Each message is charged from the ISP's JOSLink wallet, within its daily limit. Telegram needs each customer to start your bot first, so it does not send yet.","WhatsApp আপনার সেভ করা গেটওয়ে দিয়ে যাবে। Email যাবে আপনার যাচাই করা ঠিকানা থেকে, নাম থাকবে ISP-এর। প্রতিটা মেসেজের টাকা ISP-এর JOSLink ওয়ালেট থেকে কাটবে, দৈনিক সীমার মধ্যে। Telegram-এ প্রতিটা গ্রাহককে আগে আপনার বট চালু করতে হয়, তাই এখনো পাঠানো যায় না।")}</p>
  <p>{tr("WhatsApp gateway","WhatsApp গেটওয়ে")}: {messaging?.whatsapp_provider??tr("not selected","বাছাই হয়নি")} · {tr("Email sender","Email প্রেরক")}: {messaging?.email_ready?tr("ready","প্রস্তুত"):tr("not set (RESEND_API_KEY and JOSLINK_EMAIL_FROM)","সেট হয়নি (RESEND_API_KEY ও JOSLINK_EMAIL_FROM)")}</p>
  <div className="hub-table-wrap"><table className="hub-table"><caption>{tr("Message rates","মেসেজের রেট")}</caption>
   <thead><tr><th scope="col">ISP</th><th scope="col">{tr("Channel","চ্যানেল")}</th><th scope="col">{tr("Rate","রেট")}</th><th scope="col">{tr("Sent in 24 hours","২৪ ঘণ্টায় পাঠানো")}</th></tr></thead>
   <tbody>{messaging?.rates.length?messaging.rates.map(r=><tr key={r.account_id+r.channel}><th scope="row">{isps.find(a=>a.account_id===r.account_id)?.label??r.account_id}</th><td>{name(r.channel)}</td><td>{taka(r.rate_paisa)}</td><td>{r.sent_today} / {r.daily_cap}</td></tr>)
    :<tr><td colSpan={4}>{tr("No message rates yet.","এখনো কোনো মেসেজ রেট নেই।")}</td></tr>}</tbody></table></div>
  <form className="hub-form" onSubmit={submit(v=>({op:"message-provider",provider:String(v.get("provider")??"")}),tr("Gateway saved.","গেটওয়ে সেভ হয়েছে।"))}>
   <h3>{tr("WhatsApp gateway for ISPs","ISP-দের জন্য WhatsApp গেটওয়ে")}</h3>
   <label>{tr("Gateway","গেটওয়ে")}<select name="provider"><option value="meta_whatsapp_cloud">WhatsApp Cloud</option><option value="whatsapp_qr_api">WhatsApp QR</option></select></label>{pin}<button className="hub-3d" disabled={busy}>{tr("Save","সেভ")}</button>
  </form>
  <form className="hub-form" onSubmit={submit(v=>({op:"message-rate",account_id:String(v.get("account_id")??""),channel:String(v.get("channel")??""),rate_paisa:Math.round(Number(v.get("rate"))*100),daily_cap:Number(v.get("daily_cap"))}),tr("Rate saved.","রেট সেভ হয়েছে।"))}>
   <h3>{tr("Rate per message","প্রতি মেসেজের রেট")}</h3>{ispSelect}
   <label>{tr("Channel","চ্যানেল")}<select name="channel"><option value="whatsapp">WhatsApp</option><option value="email">{name("email")}</option><option value="telegram">Telegram</option></select></label>
   <label>{tr("Rate (৳)","রেট (৳)")}<input name="rate" type="number" step="0.01" min="0.01" max="1000" required/></label>
   <label>{tr("Daily limit","দৈনিক সীমা")}<input name="daily_cap" type="number" step="1" min="1" max="100000" defaultValue="500" required/></label>{pin}<button className="hub-3d" disabled={busy||!isps.length}>{tr("Save","সেভ")}</button>
  </form>
  {paybill?.enabled?<div className="hub-native">
   <h3>{tr("bKash PayBill through us","আমাদের মাধ্যমে bKash PayBill")}</h3>
   <p>{tr("bKash calls our biller; we check it and pass it on, signed, to the ISP's own PayBill, which posts it to the customer's bill by client code.","bKash আমাদের biller-এ আসে; আমরা যাচাই করে সই দিয়ে ISP-এর নিজের PayBill-এ পাঠাই, সেখানে client code দিয়ে গ্রাহকের বিলে জমা হয়।")} {paybill.vault_ready&&paybill.signing_ready?"":tr("Needs JOSLINK_PAYBILL_VAULT_KEY and JOSLINK_PAYBILL_FORWARD_KEY in Cloudflare.","Cloudflare-এ JOSLINK_PAYBILL_VAULT_KEY ও JOSLINK_PAYBILL_FORWARD_KEY লাগবে।")}</p>
   {made?<div role="status"><p>{tr("Give these to bKash now. They are not shown again.","এগুলো এখনই bKash-কে দিন। আর দেখানো হবে না।")} ({made.biller_id})</p>
    <p>UserName: <code>{made.credentials.username}</code> · Password: <code>{made.credentials.password}</code> · keyValue: <code>{made.credentials.keyValue}</code></p>
    <ul>{Object.entries(made.endpoints).map(([k,v])=><li key={k}>{k}: <code>{v}</code></li>)}</ul><button type="button" className="hub-3d" onClick={()=>setMade(null)}>{tr("Done","হয়েছে")}</button></div>:null}
   <div className="hub-table-wrap"><table className="hub-table"><caption>{tr("Billers","Biller")}</caption>
    <thead><tr><th scope="col">{tr("Biller","Biller")}</th><th scope="col">{tr("Status","অবস্থা")}</th><th scope="col">{tr("ISP receiver","ISP রিসিভার")}</th></tr></thead>
    <tbody>{paybill.billers?.length?paybill.billers.map(b=><tr key={b.biller_id}><th scope="row">{b.biller_id==="shared"?tr("One shared","একটাই (সবার)"):isps.find(a=>a.account_id===b.biller_id)?.label??b.biller_id}</th><td>{b.enabled?tr("On","চালু"):tr("Off","বন্ধ")}</td><td>{b.biller_id==="shared"?"":paybill.isps?.find(i=>i.account_id===b.biller_id)?.origin??tr("not linked","যুক্ত হয়নি")}</td></tr>)
     :<tr><td colSpan={3}>{tr("No billers yet.","এখনো কোনো biller নেই।")}</td></tr>}</tbody></table></div>
   <form className="hub-form" onSubmit={submit(v=>({op:"paybill-biller-create",biller_id:String(v.get("biller_id")??"")}),tr("Biller made. Copy its login now.","Biller তৈরি হয়েছে। লগইন এখনই কপি করুন।"))}>
    <h3>{tr("Make a biller","Biller তৈরি")}</h3>
    <label>{tr("For","কার জন্য")}<select name="biller_id" required><option value="shared">{tr("One shared (find ISP by client code)","একটাই (client code দিয়ে ISP খুঁজবে)")}</option>{isps.map(a=><option key={a.account_id} value={a.account_id}>{a.label} ({tr("separate","আলাদা")})</option>)}</select></label>{pin}<button className="hub-3d" disabled={busy}>{tr("Make","তৈরি")}</button>
   </form>
   <form className="hub-form" onSubmit={submit(v=>({op:"paybill-biller-enabled",biller_id:String(v.get("biller_id")??""),enabled:v.get("action")==="on"}),tr("Biller updated.","Biller আপডেট হয়েছে।"))}>
    <h3>{tr("Turn a biller on or off","Biller চালু বা বন্ধ")}</h3>
    <label>{tr("Biller","Biller")}<select name="biller_id" required>{paybill.billers?.map(b=><option key={b.biller_id} value={b.biller_id}>{b.biller_id}</option>)}</select></label>
    <label>{tr("Action","কাজ")}<select name="action"><option value="on">{tr("Turn on","চালু")}</option><option value="off">{tr("Turn off","বন্ধ")}</option></select></label>{pin}<button className="hub-3d" disabled={busy||!paybill.billers?.length}>{tr("Save","সেভ")}</button>
   </form>
   <form className="hub-form" onSubmit={submit(v=>({op:"paybill-isp-link",account_id:String(v.get("account_id")??""),origin:String(v.get("origin")??""),login:{username:String(v.get("username")??""),password:String(v.get("password")??""),keyValue:String(v.get("keyValue")??"")}}),tr("ISP receiver linked.","ISP রিসিভার যুক্ত হয়েছে।"))}>
    <h3>{tr("Link an ISP's PayBill receiver","ISP-এর PayBill রিসিভার যুক্ত করুন")}</h3>{ispSelect}
    <label>{tr("ISP address","ISP ঠিকানা")}<input name="origin" type="url" placeholder="https://isp.example.com" pattern="https://[^/]+" maxLength={200} required/></label>
    <label>UserName<input name="username" autoComplete="off" maxLength={128} required/></label>
    <label>Password<input name="password" type="password" autoComplete="new-password" minLength={8} maxLength={256} required/></label>
    <label>keyValue<input name="keyValue" type="password" autoComplete="new-password" minLength={8} maxLength={256} required/></label>{pin}<button className="hub-3d" disabled={busy||!isps.length}>{tr("Link","যুক্ত করুন")}</button>
   </form>
   <form className="hub-form" onSubmit={submit(v=>({op:"paybill-sources",sources:String(v.get("sources")??"").split(/[\s,]+/).filter(Boolean)}),tr("bKash addresses saved.","bKash ঠিকানা সেভ হয়েছে।"))}>
    <h3>{tr("bKash source addresses","bKash-এর উৎস ঠিকানা")}</h3>
    <p>{tr("Only calls from these addresses are accepted. Empty: none.","শুধু এই ঠিকানা থেকে আসা কল নেওয়া হবে। খালি থাকলে কোনোটাই না।")}</p>
    <label>{tr("IPv4, IPv4/CIDR or IPv6, one per line","IPv4, IPv4/CIDR বা IPv6, প্রতি লাইনে একটি")}<textarea name="sources" rows={3} defaultValue={(paybill.sources??[]).join("\n")}/></label>{pin}<button className="hub-3d" disabled={busy}>{tr("Save","সেভ")}</button>
   </form>
   {paybill.open_routes?.length?<div className="hub-table-wrap"><table className="hub-table"><caption>{tr("PayBill to check","যাচাই করার PayBill")}</caption>
    <thead><tr><th scope="col">TrxID</th><th scope="col">ISP</th><th scope="col">{tr("Amount","টাকা")}</th><th scope="col">{tr("Status","অবস্থা")}</th></tr></thead>
    <tbody>{paybill.open_routes.map(r=><tr key={r.trx_ref}><th scope="row">{r.trx_ref}</th><td>{isps.find(a=>a.account_id===r.account_id)?.label??r.account_id}</td><td>{taka(r.amount_minor)}</td><td>{({sent:tr("Sent","পাঠানো"),unknown:tr("No answer yet","উত্তর আসেনি"),failed:tr("Refused by ISP","ISP নেয়নি")} as Record<string,string>)[r.state]??r.state}</td></tr>)}</tbody></table></div>:null}
  </div>:null}
  <div className="hub-table-wrap"><table className="hub-table"><caption>{tr("Payouts","পেআউট")}</caption>
   <thead><tr><th scope="col">#</th><th scope="col">ISP</th><th scope="col">{tr("Amount","টাকা")}</th><th scope="col">{tr("Status","অবস্থা")}</th></tr></thead>
   <tbody>{batches.length?batches.map(b=><tr key={b.batch_id}><th scope="row">{b.batch_id}</th><td>{isps.find(a=>a.account_id===b.account_id)?.label??b.account_id}</td><td>{taka(b.amount_paisa)}</td><td>{({proposed:tr("Waiting for approval","অনুমোদনের অপেক্ষায়"),approved:tr("Approved, not paid yet","অনুমোদিত, এখনো দেওয়া হয়নি"),paid:tr("Paid","দেওয়া হয়েছে"),cancelled:tr("Cancelled","বাতিল")} as Record<string,string>)[b.status]??b.status}</td></tr>)
    :<tr><td colSpan={4}>{tr("No payouts yet.","এখনো কোনো পেআউট নেই।")}</td></tr>}</tbody></table></div>
  <form className="hub-form" onSubmit={submit(v=>({op:"payout-propose",account_id:String(v.get("account_id")??"")}),tr("Payout prepared. Approve it to continue.","পেআউট তৈরি হয়েছে। চালাতে অনুমোদন দিন।"))}>
   <h3>{tr("Prepare a payout","পেআউট তৈরি")}</h3>{ispSelect}{pin}<button className="hub-3d" disabled={busy||!isps.length}>{tr("Prepare","তৈরি")}</button>
  </form>
  <form className="hub-form" onSubmit={submit(v=>({op:String(v.get("op")??""),batch_id:Number(v.get("batch_id")),...(v.get("op")==="payout-paid"?{paid_reference:String(v.get("paid_reference")??"")}:{})}),tr("Payout updated.","পেআউট আপডেট হয়েছে।"))}>
   <h3>{tr("Approve or close a payout","পেআউট অনুমোদন বা বন্ধ")}</h3>
   <label>{tr("Payout","পেআউট")}<select name="batch_id" required>{batches.filter(b=>b.status==="proposed"||b.status==="approved").map(b=><option key={b.batch_id} value={b.batch_id}>#{b.batch_id} · {taka(b.amount_paisa)}</option>)}</select></label>
   <label>{tr("Action","কাজ")}<select name="op"><option value="payout-approve">{tr("Approve","অনুমোদন")}</option><option value="payout-paid">{tr("Mark as paid","দেওয়া হয়েছে")}</option><option value="payout-cancel">{tr("Cancel","বাতিল")}</option></select></label>
   <label>{tr("Transfer reference (when paid)","ট্রান্সফার রেফারেন্স (দেওয়ার পর)")}<input name="paid_reference" maxLength={120} pattern="[A-Za-z0-9._/-]{4,120}"/></label>{pin}<button className="hub-3d" disabled={busy}>{tr("Save","সেভ")}</button>
  </form>
 </section>;
}
