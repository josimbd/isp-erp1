import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
const { outputFiles }=await build({
 stdin:{resolveDir:process.cwd(),contents:`
  export {inspectNativeBackupArchiveMirror,publishNativeBackupArchiveMirror} from "./app/lib/storage-backup-archive.server";
  export {stageNativeBackupChunk,nativeBackupChunkLocator} from "./app/lib/storage-backup-handoff.server";
  export {createNativeStorageAdapter,storageRecordObjectKey} from "./app/lib/storage-provider-native.server.mjs";
  export {writeVerifiedBackupChunk} from "./workers/lib/backup-crypto";
  export {writeBackupManifest,deriveBackupArchiveKey} from "./workers/lib/backup-manifest";
 `},platform:"node",format:"esm",bundle:true,write:false,
});
const m=await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
const archiveRoot=randomBytes(32).toString("hex"),transportRoot=randomBytes(32).toString("hex");
const encode=value=>new TextEncoder().encode(JSON.stringify(value));
const tenantId="fixture-tenant";
const sourceIdentity={resource:"fixture-source",failureDomain:"fixture-source-domain"};
const ids=["11111111-1111-4111-8111-111111111111","22222222-2222-4222-8222-222222222222"];
async function syntheticTarget(ref,index){
 const providerStore=new Map(), calls=[], metrics={puts:0,denyRead:new Set(),loseReply:new Set()};
 const adapter=await m.createNativeStorageAdapter({
  id:ids[index],kind:"supabase_storage",accountRef:ref,resourceRef:"fixture-private",
 },{token:"t".repeat(32)},tenantId,async (url,opts={})=>{
  const u=new URL(url);
  assert.equal(u.hostname,ref+".supabase.co"); assert.equal(opts.redirect,"error");
  if(u.pathname.endsWith("/bucket/fixture-private"))return Response.json({id:"fixture-private",public:false});
  const nativeKey=u.pathname.slice(u.pathname.indexOf("/erp-v1/")+1);
  calls.push(nativeKey);
  if(opts.method==="POST"){
   metrics.puts++;
   assert.equal(new Headers(opts.headers).get("x-upsert"),"false");
   assert.ok(!providerStore.has(nativeKey));
   providerStore.set(nativeKey,opts.body);
   if(metrics.loseReply.has(nativeKey))throw Error("fixture lost upload receipt");
   return Response.json({Key:nativeKey});
  }
  if(metrics.denyRead.has(nativeKey))return new Response(null,{status:404});
  return providerStore.has(nativeKey)?new Response(providerStore.get(nativeKey)):new Response(null,{status:404});
 });
 return {adapter,resource:ref,failureDomain:ref+"-domain",revision:"rev-1",providerStore,calls,metrics,async reserveWrite(){return true;}};
}

function journal(){
 const db=new DatabaseSync(":memory:");
 db.exec(readFileSync("migrations/2026-12-19-backup-mirror-receipts.sql","utf8"));
 const prepare=(sql,bindings=[])=>({
  bind(...next){return prepare(sql,next)},
  async all(){return {success:true,results:db.prepare(sql).all(...bindings),meta:{size_after:4096}}},
  async first(field){const row=db.prepare(sql).get(...bindings);return field?row?.[field]??null:row??null},
  async run(){return {success:true,meta:{changes:db.prepare(sql).run(...bindings).changes}}},
 });
 return {db,binding:{prepare}};
}

async function fixture(runId,pageOffset=0){
 const source=new Map();
 const sourceBucket={
  async put(k,value){source.set(k,Uint8Array.from(value));},
  async get(k){const bytes=source.get(k);return bytes?{arrayBuffer:async()=>Uint8Array.from(bytes).buffer}:null;},
 };
 const scope={tenantId,installationId:"fixture-machine",runId};
 const key=await m.deriveBackupArchiveKey(archiveRoot,scope);
 const prefix=`backups/${runId}/`;
 const page=await m.writeVerifiedBackupChunk(sourceBucket,key,runId,prefix+"database/fixture/"+String(pageOffset).padStart(14,"0")+".enc",
  encode({version:1,table:"fixture",columns:["id","name"],offset:pageOffset,nextOffset:null,rows:[{id:1,name:"synthetic"}]}));
 const document=await m.writeVerifiedBackupChunk(sourceBucket,key,runId,prefix+"documents/fixture.enc",encode("synthetic document"));
 const manifest=await m.writeBackupManifest(sourceBucket,key,{version:1,runId,createdAt:"2026-12-18T00:00:00.000Z",
  database:[page],documents:[document],tableCount:1,documentCount:1});
 const stages=[];
 for(const receipt of [manifest,page,document]){
  const record=await m.stageNativeBackupChunk(sourceBucket,scope,archiveRoot,transportRoot,receipt,12345);
  stages.push({receipt,record,locator:m.nativeBackupChunkLocator(record)});
 }
 // Prove the later operation does not read the source or rely on source availability.
 source.clear();
 const catalogFor=target=>({scope,source:sourceIdentity,resource:target.resource,failureDomain:target.failureDomain,
  revision:target.revision,kind:target.adapter.kind,manifest:stages[0],chunks:stages.slice(1)});
 const inspect=(target,mode,catalog=catalogFor(target),expectedScope=scope)=>
  m.inspectNativeBackupArchiveMirror(tenantId,expectedScope,archiveRoot,transportRoot,target,catalog,mode);
 return {scope,stages,catalogFor,inspect};
}

