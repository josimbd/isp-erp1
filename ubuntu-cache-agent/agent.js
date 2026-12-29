import {createServer as httpServer} from 'node:http';
import {createServer as httpsServer} from 'node:https';
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {readFile,writeFile,rename,mkdir,lstat,realpath,statfs,open} from 'node:fs/promises';
import {networkInterfaces} from 'node:os';
import {execFileSync} from 'node:child_process';
import {resolve,join,relative,isAbsolute,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {scanAvailableDisks,validateAvailableDisks} from './disk-inventory.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const nowIso=()=>new Date().toISOString();
const safeInt=x=>Number.isSafeInteger(x)&&x>=0;
const number=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
const dateOk=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const eq=(a,b)=>{const a1=Buffer.from(String(a)),b1=Buffer.from(String(b));return a1.length===b1.length&&timingSafeEqual(a1,b1);};
const limit=1024*1024;
export function privateIPv4(ip){
 if(typeof ip!=='string'||!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip))return false;
 const a=ip.split('.').map(Number);return a.every(n=>n>=0&&n<256)&&(a[0]===10||(a[0]===172&&a[1]>=16&&a[1]<=31)||(a[0]===192&&a[1]===168));
}
const ipNum=ip=>ip.split('.').map(Number).reduce((n,p)=>(n*256+p)>>>0,0);
export function matchesPrivateSubnet(ip,cidr){
 if(typeof cidr!=='string')return false;
 const [base,bitsRaw,...rest]=cidr.split('/'),bits=Number(bitsRaw);
 if(rest.length||!privateIPv4(base)||!privateIPv4(ip)||!Number.isInteger(bits)||bits<8||bits>32)return false;
 const baseOctets=base.split('.').map(Number),minimum=baseOctets[0]===10?8:baseOctets[0]===172?12:16;
 if(bits<minimum)return false;
 const mask=(0xffffffff<<(32-bits))>>>0;return (ipNum(ip)&mask)===(ipNum(base)&mask);
}
export function validateConfig(c){
 if(!c||typeof c!=='object'||!Number.isInteger(c.dashboard_port)||c.dashboard_port<1||c.dashboard_port>65535)throw Error('Invalid dashboard port');
 const origin=new URL(c.erp_origin);
 if(origin.protocol!=='https:'||origin.username||origin.password||origin.search||origin.hash||origin.pathname!=='/')throw Error('ERP origin must be HTTPS with no path or credentials');
 if(typeof c.cache_root!=='string'||!isAbsolute(c.cache_root)||!Number.isSafeInteger(c.license_max_age_ms)||c.license_max_age_ms<1000)throw Error('Invalid local configuration');
 const host=c.dashboard_host,lan=c.lan_opt_in===true;
 if(lan){if(!privateIPv4(host)||!matchesPrivateSubnet(host,c.lan_allowed_cidr)||!c.tls_cert_file||!c.tls_key_file)throw Error('LAN requires private subnet and TLS');}
 else if(host!=='127.0.0.1'&&host!=='::1')throw Error('Default dashboard is loopback only');
 if(typeof c.node_id!=='string'||!/^[-A-Za-z0-9_]{8,128}$/.test(c.node_id))throw Error('Invalid node identifier');
 const heartbeat_interval_ms=c.heartbeat_interval_ms??60000;if(![60000,10000].includes(heartbeat_interval_ms))throw Error('Heartbeat must be 60s normal or 10s active.');
 return {...c,erp_origin:origin.origin,heartbeat_interval_ms};
}
async function readJSON(path,optional=false){
 try{const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||s.size>limit)throw Error('Unsafe local file');return JSON.parse(await readFile(path,'utf8'));}
 catch(e){if(optional&&e.code==='ENOENT')return null;throw e;}
}
async function safeRoot(path){
 const root=resolve(path),actual=await realpath(root),st=await lstat(root);
 if(!st.isDirectory()||st.isSymbolicLink()||actual!==root)throw Error('Cache root must be a real dedicated directory');
 return root;
}
const within=(root,p)=>{const r=relative(root,p);return r!==''&&!r.startsWith('..'+sep)&&r!=='..'&&!isAbsolute(r);};
async function ownedPath(root,rel){
 if(typeof rel!=='string'||!rel||rel.includes('\\')||rel.startsWith('/')||rel.split('/').some(x=>!x||x==='.'||x==='..'||x.includes(':')||x.endsWith('.')||x.endsWith(' ')||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x)))throw Error('Invalid manifest path');
 let current=root;
 for(const segment of rel.split('/')){
  current=join(current,segment);if(!within(root,current))throw Error('Outside cache root');
  const st=await lstat(current);if(st.isSymbolicLink())throw Error('Linked cache path');
  if(await realpath(current)!==current)throw Error('Reparse/alias cache path');
 }
 const st=await lstat(current);if(!st.isFile()||st.nlink!==1)throw Error('Not an exclusive owned file');return {path:current,st};
}
async function digestFile(path){
 const fd=await open(path,'r');try{const before=await fd.stat();const digest=createHash('sha256');for await(const chunk of fd.createReadStream({autoClose:false}))digest.update(chunk);const after=await fd.stat();if(before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw Error('File changed during verification');return digest.digest('hex');}finally{await fd.close();}
}
// This review agent NEVER deletes files. A trusted engine and Windows-native
// handle/reparse and immutable ownership checks are required to enable deletion.
export async function cleanupPreview(root,manifest,thresholdPercent,usedDisk,totalDisk,explicitOptIn=false){
 root=await safeRoot(root);
 if(!number(thresholdPercent)||thresholdPercent<=0||thresholdPercent>=100||!number(usedDisk)||!number(totalDisk)||!totalDisk)throw Error('Invalid cleanup policy');
 if(!manifest||manifest.version!==1||!Array.isArray(manifest.files)||manifest.files.length>10000)throw Error('Invalid owned manifest');
 const target=Math.max(0,Math.ceil(usedDisk-totalDisk*thresholdPercent/100)),candidates=[],rejected=[];
 const ordered=[...manifest.files].sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at)));
 let bytes=0;const seen=new Set();
 for(const f of ordered){
  if(bytes>=target)break;
  try{
   if(!f||typeof f.created_at!=='string'||!dateOk(f.created_at.slice(0,10))||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(f.created_at)||!Number.isFinite(Date.parse(f.created_at))||!safeInt(f.bytes)||!/^[0-9a-f]{64}$/.test(f.sha256)||seen.has(f.path))throw Error('Invalid or duplicate ownership record');
   seen.add(f.path);
   const {path,st}=await ownedPath(root,f.path);if(st.size!==f.bytes||await digestFile(path)!==f.sha256)throw Error('Ownership digest mismatch');
   candidates.push({path:f.path,bytes:f.bytes,created_at:f.created_at});bytes+=f.bytes;
  }catch{rejected.push({path:typeof f?.path==='string'?f.path.slice(0,200):null,reason:'Unverified owned cache file'});}
 }
 return {mode:'DRY_RUN',deletion_supported:false,explicit_opt_in:explicitOptIn===true,bytes_needed:target,verified_candidate_bytes:bytes,candidates,rejected,notice:'No files deleted. Canonical/user files are never cleanup candidates.'};
}
export function validateMetrics(raw){
 if(!raw||!dateOk(raw.record_date)||!['total_hit_bytes','total_miss_bytes','total_requests'].every(k=>safeInt(raw[k]))||!number(raw.peak_speed_mbps))throw Error('Measured cumulative daily metrics unavailable');
 const m={record_date:raw.record_date,total_hit_bytes:raw.total_hit_bytes,total_miss_bytes:raw.total_miss_bytes,total_requests:raw.total_requests,peak_speed_mbps:raw.peak_speed_mbps};
 if(raw.services!==undefined){
  if(!Array.isArray(raw.services)||raw.services.length>100)throw Error('Invalid services data');
  m.services=raw.services.map(s=>{if(s&&typeof s.name==='string'&&/^[-A-Za-z0-9_. ]{1,80}$/.test(s.name)&&['RUNNING','STOPPED','DEGRADED','UNKNOWN'].includes(s.status))return {name:s.name,status:s.status};if(!s||typeof s.service!=='string'||!/^[-A-Za-z0-9_.]{1,80}$/.test(s.service)||!['total_hit_bytes','total_miss_bytes','total_requests'].every(k=>safeInt(s[k])))throw Error('Invalid service metrics');return {service:s.service,total_hit_bytes:s.total_hit_bytes,total_miss_bytes:s.total_miss_bytes,total_requests:s.total_requests};});
 }
 return m;
}
function observationFields(config,observation){
 const x={};
 for(const k of ['total_disk_gb','used_disk_gb'])if(!number(observation[k]))throw Error('Disk observation unavailable');
 if(observation.used_disk_gb>observation.total_disk_gb||!privateIPv4(observation.local_ip)||typeof observation.os_type!=='string'||!/^[-A-Za-z0-9_. ]{1,32}$/.test(observation.os_type))throw Error('Invalid local disk/network observation');
 Object.assign(x,{total_disk_gb:observation.total_disk_gb,used_disk_gb:observation.used_disk_gb,local_ip:observation.local_ip,local_dashboard_port:config.dashboard_port,os_type:observation.os_type});
 if(typeof observation.storage_path==='string')x.storage_path=observation.storage_path;
 if(observation.available_disks!==undefined&&observation.available_disks!==null)x.available_disks=validateAvailableDisks(observation.available_disks);
 return x;
}
function validRequestId(id){if(typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))throw Error('Invalid sync request ID');return id;}
export function buildSyncPayload(config,raw,observation,requestId=randomBytes(32).toString('hex')){
 return {request_id:validRequestId(requestId),...validateMetrics(raw),...observationFields(config,observation)};
}
export function buildTelemetryPayload(config,observation,recordDate=new Date().toISOString().slice(0,10),requestId=randomBytes(32).toString('hex')){
 if(!dateOk(recordDate))throw Error('Invalid heartbeat date');
 return {request_id:validRequestId(requestId),record_date:recordDate,telemetry_only:true,...observationFields(config,observation)};
}
export function normalizeLicense(response){
 if(!response||response.success!==true||typeof response.license_valid!=='boolean')throw Error('Unverified server response');
 if(!response.license_valid)return {license_valid:false,settings:null};
 const s=response.settings;
 if(!s||typeof s.is_paused!=='boolean'||typeof s.prefill_enabled!=='boolean'||(s.prefill_speed_limit_mbps!==null&&!number(s.prefill_speed_limit_mbps))||(s.auto_cleanup_percent!==null&&(!number(s.auto_cleanup_percent)||s.auto_cleanup_percent<=0||s.auto_cleanup_percent>=100))||!Array.isArray(s.service_rules))throw Error('Invalid license settings');
 if(![s.prefill_start_time,s.prefill_end_time].every(x=>x===null||typeof x==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(x)))throw Error('Invalid prefill window');
 // Store only known primitives. Service rules remain inert metadata: there is
 // no traffic cache, resolver, proxy, prefill or router command here.
 const selection=response.storage_selection;
 const storage_selection=selection&&selection.managed===false&&selection.applied_state==='UNVERIFIED'&&safeInt(selection.revision)&&Array.isArray(selection.desired_disk_ids)&&selection.desired_disk_ids.length<=32&&selection.desired_disk_ids.every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x))?{managed:false,applied_state:'UNVERIFIED',revision:selection.revision,desired_disk_ids:[...selection.desired_disk_ids]}:null;
 return {license_valid:true,storage_selection,settings:{is_paused:s.is_paused,prefill_enabled:s.prefill_enabled,prefill_start_time:s.prefill_start_time,prefill_end_time:s.prefill_end_time,prefill_speed_limit_mbps:s.prefill_speed_limit_mbps,auto_cleanup_percent:s.auto_cleanup_percent,service_rules:s.service_rules.filter(r=>r&&typeof r.id==='string'&&typeof r.pattern==='string'&&['CACHE','BYPASS','PREFILL'].includes(r.action)&&[0,1].includes(r.enabled)).map(r=>({id:r.id,pattern:r.pattern,action:r.action,enabled:r.enabled}))}};
}
export function licenseStatus(state,maxAge,now=Date.now()){
 const fresh=state&&state.license_valid===true&&Number.isFinite(Date.parse(state.verified_at))&&now-Date.parse(state.verified_at)>=0&&now-Date.parse(state.verified_at)<=maxAge;
 return {fresh:!!fresh,license_valid:fresh===true,traffic_mode:'BYPASS',acceleration_active:false,settings:fresh?state.settings:null,storage_selection:fresh?state.storage_selection??null:null};
}
async function atomicJSON(path,data){
 const temp=path+'.tmp-'+randomBytes(8).toString('hex');await writeFile(temp,JSON.stringify(data),{mode:0o600,flag:'wx'});await rename(temp,path);
}
// Read-only configured log adapter. Never parse arbitrary access logs or
// transmit URLs/client identifiers. Operator attests the selected daily log
// contains all requests since midnight (including rotation handling).
export async function readMetricFile(dataDir,config){
 const adapter=config.log_metrics;
 if(!adapter?.enabled)return readJSON(join(dataDir,'measured-metrics.json'),true);
 if(adapter.format!=='NGINX_CACHE_JSONL_V1'||adapter.complete_daily_log!==true)throw Error('Unverified cache log format or completeness.');
 const root=await safeRoot(adapter.approved_root),{path,st}=await ownedPath(root,adapter.relative_path);
 if(st.size>16*1024*1024)throw Error('Daily log exceeds bounded read; use measured exporter.');
 const content=await readFile(path,'utf8');
 // Do not ingest a file being modified/rotated. Retry on next heartbeat.
 const after=await lstat(path);if(after.size!==st.size||after.mtimeMs!==st.mtimeMs||await realpath(path)!==path)throw Error('Log changed during read.');
 const lines=content.split(/\r?\n/).filter(Boolean);if(!lines.length)throw Error('Measured cache log unavailable.');
 let day=null,hit=0,miss=0,requests=0,peak=0;
 for(const line of lines){
  let row;try{row=JSON.parse(line);}catch{throw Error('Unsupported log row');}
  if(!row||typeof row.timestamp!=='string'||!dateOk(row.timestamp.slice(0,10))||!Number.isFinite(Date.parse(row.timestamp))||!['HIT','MISS'].includes(row.cache_status)||!safeInt(row.body_bytes_sent)||!number(row.request_time)||row.request_time<=0)throw Error('Unsupported or incomplete measured log row');
  const record=row.timestamp.slice(0,10);if(day===null)day=record;if(day!==record)throw Error('Use a complete single-day log');
  if(row.cache_status==='HIT')hit+=row.body_bytes_sent;else miss+=row.body_bytes_sent;requests++;
  peak=Math.max(peak,row.body_bytes_sent*8/row.request_time/1e6);
  if(!safeInt(hit)||!safeInt(miss)||!safeInt(requests)||!number(peak))throw Error('Measured log counters overflow');
 }
 return validateMetrics({record_date:day,total_hit_bytes:hit,total_miss_bytes:miss,total_requests:requests,peak_speed_mbps:peak});
}
export async function detectLanIPv4({interfaces=networkInterfaces,preferredInterface=null,defaultInterface=null}={}){
 const entries=Object.entries(interfaces()).flatMap(([name,items])=>(items||[]).filter(n=>n&&n.family==='IPv4'&&!n.internal&&privateIPv4(n.address)).map(n=>({name,address:n.address})));
 if(preferredInterface){const selected=entries.filter(x=>x.name===preferredInterface);return selected.length===1?selected[0].address:null;}
 if(entries.length===1)return entries[0].address;
 let preferred=defaultInterface;
 if(!preferred&&process.platform==='linux'){try{const route=(await readFile('/proc/net/route','utf8')).split('\n').slice(1).map(x=>x.trim().split(/\s+/)).filter(x=>x[1]==='00000000'&&(parseInt(x[3],16)&1)).sort((a,b)=>Number(a[6])-Number(b[6]))[0];preferred=route?.[0];}catch{}}
 if(!preferred&&process.platform==='win32'){try{preferred=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"(Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | Select-Object -First 1 -ExpandProperty InterfaceAlias)"],{encoding:'utf8',windowsHide:true,timeout:5000}).trim();}catch{}}
 const selected=entries.filter(x=>x.name===preferred);return selected.length===1?selected[0].address:null;
}
const diskCache=new Map();
async function nativeInventory(c,{fresh=false}={}){
 const prior=diskCache.get(c.node_id),now=Date.now();if(!fresh&&prior&&now-prior.at<60000)return prior.disks;
 const disks=await scanAvailableDisks({nodeId:c.node_id});diskCache.set(c.node_id,{at:now,disks});return disks;
}
async function observations(c){
 const st=await statfs(await safeRoot(c.cache_root)),total=st.blocks*st.bsize,used=(st.blocks-st.bfree)*st.bsize;
 const local=await detectLanIPv4({preferredInterface:c.report_interface??null});
 if(!local)throw Error('Current LAN IPv4 could not be determined safely.');
 let os=process.platform==='win32'?'windows':process.platform;
 if(process.platform==='linux'){try{if(/^ID=(?:"ubuntu"|ubuntu)$/m.test(await readFile('/etc/os-release','utf8')))os='ubuntu';}catch{}}
 const available_disks=await nativeInventory(c);
 return {total_disk_gb:total/1e9,used_disk_gb:used/1e9,local_ip:local,os_type:os, ...(c.share_storage_path===true?{storage_path:c.cache_root}:{}),...(available_disks===null?{}:{available_disks})};
}
const pendingDigest=(config,payload)=>hash(JSON.stringify([config.node_id, payload]));
const pendingRecord=(config,payload,acknowledged=false)=>({payload,payload_digest:pendingDigest(config,payload),acknowledged});
export async function syncMeasured({config,token,dataDir,fetcher=fetch,observe=observations}){
 if(typeof token!=='string'||!token.trim()||/[\r\n]/.test(token))throw Error('License credential unavailable');
 const pendingPath=join(dataDir,'pending-sync.json'),statePath=join(dataDir,'license-state.json');
 let pending=await readJSON(pendingPath,true);
 const currentObservation=await observe(config);
 if(!pending||pending.acknowledged===true){
  let raw=null;try{raw=await readMetricFile(dataDir,config);}catch{/* Invalid measured source: telemetry only, no invented counters. */}
  const day=new Date().toISOString().slice(0,10),yesterday=new Date(Date.now()-86400000).toISOString().slice(0,10);
  let payload;
  if(raw){
   try{const measured=buildSyncPayload(config,raw,currentObservation),previous=await readJSON(join(dataDir,'last-sync.json'),true);
    if(![day,yesterday].includes(measured.record_date)||previous&&previous.record_date===measured.record_date&&['total_hit_bytes','total_miss_bytes','total_requests','peak_speed_mbps'].some(k=>measured[k]<previous[k]))throw Error('Unqualified cumulative sample');
    payload=measured;
   }catch{/* Invalid or nonmonotonic sample is withheld, not re-labelled as zero. */}
  }
  if(!payload)payload=buildTelemetryPayload(config,currentObservation,day);
  pending=pendingRecord(config,payload);await atomicJSON(pendingPath,pending);
 }
 // Persisted retry data is validated again before any external transmission.
 const p=pending?.payload;if(!p)throw Error('Pending sync data unavailable.');
 const savedObservation={total_disk_gb:p.total_disk_gb,used_disk_gb:p.used_disk_gb,local_ip:p.local_ip,os_type:p.os_type,...(typeof p.storage_path==='string'?{storage_path:p.storage_path}:{}),...(p.available_disks!==undefined?{available_disks:p.available_disks}:{})};
 const expected=p.telemetry_only===true?buildTelemetryPayload(config,savedObservation,p.record_date,p.request_id):buildSyncPayload(config,p,savedObservation,p.request_id);
 if(JSON.stringify(expected)!==JSON.stringify(p)||pending.payload_digest!==pendingDigest(config,p))throw Error('Pending sync payload integrity mismatch');
 // Address changed after an ambiguous transmission: create a new cumulative
 // snapshot/request ID rather than sending a stale address. Counters remain
 // cumulative (server never adds the entire snapshot twice).
 const today=new Date().toISOString().slice(0,10),previousDay=new Date(Date.now()-86400000).toISOString().slice(0,10);
 if(![today,previousDay].includes(p.record_date)){pending=pendingRecord(config,buildTelemetryPayload(config,currentObservation,today));await atomicJSON(pendingPath,pending);}
 else if(p.local_ip!==currentObservation.local_ip){pending=pendingRecord(config,p.telemetry_only===true?buildTelemetryPayload(config,currentObservation,today):buildSyncPayload(config,p,currentObservation));await atomicJSON(pendingPath,pending);}
 async function sendPending(){return fetcher(new URL('/api/cache/sync',config.erp_origin),{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(pending.payload)});}
 async function boundedResponse(r){const reader=r.body?.getReader();if(!reader)throw Error('ERP response unavailable');let chunks=[],len=0;for(;;){const part=await reader.read();if(part.done)break;len+=part.value.length;if(len>limit){await reader.cancel();throw Error('ERP response too large');}chunks.push(Buffer.from(part.value));}return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
 let response=await sendPending();
 // The exact documented optional-schema hold guarantees no heartbeat write.
 // Rebuild a separate base snapshot only in that case; never blindly retry
 // a network failure or a possibly accepted request as another ID.
 if(response.status===503&&pending.payload.available_disks!==undefined){
  let error=null;try{error=await boundedResponse(response);}catch{}
  if(error?.success===false&&error?.error==='Storage inventory schema not installed; retry base heartbeat without optional inventory'){
   const snapshot=pending.payload,baseObservation={total_disk_gb:snapshot.total_disk_gb,used_disk_gb:snapshot.used_disk_gb,local_ip:snapshot.local_ip,os_type:snapshot.os_type,...(typeof snapshot.storage_path==='string'?{storage_path:snapshot.storage_path}:{})};
   pending=pendingRecord(config,snapshot.telemetry_only===true?buildTelemetryPayload(config,baseObservation,snapshot.record_date):buildSyncPayload(config,snapshot,baseObservation));
   await atomicJSON(pendingPath,pending);response=await sendPending();
  }
 }
 if(!response.ok){if(response.status===401||response.status===403)await atomicJSON(statePath,{license_valid:false,settings:null,verified_at:nowIso()});throw Error('ERP sync unavailable');}
 const responseData=await boundedResponse(response);
 if(pending.payload.telemetry_only===true&&responseData.telemetry_only!==true)throw Error('Telemetry-only acknowledgement unavailable');
 const verified=normalizeLicense(responseData);
 await atomicJSON(statePath,{...verified,verified_at:nowIso()});
 if(pending.payload.telemetry_only!==true)await atomicJSON(join(dataDir,'last-sync.json'),pending.payload);
 await atomicJSON(pendingPath,pendingRecord(config,pending.payload,true));
 return {...licenseStatus({...verified,verified_at:nowIso()},config.license_max_age_ms),telemetry_only:pending.payload.telemetry_only===true};
}
const escape=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
export async function makeDashboard({config,token,password,dataDir,fetcher=fetch,observe=observations,scanDisks=observe===observations?nativeInventory:async()=>null}){
 const cfg=validateConfig(config),csrf=randomBytes(32).toString('hex'),tls=cfg.lan_opt_in===true;
 const template=await readFile(new URL('./public/index.html',import.meta.url),'utf8');
 const desiredPath=join(dataDir,'desired-disks.json');
 async function localStorage({fresh=false}={}){
  let inventory=null;try{const rows=await scanDisks(cfg,{fresh});if(rows!==null&&rows!==undefined)inventory=validateAvailableDisks(rows);}catch{}
  const desired=await readJSON(desiredPath,true);
  const ids=Array.isArray(desired?.disk_ids)?desired.disk_ids.filter(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)).slice(0,32):[];
  const license=licenseStatus(await readJSON(join(dataDir,'license-state.json'),true),cfg.license_max_age_ms);
  return {available_disks:inventory,desired_disk_ids:ids,desired_saved_at:desired?.saved_at??null,unavailable_desired_ids:inventory===null?null:ids.filter(id=>!inventory.some(d=>d.disk_id===id&&d.selectable)),server_storage_selection:license.storage_selection,storage_root:cfg.cache_root,applied:false,status:desired?'PLANNED_NOT_APPLIED':'NO_DESIRED_SELECTION'};
 }
 function disksHtml(storage,csrfToken){
  const info='<p><strong>Planned selection only / শুধু পরিকল্পিত নির্বাচন</strong><br>Current storage root: '+escape(storage.storage_root)+'<br>Applied: NO; no engine reload, migration, deletion or drive selection changes.</p>';
  if(storage.available_disks===null)return info+'<p>Disk discovery unavailable / ডিস্কের তথ্য পাওয়া যায়নি</p>';
  if(!storage.available_disks.length)return info+'<p>No eligible local volumes observed.</p>';
  return info+(storage.unavailable_desired_ids?.length?'<p>Some saved desired IDs are now unavailable.</p>':'')+(storage.server_storage_selection?'<p>ERP desired selection: '+storage.server_storage_selection.desired_disk_ids.length+' disk(s); pending/unverified, not applied.</p>':'')+'<form method="post" action="/disk-selection"><input type="hidden" name="csrf" value="'+csrfToken+'">'+storage.available_disks.map(d=>'<label class="disk-choice"><input type="checkbox" name="disk_id" value="'+escape(d.disk_id)+'"'+(storage.desired_disk_ids.includes(d.disk_id)?' checked':'')+(d.selectable?'':' disabled')+'> '+escape(d.label)+' · '+escape(d.mount_path)+' · '+escape(d.disk_type)+' · '+(d.free_bytes/1e9).toFixed(2)+' GB free / '+(d.total_bytes/1e9).toFixed(2)+' GB'+(d.is_system?' (system – not selectable)':!d.selectable?' (unverified – not selectable)':'')+'</label>').join('')+'<button>Save desired disks / নির্বাচিত ডিস্ক সংরক্ষণ</button></form>';
 }
 const html=(status,csrfToken,storage)=>template.replaceAll('{{CSRF}}',csrfToken).replace('{{STATUS}}',escape(JSON.stringify(status,null,2))).replace('{{DISKS}}',disksHtml(storage,csrfToken));
 const host=cfg.dashboard_host.includes(':')?'['+cfg.dashboard_host+']':cfg.dashboard_host;
 const expectedHost=host+':'+cfg.dashboard_port,origin=(tls?'https':'http')+'://'+expectedHost;
 let busy=false,lastNotice=null;
 const handler=async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
  const send=(status,body,type='text/plain; charset=utf-8')=>{res.statusCode=status;res.setHeader('Content-Type',type);res.end(body);};
  try{
   const ip=(req.socket.remoteAddress||'').replace(/^::ffff:/,'');
   if(req.headers.host!==expectedHost||(!tls&&ip!=='127.0.0.1'&&ip!=='::1')||(tls&&!matchesPrivateSubnet(ip,cfg.lan_allowed_cidr)))return send(403,'Local network only.');
   const auth=req.headers.authorization;
   if(typeof auth!=='string'||!auth.startsWith('Basic ')||!eq(Buffer.from(auth.slice(6),'base64').toString('utf8'),'owner:'+password)){res.setHeader('WWW-Authenticate','Basic realm="Local Cache Agent", charset="UTF-8"');return send(401,'Owner authentication required.');}
   if(req.method==='GET'&&req.url==='/api/local-stats')return send(200,JSON.stringify(await localStorage()),'application/json; charset=utf-8');
   if(req.method==='GET'&&req.url==='/'){
    const state=await readJSON(join(dataDir,'license-state.json'),true);
    let measurements=null;try{const raw=await readMetricFile(dataDir,cfg);if(raw)measurements=validateMetrics(raw);}catch{}
    const storage=await localStorage();
    return send(200,html({license:licenseStatus(state,cfg.license_max_age_ms),measured_metrics:measurements,last_notice:lastNotice},csrf,storage),'text/html; charset=utf-8');
   }
   if(req.method!=='POST'||!['/sync','/cleanup-preview','/disk-selection'].includes(req.url))return send(404,'Not found.');
   if(req.headers.origin!==origin||!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded'))return send(403,'Same-origin request required.');
   let body='';for await(const chunk of req){body+=chunk;if(body.length>4096)return send(413,'Too large.');}
   const params=new URLSearchParams(body);if(params.getAll('csrf').length!==1||!eq(params.get('csrf')||'',csrf))return send(403,'CSRF check failed.');
   if(busy)return send(409,'Already processing.');busy=true;
   try{
    if(req.url==='/sync'){const result=await syncMeasured({config:cfg,token,dataDir,fetcher,observe});lastNotice=result.telemetry_only?'Device heartbeat complete (no measured cache counters); traffic remains BYPASS.':'Measured sync complete; traffic remains BYPASS.';}
    else if(req.url==='/disk-selection'){
     if([...params.keys()].some(k=>k!=='csrf'&&k!=='disk_id'))return send(400,'Only current disk IDs accepted.');
     const selected=params.getAll('disk_id');if(selected.length>32||new Set(selected).size!==selected.length||selected.some(id=>!/^[a-f0-9]{64}$/.test(id)))return send(400,'Invalid disk selection.');
     const current=await localStorage({fresh:true});
     if(current.available_disks===null||selected.some(id=>!current.available_disks.some(d=>d.disk_id===id&&d.selectable&&!d.is_system)))return send(409,'Disk is unavailable or not selectable.');
     await atomicJSON(desiredPath,{disk_ids:selected,saved_at:nowIso(),status:'PLANNED_NOT_APPLIED'});lastNotice='Desired disks saved locally; storage root and traffic remain unchanged.';
    }
    else {
     const state=await readJSON(join(dataDir,'license-state.json'),true),license=licenseStatus(state,cfg.license_max_age_ms);
     if(!license.fresh||license.settings.auto_cleanup_percent===null)throw Error('Verified current cleanup policy required');
     const manifest=await readJSON(join(dataDir,'owned-manifest.json'),true);if(!manifest)throw Error('No trusted owned manifest');
     const observed=await observe(cfg);const preview=await cleanupPreview(cfg.cache_root,manifest,license.settings.auto_cleanup_percent,observed.used_disk_gb*1e9,observed.total_disk_gb*1e9,cfg.cleanup_opt_in===true);
     lastNotice=preview;
    }
   }catch{lastNotice='Operation held: unavailable or unverified local data. No traffic acceleration or deletion occurred.';}
   finally{busy=false;}
   res.statusCode=303;res.setHeader('Location','/');res.end();
  }catch{return send(503,'Local data unavailable.');}
 };
 const server=tls?httpsServer({key:await readFile(cfg.tls_key_file),cert:await readFile(cfg.tls_cert_file)},handler):httpServer(handler);
 server.runHeartbeat=async()=>{if(busy)return;busy=true;try{const result=await syncMeasured({config:cfg,token,dataDir,fetcher,observe});lastNotice=result.telemetry_only?'Device heartbeat complete (no measured cache counters); traffic remains BYPASS.':'Measured heartbeat complete; traffic remains BYPASS.';}catch{lastNotice='Heartbeat held: measured data or ERP response unavailable. No traffic changes.';}finally{busy=false;}};
 return server;
}
async function main(){
 // Installation config and write-only secrets are inherited from restricted,
 // installer-owned private directory. No secret is accepted as argv.
 const dir=process.env.JUPITER_CACHE_AGENT_DATA;
 if(!dir||!isAbsolute(dir))throw Error('Set the private installer data directory.');
 const dataDir=await safeRoot(dir),config=validateConfig(await readJSON(join(dataDir,'config.json')));
 const cacheRoot=await safeRoot(config.cache_root);
 if(cacheRoot===dataDir||within(cacheRoot,dataDir)||within(dataDir,cacheRoot))throw Error('Separate cache and secret directories required.');
 if(process.platform==='win32'){
  // Read-only local ACL verification. Only directory paths (not secrets) are
  // passed via env. No elevated operation or permission setting is invoked.
  const script=`$ErrorActionPreference='Stop';$root=$env:JUPITER_CACHE_AGENT_DATA;$cache=$env:JUPITER_CACHE_ACL_CHECK_ROOT;$allow=@([Security.Principal.WindowsIdentity]::GetCurrent().User.Value,'S-1-5-18','S-1-5-32-544');foreach($p in @($root,$cache,(Join-Path $root 'config.json'),(Join-Path $root 'erp-token.secret'),(Join-Path $root 'dashboard-password.secret'))){$i=Get-Item -LiteralPath $p -Force;if($i.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'reparse'};$a=Get-Acl -LiteralPath $p;if($i.PSIsContainer -and -not $a.AreAccessRulesProtected){throw 'inheritance'};foreach($r in $a.Access){if($r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin $allow){throw 'ACL'}}}`;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,JUPITER_CACHE_AGENT_DATA:dataDir,JUPITER_CACHE_ACL_CHECK_ROOT:cacheRoot},stdio:'ignore',timeout:10000,windowsHide:true});
 }
 const readSecret=async name=>{const path=join(dataDir,name),st=await lstat(path);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>8192||await realpath(path)!==path)throw Error('Unsafe secret storage');return (await readFile(path,'utf8')).trim();};
 if(process.platform==='linux'){
  if(process.getuid()===0)throw Error('Do not run this agent as root.');
  for(const p of [dataDir,cacheRoot,join(dataDir,'config.json'),join(dataDir,'erp-token.secret'),join(dataDir,'dashboard-password.secret')]){
   const st=await lstat(p);if(st.uid!==process.getuid()||st.mode&0o077||st.isSymbolicLink())throw Error('Private non-root ownership and permissions required.');
  }
  if(typeof config.mount_target!=='string'||config.mount_target==='/'||!within(config.mount_target,cacheRoot))throw Error('Owner-confirmed dedicated mount required.');
  const actual=execFileSync('findmnt',['-n','-o','TARGET','--target',cacheRoot],{encoding:'utf8',timeout:10000}).trim();
  if(actual!==config.mount_target)throw Error('Dedicated mount is unavailable.');
 }
 const token=await readSecret('erp-token.secret'),password=await readSecret('dashboard-password.secret');
 if(!token||password.length<20)throw Error('Secret storage incomplete.');
 const server=await makeDashboard({config,token,password,dataDir});
 server.listen(config.dashboard_port,config.dashboard_host,()=>{console.log('Local authenticated Cache Agent started (BYPASS; no caching engine).');void server.runHeartbeat();const timer=setInterval(()=>void server.runHeartbeat(),config.heartbeat_interval_ms);timer.unref();server.on('close',()=>clearInterval(timer));});
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error('Cache Agent startup held. Check private local configuration.');process.exitCode=1;});
