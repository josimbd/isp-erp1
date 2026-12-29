import type { CollectorTelemetryEnv } from "./collector-telemetry.server";
/**
 * Standard IETF IF-MIB / IF-X-MIB read-only OIDs for Ethernet switch ports.
 * Only GET / GETNEXT / GETBULK / subtree operations; no SNMP SET or writes.
 */
export const SWITCH_STANDARD_OIDS = Object.freeze({
  ifIndex:"1.3.6.1.2.1.2.2.1.1",
  ifDescr:"1.3.6.1.2.1.2.2.1.2",
  ifType:"1.3.6.1.2.1.2.2.1.3",
  ifSpeed:"1.3.6.1.2.1.2.2.1.5",
  ifOperStatus:"1.3.6.1.2.1.2.2.1.8",
  ifName:"1.3.6.1.2.1.31.1.1.1.1",
  ifHCInOctets:"1.3.6.1.2.1.31.1.1.1.6",
  ifHCOutOctets:"1.3.6.1.2.1.31.1.1.1.10",
  ifHighSpeed:"1.3.6.1.2.1.31.1.1.1.15",
  ifAlias:"1.3.6.1.2.1.31.1.1.1.18",
});
type PortInput = {
  if_index:unknown; if_name?:unknown; if_alias?:unknown; if_descr?:unknown;
  if_type?:unknown; status:unknown; speed_bps?:unknown;
  rx_bytes?:unknown;tx_bytes?:unknown;rx_bps?:unknown;tx_bps?:unknown;
};
const clean=(v:unknown,max:number)=>typeof v==="string"?v.trim().slice(0,max):"";
const nint=(v:unknown,max:number):number|null=>v==null?null:typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=max?v:null;
function classify(name:string,descr:string,speed:number|null){
  const desc=(name+" "+descr).toLowerCase();
  if(/sfp\+|qsfp/.test(desc))return "SFP+";
  if(/sfp/.test(desc))return "SFP";
  if(/10ge|10g|10gbe/.test(desc)||speed!==null&&speed>=10_000_000_000)return "10GE";
  return "GE";
}
// Only explicit input/device validation errors are permanent for delivery.
export class SwitchSnmpValidationError extends Error {}
export type SwitchSnmpPayload={
 device_id:unknown;snmp_version:unknown;source_timestamp:unknown;ports:unknown;
};
/** Latest port snapshot + bounded CCTV-style FIFO traffic ring; never updates device or OLT rows. */
export async function ingestSwitchSnmpPayload(db:D1Database,payload:SwitchSnmpPayload,env?:CollectorTelemetryEnv){
  if(payload.snmp_version!=="v2c"&&payload.snmp_version!=="v3")throw new SwitchSnmpValidationError("Only read-only SNMP v2c/v3 collector payloads are accepted");
  if(!Number.isSafeInteger(payload.device_id)||Number(payload.device_id)<1)throw new SwitchSnmpValidationError("Invalid switch ID");
  const deviceId=Number(payload.device_id);
  const device=await db.prepare(
    "SELECT id FROM network_devices WHERE id=? AND lower(coalesce(device_type,type))='switch' AND lower(trim(coalesce(status,''))) NOT IN ('archived','inactive','disabled','retired')"
  ).bind(deviceId).first();
  if(!device)throw new SwitchSnmpValidationError("Registered active Switch not found");
  if(typeof payload.source_timestamp!=="string"||payload.source_timestamp.length>48)throw new SwitchSnmpValidationError("Invalid sample timestamp");
  const tsMs=Date.parse(payload.source_timestamp);
  if(!Number.isFinite(tsMs)||tsMs<Date.now()-10*60000||tsMs>Date.now()+60000)throw new SwitchSnmpValidationError("Stale or future sample");
  const timestamp=new Date(tsMs).toISOString();
  if(!Array.isArray(payload.ports)||payload.ports.length===0||payload.ports.length>512)throw new SwitchSnmpValidationError("Supply 1–512 physical port samples");
  const seen=new Set<number>();
  const writes:D1PreparedStatement[]=[];
  const localPorts: Record<string,unknown>[]=[];
  for(const raw of payload.ports as PortInput[]){
    if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new SwitchSnmpValidationError("Invalid port object");
    const idx=nint(raw.if_index,1_000_000);
    if(idx===null||idx<1||seen.has(idx))throw new SwitchSnmpValidationError("Duplicate or invalid ifIndex");
    seen.add(idx);
    const name=clean(raw.if_name,90)||clean(raw.if_descr,90)||"if"+idx;
    const alias=clean(raw.if_alias,200);
    const descr=clean(raw.if_descr,120);
    const status=raw.status;
    if(!["up","down","unknown"].includes(String(status)))throw new SwitchSnmpValidationError("Invalid port status");
    const speed=nint(raw.speed_bps,1_000_000_000_000);
    const rx=nint(raw.rx_bytes,Number.MAX_SAFE_INTEGER);
    const tx=nint(raw.tx_bytes,Number.MAX_SAFE_INTEGER);
    const rxBps=nint(raw.rx_bps,1_000_000_000_000);
    const txBps=nint(raw.tx_bps,1_000_000_000_000);
    if([raw.speed_bps,raw.rx_bytes,raw.tx_bytes,raw.rx_bps,raw.tx_bps].some((v,i)=>v!=null&&[speed,rx,tx,rxBps,txBps][i]===null))
      throw new SwitchSnmpValidationError("Invalid port counter or speed");
    const kind=classify(name,descr,speed);
    if(env?.COLLECTOR_TELEMETRY_MODE){
      localPorts.push({if_index:idx,if_name:name,if_alias:alias||null,port_type:kind,status,
        speed_bps:speed,rx_bytes:rx,tx_bytes:tx,rx_bps:rxBps,tx_bps:txBps});
      continue;
    }
    writes.push(db.prepare(
      "INSERT INTO switch_snmp_ports_latest(device_id,if_index,if_name,if_alias,port_type,status,speed_bps,rx_bytes,tx_bytes,rx_bps,tx_bps,source_timestamp) "+
      "VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(device_id,if_index) DO UPDATE SET "+
      "if_name=excluded.if_name,if_alias=excluded.if_alias,port_type=excluded.port_type,status=excluded.status,speed_bps=excluded.speed_bps,"+
      "rx_bytes=excluded.rx_bytes,tx_bytes=excluded.tx_bytes,rx_bps=excluded.rx_bps,tx_bps=excluded.tx_bps,source_timestamp=excluded.source_timestamp,updated_at=datetime('now') "+
      "WHERE excluded.source_timestamp>=switch_snmp_ports_latest.source_timestamp"
    ).bind(deviceId,idx,name,alias||null,kind,status,speed,rx,tx,rxBps,txBps,timestamp));
    writes.push(db.prepare(
      "INSERT OR IGNORE INTO switch_snmp_traffic_samples(device_id,if_index,source_timestamp,rx_bytes,tx_bytes,rx_bps,tx_bps) VALUES(?,?,?,?,?,?,?)"
    ).bind(deviceId,idx,timestamp,rx,tx,rxBps,txBps));
  }
  if(env?.COLLECTOR_TELEMETRY_MODE){
    const {storeCollectorSample}=await import("./collector-telemetry.server");
    await storeCollectorSample(env,"switch","device:"+deviceId,timestamp,
      {device_id:deviceId,source_timestamp:timestamp,ports:localPorts});
    return {device_id:deviceId,accepted:seen.size,source_timestamp:timestamp,retention_mode:"collector"};
  }
  const {canWriteD1Telemetry}=await import("./storage-governance.server");
  if(!await canWriteD1Telemetry(db))throw Error("D1 telemetry storage guard active");
  // The SQLite AFTER INSERT trigger keeps the newest 160k traffic samples.
  // No age-based deletion. Device, customer, billing, and latest port data untouched.
  await db.batch(writes);
  return {device_id:deviceId,accepted:seen.size,source_timestamp:timestamp,retention_mode:"fifo"};
}
