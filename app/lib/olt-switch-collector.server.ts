import {digestHex} from "./auth.server";
import {decryptNmsSnmpCredential} from "./nms-snmp-secret.server";
import {tenantForWorkspace,unavailable} from "./mikrotik-workspace.server";
import {objectIndex,probeDefaults,snmpTestWaitSeconds,snmpAccessKey,standaloneSnmpPathSql,type Device,type Profile} from "./olt-switch";
import type {OltEnv} from "./olt-switch-inventory.server";
import {collectionAllowedSql,collectionDeviceSql,collectionPermitted,inspectorRevisionFence,inspectorPolicyRevisions,type CollectionKind} from "./collector-policy.server";
type Input=Record<string,unknown>;
type Target=Device&{oid_profile:string;snmp_ro_community_enc:string|null;snmp_rw_community_enc:string|null};
const seconds=()=>Math.floor(Date.now()/1000);
const hex=(bytes:ArrayBuffer|Uint8Array)=>Array.from(new Uint8Array(bytes as ArrayBuffer),b=>b.toString(16).padStart(2,"0")).join("");
const fail=()=>unavailable(400,"Invalid collector observation.");
function num(v:unknown,min:number,max:number){if(v==null)return null;if(typeof v!=="number"||!Number.isFinite(v)||v<min||v>max)return fail();return v}
function str(v:unknown,max=240){if(v==null)return null;if(typeof v!=="string"||v.length>max||/[\x00-\x1f\x7f]/.test(v))return fail();return v}
function state(v:unknown,allowed:string[]){if(v==null)return null;if(typeof v!=="string"||!allowed.includes(v))return fail();return v}
async function transportEnvelope(token:string,id:string,payload:unknown){
 const enc=new TextEncoder(),raw=await crypto.subtle.digest("SHA-256",enc.encode("olt-collector/v1:"+token));
 const key=await crypto.subtle.importKey("raw",raw,"AES-GCM",false,["encrypt"]),iv=crypto.getRandomValues(new Uint8Array(12));
 return {iv:hex(iv),cipher:hex(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode(id)},key,enc.encode(JSON.stringify(payload))))};
}
async function readSecret(env:OltEnv,t:string,d:Target,mode:"ro"){
 const c=d.snmp_ro_community_enc;
 if(!c)return unavailable(409,"Collector credential missing.");
 const secret=await decryptNmsSnmpCredential(c,env.NID_ENCRYPTION_KEY);
 if(secret.tenant!==t||secret.device!==d.id||secret.mode!==mode)return unavailable(403,"Credential scope mismatch.");
 return secret.value;
}
export async function collector(env:OltEnv,req:Request,b:Input){
 const token=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.get("Authorization")??"")?.[1];if(!token)return unavailable(401,"Collector authentication required.");
 const t=await tenantForWorkspace(env),db=env.DB,id=b.device_id;
 if(typeof id!=="string"||"tenant_id" in b)return fail();
 const hash=await digestHex(token);
 const d=await db.prepare("SELECT * FROM network_olt_switches WHERE tenant_id=? AND id=? AND collector_hash=? AND archived_at IS NULL").bind(t,id,hash).first<Target>();
 if(!d)return unavailable(403,"Collector not assigned.");
 const pathKey=snmpAccessKey(t,id);
 if(!(await db.prepare("SELECT "+standaloneSnmpPathSql+" AS allowed").bind(pathKey).first<{allowed:number}>())?.allowed)return unavailable(409,"Device requires the authorized Oracle collector.");
 const interval=d.polling_interval_sec,profile:Profile=JSON.parse(d.oid_profile);
 if(!interval||!d.snmp_port||!d.snmp_ro_enabled)return unavailable(409,"Device collection disabled.");
 const now=seconds(),scope=[t,id,d.revision,hash];
 const valid="EXISTS(SELECT 1 FROM network_olt_switches WHERE tenant_id=? AND id=? AND revision=? AND collector_hash=? AND archived_at IS NULL AND snmp_ro_enabled=1) AND "+standaloneSnmpPathSql;
 const validScope=[...scope,pathKey];
 // Reuse the main branch's collection policy at the final SQL boundary as
 // well as before credential resolution. Never lease or ingest after pause.
 const inventoryId=/^inventory:[1-9]\d*$/.test(id)?Number(id.slice(10)):null;
 if(inventoryId!==null&&!await db.prepare("SELECT 1 FROM network_devices n WHERE n.id=? AND n.branch_id IS ? AND n.pop_id IS ? AND lower(trim(coalesce(n.status,''))) NOT IN ('archived','inactive','disabled','retired') AND NOT EXISTS(SELECT 1 FROM network_workspace_devices w WHERE w.device_id=n.id AND w.tenant_id<>?)").bind(inventoryId,d.branch_id,d.pop_id,t).first())return unavailable(409,"Inventory device unavailable for polling.");
 const identities:[CollectionKind,string|number][]=[["inspector",id]];
 if(inventoryId!==null)identities.push(["device",inventoryId]);
 const pollValid=valid+" AND "+collectionAllowedSql("inspector","?")+(inventoryId===null?"":" AND "+collectionDeviceSql("device","?")+" AND EXISTS(SELECT 1 FROM network_devices n WHERE n.id=? AND lower(trim(coalesce(n.status,''))) NOT IN ('archived','inactive','disabled','retired'))");
 const pollScope=[...validScope,id,...(inventoryId===null?[]:[inventoryId,inventoryId])];
 if((b.op==="poll"||b.op==="telemetry")&&!await collectionPermitted(db,identities))return unavailable(409,"Collection is paused for this ISP or device.");
 if(b.op==="poll"){
 if(d.device_category==="OLT"){
   const {enterPoll,CircuitOpen}=await import("../../src/core/circuitBreaker");
   try{await enterPoll(db,t,"olt",id)}catch(e){
     if(e instanceof CircuitOpen)return unavailable(503,"[CIRCUIT_OPEN]");
     throw e;
   }
 }
 const revisions=await inspectorPolicyRevisions(db,id);
 const leaseValid=pollValid+inspectorRevisionFence;
 const leaseScope=[...pollScope,...revisions.args];
 // Resolve and seal the scoped read credential before acquiring a job lease.
 // A credential failure must not leave a running operation behind.
 const credentials={ro:await readSecret(env,t,d,"ro"),rw:null};
 const envelope=await transportEnvelope(token,id,credentials);
 // The standalone worker treats lease as an opaque string. Bind its probe
 // receipt to all three policy revisions without storing credentials or adding a queue.
 const lease=JSON.stringify([crypto.randomUUID(),revisions.master,revisions.device,revisions.inventory]);
 const results=await db.batch<Record<string,unknown>>([
 db.prepare("UPDATE network_olt_operations SET status='cancelled',result_text='Settings changed' WHERE tenant_id=? AND device_id=? AND revision<>? AND operation='probe' AND status IN ('pending','running') AND "+leaseValid).bind(t,id,d.revision,...leaseScope),
 db.prepare("UPDATE network_olt_operations SET status='failed',result_text='Lease expired; verify device state' WHERE tenant_id=? AND device_id=? AND operation='probe' AND status='running' AND lease_until<? AND "+leaseValid).bind(t,id,now,...leaseScope),
 db.prepare("UPDATE network_olt_operations SET status='cancelled',result_text='Device collector did not pick up the test before its deadline' WHERE tenant_id=? AND device_id=? AND revision=? AND operation='probe' AND status='pending' AND requested_at<=? AND "+leaseValid).bind(t,id,d.revision,now-snmpTestWaitSeconds,...leaseScope),
 db.prepare(`UPDATE network_olt_operations SET status='running',lease=?,lease_until=? WHERE tenant_id=? AND device_id=? AND revision=? AND status='pending' AND `+leaseValid+`
 AND id=(SELECT id FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND revision=? AND status='pending' AND operation='probe' AND ?=1
 ORDER BY requested_at,rowid LIMIT 1) AND NOT EXISTS(SELECT 1 FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND operation='probe' AND status='running')
 RETURNING id,operation,target_kind,target_key,desired`).bind(lease,now+interval,t,id,d.revision,...leaseScope,t,id,d.revision,d.snmp_ro_enabled,t,id),
 db.prepare("SELECT "+leaseValid+" AS authorized").bind(...leaseScope)]);
 // Reject stale/revoked assignments even when no job was leased. Every
 // queue mutation above uses the same current authorization predicate.
 if(results.length!==5||results.some(r=>r.success!==true)||(results[4].results[0] as {authorized?:unknown}|undefined)?.authorized!==1)return unavailable(409,"Device settings changed.");
 const job=results[3].results[0];
 // Keep the original probe profile contract for installed legacy collectors.
 // Updated collectors use telemetry_profile to avoid treating probe-only defaults as recurring observations.
 const probeProfile=job?.operation==="probe"?{...probeDefaults,...profile}:null;
 return {interval,revision:d.revision,host:d.host,port:d.snmp_port,version:d.snmp_version,profile:probeProfile??profile,...(probeProfile?{probe_profile:probeProfile,telemetry_profile:profile}:{}),envelope,job:job?{...job,lease}:null};
 }
 if(b.revision!==d.revision)return unavailable(409,"Device settings changed.");
 // A legacy collector may still request authorization; never grant it.
 if(b.op==="authorize")return unavailable(403,"SNMP is read-only.");
 if(b.op==="ack"){
 if(typeof b.id!=="string"||typeof b.lease!=="string"||typeof b.status!=="string"||!["verified","failed"].includes(b.status))return fail();
 const job=await db.prepare("SELECT operation FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=? AND lease=? AND revision=?").bind(t,id,b.id,b.lease,d.revision).first<{operation:string}>();
 if(!job)return unavailable(409,"Lease expired.");
 if(job.operation!=="probe")return unavailable(403,"SNMP is read-only; verify any historical write independently.");
 const reasons=["SNMP timeout","SNMP authentication failed","SNMP decryption failed","Unknown SNMPv3 user","SNMP transport failed","Device denied SNMP access","Probe verification failed","Device endpoint differs from approved local assignment"];
 const report=b.status==="failed"?(typeof b.result==="string"&&reasons.includes(b.result)?b.result:"Collector could not verify operation"):str(b.result,240);
 if(b.status==="verified"&&!report)return fail();
 // Recover only an exact receipt from the same collection-policy revision.
 // Old unbound UUID-only leases fail closed and may expire without replay.
 const revisions=await inspectorPolicyRevisions(db,id);
 let binding:unknown;
 try{binding=JSON.parse(b.lease)}catch{ /* legacy/unbound lease */ }
 if(!Array.isArray(binding)||binding.length!==4||typeof binding[0]!=="string"
    ||binding[1]!==revisions.master||binding[2]!==revisions.device||binding[3]!==revisions.inventory)
   return unavailable(409,"Collection policy changed.");
 const ackValid=pollValid+inspectorRevisionFence,ackScope=[...pollScope,...revisions.args];
 // An identical normalized terminal ACK can recover a lost reply after lease
 // expiry only while its device, path and collection policy remain unchanged.
 const results=await db.batch([
 db.prepare("UPDATE network_olt_operations SET status=?,result_text=? WHERE tenant_id=? AND device_id=? AND revision=? AND id=? AND lease=? AND operation='probe' AND status='running' AND lease_until>=? AND "+ackValid).bind(b.status,report,t,id,d.revision,b.id,b.lease,now,...ackScope),
 db.prepare("SELECT 1 AS accepted FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND revision=? AND id=? AND lease=? AND operation='probe' AND status=? AND result_text=? AND "+ackValid).bind(t,id,d.revision,b.id,b.lease,b.status,report,...ackScope)
 ]);
 if(results.length!==2||results.some(r=>r.success!==true)||(results[1].results[0] as {accepted?:unknown}|undefined)?.accepted!==1)return unavailable(409,"Operation changed.");
 if(d.device_category==="OLT"&&results[0].meta?.changes===1){
   await import("../../src/core/circuitBreaker").then(m=>m.recordPoll(db,t,"olt",id,b.status==="verified"))
     .catch(()=>console.error("[OLT_SNMP]",new Date().toISOString()));
 }
 return {accepted:true};
 }
 if(b.op!=="telemetry"||!d.snmp_ro_enabled)return unavailable(403,"Telemetry disabled.");
 const stamp=b.sampled_at;if(!Number.isSafeInteger(stamp)||typeof stamp!=="number"||stamp<1||stamp>now+interval)return fail();
 const health=b.health as Input|undefined,ports=b.ports??[],onus=b.onus??[];
 if(!Array.isArray(ports)||!Array.isArray(onus)||ports.length+onus.length>100)return fail();
 if(health!=null&&(typeof health!=="object"||Array.isArray(health)))return fail();
 // The same freshness predicate must guard every statement in the D1
 // transaction: a stale item must not partially update a mixed batch.
 const keys=(rows:unknown[])=>{
 const seen=new Set<string>();
 for(const row of rows){
 if(!row||typeof row!=="object"||!objectIndex((row as Input).key))return fail();
 const key=(row as {key:string}).key;if(seen.has(key))return fail();seen.add(key);
 }
 return JSON.stringify([...seen]);
 };
 const fresh="NOT EXISTS(SELECT 1 FROM network_olt_switches WHERE tenant_id=? AND id=? AND ?=1 AND last_sample>?) AND NOT EXISTS(SELECT 1 FROM network_olt_ports p JOIN json_each(?) k ON p.port_key=k.value WHERE p.tenant_id=? AND p.device_id=? AND p.last_sample>?) AND NOT EXISTS(SELECT 1 FROM network_olt_onus o JOIN json_each(?) k ON o.onu_key=k.value WHERE o.tenant_id=? AND o.device_id=? AND o.last_sample>?)";
 const freshArgs:unknown[]=[t,id,health?1:0,stamp,keys(ports),t,id,stamp,keys(onus),t,id,stamp];
 const normalized:Record<string,Input[]>={network_olt_ports:[],network_olt_onus:[]};
 let guard=pollValid+" AND "+fresh;
 const sql:D1PreparedStatement[]=[];
 const build:(()=>D1PreparedStatement)[]=[];
 const expectedChanges:number[]=[];
 const insert=(table:string,names:string[],values:unknown[],_index:string)=>{
 normalized[table].push(Object.fromEntries([["key",values[0]],...names.map((name,i)=>[name,values[i+1]])]));
 };
 if(health){
 const st=state(health.oper_status,["online","offline","unknown"]);
 const h=[str(health.uptime_text),num(health.cpu_usage_pct,0,100),num(health.ram_usage_pct,0,100),num(health.temperature_c,-273,500)];
 const hcols=["uptime_text","cpu_usage_pct","ram_usage_pct","temperature_c"];
 guard+=" AND NOT EXISTS(SELECT 1 FROM network_olt_switches WHERE tenant_id=? AND id=? AND last_sample=? AND (oper_status IS NOT ? OR "+hcols.map(k=>"(? IS NOT NULL AND "+k+" IS NOT ?)").join(" OR ")+"))";
 freshArgs.push(t,id,stamp,st,...h.flatMap(v=>[v,v]));
 expectedChanges.push(1);
 build.push(()=>db.prepare("UPDATE network_olt_switches SET last_sample=?,oper_status=?,uptime_text=coalesce(?,uptime_text),cpu_usage_pct=coalesce(?,cpu_usage_pct),ram_usage_pct=coalesce(?,ram_usage_pct),temperature_c=coalesce(?,temperature_c) WHERE tenant_id=? AND id=? AND revision=? AND collector_hash=? AND archived_at IS NULL AND snmp_ro_enabled=1 AND (last_sample IS NULL OR last_sample<=?) AND "+guard).bind(stamp,st,...h,...scope,stamp,...pollScope,...freshArgs));
 }
 for(const [isOnu,rows] of [[false,ports],[true,onus]] as const)for(const row of rows){
 if(!row||typeof row!=="object"||!objectIndex(row.key))return fail();
 const common=["description","admin_status","oper_status","rx_power_dbm","tx_power_dbm"],values=[str(row.description),state(row.admin_status,["up","down","unknown"]),state(row.oper_status,["up","down","online","offline","los","dyinggasp","unknown"]),num(row.rx_power_dbm,-150,100),num(row.tx_power_dbm,-150,100)];
 if(isOnu)insert("network_olt_onus",["pon_key","serial","mac_address","pppoe_username",...common],[row.key,str(row.pon_key),str(row.serial),str(row.mac_address),str(row.pppoe_username),...values],"onu_key");
 else {if(!["pon","uplink","interface"].includes(row.kind))return fail();insert("network_olt_ports",["kind","name",...common],[row.key,row.kind,str(row.name),...values],"port_key")}
 }
 // Every mutation must also reject a conflicting value at the same timestamp.
 for(const [table,index] of [["network_olt_ports","port_key"],["network_olt_onus","onu_key"]]){
 const rows=normalized[table];if(!rows.length)continue;
 const names=Object.keys(rows[0]).filter(k=>k!=="key");
 guard+=" AND NOT EXISTS(SELECT 1 FROM "+table+" p JOIN json_each(?) r ON p."+index+"=json_extract(r.value,'$.key') WHERE p.tenant_id=? AND p.device_id=? AND p.last_sample=? AND ("+names.map(k=>"p."+k+" IS NOT json_extract(r.value,'$."+k+"')").join(" OR ")+"))";
 const payload=JSON.stringify(rows);
 freshArgs.push(payload,t,id,stamp);
 // One set-based UPSERT per table avoids repeating the full batch payload
 // in a separate D1 statement for each ONU or port.
 const cols=["tenant_id","device_id",index,...names,"last_sample"];
 const values=["?","?","json_extract(r.value,'$.key')",...names.map(k=>"json_extract(r.value,'$."+k+"')"),"?"];
 expectedChanges.push(rows.length);
 build.push(()=>db.prepare("INSERT INTO "+table+"("+cols.join(",")+") SELECT "+values.join(",")+" FROM json_each(?) r WHERE "+guard+" ON CONFLICT(tenant_id,device_id,"+index+") DO UPDATE SET "+[...names,"last_sample"].map(k=>k+"=excluded."+k).join(",")+" WHERE excluded.last_sample>="+table+".last_sample").bind(t,id,stamp,payload,...pollScope,...freshArgs));
 }
 for(const prepare of build)sql.push(prepare());
 // A guarded UPDATE/UPSERT may legitimately affect zero rows after revocation
 // or a newer measurement. Never report that batch as fully accepted.
 if(!sql.length)return fail();
 const results=await db.batch(sql);
 if(results.length!==sql.length||results.some((r,i)=>r.success!==true||r.meta?.changes!==expectedChanges[i]))return unavailable(409,"Observation not fully applied.");
 if(d.device_category==="OLT"&&stamp>Number(d.last_sample??0)){
   const {reportOptics}=await import("../../src/core/opticalEvents.server");
   await reportOptics(db,t,id,health?.oper_status!=="offline");
 }
 return {accepted:true};
}
