import {studioWritesFor} from "./ui-fields.server";
import type { CollectorTelemetryEnv } from "./collector-telemetry.server";
import {readRouterCard} from "./router-card.server";
import {routerEvidenceColumns} from "./router-connection-evidence.server";
import {routerCollection} from "./mikrotik-collection.server";
import {effectiveRouterPolicy} from "./device-visibility.server";
import {vendors} from "./network-vendors.server";
import {deviceOverrides} from "./device-visibility.server";
import {featureEnabled} from "./enterprise-controls.server";
import {hardwareAccess} from "./hardware-permissions.server";
import {hardwareAllowed,type HardwareRight} from "./hardware-permissions";
import {hasPermission,type AuthEnv,type StaffSession} from "./auth.server";
import {encryptNmsSnmpCredential} from "./nms-snmp-secret.server";
import {tenantForWorkspace,unavailable,workspacePolicy} from "./mikrotik-workspace.server";
import {allowed,commonDriver,commonModes,connectionMode,deviceModeAllowed,deviceModes,families,normalizeInventoryView,rightsKeys,type Family,type Inventory,type InventoryView,type Device,type Mode,type Vendor} from "./device-workspace";
import {collectionFeatures,collectionPreset,type CollectionPolicy} from "./mikrotik-collection";

type Env=AuthEnv&CollectorTelemetryEnv&{NID_ENCRYPTION_KEY?:string};
type Place={branch_id:number|null;pop_id:number|null};
type StoredMode=Omit<Mode,"secret"|"hasSecret">&{cipher?:string};
type Config={modes:StoredMode[];direction:string;interval:number|null;retries:number|null;collection?:CollectionPolicy;timeout?:number|null};
type InventoryRow=Place&{id:number;name:string;status:string|null;kind:string;brand:string;location:string;firmware_version:string|null;last_seen:string|null;config_json:string|null;role:string|null;vendor_key:string|null;revision:number|null};
export async function deviceContext(env:Env,actor:StaffSession){
  if(!await featureEnabled(env,"network_device_workspace"))return unavailable(404,"Device management is off.");
  const tenant=await tenantForWorkspace(env),access=await hardwareAccess(env.DB,actor);
  const disabled=await deviceOverrides(env.DB,tenant,actor.role);
  if(!await featureEnabled(env,"mikrotik_workspace"))disabled.push("family.mikrotik");
  function grant(f:Family,op:"view"|"add"|"edit",place?:Place){
    return allowed(disabled,"family."+f)&&hardwareAllowed(access,(f+"."+op) as HardwareRight,place?.branch_id,place?.pop_id)&&
      (access.head||hasPermission(actor,"network."+f+"."+(op==="view"?"view":"manage")));
  }
  const scope={tenant,access,disabled,actor,grant};return scope;
}
type Scope=Awaited<ReturnType<typeof deviceContext>>;
export async function deviceWorkspaceVisible(env:Env,actor:StaffSession){
  const scope=await deviceContext(env,actor);
  return Object.keys(families).some(f=>scope.grant(f as Family,"view"));
}
function viewMode({cipher,...mode}:StoredMode,edit:boolean):Mode {
  return {...mode,host:edit?mode.host:"",port:edit?mode.port:"",username:edit?mode.username:"",profile:edit?mode.profile:undefined,hasSecret:edit&&!!cipher};
}
const scopedInventoryBase=`SELECT d.id,d.name,d.status,lower(coalesce(d.device_type,d.type)) kind,coalesce(d.vendor,d.brand,'') brand,
 d.branch_id,d.pop_id,coalesce(p.name,b.name,'') location,d.firmware_version,d.last_seen,m.config_json,m.role,m.vendor_key,m.revision
 FROM network_devices d JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
 LEFT JOIN network_workspace_devices m ON m.device_id=d.id LEFT JOIN branches b ON b.id=d.branch_id LEFT JOIN pops p ON p.id=d.pop_id
 WHERE (m.tenant_id IS NULL OR m.tenant_id=i.tenant_id)
 AND (lower(coalesce(d.device_type,d.type))<>'router' OR d.mikrotik_router_id IS NULL)`;
