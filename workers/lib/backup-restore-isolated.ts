import { decryptVerifiedBackupChunk, type BackupObjectReceipt } from "./backup-crypto";
import { openScopedArchive, type BackupArchiveScope } from "./backup-manifest";
import type { ChunkedDocumentReceipt } from "./backup-large-documents";

/**
 * Restore one backed-up document ONLY into a separate destination bucket.
 * The caller is responsible for enforcing an isolated restore destination,
 * checking object key collisions and obtaining operator authorization.
 *
 * The source production documents bucket must NEVER be passed as destination.
 */
export async function verifyAndRestoreDocumentToIsolatedBucket(
  backups: R2Bucket,
  isolatedDestination: R2Bucket,
  secret: string,
  runId: string,
  record: ChunkedDocumentReceipt,
  destinationPrefix: string,
): Promise<{ restoredKey: string; bytes: number }> {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(runId)) throw new Error("Invalid backup run ID");
  if (!destinationPrefix.startsWith("isolated-restore/") || destinationPrefix.includes("..")) {
    throw new Error("Restore destination must be isolated");
  }
  if (!record.sourceKey || record.sourceKey.startsWith("/") || record.sourceKey.includes("..") ||
      !Number.isSafeInteger(record.sourceSize) || record.sourceSize < 0 ||
      !record.chunks.length) throw new Error("Invalid document restore receipt");
  const restoredKey = destinationPrefix.replace(/\/$/, "") + "/" + record.sourceKey;
  if (await isolatedDestination.head(restoredKey)) throw new Error("Restore destination already exists");

  // Coalesce 4 MiB encrypted chunks into multipart parts >= 5 MiB.
  // Only the final multipart part may be smaller.
  const upload = await isolatedDestination.createMultipartUpload(restoredKey, {
    customMetadata: { restoreRunId: runId, sourceEtag: record.sourceEtag },
  });
  const parts: R2UploadedPart[] = [];
  let total = 0;
  let buffered: Uint8Array[] = [];
  let bufferedSize = 0;
  const minPartBytes = 5 * 1024 * 1024;
  try {
    for (let index = 0; index < record.chunks.length; index++) {
      const plain = await decryptVerifiedBackupChunk(backups, secret, runId, record.chunks[index]);
      if (record.sourceSize === 0) {
        if (record.chunks.length !== 1 || plain.byteLength !== 1 || plain[0] !== 0) {
          throw new Error("Invalid empty-document marker");
        }
        await upload.abort();
        await isolatedDestination.put(restoredKey, new Uint8Array(0));
        return { restoredKey, bytes: 0 };
      }
      total += plain.byteLength;
      if (total > record.sourceSize) throw new Error("Restored document exceeds source size");
      buffered.push(plain);
      bufferedSize += plain.byteLength;
      const isFinal = index === record.chunks.length - 1;
      if (bufferedSize >= minPartBytes || isFinal) {
        const merged = new Uint8Array(bufferedSize);
        let offset = 0;
        for (const chunk of buffered) { merged.set(chunk, offset); offset += chunk.byteLength; }
        parts.push(await upload.uploadPart(parts.length + 1, merged));
        buffered = [];
        bufferedSize = 0;
      }
    }
    if (total !== record.sourceSize) throw new Error("Restored document size mismatch");
    await upload.complete(parts);
    const result = await isolatedDestination.head(restoredKey);
    if (!result || result.size !== total) throw new Error("Restored object verification failed");
    return { restoredKey, bytes: total };
  } catch (error) {
    try { await upload.abort(); } catch { /* preserve original failure */ }
    throw error;
  }
}

type RestorePage = {
  version: 1;
  table: string;
  columns: string[];
  offset: number;
  nextOffset: number | null;
  rows: Record<string, unknown>[];
};

/** Preview a D1 page archive without a restore destination or any writes. */
export async function previewScopedBackupRestore(
  bucket: Pick<R2Bucket, "get">, root: string, scope: BackupArchiveScope, receipt: BackupObjectReceipt,
): Promise<{
  status: "preview_verified";
  verifiedTables: number;
  verifiedRows: number;
  verifiedDocumentChunks: number;
  destinationWritten: false;
}> {
  const { manifest, secret } = await openScopedArchive(bucket, root, scope, receipt);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const pages = new Map<string, Array<{ offset: number; nextOffset: number | null; columnList: string; rows: number }>>();
  const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;
  for (const chunk of manifest.database) {
    const plain = await decryptVerifiedBackupChunk(bucket, secret, scope.runId, chunk);
    try {
      const page = JSON.parse(decoder.decode(plain)) as RestorePage;
      if (!page || page.version !== 1 || typeof page.table !== "string" || !identifier.test(page.table) ||
          !Number.isSafeInteger(page.offset) || page.offset < 0 ||
          chunk.key !== `backups/${scope.runId}/database/${page.table}/${String(page.offset).padStart(14, "0")}.enc` ||
          !Array.isArray(page.columns) || !page.columns.length ||
          page.columns.some(c => typeof c !== "string" || !identifier.test(c)) ||
          new Set(page.columns).size !== page.columns.length ||
          !Array.isArray(page.rows) || page.rows.length > 500 ||
          (page.nextOffset !== null && (!Number.isSafeInteger(page.nextOffset) ||
            page.nextOffset <= page.offset || page.nextOffset !== page.offset + page.rows.length))) {
        throw new Error("Invalid encrypted D1 restore page");
      }
      for (const row of page.rows) {
        if (!row || typeof row !== "object" || Array.isArray(row) || Object.keys(row).length !== page.columns.length ||
            page.columns.some(c => !Object.hasOwn(row, c) || !(
              row[c] === null || typeof row[c] === "string" || typeof row[c] === "boolean" ||
              (typeof row[c] === "number" && Number.isFinite(row[c]))
            ))) throw new Error("Invalid D1 restore row");
      }
      const table = pages.get(page.table) ?? [];
      table.push({ offset: page.offset, nextOffset: page.nextOffset,
        columnList: JSON.stringify(page.columns), rows: page.rows.length });
      pages.set(page.table, table);
    } finally {
      plain.fill(0);
    }
  }
  if (pages.size !== manifest.tableCount) throw new Error("Archive table inventory mismatch");
  let verifiedRows = 0;
  for (const table of pages.values()) {
    table.sort((a, b) => a.offset - b.offset);
    if (table[0].offset !== 0 || table.some((page, i) => page.columnList !== table[0].columnList ||
        page.nextOffset !== (table[i + 1]?.offset ?? null))) throw new Error("Archive page sequence incomplete");
    verifiedRows += table.reduce((total, page) => total + page.rows, 0);
  }
  for (const chunk of manifest.documents) {
    const plain = await decryptVerifiedBackupChunk(bucket, secret, scope.runId, chunk);
    plain.fill(0);
  }
  return { status: "preview_verified", verifiedTables: pages.size, verifiedRows,
    verifiedDocumentChunks: manifest.documents.length, destinationWritten: false };
}
