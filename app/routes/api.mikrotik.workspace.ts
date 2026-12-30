import type { CollectorTelemetryEnv } from "../lib/collector-telemetry.server";
import {readRouterLiveReadings} from "../lib/mikrotik-collection.server";
import {readRouterCard} from "../lib/router-card.server";
import {directHealthStatement,routerConfigStamp} from "../lib/router-connection-evidence.server";
import {deviceOverrides,effectiveRouterPolicy} from "../lib/device-visibility.server";
import {monitorPath,snmpProfile,saveSnmpProfile} from "../lib/mikrotik-monitor.server";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {hardwareAllowed} from "../lib/hardware-permissions";
import {importAccess,processChunk} from "../lib/client-import.server";
import {readNeighbors,currentObjects,discoverRouter,requireTab,routerAccess,saveWorkspacePolicy,unavailable,workspacePolicy,workspacePage} from "../lib/mikrotik-workspace.server";
import {orderedPaths,validPolicy,workspaceTabs,type WorkspaceTab} from "../lib/mikrotik-workspace";
import {modesFor,routerFor,withRest,type CascadeEnv} from "../lib/mikrotik-cascade.server";
import {withNativeApi} from "../lib/mikrotik-native.server";
import type {Rest} from "../lib/mikrotik-cascade.server";
import {routerMaintenance} from "../lib/router-maintenance.server";
import {routerCollection} from "../lib/mikrotik-collection.server";
import {directClientSessions,kickDirectSession,synchronizeDirectSecrets,type DirectOperations} from "../lib/mikrotik-direct-operations.server";
import {verifyTransportIdentity} from "../lib/mikrotik-transport-identity.server";
import {readRouterTrafficPreview} from "../lib/mikrotik-api-observations.server";

