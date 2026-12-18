import type { BackupObjectReceipt } from "../../workers/lib/backup-crypto";
import { readAuthenticatedBackupChunk } from "../../workers/lib/backup-crypto";
import { openScopedArchive, type BackupArchiveScope } from "../../workers/lib/backup-manifest";
import { previewScopedBackupRestore } from "../../workers/lib/backup-restore-isolated";
import { readNativeBackupChunk } from "./storage-backup-handoff.server";
import type { ApprovedNativeMirror } from "./storage-backup-mirror.server";
import type { StorageRecordLocator } from "./storage-provider-native.server.mjs";

type Target = Pick<ApprovedNativeMirror, "resource" | "failureDomain" | "revision"> & {
  adapter: Pick<ApprovedNativeMirror["adapter"], "kind" | "readVerified">;
};
type Entry = { receipt: BackupObjectReceipt; locator: StorageRecordLocator };
type PinnedCatalog = {
  scope: BackupArchiveScope;
  source: { resource: string; failureDomain: string };
  resource: string;
  failureDomain: string;
  revision: string;
  kind: string;
  manifest: Entry;
  chunks: readonly Entry[];
};
const maxChunks = 6;
const safeId = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);

function sameReceipt(a: BackupObjectReceipt, b: BackupObjectReceipt) {
  return a.key === b.key && a.format === b.format && a.sha256 === b.sha256 &&
    a.plaintextBytes === b.plaintextBytes && a.ciphertextBytes === b.ciphertextBytes;
}

/**
 * Trusted server-only, read-only whole-archive qualification of ONE approved
 * mirror. Catalog locators must be loaded from the tenant-owned archive journal,
 * never user input. Nothing is published, promoted or written to a destination.
 * This proves present integrity of a bounded archive, not source completeness.
 */
export async function inspectNativeBackupArchiveMirror(
  installationTenant: string, expectedScope: BackupArchiveScope, archiveRoot: string, transportRoot: string,
  target: Target, catalog: PinnedCatalog, mode: "verify" | "preview",
) {
  if (!safeId(installationTenant) || installationTenant !== expectedScope.tenantId ||
      !safeId(expectedScope.installationId) || !safeId(expectedScope.runId) || expectedScope.runId.length < 8 ||
      catalog.scope.tenantId !== installationTenant || catalog.scope.installationId !== expectedScope.installationId ||
      catalog.scope.runId !== expectedScope.runId || !safeId(catalog.source.resource) ||
      !safeId(catalog.source.failureDomain) || !safeId(target.resource) || !safeId(target.failureDomain) ||
      !safeId(target.revision) || !safeId(target.adapter.kind) || target.resource !== catalog.resource ||
      target.failureDomain !== catalog.failureDomain || target.revision !== catalog.revision ||
      target.adapter.kind !== catalog.kind || target.resource === catalog.source.resource ||
      target.failureDomain === catalog.source.failureDomain || !Array.isArray(catalog.chunks) ||
      !catalog.chunks.length || catalog.chunks.length > maxChunks ||
      (mode !== "verify" && mode !== "preview")) throw new Error("Archive mirror is not an approved pinned target");

  const scopedPrefix = `backups/${expectedScope.runId}/`;
  if (catalog.manifest.receipt.key !== scopedPrefix + "manifest.enc") throw new Error("Archive mirror manifest is not pinned");
  const entries = new Map<string, Entry>();
  const locatorIds = new Set<string>();
  for (const entry of [catalog.manifest, ...catalog.chunks]) {
    if (!entry || !entry.receipt || typeof entry.receipt.key !== "string" ||
        !entry.receipt.key.startsWith(scopedPrefix) || entry.receipt.key.includes("..") ||
        entries.has(entry.receipt.key) || !safeId(entry.locator?.id) ||
        entry.locator.tenant !== installationTenant || entry.locator.family !== "backup" ||
        locatorIds.has(entry.locator.id)) throw new Error("Archive mirror catalog is invalid");
    entries.set(entry.receipt.key, entry);
    locatorIds.add(entry.locator.id);
  }

  // Cache ciphertext for this invocation only; never fall back to the source
  // or to a different target for a missing item.
  const ciphertext = new Map<string, Uint8Array>();
  const readObject = async (key: string) => {
    const pinned = entries.get(key);
    if (!pinned) return null;
    let bytes = ciphertext.get(key);
    if (!bytes) {
      const fetched = await readNativeBackupChunk(
        target.adapter, expectedScope, transportRoot, pinned.receipt, pinned.locator,
      );
      if (!fetched) return null;
      ciphertext.set(key, fetched);
      bytes = fetched;
    }
    return { arrayBuffer: async () => new Uint8Array(bytes).buffer };
  };
  // Canonical archive verifiers require only keyed read + arrayBuffer. This
  // object is a read-only projection, never a bucket binding.
  const mirrorReader = { get: readObject as Pick<R2Bucket, "get">["get"] };
  try {
    const { chunks, secret } = await openScopedArchive(mirrorReader, archiveRoot, expectedScope, catalog.manifest.receipt);
    if (entries.size !== chunks.length + 1 || chunks.some(chunk => {
      const entry = entries.get(chunk.key);
      return !entry || !sameReceipt(entry.receipt, chunk);
    })) throw new Error("Archive mirror catalog does not match authenticated manifest");

    if (mode === "preview") {
      const preview = await previewScopedBackupRestore(mirrorReader, archiveRoot, expectedScope, catalog.manifest.receipt);
      return { ...preview, verifiedChunks: chunks.length };
    }
    for (const chunk of chunks) {
      const { plain } = await readAuthenticatedBackupChunk(mirrorReader, secret, expectedScope.runId, chunk);
      plain.fill(0);
    }
    return { status: "archive_verified" as const, verifiedChunks: chunks.length, destinationWritten: false as const };
  } finally {
    for (const bytes of ciphertext.values()) bytes.fill(0);
  }
}
