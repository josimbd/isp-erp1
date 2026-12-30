import {encryptNmsSnmpCredential,ipv4Mode} from "./nms-snmp-secret.server";
import {digestHex} from "./auth.server";
import {unavailable} from "./mikrotik-workspace.server";
import {categories,snmpAccessKey,standaloneSnmpPathSql,validProfile,type Category} from "./olt-switch";
import {legacyInventory,ownDevice,writable,type OltEnv,type Scope} from "./olt-switch-inventory.server";

type Json=Record<string,unknown>;
const fail=(text:string)=>unavailable(400,text);
const trimmed=(value:unknown,max:number)=>typeof value==="string"&&value.trim().length<=max?value.trim():"";
const integer=(v:unknown,min:number,max:number)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max;
function nullable(v:unknown,min:number,max:number,whole=false){
 if(v==null||v==="")return null;
 if(typeof v!=="number"||!Number.isFinite(v)||v<min||v>max||(whole&&!Number.isSafeInteger(v)))return fail("Invalid numeric setting.");
 return v;
}
function vaultValue(version:string,raw:unknown){
 if(!raw)return null;
 if(version==="2c"){if(typeof raw!=="string"||raw.length>255||/[\x00-\x1f\x7f]/.test(raw))return fail("Invalid SNMP community.");return raw;}
 if(typeof raw!=="object"||Array.isArray(raw))return fail("SNMPv3 requires a USM profile.");
 const v=raw as Json;
 if(typeof v.user!=="string"||!v.user||v.user.length>255||!/^[-\w.@]+$/.test(v.user)||typeof v.auth!=="string"||v.auth.length<8||typeof v.priv!=="string"||v.priv.length<8||[v.auth,v.priv].some(x=>x.length>128||/[\x00-\x1f\x7f]/.test(x))||
 !["SHA","SHA-256","SHA-512","MD5"].includes(String(v.authProtocol))||!["AES","AES-256","DES"].includes(String(v.privProtocol)))return fail("Enter valid SNMPv3 authPriv credentials.");
 return {user:v.user,auth:v.auth,priv:v.priv,authProtocol:v.authProtocol,privProtocol:v.privProtocol};
}
export async function mutate(env:OltEnv,s:Scope,id:string|undefined,op:string,b:Json,licenseRequest?:Request){
 // Permanent network policy: SNMP must never issue device write commands.
 if(op==="snmp-write")return unavailable(403,"SNMP is read-only.");
 const db=env.DB;
 if("tenant_id" in b||id?.startsWith("router:"))return unavailable(403,"Synced inventory is read-only.");
 const inherited=id?.startsWith("inventory:")?(await legacyInventory(env,s)).devices.find(d=>d.id===id):null;
 if(id?.startsWith("inventory:")&&(!inherited?.canEdit||op==="delete"))return unavailable(403,"Preserve original device registration.");
 const existing=id&&await db.prepare("SELECT 1 FROM network_olt_switches WHERE tenant_id=? AND id=? AND archived_at IS NULL").bind(s.tenant,id).first();
 const old=existing&&id?await ownDevice(db,s,id):null;
 if(id&&!old&&(!inherited||op!=="save"||b.revision!==0))return unavailable(404,"Device unavailable.");
 if(old&&!old.canEdit)return unavailable(403,"Device management permission required.");
 if(old&&(!integer(b.revision,1,Number.MAX_SAFE_INTEGER)||old.revision!==b.revision))return unavailable(409,"Device settings changed. Refresh before continuing.");
 if(op==="save"){
 const name=trimmed(b.name,140),host=trimmed(b.host,253).toLowerCase(),cat=b.device_category as Category,v=b.snmp_version,ro=b.snmp_ro_enabled,rw=b.snmp_rw_enabled;
 if(!name||!host||!(/^(?:[a-z\d](?:[a-z\d.-]*[a-z\d])?|[0-9a-f:]+)$/.test(host))||host.includes("..")||!categories.includes(cat)||old&&cat!==old.device_category||!["2c","3"].includes(String(v))||typeof ro!=="boolean"||typeof rw!=="boolean"||!validProfile(b.profile))return fail("Invalid name, host, category, SNMP mode or OID profile.");
 const branch=nullable(b.branch_id,1,Number.MAX_SAFE_INTEGER,true),pop=nullable(b.pop_id,1,Number.MAX_SAFE_INTEGER,true);
 if(inherited&&(branch!==inherited.branch_id||pop!==inherited.pop_id||cat!==inherited.device_category))return fail("Location and category follow the inventory record.");
 if(!await writable(db,s,cat,old||inherited?"edit":"add",branch,pop))return unavailable(403,"Location access denied.");
 if(!old&&!inherited){const commercialBlock=(env as typeof env&{JOSLINK_COMMERCIAL_PROVISIONING?:string}).JOSLINK_COMMERCIAL_PROVISIONING==="true"?await import("./joslink-commercial-provisioning.server").then(m=>m.requireJoslinkProvisioning(env,licenseRequest)):null;if(commercialBlock)throw commercialBlock;}
 if(branch&&!await db.prepare("SELECT 1 FROM branches b JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? WHERE b.id=? AND b.status='active'").bind(s.tenant,branch).first()||
 pop&&!await db.prepare("SELECT 1 FROM pops p JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? WHERE p.id=? AND p.branch_id IS ? AND p.status='active'").bind(s.tenant,pop,branch).first())return fail("Choose an active Branch/POP.");
 if(await db.prepare("SELECT 1 FROM erp_mikrotik_routers r JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=? WHERE lower(r.host)=? OR lower(r.name)=lower(?)").bind(s.tenant,host,name).first())return unavailable(409,"This router is managed in MikroTik Servers.");
 const access=b.snmp_access??old?.snmp_access??"private";
 if(access!=="private"&&access!=="dst_nat")return fail("Unknown SNMP connection path.");
 if(access==="dst_nat"&&old?.enrolled)return fail("Choose Use Oracle instead and release the assigned device collector before enabling public DST NAT.");
 if(access==="dst_nat"&&(cat==="ROUTER"||v!=="3"||rw||!!old?.snmp_rw_enabled||ipv4Mode(host)!=="dst_nat"||!integer(b.snmp_port,1,65535)))return fail("Public DST NAT requires a public IPv4, a UDP port and read-only SNMPv3 authPriv.");
 const port=nullable(b.snmp_port,1,65535,true),interval=nullable(b.polling_interval_sec,1,2147483647,true),temp=nullable(b.high_temp_c,-273,500),warn=nullable(b.rx_warning_dbm,-150,100),crit=nullable(b.rx_critical_dbm,-150,100);
 if(ro&&(!port||!interval)||warn!==null&&crit!==null&&crit>=warn)return fail("Check SNMP port, interval and alert thresholds.");
 if(b.rw_credential!=null||(rw&&!old?.snmp_rw_enabled))return unavailable(403,"SNMP is read-only.");
 const key=old?.id??inherited?.id??crypto.randomUUID();
 const secret=async(flag:"ro",enabled:boolean)=>{
 const value=vaultValue(String(v),b[flag+"_credential"]);
 if(!value){
   const existing=old&&old.snmp_version===v?await db.prepare("SELECT snmp_"+flag+"_community_enc c FROM network_olt_switches WHERE tenant_id=? AND id=?").bind(s.tenant,key).first<string>("c"):null;
   if(enabled&&!existing)return fail("Credentials required for the enabled SNMP mode.");return existing;
 }
 return encryptNmsSnmpCredential({tenant:s.tenant,device:key,mode:flag,value},env.NID_ENCRYPTION_KEY);
 };
 const roCipher=await secret("ro",ro);
 const values=[name,cat,host,branch,pop,port,String(v),interval,Number(ro),roCipher,JSON.stringify(b.profile),temp,warn,crit];
 const names=["name","device_category","host","branch_id","pop_id","snmp_port","snmp_version","polling_interval_sec","snmp_ro_enabled","snmp_ro_community_enc","oid_profile","high_temp_c","rx_warning_dbm","rx_critical_dbm"];
 if(Object.hasOwn(b,"vendor_profile_key")){
   names.push("vendor_profile_key");
   values.push(b.vendor_profile_key as string|null);
 }
 const update=old?db.prepare("UPDATE network_olt_switches SET "+names.map(n=>n+"=?").join(",")+",revision=revision+1 WHERE tenant_id=? AND id=? AND revision=? AND archived_at IS NULL").bind(...values,s.tenant,key,old.revision):
 db.prepare("INSERT INTO network_olt_switches ("+names.join(",")+",tenant_id,id) VALUES("+values.map(()=>"?").join(",")+",?,?)").bind(...values,s.tenant,key);
 const writePath=Object.hasOwn(b,"snmp_access")&&access!==(old?.snmp_access??"private");
 const changed=writePath?(await db.batch([update,db.prepare("INSERT INTO settings(key,value,updated_at) SELECT ?,?,datetime('now') WHERE changes()=1 ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(snmpAccessKey(s.tenant,key),access)]))[0]:await update.run();
 if(!changed.meta.changes)return unavailable(409,"Concurrent settings change.");
 return {id:key};
 }
 if(!old||!id)return unavailable(404,"Device unavailable.");
 if(op==="delete"){
 const row=await db.prepare("UPDATE network_olt_switches SET archived_at=CURRENT_TIMESTAMP,collector_hash=NULL,revision=revision+1 WHERE tenant_id=? AND id=? AND revision=? AND archived_at IS NULL").bind(s.tenant,id,old.revision).run();
 if(!row.meta.changes)return unavailable(409,"Device changed.");return {archived:true};
 }
 if(op==="release-collector"){
   if(!old.enrolled||b.confirm!==true)return fail("Confirm releasing the assigned collector.");
   const release=db.prepare(`UPDATE network_olt_switches SET collector_hash=NULL,revision=revision+1 WHERE tenant_id=? AND id=? AND revision=? AND collector_hash IS NOT NULL AND archived_at IS NULL
     AND NOT EXISTS(SELECT 1 FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND operation<>'probe' AND status IN ('running','pending'))`).bind(s.tenant,id,old.revision,s.tenant,id);
   const audit=db.prepare("INSERT INTO nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json) SELECT ?,'release_device_collector','olt_switch',?,'{}' WHERE changes()=1").bind(s.actor.staffId,id);
   const cancel=db.prepare("UPDATE network_olt_operations SET status='cancelled',result_text='Device collector released',lease=NULL,lease_until=NULL WHERE changes()=1 AND tenant_id=? AND device_id=? AND operation='probe' AND status IN ('pending','running')").bind(s.tenant,id);
   if(!(await db.batch([release,audit,cancel]))[0].meta.changes)return unavailable(409,"Device settings changed or a write operation is outstanding.");
   return {id};
 }
 if(op==="enroll"){
 if(old.snmp_access==="dst_nat")return fail("Public DST NAT uses the Oracle collector.");
 const token=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,"0")).join("");
 const stored=await db.prepare("UPDATE network_olt_switches SET collector_hash=?,revision=revision+1 WHERE tenant_id=? AND id=? AND revision=? AND archived_at IS NULL AND "+standaloneSnmpPathSql).bind(await digestHex(token),s.tenant,id,old.revision,snmpAccessKey(s.tenant,id)).run();
 if(!stored.meta.changes)return unavailable(409,"Enrollment changed.");return {id,token};
 }
 if(op!=="test-snmp")return unavailable(404,"Unknown operation.");
 if(inherited?.inactive)return unavailable(409,"Device polling is inactive.");
 const operation="probe",kind=null,key=null;
 if(!old.enrolled||!old.snmp_ro_enabled)return unavailable(409,"Required collector or read-only SNMP mode is off.");
 const pathKey=snmpAccessKey(s.tenant,id);
 const request=b.request_id;
 if(typeof request!=="string"||!/^[-a-zA-Z0-9]{12,80}$/.test(request))return fail("A request ID is required.");
 const result=await db.prepare(`INSERT INTO network_olt_operations(tenant_id,device_id,id,actor_id,revision,operation,target_kind,target_key,desired,requested_at)
 SELECT tenant_id,id,?,?,revision,?,?,?,?,unixepoch() FROM network_olt_switches WHERE tenant_id=? AND id=? AND revision=? AND archived_at IS NULL AND collector_hash IS NOT NULL AND snmp_ro_enabled=1 AND ${standaloneSnmpPathSql}
 ON CONFLICT(tenant_id,device_id,id) DO NOTHING`).bind(request,s.actor.staffId,String(operation),kind as string|null,key as string|null,null,s.tenant,id,old.revision,pathKey).run();
 // A request ID belongs to the exact authorized device revision. Never report an old receipt as a new test.
 const job=await db.prepare(`SELECT j.id,j.status,j.operation,j.target_kind,j.target_key,j.desired,j.actor_id,j.revision FROM network_olt_operations j JOIN network_olt_switches d ON d.tenant_id=j.tenant_id AND d.id=j.device_id AND d.revision=j.revision AND d.archived_at IS NULL AND d.collector_hash IS NOT NULL AND d.snmp_ro_enabled=1 WHERE j.tenant_id=? AND j.device_id=? AND j.id=? AND j.revision=? AND ${standaloneSnmpPathSql}`).bind(s.tenant,id,request,old.revision,pathKey).first();
 if(!job||job.actor_id!==s.actor.staffId||job.operation!==operation||job.target_kind!==kind||job.target_key!==key||job.desired!==null)return unavailable(409,"Request changed.");
 return {id:job.id,status:job.status,queued:!!result.meta.changes};
}
