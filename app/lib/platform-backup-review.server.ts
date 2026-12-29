import {backupRunPrefix} from "../../workers/lib/backup-crypto";

export type SafetyBackupEnv={
 BACKUPS?:R2Bucket;
 D1_SAFETY_BACKUPS?:R2Bucket;
 D1_SAFETY_BACKUP_MODE?:string;
 D1_SAFETY_TENANT_ID?:string;
 D1_SAFETY_ACCOUNT_ID?:string;
 D1_SAFETY_DATABASE_ID?:string;
 D1_SAFETY_BUCKET?:string;
 D1_SAFETY_INSTALLATION_REVISION?:string;
 D1_SAFETY_PUBLIC_KEY?:string;
 D1_SAFETY_CAPACITY_BYTES?:string;
 D1_SAFETY_RETENTION_DAYS?:string;
 D1_SAFETY_WATERMARK_PERCENT?:string;
};
type Archive={id:string;createdAt:number;bytes:number;manifestKey:string;manifestBytes:number;manifestSha256:string;manifestEtag:string;
 verifiedAt:number;verificationMode:"aes-gcm-isolated";restoreEvidenceSha256:string;restoreDatabaseId:string;restoreAccountId:string;retainUntil:number;protected:boolean};
type Evidence={version:1;tenant:string;accountId:string;d1AccountId:string;r2AccountId:string;databaseId:string;bucket:string;installationRevision:string;
 dedicatedD1:true;privateBucket:true;dedicatedSafetyBucket:true;providerEvidenceSha256:string;issuedAt:number;identityVerifiedAt:number;inventoryObservedAt:number;inventoryComplete:true;
 jobState:"idle";capacityBytes:number;usedBytes:number;retentionDays:number;watermarkPercent:number;
 timeTravel:{plan:"free"|"paid";windowDays:number;checkedAt:number;bookmarkAt:number;bookmarkSha256:string};archives:Archive[]};
