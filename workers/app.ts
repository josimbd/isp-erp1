import {forbidden,denial,checkAction} from "../app/lib/access-levels";
import {invoiceOutcome,smsFailure} from "../src/core/retryQueue";
import {installationTenant} from "../app/lib/installation-identity.server";
import {storeRouterTelemetry,type CollectorTelemetryEnv} from "../app/lib/collector-telemetry.server";
import {routerConfigStamp} from "../app/lib/router-connection-evidence.server";
import {isSystemHubArea,protectedPlatformRequest,settingsAreaForPath} from "../app/lib/master-settings-groups";
import {noteOverviewFailure} from "../app/lib/overview-failures.server";
import {commercialGate,requireLicensedAction} from "../app/lib/commercial-license.server";
import {isInventoryVerifyPath} from "../app/lib/inventory-public-path";
import {moduleGate} from "../app/lib/module-access.server";
import {installationGate} from "../app/lib/installation-guard.server";
import {hardwareAccess,ensureScopeSchema} from "../app/lib/hardware-permissions.server";
import {hardwareAllowed,deviceRight,hardwareRouteRights} from "../app/lib/hardware-permissions";
import {syncTenantPackage} from "../app/lib/tenant-package-sync.server";
import {compactIpamReceipts,runIpamRetention} from "../app/lib/retention-cleanup";
import {ipamEnabled,recordIpam} from "../app/lib/ipam.server";
import {collectionFromForm} from "../app/lib/mikrotik-collection";
import {collectionKeyPrefix,validCollection,collectionPreset,routerCollection,effectiveInventoryCollectionSql as inventoryCollectionSql,parseCollection} from "../app/lib/mikrotik-collection.server";
import { createRequestHandler } from "react-router";
import { connect } from "cloudflare:sockets";
import {routerCommand,RouterSentenceReader} from "../app/lib/mikrotik-wire.server";
import { rollupNmsMetrics } from "./lib/nms-rollup";
import {monitoringGate,monitoringInstallation,type MonitoringEnvironment} from "../app/lib/monitoring-product";
import { detectNmsDeviceOutages } from "./lib/nms-alerts";
import { canWriteD1Telemetry, runStorageGovernanceReadOnly } from "../app/lib/storage-governance.server";
import { runHrmSecurityArchive } from "../app/lib/hrm-security-archive.server";
import { runAutoSuspend } from "../app/lib/auto-suspend";
import { runScheduledAutoOff } from "../app/lib/scheduled-auto-off.server";
import { reconcileTurboBoosts } from "../app/lib/turbo-boost.server";
import { runCustomerSchedules } from "../app/lib/customer-scheduler.server";
import { digestHex, getStaffSession, beginStaffVerification, shareStaffVerification, sessionVerifyReason, hasPermission, isSameOrigin, type AuthEnv, type StaffSession } from "../app/lib/auth.server";
import { handleHrmDeviceIngest } from "../app/lib/hrm-device-ingest.server";
import {popView,popViewWrite,type PopView} from "../app/lib/pop-view.server";
import {getClientSession,readClientSessionToken} from "../app/lib/client-auth.server";
import {destroyAdminSession,expiredSessionCookie,SessionReadUnavailable,readSessionToken} from "../app/lib/auth.server";
import {clearContinuity,continuityNavigation,hasContinuity,issueContinuity} from "../app/lib/session-continuity.server";
import { runScheduledMonthlyBilling } from "../app/lib/monthly-billing.server";
import { readDailyBillingPreflight } from "../app/lib/daily-billing-preflight";
// @ts-expect-error Existing JavaScript module has no declaration; covered by month-end regression tests.
import { runMonthEndCustomerInactivity } from "../app/lib/customer-month-end-inactivity.server.mjs";
import { isSmsModuleEnabled, sendSms, smsVaultLiveLocked } from "../app/lib/sms";
import { sendMonthlyBillingEmail } from "../app/lib/email";
import { runMonthlyBtrcDisSchedule } from "./lib/btrc-dis-monthly";
import { linkedCustomerRouter, customerConnectionRead, requestConnection, pullConnectionCommands, acknowledgeConnectionCommand, validPositive, validState } from "../app/lib/customer-connection.server";
import { listTelemetryRegistrations, registerScopedHttpsRouter } from "../app/lib/mikrotik-telemetry-registrations.server";
import { handlePppoeAgentSetup, handlePppoeAgentWebhook } from "../app/lib/pppoe-agent.server";
import { authenticateMikrotikAgentRequest, handleMikrotikAgentAccounting, handleMikrotikAgentAck, handleMikrotikAgentPoll, handleMikrotikAgentPing, handleMikrotikAgentDiscovery, handleMikrotikAgentAdmin, handleMikrotikWebhookKeyAdmin, handleMikrotikWebhook, prepareMikrotikAgentCommand, enqueueMikrotikAgentCommand } from "./lib/mikrotik-agent";
import { normalizePingTargetAddress } from "../app/lib/network-ping-target-address";
import {frozenIngressEnabled,normalizeFrozenHeartbeat,handleFrozenPppoeIngress,type FrozenIngestEnv} from "./lib/mikrotik-frozen-ingest";


import {encryptRouterPassword,decryptRouterPassword,routerEndpointHostValid,savedRouterEndpointCredentialScope} from "../app/lib/mikrotik-credentials.server";
import {legacyApiSslSnapshot,legacyApiSslFence,legacyApiSslMetadata,legacyNewApiSslMetadata,legacyApiSslReceipts,assertLegacyApiSslBinding} from "../app/lib/mikrotik-legacy-endpoint.server";
import {fetchCanonicalPppProfiles,refreshRouterProfiles} from "../app/lib/mikrotik-api-profiles.server";
import {tenantForWorkspace,storedPolicy,optionalDispatchPolicy,workspacePolicy,runDueDiscovery as runWorkspaceDiscovery} from "../app/lib/mikrotik-workspace.server";
import {readRouterApi,apiSessionObservations,syncScheduledApiSessions,type ApiSessionObservation,type ObservationRow,type ScheduledFence} from "../app/lib/mikrotik-api-observations.server";
import {handleRouterTunnel,handleRouterTunnelInstaller} from "../app/lib/mikrotik-tunnel.server";
import {modesFor,routerFor,dispatchPppoe,queueCascade,withCustomerDispatch,routerTransportTenant,dispatchLeaseSeconds,routerOperationFailure,type PppoeDispatchFailure} from "../app/lib/mikrotik-cascade.server";
function validateRouterHost(host:string):string {
  const value=host.trim().toLowerCase();
  if(!routerEndpointHostValid(value))throw new Error("Enter a valid router IP address or DNS name.");
  return value;
}
async function testRouterApi(hostInput:string,port:number,username:string,password:string,timeoutSeconds:number,readSerial=false):Promise<{version:string;boardName:string;serial?:string}>{
  const host=validateRouterHost(hostInput);if(!Number.isInteger(port)||port<1||port>65535)throw new Error("API-SSL port must be between 1 and 65535.");
  if(!username.trim()||username.length>128||!password||password.length>256)throw new Error("Router API username and password are required.");
  const timeout=Math.max(5,Math.min(30,Math.floor(timeoutSeconds||10)));
  const socket=connect({hostname:host,port},{secureTransport:"on",allowHalfOpen:false});
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const work=async()=>{const reader=new RouterSentenceReader(socket.readable.getReader());const writer=socket.writable.getWriter();await routerCommand(writer,reader,["/login","=name="+username.trim(),"=password="+password]);const rows=await routerCommand(writer,reader,["/system/resource/print"]);const resource=rows[0]||{};if(!resource.version)throw new Error("RouterOS version was not returned.");let serial:string|undefined;if(readSerial){const boards=await routerCommand(writer,reader,["/system/routerboard/print","=.proplist=serial-number"]);const value=String(boards[0]?.["serial-number"]||"").trim();if(boards.length!==1||!/^[a-zA-Z0-9_-]{4,64}$/.test(value))throw new Error("Hardware serial unavailable");serial=value;}return{version:resource.version,boardName:resource["board-name"]||"MikroTik",serial};};
    return await Promise.race([work(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("Connection timed out.")),timeout*1000);})]);
  }catch(error){const message=error instanceof Error?error.message:"";if(/certificate|tls|handshake/i.test(message))throw new Error("TLS certificate check failed. Configure API-SSL with a trusted certificate.");if(/password|login|not permitted|permission/i.test(message))throw new Error("Router API login failed. Check the account and its permissions.");if(/timed out|abort/i.test(message))throw new Error("Connection timed out. Check the configured API-SSL port and network path.");if(/disallowed address|cannot connect|proxy request/i.test(message))throw new Error("Router address is unreachable through the current network path.");throw new Error("Router API connection failed. Check the configured IP/DNS, API-SSL port, TLS certificate, and API permissions.");}
  finally{if(timer)clearTimeout(timer);try{socket.close();}catch{}}
}

async function verifyActivePppoeSession(env:Env,username:string):Promise<{verified:boolean;routerId:number|null;routerName:string|null}>{
 const tenant=await tenantForWorkspace(env);
 const configured=await env.DB.prepare(`SELECT r.id,r.name FROM erp_mikrotik_routers r
  WHERE r.is_active=1 AND EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)
   AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?) ORDER BY r.id`).bind(tenant,tenant).all<{id:number;name:string}>();
 const matches:{id:number;name:string}[]=[];
 for(const router of configured.results){
  try{
   const current=await readRouterApi(env,router.id,call=>call("/ppp/active?.proplist=name,service&name="+encodeURIComponent(username)+"&service=pppoe"));
   if(Array.isArray(current.value)&&current.value.some(row=>row&&row.name===username&&row.service==="pppoe"))matches.push(router);
  }catch{/* Unavailable or unauthorized routes cannot establish client identity. */}
 }
 return matches.length===1?{verified:true,routerId:matches[0].id,routerName:matches[0].name}:{verified:false,routerId:null,routerName:null};
}

async function handleClientLocationUpdate(request:Request,env:Env):Promise<Response>{
  if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405});
  if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
  const client=await getClientSession(env as AuthEnv,request);
  if(!client)return Response.json({success:false,error:"Client authentication required."},{status:401});
  let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid request body."},{status:400});}
  const latitude=Number(body?.latitude),longitude=Number(body?.longitude),accuracy=Number(body?.accuracy);
  if(!Number.isFinite(latitude)||latitude < -90||latitude > 90||!Number.isFinite(longitude)||longitude < -180||longitude > 180)
    return Response.json({success:false,error:"Valid location coordinates are required."},{status:400});
  if(!Number.isFinite(accuracy)||accuracy<0||accuracy>100)return Response.json({success:false,error:"Location accuracy must be 100 metres or better."},{status:400});
  const customer=await env.DB.prepare("SELECT id,username FROM customers WHERE id=? AND status='active'").bind(client.customerId).first<{id:number;username:string|null}>();
  const pppoe=String(customer?.username||"").trim();
  if(!customer||!pppoe)return Response.json({success:false,error:"Your PPPoE Username is not configured. Contact support."},{status:409});
  const verification=await verifyActivePppoeSession(env,pppoe);
  if(!verification.verified)return Response.json({success:false,error:"Your own PPPoE connection could not be verified from a live MikroTik Active Session. Location was not saved."},{status:403});
  await env.DB.prepare("INSERT INTO customer_locations (customer_id,latitude,longitude,accuracy_m,verified,updated_at) VALUES (?,?,?,?,1,datetime('now')) ON CONFLICT(customer_id) DO UPDATE SET latitude=excluded.latitude,longitude=excluded.longitude,accuracy_m=excluded.accuracy_m,verified=1,updated_at=datetime('now')").bind(client.customerId,latitude,longitude,accuracy).run();
  await env.DB.prepare("INSERT INTO system_logs (level,category,message,entity_type,entity_id) VALUES ('info','security','Customer location updated after verified active PPPoE session','customer',?)").bind(client.customerId).run();
  return Response.json({success:true,message:"Location updated after PPPoE verification.",verified_pppoe:true},{headers:{"Cache-Control":"no-store"}});
}

async function routerPing(env:Env,routerId:number,target:string):Promise<{online:boolean;latency_ms:number|null;packet_loss:number;sent:number;received:number;raw:string}>{
 const result=await readRouterApi(env,routerId,call=>call("/ping?address="+encodeURIComponent(target)+"&count=4"));
 const rows=result.value;
 if(!Array.isArray(rows)||!rows.length||rows.length>4||rows.some(row=>!row||typeof row!=="object"||Array.isArray(row)))throw Error("Router returned no ping measurement.");
 const last=rows[rows.length-1],first=rows[0];
 const integer=(value:unknown)=>value!==null&&value!==undefined&&value!==""&&Number.isSafeInteger(Number(value))?Number(value):null;
 const measuredSent=integer(last.sent??last["sent-count"]),measuredReceived=integer(last.received??last["received-count"]);
 const sent=measuredSent??rows.length,received=measuredReceived??rows.filter(row=>typeof row.time==="string"&&row.time!==""&&!row.status).length;
 if(sent<1||sent>4||received<0||received>sent||measuredSent===null&&rows.some(row=>!row.time&&!row.status))throw Error("Router returned incomplete ping measurements.");
 const rtt=String(last["avg-rtt"]??last.time??first.time??"").trim();
 let latency:number|null=null;
 const units=/^(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?(?:(\d+(?:\.\d+)?)(?:us|µs))?(?:(\d+(?:\.\d+)?)ns)?$/.exec(rtt);
 if(units&&units.slice(1).some(value=>value!==undefined))latency=Number(units[1]??0)*1000+Number(units[2]??0)+Number(units[3]??0)/1000+Number(units[4]??0)/1000000;
 const loss=(sent-received)/sent*100;
 return {online:received>0,latency_ms:received>0&&latency!==null&&Number.isFinite(latency)&&latency>=0?latency:null,packet_loss:loss,sent,received,raw:JSON.stringify(rows)};
}
async function routerDefaultGateways(env:Env,routerId:number):Promise<string[]>{
 const result=await readRouterApi(env,routerId,call=>call("/ip/route?.proplist=dst-address,gateway,immediate-gw,active&dst-address=0.0.0.0/0"));
 if(!Array.isArray(result.value))throw Error("Router returned no default-route observation.");
 return result.value.filter(row=>row&&typeof row==="object"&&row["dst-address"]==="0.0.0.0/0"&&
   (Boolean(String(row["immediate-gw"]??"").trim())||String(row.active).toLowerCase()==="true"||String(row.active).toLowerCase()==="yes"))
   .map(row=>String(row["immediate-gw"]||row.gateway||"").split("%")[0].trim())
   .filter((value,index,all)=>routerEndpointHostValid(value)&&all.indexOf(value)===index);
}

async function handleNetworkMonitoring(request:Request,env:Env,session:StaffSession):Promise<Response>{
  if(request.method!=="GET")return Response.json({success:false,error:"Method not allowed."},{status:405});
  if(!networkIsAdmin(session)&&!["network.mikrotik.view","network.olt.view","network.switch.view"].some(key=>hasPermission(session,key)))return Response.json({success:false,error:"Network category view permission required."},{status:403});
  const db=env.DB,access=await hardwareAccess(db,session);
  try{
    const tenant=await tenantForWorkspace(env);
    const allRouters=await db.prepare("SELECT r.id,r.name,r.host,r.routeros_version,r.branch_id,r.pop_id,"+inventoryCollectionSql+" AS collection FROM erp_mikrotik_routers r WHERE r.is_active=1 AND EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?) AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?) ORDER BY r.name").bind(tenant,tenant).all<any>();
    const routers:any[]=[];
    for(const router of allRouters.results||[]){
      if((networkIsAdmin(session)||hasPermission(session,"network.mikrotik.view"))&&hardwareAllowed(access,"mikrotik.view",router.branch_id,router.pop_id))routers.push(router);
    }
    if(!routers.length)return Response.json({success:true,mode:"unconfigured",message:"No MikroTik routers are assigned to your permitted Branch/POP scope.",checked_at:new Date().toISOString(),routers:[],targets:[]},{headers:{"Cache-Control":"no-store"}});
    const results:any[]=[];
    const enabled=routers.filter(router=>parseCollection(router.collection).ping);
    for(const router of enabled){
      const targets:any[]=[];
      try{
        const gateways=await routerDefaultGateways(env,Number(router.id));
        gateways.forEach((gateway,index)=>targets.push({name:gateways.length===1?"Gateway":`Gateway ${index+1}`,address:gateway,kind:"gateway"}));
      }catch{}
      const deviceRows=await db.prepare("SELECT id,name,ip_address,type,device_type,branch_id,pop_id FROM network_devices WHERE ip_address IS NOT NULL AND trim(ip_address)<>'' AND lower(COALESCE(device_type,type,'')) IN ('olt','switch','router','mikrotik','link','uplink','upstream') ORDER BY name").all<any>();
      for(const d of deviceRows.results||[]){
        const kind=String(d.device_type||d.type||"").toLowerCase();
        const categoryAllowed=kind==="olt"?(networkIsAdmin(session)||hasPermission(session,"network.olt.view")):kind==="switch"?(networkIsAdmin(session)||hasPermission(session,"network.switch.view")):(networkIsAdmin(session)||hasPermission(session,"network.mikrotik.view"));
        if(!categoryAllowed||!hardwareAllowed(access,deviceRight(kind,"view")??"mikrotik.view",d.branch_id,d.pop_id))continue;
        if(!await networkBranchPopAllowed(db,session,d.branch_id==null?null:Number(d.branch_id),d.pop_id==null?null:Number(d.pop_id)))continue;
        if(d.branch_id!==router.branch_id || d.pop_id!==router.pop_id)continue;
        targets.push({name:d.name,address:d.ip_address,kind:kind||"device",device_id:d.id});
      }
      const probes=await Promise.all(targets.map(async target=>{
        try{const p=await routerPing(env,Number(router.id),target.address);return {...target,...p,source_router:router.name,source_router_id:router.id,checked_at:new Date().toISOString()};}
        catch{return {...target,online:null,status:"unknown",latency_ms:null,packet_loss:null,sent:null,received:null,error:"Router probe unavailable",source_router:router.name,source_router_id:router.id,checked_at:new Date().toISOString()};}
      }));
      results.push({id:router.id,name:router.name,host:router.host,version:router.routeros_version,targets:probes});
    }
    const measuredTargets=results.flatMap(r=>r.targets);
    const mode=!enabled.length?"paused":measuredTargets.some(p=>typeof p.online==="boolean")?"live":"unavailable";
    return Response.json({success:true,mode,checked_at:new Date().toISOString(),routers:results,targets:measuredTargets},{headers:{"Cache-Control":"no-store"}});
  }catch(error){return Response.json({success:false,error:"Router-originated monitoring is unavailable through the enabled, authorized API routes."},{status:503,headers:{"Cache-Control":"no-store"}});}
}

function ingestHex(bytes: Uint8Array): string { return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join(""); }
async function ingestTokenHash(token: string): Promise<string> {
  return ingestHex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))));
}
function ingestSafeEqual(a: string,b: string): boolean {
  if(a.length!==b.length)return false;let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0;
}
async function handleNetworkIngestCredentials(request:Request,env:Env,session:StaffSession):Promise<Response>{
  if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405});
  let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid JSON."},{status:400});}

  const routerId=Number(body?.router_id);
  if(!Number.isSafeInteger(routerId)||routerId<=0)return Response.json({success:false,error:"Valid router_id is required."},{status:400});
  const router=await env.DB.prepare("SELECT r.id,r.name,r.mikrotik_router_id,m.branch_id,m.pop_id FROM network_ingest_routers r LEFT JOIN erp_mikrotik_routers m ON m.id=r.mikrotik_router_id WHERE r.id=? AND r.is_active=1").bind(routerId).first<{id:number;name:string;mikrotik_router_id:number|null;branch_id:number|null;pop_id:number|null}>();
  if(!router)return Response.json({success:false,error:"Active telemetry router not found."},{status:404});
  if(!hasPermission(session,"network.mikrotik.manage"))return Response.json({success:false,error:"MikroTik management permission required."},{status:403});
  // Older CGNAT telemetry registrations may predate the ERP inventory link.
  // Only administrators may issue credentials for those legacy rows.
  if(router.mikrotik_router_id==null){
    if(!networkIsAdmin(session))return Response.json({success:false,error:"This telemetry router is not linked to an ERP MikroTik inventory record. Ask an administrator to link it before issuing a token."},{status:409});
  }else if(!await networkBranchPopAllowed(env.DB,session,router.branch_id,router.pop_id)){
    return Response.json({success:false,error:"MikroTik router is outside your assigned management scope."},{status:403});
  }
  let deviceIds:number[]|null=null;
  if(body?.device_ids!==undefined){
    if(!Array.isArray(body.device_ids)||body.device_ids.length>500)return Response.json({success:false,error:"device_ids must be an array of at most 500 device IDs."},{status:400});
    deviceIds=[...new Set<number>((body.device_ids as unknown[]).map(Number))];
    if(deviceIds.some(id=>!Number.isSafeInteger(id)||id<=0))return Response.json({success:false,error:"Invalid device_ids."},{status:400});
    for(const id of deviceIds){const found=await env.DB.prepare("SELECT id,device_type,branch_id,pop_id FROM network_devices WHERE id=?").bind(id).first<any>();if(!found)return Response.json({success:false,error:"One or more network devices were not found."},{status:404});const manageKey=found.device_type==="olt"?"network.olt.manage":"network.switch.manage";if(!hasPermission(session,manageKey)||!await networkBranchPopAllowed(env.DB,session,found.branch_id==null?null:Number(found.branch_id),found.pop_id==null?null:Number(found.pop_id)))return Response.json({success:false,error:"A mapped device is outside your category permission or Branch/POP scope."},{status:403});if(Number(found.branch_id||0)!==Number(router.branch_id||0)||(found.pop_id!=null&&router.pop_id!=null&&Number(found.pop_id)!==Number(router.pop_id)))return Response.json({success:false,error:"Mapped device must belong to the same Branch and compatible POP as the MikroTik router."},{status:400});}
  }
  const token=ingestHex(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash=await ingestTokenHash(token);
  await env.DB.prepare("INSERT INTO network_ingest_credentials (router_id,token_hash,created_by,created_at,updated_at) VALUES (?,?,?,datetime('now'),datetime('now')) ON CONFLICT(router_id) DO UPDATE SET token_hash=excluded.token_hash,created_by=excluded.created_by,updated_at=datetime('now')").bind(routerId,tokenHash,session.staffId).run();
  if(deviceIds!==null){
    const statements=[env.DB.prepare("DELETE FROM network_ingest_device_map WHERE router_id=?").bind(routerId),...deviceIds.map(id=>env.DB.prepare("INSERT INTO network_ingest_device_map (router_id,device_id,created_by) VALUES (?,?,?)").bind(routerId,id,session.staffId))];
    await env.DB.batch(statements);
  }
  await env.DB.prepare("INSERT INTO system_logs (level,category,message,entity_type,entity_id,staff_id) VALUES ('warning','security','Network ingest token rotated','mikrotik_router',?,?)").bind(routerId,session.staffId).run();
  return Response.json({success:true,router_id:routerId,router_name:router.name,token,warning:"Copy this token now. It will not be shown again."},{headers:{"Cache-Control":"no-store"}});
}


