import {connectTunnelNative,relayTunnelRest,assertTunnelNodeBinding,privateGatewayFailure,type TunnelBridgeEnv,type TunnelStreamScope,type TunnelRestScope,type TunnelNodeBinding} from "./router-tunnel-bridge.server";

type Route={tenantId:string;routerId:number;profileId:string;generation:string;address:string;createdOperation:string|null;state:string;nodeId?:string|null;nodeConfigurationSha256?:string|null};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function privateAddress(host:string){
  if(!/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(host))return false;
  const n=host.split(".").map(Number);return n.every(v=>v<256)&&(n[0]===10||n[0]===172&&n[1]>=16&&n[1]<=31||n[0]===192&&n[1]===168);
}
/** Select the gateway only when the saved endpoint is the exact reserved
 * private address of this router's current managed tunnel. Public/dynamic
 * endpoints retain the ordinary direct adapter. This is a routing decision,
 * never a source-IP identity or a mandatory IP-binding policy. */
export async function privateRouterTunnel(env:{DB:D1Database}&TunnelBridgeEnv,tenant:string,id:number,host:string,createdOperation:string|null){
  if(!privateAddress(host))return null;
  const tenantHash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(tenant))),v=>v.toString(16).padStart(2,"0")).join("");
  const key="mikrotik.tunnel.profile.v1."+tenantHash+"."+id;
  const load=async()=>{
    const record=await env.DB.prepare(`SELECT s.value FROM settings s JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
      JOIN erp_mikrotik_routers r ON r.id=? AND r.is_active=1
      WHERE s.key=? AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)`)
      .bind(tenant,id,key).first<{value:string}>();
    if(!record)return null;
    try{
      const p=JSON.parse(record.value) as Route;
      if(p.tenantId!==tenant||p.routerId!==id||!uuid.test(p.profileId)||!uuid.test(p.generation)||p.createdOperation!==createdOperation)return null;
      return p;
    }catch{throw privateGatewayFailure("private_tunnel_config_invalid");}
  };
  const selected=await load();if(!selected||selected.address!==host)return null;
  if(!selected.nodeId&&!env.ROUTER_TUNNEL_BRIDGE_CONFIG)return null;
  let binding:TunnelNodeBinding|undefined;
  if(selected.nodeId){
    if(!uuid.test(selected.nodeId)||typeof selected.nodeConfigurationSha256!=="string"||!/^[a-f0-9]{64}$/.test(selected.nodeConfigurationSha256))throw privateGatewayFailure("private_tunnel_config_invalid");
    binding={tenantId:tenant,nodeId:selected.nodeId,configurationSha256:selected.nodeConfigurationSha256};
    try{await assertTunnelNodeBinding(env,binding);}catch{throw privateGatewayFailure("private_tunnel_changed");}
  }
  if(!["server_ready","connected"].includes(selected.state))throw privateGatewayFailure("private_tunnel_not_ready");
  async function assertCurrent(){
    const current=await load();
    if(!current||current.profileId!==selected!.profileId||current.generation!==selected!.generation||current.address!==selected!.address||
      (current.nodeId??null)!==(selected!.nodeId??null)||(current.nodeConfigurationSha256??null)!==(selected!.nodeConfigurationSha256??null)||
      !["server_ready","connected"].includes(current.state))throw privateGatewayFailure("private_tunnel_changed");
    if(binding){try{await assertTunnelNodeBinding(env,binding);}catch{throw privateGatewayFailure("private_tunnel_changed");}}
  }
  return {assertCurrent,rest:async(port:number,path:string,method:string,authorization:string,body:string|null,timeoutMs:number,signal?:AbortSignal)=>{
    await assertCurrent();
    const scope:TunnelRestScope={schemaVersion:1,tenantId:tenant,routerId:id,profileId:selected.profileId,generation:selected.generation,
      transport:"direct_rest",port,serverName:host,timeoutMs:Math.min(15000,timeoutMs),path,method,authorization,body};
    return relayTunnelRest(env,scope,selected.address,signal,binding);
  },connect:async(mode:"api"|"api_ssl",port:number,timeoutMs:number,signal?:AbortSignal)=>{
    await assertCurrent();
    const scope:TunnelStreamScope={schemaVersion:1,tenantId:tenant,routerId:id,profileId:selected.profileId,generation:selected.generation,
      transport:mode,port,serverName:mode==="api_ssl"?host:"",timeoutMs:Math.min(15000,timeoutMs)};
    return connectTunnelNative(env,scope,selected.address,signal,binding);
  }};
}
