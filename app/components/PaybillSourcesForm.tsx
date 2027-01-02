import {useEffect,useState} from "react";

/** bKash PayBill source addresses for this installation. Guide v1.4 has no
 * inquiry API, so with no separate verifier a payBill counts as paid only when
 * its credentials match and it comes from one of these bKash addresses. */
const api="/api/bkash-paybill-v14/settings";
export function PaybillSourcesForm(){
 const [text,setText]=useState(""),[saved,setSaved]=useState<string[]|null>(null),[verifier,setVerifier]=useState(false),[msg,setMsg]=useState(""),[busy,setBusy]=useState(false);
 useEffect(()=>{void fetch(api,{cache:"no-store",credentials:"same-origin",headers:{Accept:"application/json"}}).then(r=>r.json() as Promise<{sources?:unknown;verifier?:unknown}>).then(x=>{const list=Array.isArray(x.sources)?x.sources.filter((v):v is string=>typeof v==="string"):[];setSaved(list);setText(list.join("\n"));setVerifier(x.verifier===true);}).catch(()=>setMsg("তালিকা পাওয়া যায়নি।"));},[]);
 async function save(){
  const sources=text.split(/[\s,]+/).map(x=>x.trim()).filter(Boolean);
  if(!window.confirm(sources.length?"শুধু এই "+sources.length+"টা ঠিকানা থেকে PayBill আসতে পারবে। সেভ করবেন?":"তালিকা খালি হলে, আলাদা যাচাই ছাড়া কোনো payBill নিজে জমা হবে না। সেভ করবেন?"))return;
  setBusy(true);setMsg("");
  try{const r=await fetch(api,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify({sources})});const x=await r.json() as {success?:unknown;sources?:unknown;error?:unknown};
   if(!r.ok||x.success!==true){setMsg("সেভ হয়নি: "+String(x.error??r.status));return;}
   const list=Array.isArray(x.sources)?x.sources.filter((v):v is string=>typeof v==="string"):[];setSaved(list);setText(list.join("\n"));setMsg("সেভ হয়েছে।");}
  catch{setMsg("সেভ হয়নি।");}finally{setBusy(false);}
 }
 return <section className="rounded border p-3 space-y-2" aria-label="bKash PayBill source addresses">
  <h3 className="font-semibold">bKash-এর ঠিকানা (IP)</h3>
  <p className="pg-muted">bKash যে IP ঠিকানা থেকে PayBill পাঠায়, সেগুলো এখানে লিখুন, প্রতি লাইনে একটা (IPv4, IPv4/CIDR বা IPv6)। তালিকা দিলে অন্য কোনো ঠিকানা থেকে অনুরোধ এলে বাতিল হবে।</p>
  <p className="pg-muted">{verifier?"আলাদা যাচাই সার্ভিস যুক্ত আছে, তাই পেমেন্ট সেটা দিয়েই যাচাই হবে।":"আলাদা যাচাই সার্ভিস নেই। তাই UserName, Password, keyValue মিললে এবং অনুরোধ এই ঠিকানা থেকে এলে তবেই পেমেন্ট জমা হবে। তালিকা খালি থাকলে পেমেন্ট রিভিউতে যাবে।"}</p>
  <textarea rows={4} className="block w-full rounded border px-2 py-1" value={text} onChange={e=>setText(e.target.value)} aria-label="bKash source addresses" disabled={saved===null}/>
  <button type="button" className="rounded border px-3 py-2 text-sm disabled:opacity-50 pg-primary" disabled={busy||saved===null} onClick={()=>void save()}>ঠিকানা সেভ করুন</button>
  {msg&&<p role="status">{msg}</p>}
 </section>;
}
