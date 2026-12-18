import { decryptVerifiedBackupChunk, type BackupObjectReceipt } from "./backup-crypto";
import { deriveBackupArchiveKey, openScopedArchive, type BackupArchiveScope } from "./backup-manifest";
import type { ChunkedDocumentReceipt } from "./backup-large-documents";

// A small, append-only isolated recovery drill. Binding identities must come
// from trusted installation inventory, never directly from request fields.
const maxDrillBytes = 8 * 1024 * 1024;
const chunkBytes = 4 * 1024 * 1024;
const safeLabel = /^[A-Za-z0-9_-]{1,128}$/;
const safeRun = /^[A-Za-z0-9_-]{8,128}$/;
const hex = (bytes:Uint8Array) => Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
async function sha256(bytes:Uint8Array) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new Uint8Array(bytes))));
}
type BoundRead = {resourceId:string; bucket:Pick<R2Bucket,"get">};
type IsolatedWrite = {resourceId:string; mode:"isolated-drill"; bucket:Pick<R2Bucket,"get"|"put">};
export async function verifyAndRestoreDocumentToIsolatedBucket(
  backups: BoundRead,
  isolated: IsolatedWrite,
  rootKey: string,
  scope: BackupArchiveScope,
  record: ChunkedDocumentReceipt,
  restoreId: string,
): Promise<{ restoredKey:string; bytes:number; sha256:string; status:"verified_isolated_drill" }> {
  if (!safeLabel.test(backups.resourceId) || !safeLabel.test(isolated.resourceId) ||
      backups.resourceId===isolated.resourceId || backups.bucket===isolated.bucket ||
      isolated.mode!=="isolated-drill" || !safeRun.test(restoreId)) {
    throw new Error("A separate approved recovery bucket is required");
  }
  if (typeof record.sourceKey!=="string" || !record.sourceKey || record.sourceKey.length>512 ||
      record.sourceKey.split("/").some(s=>!/^[A-Za-z0-9_.@-]+$/.test(s)||s==="."||s==="..") ||
      !Number.isSafeInteger(record.sourceSize) || record.sourceSize<0 || record.sourceSize>maxDrillBytes ||
      !Array.isArray(record.chunks) || record.chunks.length!==Math.max(1,Math.ceil(record.sourceSize/chunkBytes))) {
    throw new Error("Document exceeds isolated drill scope");
  }
  const secret=await deriveBackupArchiveKey(rootKey,scope);
  const id=await sha256(new TextEncoder().encode(record.sourceKey));
  const restoredKey=`isolated-restore/${scope.tenantId}/${scope.installationId}/${restoreId}/${record.sourceKey}`;
  const result=new Uint8Array(record.sourceSize);
  let offset=0;
  try {
    for(let i=0;i<record.chunks.length;i++){
      const receipt=record.chunks[i];
      const expectedPath=`backups/${scope.runId}/documents/${id}/${String(i).padStart(8,"0")}.enc`;
      if(receipt.key!==expectedPath)throw new Error("Archive document chunk is not bound to its original key and order");
      const plain=await decryptVerifiedBackupChunk(backups.bucket,secret,scope.runId,receipt);
      try {
        if(record.sourceSize===0){
          if(plain.byteLength!==1||plain[0]!==0)throw new Error("Invalid empty document marker");
        }else{
          const expected=Math.min(chunkBytes,record.sourceSize-offset);
          if(plain.byteLength!==expected)throw new Error("Incomplete isolated restore");
          result.set(plain,offset);offset+=plain.byteLength;
        }
      } finally { plain.fill(0); }
    }
    if(offset!==result.byteLength)throw new Error("Incomplete isolated restore");
    const expected=await sha256(result);
    // Atomic create-if-absent. Never turn a preflight HEAD into permission
    // to overwrite a key; never delete a conflicting or ambiguous result.
    const write=await isolated.bucket.put(restoredKey,result,{
      onlyIf:new Headers({"If-None-Match":"*"}),
      sha256:expected,
      customMetadata:{restoreRunId:restoreId,plaintextSha256:expected},
    });
    if(!write)throw new Error("Recovery key already exists");
    const stored=await isolated.bucket.get(restoredKey);
    if(!stored||stored.size!==result.byteLength)throw new Error("Recovery read-back not verified");
    const observed=new Uint8Array(await stored.arrayBuffer());
    try{
      if(observed.byteLength!==result.byteLength||await sha256(observed)!==expected)throw new Error("Recovery read-back not verified");
    }finally{observed.fill(0);}
    return {restoredKey,bytes:result.byteLength,sha256:expected,status:"verified_isolated_drill"};
  } finally {result.fill(0);}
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
