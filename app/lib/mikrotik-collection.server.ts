import {collectionFeatures,collectionPreset,type CollectionPolicy} from "./mikrotik-collection";
export {collectionFeatures,collectionPreset,type CollectionPolicy} from "./mikrotik-collection";
import type {StaffSession} from "./auth.server";
import {collectorMasterSql, collectionDeviceSql, collectionAllowedSql} from "./collector-policy.server";

export type RouterKind="inventory"|"telemetry";
export const collectionKeyPrefix="network.mikrotik.collection.";
export function validCollection(value:unknown):value is CollectionPolicy{
  return typeof value==="object" && value!==null && !Array.isArray(value)
    && collectionFeatures.every(key=>typeof (value as CollectionPolicy)[key]==="boolean")
    && Object.keys(value).length===collectionFeatures.length;
}
export function parseCollection(raw:string|null|undefined):CollectionPolicy{
  if(raw==null)return collectionPreset(true); // Registrations that predate collection controls.
  try{const value=JSON.parse(raw);if(validCollection(value))return value;}catch{}
  return collectionPreset(false);
}

const inventoryFrom="erp_mikrotik_routers m LEFT JOIN network_ingest_routers t ON t.mikrotik_router_id=m.id";
const telemetryFrom="network_ingest_routers t LEFT JOIN erp_mikrotik_routers m ON m.id=t.mikrotik_router_id";
const settingSql=`coalesce((SELECT value FROM settings WHERE key='${collectionKeyPrefix}inventory.'||m.id),
  (SELECT value FROM settings WHERE key='${collectionKeyPrefix}telemetry.'||t.id))`;
function routerSource(kind:RouterKind){
  return kind==="inventory"?inventoryFrom+" WHERE m.id=? AND m.is_active=1"
    :telemetryFrom+" WHERE t.id=? AND t.is_active=1 AND (m.id IS NULL OR m.is_active=1)";
}
export async function routerCollection(db:D1Database,kind:RouterKind,id:number):Promise<CollectionPolicy>{
  const row=await db.prepare(`SELECT CASE WHEN (${collectorMasterSql}) AND
    CASE WHEN m.id IS NULL THEN (${collectionDeviceSql("telemetry","t.id")}) ELSE (${collectionDeviceSql("inventory","m.id")}) END
    THEN ${settingSql} ELSE '${JSON.stringify(collectionPreset(false))}' END AS value FROM ${routerSource(kind)}`).bind(id).first<{value:string|null}>();
  return row?parseCollection(row.value):collectionPreset(false);
}

// Embed only in an operator-controlled inventory SELECT, with the router aliased as r.
export const inventoryCollectionSql=`coalesce((SELECT value FROM settings WHERE key='${collectionKeyPrefix}inventory.'||r.id),
  (SELECT s.value FROM network_ingest_routers ir JOIN settings s ON s.key='${collectionKeyPrefix}telemetry.'||ir.id
   WHERE ir.mikrotik_router_id=r.id))`;
// Machine and monitoring reads use the effective policy; editors keep the raw
// version above so a pause/resume never overwrites an operator's saved choices.
export const effectiveInventoryCollectionSql=`CASE WHEN ${collectionAllowedSql("inventory","r.id")}
  THEN ${inventoryCollectionSql} ELSE '${JSON.stringify(collectionPreset(false))}' END`;

