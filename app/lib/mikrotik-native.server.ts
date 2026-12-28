import {managedPatch} from "./managed-pppoe-comment.server";
import {neighborFields} from "./mikrotik-neighbors";
import {routerCommand,RouterSentenceReader} from "./mikrotik-wire.server";
import {decryptRouterPassword,routerEndpointCredentialScope,routerEndpointHostValid} from "./mikrotik-credentials.server";
import {routerTransportTenant,type CascadeEnv,type Rest} from "./mikrotik-cascade.server";
import {validPolicy} from "./mikrotik-workspace";
import {assertRouterIpBinding} from "./mikrotik-ip-binding";
import {verifyTransportIdentity,type RouterTransportIdentity} from "./mikrotik-transport-identity.server";
import {privateRouterTunnel} from "./router-tunnel-connection.server";

// Only management resources used by the ERP can reach this native adapter.
// Passwords, script source, private keys and RouterOS settings are never readable.
const readFields:Record<string,readonly string[]>={
  "/ip/neighbor":neighborFields,
  "/ppp/secret":[".id","name","profile","disabled","service","comment","caller-id"],
  "/ip/hotspot/user":[".id","name","profile","disabled"],
  "/ppp/profile":["name","local-address","remote-address","rate-limit"],
  "/ip/pool":["name","ranges"],
  "/queue/simple":[".id","name","target","max-limit","rate","disabled"],
  "/ppp/active":[".id","name","service","uptime","address","caller-id","session-id","bytes-in","bytes-out"],
  "/interface":[".id","name","type","running","disabled","mtu","actual-mtu","mac-address","rx-byte","tx-byte","last-link-up-time","last-link-down-time"],
  "/system/resource":["version","board-name","uptime","cpu-load","free-memory","total-memory"],
  "/system/identity":["name"],"/system/routerboard":["serial-number","routerboard","model"],
  "/system/license":["software-id","system-id"],
  "/ip/cloud":["public-address"],"/ip/address":["address","interface"],
  "/ip/route":["dst-address","gateway","immediate-gw","active"],
};
export {readFields as routerApiReadFields};
export type NativeApiOptions={mode?:"api"|"api_ssl"|"cf_direct";tenantId?:string;enrollActorId?:number;verifyIdentity?:boolean;
  onIdentity?:(identity:RouterTransportIdentity|null)=>void;signal?:AbortSignal};
type NativeRouter={host:string;port:number;username:string;password_ciphertext:string;timeout_seconds:number;connection_mode:string;
  branch_id:number|null;pop_id:number|null;endpoints_json:string|null;created_operation:string|null;managed_revision:number|null;
  config_json:string|null;policy_revision:number|null};
type Endpoint={publicApi:boolean;host:string;port:number;username:string;cipher:string;tlsVerify:boolean};
const clean=(value:unknown,max:number):value is string=>typeof value==="string"&&value.length>0&&value.length<=max&&!/[\u0000-\u001f\u007f]/.test(value);
const endpointError=()=>new Error("No verified native API endpoint configured.");
function endpoint(router:NativeRouter,mode:"api"|"api_ssl"|"cf_direct"):Endpoint{
  let value:unknown;
  if(router.endpoints_json!==null){
    try{value=(JSON.parse(router.endpoints_json) as Record<string,unknown>)[mode]}catch{throw endpointError();}
  }else{
    // A selected protocol never borrows the other protocol's saved endpoint.
    if(mode==="cf_direct")throw endpointError();
    const legacyModes=mode==="api"?["api","direct_api"]:["api_ssl","direct_api_ssl","router_agent"];
    if(!legacyModes.includes(router.connection_mode))throw endpointError();
    value={host:router.host,port:router.port,username:router.username,cipher:router.password_ciphertext,tlsVerify:true};
  }
  if(!value||typeof value!=="object"||Array.isArray(value))throw endpointError();
  const e=value as Record<string,unknown>,port=Number(e.port);
  const publicApi=mode==="cf_direct"&&e.protocol==="direct_api";
  const plain=publicApi||(mode==="cf_direct"&&e.protocol==="api");
  if(mode==="cf_direct"&&e.protocol!==undefined&&e.protocol!=="api_ssl"&&!plain)throw endpointError();
  if(plain&&e.tlsVerify!==false)throw endpointError();
  if(!clean(e.host,253)||!routerEndpointHostValid(e.host)||
    !(typeof e.port==="number"||typeof e.port==="string"&&/^\d{1,5}$/.test(e.port))||!Number.isSafeInteger(port)||port<1||port>65535||
    !clean(e.username,128)||!clean(e.cipher,16384)||(mode!=="api"&&!plain&&e.tlsVerify!==true))throw endpointError();
  return {publicApi,host:e.host.startsWith("[")?e.host.slice(1,-1):e.host,port,username:e.username,cipher:e.cipher,tlsVerify:mode!=="api"&&!plain};
}
function policyAllows(router:NativeRouter,mode:"api"|"api_ssl"|"cf_direct",write=false){
  if(router.config_json===null)return mode!=="cf_direct";
  try{
    const policy=JSON.parse(router.config_json);
    return validPolicy(policy)&&policy.routes.some(route=>route.key===mode&&route.enabled)&&(!write||policy.push);
  }catch{return false;}
}