async function handleNetworkIngestRouters(request:Request,env:Env,session:StaffSession):Promise<Response>{
  if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405});
  let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid JSON."},{status:400});}
  if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
  if(body?.collection!==undefined&&!validCollection(body.collection))return Response.json({success:false,error:"Invalid router monitoring options."},{status:400});
  if(body?.collection_on!==undefined && typeof body.collection_on!=="boolean")return Response.json({success:false,error:"Invalid collection switch."},{status:400});
  const collection=body?.collection??collectionPreset(body?.collection_on!==false);
  if(body?.operation==="register_scoped"){
    const {branch_id:branchId,pop_id:popId=null,registration_id:registrationId=null}=body;
    const name=typeof body.name==="string"?body.name.trim():"";
    const validId=(value:unknown)=>typeof value==="number"&&Number.isSafeInteger(value)&&value>0;
    if(!name||name.length>80||!validId(branchId)||(popId!==null&&!validId(popId))||(registrationId!==null&&!validId(registrationId)))
      return Response.json({success:false,error:"Enter a router name and a valid Branch/POP."},{status:400});
    return registerScopedHttpsRouter(env.DB,session,name,branchId,popId,registrationId,collection);
  }
  // Reversible removal only. Never deactivate a connected, mapped or credentialed HTTPS router.
  if(body?.operation==="archive"||body?.operation==="restore"){
    if(!networkIsAdmin(session)||!hasPermission(session,"network.mikrotik.manage"))return Response.json({success:false,error:"Administrator permission required to archive or restore HTTPS routers."},{status:403});
    if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
    const id=Number(body?.router_id),restore=body.operation==="restore";
    if(!Number.isSafeInteger(id)||id<1)return Response.json({success:false,error:"Valid HTTPS router ID required."},{status:400});
    const row=await env.DB.prepare("SELECT id,name,is_active,mikrotik_router_id,last_seen_at FROM network_ingest_routers WHERE id=?").bind(id).first<{id:number;name:string;is_active:number;mikrotik_router_id:number|null;last_seen_at:string|null}>();
    if(!row)return Response.json({success:false,error:"HTTPS router not found."},{status:404});
    if(Boolean(row.is_active)===restore)return Response.json({success:true,unchanged:true,message:restore?"Router is already active.":"Router is already archived."},{headers:{"Cache-Control":"no-store"}});
    if(!restore){
      const token=await env.DB.prepare("SELECT 1 FROM network_ingest_credentials WHERE router_id=? LIMIT 1").bind(id).first();
      const agent=await env.DB.prepare("SELECT 1 FROM mikrotik_pppoe_agents WHERE router_id=? LIMIT 1").bind(id).first();
      if(row.mikrotik_router_id!=null||row.last_seen_at||token||agent)return Response.json({success:false,error:"Protected connected router: HTTPS registration has a device link, telemetry history/credential, or PPPoE agent. Remove is blocked to preserve JOS-R5 and customer connectivity."},{status:409,headers:{"Cache-Control":"no-store"}});
    }else{
      const duplicate=await env.DB.prepare("SELECT id FROM network_ingest_routers WHERE id<>? AND is_active=1 AND lower(trim(name))=lower(?) LIMIT 1").bind(id,row.name).first();
      if(duplicate)return Response.json({success:false,error:"Another active HTTPS router has the same name. Rename/reconcile the duplicate before restoring."},{status:409});
    }
    const changed=await env.DB.prepare("UPDATE network_ingest_routers SET is_active=?,updated_at=datetime('now') WHERE id=? AND is_active=?").bind(restore?1:0,id,restore?0:1).run();
    if(Number(changed.meta?.changes)!==1)return Response.json({success:false,error:"Router state changed; refresh and retry."},{status:409});
    await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'network','network_ingest_router',?,?)")
      .bind(session.staffId,restore?"mikrotik.https_router.restored":"mikrotik.https_router.archived",String(id),JSON.stringify({name:row.name,is_active:restore?1:0,permanent_delete:false})).run();
    return Response.json({success:true,message:restore?"HTTPS router restored.":"Unused HTTPS router archived; no records or tokens deleted.",router_id:id,is_active:restore?1:0},{headers:{"Cache-Control":"no-store"}});
  }


  // Metadata-only rename; no token/key rotation, RouterOS scheduler edit or mapping change.
  if(body?.operation==="rename"){
    if(!networkIsAdmin(session)||!hasPermission(session,"network.mikrotik.manage"))return Response.json({success:false,error:"Only administrators may edit HTTPS router names."},{status:403});
    if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
    const id=Number(body?.router_id),name=typeof body?.name==="string"?body.name.trim():"";
    if(!Number.isSafeInteger(id)||id<1||name.length<1||name.length>80)return Response.json({success:false,error:"Valid router ID and name (1-80 characters) required."},{status:400});
    const before=await env.DB.prepare("SELECT id,name,is_active FROM network_ingest_routers WHERE id=?").bind(id).first<{id:number;name:string;is_active:number}>();
    if(!before)return Response.json({success:false,error:"HTTPS router not found."},{status:404});
    if(before.name===name)return Response.json({success:true,message:"Router name unchanged.",router_id:id},{headers:{"Cache-Control":"no-store"}});
    const duplicate=await env.DB.prepare("SELECT id FROM network_ingest_routers WHERE id<>? AND is_active=1 AND lower(trim(name))=lower(?) LIMIT 1").bind(id,name).first();
    if(duplicate)return Response.json({success:false,error:"Another active HTTPS router already uses that name."},{status:409});
    await env.DB.prepare("UPDATE network_ingest_routers SET name=?,updated_at=datetime('now') WHERE id=?").bind(name,id).run();
    await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'mikrotik.https_router.renamed','network','network_ingest_router',?,?,?)")
      .bind(session.staffId,String(id),JSON.stringify({name:before.name}),JSON.stringify({name})).run();
    return Response.json({success:true,message:"HTTPS Router display name updated. Existing telemetry, agent and mapping unchanged.",router_id:id},{headers:{"Cache-Control":"no-store"}});
  }

  // Link an existing HTTPS telemetry registration without rotating its token or touching RouterOS.
  if(body?.existing_ingest_router_id!==undefined){
    if(!networkIsAdmin(session)||!hasPermission(session,"network.mikrotik.manage"))return Response.json({success:false,error:"Administrator MikroTik management permission required."},{status:403});
    if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked"},{status:403});
    const ingestId=Number(body.existing_ingest_router_id),inventoryId=Number(body.mikrotik_router_id);
    if(!Number.isSafeInteger(ingestId)||ingestId<1||!Number.isSafeInteger(inventoryId)||inventoryId<1)return Response.json({success:false,error:"Valid telemetry and inventory router IDs required."},{status:400});
    const inventory=await env.DB.prepare("SELECT id,name,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(inventoryId).first<any>();
    if(!inventory)return Response.json({success:false,error:"Active MikroTik inventory router not found."},{status:404});
    if(!await networkBranchPopAllowed(env.DB,session,inventory.branch_id,inventory.pop_id))return Response.json({success:false,error:"Router outside assigned scope."},{status:403});
    const existing=await env.DB.prepare("SELECT id,mikrotik_router_id FROM network_ingest_routers WHERE id=? AND is_active=1").bind(ingestId).first<any>();
    if(!existing)return Response.json({success:false,error:"Active telemetry router not found."},{status:404});
    if(existing.mikrotik_router_id!=null&&Number(existing.mikrotik_router_id)!==inventoryId)return Response.json({success:false,error:"Telemetry router is already linked to another inventory router."},{status:409});
    const conflict=await env.DB.prepare("SELECT id FROM network_ingest_routers WHERE mikrotik_router_id=? AND id<>?").bind(inventoryId,ingestId).first<any>();
    if(conflict)return Response.json({success:false,error:"Inventory router is already linked to another telemetry registration."},{status:409});
    if(existing.mikrotik_router_id==null)await env.DB.prepare("UPDATE network_ingest_routers SET mikrotik_router_id=? WHERE id=? AND mikrotik_router_id IS NULL").bind(inventoryId,ingestId).run();
    return Response.json({success:true,linked:true,router_id:ingestId,mikrotik_router_id:inventoryId},{headers:{"Cache-Control":"no-store"}});
  }
  const mikrotikRouterId=Number(body?.mikrotik_router_id||0)||null;
  if(mikrotikRouterId===null&&!networkIsAdmin(session))return Response.json({success:false,error:"Only administrators may register an unlinked telemetry router. Link it to an ERP MikroTik inventory record first."},{status:403});
  let name=typeof body?.name==="string"?body.name.trim().slice(0,80):"";
  if(mikrotikRouterId!==null){
    if(!Number.isSafeInteger(mikrotikRouterId)||mikrotikRouterId<1)return Response.json({success:false,error:"Invalid MikroTik inventory router."},{status:400});
    const inventory=await env.DB.prepare("SELECT id,name,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(mikrotikRouterId).first<{id:number;name:string;branch_id:number|null;pop_id:number|null}>();
    if(!inventory)return Response.json({success:false,error:"Active MikroTik inventory router not found."},{status:404});
    if(!hasPermission(session,"network.mikrotik.manage")||!await networkBranchPopAllowed(env.DB,session,inventory.branch_id,inventory.pop_id))return Response.json({success:false,error:"MikroTik router is outside your assigned management scope."},{status:403});
    name=inventory.name;
    const existing=await env.DB.prepare("SELECT id,name,is_active,last_seen_at FROM network_ingest_routers WHERE mikrotik_router_id=?").bind(mikrotikRouterId).first<any>();
    if(existing)return Response.json({success:true,already_registered:true,router:existing},{headers:{"Cache-Control":"no-store"}});
  }
  if(!name)return Response.json({success:false,error:"Router name or an existing MikroTik inventory router is required."},{status:400});
  const createRegistration=env.DB.prepare(`INSERT INTO network_ingest_routers (name,mikrotik_router_id,created_by)
    SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM network_ingest_routers WHERE is_active=1
      AND lower(trim(name))=lower(?) AND (? IS NULL OR mikrotik_router_id IS NULL OR mikrotik_router_id=?))
    ON CONFLICT DO NOTHING`).bind(name,mikrotikRouterId,session.staffId,name,mikrotikRouterId,mikrotikRouterId);
  const [result]=await env.DB.batch([createRegistration,env.DB.prepare(`INSERT OR IGNORE INTO settings(key,value)
    SELECT ?||last_insert_rowid(),? WHERE changes()=1 AND ? IS NULL`)
    .bind(collectionKeyPrefix+"telemetry.",JSON.stringify(collection),mikrotikRouterId)]);
  if(Number(result.meta.changes)!==1){
    const existing=mikrotikRouterId===null?await env.DB.prepare("SELECT min(id) AS id,name,is_active,last_seen_at FROM network_ingest_routers WHERE is_active=1 AND mikrotik_router_id IS NULL AND lower(trim(name))=lower(?) HAVING count(*)=1").bind(name).first():await env.DB.prepare("SELECT id,name,is_active,last_seen_at FROM network_ingest_routers WHERE mikrotik_router_id=? AND is_active=1").bind(mikrotikRouterId).first();
    if(existing)return Response.json({success:true,already_registered:true,router:existing},{headers:{"Cache-Control":"no-store"}});
    return Response.json({success:false,error:"An active HTTPS router with this name already exists or requires review. Select its saved registration."},{status:409});
  }
  return Response.json({success:true,router:{id:result.meta.last_row_id,name,is_active:1,last_seen_at:null,mikrotik_router_id:mikrotikRouterId}},{headers:{"Cache-Control":"no-store"}});

}

async function handleNetworkIngestStatus(request:Request,env:Env,session:StaffSession,dashboardRights?:import("../app/lib/dashboard-network-telemetry.server").DashboardNetworkRights):Promise<Response>{
  if(request.method!=="GET")return Response.json({success:false,error:"Method not allowed."},{status:405});
  const url=new URL(request.url),pingOnly=url.searchParams.get("view")==="ping",selected=url.searchParams.get("router_id");
  if(selected!==null&&!/^[1-9][0-9]*$/.test(selected))return Response.json({success:false,error:"Invalid router selection."},{status:400});
  const selectedId=selected===null?null:Number(selected);
  if(selectedId!==null&&!Number.isSafeInteger(selectedId))return Response.json({success:false,error:"Invalid router selection."},{status:400});
  const dashboardOnly=url.searchParams.get("view")==="dashboard";
  if(dashboardOnly&&!dashboardRights)return forbidden();
  const summary=dashboardOnly?await import("../app/lib/dashboard-network-telemetry.server"):null;
  const tenant=summary?await summary.dashboardTenant(env):await tenantForWorkspace(env);
  const categories=summary&&dashboardRights?await summary.dashboardCategories(env,session,tenant,dashboardRights):null;
  if(summary&&!categories)return forbidden();
  const access=await hardwareAccess(env.DB,session),admin=access.head;
  const canMikrotik=(admin||hasPermission(session,"network.mikrotik.view"))&&(!summary||categories?.mikrotik);
  const canOlt=(admin||hasPermission(session,"network.olt.view"))&&(!summary||categories?.olt);
  const canSwitch=(admin||hasPermission(session,"network.switch.view"))&&(!summary||categories?.switchView);
  const erpRows=canMikrotik?await env.DB.prepare("SELECT "+(summary?"id,branch_id,pop_id":"id,name,host,port,routeros_version,board_name,last_test_status,branch_id,pop_id")+" FROM erp_mikrotik_routers r WHERE is_active=1 AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?) ORDER BY name").bind(tenant).all<any>():{results:[] as any[]};
  const visibleErp:any[]=[];
  for(const row of erpRows.results||[]){
    if(hardwareAllowed(access,"mikrotik.view",row.branch_id,row.pop_id))visibleErp.push(row);
  }
  const visibleErpIds=new Set(visibleErp.map(r=>Number(r.id)));
  if(selectedId!==null&&!visibleErpIds.has(selectedId))return Response.json({success:false,error:"Router outside your permissions."},{status:403});
  const ingestRows=canMikrotik?await env.DB.prepare("SELECT r.id,r.name,r.is_active,r.mikrotik_router_id,COALESCE(c.last_seen_at,r.last_seen_at) AS last_seen_at, " +(summary?summary.dashboardCollectionSql:"COALESCE((SELECT value FROM settings WHERE key='network.mikrotik.collection.inventory.'||r.mikrotik_router_id),(SELECT value FROM settings WHERE key='network.mikrotik.collection.telemetry.'||r.id))")+" AS collection_settings FROM network_ingest_routers r LEFT JOIN network_ingest_credentials c ON c.router_id=r.id ORDER BY r.name").all<any>():{results:[] as any[]};
  const visibleRouters=(ingestRows.results||[]).filter((r:any)=>(r.mikrotik_router_id==null?admin:visibleErpIds.has(Number(r.mikrotik_router_id)))&&(selectedId===null||Number(r.mikrotik_router_id)===selectedId));
  const visibleRouterIds=visibleRouters.map((r:any)=>Number(r.id));
  const policies=new Map<number, ReturnType<typeof parseCollection>>(visibleRouters.filter(r=>r.is_active===1&&(r.mikrotik_router_id==null||visibleErpIds.has(Number(r.mikrotik_router_id)))).map(r=>[Number(r.id),parseCollection(r.collection_settings)]));
  const samplesFor=(rows:any[],feature:keyof ReturnType<typeof parseCollection>)=>rows.filter(row=>policies.get(Number(row.router_id))?.[feature]);
  if(pingOnly){
    // The selector uses inventory IDs; source telemetry IDs stay explicit in
    // each sample. Reuse permissions and avoid loading unrelated traffic/maps.
    const enabled:number[]=[];
    for(const r of visibleRouters){if(r.is_active===1&&(await routerCollection(env.DB,"telemetry",Number(r.id))).ping)enabled.push(Number(r.id));}
    const marks=enabled.map(()=>"?").join(",");
    // Enumerate indexed target keys, then seek one latest sample per target.
    // An outer history scan would repeat this lookup for every retained poll.
    const pingRows=enabled.length?await env.DB.prepare(`WITH RECURSIVE targets(router_id,target_key) AS (
      SELECT r.id,(SELECT MIN(p.target_key) FROM network_router_ping_samples p WHERE p.router_id=r.id)
      FROM network_ingest_routers r WHERE r.id IN (${marks})
      UNION ALL
      SELECT t.router_id,(SELECT MIN(p.target_key) FROM network_router_ping_samples p
        WHERE p.router_id=t.router_id AND p.target_key>t.target_key)
      FROM targets t WHERE t.target_key IS NOT NULL
    ), source AS (
      SELECT p.* FROM targets t JOIN network_router_ping_samples p ON p.id=(SELECT s.id FROM network_router_ping_samples s
        WHERE s.router_id=t.router_id AND s.target_key=t.target_key ORDER BY s.source_timestamp DESC,s.id DESC LIMIT 1)
      UNION ALL
      SELECT p.* FROM network_ingest_routers r CROSS JOIN network_ping_targets t
      JOIN network_custom_ping_samples p ON p.id=(SELECT s.id FROM network_custom_ping_samples s
        WHERE s.router_id=r.id AND s.target_key=t.target_key ORDER BY s.source_timestamp DESC,s.id DESC LIMIT 1)
      WHERE r.id IN (${marks}) AND t.is_enabled=1
        AND p.target_address=t.address AND julianday(p.source_timestamp)>=julianday(t.updated_at)
    ) SELECT p.*,r.name AS router_name,r.mikrotik_router_id FROM source p JOIN network_ingest_routers r ON r.id=p.router_id
      ORDER BY r.name,p.target_key LIMIT 500`).bind(...enabled,...enabled).all<any>():{results:[]};
    return Response.json({success:true,routers:visibleRouters.map(({collection_settings,...router})=>router),erpRouters:visibleErp.map(({id,name})=>({id,name})),pingSamples:pingRows.results||[],selectedRouterId:selectedId},{headers:{"Cache-Control":"no-store"}});
  }
  if(summary){
    const rows=canOlt?await env.DB.prepare("SELECT d.id,d.name,d.type,d.device_type,d.status,d.branch_id,d.pop_id FROM network_devices d LEFT JOIN network_workspace_devices w ON w.device_id=d.id WHERE (w.tenant_id IS NULL OR w.tenant_id=?) AND lower(coalesce(nullif(d.device_type,''),d.type))='olt' ORDER BY d.type,d.name").bind(tenant).all<any>():{results:[]};
    const devices=rows.results.filter(d=>hardwareAllowed(access,"olt.view",d.branch_id,d.pop_id));
    return Response.json(await summary.readDashboardNetworkProjection(env,visibleRouters,devices,policies),{headers:{"Cache-Control":"private, no-store"}});
  }
  const deviceRows=await env.DB.prepare("SELECT id,name,type,device_type,ip_address,status,branch_id,pop_id FROM network_devices ORDER BY type,name").all<any>();
  const visibleDevices:any[]=[];
  for(const d of deviceRows.results||[]){
    const kind=String(d.device_type||d.type||"").toLowerCase();
    const categoryAllowed=admin||(kind==="olt"?canOlt:kind==="switch"?canSwitch:false);
    if(categoryAllowed&&hardwareAllowed(access,deviceRight(kind,"view")??"mikrotik.view",d.branch_id,d.pop_id))visibleDevices.push(d);
  }
  const visibleDeviceIds=new Set(visibleDevices.map(d=>Number(d.id)));
  const hasRouters=visibleRouterIds.length>0,routerMarks=visibleRouterIds.map(()=>"?").join(",");
  const [mappings,traffic,telemetry,pings,pingHistory,links,linkEvents]=hasRouters?await Promise.all([
    env.DB.prepare("SELECT router_id,device_id FROM network_ingest_device_map WHERE router_id IN ("+routerMarks+") ORDER BY router_id,device_id").bind(...visibleRouterIds).all<any>(),
    env.DB.prepare("WITH recent AS (SELECT t.* FROM network_traffic_samples t WHERE t.router_id IN ("+routerMarks+") AND julianday(t.source_timestamp)>=julianday('now','-24 hours') UNION ALL SELECT p.* FROM network_traffic_samples p WHERE p.router_id IN ("+routerMarks+") AND p.id IN (SELECT (SELECT p2.id FROM network_traffic_samples p2 WHERE p2.router_id=t.router_id AND p2.interface_name=t.interface_name AND julianday(p2.source_timestamp)<julianday('now','-24 hours') ORDER BY p2.source_timestamp DESC,p2.id DESC LIMIT 1) FROM network_traffic_samples t WHERE t.router_id IN ("+routerMarks+") AND julianday(t.source_timestamp)>=julianday('now','-24 hours') GROUP BY t.router_id,t.interface_name)),traffic_with_previous AS (SELECT recent.*,LAG(source_timestamp) OVER (PARTITION BY router_id,interface_name ORDER BY source_timestamp,id) AS previous_source_timestamp,LAG(rx_bps) OVER (PARTITION BY router_id,interface_name ORDER BY source_timestamp,id) AS previous_rx_bps,LAG(tx_bps) OVER (PARTITION BY router_id,interface_name ORDER BY source_timestamp,id) AS previous_tx_bps,ROW_NUMBER() OVER (PARTITION BY router_id,interface_name ORDER BY source_timestamp DESC,id DESC) AS sample_rank FROM recent) SELECT t.id,t.router_id,r.name AS router_name,t.interface_name,t.rx_bps,t.tx_bps,t.source_timestamp,t.received_at,t.previous_source_timestamp,t.previous_rx_bps,t.previous_tx_bps,CASE WHEN t.previous_source_timestamp IS NOT NULL AND julianday(t.source_timestamp)>julianday(t.previous_source_timestamp) THEN ROUND((julianday(t.source_timestamp)-julianday(t.previous_source_timestamp))*86400,3) ELSE NULL END AS elapsed_seconds FROM traffic_with_previous t JOIN network_ingest_routers r ON r.id=t.router_id WHERE t.router_id IN ("+routerMarks+") AND julianday(t.source_timestamp)>=julianday('now','-24 hours') AND t.sample_rank<=2881 ORDER BY t.source_timestamp DESC,t.id DESC").bind(...visibleRouterIds,...visibleRouterIds,...visibleRouterIds,...visibleRouterIds).all<any>(),
    (env as CollectorTelemetryEnv).COLLECTOR_TELEMETRY_MODE
      ? import("../app/lib/collector-telemetry.server").then(async ({readDeviceSnapshots})=>({
          results:(await readDeviceSnapshots<{router_id:number}>(env,"router_snapshot",visibleRouterIds))
            .map(row=>({...row,router_name:visibleRouters.find(router=>Number(router.id)===row.router_id)?.name})),
        }))
      : env.DB.prepare("SELECT t.*,r.name AS router_name FROM network_router_telemetry t JOIN network_ingest_routers r ON r.id=t.router_id WHERE t.router_id IN ("+routerMarks+") ORDER BY t.received_at DESC").bind(...visibleRouterIds).all<any>(),
    env.DB.prepare(`WITH RECURSIVE targets(router_id,target_key) AS (
      SELECT r.id,(SELECT MIN(p.target_key) FROM network_router_ping_samples p WHERE p.router_id=r.id)
      FROM network_ingest_routers r WHERE r.id IN (${routerMarks})
      UNION ALL
      SELECT t.router_id,(SELECT MIN(p.target_key) FROM network_router_ping_samples p
        WHERE p.router_id=t.router_id AND p.target_key>t.target_key)
      FROM targets t WHERE t.target_key IS NOT NULL
    )
    SELECT p.*,1 AS sample_rank,r.name AS router_name FROM targets t
    JOIN network_ingest_routers r ON r.id=t.router_id
    JOIN network_router_ping_samples p ON p.id=(SELECT s.id FROM network_router_ping_samples s
      WHERE s.router_id=t.router_id AND s.target_key=t.target_key ORDER BY s.source_timestamp DESC,s.id DESC LIMIT 1)
    ORDER BY p.router_id,p.target_key`).bind(...visibleRouterIds).all<any>(),
    env.DB.prepare(`SELECT p.*,r.name AS router_name FROM network_ingest_routers r CROSS JOIN network_router_ping_samples p
      WHERE r.id IN (${routerMarks}) AND p.id IN (SELECT s.id FROM network_router_ping_samples s
        WHERE s.router_id=r.id ORDER BY s.received_at DESC,s.id DESC LIMIT 100)
      ORDER BY p.received_at DESC,p.id DESC LIMIT 100`).bind(...visibleRouterIds).all<any>(),
    env.DB.prepare("SELECT s.*,r.name AS router_name FROM network_router_link_state s JOIN network_ingest_routers r ON r.id=s.router_id WHERE s.router_id IN ("+routerMarks+") ORDER BY r.name,s.interface_name").bind(...visibleRouterIds).all<any>(),
    env.DB.prepare("SELECT e.*,r.name AS router_name FROM network_router_link_events e JOIN network_ingest_routers r ON r.id=e.router_id WHERE e.router_id IN ("+routerMarks+") ORDER BY e.source_timestamp DESC LIMIT 100").bind(...visibleRouterIds).all<any>()
  ]):[{results:[]},{results:[]},{results:[]},{results:[]},{results:[]},{results:[]},{results:[]}];
  const filteredMappings=(mappings.results||[]).filter((m:any)=>visibleDeviceIds.has(Number(m.device_id)));
  return Response.json({success:true,routers:visibleRouters.map(({collection_settings,...router})=>router),devices:visibleDevices,mappings:filteredMappings,trafficSamples:samplesFor(traffic.results||[],"graph"),telemetry:samplesFor(telemetry.results||[],"monitoring"),pingSamples:samplesFor(pings.results||[],"ping"),pingHistory:samplesFor(pingHistory.results||[],"ping"),linkStates:samplesFor(links.results||[],"monitoring"),linkEvents:samplesFor(linkEvents.results||[],"monitoring"),erpRouters:visibleErp},{headers:{"Cache-Control":"no-store"}});
}
// A target is globally synced only when *each active telemetry router* has
// actually reported the current destination after the target's last edit.
// Never treat one router's successful custom ping as an ACK from other routers.
// The raw event fields confirm the address observed by RouterOS; a DB fallback
// target_address alone is not evidence of configuration acceptance.
const allRouterPingConfigAcked = `
  EXISTS(SELECT 1 FROM network_ingest_routers active WHERE active.is_active=1)
  AND NOT EXISTS (
    SELECT 1 FROM network_ingest_routers router
    WHERE router.is_active=1 AND NOT EXISTS (
      SELECT 1 FROM network_custom_ping_samples sample
      WHERE sample.router_id=router.id
        AND sample.target_key=t.target_key
        AND datetime(sample.received_at)>=datetime(t.updated_at)
        AND lower(trim(coalesce(
          nullif(json_extract(sample.raw_payload,'$.configured_address'),''),
          json_extract(sample.raw_payload,'$.target_address'),''
        )))=lower(t.address)
    )
  )`;
async function handleNetworkPingTargets(request:Request,env:Env,session:StaffSession):Promise<Response>{
 if(!networkIsAdmin(session)&&!hasPermission(session,"network.mikrotik.view"))return Response.json({success:false,error:"Network view permission required"},{status:403});
 if(request.method==="GET"||request.method==="HEAD"){
  const rows=await env.DB.prepare(`SELECT t.id,t.name,t.address,t.target_key,t.is_enabled,
   CASE WHEN t.is_enabled=1 AND ${allRouterPingConfigAcked} THEN 'synced'
     WHEN t.sync_status='failed' THEN 'failed' ELSE 'pending' END AS sync_status,
   t.created_at,t.updated_at
   FROM network_ping_targets t ORDER BY t.id DESC`).all<any>();
  return Response.json({success:true,targets:rows.results||[]},{headers:{"Cache-Control":"no-store"}});
 }
 if(request.method!=="POST"&&request.method!=="PATCH")return Response.json({success:false,error:"Method not allowed"},{status:405});
 // These targets are pulled by every active router. A Branch/POP-scoped
 // manager must not alter monitoring configuration outside their scope.
 if(!networkIsAdmin(session))return Response.json({success:false,error:"Administrator permission required to change global ping targets"},{status:403});
 if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked"},{status:403});
 if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON required"},{status:415});
 let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid JSON"},{status:400});}
 const address=normalizePingTargetAddress(body?.address);
 const name=String(body?.name||address).trim();
 if(!address||!name||name.length>80)return Response.json({success:false,error:"Valid domain, IPv4, or IPv6 address and name (max 80) required"},{status:400});
 // A competing save may win after the friendly preflight duplicate check.
 const isTargetUniqueConflict=(error:unknown)=>/UNIQUE constraint failed: network_ping_targets\.(?:address|target_key)(?=[:\s]|$)/i.test(String(error));
 if(request.method==="PATCH"){
  const id=Number(body?.id);
  if(!Number.isSafeInteger(id)||id<=0)return Response.json({success:false,error:"Valid site ID required"},{status:400});
  const before=await env.DB.prepare("SELECT id,name,address,target_key,is_enabled,sync_status FROM network_ping_targets WHERE id=?").bind(id).first<any>();
  if(!before)return Response.json({success:false,error:"Saved site not found"},{status:404});
  if(before.name!==name||before.address!==address){
   const duplicate=await env.DB.prepare("SELECT id FROM network_ping_targets WHERE address=? AND id<>?").bind(address,id).first<any>();
   if(duplicate)return Response.json({success:false,error:"Another site already uses that address"},{status:409});
   // Keep target_key stable so earlier custom ping samples and their event IDs remain untouched.
   // An edit requires a fresh router pull/ack; never claim the router already synced it.
   try{await env.DB.batch([
    env.DB.prepare("UPDATE network_ping_targets SET name=?,address=?,sync_status='pending',updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(name,address,id),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,?,?,?,?,?,?)")
     .bind(session.staffId,"network_ping_target_updated","network","ping_target",String(id),JSON.stringify(before),JSON.stringify({name,address,sync_status:"pending"}))
   ]);}catch(error){
    if(!isTargetUniqueConflict(error))throw error;
    const conflict=await env.DB.prepare("SELECT id FROM network_ping_targets WHERE address=? AND id<>?").bind(address,id).first<any>();
    if(!conflict)throw error;
    return Response.json({success:false,error:"Another site already uses that address"},{status:409});
   }
  }
  const target=await env.DB.prepare("SELECT id,name,address,target_key,is_enabled,sync_status,created_at,updated_at FROM network_ping_targets WHERE id=?").bind(id).first<any>();
  return Response.json({success:true,target},{headers:{"Cache-Control":"no-store"}});
 }
 const existing=await env.DB.prepare("SELECT id FROM network_ping_targets WHERE address=?").bind(address).first<any>();
 if(existing)return Response.json({success:false,error:"Site already exists"},{status:409});
 // A renamed site keeps its original key for historical samples. Reusing its old address needs a fresh key.
 let targetKey="custom_"+Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(address)))).slice(0,12).map(v=>v.toString(16).padStart(2,"0")).join("");
 if(await env.DB.prepare("SELECT id FROM network_ping_targets WHERE target_key=?").bind(targetKey).first<any>()){
  targetKey="custom_"+Array.from(crypto.getRandomValues(new Uint8Array(12))).map(v=>v.toString(16).padStart(2,"0")).join("");
 }
 try{await env.DB.batch([
  env.DB.prepare("INSERT INTO network_ping_targets(name,address,target_key,created_by) VALUES(?,?,?,?)").bind(name,address,targetKey,session.staffId),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
   .bind(session.staffId,"network_ping_target_created","network","ping_target",targetKey,JSON.stringify({name,address,target_key:targetKey,sync_status:"pending"}))
 ]);}catch(error){
  if(!isTargetUniqueConflict(error))throw error;
  const conflict=await env.DB.prepare("SELECT id FROM network_ping_targets WHERE address=?").bind(address).first<any>();
  if(!conflict)throw error;
  return Response.json({success:false,error:"Site already exists"},{status:409});
 }
 const target=await env.DB.prepare("SELECT id,name,address,target_key,is_enabled,sync_status,created_at,updated_at FROM network_ping_targets WHERE target_key=?").bind(targetKey).first<any>();
 return Response.json({success:true,target},{status:201,headers:{"Cache-Control":"no-store"}});
}

