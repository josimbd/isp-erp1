import { decryptVerifiedBackupChunk, readAuthenticatedBackupChunk, readVerifiedBackupCiphertext, writeVerifiedBackupChunk, type BackupObjectReceipt } from "./backup-crypto";

/**
 * An encrypted, authenticated inventory for a single backup run.
 * This does not itself prove D1 snapshot consistency or restore correctness.
 */
export type BackupManifest = {
  version: 1;
  runId: string;
  createdAt: string;
  database: BackupObjectReceipt[];
  documents: BackupObjectReceipt[];
  documentCount: number;
  tableCount: number;
};

const enc = new TextEncoder();
const dec = new TextDecoder();

function validateReceipt(receipt: BackupObjectReceipt, runId: string): void {
  if (!receipt || receipt.format !== "jupiterbd-backup-chunk-v1" ||
      typeof receipt.key !== "string" ||
      !receipt.key.startsWith("backups/" + runId + "/") ||
      receipt.key.includes("..") ||
      !/^[a-f0-9]{64}$/i.test(receipt.sha256) ||
      !Number.isSafeInteger(receipt.plaintextBytes) || receipt.plaintextBytes < 1 ||
      !Number.isSafeInteger(receipt.ciphertextBytes) || receipt.ciphertextBytes < 29) {
    throw new Error("Invalid backup manifest receipt");
  }
}

function validateManifest(manifest: BackupManifest): void {
  if (!manifest || manifest.version !== 1 ||
      !/^[a-zA-Z0-9_-]{8,128}$/.test(manifest.runId) ||
      !Number.isFinite(Date.parse(manifest.createdAt)) ||
      !Array.isArray(manifest.database) || !Array.isArray(manifest.documents) ||
      !Number.isSafeInteger(manifest.tableCount) || manifest.tableCount < 1 ||
      !Number.isSafeInteger(manifest.documentCount) || manifest.documentCount < 0) {
    throw new Error("Invalid backup manifest");
  }
  const seen = new Set<string>();
  for (const receipt of [...manifest.database, ...manifest.documents]) {
    validateReceipt(receipt, manifest.runId);
    if (seen.has(receipt.key)) throw new Error("Duplicate backup manifest object");
    seen.add(receipt.key);
  }
  if (manifest.database.length < 1 || manifest.documents.length !== manifest.documentCount) {
    throw new Error("Incomplete backup manifest inventory");
  }
}

export async function writeBackupManifest(
  bucket: R2Bucket, secret: string, manifest: BackupManifest,
): Promise<BackupObjectReceipt> {
  validateManifest(manifest);
  const key = "backups/" + manifest.runId + "/manifest.enc";
  if ([...manifest.database, ...manifest.documents].some(x => x.key === key)) {
    throw new Error("Manifest cannot include itself");
  }
  return writeVerifiedBackupChunk(bucket, secret, manifest.runId, key, enc.encode(JSON.stringify(manifest)));
}

/**
 * Verify that every listed object can be authenticated and decrypted.
 * Caller must additionally restore to an isolated D1/R2 environment.
 */
export async function verifyBackupManifest(
  bucket: R2Bucket, secret: string, runId: string, manifestReceipt: BackupObjectReceipt,
): Promise<{ manifest: BackupManifest; verifiedObjects: number; verifiedPlaintextBytes: number }> {
  if (manifestReceipt.key !== "backups/" + runId + "/manifest.enc") {
    throw new Error("Invalid manifest object key");
  }
  const plaintext = await decryptVerifiedBackupChunk(bucket, secret, runId, manifestReceipt);
  const manifest = JSON.parse(dec.decode(plaintext)) as BackupManifest;
  validateManifest(manifest);
  if (manifest.runId !== runId) throw new Error("Backup run identifier mismatch");
  let bytes = 0;
  for (const receipt of [...manifest.database, ...manifest.documents]) {
    const chunk = await decryptVerifiedBackupChunk(bucket, secret, runId, receipt);
    bytes += chunk.byteLength;
  }
  return { manifest, verifiedObjects: manifest.database.length + manifest.documents.length,
    verifiedPlaintextBytes: bytes };
}

export type BackupArchiveScope = { tenantId: string; installationId: string; runId: string };
export type BackupArchiveSource = {
  resourceId: string;
  failureDomainId: string;
  bucket: Pick<R2Bucket, "get">;
};
export type BackupArchiveMirror = Omit<BackupArchiveSource, "bucket"> & {
  bucket: Pick<R2Bucket, "get" | "put">;
};

const validScopeId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const runIdPattern = /^[a-zA-Z0-9_-]{8,128}$/;
// This synchronous candidate intentionally caps R2 subrequests. A durable,
// checkpointed coordinator is necessary before admitting larger archives.
const maxMirrorChunks = 6;
const maxMirrors = 3;

