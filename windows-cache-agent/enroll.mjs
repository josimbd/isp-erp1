// Review-only enrollment helper. No CLI entry points, network calls, or
// credentials printed on import. Invoke from an authenticated owner-generated
// installer with its exact server-bound origin and short-lived grant bundle.
import {createHmac,randomBytes} from 'node:crypto';
import {lstat,realpath,readFile,writeFile,rename} from 'node:fs/promises';
import {resolve,join,isAbsolute,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';

const grantPattern=/^enroll_[a-f0-9]{64}$/;
const stagePattern=/^cache_[a-f0-9]{64}$/;
const idPattern=/^[A-Za-z0-9_-]{1,128}$/;
const platformOs=()=>process.platform==='win32'?'windows':process.platform==='linux'?'ubuntu':null;
const isoNow=()=>new Date().toISOString();
const maxBody=32768;
export class EnrollmentHold extends Error {
 constructor(code){super(code);this.name='EnrollmentHold';this.code=code;}
}
const hold=code=>{throw new EnrollmentHold(code);};
function exactHttpsOrigin(value){
 try{
  if(typeof value!=='string'||value.length>500)hold('INVALID_TRUSTED_ORIGIN');
  const u=new URL(value);
  if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.pathname!=='/'||!u.hostname)hold('INVALID_TRUSTED_ORIGIN');
  return u.origin;
 }catch{hold('INVALID_TRUSTED_ORIGIN');}
}
export function validateEnrollmentBundle(bundle,trustedOrigin,now=Date.now(),expectedOs=platformOs()){
 const origin=exactHttpsOrigin(trustedOrigin);
 if(!bundle||typeof bundle!=='object'||Array.isArray(bundle)||Object.keys(bundle).some(k=>!['schema_version','os','erp_origin','enrollment_endpoint','enrollment_grant','intent_id','expires_at','node_id'].includes(k)))hold('INVALID_GRANT_BUNDLE');
 if(bundle.schema_version!==1||!['windows','ubuntu'].includes(bundle.os)||bundle.os!==expectedOs||bundle.enrollment_endpoint!=='/api/cache/enroll')hold('UNSUPPORTED_GRANT_DESCRIPTOR');
 if(exactHttpsOrigin(bundle.erp_origin)!==origin)hold('ORIGIN_MISMATCH');
 if(!grantPattern.test(bundle.enrollment_grant??'')||!idPattern.test(bundle.intent_id??'')||!idPattern.test(bundle.node_id??''))hold('INVALID_GRANT_BUNDLE');
 const expires=Date.parse(bundle.expires_at);
 if(!Number.isFinite(expires)||expires<=now||expires-now>15*60*1000)hold('GRANT_EXPIRED_OR_INVALID');
 return {origin,grant:bundle.enrollment_grant,intent_id:bundle.intent_id,node_id:bundle.node_id,expires_at:bundle.expires_at};
}
/** Hardware identity is optional and only an anti-abuse hint. Never send a raw
 * serial, MAC address, machine ID or stable cross-tenant hardware fingerprint.
 * A one-time grant is the HMAC scope; the resulting UUID changes per grant.
 * This UUID is not an authentication/recovery credential or ownership proof. */
export function scopedDeviceHint({origin,grant,intent_id},localHardwareHint){
 const local=localHardwareHint===undefined?randomBytes(32).toString('hex'):localHardwareHint;
 if(typeof local!=='string'||!local||local.length>4096)hold('INVALID_LOCAL_HINT');
 const bytes=createHmac('sha256',grant).update(JSON.stringify(['cache-enrollment-hint-v1',origin,intent_id,local])).digest().subarray(0,16);
 bytes[6]=(bytes[6]&0x0f)|0x40;bytes[8]=(bytes[8]&0x3f)|0x80;
 const hex=bytes.toString('hex');return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
async function privatePath(path,kind){
 if(typeof path!=='string'||!isAbsolute(path))hold('PRIVATE_PATH_REQUIRED');
 const p=resolve(path);let st;
 try{st=await lstat(p);if(await realpath(p)!==p)hold('UNSAFE_PRIVATE_PATH');}catch{hold('UNSAFE_PRIVATE_PATH');}
 if(st.isSymbolicLink()||(kind==='dir'?!st.isDirectory():!st.isFile()||st.nlink!==1))hold('UNSAFE_PRIVATE_PATH');
 if(process.platform==='win32'){
  // Read-only native ACL check. No credentials passed to the child process.
  const script=`$ErrorActionPreference='Stop';$p=$env:CACHE_ENROLL_PRIVATE_PATH;$i=Get-Item -LiteralPath $p -Force;if($i.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'reparse'};$a=Get-Acl -LiteralPath $p;$me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$allowed=@($me,'S-1-5-18','S-1-5-32-544');if($i.PSIsContainer -and -not $a.AreAccessRulesProtected){throw 'inheritance'};if($a.Owner -and ([Security.Principal.NTAccount]$a.Owner).Translate([Security.Principal.SecurityIdentifier]).Value -notin $allowed){throw 'owner'};foreach($r in $a.Access){if($r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin $allowed){throw 'ACL'}}`;
  try{execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,CACHE_ENROLL_PRIVATE_PATH:p},stdio:'ignore',windowsHide:true,timeout:10000});}catch{hold('PRIVATE_ACL_UNVERIFIED');}
 }else if(typeof process.getuid==='function'){
  if(process.getuid()===0||st.uid!==process.getuid()||(st.mode&0o077)!==0)hold('PRIVATE_MODE_REQUIRED');
 }
 return {path:p,stat:st};
}
async function rejectExisting(path){
 try{await lstat(path);hold('EXISTING_ENROLLMENT_HELD');}catch(e){if(e?.code!=='ENOENT')throw e;}
}
export async function loadPrivateGrantBundle(path,trustedOrigin){
 // A downloaded grant must be staged privately by the trusted owner installer,
 // not sent through a query parameter, command line secret or clipboard log.
 await privatePath(dirname(path),'dir');
 const f=await privatePath(path,'file');if(f.stat.size>maxBody)hold('GRANT_BUNDLE_TOO_LARGE');
 let bundle;try{bundle=JSON.parse(await readFile(f.path,'utf8'));}catch{hold('INVALID_GRANT_BUNDLE');}
 validateEnrollmentBundle(bundle,trustedOrigin);
 return bundle;
}
async function saveNewPrivate(path,data){
 try{await writeFile(path,data,{flag:'wx',mode:0o600});await privatePath(path,'file');}
 catch{hold('LOCAL_SECRET_WRITE_HELD');}
}
async function stateUpdate(path,state){
 const temp=path+'.tmp-'+randomBytes(8).toString('hex');
 try{await writeFile(temp,JSON.stringify(state),{flag:'wx',mode:0o600});await privatePath(temp,'file');await rename(temp,path);await privatePath(path,'file');}
 catch{hold('LOCAL_ENROLLMENT_STATE_HELD');}
}
async function responseJson(response){
 const reader=response.body?.getReader();if(!reader)hold('ENROLLMENT_RESPONSE_UNAVAILABLE');
 const chunks=[];let bytes=0;
 try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>maxBody){await reader.cancel();hold('ENROLLMENT_RESPONSE_TOO_LARGE');}chunks.push(Buffer.from(part.value));}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
 }catch{hold('ENROLLMENT_RESPONSE_UNVERIFIED');}
}
/** trustedOrigin is embedded in the verified authenticated installer download,
 * never read from the response or an arbitrary user-provided endpoint. This
 * library exposes no CLI that can transmit a grant to arbitrary URLs.
 * The owner must explicitly launch a reviewed installer; importing is inert.
 */
