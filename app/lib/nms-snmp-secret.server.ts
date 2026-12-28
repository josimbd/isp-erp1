import {digestHex,safeSecretEqual,type AuthEnv} from "./auth.server";
import {routerEndpointHostValid,routerCredentialEnvelopePresent,encryptRouterPassword,decryptRouterPassword,oracleRouterCredentialScope} from "./mikrotik-credentials.server";
import {installationTenant} from "./installation-identity.server";
import {validPolicy} from "./mikrotik-workspace";
import {assertRouterIpBinding,type RouterIpBinding} from "./mikrotik-ip-binding";
import {collectionAllowedSql,collectionPermitted} from "./collector-policy.server";

const encoder=new TextEncoder();
function decodeKey(secret?:string):Uint8Array<ArrayBuffer>{
 if(!secret||!/^[0-9a-f]{64}$/i.test(secret))throw new Error("NID_ENCRYPTION_KEY must be configured before storing SNMP credentials.");
 return Uint8Array.from({length:32},(_,i)=>parseInt(secret.slice(i*2,i*2+2),16));
}
function hex(bytes:Uint8Array){return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
function fromHex(value:string){if(!/^(?:[0-9a-f]{2})+$/i.test(value))throw new Error("Invalid encrypted SNMP credential.");return Uint8Array.from({length:value.length/2},(_,i)=>parseInt(value.slice(i*2,i*2+2),16));}
async function getKey(secret:string|undefined,usage:KeyUsage[]){const root=await crypto.subtle.importKey("raw",decodeKey(secret),"HKDF",false,["deriveKey"]);return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:encoder.encode("jos-erp:nms:credential-salt:v1"),info:encoder.encode("jos-erp:nms:snmp-credential:v1")},root,{name:"AES-GCM",length:256},false,usage);}
export async function encryptNmsSnmpCredential(value:unknown,secret?:string):Promise<string>{const iv=crypto.getRandomValues(new Uint8Array(12)),key=await getKey(secret,["encrypt"]),plain=encoder.encode(JSON.stringify(value)),cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:encoder.encode("jos-erp:nms:snmp-credential:v1")},key,plain);return `nms1.${hex(iv)}.${hex(new Uint8Array(cipher))}`;}
export async function decryptNmsSnmpCredential(value:string,secret?:string):Promise<any>{const parts=value.split(".");if(parts.length!==3||parts[0]!=="nms1")throw new Error("Unsupported encrypted SNMP credential format.");const iv=fromHex(parts[1]);if(iv.length!==12)throw new Error("Invalid encrypted SNMP credential IV.");const key=await getKey(secret,["decrypt"]),plain=await crypto.subtle.decrypt({name:"AES-GCM",iv,additionalData:encoder.encode("jos-erp:nms:snmp-credential:v1")},key,fromHex(parts[2]));return JSON.parse(new TextDecoder().decode(plain));}


