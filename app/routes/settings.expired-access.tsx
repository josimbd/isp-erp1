import {Form,Link,useActionData,useLoaderData,useRevalidator,useLocation,useNavigation} from "react-router";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {ExpiryTest} from "../components/ExpiryTest";
import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import {testCustomer} from "../lib/expiry-test.server";
import {cascade} from "../lib/cascade.server";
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
  if(!await tenantSettingsAdmin(env,staff)||staff.role!=="super_admin"&&!hasPermission(staff,"payment.configure"))return failure("Installation-wide settings permission required",403);
  const rights=await cascade(env,staff);
  const permit=(permission:string)=>hasPermission(staff,permission)&&rights.permission(permission);
  const canSearch=permit("customers.view")&&permit("billing.view")&&rights.pathLevel("/customers")>0&&rights.pathLevel("/billing/list")>0;
  const routers=permit("network.mikrotik.view")&&rights.pathLevel("/modules/mikrotik")>0;
  return {staff,canSearch,routers,manage:routers&&permit("network.mikrotik.manage")};
}
export function headers(){return billingHeaders}
export async function loader({context,request}:LoaderFunctionArgs){
  const env=context.cloudflare.env as BillingPortalEnv;const {canSearch,routers,manage}=await access(env,request);const prefs=await billPreferences(env);
  const [profiles,saved,merchants,policy,inventory]=await Promise.all([
    routers?env.DB.prepare("SELECT r.id,r.name,p.profile_name,p.remote_address,p.rate_limit,p.local_address,p.last_synced_at FROM mikrotik_ppp_profiles p JOIN erp_mikrotik_routers r ON r.id=p.router_id AND r.is_active=1 WHERE trim(coalesce(p.remote_address,''))<>'' ORDER BY r.name,p.profile_name").all<{id:number;name:string;profile_name:string;remote_address:string;rate_limit:string|null;local_address:string|null;last_synced_at:string|null}>():{results:[]},
    routers?env.DB.prepare("SELECT router_id,profile_name,pool_name,radius_enabled,hotspot_enabled FROM billing_expired_access WHERE tenant_id=?").bind(prefs.tenant).all<{router_id:number;profile_name:string;pool_name:string;radius_enabled:number;hotspot_enabled:number}>():{results:[]},
    env.DB.prepare("SELECT m.id,m.provider,m.account_name,l.hosted_url,l.approved_origin FROM payment_merchant_accounts m LEFT JOIN billing_hosted_links l ON l.merchant_id=m.id AND l.tenant_id=? WHERE m.environment='live' AND m.status='verified' ORDER BY m.provider,m.id").bind(prefs.tenant).all<{id:number;provider:string;account_name:string;hosted_url:string|null;approved_origin:string|null}>(),
    readPaymentPolicy(env),
    routers?env.DB.prepare(`SELECT r.id,r.name,r.connection_mode,e.profile_name,
      (SELECT max(last_synced_at) FROM mikrotik_ppp_profiles p WHERE p.router_id=r.id) AS synced,
      coalesce(a.assigned,0) AS assigned FROM erp_mikrotik_routers r
      LEFT JOIN billing_expired_access e ON e.router_id=r.id AND e.tenant_id=?
      LEFT JOIN (SELECT b.router_id,count(*) AS assigned FROM billing_expired_access b
        JOIN customers c ON c.mikrotik_profile=b.profile_name AND c.archived_at IS NULL
        LEFT JOIN packages p ON p.id=c.package_id WHERE b.tenant_id=?
        AND coalesce(nullif(c.mikrotik_router_id,0),p.mikrotik_router_id)=b.router_id GROUP BY b.router_id) a ON a.router_id=r.id
      WHERE r.is_active=1 ORDER BY r.name LIMIT 500`).bind(prefs.tenant,prefs.tenant).all<{id:number;name:string;connection_mode:string;synced:string|null;assigned:number;profile_name:string|null}>():{results:[]}
  ]);
  const editor=await editorData(env,request);
  if(!manage)editor.network=null;
  return {editor:{...editor,lookup:prefs.lookup},canSearch,routers,manage,inventory:inventory.results,redirect:prefs.redirect,lookup:prefs.lookup,profiles:profiles.results.filter(p=>poolName(p.remote_address)),saved:saved.results,merchants:permitsFeature(policy,"configure_credentials")?merchants.results:[],bindings:{radius:!!env.EXPIRED_RADIUS,hotspot:!!env.EXPIRED_HOTSPOT},landing:new URL("/internet-expired",editor.template.identity.domain?"https://"+editor.template.identity.domain:request.url).href};
}
function poolName(v:string){return !!v&&v.length<=128&&!/^[\d.:/,-]+$/.test(v)&&!/[\x00-\x1f]/.test(v)}
export async function action({context,request}:ActionFunctionArgs){
  const env=context.cloudflare.env as BillingPortalEnv,{staff,canSearch,manage}=await access(env,request);
  if(request.method!=="POST"||!isSameOrigin(request))return failure("Invalid request",403);
  const {tenant}=await billPreferences(env),form=await request.formData(),on=(k:string)=>form.get(k)==="on"?1:0,op=form.get("op");
  if(op==="search"||op==="preview"){
    if(!canSearch)return failure("Customer and billing access required",403);
    return testCustomer(env,staff,form);
  }
  if(["access","network","detach"].includes(String(op))&&!manage)return failure("Router management access required",403);
  if(["template","review","assign","network"].includes(String(op)))return editorWrite(env,request,form,staff.staffId);
  let write:D1PreparedStatement,entity=tenant;
  if(op==="visibility")write=env.DB.prepare("INSERT INTO billing_portal_preferences(tenant_id,redirect_enabled,lookup_enabled) VALUES(?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET redirect_enabled=excluded.redirect_enabled,lookup_enabled=excluded.lookup_enabled").bind(tenant,on("redirect"),on("lookup"));
  else if(op==="detach"){
    const router=Number(form.get("router")),profile=String(form.get("profile")||""),pool=String(form.get("pool")||"");
    if(!Number.isSafeInteger(router)||router<1||!profile||!pool||form.get("confirm")!=="yes")return failure("Confirm the selected router policy",400);
    const [removed]=await env.DB.batch([
      env.DB.prepare(`DELETE FROM billing_expired_access WHERE tenant_id=? AND router_id=? AND profile_name=? AND pool_name=?
        AND radius_enabled=0 AND hotspot_enabled=0 AND NOT EXISTS(
          SELECT 1 FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.archived_at IS NULL
          AND coalesce(nullif(c.mikrotik_router_id,0),p.mikrotik_router_id)=? AND (c.mikrotik_profile=? OR p.mikrotik_profile_name=?))`).bind(tenant,router,profile,pool,router,profile,profile),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'billing.portal.detach','billing','router',?,? WHERE changes()=1").bind(staff.staffId,String(router),JSON.stringify({tenant,profile,pool}))
    ]);
    if(!removed.meta.changes)return failure("Policy changed or is still in use. রাউটার পলিসি পরিবর্তিত বা ব্যবহারাধীন।",409);
    return {saved:true};
  }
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
  const location=useLocation(),refresh=useRevalidator(),navigation=useNavigation();
  const [tab,select]=useState(location.hash==="#router-policy"&&d.routers?"router":location.hash==="#test"?"test":"design");
  const [redirect,toggle]=useState(d.redirect);
  const [busy,setBusy]=useState(0),[report,setReport]=useState("");
  async function check(id:number,name:string){
    setBusy(id);setReport("");
    try{
      const res=await fetch("/api/mikrotik/ppp-profiles",{method:"POST",body:new URLSearchParams({router_id:String(id)})});
      const data=await res.json() as {success?:boolean;count?:number;source?:string};
      if(!res.ok||!data.success)throw Error();
      await refresh.revalidate();
      setReport(name+" · "+data.count+" profiles · "+data.source+" · PPP প্রোফাইল যাচাই হয়েছে।");
    }catch{setReport(name+" · যাচাই করা যায়নি। সংযোগ ও অনুমতি দেখুন।")}finally{setBusy(0)}
  }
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
  const selected=d.inventory.find(x=>x.id===Number(router));
  return <main className="support-workspace ep-work" data-menu-key="settings.expiry-portal">
    <header className="ep-banner">
      <div><h1>Expiry Portal</h1><p>মেয়াদ ও গ্রেস শেষ হলে গ্রাহককে বকেয়া বিলের পাতা দেখান।</p></div>
      <button type="button" aria-pressed={tab==="test"} onClick={()=>select(tab==="test"?"design":"test")}>Portal দেখুন / Test</button>
    </header>
    <Form method="post" className="ep-row ep-settings" key={String(d.redirect)+String(d.lookup)}>
      <input type="hidden" name="op" value="visibility"/>
      <label><input type="checkbox" role="switch" name="redirect" checked={redirect} onChange={e=>toggle(e.target.checked)}/>Expiry Popup · {redirect?"চালু":"বন্ধ"}</label>
      <label><input type="checkbox" name="lookup" defaultChecked={d.lookup}/>বিল অনুসন্ধান · কোড ও মোবাইল যাচাই</label>
      <button disabled={navigation.state!=="idle"}>Save visibility</button>
    </Form>
    <p>এই সুইচ ERP ও অ্যাপের redirect নিয়ন্ত্রণ করে। রাউটারে ইন্টারনেট নিয়ন্ত্রণের জন্য আলাদা পলিসি প্রয়োজন।</p>
    <nav className="ep-row" aria-label="Expiry Portal">
      <button type="button" aria-pressed={tab==="design"} onClick={()=>select("design")}>ডিজাইন ও লেখা</button>
      {d.routers&&<button type="button" aria-pressed={tab==="router"} onClick={()=>select("router")}>Router Setup · {d.inventory.filter(r=>r.profile_name).length}/{d.inventory.length}</button>}
      <button type="button" aria-pressed={tab==="payment"} onClick={()=>select("payment")}>পেমেন্ট লিংক</button>
      <Link to="/settings/billing-grace">Billing Rules</Link>
      <Link to="/internet-expired">গ্রাহকের পাতা</Link>
      {d.lookup&&<Link to="/billing/lookup">বিল অনুসন্ধান</Link>}
    </nav>
    {result&&"saved" in result&&result.saved&&<p role="status">সেটিংস সংরক্ষণ হয়েছে।</p>}
    {tab==="test"&&<ExpiryTest template={d.editor.template} canSearch={d.canSearch} lookup={d.lookup}/>}
    <div hidden={tab!=="design"}><ExpiredPortalEditor key={d.editor.scope+":"+d.editor.revision} data={d.editor}/></div>
    {d.routers&&tab==="router"&&<section id="router-policy">
      <h2>Router Setup</h2>
      <p>Check দিয়ে PPP প্রোফাইল সিঙ্ক করুন। Setup শুধু ERP ও বিদ্যমান এজেন্টের পলিসি সংরক্ষণ করে। Firewall বা Proxy নিজে থেকে বদলায় না।</p>
      <p>মেয়াদোত্তীর্ণ প্রোফাইলে নির্ধারিত গ্রাহক · {d.inventory.reduce((sum,r)=>sum+r.assigned,0)}। এটি বর্তমান ভিজিটরের সংখ্যা নয়।</p>
      <div className="ep-table"><table><thead><tr><th>Router</th><th>Connection / শেষ সিঙ্ক</th><th>Portal policy</th><th>গ্রাহক</th><th>কাজ</th></tr></thead>
      <tbody>{d.inventory.map(r=>{
        const policy=d.saved.find(x=>x.router_id===r.id);
        const valid=d.profiles.some(p=>p.id===r.id&&p.profile_name===policy?.profile_name&&p.remote_address===policy?.pool_name);
        return <tr key={r.id}><td>{r.name}</td><td>{r.connection_mode}<br/>{r.synced||"সিঙ্ক হয়নি"}</td><td>{policy?valid?policy.profile_name:"পুনরায় যাচাই করুন":"সেটআপ হয়নি"}</td><td>{r.assigned}</td>
        <td><div className="ep-row">
          {d.manage&&<button type="button" disabled={!!busy||!d.profiles.some(p=>p.id===r.id)} onClick={()=>{setRouter(String(r.id));setProfile("");setReport("");document.getElementById("ep-policy")?.scrollIntoView({block:"center"})}}>Setup</button>}
          <button type="button" disabled={!!busy} onClick={()=>void check(r.id,r.name)}>{busy===r.id?"যাচাই হচ্ছে…":"Check"}</button>
          {d.manage&&policy&&<details><summary>Remove</summary><Form method="post">
            <input type="hidden" name="op" value="detach"/><input type="hidden" name="router" value={r.id}/><input type="hidden" name="profile" value={policy.profile_name}/><input type="hidden" name="pool" value={policy.pool_name}/>
            <label><input type="checkbox" name="confirm" value="yes" required/>শুধু ERP পলিসি সরান</label>
            <button disabled={!!busy||navigation.state!=="idle"||r.assigned>0||!!policy.radius_enabled||!!policy.hotspot_enabled}>নিশ্চিত করুন</button>
          </Form></details>}
        </div></td></tr>
      })}</tbody></table></div>
      {!d.inventory.length&&<p>সক্রিয় রাউটার নেই।</p>}
      <p role="status">{report}</p>
      {d.manage&&<><h3 id="ep-policy">Expired profile and pool · {selected?.name}</h3>{rows.length>0?<Form method="post"><input type="hidden" name="op" value="access"/><label>Router<select name="router" value={router} onChange={e=>{setRouter(e.target.value);setProfile("")}}>{routers.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
    <label>Expired PPPoE profile<select name="profile" value={chosen.profile_name} onChange={e=>setProfile(e.target.value)}>{rows.map(p=><option key={p.profile_name}>{p.profile_name}</option>)}</select></label><label>Expired IP pool<select name="pool" value={chosen.remote_address} onChange={e=>setProfile(rows.find(p=>p.remote_address===e.target.value)!.profile_name)}>{[...new Set(rows.map(p=>p.remote_address))].map(pool=><option key={pool}>{pool}</option>)}</select></label>
    <p>Local Address · {chosen.local_address||"—"} · Speed · {chosen.rate_limit||"—"} · {chosen.last_synced_at}</p>
    <fieldset key={router}><legend>Optional access systems</legend><label><input type="checkbox" name="radius" disabled={!d.bindings.radius} defaultChecked={!!saved?.radius_enabled&&d.bindings.radius}/> Captive Portal / RADIUS</label><label><input name="hotspot" type="checkbox" disabled={!d.bindings.hotspot} defaultChecked={!!saved?.hotspot_enabled&&d.bindings.hotspot}/> MikroTik Hotspot Redirect</label></fieldset><button disabled={!!busy||navigation.state!=="idle"}>Save router policy</button></Form>:<p>Sync a PPPoE profile that uses a named IP pool to select it here. Captive Portal / RADIUS and MikroTik Hotspot default to OFF.</p>}
    <h2>RouterOS HTTP redirect guide</h2><p>Use the ISP’s own HTTP probe and landing listener. The listener issues the fixed HTTPS redirect and discards the incoming request. HTTPS traffic stays end-to-end encrypted.</p><Form method="post"><input type="hidden" name="op" value="network"/><fieldset><legend>Local NAT values</legend>{([["list","Expired subscriber address list"],["probe","ISP HTTP probe IPv4"],["incoming","HTTP probe port"],["listener","HTTP landing listener IPv4"],["port","HTTP listener port"]] as const).map(([key,text])=><label key={key}>{text}<input name={key} value={nat[key]} onChange={e=>setNat({...nat,[key]:e.target.value})}/></label>)}</fieldset><button disabled={!ready}>Save guide values</button></Form><pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{guide}</pre><button onClick={()=>void navigator.clipboard.writeText(guide).then(()=>setCopy("Copied"),()=>setCopy("Select and copy the guide above"))}>Copy NAT guide</button> <span role="status">{copy}</span><p><a href="https://help.mikrotik.com/docs/spaces/ROS/pages/3211299/NAT" rel="noreferrer">MikroTik NAT reference</a></p>
    <h2>Hotspot walled-garden reference</h2><pre>{"/ip hotspot walled-garden add dst-host="+new URL(d.landing).hostname+" disabled=yes"}</pre><button onClick={()=>void navigator.clipboard.writeText("/ip hotspot walled-garden add dst-host="+new URL(d.landing).hostname+" disabled=yes").then(()=>setCopy("Copied"),()=>setCopy("Select and copy the guide above"))}>Copy Hotspot guide</button>
    </>}</section>}
    {tab==="payment"&&<section><Link to="/settings/payments">Payment gateways</Link><h2>Approved hosted payment links</h2>{d.merchants.length?d.merchants.map(m=><Form method="post" key={m.id}><input type="hidden" name="op" value="link"/><input type="hidden" name="merchant" value={m.id}/><label>Approved HTTPS payment origin<input type="url" name="origin" defaultValue={m.approved_origin??""}/></label><label>{m.provider} · {m.account_name}<input type="url" name="url" defaultValue={m.hosted_url??""} placeholder="Approved merchant-hosted payment URL"/></label><button>Save link</button></Form>):<p>Verified live PayBill merchants appear here.</p>}</section>}
  </main>;
}