export async function enrollCacheNode({trustedOrigin,bundle,dataDir,localHardwareHint,fetcher=fetch,now=Date.now()}){
 const verified=validateEnrollmentBundle(bundle,trustedOrigin,now);
 const {path:dir}=await privatePath(dataDir,'dir');
 const marker=join(dir,'enrollment-state.json'),stage=join(dir,'erp-token.secret'),metadata=join(dir,'enrollment-config.json'),password=join(dir,'dashboard-password.secret');
 for(const path of [marker,stage,metadata,password])await rejectExisting(path);
 const state={intent_id:verified.intent_id,node_id:verified.node_id,erp_origin:verified.origin,started_at:isoNow()};
 // Create an exclusive durable marker BEFORE external POST. A consumed grant
 // cannot be reissued by using a UUID; on any ambiguous response the owner
 // must revoke/recover via independent authenticated ERP controls.
 const hint=scopedDeviceHint(verified,localHardwareHint);
 await saveNewPrivate(marker,JSON.stringify({...state,status:'PROCESSING'}));
 let response;
 try{
  response=await fetcher(new URL('/api/cache/enroll',verified.origin),{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
   headers:{'Authorization':'Bearer '+verified.grant,'Content-Type':'application/json','Accept':'application/json'},
   body:JSON.stringify({device_id:hint}),
  });
 }catch{
  await stateUpdate(marker,{...state,status:'UNKNOWN',completed_at:isoNow()});hold('ENROLLMENT_UNKNOWN_OWNER_RECOVERY_REQUIRED');
 }
 if(!response.ok){
  const status=response.status===401?'REJECTED':'UNKNOWN';
  await stateUpdate(marker,{...state,status,completed_at:isoNow()});
  // Never reveal response body, grant, token or possible internal data.
  hold(status==='REJECTED'?'GRANT_REJECTED_OWNER_REISSUE_REQUIRED':'ENROLLMENT_UNKNOWN_OWNER_RECOVERY_REQUIRED');
 }
 let result;
 try{
  result=await responseJson(response);
  if(result?.success!==true||!stagePattern.test(result.stage_key??'')||result.node_id!==verified.node_id||!Number.isFinite(Date.parse(result.license_expires_at))||Date.parse(result.license_expires_at)<=now)hold('ENROLLMENT_RESPONSE_UNVERIFIED');
 }catch{
  await stateUpdate(marker,{...state,status:'UNKNOWN',completed_at:isoNow()});hold('ENROLLMENT_UNKNOWN_OWNER_RECOVERY_REQUIRED');
 }
 // The stage key is returned exactly once by the authority. It is never
 // returned from this library, logged, added to argv, URL or config metadata.
 try{
  await saveNewPrivate(stage,result.stage_key);
  await saveNewPrivate(password,randomBytes(32).toString('base64'));
  await saveNewPrivate(metadata,JSON.stringify({erp_origin:verified.origin,node_id:result.node_id,license_expires_at:result.license_expires_at}));
  await stateUpdate(marker,{...state,status:'ENROLLED',license_expires_at:result.license_expires_at,completed_at:isoNow()});
 }catch{
  // A partially persisted key may exist; do not erase or rotate automatically.
  try{await stateUpdate(marker,{...state,status:'LOCAL_WRITE_UNKNOWN',completed_at:isoNow()});}catch{}
  hold('ENROLLMENT_LOCAL_WRITE_OWNER_RECOVERY_REQUIRED');
 }
 return {success:true,node_id:result.node_id,license_expires_at:result.license_expires_at,installed:false,traffic_mode:'BYPASS'};
}
