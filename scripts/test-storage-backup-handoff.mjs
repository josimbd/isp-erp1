import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { build } from "esbuild";
const { outputFiles } = await build({
  stdin: { contents: `
   export * from "./app/lib/storage-backup-handoff.server";
   export * from "./app/lib/storage-provider-native.server.mjs";
   export * from "./workers/lib/backup-crypto";
   export { deriveBackupArchiveKey } from "./workers/lib/backup-manifest";
  `, resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "esm",
});
const mod = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));
const scope = { tenantId:"fixture-a", installationId:"test-host", runId:"synthetic_backup" };
const archiveRoot = randomBytes(32).toString("hex"), transportRoot = randomBytes(32).toString("hex");
const archiveSecret = await mod.deriveBackupArchiveKey(archiveRoot, scope);
const objects = new Map();
const source = {
  async put(k, value) { objects.set(k, Uint8Array.from(value)); },
  async get(k) { const v=objects.get(k); return v ? { arrayBuffer:async()=>Uint8Array.from(v).buffer } : null; },
};
const part = new TextEncoder().encode("synthetic archive only");
const key = `backups/${scope.runId}/chunk.enc`;
const receipt = await mod.writeVerifiedBackupChunk(source, archiveSecret, scope.runId, key, part);
const record = await mod.stageNativeBackupChunk(source, scope, archiveRoot, transportRoot, receipt, 12345678);
assert.equal(record.wire.includes("synthetic archive"), false);
const locator = JSON.parse(JSON.stringify(mod.nativeBackupChunkLocator(record)));
assert.equal(Object.hasOwn(locator,"wire"),false);
let wire=null, calls=0, puts=0;
const profile={id:"11111111-1111-4111-8111-111111111111",kind:"supabase_storage",accountRef:"fixture",resourceRef:"private-media"};
const fetchStub=async (url,init)=>{
  calls++;
  assert.equal(new URL(url).hostname,"fixture.supabase.co");
  assert.equal(init.redirect,"error");
  if (String(url).endsWith("/bucket/private-media")) return Response.json({id:"private-media",public:false});
  if (init.method==="POST") {
    assert.equal(init.headers["x-upsert"],"false");
    puts++;
    wire=init.body;
    return Response.json({Key:"fixture"});
  }
  return wire===null ? new Response("",{status:404}) : new Response(wire);
};
const driver = await mod.createNativeStorageAdapter(profile,{token:"f".repeat(32)},scope.tenantId,fetchStub);
const mode=process.argv[2]??"both";
assert.ok(["backup","readback","both"].includes(mode));
if(mode==="backup"||mode==="both"){
  assert.equal((await driver.test()).write_verified,false);
  assert.equal((await driver.put(record)).duplicate,false);
  assert.equal((await driver.put(record)).duplicate,true);
  assert.equal(puts,1,"replay persisted bytes, never restage after timeout");
  assert.equal(wire,record.wire);
  assert.equal((await driver.readVerified(locator)).wire,record.wire);
  let readSource=0;
  await assert.rejects(mod.stageNativeBackupChunk({get:async()=>{readSource++;}},scope,archiveRoot,transportRoot,
    {...receipt,plaintextBytes:100_000,ciphertextBytes:100_028},12345678),/oversized/);
  assert.equal(readSource,0);
  await assert.rejects(mod.stageNativeBackupChunk(source,scope,transportRoot,archiveRoot,receipt,12345678));
  console.log("PASS local backup handoff: real crypto, source authenticated, bounds before I/O, stable persisted retry, one synthetic provider write.");
}
if(mode==="readback"||mode==="both"){
  wire=null;calls=0;puts=0;
  assert.equal(await mod.readNativeBackupChunk(driver,scope,transportRoot,receipt,locator),null);
  wire=record.wire;
  assert.deepEqual(await mod.readNativeBackupChunk(driver,scope,transportRoot,receipt,locator),objects.get(key));
  let before=calls;
  await assert.rejects(mod.readNativeBackupChunk(driver,{...scope,installationId:"other-host"},transportRoot,receipt,locator),/locator/);
  await assert.rejects(mod.readNativeBackupChunk(driver,{...scope,tenantId:"other-tenant"},transportRoot,receipt,locator),/locator/);
  await assert.rejects(driver.readVerified({...locator,tenant:"other-tenant"}),{code:"record"});
  assert.equal(calls,before,"unknown tenant/installation reach no provider");
  await assert.rejects(mod.readNativeBackupChunk(driver,scope,archiveRoot,receipt,locator),{code:"integrity"});
  await assert.rejects(driver.readVerified({...locator,createdAt:locator.createdAt+1}),{code:"integrity"});
  wire=record.wire.replace("A256GCM","A257GCM");
  await assert.rejects(mod.readNativeBackupChunk(driver,scope,transportRoot,receipt,locator),{code:"integrity"});
  assert.equal(puts,0,"remote retrieval is read-only");
  console.log("PASS local backup retrieval: metadata-only locator, exact encrypted bytes, not-found, wrong scope/time/key, tampering and no writes. Not an isolated restore.");
}
