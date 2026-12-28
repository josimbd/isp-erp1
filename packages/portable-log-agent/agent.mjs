// Node.js >=22, built-ins only. Stage 5B-1 draft.
// Raw syslog is not proof of subscriber attribution. Restrict router access at firewall.
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {gzipSync,gunzipSync} from 'node:zlib';
import {randomUUID} from 'node:crypto';
import {parseArgs,promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {selectDataDirectory,diskInfo,selectedStorageEvidence,admitsWrite} from './disk-policy.mjs';
import {verifyStandaloneLicense} from './standalone-license.mjs';
import {openPanel} from './control-panel.mjs';
import {CriticalAlerts} from './critical-alerts.mjs';
import {loadAlertTransports} from './alert-transports.mjs';
import {openRouterStore} from './standalone-store.mjs';
import {openHostSync} from './cloud-sync.mjs';
import {remoteForensicClient} from './forensics.mjs';
import {archiveOffload,markOwnChunk,ownsChunk} from './archive-offload.mjs';
const {values:opts}=parseArgs({options:{url:{type:'string'},token:{type:'string'},id:{type:'string'},search:{type:'string'}},strict:true});
const mode=process.env.LOG_MODE||'erp';
if(!['erp','standalone'].includes(mode))throw Error('Unsupported collector mode');
const standalone=mode==='standalone';
const license=standalone?await verifyStandaloneLicense(process.env.LOG_LICENSE_PUBLIC_KEY_FILE,process.env.LOG_LICENSE_FILE):null;
const dir=await selectDataDirectory(process.env.LOG_DATA_DIR,process.env.LOG_AUTO_DISK==='1',standalone?license.licenseId:opts.id||process.env.LOG_SERVER_ID);
const alerts=new CriticalAlerts();
const transports=await loadAlertTransports(process.env.LOG_ALERT_PROFILES_FILE);
function observeAlert(key,condition,label){const event=alerts.observe(key,condition,label);if(event)void transports.send(event).catch(()=>console.error('Alert dispatch unavailable'));}
const lastSeen=new Map(),admittedAt=new Map();
const expectedInterval=Number(process.env.LOG_EXPECTED_ROUTER_INTERVAL_SECONDS||0);
if(!Number.isInteger(expectedInterval)||expectedInterval<0||expectedInterval>86400)throw Error('Invalid router expected interval');
const startedAt=Date.now();
const token=opts.token||process.env.ERP_PAIRING_TOKEN||process.env.LOG_PAIRING_TOKEN;
const id=opts.id||process.env.LOG_SERVER_ID;
const endpoint=standalone?null:new URL('/api/dnsb-collectors',opts.url||process.env.ERP_LOG_URL);
if(endpoint&&(endpoint.protocol!=='https:'||endpoint.username||endpoint.password||!id||!/^[a-f0-9]{64}$/.test(token||'')))throw Error('Trusted HTTPS ERP URL, server ID and pairing token required');
endpoint?.searchParams.set('suite','logs');endpoint?.searchParams.set('op','heartbeat');
const allow=new Set((process.env.LOG_ALLOWED_SOURCE_IPS||'').split(',').map(x=>x.trim()).filter(Boolean));
if([...allow].some(x=>net.isIP(x)!==4)||(!standalone&&!allow.size))throw Error('Explicit authorized router IPv4 addresses required');
const routerStore=standalone?await openRouterStore(dir,allow,expectedInterval):null;
function refreshRouters(){
 if(!routerStore)return;
 const next=new Set(routerStore.snapshot().routers.filter(r=>r.enabled).map(r=>r.source));
 for(const source of allow)if(!next.has(source)){observeAlert('router-silent:'+source,false,'');lastSeen.delete(source);admittedAt.delete(source);}
 for(const source of next)if(!admittedAt.has(source))admittedAt.set(source,Date.now());
 allow.clear();for(const source of next)allow.add(source);
}
refreshRouters();
let localStopped=false,lastHeartbeat=null,received=0,panel=null,hostSync=null,telemetry=null,telemetryBusy=false;
async function readOnlyTelemetry(){
 if(!process.env.LOG_READONLY_TELEMETRY_CONFIG||telemetryBusy||stopped)return;
 telemetryBusy=true;
 try{
  const file=fileURLToPath(new URL('./read-only-telemetry.py',import.meta.url));
  const {stdout}=await promisify(execFile)(process.platform==='win32'?'python.exe':'python3',['-I','-B',file,process.env.LOG_READONLY_TELEMETRY_CONFIG],{timeout:45000,maxBuffer:65536});
  const rows=JSON.parse(stdout);if(!Array.isArray(rows)||rows.length>16)throw Error('Invalid probe result');
  telemetry={at:new Date().toISOString(),rows};
  observeAlert('telemetry-failed',rows.some(r=>r.status==='unavailable'),'One or more configured read-only telemetry probes unavailable');
 }catch{telemetry=null;observeAlert('telemetry-failed',true,'Read-only telemetry unavailable');}finally{telemetryBusy=false;}
}
let cfg=null,udp=null,tcp=null,clients=new Set(),pending=[],size=0,dropped=0,paused=true,busy=false,configuring=false,stopped=false;
const batchLimit=512*1024,recordLimit=8192;
const integer=(x,a,b)=>Number.isSafeInteger(x)&&x>=a&&x<=b;
function config(c,s,policy){
 if(!c||!s||!integer(c.config_version,1,2147483647)||net.isIP(c.listen_bind_ip)!==4||!integer(c.syslog_port,1,65535)||!integer(c.max_storage_gb,1,100000)||!integer(c.retention_days,1,3650)||!integer(s.max_local_log_gb,1,100000)||!integer(s.retention_days,1,3650)||![0,1].includes(s.local_btrc_disk_log_enabled)||![0,1].includes(s.log_module_enabled)||![0,1].includes(s.auto_purge_enabled))throw Error('Invalid ERP configuration');
 const modes=['legacy','inherit','preset','custom','lifetime'];
 if(policy&&(!modes.includes(policy.retention_mode)||!integer(policy.disk_threshold_percent,50,95)||!integer(policy.retention_days,1,3650)))throw Error('Invalid archive policy');
 return {threshold:safeRetention?Math.min(90,policy?.disk_threshold_percent??90):policy?.disk_threshold_percent??90,version:c.config_version,bind:c.listen_bind_ip,port:c.syslog_port,cap:Math.min(c.max_storage_gb,s.max_local_log_gb)*1e9,days:policy?.retention_mode==="lifetime"?null:policy?.retention_days??Math.min(c.retention_days,s.retention_days),enabled:s.log_module_enabled===1&&s.local_btrc_disk_log_enabled===1,purge:s.auto_purge_enabled===1};
}
function receive(raw,source){
 if(!allow.has(source))return;
 lastSeen.set(source,Date.now());
 if(paused||localStopped||!cfg?.enabled||license&&Date.now()>=license.expiresAt){dropped++;return;}
 received++;
 if(raw.length>recordLimit){dropped++;return;}
 const line=JSON.stringify({received_at:new Date().toISOString(),source_ip:source,raw:raw.toString('utf8')});
 const n=Buffer.byteLength(line)+1;
 if(size+n>batchLimit){dropped++;return;}pending.push(line);size+=n;
}
async function close(){
 for(const c of clients)c.destroy();clients.clear();
 if(udp){try{udp.close()}catch{}udp=null;}
 if(tcp){await new Promise(resolve=>tcp.close(resolve));tcp=null;}
}
async function listen(c){
 const u=dgram.createSocket('udp4'),t=net.createServer(sock=>{
  const source=sock.remoteAddress;
  if(!allow.has(source)||clients.size>=64){sock.destroy();return;}
  clients.add(sock);sock.setTimeout(60000,()=>sock.destroy());sock.on('error',()=>{});sock.on('close',()=>clients.delete(sock));
  let buf=Buffer.alloc(0);
  sock.on('data',chunk=>{
   if(buf.length+chunk.length>batchLimit){sock.destroy();dropped++;return;}
   buf=Buffer.concat([buf,chunk]);let n;
   while((n=buf.indexOf(10))>=0){receive(buf.subarray(0,n),source);buf=buf.subarray(n+1);}
   if(buf.length>recordLimit){sock.destroy();dropped++;}
  });
 });
 try{
  await new Promise((resolve,reject)=>{u.once('error',reject);u.bind(c.port,c.bind,()=>{u.removeListener('error',reject);resolve();});});
  await new Promise((resolve,reject)=>{t.once('error',reject);t.listen(c.port,c.bind,()=>{t.removeListener('error',reject);resolve();});});
 }catch(e){try{u.close()}catch{}try{t.close()}catch{}throw e;}
 u.on('error',()=>{paused=true});t.on('error',()=>{paused=true});u.on('message',(m,r)=>receive(m,r.address));udp=u;tcp=t;
}
async function segments(){
 const list=[];
 for(const name of await fs.readdir(dir)){
  if(!/^log-\d{4}-\d\d-\d\d-\d{13}-[a-f0-9-]{36}\.jsonl\.gz$/.test(name))continue;
  const file=path.join(dir,name),stat=await fs.lstat(file).catch(error=>{if(error.code!=="ENOENT")throw error});
  if(stat?.isFile()&&!stat.isSymbolicLink())list.push({file,bytes:stat.size,at:Number(name.slice(15,28))});
 }
 return list.sort((a,b)=>a.at-b.at||a.file.localeCompare(b.file));
}
async function disk(){
 const d=await fs.statfs(dir,{bigint:true});return {free:Number(d.bavail*d.bsize),total:Number(d.blocks*d.bsize)};
}
async function reserve(extra){
 const list=await segments();
 let volume=await disk(),used=list.reduce((n,f)=>n+f.bytes,0);
 if(!Number.isFinite(volume.total)||volume.total<=0||!Number.isFinite(volume.free))return false;
 const headroom=Math.max(64*1024*1024,Math.min(1024**3,volume.total*.05));
 const water=(100-cfg.threshold)/100;
 const pressure=v=>v.free-extra<=Math.max(headroom,v.total*water);
 // Reclaim down to two percentage points below the high-water mark so the next
 // small write does not start a fresh rotation. Use measured free space after unlink.
 const rotating=pressure(volume);
 const needSpace=v=>rotating&&v.free-extra<=Math.max(headroom,v.total*Math.min(1,water+.02));
 const cutoff=cfg.days===null?null:Date.now()-cfg.days*86400000;
 for(const file of list){
  const expired=cfg.purge&&cutoff!==null&&file.at<cutoff;
  const overCap=used+extra>cfg.cap;
  if(!expired&&!needSpace(volume)&&!overCap)break;
  try{await fs.unlink(file.file)}catch(error){if(error.code!=="ENOENT")throw error}
  used-=file.bytes;
  volume=await disk();
  if(!Number.isFinite(volume.total)||volume.total<=0||!Number.isFinite(volume.free))return false;
 }
 return used+extra<=cfg.cap&&!pressure(volume);
}
let flushWork=null;
async function preserveReserve(extra){
 const list=await segments(),volume=await diskInfo(dir);
 const used=list.reduce((n,f)=>n+f.bytes,0);
 // Evidence-preservation rule: no chunk is auto-pruned before an independently
 // verified archive receipt. Until that protocol is admitted, pause at capacity.
 // This deliberately fails closed rather than erasing required BTRC evidence.
 const safe=used+extra<=cfg.cap&&admitsWrite(volume,extra,cfg.threshold);
 observeAlert('disk-capacity',!safe,'Storage capacity guard: collection paused; no unverified evidence deleted');
 return safe;
}
const safeRetention=standalone||process.env.LOG_PRESERVE_UNVERIFIED==='1';
const offload=!standalone&&safeRetention&&process.env.LOG_ARCHIVE_OFFLOAD_ENABLED==='1'?archiveOffload({endpoint,token,node:id,prune:process.env.LOG_ARCHIVE_PRUNE_ENABLED==='1'}):null;
// A bounded cursor advances past verified chunks without retaining one path
// per file. Under pressure always re-read the oldest before explicit pruning.
let archiveBusy=false,archiveCursor=null,retryAfter=0,retryDelay=0;
async function offloadOldest(){
 if(!offload||archiveBusy||!cfg?.enabled||stopped||Date.now()<retryAfter)return;
 archiveBusy=true;
 try{
  const list=await segments(),volume=await diskInfo(dir),used=list.reduce((n,f)=>n+f.bytes,0);
  const pressure=used+batchLimit>cfg.cap||!admitsWrite(volume,batchLimit,cfg.threshold);
  const prune=pressure&&process.env.LOG_ARCHIVE_PRUNE_ENABLED==='1';
  for(const f of list){
   if(!prune&&archiveCursor&&(f.at<archiveCursor.at||f.at===archiveCursor.at&&f.file.localeCompare(archiveCursor.file)<=0))continue;
   const marker=await fs.lstat(f.file+'.owner.json').catch(error=>{if(error.code!=='ENOENT')throw error;});
   if(!marker?.isFile()||marker.isSymbolicLink()||!await ownsChunk(f.file,endpoint,id))continue;
   if(!await offload.reconcile(f.file,{pressure}))throw Error('Unverified archive');
   if(!prune)archiveCursor=f;
   retryDelay=retryAfter=0;
   observeAlert('archive-offload',false,'');
   break;
  }
 }catch{
  retryDelay=Math.min(300000,retryDelay?retryDelay*2:30000);
  retryAfter=Date.now()+retryDelay;
  observeAlert('archive-offload',true,'Archive verification pending; local evidence retained');
 }finally{archiveBusy=false;}
}
const checkCapacity=extra=>safeRetention?preserveReserve(extra):reserve(extra);
function flush(){
 if(!flushWork)flushWork=writeBatch().finally(()=>{flushWork=null});
 return flushWork;
}
async function writeBatch(){
 if(!cfg)return;
 try{
  if(!cfg.enabled){dropped+=pending.length;pending=[];size=0;return;}
  if(!pending.length){const room=await checkCapacity(0);if(!configuring)paused=localStopped||!room||!udp||!tcp||!!(license&&Date.now()>=license.expiresAt);return;}
  const batch=pending;pending=[];size=0;
  const data=gzipSync(batch.join('\n')+'\n',{level:3});
  if(!await checkCapacity(data.length)){dropped+=batch.length;paused=true;return;}
  const date=new Date(),name=path.join(dir,'log-'+date.toISOString().slice(0,10)+'-'+date.getTime()+'-'+randomUUID()+'.jsonl.gz');
  try{await fs.writeFile(name+'.tmp',data,{mode:0o600,flag:'wx'});if(safeRetention&&!await preserveReserve(0)) {paused=true;throw Error('Disk capacity changed during write');}await fs.rename(name+'.tmp',name);if(offload||remoteForensics)await markOwnChunk(name,data,endpoint,id).catch(()=>observeAlert('archive-marker',true,'Archive ownership marker unavailable; local evidence retained'));}catch(e){await fs.unlink(name+'.tmp').catch(()=>{});dropped+=batch.length;throw e;}
 }catch{paused=true;console.error('Log storage unavailable');}
}
async function apply(next){
 if(configuring)throw Error('Receiver transition in progress');
 if(cfg&&next.version<cfg.version)throw Error('Stale configuration');
 const changed=!cfg||cfg.bind!==next.bind||cfg.port!==next.port||cfg.enabled!==next.enabled||next.enabled&&(!udp||!tcp);
 configuring=true;paused=true;
 try{
  if(flushWork)await flushWork;
  if(changed){
   if(next.enabled)await flush();else{dropped+=pending.length;pending=[];size=0;}
   await close();if(next.enabled&&!localStopped)await listen(next);
  }
  cfg=next;paused=localStopped||!cfg.enabled||!await checkCapacity(0);
 }finally{configuring=false;}
}
async function controlReceiver(action){
 if(!['start','stop','restart'].includes(action)||!cfg||configuring||stopped)return false;
 if(license&&Date.now()>=license.expiresAt)return false;
 if(action!=='stop'&&!cfg.enabled)return false;
 configuring=true;paused=true;
 try{
  await flush();await close();localStopped=action==='stop';paused=true;
  if(!localStopped){await listen(cfg);paused=!await checkCapacity(0);}
  return action==='stop'||!paused;
 }finally{configuring=false;}
}
// Literal field-token search, not a vendor-specific parser or verified NAT join.
// No user-supplied regular expressions, paths or arbitrary remote commands.
let searching=false;
async function search(q,remote=false){if(searching)throw Error("Another search is in progress");searching=true;try{return await searchRaw(q,remote);}finally{searching=false;}}
async function searchRaw(q,remote=false){
 const from=Date.parse(q.from),to=Date.parse(q.to);
 if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from||to-from>86400000)throw Error('Search window must be <=24 hours');
 const terms=[];
 if(q.ip!=null){if(!net.isIP(q.ip))throw Error('Invalid IP');terms.push(String(q.ip));}
 if(q.port!=null){if(!integer(q.port,1,65535))throw Error('Invalid port');terms.push(String(q.port));}
 if(q.mac!=null){if(typeof q.mac!=='string'||!/^(?:[a-f0-9]{2}[:-]){5}[a-f0-9]{2}$/i.test(q.mac))throw Error('Invalid MAC');terms.push(q.mac.toLowerCase());}
 if(q.pppoe!=null){if(typeof q.pppoe!=='string'||!q.pppoe.length||q.pppoe.length>128||/[\s\x00-\x1f]/.test(q.pppoe))throw Error('Invalid PPPoE');terms.push(q.pppoe);}
 if(!terms.length)throw Error('At least one filter required');
 const rows=[];let scanned=0,resultBytes=0;
 for(const f of (await segments()).reverse()){
  if(f.at<from)break;if(f.at>to+60000)continue;
  if(++scanned>128)return {rows,truncated:true,source:'raw_syslog'};
  if(remote&&!await ownsChunk(f.file,endpoint,id))continue;
  const handle=await fs.open(f.file,'r').catch(error=>{if(error.code!=='ENOENT')throw error;});
  if(!handle)continue;
  let compressed;
  try{const st=await handle.stat();if(!st.isFile()||st.size>batchLimit+65536)continue;const bytes=Buffer.alloc(batchLimit+65537);const {bytesRead}=await handle.read(bytes,0,bytes.length,0);if(bytesRead>batchLimit+65536)continue;compressed=bytes.subarray(0,bytesRead);}finally{await handle.close();}
  if(!compressed?.length||remote&&!await ownsChunk(f.file,endpoint,id,compressed))continue;
  const raw=gunzipSync(compressed,{maxOutputLength:batchLimit*2}).toString('utf8');
  for(const line of raw.split('\n')){
   if(!line)continue;let row;try{row=JSON.parse(line);}catch{continue;}
   if(!row||typeof row.raw!=='string'||Buffer.byteLength(row.raw)>recordLimit||typeof row.source_ip!=='string'||net.isIP(row.source_ip)!==4||typeof row.received_at!=='string')continue;
   const at=Date.parse(row.received_at);if(!Number.isFinite(at))continue;const clean={received_at:row.received_at,source_ip:row.source_ip,raw:row.raw};
   const tokens=row.raw.toLowerCase().split(/[\s,;=()[\]{}"<>]+/).flatMap(x=>[x,...(x.includes(':')&&!/^(?:[a-f0-9]{2}:){5}[a-f0-9]{2}$/i.test(x)?x.split(':'):[])]);
   if((standalone||allow.has(row.source_ip))&&at>=from&&at<to&&terms.every(t=>tokens.includes(t.toLowerCase()))){const bytes=Buffer.byteLength(JSON.stringify(clean));if(resultBytes+bytes>48000)return {rows,truncated:true,source:'raw_syslog'};resultBytes+=bytes;rows.push(clean);if(rows.length>=100)return {rows,truncated:true,source:'raw_syslog'};}
  }
 }
 return {rows,truncated:false,source:'raw_syslog'};
}
async function heartbeat(){
 if(busy||stopped)return;busy=true;
 try{
  const d=await disk();let ips=[];
  try{ips=Object.values(os.networkInterfaces()).flat().filter(x=>x&&x.family==='IPv4'&&!x.internal).map(x=>x.address);}catch{/* Sandboxed hosts may deny interface enumeration; report unknown, not a fabricated IP. */}
  const publicIP=process.env.LOG_PUBLIC_IP||null;if(publicIP&&net.isIP(publicIP)!==4)throw Error('Invalid public IP');
  const r=await fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({id,archive_policy_version:2,applied_config_version:cfg?.version||0,detected_lan_ip:ips[0]||null,detected_public_ip:publicIP,status:paused&&cfg?.enabled?'degraded':'online',disk_used_bytes:d.total-d.free,disk_total_bytes:d.total,dropped_records:dropped})});
  if(!r.ok){await r.body?.cancel().catch(()=>{});if(r.status===401||r.status===403){lastHeartbeat=null;paused=true;cfg=null;await close();}throw Error('Heartbeat rejected');}
  const data=await r.json();if(data.success!==true)throw Error('Invalid heartbeat');
  await apply(config(data.desired_config,data.settings,data.archive_policy));lastHeartbeat=Date.now();observeAlert('cloud-heartbeat',false,'');
  // Searches run only on the separately enabled, authenticated job channel.
 }catch{observeAlert('cloud-heartbeat',Date.now()-(lastHeartbeat??startedAt)>90000,'ERP heartbeat missed');}finally{busy=false;}
}
if(opts.search){console.log(JSON.stringify(await search(JSON.parse(opts.search))));process.exit(0);}
if(!standalone&&process.env.LOG_HOST_MANAGEMENT_ENABLED==='1'){
 hostSync=await openHostSync({dir,origin:endpoint.origin,credentialsFile:process.env.LOG_HOST_CREDENTIALS_FILE,logToken:token,
  control:controlReceiver,available:()=>!!cfg?.enabled&&!configuring&&!stopped&&lastHeartbeat!==null&&Date.now()-lastHeartbeat<90000,
  metrics:async()=>{const d=await diskInfo(dir);const total=os.totalmem(),free=os.freemem(),up=Math.floor(os.uptime());return {disk_percent:Math.max(0,Math.min(100,100*(1-d.free/d.total))),disk_basis:"selected_data",selected_storage:selectedStorageEvidence(d,cfg?.enabled&&lastHeartbeat!==null&&Date.now()-lastHeartbeat<90000?cfg.threshold:undefined),...(total>0&&free>=0&&free<=total?{ram_percent:100*(1-free/total)}:{}),...(up>=0&&up<=0xffffffff?{uptime_seconds:up}:{})};}});
 localStopped=hostSync.receiverStopped;
}
const remoteForensics=!standalone&&process.env.LOG_REMOTE_FORENSICS_ENABLED==='1'?remoteForensicClient({endpoint,token,node:id,search:q=>search(q,true)}):null;
async function syncForensics(){if(!remoteForensics||!cfg?.enabled||stopped||!lastHeartbeat||Date.now()-lastHeartbeat>=90000)return;try{await remoteForensics.poll();observeAlert('remote-forensic',false,'');}catch{observeAlert('remote-forensic',true,'Remote forensic channel unavailable');}}
async function syncHost(){
 if(!hostSync||stopped)return;
 try{await hostSync.poll();observeAlert('host-control',false,'');}catch{observeAlert('host-control',true,'Host control communication unavailable');}
}
if(standalone){
 const bind=process.env.LOG_BIND_IP,port=Number(process.env.LOG_SYSLOG_PORT),cap=Number(process.env.LOG_MAX_STORAGE_GB);
 if(net.isIP(bind)!==4||!integer(port,1,65535)||!integer(cap,1,100000))throw Error('Standalone bind, syslog port and quota required');
 await apply({version:1,bind,port,cap:cap*1e9,threshold:90,enabled:true,purge:false,days:null});
}else {await heartbeat();await syncHost();await syncForensics();}
if(process.env.LOG_PANEL_PORT){
 panel=await openPanel({host:process.env.LOG_PANEL_BIND,port:Number(process.env.LOG_PANEL_PORT),tlsCert:process.env.LOG_PANEL_TLS_CERT,tlsKey:process.env.LOG_PANEL_TLS_KEY,authFile:process.env.LOG_PANEL_AUTH_FILE,
  status:async()=>({mode,receiver:paused?'paused':'running',disk:await disk(),received,dropped,lastHeartbeat,routerProfiles:routerStore?.snapshot()??null,routers:[...allow].map(source=>({source,lastReceivedAt:lastSeen.has(source)?new Date(lastSeen.get(source)).toISOString():null,status:lastSeen.has(source)?'observed':'unknown'})),alerts:alerts.snapshot(),deliveryAttempts:transports.snapshot(),readOnlyTelemetry:telemetry}),
  saveRouters:routerStore?async(input)=>{if(Date.now()>=license.expiresAt)throw Error('Entitlement expired');const next=await routerStore.save(input);refreshRouters();return next;}:null,
  search,
  control:async(action)=>{
   if(!standalone)throw Error('ERP mode is controlled by authorized ERP configuration');
   if(!await controlReceiver(action))throw Error('Receiver transition unavailable');
  }});
}

