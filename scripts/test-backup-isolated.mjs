import assert from "node:assert/strict";
import { randomBytes, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";
globalThis.crypto ??= webcrypto;
const source = readFileSync(new URL("../workers/lib/backup-crypto.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const primitives = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
const {writeVerifiedBackupChunk,decryptVerifiedBackupChunk,backupRunPrefix}=primitives;
const objects = new Map(),meta=new Map(),reads=[];
const bucket = {
  async put(key, value,options={}) {
    if(options.onlyIf?.get("If-None-Match")==="*"&&objects.has(key))return null;
    const bytes=Uint8Array.from(value),sum=await crypto.subtle.digest("SHA-256",bytes);
    const digest=Buffer.from(sum).toString("hex");
    if(options.sha256)assert.equal(options.sha256,digest);
    objects.set(key,bytes);
    const details={size:bytes.length,etag:digest,checksums:{sha256:sum},customMetadata:options.customMetadata??{}};
    meta.set(key,details);return details;
  },
  async get(key) { reads.push(["get",key]);const bytes=objects.get(key); return bytes ? {...meta.get(key),text:async()=>new TextDecoder().decode(bytes),arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)}:null; },
  async head(key){reads.push(["head",key]);return meta.get(key)??null;},
  delete(){throw Error("No deletion in review fixtures")}

};
const secret = randomBytes(32).toString("hex");
const run = "isolated_test_001";
const key = "backups/" + run + "/sample.bin";
const original = new TextEncoder().encode("JupiterBD synthetic test record; not production data.");
const receipt = await writeVerifiedBackupChunk(bucket, secret, run, key, original);
assert.notDeepEqual(objects.get(key), original, "stored data must be encrypted");
assert.deepEqual(await decryptVerifiedBackupChunk(bucket, secret, run, receipt), original);
objects.get(key)[15] ^= 1;
await assert.rejects(() => decryptVerifiedBackupChunk(bucket, secret, run, receipt), /integrity/);
objects.get(key)[15] ^= 1;
await assert.rejects(() => decryptVerifiedBackupChunk(bucket, randomBytes(32).toString("hex"), run, receipt));
await assert.rejects(() => writeVerifiedBackupChunk(bucket, secret, run, "../unsafe", original), /Invalid backup object path/);
console.log("PASS: synthetic encrypted backup round-trip, tamper detection, wrong key, path validation. No production services accessed.");

const load=(path,imports={})=>{
 const file=readFileSync(new URL(path,import.meta.url),"utf8"),result=ts.transpileModule(file,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
 assert.deepEqual(result.diagnostics,[],path);
 const mod={exports:{}};new Function("exports","module","require",result.outputText)(mod.exports,mod,name=>{assert.ok(Object.hasOwn(imports,name),"Unexpected dependency "+name);return imports[name]});return mod.exports;
};
const manifest=load("../workers/lib/backup-manifest.ts",{"./backup-crypto":primitives});
let pageReads=0;
const pages=load("../workers/lib/backup-d1-encrypted-pages.ts",{"./backup-crypto":primitives,"./backup-d1-export":{exportD1TablePage:async()=>{pageReads++;return {table:"fixture",columns:["id"],offset:0,nextOffset:null,rows:[{id:1}]};}}});
await assert.rejects(()=>pages.exportEncryptedD1Page({},bucket,secret,run,"fixture",0,100,{tenant:"../bad",date:"2026-12-29"}),/Invalid backup installation scope/);
assert.equal(pageReads,0);
const scopedPage=await pages.exportEncryptedD1Page({},bucket,secret,run,"fixture",0,100,{tenant:"fixture-isp",date:"2026-12-29"});
assert.equal(pageReads,1);assert.match(scopedPage.receipt.key,/^backups\/tenant-fixture-isp\/2026-12-29\//);
const {readSafetyBackupReview}=load("../app/lib/platform-backup-review.server.ts",{"../../workers/lib/backup-crypto":primitives});
const now=Date.now(),day=86400000,tenant="synthetic-isp",account="a".repeat(32),database=crypto.randomUUID(),restoreDb=crypto.randomUUID(),bucketName="synthetic-private-backups";
const {publicKey,privateKey}=await crypto.subtle.generateKey({name:"Ed25519"},true,["sign","verify"]);
const pub=Buffer.from(await crypto.subtle.exportKey("raw",publicKey)).toString("base64url");
const archives=[];
for(const age of [40,31,5,1]){
 const id=crypto.randomUUID(),createdAt=now-age*day,date=new Date(createdAt).toISOString().slice(0,10),scope={tenant,date};
 const prefix=backupRunPrefix(id,scope);
 assert.equal(prefix,"backups/tenant-"+tenant+"/"+date+"/"+id+"/");
 const original=new TextEncoder().encode("Synthetic backup payload".repeat(40));
 const r=await writeVerifiedBackupChunk(bucket,secret,id,prefix+"database/sample.enc",original,scope);
 assert.deepEqual(await decryptVerifiedBackupChunk(bucket,secret,id,r,scope),original);
 await assert.rejects(()=>decryptVerifiedBackupChunk(bucket,secret,id,r,{tenant:"another-isp",date}),/Invalid backup receipt path/);
 await assert.rejects(()=>writeVerifiedBackupChunk(bucket,secret,id,prefix+"database/sample.enc",original,scope),/already exists/);
 assert.deepEqual(await decryptVerifiedBackupChunk(bucket,secret,id,r,scope),original);
 await assert.rejects(()=>manifest.writeBackupManifest(bucket,secret,{version:1,runId:id,createdAt:new Date(createdAt).toISOString(),database:[{...r,key:prefix+"database//sample.enc"}],documents:[],documentCount:0,tableCount:1},scope),/Invalid backup manifest receipt/);
 const m=await manifest.writeBackupManifest(bucket,secret,{version:1,runId:id,createdAt:new Date(createdAt).toISOString(),database:[r],documents:[],documentCount:0,tableCount:1},scope);
 assert.equal((await manifest.verifyBackupManifest(bucket,secret,id,m,scope)).verifiedObjects,1);
 await assert.rejects(()=>manifest.verifyBackupManifest(bucket,secret,id,m,{tenant:"another-isp",date}));
 const h=await bucket.head(m.key);
 archives.push({id,createdAt,bytes:r.ciphertextBytes+m.ciphertextBytes,manifestKey:m.key,manifestBytes:m.ciphertextBytes,manifestSha256:m.sha256,manifestEtag:h.etag,verifiedAt:createdAt+3600000,
  verificationMode:"aes-gcm-isolated",restoreEvidenceSha256:"c".repeat(64),restoreDatabaseId:restoreDb,restoreAccountId:account,retainUntil:createdAt+30*day,protected:false});
}
assert.throws(()=>backupRunPrefix(run,{tenant,date:"2026-02-31"}),/scope/);
assert.throws(()=>backupRunPrefix(run,{tenant:"../other",date:"2026-12-29"}),/scope/);
const used=archives.reduce((sum,a)=>sum+a.bytes,0)+1000,capacity=Math.ceil(used/0.9),revision="b".repeat(64);
const env={D1_SAFETY_BACKUPS:bucket,D1_SAFETY_BACKUP_MODE:"review-v1",D1_SAFETY_TENANT_ID:tenant,D1_SAFETY_ACCOUNT_ID:account,D1_SAFETY_DATABASE_ID:database,D1_SAFETY_BUCKET:bucketName,
 D1_SAFETY_INSTALLATION_REVISION:revision,D1_SAFETY_PUBLIC_KEY:pub,D1_SAFETY_CAPACITY_BYTES:String(capacity)};
const report={version:1,tenant,accountId:account,d1AccountId:account,r2AccountId:account,databaseId:database,bucket:bucketName,installationRevision:revision,dedicatedD1:true,privateBucket:true,dedicatedSafetyBucket:true,
 providerEvidenceSha256:"d".repeat(64),issuedAt:now,identityVerifiedAt:now-1,inventoryObservedAt:now-1,inventoryComplete:true,jobState:"idle",capacityBytes:capacity,usedBytes:used,retentionDays:30,watermarkPercent:85,
 timeTravel:{plan:"free",windowDays:7,checkedAt:now-1,bookmarkAt:now-1000,bookmarkSha256:"e".repeat(64)},archives};
const reportKey="backups/tenant-"+tenant+"/review-v1.json";
async function install(v=report,corrupt=false){
 const payload=new TextEncoder().encode(JSON.stringify(v)),signature=new Uint8Array(await crypto.subtle.sign({name:"Ed25519"},privateKey,payload));if(corrupt)signature[0]^=1;
 await bucket.put(reportKey,new TextEncoder().encode(JSON.stringify({payload:Buffer.from(payload).toString("base64url"),signature:Buffer.from(signature).toString("base64url")})));
 reads.length=0;
}
await install();
let out=await readSafetyBackupReview(env,tenant,now);
assert.equal(out.status,"review_ready");assert.equal(out.timeTravelDays,7);assert.equal(out.retentionDays,30);assert.equal(out.watermarkPercent,85);
assert.deepEqual(out.fifo.map(a=>a.id),archives.slice(0,2).map(a=>a.id));assert.deepEqual(out.restores.map(a=>a.id),archives.slice(-2).reverse().map(a=>a.id));
assert.equal(out.afterBytes,used-archives[0].bytes-archives[1].bytes);assert.equal(out.destructiveAction,false);
assert.deepEqual(reads.filter(r=>r[0]==="get"),[["get",reportKey]],"review reads only the signed metadata pointer, never a backup body");
assert.doesNotMatch(JSON.stringify(out),new RegExp(account+"|"+database+"|"+bucketName+"|manifest.enc|"+pub));
for(const [patch,reason] of [
 [{r2AccountId:"f".repeat(32)},"ownership_or_signature_invalid"],[{d1AccountId:"f".repeat(32)},"ownership_or_signature_invalid"],[{tenant:"different-isp"},"ownership_or_signature_invalid"],[{databaseId:crypto.randomUUID()},"ownership_or_signature_invalid"],
 [{bucket:"different-bucket"},"ownership_or_signature_invalid"],[{privateBucket:false},"ownership_or_signature_invalid"],[{dedicatedSafetyBucket:false},"ownership_or_signature_invalid"],[{dedicatedD1:false},"ownership_or_signature_invalid"],[{installationRevision:"f".repeat(64)},"ownership_or_signature_invalid"],
 [{issuedAt:now-2*3600000},"stale_or_incomplete"],[{inventoryObservedAt:now+1},"stale_or_incomplete"],[{usedBytes:0},"stale_or_incomplete"],[{inventoryComplete:false},"stale_or_incomplete"],[{jobState:"running"},"stale_or_incomplete"],
 [{archives:[...archives,archives[0]]},"stale_or_incomplete"],[{archives:[{...archives[0],restoreDatabaseId:database},...archives.slice(1)]},"stale_or_incomplete"],
 [{archives:[{...archives[0],manifestKey:"backups/tenant-other/2026-12-29/id/manifest.enc"},...archives.slice(1)]},"stale_or_incomplete"],
 [{timeTravel:{...report.timeTravel,windowDays:30}},"stale_or_incomplete"],[{timeTravel:{...report.timeTravel,bookmarkAt:now-8*day}},"stale_or_incomplete"],
 [{archives:archives.map(a=>({...a,protected:true}))},"retention_floor"]
]){
 await install({...report,...patch});const r=await readSafetyBackupReview(env,tenant,now);assert.equal(r.status,"HOLD",reason);assert.equal(r.reason,reason);assert.equal(r.destructiveAction,false);assert.equal(r.restores.length,0);
}
await install(report,true);assert.equal((await readSafetyBackupReview(env,tenant,now)).reason,"ownership_or_signature_invalid");
await install();const stored=meta.get(archives[3].manifestKey);meta.set(archives[3].manifestKey,{...stored,checksums:{}});
assert.equal((await readSafetyBackupReview(env,tenant,now)).reason,"restore_evidence_missing");meta.set(archives[3].manifestKey,stored);
for(const bad of [{...env,D1_SAFETY_CAPACITY_BYTES:"0"},{...env,BACKUPS:bucket},{...env,D1_SAFETY_BACKUP_MODE:"off"},{...env,D1_SAFETY_PUBLIC_KEY:undefined},{...env,D1_SAFETY_TENANT_ID:"another-isp"}]){
 reads.length=0;assert.equal((await readSafetyBackupReview(bad,tenant,now)).reason,"not_configured");assert.equal(reads.length,0);
}
await install({...report,timeTravel:{...report.timeTravel,plan:"paid",windowDays:30}});
assert.equal((await readSafetyBackupReview(env,tenant,now)).timeTravelDays,30);
await install({...report,usedBytes:archives.reduce((n,a)=>n+a.bytes,0)});
assert.equal((await readSafetyBackupReview(env,tenant,now)).fifo.length,2,"retention preview applies below the capacity watermark");
console.log("PASS signed same-account safety backup metadata, scoped immutable AES-GCM manifests, wrong scope/tamper, Time Travel windows, FIFO retention floor, HOLD and isolated restore previews; no real backup/deletion/restore");

const hub=load("../app/lib/system-hub-projections.server.ts",{"./auth.server":{hasPermission:()=>true},"./master-settings-access.server":{},"./storage-governance.server":{},"./storage-routing-draft.server":{},"./platform-backup-review.server":{readSafetyBackupReview:(e,t)=>readSafetyBackupReview(e,t,now)}});
await install();
const hubData=await hub.hubProjection({tenant,actor:{role:"super_admin"},env:{...env,DB:{prepare(sql){assert.match(sql,/SELECT count\(\*\) n FROM (erp_backup_runs|recovery_agent_jobs)/);return {bind(){return {first:async()=>0}}}}}}},"backup");
assert.equal(hubData.safetyBackup.status,"review_ready");assert.equal(hubData.safetyBackup.restores.length,2);
assert.equal(hubData.metrics.length,2);assert.equal(hubData.links.length,2);
console.log("PASS actual System Hub backup projection uses signed metadata without replacing existing native backup/recovery links");
