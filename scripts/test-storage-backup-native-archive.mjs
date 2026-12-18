import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { build } from "esbuild";
const { outputFiles }=await build({
 stdin:{resolveDir:process.cwd(),contents:`
  export {inspectNativeBackupArchiveMirror} from "./app/lib/storage-backup-archive.server";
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
 const providerStore=new Map(), calls=[], metrics={puts:0};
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
   return Response.json({Key:nativeKey});
  }
  return providerStore.has(nativeKey)?new Response(providerStore.get(nativeKey)):new Response(null,{status:404});
 });
 return {adapter,resource:ref,failureDomain:ref+"-domain",revision:"rev-1",providerStore,calls,metrics};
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
assert.ok(["verify","restore-preview"].includes(mode));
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
}else{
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
}