// Oracle config delivery is separate from the existing RouterOS agent token.
const oracleKey="nms.oracle.sync.registration.v1";
const oracleHostKey="nms.oracle.sync.host.v1";
const grantKey=(id:number)=>"nms.oracle.sync.device.v1."+id;
const hashPattern=/^[a-f0-9]{64}$/;
const hexToken=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
type Registration={token_hash:string;generation:string;token_ciphertext?:string};
type Grant={generation:string;authorization_nonce:string;revision:string;expected_sys_name:string;expected_sys_object_id:string;last_result:"pending"|"passed"|"failed";verified_at:string|null;approved:boolean};
type DeviceRow={id:number;kind:string;host:string|null;port:number|null;version:string|null;mode:string|null;ciphertext:string|null;branch_id:number|null;pop_id:number|null;status:string|null;polling_enabled:number|null};
export type OracleSyncEnv=AuthEnv&{NID_ENCRYPTION_KEY?:string};
async function setting(db:D1Database,key:string){
 const row=await db.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<{value:string}>();
 return row?.value??null;
}
function parse<T>(value:string|null):T|null{try{return value?JSON.parse(value) as T:null}catch{return null}}
function registration(raw:string|null){
 const r=parse<Registration>(raw);return r&&hashPattern.test(r.token_hash)&&hashPattern.test(r.generation)?r:null;
}
async function newRegistration(env:OracleSyncEnv,token:string,requireRecovery=false):Promise<Registration>{
 const next:Registration={token_hash:await digestHex(token),generation:hexToken()};
 try{next.token_ciphertext=await encryptNmsSnmpCredential({oracle_config_token:token},env.NID_ENCRYPTION_KEY)}catch(error){if(requireRecovery)throw error}
 return next;
}
function grant(raw:string|null){
 const g=parse<Grant>(raw);
 return g&&hashPattern.test(g.generation)&&hashPattern.test(g.authorization_nonce)&&hashPattern.test(g.revision)&&validIdentity(g.expected_sys_name,g.expected_sys_object_id)&&["pending","passed","failed"].includes(g.last_result)&&typeof g.approved==="boolean"?g:null;
}
export function validIdentity(name:unknown,oid:unknown){
 return typeof name==="string"&&name.length>0&&name.length<=255&&name.trim()===name&&!/[\u0000-\u001f\u007f]/.test(name)&&typeof oid==="string"&&oid.length<=128&&/^1(?:\.\d+){3,}$/.test(oid);
}
export function ipv4Mode(host:string){
 const p=host.split(".");if(p.length!==4||p.some(v=>!/^(0|[1-9]\d{0,2})$/.test(v)||Number(v)>255))return null;
 const [a,b,c]=p.map(Number);
 if(a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127))return "private";
 if(a===0||a===127||a>=224||(a===169&&b===254)||(a===192&&((b===0&&(c===0||c===2))||(b===88&&c===99)))||(a===198&&(b===18||b===19||(b===51&&c===100)))||(a===203&&b===0&&c===113))return null;
 return "dst_nat";
}
async function rowFor(db:D1Database,id:number){
 return db.prepare("SELECT d.id,lower(coalesce(d.device_type,d.type,'')) AS kind,coalesce(d.management_host,d.ip_address) AS host,s.snmp_port AS port,s.snmp_version AS version,s.connection_mode AS mode,s.snmp_credential_ciphertext AS ciphertext,d.branch_id,d.pop_id,d.status,s.polling_enabled FROM network_devices d LEFT JOIN nms_device_settings s ON s.device_id=d.id WHERE d.id=?").bind(id).first<DeviceRow>();
}
async function candidate(env:OracleSyncEnv,r:DeviceRow|null,name:string,oid:string,authorizationNonce:string){
 if(!r||!["olt","switch"].includes(r.kind)||["archived","inactive","disabled","retired"].includes(String(r.status||"").trim().toLowerCase())||!r.ciphertext||!r.host||
    !Number.isSafeInteger(r.port)||Number(r.port)<1||Number(r.port)>65535||r.polling_enabled!==0||!validIdentity(name,oid))return null;
 const path=ipv4Mode(r.host);
 if((r.mode==="wireguard_snmp"?path!=="private":r.mode==="direct_snmp"?path!=="dst_nat":true)||
    !["v2c","v3"].includes(String(r.version))||
    (path==="dst_nat"&&r.version!=="v3"))return null;
 const c=await decryptNmsSnmpCredential(r.ciphertext,env.NID_ENCRYPTION_KEY);
 const valid=(v:unknown,min:number,max:number)=>typeof v==="string"&&v.length>=min&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
 // Existing read-only net-snmp collectors support SHA1/AES authPriv.
 let credential:Record<string,string>;
 if(r.version==="v2c"){
   if(!valid(c?.community,1,128)||["public","private"].includes(c.community.toLowerCase()))return null;
   credential={community:c.community};
 }else{
   if(c?.security_level!=="authPriv"||c.auth_protocol!=="SHA1"||c.privacy_protocol!=="AES"||!valid(c.security_name,1,64)||!valid(c.auth_password,8,128)||!valid(c.privacy_password,8,128))return null;
   credential={security_name:c.security_name,auth_password:c.auth_password,privacy_password:c.privacy_password};
 }
 const revision=await digestHex(JSON.stringify([r.id,r.kind,r.host,r.port,r.version,r.mode,r.branch_id,r.pop_id,r.ciphertext,name,oid,authorizationNonce]));
 return {device_id:r.id,kind:r.kind,host:r.host,port:r.port,version:r.version,path_mode:path,expected_sys_name:name,expected_sys_object_id:oid,revision,credential};
}
async function candidateOrNull(env:OracleSyncEnv,row:DeviceRow|null,name:string,oid:string,authorizationNonce:string){
 try{return await candidate(env,row,name,oid,authorizationNonce)}catch{return null}
}
const noStore=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
const fresh=(stamp:string|null)=>!!stamp&&Date.now()-Date.parse(stamp)>=0&&Date.now()-Date.parse(stamp)<=10*60_000;
// The existing settings store holds hashes, encrypted secrets and bounded grants.
// A conditional UPDATE/INSERT and audit occur in one D1 batch.
export async function saveControl(db:D1Database,key:string,previous:string|null,next:unknown,staffId:number,action:string,id:number|string|null,fence?:{sql:string;args:unknown[]}){
 const value=JSON.stringify(next);
 const write=previous===null?(fence?db.prepare("INSERT OR IGNORE INTO settings(key,value,updated_at) SELECT ?,?,datetime('now') WHERE "+fence.sql).bind(key,value,...fence.args):db.prepare("INSERT OR IGNORE INTO settings(key,value,updated_at) VALUES(?,?,datetime('now'))").bind(key,value)):
 db.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=?"+(fence?" AND "+fence.sql:"")).bind(value,key,previous,...(fence?.args??[]));
 const result=await db.batch([write,db.prepare("INSERT INTO nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json) SELECT ?,?,'oracle_config_sync',?,? WHERE changes()=1").bind(staffId,action,id===null?null:String(id),JSON.stringify({device_id:id,changed:true}))]);
 return Number(result[0]?.meta?.changes)===1;
}
async function setupRegistration(env:OracleSyncEnv,staffId:number,raw:string|null,reg:Registration|null):Promise<{raw:string;reg:Registration}|Response>{
 if(reg&&raw!==null)return {raw,reg};
 if(raw!==null)return noStore({success:false,error:"Existing Oracle registration is unavailable; it was not replaced."},409);
 let next:Registration;
 try{next=await newRegistration(env,hexToken(),true)}catch{return noStore({success:false,error:"Protected Oracle installer key storage unavailable."},503)}
 if(await saveControl(env.DB,oracleKey,null,next,staffId,"oracle_sync_create_key",null))return {raw:JSON.stringify(next),reg:next};
 // Another authorized setup won the insert. Reuse its key, never replace it.
 const winnerRaw=await setting(env.DB,oracleKey),winner=registration(winnerRaw);
 return winner&&winnerRaw!==null?{raw:winnerRaw,reg:winner}:noStore({success:false,error:"Oracle registration changed; retry setup."},409);
}
async function installerKey(env:OracleSyncEnv,reg:Registration):Promise<string|null>{
 if(reg.token_ciphertext===undefined)return null;
 const stored=await decryptNmsSnmpCredential(reg.token_ciphertext,env.NID_ENCRYPTION_KEY),value=stored?.oracle_config_token;
 if(typeof value!=="string"||!hashPattern.test(value)||!safeSecretEqual(await digestHex(value),reg.token_hash))throw Error("Invalid stored key");
 return value;
}
type HostMetrics = Partial<Record<"cpu_percent"|"ram_percent"|"disk_percent"|"uptime_seconds",number>>;
export function readMetrics(value: unknown): HostMetrics | null {
 if (!value || typeof value !== "object" || Array.isArray(value)) return null;
 const result: HostMetrics = {};
 for (const [key, n] of Object.entries(value)) {
   if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
   if (key === "uptime_seconds" && Number.isInteger(n) && n <= 0xffffffff) result[key] = n;
   else if ((key === "cpu_percent" || key === "ram_percent" || key === "disk_percent") && n <= 100) result[key] = n;
   else return null;
 }
 return Object.keys(result).length ? result : null;
}
async function oracleHostStatus(env:OracleSyncEnv,reg:Registration|null){
 const host=parse<{generation:string;last_seen_at:string;version:string|null;health?:{at:string;metrics:unknown}}>(await setting(env.DB,oracleHostKey));
 const current=!!reg&&host?.generation===reg.generation&&typeof host.last_seen_at==="string"&&Number.isFinite(Date.parse(host.last_seen_at));
 const health=current&&fresh(host.last_seen_at)&&host.health&&fresh(host.health.at)?readMetrics(host.health.metrics):null;
 return {connected:current&&fresh(host.last_seen_at),last_seen_at:current?host.last_seen_at:null,version:current&&typeof host.version==="string"&&hashPattern.test(host.version)?host.version:null,...(health?{health:{at:host!.health!.at,metrics:health}}:{})};
}
type BootGrant={tenant:string;origin:string;hash:string;generation:string;expires:number;sha:string;networks:string[]};
const bootKey=(tenant:string)=>"nms.oracle.boot.v1."+tenant;
async function bootScript(env:OracleSyncEnv,reg:Registration,origin:string,networks:string[]){
 const key=await installerKey(env,reg);
 if(!key)throw new Error("Existing installation key is host-bound.");
 const installer=await import("./oracle-host-installer");
 return (await installer.buildOracleHostInstaller({origin,private_networks:networks,allow_public_api_ssl:false,
   payload:{oracle_key:key,key_from_existing_host_required:false}})).script;
}
export async function collectorBootstrap(request:Request,env:OracleSyncEnv){
 const token=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("Authorization")??"")?.[1];
 if(request.method!=="POST"||!token)return noStore({error:"Valid setup ticket required"},401);
 const tenant=await (await import("./installation-identity.server")).installationTenant(env);
 const key=bootKey(tenant),raw=await setting(env.DB,key),g=parse<BootGrant>(raw);
 if(!g||g.tenant!==tenant||g.origin!==new URL(request.url).origin||g.expires<=Date.now()||!safeSecretEqual(g.hash,await digestHex(token)))return noStore({error:"Setup ticket expired or consumed"},403);
 const registered=await setting(env.DB,oracleKey),reg=registration(registered);
 if(!reg||reg.generation!==g.generation)return noStore({error:"Installation registration changed"},409);
 const script=await bootScript(env,reg,g.origin,g.networks);
 if(await digestHex(script)!==g.sha)return noStore({error:"Setup version changed; generate another guide"},409);
 const consume=await env.DB.prepare("DELETE FROM settings WHERE key=? AND value=? AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)").bind(key,raw,oracleKey,registered).run();
 if(!consume.meta.changes)return noStore({error:"Setup ticket consumed"},409);
 return new Response(script,{headers:{"Content-Type":"text/x-shellscript","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}
// Called only after the existing NMS staff authentication, same-origin and admin checks.
export async function oracleSyncAdmin(env:OracleSyncEnv,staffId:number,body:any){
 const op=body.operation;
 const raw=await setting(env.DB,oracleKey),reg=registration(raw);
 if(op==="oracle_sync_status"&&body.device_id===undefined){
   const host=await oracleHostStatus(env,reg);
   if(body.include_poll_count===true){
     const tenant=await (await import("./installation-identity.server")).installationTenant(env);
     const count=reg?await (await import("./oracle-inspector.server")).activeInspectorCount(env.DB,tenant,reg.generation):{assigned:0,active:0};
     return noStore({success:true,registered:!!reg,host,active_polling:host.connected?count.active:0,assigned_polling:count.assigned});
   }
   return noStore({success:true,registered:!!reg,host});
 }
 if(op==="oracle_sync_bootstrap"){
   const tenant=await (await import("./installation-identity.server")).installationTenant(env);
   const networks=body.private_networks;
   try{
     if(!Array.isArray(networks)||networks.length!==1)throw Error();
     (await import("./oracle-host-installer")).validateCollectorNetworks(networks);
   }catch{return noStore({error:"Enter one canonical private management CIDR."},400)}
   const current=await setupRegistration(env,staffId,raw,reg);
   if(current instanceof Response)return current;
   if((await oracleHostStatus(env,current.reg)).connected)return noStore({error:"This installation already has a connected Oracle collector."},409);
   let script:string;
   try{script=await bootScript(env,current.reg,body.origin,networks)}catch{return noStore({error:"Check the private network and installation key."},400)}
   const key=bootKey(tenant),previous=await setting(env.DB,key),ticket=hexToken(),sha=await digestHex(script);
   const grant:BootGrant={origin:body.origin,networks,tenant,hash:await digestHex(ticket),generation:current.reg.generation,expires:Date.now()+30*60000,sha};
   if(!await saveControl(env.DB,key,previous,grant,staffId,"oracle_bootstrap_issue",null))return noStore({error:"Another setup was issued. Try again."},409);
   return noStore({success:true,ticket,sha,expires:grant.expires,tenant});
 }
 if(op==="oracle_sync_installer"){
   const current=await setupRegistration(env,staffId,raw,reg);
   if(current instanceof Response)return current;
   let token:string|null;
   try{token=await installerKey(env,current.reg)}catch{return noStore({success:false,error:"Protected Oracle installer key unavailable. Existing keys were not changed."},503)}
   const bundle=await (await import("./oracle-host-bundle.server")).getOracleHostBundle();
   if(await setting(env.DB,oracleKey)!==current.raw)return noStore({success:false,error:"Oracle registration changed; download the installer again."},409);
   return noStore({success:true,installer:{oracle_key:token,key_from_existing_host_required:token===null,version:bundle.version,capabilities:bundle.capabilities}});
 }
 if(op==="oracle_sync_create_key"||op==="oracle_sync_replace_key"){
   if(op==="oracle_sync_create_key"&&raw!==null)return noStore({success:false,error:"Oracle key already exists; use explicit replacement."},409);
   if(op==="oracle_sync_replace_key"&&(!reg||body.confirm_replace!==true))return noStore({success:false,error:"Explicit replacement confirmation required."},400);
   const token=hexToken(),next=await newRegistration(env,token);
   if(!await saveControl(env.DB,oracleKey,raw,next,staffId,op,null))return noStore({success:false,error:"Registration changed; refresh."},409);
   return noStore({success:true,oracle_config_token:token,message:"Copy the Oracle configuration key once. Replacement invalidates previous Oracle grants, not MikroTik tokens."});
 }
 const id=body.device_id;
 if(!Number.isSafeInteger(id)||id<1)return noStore({success:false,error:"Select a valid device."},400);
 const r=await rowFor(env.DB,id);
 if(!r||!["olt","switch"].includes(r.kind))return noStore({success:false,error:"Select an OLT or Switch."},404);
 const key=grantKey(id),old=await setting(env.DB,key),g=grant(old);
 const current=g&&reg&&g.generation===reg.generation?await candidateOrNull(env,r,g.expected_sys_name,g.expected_sys_object_id,g.authorization_nonce):null;
 const matches=!!current&&current.revision===g?.revision;
 if(op==="oracle_sync_status")return noStore({success:true,registered:!!reg,authorized:matches,configured:!!g,expected_sys_name:g?.expected_sys_name||"",expected_sys_object_id:g?.expected_sys_object_id||"",last_result:matches?g?.last_result:"pending",verified_at:matches?g?.verified_at:null,approved:matches&&g?.approved===true,needs_reauthorize:!!g&&!matches});
 if(op==="oracle_sync_revoke"){
   if(old===null)return noStore({success:true,message:"No grant exists."});
   if(!await saveControl(env.DB,key,old,{revoked:true},staffId,op,id))return noStore({success:false,error:"Grant changed; refresh."},409);
   return noStore({success:true,message:"Oracle device permission revoked."});
 }
 if(!reg)return noStore({success:false,error:"Generate the Oracle configuration key first."},409);
 if(op==="oracle_sync_authorize"){
   if(!validIdentity(body.expected_sys_name,body.expected_sys_object_id))return noStore({success:false,error:"Enter independently verified sysName and sysObjectID."},400);
   // A new authorization must never accept an ACK from an earlier grant, even for identical settings.
   const authorizationNonce=hexToken();
   const c=await candidateOrNull(env,r,body.expected_sys_name,body.expected_sys_object_id,authorizationNonce);
   if(!c)return noStore({success:false,error:"Save a paused Oracle connection with supported read-only credentials and valid IPv4 path first. Public OLT/Switch requires SHA1/AES SNMPv3 authPriv; Switch also requires a locally verified source restriction."},409);
   const next:Grant={generation:reg.generation,authorization_nonce:authorizationNonce,revision:c.revision,expected_sys_name:c.expected_sys_name,expected_sys_object_id:c.expected_sys_object_id,last_result:"pending",verified_at:null,approved:false};
   if(!await saveControl(env.DB,key,old,next,staffId,op,id))return noStore({success:false,error:"Grant changed; refresh."},409);
   return noStore({success:true,message:"Current saved revision authorized for Oracle read-only test; collection not approved."});
 }
 if(op==="oracle_sync_approve"){
   if(!matches||!g||g.last_result!=="passed"||!fresh(g.verified_at))return noStore({success:false,error:"A fresh matching Oracle test ACK is required."},409);
   if(!await saveControl(env.DB,key,old,{...g,approved:true},staffId,op,id))return noStore({success:false,error:"Grant changed; refresh."},409);
   return noStore({success:true,message:"Verified revision approved for collection on an explicitly enabled Oracle collector."});
 }
 return noStore({success:false,error:"Unknown Oracle sync operation."},400);
}
export async function oracleSyncMachine(request:Request,env:OracleSyncEnv){
 const token=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("Authorization")||"")?.[1];
 const reg=registration(await setting(env.DB,oracleKey));
 if(!token||!reg||!safeSecretEqual(await digestHex(token),reg.token_hash))return noStore({success:false,error:"Invalid Oracle configuration key"},401);
 const url=new URL(request.url),id=Number(url.searchParams.get("device_id"));
 if(!Number.isSafeInteger(id)||id<1)return noStore({success:false,error:"Device ID required"},400);
 const key=grantKey(id),raw=await setting(env.DB,key),g=grant(raw);
 if(!g||g.generation!==reg.generation)return noStore({success:false,error:"Device not authorized"},403);
 if(request.method==="GET"&&!await collectionPermitted(env.DB,[["device",id]]))
   return noStore({success:false,paused:true,error:"Collection is paused for this ISP or device."},409);
 const r=await rowFor(env.DB,id),c=await candidateOrNull(env,r,g.expected_sys_name,g.expected_sys_object_id,g.authorization_nonce);
 if(!c||c.revision!==g.revision)return noStore({success:false,error:"Saved settings changed or unsupported; reauthorize in ERP"},409);
 if(request.method==="GET"){
   // No list/export: this token is limited to explicitly granted device revisions.
   return noStore({success:true,...c,approved:g.approved===true});
 }
 if(request.method!=="POST")return noStore({success:false,error:"Method not allowed"},405);
 if(!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))return noStore({success:false,error:"JSON required"},415);
 let body:any;
 try{
   if(!request.body)return noStore({success:false,error:"ACK required"},400);
   const reader=request.body.getReader();let size=0;const chunks:Uint8Array[]=[];
   while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>1024){await reader.cancel();return noStore({success:false,error:"ACK too large"},413)}chunks.push(value)}
   const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}body=JSON.parse(new TextDecoder().decode(bytes));
 }catch{return noStore({success:false,error:"Invalid ACK"},400)}
 if(!body||Object.keys(body).some(k=>!["revision","result"].includes(k))||body.revision!==g.revision||!["passed","failed"].includes(body.result))return noStore({success:false,error:"ACK revision or result mismatch"},409);
 // A failed test revokes approval. A later pass needs explicit approval again.
 const next:Grant={...g,last_result:body.result,verified_at:new Date().toISOString(),approved:body.result==="passed"&&g.approved};
 const updated=await env.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=? AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)").bind(JSON.stringify(next),key,raw,oracleKey,JSON.stringify(reg)).run();
 if(Number(updated.meta?.changes)!==1)return noStore({success:false,error:"Permission changed during test"},409);
 return noStore({success:true,device_id:id,revision:g.revision,result:next.last_result,approved:next.approved});
}


