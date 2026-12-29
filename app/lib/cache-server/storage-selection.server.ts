import {cacheFail,type CacheInstallation,type CacheScope} from "./identity.server";

export const CACHE_DISK_MAX=32;
// A conservative observation admission boundary, not physical verification.
// An old or missing inventory cannot authorize selection.
export const CACHE_DISK_MAX_AGE_MS=300000;
export type ObservedDisk={
 disk_id:string;label:string;mount_path:string|null;total_bytes:number;free_bytes:number;
 disk_type:"SSD"|"HDD"|"UNKNOWN";is_system:boolean;selectable:boolean;
};
type InventoryRow={inventory_json:string;observed_at_ms:number;revision:number};
type SelectionRow={desired_disk_ids_json:string;inventory_revision:number;revision:number;updated_at_ms:number};
const invalid=(message:string):never=>{throw cacheFail(400,message);};
function known(input:Record<string,unknown>,fields:string[]){
 if(Object.keys(input).some(k=>!fields.includes(k)))invalid("Unsupported storage field");
}
function diskId(value:unknown):string{
 if(typeof value!=="string"||! /^[a-f0-9]{64}$/.test(value))return invalid("Invalid opaque disk ID");
 return value;
}
function num(value:unknown,min=0):number{
 if(typeof value!=="number"||!Number.isSafeInteger(value)||value<min)return invalid("Invalid storage numeric field");return value;
}
const safeText=(value:unknown,max:number)=>{
 if(typeof value!=="string"||!value.trim()||value.length>max||/[\u0000-\u001f\u007f]/.test(value)||/(?:cache_|enroll_)[a-f0-9]{64}/i.test(value)||/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i.test(value)||/[a-f0-9]{32,}/i.test(value))return invalid("Invalid disk metadata");
 return value;
};
function mountPath(value:unknown,os:string|null){
 const path=safeText(value,240);
 if(os==="windows"){
  // Drive root only. UNC, device namespace, relative paths, ADS and arbitrary
  // Windows subdirectories are not accepted as a volume identity.
  if(!/^[a-zA-Z]:[\\/]$/.test(path))return invalid("Windows disk mount must be a drive root");
  return path[0].toUpperCase()+":\\";
 }
 if(os!=="ubuntu")return invalid("Disk inventory requires known Windows or Ubuntu OS");
 if(!path.startsWith("/")||path.includes("//")||path.includes("\\")||/[;'"|&$<>\x60%]/.test(path)||path.split("/").some(segment=>segment==="."||segment==="..")||path!==path.trim())
  return invalid("Unsafe local mount path");
 if(path!=="/"&&path.endsWith("/"))return invalid("Use canonical mount path");
 return path;
}
function protectedLinuxMount(path:string){
 return path==="/"||/^\/(?:boot|etc|usr|bin|sbin|lib(?:32|64)?|proc|sys|dev|run)(?:\/|$)/.test(path)||path==="/var"||path==="/home"||path==="/root";
}
export function parseDiskInventory(input:unknown,os:string|null):ObservedDisk[]{
 if(!Array.isArray(input)||input.length>CACHE_DISK_MAX)return invalid("Invalid disk inventory length");
 if(os!=="windows"&&os!=="ubuntu")return invalid("Disk inventory requires known Windows or Ubuntu OS");
 const ids=new Set<string>(),mounts=new Set<string>();
 const rows=input.map((raw):ObservedDisk=>{
  if(!raw||typeof raw!=="object"||Array.isArray(raw))return invalid("Invalid disk inventory entry");
  const row=raw as Record<string,unknown>;known(row,["disk_id","label","mount_path","total_bytes","free_bytes","disk_type","is_system","selectable"]);
  const disk_id=diskId(row.disk_id),label=safeText(row.label,120),mount_path=row.mount_path===null?null:mountPath(row.mount_path,os),total_bytes=num(row.total_bytes),free_bytes=num(row.free_bytes);
  const disk_type=row.disk_type;
  if(disk_type!=="SSD"&&disk_type!=="HDD"&&disk_type!=="UNKNOWN")return invalid("Invalid disk type");
  if(typeof row.is_system!=="boolean"||typeof row.selectable!=="boolean"||free_bytes>total_bytes||
   (row.selectable&&(row.is_system||disk_type==="UNKNOWN"||total_bytes===0||mount_path===null||(os==="ubuntu"&&protectedLinuxMount(mount_path)))))
   return invalid("Unsafe or unverified disk eligibility");
  const canonicalMount=mount_path===null?null:os==="windows"?mount_path.toLowerCase():mount_path;
  if(ids.has(disk_id)||(canonicalMount!==null&&mounts.has(canonicalMount)))return invalid("Duplicate disk identity or mount");
  ids.add(disk_id);if(canonicalMount!==null)mounts.add(canonicalMount);
  return {disk_id,label,mount_path,total_bytes,free_bytes,disk_type,is_system:row.is_system,selectable:row.selectable};
 });
 return rows.sort((a,b)=>a.disk_id.localeCompare(b.disk_id));
}
export async function storageSelectionInstalled(scope:CacheInstallation){
 const rows=await scope.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('cache_storage_inventory','cache_storage_selection')").all<{name:string}>();
 return rows.results.length===2;
}
// Called only within the authenticated fresh telemetry D1 batch. The base
// sync receipt and cadence guard roll back together if inventory fails.
export function storageInventoryWrite(scope:CacheInstallation,nodeId:string,requestId:string,inventory:ObservedDisk[],observedAt:number){
 const json=JSON.stringify(inventory);
 return scope.db.prepare(`INSERT INTO cache_storage_inventory(isp_id,node_id,inventory_json,observed_at_ms,request_id,revision) VALUES(?,?,?,?,?,1)
  ON CONFLICT(isp_id,node_id) DO UPDATE SET inventory_json=excluded.inventory_json,observed_at_ms=excluded.observed_at_ms,request_id=excluded.request_id,
    revision=CASE WHEN cache_storage_inventory.inventory_json<>excluded.inventory_json THEN cache_storage_inventory.revision+1 ELSE cache_storage_inventory.revision END`)
  .bind(scope.ispId,nodeId,json,observedAt,requestId);
}
async function latest(scope:CacheInstallation,nodeId:string){
 const [inventory,selection]=await Promise.all([
  scope.db.prepare("SELECT inventory_json,observed_at_ms,revision FROM cache_storage_inventory WHERE isp_id=? AND node_id=?").bind(scope.ispId,nodeId).first<InventoryRow>(),
  scope.db.prepare("SELECT desired_disk_ids_json,inventory_revision,revision,updated_at_ms FROM cache_storage_selection WHERE isp_id=? AND node_id=?").bind(scope.ispId,nodeId).first<SelectionRow>(),
 ]);
 return {inventory,selection};
}
const asDisk=(raw:string):ObservedDisk[]=>JSON.parse(raw) as ObservedDisk[];
const asIds=(raw:string):string[]=>JSON.parse(raw) as string[];
const staleAt=(observedAt:number|null,now:number)=>observedAt===null||observedAt>now||now-observedAt>CACHE_DISK_MAX_AGE_MS;
function eligibility(d:ObservedDisk,stale:boolean){
 const reason_code=d.is_system?"SYSTEM":d.disk_type==="UNKNOWN"?"UNVERIFIED":!d.selectable||d.total_bytes<=0||d.mount_path===null?"UNSELECTABLE":stale?"STALE":null;
 return {eligible:reason_code===null,reason_code,stale};
}
function selectionView(row:SelectionRow|null,disks:ObservedDisk[],stale:boolean){
 const ids=row?asIds(row.desired_disk_ids_json):[];
 const eligible=new Set(disks.filter(d=>eligibility(d,stale).eligible).map(d=>d.disk_id));
 return {desired_disk_ids:ids,revision:row?.revision??0,inventory_revision:row?.inventory_revision??0,updated_at:row?new Date(row.updated_at_ms).toISOString():null,
  unavailable_desired_ids:ids.filter(id=>!eligible.has(id)),applied_state:"UNVERIFIED" as const,status:"HOLD" as const,managed:false as const};
}
async function assertStorageEnabled(scope:CacheInstallation){
 if(scope.settings.enabled!==1||!await scope.db.prepare("SELECT 1 FROM cache_module_settings WHERE isp_id=? AND enabled=1").bind(scope.ispId).first())throw cacheFail(403,"Cache module disabled");
}
async function authorizeNode(scope:CacheInstallation,nodeId:unknown){
 if(typeof nodeId!=="string"||!/^[a-f0-9-]{36}$/.test(nodeId))throw cacheFail(400,"Cache node ID required");
 const exists=await scope.db.prepare("SELECT id FROM cache_nodes WHERE isp_id=? AND id=? AND enabled=1").bind(scope.ispId,nodeId).first();
 if(!exists)throw cacheFail(404,"Cache node unavailable");return nodeId;
}
export async function cacheStorageView(scope:CacheScope,node:unknown){
 await assertStorageEnabled(scope);
 const nodeId=await authorizeNode(scope,node),installed=await storageSelectionInstalled(scope);
 if(!installed)return {success:true,installed:false,node_id:nodeId,inventory:[],inventory_revision:0,inventory_observed_at:null,inventory_valid_until:null,selection:selectionView(null,[],true)};
 const {inventory,selection}=await latest(scope,nodeId),observed=inventory?.observed_at_ms??null,stale=staleAt(observed,Date.now());
 const disks=inventory?asDisk(inventory.inventory_json):[];
 return {success:true,installed:true,node_id:nodeId,inventory:disks.map(d=>({...d,...eligibility(d,stale),observed_at:observed===null?null:new Date(observed).toISOString()})),
  inventory_revision:inventory?.revision??0,inventory_observed_at:observed===null?null:new Date(observed).toISOString(),inventory_valid_until:observed===null?null:new Date(observed+CACHE_DISK_MAX_AGE_MS).toISOString(),selection:selectionView(selection,disks,stale)};
}
// Returned only to the same separately authenticated stage-key node. No
// mount paths, commands, applied-root claims or execution authorization.
export async function cacheStorageAgentView(scope:CacheInstallation,nodeId:string){
 if(!await storageSelectionInstalled(scope))return undefined;
 const {inventory,selection}=await latest(scope,nodeId),disks=inventory?asDisk(inventory.inventory_json):[];
 return selectionView(selection,disks,staleAt(inventory?.observed_at_ms??null,Date.now()));
}
export async function saveCacheStorageSelection(scope:CacheScope,input:Record<string,unknown>){
 await assertStorageEnabled(scope);
 known(input,["node_id","revision","inventory_revision","desired_disk_ids"]);
 const nodeId=await authorizeNode(scope,input.node_id);
 if(!await storageSelectionInstalled(scope))throw cacheFail(503,"Storage selection schema not installed");
 const revision=num(input.revision),inventoryRevision=num(input.inventory_revision);
 if(!Array.isArray(input.desired_disk_ids)||input.desired_disk_ids.length>CACHE_DISK_MAX)return invalid("Invalid desired disk list");
 const ids=input.desired_disk_ids.map(diskId);if(new Set(ids).size!==ids.length)return invalid("Duplicate desired disk");
 const {inventory,selection}=await latest(scope,nodeId),now=Date.now();
 if(revision!==(selection?.revision??0)||inventoryRevision!==(inventory?.revision??0))throw cacheFail(409,"Storage inventory or selection changed; refresh");
 const disks=inventory?asDisk(inventory.inventory_json):[],stale=staleAt(inventory?.observed_at_ms??null,now);
 const eligible=new Set(disks.filter(d=>eligibility(d,stale).eligible).map(d=>d.disk_id));
 if(ids.some(id=>!eligible.has(id)))throw cacheFail(409,"Selected disk is missing, stale, system or unverified");
 const gate=`EXISTS(SELECT 1 FROM cache_nodes n JOIN cache_module_settings s ON s.isp_id=n.isp_id WHERE n.isp_id=? AND n.id=? AND n.enabled=1 AND s.enabled=1)
  AND COALESCE((SELECT revision FROM cache_storage_inventory WHERE isp_id=? AND node_id=?),0)=?
  AND (?=0 OR EXISTS(SELECT 1 FROM cache_storage_inventory WHERE isp_id=? AND node_id=? AND observed_at_ms BETWEEN ? AND ?))
  AND COALESCE((SELECT revision FROM cache_storage_selection WHERE isp_id=? AND node_id=?),0)=?`;
 // The same revision + freshness gates run inside the mutation, so an updated
 // inventory or concurrent owner selection cannot revive stale UI choices.
 const r=await scope.db.prepare(`INSERT INTO cache_storage_selection(isp_id,node_id,desired_disk_ids_json,inventory_revision,revision,updated_at_ms,updated_by)
 SELECT ?,?,?,?,?,?,? WHERE ${gate}
 ON CONFLICT(isp_id,node_id) DO UPDATE SET desired_disk_ids_json=excluded.desired_disk_ids_json,inventory_revision=excluded.inventory_revision,revision=excluded.revision,updated_at_ms=excluded.updated_at_ms,updated_by=excluded.updated_by`)
  .bind(scope.ispId,nodeId,JSON.stringify(ids),inventoryRevision,revision+1,now,scope.actor.staffId,scope.ispId,nodeId,scope.ispId,nodeId,inventoryRevision,ids.length,scope.ispId,nodeId,now-CACHE_DISK_MAX_AGE_MS,now,scope.ispId,nodeId,revision).run();
 if(r.meta.changes!==1)throw cacheFail(409,"Storage inventory or selection changed; refresh");
 return cacheStorageView(scope,nodeId);
}