const scopedInventory=scopedInventoryBase+" AND lower(coalesce(d.status,''))<>'archived'";
function familyOf(row:InventoryRow,catalog:Vendor[]):Family|undefined{
  const mapped=catalog.find(v=>v.key===row.vendor_key)?.family;
  if(mapped)return mapped;
  if(row.kind==="router")return /mikrotik/i.test(row.brand)?undefined:"switch";
  if(["olt","switch","collector"].includes(row.kind))return row.kind as Family;
}
async function writeScope(env:Env,s:Scope,f:Family,place:Place,edit:boolean){
  if(!s.grant(f,"view",place)||!s.grant(f,edit?"edit":"add",place))return unavailable(403,"Location outside your permissions.");
  if(!s.access.head&&!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id IS ?) AND access_level IN ('write','full') UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=? AND pop_id=? AND ? IS NULL LIMIT 1").bind(s.actor.staffId,place.branch_id,place.pop_id,s.actor.staffId,place.pop_id,place.branch_id).first())return unavailable(403,"Location requires write access.");
}
export async function deviceInventory(env:Env,s:Scope,view?:InventoryView):Promise<Inventory>{
  if(view!==undefined&&normalizeInventoryView(view)!==view)return unavailable(400,"Unknown inventory view.");
  const db=env.DB,catalog=await vendors(db,s.tenant);
  if(!s.access.head&&!Object.keys(families).some(f=>s.grant(f as Family,"view")))return unavailable(403,"Device access required.");
  const archived=view==="archived";
  // Inventory visibility is a list filter. Omitted views retain the existing
  // active device set used by command, collector and inspector endpoints.
  const routerVisibility=view==="active"?" AND NOT EXISTS(SELECT 1 FROM erp_mikrotik_router_visibility v WHERE v.router_id=r.id AND v.is_hidden=1)"
    :view==="hidden"?" AND EXISTS(SELECT 1 FROM erp_mikrotik_router_visibility v WHERE v.router_id=r.id AND v.is_hidden=1)":"";
  const [legacy,routers,branches,pops]=await Promise.all([
    view==="hidden"?Promise.resolve({results:[] as InventoryRow[]}):db.prepare((archived?scopedInventoryBase+" AND lower(coalesce(d.status,''))='archived'":scopedInventory)+" ORDER BY d.name").bind(s.tenant).all<InventoryRow>(),
    s.grant("mikrotik","view")?db.prepare(`SELECT r.id,r.name,r.branch_id,r.pop_id,coalesce(p.name,b.name,'') location,m.role,
     ${archived?"NULL":env.COLLECTOR_TELEMETRY_MODE?"(SELECT max(n.last_seen_at) FROM network_ingest_routers n WHERE n.mikrotik_router_id=r.id AND n.is_active=1)":"(SELECT max(t.received_at) FROM network_ingest_routers n JOIN network_router_telemetry t ON t.router_id=n.id WHERE n.mikrotik_router_id=r.id AND n.is_active=1)"} seen
     FROM erp_mikrotik_routers r LEFT JOIN branches b ON b.id=r.branch_id LEFT JOIN pops p ON p.id=r.pop_id LEFT JOIN mikrotik_managed_routers m ON m.router_id=r.id
     WHERE ${archived?"coalesce(r.is_active,0)<>1":"r.is_active=1"} AND (m.tenant_id=? OR m.router_id IS NULL)${routerVisibility}${view?" AND EXISTS(SELECT 1 FROM reseller_wallet_installation i WHERE i.singleton=1 AND i.tenant_id=?)":""} ORDER BY r.name`).bind(...(view?[s.tenant,s.tenant]:[s.tenant])).all<Place&{id:number;name:string;location:string;role:string|null;seen:string|null}>():{results:[]},
    db.prepare("SELECT id,name FROM branches WHERE status='active' ORDER BY name").all<{id:number;name:string}>(),
    db.prepare("SELECT id,name,branch_id FROM pops WHERE status='active' ORDER BY name").all<{id:number;name:string;branch_id:number|null}>()
  ]);
  const devices:Device[]=[];
  for(const r of legacy.results){
    const family=familyOf(r,catalog);if(!family||!s.grant(family,"view",r))continue;
    const config:Config=r.config_json?JSON.parse(r.config_json):{modes:[],direction:"off",interval:null,retries:null};
    const vendor=catalog.find(v=>v.key===r.vendor_key);
    const canEdit=!archived&&s.grant(family,"edit",r)&&allowed(s.disabled,"action.edit")&&(s.access.head||!!await db.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id IS ?) AND access_level IN ('write','full') UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=? AND pop_id=? AND ? IS NULL").bind(s.actor.staffId,r.branch_id,r.pop_id,s.actor.staffId,r.pop_id,r.branch_id).first());
    devices.push({id:r.id,name:r.name,inactive:["inactive","disabled","retired","archived"].includes(String(r.status??"").trim().toLowerCase()),family,vendor:vendor?.label||r.brand||r.kind,vendorKey:vendor?.key??null,role:r.role||r.kind,
      branch_id:r.branch_id,pop_id:r.pop_id,location:r.location,modes:config.modes.filter(m=>deviceModeAllowed(s.disabled,m.key)).map(m=>viewMode(m,canEdit)),
      collection:config.collection??collectionPreset(true),timeout:config.timeout??null,
      interval:archived?null:config.interval,retries:config.retries,direction:archived?"off":config.direction,revision:r.revision??0,seen:r.last_seen,online:null,canEdit,metrics:{"OS version":r.firmware_version}});
  }
  if(!archived){
  const ids=JSON.stringify(devices.map(d=>d.id));
  const [samples,onus,pons]=await Promise.all([
    db.prepare(`SELECT device_id,metric_key,coalesce(metric_value,metric_text) value,source_timestamp FROM (SELECT *,row_number() OVER(PARTITION BY device_id,metric_key ORDER BY julianday(source_timestamp) DESC,id DESC) rank FROM nms_metric_samples WHERE entity_kind='device' AND device_id IN(SELECT value FROM json_each(?))) WHERE rank=1`).bind(ids).all<{device_id:number;metric_key:string;value:string|number|null;source_timestamp:string}>(),
    db.prepare("SELECT olt_device_id id,sum(status='online') online,sum(status='los') los,max(last_seen_at) seen FROM nms_olt_onus WHERE olt_device_id IN(SELECT value FROM json_each(?)) GROUP BY olt_device_id").bind(ids).all<{id:number;online:number;los:number;seen:string}>(),
    db.prepare("SELECT device_id id,sum(lower(status) IN ('up','active','online')) active FROM olt_pon_ports WHERE device_id IN(SELECT value FROM json_each(?)) GROUP BY device_id").bind(ids).all<{id:number;active:number}>()
  ]);
  for(const d of devices){
    for(const m of samples.results.filter(r=>r.device_id===d.id)){d.metrics[m.metric_key]=m.value;if(!d.seen||Date.parse(m.source_timestamp)>Date.parse(d.seen))d.seen=m.source_timestamp}
    const onu=onus.results.find(r=>d.family==="olt"&&r.id===d.id),pon=pons.results.find(r=>d.family==="olt"&&r.id===d.id);
    if(onu){d.metrics["ONUs online"]=onu.online;d.metrics["ONUs LOS"]=onu.los;if(!d.seen||Date.parse(onu.seen)>Date.parse(d.seen))d.seen=onu.seen}
    if(pon)d.metrics["Active PON ports"]=pon.active;
  }
  }
  let evidenceColumns:Awaited<ReturnType<typeof routerEvidenceColumns>>|undefined;
  for(const r of routers.results){
    if(!s.grant("mikrotik","view",r))continue;
    if(archived){
      devices.push({id:r.id,name:r.name,family:"mikrotik",vendor:"MikroTik RouterOS",vendorKey:"mikrotik",role:r.role??"Router",branch_id:r.branch_id,pop_id:r.pop_id,location:r.location,
        modes:[],interval:null,retries:null,direction:"off",revision:0,seen:null,online:null,canEdit:false,metrics:{}});
      continue;
    }
    const source=await workspacePolicy(db,s.tenant,r.id);
    const policy=effectiveRouterPolicy(source.policy,s.disabled);
    const collected=await routerCollection(db,"inventory",r.id);
    evidenceColumns??=await routerEvidenceColumns(db);
    const card=await readRouterCard(db,s.tenant,r.id,{...source,policy},collected,hasPermission(s.actor,"customers.view"),evidenceColumns,env);
    devices.push({id:r.id,name:r.name,family:"mikrotik",vendor:"MikroTik RouterOS",vendorKey:"mikrotik",role:r.role??"Router",branch_id:r.branch_id,pop_id:r.pop_id,location:r.location,
      collection:collected,modes:policy.routes.filter(m=>allowed(s.disabled,"mode."+m.key)).map(m=>({...m,username:"",host:"",port:"",verify:true})),interval:policy.interval,retries:policy.retries,direction:policy.pull?(policy.push?"both":"pull"):policy.push?"push":"off",revision:0,seen:card.seen,online:card.online,card,canEdit:s.grant("mikrotik","edit",r)&&allowed(s.disabled,"action.edit"),metrics:card.metrics});
  }
  for(const d of devices){if(archived||d.card||d.inactive)continue;const when=d.seen?Date.parse(d.seen.includes("T")?d.seen:d.seen.replace(" ","T")+"Z"):NaN;d.online=d.interval&&Number.isFinite(when)?Date.now()-when<=d.interval*1000:null}
  const canAdd=(Object.keys(families) as Family[]).filter(f=>s.grant(f,"view")&&s.grant(f,"add")&&allowed(s.disabled,"action.add"));
  return {...(view?{inventoryView:view}:{}),devices:devices.sort((a,b)=>a.name.localeCompare(b.name)),vendors:catalog.filter(v=>s.grant(v.family,"view")).map(v=>({...v,commonDrivers:(v.family==="switch"||v.family==="olt")?Object.fromEntries(commonModes.flatMap(k=>{const driver=commonDriver(v,k,s.disabled);return driver?[[k,driver]]:[]})):undefined,modes:(v.family==="mikrotik"&&v.key==="mikrotik"&&!v.modes.includes("cf_direct")?[...v.modes,"cf_direct"]:v.modes).filter(m=>deviceModeAllowed(s.disabled,m))})),disabled:s.disabled,canAdmin:s.access.head,canClients:hasPermission(s.actor,"customers.view"),canUpdateClients:hasPermission(s.actor,"customers.update"),canAdd,roles:["Core","Gateway","Branch","POP","OLT"],
    branches:branches.results.filter(b=>s.access.head||s.access.grants.some(g=>g.branch_id===b.id)),
    pops:pops.results.filter(p=>s.access.head||s.access.grants.some(g=>g.branch_id===p.branch_id&&(g.pop_id===null||g.pop_id===p.id)))};
}
export type DeviceInventoryFields={vendor:string;model:string;serial_number:string;management_host:string;management_port:number|null;pon_port_count:number;notes:string};
export type DeviceInput={studio_fields?:Record<string,string>;id?:number;name:string;vendorKey:string;role:string;branch_id:number|null;pop_id:number|null;revision:number;direction:string;interval:number;retries:number;modes:Mode[];requestId:string;layout?:"common";collection?:CollectionPolicy;timeout?:number|null;inventory?:DeviceInventoryFields};
export async function saveDevice(env:Env,s:Scope,v:DeviceInput,request?:Request){
  const db=env.DB,catalog=await vendors(db,s.tenant),vendor=catalog.find(a=>a.key===v.vendorKey);
  if(!vendor||vendor.family==="mikrotik"||!s.grant(vendor.family,"view")||!allowed(s.disabled,v.id?"action.edit":"action.add"))return unavailable(403,"Device configuration unavailable.");
  if(v.id!==undefined&&(!Number.isSafeInteger(v.id)||v.id<1))return unavailable(400,"Invalid device ID.");
  if(!v||typeof v.name!=="string"||!v.name.trim()||v.name.length>128||!["Core","Branch","POP","Gateway","OLT"].includes(v.role)||!["both","push","pull","off"].includes(v.direction)||
    !Number.isSafeInteger(v.interval)||v.interval<1||!Number.isSafeInteger(v.retries)||v.retries<0||!Number.isSafeInteger(v.revision)||v.revision<0||
    typeof v.requestId!=="string"||!/^[a-f0-9-]{36}$/i.test(v.requestId)||[v.branch_id,v.pop_id].some(n=>n!==null&&(!Number.isSafeInteger(n)||n<1)))return unavailable(400,"Invalid device settings.");
  await writeScope(env,s,vendor.family,v,!!v.id);
  if(!v.id){const commercialBlock=(env as typeof env&{JOSLINK_COMMERCIAL_PROVISIONING?:string}).JOSLINK_COMMERCIAL_PROVISIONING==="true"?await import("./joslink-commercial-provisioning.server").then(m=>m.requireJoslinkProvisioning(env,request)):null;if(commercialBlock)throw commercialBlock;}
  if(v.branch_id!==null&&!await db.prepare("SELECT 1 FROM branches WHERE id=? AND status='active'").bind(v.branch_id).first()||
    v.pop_id!==null&&!await db.prepare("SELECT 1 FROM pops WHERE id=? AND branch_id IS ? AND status='active'").bind(v.pop_id,v.branch_id).first())return unavailable(400,"Invalid Branch / POP assignment.");
  const existing=v.id?await db.prepare(scopedInventory+" AND d.id=?").bind(s.tenant,v.id).first<InventoryRow>():null;
  if(v.role==="Branch"&&v.branch_id===null||v.role==="POP"&&v.pop_id===null)return unavailable(400,"Choose the assigned location.");
  if(existing&&!v.inventory&&(existing.branch_id!==v.branch_id||existing.pop_id!==v.pop_id))return unavailable(409,"Transfer linked devices through the location assignment workflow.");
  if(v.id){if(!existing||familyOf(existing,catalog)!==vendor.family)return unavailable(403,"Device unavailable.");await writeScope(env,s,vendor.family,existing,true)}
  if((existing?.revision??0)!==v.revision)return unavailable(409,"Device changed. Reload and try again.");
  const previous:Partial<Config>=existing?.config_json?JSON.parse(existing.config_json):{};
  const old=previous.modes??[];
  const common=v.layout==="common"&&(vendor.family==="olt"||vendor.family==="switch");
  const legacy=(m:StoredMode)=>!deviceModeAllowed(s.disabled,m.key)||(common&&!connectionMode(m.key));
  if(v.collection!==undefined&&(!v.collection||collectionFeatures.some(k=>typeof v.collection![k]!=="boolean")))return unavailable(400,"Invalid monitoring settings.");
  if(v.timeout!=null&&(!Number.isSafeInteger(v.timeout)||v.timeout<1||v.timeout>300))return unavailable(400,"Invalid connection timeout.");
  if(!Array.isArray(v.modes)||(!v.modes.length&&!old.some(legacy)&&!(common&&v.inventory&&v.direction==="off"))||v.modes.some(m=>!m||typeof m!=="object")||new Set(v.modes.map(x=>x.key)).size!==v.modes.length)return unavailable(400,"Choose unique connection modes.");
  const modes:StoredMode[]=[];
  for(const m of v.modes){
    const mode=connectionMode(m.key);
    const supported=common?mode&&(commonDriver(vendor,mode,s.disabled)===m.key||vendor.modes.includes(m.key)):vendor.modes.includes(m.key);
    if(!supported||!deviceModeAllowed(s.disabled,m.key)||!Object.hasOwn(deviceModes,m.key)||m.enabled!==true)return unavailable(400,"Unsupported connection mode.");
    const host=String(m.host??"").trim(),port=String(m.port??""),username=String(m.username??"").trim(),profile=String(m.profile??""),secret=m.secret??"";
    const agent=m.key==="outbound_agent"||m.key==="heartbeat";
    if(!agent&&(!host||host.length>253||/[\s/?#@\\]/.test(host)||!/^\d{1,5}$/.test(port)||Number(port)<1||Number(port)>65535))return unavailable(400,"Enter a valid host and port.");
    if(typeof secret!=="string"||secret.length>8192||username.length>128||profile.length>256)return unavailable(400,"Invalid credential.");
    const prev=old.find(x=>x.key===m.key&&x.host===host&&x.port===port&&x.username===username&&x.profile===profile);
    const cipher=secret?await encryptNmsSnmpCredential(secret,env.NID_ENCRYPTION_KEY):prev?.cipher;
    if(!cipher&&!agent&&!["tunnel","tunnel_rest"].includes(m.key))return unavailable(400,"Credentials required for "+deviceModes[m.key]+".");
    if(["olt_web","restconf","api_ssl","direct_rest","tunnel_rest"].includes(m.key)&&m.verify!==true)return unavailable(400,"TLS verification required.");
    modes.push({key:m.key,enabled:true,host,port,username,profile,verify:!!m.verify,cipher});
  }
  if(common&&existing?.vendor_key&&existing.vendor_key!==vendor.key&&old.some(legacy))return unavailable(409,"Retained connections belong to the saved vendor profile.");
  old.forEach((m,index)=>{if(legacy(m))modes.splice(Math.min(index,modes.length),0,m)});
  const config=JSON.stringify({...previous,modes,interval:v.interval,retries:v.retries,direction:v.direction,collection:v.collection??previous.collection,timeout:v.timeout===undefined?previous.timeout:v.timeout});
  const op=v.requestId,loc=[v.branch_id,v.pop_id],name=v.name.trim(),statements:D1PreparedStatement[]=[];
  if(v.id){
    statements.push(v.revision?db.prepare("UPDATE network_workspace_devices SET config_json=?,vendor_key=?,role=?,revision=revision+1,last_operation=? WHERE tenant_id=? AND device_id=? AND revision=?").bind(config,vendor.key,v.role,op,s.tenant,v.id,v.revision):
      db.prepare("INSERT OR IGNORE INTO network_workspace_devices SELECT ?,id,?,?,?,1,? FROM network_devices WHERE id=?").bind(s.tenant,vendor.key,v.role,config,op,v.id));
    statements.push(db.prepare("UPDATE network_devices SET name=?,branch_id=?,pop_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND changes()=1").bind(name,...loc,v.id));
  }else{
    statements.push(db.prepare("INSERT INTO network_devices(name,type,device_type,vendor,branch_id,pop_id,status,created_by) SELECT ?,?,?,?,?,?,'unknown',? WHERE NOT EXISTS(SELECT 1 FROM network_devices WHERE lower(name)=lower(?) AND branch_id IS ? AND pop_id IS ? AND lower(coalesce(status,''))<>'archived')").bind(name,vendor.family,vendor.family,vendor.label,...loc,s.actor.staffId,name,...loc));
    statements.push(db.prepare("INSERT INTO network_workspace_devices SELECT ?,last_insert_rowid(),?,?,?,1,? WHERE changes()=1").bind(s.tenant,vendor.key,v.role,config,op));
  }
  if(v.inventory){
    const d=v.inventory;
    if(!common||[d.vendor,d.model,d.serial_number,d.management_host,d.notes].some(x=>typeof x!=="string")||d.vendor.length>80||d.model.length>100||d.serial_number.length>100||d.management_host.length>253||d.notes.length>500||
      (d.management_port!==null&&(!Number.isInteger(d.management_port)||d.management_port<1||d.management_port>65535))||!Number.isInteger(d.pon_port_count)||d.pon_port_count<0||d.pon_port_count>512||(vendor.family!=="olt"&&d.pon_port_count!==0))return unavailable(400,"Invalid device inventory fields.");
    statements.push(db.prepare("UPDATE network_devices SET vendor=?,model=?,serial_number=?,management_host=?,management_port=?,pon_port_count=?,notes=? WHERE changes()=1 AND id=(SELECT device_id FROM network_workspace_devices WHERE tenant_id=? AND last_operation=?)").bind(d.vendor,d.model,d.serial_number,d.management_host,d.management_port,d.pon_port_count,d.notes,s.tenant,op));
  }
  statements.push(...await studioWritesFor(env,"network",s.actor.staffId,v.studio_fields,
    {sql:"SELECT device_id FROM network_workspace_devices WHERE changes()=1 AND tenant_id=? AND last_operation=?",args:[s.tenant,op]},v.id));
  const [claim]=await db.batch(statements);if(!claim.meta.changes)return unavailable(409,"Duplicate name or stale revision.");
  return await db.prepare("SELECT device_id id,revision FROM network_workspace_devices WHERE tenant_id=? AND last_operation=?").bind(s.tenant,op).first();
}
export async function saveVisibility(db:D1Database,s:Scope,disabled:unknown){
  if(!s.access.head)return unavailable(403,"Administrator required.");
  if(!Array.isArray(disabled)||disabled.some(k=>!rightsKeys.includes(k)))return unavailable(400,"Invalid visibility settings.");
  await db.prepare("INSERT INTO network_workspace_visibility VALUES(?,'*',?,1) ON CONFLICT(tenant_id,role) DO UPDATE SET disabled_json=excluded.disabled_json,revision=revision+1").bind(s.tenant,JSON.stringify([...new Set(disabled)])).run();
}
