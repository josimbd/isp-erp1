import {
  sha256, storageRecordObjectKey, type NativeStorageAdapter,
  type StorageRecord, type StorageRecordLocator,
} from "./storage-provider-native.server.mjs";
import { canWriteD1Telemetry } from "./storage-governance.server";

/** Independent provider targets resolved by trusted server admission, never form input. */
export type ApprovedNativeMirror = {
  resource: string;
  failureDomain: string;
  revision: string;
  adapter: Pick<NativeStorageAdapter, "kind" | "put" | "readVerified">;
  /** Reserve checked quota exactly once per claimed attempt. False must mean
   * definite denial with no reservation or provider write; throw on uncertainty. */
  reserveWrite(encryptedBytes: number): Promise<boolean>;
};
type SourceIdentity = { resource: string; failureDomain: string };
type MirrorState = "verified" | "held" | "deferred";
type Result = { resource: string; state: MirrorState };
const safeId = (value: unknown) => typeof value === "string" &&
  /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
const digest = (value: unknown) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const supported = new Set(["s3_compatible", "supabase_storage", "firebase_firestore"]);
const MAX_MIRRORS = 3;
const MAX_WIRE_BYTES = 256 * 1024;

/** Pin a reviewed immutable plan in the isolated metadata-only journal. */
export async function pinNativeMirrorPlan(journal: D1Database, tenant: string, id: string, plan: string) {
  if (!safeId(tenant) || !safeId(id) || !digest(plan)) throw new Error("Invalid backup mirror plan identity");
  if (!await canWriteD1Telemetry(journal)) throw new Error("Backup mirror journal exceeds its storage guard");
  const pinned = await journal.prepare(`INSERT INTO storage_mirror_plan_v1(tenant_id,record_id,plan_digest)
    VALUES (?,?,?) ON CONFLICT(tenant_id,record_id) DO NOTHING`).bind(tenant, id, plan).run();
  if (!pinned.success || (await journal.prepare("SELECT plan_digest FROM storage_mirror_plan_v1 WHERE tenant_id=? AND record_id=?")
    .bind(tenant, id).first<string>("plan_digest")) !== plan) throw new Error("Backup mirror plan does not match its pinned receipt");
}

/** Check a staged wire envelope and scope before any plan or provider access. */
export async function validateNativeMirrorRecord(
  installationTenant: string,
  record: StorageRecord,
) {
  const { tenant, family, id, createdAt, expiresAt, digest: wireDigest, wire } = record;
  const locator: StorageRecordLocator = { tenant, family, id, createdAt, expiresAt, digest: wireDigest };
  if (!safeId(installationTenant) || tenant !== installationTenant || !safeId(id) ||
      family !== "backup" || expiresAt !== 0 || !Number.isSafeInteger(createdAt) || createdAt < 0 ||
      !digest(wireDigest) || typeof wire !== "string" || wire.length > MAX_WIRE_BYTES) {
    throw new Error("Invalid backup mirror record");
  }
  const bytes = new TextEncoder().encode(wire).byteLength;
  if (!bytes || bytes > MAX_WIRE_BYTES || (await sha256(wire)) !== wireDigest) {
    throw new Error("Invalid backup mirror wire");
  }
  let sealed: Record<string, unknown>;
  try {
    sealed = JSON.parse(wire);
  } catch {
    throw new Error("Invalid encrypted backup mirror envelope");
  }
  if (!sealed || sealed.algorithm !== "A256GCM" || sealed.version !== 1 ||
      typeof sealed.iv !== "string" || typeof sealed.ciphertext !== "string" ||
      Object.entries({ tenant, family, id, createdAt, expiresAt }).some(([key, value]) => sealed[key] !== value)) {
    throw new Error("Invalid encrypted backup mirror envelope");
  }
  return { locator, bytes };
}

export function approveNativeMirrorTargets(source: SourceIdentity, mirrors: readonly ApprovedNativeMirror[]) {
  if (!safeId(source.resource) || !safeId(source.failureDomain) || !mirrors.length || mirrors.length > MAX_MIRRORS) {
    throw new Error("Invalid backup mirror plan");
  }
  const resources = new Set([source.resource]);
  const domains = new Set([source.failureDomain]);
  const targets = [...mirrors].sort((a, b) => a.resource < b.resource ? -1 : a.resource === b.resource ? 0 : 1);
  for (const target of targets) {
    if (!safeId(target.resource) || !safeId(target.failureDomain) || !safeId(target.revision) ||
        resources.has(target.resource) || domains.has(target.failureDomain) || !supported.has(target.adapter.kind)) {
      throw new Error("Mirrors must use distinct approved resources and failure domains with immutable writes");
    }
    resources.add(target.resource);
    domains.add(target.failureDomain);
  }
  return targets;
}

