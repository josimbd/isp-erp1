import {canWriteD1Telemetry} from "../lib/storage-governance.server";
import type { CollectorTelemetryEnv } from "../lib/collector-telemetry.server";
import type { ActionFunctionArgs } from "react-router";
import { digestHex, safeSecretEqual } from "../lib/auth.server";

/** Outbound HTTPS delivery from a trusted LAN SNMP reader; Workers never poll UDP/161. */
type IngestEnv = CollectorTelemetryEnv & { DB: D1Database; OLT_COLLECTOR_TOKEN?: string };
type Reading = {
  type?: unknown; key?: unknown; status?: unknown; pon_key?: unknown;
  rx_power_dbm?: unknown; tx_power_dbm?: unknown; distance_m?:unknown;
};
const respond = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
const itemKey = (value: unknown) =>
  typeof value === "string" && value.length > 0 && value.length <= 96 &&
  /^[a-zA-Z0-9_.:/@+-]+$/.test(value) ? value : null;
const power = (value: unknown) =>
  value === null || value === undefined ? null :
    typeof value === "number" && Number.isFinite(value) && value >= -80 && value <= 25
      ? Math.round(value * 1000) / 1000 : undefined;

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST") return respond({ success: false, error: "POST required" }, 405);
  const env = context.cloudflare.env as IngestEnv;
  const expected = env.OLT_COLLECTOR_TOKEN || "";
  if (expected.length < 32) return respond({ success: false, error: "OLT collector receiver not configured" }, 503);
  const auth = /^Bearer (.+)$/i.exec(request.headers.get("Authorization") || "");
  if (!auth || !safeSecretEqual(auth[1], expected)) {
    return respond({ success: false, error: "Collector authentication failed" }, 401);
  }
  if (!(request.headers.get("Content-Type") || "").toLowerCase().startsWith("application/json")) {
    return respond({ success: false, error: "JSON request required" }, 415);
  }
  if (Number(request.headers.get("Content-Length") || 0) > 65536) {
    return respond({ success: false, error: "Payload too large" }, 413);
  }
  const raw = await request.text();
  if (raw.length > 65536) return respond({ success: false, error: "Payload too large" }, 413);
  let data: any;
  try { data = JSON.parse(raw); } catch { return respond({ success: false, error: "Invalid JSON" }, 400); }
  const deviceId = data?.device_id;
  if (!Number.isSafeInteger(deviceId) || deviceId < 1) return respond({ success: false, error: "Invalid device ID" }, 422);
  if (data.snmp_version !== "v2c" && data.snmp_version !== "v3") {
    return respond({ success: false, error: "Invalid SNMP version" }, 422);
  }
  const date = typeof data.source_timestamp === "string" && /^\d{4}-\d{2}-\d{2}T/.test(data.source_timestamp)
    ? Date.parse(data.source_timestamp) : NaN;
  if (!Number.isFinite(date) || date < Date.now() - 10 * 60_000 || date > Date.now() + 60_000) {
    return respond({ success: false, error: "Stale or invalid source timestamp" }, 422);
  }
  const timestamp = new Date(date).toISOString();
  if (!Array.isArray(data.readings) || data.readings.length < 1 || data.readings.length > 150) {
    return respond({ success: false, error: "Provide 1–150 measured readings" }, 422);
  }
  const seen = new Set<string>();
  const verified: { type: string; key: string; status: string; pon: string | null; rx: number | null; tx: number | null; distance:number|null }[] = [];
  for (const r of data.readings as Reading[]) {
    if (!r || typeof r !== "object" || Array.isArray(r)) return respond({ success: false, error: "Invalid reading" }, 422);
    const type = r.type;
    const key = itemKey(r.key);
    const states = type === "onu" ? ["online", "offline", "los", "unknown"] :
      type === "pon" ? ["up", "down", "degraded", "unknown"] : [];
    if (!key || !states.includes(r.status as string)) {
      return respond({ success: false, error: "Invalid PON/ONU key or status" }, 422);
    }
    const pon = r.pon_key === null || r.pon_key === undefined ? null : itemKey(r.pon_key);
    if (r.pon_key != null && !pon) return respond({ success: false, error: "Invalid PON reference" }, 422);
    const rx = power(r.rx_power_dbm), tx = power(r.tx_power_dbm);
    if (rx === undefined || tx === undefined) return respond({ success: false, error: "Invalid optical power value" }, 422);
    const distance = r.distance_m ?? null;
    if (distance!==null && (type!=="onu" || typeof distance!=="number" || !Number.isSafeInteger(distance) || distance<0 || distance>200000)) {
      return respond({success:false,error:"Invalid measured ONU distance"},422);
    }
    const dedup = type + ":" + key;
    if (seen.has(dedup)) return respond({ success: false, error: "Duplicate reading key" }, 422);
    seen.add(dedup);
    verified.push({ type: type as string, key, status: r.status as string, pon, rx, tx, distance });
  }
  try {
    const device = await env.DB.prepare(
      "SELECT id,COALESCE(NULLIF(vendor,''),NULLIF(brand,''),'unknown') AS vendor," +
      "COALESCE(NULLIF(management_host,''),NULLIF(ip_address,'')) AS host " +
      "FROM network_devices WHERE id=? AND lower(trim(coalesce(status,''))) NOT IN ('archived','inactive','disabled','retired') AND (device_type='olt' OR (device_type IS NULL AND lower(type)='olt'))"
    ).bind(deviceId).first<{ id: number; vendor: string; host: string | null }>();
    if (!device || !device.host) return respond({ success: false, error: "Registered OLT with management host required" }, 404);

    // Additive connector metadata only. Do not enable remote polling, alter SNMP secrets,
    // update manual PON/customer rows, or assign a MikroTik router.
    const statements = [
      env.DB.prepare(
        "INSERT INTO olt_connector_configs " +
        "(device_id,vendor_key,management_host,snmp_version,polling_enabled,connection_status,last_attempt_at,last_success_at) " +
        "VALUES(?,?,?,?,0,'online',datetime('now'),?) " +
        "ON CONFLICT(device_id) DO UPDATE SET connection_status='online'," +
        "last_attempt_at=datetime('now'),last_success_at=excluded.last_success_at,last_error_code=NULL,updated_at=datetime('now') WHERE olt_connector_configs.last_success_at IS NULL OR julianday(excluded.last_success_at)>=julianday(olt_connector_configs.last_success_at)"
      ).bind(deviceId, device.vendor.toLowerCase().slice(0, 40), device.host, data.snmp_version,timestamp)
    ];
    async function invalidateOpticalSummary(){
      try{
        const {installationTenant}=await import("../lib/installation-identity.server");
        const {reportOptics}=await import("../../src/core/opticalEvents.server");
        await reportOptics(env.DB,await installationTenant(env as Parameters<typeof installationTenant>[0]),"inventory:"+deviceId,true);
      }catch{console.error("[OLT_SNMP]",new Date().toISOString())}
    }
    if(env.COLLECTOR_TELEMETRY_MODE){
      const {storeCollectorSample}=await import("../lib/collector-telemetry.server");
      const payload={device_id:deviceId,source_timestamp:timestamp,readings:verified};
      try {
        await storeCollectorSample(env,"olt","device:"+deviceId,await digestHex(JSON.stringify(payload)),payload);
        await env.DB.batch(statements);
        await invalidateOpticalSummary();
        return respond({success:true,device_id:deviceId,accepted:verified.length,timestamp});
      } catch { return respond({success:false,error:"Collector OLT storage unavailable"},503); }
    }
    if(!await canWriteD1Telemetry(env.DB))return respond({success:false,error:"D1 telemetry storage guard active"},503);
    for (const r of verified) {
      const meta = JSON.stringify({ origin: "snmp-readonly", pon_key: r.pon, distance_m: r.distance });
      statements.push(env.DB.prepare(
        "INSERT INTO olt_connector_samples(device_id,sample_type,item_key,status,rx_power_dbm,tx_power_dbm,source_timestamp,payload_json) " +
        "SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS (" +
        "SELECT 1 FROM olt_connector_samples WHERE device_id=? AND sample_type=? AND item_key=? AND source_timestamp=?)"
      ).bind(deviceId,r.type,r.key,r.status,r.rx,r.tx,timestamp,meta,deviceId,r.type,r.key,timestamp));
    }
    await env.DB.batch(statements);
        await invalidateOpticalSummary();
    return respond({ success: true, device_id: deviceId, accepted: verified.length, timestamp });
  } catch {
    return respond({ success: false, error: "Could not store OLT observations" }, 503);
  }
}