const headers={"Cache-Control":"private, no-store"};
const response=(value:unknown)=>Response.json(value,{headers});
function fault(e:unknown){
  if(e instanceof Response)return e;
  console.error("MikroTik workspace operation failed",e instanceof Error?e.name:"storage");
  return Response.json({error:"Router workspace unavailable. Check the database migration and transport health."},{status:503,headers});
}
function tabKey(key:unknown):WorkspaceTab {
  if(typeof key!=="string"||!Object.hasOwn(workspaceTabs,key))return unavailable(400,"Invalid workspace tab.");
  return key as WorkspaceTab;
}
export async function loader({request,context}:LoaderFunctionArgs){
 try{
  const env=context.cloudflare.env as AuthEnv, url=new URL(request.url),id=Number(url.searchParams.get("router_id"));
  const staff=await getStaffSession(env,request);if(!staff)return unavailable(401,"Sign in required.");
  const {tenant,router,access,mayWrite}=await routerAccess(env,staff,id);
  const off=await deviceOverrides(env.DB,tenant,staff.role);
  if(off.includes("family.mikrotik"))return unavailable(404,"Unavailable.");
  const {policy:stored,revision,legacy}=await workspacePolicy(env.DB,tenant,id);
  const policy=effectiveRouterPolicy(stored,off);
  const tab=tabKey(url.searchParams.get("tab")||"routers");
  requireTab(policy,tab);
  const profiles=hardwareAllowed(access,"mikrotik.profiles",router.branch_id,router.pop_id);
  if(tab==="discovery"&&!profiles)return unavailable(403,"Profile access required.");
  if(["clients","unmapped","queue"].includes(tab)&&!hasPermission(staff,"customers.view"))return unavailable(403,"Client access required.");
  const rights={assign:access.head&&profiles,accounting:access.head||hasPermission(staff,"btrc.accounting.manage"),edit:mayWrite&&hardwareAllowed(access,"mikrotik.edit",router.branch_id,router.pop_id)&&(access.head||hasPermission(staff,"network.mikrotik.manage")),
    profiles,clients:hasPermission(staff,"customers.view"),create:hasPermission(staff,"customers.create"),update:hasPermission(staff,"customers.update")};
  const collection=await routerCollection(env.DB,"inventory",id);
  if((tab==="discovery"||tab==="unmapped")&&!collection.discovery)return unavailable(403,"Discovery is off.");
  const db=env.DB;
  if(tab==="routers"&&url.searchParams.has("live_traffic")){
    if(!collection.monitoring||!collection.graph)return unavailable(404,"Live traffic is off for this router.");
    if((await routerMaintenance(db,id)).paused)return unavailable(409,"Router is in maintenance mode.");
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(5000)]);
    return response(await readRouterTrafficPreview(env,id,policy,url.searchParams.get("live_traffic")!,url.searchParams.get("interface"),signal));
  }
  if(tab==="routers"&&url.searchParams.get("readings")==="1")return response(await readRouterLiveReadings(db,id,collection,tenant));
  if(tab==="routers"&&url.searchParams.get("card")==="1")return response(await readRouterCard(db,tenant,id,{policy,revision,legacy},collection,rights.clients,undefined,env));
  const receiverEnv=env as CollectorTelemetryEnv;
  const telemetry=collection.monitoring&&receiverEnv.COLLECTOR_TELEMETRY_MODE
    ? await import("../lib/collector-telemetry.server").then(async ({readDeviceSnapshots})=>{
      const sources=await db.prepare("SELECT id FROM network_ingest_routers WHERE mikrotik_router_id=? AND is_active=1").bind(id).all<{id:number}>();
      const rows=await readDeviceSnapshots<{source_timestamp:string;routeros_version:string;uptime:string;cpu_load:number;free_memory:number;total_memory:number;received_at:string}>(receiverEnv,"router_snapshot",sources.results.map(row=>row.id));
      return rows.sort((a,b)=>Date.parse(b.source_timestamp)-Date.parse(a.source_timestamp))[0]??null;
    })
    : collection.monitoring?await db.prepare(`SELECT t.routeros_version,t.uptime,t.cpu_load,t.free_memory,t.total_memory,t.received_at
   FROM network_ingest_routers n JOIN network_router_telemetry t ON t.router_id=n.id
   WHERE n.mikrotik_router_id=? AND n.is_active=1 ORDER BY t.received_at DESC LIMIT 1`).bind(id).first():null;
  const observation=collection.monitoring&&policy.metrics.includes("active")?await db.prepare("SELECT active_pppoe FROM mikrotik_sync_observations WHERE tenant_id=? AND router_id=?").bind(tenant,id).first<number>("active_pppoe"):null;
  const health=(await db.prepare("SELECT mode,checked_at,status,identity,version,latency_ms,detail,public_ip,tunnel_ip FROM mikrotik_sync_health WHERE tenant_id=? AND router_id=?").bind(tenant,id).all<{mode:string;version?:string;public_ip?:string;tunnel_ip?:string}>()).results.filter(h=>policy.routes.some(m=>m.enabled&&m.key===h.mode)).map(h=>({...h,version:policy.metrics.includes("version")?h.version:null,public_ip:policy.metrics.includes("publicIp")?h.public_ip:null,tunnel_ip:policy.metrics.includes("tunnelIp")?h.tunnel_ip:null}));
  const collector=policy.routes.some(m=>m.enabled&&m.key==="api")?await import("../lib/nms-snmp-secret.server").then(m=>m.mikrotikCollectorReceipt(db,id)):null;
  const packages=tab==="discovery"&&profiles?(await db.prepare("SELECT id,name,network_protocol FROM packages WHERE mikrotik_router_id=? AND is_active=1 ORDER BY name").bind(id).all()).results:[];
  const monitorRaw=collection.monitoring?await db.prepare("SELECT measurement FROM mikrotik_sync_monitor WHERE tenant_id=? AND router_id=?").bind(tenant,id).first<string>("measurement"):null;
  const sample=monitorRaw?JSON.parse(monitorRaw):null;
  const monitor=sample&&policy.routes.some(r=>r.enabled&&r.key===sample.mode)?{
    mode:sample.mode,checkedAt:sample.checkedAt,version:policy.metrics.includes("version")?sample.version:null,uptime:policy.metrics.includes("uptime")?sample.uptime:null,
    cpu:policy.metrics.includes("cpu")?sample.cpu:null,free:policy.metrics.includes("ram")?sample.free:null,total:policy.metrics.includes("ram")?sample.total:null
  }:null;
  const snmp=access.head&&mayWrite&&policy.routes.some(m=>m.enabled&&m.key==="snmp")?await snmpProfile(db,tenant,id):null;
  const page=Number(url.searchParams.get("page")??0);
  const {rows:pageRecords,...inventoryPage}=await workspacePage(db,tenant,id,tab,access.head,page,rights.clients,url.searchParams.has("generation")?url.searchParams.get("generation")||null:undefined,
    receiverEnv.COLLECTOR_SESSION_PAGE_STORAGE==="receiver"?receiverEnv:undefined);
  let records=pageRecords,directOperations:DirectOperations|undefined;
  if(tab==="clients"&&rights.edit&&rights.update){
    const direct=await directClientSessions(env,tenant,id,policy,staff.staffId,records as {id:number;name:string;control_version?:number}[]);
    records=direct.rows;directOperations=direct.directOperations;
  }
  const agentOperations=tab==="clients"?await import("../../workers/lib/mikrotik-agent").then(m=>m.mikrotikOperationReadiness(db,id)):undefined;
  const neighbors=tab==="discovery"&&policy.neighbors!==false?await readNeighbors(db,tenant,id,page,policy.routes.some(m=>m.key==="outbound_agent"&&m.enabled)):null;
  const card=tab==="routers"?await readRouterCard(db,tenant,id,{policy,revision,legacy},collection,rights.clients,undefined,env):null;
  return response({card,neighbors,policy,revision,health,snmp,monitor,agentOperations,directOperations,collector:collector?.transport==="api"?collector:null,activeCount:observation,legacy:legacy.filter(m=>policy.routes.some(r=>r.key===m.mode_key&&r.enabled)),rights,collection,
   telemetry:telemetry?Object.fromEntries(Object.entries(telemetry).filter(([key])=>({
     routeros_version:policy.metrics.includes("version"),uptime:policy.metrics.includes("uptime"),cpu_load:policy.metrics.includes("cpu"),
     total_memory:policy.metrics.includes("ram"),free_memory:policy.metrics.includes("ram"),received_at:policy.metrics.includes("poll")
  } as Record<string,boolean>)[key])):null,rows:records.slice(0,250),hasMore:records.length>250,packages,...inventoryPage});
 }catch(e){return fault(e)}
}
export async function action({request,context}:ActionFunctionArgs){
 try{
  if(request.method!=="POST"||!isSameOrigin(request))return unavailable(403,"Same-origin POST required.");
  const env=context.cloudflare.env as AuthEnv & CascadeEnv,db=env.DB;
  const staff=await getStaffSession(env,request);if(!staff)return unavailable(401,"Sign in required.");
  const input=await request.json().catch(()=>null);if(!input||typeof input!=="object"||Array.isArray(input))return unavailable(400,"Invalid request.");
  const data=input as Record<string,unknown>;
  const id=Number(data.router_id);
  const {tenant,router,access}=await routerAccess(env,staff,id,true);
  const off=await deviceOverrides(db,tenant,staff.role);
  const {policy:stored}=await workspacePolicy(db,tenant,id);
  const policy=effectiveRouterPolicy(stored,off);
  const mode=String(data.op);
  const actionName:Record<string,string>={save:"edit","snmp-settings":"edit",test:"probe",discover:"sync",assign:"map","pppoe-caller-id":"edit","pppoe-kick":"edit","import-preview":"import"};
  if(off.includes("family.mikrotik")||off.includes("action."+(actionName[mode]??mode)))return unavailable(403,"Action disabled.");
  if(data.tenant_id!==undefined)return unavailable(400,"Tenant identity is set by the installation.");
  const profiles=hardwareAllowed(access,"mikrotik.profiles",router.branch_id,router.pop_id);
  if(mode==="save"){
    if(!validPolicy(data.policy))return unavailable(400,"Invalid policy.");
    const directEnabled=stored.routes.some(r=>r.key==="cf_direct"&&r.enabled);
    const requested=data.policy.routes.find(r=>r.key==="cf_direct");
    if(off.includes("mode.cf_direct")&&Boolean(requested?.enabled)!==directEnabled)return unavailable(403,"Transport disabled.");
    if(directEnabled&&!requested)return unavailable(409,"Reload the router settings before saving.");
    await saveWorkspacePolicy(db,tenant,id,staff.staffId,Number(data.revision),data.policy);
    return response({message:"Router policy saved."});
  }
  if(mode==="snmp-settings"){
    if(!access.head||!policy.routes.some(r=>r.key==="snmp"&&r.enabled))return unavailable(403,"SNMP settings unavailable.");
    await saveSnmpProfile(env,tenant,id,staff.staffId,data);
    return response({message:"Read-only SNMP exporter settings saved."});
  }
  const paused=(await routerMaintenance(db,id)).paused;
  if(paused)return unavailable(409,"Router is in maintenance mode.");
  if(mode==="pppoe-caller-id"||mode==="pppoe-kick"){
    requireTab(policy,"clients");
    if(mode==="pppoe-kick"&&data.api_session_proof!==undefined){
      if(!policy.push||!hasPermission(staff,"customers.view")||!hasPermission(staff,"customers.update"))return unavailable(403,"Current client update permission is required.");
      return kickDirectSession(env,tenant,id,policy,staff,access.head,data);
    }
    if(!policy.push||!policy.routes.some(route=>route.key==="outbound_agent"&&route.enabled)||!hasPermission(staff,"customers.view")||!hasPermission(staff,"customers.update"))
      return unavailable(403,"Current client update permission and the outbound agent route are required.");
    return await import("../../workers/lib/mikrotik-agent").then(m=>m.enqueueMikrotikAgentOperation(env,staff,tenant,id,data));
  }
  if(mode==="test"){
    // Start before reading endpoint settings. A delayed response from a
    // replaced configuration must not certify the newer configuration.
    const checkedAt=new Date().toISOString();
    const row=await routerFor(db,id,tenant);if(!row)return unavailable(409,"Router unavailable.");
    const modes=(await modesFor(db,id,tenant)).filter(m=>policy.routes.some(r=>r.key===m.mode_key&&r.enabled));
    const results:string[]=[],verifications:{mode:string;status:string;identity_bound:boolean|null;diagnostic:string|null;latency_ms:number|null}[]=[];
    for(const key of orderedPaths(policy,["api","snmp","api_ssl","cf_direct","direct_rest","tunnel_rest","outbound_agent"])){
      if(key==="snmp"){
        if(!((await routerCollection(db,"inventory",id)).monitoring))continue;
        const start=Date.now();
        try{
          const measure=await monitorPath(env,tenant,id,policy,key);
          await db.prepare(`INSERT INTO mikrotik_sync_health(tenant_id,router_id,mode,checked_at,status,identity,version,latency_ms)
            VALUES(?,?,?,?,'verified',?,?,?) ON CONFLICT(tenant_id,router_id,mode) DO UPDATE SET checked_at=excluded.checked_at,status='verified',identity=excluded.identity,version=excluded.version,latency_ms=excluded.latency_ms,detail=NULL
            WHERE julianday(excluded.checked_at)>=julianday(mikrotik_sync_health.checked_at)`)
            .bind(tenant,id,key,checkedAt,measure.identity??null,measure.version??null,Date.now()-start).run();
          verifications.push({mode:key,status:"verified",identity_bound:null,diagnostic:null,latency_ms:Date.now()-start});
          results.push(key+" verified "+(measure.identity??"by collector")+" "+measure.checkedAt);
        }catch{
          await db.prepare(`INSERT INTO mikrotik_sync_health(tenant_id,router_id,mode,checked_at,status) VALUES(?,?,?,?,'unverified')
            ON CONFLICT(tenant_id,router_id,mode) DO UPDATE SET checked_at=excluded.checked_at,status='unverified',identity=NULL,version=NULL,latency_ms=NULL
            WHERE julianday(excluded.checked_at)>=julianday(mikrotik_sync_health.checked_at)`).bind(tenant,id,key,checkedAt).run();
          verifications.push({mode:key,status:"failed",identity_bound:null,diagnostic:"SNMP: verify exporter, credentials, target and sysName.",latency_ms:null});
          results.push("SNMP: verify exporter, credentials, target and sysName.");
        }
        continue;
      }
      if(key==="outbound_agent"){const {legacy}=await workspacePolicy(db,tenant,id);results.push("Agent · "+legacy.find(m=>m.mode_key===key)?.health_status);continue}
      const route=modes.find(m=>m.enabled&&m.mode_key===key);
      if(key!=="api"&&key!=="api_ssl"&&key!=="cf_direct"&&!route){results.push(key+" · Configure endpoint");continue}
      let identityBound:boolean|null=null;
      const check=async(call:Rest)=>{
        if(key!=="api"&&key!=="api_ssl"&&key!=="cf_direct")identityBound=Boolean(await verifyTransportIdentity(env,tenant,id,key,call,{enrollActorId:staff.staffId}));
        const info=await call("/system/resource?.proplist=version"),ids=await call("/system/identity?.proplist=name");
        const version=(Array.isArray(info)?info[0]:info)?.version,identity=(Array.isArray(ids)?ids[0]:ids)?.name;
        if(typeof version!=="string"||typeof identity!=="string")throw Error("Invalid identity response.");
        let publicIp:string|null=null,tunnelIp:string|null=null;
        if(policy.metrics.includes("publicIp")){try{const cloud=await call("/ip/cloud?.proplist=public-address");const ip=(Array.isArray(cloud)?cloud[0]:cloud)?.["public-address"];if(typeof ip==="string"&&/^[0-9a-f:.]+$/i.test(ip))publicIp=ip}catch{/* RouterOS Cloud may be unavailable. */}}
        if(policy.metrics.includes("tunnelIp")&&policy.tunnelInterface){try{
          const addresses=await call("/ip/address?.proplist=address,interface&interface="+encodeURIComponent(policy.tunnelInterface));
          const item=Array.isArray(addresses)?addresses.find(a=>a.interface===policy.tunnelInterface):null;
          if(typeof item?.address==="string"&&/^[0-9a-f:./]+$/i.test(item.address))tunnelIp=item.address;
        }catch{/* The configured interface may have no address. */}}
        return {identity,version,publicIp,tunnelIp};
      };
      const start=Date.now();let latency:number|null=null,identity:string|null=null,version:string|null=null,reason:string|null=null,publicIp:string|null=null,tunnelIp:string|null=null;
      try{const info=key==="api"||key==="api_ssl"||key==="cf_direct"?await withNativeApi(env,id,check,{mode:key,tenantId:tenant,enrollActorId:staff.staffId,onIdentity:observed=>{identityBound=observed!==null}}):await withRest(env,row,route!,check,tenant);identity=info.identity;version=info.version;publicIp=info.publicIp;tunnelIp=info.tunnelIp;latency=Date.now()-start}
      catch(e){const m=e instanceof Error?e.message:"";reason=/^(API(?:-SSL)? (?:timed out|connection failed)|No verified native API endpoint configured|REST endpoint unreachable|REST timed out|REST credentials required for this endpoint|Router REST HTTP [0-9]{3}|Router hardware identity does not match the confirmed router|Router hardware identity has not been confirmed\. Run Test Connection before API writes)[.]?$/.test(m)?m:"Router did not confirm identity and version."}
      const diagnostic=reason??(identityBound===false?"Authenticated API verified; optional hardware identity metadata is unavailable.":null);
      // Order checks by when the device read began. A late reply from before
      // a configuration change or newer failure cannot certify this route.
      await directHealthStatement(db,tenant,{routerId:id},key,{checkedAt:new Date(start).toISOString(),
        status:reason?"failed":"verified",identity,version,latency,detail:diagnostic,publicIp,tunnelIp}).run();
      verifications.push({mode:key,status:reason?"failed":"verified",identity_bound:identityBound,diagnostic,latency_ms:latency});
      results.push(key+" · "+(reason??(identity+" · "+version+" · "+latency+" ms"+(identityBound===false?" · optional hardware metadata unavailable":""))));
    }
    return response({verifications,message:results.join(" / ")||"No synchronous probe is configured for the selected modes."});
  }
  if(mode==="discover"){
    if(!profiles)return unavailable(403,"Profile access required.");
    if((env as typeof env&{JOSLINK_COMMERCIAL_PROVISIONING?:string}).JOSLINK_COMMERCIAL_PROVISIONING==="true"){const blocked=await import("../lib/joslink-commercial-provisioning.server").then(m=>m.requireJoslinkProvisioning(env,request));if(blocked)return blocked;}
    const out=await discoverRouter(env,tenant,id,policy);
    return response({...out,message:out.count+" inventory records refreshed via "+out.transport+"."});
  }
  const writeTab=["map","assign"].includes(mode)?"discovery":mode==="export"?"clients":["cancel","retry"].includes(mode)?"queue":"unmapped";
  requireTab(policy,writeTab);
  if(writeTab==="discovery"||writeTab==="unmapped"){
    if(!(await routerCollection(db,"inventory",id)).discovery)return unavailable(403,"Discovery is off.");
  }
  if(mode==="assign"){
    requireTab(policy,"discovery");
    if(!access.head||!profiles)return unavailable(403,"Main ISP assignment permission required.");
    const branch=data.branch_id===null?null:Number(data.branch_id),pop=data.pop_id===null?null:Number(data.pop_id);
    if([branch,pop].some(n=>n!==null&&(!Number.isSafeInteger(n)||n<1)))return unavailable(400,"Invalid Branch or POP.");
    const clock=await routerConfigStamp(db);
    const [change]=await db.batch([db.prepare(`UPDATE erp_mikrotik_routers AS r SET branch_id=?,pop_id=?,updated_at=datetime('now')${clock.update}
      WHERE id=? AND branch_id IS ? AND pop_id IS ? AND EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE tenant_id=?)
      AND (? IS NULL OR EXISTS(SELECT 1 FROM branches b WHERE b.id=? AND b.status='active'))
      AND (? IS NULL OR EXISTS(SELECT 1 FROM pops p WHERE p.id=? AND p.branch_id IS ? AND p.status='active'))
      AND NOT EXISTS(SELECT 1 FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.archived_at IS NULL AND
        COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)=r.id AND (c.branch_id IS NOT ? OR (? IS NOT NULL AND c.pop_id IS NOT ?)))
      AND NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands q WHERE q.router_id=r.id AND q.status IN ('pending','claimed'))`)
      .bind(branch,pop,id,data.previous_branch,data.previous_pop,tenant,branch,branch,pop,pop,branch,branch,pop,pop),
      db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,'router.location','network','router',?,?,? WHERE changes()=1")
      .bind(staff.staffId,String(id),JSON.stringify({branch:router.branch_id,pop:router.pop_id}),JSON.stringify({branch,pop}))]);
    if(!change.meta.changes)return unavailable(409,"Check the selected location, assigned clients and pending tasks before moving this router.");
    return response({message:"Router location updated."});
  }
  if(mode==="map"){
    if(!profiles)return unavailable(403,"Profile access required.");
    if(!["profile","hotspot_profile","pool","queue"].includes(String(data.kind)))return unavailable(400,"Select a supported mapping.");
    const hotspot=data.kind==="hotspot_profile";
    const mapping=db.prepare(`INSERT INTO mikrotik_sync_mappings(tenant_id,router_id,kind,name,package_id)
     SELECT DISTINCT o.tenant_id,o.router_id,${hotspot?"'hotspot_profile',o.profile":"o.kind,o.name"},p.id FROM ${currentObjects}
     JOIN packages p ON p.id=? AND p.mikrotik_router_id=o.router_id AND p.is_active=1
     ${hotspot?"AND p.network_protocol='hotspot'":data.kind==="profile"?"AND (p.network_protocol IS NULL OR p.network_protocol='pppoe')":""}
     WHERE o.tenant_id=? AND o.router_id=? AND ${hotspot?"o.profile=? AND o.kind='hotspot' AND ?='hotspot_profile'":"o.name=? AND o.kind=? AND o.kind IN ('pool','profile','queue')"}
     ON CONFLICT(tenant_id,router_id,kind,name) DO UPDATE SET package_id=excluded.package_id`).bind(data.package_id,tenant,id,data.name,data.kind);
    const writes=[mapping,db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'router.package-map','network','router',?,? WHERE changes()=1")
      .bind(staff.staffId,String(id),JSON.stringify({kind:data.kind,name:data.name,package_id:data.package_id}))];
    if(data.kind==="profile"||hotspot||data.kind==="pool"){
      const field=data.kind==="pool"?"ip_pool":"mikrotik_profile_name";
      writes.push(db.prepare("UPDATE packages SET "+field+"=? WHERE id=? AND mikrotik_router_id=? AND changes()=1").bind(data.name,data.package_id,id));
    }
    const [result]=await db.batch(writes);
    if(!result.meta.changes)return unavailable(409,"Mapping changed or package unavailable.");
    return response({message:"Package mapping saved."});
  }
  if(!hasPermission(staff,"customers.view"))return unavailable(403,"Client access required.");
  const scope="(?=1 OR (c.branch_id IS r.branch_id AND (r.pop_id IS NULL OR c.pop_id IS r.pop_id)))";
  const member=`SELECT c.id FROM customers c LEFT JOIN packages p ON p.id=c.package_id JOIN erp_mikrotik_routers r
    ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) JOIN reseller_wallet_installation i ON i.tenant_id=?
    WHERE r.is_active=1 AND r.id=? AND c.archived_at IS NULL AND ${scope}`;
  if(mode==="cancel"||mode==="retry"){
    if(!hasPermission(staff,"customers.update"))return unavailable(403,"Client update permission required.");
    const retry=mode==="retry";
    if(retry&&await import("../../workers/lib/mikrotik-agent").then(m=>m.mikrotikOperationMetadataSchema(db))&&await db.prepare("SELECT 1 FROM mikrotik_agent_command_metadata WHERE command_id=? AND tenant_id=? AND router_id=?").bind(data.id,tenant,id).first())
      return unavailable(409,"Typed operations are never replayed. Inspect the receipt and current session before making a new request.");
    const [write]=await db.batch([
      db.prepare(`UPDATE mikrotik_agent_commands SET status=?,last_error=?,completed_at=CASE WHEN ?=1 THEN NULL ELSE datetime('now') END,claimed_at=NULL
       WHERE router_id=? AND id=? AND status=? AND customer_id IN (${member}) AND NOT EXISTS
       (SELECT 1 FROM mikrotik_sync_cancellations x WHERE x.tenant_id=? AND x.router_id=? AND x.command_id=mikrotik_agent_commands.id)
       AND NOT EXISTS (SELECT 1 FROM mikrotik_agent_commands newer WHERE newer.router_id=mikrotik_agent_commands.router_id
         AND newer.customer_id=mikrotik_agent_commands.customer_id AND newer.id>mikrotik_agent_commands.id AND ?=1)`)
       .bind(retry?"pending":"failed",retry?null:"Cancelled by operator",Number(retry),id,data.id,retry?"failed":"pending",tenant,id,Number(access.head),tenant,id,Number(retry)),
      ...(retry?[]:[db.prepare("INSERT INTO mikrotik_sync_cancellations SELECT ?,?,? WHERE changes()=1").bind(tenant,id,data.id)]),
      db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,?,'network','mikrotik_agent_commands',? WHERE changes()=1").bind(staff.staffId,"router.queue."+mode,String(data.id))
    ]);
    if(!write.meta.changes)return unavailable(409,"This task is no longer eligible.");
    return response({message:retry?"Task queued for retry.":"Pending task cancelled."});
  }
  if(mode==="export"){
    requireTab(policy,"queue");
    if(data.api_sync===true){
      if(!hasPermission(staff,"customers.update"))return unavailable(403,"Client update permission required.");
      return synchronizeDirectSecrets(env,tenant,id,policy,staff,access.head,data);
    }
    if(!policy.push||!policy.routes.some(r=>r.key==="outbound_agent"&&r.enabled)||!hasPermission(staff,"customers.update"))return unavailable(403,"Agent export is off or unavailable.");
    if(!Array.isArray(data.ids)||!data.ids.length||data.ids.length>250||!data.ids.every((n:unknown)=>Number.isSafeInteger(n)))return unavailable(400,"Select up to 250 clients.");
    const ids=Array.from(new Set<number>(data.ids.map(Number)));
    const result=await db.prepare(`INSERT OR IGNORE INTO mikrotik_agent_commands(router_id,customer_id,operation,status)
      SELECT ?,c.id,'sync','pending' FROM customers c WHERE c.id IN (${member}) AND c.id IN (SELECT value FROM json_each(?))
      AND lower(c.protocol_type)='pppoe' AND trim(c.username)<>'' AND EXISTS
      (SELECT 1 FROM mikrotik_router_agent_tokens t WHERE t.router_id=? AND t.is_active=1)
      AND NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands q WHERE q.customer_id=c.id AND q.router_id=? AND q.status IN ('pending','claimed'))`).bind(id,tenant,id,Number(access.head),JSON.stringify(ids),id,id).run();
    return response({message:result.meta.changes+" eligible client tasks queued."});
  }
  if(!["import","import-preview","enable","disable","remove"].includes(mode))return unavailable(400,"Unknown router operation.");
  const names=data.names;
  if(!Array.isArray(names)||!names.length||names.length>250||names.some((n:unknown)=>typeof n!=="string"||!n.length||n.length>255)||
    !["pppoe","hotspot"].includes(String(data.kind)))return unavailable(400,"Select discovered clients of one service.");
  const importing=mode==="import"||mode==="import-preview";
  const found=(await db.prepare(`SELECT o.name,o.kind,o.profile,${importing?`(SELECT p.id FROM mikrotik_sync_mappings m JOIN packages p ON p.id=m.package_id
     WHERE m.tenant_id=o.tenant_id AND m.router_id=o.router_id AND m.kind=CASE WHEN o.kind='hotspot' THEN 'hotspot_profile' ELSE 'profile' END AND m.name=o.profile AND p.is_active=1 AND p.mikrotik_router_id=o.router_id AND p.network_protocol=o.kind)`:"NULL"} AS package_id,s.generation
     FROM ${currentObjects} WHERE o.tenant_id=? AND o.router_id=? AND o.kind=?
    AND o.name IN (SELECT value FROM json_each(?)) AND NOT EXISTS(SELECT 1 FROM customers c WHERE lower(trim(c.username))=lower(trim(o.name)) AND c.archived_at IS NULL)`)
    .bind(tenant,id,data.kind,JSON.stringify(names)).all<{name:string;kind:string;profile:string|null;package_id:number|null;generation:string}>()).results;
  if(found.length!==names.length)return unavailable(409,"Discovery changed or a client is already linked.");
  if(importing){
    if(!policy.pull)return unavailable(409,"Router-to-ERP sync is off.");
    const a=await importAccess(env,request,mode==="import-preview");
    if(!a.wizard||!hasPermission(staff,"customers.create"))return unavailable(403,"Client import access required.");
    if(typeof data.job_id!=="string"||!/^[a-f0-9-]{36}$/i.test(data.job_id))return unavailable(400,"Invalid import identifier.");
    const service=data.kind as "pppoe"|"hotspot";
    const rows=found.slice().sort((a,b)=>a.name.localeCompare(b.name)).map(o=>({username:o.name,name:o.name,profile:o.profile??"",package_id:o.package_id??""}));
    const reviewId=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([tenant,staff.staffId,id,service,data.job_id,found[0]?.generation,rows])))),n=>n.toString(16).padStart(2,"0")).join("");
    const requestData={operation:"preview",format:"rsc",job_id:data.job_id,router_id:id,offset:0,total:found.length,rows};
    const preview=await processChunk(a,requestData,service);
    if(mode==="import-preview")return response({outcome:preview,review_id:reviewId,message:preview.ready+" eligible, "+preview.review+" for review. No clients created."});
    if(data.review_id!==reviewId||preview.ready!==found.length||preview.review!==0)return unavailable(409,"Preview changed or some accounts need a package mapping. Review again.");
    const commercialBlock=(env as typeof env&{JOSLINK_COMMERCIAL_PROVISIONING?:string}).JOSLINK_COMMERCIAL_PROVISIONING==="true"?await import("../lib/joslink-commercial-provisioning.server").then(m=>m.requireJoslinkProvisioning(env,request)):null;if(commercialBlock)return commercialBlock;
    await db.prepare("INSERT OR IGNORE INTO mikrotik_sync_imports(tenant_id,job_id,router_id,staff_id,kind) VALUES(?,?,?,?,?)").bind(tenant,data.job_id,id,staff.staffId,data.kind).run();
    const owner=await db.prepare("SELECT 1 FROM mikrotik_sync_imports WHERE tenant_id=? AND job_id=? AND router_id=? AND staff_id=? AND kind=?").bind(tenant,data.job_id,id,staff.staffId,data.kind).first();
    if(!owner)return unavailable(409,"Import identifier already used.");
    const outcome=await processChunk(a,{...requestData,operation:"commit"},service);
    return response({outcome,message:outcome.ready+" eligible, "+outcome.review+" for review, "+(outcome.total-outcome.ready-outcome.review)+" skipped."});
  }
  if(!policy.push||!hasPermission(staff,"customers.update")||names.length!==1)return unavailable(403,"Single-client router access required.");
  const target=await routerFor(db,id,tenant);if(!target)return unavailable(409,"Router unavailable.");
  const routes=await modesFor(db,id,tenant),name=found[0].name,resource=data.kind==="pppoe"?"/ppp/secret":"/ip/hotspot/user";
  for(const key of orderedPaths(policy,["api","api_ssl","cf_direct","direct_rest","tunnel_rest"])){
    const route=routes.find(r=>r.mode_key===key&&r.enabled);if(!route&&key!=="api"&&key!=="api_ssl"&&key!=="cf_direct")continue;
    let mutationStarted=false;
    try{
      const change=async(call:Rest)=>{
        const read=()=>call(resource+"?.proplist=.id,name,disabled"+(data.kind==="pppoe"?",service":"")+"&name="+encodeURIComponent(name));
        const rows=await read(),one=Array.isArray(rows)&&rows.length===1?rows[0]:null;
        if(!one||one.name!==name||!/^\*[0-9a-f]+$/i.test(one[".id"])||(data.kind==="pppoe"&&!["pppoe","any"].includes(one.service)))return unavailable(409,"Router record changed.");
        const targetPath=resource+"/"+encodeURIComponent(one[".id"]);
        mutationStarted=true;
        if(mode==="remove")await call(targetPath,"DELETE");else await call(targetPath,"PATCH",{disabled:mode==="disable"?"true":"false"});
        const after=await read();if(!Array.isArray(after)||(mode==="remove"?after.length!==0:after.length!==1||after[0].name!==name||String(after[0].disabled)!==String(mode==="disable")))return unavailable(409,"Readback did not confirm the change. Refresh discovery.");
      };
      if(key==="api"||key==="api_ssl"||key==="cf_direct")await withNativeApi(env,id,change,{mode:key,tenantId:tenant});else await withRest(env,target,route!,change,tenant);
    }catch(error){
      if(error instanceof Response)throw error;
      if(mutationStarted)return unavailable(409,"Router outcome unknown. Refresh discovery before retrying.");
      continue;
    }
    await db.batch([db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'network','router',?,?)")
      .bind(staff.staffId,"router.unmapped."+mode,String(id),JSON.stringify({name,kind:data.kind})),
      db.prepare("UPDATE mikrotik_sync_objects SET disabled=?,generation=CASE WHEN ?=1 THEN '' ELSE generation END WHERE tenant_id=? AND router_id=? AND kind=? AND name=?")
        .bind(Number(mode==="disable"),Number(mode==="remove"),tenant,id,data.kind,name)]);
    return response({message:"Router confirmed the change."});
  }
  return unavailable(409,"No enabled write transport could verify this router record.");
 }catch(e){return fault(e)}
}
