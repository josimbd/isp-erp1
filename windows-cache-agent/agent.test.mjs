import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,symlink,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {validateConfig,privateIPv4,matchesPrivateSubnet,buildSyncPayload,validateMetrics,normalizeLicense,licenseStatus,syncMeasured,cleanupPreview,makeDashboard,detectLanIPv4,readMetricFile} from './agent.js';

const temp=()=>mkdtemp(join(tmpdir(),'cache-agent-fixture-'));
const sha=v=>createHash('sha256').update(v).digest('hex');
const config=(root,port=12345)=>({erp_origin:'https://erp.example.com',node_id:'fixture-node',cache_root:root,dashboard_host:'127.0.0.1',dashboard_port:port,license_max_age_ms:300000});
const metrics={record_date:new Date().toISOString().slice(0,10),total_hit_bytes:17,total_miss_bytes:55,total_requests:4,peak_speed_mbps:2.5,services:[{service:'fixture',total_hit_bytes:17,total_miss_bytes:55,total_requests:4}]};
const observation={total_disk_gb:4,used_disk_gb:1,local_ip:'192.168.20.2',os_type:'windows'};
const response={success:true,license_valid:true,settings:{is_paused:false,prefill_enabled:true,prefill_start_time:'01:00',prefill_end_time:'05:00',prefill_speed_limit_mbps:10,auto_cleanup_percent:80,service_rules:[]}};
const listen=(server,port=0)=>new Promise((res,rej)=>{server.once('error',rej);server.listen(port,'127.0.0.1',()=>res(server.address().port));});
const close=server=>new Promise(res=>server.close(res));

test('config exact HTTPS, private subnet, safe telemetry guards',async()=>{
 const root=await temp(),c=config(root);
 assert.equal(validateConfig(c).erp_origin,c.erp_origin);
 assert.throws(()=>validateConfig({...c,erp_origin:'http://erp.example.com'}));
 assert.throws(()=>validateConfig({...c,dashboard_host:'0.0.0.0'}));
 assert.throws(()=>validateConfig({...c,dashboard_host:'192.168.20.2',lan_opt_in:true,lan_allowed_cidr:'192.168.20.0/24'}));
 assert.equal(validateConfig({...c,dashboard_host:'192.168.20.2',lan_opt_in:true,lan_allowed_cidr:'192.168.20.0/24',tls_cert_file:'fixture-cert',tls_key_file:'fixture-key'}).lan_opt_in,true);
 assert.equal(privateIPv4('8.8.8.8'),false);assert.equal(matchesPrivateSubnet('192.168.21.2','192.168.20.0/24'),false);assert.equal(matchesPrivateSubnet('192.168.20.3','192.168.20.0/24'),true);
 assert.equal(matchesPrivateSubnet('192.168.20.3','192.168.20.0/0'),false);
 assert.throws(()=>validateMetrics({record_date:'2026-02-31'}));assert.throws(()=>validateMetrics({...metrics,total_requests:-1}));
 const one=buildSyncPayload(c,metrics,observation),two=buildSyncPayload(c,metrics,observation);
 assert.notEqual(one.request_id,two.request_id);assert.deepEqual({...one,request_id:null},{...two,request_id:null});assert.equal(one.total_hit_bytes,17);assert.ok(!('storage_path' in one));assert.throws(()=>buildSyncPayload(c,metrics,{...observation,local_ip:'8.8.8.8'}));
 assert.equal(licenseStatus({license_valid:true,verified_at:new Date(0).toISOString()},100).fresh,false);
 assert.equal(licenseStatus({...normalizeLicense(response),verified_at:new Date().toISOString()},300000).acceleration_active,false);
 assert.equal(normalizeLicense({success:true,license_valid:false}).license_valid,false);
});

