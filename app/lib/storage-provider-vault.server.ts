import type {AuthEnv,StaffSession} from "./auth.server";
import {getStaffSession,hasPermission,verifyPassword} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {encryptMerchant,decryptMerchant} from "./payment-merchant-vault.server";
import {readStorageRoutingDraft,readStorageRoutingJson,type StorageProviderProfile} from "./storage-routing-draft.server";
import {providerCredentialFields} from "./storage-provider-credential-fields";
import {createNativeStorageAdapter,createTelegramBackupAdapter,type ArchiveAdmission} from "./storage-provider-native.server.mjs";
export function storageArchiveAdmissions(env:{STORAGE_ARCHIVE_ADMISSIONS_JSON?:string}):ArchiveAdmission[]{
 const raw=env.STORAGE_ARCHIVE_ADMISSIONS_JSON;
 if(!raw||raw.length>65536)return [];
 try{const v:unknown=JSON.parse(raw);return Array.isArray(v)&&v.length<=100?v as ArchiveAdmission[]:[];}catch{return [];}
}

type Env=AuthEnv&{STORAGE_VAULT_ROOT_KEY?:string;STORAGE_ARCHIVE_ADMISSIONS_JSON?:string};
const fail=(message:string,status=400):never=>{throw Response.json({success:false,error:message},{status,headers:{"Cache-Control":"private, no-store"}})};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function root(env:Env):string{
 if(!env.STORAGE_VAULT_ROOT_KEY||!/^[a-f0-9]{64}$/i.test(env.STORAGE_VAULT_ROOT_KEY))return fail("Storage credential vault has not been provisioned",503);
 return env.STORAGE_VAULT_ROOT_KEY;
}
function key(tenant:string,p:StorageProviderProfile){return "storage.provider.credentials.v1."+tenant+"."+p.id}
function scope(tenant:string,p:StorageProviderProfile){
 return {provider:"storage-provider:"+p.kind,branch_id:0,pop_id:null,environment:tenant,account_name:JSON.stringify([p.id,p.accountRef,p.resourceRef,p.credentialRef])};
}
function credentialData(kind:string,input:unknown):Record<string,string>{
 const fields=providerCredentialFields(kind);
 if(!fields.length||!object(input)||Object.keys(input).length!==fields.length)return fail("Provider driver not available or credentials incomplete");
 const result:Record<string,string>={};
 for(const field of fields){
  const v=input[field];
  if(typeof v!=="string"||!v.length||v.length>(field==="privateKey"?20000:8192)||v.includes("\u0000"))return fail("Invalid provider credential");
  result[field]=v;
 }
 return result;
}
async function noScopedAdmin(env:Env,actor:StaffSession){
 if(!["admin","super_admin"].includes(actor.role)||!hasPermission(actor,"backup.manage"))return false;
 const [branch,enterprise]=await Promise.all([
  env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first(),
  env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first(),
 ]);
 return !branch&&!enterprise;
}
export async function readProviderCredentials(env:Env,tenant:string,p:StorageProviderProfile){
 if(await installationTenant(env)!==tenant)return fail("Installation unavailable",403);
 const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key(tenant,p)).first<{value:string}>();
 if(!row)return null;
 const envelope:unknown=JSON.parse(row.value);
 if(!object(envelope)||typeof envelope.encrypted_credentials!=="string"||typeof envelope.encryption_iv!=="string")return fail("Credential envelope invalid",503);
 return credentialData(p.kind,await decryptMerchant({...scope(tenant,p),encrypted_credentials:envelope.encrypted_credentials,encryption_iv:envelope.encryption_iv},root(env)));
}
// A successful test only saves ciphertext. It does not activate routing, enable
// backups, move files or send telemetry. Never serialize provider responses.
export async function testAndSaveProviderCredentials(env:Env,request:Request,actor:StaffSession,fetcher:typeof fetch=fetch){
 if(!await noScopedAdmin(env,actor))return fail("Unscoped backup administrator required",403);
 const vaultRoot=root(env),tenant=await installationTenant(env);
 const input=await readStorageRoutingJson(request);
 if(Object.keys(input).length!==4||typeof input.profileId!=="string"||!uuid.test(input.profileId)||typeof input.revision!=="string"||!uuid.test(input.revision)||
    typeof input.password!=="string"||!input.password.length||input.password.length>1024)return fail("Invalid credential request");
 const saved=await readStorageRoutingDraft(env,tenant);
 if(saved.draft.revision!==input.revision)return fail("Profile changed; save the draft first",409);
 const profile=saved.draft.profiles.find(p=>p.id===input.profileId);
 if(!profile)return fail("Storage profile unavailable",404);
 const credentials=credentialData(profile.kind,input.credentials);
 const claim=await env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','storage-reauth','storage provider verification attempt',? WHERE (SELECT COUNT(*) FROM system_logs WHERE category='storage-reauth' AND staff_id=? AND created_at>=datetime('now','-10 minutes'))<5").bind(actor.staffId,actor.staffId).run();
 if(Number(claim.meta.changes)!==1)return fail("Too many verification attempts",429);
 const row=await env.DB.prepare("SELECT a.* FROM staff_auth a JOIN staff s ON s.id=a.staff_id WHERE s.id=? AND s.is_active=1").bind(actor.staffId).first<Record<string,unknown>>();
 const iterations=row?.password_iterations??row?.iterations;
 if(!row||typeof row.password_hash!=="string"||typeof row.password_salt!=="string"||typeof iterations!=="number"||
    !await verifyPassword(input.password,row.password_hash,row.password_salt,iterations))return fail("Re-authentication failed",403);
 try{
  const driver=profile.kind==="telegram_backup"?await createTelegramBackupAdapter(profile,credentials,tenant,fetcher):await createNativeStorageAdapter(profile,credentials,tenant,fetcher,storageArchiveAdmissions(env));
  const receipt=await driver.test();
  if(receipt.state!=="verified_read")return fail("Provider verification failed",409);
 }catch{return fail("Provider credentials or read access could not be verified",409);}
 const current=await getStaffSession(env,request,false,{throwOnError:true});
 if(!current||current.staffId!==actor.staffId||!await noScopedAdmin(env,current))return fail("Authorization changed",403);
 const envelope=await encryptMerchant(credentials,vaultRoot,Object.values(scope(tenant,profile)));
 const setting="storage.history-routing-draft.v1."+tenant;
 const [write]=await env.DB.batch([
  env.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE (SELECT value FROM settings WHERE key=?) IS ? AND EXISTS(SELECT 1 FROM staff_auth a JOIN staff s ON s.id=a.staff_id WHERE s.id=? AND s.is_active=1 AND a.password_hash=?) AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=?) AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP")
   .bind(key(tenant,profile),JSON.stringify(envelope),setting,saved.raw,actor.staffId,row.password_hash,actor.staffId,actor.staffId),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'storage.provider.credentials.save','storage','provider_profile',?,? WHERE changes()=1")
   .bind(actor.staffId,profile.id,JSON.stringify({tenant_id:tenant,kind:profile.kind,revision:input.revision,read_verified:true,applied:false})),
 ]);
 if(!write.success||write.meta.changes!==1)return fail("Profile or authorization changed",409);
 return {success:true,state:"verified_read",profileId:profile.id,revision:input.revision,write_verified:false,applied:false};
}
