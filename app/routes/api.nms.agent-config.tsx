import type { LoaderFunctionArgs,ActionFunctionArgs } from "react-router";
import { digestHex, type AuthEnv } from "../lib/auth.server";
import { collectionDeviceSql, collectionPermitted } from "../lib/collector-policy.server";
import { decryptNmsSnmpCredential,oracleSyncMachine,oracleRouterMachine } from "../lib/nms-snmp-secret.server";
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
export async function loader({request,context}:LoaderFunctionArgs){
 if(request.method!=="GET")return json({success:false,error:"Method not allowed"},405);
 if(new URL(request.url).searchParams.get("collector")==="oracle-router")return oracleRouterMachine(request,context.cloudflare.env as AuthEnv&{NID_ENCRYPTION_KEY?:string});
 if(new URL(request.url).searchParams.get("collector")==="oracle")return oracleSyncMachine(request,context.cloudflare.env as AuthEnv&{NID_ENCRYPTION_KEY?:string});
 const env=context.cloudflare.env as AuthEnv & {NID_ENCRYPTION_KEY?:string};const auth=request.headers.get("Authorization")||"",token=auth.startsWith("Bearer ")?auth.slice(7).trim():"";
 if(!/^[0-9a-f]{64}$/i.test(token))return json({success:false,error:"Bearer token required"},401);
 const tokenHash=await digestHex(token),agent=await env.DB.prepare("SELECT id,is_active FROM nms_agent_registrations WHERE token_hash=?").bind(tokenHash).first<any>();
 if(!agent||Number(agent.is_active)!==1)return json({success:false,error:"Invalid agent token"},401);
 if(new URL(request.url).searchParams.get("view")==="expired-pppoe-policy"){
   const {billPreferences}=await import("../lib/billing-portal.server");
   const prefs=await billPreferences(env);
   const policy=prefs.redirect?await env.DB.prepare(`SELECT e.profile_name,e.pool_name,e.radius_enabled,e.hotspot_enabled
    FROM nms_agent_registrations a JOIN nms_agent_device_map map ON map.agent_id=a.id AND map.device_id=a.router_device_id
    JOIN network_devices d ON d.id=a.router_device_id JOIN erp_mikrotik_routers r ON r.id=d.mikrotik_router_id AND r.is_active=1
    JOIN billing_expired_access e ON e.router_id=r.id AND e.tenant_id=?
    JOIN mikrotik_ppp_profiles p ON p.router_id=r.id AND p.profile_name=e.profile_name AND p.remote_address=e.pool_name
    WHERE a.id=? AND a.is_active=1 AND d.branch_id IS r.branch_id AND d.pop_id IS r.pop_id`).bind(prefs.tenant,agent.id).first():null;
   return json({success:true,policy:policy?{...policy,landing_path:"/internet-expired"}:null});
 }
 // Collection switches do not disable the separate billing-policy/control channel.
 if(!await collectionPermitted(env.DB,[["collector",agent.id]]))return json({success:true,devices:[],paused:true});
 const rows=await env.DB.prepare(`SELECT d.id,d.name,COALESCE(d.management_host,d.ip_address) AS host,COALESCE(s.snmp_port,161) AS port,COALESCE(s.snmp_version,'v2c') AS version,s.snmp_credential_ciphertext FROM nms_agent_device_map m JOIN network_devices d ON d.id=m.device_id JOIN nms_device_settings s ON s.device_id=d.id WHERE m.agent_id=? AND (lower(trim(coalesce(d.device_type,d.type,''))) NOT IN ('olt','switch') OR lower(trim(coalesce(d.status,''))) NOT IN ('archived','inactive','disabled','retired')) AND (d.mikrotik_router_id IS NULL OR EXISTS(SELECT 1 FROM erp_mikrotik_routers r WHERE r.id=d.mikrotik_router_id AND r.is_active=1)) AND COALESCE(s.connection_mode,'outbound_agent')='outbound_agent' AND s.polling_enabled=1 AND s.snmp_credential_ciphertext IS NOT NULL AND (${collectionDeviceSql("device","d.id")}) ORDER BY d.id LIMIT 64`).bind(agent.id).all<any>();
 const devices=[];for(const d of rows.results||[]){const host=String(d.host||"").trim();if(!host||/[\s/\\]/.test(host)||host.length>253)continue;try{const credential=await decryptNmsSnmpCredential(String(d.snmp_credential_ciphertext),env.NID_ENCRYPTION_KEY);devices.push({device_id:Number(d.id),name:String(d.name),host,port:Number(d.port),version:String(d.version),credential});}catch{continue;}}
 return json({success:true,devices});
}

export async function action({request,context}:ActionFunctionArgs){
 if(new URL(request.url).searchParams.get("collector")==="bootstrap")return (await import("../lib/nms-snmp-secret.server")).collectorBootstrap(request,context.cloudflare.env as AuthEnv);
 if(request.method==="POST"&&new URL(request.url).searchParams.get("collector")==="oracle-router")return oracleRouterMachine(request,context.cloudflare.env as AuthEnv&{NID_ENCRYPTION_KEY?:string});
 if(request.method!=="POST"||new URL(request.url).searchParams.get("collector")!=="oracle")return json({success:false,error:"Method not allowed"},405);
 return oracleSyncMachine(request,context.cloudflare.env as AuthEnv&{NID_ENCRYPTION_KEY?:string});
}
