import {
  makeStorageRecord, openStorageRecord, sha256, type NativeStorageAdapter, type StorageRecord,
  type StorageRecordLocator,
} from "./storage-provider-native.server.mjs";
import { readAuthenticatedBackupChunk, type BackupObjectReceipt } from "../../workers/lib/backup-crypto";
import { deriveBackupArchiveKey, type BackupArchiveScope } from "../../workers/lib/backup-manifest";

// The native bounded envelope has a smaller limit than a whole R2 archive chunk.
// Reject larger chunks before source reads; a durable multi-fragment coordinator
// must be supplied before mapping ordinary 4 MiB chunks onto this envelope.
const maxCiphertextBytes = 90_000;
const validScopeId = (value: unknown, max: number) => typeof value === "string" &&
  value.length <= max && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value);
const encoder = new TextEncoder();

function check(scope: BackupArchiveScope, receipt: BackupObjectReceipt) {
  if (!validScopeId(scope.tenantId, 64) || !validScopeId(scope.installationId, 128) ||
      !validScopeId(scope.runId, 128) || scope.runId.length < 8 ||
      receipt.format !== "jupiterbd-backup-chunk-v1" ||
      typeof receipt.key !== "string" || !receipt.key.startsWith(`backups/${scope.runId}/`) ||
      receipt.key.includes("..") || receipt.key.length > 900 ||
      !/^[a-f0-9]{64}$/.test(receipt.sha256) ||
      !Number.isSafeInteger(receipt.plaintextBytes) || receipt.plaintextBytes < 1 ||
      receipt.ciphertextBytes !== receipt.plaintextBytes + 28 ||
      receipt.ciphertextBytes > maxCiphertextBytes) throw new Error("Invalid or oversized backup handoff chunk");
}
async function idFor(scope: BackupArchiveScope, receipt: BackupObjectReceipt) {
  return "archive-" + await sha256(JSON.stringify([
    "stored-backup-chunk-v1", scope.tenantId, scope.installationId, scope.runId,
    receipt.key, receipt.sha256, receipt.ciphertextBytes,
  ]));
}
async function wrappingKey(rootKey: string, scope: BackupArchiveScope) {
  if (!/^[a-f0-9]{64}$/i.test(rootKey)) throw new Error("Invalid backup handoff key");
  const raw = Uint8Array.from(rootKey.match(/../g)!, byte => parseInt(byte, 16));
  try {
    const key = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({
      name: "HKDF", hash: "SHA-256", salt: encoder.encode("jupiterbd:stored-backup-chunk:v1"),
      info: encoder.encode(JSON.stringify([scope.tenantId, scope.installationId, scope.runId])),
    }, key, 256);
    return Array.from(new Uint8Array(bits), x => x.toString(16).padStart(2, "0")).join("");
  } finally {
    raw.fill(0);
  }
}
function encode(bytes: Uint8Array) {
  let value = "";
  for (let i = 0; i < bytes.length; i += 4096) value += String.fromCharCode(...bytes.subarray(i, i + 4096));
  return btoa(value);
}

/** Stage once, then persist the exact sealed record before an authorized dispatch. */
export async function stageNativeBackupChunk(
  source: Pick<R2Bucket, "get">, scope: BackupArchiveScope, archiveRoot: string, transportRoot: string,
  receipt: BackupObjectReceipt, createdAt: number,
): Promise<StorageRecord> {
  check(scope, receipt);
  if (!Number.isSafeInteger(createdAt) || createdAt < 0) throw new Error("Invalid backup archive time");
  const key = await wrappingKey(transportRoot, scope);
  const archiveKey = await deriveBackupArchiveKey(archiveRoot, scope);
  const { packed, plain } = await readAuthenticatedBackupChunk(source, archiveKey, scope.runId, receipt);
  plain.fill(0);
  return makeStorageRecord({ tenant: scope.tenantId, family: "backup", id: await idFor(scope, receipt),
    createdAt, payload: encode(packed), keyHex: key });
}

/** Persist the locator beside the trusted original archive receipt after verification. */
export function nativeBackupChunkLocator(record: StorageRecord): StorageRecordLocator {
  const { tenant, family, id, createdAt, expiresAt, digest } = record;
  return { tenant, family, id, createdAt, expiresAt, digest };
}

/** Recover original ciphertext only. No destination writes, SQL, or automatic failover. */
export async function readNativeBackupChunk(
  adapter: Pick<NativeStorageAdapter, "readVerified">, scope: BackupArchiveScope, transportRoot: string,
  receipt: BackupObjectReceipt, locator: StorageRecordLocator,
): Promise<Uint8Array | null> {
  check(scope, receipt);
  if (locator.tenant !== scope.tenantId || locator.family !== "backup" ||
      locator.id !== await idFor(scope, receipt) || locator.expiresAt !== 0 ||
      !Number.isSafeInteger(locator.createdAt) || locator.createdAt < 0 ||
      !/^[a-f0-9]{64}$/.test(locator.digest)) throw new Error("Backup handoff locator mismatch");
  const key = await wrappingKey(transportRoot, scope);
  const actual = await adapter.readVerified(locator);
  if (!actual) return null;
  if (actual.tenant !== locator.tenant || actual.family !== locator.family || actual.id !== locator.id ||
      actual.createdAt !== locator.createdAt || actual.expiresAt !== locator.expiresAt ||
      actual.digest !== locator.digest) throw new Error("Backup handoff locator mismatch");
  const b64 = await openStorageRecord(actual, key);
  let packed: Uint8Array;
  try {
    if (b64.length !== Math.ceil(receipt.ciphertextBytes / 3) * 4) throw new Error();
    packed = Uint8Array.from(atob(b64), char => char.charCodeAt(0));
  } catch { throw new Error("Backup handoff integrity check failed"); }
  if (packed.length !== receipt.ciphertextBytes || await sha256(packed) !== receipt.sha256) {
    throw new Error("Backup handoff integrity check failed");
  }
  return packed;
}
