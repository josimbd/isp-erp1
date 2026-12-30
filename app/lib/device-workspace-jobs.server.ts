import {hasPermission,type AuthEnv} from "./auth.server";
import {deviceContext,deviceInventory} from "./device-workspace.server";
import {allowed,tabs,type Tab,type Device} from "./device-workspace";
import {unavailable} from "./mikrotik-workspace.server";

type Scope=Awaited<ReturnType<typeof deviceContext>>;
type Item={id?:number;name:string;kind?:string;status?:string;details?:string};
export async function deviceRows(env:AuthEnv,s:Scope,d:Device,tab:Tab,page:number):Promise<Item[]>{
  if(!Object.hasOwn(tabs,tab)||!allowed(s.disabled,"tab."+tab)||!s.grant(d.family,"view",d))return unavailable(403,"Tab unavailable.");
  if(!Number.isSafeInteger(page)||page<0)return unavailable(400,"Invalid page.");
  const db=env.DB;
  if(tab==="queue")return (await db.prepare("SELECT id,operation name,status,transport kind,last_error details FROM network_workspace_jobs WHERE tenant_id=? AND device_id=? ORDER BY id DESC LIMIT 101 OFFSET ?").bind(s.tenant,d.id,page*100).all<Item>()).results;
  if(tab==="discovery"){
    if(d.family==="olt")return (await db.prepare("SELECT id,coalesce(pon_name,cast(pon_number AS text)) name,'PON' kind,status FROM olt_pon_ports WHERE device_id=? ORDER BY pon_number,id LIMIT 101 OFFSET ?").bind(d.id,page*100).all<Item>()).results;
    return (await db.prepare("SELECT coalesce(if_name,cast(if_index as text)) name,if_descr details,'Interface' kind,oper_status status FROM nms_discovered_interfaces WHERE device_id=? ORDER BY if_index LIMIT 101 OFFSET ?").bind(d.id,page*100).all<Item>()).results;
  }
  if(["unmapped","clients"].includes(tab)){
    if(!hasPermission(s.actor,"customers.view"))return unavailable(403,"Client access required.");
    if(d.family!=="olt")return [];
    if(tab==="clients")return (await db.prepare("SELECT o.id,c.username name,o.pon_port_key kind,o.status FROM nms_olt_onus o JOIN nms_onu_pppoe_mappings m ON m.onu_id=o.id JOIN customers c ON c.id=m.customer_id WHERE o.olt_device_id=? AND c.archived_at IS NULL AND (? OR (c.branch_id IS ? AND (? IS NULL OR c.pop_id IS ?))) ORDER BY c.username,o.id LIMIT 101 OFFSET ?").bind(d.id,Number(s.access.head),d.branch_id,d.pop_id,d.pop_id,page*100).all<Item>()).results;
    return (await db.prepare("SELECT o.id,coalesce(nullif(o.serial_number,''),o.onu_key) name,o.pon_port_key kind,o.status,o.last_seen_at details FROM nms_olt_onus o WHERE o.olt_device_id=? AND NOT EXISTS(SELECT 1 FROM nms_onu_pppoe_mappings m WHERE m.onu_id=o.id AND m.customer_id IS NOT NULL) ORDER BY o.pon_port_key,o.onu_key LIMIT 101 OFFSET ?").bind(d.id,page*100).all<Item>()).results;
  }
  return [];
}
export async function deviceOperation(env:AuthEnv,s:Scope,body:{id:number;family:string;op:string;requestId?:string;subject?:number;username?:string},request?:Request){
  const inventory=await deviceInventory(env,s);
  const d=inventory.devices.find(x=>x.family===body.family&&x.id===body.id);
  if(!d||d.family==="mikrotik"||!d.canEdit||!allowed(s.disabled,"action."+body.op))return unavailable(403,"Operation unavailable.");
  if(!s.access.head&&!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id IS ?) AND access_level IN ('write','full') UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=? AND pop_id=? AND ? IS NULL").bind(s.actor.staffId,d.branch_id,d.pop_id,s.actor.staffId,d.pop_id,d.branch_id).first())return unavailable(403,"Location requires write access.");
  const db=env.DB;
  if(["retry","cancel"].includes(body.op)){
    if(!allowed(s.disabled,"tab.queue"))return unavailable(403,"Queue hidden.");
    const r=await db.prepare("UPDATE network_workspace_jobs SET status=?,lease=NULL,last_error=NULL,finished_at=NULL WHERE tenant_id=? AND device_id=? AND id=? AND status=?").bind(body.op==="retry"?"pending":"cancelled",s.tenant,d.id,body.subject??null,body.op==="retry"?"failed":"pending").run();
    if(!r.meta.changes)return unavailable(409,"Task state has changed.");return {message:"Task updated."};
  }
  if(body.op==="map"){
    if(!allowed(s.disabled,"tab.unmapped")||d.family!=="olt"||!hasPermission(s.actor,"customers.update")||!hasPermission(s.actor,"customers.view")||typeof body.username!=="string")return unavailable(403,"ONU mapping unavailable.");
    const r=await db.prepare(`WITH candidate AS (SELECT id,username FROM customers WHERE archived_at IS NULL AND username=? AND branch_id IS ? AND (? IS NULL OR pop_id IS ?))
      INSERT INTO nms_onu_pppoe_mappings(onu_id,customer_id,pppoe_username,confidence) SELECT o.id,c.id,c.username,'manual'
      FROM nms_olt_onus o,candidate c WHERE o.id=? AND o.olt_device_id=? AND (SELECT count(*) FROM candidate)=1
      ON CONFLICT(onu_id) DO UPDATE SET customer_id=excluded.customer_id,pppoe_username=excluded.pppoe_username,confidence='manual' WHERE customer_id IS NULL`).bind(body.username.trim(),d.branch_id,d.pop_id,d.pop_id,body.subject??null,d.id).run();
    if(!r.meta.changes)return unavailable(409,"Select an unmapped ONU and a unique client in its location.");return {message:"ONU linked to ERP client."};
  }
  if(["probe","sync"].includes(body.op)&&!await db.prepare("SELECT 1 FROM network_devices WHERE id=? AND lower(trim(coalesce(status,''))) NOT IN ('archived','inactive','disabled','retired')").bind(d.id).first())return unavailable(409,"Device polling is inactive.");
  if(body.op==="sync"&&d.collection?.discovery===false)return unavailable(409,"Auto discovery is off for this device.");
  if(!["probe","sync"].includes(body.op)||!allowed(s.disabled,"tab.setup")||!["pull","both"].includes(d.direction)||!d.modes.some(m=>m.enabled)||!body.requestId||!/^[a-f0-9-]{36}$/i.test(body.requestId))return unavailable(400,"A configured read transport and request ID are required.");
  if(body.op==="sync"&&(env as typeof env&{JOSLINK_COMMERCIAL_PROVISIONING?:string}).JOSLINK_COMMERCIAL_PROVISIONING==="true"){
    const prior=await db.prepare("SELECT id,status,operation FROM network_workspace_jobs WHERE tenant_id=? AND device_id=? AND request_id=?").bind(s.tenant,d.id,body.requestId).first<{id:number;status:string;operation:string}>();
    if(prior){if(prior.operation!==body.op)return unavailable(409,"Request ID already used.");return {message:"Task "+prior.id+" · "+prior.status};}
    const blocked=await import("./joslink-commercial-provisioning.server").then(m=>m.requireJoslinkProvisioning(env,request));if(blocked)throw blocked;
  }
  await db.prepare("INSERT INTO network_workspace_jobs(tenant_id,device_id,request_id,operation,staff_id) VALUES(?,?,?,?,?) ON CONFLICT(tenant_id,device_id,request_id) DO NOTHING").bind(s.tenant,d.id,body.requestId,body.op,s.actor.staffId).run();
  const task=await db.prepare("SELECT id,status,operation FROM network_workspace_jobs WHERE tenant_id=? AND device_id=? AND request_id=?").bind(s.tenant,d.id,body.requestId).first<{id:number;status:string;operation:string}>();
  if(!task||task.operation!==body.op)return unavailable(409,"Request ID already used.");
  return {message:"Task "+task.id+" · "+task.status};
}