// Oracle router readiness uses the SAME installation configuration registration,
// audit store and machine route. Separate grants cannot replace the live router
// inventory, API credentials, agent token, PPPoE controls or telemetry.
const routerGrantKey=(id:number)=>"nms.oracle.sync.router.v1."+id;
type RouterLink={tenant_id:string;id:number;telemetry_router_id:number;branch_id:number|null;pop_id:number|null};
const routerReasons=["verified","tcp_unreachable","tls_verification_failed","local_policy_rejected","api_identity_or_resource_failed"] as const;
type RouterTestReason=typeof routerReasons[number];
type RouterGrant={tenant_id?:string;generation:string;revision:string;binding:string;host:string;port:number;transport:"api"|"api-ssl";access_mode:"private"|"dst_nat"|"configured";expected_routerboard_serial:string|null;tls_server_name:string|null;ciphertext:string;last_result:"pending"|"passed"|"failed";reason:RouterTestReason|null;verified_at:string|null};
const routerSerial=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9-]{3,64}$/.test(v);
const optionalRouterSerial=(v:unknown):string|null|undefined=>v==null||(typeof v==="string"&&!v.trim())?null:routerSerial(v)?v:undefined;
const optionalTlsServerName=(v:unknown):string|null|undefined=>v==null||(typeof v==="string"&&!v.trim())?null:
 typeof v==="string"&&v.length<=253&&v.includes(".")&&v.split(".").every(label=>/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label))?v:undefined;
