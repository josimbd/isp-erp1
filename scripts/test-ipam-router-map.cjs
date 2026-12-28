// IPAM router identity, isolated registry and genuine measurements on an in-memory D1-compatible fixture.
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'),ts=require('typescript');
for(const ext of ['.ts','.tsx'])require.extensions[ext]=(m,file)=>m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),
  {fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText,file);
const sql=new DatabaseSync(':memory:');
sql.exec(`CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name,branch_id,pop_id,is_active);
CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,name,mikrotik_router_id,is_active,last_seen_at);
CREATE TABLE network_ingest_credentials(router_id INTEGER PRIMARY KEY,last_seen_at);
CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json);
CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
CREATE TABLE customers(id INTEGER PRIMARY KEY,name,username,package_id,mikrotik_router_id,archived_at,protocol_type);
CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id);
CREATE TABLE customer_network_devices(customer_id,router_id,status);
CREATE TABLE network_pppoe_sessions(id INTEGER PRIMARY KEY,router_id,customer_id,pppoe_username,remote_ip,status,ended_at,last_seen_at);
INSERT INTO erp_mikrotik_routers VALUES(4,'Physical',1,11,1),(5,'Second POP',1,12,1);
INSERT INTO network_ingest_routers VALUES(4,'JOS_GW',NULL,1,NULL),(8,'Physical',4,1,NULL),(9,'Second POP',5,1,NULL);
INSERT INTO staff_branch_scopes VALUES(7,1,11),(8,1,12);
INSERT INTO customers VALUES(1,'Local','local',NULL,4,NULL,'pppoe'),(2,'Foreign','foreign',NULL,5,NULL,'pppoe');`);
sql.exec(fs.readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8'));
sql.exec(fs.readFileSync('migrations/0026_ip_management.sql','utf8'));
sql.exec(fs.readFileSync('migrations/0027_cloudflare_network_ingest.sql','utf8'));
sql.exec(fs.readFileSync('migrations/0039_mikrotik_live_telemetry.sql','utf8'));
sql.exec(fs.readFileSync('migrations/0062_packet_loss_sites.sql','utf8'));
sql.exec(fs.readFileSync('migrations/0159_ipam_observations.sql','utf8'));
sql.exec(fs.readFileSync('migrations/0160_ipam_managed_addresses.sql','utf8'));
function stmt(query,params=[]){return {bind:(...args)=>stmt(query,args),first:async()=>sql.prepare(query).get(...params)??null,
  all:async()=>({results:sql.prepare(query).all(...params)}),run:async()=>{const r=sql.prepare(query).run(...params);return {meta:{changes:r.changes,last_row_id:r.lastInsertRowid}}}};}
const db={prepare:stmt,batch:async items=>{sql.exec('BEGIN');try{const results=[];for(const s of items)results.push(await s.run());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
let actor={staffId:1,role:'admin',permissions:['*']};
const auth=require.resolve('../app/lib/auth.server.ts');
require.cache[auth]={exports:{getStaffSession:async()=>actor,hasPermission:(s,k)=>s.permissions.includes('*')||s.permissions.includes(k),isSameOrigin:r=>r.headers.get('Origin')===new URL(r.url).origin}};
const api=require('../app/routes/api.ip-management.tsx'),alloc=require('../app/routes/api.ip-management-allocations.tsx');
const ipam=require('../app/lib/ipam.server.ts');
const {buildMikrotikTelemetrySource}=require('../app/lib/mikrotik-telemetry-source.ts');
const context={cloudflare:{env:{DB:db}}};
const get=(module,query='')=>module.loader({context,request:new Request('https://erp.test/api/ip-management'+query)});
const post=(module,data,method='POST',query='')=>module.action({context,request:new Request('https://erp.test/api/ip-management'+query,{
  method,headers:{'Content-Type':'application/json',Origin:'https://erp.test'},body:JSON.stringify(data)})});
const source=(id,enabled,expected)=>post(api,{operation:'ipam_source',router_id:id,enabled,expected});
const {ipv4,ipType,subnetRange}=require('../app/lib/ipam.ts');
const {runIpamRetention}=require('../app/lib/retention-cleanup.ts');
const policy={discovery:true,graph:true,ping:true,monitoring:true};
const ip='10.72.4.17',pub='103.137.40.0',edge='172.31.0.5';
const report={arp:[{ip:pub,state:'failed',iface:'wan'},{ip,state:'stale',mac:'02:00:00:00:00:02',vlan:22,iface:'vlan22'}],
  ppp:[{ip,user:'sample',mac:'02:00:00:00:00:02'}],dhcp:[{ip:edge,status:'bound',host:'lease-only'}],
  networks:[{cidr:'10.72.0.1/16'},{cidr:'10.72.4.1/24'},{cidr:pub+'/31'}],
  queues:[{ip,mark:'',rate:'2Mbps/3Mbps'},{ip,mark:'ggc',bytes:'1000000/2000000'}],
  mangle:[{ip,mark:'ggc',dir:'src',bytes:3000000},{ip,mark:'IIG',dir:'src',bytes:500},{ip,mark:'IIG',dir:'dst',bytes:200}]};
const now=Date.now()-120000;
function ingest(data,at,router=4,key='hb-'+at){return ipam.recordIpam(db,router,data,at,key,new Date(at).toISOString());}
const map=async(extra='')=>(await get(api,'?view=map&router_id=4'+extra)).json();
const stats=async(extra='')=>(await get(api,'?view=summary&router_id=4'+extra)).json();
async function main(){
  assert.equal(await ingest(report,now),null);assert.equal((await source(4,true,false)).status,200);assert.equal((await source(4,true,false)).status,409);
  assert.equal((await ingest(report,now)).changed,3);assert.equal((await ingest(report,now+1000)).changed,0);
  assert.equal((await ingest(report,now+1000)).meta.changes,0);
  assert.equal((await ingest({...report,ppp:[{ip,user:'wrong'}]},now+300)).changed,0);
  assert.equal((await stats()).total,3);
  // Pin only the synthetic Today read's clock to the latest observed receipt.
  // A CI run in the first two minutes after Dhaka midnight otherwise observes
  // yesterday's fixture and fails despite correct calendar filtering.
  const observedAt=now+1000, realNow=Date.now;
  const nextDhakaMidnight=new Date(observedAt+6*3600000).setUTCHours(24,0,0,0)-6*3600000;
  try{
    Date.now=()=>observedAt;
    assert.equal((await stats('&kind=private&today=1')).total,2);
    Date.now=()=>nextDhakaMidnight;
    assert.equal((await stats('&kind=private&today=1')).total,0,"Previous Dhaka day must not be counted as today");
  }finally{Date.now=realNow;}
  const row=(await map('&q=sample')).rows[0];assert.equal(row.seen,new Date(now+1000).toISOString());assert.equal(row.reach,'online');
  assert.deepEqual(row.vlans,[22]);assert.equal(row.rx,3000000);assert.equal(row.tx,2000000);assert.deepEqual(row.bytes,{GGC:3000000,IIG:700});
  assert.equal(row.subnet,'10.72.4.0/24');
  assert.equal((await map('&q='+edge)).rows[0].reach,'unknown');
  assert.equal((await map('&kind=public&cidr=103.137.40.0/31')).grid[0].ip,pub);
  assert.equal((await map('&kind=public')).rows[0].reach,'offline');
  assert.equal((await ingest({...report,queues:[{...report.queues[0],rate:'2.001Mbps/3Mbps'},report.queues[1]]},now+2000)).changed,0);
  assert.equal((await ingest({...report,ppp:[...report.ppp,{ip,user:'another'}]},now+3000)).changed,1);
  assert.equal((await stats()).conflicts,1);assert.equal(sql.prepare("SELECT count(*) n FROM ipam_audit WHERE action='identity_change'").get().n,1);
  assert.equal(ipam.parseIpamReport({...report,arp:[{ip:'256.0.0.1'}]},policy),null);
  assert.equal(ipam.parseIpamReport(report,{...policy,graph:false,ping:false}).find(r=>r.ip===ip).rx,null);
  assert.equal(ipam.parseIpamReport({arp:[{ip,state:'stale'}]},policy)[0].reach,'unknown');
  for(const addr of ['172.16.0.0','172.31.255.255','10.0.0.0','192.168.255.255'])assert.equal(ipType(ipv4(addr)),'private');
  for(const addr of ['172.15.255.255','172.32.0.0','103.137.40.0'])assert.equal(ipType(ipv4(addr)),'public');
  assert.equal(ipType(ipv4('100.64.1.1')),'special');
  for(const [bits,usable] of [[24,254],[30,2],[31,2],[32,1]]){const r=subnetRange(pub+'/'+bits);assert.equal(r.high-r.low+1,usable);}
  assert.equal(await ipam.ipamEnabled(db,8),false);
  for(let batch=0;batch<3;batch++){
    const ppp=Array.from({length:24},(_,i)=>({ip:'192.168.1.'+(1+batch*24+i),user:'test'+i}));
    await ingest({ppp},now+10000+batch);
  }
  assert.equal((await map()).rows.length,50);assert.equal((await map()).hasNext,true);
  assert.equal((await map('&page=2')).rows.length,25);assert.deepEqual((await stats()).rows,undefined);
  const {compactIpamReceipts}=require('../app/lib/retention-cleanup.ts');
  const prior=now-3600000,archivedIP='192.168.44.17';
  await ingest({ppp:[{ip:archivedIP,user:'archived-identity'}]},prior,4,'hb-archive-1');
  await ingest({ppp:[{ip:archivedIP,user:'archived-identity'}]},prior+60000,4,'hb-archive-2');
  sql.prepare("UPDATE network_ingest_events SET received_at=datetime('now','-1 hour') WHERE event_id LIKE 'hb-archive-%'").run();
  assert.equal(await compactIpamReceipts(db),2);
  const archive=sql.prepare("SELECT hosts FROM ipam_daily_presence").get();
  assert.equal(JSON.parse(archive.hosts)[ipv4(archivedIP)],prior+60000);
  assert.equal((await map('&q='+archivedIP)).rows[0].seen,new Date(prior+60000).toISOString());
  const old=now-91*86400000;
  sql.prepare("UPDATE ipam_observations SET observed_at=? WHERE ip_address IN (?,?)").run(old,ip,edge);
  sql.prepare("UPDATE network_ingest_events SET ipam_hosts=json_array(json_extract(ipam_hosts,'$[0]'),json_array(?)) WHERE ipam_hosts IS NOT NULL").run(ipv4(ip));
  sql.prepare("INSERT INTO ipam_audit(router_id,action,created_at) VALUES(4,'old',?)").run(old);
  await runIpamRetention(db);
  assert.equal((await map('&q='+edge)).rows.length,0);assert.equal((await map('&q='+ip)).rows.length,1);
  assert.equal(sql.prepare("SELECT count(*) n FROM ipam_audit WHERE action='old'").get().n,0);
  actor={staffId:7,role:'staff',permissions:['network.view','network.manage']};
  assert.deepEqual((await (await get(api,'?view=sources')).json()).sources.map(s=>s.id),[8]);
  assert.equal((await get(api,'?view=map&router_id=4')).status,404);assert.equal((await source(9,true,false)).status,409);
  const plan={name:'Pool',network_cidr:'103.137.40.0/24',status:'active',router_id:4};
  assert.equal((await post(api,{...plan,router_id:5})).status,403);
  const created=await post(api,plan);assert.equal(created.status,201);const id=(await created.json()).id;
  const a={network_id:id,ip_address:'103.137.40.12',customer_id:1,allocation_type:'static'};
  assert.equal((await post(alloc,{...a,customer_id:2})).status,404);
  const allocation=await post(alloc,a);assert.equal(allocation.status,201);const aid=(await allocation.json()).id;
  assert.equal((await get(alloc,'?network_id='+id)).status,200);
  assert.equal((await post(alloc,{},'DELETE','?id='+aid)).status,200);
  assert.equal((await (await post(alloc,a)).json()).id,aid);
  actor.staffId=8;assert.deepEqual((await (await get(api)).json()).data,[]);
  assert.equal((await get(alloc,'?network_id='+id)).status,404);
  assert.equal((await post(alloc,{},'DELETE','?id='+aid)).status,404);
  assert.equal((await post(api,{},'DELETE','?id='+id)).status,404);
  actor.permissions=['network.view'];assert.equal((await source(9,true,false)).status,403);

  await testAddressManagement();
  const script=buildMikrotikTelemetrySource('https://erp.test/api/network-ingest/4','test','7'),part=script.slice(script.indexOf(':if ($collectDiscovery && (($targetConfig->"ipam")'));
  assert.ok(part.includes('/ppp active')&&part.includes('/ip arp')&&part.includes('/ip dhcp-server lease'));
  assert.ok(part.includes('/queue simple')&&part.includes('/ip firewall mangle'));
  assert.ok(!/\/ping\b|\/tool fetch|103\[|103\.137|scheduler| reset-counters|\/ip firewall mangle add/.test(part));
  assert.ok(part.includes('cpu-load] < 70')&&part.includes('$offset+4')&&part.includes('7800'));
  assert.ok(script.includes('josIpamPending')&&!buildMikrotikTelemetrySource('https://erp.test/api/network-ingest/4','test','6').includes('josIpamPending'));
  console.log('PASS mixed public/private discovery, passive evidence, scoped registry, bulk deltas, idle receipts, 50-row paging, retention and bounded collector');
}
async function testAddressManagement(){
  const address=(router_id,ip,command,revision,options={})=>post(api,{operation:'ipam_address',router_id,ip,command,revision,name:'Office AP',fixedMode:'keep',...options});
  actor={staffId:1,role:'admin',permissions:['*']};
  const manual='10.90.4.18';
  assert.equal((await address(4,manual,'add',0,{fixedMode:'erp'})).status,201);
  assert.equal((await address(4,manual,'add',0)).status,409);
  let item=(await map('&q=Office%20AP')).rows.find(r=>r.ip===manual);
  assert.ok(item.manual&&item.fixed);assert.equal(item.seen,null);assert.equal(item.reach,'unknown');
  assert.equal((await address(4,manual,'edit',1,{name:'Roof AP'})).status,200);
  assert.equal((await address(4,manual,'remove',1)).status,409);
  assert.equal((await address(4,manual,'remove',2)).status,200);
  assert.equal((await ingest({arp:[{ip:manual,state:'reachable'}]},Date.now(),4,'after-remove')).changed,1);
  assert.equal((await map('&q='+manual)).rows.length,0);
  assert.equal((await map('&removed=1&q='+manual)).rows[0].displayName,'Roof AP');
  assert.equal((await address(4,manual,'restore',3)).status,200);
  assert.equal((await map('&q=Roof%20AP')).rows[0].ip,manual);
  assert.equal((await address(4,manual,'edit',4,{fixedMode:'router',confirmRouter:true})).status,409);
  assert.equal((await address(4,'127.0.0.1','add',0)).status,400);
  const target='10.77.0.2',mac='02:00:00:00:00:12',owner='sample-agent',kind='pppoe';
  const cmd={fixedMode:'router',confirmRouter:true,mac,owner,kind};
  actor={staffId:7,role:'staff',permissions:['network.manage','network.view']};
  assert.equal((await address(4,target,'add',0)).status,404);
  assert.equal((await address(9,target,'add',0)).status,404);
  await source(8,true,false);
  await ingest({ppp:[{ip:target,user:owner,mac}]},Date.now(),8,'agent-fixture');
  assert.equal((await address(8,target,'edit',0,cmd)).status,403);
  actor.permissions.push('network.mikrotik.manage');
  assert.equal((await address(8,target,'edit',0,{...cmd,confirmRouter:false})).status,400);
  assert.equal((await address(8,target,'edit',0,{...cmd,owner:'another'})).status,409);
  for(const col of ['host','username','password_ciphertext','connection_mode'])sql.exec('ALTER TABLE erp_mikrotik_routers ADD COLUMN '+col+' TEXT');
  sql.exec("UPDATE erp_mikrotik_routers SET connection_mode='router_agent' WHERE id=4");
  sql.exec("CREATE TABLE IF NOT EXISTS mikrotik_router_agent_tokens(router_id,is_active,last_seen_at)");
  sql.prepare("INSERT INTO mikrotik_router_agent_tokens(router_id,is_active,last_seen_at) VALUES(4,1,?)").run(new Date().toISOString());
  const pending=await address(8,target,'edit',0,cmd);assert.equal(pending.status,200);assert.equal((await pending.json()).router_state,'queued');
  const {claimAddressBinding,acknowledgeAddressBinding,applyAddressBinding}=require('../app/lib/ipam-router-binding.server.ts');
  assert.equal(await claimAddressBinding(db,5),null);
  const claim=await claimAddressBinding(db,4);assert.equal(claim.owner_tag,'u:'+owner);
  assert.equal(await claimAddressBinding(db,4),null);
  assert.equal((await address(8,target,'remove',3)).status,409);
  const ack={success:true,token:claim.token,kind,owner,ip:target,mac};
  assert.equal(await acknowledgeAddressBinding(db,5,ack),false);
  assert.equal(await acknowledgeAddressBinding(db,4,{...ack,ip:manual}),true);
  const stored=()=>sql.prepare("SELECT router_state,revision FROM ipam_managed_addresses WHERE router_id=8 AND ip_address=?").get(target);
  assert.equal(stored().router_state,'unconfirmed');
  assert.equal(await acknowledgeAddressBinding(db,4,ack),false);
  const retry=await address(8,target,'edit',stored().revision,cmd);assert.equal((await retry.json()).router_state,'queued');
  const second=await claimAddressBinding(db,4);assert.equal(await acknowledgeAddressBinding(db,4,{...ack,token:second.token}),true);
  assert.equal(stored().router_state,'verified');
  assert.equal((await address(8,target,'edit',stored().revision,{fixedMode:'none'})).status,409);
  const secret={'.id':'*A',name:owner,service:'pppoe',disabled:'false','remote-address':'0.0.0.0'};
  const session={name:owner,service:'pppoe',address:target,'caller-id':mac};
  const lease={'.id':'*B','mac-address':mac,'active-mac-address':mac,'active-address':target,address:target,status:'bound',disabled:'false',dynamic:'true'};
  let sessions=[session],secrets=[secret],leases=[],writes=0,apply=true;
  const call=async(path,method,body)=>{
    if(method==='PATCH'){assert.equal(path,'/ppp/secret/*A');assert.deepEqual(body,{'remote-address':target});writes++;if(apply)Object.assign(secret,body);return;}
    if(method==='POST'){assert.equal(path,'/ip/dhcp-server/lease/make-static');assert.deepEqual(body,{numbers:'*B'});writes++;if(apply)lease.dynamic='false';return;}
    const url=new URL(path,'https://test.invalid'),rows=url.pathname==='/ppp/active'?sessions:url.pathname==='/ppp/secret'?secrets:leases;
    return rows.filter(r=>[...url.searchParams].every(([k,v])=>k==='.proplist'||r[k]===v));
  };
  const b={ip:target,kind,owner,mac};
  await applyAddressBinding(call,b);await applyAddressBinding(call,b);assert.equal(writes,1);
  await assert.rejects(applyAddressBinding(call,{...b,owner:'foreign'}));assert.equal(writes,1);
  secret['remote-address']='0.0.0.0';apply=false;await assert.rejects(applyAddressBinding(call,b),/readback/);
  apply=true;sessions=[];secrets=[];leases=[lease];
  await assert.rejects(applyAddressBinding(call,{...b,kind:'dhcp',mac:'02:00:00:00:01:00'}));
  await applyAddressBinding(call,{...b,kind:'dhcp'});assert.equal(lease.dynamic,'false');assert.equal(writes,3);
  const fallback=await ipam.readIpam(db,actor,8,new URLSearchParams('view=summary'),false);assert.equal((await fallback.json()).managementReady,false);
  console.log('PASS scoped manual and discovered address edits, retention overlays, soft removal, optimistic concurrency, typed REST, agent claim and verified ACK');
}
main().catch(err=>{console.error(err);process.exitCode=1;});