type Expected={tenant:string;accountId:string;databaseId:string;bucket:string;installationRevision:string;capacityBytes:number;retentionDays:number;watermarkPercent:number};
type Summary={id:string;createdAt:string;bytes:number;verifiedAt:string};
export type SafetyBackupReview={
 status:"HOLD"|"review_ready";reason:"not_configured"|"evidence_unavailable"|"ownership_or_signature_invalid"|"stale_or_incomplete"|"restore_evidence_missing"|"retention_floor"|"bounded_review"|"ready";
 retentionDays:number|null;watermarkPercent:number|null;capacityBytes:number|null;usedBytes:number|null;afterBytes:number|null;observedAt:string|null;
 timeTravelDays:number|null;timeTravelCheckedAt:string|null;verifiedArchives:number|null;fifo:Summary[];restores:Summary[];destructiveAction:false;
};
const day=86400000, freshness=60*60_000, maxArchives=400, maxCandidates=16, keepVerified=2, maxReportBytes=256*1024;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i,hex=/^[a-f0-9]{64}$/i,account=/^[a-f0-9]{32}$/i;
const tenantId=/^(?:owner_standalone|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$/;
const integer=(v:unknown,min=0,max=Number.MAX_SAFE_INTEGER):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const stamp=(v:unknown,now:number):v is number=>integer(v,1,now);
const recent=(v:unknown,now:number):v is number=>stamp(v,now)&&now-v<=freshness;
const digest=(v:unknown):v is string=>typeof v==="string"&&hex.test(v)&&!/^0+$/.test(v);
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const keys=(v:Record<string,unknown>,expected:string)=>Object.keys(v).sort().join(",")===expected.split(",").sort().join(",");
const asIso=(v:number)=>new Date(v).toISOString();
const hold=(reason:SafetyBackupReview["reason"],p?:Expected):SafetyBackupReview=>({status:"HOLD",reason,retentionDays:p?.retentionDays??null,watermarkPercent:p?.watermarkPercent??null,
 capacityBytes:p?.capacityBytes??null,usedBytes:null,afterBytes:null,observedAt:null,timeTravelDays:null,timeTravelCheckedAt:null,verifiedArchives:null,fifo:[],restores:[],destructiveAction:false});
function configured(env:SafetyBackupEnv,tenant:string):Expected|null{
 const capacity=Number(env.D1_SAFETY_CAPACITY_BYTES),retention=Number(env.D1_SAFETY_RETENTION_DAYS??"30"),watermark=Number(env.D1_SAFETY_WATERMARK_PERCENT??"85");
 if(env.D1_SAFETY_BACKUP_MODE!=="review-v1"||!tenantId.test(tenant)||env.D1_SAFETY_TENANT_ID!==tenant||
   !env.D1_SAFETY_BACKUPS||env.D1_SAFETY_BACKUPS===env.BACKUPS||!env.D1_SAFETY_PUBLIC_KEY||!account.test(env.D1_SAFETY_ACCOUNT_ID??"")||
   !uuid.test(env.D1_SAFETY_DATABASE_ID??"")||!digest(env.D1_SAFETY_INSTALLATION_REVISION)||
   !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(env.D1_SAFETY_BUCKET??"")||
   !integer(capacity,1)||!integer(retention,7,365)||!integer(watermark,50,90))return null;
 return {tenant,accountId:env.D1_SAFETY_ACCOUNT_ID!,databaseId:env.D1_SAFETY_DATABASE_ID!,bucket:env.D1_SAFETY_BUCKET!,
  installationRevision:env.D1_SAFETY_INSTALLATION_REVISION,capacityBytes:capacity,retentionDays:retention,watermarkPercent:watermark};
}
function decode(v:unknown,max:number):Uint8Array<ArrayBuffer>|null{
 if(typeof v!=="string"||v.length===0||v.length>Math.ceil(max*4/3)||!/^[-_A-Za-z0-9]+$/.test(v))return null;
 try{
  const raw=atob(v.replace(/-/g,"+").replace(/_/g,"/"));
  if(raw.length>max||btoa(raw).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"")!==v)return null;
  return Uint8Array.from(raw,c=>c.charCodeAt(0));
 }catch{return null;}
}
/** Verify the signed byte-for-byte report; no client-provided identity or credential is accepted. */
async function signedEvidence(raw:string,pub:string):Promise<unknown>{
 const envelope:unknown=JSON.parse(raw);
 if(!record(envelope)||!keys(envelope,"payload,signature"))return null;
 const payload=decode(envelope.payload,180*1024),signature=decode(envelope.signature,64),key=decode(pub,32);
 if(!payload||!signature||signature.length!==64||!key||key.length!==32)return null;
 const verifier=await crypto.subtle.importKey("raw",key,{name:"Ed25519"},false,["verify"]);
 if(!await crypto.subtle.verify({name:"Ed25519"},verifier,signature,payload))return null;
 return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(payload));
}
function validateReport(value:unknown,p:Expected):Evidence|null{
 if(!record(value)||!keys(value,"version,tenant,accountId,d1AccountId,r2AccountId,databaseId,bucket,installationRevision,dedicatedD1,privateBucket,dedicatedSafetyBucket,providerEvidenceSha256,issuedAt,identityVerifiedAt,inventoryObservedAt,inventoryComplete,jobState,capacityBytes,usedBytes,retentionDays,watermarkPercent,timeTravel,archives"))return null;
 const a=value;
 if(a.version!==1||a.tenant!==p.tenant||a.accountId!==p.accountId||a.d1AccountId!==p.accountId||a.r2AccountId!==p.accountId||
  a.databaseId!==p.databaseId||a.bucket!==p.bucket||a.installationRevision!==p.installationRevision||a.dedicatedD1!==true||a.privateBucket!==true||a.dedicatedSafetyBucket!==true||!digest(a.providerEvidenceSha256))return null;
 return a as unknown as Evidence;
}
function freshInventory(e:Evidence,p:Expected,now:number){
 if(!recent(e.issuedAt,now)||!recent(e.identityVerifiedAt,now)||e.identityVerifiedAt>e.issuedAt||
  !recent(e.inventoryObservedAt,now)||e.inventoryObservedAt>e.issuedAt||e.inventoryComplete!==true||e.jobState!=="idle"||
  e.capacityBytes!==p.capacityBytes||e.retentionDays!==p.retentionDays||e.watermarkPercent!==p.watermarkPercent||!integer(e.usedBytes,1)||
  !Array.isArray(e.archives)||e.archives.length===0||e.archives.length>maxArchives)return false;
 const tt=e.timeTravel;
 if(!record(tt)||!keys(tt,"plan,windowDays,checkedAt,bookmarkAt,bookmarkSha256")||
  !(tt.plan==="free"&&tt.windowDays===7||tt.plan==="paid"&&tt.windowDays===30)||!recent(tt.checkedAt,now)||tt.checkedAt>e.issuedAt||
  !stamp(tt.bookmarkAt,tt.checkedAt)||now-tt.bookmarkAt>tt.windowDays*day||!digest(tt.bookmarkSha256))return false;
 const ids=new Set<string>();
 let total=0;
 for(const archive of e.archives){
  if(!record(archive)||!keys(archive,"id,createdAt,bytes,manifestKey,manifestBytes,manifestSha256,manifestEtag,verifiedAt,verificationMode,restoreEvidenceSha256,restoreDatabaseId,restoreAccountId,retainUntil,protected")||
   typeof archive.id!=="string"||!uuid.test(archive.id)||ids.has(archive.id)||!stamp(archive.createdAt,e.inventoryObservedAt)||
   !integer(archive.bytes,29)||!integer(archive.manifestBytes,29,4*1024*1024+28)||archive.manifestBytes>archive.bytes||
   archive.manifestKey!==backupRunPrefix(archive.id,{tenant:p.tenant,date:asIso(archive.createdAt).slice(0,10)})+"manifest.enc"||
   !digest(archive.manifestSha256)||typeof archive.manifestEtag!=="string"||!/^[a-zA-Z0-9"-]{1,160}$/.test(archive.manifestEtag)||
   !stamp(archive.verifiedAt,e.inventoryObservedAt)||archive.verifiedAt<archive.createdAt||archive.verificationMode!=="aes-gcm-isolated"||!digest(archive.restoreEvidenceSha256)||
   typeof archive.restoreDatabaseId!=="string"||!uuid.test(archive.restoreDatabaseId)||archive.restoreDatabaseId===p.databaseId||archive.restoreAccountId!==p.accountId||
   !integer(archive.retainUntil,archive.createdAt)||typeof archive.protected!=="boolean")return false;
  ids.add(archive.id);total+=archive.bytes;
  if(!Number.isSafeInteger(total)||total>e.usedBytes)return false;
 }
 return true;
}
const summary=(a:Archive):Summary=>({id:a.id,createdAt:asIso(a.createdAt),bytes:a.bytes,verifiedAt:asIso(a.verifiedAt)});
const checksum=(v:ArrayBuffer|undefined)=>v?Array.from(new Uint8Array(v),b=>b.toString(16).padStart(2,"0")).join(""):null;
async function manifestVerified(bucket:R2Bucket,a:Archive){
 const h=await bucket.head(a.manifestKey);
 return !!h&&h.size===a.manifestBytes&&h.etag===a.manifestEtag&&checksum(h.checksums?.sha256)===a.manifestSha256&&
  h.customMetadata?.format==="jupiterbd-backup-chunk-v1"&&h.customMetadata?.sha256===a.manifestSha256;
}
/** Owner read-only projection. The signed report is produced by a separately qualified
 * installation-scoped backup agent; no D1 query/export or R2 backup body is read here.
 * A preview is never an execution authorization. */
export async function readSafetyBackupReview(env:SafetyBackupEnv,tenant:string,now=Date.now()):Promise<SafetyBackupReview>{
 const p=configured(env,tenant);
 if(!p)return hold("not_configured");
 const bucket=env.D1_SAFETY_BACKUPS!;
 try{
  const object=await bucket.get("backups/tenant-"+p.tenant+"/review-v1.json");
  if(!object||!integer(object.size,1,maxReportBytes))return hold("evidence_unavailable",p);
  const raw=await object.text();
  if(new TextEncoder().encode(raw).byteLength!==object.size)return hold("evidence_unavailable",p);
  const payload=await signedEvidence(raw,env.D1_SAFETY_PUBLIC_KEY!);
  const e=validateReport(payload,p);
  if(!e)return hold("ownership_or_signature_invalid",p);
  if(!freshInventory(e,p,now))return hold("stale_or_incomplete",p);
  const sorted=[...e.archives].sort((a,b)=>a.createdAt-b.createdAt||a.id.localeCompare(b.id));
  const newest=sorted.slice(-keepVerified),protectedIds=new Set(newest.map(a=>a.id));
  if(now-sorted.at(-1)!.createdAt>p.retentionDays*day)return hold("restore_evidence_missing",p);
  const eligible=sorted.filter(a=>a.createdAt<=now-p.retentionDays*day&&a.retainUntil<=now&&!a.protected&&!protectedIds.has(a.id));
  // The watermark is an operator-configured byte budget, not Cloudflare free-tier GB-month.
  const threshold=BigInt(p.capacityBytes)*BigInt(p.watermarkPercent);
  const below=(bytes:number)=>BigInt(bytes)*100n<threshold;
  const planned=eligible;
  const after=e.usedBytes-planned.reduce((sum,a)=>sum+a.bytes,0);
  if(planned.length>maxCandidates)return hold("bounded_review",p);
  const retiring=new Set(planned.map(a=>a.id));
  const restorables=sorted.filter(a=>!retiring.has(a.id)).slice(-5).reverse();
  const toCheck=[...new Map([...newest,...planned,...restorables].map(a=>[a.id,a])).values()];
  // Bounded metadata checks only. A missing or changed manifest stops all plans.
  for(const a of toCheck)if(!await manifestVerified(bucket,a))return hold("restore_evidence_missing",p);
  const safe=below(after);
  return {status:safe?"review_ready":"HOLD",reason:safe?"ready":"retention_floor",retentionDays:p.retentionDays,watermarkPercent:p.watermarkPercent,
   capacityBytes:p.capacityBytes,usedBytes:e.usedBytes,afterBytes:after,observedAt:asIso(e.inventoryObservedAt),timeTravelDays:e.timeTravel.windowDays,
   timeTravelCheckedAt:asIso(e.timeTravel.checkedAt),verifiedArchives:e.archives.length,fifo:planned.map(summary),
   restores:safe?restorables.map(summary):[],destructiveAction:false};
 }catch{return hold("evidence_unavailable",p);}
}