const mode=process.argv[2];
assert.ok(["verify","restore-preview","publish"].includes(mode));
const a=await syntheticTarget("fixture-primary",0), b=await syntheticTarget("fixture-mirror",1);
const f=await fixture("run_fixture");
if(mode==="verify"){
 for(const item of f.stages)await a.adapter.put(item.record);
 for(const item of f.stages.slice(0,2))await b.adapter.put(item.record);
 const writes=a.metrics.puts+b.metrics.puts;
 a.calls.length=0;b.calls.length=0;
 assert.deepEqual(await f.inspect(a,"verify"),{status:"archive_verified",verifiedChunks:2,destinationWritten:false});
 assert.equal(a.calls.length,3,"one positive read per exact mirrored object");
 const before=a.calls.length;
 await assert.rejects(f.inspect(b,"verify"),/missing/);
 assert.equal(a.calls.length,before,"never stitch another provider into a partial mirror");
 const cat=f.catalogFor(a);
 await assert.rejects(f.inspect(a,"verify",{...cat,chunks:[cat.chunks[0]]}),/authenticated manifest/);
 await assert.rejects(f.inspect(a,"verify",{...cat,chunks:[cat.chunks[0],cat.chunks[0]]}),/invalid/);
 await assert.rejects(f.inspect(a,"verify",{...cat,chunks:[cat.chunks[0],{...cat.chunks[1],
  receipt:{...cat.chunks[1].receipt,sha256:"f".repeat(64)}}]}),/authenticated manifest/);
 const calls=a.calls.length;
 await assert.rejects(f.inspect({...a,revision:"rev-moved"},"verify",cat),/approved pinned/);
 await assert.rejects(f.inspect(a,"verify",{...cat,source:{resource:"other",failureDomain:a.failureDomain}}),/approved pinned/);
 await assert.rejects(f.inspect(a,"verify",cat,{...f.scope,tenantId:"not-owner"}),/approved pinned/);
 assert.equal(a.calls.length,calls,"wrong scope/revision/domain rejected before provider reads");
 a.providerStore.set(m.storageRecordObjectKey(f.stages[2].locator),"tampered");
 await assert.rejects(f.inspect(a,"verify"),/integrity/);
 assert.equal(a.metrics.puts+b.metrics.puts,writes);
 console.log("PASS native whole archive: scoped manifest and exact objects on one approved mirror; partial, mixed, tampered, foreign, and moved mirrors rejected; no verification writes.");
}else if(mode==="restore-preview"){
 for(const item of f.stages)await b.adapter.put(item.record);
 b.calls.length=0;
 assert.deepEqual(await f.inspect(b,"preview"),{status:"preview_verified",verifiedTables:1,verifiedRows:1,
  verifiedDocumentChunks:1,destinationWritten:false,verifiedChunks:2});
 assert.equal(b.calls.length,3,"manifest is read only once");
 const invalid=await fixture("run_invalid",1);
 for(const item of invalid.stages)await b.adapter.put(item.record);
 const writes=b.metrics.puts;
 assert.equal((await invalid.inspect(b,"verify")).status,"archive_verified","ciphertext verification is distinct from restore preview");
 await assert.rejects(invalid.inspect(b,"preview"),/sequence incomplete/);
 assert.equal(b.metrics.puts,writes);
 console.log("PASS native restore preview: authenticated mirrored D1 pages and document chunk check, rejects cryptographically intact but unrestorable page graph; no destination writes.");
}else{
 const {db,binding}=journal();
 const emit=(target=a,manifest=f.stages[0],chunks=f.stages.slice(1),scope=f.scope)=>
  m.publishNativeBackupArchiveMirror(binding,tenantId,scope,archiveRoot,transportRoot,target,sourceIdentity,manifest,chunks);
 const [manifestKey,pageKey,documentKey]=f.stages.map(entry=>m.storageRecordObjectKey(entry.locator));
 await assert.rejects(emit(a,f.stages[0],[f.stages[1]]),/authenticated manifest/);
 await assert.rejects(emit(a,f.stages[0],f.stages.slice(1),{...f.scope,tenantId:"another-tenant"}),/approved pinned/);
 await assert.rejects(emit({...a,adapter:{...a.adapter,kind:"cloudflare_r2"}}),/immutable writes/);
 const invalid=await fixture("run_invalid",1);
 await assert.rejects(m.publishNativeBackupArchiveMirror(binding,tenantId,invalid.scope,archiveRoot,transportRoot,b,
  sourceIdentity,invalid.stages[0],invalid.stages.slice(1)),/sequence incomplete/);
 assert.equal(a.metrics.puts+b.metrics.puts,0);
 assert.equal(a.calls.length+b.calls.length,0,"preflight rejection never contacts provider");
 assert.equal(db.prepare("SELECT count(*) AS n FROM storage_mirror_plan_v1").get().n,0);
 a.metrics.loseReply.add(documentKey);
 a.metrics.denyRead.add(documentKey);
 assert.deepEqual(await emit(),{status:"publication_not_verified",phase:"chunks",destinationRestored:false});
 assert.deepEqual([...a.providerStore.keys()],[pageKey,documentKey]);
 assert.equal(a.metrics.puts,2);
 // Recover an ambiguous immutable write only via readback. The older
 // positive page receipt cannot publish a manifest while page reads fail.
 a.metrics.denyRead.delete(documentKey);
 a.metrics.denyRead.add(pageKey);
 assert.deepEqual(await emit(),{status:"publication_not_verified",phase:"chunk-readback",destinationRestored:false});
 assert.equal(a.metrics.puts,2);
 a.metrics.denyRead.clear();
 const result=await emit();
 assert.equal(result.status,"publication_verified");
 assert.deepEqual([...a.providerStore.keys()],[pageKey,documentKey,manifestKey]);
 assert.deepEqual(await f.inspect(a,"preview",result.catalog),{status:"preview_verified",verifiedTables:1,verifiedRows:1,
  verifiedDocumentChunks:1,destinationWritten:false,verifiedChunks:2});
 assert.equal((await emit()).status,"publication_verified");
 const reordered=f.stages.slice(1).reverse().map(entry=>({
  record:entry.record, receipt:Object.fromEntries(Object.entries(entry.receipt).reverse()),
 }));
 assert.equal((await emit(a,f.stages[0],reordered,{runId:f.scope.runId,installationId:f.scope.installationId,tenantId})).status,
  "publication_verified","equivalent reconstructed input matches its plan");
 assert.equal(a.metrics.puts,3,"same exact plan replay never overwrites the body or manifest");
 await assert.rejects(emit(b),/pinned receipt/);
 // The same original archive can be sealed again, but the new randomized
 // export wire is not the exact checkpoint and cannot replace the pinned run.
 const resealed=await fixture("run_fixture");
 await assert.rejects(emit(a,resealed.stages[0],resealed.stages.slice(1)),/pinned receipt/);
 assert.equal(a.metrics.puts,3);
 assert.equal(b.metrics.puts,0,"a held or published archive cannot switch destinations");
 const concurrent=await fixture("run_concurrent");
 const second=()=>m.publishNativeBackupArchiveMirror(binding,tenantId,concurrent.scope,archiveRoot,transportRoot,
  b,sourceIdentity,concurrent.stages[0],concurrent.stages.slice(1));
 const secondManifestKey=m.storageRecordObjectKey(concurrent.stages[0].locator);
 b.metrics.loseReply.add(secondManifestKey);
 b.metrics.denyRead.add(secondManifestKey);
 const concurrentResults=await Promise.all([second(),second(),second()]);
 assert.ok(concurrentResults.some(r=>r.phase==="manifest"),"a missing manifest receipt is not publication proof");
 assert.ok(concurrentResults.every(r=>r.status==="publication_not_verified"));
 assert.equal(b.metrics.puts,3,"concurrent invocations share a single claim per object");
 assert.equal([...b.providerStore.keys()].at(-1),secondManifestKey);
 b.metrics.denyRead.clear();
 assert.equal((await second()).status,"publication_verified");
 assert.equal(b.metrics.puts,3,"uncertain manifest is verified by readback, never re-uploaded");
 console.log("PASS bounded native archive publication: local preflight, one pinned immutable destination, positive retry readback, manifest last, final preview, no destination restore.");
}
