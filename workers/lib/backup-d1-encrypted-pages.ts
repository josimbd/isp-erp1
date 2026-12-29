import { writeVerifiedBackupChunk,backupRunPrefix,type BackupScope, type BackupObjectReceipt } from "./backup-crypto";
import { exportD1TablePage, type D1ExportPage } from "./backup-d1-export";

/**
 * Exports a single bounded D1 page as an encrypted, read-back-verified R2
 * object. The coordinator must persist the receipt + cursor atomically and
 * establish a consistent snapshot across pages before publishing a manifest.
 *
 * Unsupported binary values fail closed rather than silently corrupting data.
 */
export type EncryptedD1Page = {
  table: string;
  offset: number;
  nextOffset: number | null;
  rowCount: number;
  receipt: BackupObjectReceipt;
};

function canonicalPage(page: D1ExportPage): Uint8Array {
  for (const row of page.rows) {
    for (const column of page.columns) {
      const value = row[column];
      if (value === undefined || typeof value === "bigint" ||
          typeof value === "function" || typeof value === "symbol" ||
          value instanceof ArrayBuffer || ArrayBuffer.isView(value) ||
          (value !== null && typeof value === "object")) {
        throw new Error("Unsupported D1 column value requires lossless encoding");
      }
      if (typeof value === "number" && !Number.isFinite(value)) {
        throw new Error("Non-finite D1 number cannot be exported");
      }
    }
  }
  return new TextEncoder().encode(JSON.stringify({
    version: 1, table: page.table, columns: page.columns,
    offset: page.offset, nextOffset: page.nextOffset, rows: page.rows,
  }));
}

export async function exportEncryptedD1Page(
  db: D1Database,
  backups: R2Bucket,
  secret: string,
  runId: string,
  table: string,
  offset: number,
  limit = 100,
  scope?:BackupScope,
): Promise<EncryptedD1Page> {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(runId)) throw new Error("Invalid backup run identifier");
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new Error("Invalid table identifier");
  const prefix=backupRunPrefix(runId,scope);
  const page = await exportD1TablePage(db, table, offset, limit);
  const payload = canonicalPage(page);
  if (payload.byteLength > 4 * 1024 * 1024) {
    throw new Error("D1 page exceeds encrypted chunk size; retry with a smaller limit");
  }
  const key = prefix+"database/" + table + "/" +
    String(offset).padStart(14, "0") + ".enc";
  const receipt = await writeVerifiedBackupChunk(backups, secret, runId,key,payload,scope);
  return { table, offset, nextOffset: page.nextOffset, rowCount: page.rows.length, receipt };
}
