import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {cacheScope,cacheInput,cacheJson,cacheFail,requireCacheSchema,type CacheEnv} from "../lib/cache-server/identity.server";
import {cacheNodeIpv4,renderRouterScript,RouterScriptInputError} from "../lib/cache-server/router-script";
import {hardwareAccess} from "../lib/hardware-permissions.server";
import {hardwareAllowed} from "../lib/hardware-permissions";
import {featureEnabled} from "../lib/enterprise-controls.server";
import {deviceOverrides} from "../lib/device-visibility.server";
import {hasPermission} from "../lib/auth.server";
const accepted=new Set(["node_id","router_id","version","ingress_interface_list","client_cidrs","bypass_addresses","dns_port","boost_plan"]);
export async function loader(_:LoaderFunctionArgs){return cacheFail(405,"Use an owner-authorized POST to generate a script preview.")}
export async function action({request,context}:ActionFunctionArgs){
 try{
  const scope=await cacheScope(context.cloudflare.env as CacheEnv,request,"manage");
  requireCacheSchema(scope);
  const input=await cacheInput(request);
  if(Object.keys(input).some(key=>!accepted.has(key)))return cacheFail(400,"Unsupported preview field. Node address and tenant are read from the stored installation.");
  const nodeId=input.node_id,routerId=input.router_id;
  if(typeof nodeId!=="string"||!(/^[a-zA-Z0-9_-]{1,120}$/).test(nodeId)||typeof routerId!=="number"||!Number.isSafeInteger(routerId)||routerId<1)return cacheFail(400,"Select a configured cache node and router.");
  if(!await featureEnabled(scope.env,"mikrotik_workspace"))return cacheFail(403,"MikroTik workspace unavailable.");
  const [node, router, rights, overrides]=await Promise.all([
   scope.db.prepare("SELECT id,approved_dns_ipv4,approved_router_id,local_ip FROM cache_nodes WHERE isp_id=? AND id=?").bind(scope.ispId,nodeId).first<{id:string;approved_dns_ipv4:string|null;approved_router_id:number|null;local_ip:string|null}>(),
   // Existing router-transport ownership check, applied without initialization or
   // credential read. No foreign management row or tenant override is accepted.
   scope.db.prepare(`SELECT r.id,r.branch_id,r.pop_id,r.host FROM erp_mikrotik_routers r
     JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
     WHERE r.id=? AND r.is_active=1
     AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)`)
    .bind(scope.ispId,routerId).first<{id:number;branch_id:number|null;pop_id:number|null;host:string}>(),
   hardwareAccess(scope.db,scope.actor),
   deviceOverrides(scope.db,scope.ispId,scope.actor.role),
  ]);
  if(!node||!router||!hardwareAllowed(rights,"mikrotik.edit",router.branch_id,router.pop_id)||
    (!rights.head&&!hasPermission(scope.actor,"network.mikrotik.manage"))||overrides.includes("family.mikrotik")||overrides.includes("action.edit"))
    return cacheFail(403,"Node or router outside your permitted management scope.");
  if(node.approved_router_id!==routerId)return cacheFail(409,"Save the matching owner-approved router association before previewing.");
  if(!node.approved_dns_ipv4)return cacheFail(409,"Save the cache node's owner-approved DNS IPv4 address before generating a preview.");
  const nodeAddress=cacheNodeIpv4(node.approved_dns_ipv4);
  if(nodeAddress===router.host)return cacheFail(409,"Cache node and router management IPv4 address must be different.");
  const preview=await renderRouterScript({ispId:scope.ispId,nodeId:node.id,routerId:router.id,nodeAddress,
   version:input.version,ingressInterfaceList:input.ingress_interface_list,clientCidrs:input.client_cidrs,bypassAddresses:input.bypass_addresses,dnsPort:input.dns_port,boostPlan:input.boost_plan});
  if(node.local_ip&&node.local_ip!==nodeAddress)preview.warnings.unshift("HOLD activation: agent-reported IPv4 differs from the owner-approved DNS IPv4. No silent reassignment. Independently verify node identity, approved DNS listener and all source aliases/bypass before any activation.");
  return cacheJson({success:true,preview});
 }catch(error){
  if(error instanceof Response)return error;
  if(error instanceof RouterScriptInputError)return cacheFail(400,error.message);
  return cacheFail(503,"Router script preview unavailable.");
 }
}
