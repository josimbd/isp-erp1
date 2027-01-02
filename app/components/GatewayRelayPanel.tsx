import {useEffect,useState} from "react";
import type {SuiteSnapshot} from "./PaymentsSuitePanels";
import type {RelayProfile} from "../lib/payment-gateway-relay.server";
type Health={reachable:boolean;checkedAt:number;ip?:string;http?:number;latencyMs?:number;error?:string};
type Approval={origin:string;challenge:string;verified:boolean};
type Data={profiles:RelayProfile[];approvals:Approval[];health:(Health|null)[]};
const providers=[["bkash","bKash Tokenized V2"],["nagad","Nagad"],["bkash_paybill","bKash PayBill"],["nagad_paybill","Nagad PayBill"],["sslcommerz","SSLCommerz"],["upay","upay"],["rocket","Rocket"],["merchant_webhook","Merchant Webhook"]];
type Result={ok:boolean;error?:string;note?:string;profiles?:RelayProfile[];approvals?:Approval[];health?:Health|(Health|null)[]};
async function call(op:string,payload:Record<string,unknown>={}):Promise<Result>{
 const r=await fetch("/api/payments/provider-profile/relay-"+op,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),cache:"no-store"});
 const data=await r.json().catch(()=>null) as Result|null;
 if(!r.ok||!data?.ok)throw Error(data?.error??"Relay request failed");
 return data;
}
const blank=(d:SuiteSnapshot):RelayProfile=>({provider:"bkash",environment:"sandbox",origin:"",prefix:"/",healthPath:"/",ips:d.nagadEgress??[],nodes:d.settings.primary_proxy?[d.settings.primary_proxy]:[],enabled:false,methods:["POST"]});
export function GatewayRelayPanel({d}:{d:SuiteSnapshot}){
 const [data,setData]=useState<Data>({profiles:[],approvals:[],health:[]}),[draft,setDraft]=useState<RelayProfile>(()=>blank(d)),[ipText,setIpText]=useState((d.nagadEgress??[]).join("\n")),[nodeOrigin,setNodeOrigin]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[error,setError]=useState(false);
 const edit=d.manage&&d.edit,available=d.proxies.filter(p=>p.enabled);
 const load=async()=>{const v=await call("list");const list=v as Data;setData(list);return list;};
 useEffect(()=>{if(edit)void load().catch(e=>{setError(true);setNotice(e.message);});},[edit]);
 function choose(provider:string,environment:RelayProfile["environment"]){
  const p=data.profiles.find(x=>x.provider===provider&&x.environment===environment)??{...blank(d),provider,environment};
  setDraft(p);setIpText(p.ips.join("\n"));setNotice("");
 }
 async function perform(op:string,payload:Record<string,unknown>){
  setBusy(true);setError(false);setNotice("");
  try{const v=await call(op,payload);await load();const h=Array.isArray(v.health)?null:v.health;setNotice(v.note??(h?.reachable?"Gateway reached through approved egress. Provider authentication is separate.":h?.error??"Saved"));setError(h?.reachable===false);}
  catch(e){setError(true);setNotice(e instanceof Error?e.message:"Failed");}finally{setBusy(false);}
 }
 const idx=data.profiles.findIndex(p=>p.provider===draft.provider&&p.environment===draft.environment),health=idx>=0?data.health[idx]:null;
 const approval=data.approvals.find(a=>a.origin===nodeOrigin);
 if(!edit)return null;
 return <section className="pg-panel pg-sv-stack" aria-label="Dynamic gateway relay"><h3>Dynamic Gateway Relay</h3><p className="pg-muted">Save approved HTTPS gateway routes and IPv4 / proxy priority. Health checks do not create payments. Existing routes stay unchanged unless a compatible adapter is explicitly enabled.</p>
 {notice&&<p className={"pg-sv-notice "+(error?"pg-sv-bad":"pg-sv-good")} role={error?"alert":"status"}>{notice}</p>}
 <div className="pg-field-grid">
 <label>Gateway<select value={providers.some(([key])=>key===draft.provider)?draft.provider:"custom"} onChange={e=>choose(e.target.value==="custom"?"new_gateway":e.target.value,draft.environment)}>{providers.map(([key,name])=><option key={key} value={key}>{name}</option>)}<option value="custom">Other gateway</option></select></label>
 <label>Environment<select value={draft.environment} onChange={e=>choose(draft.provider,e.target.value as RelayProfile["environment"])}><option value="sandbox">Sandbox</option><option value="live">Live / Production</option></select></label>
 {!providers.some(([key])=>key===draft.provider)&&<label className="pg-full-field">Custom gateway identifier<input value={draft.provider} maxLength={40} onChange={e=>setDraft({...draft,provider:e.target.value})}/></label>}
 <label className="pg-full-field">Approved API HTTPS origin<input type="url" placeholder="https://api.provider.example" value={draft.origin} onChange={e=>setDraft({...draft,origin:e.target.value})}/></label>
 <label>Allowed API path prefix<input value={draft.prefix} onChange={e=>setDraft({...draft,prefix:e.target.value})}/></label><label>Safe GET health path<input value={draft.healthPath} onChange={e=>setDraft({...draft,healthPath:e.target.value})}/></label>
 <label className="pg-full-field">Public IPv4 priority (one per line)<textarea rows={5} value={ipText} onChange={e=>setIpText(e.target.value)} placeholder="Public IPv4 addresses"/></label>
 <label>IPv4 check timeout (seconds)<input type="number" min={2} max={15} step={1} placeholder="Agent default (8)" value={draft.verifySeconds??""} onChange={e=>{const v=e.target.value;setDraft({...draft,verifySeconds:v===""?undefined:Number(v)});}}/><small className="pg-muted">How long the proxy waits to confirm the outbound IPv4 before a request. Raise it for slow tunnels.</small></label>
 {[0,1,2].map(i=><label key={i}>{i===0?"Primary proxy":"Backup proxy "+i}<select value={draft.nodes[i]??""} onChange={e=>{const nodes=[...draft.nodes];nodes[i]=e.target.value;setDraft({...draft,nodes:nodes.filter(Boolean)});}}><option value="">None</option>{available.map(p=><option key={p.node_id} value={p.node_id} disabled={draft.nodes.includes(p.node_id)&&draft.nodes[i]!==p.node_id}>{p.name}</option>)}</select></label>)}
 <label><input type="checkbox" checked={draft.methods.includes("GET")} onChange={e=>setDraft({...draft,methods:e.target.checked?[...draft.methods,"GET"]:draft.methods.filter(x=>x!=="GET")})}/> Allow GET</label><label><input type="checkbox" checked={draft.methods.includes("POST")} onChange={e=>setDraft({...draft,methods:e.target.checked?[...draft.methods,"POST"]:draft.methods.filter(x=>x!=="POST")})}/> Allow POST</label>
 <label className="pg-full-field pg-sv-row"><input type="checkbox" checked={draft.enabled} onChange={e=>setDraft({...draft,enabled:e.target.checked})}/> Enable relay for compatible payment adapter</label></div>
 <p className="pg-muted">{draft.provider==="bkash"?"Optional bKash V2 HTTPS relay; same configured provider URL and settlement rules. OFF preserves the current connection.":draft.provider==="nagad"?(draft.environment==="live"?"Optional Nagad Live HTTPS relay. Official signature, provider verification and real client IPv4 are preserved.":"Nagad Sandbox keeps its official dedicated HTTP transport; generic relay cannot enable HTTP."):"Route configuration and health only until this provider's authenticated adapter supports the relay."}</p>
 <div className="pg-actions"><button type="button" className="pg-primary" disabled={busy} onClick={()=>void perform("save",{...draft,ips:ipText})}>Save &amp; Update</button><button type="button" disabled={busy||idx<0} onClick={()=>void perform("test",{provider:draft.provider,environment:draft.environment})}>Test Relay &amp; IPv4</button></div>
 {health&&<div className={"pg-sv-notice "+(health.reachable?"pg-sv-good":"pg-sv-bad")}><strong>{health.reachable?"REACHABLE":"UNREACHABLE"}</strong> · {new Date(health.checkedAt).toLocaleString()}{health.reachable?" · HTTP "+health.http+" · "+health.ip+" · "+health.latencyMs+" ms":" · "+health.error}</div>}
 {data.profiles.length>0&&<div className="pg-sv-table"><table><thead><tr><th>Gateway</th><th>Environment</th><th>Relay</th><th>Health</th></tr></thead><tbody>{data.profiles.map((p,i)=><tr key={p.provider+":"+p.environment}><td><button type="button" onClick={()=>choose(p.provider,p.environment)}>{p.provider}</button></td><td>{p.environment}</td><td>{p.enabled?"ON":"OFF"}</td><td>{data.health[i]?.reachable?"Reachable":data.health[i]?"Unreachable":"Not checked"}</td></tr>)}</tbody></table></div>}
 <details className="pg-advanced"><summary>Approve a new proxy hostname</summary><div className="pg-advanced-body pg-sv-stack"><p className="pg-muted">Verify DNS ownership before enrollment. This does not move or replace existing proxy identities.</p><label>Proxy HTTPS origin<input type="url" value={nodeOrigin} placeholder="https://proxy.example.com" onChange={e=>setNodeOrigin(e.target.value)}/></label><div className="pg-actions"><button type="button" disabled={busy||!nodeOrigin} onClick={()=>void perform("node-challenge",{origin:nodeOrigin})}>Create DNS challenge</button><button type="button" disabled={busy||!approval} onClick={()=>void perform("node-verify",{origin:nodeOrigin})}>Verify DNS</button></div>{approval&&<div className="pg-sv-notice"><strong>{approval.verified?"Verified hostname":"Add this DNS TXT record"}</strong><p className="pg-sv-code">_jupiter-payment-proxy.{new URL(approval.origin).hostname}</p><p className="pg-sv-code" style={{overflowWrap:"anywhere"}}>jupiter-relay={approval.challenge}</p><button type="button" onClick={()=>void navigator.clipboard.writeText("jupiter-relay="+approval.challenge)}>Copy TXT value</button></div>}{approval?.verified&&<p className="pg-muted">Refresh Payments, then choose the verified origin in Add New Proxy. Install once on the new server.</p>}</div></details>
 </section>;
}
