import type {OpticalMonitorDependencies,OpticalMonitorReader,Olt,Sample,Relation} from "../../../app/lib/olt-optical-monitor-contract";
import {isFresh} from "./freshness";
export function createOpticalMonitorReader({allow,readHardwareHealth,readWeakOptics,readDeviceSnapshots}:OpticalMonitorDependencies):OpticalMonitorReader {
 return async (env,session,request)=>{
  const privileged = session.role === "admin" || session.role === "super_admin";
  const admin = privileged && !await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId,session.staffId).first();
  const url=new URL(request.url),q=(url.searchParams.get("q") || "").trim().toLowerCase().slice(0,80);
  const health=await readHardwareHealth(env,session,allow);
  if(!health.view.optical)throw new Response("OLT optical view permission required",{status:403});
  if(url.searchParams.get("filter")==="weak"){
    const result=await readWeakOptics(env,health,true).catch(()=>null);
    const names=new Map(health.devices.map(d=>[d.id,d.name]));
    const rows=(result?.rows??[]).map(row=>({...row,olt:names.get(row.device_id)??""})).filter(row=>!q||[row.olt,row.pon,row.onu,row.mac,row.serial,row.pppoe].some(x=>String(x??"").toLowerCase().includes(q)));
    const page=Math.max(0,Math.min(Math.floor(Number(url.searchParams.get("page"))||0),100));
    return {viewer:session.staffId,olts:[] as Olt[],samples:[] as Sample[],relations:[] as Relation[],q,weakReport:{count:result?.weak??null,configured:result?.configured??null,rows:rows.slice(page*100,page*100+100),page,hasMore:rows.length>(page+1)*100}};
  }
  const activeIds=new Set(health.devices.filter(d=>d.kind==="olt"&&d.polling&&d.optical).map(d=>d.legacyId));
  const allowedIds=health.devices.filter(d=>d.kind==="olt"&&d.optical&&d.legacyId!==null).map(d=>d.legacyId);
  const opticalRule = " FROM nms_alert_rules ar WHERE ar.is_enabled=1 AND ar.rule_type='onu_power' AND (ar.branch_id IS NULL OR ar.branch_id=d.branch_id) AND (ar.pop_id IS NULL OR ar.pop_id=d.pop_id)";
  const found = await env.DB.prepare(
    "SELECT d.id,d.name,COALESCE(d.vendor,d.brand) AS vendor,d.model,b.name AS branch_name,p.name AS pop_name,c.last_success_at, EXISTS(SELECT 1"+opticalRule+") AS optical_alerts,(SELECT MAX(ar.threshold)"+opticalRule+") AS rx_threshold " +
    "FROM network_devices d LEFT JOIN branches b ON b.id=d.branch_id LEFT JOIN pops p ON p.id=d.pop_id " +
    "LEFT JOIN olt_connector_configs c ON c.device_id=d.id " +
    "WHERE (d.device_type='olt' OR (d.device_type IS NULL AND lower(d.type)='olt')) " +
    "AND d.id IN (SELECT value FROM json_each(?)) ORDER BY d.name LIMIT 500"
  ).bind(JSON.stringify(allowedIds)).all<Olt>();
  const olts = found.results || [];
  if (!olts.length) return { viewer:session.staffId, olts, samples: [] as Sample[], relations: [] as Relation[], q,weakReport:null };
  const ids = olts.map(d => d.id);
  const marks = "SELECT value FROM json_each(?)";
  const [observations, assignments, latest] = await Promise.all([
    env.DB.prepare(
      "SELECT DISTINCT o.device_id,o.router_id,r.name AS router_name,'observed' AS origin " +
      "FROM olt_router_observations o JOIN erp_mikrotik_routers r ON r.id=o.router_id AND r.is_active=1 " +
      "WHERE o.device_id IN (" + marks + ") AND o.last_seen_at>=datetime('now','-15 minutes') " +
      "AND (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id)))"
    ).bind(JSON.stringify(ids),admin ? 1 : 0,session.staffId).all<Relation>().catch(() => ({ results: [] as Relation[] })),
    env.DB.prepare(
      "SELECT m.device_id,ir.mikrotik_router_id AS router_id,ir.name AS router_name,'assigned' AS origin " +
      "FROM network_ingest_device_map m JOIN network_ingest_routers ir ON ir.id=m.router_id " +
      "LEFT JOIN erp_mikrotik_routers r ON r.id=ir.mikrotik_router_id WHERE m.device_id IN (" + marks + ") " +
      "AND (?=1 OR (r.id IS NOT NULL AND EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))))"
    ).bind(JSON.stringify(ids),admin ? 1 : 0,session.staffId).all<Relation>().catch(() => ({ results: [] as Relation[] })),
    env.COLLECTOR_TELEMETRY_MODE?(async()=>({
      results:await readDeviceSnapshots<Sample & {payload_json:string|null}>(env,"olt",ids.map(Number))
    }))():
    env.DB.prepare(
      "SELECT s.device_id,s.sample_type,s.item_key,s.status,s.rx_power_dbm,s.tx_power_dbm,s.source_timestamp,s.received_at,s.payload_json " +
      "FROM olt_connector_samples s WHERE s.device_id IN (" + marks + ") AND s.sample_type IN ('onu','pon') " +
      "AND s.id=(SELECT t.id FROM olt_connector_samples t WHERE t.device_id=s.device_id AND t.sample_type=s.sample_type " +
      "AND t.item_key=s.item_key ORDER BY t.source_timestamp DESC,t.id DESC LIMIT 1) " +
      "ORDER BY s.device_id,s.sample_type,s.item_key LIMIT 5000"
    ).bind(JSON.stringify(ids)).all<Sample & {payload_json:string|null}>()
  ]);
  const samples: Sample[] = (latest.results || []).map(row => {
    let distance_m:number|null=null;
    let pon_key: string | null = null;
    try {
      const data = JSON.parse(row.payload_json || "{}");
      if (Number.isSafeInteger(data.distance_m) && data.distance_m>=0 && data.distance_m<=200000) distance_m=data.distance_m;
      if (typeof data.pon_key === "string" && data.pon_key.length <= 96) pon_key = data.pon_key;
    } catch { /* Old samples remain valid without PON context. */ }
    return { device_id: row.device_id, sample_type: row.sample_type, item_key: row.item_key,
      status: row.status, rx_power_dbm: row.rx_power_dbm, tx_power_dbm: row.tx_power_dbm,
      source_timestamp: row.source_timestamp, received_at: row.received_at, pon_key, distance_m,
      fresh: activeIds.has(row.device_id)&&isFresh(row.source_timestamp) && isFresh(row.received_at) };
  });
  return { viewer:session.staffId, olts, samples, relations: [...(assignments.results || []), ...(observations.results || [])], q,weakReport:null };
 };
}
