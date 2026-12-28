import {Form,Link,useActionData,useLoaderData} from "react-router";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {useState} from "react";
import {getStaffSession,hasPermission,isSameOrigin} from "../lib/auth.server";
import {billPreferences,billingHeaders,safePayLink,type BillingPortalEnv} from "../lib/billing-portal.server";
import {permitsFeature,readPaymentPolicy} from "../lib/payment-tenant-policy.server";

import {editorData,editorWrite} from "../lib/expired-portal-admin.server";
import {ExpiredPortalEditor} from "../components/ExpiredPortalEditor";
const failure=(text:string,status:number):never=>{throw new Response(text,{status,headers:billingHeaders})};
async function access(env:BillingPortalEnv,request:Request){
  const staff=await getStaffSession(env,request,false,{throwOnError:true});
  if(!staff||!["admin","super_admin"].includes(staff.role)||!hasPermission(staff,"payments.settlement.settings"))return failure("Payment settings administrator required",staff?403:401);
  if(staff.role!=="super_admin"&&(!hasPermission(staff,"payment.configure")||await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(staff.staffId).first()))return failure("Installation-wide settings permission required",403);
  return staff;
}
export async function loader({context,request}:LoaderFunctionArgs){
  const env=context.cloudflare.env as BillingPortalEnv;await access(env,request);const prefs=await billPreferences(env);
  const [profiles,saved,merchants,policy]=await Promise.all([
    env.DB.prepare("SELECT r.id,r.name,p.profile_name,p.remote_address FROM mikrotik_ppp_profiles p JOIN erp_mikrotik_routers r ON r.id=p.router_id AND r.is_active=1 WHERE trim(coalesce(p.remote_address,''))<>'' ORDER BY r.name,p.profile_name").all<{id:number;name:string;profile_name:string;remote_address:string}>(),
    env.DB.prepare("SELECT router_id,profile_name,pool_name,radius_enabled,hotspot_enabled FROM billing_expired_access WHERE tenant_id=?").bind(prefs.tenant).all<{router_id:number;profile_name:string;pool_name:string;radius_enabled:number;hotspot_enabled:number}>(),
    env.DB.prepare("SELECT m.id,m.provider,m.account_name,l.hosted_url,l.approved_origin FROM payment_merchant_accounts m LEFT JOIN billing_hosted_links l ON l.merchant_id=m.id AND l.tenant_id=? WHERE m.environment='live' AND m.status='verified' ORDER BY m.provider,m.id").bind(prefs.tenant).all<{id:number;provider:string;account_name:string;hosted_url:string|null;approved_origin:string|null}>(),
    readPaymentPolicy(env)
  ]);
  const editor=await editorData(env,request);
  return {editor,redirect:prefs.redirect,lookup:prefs.lookup,profiles:profiles.results.filter(p=>poolName(p.remote_address)),saved:saved.results,merchants:permitsFeature(policy,"configure_credentials")?merchants.results:[],bindings:{radius:!!env.EXPIRED_RADIUS,hotspot:!!env.EXPIRED_HOTSPOT},landing:new URL("/internet-expired",editor.template.identity.domain?"https://"+editor.template.identity.domain:request.url).href};
}
function poolName(v:string){return !!v&&v.length<=128&&!/^[\d.:/,-]+$/.test(v)&&!/[\x00-\x1f]/.test(v)}
export async function action({context,request}:ActionFunctionArgs){
  const env=context.cloudflare.env as BillingPortalEnv,staff=await access(env,request);
  if(request.method!=="POST"||!isSameOrigin(request))return failure("Invalid request",403);
  const {tenant}=await billPreferences(env),form=await request.formData(),on=(k:string)=>form.get(k)==="on"?1:0,op=form.get("op");
  if(["template","review","assign","network"].includes(String(op)))return editorWrite(env,request,form,staff.staffId);
  let write:D1PreparedStatement,entity=tenant;
  if(op==="visibility")write=env.DB.prepare("INSERT INTO billing_portal_preferences(tenant_id,redirect_enabled,lookup_enabled) VALUES(?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET redirect_enabled=excluded.redirect_enabled,lookup_enabled=excluded.lookup_enabled").bind(tenant,on("redirect"),on("lookup"));
  else if(op==="access"){
    const router=Number(form.get("router")),profile=String(form.get("profile")??""),pool=String(form.get("pool")??"");
    if(!Number.isSafeInteger(router)||router<1||!poolName(pool)||!await env.DB.prepare("SELECT 1 FROM mikrotik_ppp_profiles p JOIN erp_mikrotik_routers r ON r.id=p.router_id AND r.is_active=1 WHERE p.router_id=? AND p.profile_name=? AND p.remote_address=?").bind(router,profile,pool).first())return failure("Choose a synchronized PPPoE profile and its named remote-address pool",400);
    for(const [switchName,adapter] of [["radius",env.EXPIRED_RADIUS],["hotspot",env.EXPIRED_HOTSPOT]] as const){
      if(!on(switchName))continue;
      if(!adapter)return failure("Connect the installation adapter first",409);
      if(!(await adapter.billingLanding({tenant,router,profile,pool,path:"/internet-expired"}))?.ready)return failure("Adapter did not confirm this router policy",409);
    }
    entity=String(router);write=env.DB.prepare("INSERT INTO billing_expired_access(tenant_id,router_id,profile_name,pool_name,radius_enabled,hotspot_enabled) VALUES(?,?,?,?,?,?) ON CONFLICT(tenant_id,router_id) DO UPDATE SET profile_name=excluded.profile_name,pool_name=excluded.pool_name,radius_enabled=excluded.radius_enabled,hotspot_enabled=excluded.hotspot_enabled").bind(tenant,router,profile,pool,on("radius"),on("hotspot"));
  }else if(op==="link"){
    if(!hasPermission(staff,"payment.configure")||!permitsFeature(await readPaymentPolicy(env),"configure_credentials"))return failure("Merchant configuration permission required",403);
    const id=Number(form.get("merchant")),url=String(form.get("url")??"").trim();
    const m=await env.DB.prepare("SELECT provider FROM payment_merchant_accounts WHERE id=? AND environment='live' AND status='verified'").bind(id).first<{provider:string}>();
    const origin=String(form.get("origin")||"").trim();
    if(!m||url&&!safePayLink(env,m.provider,url,origin))return failure("Only a hosted HTTPS link on this provider's configured origin is accepted",400);
    entity=String(id);write=url?env.DB.prepare("INSERT INTO billing_hosted_links(tenant_id,merchant_id,hosted_url,approved_origin) VALUES(?,?,?,?) ON CONFLICT(tenant_id,merchant_id) DO UPDATE SET hosted_url=excluded.hosted_url,approved_origin=excluded.approved_origin").bind(tenant,id,url,origin):env.DB.prepare("DELETE FROM billing_hosted_links WHERE tenant_id=? AND merchant_id=?").bind(tenant,id);
  }else return failure("Unknown operation",400);
  await env.DB.batch([write,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'billing.portal.update','billing',?,?,?)").bind(staff.staffId,String(op),entity,JSON.stringify({tenant}))]);
  return {saved:true};
}
export default function ExpiredAccessSettings(){
  const d=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),[router,setRouter]=useState(String(d.profiles[0]?.id??"")),[profile,setProfile]=useState(""),[copy,setCopy]=useState("");
  const routers=Array.from(new Map(d.profiles.map(p=>[p.id,p.name]))),rows=d.profiles.filter(p=>p.id===Number(router)),saved=d.saved.find(s=>s.router_id===Number(router));
  const chosen=rows.find(p=>p.profile_name===(profile||saved?.profile_name))??rows[0];
  const [nat,setNat]=useState({list:"",probe:"",incoming:"",listener:"",port:"",...d.editor.network});
  const ipv4=(v:string)=>v.split(".").length===4&&v.split(".").every(n=>/^(0|[1-9]\d{0,2})$/.test(n)&&Number(n)<=255);
  const port=(v:string)=>/^\d{1,5}$/.test(v)&&Number(v)>0&&Number(v)<=65535;
  const ready=/^[a-z0-9_-]{1,64}$/i.test(nat.list)&&ipv4(nat.probe)&&ipv4(nat.listener)&&port(nat.incoming)&&port(nat.port)&&Number(nat.incoming)!==443&&Number(nat.port)!==443;
  const guide=[
    "# On your own router, verify the expired profile and remote pool in the inventory.",
    "# Use an address list containing only expired subscriber addresses.",
    "# Replace each <placeholder> with the local installation value before use.",
    `/ip firewall nat add chain=dstnat protocol=tcp src-address-list="${ready?nat.list:"<expired-address-list>"}" dst-address="${ready?nat.probe:"<ISP-owned-HTTP-probe-IPv4>"}" dst-port=${ready?nat.incoming:"<HTTP-probe-port>"} action=dst-nat to-addresses=${ready?nat.listener:"<landing-listener-IPv4>"} to-ports=${ready?nat.port:"<HTTP-listener-port>"} disabled=yes comment="Expired PPPoE billing landing"`,
    "# Set the ISP HTTP listener to return a 302 redirect to "+d.landing,
    "# Allow DNS and the verified payment/ERP origins in the expired pool policy. Review rule order and test one expired subscriber before enabling the rule."
  ].join("\n");
  return <main className="support-workspace"><nav aria-label="Payment settings"><Link to="/settings/payments">Payment gateways</Link> / <Link to="/settings/expired-access" aria-current="page">Expired PPPoE access</Link></nav>
    <h1>Expired PPPoE access</h1><Form method="post"><input type="hidden" name="op" value="visibility"/><label><input type="checkbox" name="redirect" defaultChecked={d.redirect}/>ERP portal and customer app Bill Due redirect</label><label><input type="checkbox" name="lookup" defaultChecked={d.lookup}/>Public masked billing lookup</label><button>Save visibility</button></Form>
    <ExpiredPortalEditor key={d.editor.scope+":"+d.editor.revision} data={d.editor}/><h2 id="router-policy">Expired profile and pool</h2>{rows.length>0?<Form method="post"><input type="hidden" name="op" value="access"/><label>Router<select name="router" value={router} onChange={e=>{setRouter(e.target.value);setProfile("")}}>{routers.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
    <label>Expired PPPoE profile<select name="profile" value={chosen.profile_name} onChange={e=>setProfile(e.target.value)}>{rows.map(p=><option key={p.profile_name}>{p.profile_name}</option>)}</select></label><label>Expired IP pool<select name="pool" value={chosen.remote_address} onChange={e=>setProfile(rows.find(p=>p.remote_address===e.target.value)!.profile_name)}>{[...new Set(rows.map(p=>p.remote_address))].map(pool=><option key={pool}>{pool}</option>)}</select></label>
    <fieldset key={router}><legend>Optional access systems</legend><label><input type="checkbox" name="radius" disabled={!d.bindings.radius} defaultChecked={!!saved?.radius_enabled&&d.bindings.radius}/> Captive Portal / RADIUS</label><label><input name="hotspot" type="checkbox" disabled={!d.bindings.hotspot} defaultChecked={!!saved?.hotspot_enabled&&d.bindings.hotspot}/> MikroTik Hotspot Redirect</label></fieldset><button>Save router policy</button></Form>:<p>Sync a PPPoE profile that uses a named IP pool to select it here. Captive Portal / RADIUS and MikroTik Hotspot default to OFF.</p>}
    <h2>RouterOS HTTP redirect guide</h2><p>Use the ISP’s own HTTP probe and landing listener. The listener issues the fixed HTTPS redirect and discards the incoming request. HTTPS traffic stays end-to-end encrypted.</p><Form method="post"><input type="hidden" name="op" value="network"/><fieldset><legend>Local NAT values</legend>{([["list","Expired subscriber address list"],["probe","ISP HTTP probe IPv4"],["incoming","HTTP probe port"],["listener","HTTP landing listener IPv4"],["port","HTTP listener port"]] as const).map(([key,text])=><label key={key}>{text}<input name={key} value={nat[key]} onChange={e=>setNat({...nat,[key]:e.target.value})}/></label>)}</fieldset><button disabled={!ready}>Save guide values</button></Form><pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{guide}</pre><button onClick={()=>void navigator.clipboard.writeText(guide).then(()=>setCopy("Copied"),()=>setCopy("Select and copy the guide above"))}>Copy NAT guide</button> <span role="status">{copy}</span><p><a href="https://help.mikrotik.com/docs/spaces/ROS/pages/3211299/NAT" rel="noreferrer">MikroTik NAT reference</a></p>
    <h2>Hotspot walled-garden reference</h2><pre>{"/ip hotspot walled-garden add dst-host="+new URL(d.landing).hostname+" disabled=yes"}</pre><button onClick={()=>void navigator.clipboard.writeText("/ip hotspot walled-garden add dst-host="+new URL(d.landing).hostname+" disabled=yes").then(()=>setCopy("Copied"),()=>setCopy("Select and copy the guide above"))}>Copy Hotspot guide</button>
    <h2>Approved hosted payment links</h2>{d.merchants.length?d.merchants.map(m=><Form method="post" key={m.id}><input type="hidden" name="op" value="link"/><input type="hidden" name="merchant" value={m.id}/><label>Approved HTTPS payment origin<input type="url" name="origin" defaultValue={m.approved_origin??""}/></label><label>{m.provider} · {m.account_name}<input type="url" name="url" defaultValue={m.hosted_url??""} placeholder="Approved merchant-hosted payment URL"/></label><button>Save link</button></Form>):<p>Verified live PayBill merchants appear here.</p>}{result?.saved&&<p role="status">Settings saved</p>}
  </main>;
}
