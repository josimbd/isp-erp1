import {useEffect,useRef,useState} from "react";
import type {IntegrationKeyMeta} from "../lib/payment-integration-keys.server";

type Operation={op:"create"|"reveal"|"revoke";id?:string};
type Result={keys?:IntegrationKeyMeta[];key?:IntegrationKeyMeta;token?:string;error?:string};
const endpoint="/api/payments/integration-keys";
const date=(n:number)=>new Date(n).toLocaleString();
export function PaymentIntegrationKeys({edit,origin}:{edit:boolean;origin:string}){
 const [keys,setKeys]=useState<IntegrationKeyMeta[]>([]),[operation,setOperation]=useState<Operation|null>(null),[note,setNote]=useState(""),[error,setError]=useState(false),[busy,setBusy]=useState(false),[revealed,setRevealed]=useState<{id:string;token:string}|null>(null);
 const timer=useRef<ReturnType<typeof setTimeout>|null>(null);
 function hide(){setRevealed(null);if(timer.current)clearTimeout(timer.current);timer.current=null;}
 async function load(){const r=await fetch(endpoint,{credentials:"same-origin",cache:"no-store"});const result=await r.json() as Result;if(!r.ok)throw Error(result.error||"Cannot load keys");setKeys(result.keys||[]);}
 useEffect(()=>{if(!edit)return;let alive=true;void load().catch(e=>{if(alive){setError(true);setNote(e.message);}});const visibility=()=>{if(document.hidden)hide();};document.addEventListener("visibilitychange",visibility);return()=>{alive=false;document.removeEventListener("visibilitychange",visibility);if(timer.current)clearTimeout(timer.current);};},[edit]);
 async function submit(e:React.FormEvent<HTMLFormElement>){
  e.preventDefault();if(!operation||busy)return;
  const form=e.currentTarget,fields=new FormData(form),password=String(fields.get("admin_password")||"");
  form.reset();hide();setBusy(true);setNote("");setError(false);
  try{
   const r=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",cache:"no-store",body:JSON.stringify({...operation,label:fields.get("label"),kind:fields.get("kind"),days:fields.get("days"),password})});
   const result=await r.json() as Result;if(!r.ok)throw Error(result.error||"Operation failed");
   if(result.key&&result.token){setRevealed({id:result.key.id,token:result.token});timer.current=setTimeout(hide,60000);}
   setNote(operation.op==="revoke"?"Key revoked. Future authentication is denied.":operation.op==="create"?"Key created. Copy securely.":"Saved key revealed for 60 seconds.");setOperation(null);await load();
  }catch(e){setError(true);setNote(e instanceof Error?e.message:"Operation failed");}
  finally{setBusy(false);}
 }
 if(!edit)return null;
 return <section className="pg-panel pg-sv-stack" aria-label="API Keys & Webhook Tokens">
  <h3>API Keys &amp; Webhook Tokens</h3>
  <p className="pg-muted">Separate credentials for external apps. API keys authenticate read-only connection checks. Webhook tokens sign delivery requests; only verified provider payments can settle.</p>
  <button type="button" className="pg-primary" disabled={busy} onClick={()=>{hide();setOperation({op:"create"});}}>+ Create key or token</button>
  {note&&<p role={error?"alert":"status"} className={"pg-sv-notice "+(error?"pg-sv-bad":"pg-sv-good")}>{note}</p>}
  {operation&&<form key={operation.op+operation.id} onSubmit={submit} className="pg-sv-stack">
   {operation.op==="create"?<><label>Name<input name="label" required maxLength={80} autoComplete="off" placeholder="External app or portal"/></label><label>Type<select name="kind"><option value="api">API Key — read-only connection</option><option value="webhook">Webhook Token — signed delivery</option></select></label><label>Expires in<select name="days" defaultValue="90"><option value="30">30 days</option><option value="90">90 days</option><option value="365">365 days</option></select></label></>:<p>{operation.op==="revoke"?"Revoke this key permanently?":"Reveal the encrypted key?"}</p>}
   <label>Admin password<input type="password" name="admin_password" autoComplete="new-password" required maxLength={256}/></label>
   <div className="pg-actions"><button type="submit" disabled={busy} className="pg-primary">{operation.op==="create"?"Create":operation.op==="reveal"?"Reveal":"Confirm revoke"}</button><button type="button" disabled={busy} onClick={()=>{setOperation(null);hide();}}>Cancel</button></div>
  </form>}
  {revealed&&<div className="pg-sv-stack" role="status"><label>Key ID<input readOnly value={revealed.id}/></label><label>Secret (visible for 60 seconds)<input readOnly value={revealed.token} autoComplete="off"/></label><div className="pg-actions"><button type="button" onClick={()=>void navigator.clipboard.writeText(revealed.token).then(()=>setNote("Copied secret"),()=>setNote("Clipboard unavailable"))}>Copy secret</button><button type="button" onClick={hide}>Hide</button></div></div>}
  <div className="pg-sv-stack">{keys.length?keys.map(k=>{const valid=k.revokedAt===null&&k.expiresAt>Date.now();return <article className="pg-panel pg-sv-stack" key={k.id}><div className="pg-detail-head"><strong>{k.label}</strong><span className={"pg-sv-badge "+(valid?"pg-sv-good":"pg-sv-warn")}>{k.revokedAt!==null?"Revoked":valid?"Active":"Expired"}</span></div><span>{k.kind==="api"?"API Key":"Webhook Token"} · Expires {date(k.expiresAt)}</span><code style={{overflowWrap:"anywhere"}}>{k.id}</code><div className="pg-actions"><button type="button" disabled={!valid||busy} onClick={()=>{hide();setOperation({op:"reveal",id:k.id});}}>Reveal</button><button type="button" disabled={k.revokedAt!==null||busy} onClick={()=>{hide();setOperation({op:"revoke",id:k.id});}}>Revoke</button></div></article>}):<p className="pg-muted">No integration keys created.</p>}</div>
  <details><summary>API and webhook usage</summary><p>GET <code>{origin}/api/payments/integration/ping</code><br/>Authorization: Bearer &lt;API Key&gt;</p><p>POST <code>{origin}/api/webhooks/bkash-merchant</code><br/>X-Jupiter-Key-ID: &lt;Key ID&gt;<br/>X-Jupiter-Timestamp: Unix seconds<br/>X-Jupiter-Signature: HMAC-SHA256 hex of timestamp + "." + exact request body, keyed by the webhook token.</p><p>Never put keys in URLs or logs.</p></details>
 </section>;
}
