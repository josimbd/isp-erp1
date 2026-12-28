import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import https from 'node:https';
import {execFileSync} from 'node:child_process';
import dgram from 'node:dgram';
import {spawn} from 'node:child_process';
import {generateKeyPairSync,sign,randomBytes,scryptSync,randomUUID} from 'node:crypto';
import {admitsWrite,selectDataDirectory,selectedStorageEvidence} from '../packages/portable-log-agent/disk-policy.mjs';
import {verifyStandaloneLicense} from '../packages/portable-log-agent/standalone-license.mjs';
import {AlertTransports} from '../packages/portable-log-agent/alert-transports.mjs';
import {archiveOffload,markOwnChunk} from '../packages/portable-log-agent/archive-offload.mjs';
import {gzipSync} from 'node:zlib';
import {CriticalAlerts} from '../packages/portable-log-agent/critical-alerts.mjs';
const root=await fs.mkdtemp(path.join(os.tmpdir(),'portable-collector-synthetic-'));
let child;
try{
 const gib=1024**3;
 assert.equal(admitsWrite({total:10*gib,free:gib},1),false);
 assert.equal(admitsWrite({total:10*gib,free:2*gib},1),true);
 assert.equal(admitsWrite({total:10*gib,free:2*gib},1,95),false);
 assert.deepEqual(selectedStorageEvidence({total:100,free:10},83,1234),{observed_at_ms:1234,total_bytes:100,used_bytes:90,threshold_percent:83});
 assert.deepEqual(selectedStorageEvidence({total:100,free:10},99,1234),{observed_at_ms:1234,total_bytes:100,used_bytes:90});
 assert.throws(()=>selectedStorageEvidence({total:100,free:101},90,1234),/Unknown selected storage/);
 await fs.mkdir(path.join(root,'data'));
 // Exercise the real agent with deterministic capacity metadata for only its
 // disposable test directories. A busy runner volume must not change the QA
 // scenario; actual file operations, capacity calculations and UDP stay real.
 const capacityFile=path.join(root,'fixture-free-blocks');
 const capacityModule=path.join(root,'fixture-volume.mjs');
 await fs.writeFile(capacityFile,'500');
 await fs.writeFile(capacityModule,`import fs from 'node:fs/promises';
 const actual=fs.statfs.bind(fs),selected=new Set(${JSON.stringify([path.join(root,'data'),path.join(root,'cloud-data')])});
 fs.statfs=async function(dir,options){
   if(!selected.has(String(dir)))return actual(dir,options);
   const stat=await actual(dir,options),free=Number(await fs.readFile(${JSON.stringify(capacityFile)},'utf8'));
   const value=n=>options?.bigint?BigInt(n):n;
   return {...stat,blocks:value(10240),bavail:value(free),bfree:value(free),bsize:value(1048576)};
 };
 `);

 await fs.symlink(path.join(root,'data'),path.join(root,'linked'));
 await assert.rejects(selectDataDirectory(path.join(root,'linked')));
 const mountA=path.join(root,'mount-a'),mountB=path.join(root,'mount-b');await fs.mkdir(mountA);await fs.mkdir(mountB);
 const firstPath=await selectDataDirectory(null,true,'synthetic-install',async()=>[{mount:mountA,free:200},{mount:mountB,free:100}],root);
 assert.equal(await selectDataDirectory(null,true,'synthetic-install',async()=>[{mount:mountB,free:300},{mount:mountA,free:100}],root),firstPath);
 await assert.rejects(selectDataDirectory(null,true,'synthetic-install',async()=>[{mount:mountB,free:500}],root));
 assert.notEqual(await selectDataDirectory(null,true,'other-install',async()=>[{mount:mountA,free:200}],root),firstPath);
 await assert.rejects(selectDataDirectory(null,true,null,async()=>[]));
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const pub=path.join(root,'trusted.pub'),license=path.join(root,'license.json');
 await fs.writeFile(pub,publicKey.export({type:'spki',format:'pem'}));
 const payload=Buffer.from(JSON.stringify({product:'jupiterbd-log-server',license_id:'synthetic-test',not_before:new Date(Date.now()-1000).toISOString(),expires_at:new Date(Date.now()+3600000).toISOString()}));
 const envelope={payload:payload.toString('base64url'),signature:sign(null,payload,privateKey).toString('base64url')};
 await fs.writeFile(license,JSON.stringify(envelope));
 assert.equal((await verifyStandaloneLicense(pub,license)).licenseId,'synthetic-test');
 await assert.rejects(verifyStandaloneLicense(pub,license,Date.now()+7200000));
 await fs.writeFile(license,JSON.stringify({...envelope,signature:Buffer.alloc(64).toString('base64url')}));
 await assert.rejects(verifyStandaloneLicense(pub,license));
 await fs.writeFile(license,JSON.stringify(envelope));
 const auth=path.join(root,'panel-auth.json'),salt=randomBytes(16),password=randomBytes(24).toString('hex');
 await fs.writeFile(auth,JSON.stringify({salt:salt.toString('hex'),verifier:scryptSync(password,salt,32).toString('hex')}),{mode:0o600});
 const port=()=>new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const n=server.address().port;server.close(()=>resolve(n));});});
 const panelPort=await port();let syslogPort=await port();while(syslogPort===panelPort)syslogPort=await port();
 const origin='http://127.0.0.1:'+panelPort;
 child=spawn(process.execPath,['--import',capacityModule,'packages/portable-log-agent/agent.mjs'],{env:{PATH:process.env.PATH,HOME:root,NO_PROXY:'127.0.0.1,localhost',LOG_MODE:'standalone',LOG_DATA_DIR:path.join(root,'data'),LOG_ALLOWED_SOURCE_IPS:'127.0.0.1',LOG_BIND_IP:'127.0.0.1',LOG_SYSLOG_PORT:String(syslogPort),LOG_MAX_STORAGE_GB:'1',LOG_LICENSE_FILE:license,LOG_LICENSE_PUBLIC_KEY_FILE:pub,LOG_PANEL_BIND:'127.0.0.1',LOG_PANEL_PORT:String(panelPort),LOG_PANEL_AUTH_FILE:auth},stdio:['ignore','pipe','pipe']});
 let started=false;
 for(let i=0;i<40;i++){try{if((await fetch(origin)).ok){started=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}
 assert.ok(started,'standalone local panel started without ERP');
 assert.equal((await fetch(origin+'/status')).status,401);
 const post=(route,value,extra={})=>fetch(origin+route,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...extra},body:JSON.stringify(value)});
 assert.equal((await post('/login',{password},{Origin:'https://other.invalid'})).status,403);
 assert.equal((await post('/login',{password:'wrong'})).status,401);
 const login=await post('/login',{password});assert.equal(login.status,200);
 const cookie=login.headers.get('set-cookie').split(';')[0];
 const status=await (await fetch(origin+'/status',{headers:{Cookie:cookie}})).json();
 assert.equal(status.mode,'standalone');assert.equal(status.receiver,'paused','Real receiver must pause when selected volume reaches reserve');
 assert.equal(status.disk.free,500*1024**2);
 const headers={Cookie:cookie,'X-CSRF-Token':status.csrf};
 await fs.writeFile(capacityFile,'8192');
 assert.equal((await post('/control',{action:'start'},headers)).status,200,'Capacity recovery must allow authorized resume');
 assert.equal((await (await fetch(origin+'/status',{headers:{Cookie:cookie}})).json()).receiver,'running');
 assert.equal((await post('/control',{action:'stop'},{Cookie:cookie})).status,403);
 const socket=dgram.createSocket('udp4');
 await new Promise((resolve,reject)=>socket.send(Buffer.from('=SYNTHETIC 192.0.2.17:12345 test-user'),syslogPort,'127.0.0.1',e=>e?reject(e):resolve()));
 socket.close();
 await new Promise(r=>setTimeout(r,5500));
 const q={from:new Date(Date.now()-60000).toISOString(),to:new Date(Date.now()+60000).toISOString(),ip:'192.0.2.17',port:12345};
 const result=await (await post('/search',q,headers)).json();assert.equal(result.source,'raw_syslog');assert.equal(result.rows.length,1);
 const exported=await (await post('/export',q,headers)).text();assert.ok(exported.includes('raw_syslog'));assert.ok(exported.includes("'=SYNTHETIC"));
 assert.equal((await post('/control',{action:'shell'},headers)).status,400);
 assert.equal((await post('/control',{action:'stop'},headers)).status,200);
 assert.equal((await (await fetch(origin+'/status',{headers:{Cookie:cookie}})).json()).receiver,'paused');
 assert.equal((await post('/control',{action:'start'},headers)).status,200);
 const initialProfiles=(await (await fetch(origin+'/status',{headers:{Cookie:cookie}})).json()).routerProfiles;
 const originalRouter=initialProfiles.routers[0];assert.equal(originalRouter.source,'127.0.0.1');
 const editing={revision:initialProfiles.revision,routers:[{...originalRouter,enabled:false},{name:'Synthetic router II',source:'192.0.2.18',enabled:true,expectedInterval:0}]};
 assert.equal((await post('/routers',editing,{Cookie:cookie})).status,403);
 const newProfiles=await (await post('/routers',editing,headers)).json();assert.equal(newProfiles.revision,initialProfiles.revision+1);
 assert.equal((await post('/routers',editing,headers)).status,400);
 assert.equal((await post('/routers',{revision:newProfiles.revision,routers:[originalRouter,{...originalRouter,id:randomUUID()}]},headers)).status,400);
 assert.equal((await (await fetch(origin+'/status',{headers:{Cookie:cookie}})).json()).routers.some(r=>r.source==='127.0.0.1'),false);
 const stored=JSON.parse(await fs.readFile(path.join(root,'data','standalone-router-profiles.json'),'utf8'));assert.deepEqual(stored,newProfiles);
 const disabledSocket=dgram.createSocket('udp4');await new Promise((resolve,reject)=>disabledSocket.send(Buffer.from('192.0.2.17:12345 should-not-collect'),syslogPort,'127.0.0.1',e=>e?reject(e):resolve()));disabledSocket.close();
 await new Promise(r=>setTimeout(r,5200));
 assert.equal((await (await post('/search',q,headers)).json()).rows.length,1);

 let t=0;const alerts=new CriticalAlerts({now:()=>t,cooldownMs:100});
 assert.ok(alerts.observe('r',true,'silent'));assert.equal(alerts.observe('r',true,'silent'),null);t=100;assert.ok(alerts.observe('r',true,'silent'));alerts.observe('r',false,'silent');assert.equal(alerts.snapshot().length,0);
 const calls=[];const mock=new AlertTransports([{id:'off',enabled:false,url:'invalid'},{id:'custom',enabled:true,kind:'webhook',url:'https://synthetic.invalid/alert',headers:{authorization:'Bearer synthetic'}}],{fetcher:async(url,options)=>{calls.push({url,options});return new Response(null,{status:202});},now:()=>1000});
 await mock.send({key:'router-silent:192.0.2.17',at:new Date().toISOString()});await mock.send({key:'router-silent:192.0.2.17',at:new Date().toISOString()});
 assert.equal(calls.length,1);assert.ok(!calls[0].options.body.includes('192.0.2.17'));assert.equal(calls[0].options.redirect,'error');assert.equal(mock.snapshot()[0].status,'http_accepted');
 assert.throws(()=>new AlertTransports([{id:'sms',enabled:true,kind:'sms',url:'https://synthetic.invalid'}]));
 const relays=new AlertTransports(['telegram','discord','slack','sms','email','whatsapp'].map(kind=>({id:kind,kind,transport:'json-relay',relay_profile:'synthetic-'+kind,enabled:true,url:'https://synthetic.invalid/relay'})),{fetcher:async(url,options)=>{calls.push({url,options});return new Response(null,{status:202});},now:()=>5000});
 await relays.send({key:'router-silent:192.0.2.17',at:new Date().toISOString()});assert.equal(relays.snapshot().length,6);
 assert.ok(calls.slice(1).every(c=>JSON.parse(c.options.body).relay_profile.startsWith('synthetic-')&&!c.options.body.includes('192.0.2.17')));
 // The existing cloud heartbeat is exercised with an isolated trusted HTTPS
 // fixture. A reply's unsolicited search field does not become an executable job.
 const cert=path.join(root,'fixture.crt'),key=path.join(root,'fixture.key');
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:127.0.0.1','-keyout',key,'-out',cert],{stdio:'ignore'});
 const cloudDir=path.join(root,'cloud-data');await fs.mkdir(cloudDir);
 const cloudPort=await port(),cloudSyslog=await port(),mockToken=randomBytes(32).toString('hex');
 const hostNode=randomUUID(),hostToken=randomBytes(32).toString('hex'),hostCredentials=path.join(root,'host-credentials.json');
 await fs.writeFile(hostCredentials,JSON.stringify({node:hostNode,token:hostToken}),{mode:0o600});
 const job={id:randomUUID(),lease:randomUUID(),operation:'restart',target:'collector',expires_ms:Date.now()+30000};
 let hostPoll,hostAck,heartbeatBody;const fixture=https.createServer({cert:await fs.readFile(cert),key:await fs.readFile(key)},async(req,res)=>{
  const chunks=[];for await(const c of req)chunks.push(c);
  if(req.url==='/api/collector/node'){
   assert.equal(req.headers.authorization,'Bearer '+hostToken);
   const b=JSON.parse(Buffer.concat(chunks));assert.equal(b.node,hostNode);
   res.writeHead(200,{'Content-Type':'application/json'});
   if(b.op==='poll'){hostPoll=b;res.end(JSON.stringify({job}));return;}
   assert.equal(b.op,'ack');hostAck=b;res.end(JSON.stringify({accepted:true}));return;
  }
  assert.equal(req.headers.authorization,'Bearer '+mockToken);
  assert.equal(req.url,'/api/dnsb-collectors?suite=logs&op=heartbeat');
  heartbeatBody=JSON.parse(Buffer.concat(chunks));
  res.writeHead(200,{'Content-Type':'application/json'});
  res.end(JSON.stringify({success:true,desired_config:{config_version:1,listen_bind_ip:'127.0.0.1',syslog_port:cloudSyslog,max_storage_gb:1,retention_days:1},settings:{max_local_log_gb:1,retention_days:1,local_btrc_disk_log_enabled:1,log_module_enabled:1,auto_purge_enabled:0},search:{arbitrary:'ignored'}}));
 });
 await new Promise((resolve,reject)=>{fixture.once('error',reject);fixture.listen(cloudPort,'127.0.0.1',resolve);});
 let cloud;
 try{
  cloud=spawn(process.execPath,['--import',capacityModule,'packages/portable-log-agent/agent.mjs'],{env:{PATH:process.env.PATH,HOME:root,NO_PROXY:'127.0.0.1,localhost',LOG_MODE:'erp',LOG_DATA_DIR:cloudDir,LOG_ALLOWED_SOURCE_IPS:'127.0.0.1',ERP_LOG_URL:'https://127.0.0.1:'+cloudPort,LOG_SERVER_ID:'synthetic-cloud-node',ERP_PAIRING_TOKEN:mockToken,NODE_EXTRA_CA_CERTS:cert,LOG_PANEL_PORT:'',LOG_HOST_MANAGEMENT_ENABLED:'1',LOG_HOST_CREDENTIALS_FILE:hostCredentials,LOG_PRESERVE_UNVERIFIED:'1',LOG_ALERT_PROFILES_FILE:''},stdio:['ignore','pipe','pipe']});
  for(let i=0;i<40&&!heartbeatBody;i++)await new Promise(r=>setTimeout(r,100));
  assert.equal(heartbeatBody?.id,'synthetic-cloud-node');
  assert.ok(!Object.hasOwn(heartbeatBody,'raw'));
  let connected=false;
  for(let i=0;i<40&&!connected;i++){
   connected=await new Promise(resolve=>{const c=net.createConnection({host:'127.0.0.1',port:cloudSyslog});c.on('connect',()=>{c.destroy();resolve(true);});c.on('error',()=>resolve(false));});
   if(!connected)await new Promise(r=>setTimeout(r,100));
  }
  assert.ok(connected,'trusted cloud config activated authorized listener');
  for(let i=0;i<40&&!hostAck;i++)await new Promise(r=>setTimeout(r,100));
  assert.deepEqual(hostPoll.capabilities,['start','stop','restart']);assert.deepEqual(hostPoll.targets,['collector']);
  assert.equal(hostPoll.metrics.disk_basis,'selected_data');
  assert.ok(Number.isSafeInteger(hostPoll.metrics.selected_storage.total_bytes)&&hostPoll.metrics.selected_storage.total_bytes>0);
  assert.ok(hostPoll.metrics.selected_storage.used_bytes>=0&&hostPoll.metrics.selected_storage.used_bytes<=hostPoll.metrics.selected_storage.total_bytes);
  assert.equal(hostPoll.metrics.selected_storage.threshold_percent,90);
  assert.ok(Date.now()-hostPoll.metrics.selected_storage.observed_at_ms<15000);
  assert.deepEqual(Object.keys(hostPoll.metrics.selected_storage).sort(),['observed_at_ms','threshold_percent','total_bytes','used_bytes']);
  assert.ok(!JSON.stringify(hostPoll.metrics).includes(cloudDir));
  assert.equal(hostAck.id,job.id);assert.equal(hostAck.lease,job.lease);assert.equal(hostAck.ok,true);assert.equal(hostAck.result,'Receiver restarted');
  assert.equal((await fs.readFile(path.join(cloudDir,'portable-host-control.json'),'utf8')).includes(hostToken),false);
 }finally{
  if(cloud&&cloud.exitCode===null){cloud.kill('SIGTERM');await new Promise(r=>cloud.once('exit',r));}
  await new Promise(resolve=>fixture.close(resolve));
 }
 const {openHostSync}=await import('../packages/portable-log-agent/cloud-sync.mjs');
 const retryDir=path.join(root,'host-retry');await fs.mkdir(retryDir);
 const stopJob={id:randomUUID(),lease:randomUUID(),operation:'stop',target:'collector',expires_ms:Date.now()+60000};
 let executions=0,ackCalls=0,polls=0;
 const fetcher=async(_url,opts)=>{const body=JSON.parse(opts.body);
  if(body.op==='ack'){ackCalls++;return new Response(JSON.stringify({accepted:ackCalls>1}),{status:ackCalls===1?503:200});}
  polls++;return new Response(JSON.stringify({job:stopJob}));
 };
 const options={dir:retryDir,origin:'https://synthetic.invalid',credentialsFile:hostCredentials,logToken:mockToken,control:async action=>{assert.equal(action,'stop');executions++;return true;},metrics:async()=>({disk_percent:1}),available:()=>true,fetcher};
 let adapter=await openHostSync(options);await adapter.poll();assert.equal(executions,1);assert.equal(adapter.receiverStopped,true);assert.equal(ackCalls,1);
 adapter=await openHostSync(options);assert.equal(adapter.receiverStopped,true);await adapter.poll();assert.equal(executions,1);assert.equal(ackCalls,2);assert.equal(polls,2);
 await assert.rejects(openHostSync({...options,logToken:hostToken}));
 const pdf=await post('/pdf',q,headers);assert.equal(pdf.status,200);assert.equal(pdf.headers.get('content-type'),'application/pdf');assert.ok((await pdf.text()).startsWith('%PDF-1.4'));
 const stamp=Date.now(),chunk=path.join(root,'log-'+new Date(stamp).toISOString().slice(0,10)+'-'+stamp+'-'+randomUUID()+'.jsonl.gz'),original=gzipSync('synthetic-only');
 await fs.writeFile(chunk,original);await markOwnChunk(chunk,original,"https://synthetic.invalid/",hostNode);
 const {ownsChunk}=await import("../packages/portable-log-agent/archive-offload.mjs");
 assert.equal(await ownsChunk(chunk,"https://synthetic.invalid/",hostNode,original),true);
 assert.equal(await ownsChunk(chunk,"https://other.invalid/",hostNode,original),false);
 assert.equal(await ownsChunk(chunk,"https://synthetic.invalid/",randomUUID(),original),false);
 assert.equal(await ownsChunk(chunk,"https://synthetic.invalid/",hostNode,gzipSync("other")),false);
 for(const failure of [()=>new Response("",{status:503}),()=>new Response("x".repeat(16385)),()=>Response.json({success:true,verified:true,node:randomUUID(),readback:true}),()=>{throw new Error("timeout")}]){
  const rejected=archiveOffload({endpoint:"https://synthetic.invalid/",token:mockToken,node:hostNode,prune:true,fetcher:failure});
  assert.equal(await rejected.reconcile(chunk,{pressure:true}),false);assert.deepEqual(await fs.readFile(chunk),original);
 }
 let verify=false,readbackAllowed=false,puts=0;
 const archive=archiveOffload({endpoint:'https://synthetic.invalid/api?op=heartbeat',token:mockToken,node:hostNode,prune:true,fetcher:async(url,opts)=>{const b=JSON.parse(opts.body);if(url.searchParams.get('op')==='archive-put')puts++;return Response.json({success:true,verified:verify,readback:verify&&readbackAllowed&&b.require_readback===true,digest:b.digest,bytes:b.bytes,node:hostNode});}});
 assert.equal(await archive.reconcile(chunk,{pressure:true}),false);assert.deepEqual(await fs.readFile(chunk),original);assert.equal(puts,1);
 verify=true;assert.equal(await archive.reconcile(chunk,{pressure:false}),true);assert.deepEqual(await fs.readFile(chunk),original);
 assert.equal(await archive.reconcile(chunk,{pressure:true}),false);assert.deepEqual(await fs.readFile(chunk),original);
 readbackAllowed=true;assert.equal(await archive.reconcile(chunk,{pressure:true}),true);await assert.rejects(fs.stat(chunk));
 // A legacy chunk without the ownership marker is never deleted.
 await fs.writeFile(chunk,original);assert.equal(await archive.reconcile(chunk,{pressure:true}),false);assert.deepEqual(await fs.readFile(chunk),original);
 console.log('PASS standalone signed entitlement, expiry/tamper, disk cap and symlink rejection, authenticated local panel, same-origin and CSRF, actual UDP ingest, raw query/CSV formula protection, receiver controls and alert deduplication, outbound authenticated HTTPS heartbeat/config activation, actual typed restart/lease/ACK, revision-fenced router edits, disabled-source exclusion, durable ACK replay and six named JSON relay contracts');
}finally{
 if(child&&child.exitCode===null){child.kill('SIGTERM');await new Promise(r=>child.once('exit',r));}
 await fs.rm(root,{recursive:true,force:true});
}
// Existing Python read-only probe implementations are reused by the portable
// bridge. Injected fixture methods ensure no real router/socket calls occur.
const {execFileSync:runPython}=await import('node:child_process');
runPython('python3',['-I','-B','-c',`
import importlib.util
spec=importlib.util.spec_from_file_location("portable", "packages/portable-log-agent/read-only-telemetry.py")
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
calls=[]
class API:
 def validate(self,c): return [({"erp_inventory_router_id":1},"192.0.2.1",None),({"erp_inventory_router_id":2},"192.0.2.2",None)]
 def probe(self,r,ip,ca,ping,measure=False):
  assert ip=="192.0.2.1" and not ping and measure;calls.append("api");return {"measured":{"cpu_percent":5}}
class SNMP:
 def observe(self,task,networks,public):
  assert task["host"]=="192.0.2.1" and not public;calls.append("snmp");return {"result":"read","ticks":12}
rows=module.snapshot({"authorized_sources":["192.0.2.1"],"api":{},"snmp":[{"host":"192.0.2.1"},{"host":"192.0.2.3"}],"private_networks":["192.0.2.0/24"]},API(),SNMP())
assert calls==["api","snmp"] and [r["status"] for r in rows]==["observed","unavailable","observed","unavailable"]
class TimeoutAPI(API):
 def probe(self,*args,**kwargs): raise TimeoutError()
class TimeoutSNMP(SNMP):
 def observe(self,*args): raise TimeoutError()
failed=module.snapshot({"authorized_sources":["192.0.2.1"],"api":{},"snmp":[{"host":"192.0.2.1"},None],"private_networks":[]},TimeoutAPI(),TimeoutSNMP())
assert len(failed)==4 and all(r["status"]=="unavailable" for r in failed)
print("PASS existing probe integration, fixed read-only scope and rejection of unauthorized targets")
`],{stdio:'inherit'});