/**
 * Mirror one previously authenticated and sealed backup chunk. The caller stages
 * it once and retains it until all destinations verify. Pass only the assigned
 * isolated archive outbox, never the ERP database. This does not certify an
 * entire archive, promote a replica, or authorize a restore.
 */
export async function mirrorNativeBackupChunk(
  journal: D1Database,
  installationTenant: string,
  source: SourceIdentity,
  record: StorageRecord,
  mirrors: readonly ApprovedNativeMirror[],
): Promise<Result[]> {
  const { locator, bytes } = await validateNativeMirrorRecord(installationTenant, record);
  const { tenant, id, digest: wireDigest, wire } = record;
  const targets = approveNativeMirrorTargets(source, mirrors);
  const plan = await sha256(JSON.stringify(["backup-mirror-chunk-v1", locator, source.resource, source.failureDomain,
    targets.map(v => [v.resource, v.failureDomain, v.revision, v.adapter.kind])]));
  // Fail closed before sending anything if the schema is missing, the DB is
  // unavailable, or another worker already persisted a different reviewed plan.
  await pinNativeMirrorPlan(journal, tenant, id, plan);

  async function settle(target: ApprovedNativeMirror): Promise<MirrorState> {
    try {
      const restored = await target.adapter.readVerified(locator);
      if (!restored || restored.wire !== wire ||
          Object.entries(locator).some(([key, value]) => restored[key as keyof StorageRecord] !== value)) return "held";
      if (!await canWriteD1Telemetry(journal)) return "held";
      const outcome = await journal.prepare(`UPDATE storage_mirror_target_v1 SET state='verified'
        WHERE tenant_id=? AND record_id=? AND plan_digest=? AND resource=? AND state='held'`)
        .bind(tenant, id, plan, target.resource).run();
      if (outcome.success && outcome.meta.changes === 1) return "verified";
      return await receipt(target) === "verified" ? "verified" : "held";
    } catch {
      return "held";
    }
  }
  function receipt(target: ApprovedNativeMirror) {
    return journal.prepare(`SELECT state FROM storage_mirror_target_v1
      WHERE tenant_id=? AND record_id=? AND plan_digest=? AND resource=?`)
      .bind(tenant, id, plan, target.resource).first<string>("state");
  }
  const results: Result[] = [];
  for (const target of targets) {
    const prior = await receipt(target);
    let state: MirrorState;
    if (prior === "verified") {
      state = "verified"; // Previously persisted evidence, not a fresh availability check.
    } else if (prior === "held") {
      state = await settle(target); // Only exact positive readback, never a second write.
    } else if (!await canWriteD1Telemetry(journal)) {
      state = "deferred";
    } else {
      const claim = await journal.prepare(`INSERT INTO storage_mirror_target_v1(tenant_id,record_id,plan_digest,resource,state)
        VALUES (?,?,?,?,'held') ON CONFLICT(tenant_id,record_id,resource) DO NOTHING`)
        .bind(tenant, id, plan, target.resource).run();
      state = "held";
      if (claim.success && claim.meta.changes === 1) {
        try {
          const reserved = await target.reserveWrite(bytes);
          if (reserved === false) {
            // The only removable claim is our provisional, unspent denial.
            // Leave verified receipts (including concurrent readback) intact.
            const released = await journal.prepare(`DELETE FROM storage_mirror_target_v1
              WHERE tenant_id=? AND record_id=? AND plan_digest=? AND resource=? AND state='held'`)
              .bind(tenant, id, plan, target.resource).run();
            if (released.success && released.meta.changes === 1) state = "deferred";
            else if (await receipt(target) === "verified") state = "verified";
          } else if (reserved === true) {
            const sent = await target.adapter.put(record);
            if (sent.state === "verified" && sent.key === storageRecordObjectKey(locator) && sent.digest === wireDigest) {
              state = await settle(target);
            }
          }
        } catch {
          // An error may have consumed quota or written the object. Preserve
          // the claim; retry may verify exact bytes but never reserve or write again.
        }
      }
    }
    results.push({ resource: target.resource, state });
  }
  return results;
}
