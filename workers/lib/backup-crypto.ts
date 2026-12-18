/**
 * Encrypted backup object primitives. This module is deliberately not a backup
 * scheduler: callers must first establish a consistent D1 snapshot, enumerate
 * all document objects and pass an isolated restore test before activation.
 *
 * One object per bounded chunk avoids holding the full ERP archive in memory.
 * Never log plaintext, the encryption secret or derived keys.
 */
const encoder = new TextEncoder();

export type BackupObjectReceipt = {
  key: string;
  plaintextBytes: number;
  ciphertextBytes: number;
  sha256: string;
  format: "jupiterbd-backup-chunk-v1";
};

function parseKey(hex: string): Uint8Array<ArrayBuffer> {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error("Invalid backup encryption key configuration");
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function toHex(data: Uint8Array): string {
  return Array.from(data, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(data: Uint8Array): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(data))));
}

async function objectKey(secret: string, runId: string, key: string, usage: KeyUsage[]): Promise<CryptoKey> {
  const root = await crypto.subtle.importKey("raw", parseKey(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: encoder.encode("jupiterbd:backup:v1"),
      info: encoder.encode(JSON.stringify([runId, key])) },
    root, { name: "AES-GCM", length: 256 }, false, usage
  );
}

function aad(runId: string, key: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(JSON.stringify(["jupiterbd-backup-chunk-v1", runId, key]));
}

/** Write an encrypted chunk and verify its stored bytes before returning success. */
export async function writeVerifiedBackupChunk(
  bucket: R2Bucket,
  secret: string,
  runId: string,
  key: string,
  plain: Uint8Array,
): Promise<BackupObjectReceipt> {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(runId)) throw new Error("Invalid backup run identifier");
  if (!key.startsWith("backups/" + runId + "/") || key.includes("..") || key.length > 900) {
    throw new Error("Invalid backup object path");
  }
  if (plain.byteLength === 0 || plain.byteLength > 4 * 1024 * 1024) {
    throw new Error("Backup chunk must be between 1 byte and 4 MiB");
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad(runId, key) },
    await objectKey(secret, runId, key, ["encrypt"]), new Uint8Array(plain)
  ));
  const packed = new Uint8Array(iv.length + encrypted.length);
  packed.set(iv);
  packed.set(encrypted, iv.length);
  const digest = await sha256(packed);
  await bucket.put(key, packed, {
    httpMetadata: { contentType: "application/octet-stream" },
    customMetadata: { format: "jupiterbd-backup-chunk-v1", sha256: digest },
  });
  const stored = await bucket.get(key);
  if (!stored) throw new Error("Encrypted backup object could not be read back");
  const storedBytes = new Uint8Array(await stored.arrayBuffer());
  if (storedBytes.byteLength !== packed.byteLength || await sha256(storedBytes) !== digest) {
    throw new Error("Encrypted backup object integrity verification failed");
  }
  return { key, plaintextBytes: plain.byteLength, ciphertextBytes: packed.byteLength,
    sha256: digest, format: "jupiterbd-backup-chunk-v1" };
}

/** Read ciphertext for an authorized encrypted export without disclosing keys. */
export async function readVerifiedBackupCiphertext(
  bucket: Pick<R2Bucket, "get">,
  runId: string,
  receipt: BackupObjectReceipt,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(runId) || receipt.format!=="jupiterbd-backup-chunk-v1" ||
      !receipt.key.startsWith("backups/" + runId + "/") || receipt.key.includes("..") ||
      !Number.isSafeInteger(receipt.plaintextBytes) || receipt.plaintextBytes<1 || receipt.plaintextBytes>4*1024*1024 ||
      receipt.ciphertextBytes!==receipt.plaintextBytes+28 || !/^[a-f0-9]{64}$/i.test(receipt.sha256)) {
    throw new Error("Invalid backup receipt path");
  }
  const object = await bucket.get(receipt.key);
  if (!object) throw new Error("Backup object missing");
  const packed = new Uint8Array(await object.arrayBuffer());
  if (packed.byteLength !== receipt.ciphertextBytes || await sha256(packed) !== receipt.sha256) {
    throw new Error("Backup ciphertext integrity verification failed");
  }
  if (packed.length < 29) throw new Error("Invalid encrypted backup chunk");
  return packed;
}

/** Used only by a trusted isolated restore/verifier; never expose via HTTP. */
export async function readAuthenticatedBackupChunk(
  bucket: Pick<R2Bucket, "get">,
  secret: string,
  runId: string,
  receipt: BackupObjectReceipt,
): Promise<{ packed: Uint8Array<ArrayBuffer>; plain: Uint8Array<ArrayBuffer> }> {
  const packed=await readVerifiedBackupCiphertext(bucket,runId,receipt);
  const plain = new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: packed.slice(0, 12), additionalData: aad(runId, receipt.key) },
    await objectKey(secret, runId, receipt.key, ["decrypt"]), packed.slice(12)
  ));
  if (plain.byteLength !== receipt.plaintextBytes) throw new Error("Backup plaintext size mismatch");
  return { packed, plain };
}

/** Read-only authenticated decryption; never expose the result via HTTP. */
export async function decryptVerifiedBackupChunk(
  bucket: Pick<R2Bucket, "get">,
  secret: string,
  runId: string,
  receipt: BackupObjectReceipt,
): Promise<Uint8Array<ArrayBuffer>> {
  return (await readAuthenticatedBackupChunk(bucket, secret, runId, receipt)).plain;
}
