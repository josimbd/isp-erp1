import { writeVerifiedBackupChunk, type BackupObjectReceipt } from "./backup-crypto";

/**
 * Bounded R2 range-copy helper for documents of any size. Does not alter the
 * source object. A coordinator must persist the returned chunk receipts and
 * original object key, size, etag and metadata in its encrypted manifest.
 */
export type ChunkedDocumentReceipt = {
  sourceKey: string;
  sourceSize: number;
  sourceEtag: string;
  chunks: BackupObjectReceipt[];
};

const CHUNK_SIZE = 4 * 1024 * 1024;

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

async function sourceId(key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return hex(new Uint8Array(digest));
}

export async function exportLargeCustomerDocument(
  documents: R2Bucket,
  backups: R2Bucket,
  secret: string,
  runId: string,
  sourceKey: string,
): Promise<ChunkedDocumentReceipt> {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(runId)) throw new Error("Invalid backup run identifier");
  const original = await documents.head(sourceKey);
  if (!original) throw new Error("Source document missing");
  if (!Number.isSafeInteger(original.size) || original.size < 0) throw new Error("Invalid source size");
  const id = await sourceId(sourceKey);
  const chunks: BackupObjectReceipt[] = [];
  const count = Math.max(1, Math.ceil(original.size / CHUNK_SIZE));
  for (let index = 0; index < count; index++) {
    const offset = index * CHUNK_SIZE;
    const length = Math.min(CHUNK_SIZE, original.size - offset);
    // Empty documents need a distinct encrypted marker, since the encrypted
    // chunk writer intentionally refuses zero-byte payloads.
    const payload = length === 0
      ? new Uint8Array([0])
      : new Uint8Array(await (async () => {
          const part = await documents.get(sourceKey, {
            range: { offset, length },
            onlyIf: { etagMatches: original.etag },
          });
          if (!part || !("arrayBuffer" in part)) throw new Error("Document changed during range export");
          const bytes = await part.arrayBuffer();
          if (bytes.byteLength !== length) throw new Error("Incomplete document range");
          return bytes;
        })());
    const key = "backups/" + runId + "/documents/" + id + "/" + index.toString().padStart(8, "0") + ".enc";
    chunks.push(await writeVerifiedBackupChunk(backups, secret, runId, key, payload));
  }
  const after = await documents.head(sourceKey);
  if (!after || after.etag !== original.etag || after.size !== original.size) {
    throw new Error("Document changed during backup; do not publish manifest");
  }
  return { sourceKey, sourceSize: original.size, sourceEtag: original.etag, chunks };
}
