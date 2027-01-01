import {useEffect,useState} from "react";

/** Admin panel: saved gateway tokens per environment, never their values.
 * Reset forgets the saved bKash tokens without calling bKash; the next Test
 * Connection then takes one Grant Token within the 2-per-hour limit. */
type Last={operation?:unknown;outcome?:unknown;providerCode?:unknown;at?:unknown}|null;
type State={environment:string;configured?:false;error?:string;accessTokenSaved?:boolean;accessTokenValid?:boolean;expiresAtMs?:number|null;refreshTokenSaved?:boolean;
 lastTokenCallAtMs?:number|null;tokenCallsThisHour?:number;tokenCallsPerHour?:number;nextTokenCallAtMs?:number|null;busy?:boolean;lastTokenResult?:Last};
type Status={tokens:Record<"sandbox"|"live",State>;otherGateways:{name:string;token:string}[]};
const time=(ms?:number|null)=>ms?new Date(ms).toLocaleString("en-GB",{timeZone:"Asia/Dhaka",dateStyle:"medium",timeStyle:"short"}):"—";
const yes=(v?:boolean)=>v?"আছে":"নেই";
export type TokenPanelState=State;
export function PaymentTokenPanel({canReset,onState,refreshKey=0}:{canReset:boolean;onState?:(s:Record<"sandbox"|"live",State>)=>void;refreshKey?:number}){
 const [status,setStatus]=useState<Status|null>(null),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [resetFor,setResetFor]=useState<"sandbox"|"live"|null>(null),[password,setPassword]=useState(""),[confirm,setConfirm]=useState(""),[busy,setBusy]=useState(false);
 async function post(op:string,body:Record<string,unknown>={}){
  const res=await fetch("/api/payments/bkash-v2/"+op,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const obj=await res.json().catch(()=>({})) as Record<string,unknown>;
  if(!res.ok)throw new Error(String(obj.errorMessageEn??obj.error??"HTTP "+res.status));
  return obj;
 }
 async function load(){setError("");try{const next=await post("token-status") as unknown as Status;setStatus(next);onState?.(next.tokens);}catch(x){setError("টোকেনের অবস্থা পাওয়া যায়নি: "+(x instanceof Error?x.message:""));}}
 useEffect(()=>{void load();},[refreshKey]);
 async function reset(){
  if(!resetFor||busy)return;setBusy(true);setError("");setNotice("");
  try{await post("token-reset",{environment:resetFor,adminPassword:password,confirmation:confirm});setNotice((resetFor==="live"?"Live":"Sandbox")+" টোকেন রিসেট হয়েছে। এবার Test Connection চাপুন, একবার নতুন Grant Token নেবে।");setResetFor(null);await load();}
  catch(x){setError("রিসেট হয়নি: "+(x instanceof Error?x.message:""));}
  finally{setPassword("");setConfirm("");setBusy(false);}
 }
 const button="rounded border px-3 py-2 text-sm disabled:opacity-50";
 return <section className="rounded border p-3 space-y-2" aria-label="Payment gateway tokens">
  <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">পেমেন্ট টোকেন</h3><button type="button" className={button} onClick={()=>void load()} disabled={busy}>Refresh</button></div>
  <p className="pg-muted">টোকেনের মান কখনো দেখানো হয় না। bKash ঘণ্টায় ২ বার টোকেন দেয়।</p>
  {status&&<div className="hub-table-wrap"><table className="hub-table"><thead><tr><th scope="col">bKash Tokenized</th><th scope="col">Sandbox</th><th scope="col">Live</th></tr></thead><tbody>
   {([["Access token",(s:State)=>s.configured===false?"প্রোফাইল নেই":yes(s.accessTokenSaved)+(s.accessTokenSaved?(s.accessTokenValid?" · চালু":" · মেয়াদ শেষ"):"")],
     ["মেয়াদ",(s:State)=>time(s.expiresAtMs)],
     ["Refresh token",(s:State)=>s.configured===false?"—":yes(s.refreshTokenSaved)],
     ["শেষ টোকেন চাওয়া",(s:State)=>time(s.lastTokenCallAtMs)],
     ["শেষ ফল",(s:State)=>s.lastTokenResult?String(s.lastTokenResult.operation??"")+" · "+String(s.lastTokenResult.outcome??"")+(s.lastTokenResult.providerCode?" · "+String(s.lastTokenResult.providerCode):""):"—"],
     ["এই ঘণ্টায়",(s:State)=>s.configured===false?"—":String(s.tokenCallsThisHour??0)+" / "+String(s.tokenCallsPerHour??2)],
     ["পরের টোকেন",(s:State)=>s.configured===false?"—":s.nextTokenCallAtMs?time(s.nextTokenCallAtMs):"এখনই নেওয়া যাবে"]] as const).map(([label,f])=>
     <tr key={label}><th scope="row">{label}</th><td>{f(status.tokens.sandbox)}</td><td>{f(status.tokens.live)}</td></tr>)}
   {canReset&&<tr><th scope="row">রিসেট</th>{(["sandbox","live"] as const).map(env=><td key={env}>{status.tokens[env].configured===false?"—":<button type="button" className={button} disabled={busy||status.tokens[env].busy} onClick={()=>{setResetFor(env);setNotice("");}}>Token রিসেট</button>}</td>)}</tr>}
  </tbody></table></div>}
  {status&&<p className="pg-muted">{status.otherGateways.map(g=>g.name).join(", ")}: কোনো টোকেন জমা থাকে না, প্রতিটি অনুরোধ নিজেই যাচাই হয়। তাই রিসেটের কিছু নেই।</p>}
  {resetFor&&<div className="rounded border p-3 space-y-2" role="dialog" aria-label="Confirm token reset">
   <p>{resetFor==="live"?"Live":"Sandbox"} bKash টোকেন মুছে যাবে। bKash-এ কিছু পাঠানো হবে না। পরের Test Connection একবার নতুন Grant Token নেবে (ঘণ্টায় ২ বারের সীমা থাকবে)।</p>
   <label className="block text-sm">ERP admin password<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} className="block w-full rounded border px-2 py-1"/></label>
   <label className="block text-sm">নিশ্চিত করতে RESET লিখুন<input value={confirm} onChange={e=>setConfirm(e.target.value)} className="block w-full rounded border px-2 py-1"/></label>
   <div className="flex gap-2"><button type="button" className={button+" pg-primary"} disabled={busy||!password||confirm!=="RESET"} onClick={()=>void reset()}>রিসেট করুন</button><button type="button" className={button} onClick={()=>{setResetFor(null);setPassword("");setConfirm("");}}>বাতিল</button></div>
  </div>}
  {notice&&<p role="status">{notice}</p>}
  {error&&<p role="alert" className="text-red-700">{error}</p>}
 </section>;
}