// A lost acknowledgement must never repeat a search or send the result
// after its lease. A refused poll must not clear the channel failure alert.
{
 const {remoteForensicClient}=await import('../packages/portable-log-agent/forensics.mjs');
 let t=10,searches=0,acks=0,polls=0;
 const job={id:randomUUID(),lease:randomUUID(),expires_ms:20,query:{}};
 const client=remoteForensicClient({endpoint:"https://synthetic.invalid/",node:randomUUID(),token:"test",now:()=>t,
  search:async()=>{searches++;return {source:"raw_syslog",rows:[],truncated:false};},
  fetcher:async(url)=>{
   if(url.searchParams.get("op")==="remote-complete"){acks++;return new Response(null,{status:503});}
   polls++;
   return polls===1?Response.json({success:true,job}):new Response(null,{status:403});
  }});
 await assert.rejects(()=>client.poll(),/completion rejected/);
 await assert.rejects(()=>client.poll(),/completion rejected/);
 assert.deepEqual([searches,acks,polls],[1,2,1]);
 t=20;
 await assert.rejects(()=>client.poll(),/poll rejected/);
 assert.deepEqual([searches,acks,polls],[1,2,2]);
 console.log("PASS lost forensic receipt, lease expiry, no repeated search, denied channel alert");
}