/** Trusted server use only. Archive producers must use this same scope key. */
export async function deriveBackupArchiveKey(root: string, scope: BackupArchiveScope): Promise<string> {
  if (!/^[0-9a-f]{64}$/i.test(root) || !validScopeId(scope.tenantId) ||
      !validScopeId(scope.installationId) || !runIdPattern.test(scope.runId)) {
    throw new Error("Invalid backup archive scope or key");
  }
  const raw = Uint8Array.from(root.match(/../g)!, byte => parseInt(byte, 16));
  try {
    const key = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({
      name: "HKDF", hash: "SHA-256", salt: enc.encode("jupiterbd:backup-archive-scope:v1"),
      info: enc.encode(JSON.stringify([scope.tenantId, scope.installationId, scope.runId])),
    }, key, 256);
    return Array.from(new Uint8Array(bits), x => x.toString(16).padStart(2, "0")).join("");
  } finally {
    raw.fill(0);
  }
}

export async function openScopedArchive(
  bucket: Pick<R2Bucket, "get">, root: string, scope: BackupArchiveScope, receipt: BackupObjectReceipt,
) {
  const secret = await deriveBackupArchiveKey(root, scope);
  const { runId } = scope;
  if (receipt.key !== "backups/" + runId + "/manifest.enc") throw new Error("Invalid manifest object key");
  const plain = await decryptVerifiedBackupChunk(bucket, secret, runId, receipt);
  try {
    const manifest = JSON.parse(dec.decode(plain)) as BackupManifest;
    validateManifest(manifest);
    if (manifest.runId !== runId) throw new Error("Backup run identifier mismatch");
    const chunks = [...manifest.database, ...manifest.documents];
    if (chunks.some(x => x.key === receipt.key)) throw new Error("Manifest cannot include itself");
    if (chunks.length > maxMirrorChunks) throw new Error("Archive exceeds bounded verification capacity");
    return { manifest, secret, chunks };
  } finally {
    plain.fill(0);
  }
}

/**
 * Copy an authenticated tenant-scoped archive to independent R2 mirrors.
 * Identities must be obtained from trusted deployment inventory, not UI input.
 * Partial mirrors are never reported as verified. The manifest is copied last;
 * retries only accept existing bytes if their length and digest exactly match.
 */
export async function mirrorVerifiedBackup(
  scope: BackupArchiveScope, root: string, source: BackupArchiveSource,
  targets: readonly BackupArchiveMirror[], receipt: BackupObjectReceipt,
): Promise<{
  state: "verified" | "degraded" | "unverified";
  mirrors: Array<{ resourceId: string; status: "verified" | "failed" }>;
  verifiedMirrors: number;
}> {
  const resources = new Set<string>(), domains = new Set<string>(), buckets = new Set<object>();
  if (!targets.length || targets.length > maxMirrors) throw new Error("Invalid mirror count");
  for (const item of [source, ...targets]) {
    if (!validScopeId(item.resourceId) || !validScopeId(item.failureDomainId) ||
        resources.has(item.resourceId) || domains.has(item.failureDomainId) || buckets.has(item.bucket)) {
      throw new Error("Backup mirrors must have distinct attested resources and failure domains");
    }
    resources.add(item.resourceId); domains.add(item.failureDomainId); buckets.add(item.bucket);
  }
  const archive = await openScopedArchive(source.bucket, root, scope, receipt);
  const mirrors = targets.map(x => ({ resourceId: x.resourceId, status: "verified" as "verified" | "failed" }));
  for (const item of [...archive.chunks, receipt]) {
    // Verify source authentication (not just a checksum) before attempting writes.
    const { packed, plain } = await readAuthenticatedBackupChunk(source.bucket, archive.secret, scope.runId, item);
    plain.fill(0);
    for (const [i, target] of targets.entries()) {
      if (mirrors[i].status === "failed") continue;
      try {
        await target.bucket.put(item.key, packed, {
          onlyIf: new Headers({ "If-None-Match": "*" }),
          httpMetadata: { contentType: "application/octet-stream" },
          customMetadata: { format: item.format, sha256: item.sha256 },
        });
        // Includes successful new writes, and precondition misses on safe retries.
        await readVerifiedBackupCiphertext(target.bucket, scope.runId, item);
      } catch {
        // Provider errors can contain credentials or object paths.
        mirrors[i].status = "failed";
      }
    }
  }
  const verifiedMirrors = mirrors.filter(x => x.status === "verified").length;
  return { state: verifiedMirrors === targets.length ? "verified" : verifiedMirrors > 0 ? "degraded" : "unverified",
    mirrors, verifiedMirrors };
}
