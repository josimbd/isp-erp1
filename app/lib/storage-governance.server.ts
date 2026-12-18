/**
 * READ-ONLY governance. All historical data and buckets stay untouched.
 * Never compute an "80%" alert using guessed D1/KV/R2 limits or estimated bytes.
 * Observed quota metrics must be supplied from the Cloudflare control plane.
 */
type Db = D1Database;
export type StorageGovernanceResult = {
  status: "unknown" | "normal" | "warning";
  d1_bytes: number | null;
  d1_quota_bytes: number | null;
  d1_usage_percent: number | null;
  warn_at_percent: 80;
  archival_policy: "preserve_existing_data";
  checked_at: string;
};
const positive = (value:unknown) => {
  const n=Number(value);
  return Number.isSafeInteger(n)&&n>0?n:null;
};
export const D1_STORAGE_GUARD_BYTES = 400_000_000;
const TELEMETRY_WRITE_RESERVE_BYTES = 1_000_000;

export const D1_TELEMETRY_ADMISSION_BYTES = D1_STORAGE_GUARD_BYTES - TELEMETRY_WRITE_RESERVE_BYTES;

export async function readD1BindingBytes(db: Db): Promise<number | null> {
  try {
    const result: {success?: boolean; meta?: {size_after?: unknown}} = await db.prepare("SELECT 1").all();
    const bytes = result.meta?.size_after;
    return result.success !== false && typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
  } catch {
    return null;
  }
}

// This is a per-binding admission check, not a storage reservation. Do not
// reuse it for billing, payments, customer records or the FIFO cleanup path.
export async function canWriteD1Telemetry(db: Db) {
  const bytes=await readD1BindingBytes(db);
  return bytes !== null && bytes < D1_TELEMETRY_ADMISSION_BYTES;
}

const usageKeys=[
  "workers_daily_requests","workers_daily_requests_limit",
  "d1_daily_rows_read","d1_daily_rows_written","d1_daily_read_limit","d1_daily_write_limit",
  "d1_account_storage_bytes","d1_account_storage_limit_bytes",
  "r2_storage_bytes","r2_storage_limit_bytes","r2_class_a_operations","r2_class_a_limit",
  "r2_class_b_operations","r2_class_b_limit",
] as const;

export async function readAccountStorageUsage(db: Db) {
  try {
    const row=await db.prepare("SELECT value FROM settings WHERE key='storage_cloudflare_account_usage'").first<{value:string}>();
    if(!row)return null;
    const sample=JSON.parse(row.value);
    if(typeof sample?.observed_at!=="string")return null;
    const observed=Date.parse(sample.observed_at),now=Date.now();
    if(!Number.isFinite(observed)||observed>now||now-observed>3600000)return null;
    const values=Object.fromEntries(usageKeys.map(key=>{
      const value=sample[key];
      return [key, typeof value==="number"&&Number.isSafeInteger(value)&&value>=0?value:null];
    })) as Record<typeof usageKeys[number],number|null>;
    const p=sample.billing;
    const billing=p?.source==="cloudflare_account_billing"&&p.currency==="USD"&&
      typeof p.amount_usd_micros==="number"&&Number.isSafeInteger(p.amount_usd_micros)&&p.amount_usd_micros>=0&&
      typeof p.period==="string"&&/^\d{4}-(0[1-9]|1[0-2])$/.test(p.period)&&
      p.period===new Date(observed).toISOString().slice(0,7)
      ?{amount_usd_micros:p.amount_usd_micros as number,period:p.period as string}:null;
    return {observed_at:sample.observed_at,values,billing};
  }catch{return null;}
}

export async function readStorageGovernance(db:Db):Promise<StorageGovernanceResult>{
  // These optional observations may be supplied by a separate, read-only
  // Cloudflare account-metrics collector, never derived from row counts.
  let values:Record<string,string>={};
  try{
    const r=await db.prepare("SELECT key,value FROM settings WHERE key IN ('storage_d1_observed_bytes','storage_d1_quota_bytes')").all<{key:string;value:string}>();
    values=Object.fromEntries((r.results||[]).map(v=>[v.key,v.value]));
  }catch{
    // Missing optional settings must not affect live billing or block cron.
  }
  const used=positive(values.storage_d1_observed_bytes),limit=positive(values.storage_d1_quota_bytes);
  const ratio=used!==null&&limit!==null?Math.round((used/limit)*10000)/100:null;
  return {
    status:ratio===null?"unknown":ratio>=80?"warning":"normal",
    d1_bytes:used,d1_quota_bytes:limit,d1_usage_percent:ratio,
    warn_at_percent:80,
    archival_policy:"preserve_existing_data",
    checked_at:new Date().toISOString()
  };
}
export async function runStorageGovernanceReadOnly(db:Db){
  const report=await readStorageGovernance(db);
  if(report.status==="warning")console.warn("JupiterBD D1 capacity >=80%; manual capacity action required. NO data was deleted.");
  if(report.status==="unknown")console.info("JupiterBD storage capacity unknown; supply verified Cloudflare metrics. NO data was deleted.");
  return report;
}
