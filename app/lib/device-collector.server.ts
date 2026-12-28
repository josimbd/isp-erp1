import type { CollectorTelemetryEnv } from "./collector-telemetry.server";
import {digestHex,safeSecretEqual,type AuthEnv} from "./auth.server";
import {featureEnabled} from "./enterprise-controls.server";
import {tenantForWorkspace,unavailable} from "./mikrotik-workspace.server";
import {collectionPreset,type CollectionPolicy} from "./mikrotik-collection";
import {modeOrder,type Mode} from "./device-workspace";
import {readBackupJson,collectorNetworkBackup} from "./network-config-backup.server";
import {collectionPermitted} from "./collector-policy.server";

export async function collectorTasks(request:Request,env:AuthEnv & CollectorTelemetryEnv){
  const headers={"Cache-Control":"no-store"};
  try{
    if(request.method!=="POST"||!await featureEnabled(env,"network_device_workspace"))return unavailable(404,"Unavailable.");
    const token=(request.headers.get("Authorization")??"").replace(/^Bearer /,"");
    if(!/^[0-9a-f]{64}$/i.test(token))return unavailable(401,"Agent token required.");
    const body=await readBackupJson(request) as {device_id:number;tenant_id?:unknown;op:string;job_id:number;lease:string;status:string;modes:string[]}&Record<string,unknown>;if(!body||!Number.isSafeInteger(body.device_id)||body.tenant_id!==undefined)return unavailable(400,"Invalid device.");
    const db=env.DB,hash=await digestHex(token),tenant=await tenantForWorkspace(env);
    const agent=await db.prepare(`SELECT a.id,a.token_hash,d.config_json,v.family FROM nms_agent_registrations a JOIN nms_agent_device_map m ON m.agent_id=a.id
     JOIN network_workspace_devices d ON d.device_id=m.device_id AND d.tenant_id=? JOIN network_workspace_vendors v ON v.vendor_key=d.vendor_key
     LEFT JOIN network_workspace_vendor_profiles vp ON vp.vendor_key=v.vendor_key
     JOIN network_devices n ON (vp.tenant_id=d.tenant_id OR (vp.vendor_key IS NULL AND substr(v.vendor_key,1,7)<>'custom_')) AND n.id=d.device_id AND lower(trim(coalesce(n.status,''))) NOT IN ('archived','inactive','disabled','retired') WHERE m.device_id=? AND a.token_hash=? AND a.is_active=1`).bind(tenant,body.device_id,hash).first<{id:number;token_hash:string;config_json:string;family:string}>();
    if(!agent||!safeSecretEqual(hash,agent.token_hash))return unavailable(403,"Device not assigned to agent.");
    const config=JSON.parse(agent.config_json) as {direction:string;interval:number;retries:number;modes:Mode[];collection?:CollectionPolicy;timeout?:number};
    const setting=await db.prepare("SELECT disabled_json FROM network_workspace_visibility WHERE tenant_id=? AND role='*'").bind(tenant).first<string>("disabled_json");
    const disabled:string[]=setting?JSON.parse(setting):[];
    if(disabled.includes("family."+agent.family)||disabled.includes("tab.setup")||!["both","pull"].includes(config.direction))return unavailable(403,"Device collection disabled.");
    if(typeof body.op==="string"&&body.op.startsWith("backup_")){
      if(disabled.includes("action.export"))return unavailable(403,"Device exports disabled.");
      return await collectorNetworkBackup(env,{tenant,deviceId:body.device_id,agentId:agent.id,tokenHash:hash},body);
    }
    const now=Math.floor(Date.now()/1000),id=body.device_id;
    if(body.op==="ack"){
      if(!Number.isSafeInteger(body.job_id)||typeof body.lease!=="string"||!["completed","failed"].includes(body.status))return unavailable(400,"Invalid acknowledgement.");
      // Only an agent that claimed this lease can report its outcome.
      const message=body.status==="failed"?"Collector could not complete the selected transport.":null;
      const result=await db.prepare(`UPDATE network_workspace_jobs SET status=CASE WHEN ?='failed' AND attempt<=? THEN 'pending' ELSE ? END,
       last_error=?,finished_at=CASE WHEN ?='completed' OR attempt>? THEN CURRENT_TIMESTAMP END,lease=NULL,lease_until=NULL
       WHERE tenant_id=? AND device_id=? AND id=? AND status='running' AND lease=? AND lease_until>=?`).bind(body.status,config.retries,body.status,message,body.status,config.retries,tenant,id,body.job_id,agent.id+"."+body.lease,now).run();
      if(!result.meta.changes)return unavailable(409,"Lease expired or already acknowledged.");
      if(agent.family==="olt"){
        const {reportOptics}=await import("../../src/core/opticalEvents.server");
        await reportOptics(db,tenant,"inventory:"+id,body.status==="completed");
      }
      return Response.json({ok:true},{headers});
    }
    if(body.op!=="poll"||!Array.isArray(body.modes)||!body.modes.every((m:unknown)=>typeof m==="string"))return unavailable(400,"Declare supported read transports.");
    if(!await collectionPermitted(db,[["collector",agent.id],["device",id]]))
      return Response.json({task:null,collect:false,paused:true,collection:collectionPreset(false)},{headers});
    const ordered=modeOrder(config.modes,body.modes,disabled);
    const collection=config.collection??collectionPreset(true);
    if(!ordered.length)return Response.json({task:null,collect:false,collection},{headers});
    // With discovery paused a scheduled collector may refresh only previously observed items.
    let known:string[]|undefined;
    if(!collection.discovery&&ordered.some(m=>["snmp","snmp2","snmp3"].includes(m))){
      if(agent.family==="switch")known=(await db.prepare("SELECT cast(if_index AS TEXT) k FROM switch_snmp_ports_latest WHERE device_id=? ORDER BY if_index LIMIT 1000").bind(id).all<{k:string}>()).results.map(r=>r.k);
      if(agent.family==="olt"&&env.COLLECTOR_TELEMETRY_MODE){
        const {readDeviceSnapshots}=await import("./collector-telemetry.server");
        known=(await readDeviceSnapshots<{sample_type:string;item_key:string}>(env,"olt",[id]))
          .map(row=>row.sample_type+":"+row.item_key).slice(0,4096);
      }else if(agent.family==="olt")known=(await db.prepare("SELECT DISTINCT sample_type||':'||item_key k FROM olt_connector_samples WHERE device_id=? ORDER BY k LIMIT 4096").bind(id).all<{k:string}>()).results.map(r=>r.k);
    }
    const blocked=collection.discovery===false?[...disabled,"action.sync"]:disabled;
    if(agent.family==="olt"&&ordered.some(mode=>["snmp","snmp2","snmp3"].includes(mode))){
      const {enterPoll,CircuitOpen}=await import("../../src/core/circuitBreaker");
      try{await enterPoll(db,tenant,"olt","inventory:"+id)}
      catch(e){
        if(e instanceof CircuitOpen)return Response.json({task:null,collect:false,paused:true,collection:collectionPreset(false),error:"[CIRCUIT_OPEN]"},{headers});
        throw e;
      }
    }
    const uuid=crypto.randomUUID(),lease=agent.id+"."+uuid;
    const results=await db.batch([
      db.prepare("UPDATE network_workspace_jobs SET status=CASE WHEN attempt<=? THEN 'pending' ELSE 'failed' END,lease=NULL,lease_until=NULL,last_error='Collector lease expired' WHERE tenant_id=? AND device_id=? AND status='running' AND lease_until<?").bind(config.retries,tenant,id,now),
      db.prepare(`UPDATE network_workspace_jobs SET status='running',attempt=attempt+1,lease=?,lease_until=?,transport=json_extract(?, '$['||(attempt % json_array_length(?))||']')
       WHERE tenant_id=? AND device_id=? AND id=(SELECT id FROM network_workspace_jobs WHERE tenant_id=? AND device_id=? AND status='pending'
       AND operation IN ('probe','sync') AND operation NOT IN(SELECT substr(value,8) FROM json_each(?) WHERE value LIKE 'action.%') ORDER BY id LIMIT 1)
       RETURNING id,operation,transport`).bind(lease,now+Math.max(1,config.interval),JSON.stringify(ordered),JSON.stringify(ordered),tenant,id,tenant,id,JSON.stringify(blocked))
    ]);
    return Response.json({collect:true,collection:{...collection,known},timeout:config.timeout??null,task:results[1].results[0]?{...results[1].results[0],lease:uuid,device_id:id}:null},{headers});
  }catch(e){if(e instanceof Response)return e;return Response.json({error:"Collector queue unavailable."},{status:503,headers})}
}