export async function manageRouterCollection(db:D1Database,session:StaffSession,kind:RouterKind,id:number,
  change?:{expected:string|null;policy:CollectionPolicy}):Promise<Response>{
  const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
  const global=session.role==="admin"||session.role==="super_admin";
  const source=`WITH target AS (SELECT m.id AS inventory,t.id AS telemetry,${settingSql} AS previous
    FROM ${routerSource(kind)} AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=?
      AND s.branch_id=m.branch_id AND (s.pop_id IS NULL OR s.pop_id=m.pop_id)))) `;
  const args=[id,global?1:0,session.staffId];
  const select=db.prepare(source+"SELECT previous FROM target").bind(...args);
  if(!change){
    const row=await select.first<{previous:string|null}>();
    return row?json({success:true,policy:parseCollection(row.previous),version:row.previous}):json({success:false,error:"Router unavailable in this Branch/POP."},404);
  }
  const value=JSON.stringify(change.policy);
  const [result]=await db.batch([
    db.prepare(source+`INSERT INTO settings(key,value)
      SELECT ?||CASE WHEN inventory IS NULL THEN 'telemetry.'||telemetry ELSE 'inventory.'||inventory END,?
      FROM target WHERE previous IS ? ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')`)
      .bind(...args,collectionKeyPrefix,value,change.expected),
    db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json)
      SELECT ?,'mikrotik.collection.updated','network',?,?,?,? WHERE changes()=1`)
      .bind(session.staffId,"mikrotik_"+kind,String(id),change.expected,value)
  ]);
  return result.meta.changes===1?json({success:true,policy:change.policy,version:value})
    :json({success:false,error:"Router location or settings changed. Reload this router before saving."},409);
}

// routerAccess authorizes the inventory id before this query.
export async function readRouterLiveReadings(db:D1Database,id:number,policy:CollectionPolicy,tenant:string){
  const sender=`SELECT n.id FROM network_ingest_routers n JOIN erp_mikrotik_routers r ON r.id=n.mikrotik_router_id
    JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
    WHERE r.id=? AND r.is_active=1 AND n.is_active=1
    AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)`;
  const fresh="julianday(source_timestamp) BETWEEN julianday('now','-3 minutes') AND julianday('now') AND julianday(received_at) BETWEEN julianday('now','-3 minutes') AND julianday('now')";
  // Plain text bounds let SQLite seek its time indexes instead of reading all
  // retained samples. They are one minute wider; the exact checks still decide.
  const receivedBound="received_at>=datetime('now','-4 minutes')";
  const sourceBound=(age:string)=>`source_timestamp>=strftime('%Y-%m-%dT%H:%M:%S','now','${age}')`;
  const [pings,traffic,history]=await Promise.all([
    policy.ping?db.prepare(`WITH owned AS (${sender}), samples AS (
      SELECT id,target_key,target_label,latency_ms,packet_loss,status,source_timestamp,received_at
      FROM network_router_ping_samples WHERE router_id IN (SELECT id FROM owned) AND ${receivedBound} AND ${fresh}
      UNION ALL
      SELECT p.id,p.target_key,t.name,p.latency_ms,p.packet_loss,p.status,p.source_timestamp,p.received_at
      FROM owned CROSS JOIN network_ping_targets t CROSS JOIN network_custom_ping_samples p
      WHERE p.router_id=owned.id AND p.target_key=t.target_key AND t.is_enabled=1 AND p.${sourceBound("-4 minutes")} AND ${fresh.split(/\b(source_timestamp|received_at)\b/).map((part,index)=>index%2?"p."+part:part).join("")}
        AND p.target_address=t.address AND julianday(p.source_timestamp)>=julianday(t.updated_at)
    ), ranked AS (SELECT *,row_number() OVER(PARTITION BY target_key ORDER BY julianday(source_timestamp) DESC,id DESC) AS pos FROM samples),
    targets AS (
      SELECT target_key,name AS target_label FROM network_ping_targets WHERE is_enabled=1 AND EXISTS(SELECT 1 FROM owned)
      UNION SELECT target_key,target_label FROM ranked WHERE pos=1 AND target_key NOT LIKE 'custom_%'
    )
    SELECT t.target_key,t.target_label,s.latency_ms,s.packet_loss,coalesce(s.status,'unknown') AS status,s.source_timestamp AS observed_at
    FROM targets t LEFT JOIN ranked s ON s.target_key=t.target_key AND s.pos=1 ORDER BY t.target_label LIMIT 100`).bind(tenant,id).all():null,
    policy.graph?db.prepare(`SELECT rx_bps,tx_bps,source_timestamp AS observed_at FROM network_traffic_samples WHERE router_id IN (${sender}) AND interface_name='aggregate' AND ${sourceBound("-4 minutes")} AND ${fresh}
      ORDER BY julianday(source_timestamp) DESC,id DESC LIMIT 1`).bind(tenant,id).first():null,
    policy.graph?db.prepare(`SELECT rx_bps,tx_bps,source_timestamp AS observed_at FROM network_traffic_samples
      WHERE router_id IN (${sender}) AND interface_name='aggregate' AND ${sourceBound("-61 minutes")}
      AND julianday(source_timestamp) BETWEEN julianday('now','-1 hour') AND julianday('now')
      AND rx_bps>=0 AND tx_bps>=0 ORDER BY source_timestamp DESC,id DESC LIMIT 60`).bind(tenant,id).all():null
  ]);
  return {...(policy.ping&&{pings:pings?.results??[]}),...(policy.graph&&{traffic,history:(history?.results??[]).reverse()})};
}
