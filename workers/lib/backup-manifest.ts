import { decryptVerifiedBackupChunk, writeVerifiedBackupChunk,backupRunPrefix,backupObjectPathAllowed,type BackupScope, type BackupObjectReceipt } from "./backup-crypto";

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

function validateReceipt(receipt: BackupObjectReceipt, runId: string,scope?:BackupScope): void {
  if (!receipt || receipt.format !== "jupiterbd-backup-chunk-v1" ||
      typeof receipt.key !== "string" ||
      !backupObjectPathAllowed(runId,receipt.key,scope) ||
      !/^[a-f0-9]{64}$/i.test(receipt.sha256) ||
      !Number.isSafeInteger(receipt.plaintextBytes) || receipt.plaintextBytes < 1 ||
      !Number.isSafeInteger(receipt.ciphertextBytes) || receipt.ciphertextBytes < 29 ||
      (scope&&(receipt.plaintextBytes>4*1024*1024||receipt.ciphertextBytes!==receipt.plaintextBytes+28))) {
    throw new Error("Invalid backup manifest receipt");
  }
}

function validateManifest(manifest: BackupManifest,scope?:BackupScope): void {
  if (!manifest || manifest.version !== 1 ||
      !/^[a-zA-Z0-9_-]{8,128}$/.test(manifest.runId) ||
      !Number.isFinite(Date.parse(manifest.createdAt)) ||
      !Array.isArray(manifest.database) || !Array.isArray(manifest.documents) ||
      !Number.isSafeInteger(manifest.tableCount) || manifest.tableCount < 1 ||
      !Number.isSafeInteger(manifest.documentCount) || manifest.documentCount < 0) {
    throw new Error("Invalid backup manifest");
  }
  if(scope&&new Date(manifest.createdAt).toISOString().slice(0,10)!==scope.date)throw new Error("Manifest date does not match installation scope");
  const seen = new Set<string>();
  for (const receipt of [...manifest.database, ...manifest.documents]) {
    validateReceipt(receipt, manifest.runId,scope);
    if (seen.has(receipt.key)) throw new Error("Duplicate backup manifest object");
    seen.add(receipt.key);
  }
  if (manifest.database.length < 1 || manifest.documents.length !== manifest.documentCount) {
    throw new Error("Incomplete backup manifest inventory");
  }
}

export async function writeBackupManifest(
  bucket: R2Bucket, secret: string, manifest: BackupManifest,scope?:BackupScope,
): Promise<BackupObjectReceipt> {
  validateManifest(manifest,scope);
  const key = backupRunPrefix(manifest.runId,scope)+"manifest.enc";
  if ([...manifest.database, ...manifest.documents].some(x => x.key === key)) {
    throw new Error("Manifest cannot include itself");
  }
  return writeVerifiedBackupChunk(bucket, secret, manifest.runId, key, enc.encode(JSON.stringify(manifest)),scope);
}

/**
 * Verify that every listed object can be authenticated and decrypted.
 * Caller must additionally restore to an isolated D1/R2 environment.
 */
export async function verifyBackupManifest(
  bucket: R2Bucket, secret: string, runId: string, manifestReceipt: BackupObjectReceipt,scope?:BackupScope,
): Promise<{ manifest: BackupManifest; verifiedObjects: number; verifiedPlaintextBytes: number }> {
  if (manifestReceipt.key !== backupRunPrefix(runId,scope)+"manifest.enc") {
    throw new Error("Invalid manifest object key");
  }
  const plaintext = await decryptVerifiedBackupChunk(bucket, secret, runId,manifestReceipt,scope);
  const manifest = JSON.parse(dec.decode(plaintext)) as BackupManifest;
  validateManifest(manifest,scope);
  if (manifest.runId !== runId) throw new Error("Backup run identifier mismatch");
  let bytes = 0;
  for (const receipt of [...manifest.database, ...manifest.documents]) {
    const chunk = await decryptVerifiedBackupChunk(bucket, secret, runId,receipt,scope);
    bytes += chunk.byteLength;
  }
  return { manifest, verifiedObjects: manifest.database.length + manifest.documents.length,
    verifiedPlaintextBytes: bytes };
}
