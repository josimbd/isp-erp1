// Presentation only: admission, quotas and pricing remain under their existing
// provider verification and policy controls. Missing evidence is not zero usage.
export function quotaPressure(used: number | null, limit: number | null): 0 | 70 | 85 | 95 | null {
  if (typeof used !== "number" || typeof limit !== "number" ||
      !Number.isSafeInteger(used) || !Number.isSafeInteger(limit) || used < 0 || limit <= 0) return null;
  const occupied = BigInt(used) * 100n, capacity = BigInt(limit);
  return occupied >= capacity * 95n ? 95 : occupied >= capacity * 85n ? 85 : occupied >= capacity * 70n ? 70 : 0;
}
export const oracleUsageFields=[
  ["ocpu_hours_milli","OCPU hours",1000],
  ["memory_gb_hours_milli","Memory GB-hours",1000],
  ["boot_volume_bytes","Boot volume bytes",1],
  ["block_volume_bytes","Block volume bytes",1],
  ["egress_bytes","Network egress bytes",1],
] as const;
