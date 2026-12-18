// Presentation only: admission, quotas and pricing remain under their existing
// provider verification and policy controls. Missing evidence is not zero usage.
export function quotaPressure(used: number | null, limit: number | null): 0 | 70 | 85 | 95 | null {
  if (typeof used !== "number" || typeof limit !== "number" ||
      !Number.isSafeInteger(used) || !Number.isSafeInteger(limit) || used < 0 || limit <= 0) return null;
  const occupied = BigInt(used) * 100n, capacity = BigInt(limit);
  return occupied >= capacity * 95n ? 95 : occupied >= capacity * 85n ? 85 : occupied >= capacity * 70n ? 70 : 0;
}