void readOnlyTelemetry();
const telemetryTimer=setInterval(()=>void readOnlyTelemetry(),60000);
const beat=setInterval(()=>{if(!standalone)void heartbeat().then(syncHost).then(syncForensics).then(offloadOldest).catch(()=>console.error('Collector synchronization unavailable'))},30000),write=setInterval(()=>{
 if(license&&Date.now()>=license.expiresAt){localStopped=true;paused=true;observeAlert('license-expired',true,'Standalone entitlement expired');}
 const sources=routerStore?routerStore.snapshot().routers.filter(r=>r.enabled):[...allow].map(source=>({source,expectedInterval}));
 for(const {source,expectedInterval} of sources)if(expectedInterval>0)observeAlert('router-silent:'+source,Date.now()-(lastSeen.get(source)??admittedAt.get(source)??startedAt)>expectedInterval*1000,'Expected syslog missing from '+source);
 if(!configuring)void flush();
},5000);
async function shutdown(){if(stopped)return;stopped=true;clearInterval(beat);clearInterval(write);clearInterval(telemetryTimer);paused=true;await close();await flush();panel?.close();process.exit(0);}
process.on('SIGTERM',()=>void shutdown().catch(()=>process.exit(1)));process.on('SIGINT',()=>void shutdown().catch(()=>process.exit(1)));