/** The selected, saved protocol controls TLS explicitly. Hosts are routing
 * configuration, never identity or source-IP authorization. Authentication is
 * tenant/router scoped; API-SSL always retains certificate verification. */
export async function withNativeApi<T>(env:CascadeEnv,id:number,work:(call:Rest)=>Promise<T>,options:NativeApiOptions={}) {
  if(options.signal?.aborted)throw new Error("Router request cancelled.");
  const tenant=await routerTransportTenant(env,id,options.tenantId);
  const mode=options.mode??"api_ssl",label=mode==="cf_direct"?"Cloudflare Direct API":mode!=="api"?"API-SSL":"API";
  if(mode!=="api"&&mode!=="api_ssl"&&mode!=="cf_direct")throw endpointError();
  const load=()=>env.DB.prepare(`SELECT r.host,r.port,r.username,r.password_ciphertext,r.timeout_seconds,r.connection_mode,r.branch_id,r.pop_id,
    m.endpoints_json,m.created_operation,m.revision AS managed_revision,p.config_json,p.revision AS policy_revision
    FROM erp_mikrotik_routers r JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
    LEFT JOIN mikrotik_managed_routers m ON m.router_id=r.id AND m.tenant_id=i.tenant_id
    LEFT JOIN mikrotik_sync_policy p ON p.router_id=r.id AND p.tenant_id=i.tenant_id
    WHERE r.id=? AND r.is_active=1 AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers f WHERE f.router_id=r.id AND f.tenant_id<>i.tenant_id)`)
    .bind(tenant,id).first<NativeRouter>();
  const router=await load();
  if(!router||!Number.isSafeInteger(router.timeout_seconds)||router.timeout_seconds<1||router.timeout_seconds>300||!policyAllows(router,mode))throw endpointError();
  const target=endpoint(router,mode),snapshot=JSON.stringify(router);
  assertRouterIpBinding(router.config_json===null?undefined:JSON.parse(router.config_json).ipBinding,target.host);
  const privateApi=mode==="cf_direct"&&!target.publicApi&&!target.tlsVerify;
  const tunnel=mode==="cf_direct"&&!privateApi?null:await privateRouterTunnel(env,tenant,id,target.host,router.created_operation);
  // Never send the private API credential over a public socket.
  if(privateApi&&!tunnel)throw Error("API requires this router’s connected private tunnel. Use API-SSL for a public address.");
  const secret=await decryptRouterPassword(target.cipher,env.NID_ENCRYPTION_KEY,routerEndpointCredentialScope(tenant,id,router.created_operation,target.publicApi?"cf_public_api":privateApi?"cf_private_api":mode));
  if(options.signal?.aborted)throw new Error("Router request cancelled.");
  const deadline=Date.now()+router.timeout_seconds*1000;
  const socket=tunnel?await tunnel.connect(target.tlsVerify?"api_ssl":"api",target.port,router.timeout_seconds*1000,options.signal):
    (await import("cloudflare:sockets")).connect({hostname:target.host,port:target.port},{secureTransport:target.tlsVerify?"on":"off",allowHalfOpen:false});
  // Cloudflare rejects `closed` as well as `opened` when TLS or TCP fails.
  // Consume the close rejection without retaining/logging endpoint credentials.
  void socket.closed.catch(()=>{});
  const reader=new RouterSentenceReader(socket.readable.getReader()),writer=socket.writable.getWriter();
  let timer:ReturnType<typeof setTimeout>|undefined,finished=false,identityVerified=false;
  const assertCurrent=async(write=false)=>{
    const current=await load();
    if(!current||JSON.stringify(current)!==snapshot||!policyAllows(current,mode,write))throw new Error("Router connection or permissions changed during the operation.");
    await tunnel?.assertCurrent();
  };
  const send=async(words:string[])=>{
    if(finished)throw new Error("Router API session has finished.");
    try{return await routerCommand(writer,reader,words)}catch(error){
      const message=error instanceof Error?error.message:"";
      if(/^(?:Router(?:OS)? API |Router closed the API connection\.|Unsupported RouterOS API |Ambiguous RouterOS API |Invalid RouterOS API )/.test(message))throw error;
      throw new Error(label+" connection failed.");
    }
  };
  const rawCall:Rest=async(path,method="GET",body={})=>{
    if(typeof path!=="string"||path.length>2048||path.includes("#")||path.split("?").length>2)throw new Error("Unsupported router resource.");
    const [raw,query]=path.split("?"),segments=raw.split("/");let last:string;
    try{last=decodeURIComponent(segments[segments.length-1])}catch{throw new Error("Unsupported router resource.");}
    const record=/^\*[0-9a-f]+$/i.test(last)?last:null;
    const base=record?segments.slice(0,-1).join("/"):raw,fields=readFields[base];
    const params=new URLSearchParams(query);
    if(new Set(params.keys()).size!==Array.from(params.keys()).length)throw new Error("Unsupported router lookup.");
    if(["/ping","/interface/monitor-traffic","/ip/route"].includes(base)){
      if(router.config_json!==null&&JSON.parse(router.config_json).pull!==true)throw new Error("Router monitoring reads are disabled.");
      await assertCurrent();
    }
    if(!record&&method==="GET"&&base==="/ping"){
      const address=params.get("address"),count=params.get("count");
      if(params.size!==2||!address||!routerEndpointHostValid(address)||!count||!/^[1-4]$/.test(count))throw new Error("Unsupported bounded router ping.");
      const rows=await send(["/ping","=address="+(address.startsWith("[")?address.slice(1,-1):address),"=count="+count]);
      if(rows.length>Number(count)+1)throw new Error("Router API ping response exceeds the supported limit.");
      const allowed=["sent","received","packet-loss","min-rtt","avg-rtt","max-rtt","time","host","seq","size","ttl","status"];
      return rows.map(row=>Object.fromEntries(allowed.filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]])));
    }
    if(!record&&method==="GET"&&base==="/interface/monitor-traffic"){
      const name=params.get("interface");
      if(params.size!==2||params.get("once")!=="true"||!clean(name,128)||name.includes(",")||/^(?:all|\*)$/i.test(name))throw new Error("Unsupported bounded interface sample.");
      const rows=await send(["/interface/monitor-traffic","=interface="+name,"=once=true"]);
      if(rows.length>1)throw new Error("Ambiguous RouterOS API interface sample.");
      const allowed=["name","rx-bits-per-second","tx-bits-per-second","rx-packets-per-second","tx-packets-per-second"];
      return rows.map(row=>Object.fromEntries(allowed.filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]])));
    }
    if(!fields)throw new Error("Unsupported router resource.");
    if(method==="GET"&&!record){
      const props=(params.get(".proplist")||"").split(",");
      if(!props.length||new Set(props).size!==props.length||!props.every(x=>fields.includes(x)))throw new Error("Unsupported router fields.");
      const words=[base+"/print","=.proplist="+props.join(",")];
      for(const [key,value] of params){
        if(key===".proplist")continue;
        if(base==="/ip/route"?key!=="dst-address"||value!=="0.0.0.0/0":!["name","service","interface",".id","session-id"].includes(key)||!clean(value,255))throw new Error("Unsupported router lookup.");
        words.push("?"+key+"="+value);
      }
      if(base==="/ip/route"&&params.get("dst-address")!=="0.0.0.0/0")throw new Error("Default-route lookup requires its bounded destination filter.");
      // .proplist is a request, not a trust boundary: discard unexpected fields.
      return (await send(words)).map(row=>Object.fromEntries(props.filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]])));
    }
    if(params.size||!body||typeof body!=="object"||Array.isArray(body))throw new Error("Unsupported router operation.");
    const attrs=Object.entries(body);
    if(!attrs.every(([,value])=>typeof value==="string"&&value.length<=512&&!/[\u0000-\u001f\u007f]/.test(value)))throw new Error("Unsupported router operation.");
    let words:string[];
    if(record&&method==="PATCH"&&["/ppp/secret","/ip/hotspot/user"].includes(base)&&attrs.length===1&&["true","false"].includes(body.disabled))
      words=[base+"/set","=.id="+record,"=disabled="+body.disabled];
    else if(record&&method==="PATCH"&&base==="/ppp/secret"&&managedPatch(body))
      words=[base+"/set","=.id="+record,"=comment="+body.comment];
    else if(record&&method==="DELETE"&&["/ppp/secret","/ip/hotspot/user","/ppp/active"].includes(base)&&attrs.length===0)
      words=[base+"/remove","=.id="+record];
    else if(!record&&base==="/ppp/secret"&&method==="PUT"&&body.service==="pppoe"&&clean(body.name,255)&&clean(body.password,512)&&clean(body.profile,128)&&
      ["true","false"].includes(body.disabled)&&attrs.every(([key])=>["name","password","service","profile","comment","disabled"].includes(key)))
      words=[base+"/add",...attrs.map(([key,value])=>"="+key+"="+value)];
    else throw new Error("Unsupported router operation.");
    await assertCurrent(true);
    if(!identityVerified){await verifyTransportIdentity(env,tenant,id,mode,rawCall);identityVerified=true;}
    await assertCurrent(true);
    await send(words);return null;
  };
  const session=async()=>{
    try{await socket.opened}catch{throw new Error(label+" connection failed.");}
    await send(["/login","=name="+target.username,"=password="+secret]);
    if(mode==="cf_direct"||options.enrollActorId!==undefined||options.verifyIdentity===true){
      await assertCurrent();
      const identity=await verifyTransportIdentity(env,tenant,id,mode,rawCall,{enrollActorId:options.enrollActorId});
      options.onIdentity?.(identity);
      await assertCurrent();identityVerified=true;
    }
    // This API does not use RouterOS tags: serialize caller requests so concurrent
    // reads cannot consume another command's reply or mutation acknowledgement.
    let tail:Promise<unknown>=Promise.resolve();
    const call:Rest=(...args)=>{
      const next=tail.then(()=>rawCall(...args));tail=next.catch(()=>{});return next;
    };
    return work(call);
  };
  let abort:(()=>void)|undefined;
  const cancellation=options.signal?new Promise<never>((_,reject)=>{
    abort=()=>{finished=true;void socket.close().catch(()=>{});reject(new Error("Router request cancelled."));};
    options.signal!.addEventListener("abort",abort,{once:true});if(options.signal!.aborted)abort();
  }):null;
  try{return await Promise.race([session(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error(label+" timed out.")),Math.max(0,deadline-Date.now()))}),...(cancellation?[cancellation]:[])])}
  finally{finished=true;clearTimeout(timer);if(abort)options.signal?.removeEventListener("abort",abort);void socket.close().catch(()=>{})}
}
