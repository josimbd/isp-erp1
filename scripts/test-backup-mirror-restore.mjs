import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: `
    export * from "./workers/lib/backup-crypto";
    export * from "./workers/lib/backup-manifest";
    export * from "./workers/lib/backup-restore-isolated";
  `, resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "esm",
});
const cryptoPort = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));
const { deriveBackupArchiveKey, writeBackupManifest, writeVerifiedBackupChunk,
  mirrorVerifiedBackup, previewScopedBackupRestore } = cryptoPort;
const root = randomBytes(32).toString("hex");
const scope = { tenantId: "fixture_tenant", installationId: "fixture_installation", runId: "fixture_run_01" };
const secret = await deriveBackupArchiveKey(root, scope);
const prefix = `backups/${scope.runId}/`;
const page = { version: 1, table: "fixture", columns: ["id", "name"], offset: 0, nextOffset: null,
  rows: [{ id: 1, name: "synthetic record" }] };
const encoder = new TextEncoder();
function store(options = {}) {
  const values = new Map(), writes = [];
  return {
    values, writes, bucket: {
      async put(key, bytes, opts) {
        if (options.fail === key) throw new Error("fixture provider failure");
        if (opts?.onlyIf?.get("If-None-Match") === "*" && values.has(key)) return null;
        const value = Uint8Array.from(bytes);
        if (options.corrupt === key) value[15] ^= 1;
        writes.push(key); values.set(key, value);
        return {};
      },
      async get(key) {
        const value = values.get(key);
        return value ? { arrayBuffer: async () => Uint8Array.from(value).buffer } : null;
      },
    },
  };
}
const source = store();
const src = { resourceId: "source", failureDomainId: "source_domain", bucket: source.bucket };
const key = prefix + "database/fixture/00000000000000.enc";
const database = await writeVerifiedBackupChunk(source.bucket, secret, scope.runId, key, encoder.encode(JSON.stringify(page)));
const document = await writeVerifiedBackupChunk(source.bucket, secret, scope.runId, prefix + "document.enc", encoder.encode("synthetic document"));
const manifest = { version: 1, runId: scope.runId, createdAt: "2026-12-18T00:00:00.000Z",
  database: [database], documents: [document], documentCount: 1, tableCount: 1 };
const receipt = await writeBackupManifest(source.bucket, secret, manifest);
const mirror = (name, backend, failureDomainId = name + "_domain") => ({
  resourceId: name, failureDomainId, bucket: backend.bucket,
});
const mode = process.argv[2] ?? "both";
assert.ok(["backup", "restore", "both"].includes(mode), "choose backup or restore");
if (mode === "backup" || mode === "both") {
  const good = store(), broken = store({ corrupt: document.key });
  const targets = [mirror("good", good), mirror("broken", broken)];
  assert.deepEqual(await mirrorVerifiedBackup(scope, root, src, targets, receipt), {
    state: "degraded", mirrors: [{ resourceId: "good", status: "verified" }, { resourceId: "broken", status:"failed" }],
    verifiedMirrors: 1,
  });
  assert.deepEqual(good.writes, [key, document.key, receipt.key], "manifest is written last");
  assert.equal(broken.values.has(receipt.key), false, "no manifest for a failed mirror");
  assert.deepEqual(good.values.get(key), source.values.get(key), "copy ciphertext exactly, do not re-encrypt");
  assert.equal(Buffer.from(good.values.get(key)).includes("synthetic record"), false);
  assert.equal((await mirrorVerifiedBackup(scope, root, src, [targets[0]], receipt)).state, "verified");
  assert.equal(good.writes.length, 3, "safe retry must not write an already verified object again");
  await assert.rejects(mirrorVerifiedBackup(scope, root, src, [mirror("same", good, src.failureDomainId)], receipt), /distinct/);
  await assert.rejects(mirrorVerifiedBackup(scope, root, src, [mirror("same", source)], receipt), /distinct/);
  await assert.rejects(mirrorVerifiedBackup({...scope, tenantId: "other"}, root, src, [targets[0]], receipt));
  await assert.rejects(mirrorVerifiedBackup({...scope, installationId: "other"}, root, src, [targets[0]], receipt));
  const conflict = store(); const occupied = Uint8Array.of(1, 2, 3); conflict.values.set(key, occupied);
  assert.equal((await mirrorVerifiedBackup(scope, root, src, [mirror("conflict", conflict)], receipt)).state, "unverified");
  assert.deepEqual(conflict.values.get(key), occupied); assert.equal(conflict.writes.length, 0);
  const partial = store({ fail: document.key });
  assert.equal((await mirrorVerifiedBackup(scope, root, src, [mirror("partial", partial)], receipt)).state, "unverified");
  assert.deepEqual(partial.writes, [key]);
  const recovered = store(); recovered.values.set(key, partial.values.get(key));
  assert.equal((await mirrorVerifiedBackup(scope, root, src, [mirror("partial", recovered)], receipt)).state, "verified");
  assert.deepEqual(recovered.writes, [document.key, receipt.key], "recovery resumes missing objects");
  assert.equal(source.writes.length, 3, "source is never written by mirroring");
  console.log("PASS: backup mirror independent-domain check, ciphertext readback, failure recovery, collision safety, tenant and installation isolation. Synthetic storage only.");
}
if (mode === "restore" || mode === "both") {
  const target = store();
  await mirrorVerifiedBackup(scope, root, src, [mirror("target", target)], receipt);
  const readOnly = { get: target.bucket.get };
  assert.deepEqual(await previewScopedBackupRestore(readOnly, root, scope, receipt), {
    status: "preview_verified", verifiedTables: 1, verifiedRows: 1, verifiedDocumentChunks: 1, destinationWritten: false,
  });
  await assert.rejects(previewScopedBackupRestore(readOnly, root, {...scope, tenantId: "other"}, receipt));
  await assert.rejects(previewScopedBackupRestore(readOnly, randomBytes(32).toString("hex"), scope, receipt));
  target.values.get(document.key)[15] ^= 1;
  await assert.rejects(previewScopedBackupRestore(readOnly, root, scope, receipt), /integrity/);
  const bad = store();
  const wrongPage = await writeVerifiedBackupChunk(bad.bucket, secret, scope.runId, key,
    encoder.encode(JSON.stringify({ ...page, nextOffset: 1 })));
  const wrong = await writeBackupManifest(bad.bucket, secret, { ...manifest, database: [wrongPage], documents: [], documentCount: 0 });
  await assert.rejects(previewScopedBackupRestore(bad.bucket, root, scope, wrong), /page sequence/);
  const invalidInventory = await writeBackupManifest(bad.bucket, secret, { ...manifest, database: [wrongPage],
    documents: [], documentCount: 0, tableCount: 2 });
  await assert.rejects(previewScopedBackupRestore(bad.bucket, root, scope, invalidInventory), /table inventory/);
  assert.equal(target.writes.length, 3, "restore preview is read only");
  console.log("PASS: separate read-only restore preview validates D1 page continuity and document chunks, detects wrong scope/key/tampering. No database or bucket writes by preview.");
}