test('actual loopback mock sync preserves pending receipt on failure and exact retry',async()=>{
 const dir=await temp(),root=await temp(),c=config(root),seen=[];
 let status=503;
 const server=createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;seen.push({path:req.url,auth:req.headers.authorization,payload:JSON.parse(body)});res.statusCode=status;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({...response,...(JSON.parse(body).telemetry_only?{telemetry_only:true}:{})}));});
 const port=await listen(server);
 const fetcher=(url,options)=>{assert.equal(url.href,'https://erp.example.com/api/cache/sync');return fetch('http://127.0.0.1:'+port+url.pathname,options);};
 try{
  await writeFile(join(dir,'measured-metrics.json'),JSON.stringify(metrics));
  await assert.rejects(syncMeasured({config:c,token:'synthetic-fixture-token',dataDir:dir,fetcher,observe:async()=>observation}),/ERP sync unavailable/);
  const pending=JSON.parse(await readFile(join(dir,'pending-sync.json'),'utf8'));assert.equal(pending.acknowledged,false);
  status=200;
  const result=await syncMeasured({config:c,token:'synthetic-fixture-token',dataDir:dir,fetcher,observe:async()=>({...observation,used_disk_gb:2})});
  assert.equal(result.traffic_mode,'BYPASS');assert.equal(result.license_valid,true);
  assert.deepEqual(seen[0],seen[1]);assert.equal(seen[1].auth,'Bearer synthetic-fixture-token');assert.equal(seen[1].path,'/api/cache/sync');assert.equal(seen[1].payload.total_miss_bytes,55);
  assert.equal(JSON.parse(await readFile(join(dir,'pending-sync.json'),'utf8')).acknowledged,true);
  // Same cumulative measurement after ACK must be a new heartbeat, not a backend replay.
  await syncMeasured({config:c,token:'synthetic-fixture-token',dataDir:dir,fetcher,observe:async()=>observation});
  assert.notEqual(seen[2].payload.request_id,seen[1].payload.request_id);
  assert.deepEqual({...seen[2].payload,request_id:null},{...seen[1].payload,request_id:null});
  await writeFile(join(dir,'measured-metrics.json'),JSON.stringify({...metrics,total_hit_bytes:1}));
  const held=await syncMeasured({config:c,token:'synthetic-fixture-token',dataDir:dir,fetcher,observe:async()=>observation});assert.equal(held.telemetry_only,true);assert.equal(seen.length,4);assert.ok(!('total_hit_bytes' in seen[3].payload));
 }finally{await close(server);}
});

test('FIFO preview only considers manifest-registered exclusive in-root digests and never deletes',async()=>{
 const root=await temp(),other=await temp();
 await writeFile(join(root,'owned-old.bin'),'old!');await writeFile(join(root,'owned-new.bin'),'new!!');
 await writeFile(join(root,'unregistered.bin'),'unknown');await writeFile(join(other,'outside.bin'),'outside');
 await symlink(join(other,'outside.bin'),join(root,'linked.bin'));
 const manifest={version:1,files:[
 {path:'../outside.bin',bytes:7,sha256:sha('outside'),created_at:'2026-01-01T00:00:00Z'},
 {path:'linked.bin',bytes:7,sha256:sha('outside'),created_at:'2026-01-02T00:00:00Z'},
 {path:'unregistered.bin',bytes:7,sha256:sha('incorrect'),created_at:'2026-01-03T00:00:00Z'},
 {path:'owned-new.bin',bytes:5,sha256:sha('new!!'),created_at:'2026-01-05T00:00:00Z'},
 {path:'owned-old.bin',bytes:4,sha256:sha('old!'),created_at:'2026-01-04T00:00:00Z'}
 ]};
 const result=await cleanupPreview(root,manifest,50,55,100,true);
 assert.equal(result.mode,'DRY_RUN');assert.equal(result.deletion_supported,false);assert.deepEqual(result.candidates.map(f=>f.path),['owned-old.bin','owned-new.bin']);assert.equal(result.rejected.length,3);
 assert.equal((await lstat(join(root,'owned-old.bin'))).isFile(),true);assert.equal(await readFile(join(other,'outside.bin'),'utf8'),'outside');assert.equal(await readFile(join(root,'unregistered.bin'),'utf8'),'unknown');
});

test('real local dashboard rejects anonymous, forged origin and CSRF; manual sync uses measured data only',async()=>{
 const root=await temp(),dataDir=await temp();
 const spare=createServer(),port=await listen(spare);await close(spare);
 const c=config(root,port);await writeFile(join(dataDir,'measured-metrics.json'),JSON.stringify(metrics));
 let syncCalls=0;
 const fixturePassword=['fixture','password','at','least','twenty'].join('-');
 const server=await makeDashboard({config:c,token:'test-token',password:fixturePassword,dataDir,observe:async()=>observation,fetcher:async()=>{syncCalls++;return new Response(JSON.stringify(response));}});
 await listen(server,port);
 const origin='http://127.0.0.1:'+port,auth='Basic '+Buffer.from('owner:'+fixturePassword).toString('base64');
 try{
  const anonymous=await fetch(origin+'/');assert.equal(anonymous.status,401);
  const page=await fetch(origin+'/',{headers:{Authorization:auth}});assert.equal(page.status,200);const body=await page.text(),csrf=body.match(/name="csrf" value="([^"]+)"/)[1];assert.ok(body.includes('BYPASS'));assert.ok(body.includes('Dark mode'));
  const act=(originHeader,token)=>fetch(origin+'/sync',{method:'POST',redirect:'manual',headers:{Authorization:auth,Origin:originHeader,'Content-Type':'application/x-www-form-urlencoded'},body:'csrf='+encodeURIComponent(token)});
  assert.equal((await act('https://evil.example',csrf)).status,403);
  assert.equal((await act(origin,'wrong')).status,403);assert.equal(syncCalls,0);
  assert.equal((await act(origin,csrf)).status,303);assert.equal(syncCalls,1);
  const status=await fetch(origin+'/',{headers:{Authorization:auth}});assert.ok((await status.text()).includes('Measured sync complete'));
 }finally{await close(server);}
});

