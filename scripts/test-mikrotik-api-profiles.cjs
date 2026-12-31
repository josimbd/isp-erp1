// Actual profile refresh, ordered read dispatcher and SQLite cache transaction.
// Only the network adapter is synthetic; canonical tenant/mode/intent SQL runs.
const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript'),{DatabaseSync}=require('node:sqlite');
require.extensions['.ts']=(m,file)=>m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const native=require('../app/lib/mikrotik-native.server.ts'),{legacyPolicy}=require('../app/lib/mikrotik-workspace.ts');
const {refreshRouterProfiles}=require('../app/lib/mikrotik-api-profiles.server.ts');
const {readRouterApi}=require('../app/lib/mikrotik-api-observations.server.ts');
function fixture(order=['api','outbound_agent','api_ssl']){
 const sql=new DatabaseSync(':memory:');sql.exec(fs.readFileSync('migrations/2026-12-22-worker-reliability.sql','utf8'));sql.exec(`CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,host TEXT,username TEXT,password_ciphertext TEXT,connection_mode TEXT,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
 INSERT INTO erp_mikrotik_routers VALUES(7,'Fixture','placeholder.invalid','','','router_agent',1,1,2);
 CREATE TABLE mikrotik_managed_routers(tenant_id TEXT,router_id INTEGER,revision INTEGER);INSERT INTO mikrotik_managed_routers VALUES('owner_standalone',7,1);
 CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,is_active INTEGER,last_seen_at TEXT,profiles_synced_at TEXT);INSERT INTO mikrotik_router_agent_tokens VALUES(7,1,datetime('now'),datetime('now'));
 CREATE TABLE mikrotik_router_connection_modes(router_id INTEGER,mode_key TEXT,enabled INTEGER,priority INTEGER);
 CREATE TABLE mikrotik_sync_policy(tenant_id TEXT,router_id INTEGER,revision INTEGER,config_json TEXT);
 CREATE TABLE mikrotik_ppp_profiles(router_id INTEGER,profile_name TEXT,rate_limit TEXT,local_address TEXT,remote_address TEXT,last_synced_at TEXT,PRIMARY KEY(router_id,profile_name));
 INSERT INTO mikrotik_ppp_profiles VALUES(7,'cached-agent','3M/3M',NULL,NULL,datetime('now'));`);
 const policy=legacyPolicy([],false);policy.push=false;policy.routes.sort((a,b)=>(order.indexOf(a.key)<0?99:order.indexOf(a.key))-(order.indexOf(b.key)<0?99:order.indexOf(b.key)));policy.routes.forEach(route=>route.enabled=order.includes(route.key));
 sql.prepare('INSERT INTO mikrotik_sync_policy VALUES(?,?,1,?)').run('owner_standalone',7,JSON.stringify(policy));
 const db={prepare(query){let args=[];const statement={bind(...values){args=values;return statement;},async first(column){const row=sql.prepare(query).get(...args)??null;return column&&row?row[column]:row;},async all(){return {results:sql.prepare(query).all(...args),meta:{changes:0}};},async run(){const result=sql.prepare(query).run(...args);return {results:[],meta:{changes:Number(result.changes)}};}};return statement;},async batch(statements){sql.exec('BEGIN');try{const rows=[];for(const s of statements)rows.push(await s.run());sql.exec('COMMIT');return rows;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 return {sql,policy,env:{DB:db,CACHE:{},PAYMENT_POLICY_MODE:'owner_standalone'},rows:()=>sql.prepare('SELECT profile_name,rate_limit FROM mikrotik_ppp_profiles ORDER BY profile_name').all().map(r=>({...r})),savePolicy:()=>sql.prepare('UPDATE mikrotik_sync_policy SET config_json=?').run(JSON.stringify(policy))};
}
(async()=>{
 const original=native.withNativeApi;
 try{
  for(const scenario of ['agent-first','api-first','stale-agent','api-fail-agent-fresh','api-fail-agent-stale','invalid-list','empty-list','write-failure','metadata-race','tenant-race','pull-off','location-race']){
   const firstAgent=['agent-first','stale-agent'].includes(scenario),f=fixture(firstAgent?['outbound_agent','api','api_ssl']:['api','outbound_agent','api_ssl']),calls=[];
   if(['stale-agent','api-fail-agent-stale','invalid-list','empty-list'].includes(scenario))f.sql.exec("UPDATE mikrotik_router_agent_tokens SET last_seen_at=datetime('now','-1 hour')");
   if(scenario==='pull-off'){f.policy.pull=false;f.savePolicy();}
   if(scenario==='write-failure')f.sql.exec("CREATE TRIGGER fixture_reject_profile BEFORE INSERT ON mikrotik_ppp_profiles BEGIN SELECT RAISE(ABORT,'fixture_cache_error'); END");
   native.withNativeApi=async(env,id,work,options)=>{
    assert.equal(env,f.env);assert.equal(id,7);assert.equal(options.tenantId,'owner_standalone');assert.equal(options.verifyIdentity,true);calls.push(options.mode);
    if(scenario.startsWith('api-fail')&&options.mode==='api')throw Error('fixture first API is unavailable before read');
    return work(async path=>{
     assert.equal(path,'/ppp/profile?.proplist=name,rate-limit,local-address,remote-address');
     if(scenario==='metadata-race')f.sql.exec('UPDATE mikrotik_managed_routers SET revision=revision+1');
     if(scenario==='tenant-race')f.sql.exec("UPDATE reseller_wallet_installation SET tenant_id='changed'");
     if(scenario==='invalid-list')return [{name:'duplicate'},{name:'duplicate'}];if(scenario==='empty-list')return [];
     return [{name:'api-profile','rate-limit':'10M/10M','local-address':'192.0.2.1','remote-address':'fixture-pool'}];
    });
   };
   const prior=f.rows(),failed=['invalid-list','empty-list','write-failure','metadata-race','tenant-race','pull-off','location-race'].includes(scenario);
   const task=refreshRouterProfiles(f.env,7,{branch_id:1,pop_id:scenario==='location-race'?99:2});
   if(failed){await assert.rejects(task);assert.deepEqual(f.rows(),prior,scenario+' preserves complete previous profiles');}
   else{
    const result=await task,agent=['agent-first','api-fail-agent-fresh'].includes(scenario);
    assert.equal(result.source,agent?'router_agent':scenario==='api-fail-agent-stale'?'api_ssl':'api');assert.equal(result.profiles[0].name,agent?'cached-agent':'api-profile');
    assert.equal(f.rows()[0].profile_name,agent?'cached-agent':'api-profile');
   }
   if(scenario==='agent-first'||scenario==='pull-off'||scenario==='location-race')assert.deepEqual(calls,[]);
   if(scenario==='api-fail-agent-fresh')assert.deepEqual(calls,['api'],'fresh Agent stops priority fallback before lower API-SSL');
   if(scenario==='api-fail-agent-stale')assert.deepEqual(calls,['api','api_ssl']);
  }
  // Scheduled API-only profile refresh uses actual SQLite cache/lease SQL and
  // actual canonical profile transport. Stub only the independent monitor and
  // feature gate, so no device/production request can escape the fixture.
  {
   const f=fixture(['api']),workspace=require('../app/lib/mikrotik-workspace.server.ts'),
    monitor=require('../app/lib/mikrotik-monitor.server.ts'),features=require('../app/lib/enterprise-controls.server.ts');
   const savedMonitor=monitor.monitorInPriorityOrder,savedFeature=features.featureEnabled;
   f.sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE network_ingest_routers(id INTEGER,mikrotik_router_id INTEGER,is_active INTEGER);
    CREATE TABLE router_maintenance_policies(router_id INTEGER,tenant_id TEXT,paused INTEGER,revision INTEGER,outage_delay_minutes INTEGER);
    CREATE TABLE mikrotik_sync_schedule(tenant_id TEXT,router_id INTEGER,next_due INTEGER,lease_token TEXT,PRIMARY KEY(tenant_id,router_id));
    CREATE TABLE mikrotik_sync_snapshots(tenant_id TEXT,router_id INTEGER,collected_at TEXT);
    INSERT INTO mikrotik_sync_snapshots VALUES('owner_standalone',7,datetime('now'));
    UPDATE mikrotik_ppp_profiles SET last_synced_at=datetime('now','-1 hour');`);
   f.policy.interval=10;f.savePolicy();
   let reads=0,monitors=0,fail=false;
   features.featureEnabled=async()=>true;
   monitor.monitorInPriorityOrder=async(_env,_tenant,_id,_policy,scope)=>{assert.equal(scope.revision,1);assert.equal(scope.configJson,JSON.stringify(f.policy));assert.ok(scope.lease);monitors++;return {mode:'api',checkedAt:new Date().toISOString()}};
   native.withNativeApi=async(env,id,work,options)=>{
    assert.equal(id,7);assert.equal(options.mode,'api');assert.equal(options.verifyIdentity,true);
    return work(async path=>{assert.match(path,/^\/ppp\/profile\?/);reads++;if(fail)throw Error('fixture offline');return [{name:'automatic-profile','rate-limit':'10M/10M'}];});
   };
   let sessionReads=0;
   const wake=()=>workspace.runDueDiscovery(f.env,async(env,tenant,id,lease)=>{
    assert.equal(env,f.env);assert.equal(tenant,"owner_standalone");assert.equal(id,7);assert.ok(lease);sessionReads++;
   });
   const due=()=>f.sql.exec("UPDATE mikrotik_sync_schedule SET next_due=0");
   try{
    await wake();assert.equal(monitors,1);assert.equal(sessionReads,1);assert.equal(reads,1);assert.equal(f.rows()[0].profile_name,'automatic-profile');
    const lease=f.sql.prepare("SELECT next_due-unixepoch() remaining,lease_token FROM mikrotik_sync_schedule").get();
    assert.equal(lease.lease_token,null);assert.ok(lease.remaining>=25&&lease.remaining<=30,'30-second minimum prevents rapid direct reads');
    await wake();assert.equal(monitors,1);assert.equal(reads,1,'lease schedule suppresses repeat');
    due();await wake();assert.equal(monitors,2);assert.equal(reads,1,'fresh profile cache avoids a duplicate network read');
    f.sql.exec("UPDATE mikrotik_ppp_profiles SET last_synced_at=datetime('now','-6 minutes')");
    fail=true;due();await wake();assert.equal(monitors,3);assert.equal(reads,2);assert.equal(f.rows()[0].profile_name,'automatic-profile','failed refresh preserves previous cache');
    fail=false;due();await wake();assert.equal(reads,3,'stale failed refresh is retried at the next due tick');
    f.sql.exec("UPDATE mikrotik_ppp_profiles SET last_synced_at=datetime('now','-6 minutes')");
    f.sql.prepare("INSERT INTO settings VALUES(?,?)").run('network.mikrotik.collection.inventory.7',JSON.stringify({discovery:false,ping:false,graph:false,monitoring:true}));
    due();await wake();assert.equal(reads,3,'collection OFF blocks automatic profile reads');
    f.sql.prepare("INSERT INTO router_maintenance_policies VALUES(7,'owner_standalone',1,1,NULL)").run();
    const before=monitors;due();await wake();assert.equal(monitors,before,'maintenance blocks monitoring');assert.equal(reads,3);
    f.sql.exec('DELETE FROM router_maintenance_policies');f.policy.pull=false;f.savePolicy();due();await wake();assert.equal(monitors,before,'pull OFF blocks automatic work');
   }finally{monitor.monitorInPriorityOrder=savedMonitor;features.featureEnabled=savedFeature;f.sql.close();}
  }
  const f=fixture(['api']);let opened=false;native.withNativeApi=async()=>{opened=true;throw Error('not enabled')};
  await assert.rejects(readRouterApi(f.env,7,async()=>[],['api_ssl']));assert.equal(opened,false,'allowedTransports never enables a disabled route');
  // A newer failed monitoring attempt defeats an earlier success, including
  // one which finishes late. A different tenant cannot publish either result.
  {
   const f=fixture(['api']),tenant='owner_standalone';
   const {monitorInPriorityOrder}=require('../app/lib/mikrotik-monitor.server.ts');
   f.sql.exec(`CREATE TABLE mikrotik_sync_monitor(tenant_id TEXT,router_id INTEGER,measurement TEXT,PRIMARY KEY(tenant_id,router_id));
    CREATE TABLE mikrotik_sync_health(tenant_id TEXT,router_id INTEGER,mode TEXT,checked_at TEXT,status TEXT,
      identity TEXT,version TEXT,latency_ms INTEGER,detail TEXT,public_ip TEXT,tunnel_ip TEXT,PRIMARY KEY(tenant_id,router_id,mode));`);
   const run=()=>monitorInPriorityOrder(f.env,tenant,7,f.policy);
   const health=()=>f.sql.prepare('SELECT * FROM mikrotik_sync_health').get();
   const measurement=()=>JSON.parse(f.sql.prepare('SELECT measurement FROM mikrotik_sync_monitor').get().measurement);
   native.withNativeApi=async(_env,_id,work)=>work(async q=>q.includes('resource')?[{version:'7.fixture'}]:[{name:'Fixture'}]);
   await run();const verified=measurement();assert.equal(verified.mode,'api');assert.ok(Date.parse(verified.startedAt)<=Date.parse(verified.checkedAt));
   native.withNativeApi=async()=>{throw Error('fixture offline')};
   await run();assert.equal(health().status,'failed');assert.equal(health().tenant_id,tenant);
   const {directConnectionState,directHealthStatement}=require('../app/lib/router-connection-evidence.server.ts');
   assert.equal(directConnectionState('api',undefined,[],[health()],verified,null,null).status,'Offline');
   const second=Math.floor(Date.now()/1000)*1000-1000;
   const stamp=ms=>new Date(second+ms).toISOString();
   const check=(ms,status)=>directHealthStatement(f.env.DB,tenant,{routerId:7},'api_ssl',{checkedAt:stamp(ms),status}).run();
   const ssl=()=>f.sql.prepare("SELECT * FROM mikrotik_sync_health WHERE mode='api_ssl'").get();
   await check(600,'verified');
   assert.equal(directConnectionState('api_ssl',stamp(500),[],[ssl()],null,null,null).status,'Active','Same-second post-save read retains milliseconds');
   await check(800,'failed');await check(700,'verified');await check(800,'verified');
   assert.equal(ssl().status,'failed','Older and tied replies cannot overwrite a failure');
   await check(900,'verified');assert.equal(ssl().status,'verified','A later recheck recovers');
   f.sql.exec("UPDATE mikrotik_managed_routers SET tenant_id='different'; DELETE FROM mikrotik_sync_health;");
   await run();assert.equal(health(),undefined);assert.deepEqual(measurement(),verified);
   f.sql.close();
  }
  // Actual scheduled monitoring and existing D1 lease/revision conditions, with
  // only device I/O synthetic. Controllable timer fires without waiting 12s.
  {
   const f=fixture(['api','api_ssl']),tenant='owner_standalone';
   const monitor=require('../app/lib/mikrotik-monitor.server.ts'),cascade=require('../app/lib/mikrotik-cascade.server.ts');
   const {encryptRouterPassword}=require('../app/lib/mikrotik-credentials.server.ts');
   const {collectorControlKey,collectorControlDefaults}=require('../app/lib/collector-policy.server.ts');
   const oldRest=cascade.withRest,oldFetch=global.fetch,oldTimer=global.setTimeout,oldClear=global.clearTimeout;
   f.env.NID_ENCRYPTION_KEY='12'.repeat(32);
   f.sql.exec(`ALTER TABLE erp_mikrotik_routers ADD COLUMN port INTEGER DEFAULT 8728;
    ALTER TABLE erp_mikrotik_routers ADD COLUMN timeout_seconds INTEGER DEFAULT 30;
    ALTER TABLE erp_mikrotik_routers ADD COLUMN updated_at TEXT DEFAULT '2026-01-01';
    ALTER TABLE mikrotik_router_connection_modes ADD COLUMN endpoint_url TEXT;
    ALTER TABLE mikrotik_router_connection_modes ADD COLUMN updated_at TEXT;
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE network_ingest_routers(id INTEGER,mikrotik_router_id INTEGER,is_active INTEGER);
    CREATE TABLE router_maintenance_policies(router_id INTEGER,tenant_id TEXT,paused INTEGER,revision INTEGER,outage_delay_minutes INTEGER);
    CREATE TABLE mikrotik_sync_schedule(tenant_id TEXT,router_id INTEGER,next_due INTEGER,lease_token TEXT,PRIMARY KEY(tenant_id,router_id));
    CREATE TABLE mikrotik_snmp_profiles(tenant_id TEXT,router_id INTEGER,endpoint TEXT,target TEXT,port INTEGER,module TEXT,auth TEXT,identity TEXT,token_ciphertext TEXT,revision INTEGER);
    CREATE TABLE mikrotik_sync_monitor(tenant_id TEXT,router_id INTEGER,measurement TEXT,PRIMARY KEY(tenant_id,router_id));
    CREATE TABLE mikrotik_sync_health(tenant_id TEXT,router_id INTEGER,mode TEXT,checked_at TEXT,status TEXT,
      identity TEXT,version TEXT,latency_ms INTEGER,detail TEXT,public_ip TEXT,tunnel_ip TEXT,PRIMARY KEY(tenant_id,router_id,mode));
    INSERT INTO mikrotik_sync_schedule VALUES('owner_standalone',7,unixepoch()+120,'fixture-lease');
    INSERT INTO mikrotik_router_connection_modes VALUES(7,'direct_rest',1,1,'https://fixture.invalid/rest','2026-01-01'),(7,'tunnel_rest',1,2,'https://fixture.invalid/rest','2026-01-01');`);
   const token=await encryptRouterPassword('synthetic-exporter-token',f.env.NID_ENCRYPTION_KEY);
   f.sql.prepare('INSERT INTO mikrotik_snmp_profiles VALUES(?,?,?,?,?,?,?,?,?,1)').run(tenant,7,'https://fixture.invalid/snmp','fixture-router',161,'synthetic','read-only','Fixture',token);
   f.policy.interval=30;
   const save=(keys)=>{f.policy.routes.forEach(r=>r.enabled=keys.includes(r.key));f.policy.routes.sort((a,b)=>keys.indexOf(a.key)-keys.indexOf(b.key));f.savePolicy();};
   const scope=()=>({lease:'fixture-lease',revision:f.sql.prepare('SELECT revision FROM mikrotik_sync_policy').get().revision,configJson:JSON.stringify(f.policy)});
   const run=()=>monitor.monitorInPriorityOrder(f.env,tenant,7,f.policy,scope());
   const rows=(table)=>f.sql.prepare('SELECT * FROM '+table).all();
   const reset=()=>f.sql.exec('DELETE FROM mikrotik_sync_monitor; DELETE FROM mikrotik_sync_health; DELETE FROM erp_reliability_state');
   const response=async q=>q.includes('resource')?[{version:'7.fixture'}]:[{name:'Fixture'}];
   let calls=[],seenSignal,timer;
   const adapter=(mode,work,options)=>{assert.equal(options.verifyIdentity,true);assert.ok(options.signal instanceof AbortSignal);seenSignal=options.signal;calls.push(mode);return work(response);};
   native.withNativeApi=async(_e,_id,work,options)=>adapter(options.mode,work,options);
   cascade.withRest=async(_e,_router,mode,work,_tenant,options)=>adapter(mode.mode_key,work,options);
   global.fetch=async(_url,opts)=>{assert.ok(opts.signal instanceof AbortSignal);assert.equal(opts.method,'GET');calls.push('snmp');return new Response('sysName{sysName="Fixture"} 1\nsysUpTime 200');};
   try{
    for(const key of ['api','api_ssl','direct_rest','tunnel_rest','outbound_agent','snmp','cf_direct']){
     reset();save([key]);calls=[];const sample=await run();assert.equal(sample.mode,key);assert.equal(rows('mikrotik_sync_monitor').length,1);assert.deepEqual(calls,key==='outbound_agent'?[]:[key]);
    }
    reset();save(['api','api_ssl']);calls=[];
    // The old draft's blanket five-second deadline would remove this existing
    // fallback budget. Assert the genuine production deadline, not a mock success.
    global.setTimeout=(fn,ms,...args)=>{if(ms===12000){timer=fn;return 'monitor-test-timer';}return oldTimer(fn,ms,...args);};
    global.clearTimeout=id=>{if(id==='monitor-test-timer'){timer=undefined;return;}return oldClear(id);};
    native.withNativeApi=async(_e,_id,work,options)=>{calls.push(options.mode);assert.ok(timer,'existing 12s overall budget');if(options.mode==='api')throw Error('slow first path exhausted its configured attempt');return work(response);};
    assert.equal((await run()).mode,'api_ssl');assert.deepEqual(calls,['api','api_ssl']);assert.equal(timer,undefined);
    reset();calls=[];let entered,settled=0;
    const started=new Promise(resolve=>entered=resolve);
    native.withNativeApi=async(_e,_id,_work,opts)=>{calls.push(opts.mode);seenSignal=opts.signal;return new Promise((_,reject)=>{opts.signal.addEventListener('abort',()=>{settled++;reject(Error('transport closed'));},{once:true});entered();});};
    const pending=run();await started;assert.ok(timer);timer();await assert.rejects(pending,/timed out/);assert.equal(seenSignal.aborted,true);assert.equal(settled,1);assert.deepEqual(calls,['api']);assert.equal(rows('mikrotik_sync_monitor').length,0);assert.equal(rows('mikrotik_sync_health').length,0);assert.equal(rows('erp_reliability_state')[0].failures,1);assert.equal(timer,undefined);
    // A real streaming exporter read must cancel its body and not publish a late measurement.
    reset();save(['snmp']);let streamEntered,streamClosed=0;
    const streamStarted=new Promise(resolve=>streamEntered=resolve);
    global.fetch=async(_url,opts)=>{seenSignal=opts.signal;return new Response(new ReadableStream({pull(){streamEntered();},cancel(){streamClosed++;}}));};
    const streamPoll=run();await streamStarted;assert.ok(timer);timer();await assert.rejects(streamPoll,/timed out/);assert.equal(seenSignal.aborted,true);assert.equal(streamClosed,1);assert.equal(rows('mikrotik_sync_monitor').length,0);
    reset();save(['api']);native.withNativeApi=async(_e,_id,work)=>{const result=await work(response);f.sql.exec('UPDATE mikrotik_sync_policy SET revision=revision+1');return result;};
    await assert.rejects(run(),/configuration changed/);assert.equal(rows('mikrotik_sync_monitor').length,0);assert.equal(rows('mikrotik_sync_health').length,0);assert.equal(rows('erp_reliability_state').length,0);
    native.withNativeApi=async()=>{f.sql.exec("UPDATE mikrotik_sync_schedule SET lease_token='replacement'");throw Error('old route failure');};
    await assert.rejects(run(),/configuration changed/);assert.equal(rows('mikrotik_sync_health').length,0);assert.equal(rows('erp_reliability_state').length,0);
    // A stale lease, OFF or changed tenant never reaches a transport.
    native.withNativeApi=async()=>assert.fail('stale/off/foreign device must not be read');
    assert.equal(await run(),null);f.sql.exec("UPDATE mikrotik_sync_schedule SET lease_token='fixture-lease'");
    f.sql.prepare('INSERT INTO settings VALUES(?,?)').run(collectorControlKey,JSON.stringify({...collectorControlDefaults(),enabled:false}));assert.equal(await run(),null);
    f.sql.exec("DELETE FROM settings; UPDATE mikrotik_managed_routers SET tenant_id='different'");assert.equal(await run(),null);
    console.log('PASS scheduled monitor: six legacy and opt-in CF Direct, preserved 12s fallback, abort to transport and streaming SNMP cleanup, exact lease/revision/tenant/OFF fences and no stale writes.');
   }finally{native.withNativeApi=original;cascade.withRest=oldRest;global.fetch=oldFetch;global.setTimeout=oldTimer;global.clearTimeout=oldClear;f.sql.close();}
  }

 }finally{native.withNativeApi=original;}
 console.log('PASS actual profile API refresh: saved API/Agent priority, standby and stale fallback, read-only push-off operation, tenant/location/revision fences, invalid/empty response preservation, atomic rollback and allowed-mode intersection.');
})().catch(error=>{console.error(error);process.exitCode=1});
