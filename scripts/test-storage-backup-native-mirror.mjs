import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";

const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),contents:`
 export {mirrorNativeBackupChunk} from "./app/lib/storage-backup-mirror.server";
 export {makeStorageRecord,storageRecordObjectKey} from "./app/lib/storage-provider-native.server.mjs";
`},platform:"node",format:"esm",bundle:true,write:false});
const {mirrorNativeBackupChunk,makeStorageRecord,storageRecordObjectKey}=await import(
 "data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
const schema=readFileSync("migrations/2026-12-19-backup-mirror-receipts.sql","utf8");
function journal({installed=true,size=4096}={}){
 const db=new DatabaseSync(":memory:");
 if(installed)db.exec(schema);
 const prepare=(sql,bindings=[])=>({
  bind(...next){return prepare(sql,next)},
  async all(){return {success:true,results:db.prepare(sql).all(...bindings),meta:{size_after:size}}},
  async first(field){const row=db.prepare(sql).get(...bindings);return field?row?.[field]??null:row??null},
  async run(){return {success:true,meta:{changes:db.prepare(sql).run(...bindings).changes}}},
 });
 return {db,binding:{prepare}};
}
const source={resource:"source-main",failureDomain:"source-disk"};
const tenant="tenant-verified";
const record=await makeStorageRecord({tenant,family:"backup",id:"verified-item",createdAt:Date.now(),keyHex:"2a".repeat(32),payload:"SYNTHETIC_BACKUP_CONTENT"});
function target(resource,failureDomain,{lost=false,allowed=true,tampered=false,kind="s3_compatible"}={}){
 let written=null,puts=0,reservations=0;
 const mirror={resource,failureDomain,revision:"fixture-revision-1",adapter:{kind,
  async put(entry){puts++;written=entry;if(lost)throw Error("simulated lost acknowledgement");return {state:"verified",digest:entry.digest,key:storageRecordObjectKey(entry)}},
  async readVerified(locator){assert.equal(locator.tenant,tenant);return tampered&&written?{...written,wire:"tampered"}:written},
 },async reserveWrite(bytes){reservations++;assert.equal(bytes,Buffer.byteLength(record.wire));return allowed}};
 return {mirror,attempts:()=>puts,reservations:()=>reservations};
}
{
 const {db,binding}=journal();
 const first=target("r2-sandbox","cloudflare-account",{lost:true});
 const second=target("mirror-sandbox","supabase-project",{kind:"supabase_storage"});
 const run=()=>mirrorNativeBackupChunk(binding,tenant,source,record,[first.mirror,second.mirror]);
 assert.deepEqual(await run(),[{resource:"mirror-sandbox",state:"verified"},{resource:"r2-sandbox",state:"held"}]);
 assert.deepEqual(await run(),[{resource:"mirror-sandbox",state:"verified"},{resource:"r2-sandbox",state:"verified"}]);
 assert.equal(first.attempts(),1);assert.equal(second.attempts(),1);
 assert.equal(first.reservations(),1);assert.equal(second.reservations(),1);
 assert.equal(db.prepare("SELECT count(*) AS n FROM storage_mirror_target_v1 WHERE state='verified'").get().n,2);
 assert.doesNotMatch(db.prepare("SELECT * FROM storage_mirror_target_v1").all().map(row=>JSON.stringify(row)).join(""),/SYNTHETIC_BACKUP_CONTENT|ciphertext/);
 await assert.rejects(mirrorNativeBackupChunk(binding,tenant,source,record,[{...first.mirror,revision:"next-version"},second.mirror]),/pinned receipt/);
 await assert.rejects(mirrorNativeBackupChunk(binding,"other-tenant",source,record,[first.mirror]),/Invalid backup mirror record/);
 assert.equal(first.attempts(),1);
}
{
 const {binding}=journal();
 const denied=target("denied-target","private-account",{allowed:false});
 assert.deepEqual(await mirrorNativeBackupChunk(binding,tenant,source,record,[denied.mirror]),[{resource:"denied-target",state:"deferred"}]);
 assert.equal(denied.attempts(),0);
 const foreign=target("other","source-disk");
 await assert.rejects(mirrorNativeBackupChunk(binding,tenant,source,record,[foreign.mirror]),/distinct approved/);
 const mutable=target("other","not-source",{kind:"cloudflare_r2"});
 await assert.rejects(mirrorNativeBackupChunk(binding,tenant,source,record,[mutable.mirror]),/immutable writes/);
 assert.equal(foreign.reservations()+mutable.reservations(),0);
}
{
 const {binding}=journal();
 const tampered=target("remote-tampered","separate-domain",{tampered:true});
 const run=()=>mirrorNativeBackupChunk(binding,tenant,source,record,[tampered.mirror]);
 assert.equal((await run())[0].state,"held");
 assert.equal((await run())[0].state,"held");
 assert.equal(tampered.attempts(),1);
}
{
 const late=target("late-target","external-domain");
 await assert.rejects(mirrorNativeBackupChunk(journal({installed:false}).binding,tenant,source,record,[late.mirror]),/no such table/);
 await assert.rejects(mirrorNativeBackupChunk(journal({size:400000000}).binding,tenant,source,record,[late.mirror]),/storage guard/);
 assert.equal(late.attempts()+late.reservations(),0);
 const {binding}=journal();
 const run=()=>mirrorNativeBackupChunk(binding,tenant,source,record,[late.mirror]);
 await Promise.all([run(),run(),run()]);
 assert.equal(late.attempts(),1);
 assert.equal(late.reservations(),1,"only one concurrent claim may consume quota");
 assert.equal((await run())[0].state,"verified");
}
{
 const {binding}=journal();
 const target1=target("deferred","external-domain",{allowed:false});
 const run=()=>mirrorNativeBackupChunk(binding,tenant,source,record,[target1.mirror]);
 assert.equal((await run())[0].state,"deferred");
 target1.mirror.reserveWrite=async()=>true;
 assert.equal((await run())[0].state,"verified","definite no-cost, no-write quota denial can be retried");
}
{
 const {binding}=journal();
 const target1=target("quota-unknown","external-domain");
 let reservations=0;
 target1.mirror.reserveWrite=async()=>{reservations++;throw Error("unknown quota outcome");};
 const run=()=>mirrorNativeBackupChunk(binding,tenant,source,record,[target1.mirror]);
 assert.equal((await run())[0].state,"held");
 assert.equal((await run())[0].state,"held");
 assert.equal(reservations,1);
 assert.equal(target1.attempts(),0);
}
console.log("PASS native mirror checkpoint: isolated SQLite and sealed fixture, independent immutable destinations, single dispatch, quota and tenant fencing, positive readback only; no live storage used.");