test('dynamic LAN detection, address change creates a new cumulative snapshot',async()=>{
 const interfaces=address=>()=>({ethernet:[{family:'IPv4',internal:false,address}]});
 assert.equal(await detectLanIPv4({interfaces:interfaces('192.168.20.2')}),'192.168.20.2');
 assert.equal(await detectLanIPv4({interfaces:interfaces('192.168.20.3')}),'192.168.20.3');
 const dir=await temp(),root=await temp(),c=config(root);await writeFile(join(dir,'measured-metrics.json'),JSON.stringify(metrics));
 const sent=[];let failed=true;const fetcher=async(url,opts)=>{sent.push(JSON.parse(opts.body));return failed?new Response('bad',{status:503}):new Response(JSON.stringify(response));};
 await assert.rejects(syncMeasured({config:c,token:'fixture-token',dataDir:dir,fetcher,observe:async()=>observation}),/unavailable/);
 failed=false;await syncMeasured({config:c,token:'fixture-token',dataDir:dir,fetcher,observe:async()=>({...observation,local_ip:'192.168.20.3'})});
 assert.equal(sent[0].local_ip,'192.168.20.2');assert.equal(sent[1].local_ip,'192.168.20.3');assert.notEqual(sent[0].request_id,sent[1].request_id);assert.equal(sent[0].total_requests,sent[1].total_requests);
});
test('owner-selected Nginx JSONL adapter aggregates measured bytes only, fails unknown log format',async()=>{
 const root=await temp(),dataDir=await temp(),c={log_metrics:{enabled:true,format:'NGINX_CACHE_JSONL_V1',complete_daily_log:true,approved_root:root,relative_path:'daily.log'}};
 const rows=[{timestamp:'2026-12-27T01:00:00Z',cache_status:'HIT',body_bytes_sent:2000,request_time:1,client:'secret-identity',url:'https://sensitive.example/'},{timestamp:'2026-12-27T01:01:00Z',cache_status:'MISS',body_bytes_sent:3000,request_time:2}];
 await writeFile(join(root,'daily.log'),rows.map(x=>JSON.stringify(x)).join('\n'));
 const aggregate=await readMetricFile(dataDir,c);assert.equal(aggregate.total_hit_bytes,2000);assert.equal(aggregate.total_miss_bytes,3000);assert.equal(aggregate.total_requests,2);assert.equal(aggregate.peak_speed_mbps,0.016);assert.ok(!JSON.stringify(aggregate).includes('secret-identity'));
 await assert.rejects(readMetricFile(dataDir,{log_metrics:{...c.log_metrics,complete_daily_log:false}}),/Unverified/);
 await writeFile(join(root,'daily.log'),JSON.stringify({...rows[0],cache_status:'BYPASS'}));await assert.rejects(readMetricFile(dataDir,c),/Unsupported/);
});

test('persisted pending digest rejects modified counters even with valid numeric payload',async()=>{
 const dataDir=await temp(),root=await temp(),c=config(root);await writeFile(join(dataDir,'measured-metrics.json'),JSON.stringify(metrics));
 let calls=0;const fetcher=async()=>{calls++;return new Response('retry',{status:503});};
 await assert.rejects(syncMeasured({config:c,token:'fixture-token',dataDir,fetcher,observe:async()=>observation}),/unavailable/);
 const path=join(dataDir,'pending-sync.json'),pending=JSON.parse(await readFile(path,'utf8'));pending.payload.total_hit_bytes+=1;await writeFile(path,JSON.stringify(pending));
 await assert.rejects(syncMeasured({config:c,token:'fixture-token',dataDir,fetcher,observe:async()=>observation}),/integrity mismatch/);
 assert.equal(calls,1);
});

test('no engine sends telemetry-only heartbeat with current address and no invented counters',async()=>{
 const dataDir=await temp(),root=await temp(),c=config(root);const seen=[];
 const fetcher=async(url,opts)=>{seen.push(JSON.parse(opts.body));return new Response(JSON.stringify({...response,telemetry_only:true}));};
 const result=await syncMeasured({config:c,token:'fixture-token',dataDir,fetcher,observe:async()=>observation});
 assert.equal(result.license_valid,true);assert.equal(result.telemetry_only,true);assert.equal(result.settings.is_paused,false);assert.equal(result.acceleration_active,false);
 assert.equal(seen[0].telemetry_only,true);assert.equal(seen[0].local_ip,observation.local_ip);
 for(const key of ['total_hit_bytes','total_miss_bytes','total_requests','peak_speed_mbps'])assert.ok(!(key in seen[0]));
 await syncMeasured({config:c,token:'fixture-token',dataDir,fetcher,observe:async()=>observation});assert.notEqual(seen[0].request_id,seen[1].request_id);
});