const routerCredential=(v:unknown,max:number)=>typeof v==="string"&&v.length>0&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
async function oracleRouterTenant(env:OracleSyncEnv){
 const tenant=await installationTenant(env);
 if(!await env.DB.prepare("SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?").bind(tenant).first())
   throw noStore({success:false,error:"Oracle installation identity mismatch."},403);
 return tenant;
}
async function linkedOracleRouter(db:D1Database,id:number,expectedTenant?:string){
 const owned=expectedTenant===undefined?"":" AND i.tenant_id=?";
 return db.prepare(`SELECT i.tenant_id,r.id,t.id AS telemetry_router_id,r.branch_id,r.pop_id FROM erp_mikrotik_routers r
   JOIN network_ingest_routers t ON t.mikrotik_router_id=r.id AND t.is_active=1 JOIN reseller_wallet_installation i ON i.singleton=1
   WHERE r.id=? AND r.is_active=1${owned}
   AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)
   AND (SELECT count(*) FROM network_ingest_routers t2 WHERE t2.mikrotik_router_id=r.id AND t2.is_active=1)=1`)
   .bind(id,...(expectedTenant===undefined?[]:[expectedTenant])).first<RouterLink>();
}
function oracleIpBinding(raw:string|null):RouterIpBinding|undefined{
 if(raw===null)return undefined;
 let parsed:unknown;try{parsed=JSON.parse(raw);}catch{throw noStore({success:false,error:"Saved router policy is invalid."},409);}
 if(!validPolicy(parsed))throw noStore({success:false,error:"Saved router policy is invalid."},409);
 return parsed.ipBinding;
}
async function oracleRouterPolicy(db:D1Database,tenant:string,id:number){
 const row=await db.prepare("SELECT config_json FROM mikrotik_sync_policy WHERE tenant_id=? AND router_id=?").bind(tenant,id).first<{config_json:string}>();
 const raw=row?.config_json??null;return {raw,ipBinding:oracleIpBinding(raw)};
}
function oracleRouterFence(row:RouterLink,regRaw:string|null,policyRaw:string|null,staffId?:number){
 return {sql:`EXISTS(SELECT 1 FROM reseller_wallet_installation i JOIN erp_mikrotik_routers r ON r.id=? AND r.is_active=1
   JOIN network_ingest_routers t ON t.mikrotik_router_id=r.id AND t.is_active=1 AND t.id=?
   WHERE i.singleton=1 AND i.tenant_id=? AND r.branch_id IS ? AND r.pop_id IS ?
   AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)
   AND (SELECT count(*) FROM network_ingest_routers t2 WHERE t2.mikrotik_router_id=r.id AND t2.is_active=1)=1)
   AND (SELECT value FROM settings WHERE key=?) IS ?
   AND (SELECT config_json FROM mikrotik_sync_policy WHERE tenant_id=? AND router_id=?) IS ?
   ${staffId===undefined?"":`AND EXISTS(SELECT 1 FROM staff actor LEFT JOIN hrm_staff_account_controls ac ON ac.staff_id=actor.id
     WHERE actor.id=? AND actor.is_active=1 AND actor.role IN ('admin','super_admin') AND COALESCE(ac.login_enabled,1)=1)`}`,
   args:[row.id,row.telemetry_router_id,row.tenant_id,row.branch_id,row.pop_id,oracleKey,regRaw,row.tenant_id,row.id,policyRaw,...(staffId===undefined?[]:[staffId])]};
}
const routerBinding=(r:RouterLink)=>JSON.stringify([r.id,r.telemetry_router_id,r.branch_id,r.pop_id]);
function routerGrant(raw:string|null,tenant?:string):RouterGrant|null{
 const g=parse<RouterGrant>(raw);
 const serial=g?optionalRouterSerial(g.expected_routerboard_serial):undefined;
 const tlsName=g?optionalTlsServerName(g.tls_server_name):undefined;
 return g&&(g.tenant_id===undefined||typeof g.tenant_id==="string"&&/^[a-z0-9][a-z0-9_-]{0,127}$/.test(g.tenant_id))
  &&(tenant===undefined||g.tenant_id===undefined||g.tenant_id===tenant)&&hashPattern.test(g.generation)&&hashPattern.test(g.revision)&&typeof g.binding==="string"&&
  typeof g.host==="string"&&routerEndpointHostValid(g.host)&&["private","dst_nat","configured"].includes(g.access_mode)&&Number.isSafeInteger(g.port)&&g.port>=1&&g.port<=65535&&
  ["api","api-ssl"].includes(g.transport)&&serial!==undefined&&tlsName!==undefined&&(g.transport==="api-ssl"||tlsName===null)&&
  typeof g.ciphertext==="string"&&(g.ciphertext.startsWith("nms1.")||g.tenant_id!==undefined&&g.ciphertext.startsWith("v2.")&&routerCredentialEnvelopePresent(g.ciphertext))&&["pending","passed","failed"].includes(g.last_result)&&
  (g.reason===null||routerReasons.includes(g.reason))?{...g,expected_routerboard_serial:serial,tls_server_name:tlsName}:null;
}
function routerTestStatus(g:RouterGrant|null,reg:Registration|null,row:RouterLink,raw:string|null){
 const current=g&&reg&&g.generation===reg.generation&&g.binding===routerBinding(row)&&(g.tenant_id===undefined||g.tenant_id===row.tenant_id);
 return {success:true,registered:!!reg,router_id:row.id,telemetry_router_id:row.telemetry_router_id,
   state:current?g.last_result:raw===null?"not_configured":"stale_or_revoked",
   serial_verification:current&&g.last_result==="passed"?(g.expected_routerboard_serial===null?"not_checked":"matched"):"not_tested",
   ...(current?{revision:g.revision,host:g.host,port:g.port,transport:g.transport,reason:g.reason,verified_at:g.verified_at}:{}),
   collection_active:false,erp_ingest_verified:false};
}
// Read-only receipt for a router already authorized by the MikroTik workspace.
export async function mikrotikCollectorReceipt(db:D1Database,id:number){
 const row=await linkedOracleRouter(db,id);
 if(!row)return null;
 const [key,raw]=await Promise.all([setting(db,oracleKey),setting(db,routerGrantKey(id))]);
 const status=routerTestStatus(routerGrant(raw,row.tenant_id),registration(key),row,raw);
 return status.transport?{transport:status.transport,state:status.state,reason:status.reason,checked_at:status.verified_at}:null;
}
// Caller must be an authenticated same-origin administrator with router manage
// permission. Every staged endpoint needs explicit new read-only credentials.
export async function oracleRouterAdmin(env:OracleSyncEnv,staffId:number,body:any){
 const id=body.router_id,op=body.operation;
 if(!Number.isSafeInteger(id)||id<1)return noStore({success:false,error:"Select an existing linked router."},400);
 let tenant:string;try{tenant=await oracleRouterTenant(env);}catch(error){return error instanceof Response?error:noStore({success:false,error:"Oracle installation unavailable."},503);}
 const row=await linkedOracleRouter(env.DB,id,tenant);
 if(!row)return noStore({success:false,error:"Active inventory and HTTPS telemetry link required."},404);
 let regRaw=await setting(env.DB,oracleKey),reg=registration(regRaw);
 const key=routerGrantKey(id),raw=await setting(env.DB,key);
 let policy:Awaited<ReturnType<typeof oracleRouterPolicy>>;try{policy=await oracleRouterPolicy(env.DB,tenant,id);}catch(error){return error instanceof Response?error:noStore({success:false,error:"Router policy unavailable."},503);}
 if(op==="oracle_router_status")return noStore(routerTestStatus(routerGrant(raw,tenant),reg,row,raw));
 if(op==="oracle_router_revoke"){
   if(raw!==null&&!await saveControl(env.DB,key,raw,{revoked:true},staffId,op,id,oracleRouterFence(row,regRaw,policy.raw,staffId)))return noStore({success:false,error:"Oracle test changed; refresh."},409);
   return noStore({success:true,message:"Oracle router test revoked; active router unchanged."});
 }
 if(op!=="oracle_router_stage")return noStore({success:false,error:"Unknown Oracle router operation."},400);
 const host=typeof body.host==="string"?body.host.trim().toLowerCase():body.host,port=body.port,transport=body.transport,serial=optionalRouterSerial(body.expected_routerboard_serial);
 const tlsName=optionalTlsServerName(body.tls_server_name);
 const access="configured" as const;
 if(typeof host!=="string"||!routerEndpointHostValid(host)||!Number.isSafeInteger(port)||port<1||port>65535||!["api","api-ssl"].includes(transport)||
   serial===undefined||tlsName===undefined||(transport==="api"&&tlsName!==null)||!routerCredential(body.username,128)||!routerCredential(body.password,256)||body.read_only_confirmed!==true)
   return noStore({success:false,error:"Enter the configured router IP/DNS, port and dedicated read-only credentials. API-SSL requires certificate verification. Optional IP binding is managed in this router's settings."},400);
 try{assertRouterIpBinding(policy.ipBinding,host);}catch(error){return noStore({success:false,error:error instanceof Error?error.message:"Router IP binding rejected the configured destination."},409);}
 if(!reg){
   const current=await setupRegistration(env,staffId,regRaw,reg);
   if(current instanceof Response)return current;
   reg=current.reg;regRaw=current.raw;
 }
 let ciphertext:string;
 try{ciphertext=await encryptRouterPassword(JSON.stringify({username:body.username,password:body.password}),env.NID_ENCRYPTION_KEY,
   oracleRouterCredentialScope(tenant,row.id,row.telemetry_router_id,reg.generation,transport));}catch{return noStore({success:false,error:"Encrypted Oracle configuration storage unavailable."},503);}
 const binding=routerBinding(row);
 const g:RouterGrant={tenant_id:tenant,generation:reg.generation,revision:await digestHex(JSON.stringify([binding,reg.generation,hexToken(),host,port,transport,serial,tlsName,ciphertext])),
  binding,host,port,transport,access_mode:access,expected_routerboard_serial:serial,tls_server_name:tlsName,ciphertext,last_result:"pending",reason:null,verified_at:null};
 if(!await saveControl(env.DB,key,raw,g,staffId,op,id,oracleRouterFence(row,regRaw,policy.raw,staffId)))return noStore({success:false,error:"Oracle test changed; refresh."},409);
 return noStore({...routerTestStatus(g,reg,row,JSON.stringify(g)),message:"Candidate saved encrypted; waiting for the enrolled Oracle host to test. Active router unchanged."});
}
// The host discovers only current authorized linked candidates. Credentials are
// still returned only for a pending exact-ID candidate. Terminal ACKs never expose
// credentials or claim an ERP telemetry ingestion.
export async function oracleRouterMachine(request:Request,env:OracleSyncEnv){
 const token=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("Authorization")||"")?.[1];
 const regRaw=await setting(env.DB,oracleKey),reg=registration(regRaw);
 if(!token||!reg||!safeSecretEqual(await digestHex(token),reg.token_hash))return noStore({success:false,error:"Invalid Oracle configuration key"},401);
 const url=new URL(request.url),manifest=url.searchParams.get("host_manifest")==="1",bundleRequest=url.searchParams.get("host_bundle")==="1";
 if(url.searchParams.get("inspector_snmp")==="1")return (await import("./oracle-inspector.server")).pollInspector(request,env,regRaw!,reg.generation);
 let tenant:string;try{tenant=await oracleRouterTenant(env);}catch(error){return error instanceof Response?error:noStore({success:false,error:"Oracle installation unavailable."},503);}
 if(manifest||bundleRequest){
   if(request.method!=="GET")return noStore({success:false,error:"Method not allowed"},405);
   if(manifest&&bundleRequest||url.searchParams.has("router_id"))return noStore({success:false,error:"Choose one Oracle host operation"},400);
   const bundle=await (await import("./oracle-host-bundle.server")).getOracleHostBundle();
   if(bundleRequest)return noStore({success:true,bundle});
   const cursorText=url.searchParams.get("cursor")??"0",cursor=Number(cursorText),reportedVersion=url.searchParams.get("controller_version");
   if(!/^\d{1,16}$/.test(cursorText)||!Number.isSafeInteger(cursor)||cursor<0||(reportedVersion!==null&&!hashPattern.test(reportedVersion)))return noStore({success:false,error:"Invalid host manifest cursor or version"},400);
   const page=await env.DB.prepare(`SELECT i.tenant_id,r.id,t.id AS telemetry_router_id,r.branch_id,r.pop_id,s.value AS grant_value,p.config_json AS policy_raw
     FROM erp_mikrotik_routers r JOIN network_ingest_routers t ON t.mikrotik_router_id=r.id AND t.is_active=1
     JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? JOIN settings s ON s.key=?||r.id
     LEFT JOIN mikrotik_sync_policy p ON p.tenant_id=i.tenant_id AND p.router_id=r.id
     WHERE r.is_active=1 AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>i.tenant_id)
       AND (SELECT count(*) FROM network_ingest_routers t2 WHERE t2.mikrotik_router_id=r.id AND t2.is_active=1)=1
       AND (${collectionAllowedSql("inventory","r.id")}) AND r.id>? ORDER BY r.id LIMIT 51`)
     .bind(tenant,"nms.oracle.sync.router.v1.",cursor).all<RouterLink&{grant_value:string;policy_raw:string|null}>();
   const scanned=(page.results||[]).slice(0,50),routers=scanned.flatMap(row=>{
     const g=routerGrant(row.grant_value,tenant);
     let ipBinding:RouterIpBinding|undefined;try{ipBinding=oracleIpBinding(row.policy_raw);if(g)assertRouterIpBinding(ipBinding,g.host);}catch{return [];}
     return g&&g.generation===reg.generation&&g.binding===routerBinding(row)&&(g.tenant_id===undefined||g.tenant_id===row.tenant_id)?[{router_id:row.id,telemetry_router_id:row.telemetry_router_id,revision:g.revision,result:g.last_result,
       host:g.host,port:g.port,transport:g.transport,access_mode:g.access_mode,expected_routerboard_serial:g.expected_routerboard_serial,tls_server_name:g.tls_server_name,ip_binding:ipBinding??{enabled:false,cidrs:[]}}]:[];
   });
   if(await setting(env.DB,oracleKey)!==regRaw)return noStore({success:false,error:"Oracle registration changed; retry the manifest"},409);
   if(cursor===0){
     const stamp=new Date().toISOString();
     const rawMetrics=request.headers.get("X-Collector-Health");
     const metrics=rawMetrics&&rawMetrics.length<=256&&reportedVersion===bundle.version?readMetrics(parse(rawMetrics)):null;
     const heartbeat=JSON.stringify({generation:reg.generation,last_seen_at:stamp,version:reportedVersion,...(metrics?{health:{at:stamp,metrics}}:{})});
     // The launcher and the controller both check in. Keep only a same-version,
     // same-registration sample at its original measurement time across polls.
     const updated=await env.DB.prepare(`INSERT INTO settings(key,value,updated_at) SELECT ?,?,datetime('now') WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)
       ON CONFLICT(key) DO UPDATE SET value=CASE WHEN json_valid(settings.value) THEN
         CASE WHEN json_extract(settings.value,'$.generation')=json_extract(excluded.value,'$.generation')
           AND json_extract(settings.value,'$.version')=json_extract(excluded.value,'$.version')
           AND json_type(excluded.value,'$.health') IS NULL AND json_type(settings.value,'$.health')='object'
         THEN json_set(excluded.value,'$.health',json_extract(settings.value,'$.health')) ELSE excluded.value END
         ELSE excluded.value END,updated_at=excluded.updated_at`)
       .bind(oracleHostKey,heartbeat,oracleKey,regRaw).run();
     if(Number(updated.meta?.changes)!==1)return noStore({success:false,error:"Oracle registration changed; retry the manifest"},409);
   }
   return noStore({success:true,generation:reg.generation,version:bundle.version,capabilities:bundle.capabilities,routers,next_cursor:(page.results?.length||0)>50?scanned[scanned.length-1].id:null,collection_active:false,erp_ingest_verified:false});
 }
 const id=Number(url.searchParams.get("router_id"));
 if(!Number.isSafeInteger(id)||id<1)return noStore({success:false,error:"Router ID required"},400);
 const row=await linkedOracleRouter(env.DB,id,tenant),key=routerGrantKey(id),raw=await setting(env.DB,key),g=routerGrant(raw,tenant);
 if(!row||!g||g.generation!==reg.generation||g.binding!==routerBinding(row))return noStore({success:false,error:"Oracle router candidate unavailable; reauthorize in ERP."},403);
 const receipt={success:true,router_id:id,telemetry_router_id:row.telemetry_router_id,revision:g.revision,result:g.last_result,reason:g.reason,verified_at:g.verified_at,collection_active:false,erp_ingest_verified:false};
 let policy:Awaited<ReturnType<typeof oracleRouterPolicy>>;
 try{policy=await oracleRouterPolicy(env.DB,tenant,id);assertRouterIpBinding(policy.ipBinding,g.host);}catch(error){return error instanceof Response?error:noStore({success:false,error:error instanceof Error?error.message:"Router IP binding rejected the configured destination."},409);}
 const fence=oracleRouterFence(row,regRaw,policy.raw);
 if(request.method==="GET"){
   if(g.last_result!=="pending")return noStore(receipt);
   if(!await collectionPermitted(env.DB,[["inventory",id]]))
     return noStore({success:false,paused:true,error:"Collection is paused for this ISP or router."},409);
   let credential:any;
   try{credential=g.ciphertext.startsWith("v2.")?JSON.parse(await decryptRouterPassword(g.ciphertext,env.NID_ENCRYPTION_KEY,oracleRouterCredentialScope(tenant,row.id,row.telemetry_router_id,g.generation,g.transport))):await decryptNmsSnmpCredential(g.ciphertext,env.NID_ENCRYPTION_KEY)}catch{return noStore({success:false,error:"Oracle credential unavailable"},503)}
   if(!routerCredential(credential?.username,128)||!routerCredential(credential?.password,256))return noStore({success:false,error:"Oracle credential unavailable"},503);
   if(!await env.DB.prepare(`SELECT 1 WHERE ${fence.sql} AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)
     AND EXISTS(SELECT 1 FROM erp_mikrotik_routers r WHERE r.id=? AND (${collectionAllowedSql("inventory","r.id")}))`)
     .bind(...fence.args,key,raw,id).first())return noStore({success:false,error:"Router grant, policy or installation changed before credential delivery."},409);
   return noStore({...receipt,host:g.host,port:g.port,transport:g.transport,access_mode:g.access_mode,expected_routerboard_serial:g.expected_routerboard_serial,tls_server_name:g.tls_server_name,
     ip_binding:policy.ipBinding??{enabled:false,cidrs:[]},credential:{username:credential.username,password:credential.password}});
 }
 if(request.method!=="POST")return noStore({success:false,error:"Method not allowed"},405);
 if(!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))return noStore({success:false,error:"JSON required"},415);
 let b:any;
 try{
   if(!request.body)throw Error("Missing ACK");
   const reader=request.body.getReader(),chunks:Uint8Array[]=[];let size=0;
   while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>1024){await reader.cancel();return noStore({success:false,error:"ACK too large"},413)}chunks.push(value)}
   const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}b=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
 }catch{return noStore({success:false,error:"Invalid ACK"},400)}
 if(!b||typeof b!=="object"||Array.isArray(b)||Object.keys(b).sort().join(",")!=="reason,result,revision"||
   b.revision!==g.revision||!["passed","failed"].includes(b.result)||!routerReasons.includes(b.reason)||(b.result==="passed")!==(b.reason==="verified"))
   return noStore({success:false,error:"ACK revision or result mismatch"},409);
 if(g.last_result!=="pending")return b.result===g.last_result&&b.reason===g.reason?noStore(receipt):noStore({success:false,error:"Terminal test already recorded"},409);
 const next:RouterGrant={...g,last_result:b.result,reason:b.reason,verified_at:new Date().toISOString()};
 const updated=await env.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=? AND "+fence.sql)
   .bind(JSON.stringify(next),key,raw,...fence.args).run();
 if(Number(updated.meta?.changes)!==1)return noStore({success:false,error:"Candidate or router mapping changed during test"},409);
 return noStore({...receipt,result:next.last_result,reason:next.reason,verified_at:next.verified_at});
}