async function handlePacketLossHistory(request:Request,env:Env,session:StaffSession):Promise<Response>{
 if(!networkIsAdmin(session)&&!hasPermission(session,"network.mikrotik.view"))return Response.json({success:false,error:"MikroTik view permission required"},{status:403});
 const url=new URL(request.url),limit=Math.trunc(Math.min(200,Math.max(1,Number(url.searchParams.get("limit"))||100))),offset=Math.trunc(Math.min(100000,Math.max(0,Number(url.searchParams.get("offset"))||0)));
 const routerRaw=url.searchParams.get("router"),inventoryRaw=url.searchParams.get("router_id");
 if([routerRaw,inventoryRaw].some(value=>value!==null&&(!/^[1-9][0-9]*$/.test(value)||!Number.isSafeInteger(Number(value)))))return Response.json({success:false,error:"Invalid router selection"},{status:400});
 const routerFilter=Number(routerRaw||0),inventoryFilter=Number(inventoryRaw||0),target=String(url.searchParams.get("target")||"");
 const from=url.searchParams.get("from")||"",to=url.searchParams.get("to")||"";
 const allowedTargets=["google","facebook","youtube","whatsapp","imo","cloudflare","gateway"];
 if(target&&!allowedTargets.includes(target)&&!/^custom_[0-9a-f]{24}$/.test(target))return Response.json({success:false,error:"Invalid target"},{status:400});
 if((from&&!/^\d{4}-\d{2}-\d{2}$/.test(from))||(to&&!/^\d{4}-\d{2}-\d{2}$/.test(to)))return Response.json({success:false,error:"Invalid date"},{status:400});
 const tenant=await tenantForWorkspace(env),access=await hardwareAccess(env.DB,session);
 if(inventoryFilter){
  const selected=await env.DB.prepare("SELECT id,branch_id,pop_id FROM erp_mikrotik_routers r WHERE id=? AND is_active=1 AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?)").bind(inventoryFilter,tenant).first<{id:number;branch_id:number|null;pop_id:number|null}>();
  if(!selected||!hardwareAllowed(access,"mikrotik.view",selected.branch_id,selected.pop_id))return Response.json({success:false,error:"Router outside your permissions"},{status:403});
 }
 const routers=await env.DB.prepare("SELECT r.id,r.name,r.mikrotik_router_id,m.branch_id,m.pop_id FROM network_ingest_routers r LEFT JOIN erp_mikrotik_routers m ON m.id=r.mikrotik_router_id WHERE NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers foreign_owner WHERE foreign_owner.router_id=m.id AND foreign_owner.tenant_id<>?)").bind(tenant).all<any>();
 const accessible=(routers.results||[]).filter(r=>(r.mikrotik_router_id==null?access.head:hardwareAllowed(access,"mikrotik.view",r.branch_id,r.pop_id)));
 if(routerFilter&&!accessible.some(r=>Number(r.id)===routerFilter))return Response.json({success:false,error:"Router not accessible"},{status:403});
 const ids:number[]=accessible.filter(r=>!inventoryFilter||Number(r.mikrotik_router_id)===inventoryFilter).map(r=>Number(r.id));
 const emptyMeta={records:0,source_ips:0,gateway_ips:0,destination_ips:0,wan_interfaces:0};
 if(!ids.length)return Response.json({success:true,rows:[],summary:[],total:0,limit,offset,hourly:[],hourlyPeriod:from||to?"selected_dates":"last_7_days",metadata:emptyMeta},{headers:{"Cache-Control":"no-store"}});
 const where=["p.router_id IN ("+ids.map(()=>"?").join(",")+")","p.packet_loss>=1"],params:any[]=[...ids];
 if(routerFilter){if(!ids.includes(routerFilter))return Response.json({success:false,error:"Router not accessible"},{status:403});where.push("p.router_id=?");params.push(routerFilter);}
 if(target){where.push("p.target_key=?");params.push(target);}
 // Date controls use Bangladesh calendar dates; SQLite julianday normalizes stored ISO offsets.
 const bdtStart=(day:string)=>Date.parse(day+"T00:00:00+06:00");
 const fromMs=from?bdtStart(from):null,toMs=to?bdtStart(to):null;
 if((fromMs!==null&&!Number.isFinite(fromMs))||(toMs!==null&&!Number.isFinite(toMs)))return Response.json({success:false,error:"Invalid date"},{status:400});
 if(fromMs!==null&&toMs!==null&&fromMs>toMs)return Response.json({success:false,error:"From date cannot be after To date"},{status:400});
 if(fromMs!==null){where.push("julianday(p.source_timestamp)>=julianday(?)");params.push(new Date(fromMs).toISOString());}
 if(toMs!==null){where.push("julianday(p.source_timestamp)<julianday(?)");params.push(new Date(toMs+86400000).toISOString());}
 if((env as CollectorTelemetryEnv).COLLECTOR_TELEMETRY_MODE){
  const format=url.searchParams.get("format");
  const canExport=networkIsAdmin(session)||hasPermission(session,"network.graphs.export");
  if(format&&(!canExport||!["csv","json"].includes(format)))
   return Response.json({success:false,error:"Graph export permission required."},{status:403});
  try{
   const {readCollectorPing}=await import("../app/lib/collector-telemetry.server");
   const history=await readCollectorPing(env,routerFilter?[routerFilter]:ids,{
    target,start:fromMs===null?"":new Date(fromMs).toISOString(),end:toMs===null?"":new Date(toMs+86400000).toISOString(),
    limit:Math.floor(limit),offset:Math.floor(offset),
   });
   const names=new Map(accessible.map(router=>[Number(router.id),String(router.name)]));
   const rows=history.rows.map(row=>({...row,router_name:names.get(row.router_id)??""}));
   const headers={"Cache-Control":"private, no-store"};
   if(format==="csv"){
    const keys=["router_name","target_label","target_address","packet_loss","latency_ms","source_timestamp","received_at"] as const;
    const cell=(v:unknown)=>{const value=String(v??"");return '"'+(/^\s*[=@+-]/.test(value)?"'":"")+value.replaceAll('"','""')+'"';};
    const csv=[keys.join(","),...rows.map(row=>keys.map(key=>cell((row as Record<string,unknown>)[key])).join(","))].join("\r\n");
    return new Response(csv,{headers:{...headers,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="packet-loss.csv"'}});
   }
   return Response.json({success:true,...history,rows,canExport},{headers:format==="json"
    ? {...headers,"Content-Disposition":'attachment; filename="packet-loss.json"'}:headers});
  }catch{
   return Response.json({success:false,error:"Collector ping history unavailable."},{status:503,headers:{"Cache-Control":"no-store"}});
  }
 }
 const clause=where.join(" AND ");
 // The legacy CHECK constraint permits only seven built-ins; custom ping rows remain isolated.
 const pingRows="(SELECT id,router_id,event_id,target_key,target_label,target_address,status,latency_ms,packet_loss,source_timestamp,received_at,source_ip,destination_ip,wan_interface,gateway_ip FROM network_router_ping_samples UNION ALL SELECT id,router_id,event_id,target_key,target_label,target_address,status,latency_ms,packet_loss,source_timestamp,received_at,source_ip,destination_ip,wan_interface,gateway_ip FROM network_custom_ping_samples)";
 const hourlyWhere=where.filter(x=>x!=="p.packet_loss>=1");
 hourlyWhere.push("p.packet_loss IS NOT NULL");
 // All dates: limit the default 24-hour-of-day analysis to recent seven days for bounded D1 queries.
 // Explicit From/To filters use the exact chosen Bangladesh calendar days.
 if(!from&&!to)hourlyWhere.push("julianday(p.source_timestamp)>=julianday('now','-7 days')");
 const hourlyClause=hourlyWhere.join(" AND ");
 const [records,stats,coverage,hourly]=await Promise.all([
  env.DB.prepare("SELECT p.id,p.router_id,r.name AS router_name,p.target_key,p.target_label,p.target_address,p.source_ip,p.destination_ip,p.wan_interface,p.gateway_ip,p.packet_loss,p.latency_ms,p.source_timestamp,p.received_at,p.event_id FROM "+pingRows+" p JOIN network_ingest_routers r ON r.id=p.router_id WHERE "+clause+" ORDER BY julianday(p.source_timestamp) DESC,p.id DESC LIMIT ? OFFSET ?").bind(...params,limit,offset).all<any>(),
  env.DB.prepare("SELECT p.target_key,p.target_label,COUNT(*) AS incidents,ROUND(AVG(p.packet_loss),2) AS average_loss,MAX(p.packet_loss) AS maximum_loss,MAX(p.source_timestamp) AS last_occurrence FROM "+pingRows+" p WHERE "+clause+" GROUP BY p.target_key,p.target_label ORDER BY incidents DESC").bind(...params).all<any>(),
  env.DB.prepare("SELECT COUNT(*) AS records,SUM(CASE WHEN NULLIF(TRIM(p.source_ip),'') IS NOT NULL THEN 1 ELSE 0 END) AS source_ips,SUM(CASE WHEN NULLIF(TRIM(p.gateway_ip),'') IS NOT NULL THEN 1 ELSE 0 END) AS gateway_ips,SUM(CASE WHEN NULLIF(TRIM(p.destination_ip),'') IS NOT NULL OR (p.target_address GLOB '[0-9]*.[0-9]*.[0-9]*.[0-9]*' AND p.target_address NOT GLOB '*[^0-9.]*') THEN 1 ELSE 0 END) AS destination_ips,SUM(CASE WHEN NULLIF(TRIM(p.wan_interface),'') IS NOT NULL THEN 1 ELSE 0 END) AS wan_interfaces FROM "+pingRows+" p WHERE "+clause).bind(...params).first<any>(),
  env.DB.prepare("SELECT CAST(strftime('%H',p.source_timestamp,'+6 hours') AS INTEGER) AS hour,COUNT(*) AS samples,SUM(CASE WHEN p.packet_loss>=1 THEN 1 ELSE 0 END) AS loss_events,ROUND(AVG(p.packet_loss),2) AS average_loss,ROUND(MAX(p.packet_loss),2) AS peak_loss FROM "+pingRows+" p WHERE "+hourlyClause+" GROUP BY hour ORDER BY hour").bind(...params).all<any>()
 ]);
 return Response.json({success:true,rows:records.results||[],summary:stats.results||[],total:Number(coverage?.records||0),limit,offset,hourly:hourly.results||[],hourlyPeriod:from||to?"selected_dates":"last_7_days",metadata:{records:Number(coverage?.records||0),source_ips:Number(coverage?.source_ips||0),gateway_ips:Number(coverage?.gateway_ips||0),destination_ips:Number(coverage?.destination_ips||0),wan_interfaces:Number(coverage?.wan_interfaces||0)}},{headers:{"Cache-Control":"no-store"}});
}


/** Staff API: desired state is independent of lifecycle status and invoices. */
async function handleStaffConnectionControl(request:Request,env:Env,session:StaffSession):Promise<Response>{
 const response=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store"}});
 const read=request.method==="GET";
 if(!read&&request.method!=="POST")return response({success:false,error:"Method not allowed"},405);
 const need=["customers.update","network.mikrotik.manage"]; // GET/POST match the only roles shown this control.
 if(!need.every(p=>hasPermission(session,p)))return response({success:false,error:"Customer and MikroTik permissions required"},403);
 let input:any;
 if(!read){
  if(!isSameOrigin(request))return response({success:false,error:"Cross-origin request blocked"},403);
  if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))return response({success:false,error:"JSON required"},415);
  try{input=await request.json();}catch{return response({success:false,error:"Malformed JSON"},400);}
 }
 const customerId=read?Number(new URL(request.url).searchParams.get("customer_id")):input?.customer_id;
 if(!validPositive(customerId))return response({success:false,error:"Valid numeric customer_id required"},400);
 const customer=await env.DB.prepare("SELECT id FROM customers WHERE id=?").bind(customerId).first();
 if(!customer)return response({success:false,error:"Customer not found"},404);
 const mapping=await linkedCustomerRouter(env.DB,customerId);
 const admin=session.role==="admin"||session.role==="super_admin";
 if(!mapping&&!admin)return response({success:false,error:"Customer router mapping required for scoped access"},403);
 if(mapping&&!await networkBranchPopAllowed(env.DB,session,mapping.branch_id,mapping.pop_id))
  return response({success:false,error:"Router outside assigned Branch / POP"},403);
 const tenant=await tenantForWorkspace(env);
 if(mapping)await routerTransportTenant(env,mapping.router_id,tenant);
 if(read)return response({success:true,...await customerConnectionRead(env.DB,customerId)});
 if(!validState(input?.desired_state)||typeof input?.expected_version!=="number"||!Number.isSafeInteger(input.expected_version)||input.expected_version<0)
  return response({success:false,error:"Valid desired_state and expected_version required"},400);
 // Never accept an ON/OFF request that cannot reach a router. Previously an
 // admin could create a permanently Pending command with no valid mapping.
 if(!mapping)return response({success:false,error:"PPPoE router mapping missing or ambiguous. Assign this client to its actual MikroTik before using ON/OFF."},409);
 const pppoe=await env.DB.prepare("SELECT trim(COALESCE(username,'')) AS username,lower(trim(COALESCE(protocol_type,''))) AS protocol_type,COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AS agent_router_id FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=? AND c.archived_at IS NULL")
   .bind(customerId).first<{username:string;protocol_type:string;agent_router_id:number|null}>();
 if(!pppoe||pppoe.protocol_type!=="pppoe"||!pppoe.username)
  return response({success:false,error:"Client must have a PPPoE username and protocol before Internet ON/OFF can work."},409);
 const duplicate=await env.DB.prepare("SELECT COUNT(*) AS total FROM customers WHERE archived_at IS NULL AND lower(trim(username))=lower(?)")
   .bind(pppoe.username).first<{total:number}>();
 if(Number(duplicate?.total)!==1)
  return response({success:false,error:"PPPoE username is not unique. Resolve the duplicate client mapping before ON/OFF."},409);
 // All authorization, mapping, router and policy checks precede the durable
 // operation claim. Legacy UI uses its actor/desired/version identity; an
 // API integration may provide an explicit unique operation key.
 const guard=async(work:()=>Promise<Response>)=>{
   const {connectionActionReceipt}=await import("../src/core/idempotency");
   return connectionActionReceipt(env.DB,tenant,session.staffId,customerId,input.desired_state,input.expected_version,
     request.headers.get("Idempotency-Key"),work);
 };
 const agentRouter=await env.DB.prepare("SELECT connection_mode FROM erp_mikrotik_routers WHERE id=? AND is_active=1")
   .bind(mapping.router_id).first<{connection_mode:string}>();
 const configured=await modesFor(env.DB,mapping.router_id,tenant);
 const savedPolicy=await optionalDispatchPolicy(env,mapping.router_id);
 if(configured.length||savedPolicy||["direct_api","direct_api_ssl","api_ssl"].includes(agentRouter?.connection_mode??"")){
   const dispatchPolicy=savedPolicy?.policy??(await workspacePolicy(env.DB,tenant,mapping.router_id)).policy;
   if(!dispatchPolicy.push||!dispatchPolicy.routes.some(m=>m.enabled&&["api","api_ssl","direct_rest","tunnel_rest","outbound_agent"].includes(m.key)))return response({success:false,error:"All command routes are disabled"},409);
   const router=await routerFor(env.DB,mapping.router_id,tenant);
   if(!router)return response({success:false,error:"Router is inactive"},409);
   const leaseSeconds=await dispatchLeaseSeconds(env,mapping.router_id,dispatchPolicy);
   return withCustomerDispatch(env.DB,customerId,async assertLease=>{
     const intentFence=`EXISTS(SELECT 1 FROM customers c LEFT JOIN packages p ON p.id=c.package_id
       JOIN erp_mikrotik_routers r ON r.id=? AND r.is_active=1
       JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
       WHERE c.id=? AND c.archived_at IS NULL AND trim(c.username)=? AND lower(trim(c.protocol_type))='pppoe'
       AND coalesce(nullif(c.mikrotik_router_id,0),nullif(p.mikrotik_router_id,0),
         (SELECT min(d.router_id) FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status<>'retired'))=r.id
       AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status<>'retired' AND d.router_id<>r.id)
       AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)
       AND (SELECT count(*) FROM customers same WHERE same.archived_at IS NULL AND lower(trim(same.username))=lower(trim(c.username)))=1)`;
     const fenceArgs=[router.id,tenant,customerId,pppoe.username];
     const previous=await env.DB.prepare("SELECT desired_state,requested_pppoe_username,version FROM customer_connection_control WHERE customer_id=?")
       .bind(customerId).first<{desired_state:string;requested_pppoe_username:string;version:number}>();
     const unchanged=previous?.version===input.expected_version&&previous?.desired_state===input.desired_state&&previous?.requested_pppoe_username===pppoe.username;
     if(unchanged&&!await env.DB.prepare("SELECT 1 WHERE "+intentFence).bind(...fenceArgs).first())
       return response({success:false,error:"Client router ownership changed. Refresh before retrying."},409);
     return guard(async()=>{
     const accepted=await requestConnection(env.DB,customerId,input.desired_state,session.staffId,input.expected_version,
       unchanged?undefined:{condition:intentFence,bindings:fenceArgs,afterAccepted:()=>[]});
     if(!accepted.ok)return accepted;
     const state=await accepted.clone().json() as {version:number;sync_state:string};
     if(state.sync_state==="synced")return accepted;
     const beforeWrite=async(transport:string)=>{
       await assertLease();
       const currentSession=await getStaffSession(env as AuthEnv,request);
       if(!currentSession||currentSession.staffId!==session.staffId||!need.every(p=>hasPermission(currentSession,p)))throw response({success:false,error:"Your control permissions changed. Refresh before retrying."},403);
       await routerTransportTenant(env,router.id,tenant);
       const currentMapping=await linkedCustomerRouter(env.DB,customerId);
       if(!currentMapping||currentMapping.router_id!==router.id||!await networkBranchPopAllowed(env.DB,currentSession,currentMapping.branch_id,currentMapping.pop_id))throw response({success:false,error:"Client router mapping or permissions changed. Refresh before retrying."},409);
       // The selected transport owns its mapping requirements. A legacy Agent
       // inventory label must not block an API-only device mapping.
       if(transport==="outbound_agent"){
         const agentMapping=await env.DB.prepare("SELECT coalesce(nullif(c.mikrotik_router_id,0),nullif(p.mikrotik_router_id,0)) AS router_id FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=? AND c.archived_at IS NULL")
           .bind(customerId).first<{router_id:number|null}>();
         if(Number(agentMapping?.router_id)!==router.id)throw response({success:false,error:"Client Router Agent mapping does not match its MikroTik assignment. Save the correct router on this client or package."},409);
       }
       const current=await env.DB.prepare(`SELECT 1 FROM customer_connection_control q JOIN customers c ON c.id=q.customer_id
         WHERE q.customer_id=? AND q.version=? AND q.desired_state=? AND q.requested_by_staff_id=?
         AND q.requested_pppoe_username=? AND trim(c.username)=q.requested_pppoe_username AND c.archived_at IS NULL
         AND lower(trim(c.protocol_type))='pppoe'
         AND (SELECT count(*) FROM customers same WHERE same.archived_at IS NULL AND lower(trim(same.username))=lower(trim(c.username)))=1`)
         .bind(customerId,state.version,input.desired_state,session.staffId,pppoe.username).first();
       const latest=await workspacePolicy(env.DB,tenant,router.id);
       if(!current||JSON.stringify(latest.policy)!==JSON.stringify(dispatchPolicy))throw response({success:false,error:"Connection intent or router settings changed. Refresh before retrying."},409);
     };
     const cancelUnconfirmed=async(detail:string)=>{
       await env.DB.batch([
         env.DB.prepare(`UPDATE customer_connection_control SET requested_pppoe_username=NULL,sync_state='failed',
           last_error=?,last_attempt_at=datetime('now') WHERE customer_id=? AND version=? AND requested_pppoe_username=?`)
           .bind(detail,customerId,state.version,pppoe.username),
         env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
           SELECT ?,'customer.connection.direct-unconfirmed','network','customer',?,? WHERE changes()=1`)
           .bind(session.staffId,String(customerId),JSON.stringify({router_id:router.id,version:state.version,reason:detail})),
       ]);
     };
     const failures:PppoeDispatchFailure[]=[];
     let outcome:"applied"|"queued"|"failed";
     try{
       outcome=await dispatchPppoe(env,router,configured,{customerId,username:pppoe.username,enabled:input.desired_state==="on",create:false},
         ()=>queueCascade(env.DB,router.id,customerId),dispatchPolicy,{beforeWrite,onFailure:failure=>failures.push(failure)});
       await assertLease();
     }catch(error){
       const detail=routerOperationFailure(error)+" Refresh before an explicit retry; automatic replay is blocked.";
       await cancelUnconfirmed(detail);
       if(error instanceof Response)throw error;
       return response({success:false,error:detail,version:state.version,sync_state:"failed"},502);
     }
     if(outcome==="failed"){
       const failure=failures.at(-1);
       const labels:Record<string,string>={api:"API",api_ssl:"API-SSL",direct_rest:"HTTPS/REST",tunnel_rest:"VPN/Tunnel",outbound_agent:"Router Agent",policy:"Router policy"};
       const detail=failure?(labels[failure.transport]??"Router")+": "+failure.message+
         (/permission denied/.test(failure.message)?" The RouterOS API account needs write permission for PPPoE control.":"")+
         (failure.mutationStarted?" The command outcome is unconfirmed. Refresh before an explicit retry; automatic replay is blocked.":" Check this route before retrying."):
         "No configured enabled command route is available. Check its endpoint and credentials in Modes & Priorities.";
       await cancelUnconfirmed(detail);
       return response({success:false,error:detail,version:state.version,sync_state:"failed",transport:failure?.transport??null},502);
     }
     const next=outcome==="queued"?"pending":"synced";
     const detail=null;
     const confirmed=await env.DB.prepare(`UPDATE customer_connection_control SET sync_state=?,last_error=?,last_attempt_at=datetime('now'),
       last_synced_at=CASE WHEN ?='synced' THEN datetime('now') ELSE last_synced_at END,
       last_synced_state=CASE WHEN ?='synced' THEN desired_state ELSE last_synced_state END
       WHERE customer_id=? AND version=? AND requested_pppoe_username=? AND desired_state=?
       AND (sync_state<>'synced' OR ?='synced')
       AND (${intentFence})`)
       .bind(next,detail,next,next,customerId,state.version,pppoe.username,input.desired_state,next,...fenceArgs).run();
     if(!confirmed.meta.changes){
       await cancelUnconfirmed("Client connection changed during verification. Refresh before an explicit retry; automatic replay is blocked.");
       return response({success:false,error:"Client connection changed during verification. Refresh its current status before retrying."},409);
     }
     return response({success:true,version:state.version,sync_state:next,error:detail});
     });
   },leaseSeconds);
 }
 if(agentRouter?.connection_mode==="router_agent"&&Number(pppoe.agent_router_id)!==Number(mapping.router_id))
  return response({success:false,error:"Client Router Agent mapping does not match its MikroTik assignment. Save the correct router on this client or package."},409);
 return guard(async()=>{
 const result=await requestConnection(env.DB,customerId,input.desired_state,session.staffId,input.expected_version);
 if(result.ok && agentRouter?.connection_mode==="router_agent"){
   try{await enqueueMikrotikAgentCommand(env.DB,mapping.router_id,customerId);}
   catch{return response({success:false,error:"Request saved but agent queue unavailable",sync_state:"pending"},503);}
 }
 return result;
 });
}
/** The router authenticates with its existing hashed telemetry bearer credential. */
async function handleRouterConnectionControl(request:Request,env:Env,routerId:number):Promise<Response>{
 const response=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store"}});
 if(!validPositive(routerId))return response({success:false,error:"Invalid router"},400);
 if(request.method!=="GET"&&request.method!=="POST")return response({success:false,error:"Method not allowed"},405);
 const match=(request.headers.get("Authorization")||"").match(/^Bearer ([0-9a-f]{64})$/i);
 if(!match)return response({success:false,error:"Unauthorized"},401);
 const credential=await env.DB.prepare(
  "SELECT c.token_hash FROM network_ingest_credentials c JOIN network_ingest_routers r ON r.id=c.router_id WHERE c.router_id=? AND r.is_active=1 AND r.mikrotik_router_id IS NOT NULL"
 ).bind(routerId).first<{token_hash:string}>();
 if(!credential||!ingestSafeEqual(await ingestTokenHash(match[1]),credential.token_hash))
  return response({success:false,error:"Unauthorized"},401);
 if(request.method==="GET")return pullConnectionCommands(env.DB,routerId);
 if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))
  return response({success:false,error:"JSON required"},415);
 let body:any;try{body=await request.json();}catch{return response({success:false,error:"Malformed JSON"},400);}
 return acknowledgeConnectionCommand(env.DB,routerId,body);
}

async function handleRouterPingTargetPull(request:Request,env:Env,routerId:number):Promise<Response>{
 if(request.method!=="GET")return Response.json({success:false,error:"Method not allowed"},{status:405});
 const unauthorized=()=>Response.json({success:false,error:"Unauthorized"},{status:401,headers:{"Cache-Control":"no-store","WWW-Authenticate":"Bearer realm=\"Jupiter ERP Network Telemetry\""}});
 const agent=await authenticateMikrotikAgentRequest(request,env);
 if(agent){
  const linked=await env.DB.prepare("SELECT 1 AS ok FROM network_ingest_routers WHERE id=? AND mikrotik_router_id=? AND is_active=1").bind(routerId,agent.routerId).first<{ok:number}>();
  if(!linked)return unauthorized();
 }else{
  const match=(request.headers.get("Authorization")||"").match(/^Bearer ([0-9a-f]{64})$/i);
  if(!match)return unauthorized();
  const credential=await env.DB.prepare("SELECT c.token_hash FROM network_ingest_credentials c JOIN network_ingest_routers r ON r.id=c.router_id WHERE c.router_id=? AND r.is_active=1").bind(routerId).first<{token_hash:string}>();
  if(!credential||!ingestSafeEqual(await ingestTokenHash(match[1]),credential.token_hash))return unauthorized();
 }
 const collection=await routerCollection(env.DB,"telemetry",routerId);
 const rows=collection.ping?await env.DB.prepare("SELECT target_key,name,address FROM network_ping_targets WHERE is_enabled=1 ORDER BY id ASC LIMIT 100").all<any>():{results:[]};
 return Response.json({success:true,collection,ipam:collection.discovery && await ipamEnabled(env.DB,routerId),targets:rows.results||[]},{headers:{"Cache-Control":"no-store"}});
}

async function handleNetworkIngest(request:Request,env:Env,routerId:number,ipamOnly=false,storageCtx?:ExecutionContext):Promise<Response>{
  if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405,headers:{"Cache-Control":"no-store"}});
  const unauthorized=()=>Response.json({success:false,error:"Unauthorized."},{status:401,headers:{"Cache-Control":"no-store","WWW-Authenticate":"Bearer realm=\"Jupiter ERP Network Telemetry\""}});
  const agent=await authenticateMikrotikAgentRequest(request,env);
  if(agent){
    const linked=await env.DB.prepare("SELECT 1 AS ok FROM network_ingest_routers WHERE id=? AND mikrotik_router_id=? AND is_active=1").bind(routerId,agent.routerId).first<{ok:number}>();
    if(!linked)return unauthorized();
  }else{
    const authorization=request.headers.get("Authorization")||"";
    const match=authorization.match(/^Bearer ([0-9a-f]{64})$/i);
    if(!match)return unauthorized();
    const credential=await env.DB.prepare("SELECT c.token_hash FROM network_ingest_credentials c JOIN network_ingest_routers r ON r.id=c.router_id WHERE c.router_id=? AND r.is_active=1 AND (r.mikrotik_router_id IS NULL OR EXISTS(SELECT 1 FROM erp_mikrotik_routers m WHERE m.id=r.mikrotik_router_id AND m.is_active=1))").bind(routerId).first<{token_hash:string}>();
    if(!credential||!ingestSafeEqual(await ingestTokenHash(match[1]),credential.token_hash))return unauthorized();
  }
  // Per-router abuse protection: supports the normal heartbeat cadence plus bounded device events.
  const rate=await env.DB.prepare("INSERT INTO network_ingest_rate_limits (router_id,window_started_at,request_count) VALUES (?,unixepoch(),1) ON CONFLICT(router_id) DO UPDATE SET request_count=CASE WHEN window_started_at<=unixepoch()-60 THEN 1 ELSE request_count+1 END,window_started_at=CASE WHEN window_started_at<=unixepoch()-60 THEN unixepoch() ELSE window_started_at END RETURNING request_count").bind(routerId).first<{request_count:number}>();
  if(Number(rate?.request_count||0)>180)return Response.json({success:false,error:"Router telemetry rate limit exceeded. Retry shortly."},{status:429,headers:{"Cache-Control":"no-store","Retry-After":"60"}});
  // Diagnostics remain behind authentication and the existing per-router rate
  // limit. Only fixed reason codes and field names may enter a warning/response.
  const payloadErrors={
    missing_request_body:"Request body is required.",
    empty_request_body:"Invalid JSON.",
    request_body_read_failed:"Unable to read request body.",
    invalid_request_utf8:"Request body must be valid UTF-8.",
    invalid_request_json:"Invalid JSON.",
    invalid_event_envelope:"Invalid event_id, event_type, or timestamp."
  } as const;
  type PayloadField="body"|"event_id"|"event_type"|"timestamp";
  const rejectPayload=(code:keyof typeof payloadErrors,fields:PayloadField[])=>{
    console.warn("Router telemetry payload rejected",{routerId,code,fields});
    return Response.json({success:false,error:payloadErrors[code],error_code:code,invalid_fields:fields},{status:400});
  };
  const contentType=request.headers.get("Content-Type")||"";
  if(contentType.split(";")[0].trim().toLowerCase()!=="application/json")return Response.json({success:false,error:"Content-Type must be application/json."},{status:415});
  const maxBytes=ipamOnly?49152:8192;
  const declaredLength=Number(request.headers.get("Content-Length")||0);
  if(declaredLength>maxBytes)return Response.json({success:false,error:"Payload too large."},{status:413});
  if(!request.body)return rejectPayload("missing_request_body",["body"]);
  const reader=request.body.getReader();
  const chunks:Uint8Array[]=[];let totalBytes=0;
  try{
    while(true){
      const part=await reader.read();if(part.done)break;
      totalBytes+=part.value.byteLength;
      if(totalBytes>maxBytes){await reader.cancel();return Response.json({success:false,error:"Payload too large."},{status:413});}
      chunks.push(part.value);
    }
  }catch{return rejectPayload("request_body_read_failed",["body"]);}
  if(totalBytes===0)return rejectPayload("empty_request_body",["body"]);
  const bytes=new Uint8Array(totalBytes);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  let raw:string;try{raw=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{return rejectPayload("invalid_request_utf8",["body"]);}
  let body:any;try{body=JSON.parse(raw);}catch{return rejectPayload("invalid_request_json",["body"]);}
  let frozenSnapshot=false;
  if(!ipamOnly&&agent&&frozenIngressEnabled(env as FrozenIngestEnv,request)&&body?.event_type==="heartbeat"&&!Object.hasOwn(body,"event_id")){
    const normalized=await normalizeFrozenHeartbeat(env as FrozenIngestEnv,request,routerId,body);
    if(!normalized)return Response.json({success:false,error:"Invalid or unauthorized frozen v7 heartbeat."},{status:403,headers:{"Cache-Control":"no-store"}});
    body=normalized;frozenSnapshot=true;
  }
  const eventId=typeof body?.event_id==="string"?body.event_id.trim():"";
  const eventType=String(body?.event_type||"");
  const sourceTimestamp=typeof body?.timestamp==="string"?body.timestamp:"";
  const parsedTimestamp=Date.parse(sourceTimestamp);
  const envelopeFields:PayloadField[]=[];
  if(!/^[A-Za-z0-9._:-]{8,100}$/.test(eventId))envelopeFields.push("event_id");
  if(!(ipamOnly?["ipam"]:["heartbeat","device_status","traffic_sample","router_snapshot","ping_sample","link_status"]).includes(eventType))envelopeFields.push("event_type");
  if(!Number.isFinite(parsedTimestamp)||Math.abs(Date.now()-parsedTimestamp)>5*60*1000)envelopeFields.push("timestamp");
  if(envelopeFields.length)return rejectPayload("invalid_event_envelope",envelopeFields);
  if(ipamOnly){
    if(!await canWriteD1Telemetry(env.DB))
      return Response.json({success:false,error:"D1 telemetry storage guard active."},{status:503,headers:{"Cache-Control":"no-store"}});
    const result=await recordIpam(env.DB,routerId,body,parsedTimestamp,eventId,new Date(parsedTimestamp).toISOString());
    return result?Response.json({success:true,accepted:result.meta.changes>0,changed:result.changed}):Response.json({error:"IPAM is disabled or the sample is invalid."},{status:422});
  }
  if(eventType!=="heartbeat"){
    const policy=await routerCollection(env.DB,"telemetry",routerId);
    const allowed=eventType==="traffic_sample"?policy.graph:eventType==="ping_sample"?policy.ping:
      eventType==="link_status"&&body.link_type==="gateway"?policy.ping&&policy.monitoring:policy.monitoring;
    if(!allowed)return Response.json({success:true,accepted:false,paused:true},{headers:{"Cache-Control":"no-store"}});
  }
  let deviceId:number|null=null;let status:string|null=null;let latency:number|null=null;let loss:number|null=null;
  if(eventType==="device_status"){
    deviceId=Number(body?.device_id);status=String(body?.status||"").toLowerCase();
    if(!Number.isSafeInteger(deviceId)||deviceId<=0||!["online","offline"].includes(status))return Response.json({success:false,error:"device_status requires a valid device_id and online/offline status."},{status:400});
    if(body?.latency_ms!=null){latency=Number(body.latency_ms);if(!Number.isFinite(latency)||latency<0||latency>60000)return Response.json({success:false,error:"Invalid latency_ms."},{status:400});}
    if(body?.packet_loss!=null){loss=Number(body.packet_loss);if(!Number.isFinite(loss)||loss<0||loss>100)return Response.json({success:false,error:"Invalid packet_loss."},{status:400});}
    const device=await env.DB.prepare("SELECT device_id FROM network_ingest_device_map WHERE router_id=? AND device_id=?").bind(routerId,deviceId).first();
    if(!device)return Response.json({success:false,error:"This device is not assigned to the reporting router."},{status:403});
  }
  const isoTimestamp=new Date(parsedTimestamp).toISOString();
  let inserted:any;
  if(eventType==="traffic_sample"){
    const interfaceName=typeof body?.interface_name==="string"?body.interface_name.trim().slice(0,64):"";
    const rxBps=Number(body?.rx_bps),txBps=Number(body?.tx_bps);
    if(!/^[^\u0000-\u001F\u007F]{1,64}$/.test(interfaceName)||!Number.isFinite(rxBps)||rxBps<0||rxBps>1000000000000||!Number.isFinite(txBps)||txBps<0||txBps>1000000000000)return Response.json({success:false,error:"traffic_sample requires interface_name and valid rx_bps/tx_bps."},{status:400});
    if ((env as CollectorTelemetryEnv).COLLECTOR_TELEMETRY_MODE) {
      try {
        inserted = await storeRouterTelemetry(env,"bandwidth",routerId,eventId,{interface_name:interfaceName,rx_bps:rxBps,tx_bps:txBps,source_timestamp:isoTimestamp});
      } catch {
        return Response.json({success:false,error:"Collector telemetry is unavailable."},{status:503,headers:{"Cache-Control":"no-store"}});
      }
    } else {
      if(!await canWriteD1Telemetry(env.DB))
        return Response.json({success:false,error:"D1 telemetry storage guard active."},{status:503,headers:{"Cache-Control":"no-store"}});
      inserted=await env.DB.prepare("INSERT OR IGNORE INTO network_traffic_samples (router_id,event_id,interface_name,rx_bps,tx_bps,source_timestamp) VALUES (?,?,?,?,?,?)").bind(routerId,eventId,interfaceName,rxBps,txBps,isoTimestamp).run();
    }
  }else if(eventType==="router_snapshot"){
    // RouterOS metadata is display text, not an executable identifier. Preserve
    // printable Unicode and punctuation without truncating or hiding controls.
    const metadata=(value:unknown,limit:number):string|null=>{
      if(value==null)return "";
      if(typeof value!=="string"||value.length>limit||/[\u0000-\u001F\u007F-\u009F\u2028\u2029\uD800-\uDFFF]/u.test(value))return null;
      return value.trim();
    };
    const identity=metadata(body?.identity,64),board=metadata(body?.board_name,80);
    const version=metadata(body?.routeros_version,40),uptime=metadata(body?.uptime,80);
    const cpu=Number(body?.cpu_load),free=Number(body?.free_memory),total=Number(body?.total_memory);
    const invalidFields:string[]=[];
    for(const [field,value] of [["identity",identity],["board_name",board],["routeros_version",version],["uptime",uptime]] as const){
      if(value===null)invalidFields.push(field);
    }
    if(!Number.isFinite(cpu)||cpu<0||cpu>100)invalidFields.push("cpu_load");
    if(!Number.isSafeInteger(free)||free<0||free>total)invalidFields.push("free_memory");
    if(!Number.isSafeInteger(total)||total<0||free>total)invalidFields.push("total_memory");
    if(invalidFields.length){
      const code="invalid_router_snapshot_metadata";
      console.warn("Router telemetry snapshot rejected",{routerId,code,fields:invalidFields});
      return Response.json({success:false,error:"router_snapshot contains invalid metadata.",error_code:code,invalid_fields:invalidFields},{status:400});
    }
    if((env as CollectorTelemetryEnv).COLLECTOR_TELEMETRY_MODE){
      const {storeCollectorSample}=await import("../app/lib/collector-telemetry.server");
      try {
        inserted=await storeCollectorSample(env,"router_snapshot","router:"+routerId,eventId,{
          router_id:routerId,identity:identity||null,board_name:board||null,routeros_version:version||null,
          uptime:uptime||null,cpu_load:cpu,free_memory:free,total_memory:total,source_timestamp:isoTimestamp,
        });
      } catch {
        return Response.json({success:false,error:"Collector router snapshot unavailable."},{status:503,headers:{"Cache-Control":"no-store"}});
      }
    }else{
      if(!await canWriteD1Telemetry(env.DB))
        return Response.json({success:false,error:"D1 telemetry storage guard active."},{status:503,headers:{"Cache-Control":"no-store"}});
      inserted=await env.DB.prepare("INSERT INTO network_router_telemetry (router_id,event_id,identity,board_name,routeros_version,uptime,cpu_load,free_memory,total_memory,source_timestamp,received_at) VALUES (?,?,?,?,?,?,?,?,?,?,datetime('now')) ON CONFLICT(router_id) DO UPDATE SET event_id=excluded.event_id,identity=excluded.identity,board_name=excluded.board_name,routeros_version=excluded.routeros_version,uptime=excluded.uptime,cpu_load=excluded.cpu_load,free_memory=excluded.free_memory,total_memory=excluded.total_memory,source_timestamp=excluded.source_timestamp,received_at=datetime('now')"+(frozenSnapshot?" WHERE network_router_telemetry.source_timestamp<excluded.source_timestamp":"")).bind(routerId,eventId,identity||null,board||null,version||null,uptime||null,cpu,free,total,isoTimestamp).run();
    }
  }else if(eventType==="ping_sample"){
    const target=String(body?.target_key||"").toLowerCase();
    const labels:Record<string,string>={google:"Google",facebook:"Facebook",youtube:"YouTube",whatsapp:"WhatsApp",imo:"IMO",cloudflare:"Cloudflare",gateway:"Gateway"};
    const address=typeof body?.target_address==="string"?body.target_address.trim().slice(0,100):"";
    const configuredAddress=typeof body?.configured_address==="string"?body.configured_address.trim().toLowerCase().slice(0,253):"";
    const pingStatus=String(body?.status||"").toLowerCase();
    const pingLatency=body?.latency_ms==null?null:Number(body.latency_ms);
    const pingLoss=body?.packet_loss==null?null:Number(body.packet_loss);
    const pingErrors:string[]=[];
    const customTarget=/^custom_[0-9a-f]{24}$/.test(target)?await env.DB.prepare("SELECT name,address FROM network_ping_targets WHERE target_key=? AND is_enabled=1").bind(target).first<{name:string;address:string}>():null;
    if(!labels[target]&&!customTarget)pingErrors.push("target_key");
    // Optional metadata must never invalidate an otherwise valid ICMP sample.
    // If RouterOS cannot discover its WAN source or gateway, keep the ping and
    // store unknown metadata as NULL instead of rejecting empty strings (400).
    const pingMeta=(value:unknown)=>typeof value==="string"?(value.trim()||null):null;
    const sourceIp=pingMeta(body?.source_ip);
    const destinationIp=pingMeta(body?.destination_ip);
    const wanInterface=pingMeta(body?.wan_interface);
    const gatewayIp=pingMeta(body?.gateway_ip);
    for(const [field,value] of [["source_ip",sourceIp],["destination_ip",destinationIp],["wan_interface",wanInterface],["gateway_ip",gatewayIp]] as const){
      if(value!==null&&(value.length>100||!(/^[A-Za-z0-9_.:%/+-]+$/.test(value))))pingErrors.push(field);
    }
    if(!["online","offline"].includes(pingStatus))pingErrors.push("status");
    if(address&&!/^[A-Za-z0-9_.%:/+-]{1,100}$/.test(address))pingErrors.push("target_address");
    if(pingLatency!==null&&(!Number.isFinite(pingLatency)||pingLatency<0||pingLatency>60000))pingErrors.push("latency_ms");
    if(pingLoss!==null&&(!Number.isFinite(pingLoss)||pingLoss<0||pingLoss>100))pingErrors.push("packet_loss");
    if(pingErrors.length)return Response.json({success:false,error:"Invalid ping_sample fields: "+pingErrors.join(", "),invalid_fields:pingErrors},{status:400,headers:{"Cache-Control":"no-store"}});
    if ((env as CollectorTelemetryEnv).COLLECTOR_TELEMETRY_MODE) {
      try {
        inserted = await storeRouterTelemetry(env,"ping",routerId,eventId,{target_key:target,target_label:labels[target]||customTarget?.name,target_address:address||customTarget?.address||null,status:pingStatus,latency_ms:pingLatency,packet_loss:pingLoss,source_timestamp:isoTimestamp,source_ip:sourceIp,destination_ip:destinationIp,wan_interface:wanInterface,gateway_ip:gatewayIp});
      } catch {
        return Response.json({success:false,error:"Collector telemetry is unavailable."},{status:503,headers:{"Cache-Control":"no-store"}});
      }
    } else {
      if(!await canWriteD1Telemetry(env.DB))
        return Response.json({success:false,error:"D1 telemetry storage guard active."},{status:503,headers:{"Cache-Control":"no-store"}});
      inserted=await env.DB.prepare("INSERT OR IGNORE INTO "+(customTarget?"network_custom_ping_samples":"network_router_ping_samples")+" (router_id,event_id,target_key,target_label,target_address,status,latency_ms,packet_loss,source_timestamp,raw_payload,source_ip,destination_ip,wan_interface,gateway_ip) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(routerId,eventId,target,labels[target]||customTarget?.name,address||customTarget?.address||null,pingStatus,pingLatency,pingLoss,isoTimestamp,raw,sourceIp,destinationIp,wanInterface,gatewayIp).run();
    }
    // After site edits, stale router scripts can keep reporting the old destination.
    // The current configuration is synced only after an authenticated sample echoes the saved address.
    const matchesCurrentConfig=!!customTarget&&(configuredAddress===customTarget.address.toLowerCase()||(!configuredAddress&&address.toLowerCase()===customTarget.address.toLowerCase()));
    if(matchesCurrentConfig&&Number(inserted?.meta?.changes||0)>0)await env.DB.prepare(`
      UPDATE network_ping_targets AS t SET sync_status='synced'
      WHERE t.target_key=? AND t.is_enabled=1 AND t.sync_status!='synced'
        AND ${allRouterPingConfigAcked}
    `).bind(target).run();
  }else if(eventType==="link_status"){
    const interfaceName=typeof body?.interface_name==="string"?body.interface_name.trim().slice(0,64):"";
    const linkType=String(body?.link_type||"interface").toLowerCase();
    const linkStatus=String(body?.status||"").toLowerCase();
    if(!/^[^\u0000-\u001F\u007F]{1,64}$/.test(interfaceName)||!["interface","wan","gateway","upstream"].includes(linkType)||!["up","down"].includes(linkStatus))
      return Response.json({success:false,error:"link_status requires interface_name, valid link_type and up/down status."},{status:400});
    if(!await canWriteD1Telemetry(env.DB))
      return Response.json({success:false,error:"D1 telemetry storage guard active."},{status:503,headers:{"Cache-Control":"no-store"}});
    const previous=await env.DB.prepare("SELECT status FROM network_router_link_state WHERE router_id=? AND interface_name=?").bind(routerId,interfaceName).first<{status:string}>();
    if(previous?.status===linkStatus){
      await env.DB.prepare("UPDATE network_router_link_state SET last_seen_at=datetime('now') WHERE router_id=? AND interface_name=?").bind(routerId,interfaceName).run();
      inserted={meta:{changes:0}};
    }else{
      inserted=await env.DB.prepare("INSERT OR IGNORE INTO network_router_link_events (router_id,event_id,interface_name,link_type,status,source_timestamp) VALUES (?,?,?,?,?,?)").bind(routerId,eventId,interfaceName,linkType,linkStatus,isoTimestamp).run();
      if(Number(inserted.meta?.changes||0)===1)await env.DB.prepare("INSERT INTO network_router_link_state (router_id,interface_name,link_type,status,last_changed_at,last_seen_at) VALUES (?,?,?,?,datetime('now'),datetime('now')) ON CONFLICT(router_id,interface_name) DO UPDATE SET link_type=excluded.link_type,last_changed_at=CASE WHEN network_router_link_state.status<>excluded.status THEN datetime('now') ELSE network_router_link_state.last_changed_at END,status=excluded.status,last_seen_at=datetime('now')").bind(routerId,interfaceName,linkType,linkStatus).run();
    }
  }else{
    if(!await canWriteD1Telemetry(env.DB))
      return Response.json({success:false,error:"D1 telemetry storage guard active."},{status:503,headers:{"Cache-Control":"no-store"}});
    if(eventType==="heartbeat"&&body.ipam&&typeof body.ipam==="object"){
      const sampled=Date.parse(body.ipam.timestamp);
      if(Number.isFinite(sampled)&&sampled<=parsedTimestamp&&Date.now()-sampled<=300000){
        try{inserted=await recordIpam(env.DB,routerId,body.ipam,sampled,eventId,isoTimestamp);}
        catch(error){console.error("IPAM heartbeat extension unavailable",error);}
      }
    }
    if(!inserted)inserted=await env.DB.prepare("INSERT OR IGNORE INTO network_ingest_events (router_id,event_id,event_type,device_id,status,latency_ms,packet_loss,source_timestamp) VALUES (?,?,?,?,?,?,?,?)").bind(routerId,eventId,eventType,deviceId,status,latency,loss,isoTimestamp).run();
  }
  if((eventType!=="router_snapshot"||frozenSnapshot)&&Number(inserted.meta?.changes||0)===0)return Response.json({success:true,duplicate:true},{headers:{"Cache-Control":"no-store"}});
  if(storageCtx&&(env as {STORAGE_DYNAMIC_ROUTING_ENABLED?:string}).STORAGE_DYNAMIC_ROUTING_ENABLED==="1"&&
     (eventType==="traffic_sample"||eventType==="ping_sample")&&Number(inserted?.meta?.changes||0)>0){
    const metric=eventType==="traffic_sample"?
      {interface_name:String(body.interface_name).trim().slice(0,64),rx_bps:Number(body.rx_bps),tx_bps:Number(body.tx_bps)}:
      {status:String(body.status),latency_ms:body.latency_ms??null,packet_loss:body.packet_loss??null};
    storageCtx.waitUntil(import("../app/lib/storage-dynamic.server").then(async m=>{
      const id=await digestHex(JSON.stringify([routerId,eventType,eventId]));
      await m.enqueueDynamicStorage(env,"telemetry",id,{routerId,eventType,observedAt:isoTimestamp,metric});
    }).catch(()=>console.warn("Storage telemetry archive queue unavailable")));
  }
  await env.DB.prepare("UPDATE network_ingest_credentials SET last_seen_at=datetime('now'),updated_at=datetime('now') WHERE router_id=?").bind(routerId).run();
  await env.DB.prepare("UPDATE network_ingest_routers SET last_seen_at=datetime('now') WHERE id=?").bind(routerId).run();
  if(eventType==="device_status"&&deviceId&&status){
    await env.DB.prepare("UPDATE network_devices SET status=?,last_seen=datetime('now'),updated_at=datetime('now') WHERE id=?").bind(status,deviceId).run();
    await env.DB.prepare("INSERT INTO network_monitoring (device_id,status,latency_ms,checked_at) VALUES (?,?,?,datetime('now'))").bind(deviceId,status,latency).run();
  }
  return Response.json({success:true,accepted:true},{headers:{"Cache-Control":"no-store"}});
}



function acctText(v:unknown,n=128):string{return typeof v==="string"?v.trim().slice(0,n):"";}
function acctIp(v:unknown):string|null{const s=acctText(v,45);return s&&/^[0-9a-fA-F:.]{2,45}$/.test(s)?s:null;}
function acctPort(v:unknown):number|null{if(v==null||v==="")return null;const n=Number(v);return Number.isSafeInteger(n)&&n>=0&&n<=65535?n:null;}
function acctInt(v:unknown):number|null{const n=Number(v);return Number.isSafeInteger(n)&&n>=0?n:null;}
function acctTime(v:unknown,fallback:string):string|null{const s=typeof v==="string"&&v.trim()?v.trim():fallback;const n=Date.parse(s);return Number.isFinite(n)?new Date(n).toISOString():null;}
async function acctCustomer(env:Env,username:string):Promise<{id:number;client_code:string|null}|null>{
 return env.DB.prepare("SELECT id,client_code FROM customers WHERE username=? LIMIT 1").bind(username).first<{id:number;client_code:string|null}>();
}
async function acctSessionByRemoteIp(env:Env,routerId:number,remoteIp:string,at:string):Promise<{customer_id:number|null;pppoe_username:string;customer_code:string|null;session_id:string}|null>{
 const matches=await env.DB.prepare("SELECT customer_id,pppoe_username,customer_code,session_id FROM network_pppoe_sessions WHERE router_id=? AND remote_ip=? AND started_at<=? AND (ended_at IS NULL OR ended_at>=?) ORDER BY started_at DESC LIMIT 2").bind(routerId,remoteIp,at,at).all<any>();
 return matches.results?.length===1?matches.results[0]:null;
}
async function handleNetworkAccountingIngest(request:Request,env:Env,routerId:number):Promise<Response>{
 const headers={"Cache-Control":"no-store"};
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405,headers});
 const match=(request.headers.get("Authorization")||"").match(/^Bearer ([0-9a-f]{64})$/i);
 if(!match)return Response.json({success:false,error:"Unauthorized."},{status:401,headers});
 const credential=await env.DB.prepare("SELECT c.token_hash FROM network_ingest_credentials c JOIN network_ingest_routers r ON r.id=c.router_id WHERE c.router_id=? AND r.is_active=1").bind(routerId).first<{token_hash:string}>();
 if(!credential||!ingestSafeEqual(await ingestTokenHash(match[1]),credential.token_hash))return Response.json({success:false,error:"Unauthorized."},{status:401,headers});
 const rate=await env.DB.prepare("INSERT INTO network_accounting_ingest_rate_limits(router_id,window_started_at,request_count) VALUES(?,unixepoch(),1) ON CONFLICT(router_id) DO UPDATE SET request_count=CASE WHEN window_started_at<=unixepoch()-60 THEN 1 ELSE request_count+1 END,window_started_at=CASE WHEN window_started_at<=unixepoch()-60 THEN unixepoch() ELSE window_started_at END RETURNING request_count").bind(routerId).first<{request_count:number}>();
 if(Number(rate?.request_count||0)>1200)return Response.json({success:false,error:"Accounting rate limit exceeded."},{status:429,headers:{...headers,"Retry-After":"60"}});
 if((request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase()!=="application/json")return Response.json({success:false,error:"Content-Type must be application/json."},{status:415,headers});
 const reader=request.body?.getReader();if(!reader)return Response.json({success:false,error:"Request body required."},{status:400,headers});
 const chunks:Uint8Array[]=[];let size=0;
 try{while(true){const p=await reader.read();if(p.done)break;size+=p.value.byteLength;if(size>8192){await reader.cancel();return Response.json({success:false,error:"Payload too large."},{status:413,headers});}chunks.push(p.value);}}
 catch{return Response.json({success:false,error:"Unable to read request body."},{status:400,headers});}
 const bytes=new Uint8Array(size);let offset=0;for(const p of chunks){bytes.set(p,offset);offset+=p.byteLength;}
 let body:any;try{body=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{return Response.json({success:false,error:"Invalid UTF-8 JSON."},{status:400,headers});}
 const eventId=acctText(body?.event_id,100),type=acctText(body?.event_type,40),now=new Date().toISOString(),timestamp=acctTime(body?.timestamp,now);
 const setting=await env.DB.prepare("SELECT accounting_enabled,session_enabled,usage_enabled,flow_enabled,nat_enabled,dns_enabled FROM btrc_accounting_router_settings WHERE router_id=?").bind(routerId).first<{accounting_enabled:number;session_enabled:number;usage_enabled:number;flow_enabled:number;nat_enabled:number;dns_enabled:number}>();
 if(Number(setting?.accounting_enabled||0)!==1)return Response.json({success:false,error:"BTRC accounting is disabled for this router."},{status:403,headers});
 const typeEnabled=type==="pppoe_session"?setting?.session_enabled:type==="pppoe_usage_sample"?setting?.usage_enabled:type==="flow_batch"?setting?.flow_enabled:type==="nat_mapping_batch"?setting?.nat_enabled:type==="dns_activity_batch"?setting?.dns_enabled:0;
 if(Number(typeEnabled||0)!==1)return Response.json({success:false,error:"This accounting event type is disabled for this router."},{status:403,headers});
 const timeMs=timestamp?Date.parse(timestamp):NaN;
 if(!/^[A-Za-z0-9._:-]{8,100}$/.test(eventId)||!["pppoe_session","pppoe_usage_sample","flow_batch","nat_mapping_batch","dns_activity_batch"].includes(type)||!Number.isFinite(timeMs)||timeMs>Date.now()+300000||timeMs<Date.now()-30*86400000)return Response.json({success:false,error:"Invalid event ID, type or timestamp."},{status:400,headers});
 const collectorMode=(env as CollectorTelemetryEnv).COLLECTOR_TELEMETRY_MODE;
 if(!collectorMode&&!await canWriteD1Telemetry(env.DB))
  return Response.json({success:false,error:"D1 telemetry storage guard active."},{status:503,headers});
 const priorEvent=collectorMode?null:await env.DB.prepare("SELECT event_type,processing_status,lease_until FROM network_accounting_events WHERE router_id=? AND event_id=?").bind(routerId,eventId).first<{event_type:string;processing_status:string;lease_until:number|null}>();
 if(priorEvent){if(priorEvent.event_type!==type)return Response.json({success:false,error:"Event ID conflicts with an existing event."},{status:409,headers});if(priorEvent.processing_status==="processed")return Response.json({success:true,duplicate:true,accepted:0},{headers});if(priorEvent.processing_status==="processing"&&Number(priorEvent.lease_until||0)>=Math.floor(Date.now()/1000))return Response.json({success:false,error:"Event is being processed; retry later."},{status:409,headers});}
 const records=type==="pppoe_session"?(Array.isArray(body?.records)?body.records:[body]):body?.records;
 const maxRecords=type==="pppoe_session"?40:type==="pppoe_usage_sample"?40:50;
 if(!Array.isArray(records)||records.length<1||records.length>maxRecords)return Response.json({success:false,error:"Provide a bounded batch (1 session, up to 40 usage samples, or up to 50 flow/NAT records). "},{status:400,headers});
 const statements:D1PreparedStatement[]=[];
 const localRecords:Record<string,unknown>[]=[];
 const usageSessionsInBatch=new Set<string>();
 for(const r of records){
  const username=acctText(r?.pppoe_username),sessionId=acctText(r?.session_id);
  if(type==="pppoe_usage_sample"){const key=routerId+":"+sessionId;if(usageSessionsInBatch.has(key))return Response.json({success:false,error:"Only one usage sample per PPPoE session is allowed in each batch."},{status:400,headers});usageSessionsInBatch.add(key);}
  if((type==="pppoe_session"||type==="pppoe_usage_sample")&&(!username||!sessionId))return Response.json({success:false,error:"PPPoE Username and session ID are required for session accounting."},{status:400,headers});
  const customer=username?await acctCustomer(env,username):null;
  if(type==="pppoe_session"){
   const status=acctText(r?.status,16).toLowerCase(),started=acctTime(r?.started_at,timestamp!),ended=r?.ended_at==null?null:acctTime(r.ended_at,timestamp!);
   const upload=acctInt(r?.upload_bytes),download=acctInt(r?.download_bytes),duration=acctInt(r?.duration_seconds);
   const local=acctIp(r?.local_ip),remote=acctIp(r?.remote_ip),nas=acctIp(r?.nas_ip);
   if(!["active","closed","unknown"].includes(status)||!started||!ended&&r?.ended_at!=null||upload===null||download===null||duration===null||(r?.local_ip&&!local)||(r?.remote_ip&&!remote)||(r?.nas_ip&&!nas))return Response.json({success:false,error:"Invalid PPPoE session fields."},{status:400,headers});
   if(collectorMode){localRecords.push({pppoe_username:username,session_id:sessionId,customer_id:customer?.id??null,status,started_at:started,ended_at:ended,duration_seconds:duration,upload_bytes:upload,download_bytes:download,local_ip:local,remote_ip:remote,nas_ip:nas,caller_id:acctText(r?.caller_id,64)||null,service_name:acctText(r?.service_name,64)||null,terminate_cause:acctText(r?.terminate_cause)||null});continue;}
   statements.push(env.DB.prepare("INSERT INTO network_pppoe_sessions(router_id,customer_id,pppoe_username,customer_code,session_id,caller_id,service_name,local_ip,remote_ip,nas_ip,started_at,ended_at,last_seen_at,duration_seconds,upload_bytes,download_bytes,terminate_cause,status,source_event_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now')) ON CONFLICT(router_id,session_id) DO UPDATE SET customer_id=COALESCE(excluded.customer_id,network_pppoe_sessions.customer_id),customer_code=COALESCE(excluded.customer_code,network_pppoe_sessions.customer_code),caller_id=COALESCE(excluded.caller_id,network_pppoe_sessions.caller_id),service_name=COALESCE(excluded.service_name,network_pppoe_sessions.service_name),local_ip=COALESCE(excluded.local_ip,network_pppoe_sessions.local_ip),remote_ip=COALESCE(excluded.remote_ip,network_pppoe_sessions.remote_ip),nas_ip=COALESCE(excluded.nas_ip,network_pppoe_sessions.nas_ip),ended_at=COALESCE(excluded.ended_at,network_pppoe_sessions.ended_at),last_seen_at=excluded.last_seen_at,duration_seconds=MAX(network_pppoe_sessions.duration_seconds,excluded.duration_seconds),upload_bytes=MAX(network_pppoe_sessions.upload_bytes,excluded.upload_bytes),download_bytes=MAX(network_pppoe_sessions.download_bytes,excluded.download_bytes),terminate_cause=COALESCE(excluded.terminate_cause,network_pppoe_sessions.terminate_cause),status=excluded.status,source_event_id=excluded.source_event_id,updated_at=datetime('now')")
    .bind(routerId,customer?.id??null,username,customer?.client_code??null,sessionId,acctText(r?.caller_id,64)||null,acctText(r?.service_name,64)||null,local,remote,nas,started,ended,timestamp,duration,upload,download,acctText(r?.terminate_cause)||null,status,eventId));
  }else if(type==="pppoe_usage_sample"){
   const upload=acctInt(r?.upload_bytes_total),download=acctInt(r?.download_bytes_total),sampled=acctTime(r?.sampled_at,timestamp!),remote=acctIp(r?.remote_ip);
   if(upload===null||download===null||!sampled||(r?.remote_ip&&!remote))return Response.json({success:false,error:"Invalid PPPoE usage sample."},{status:400,headers});
   if(collectorMode){localRecords.push({pppoe_username:username,session_id:sessionId,customer_id:customer?.id??null,sampled_at:sampled,upload_bytes_total:upload,download_bytes_total:download,remote_ip:remote});continue;}
   const prev=await env.DB.prepare("SELECT upload_bytes_total,download_bytes_total,sampled_at FROM network_pppoe_usage_samples WHERE router_id=? AND session_id=? ORDER BY sampled_at DESC,id DESC LIMIT 1").bind(routerId,sessionId).first<{upload_bytes_total:number;download_bytes_total:number;sampled_at:string}>();
   if(prev&&Date.parse(sampled)<=Date.parse(prev.sampled_at))return Response.json({success:false,error:"Out-of-order usage sample rejected to protect cumulative usage totals."},{status:409,headers});
   const upDelta=prev&&upload>=Number(prev.upload_bytes_total)?upload-Number(prev.upload_bytes_total):upload;
   const downDelta=prev&&download>=Number(prev.download_bytes_total)?download-Number(prev.download_bytes_total):download;
   statements.push(env.DB.prepare("INSERT OR IGNORE INTO network_pppoe_usage_samples(router_id,customer_id,pppoe_username,customer_code,session_id,remote_ip,upload_bytes_total,download_bytes_total,upload_bytes_delta,download_bytes_delta,sampled_at,source_event_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(routerId,customer?.id??null,username,customer?.client_code??null,sessionId,remote,upload,download,upDelta,downDelta,sampled,eventId));
   statements.push(env.DB.prepare("UPDATE network_pppoe_sessions SET upload_bytes=MAX(upload_bytes,?),download_bytes=MAX(download_bytes,?),remote_ip=COALESCE(?,remote_ip),last_seen_at=?,updated_at=datetime('now') WHERE router_id=? AND session_id=?").bind(upload,download,remote,sampled,routerId,sessionId));
  }else if(type==="flow_batch"){
   const src=acctIp(r?.source_ip),dst=acctIp(r?.destination_ip),sp=acctPort(r?.source_port),dp=acctPort(r?.destination_port),proto=acctText(r?.protocol,16).toLowerCase(),octets=acctInt(r?.bytes),packets=acctInt(r?.packets),first=acctTime(r?.first_seen_at,timestamp!),last=acctTime(r?.last_seen_at,timestamp!),translated=acctIp(r?.translated_source_ip),translatedPort=acctPort(r?.translated_source_port);
   if(!src||!dst||!["tcp","udp","icmp","icmpv6","gre","esp","other"].includes(proto)||octets===null||packets===null||!first||!last||(r?.source_port!=null&&sp===null)||(r?.destination_port!=null&&dp===null)||(r?.translated_source_ip&&!translated)||(r?.translated_source_port!=null&&translatedPort===null))return Response.json({success:false,error:"Invalid flow record."},{status:400,headers});
   if(collectorMode){localRecords.push({pppoe_username:username,session_id:sessionId,customer_id:customer?.id??null,source_ip:src,source_port:sp,destination_ip:dst,destination_port:dp,protocol:proto,bytes:octets,packets,first_seen_at:first,last_seen_at:last,translated_source_ip:translated,translated_source_port:translatedPort,flow_direction:acctText(r?.flow_direction,16)});continue;}
   const ipMatch=customer?null:await acctSessionByRemoteIp(env,routerId,src,first),linkedCustomer=customer|| (ipMatch?.customer_id?{id:ipMatch.customer_id,client_code:ipMatch.customer_code}:null);
   statements.push(env.DB.prepare("INSERT INTO network_flow_records(router_id,customer_id,pppoe_username,customer_code,session_id,source_ip,source_port,destination_ip,destination_port,protocol,bytes,packets,first_seen_at,last_seen_at,translated_source_ip,translated_source_port,flow_direction,source_event_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(routerId,linkedCustomer?.id??null,username||ipMatch?.pppoe_username||null,linkedCustomer?.client_code??null,sessionId||ipMatch?.session_id||null,src,sp,dst,dp,proto,octets,packets,first,last,translated,translatedPort,["inbound","outbound","unknown"].includes(acctText(r?.flow_direction,16))?acctText(r.flow_direction,16):"unknown",eventId));
  }else if(type==="dns_activity_batch"){
   const clientIp=acctIp(r?.client_ip),resolverIp=acctIp(r?.resolver_ip),domain=acctText(r?.queried_domain,253).toLowerCase(),queryType=acctText(r?.query_type,16).toUpperCase()||"A",responseCode=acctText(r?.response_code,16).toUpperCase()||null,transport=acctText(r?.transport,8).toLowerCase()||"udp",queried=acctTime(r?.queried_at,timestamp!);
   const responseIps=Array.isArray(r?.response_ips)?r.response_ips.map((v:unknown)=>acctIp(v)).filter(Boolean).slice(0,16):[];
   if(!clientIp||!domain||! /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(domain)||!queried||!["A","AAAA","CNAME","HTTPS","SVCB","PTR","MX","TXT","NS","OTHER"].includes(queryType)||!["udp","tcp","https","tls","other"].includes(transport)||(r?.resolver_ip&&!resolverIp)||(r?.response_ips!=null&&!Array.isArray(r.response_ips))||(Array.isArray(r?.response_ips)&&r.response_ips.some((v:unknown)=>!acctIp(v))))return Response.json({success:false,error:"Invalid DNS activity metadata."},{status:400,headers});
   if(collectorMode){localRecords.push({pppoe_username:username,session_id:sessionId,customer_id:customer?.id??null,client_ip:clientIp,resolver_ip:resolverIp,queried_domain:domain,query_type:queryType,response_code:responseCode,response_ips:responseIps,transport,queried_at:queried});continue;}
   const ipMatch=username?null:await acctSessionByRemoteIp(env,routerId,clientIp,queried),linkedCustomer=customer||(ipMatch?.customer_id?{id:ipMatch.customer_id,client_code:ipMatch.customer_code}:null);
   statements.push(env.DB.prepare("INSERT INTO network_dns_activity_records(router_id,customer_id,pppoe_username,customer_code,session_id,client_ip,resolver_ip,queried_domain,query_type,response_code,response_ips,transport,queried_at,source_event_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(routerId,linkedCustomer?.id??null,username||ipMatch?.pppoe_username||null,linkedCustomer?.client_code??null,sessionId||ipMatch?.session_id||null,clientIp,resolverIp,domain,queryType,responseCode,responseIps.length?JSON.stringify(responseIps):null,transport,queried,eventId));
  }else{
   const priv=acctIp(r?.private_ip),pub=acctIp(r?.public_ip),privPort=acctPort(r?.private_port),pubPort=acctPort(r?.public_port),proto=acctText(r?.protocol,16).toLowerCase(),dst=acctIp(r?.destination_ip),dstPort=acctPort(r?.destination_port),started=acctTime(r?.mapping_started_at,timestamp!),ended=r?.mapping_ended_at==null?null:acctTime(r.mapping_ended_at,timestamp!);
   if(!priv||!pub||privPort===null||pubPort===null||!["tcp","udp","icmp","icmpv6","other"].includes(proto)||(r?.destination_ip&&!dst)||(r?.destination_port!=null&&dstPort===null)||!started||(r?.mapping_ended_at!=null&&!ended))return Response.json({success:false,error:"Invalid NAT mapping record."},{status:400,headers});
   if(collectorMode){localRecords.push({pppoe_username:username,session_id:sessionId,customer_id:customer?.id??null,private_ip:priv,private_port:privPort,public_ip:pub,public_port:pubPort,destination_ip:dst,destination_port:dstPort,protocol:proto,mapping_started_at:started,mapping_ended_at:ended});continue;}
   const ipMatch=customer?null:await acctSessionByRemoteIp(env,routerId,priv,started),linkedCustomer=customer|| (ipMatch?.customer_id?{id:ipMatch.customer_id,client_code:ipMatch.customer_code}:null);
   statements.push(env.DB.prepare("INSERT INTO network_nat_mappings(router_id,customer_id,pppoe_username,customer_code,session_id,private_ip,private_port,public_ip,public_port,destination_ip,destination_port,protocol,mapping_started_at,mapping_ended_at,source_event_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(routerId,linkedCustomer?.id??null,username||ipMatch?.pppoe_username||null,linkedCustomer?.client_code??null,sessionId||ipMatch?.session_id||null,priv,privPort,pub,pubPort,dst,dstPort,proto,started,ended,eventId));
  }
 }
 if(collectorMode){
  const {storeCollectorSample,CollectorTelemetryConflict}=await import("../app/lib/collector-telemetry.server");
  try{
   const receipt=await storeCollectorSample(env,type.startsWith("pppoe_")?"pppoe":"btrc","router-accounting:"+routerId,eventId,{
    event_type:type,source_timestamp:timestamp,records:localRecords,
   });
   await env.DB.prepare("UPDATE network_ingest_routers SET last_seen_at=datetime('now') WHERE id=?").bind(routerId).run();
   return Response.json({success:true,duplicate:receipt.meta.changes===0,accepted:receipt.meta.changes?localRecords.length:0,event_type:type},{headers});
  } catch(error){
   const conflict=error instanceof CollectorTelemetryConflict;
   return Response.json({success:false,error:conflict?"Accounting event ID conflict.":"Collector accounting unavailable."},{status:conflict?409:503,headers});
  }
 }
 await env.DB.prepare("INSERT OR IGNORE INTO network_accounting_events(router_id,event_id,event_type,source_timestamp,record_count) VALUES(?,?,?,?,?)").bind(routerId,eventId,type,timestamp,records.length).run();
 const claim=await env.DB.prepare("UPDATE network_accounting_events SET processing_status='processing',lease_until=unixepoch()+120 WHERE router_id=? AND event_id=? AND event_type=? AND (processing_status='pending' OR (processing_status='processing' AND lease_until<unixepoch())) RETURNING id").bind(routerId,eventId,type).first<{id:number}>();
 if(!claim){
  const existing=await env.DB.prepare("SELECT event_type,processing_status FROM network_accounting_events WHERE router_id=? AND event_id=?").bind(routerId,eventId).first<{event_type:string;processing_status:string}>();
  if(!existing||existing.event_type!==type)return Response.json({success:false,error:"Event ID conflicts with an existing event."},{status:409,headers});
  if(existing.processing_status==="processed")return Response.json({success:true,duplicate:true,accepted:0},{headers});
  return Response.json({success:false,error:"Event is being processed; retry later."},{status:409,headers});
 }
 statements.push(env.DB.prepare("UPDATE network_accounting_events SET processing_status='processed',lease_until=NULL WHERE id=? AND processing_status='processing'").bind(claim.id));
 await env.DB.batch(statements);
 await env.DB.prepare("UPDATE network_ingest_credentials SET last_seen_at=datetime('now'),updated_at=datetime('now') WHERE router_id=?").bind(routerId).run();
 await env.DB.prepare("UPDATE network_ingest_routers SET last_seen_at=datetime('now') WHERE id=?").bind(routerId).run();
 return Response.json({success:true,accepted:records.length,event_type:type},{headers});
}

async function fetchRouterPppProfiles(env:Env,routerId:number){
 return fetchCanonicalPppProfiles(env,routerId);
}

async function fetchRouterActivePppSessions(env:Env,routerId:number):Promise<unknown>{
 const result=await readRouterApi(env,routerId,call=>call("/ppp/active?.proplist=name,service,session-id,uptime&service=pppoe"));
 return result.value;
}
async function handleMikrotikPppProfiles(request:Request,env:Env,session:StaffSession):Promise<Response>{
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405});
 if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
 const form=await request.formData();
 const routerId=Number(form.get("router_id")||0);
 if(!Number.isSafeInteger(routerId)||routerId<1)return Response.json({success:false,error:"Valid router is required."},{status:400});
 const router=await env.DB.prepare("SELECT branch_id,pop_id,connection_mode FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(routerId).first<any>();
 if(!router)return Response.json({success:false,error:"Active MikroTik router not found."},{status:404});
 if(!networkIsAdmin(session)&&!hasPermission(session,"network.mikrotik.view"))return Response.json({success:false,error:"MikroTik view permission required."},{status:403});
 if(!hardwareAllowed(await hardwareAccess(env.DB,session),"mikrotik.profiles",router.branch_id,router.pop_id))return Response.json({error:"Router profile permission denied"},{status:403});
 if(!await networkBranchPopAllowed(env.DB,session,router.branch_id==null?null:Number(router.branch_id),router.pop_id==null?null:Number(router.pop_id)))return Response.json({success:false,error:"Router is outside your assigned Branch/POP scope."},{status:403});
 try{
  const result=await refreshRouterProfiles(env,routerId,{branch_id:router.branch_id??null,pop_id:router.pop_id??null});
  return Response.json({success:true,count:result.profiles.length,profiles:result.profiles.map(profile=>({name:profile.name,rate_limit:profile.rate_limit})),
   source:result.source,...("last_synced_at" in result?{last_synced_at:result.last_synced_at}:{})},{headers:{"Cache-Control":"no-store"}});
 }catch(error){
  return error instanceof Response?error:Response.json({success:false,error:error instanceof Error?error.message:"Profile synchronization unavailable."},{status:502,headers:{"Cache-Control":"no-store"}});
 }
}

async function networkBranchPopAllowed(db:D1Database,session:{staffId:number;role:string},branchId:number|null,popId:number|null):Promise<boolean>{
 if((session.role==="admin"||session.role==="super_admin")&&!await db.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first())return true;
 if(!branchId&&!popId)return false;
 const row=await db.prepare("SELECT 1 AS ok FROM enterprise_staff_scopes WHERE staff_id=? AND branch_id IS ? AND (pop_id IS NULL OR pop_id=?) LIMIT 1").bind(session.staffId,branchId,popId).first();
 return Boolean(row);
}
function networkIsAdmin(session:{role:string}):boolean{return session.role==="admin"||session.role==="super_admin";}
// One persistence path for selected-client and scheduled API reads. The
// scheduled writer additionally fences policy, endpoint, lease and customer
// revisions, and suppresses redundant unchanged observations for two minutes.
function apiSessionStatement(db:D1Database,tenant:string,routerId:number,rows:ObservationRow[],fence?:ScheduledFence){
 const payload=JSON.stringify(rows.map(({id,username,observation:o,revision})=>({id,username,revision:revision??null,
   status:o.online?"online":"offline",at:o.observedAt,session:o.sessionId,since:o.onlineSince})));
 if(new TextEncoder().encode(payload).byteLength>80_000)throw Error("API observation write batch exceeds the safe size.");
 const guard=fence?`AND c.updated_at IS j.value->>'revision'
    AND (${fence.fingerprintSql})=?
    AND EXISTS(SELECT 1 FROM mikrotik_sync_schedule s WHERE s.tenant_id=i.tenant_id AND s.router_id=r.id
      AND s.lease_token=? AND s.next_due>unixepoch())`:"";
 const throttle=fence?`AND (julianday(customer_connection_state.last_checked_at) IS NULL
    OR julianday(customer_connection_state.last_checked_at)<julianday(?))
    AND (customer_connection_state.connection_status IS NOT excluded.connection_status
      OR customer_connection_state.last_session_id IS NOT excluded.last_session_id
      OR (customer_connection_state.online_since IS NULL)<>(excluded.online_since IS NULL)
      OR abs(julianday(customer_connection_state.online_since)-julianday(excluded.online_since))*86400>5
      OR julianday(customer_connection_state.last_checked_at) IS NULL
      OR julianday(customer_connection_state.last_checked_at)<=julianday(excluded.last_checked_at,'-120 seconds'))`:"";
 return db.prepare(`INSERT INTO customer_connection_state
    (customer_id,connection_status,status_source,offline_since,last_online_at,last_checked_at,last_session_id,updated_at,online_since)
    SELECT c.id,j.value->>'status','mikrotik',NULL,CASE WHEN j.value->>'status'='online' THEN j.value->>'at' END,
      j.value->>'at',j.value->>'session',j.value->>'at',j.value->>'since'
    FROM json_each(?) j JOIN customers c ON c.id=j.value->>'id' LEFT JOIN packages p ON p.id=c.package_id
    JOIN erp_mikrotik_routers r ON r.id=coalesce(c.mikrotik_router_id,p.mikrotik_router_id)
    JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
    WHERE c.archived_at IS NULL AND trim(c.username)=j.value->>'username' AND lower(trim(c.protocol_type))='pppoe'
      AND r.id=? AND r.is_active=1
      AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)
      ${guard}
    ON CONFLICT(customer_id) DO UPDATE SET
      connection_status=excluded.connection_status,status_source='mikrotik',
      offline_since=CASE WHEN excluded.connection_status='online' THEN NULL
        WHEN customer_connection_state.connection_status='offline' THEN customer_connection_state.offline_since
        WHEN customer_connection_state.connection_status='online' AND
          (julianday(customer_connection_state.last_online_at)>0 OR julianday(customer_connection_state.online_since)>0) THEN excluded.last_checked_at
        ELSE NULL END,
      last_online_at=CASE WHEN excluded.connection_status='online' THEN excluded.last_online_at ELSE customer_connection_state.last_online_at END,
      online_since=excluded.online_since,last_checked_at=excluded.last_checked_at,
      last_session_id=excluded.last_session_id,updated_at=excluded.updated_at
    WHERE (julianday(customer_connection_state.last_checked_at) IS NULL
      OR julianday(customer_connection_state.last_checked_at)<=julianday(excluded.last_checked_at)) ${throttle}`)
    .bind(payload,tenant,routerId,...(fence?[fence.fingerprint,fence.lease,fence.startedAt]:[]));
}
function saveApiSessionObservation(db:D1Database,tenant:string,routerId:number,customerId:number,username:string,observation:ApiSessionObservation){
 return apiSessionStatement(db,tenant,routerId,[{id:customerId,username,observation}]);
}

function runDueDiscovery(env:Env,onlyRouter:number|null=null){
 return runWorkspaceDiscovery(env,(scope,tenant,id,lease)=>syncScheduledApiSessions(scope,tenant,id,lease,apiSessionStatement),onlyRouter);
}

async function handleMikrotikSelectedClientSync(request:Request,env:Env,session:StaffSession):Promise<Response>{
 const blocked=await requireLicensedAction(env,request);if(blocked)return blocked;
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405});
 if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
 if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))return Response.json({success:false,error:"JSON request body required."},{status:415});
 if(!networkIsAdmin(session)&&!hasPermission(session,"network.mikrotik.manage"))return Response.json({success:false,error:"MikroTik management permission required."},{status:403});
 let body:any;try{body=await request.json();}catch{return Response.json({success:false,error:"Invalid JSON."},{status:400});}
 if(!Array.isArray(body?.ids)||body.ids.length<1||body.ids.length>100)return Response.json({success:false,error:"Select between 1 and 100 customers."},{status:400});
 const ids=body.ids.map(Number);
 if(new Set(ids).size!==ids.length||ids.some((id:number)=>!Number.isSafeInteger(id)||id<=0))return Response.json({success:false,error:"Customer IDs must be unique positive integers."},{status:400});
 const placeholders=ids.map(()=>"?").join(",");
 const rows=await env.DB.prepare("SELECT c.id,c.username,coalesce(c.mikrotik_router_id,p.mikrotik_router_id) mikrotik_router_id FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id IN ("+placeholders+") AND c.archived_at IS NULL AND lower(trim(c.protocol_type))='pppoe'").bind(...ids).all<any>();
 const customers=rows.results||[];
 if(customers.length!==ids.length)return Response.json({success:false,error:"One or more selected customers are unavailable."},{status:404});
 const groups=new Map<number,any[]>();
 let unmapped=0;
 for(const customer of customers){
  const routerId=Number(customer.mikrotik_router_id||0),username=String(customer.username||"").trim();
  if(!Number.isSafeInteger(routerId)||routerId<=0||!username){unmapped++;continue;}
  const group=groups.get(routerId)||[];group.push({id:Number(customer.id),username});groups.set(routerId,group);
 }
 if(groups.size>8)return Response.json({success:false,error:"Selected customers map to more than 8 routers. Select customers from fewer routers and retry."},{status:400});
 const tenant=await tenantForWorkspace(env);
 const updates:Array<{id:number;routerId:number;username:string;observation:ApiSessionObservation}>=[];
 const errors:Array<{router:string;error:string}>=[];
 await Promise.all([...groups.entries()].map(async([routerId,clients])=>{
  const router=await env.DB.prepare("SELECT id,name,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(routerId).first<any>();
  const routerName=String(router?.name||("Router "+routerId));
  if(!router){errors.push({router:routerName,error:"Active MikroTik router not found."});return;}
  if(!await networkBranchPopAllowed(env.DB,session,router.branch_id==null?null:Number(router.branch_id),router.pop_id==null?null:Number(router.pop_id))){errors.push({router:routerName,error:"Router is outside your assigned Branch/POP scope."});return;}
  try{
   await routerTransportTenant(env,routerId,tenant);
   const activeRows=await fetchRouterActivePppSessions(env,routerId);
   const observed=apiSessionObservations(activeRows,Date.now());
   for(const client of clients)updates.push({id:client.id,routerId,username:client.username,observation:observed(client.username)});
  }catch(error){errors.push({router:routerName,error:"No enabled API route returned an authorized current PPPoE observation."});}
 }));
 // Status sync records belong to the existing per-customer audit ledger,
 // not the legacy bulk-edit table whose CHECK admits only four edit actions.
 // Pair each observed state write with its audit in the same D1 transaction.
 // A stale/changed mapping writes neither the observation nor its audit.
 const written:typeof updates=[];
 try{
  for(let i=0;i<updates.length;i+=50){
   const batch=updates.slice(i,i+50);
   const statements=batch.flatMap(row=>[
    saveApiSessionObservation(env.DB,tenant,row.routerId,row.id,row.username,row.observation),
    env.DB.prepare("INSERT INTO customer_audit_logs(customer_id,actor_staff_id,action,changes_json) SELECT ?,?,'mikrotik-status-sync',? WHERE changes()=1")
      .bind(row.id,session.staffId,JSON.stringify({router_id:row.routerId,connection_status:{to:row.observation.online?"online":"offline"},observed_at:row.observation.observedAt,source:"mikrotik-api",billing_changed:false}))
   ]);
   const results=await env.DB.batch(statements);
   batch.forEach((row,index)=>{if(results[index*2].meta.changes)written.push(row);});
  }
 }catch{
  // A failed batch is rolled back; earlier successful batches remain audited.
  const online=written.filter(row=>row.observation.online).length;
  console.error("mikrotik_selected_sync_storage_error",{committed:written.length});
  return Response.json({success:false,error:"MikroTik status sync failed. Refresh the list before retrying.",synced:written.length,online,offline:written.length-online,unmapped},{status:503,headers:{"Cache-Control":"no-store"}});
 }
 const online=written.filter(row=>row.observation.online).length,offline=written.length-online;
 if(!written.length&&errors.length)return Response.json({success:false,error:"No PPPoE statuses were synced. Check router access and branch/POP permissions.",synced:0,online:0,offline:0,unmapped,failed_routers:errors.length,errors},{status:502,headers:{"Cache-Control":"no-store"}});
 return Response.json({success:true,message:written.length+" client status(es) synced from live MikroTik PPP sessions.",synced:written.length,online,offline,unmapped,failed_routers:errors.length,errors},{headers:{"Cache-Control":"no-store"}});
}
async function handleMikrotikInterfaceStatus(request:Request,env:Env,session:StaffSession):Promise<Response>{
 const headers={"Cache-Control":"no-store"};
 if(request.method!=="GET")return Response.json({success:false,error:"Method not allowed."},{status:405,headers});
 if(!networkIsAdmin(session)&&!hasPermission(session,"network.mikrotik.view"))return Response.json({success:false,error:"MikroTik view permission required."},{status:403,headers});
 const url=new URL(request.url),routerId=Number(url.searchParams.get("router_id")||0);
 if(!Number.isSafeInteger(routerId)||routerId<1)return Response.json({success:false,error:"Select a valid MikroTik router."},{status:400,headers});
 const router=await env.DB.prepare("SELECT id,name,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(routerId).first<any>();
 if(!router)return Response.json({success:false,error:"Active MikroTik router not found."},{status:404,headers});
 if(!await networkBranchPopAllowed(env.DB,session,router.branch_id==null?null:Number(router.branch_id),router.pop_id==null?null:Number(router.pop_id))||
   !hardwareAllowed(await hardwareAccess(env.DB,session),"mikrotik.view",router.branch_id,router.pop_id))return Response.json({success:false,error:"Router is outside your permissions."},{status:403,headers});
 await routerTransportTenant(env,routerId,await tenantForWorkspace(env));
 const policy=await routerCollection(env.DB,"inventory",routerId);
 if(!policy.monitoring)return Response.json({success:true,paused:true,interfaces:[],polled_at:null},{headers});
 try{
  const {value:interfaces,transport}=await readRouterApi(env,routerId,async call=>{
   const rows:unknown=await call("/interface?.proplist=.id,name,type,disabled,running,mac-address,mtu,last-link-up-time,last-link-down-time");
   if(!Array.isArray(rows)||rows.length>50000)throw Error("Invalid interface response.");
   const result:any[]=[];
   const rate=(v:unknown):number|null=>(typeof v==="number"||typeof v==="string"&&/^\d+(?:\.\d+)?$/.test(v))&&Number.isFinite(Number(v))&&Number(v)>=0?Number(v):null;
   for(const row of rows.slice(0,32)){
    if(!row||typeof row.name!=="string"||!row.name.trim())throw Error("Invalid interface identity.");
    const name=row.name,disabled=String(row.disabled).toLowerCase()==="true",running=!disabled&&String(row.running).toLowerCase()==="true";
    let rx:number|null=null,tx:number|null=null,rxPackets:number|null=null,txPackets:number|null=null,trafficAvailable=false,trafficError:string|null=null;
    if(running&&policy.graph){
     try{
      const samples:unknown=await call("/interface/monitor-traffic?interface="+encodeURIComponent(name)+"&once=true");
      if(!Array.isArray(samples)||samples.length!==1||samples[0]?.name!==name)throw Error("Ambiguous interface sample.");
      const sample=samples[0];
      rx=rate(sample["rx-bits-per-second"]);tx=rate(sample["tx-bits-per-second"]);
      rxPackets=rate(sample["rx-packets-per-second"]);txPackets=rate(sample["tx-packets-per-second"]);
      trafficAvailable=[rx,tx,rxPackets,txPackets].every(value=>value!==null);
      if(!trafficAvailable)trafficError="Traffic sample unavailable";
     }catch{trafficError="Traffic sample unavailable";}
    }
    result.push({name,type:typeof row.type==="string"?row.type:"unknown",status:disabled?"disabled":running?"up":"down",disabled,running,
      mac_address:row["mac-address"]||null,mtu:row.mtu||null,rx_bps:trafficAvailable?rx:null,tx_bps:trafficAvailable?tx:null,
      rx_pps:trafficAvailable?rxPackets:null,tx_pps:trafficAvailable?txPackets:null,traffic_available:trafficAvailable,traffic_error:trafficError,
      last_link_up:row["last-link-up-time"]||null,last_link_down:row["last-link-down-time"]||null});
   }
   return result;
  });
  return Response.json({success:true,router:{id:router.id,name:router.name},interfaces,transport,polled_at:new Date().toISOString(),read_only:true},{headers});
 }catch{return Response.json({success:false,error:"No enabled API route returned current router interfaces."},{status:502,headers});}
}

async function handleMikrotikRouters(request:Request,env:Env,session:StaffSession):Promise<Response>{
 const db=env.DB;
 if(request.method==="GET"){const tenant=await tenantForWorkspace(env);const isAdmin=networkIsAdmin(session);const rows=await db.prepare(
  "SELECT r.id,r.name,r.host,r.port,r.username,r.protocol_version,r.timeout_seconds,r.routeros_version,r.board_name,r.last_test_at,r.last_test_status,r.last_test_message,CASE WHEN r.port BETWEEN 1 AND 65535 AND length(trim(r.host))>0 AND lower(r.host) NOT LIKE '%.invalid' THEN 1 ELSE 0 END AS api_ssl_configured,r.is_active,r.branch_id,r.pop_id,b.name AS branch_name,p.name AS pop_name,r.connection_mode,rt.last_seen_at AS router_agent_last_seen_at,rt.agent_version AS router_agent_version,CASE WHEN rt.is_active=1 AND rt.last_seen_at>=datetime('now','-120 seconds') THEN 1 ELSE 0 END AS router_agent_online,ir.id AS telemetry_router_id,COALESCE(ic.last_seen_at,ir.last_seen_at) AS telemetry_last_seen_at,CASE WHEN COALESCE(ic.last_seen_at,ir.last_seen_at)>=datetime('now','-120 seconds') THEN 1 ELSE 0 END AS telemetry_online "+
  "FROM erp_mikrotik_routers r LEFT JOIN branches b ON b.id=r.branch_id LEFT JOIN pops p ON p.id=r.pop_id "+
  "LEFT JOIN mikrotik_router_agent_tokens rt ON rt.router_id=r.id LEFT JOIN network_ingest_routers ir ON ir.id=(SELECT n.id FROM network_ingest_routers n WHERE n.mikrotik_router_id=r.id AND n.is_active=1 ORDER BY n.last_seen_at DESC,n.id LIMIT 1) LEFT JOIN network_ingest_credentials ic ON ic.router_id=ir.id "+
  "WHERE EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?) AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?) AND (?=1 OR EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=? AND sc.branch_id IS r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))) ORDER BY r.name"
 ).bind(tenant,tenant,isAdmin?1:0,session.staffId).all();
  let hiddenIds=new Set<number>();
  try{
    const visibility=await db.prepare("SELECT router_id FROM erp_mikrotik_router_visibility WHERE is_hidden=1").all<{router_id:number}>();
    hiddenIds=new Set((visibility.results||[]).map(v=>Number(v.router_id)));
  }catch{ /* Read-only fallback before additive migration is applied; do not hide any router. */ }
  const access=await hardwareAccess(db,session);
  const data=(rows.results||[]).filter((r:any)=>hardwareAllowed(access,"mikrotik.view",r.branch_id,r.pop_id)).map((r:any)=>({...r,can_edit:hardwareAllowed(access,"mikrotik.edit",r.branch_id,r.pop_id),ui_hidden:hiddenIds.has(Number(r.id))?1:0}));
  const standaloneTelemetry=access.head?await listTelemetryRegistrations(db,session.role,true).catch(()=>null):null;
  return Response.json({success:true,data,standaloneTelemetry,telemetry_online_window_seconds:120},{headers:{"Cache-Control":"no-store"}});
 }
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405});
 if(!isSameOrigin(request))return Response.json({error:"Invalid origin"},{status:403});
 const access=await hardwareAccess(db,session);
 if(!networkIsAdmin(session)&&!hasPermission(session,"network.mikrotik.manage"))return Response.json({error:"MikroTik manage permission required"},{status:403});
 const form=await request.formData(),op=String(form.get("op")||"");
 let delegatedEdit=false;
 if(op!=="save-test"){
  const target=await db.prepare("SELECT branch_id,pop_id FROM erp_mikrotik_routers WHERE id=?").bind(Number(form.get("id")||0)).first<{branch_id:number|null;pop_id:number|null}>();
  delegatedEdit=!!target&&hardwareAllowed({head:false,grants:access.grants.filter(g=>g.grants_json!==null)},"mikrotik.edit",target.branch_id,target.pop_id);
  if(!target||!hardwareAllowed(access,"mikrotik.edit",target.branch_id,target.pop_id))return Response.json({error:"Router edit denied"},{status:403});
 }
 if(op==="delete")return Response.json({success:false,error:"Permanent Router Delete is disabled to preserve customer mappings and network history. Set the router Inactive instead."},{status:409});

 if(op==="hide-list"||op==="show-list"){
  if(!networkIsAdmin(session))return Response.json({success:false,error:"Only administrators can change router list visibility."},{status:403});
  if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
  const id=Number(form.get("id")),hide=op==="hide-list";
  if(!Number.isSafeInteger(id)||id<1)return Response.json({success:false,error:"Invalid Router ID."},{status:400});
  const router=await db.prepare("SELECT id,name,is_active,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=?").bind(id).first<{id:number;name:string;is_active:number;branch_id:number|null;pop_id:number|null}>();
  if(!router)return Response.json({success:false,error:"Router not found."},{status:404});
  if(!await networkBranchPopAllowed(db,session,router.branch_id,router.pop_id))return Response.json({success:false,error:"Router outside your Branch/POP."},{status:403});
  if(router.is_active!==1)return Response.json({success:false,error:"Inactive routers are already in the Inactive tab; activate first."},{status:409});
  try{
   await db.prepare("INSERT INTO erp_mikrotik_router_visibility(router_id,is_hidden,updated_by_staff_id) VALUES(?,?,?) ON CONFLICT(router_id) DO UPDATE SET is_hidden=excluded.is_hidden,updated_at=datetime('now'),updated_by_staff_id=excluded.updated_by_staff_id").bind(id,hide?1:0,session.staffId).run();
  }catch{
   return Response.json({success:false,error:"Router visibility migration is not ready. No Router status or mapping was changed."},{status:503});
  }
  await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'network','mikrotik_router',?,?)")
   .bind(session.staffId,hide?"mikrotik.router.hidden_from_list":"mikrotik.router.shown_in_list",String(id),JSON.stringify({ui_hidden:hide?1:0,active_unchanged:true})).run();
  return Response.json({success:true,message:hide?"Router hidden from API-SSL list. It is still active for Customer/HTTPS/PPPoE.":"Router restored to visible API-SSL list.",router_id:id,ui_hidden:hide?1:0},{headers:{"Cache-Control":"no-store"}});
 }

 if(op==="edit-metadata"){
  if(!networkIsAdmin(session)&&!delegatedEdit)return Response.json({success:false,error:"Router edit permission required."},{status:403});
  if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
  const id=Number(form.get("id")),name=String(form.get("name")||"").trim(),timeout=Number(form.get("timeoutSeconds")||10);
  if(!Number.isSafeInteger(id)||id<1||!name||name.length>80||!Number.isInteger(timeout)||timeout<5||timeout>30)
    return Response.json({success:false,error:"Valid Router ID, name (1-80 characters) and timeout (5-30 seconds) are required."},{status:400});
  const row=await db.prepare("SELECT id,name,timeout_seconds,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=?").bind(id).first<{id:number;name:string;timeout_seconds:number;branch_id:number|null;pop_id:number|null}>();
  if(!row)return Response.json({success:false,error:"Router not found."},{status:404});
  if(!await networkBranchPopAllowed(db,session,row.branch_id,row.pop_id))return Response.json({success:false,error:"Router outside your Branch/POP."},{status:403});
  if(row.name===name&&row.timeout_seconds===timeout)return Response.json({success:true,unchanged:true,message:"Router information unchanged."},{headers:{"Cache-Control":"no-store"}});
  await db.prepare("UPDATE erp_mikrotik_routers SET name=?,timeout_seconds=?,updated_at=datetime('now')"+(await routerConfigStamp(db)).update+" WHERE id=?").bind(name,timeout,id).run();
  await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'mikrotik.router.metadata_edited','network','mikrotik_router',?,?,?)")
   .bind(session.staffId,String(id),JSON.stringify({name:row.name,timeout_seconds:row.timeout_seconds}),JSON.stringify({name,timeout_seconds:timeout})).run();
  return Response.json({success:true,message:"Router name and timeout updated; connection, agent credentials and customer mappings unchanged."},{headers:{"Cache-Control":"no-store"}});
 }

 if(op==="edit-api-ssl"){
  const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
  if(!networkIsAdmin(session)&&!delegatedEdit)return reply({success:false,error:"Router edit permission required."},403);
  if(!isSameOrigin(request))return reply({success:false,error:"Cross-origin request blocked."},403);
  const id=Number(form.get("id")),port=Number(form.get("port")),username=String(form.get("username")||"").trim(),newPassword=String(form.get("password")||"");
  if(!Number.isSafeInteger(id)||id<1||!Number.isInteger(port)||port<1||port>65535||!username||username.length>128||newPassword.length>256)
    return reply({success:false,error:"Valid Router ID, API port and username are required."},400);
  let host:string;try{host=validateRouterHost(String(form.get("host")||""));}catch{return reply({success:false,error:"Enter a valid API-SSL IP address or DNS name."},400);}
  const row=await db.prepare("SELECT id,host,port,username,password_ciphertext,timeout_seconds,branch_id,pop_id,is_active FROM erp_mikrotik_routers WHERE id=?").bind(id).first<any>();
  if(!row||row.is_active!==1)return reply({success:false,error:"Active router not found."},404);
  if(!await networkBranchPopAllowed(db,session,row.branch_id,row.pop_id))return reply({success:false,error:"Router outside your Branch/POP."},403);
  let savedEndpoint:Awaited<ReturnType<typeof legacyApiSslSnapshot>>;
  try{savedEndpoint=await legacyApiSslSnapshot(env,id);}catch{return reply({success:false,error:"Router credential outside this installation or unavailable."},403);}
  const moved=row.host!==host||Number(row.port)!==port;
  if((moved||username!==row.username)&&!newPassword)return reply({success:false,error:"Supply the new endpoint's credentials explicitly; stored credentials are never sent to a changed host or username."},400);
  if(await db.prepare("SELECT id FROM erp_mikrotik_routers WHERE host=? AND port=? AND id<>? LIMIT 1").bind(host,port,id).first())
    return reply({success:false,error:"Endpoint belongs to another saved router."},409);
  const secret=(env as Env&{NID_ENCRYPTION_KEY?:string}).NID_ENCRYPTION_KEY;
  let verified:{version:string;boardName:string;serial?:string},ciphertext:string;
  try{
    await assertLegacyApiSslBinding(env,savedEndpoint.snapshot,host);
    // An endpoint change cannot be authorized by board model/version alone.
    // If the old endpoint cannot prove its hardware identity, keep it intact.
    if(moved){
      await assertLegacyApiSslBinding(env,savedEndpoint.snapshot,row.host);
      const oldPassword=await decryptRouterPassword(row.password_ciphertext,secret,savedEndpoint.scope);
      await assertLegacyApiSslBinding(env,savedEndpoint.snapshot,row.host);
      const original=await testRouterApi(row.host,Number(row.port),row.username,oldPassword,row.timeout_seconds,true);
      await assertLegacyApiSslBinding(env,savedEndpoint.snapshot,host);
      verified=await testRouterApi(host,port,username,newPassword,row.timeout_seconds,true);
      if(!original.serial||original.serial!==verified.serial)return reply({success:false,error:"Router hardware identity did not match. Existing connection unchanged."},409);
    }else{
      const password=newPassword||await decryptRouterPassword(row.password_ciphertext,secret,savedEndpoint.scope);
      await assertLegacyApiSslBinding(env,savedEndpoint.snapshot,host);
      verified=await testRouterApi(host,port,username,password,row.timeout_seconds);
    }
    ciphertext=newPassword?await encryptRouterPassword(newPassword,secret,savedEndpoint.scope):row.password_ciphertext;
  }catch{
    return reply({success:false,error:"Read-only API-SSL verification failed. For a changed endpoint both hardware identities must match. Existing connection unchanged."},400);
  }
  try{
    const now=new Date().toISOString(),operation=crypto.randomUUID(),clock=await routerConfigStamp(db,now),fence=legacyApiSslFence(savedEndpoint.snapshot);
    // Compare-and-swap prevents a stale form/probe from replacing newer credentials.
    const writes=await db.batch([
      db.prepare("UPDATE erp_mikrotik_routers SET host=?,port=?,username=?,password_ciphertext=?,routeros_version=?,board_name=?,last_test_at=?,last_test_status='connected',last_test_message=?,updated_at=?"+clock.update+" WHERE id=? AND is_active=1 AND host=? AND port=? AND username=? AND password_ciphertext IS ? AND timeout_seconds=? AND branch_id IS ? AND pop_id IS ? AND "+fence.sql)
        .bind(host,port,username,ciphertext,verified.version,verified.boardName,now,verified.version,now,...clock.args,id,row.host,row.port,row.username,row.password_ciphertext,row.timeout_seconds,row.branch_id,row.pop_id,...fence.args),
      legacyApiSslMetadata(db,savedEndpoint.snapshot,{host,port:String(port),username,cipher:ciphertext,tlsVerify:true},operation),
      db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,'mikrotik.router.api_ssl_edited','network','mikrotik_router',?,?,? WHERE changes()=1")
        .bind(session.staffId,String(id),JSON.stringify({host:row.host,port:row.port,username:row.username}),JSON.stringify({host,port,username,credential_updated:Boolean(newPassword),hardware_match:moved?true:null,read_only_test:true})),
      ...await legacyApiSslReceipts(db,savedEndpoint.snapshot.tenant,operation,now,verified.version)
    ]);
    if(Number(writes[0]?.meta?.changes)!==1)return reply({success:false,error:"Router settings changed during verification; refresh and retry."},409);
    return reply({success:true,message:"API-SSL tested and saved on the same Router ID. Agent tokens, scripts, scheduler, billing and customer mappings unchanged."});
  }catch{return reply({success:false,error:"Connection settings could not be saved; refresh and check for an endpoint conflict."},409);}
 }

 if(op==="archive"||op==="restore"||op==="deactivate"||op==="activate"){
  if(!networkIsAdmin(session)||!hasPermission(session,"network.mikrotik.manage"))return Response.json({success:false,error:"Administrator MikroTik management permission required."},{status:403});
  if(!isSameOrigin(request))return Response.json({success:false,error:"Cross-origin request blocked."},{status:403});
  const id=Number(form.get("id")),restore=op==="restore"||op==="activate";
  const tenant=await tenantForWorkspace(env);
  if(!Number.isSafeInteger(id)||id<1)return Response.json({success:false,error:"Invalid Router ID."},{status:400});
  const target=await db.prepare("SELECT r.id,r.name,r.branch_id,r.pop_id,r.is_active FROM erp_mikrotik_routers r WHERE r.id=? AND EXISTS(SELECT 1 FROM reseller_wallet_installation i WHERE i.singleton=1 AND i.tenant_id=?) AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?)").bind(id,tenant,tenant).first<{id:number;name:string;branch_id:number|null;pop_id:number|null;is_active:number}>();
  if(!target)return Response.json({success:false,error:"Router not found."},{status:404});
  if(!await networkBranchPopAllowed(db,session,target.branch_id,target.pop_id))return Response.json({success:false,error:"Router outside your Branch/POP."},{status:403});
  if(Boolean(target.is_active)===restore)return Response.json({success:true,unchanged:true,message:restore?"Already active.":"Already inactive."});
  if(op==="archive"){
   const packageLink=await db.prepare("SELECT 1 FROM packages WHERE mikrotik_router_id=? LIMIT 1").bind(id).first();
   const deviceLink=await db.prepare("SELECT 1 FROM customer_network_devices WHERE router_id=? AND status!='retired' LIMIT 1").bind(id).first();
   const telemetryLink=await db.prepare("SELECT 1 FROM network_ingest_routers WHERE mikrotik_router_id=? LIMIT 1").bind(id).first();
   if(packageLink||deviceLink||telemetryLink)return Response.json({success:false,error:"Connected Router is protected: customer packages, network devices or HTTPS telemetry still reference it. No mappings were changed."},{status:409,headers:{"Cache-Control":"no-store"}});
  }
  // Only the existing ERP inventory activity flag changes. Keep all endpoints,
  // tokens, profiles, grants, telemetry mappings and saved collection policy.
  const clock=await routerConfigStamp(db);
  const activityAudit=op==="archive"?"mikrotik.router.archived":op==="restore"?"mikrotik.router.restored":restore?"mikrotik.router.activated":"mikrotik.router.deactivated";
  const [changed]=await db.batch([
   db.prepare("UPDATE erp_mikrotik_routers SET is_active=?,updated_at=datetime('now')"+clock.update+" WHERE id=? AND is_active=? AND branch_id IS ? AND pop_id IS ? AND EXISTS(SELECT 1 FROM reseller_wallet_installation i WHERE i.singleton=1 AND i.tenant_id=?) AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=erp_mikrotik_routers.id AND m.tenant_id<>?)"+(op==="archive"?" AND NOT EXISTS(SELECT 1 FROM packages p WHERE p.mikrotik_router_id=erp_mikrotik_routers.id) AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.router_id=erp_mikrotik_routers.id AND d.status!='retired') AND NOT EXISTS(SELECT 1 FROM network_ingest_routers t WHERE t.mikrotik_router_id=erp_mikrotik_routers.id)":""))
    .bind(restore?1:0,...clock.args,id,restore?0:1,target.branch_id,target.pop_id,tenant,tenant),
   db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,?,'network','mikrotik_router',?,? WHERE changes()=1")
    .bind(session.staffId,activityAudit,String(id),JSON.stringify({name:target.name,is_active:restore?1:0,permanent_delete:false}))
  ]);
  if(Number(changed.meta?.changes)!==1)return Response.json({success:false,error:"Router state changed; refresh before retrying."},{status:409});
  return Response.json({success:true,message:restore?"Router activated. Saved collection settings resume.":"Router inactive. ERP polling and auto-sync pause; credentials, profiles and history remain intact.",router_id:id,is_active:restore?1:0},{headers:{"Cache-Control":"no-store"}});
 }
 if(op!=="save-test")return Response.json({success:false,error:"Unsupported operation."},{status:400});
 const quickSetup=form.get("quick_setup")==="1";
 if(quickSetup){
  const allowed=await import("../app/lib/quick-setup.server").then(m=>m.quickSetupOperation(env as AuthEnv,session,"router")).catch(()=>null);
  if(!allowed)return Response.json({success:false,error:"Setup unavailable"},{status:404});
  if(!String(form.get("port")||"").trim())return Response.json({success:false,error:"Enter the configured router API port."},{status:400});
 }
 const name=String(form.get("name")||"").trim().slice(0,80),rawHost=String(form.get("host")||""),username=String(form.get("username")||"").trim().slice(0,128),password=String(form.get("password")||""),port=Number(form.get("port")||8729),timeout=Math.max(5,Math.min(30,Number(form.get("timeoutSeconds")||10))),branchId=Number(form.get("branch_id")||0)||null,popId=Number(form.get("pop_id")||0)||null;
 if(!name||!username||!password||password.length>256||!Number.isInteger(port)||port<1||port>65535||!Number.isInteger(timeout))return Response.json({success:false,error:"Router name, address, username, password, valid port and timeout are required."},{status:400});
 if(branchId&&!await db.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branchId).first())return Response.json({success:false,error:"Select an active branch."},{status:400});
 if(popId&&!await db.prepare("SELECT id FROM pops WHERE id=? AND branch_id IS ?").bind(popId,branchId).first())return Response.json({success:false,error:"Selected POP must belong to the selected branch."},{status:400});
 if(!await networkBranchPopAllowed(db,session,branchId,popId))return Response.json({success:false,error:"Selected Branch/POP is outside your assigned scope."},{status:403});
 let host:string;try{host=validateRouterHost(rawHost);}catch(error){return Response.json({success:false,error:error instanceof Error?error.message:"Invalid router address."},{status:400});}
 const existingRouter=await db.prepare("SELECT id,host,port,username,password_ciphertext,branch_id,pop_id FROM erp_mikrotik_routers WHERE host=? AND port=?").bind(host,port).first<any>();if(existingRouter&&!await networkBranchPopAllowed(db,session,existingRouter.branch_id==null?null:Number(existingRouter.branch_id),existingRouter.pop_id==null?null:Number(existingRouter.pop_id)))return Response.json({success:false,error:"An existing router with this endpoint is outside your assigned Branch/POP scope."},{status:403});
 if(quickSetup&&existingRouter)return Response.json({success:false,error:"Router already registered. Use Router Manager."},{status:409});
 const right=existingRouter?"mikrotik.edit":"mikrotik.add";
 if(!hardwareAllowed(access,right,branchId,popId)||(existingRouter&&!hardwareAllowed(access,right,existingRouter.branch_id,existingRouter.pop_id)))return Response.json({error:"Router outside granted hardware actions"},{status:403});
 let tenant:string,savedEndpoint:Awaited<ReturnType<typeof legacyApiSslSnapshot>>|null;
 try{tenant=await tenantForWorkspace(env);savedEndpoint=existingRouter?await legacyApiSslSnapshot(env,Number(existingRouter.id)):null;}catch{return Response.json({success:false,error:"Router is outside this installation."},{status:403});}
 const fence=savedEndpoint?legacyApiSslFence(savedEndpoint.snapshot):{sql:"1",args:[]};
 try{if(savedEndpoint)await assertLegacyApiSslBinding(env,savedEndpoint.snapshot,host);
 const result=await testRouterApi(host,port,username,password,timeout),secret=(env as Env&{NID_ENCRYPTION_KEY?:string}).NID_ENCRYPTION_KEY,ciphertext=await encryptRouterPassword(password,secret,savedEndpoint?.scope),now=new Date().toISOString(),operation=crypto.randomUUID(),clock=await routerConfigStamp(db,now),receipts=await legacyApiSslReceipts(db,tenant,operation,now,result.version);
 const saveInventory=db.prepare("INSERT INTO erp_mikrotik_routers (name,host,port,username,password_ciphertext,protocol_version,timeout_seconds,routeros_version,board_name,last_test_at,last_test_status,last_test_message,updated_at,branch_id,pop_id"+clock.column+") SELECT ?,?,?,?,?,'v3',?,?,?,?,'connected',?,?,?,?"+clock.value+" WHERE EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?) ON CONFLICT(host,port) DO UPDATE SET name=excluded.name,username=excluded.username,password_ciphertext=excluded.password_ciphertext,protocol_version='v3',timeout_seconds=excluded.timeout_seconds,routeros_version=excluded.routeros_version,board_name=excluded.board_name,last_test_at=excluded.last_test_at,last_test_status='connected',last_test_message=excluded.last_test_message,updated_at=excluded.updated_at,branch_id=excluded.branch_id,pop_id=excluded.pop_id"+clock.fromInsert+" WHERE ?=1 AND erp_mikrotik_routers.branch_id IS ? AND erp_mikrotik_routers.pop_id IS ? AND erp_mikrotik_routers.id IS ? AND erp_mikrotik_routers.username IS ? AND erp_mikrotik_routers.password_ciphertext IS ? AND "+fence.sql).bind(name,host,port,username,ciphertext,timeout,result.version,result.boardName,now,result.version,now,branchId,popId,...clock.args,tenant,existingRouter?1:0,existingRouter?.branch_id??null,existingRouter?.pop_id??null,existingRouter?.id??null,existingRouter?.username??null,existingRouter?.password_ciphertext??null,...fence.args);
 if(existingRouter&&savedEndpoint){const saved=await db.batch([saveInventory,legacyApiSslMetadata(db,savedEndpoint.snapshot,{host,port:String(port),username,cipher:ciphertext,tlsVerify:true},operation),...receipts]);if(!saved[0].meta.changes)return Response.json({error:"Router ownership or credentials changed. Refresh and retry."},{status:409});}
 else {
  const saved=await db.batch([saveInventory,legacyNewApiSslMetadata(db,tenant,{host,port:String(port),username,cipher:ciphertext,tlsVerify:true},operation),db.prepare("INSERT OR IGNORE INTO settings(key,value) SELECT ?||id,? FROM erp_mikrotik_routers WHERE host=? AND port=? AND changes()=1")
   .bind(collectionKeyPrefix+"inventory.",JSON.stringify(collectionFromForm(form)),host,port),...receipts]);
  if(!saved[0].meta.changes)return Response.json({error:"Another request registered this router. Refresh and retry."},{status:409});
 }

 return Response.json({success:true,message:"Connected and saved. RouterOS "+result.version+" ("+result.boardName+")."});}catch(error){return Response.json({success:false,error:error instanceof Error?error.message:"Router API connection failed."},{status:400});}
}
async function handleNetworkDevices(request:Request,env:Env,session:StaffSession):Promise<Response>{
 const db=env.DB,access=await hardwareAccess(db,session);
 if(request.method==="POST"&&!isSameOrigin(request))return Response.json({error:"Invalid origin"},{status:403});
 if(request.method==="GET"){const rows=await db.prepare("SELECT d.id,d.device_type,d.name,d.vendor,d.model,d.management_host,d.management_port,d.pon_port_count,d.branch_id,d.pop_id,d.serial_number,d.notes,d.last_seen,CASE WHEN lower(d.status) IN ('online','offline') AND (d.last_seen IS NULL OR d.last_seen<datetime('now','-5 minutes')) THEN 'unknown' ELSE d.status END AS status,d.created_at,b.name AS branch_name,p.name AS pop_name FROM network_devices d LEFT JOIN branches b ON b.id=d.branch_id LEFT JOIN pops p ON p.id=d.pop_id WHERE lower(coalesce(d.status,''))!='archived' ORDER BY d.device_type,d.name").all<any>();const visible:any[]=[];for(const d of rows.results||[]){const key=d.device_type==="olt"?"network.olt.view":"network.switch.view";const right=deviceRight(d.device_type,"view");if(right&&(networkIsAdmin(session)||hasPermission(session,key))&&hardwareAllowed(access,right,d.branch_id,d.pop_id))visible.push({...d,can_edit:hardwareAllowed(access,deviceRight(d.device_type,"edit")!,d.branch_id,d.pop_id)});}return Response.json({success:true,data:visible},{headers:{"Cache-Control":"no-store"}});}
 if(request.method!=="POST")return Response.json({success:false,error:"Method not allowed."},{status:405});
 const f=await request.formData(),op=String(f.get("op")||""),id=Number(f.get("id")||0);
 if(op==="delete"){if(!Number.isSafeInteger(id)||id<1)return Response.json({success:false,error:"Invalid device."},{status:400});const target=await db.prepare("SELECT device_type,branch_id,pop_id FROM network_devices WHERE id=?").bind(id).first<any>();if(!target)return Response.json({success:false,error:"Device not found."},{status:404});const key=target.device_type==="olt"?"network.olt.manage":"network.switch.manage";const edit=deviceRight(target.device_type,"edit");if(!edit||!hardwareAllowed(access,edit,target.branch_id,target.pop_id))return Response.json({error:"Device edit denied"},{status:403});if(!networkIsAdmin(session)&&!hasPermission(session,key))return Response.json({success:false,error:"Device-category manage permission required."},{status:403});if(!await networkBranchPopAllowed(db,session,target.branch_id==null?null:Number(target.branch_id),target.pop_id==null?null:Number(target.pop_id)))return Response.json({success:false,error:"Device is outside your assigned Branch/POP scope."},{status:403});await db.batch([
 db.prepare("UPDATE network_devices SET status='archived',updated_at=datetime('now') WHERE id=?").bind(id),
 db.prepare("INSERT INTO network_device_activity_audit(device_id,actor_staff_id,action) VALUES(?,?,'archived')").bind(id,session.staffId)
]);return Response.json({success:true,message:"Device archived, not physically deleted."});}
 if(op!=="save")return Response.json({success:false,error:"Unsupported operation."},{status:400});
 const type=String(f.get("device_type")||"").toLowerCase(),name=String(f.get("name")||"").trim().slice(0,100),vendor=String(f.get("vendor")||"").trim().slice(0,80),model=String(f.get("model")||"").trim().slice(0,100),host=String(f.get("management_host")||"").trim().slice(0,253),port=Number(f.get("management_port")||0)||null,ponPortCount=Number(f.get("pon_port_count")||0)||0,serial=String(f.get("serial_number")||"").trim().slice(0,100),notes=String(f.get("notes")||"").trim().slice(0,500),branchId=Number(f.get("branch_id")||0)||null,popId=Number(f.get("pop_id")||0)||null;
 if(!["olt","switch"].includes(type)||!name)return Response.json({success:false,error:"Choose OLT or Switch and enter a device name."},{status:400});
 if(!hardwareAllowed(access,deviceRight(type,id?"edit":"add")!,branchId,popId))return Response.json({error:"Hardware permission denied"},{status:403});
 const managePermission=type==="olt"?"network.olt.manage":"network.switch.manage";if(!networkIsAdmin(session)&&!hasPermission(session,managePermission))return Response.json({success:false,error:"Device-category manage permission required."},{status:403});
 if(id){const existingDevice=await db.prepare("SELECT device_type,branch_id,pop_id FROM network_devices WHERE id=?").bind(id).first<any>();if(!existingDevice)return Response.json({success:false,error:"Device not found."},{status:404});if(existingDevice.device_type!==type||!hardwareAllowed(access,deviceRight(type,"edit")!,existingDevice.branch_id,existingDevice.pop_id))return Response.json({error:"Device edit denied"},{status:403});const oldManage=existingDevice.device_type==="olt"?"network.olt.manage":"network.switch.manage";if(!networkIsAdmin(session)&&!hasPermission(session,oldManage))return Response.json({success:false,error:"You cannot move or edit a device outside your category permission."},{status:403});if(!await networkBranchPopAllowed(db,session,existingDevice.branch_id==null?null:Number(existingDevice.branch_id),existingDevice.pop_id==null?null:Number(existingDevice.pop_id)))return Response.json({success:false,error:"Existing device is outside your assigned Branch/POP scope."},{status:403});}
 if(!await networkBranchPopAllowed(db,session,branchId,popId))return Response.json({success:false,error:"Selected Branch/POP is outside your assigned scope."},{status:403});
 if(port!==null&&(!Number.isInteger(port)||port<1||port>65535))return Response.json({success:false,error:"Invalid management port."},{status:400});
 if(!Number.isInteger(ponPortCount)||ponPortCount<0||ponPortCount>512||(type==="switch"&&ponPortCount!==0))return Response.json({success:false,error:"PON port count must be 0–512 for an OLT and 0 for a Switch."},{status:400});
 if(branchId&&!await db.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branchId).first())return Response.json({success:false,error:"Select an active branch."},{status:400});
 if(popId&&!await db.prepare("SELECT id FROM pops WHERE id=? AND branch_id IS ?").bind(popId,branchId).first())return Response.json({success:false,error:"Selected POP must belong to the selected branch."},{status:400});
 if(id)await db.prepare("UPDATE network_devices SET device_type=?,name=?,vendor=?,model=?,management_host=?,management_port=?,pon_port_count=?,branch_id=?,pop_id=?,serial_number=?,notes=?,updated_at=datetime('now') WHERE id=?").bind(type,name,vendor||null,model||null,host||null,port,ponPortCount,branchId,popId,serial||null,notes||null,id).run();
 else await db.prepare("INSERT INTO network_devices(type,device_type,name,brand,vendor,model,ip_address,management_host,management_port,pon_port_count,branch_id,pop_id,serial_number,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(type,type,name,vendor||null,vendor||null,model||null,host||null,host||null,port,ponPortCount,branchId,popId,serial||null,notes||null).run();
 return Response.json({success:true,message:"Device inventory saved. Live polling requires a vendor-specific connector."});
}
// Keep a missing migration local to the affected route and never replay a write.
function schemaGuard<Args extends unknown[],Result>(handler:(...args:Args)=>Result,route:string){
 return async (...args:Args)=>{
  try{return await handler(...args);}
  catch(error){
   const missing=String(error).match(/no such (table|column): ([a-z0-9_.]+)/i);
   if(!missing)throw error;
   console.error("route_schema_unavailable",{route,kind:missing[1],object:missing[2]});
   throw new Response("This module requires a database update.",{status:503,headers:{"Cache-Control":"no-store"}});
  }
 };
}
async function loadRoutes(){
 const build=await import("virtual:react-router/server-build") as import("react-router").ServerBuild;
 const routes={...build.routes};
 for(const [id,route] of Object.entries(routes)){
  if(!route)continue;
  const mod=route.module;
  const loader=mod.loader;
  routes[id]={...route,module:{...mod,...(loader?{loader:schemaGuard((...args:Parameters<typeof loader>)=>{
   const {request,context}=args[0];
   const original=(context as {verificationRequest?:Request}).verificationRequest;
   if(original)shareStaffVerification(original,request);
   return loader(...args);
  },id)}:{}),...(mod.action?{action:schemaGuard(mod.action,id)}:{})}};
 }
 return {...build,routes};
}
let routeBuild:ReturnType<typeof loadRoutes>|undefined;
const requestHandler = createRequestHandler(
  () => routeBuild??=loadRoutes().catch(error=>{routeBuild=undefined;throw error;}),
  import.meta.env.MODE,
);

function securityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  if (!headers.has("Referrer-Policy")) headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(self), microphone=(), geolocation=(self)");
  headers.set("Cache-Control", "no-store");
  // Release evidence: immutable GitHub commit on the custom domain; never expose tokens.
  const releaseSha = import.meta.env.VITE_JUPITERBD_RELEASE_SHA || "";
  if (/^[0-9a-f]{40}$/i.test(releaseSha)) headers.set("X-Jupiter-Release-SHA", releaseSha);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// React Router requests page loaders and actions through the same URL with a
// .data suffix. Keep the original request for dispatch and use the document
// URL for authorization. Raw API endpoints retain their own dispatch rules.
function documentPath(path: string): string {
  if (path === "/_root.data") return "/";
  return !path.startsWith("/api/") && path.endsWith(".data") ? path.slice(0, -5) : path;
}

function signInRedirect(request: Request, location: "/login" | "/client/login", singleFetch: boolean): Response {
  if (singleFetch) {
    return securityHeaders(new Response(null, { status: 204, headers: {
      "X-Remix-Redirect": location, "X-Remix-Status": "302", "X-Remix-Reload-Document": "true",
    } }));
  }
  return securityHeaders(Response.redirect(new URL(location, request.url), 302));
}

function requiredPermission(path: string, method: string): string | null {
  const cachePath=path.replace(/\.data$/,"");
  const cacheRead=method==="GET"||method==="HEAD";
  if(cachePath==="/network/cache-server"||cachePath==="/api/cache/stats")return "cache.server.view";
  if(cachePath==="/settings/cache-server")return "cache.server.manage";
  if(cachePath==="/settings/cache-licenses"||cachePath==="/api/superadmin/cache-licenses")return "cache.server.license";
  if(cachePath==="/settings/cache-enrollment"||cachePath==="/api/superadmin/cache-enrollment"||/^\/api\/cache\/download\/(windows|ubuntu)$/.test(cachePath))return "cache.server.license";
  if(cachePath==="/api/cache/nodes"||cachePath==="/api/cache/rules")return cacheRead?"cache.server.view":"cache.server.manage";
  if(cachePath==="/api/cache/router-script")return "cache.server.manage";
  if(cachePath==="/api/cache/storage")return "cache.server.manage";
  if(cachePath==="/api/cache/client-bypass")return "cache.server.bypass";
  if(path.replace(/\.data$/,"")==="/settings/ai-command-center")return "ai.command.view";
  if(path==="/api/ai-command/settings"||path==="/api/ai-command/providers"||path==="/api/ai-command/storage")return method==="GET"||method==="HEAD"?"ai.command.view":"ai.command.configure";
  if(path==="/api/ai-command/chat")return "ai.command.operate";
  if(path==="/api/ai-command/history")return "ai.command.history";
  if(path==="/api/ai-command/memory")return method==="GET"||method==="HEAD"?"ai.command.view":"ai.command.operate";
  if(path==="/api/ai-command/release")return "ai.command.release";
  if(path==="/api/system/module-health")return "roles.manage";
  if(path==="/network/olt-switch"||path==="/network/olt-switch.data"||/^\/api\/olt-switches(?:\/|$)/.test(path))return null; // Route enforces category and location-specific hardware grants.
  if (path === "/network/nms" || path === "/network/ftth-gis") return "network.nms.view";
  if (path === "/network/optical-distribution" || /^\/api\/optical(?:\/|$)/.test(path)) return method === "GET" || method === "HEAD" ? "network.nms.view" : "network.nms.topology.manage";
  if (path === "/settings/optical-distribution") return method === "GET" || method === "HEAD" ? "network.nms.view" : "network.nms.topology.manage";
  if (path === "/api/nms" || path === "/api/nms/ingest" || path === "/api/nms/agent-config") return null;
  if (path === "/backup-settings" || path === "/api/backup-settings") return method === "GET" || method === "HEAD" ? "backup.view" : "backup.manage";
  if (path === "/api/backup-preflight") return "backup.view";
  if (path === "/" || path === "/api/dashboard" || path === "/api/dashboard-layout") return "dashboard.view";
  if (path === "/reports/btrc-export") return null; // Existing report loaders enforce their own export permissions.
  if (path === "/reports/btrc-dis") return "btrc.dis.view";
  if (path === "/reports/btrc-client-detail" || path === "/reports/btrc-client-detail.csv") return "btrc.dis.view";
  if (path === "/reports/btrc-upstream") return method === "GET" || method === "HEAD" ? "btrc.upstream.view" : "btrc.upstream.manage";
  if (path === "/reports/btrc-traffic-graph") return "btrc.traffic_graph.view";
  if (path === "/network/accounting" || path === "/api/network-accounting") return "btrc.accounting.view";
  if (path === "/reports/btrc-ip-log" || path === "/reports/btrc-ip-log.data" || path === "/reports/btrc-ip-log.csv" || path === "/reports/btrc-ip-log.xlsx" || path === "/reports/btrc-ip-log.print") return "btrc.accounting.view";
  if (path === "/btrc/settings" || path === "/api/btrc-accounting-settings") return "btrc.accounting.manage";
  const staffPage=path.replace(/\.data$/,"");
  if(staffPage==="/customers/scheduler")return method==="GET"||method==="HEAD"?"customers.view":"customers.update";
  if(staffPage==="/customers/turbo-boost")return method==="GET"||method==="HEAD"?"customers.view":"customers.update";
  if(staffPage==="/customer-retention")return "customers.retention.manage";
  if(staffPage==="/api/sms-send")return method==="GET"||method==="HEAD"?"customers.view":"billing.create_invoice";
  if(staffPage==="/api/billing-notifications")return "billing.create_invoice";
  if(staffPage==="/settings/nocode-studio")return method==="GET"||method==="HEAD"?null:"ui.customize";
  if(staffPage==="/settings/customizer" || path==="/api/ui-settings" || path==="/api/ui-settings/roles")return "ui.customize";
  if(path==="/api/ui-settings/assets")return "ui.brand.assets";
  if(staffPage==="/settings/invoice-brand") return "settings.invoice_brand.manage";
  if(staffPage==="/settings/billing-grace") return "settings.billing_grace.manage";
  if(/^\/settings\/list-layout\/(clients|billing)$/.test(staffPage))return "settings.list_layout.manage";
  if(/^\/customers\/\d+\/billing-date\/expiry$/.test(staffPage))return "customers.expiry.extend";
  if(/^\/customers\/\d+\/billing-date\/grace$/.test(staffPage))return "customers.grace.manage";
  if(/^\/customers\/\d+\/billing-date\/settings$/.test(staffPage))return "customers.view";
  if(staffPage==="/customers/requests")return null; // The route enforces create, view and assignment independently.
  if (path === "/api/erp-appearance") return "settings.appearance.manage";
  if (staffAdminRoutes.has(path)) return "roles.manage";
  if (path === "/staff-permissions") return "roles.manage";
  if (path === "/api/hrm/devices" || path === "/api/hrm/adapters") return method === "GET" || method === "HEAD" ? "hrm.devices.view" : "hrm.devices.manage";
  if (path === "/modules/hrm-attendance-devices") return "hrm.devices.view";
  if (path === "/api/hrm/payroll") return method === "GET" || method === "HEAD" ? "hrm.payroll.view" : "hrm.payroll.generate";
  if (path === "/api/hrm/payroll-advances") return method==="GET"||method==="HEAD" ? "hrm.payroll.advance.view" : null; // Per-operation independent permissions, tenant and scope enforced by the handler.
  if (path === "/api/hrm/payroll-payments") return method==="GET"||method==="HEAD" ? "hrm.payroll.payment.view" : "hrm.payroll.payment.record";
  if (path === "/modules/hrm-payroll-payments") return "hrm.payroll.payment.view";
  if (path === "/modules/hrm-final-settlements" || path === "/api/hrm/final-settlements")
    return method==="GET"||method==="HEAD" ? "hrm.settlement.view" : "hrm.settlement.prepare";
  if (path === "/modules/hrm-my-payslips" || /^\/modules\/hrm-payslip\/\d+$/.test(path)) return "hrm.payroll.payslip.self";
  if (path === "/api/hrm/attendance" || path === "/api/hrm/my-overview" || path === "/modules/hrm-my-attendance") return "hrm.attendance.self";
  if (path === "/modules/events" || path === "/api/hrm/calendar") return method==="GET"||method==="HEAD" ? "hrm.calendar.view" : "hrm.calendar.manage";
  if (path === "/api/hrm/device-enrollment" || path === "/modules/hrm-device-enrollment") return "hrm.devices.enroll";
  if (path === "/api/hrm/events" || path === "/modules/hrm-attendance-history" || /^\/api\/hrm\/selfie\/\d+$/.test(path)) return "hrm.view";
  if (path === "/api/hrm/staff" || path === "/modules/hrm-staff") return "hrm.view";
  if (path === "/api/hrm/legacy-employee-imports") return method === "GET" || method === "HEAD" ? "hrm.staff.import.view" : "hrm.staff.import.manage";
  if (path === "/api/hrm/staff-onboarding" || path === "/api/hrm/staff-documents" || /^\/api\/hrm\/staff-documents?\/\d+$/.test(path)) return null; // Per-API RBAC and Branch/POP ownership enforced inside authenticated routes
  if (path === "/api/hrm/staff-lifecycle") return method==="GET"||method==="HEAD" ? "hrm.staff.lifecycle.view" : "hrm.staff.lifecycle.manage"; // HRM API checks Branch/POP and salary permissions
  // Per-staff and Branch/POP controls are enforced inside HRM APIs.
  if (path === "/api/hrm/attendance-report" || path === "/api/hrm/employee-tracking" || path === "/modules/hrm-attendance-report") return "hrm.attendance.report";
  if (path === "/api/hrm/payroll-rules") return method === "GET" || method === "HEAD" ? "hrm.payroll.view" : "hrm.payroll.rules.manage";
  if (path === "/api/hrm/weekly-offs") return null; // endpoint independently enforces HR scope and manage/view RBAC
  if (path === "/modules/hrm-weekly-offs") return "hrm.weekly_off.view";
  if (path === "/api/hrm/locations") return method === "GET" || method === "HEAD" ? "hrm.attendance.self" : "hrm.attendance.locations.manage";
  if (path === "/modules/hrm-locations") return "hrm.attendance.locations.manage";
  // Leave API supports self-service and HR manager review; handler checks ownership and role.
  if (path === "/api/hrm/leave" || path === "/modules/leave") return "hrm.view";
  if (path === "/api/billing-runs" || path === "/api/monthly-billing-settings") return method === "GET" || method === "HEAD" ? "billing.view" : "billing.create_invoice";
  if (path === "/api/hrm/payroll/approve") return "hrm.payroll.approve";
  if (path.startsWith("/modules/staff") || path.startsWith("/modules/hr-payroll")) return "hrm.view";
  if (path === "/api/client-portal/credentials" || path === "/api/client-portal/sections") return "customers.portal.manage";
  if (path === "/api/ip-management" || path === "/api/ip-management/allocations") return method === "GET" || method === "HEAD" ? "network.view" : "network.manage";
  if (path === "/api/network-ingest/status" || path === "/api/network-monitoring") return null;
  // Graph API enforces per-category view permission and branch/POP scope itself.
  if (path === "/network/traffic-graphs" || path === "/api/network-traffic-graphs") return null;
  if (path === "/api/network-ingest/ping-targets") return method === "GET" || method === "HEAD" ? "network.mikrotik.view" : "network.mikrotik.manage";
  if (path === "/api/network-ingest/routers" || path === "/api/network-ingest/credentials") return "network.mikrotik.manage";
  if (path === "/api/mikrotik/tunnel" || path === "/api/mikrotik/collection" || path === "/api/mikrotik/connection-modes") return method === "GET" || method === "HEAD" ? "network.mikrotik.view" : "network.mikrotik.manage";
  if (path === "/api/mikrotik/pppoe-agents") return method === "GET" || method === "HEAD" ? "network.mikrotik.view" : "network.mikrotik.manage";
  if (path === "/api/mikrotik/agent/admin") return "network.mikrotik.manage";
  if (path === "/api/mikrotik/sync-selected-clients") return "network.mikrotik.manage";
  if (path === "/api/mikrotik/ppp-profiles") return "network.mikrotik.view";
  if ((path === "/modules/mikrotik/telemetry/setup" || path === "/modules/mikrotik/telemetry/live") && (method === "GET" || method === "HEAD")) return "network.mikrotik.view";
  if (path === "/modules/mikrotik" || path === "/api/mikrotik/routers" || path === "/api/mikrotik/interfaces") return method === "GET" || method === "HEAD" ? "network.mikrotik.view" : "network.mikrotik.manage";
  if (path === "/modules/olts") return "network.devices.view";
  if (path === "/api/network/devices") return method === "GET" || method === "HEAD" ? "network.devices.view" : "network.devices.manage";
  if (path === "/api/network-ingest/credentials") return "network.mikrotik.manage";
  if (path === "/api/mikrotik/ppp-profiles" || path === "/api/mikrotik/routers" || path === "/api/mikrotik/interfaces" || path === "/api/network/devices") return method === "GET" || method === "HEAD" ? "network.view" : "network.manage";
  if (path === "/billing/payment-settlements") return method === "GET" || method === "HEAD" ? "payments.settlement.view" : "billing.collect";
  if (path === "/settings/disaster-recovery") return "backup.view";
  if (path === "/finance/journal") return "finance.journal.manage";
  if (path === "/settings/attendance-shifts") return "hrm.devices.manage";
  if (path === "/inventory/pos") return "inventory.pos.manage";
  if (path === "/finance/reseller-wallets") return "payments.settlement.settings";
  // Each page also limits rows to the staff member's own Branch/POP.
  if (staffPage === "/branches") return method === "GET" || method === "HEAD" ? "branches.view" : "branches.manage";
  if (staffPage === "/pop/customers" || staffPage === "/pop/bandwidth") return "customers.view";
  if (staffPage === "/pop/transfers") return method === "GET" || method === "HEAD" ? "customers.view" : "customers.update";
  if (staffPage === "/pop/wallets" || staffPage === "/pop/sms") return "payments.branch_ledger.view";
  if (staffPage === "/pop/renewals") return "customers.expiry.extend";
  if (staffPage.startsWith("/pop/")) return "branches.manage";
  if (path === "/settings/upstream-failover") return "network.nms.devices.manage";
  if (path === "/settings/mobile-presentation") return "ui.brand.assets";
  if (path === "/settings/expired-access") return "payments.settlement.settings";
  if (path === "/payments") return method === "GET" || method === "HEAD" ? "payments.settlement.view" : "payments.settlement.settings";
  if (path === "/settings/payments") return method === "GET" || method === "HEAD" ? "payments.settlement.view" : "payments.settlement.settings";
  if (path === "/api/payments/cancel") return "payments.refund";
  if (path === "/payments/approvals" || path === "/api/payments/approvals") return "payments.approve";
  if (path === "/payments/transfers") return "payments.view";
  if (path === "/finance-controls") return "dashboard.view";
  if (path === "/api/payment-transfers") return method === "GET" || method === "HEAD" ? "payments.view" : "payments.transfer.request";
  if (path === "/api/payment-transfers/approvals") return "payments.transfer.approve";
  if (path === "/api/finance-accounts") return method === "GET" || method === "HEAD" ? "payments.ledger.view" : "payments.accounts.manage";
  if (path === "/api/finance-ledger") return "payments.ledger.view";
  if (path === "/api/record-deletion-requests") return "records.delete.request";
  if (path === "/api/record-deletion-approvals") return "records.delete.approve";
  // Ticket reads enforce customer Branch/POP scope in the route. Other ticket
  // methods retain the default administrator-only Worker boundary.
  if (path === "/api/tickets" && (method === "GET" || method === "HEAD")) return "customers.view";
  if (path === "/api/client-remote-ip" && method === "GET") return "customers.view";
  if (path.startsWith("/api/customer-documents/")) return "customers.view";
  if (staffPage === "/customers/bulk-import" || staffPage === "/api/customers-bulk-preview") return "customers.create";
  if (path.startsWith("/customers") || path === "/api/customers") {
    if (path === "/customers/new") return "customers.create";
    if (/^\/customers\/\d+\/edit$/.test(path)) return "customers.update";
    if (method === "DELETE") return "customers.delete";
    if (method !== "GET" && method !== "HEAD") {
      if (path === "/api/customers") return "customers.create";
      return null;
    }
    return "customers.view";
  }
  if (path.startsWith("/billing") || path === "/api/invoices") {
    if (method === "DELETE" || /\/(delete|cancel)(\/|$)/i.test(path)) return "billing.delete_invoice";
    if (method !== "GET" && method !== "HEAD") {
      if (path === "/api/invoices") return method === "PATCH" ? "billing.update_invoice" : "billing.create_invoice";
      return "billing.update_invoice";
    }
    return "billing.view";
  }
  if (path === "/api/payments") return method === "GET" || method === "HEAD" ? "payments.view" : "payments.create";
  if (path === "/network" || path.startsWith("/network/") || path.startsWith("/api/network-") ||
      path.startsWith("/api/map-devices") || path.startsWith("/api/map-fiber") ||
      path.startsWith("/api/map-coverage") || path.startsWith("/api/map-customers") ||
      path.startsWith("/api/olt-")) return "network.view";
  if (path.startsWith("/configuration")) return "roles.manage";
  return null;
}

const staffAdminRoutes=new Set(["/api/staff/roles","/api/roles/permissions","/api/hrm/staff-permissions","/api/hrm/staff-account","/api/hrm/staff-activity"]);

type InvoiceNoticeRow = {
  id:number; invoice_id:number; channel:"sms"|"email"; attempts:number; status:string; updated_at:string;
  customer_name:string; phone:string|null; email:string|null;
  invoice_number:string; amount:number; due_date:string|null;
};

async function dispatchInvoiceNotificationQueue(env:Env, limit=25):Promise<void> {
  const deploymentLiveSetting=(env as Env & {SMS_VAULT_LIVE_ENABLED?:string}).SMS_VAULT_LIVE_ENABLED;
  const db=env.DB;
  const emailEnv=env as Env & {BILLING_EMAIL_ENABLED?:string;BILLING_EMAIL_RESEND_KEY?:string;BILLING_EMAIL_FROM?:string;BILLING_EMAIL_START_AT?:string;BILLING_EMAIL_DAILY_CAP?:string;BILLING_EMAIL_CONSENT_KEY?:string};
  const legacyEmail=[emailEnv.BILLING_EMAIL_ENABLED,emailEnv.BILLING_EMAIL_RESEND_KEY,emailEnv.BILLING_EMAIL_FROM,emailEnv.BILLING_EMAIL_START_AT,emailEnv.BILLING_EMAIL_DAILY_CAP,emailEnv.BILLING_EMAIL_CONSENT_KEY].every(value=>value===undefined);
  const {results}=await db.prepare(`
    SELECT q.id,q.invoice_id,q.channel,q.attempts,q.status,q.updated_at,c.name customer_name,COALESCE(NULLIF(trim(c.phone),''),NULLIF(trim(c.mobile_number),'')) phone,NULLIF(trim(c.email),'') email,
      i.invoice_number,i.amount,i.due_date
    FROM invoice_notification_queue q
    JOIN invoices i ON i.id=q.invoice_id
    JOIN customers c ON c.id=i.customer_id
    WHERE ((q.status IN ('queued','failed') AND (q.next_attempt_at IS NULL OR q.next_attempt_at<=datetime('now')) AND q.attempts<4)
       OR (q.status='sending' AND q.updated_at<datetime('now','-30 minutes')))
      AND (q.channel<>'sms' OR (?=1 AND EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')))
      AND (q.channel<>'email' OR ?=1)
    ORDER BY q.id LIMIT ?
  `).bind(smsVaultLiveLocked(deploymentLiveSetting)?0:1,legacyEmail?1:0,limit).all<InvoiceNoticeRow>();

  const tenant=results.some(row=>row.channel==="sms")?await installationTenant(env).catch(()=>null):null;
  for(const row of results||[]) {
    if(row.channel==="sms"&&!tenant)continue;
    const claim=await db.prepare(`UPDATE invoice_notification_queue SET status='sending',attempts=attempts+1,updated_at=datetime('now') WHERE id=? AND status=? AND attempts=? AND updated_at=? AND (channel<>'sms' OR EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')) AND ((status IN ('queued','failed') AND (next_attempt_at IS NULL OR next_attempt_at<=datetime('now')) AND attempts<4) OR (status='sending' AND updated_at<datetime('now','-30 minutes')))`)
      .bind(row.id,row.status,row.attempts,row.updated_at).run();
    if(Number(claim.meta?.changes||0)!==1)continue;
    const attempts=Number(row.attempts||0)+1;
    let result:{success:boolean;skipped?:boolean;error?:string};
    // Never default a portable tenant's customer link to another ISP.
    let portalUrl = "";
    try {
      const configured = new URL(((env as Env&{PUBLIC_APP_URL?:string}).PUBLIC_APP_URL||"").trim());
      if(configured.protocol==="https:"&&!configured.username&&!configured.password)portalUrl=new URL("/client/login",configured).href;
    } catch {/* Omit an unavailable public link. */}
    try {
      if(row.channel==="sms") {
        const message=`Monthly invoice ${row.invoice_number} for BDT ${Number(row.amount).toFixed(2)} is ready. Due ${row.due_date||"as shown in your account"}.${portalUrl?" Sign in: "+portalUrl:""}`;
        // An abandoned claim might already have reached the provider.
        if(row.status==="sending") result={success:false,error:"Gateway acceptance unconfirmed"};
        else {
          const {queuedBody}=await import("../src/core/noticeDispatch.server");
          const body=await queuedBody(env,"MONTHLY_BILL_QUEUED",row.id,row.phone);
          if(body===null){
            // No submission. Restore the original claim without consuming an attempt.
            // Let other recipients and email advance past rows blocked by template policy.
            await db.prepare(`UPDATE invoice_notification_queue SET status=?,attempts=?,updated_at=?,
              next_attempt_at=datetime('now','+1 hour') WHERE id=? AND channel='sms' AND status='sending' AND attempts=?`)
              .bind(row.status,row.attempts,row.updated_at,row.id,attempts).run();
            continue;
          }
          result=!await isSmsModuleEnabled(db)?{success:false,skipped:true}:
            row.phone?await sendSms(db,row.phone,body??message,"invoice:"+row.id,
              {deploymentLiveSetting,...(body===undefined?{}:{manual:true,vaultPresent:true})}):
            {success:false,error:"Customer phone missing"};
        }
      } else {
        result=row.email?await sendMonthlyBillingEmail(env as Env&{RESEND_API_KEY?:string;INVOICE_FROM_EMAIL?:string;INVOICE_FROM_NAME?:string;PUBLIC_APP_URL?:string},{to:row.email,customerName:row.customer_name,invoiceNumber:row.invoice_number,amount:Number(row.amount),dueDate:row.due_date||null}):{success:false,error:"Customer email missing"};
      }
    } catch(error) {
      result={success:false,error:error instanceof Error?error.message:"Notification provider request failed"};
    }
    if(result.skipped) {
      // An OFF race after claim must not log a provider error or spend a retry.
      await db.prepare("UPDATE invoice_notification_queue SET status=?,attempts=?,updated_at=? WHERE id=? AND status='sending' AND attempts=?")
        .bind(row.status,row.attempts,row.updated_at,row.id,attempts).run();
      continue;
    }
    const notConfigured=result.error?.toLowerCase().includes("not configured")===true;
    const status=result.success?"sent":notConfigured?"not_configured":"failed";
    const retryHours=[1,6,24][Math.min(attempts-1,2)];
    const problem=row.channel==="sms"&&!result.success?smsFailure(result.error):null;
    const terminal=!!problem&&(problem!=="temporary"||attempts>=4);
    const retryAt=status==="failed"&&!terminal&&attempts<4?new Date(Date.now()+retryHours*3600000).toISOString().slice(0,19).replace("T"," "):null;
    await db.batch([
      db.prepare("INSERT INTO invoice_notifications(invoice_id,channel,recipient,status,detail) VALUES(?,?,?,?,?)")
        .bind(row.invoice_id,row.channel,row.channel==="sms"?(row.phone||"missing"):(row.email||"missing"),status,result.error||null),
      db.prepare("UPDATE invoice_notification_queue SET status=?,last_error=?,next_attempt_at=?,updated_at=datetime('now'),attempts=? WHERE id=? AND status='sending' AND attempts=?")
        .bind(status,result.error||null,retryAt,terminal?4:attempts,row.id,attempts),
      ...(tenant&&row.channel==="sms"&&(terminal||result.success)?[invoiceOutcome(db,tenant,row,attempts,problem)]:[])
    ]);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    let paymentAuthorizationAudit:((staffId:number)=>Promise<void>)|undefined;
    try{
    const licenseResponse=await commercialGate(env,request,ctx);
    if(licenseResponse)return securityHeaders(licenseResponse);
    const gate=await installationGate(env,url.origin);
    if(gate)return securityHeaders(gate);
    const page = documentPath(path);
    if((env as MonitoringEnvironment).ISP_PRODUCT_MODE==="monitoring"){
      const productResponse=await monitoringGate(env as MonitoringEnvironment,request,page);
      if(productResponse)return securityHeaders(productResponse);
    }
    const moduleResponse=await moduleGate(env,path);
    if(moduleResponse)return securityHeaders(moduleResponse);
    const transfer=await import("../app/lib/transfer-access.server").then(m=>m.transferRequest(env,request));
    if(transfer)return securityHeaders(transfer);
    const inventoryVerification=(page.startsWith("/verify/") || page.startsWith("/inventory/verify/"));
    if(inventoryVerification&&request.method!=="GET"&&request.method!=="HEAD")return securityHeaders(new Response(null,{status:405,headers:{Allow:"GET, HEAD","Referrer-Policy":"no-referrer"}}));
    if(path==="/bkash-v2-checkout"&&["GET","HEAD"].includes(request.method))return securityHeaders(Response.redirect(new URL("/client/pay/bkash-v2",url.origin),302));
    if(path==="/api/payments/integration/ping") {
      const {integrationPing}=await import("../app/lib/payment-integration-keys.server");
      return securityHeaders(await integrationPing(env,request));
    }
    // JOSLink only: signed instructions from the Master System Hub; 404 when unset.
    if(path==="/api/joslink-control"){
      const {handleControl}=await import("../app/lib/isp-packages/registry.server");
      return securityHeaders(await handleControl(request,env as Env&import("../app/lib/isp-packages/registry.server").RegistryEnv));
    }
    if(path==="/api/security-audit-monitor/github-webhook"){
      return securityHeaders(await import("../app/lib/security-audit-monitor.server").then(m=>m.securityAuditGithubWebhook(env,request)));
    }
    if(path==="/api/webhooks/bkash-merchant") {
      const {merchantWebhook}=await import("../app/lib/payments-suite-webhook.server");
      return securityHeaders(await merchantWebhook(env,request));
    }
    if(path==="/api/payments-suite/proxy-heartbeat") {
      const {proxyHeartbeat}=await import("../app/lib/payments-suite-proxy.server");
      return securityHeaders(await proxyHeartbeat(env,request));
    }
    const paymentProxyInstaller=path.match(/^\/api\/proxy-installer\/([a-f0-9-]{36})$/);
    if(paymentProxyInstaller){
      const {proxyInstaller}=await import("../app/lib/payments-suite-proxy.server");
      return securityHeaders(await proxyInstaller(env,request,paymentProxyInstaller[1]));
    }
    // The new v1.4 ingress independently checks exact origin, encrypted merchant
    // credentials and verified settlement; do not bypass existing route guards.
    if (path === "/api/queryBill" || path === "/api/payBill" || path === "/api/searchTransaction") {
      const {handleBkashPaybillV14}=await import("../app/lib/bkash-paybill-v14.server");
      return securityHeaders(await handleBkashPaybillV14(env,request));
    }
    // Isolated V2 ingress; the adapter authenticates each operation itself.
    if (/^\/api\/payments\/bkash-v2\/(?:[a-z-]+|callback\/[a-f0-9]{64})$/.test(path)) {
      const {handleBkashV2Request}=await import("../app/lib/bkash-v2.server");
      return securityHeaders(await handleBkashV2Request(env,request));
    }
    if (path === "/__manifest") {
      // Older open tabs still ask for lazy route patches after a deployment.
      // Tell their router to load the current document and its bundled manifest.
      const response = request.method === "GET" || request.method === "HEAD"
        ? new Response(null, { status: 204, headers: { "X-Remix-Reload-Document": "true" } })
        : new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
      return securityHeaders(response);
    }
    if (path === "/mobile-app/android.apk") {
      const {serveAndroidDownload}=await import("../app/lib/android-download.server");
      return securityHeaders(await serveAndroidDownload(env,request));
    }
    if(page==="/client/login"&&(request.method==="GET"||request.method==="HEAD")){
      return signInRedirect(request,"/login",page!==path);
    }
    // Both heartbeat actions authenticate and renew only the caller’s own session.
    // Only the exact POST evidence resource route has independent device authentication.
    const publicPaths = new Set([...(path==="/api/ai-constitution"&&request.method==="GET"?[path]:[]),...(path==="/api/recovery-agent"&&request.method==="POST"?[path]:[]),...(path==="/api/upstream-agent"&&["GET","POST"].includes(request.method)?[path]:[]),...(path==="/api/mobile/presentation"&&request.method==="GET"?[path]:[]),...(page==="/billing/lookup"&&["GET","HEAD","POST"].includes(request.method)?[page]:[]),...(path==="/api/support/consent-diagnostics"&&request.method==="GET"&&(env as Env & {ERP_SUPPORT_MODE?:string}).ERP_SUPPORT_MODE==="consent-diagnostics-v1"?[path]:[]),...(page==="/install"&&["GET","HEAD"].includes(request.method)&&(env as Env & {ERP_INSTALL_MODE?:string}).ERP_INSTALL_MODE==="isolated-d1-v1"?["/install"]:[]),...(page==="/internet-expired"&&["GET","HEAD"].includes(request.method)?["/internet-expired"]:[]),"/api/session-heartbeat","/api/client/session-heartbeat","/api/portal/login","/login", "/api/login", "/api/mobile/unified-login", "/api/bootstrap-admin", "/client/login", "/client/register", "/new-connection", "/api/coverage-check", "/forgot-password", "/api/client/login", "/api/password-reset/request", "/api/password-reset/complete", "/api/nms/ingest", "/api/nms/agent-config",...(path==="/api/mfs-personal-webhook"&&request.method==="POST"?["/api/mfs-personal-webhook"]:[])]);
    if(page==="/signup") publicPaths.add(page); // JOSLink ISP registration; the route is a 404 unless that installation opens it.
    if(path==="/api/pop-view"&&request.method==="POST") publicPaths.add(path); // Checks the Super Admin, or the open POP view, and the origin itself.
    if(page==="/cache"&&["GET","HEAD"].includes(request.method)) publicPaths.add(page); // Informational standalone page only, no anonymous credentials or payments.
    if(page==="/pay/expired"&&["GET","HEAD"].includes(request.method)) publicPaths.add(page);
    // The registered browser cookie, employee allow-list and PIN are checked inside both kiosk routes.
    if((page==="/attendance/kiosk"&&["GET","HEAD"].includes(request.method))||(path==="/api/hrm/kiosk"&&request.method==="POST")) publicPaths.add(page);
    if((path==="/api/cache/enroll"||path==="/api/cache/auto-register") && request.method==="POST") publicPaths.add(path); // Independently authenticates short-lived one-time grant.
    if(path==="/api/cache/sync" && request.method==="POST") publicPaths.add(path); // Exact route authenticates installation-bound stage key and rejects replay.
    if(path==="/api/collector/olt-telemetry" && request.method==="POST") publicPaths.add(path); // Per-device bearer authentication in the collector route.
    if(path==="/api/collector/node" && request.method==="POST") publicPaths.add(path); // Enrolled node or single-use POP enrollment credential.
    if(path==="/downloads/collector-node.py" && request.method==="GET") publicPaths.add(path); // Fixed shipped source; contains no node or enrollment credential.
    if(path==="/api/network/vpn-nodes/enroll" && request.method==="POST") publicPaths.add(path); // Tenant-scoped, expiring single-use enrollment grant.
    if(path==="/api/network/vpn-nodes/host-report" && request.method==="POST") publicPaths.add(path); // Fresh, tenant-bound signature from the enrolled host response key.
    if(["/downloads/vpn-node-bootstrap.py","/downloads/vpn-node-bundle.json"].includes(path) && ["GET","HEAD"].includes(request.method)) publicPaths.add(path); // Exact checksum-pinned public source only.
    if(path==="/api/network/devices/collector" && request.method==="POST") publicPaths.add(path); // Existing mapped per-agent bearer authentication and tenant checks run inside this route.
    if(/^\/api\/joslink-sms\/(?:send|account|child-create|child-rate|child-credit)$/.test(path) && ["GET","POST"].includes(request.method)) publicPaths.add(path); // JOSLink SMS resale: per-account bearer and optional Ed25519 body signature inside the route; off unless JOSLINK_SMS_HOST=on.
    // Exact provider ingress for separately admitted commercial merchants.
    // The route still authenticates the existing encrypted merchant contract,
    // and cannot fall through into the legacy ISP settlement path.
    const commercialEnv=env as Env & {SAAS_PAYBILL_MODE?:string;PAYBILL_QUERY_ORIGIN?:string;PAYBILL_PAYMENT_ORIGIN?:string;PAYBILL_QUERY_ENVIRONMENT?:string;PAYBILL_PAYMENT_ENVIRONMENT?:string};
    const requestOrigin=new URL(request.url).origin;
    const commercialPaybillOnly=commercialEnv.SAAS_PAYBILL_MODE==="explicit-merchant-v1"&&new URL(request.url).protocol==="https:"&&Boolean(request.headers.get("Authorization"))&&(
      request.method==="GET"&&["/api/bkash-billquery","/api/nagad-billquery"].includes(path)&&commercialEnv.PAYBILL_QUERY_ENVIRONMENT==="live"&&requestOrigin===commercialEnv.PAYBILL_QUERY_ORIGIN||
      request.method==="POST"&&["/api/bkash-billpayment","/api/nagad-billpayment"].includes(path)&&commercialEnv.PAYBILL_PAYMENT_ENVIRONMENT==="live"&&requestOrigin===commercialEnv.PAYBILL_PAYMENT_ORIGIN
    );
    const isPublicInvoice = path.startsWith("/invoice/view/");
    if(path==="/api/integrations/mikrotik/webhook" && request.method==="POST") return securityHeaders(await handleMikrotikWebhook(request,env));
    const publicNetworkIngest = path.match(/^\/api\/network-ingest\/(\d+)$/);
    const publicPingTargetPull = path.match(/^\/api\/network-ingest\/(\d+)\/ping-targets$/);
     const publicConnectionControl = path.match(/^\/api\/network-ingest\/(\d+)\/connection-commands$/);
    const publicPppoeAgent = path.match(/^\/api\/mikrotik\/pppoe-agents\/(\d+)\/commands$/);
    const publicMikrotikInstaller = path.match(/^\/api\/mikrotik\/install\/(\d+)$/);
    if(publicMikrotikInstaller){
      const {handleMikrotikInstaller}=await import("../app/lib/mikrotik-installer.server");
      return securityHeaders(await handleMikrotikInstaller(request,env,Number(publicMikrotikInstaller[1])));
    }
    const publicTunnelInstaller=path.match(/^\/api\/mikrotik\/tunnel-install\/(\d+)$/);
    if(publicTunnelInstaller)return securityHeaders(await handleRouterTunnelInstaller(request,env,Number(publicTunnelInstaller[1])));
    if(path==="/api/mikrotik/tasks/poll"||path==="/api/mikrotik/tasks/ack"){
      const poll=path.endsWith("/poll");
      if(!await import("../app/lib/enterprise-controls.server").then(m=>m.featureEnabled(env,"mikrotik_workspace")))return securityHeaders(new Response(null,{status:404}));
      if(request.method!==(poll?"GET":"POST"))return securityHeaders(new Response(null,{status:405}));
      const identity=await authenticateMikrotikAgentRequest(request,env);
      if(!identity)return securityHeaders(new Response(null,{status:401,headers:{"Cache-Control":"no-store"}}));
      const tenant=await tenantForWorkspace(env);
      const pref=await storedPolicy(env.DB,tenant,identity.routerId);
      if(pref&&(!pref.policy.push||!pref.policy.routes.some(r=>r.key==="outbound_agent"&&r.enabled)))return securityHeaders(new Response(null,{status:403}));
      if(!poll)return securityHeaders(await handleMikrotikAgentAck(request,env));
      const h=new Headers(request.headers);h.set("Content-Type","application/json");h.delete("Content-Length");
      const envelope=new Request(request.url,{method:"POST",headers:h,body:JSON.stringify({agent_version:request.headers.get("X-Agent-Version")})});
      const result=await handleMikrotikAgentPoll(envelope,env);result.headers.set("Cache-Control","private, no-store");
      return securityHeaders(result);
    }
    if (path === "/api/mikrotik/agent/poll") return securityHeaders(await handleMikrotikAgentPoll(request,env,id=>ctx.waitUntil(runDueDiscovery(env,id).catch(()=>console.warn("Router-triggered discovery unavailable")))));
    if (path === "/api/mikrotik/agent/ping") return securityHeaders(await handleMikrotikAgentPing(request,env));
    if (path === "/api/mikrotik/agent/discovery") return securityHeaders(await handleMikrotikAgentDiscovery(request,env));
    if (path === "/api/mikrotik/agent/ack") return securityHeaders(await handleMikrotikAgentAck(request,env));
    if (path === "/api/mikrotik/agent/accounting") return securityHeaders(await handleMikrotikAgentAccounting(request,env));
    const publicNetworkAccountingIngest = path.match(/^\/api\/network-accounting-ingest\/(\d+)$/);
    const isClientOnlyPath = page === "/client/pay/bkash-v2" || page === "/client/jos-ai" || path === "/api/client/expired-portal" || path === "/api/client/support-assistant" || path === "/api/client/cache-bypass" || path === "/api/mobile/support-assistant" || page === "/client" || page === "/client/usage" || path === "/api/client/me" || path === "/api/client/logout" || path === "/api/client/nid" || path === "/api/client/location" || path === "/api/mobile/client";

    if (publicPppoeAgent) return securityHeaders(await handlePppoeAgentWebhook(request,env,Number(publicPppoeAgent[1])));
    if (publicPingTargetPull) return securityHeaders(await handleRouterPingTargetPull(request,env,Number(publicPingTargetPull[1])));
     if (publicConnectionControl) return securityHeaders(await handleRouterConnectionControl(request,env,Number(publicConnectionControl[1])));

    if (path === "/api/hrm/device-ingest") return securityHeaders(await handleHrmDeviceIngest(request,env));

    if (path === "/api/ipam/telemetry") {
      const id=Number(new URL(request.url).searchParams.get("router_id"));
      if(!Number.isSafeInteger(id)||id<=0)return securityHeaders(Response.json({error:"Valid telemetry router ID required."},{status:400}));
      return securityHeaders(await handleNetworkIngest(request,env,id,true));
    }
    const frozenPppoePath=path.match(/^\/api\/network-ingest\/([1-9]\d*)\/pppoe(?:\/(ack|backup))?$/);
    if(frozenPppoePath&&frozenIngressEnabled(env as FrozenIngestEnv,request))return securityHeaders(await handleFrozenPppoeIngress(request,env as FrozenIngestEnv,Number(frozenPppoePath[1]),frozenPppoePath[2]==="ack"?"ack":frozenPppoePath[2]==="backup"?"backup":"sync"));
    if (publicNetworkIngest) {
      const id=Number(publicNetworkIngest[1]);
      return securityHeaders(await handleNetworkIngest(request,env,id,false,ctx));
    }

    if (publicNetworkAccountingIngest) {
      const id=Number(publicNetworkAccountingIngest[1]);
      return securityHeaders(await handleNetworkAccountingIngest(request,env,id));
    }

    if (isClientOnlyPath) {
      let client;
      try{client=await getClientSession(env as AuthEnv,request,{throwOnError:true})}
      catch(error){
        if((env as AuthEnv).SESSION_GRACE_HMAC_KEY&&error instanceof SessionReadUnavailable&&await hasContinuity(env,request,"client",readClientSessionToken(request))){
          const response=continuityNavigation(request,page);
          if(response)return securityHeaders(response);
        }
        return securityHeaders(Response.json({success:false,retryable:true},{status:503,headers:{"Retry-After":"5"}}));
      }
      if (!client) {
        if (path.startsWith("/api/")) return securityHeaders(Response.json({ success: false, error: "Client authentication required" }, { status: 401 }));
        return signInRedirect(request, "/login", page !== path);
      }
      if (!["GET", "HEAD"].includes(request.method) && !isSameOrigin(request)) {
        return securityHeaders(Response.json({ success: false, error: "Cross-origin request blocked" }, { status: 403 }));
      }
    } else if (!commercialPaybillOnly && !publicPaths.has(page) && !isPublicInvoice && !inventoryVerification && !(request.method==="GET" && /^\/ui-assets\/a[a-f0-9-]{36}$/.test(path))) {
      const sessionLocationRequest = path === "/api/session-location";
      let session: StaffSession | null, viewing: PopView | null = null;
      try {
        // All protected navigation must distinguish a transient DB/KV outage
        // from a missing/revoked session. Otherwise a menu/card click can
        // silently convert a valid login into a redirect to /login.
        beginStaffVerification(env as AuthEnv,request);
        session = await getStaffSession(env as AuthEnv, request, false, { throwOnError: true });
        // A Super Admin may be looking as this POP. The view ends by itself when it is no longer valid.
        if(session&&!["admin","super_admin"].includes(session.role)){
          viewing=await popView(env as AuthEnv,request);
          if(viewing&&!viewing.valid){await destroyAdminSession(env as AuthEnv,request);session=null;}
        }
      } catch (error) {
        if((env as AuthEnv).SESSION_GRACE_HMAC_KEY&&error instanceof SessionReadUnavailable&&await hasContinuity(env,request,"staff",readSessionToken(request))){
          const response=continuityNavigation(request,page);
          if(response)return securityHeaders(response);
        }
        const reason=sessionVerifyReason(error);
        const message = "Session verification temporarily unavailable; retry shortly";
        // Preserve the existing 401/403 behavior for genuinely invalid sessions
        // and permissions; never expose internal DB/KV errors or clear cookies.
        const retry = path.startsWith("/api/")
          ? Response.json({ success: false, error: message, retryable: true }, { status: 503, headers:{"X-Verify-Reason":reason,"Retry-After":"10"} })
          : new Response(message, { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8","X-Verify-Reason":reason,"Retry-After":"10" } });
        return securityHeaders(retry);
      }
      if (!session) {
        const denied=path.startsWith("/api/")
          ? securityHeaders(Response.json({success:false,error:"Authentication required",should_logout:true},{status:401}))
          : signInRedirect(request,"/login",page!==path);
        denied.headers.set("X-Jupiter-Staff-Session","expired");
        if(!request.headers.has("Authorization")&&readSessionToken(request)){
          denied.headers.append("Set-Cookie",expiredSessionCookie());
          denied.headers.append("Set-Cookie",clearContinuity("staff"));
        }
        return denied;
      }
      if (!["GET", "HEAD"].includes(request.method) && !isSameOrigin(request)) {
        return securityHeaders(Response.json({ success: false, error: "Cross-origin request blocked" }, { status: 403 }));
      }
      if (viewing && !["GET", "HEAD"].includes(request.method) && !await popViewWrite(env as AuthEnv,viewing,request.method,path))
        return securityHeaders(forbidden("Exit POP View first · আগে POP View থেকে বের হোন।"));
      // Protect platform documents and admin APIs without intercepting machine callbacks.
      if (protectedPlatformRequest(page,request.method,url.searchParams) &&
        !await (isSystemHubArea(settingsAreaForPath(page))
          ? import("../app/lib/system-hub-owner.server").then(m=>m.systemHubOwner(env as AuthEnv,session))
          : import("../app/lib/master-settings-access.server").then(m=>m.platformSettingsOwner(env as AuthEnv,session))))
        return securityHeaders(Response.json({error:"Platform settings access required"},{status:403,headers:{"Cache-Control":"private, no-store"}}));
      if(staffAdminRoutes.has(page)&&
         session.role!=="admin"&&session.role!=="super_admin")return securityHeaders(forbidden());
      const permission = requiredPermission(page, request.method);
      const rights=await import("../app/lib/cascade.server").then(m=>m.cascade(env as AuthEnv,session));
      const level=rights.pathLevel(page);
      const mutation=!["GET","HEAD"].includes(request.method);
      if((page==="/customers/new"||/^\/customers\/\d+\/edit$/.test(page))&&
         (!rights.permission("customers.view")||!hasPermission(session,"customers.view")))
        return securityHeaders(forbidden(undefined,"customers.view"));
      if(!checkAction(level,request.method,permission))return securityHeaders(forbidden(denial[level],permission??undefined));
      if (permission && (!rights.permission(permission)||!hasPermission(session, permission))) {
        if(permission==="payments.create"||permission.includes("credit"))return securityHeaders(forbidden("Bill Receive / Credit Permission Required · বিল গ্রহণ বা ক্রেডিটের অনুমতি প্রয়োজন।",permission));
        return securityHeaders(forbidden(undefined,permission));
      }
      const reportReader = page === "/modules/reports" && ["customers.view","billing.view","payments.view","audit.view","network.view"].some(key => hasPermission(session, key));
      if (page === "/modules/reports" && !reportReader && session.role !== "admin" && session.role !== "super_admin") {
        return securityHeaders(Response.json({ success: false, error: "Report access permission required" }, { status: 403 }));
      }
      // Every authenticated employee can verify their own session location; the
      // route independently checks current account, policy and fresh GPS evidence.
      const selfPhotoRequest = request.method === "GET" && /^\/api\/hrm\/staff-document\/[1-9]\d*$/.test(path) && new URL(request.url).searchParams.get("selfPhoto") === "1";
      const ownProfileRequest=((page==="/my-profile") && ["GET","HEAD"].includes(request.method)) || (path==="/api/my-profile" && ["GET","POST","HEAD"].includes(request.method));
      const staffSearchRead = (page === "/settings/nocode-studio" || page === "/search" || path === "/api/global-search") && ["GET","HEAD"].includes(request.method);
      const staffNoc = page === "/support/noc" && ["GET","HEAD","POST"].includes(request.method);
      if (!permission && page !== "/team-access" && page !== "/field/tasks" && path !== "/api/field-tasks" && !staffNoc && !staffSearchRead && page !== "/customers/requests" && !ownProfileRequest && !selfPhotoRequest && !sessionLocationRequest && path !== "/api/nms" && path !== "/api/nms/ingest" && path !== "/api/nms/agent-config" && path !== "/api/mobile/session" && path !== "/api/reports" && page !== "/modules/reports" && path !== "/api/network-ingest/status" && path !== "/api/network-ingest/packet-loss" && path !== "/api/network-monitoring" && page !== "/network/traffic-graphs" && path !== "/api/network-traffic-graphs" && path !== "/api/customer-connection-control" && session.role !== "admin" && session.role !== "super_admin") {
        return securityHeaders(Response.json({ success: false, error: "Administrator permission required" }, { status: 403 }));
      }
      if(mutation){
        const action=page==="/api/payments"?"payments.create":page==="/finance/reseller-wallets"?"reseller.credit":
          page==="/api/customers/bulk"?"customers.bulk":page==="/api/customers"?"customers.change":/^\/customers\/[^/]+\/edit$/.test(page)?"customers.update":null;
        if(page==="/api/payments"&&action){
          const auditedActor=session.staffId;
          paymentAuthorizationAudit=async(staffId)=>{
            if(staffId!==auditedActor)throw forbidden();
            try{await rights.auditAction(action);}catch{throw new Response("Audit unavailable",{status:503});}
          };
        }else if(action)await rights.auditAction(action);
      }

      // Identity and location endpoints must work before business modules are provisioned.
      if(!sessionLocationRequest && page!=="/api/mobile/session"){
        try{await ensureScopeSchema(env.DB);}
        catch(error){
          console.error("scope_schema_unavailable",{reason:sessionVerifyReason(error),ray:request.headers.get("CF-Ray")});
          return securityHeaders(new Response("Branch/POP access settings temporarily unavailable",{status:503,headers:{"Cache-Control":"no-store","Retry-After":"10"}}));
        }
      }
      if((page==="/modules/mikrotik"||page.startsWith("/modules/mikrotik/")||page.startsWith("/api/mikrotik/"))&&
         !await import("../app/lib/enterprise-controls.server").then(m=>m.featureEnabled(env,"mikrotik_workspace")))
        return securityHeaders(new Response(null,{status:404}));
      const hardwareRights=hardwareRouteRights(page);
      if(hardwareRights.length){
        const access=await hardwareAccess(env.DB,session);
        if(!hardwareRights.some(right=>hardwareAllowed(access,right)))return securityHeaders(Response.json({error:"Hardware permission denied"},{status:403}));
      }
      if(path==="/api/network-ingest/status"&&url.searchParams.get("view")==="dashboard")return securityHeaders(await handleNetworkIngestStatus(request,env,session,rights));
    }

    if (path === "/api/network-ingest/routers") { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401})); if(!hasPermission(staffSession,"network.mikrotik.manage"))return securityHeaders(Response.json({success:false,error:"MikroTik management permission required."},{status:403})); return securityHeaders(await handleNetworkIngestRouters(request,env,staffSession)); }
    if (path === "/api/network-ingest/ping-targets") { const session=await getStaffSession(env as AuthEnv,request); if(!session)return securityHeaders(Response.json({success:false,error:"Authentication required"},{status:401})); return securityHeaders(await handleNetworkPingTargets(request,env,session)); }
    if (path === "/api/network-ingest/packet-loss") { const session=await getStaffSession(env as AuthEnv,request); if(!session)return securityHeaders(Response.json({success:false,error:"Authentication required"},{status:401})); return securityHeaders(await handlePacketLossHistory(request,env,session)); }
    if (path === "/api/network-ingest/status") { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401})); if(!networkIsAdmin(staffSession)&&!["network.mikrotik.view","network.olt.view","network.switch.view"].some(key=>hasPermission(staffSession,key)))return securityHeaders(Response.json({success:false,error:"Network category view permission required."},{status:403})); return securityHeaders(await handleNetworkIngestStatus(request,env,staffSession)); }
    if (path === "/api/network-ingest/credentials") {
      const staffSession=await getStaffSession(env as AuthEnv,request);
      if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401}));
      if(!hasPermission(staffSession,"network.mikrotik.manage"))return securityHeaders(Response.json({success:false,error:"MikroTik management permission required."},{status:403}));
      return securityHeaders(await handleNetworkIngestCredentials(request,env,staffSession));
    }
    if (path === "/api/customer-connection-control") { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required"},{status:401})); return securityHeaders(await handleStaffConnectionControl(request,env,staffSession)); }
     if (path === "/api/client/location") return securityHeaders(await handleClientLocationUpdate(request,env));
    if (path === "/api/mikrotik/tunnel") return securityHeaders(await handleRouterTunnel(request,env));
    if (path === "/api/mikrotik/webhook-keys") { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required"},{status:401})); return securityHeaders(await handleMikrotikWebhookKeyAdmin(request,env,staffSession)); }
    if (path === "/api/mikrotik/pppoe-agents") { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required"},{status:401})); return securityHeaders(await handlePppoeAgentSetup(request,env,staffSession)); }
    const routerSnmpInstallPath=path.match(/^\/api\/mikrotik\/routers\/(\d+)\/snmp-install$/);
    if(routerSnmpInstallPath){
      const staffSession=await getStaffSession(env as AuthEnv,request);
      if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401}));
      const {handleRouterSnmpInstallSettings}=await import("../app/lib/mikrotik-snmp-installer.server");
      return securityHeaders(await handleRouterSnmpInstallSettings(request,env,staffSession,Number(routerSnmpInstallPath[1])));
    }
    if (path === "/api/mikrotik/agent/admin") { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401})); if(!hasPermission(staffSession,"network.mikrotik.manage"))return securityHeaders(Response.json({success:false,error:"MikroTik management permission required."},{status:403})); return securityHeaders(await handleMikrotikAgentAdmin(request,env,staffSession)); }
    if (path === "/api/mikrotik/sync-selected-clients") {
      const staffSession=await getStaffSession(env as AuthEnv,request);
      if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401}));
      try{return securityHeaders(await handleMikrotikSelectedClientSync(request,env,staffSession));}
      catch(error){
        if(error instanceof Response)throw error;
        // Keep the response JSON even for an unexpected Worker/backend failure.
        console.error("mikrotik_selected_sync_failed");
        return securityHeaders(Response.json({success:false,error:"MikroTik status sync failed. Refresh the list before retrying."},{status:503,headers:{"Cache-Control":"no-store"}}));
      }
    }
    if (path === "/api/mikrotik/ppp-profiles") { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401})); return securityHeaders(await handleMikrotikPppProfiles(request,env,staffSession)); }
    const recordPath=/^\/api\/mikrotik\/routers\/([1-9]\d*)(\/installer)?$/.exec(path);
    if(recordPath||(path==="/api/mikrotik/routers"&&request.method==="POST"&&request.headers.get("Content-Type")?.toLowerCase().includes("application/json"))){
      const session=await getStaffSession(env as AuthEnv,request);
      if(!session)return securityHeaders(Response.json({error:"Sign in required."},{status:401}));
      const {routerRecord}=await import("../app/lib/mikrotik-router-records.server");
      return securityHeaders(await routerRecord(request,env,session,recordPath?Number(recordPath[1]):null,!!recordPath?.[2]));
    }
    const workspaceDeviceRequest = path === "/api/network/devices" && (
      (request.method === "GET" || request.method === "HEAD") && (url.searchParams.get("workspace") === "1" || url.searchParams.has("tab")) ||
      request.method === "POST" && request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() === "application/json"
    );
    if (path === "/api/mikrotik/routers" || path === "/api/mikrotik/interfaces" || (path === "/api/network/devices" && !workspaceDeviceRequest)) { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401})); if(path==="/api/mikrotik/routers"&&!hasPermission(staffSession,request.method==="GET"||request.method==="HEAD"?"network.mikrotik.view":"network.mikrotik.manage"))return securityHeaders(Response.json({success:false,error:"MikroTik category permission required."},{status:403})); if(path==="/api/mikrotik/interfaces"&&!hasPermission(staffSession,"network.mikrotik.view"))return securityHeaders(Response.json({success:false,error:"MikroTik view permission required."},{status:403})); if(path==="/api/network/devices"&&request.method==="GET"&&!hasPermission(staffSession,"network.devices.view"))return securityHeaders(Response.json({success:false,error:"Network device inventory view permission required."},{status:403})); if(path==="/api/network/devices"&&request.method!=="GET"&&!hasPermission(staffSession,"network.devices.manage"))return securityHeaders(Response.json({success:false,error:"Network device inventory manage permission required."},{status:403})); if(path==="/api/mikrotik/routers")return securityHeaders(await handleMikrotikRouters(request,env,staffSession)); if(path==="/api/mikrotik/interfaces")return securityHeaders(await handleMikrotikInterfaceStatus(request,env,staffSession)); try{return securityHeaders(await handleNetworkDevices(request,env,staffSession));}catch(error){console.error("Network device inventory API error",{method:request.method,category:"network_devices",message:error instanceof Error?error.message:String(error)});return securityHeaders(Response.json({success:false,error:"Device inventory database operation failed. Check Worker logs and D1 migration status.",code:"NETWORK_DEVICE_STORAGE_ERROR"},{status:500,headers:{"Cache-Control":"no-store"}}));} }
    if (path === "/api/network-monitoring") { const staffSession=await getStaffSession(env as AuthEnv,request); if(!staffSession)return securityHeaders(Response.json({success:false,error:"Authentication required."},{status:401})); if(!networkIsAdmin(staffSession)&&!["network.mikrotik.view","network.olt.view","network.switch.view"].some(key=>hasPermission(staffSession,key)))return securityHeaders(Response.json({success:false,error:"Network category view permission required."},{status:403})); return securityHeaders(await handleNetworkMonitoring(request,env,staffSession)); }

    const response = await requestHandler(request, Object.assign({cloudflare:{env,ctx}}, {verificationRequest:request,routePermission:requiredPermission,commercialPaybillOnly,paymentAuthorizationAudit}));
    const secured=securityHeaders(response);
    if(response.ok&&request.cf?.asOrganization&&request.method==="POST"&&["/api/login","/api/client/login","/api/portal/login","/api/mobile/unified-login"].includes(path))
      ctx.waitUntil(import("../app/lib/login-network.server").then(m=>m.noteLoginNetwork(env.DB,request)).catch(()=>{}));
    if(inventoryVerification){secured.headers.set("Referrer-Policy","no-referrer");secured.headers.set("X-Robots-Tag","noindex, nofollow, noarchive");}
    if((env as AuthEnv).SESSION_GRACE_HMAC_KEY&&!request.headers.has("Authorization")&&request.method==="POST"){
      const cookies=secured.headers.getSetCookie();
      for(const [kind,name] of [["staff","jupiter_session"],["client","jupiter_client_session"]] as const){
        const issued=cookies.find(c=>c.startsWith(name+"="));
        if(!issued)continue;
        if(issued.startsWith(name+"=;"))secured.headers.append("Set-Cookie",clearContinuity(kind));
        else if(response.ok&&["/api/login","/api/client/login","/api/portal/login","/api/mobile/unified-login"].includes(path)){
          const token=issued.slice(name.length+1).split(";")[0];
          await issueContinuity(env,request,kind,token,secured.headers);
        }
      }
    }
    return secured;
    }catch(error){
      if(error instanceof Response)return securityHeaders(error);
      const missing=String(error).match(/no such (table|column): ([a-z0-9_.]+)/i);
      if(!missing)throw error;
      console.error("worker_schema_unavailable",{kind:missing[1],object:missing[2],ray:request.headers.get("CF-Ray")});
      return securityHeaders(Response.json({success:false,error:"This module requires a database update."},{status:503,headers:{"Cache-Control":"no-store"}}));
    }
  },

  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if(await commercialGate(env,undefined,ctx))return;
    if(event.cron==="5 18 * * *")await syncTenantPackage(env).catch(()=>console.warn("Tenant package refresh unavailable"));
    if(await installationGate(env))return;
    const opticalProjection=()=>import("../app/lib/optical/optical-discovery.server").then(m=>m.runOpticalScheduledProjection(env)).catch(()=>console.warn("Optical projection unavailable"));
    if(event.cron==="*/5 * * * *"&&(env as {STORAGE_DYNAMIC_ROUTING_ENABLED?:string}).STORAGE_DYNAMIC_ROUTING_ENABLED==="1"){
      ctx.waitUntil(import("../app/lib/storage-dynamic.server").then(m=>m.drainDynamicStorage(env)).catch(()=>console.warn("Storage dynamic delivery unavailable")));
    }
    if(event.cron==="*/5 * * * *"&&(env as {BKASH_V2_ENABLED?:string}).BKASH_V2_ENABLED==="true"&&(env as MonitoringEnvironment).ISP_PRODUCT_MODE!=="monitoring"){
      ctx.waitUntil(import("../app/lib/bkash-v2.server").then(m=>m.recoverBkashV2(env)).catch(()=>console.warn("bKash V2 reconciliation unavailable")));
    }
    if(event.cron==="*/5 * * * *"&&(env as MonitoringEnvironment).ISP_PRODUCT_MODE!=="monitoring"){
      ctx.waitUntil(import("../app/lib/nagad-checkout.server").then(m=>m.recoverNagad(env as never)).catch(()=>console.warn("Nagad reconciliation unavailable")));
    }
    if(event.cron==="*/5 * * * *"&&(env as {JOSLINK_SMS_HOST?:string}).JOSLINK_SMS_HOST==="on"){
      ctx.waitUntil(import("../app/lib/joslink-sms-host.server").then(m=>m.reconcileTopups(env as never)).catch(()=>console.warn("JOSLink SMS top-up reconciliation unavailable")));
    }
    if(event.cron==="*/5 * * * *" && (env as {SECURITY_AUDIT_ROOT_KEY?:string}).SECURITY_AUDIT_ROOT_KEY){
      ctx.waitUntil(import("../app/lib/security-audit-monitor.server").then(m=>m.runSecurityAudit(env)).catch(()=>console.warn("Security audit monitor unavailable")));
    }
    const collectorAutomation=()=>import("../app/lib/collector-automation.server")
      .then(({runCollectorAutomations})=>runCollectorAutomations(env,event.scheduledTime))
      .catch(()=>console.warn("Collector automation queue unavailable"));
    if((env as MonitoringEnvironment).ISP_PRODUCT_MODE==="monitoring"){
      if(!await monitoringInstallation(env as MonitoringEnvironment))return;
      if(event.cron==="*/5 * * * *"){ctx.waitUntil(collectorAutomation());ctx.waitUntil(opticalProjection());await detectNmsDeviceOutages(env.DB);}
      if(event.cron==="0 2 * * *"&&!(env as CollectorTelemetryEnv).COLLECTOR_TELEMETRY_MODE)await rollupNmsMetrics(env.DB);
      return;
    }
    if(event.cron==="*/5 * * * *")ctx.waitUntil(opticalProjection());
    // UTC 18:05 = 00:05 Asia/Dhaka the next calendar day. Read-only preflight.
    // Keep the existing 5-minute invoice queue, operator PPPoE controls, and
    // the original HRM / BTRC schedule and all storage retention untouched.
    if (event.cron === "5 18 * * *") {
      try {
        const report = await readDailyBillingPreflight(env.DB, new Date(event.scheduledTime));
        console.info("JupiterBD daily billing preflight (no mutations)", report);
      } catch (error) {
        ctx.waitUntil(noteOverviewFailure(env,"daily-preflight"));
        console.error("JupiterBD daily preflight failed; customer records unchanged",
          error instanceof Error ? error.message : String(error));
      }
      return;
    }
    if (event.cron === "0 2 * * *") {
      try { await runIpamRetention(env.DB); } catch (error) { console.error("IPAM retention unavailable",error); }
      if(!(env as CollectorTelemetryEnv).COLLECTOR_TELEMETRY_MODE)try { await rollupNmsMetrics(env.DB); } catch (error) { console.error("Scheduled NMS metric roll-up failed", error); }
      try {
        const sink=(env as {STORAGE_DYNAMIC_ROUTING_ENABLED?:string}).STORAGE_DYNAMIC_ROUTING_ENABLED==="1" ?
          async (id:string,bytes:Uint8Array)=>{try{
            const storage=await import("../app/lib/storage-dynamic.server");
            await storage.enqueueDynamicBinary(env,"backup",id,bytes,"application/x-ndjson");
          }catch{console.warn("Storage backup archive queue unavailable");}} : undefined;
        const result=await runHrmSecurityArchive(env.DB,(env as Env & {BACKUPS?:R2Bucket}).BACKUPS,new Date(event.scheduledTime),sink);
        if(!result.ok)console.error("HRM private security archive incomplete",result);
      }catch(error){console.error("HRM private security archive failed; existing D1 records remain intact",error);}
      // No automatic deletion of existing D1 records, logs, KYC documents or R2 objects.
      await runStorageGovernanceReadOnly(env.DB);
      // Switch traffic retention is enforced by the isolated FIFO AFTER INSERT
      // trigger; there is no time-based purge and no deletion of business data.

      // After Automatic Activity is first configured, its PPPoE-only queue
      // replaces the legacy customer-status auto suspension.
      const autoOffConfigured=await env.DB.prepare("SELECT value FROM settings WHERE key='auto_off_enabled'").first<{value:string}>();
      if(!autoOffConfigured) await runAutoSuspend(env.DB,(env as Env & {SMS_VAULT_LIVE_ENABLED?:string}).SMS_VAULT_LIVE_ENABLED);
      try {
        await runMonthlyBtrcDisSchedule(env.DB, new Date(event.scheduledTime), env);
      } catch (error) {
        console.error("Scheduled monthly BTRC DIS snapshot failed", error);
      }
      return;
    }
    if (event.cron === "* * * * *") {
      // Dedicated router wakeup; never accelerate billing, support or retention.
      ctx.waitUntil(runDueDiscovery(env).catch(()=>console.warn("Scheduled MikroTik discovery unavailable")));
      return;
    }
    if (event.cron === "*/5 * * * *") {
      ctx.waitUntil(collectorAutomation());
      if((env as CollectorTelemetryEnv).COLLECTOR_TELEMETRY_MODE==="receiver-v1"){
        ctx.waitUntil(import("../app/lib/collector-telemetry.server").then(({deliverReceiverNmsAlerts})=>deliverReceiverNmsAlerts(env))
          .catch(()=>console.warn("Receiver NMS webhook queue unavailable")));
      }
      // Fallback during cron configuration propagation; the existing lease
      // and due timestamp also protect against simultaneous minute wakeups.
      ctx.waitUntil(runDueDiscovery(env).catch(()=>console.warn("Scheduled MikroTik discovery unavailable")));
      ctx.waitUntil(import("../app/lib/support-delivery.server").then(({deliverSupportNotifications})=>deliverSupportNotifications(env)).catch(()=>console.warn("Support notification queue unavailable")));
      ctx.waitUntil(compactIpamReceipts(env.DB).catch(error=>console.error("IPAM compaction unavailable",error)));
      try { await detectNmsDeviceOutages(env.DB); } catch (error) { console.error("Scheduled NMS outage detection failed", error); }
      try {
        const transition = await runMonthEndCustomerInactivity(env.DB, new Date(event.scheduledTime));
        if (transition.mode === "verified_snapshot" && transition.checked > 0) {
          console.info("JupiterBD month-end inactive customer transitions", transition);
        }
      } catch (error) {
        console.error("JupiterBD month-end status transition failed; invoice and payment records remain unchanged",
          error instanceof Error ? error.message : String(error));
      }
      try {
        if(await requireLicensedAction(env))return;
        await runScheduledMonthlyBilling(env.DB, new Date(event.scheduledTime));
        const noticeEnv=env as Env & {PAYMENT_POLICY_MODE?:string;SMS_VAULT_ROOT_KEY?:string;SMS_VAULT_LIVE_ENABLED?:string};
        if(noticeEnv.PAYMENT_POLICY_MODE==="owner_standalone" && noticeEnv.SMS_VAULT_ROOT_KEY &&
           !smsVaultLiveLocked(noticeEnv.SMS_VAULT_LIVE_ENABLED)){
          ctx.waitUntil(import("../src/core/noticeDispatch.server").then(m=>m.pollNotices(env))
            .catch(()=>console.error("[SMS_SWITCH]",new Date().toISOString())));
        }
      } catch (error) {
        ctx.waitUntil(noteOverviewFailure(env,"monthly-billing"));
        console.error("Scheduled monthly billing failed", error);
      }
      try {
        if((env as {PAYMENT_POLICY_MODE?:string}).PAYMENT_POLICY_MODE) {
          ctx.waitUntil(import("../src/core/dispatch.server").then(m=>m.pollPayments(env))
            .catch(()=>console.error("[BILLING]",new Date().toISOString())));
        }
        if((env as {BILLING_EMAIL_ENABLED?:string}).BILLING_EMAIL_ENABLED==="true"){
          ctx.waitUntil(import("../app/lib/billing-email.server").then(async m=>{
            await m.dispatchBillingEmailQueue(env);
            await m.pollUnpaidBillingEmails(env);
          }).catch(()=>console.warn("Billing email queue unavailable")));
        }
        await dispatchInvoiceNotificationQueue(env, 25);
      } catch (error) {
        console.error("Invoice notification dispatch failed", error);
      }

      try {
        const {expirePortalPromises}=await import("../app/lib/expired-portal-actions.server");
        ctx.waitUntil(expirePortalPromises(env).catch(error=>console.error("Expired portal grace check unavailable",error)));
        const {expireStaffGrace}=await import("../app/lib/staff-grace-expiry.server");
        ctx.waitUntil(expireStaffGrace(env,event.scheduledTime,prepareMikrotikAgentCommand).catch(error=>console.error("Staff grace expiry unavailable",error)));
        const result=await runCustomerSchedules(env,new Date(event.scheduledTime));
        if(result.checked)console.info("Customer package and Internet schedules",result);
      }catch(error){
        console.error("Customer schedule runner unavailable",error);
      }
      try {
        await reconcileTurboBoosts(env,prepareMikrotikAgentCommand,event.scheduledTime);
      }catch(error){
        console.error("Turbo Boost restoration unavailable",error);
      }
      try {
        const result=await runScheduledAutoOff(env.DB,new Date(event.scheduledTime),async(db,router,customer)=>{
          const {restrictExpired}=await import("../src/core/dispatch.server");
          await restrictExpired(env,enqueueMikrotikAgentCommand,router,customer);
        });
        if(result.queued||result.errors)console.info("Scheduled PPPoE OFF queue",result);
      }catch(error){
        console.error("Scheduled PPPoE OFF failed without changing billing",error);
      }
    }
  },
} satisfies ExportedHandler<Env>;


