import type {LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
import {readListLayout} from "../lib/list-layout.server";
import {mergeTable,tableSettings} from "../lib/ui-table.server";
import {routerAccess,workspacePolicy,requireTab} from "../lib/mikrotik-workspace.server";
import {orderedPaths} from "../lib/mikrotik-workspace";
import {deviceOverrides,effectiveRouterPolicy} from "../lib/device-visibility.server";
import {routerMaintenance} from "../lib/router-maintenance.server";
import {routerCollection} from "../lib/mikrotik-collection.server";
import {readRouterApi} from "../lib/mikrotik-api-observations.server";
import type {DirectTransport} from "../lib/mikrotik-direct-operations.server";
import {address} from "../lib/ipam-prefix";

const headers={"Cache-Control":"private, no-store"};
const unavailable=(status:number)=>Response.json({success:false},{status,headers});
type Target={router_id:number;username:string;session_id:string};

// One operator-initiated read when the accounting stream has no current IP.
// Resolve the router and session from the authorized customer before AND after
// the read. Never accept a router, username, address or session from the browser.
export async function loader({request,context}:LoaderFunctionArgs){
 try{
  if(request.method!=="GET"||request.headers.get("X-Requested-With")!=="JupiterERP"||
     (request.headers.has("Sec-Fetch-Site")&&request.headers.get("Sec-Fetch-Site")!=="same-origin"))return unavailable(403);
  const env=context.cloudflare.env as AuthEnv,db=env.DB;
  const actor=await getStaffSession(env,request);
  if(!actor)return unavailable(401);
  const query=new URL(request.url).searchParams,list=query.get("list"),id=Number(query.get("customer_id"));
  if(!Number.isSafeInteger(id)||id<1||!(list==="clients"||list==="billing"||list==="monitoring"))return unavailable(400);
  const admin=actor.role==="admin"||actor.role==="super_admin";
  if(!hasPermission(actor,"customers.view")||(!admin&&!hasPermission(actor,"network.nms.view"))||
     (list==="billing"&&!hasPermission(actor,"billing.view")))return unavailable(403);
  const sources:("clients"|"billing")[]=list==="monitoring"?["clients","billing"]:[list];
  const grants=await Promise.all(sources.map(async source=>{
   const [saved,settings]=await Promise.all([readListLayout(db,source),tableSettings(db,source)]);
   const layout=await mergeTable(db,source,saved,settings);
   return (source==="billing"?["c1","c17","c18"]:["c1","c18","c19"]).every(key=>{
    const item=layout.items.find(i=>i.place==="column"&&i.id===key);
    return item&&item.enabled!==false&&(!item.permission||hasPermission(actor,item.permission))&&
     (!item.resourcePermission||hasPermission(actor,item.resourcePermission));
   });
  }));
  if(!grants.every(Boolean))return unavailable(403);
  const target=()=>db.prepare(`SELECT er.id AS router_id,trim(c.username) AS username,cs.last_session_id AS session_id
   FROM customers c LEFT JOIN packages p ON p.id=c.package_id
   JOIN erp_mikrotik_routers er ON er.id=coalesce(c.mikrotik_router_id,p.mikrotik_router_id) AND er.is_active=1
   JOIN customer_connection_state cs ON cs.customer_id=c.id
   WHERE c.id=? AND c.archived_at IS NULL AND lower(trim(c.protocol_type))='pppoe'
    AND lower(trim(coalesce(c.status,'')))<>'left' AND lower(trim(coalesce(c.billing_status,'')))<>'left'
    AND length(trim(c.username)) BETWEEN 1 AND 255 AND length(trim(cs.last_session_id)) BETWEEN 1 AND 255
    AND cs.connection_status='online' AND julianday(cs.last_checked_at) BETWEEN julianday('now','-5 minutes') AND julianday('now')
    AND NOT EXISTS(SELECT 1 FROM customers other LEFT JOIN packages op ON op.id=other.package_id
     WHERE other.id<>c.id AND other.archived_at IS NULL AND lower(trim(other.protocol_type))='pppoe'
     AND lower(trim(other.username))=lower(trim(c.username)) AND coalesce(other.mikrotik_router_id,op.mikrotik_router_id)=er.id)
    AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id
     AND d.status!='retired' AND d.router_id IS NOT NULL AND d.router_id<>er.id)
    ${admin?"":"AND "+STAFF_CUSTOMER_SCOPE_SQL}`).bind(id,...(admin?[]:[actor.staffId])).first<Target>();
  const current=await target();
  if(!current||/[\x00-\x1f\x7f]/.test(current.username))return unavailable(404);
  const routerId=current.router_id,{tenant}=await routerAccess(env,actor,routerId);
  const [off,stored,collection,maintenance]=await Promise.all([
   deviceOverrides(db,tenant,actor.role),workspacePolicy(db,tenant,routerId),
   routerCollection(db,"inventory",routerId),routerMaintenance(db,routerId)
  ]);
  if(off.includes("family.mikrotik")||!collection.monitoring||maintenance.paused)return unavailable(403);
  const policy=effectiveRouterPolicy(stored.policy,off);
  requireTab(policy,"clients");
  const allowed=orderedPaths(policy,["api","api_ssl","cf_direct","direct_rest","tunnel_rest"]) as DirectTransport[];
  if(!policy.pull||!allowed.length)return unavailable(409);
  const signal=AbortSignal.any([request.signal,AbortSignal.timeout(5000)]);
  const {value:ip}=await readRouterApi(env,routerId,async call=>{
   const rows:unknown=await call("/ppp/active?.proplist=name,service,session-id,address&name="+encodeURIComponent(current.username)+"&service=pppoe");
   if(!Array.isArray(rows)||rows.length!==1)return null;
   const row=rows[0];
   if(row?.name!==current.username||row.service!=="pppoe"||row["session-id"]!==current.session_id||
      typeof row.address!=="string"||row.address.length>45)return null;
   const parsed=address(row.address);
   return parsed&&parsed.value!==0n&&(parsed.bits!==32||row.address===parsed.canonical)?parsed.canonical:null;
  },allowed,signal);
  if(!ip||signal.aborted)return unavailable(409);
  const after=await target();
  if(after?.router_id!==routerId||after.username!==current.username||after.session_id!==current.session_id||signal.aborted)return unavailable(409);
  return Response.json({success:true,customer_id:id,ip},{headers});
 }catch(error){
  return unavailable(error instanceof Response&&[401,403,404,409].includes(error.status)?error.status:503);
 }
}
