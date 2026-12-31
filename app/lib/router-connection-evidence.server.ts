import {routerConnectionState,routerTimestamp} from "./router-card";

// Configuration writers set this column in the original statement. The
// optional migration can be staged separately; heartbeat writes stay frozen.
export async function routerConfigStamp(db:D1Database,at?:string){
 const enabled=!!await db.prepare("SELECT 1 FROM pragma_table_info('erp_mikrotik_routers') WHERE name='connection_config_at'").first();
 const value=at?"?":"strftime('%Y-%m-%dT%H:%M:%fZ','now')";
 return {column:enabled?",connection_config_at":"",value:enabled?","+value:"",update:enabled?",connection_config_at="+value:"",
   fromInsert:enabled?",connection_config_at=excluded.connection_config_at":"",args:enabled&&at?[at]:[]};
}

// Read only non-secret fields. Older billing-only schemas can still list routers.
export async function routerEvidenceColumns(db:D1Database){
 const columns=new Set((await db.prepare("SELECT name FROM pragma_table_info('erp_mikrotik_routers')").all<{name:string}>()).results.map(col=>col.name));
 const configTime=columns.has("connection_config_at")?"coalesce(r.connection_config_at,r.updated_at)":columns.has("updated_at")?"r.updated_at":"NULL";
 // Test & Save writes the authenticated RouterOS version as its success message.
 // The frozen Agent poll writes a different message into the same legacy fields.
 const sslTest=["last_test_at","last_test_status","last_test_message","routeros_version"].every(k=>columns.has(k))
  ? "CASE WHEN r.last_test_status='connected' AND r.routeros_version<>'' AND r.last_test_message=r.routeros_version AND r.last_test_message<>'RouterOS outbound agent connected' THEN r.last_test_at END":"NULL";
 return {configTime,sslTest};
}
export const legacyModeEvidenceSql="(SELECT json_group_array(json_object('mode_key',mode_key,'enabled',enabled,'priority',priority,'health_status',health_status,'last_checked_at',last_checked_at,'updated_at',updated_at)) FROM mikrotik_router_connection_modes WHERE router_id=r.id)";
export type LegacyModeEvidence={mode_key:string;enabled:number;priority:number;health_status:string;last_checked_at:string|null;updated_at:string|null};
export function routerConfigBoundary(updated:string|null,modes:LegacyModeEvidence[]){
 return [updated,...modes.map(m=>m.updated_at)].filter((s):s is string=>Number.isFinite(routerTimestamp(s))).sort((a,b)=>routerTimestamp(b)-routerTimestamp(a))[0];
}
type Check={mode:string;status:string;checked_at:string};
type Reading={mode:string;checkedAt:string;startedAt?:string};
type DirectCheck={status:"verified"|"failed";checkedAt:string;identity?:string|null;version?:string|null;latency?:number|null;detail?:string|null;publicIp?:string|null;tunnelIp?:string|null};
// Test & Save resolves its router through the operation that won the credential
// compare-and-swap. Other callers already know the router ID. In both cases
// verify ownership in the write and keep the newest attempt (a failure wins a tie).
export function directHealthStatement(db:D1Database,tenant:string,target:{routerId:number}|{operation:string},mode:string,check:DirectCheck,guard?:{sql:string;args:(string|number|null)[]}){
 const saved="operation" in target;
 const id=saved?"(SELECT router_id FROM mikrotik_managed_routers WHERE tenant_id=i.tenant_id AND last_operation=?)":"?";
 return db.prepare(`INSERT INTO mikrotik_sync_health(tenant_id,router_id,mode,checked_at,status,identity,version,latency_ms,detail,public_ip,tunnel_ip)
   SELECT i.tenant_id,r.id,?,?,?,?,?,?,?,?,? FROM reseller_wallet_installation i JOIN erp_mikrotik_routers r
     ON r.id=${id} AND r.is_active=1 WHERE i.singleton=1 AND i.tenant_id=?
     AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)
     ${guard?"AND ("+guard.sql+")":""}
   ON CONFLICT(tenant_id,router_id,mode) DO UPDATE SET checked_at=excluded.checked_at,status=excluded.status,
    identity=excluded.identity,version=excluded.version,latency_ms=excluded.latency_ms,detail=excluded.detail,public_ip=excluded.public_ip,tunnel_ip=excluded.tunnel_ip
   WHERE julianday(excluded.checked_at)>julianday(mikrotik_sync_health.checked_at)
     OR (julianday(excluded.checked_at)=julianday(mikrotik_sync_health.checked_at) AND excluded.status='failed')`)
   .bind(mode,check.checkedAt,check.status,check.identity??null,check.version??null,check.latency??null,check.detail??null,check.publicIp??null,check.tunnelIp??null,
     saved?target.operation:target.routerId,tenant,...(guard?.args??[]));
}
export function directConnectionState(key:string,notBefore:string|undefined,legacy:LegacyModeEvidence[],health:Check[],
  monitor:Reading|null,snapshot:Reading|null,sslTest:string|null){
 const mode=legacy.find(m=>m.mode_key===key),check=health.find(h=>h.mode===key);
 return routerConnectionState([
  {at:check?.checked_at,verified:check?.status==="verified"},
  {at:mode?.last_checked_at,verified:mode?.health_status==="connected"},
  {at:key==="api_ssl"?sslTest:null,verified:true},
  {at:monitor?.mode===key?monitor.checkedAt:null,startedAt:monitor?.mode===key?monitor.startedAt:undefined,verified:true},
  {at:snapshot?.mode===key?snapshot.checkedAt:null,verified:true},
 ],{notBefore});
}
