import assert from "node:assert/strict";
import {randomBytes,createHash} from "node:crypto";
import {build} from "esbuild";
import * as mfApi from "miniflare";

const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),contents:`
 export {deriveBackupArchiveKey} from "./workers/lib/backup-manifest";
 export {exportLargeCustomerDocument} from "./workers/lib/backup-large-documents";
 export {verifyAndRestoreDocumentToIsolatedBucket} from "./workers/lib/backup-restore-isolated";
`},bundle:true,write:false,platform:"node",format:"esm"});
const {deriveBackupArchiveKey,exportLargeCustomerDocument,verifyAndRestoreDocumentToIsolatedBucket}
  =await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
const opts={script:"export default {fetch(){return new Response('fixture')}}",modules:true,
 r2Buckets:["ORIGINAL","ENCRYPTED_ARCHIVE","ISOLATED_RECOVERY"],compatibilityDate:"2026-06-01"};
const mf=new mfApi.Miniflare(mfApi.convertV4MiniflareOptions?mfApi.convertV4MiniflareOptions(opts):opts);
try {
 const original=await mf.getR2Bucket("ORIGINAL"),archive=await mf.getR2Bucket("ENCRYPTED_ARCHIVE"),
   isolated=await mf.getR2Bucket("ISOLATED_RECOVERY");
 const root=randomBytes(32).toString("hex"), scope={tenantId:"fixture_tenant",installationId:"fixture_installation",runId:"fixture_remote_drill"};
 const key=await deriveBackupArchiveKey(root,scope);
 const mode=process.argv[2]??"both";
 assert.ok(["backup","restore","both"].includes(mode));
 const data=new Uint8Array(4*1024*1024+19);
 data.set(new TextEncoder().encode("Fixture document, not tenant data"));data[data.length-1]=123;
 const digest=createHash("sha256").update(data).digest("hex"),path="fixture/documents/test.bin";
 await original.put(path,data);
 const receipt=await exportLargeCustomerDocument(original,archive,key,scope.runId,path);
 assert.equal(receipt.sourceSize,data.byteLength);
 assert.equal(receipt.chunks.length,2);
 for(const r of receipt.chunks){
  const packed=Buffer.from(await (await archive.get(r.key)).arrayBuffer());
  assert.equal(createHash("sha256").update(packed).digest("hex"),r.sha256);
  assert.equal(packed.includes(Buffer.from("Fixture document, not tenant data")),false);
 }
 if(mode!=="restore"){
  assert.equal((await isolated.list()).objects.length,0);
  console.log("PASS local workerd R2 backup: distinct fixture buckets, ranged source export, encrypted chunks and SHA-256; no restore invoked.");
 }
 if(mode!=="backup"){
  const source={resourceId:"archive",bucket:archive},target={resourceId:"drill",mode:"isolated-drill",bucket:isolated};
  const restore=(r=receipt,s=scope,out=target,id="restore_local_01")=>verifyAndRestoreDocumentToIsolatedBucket(source,out,root,s,r,id);
  const restored=await restore();
  assert.equal(restored.status,"verified_isolated_drill");
  assert.equal(restored.sha256,digest);
  assert.equal(restored.bytes,data.byteLength);
  assert.deepEqual(Buffer.from(await (await isolated.get(restored.restoredKey)).arrayBuffer()),Buffer.from(data));
  await assert.rejects(restore(),/already exists/);
  await assert.rejects(restore(receipt,scope,{...target,bucket:archive}),/separate approved/);
  await assert.rejects(restore({...receipt,chunks:[...receipt.chunks].reverse()},scope,target,"restore_local_02"),/bound/);
  await assert.rejects(restore(receipt,{...scope,tenantId:"other"},target,"restore_local_03"));
  const path0="fixture/documents/empty.bin";await original.put(path0,new Uint8Array(0));
  const zero=await exportLargeCustomerDocument(original,archive,key,scope.runId,path0);
  assert.equal((await restore(zero,scope,target,"restore_local_04")).bytes,0);
  assert.equal((await isolated.list()).objects.length,2);
  assert.equal(createHash("sha256").update(Buffer.from(await (await original.get(path)).arrayBuffer())).digest("hex"),digest);
  console.log("PASS local workerd R2 isolated restore: two-chunk checksum read-back, duplicate refusal, wrong tenant, ordering, same bucket denial, and zero-byte file. Original unchanged.");
 }
} finally {await mf.dispose();}
