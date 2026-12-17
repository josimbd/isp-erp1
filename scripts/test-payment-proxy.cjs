const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const {DatabaseSync}=require('node:sqlite');
function modules(stubs={}){
 const cache=new Map();
 return function load(name){
  if(stubs[name])return stubs[name];
  if(cache.has(name))return cache.get(name).exports;
  const file=path.join(__dirname,'../app/lib',name+'.ts'),mod={exports:{}};
  cache.set(name,mod);
  const {outputText}=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  new Function('module','exports','require',outputText)(mod,mod.exports,s=>load(s.replace(/^\.\//,'')));
  return mod.exports;
 };
}
const lib=modules()('payment-proxy.server');
function db(){
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec("CREATE TABLE legacy_payment_settings(name TEXT PRIMARY KEY); INSERT INTO legacy_payment_settings VALUES ('unchanged');");
 sqlite.exec("CREATE TABLE collector_hosts(tenant_id TEXT,id TEXT,name TEXT,capabilities TEXT,last_seen_at TEXT,enabled INTEGER,token_hash TEXT); INSERT INTO collector_hosts VALUES ('owner_standalone','11111111-1111-1111-1111-111111111111','Fixture','[]',NULL,1,'reserved');");
 const migration=fs.readFileSync(path.join(__dirname,'../migrations/2026-12-17-payment-proxy.sql'),'utf8');
 sqlite.exec(migration);sqlite.exec(migration);
 const st=(s,args=[])=>({
  bind:(...params)=>st(s,params),
  all:async()=>({results:sqlite.prepare(s).all(...args)}),
  first:async()=>sqlite.prepare(s).get(...args)??null,
  run:async()=>({meta:sqlite.prepare(s).run(...args)}),
  raw:()=>[s,args],
 });
 return {sqlite,prepare:s=>st(s),batch:async statements=>{
  sqlite.exec('BEGIN');try{
   const result=statements.map(statement=>{const [sql,args]=statement.raw();const r=sqlite.prepare(sql).run(...args);return {meta:r};});
   sqlite.exec('COMMIT');return result;
  }catch(e){sqlite.exec('ROLLBACK');throw e;}
 }};
}
function env(){
 return {DB:db(),PAYMENT_POLICY_MODE:'owner_standalone',PAYMENT_PROXY_VAULT_KEY:'ab'.repeat(32),
  PAYMENT_PROXY_ALLOWED_ORIGINS:JSON.stringify(['https://primary.example.test:8443','https://backup.example.test']),
  PAYMENT_PROXY_PROVIDER_ROUTES:JSON.stringify({bkash:{origin:'https://gateway.example.test',paths:{'/verify':{method:'POST',readOnly:true},'/execute':{method:'POST'},'/verify/payment/:id':{method:'GET',readOnly:true}}}})};
}
async function set(e,slot,origin,enabled=true,tenant='owner_standalone'){
 const vault=await lib.sealProxySecret(e,tenant,slot);
 await e.DB.prepare(`INSERT INTO payment_proxy_configs(tenant_id,slot,label,endpoint,collector_id,enabled,revision,encrypted_credentials,encryption_iv,updated_ms,updated_by)
 VALUES(?,?,?,?,?,?,?,?,?,?,1)`).bind(tenant,slot,'Fixture',origin,slot==='backup'?'11111111-1111-1111-1111-111111111111':null,Number(enabled),slot,vault.encrypted_credentials,vault.encryption_iv,Date.now()).run();
 return vault;
}
const tenant='owner_standalone';
test('additive repeatable migration leaves existing tables intact; tenant columns isolate the same slots',async()=>{
 const e=env();
 await set(e,'primary','https://primary.example.test:8443');
 await set(e,'primary','https://backup.example.test',true,'tenant-two');
 const [only]=await lib.readProxyRows(e,tenant);
 assert.equal(only.endpoint,'https://primary.example.test:8443');
 assert.equal((await lib.readProxyRows(e,'tenant-two'))[0].endpoint,'https://backup.example.test');
 assert.equal(e.DB.sqlite.prepare('SELECT name FROM legacy_payment_settings').get().name,'unchanged');
});
test('reject unapproved origins, URL tricks and unregistered methods/paths',async()=>{
 const e=env();
 for(const url of ['https://169.254.169.254','http://primary.example.test:8443','https://evil.test@primary.example.test:8443','https://primary.example.test:8443/foo','https://primary.example.test:8443?x=1','https://primary.example.test:8443/#anchor'])
   assert.equal(lib.approvedProxyOrigin(e,url,null),null,url);
 assert.equal(lib.approvedProxyOrigin(e,'https://primary.example.test',8443),'https://primary.example.test:8443');
 assert.equal(lib.approvedProxyOrigin(e,'https://primary.example.test:8443',443),null);
 for(const p of ['//bad.test','/x/../verify','/%2fverify','/verify?path=x','/not-registered'])assert.equal(lib.parseProviderRoute(e,'bkash',p,'POST'),null);
 assert.equal(lib.parseProviderRoute(e,'bkash','/verify','GET'),null);
 assert.equal(lib.parseProviderRoute(e,'bkash','/verify/payment/FIXTURE-123','GET').readOnly,true);
 for(const p of ['/verify/payment/x','/verify/payment/abcd/other','/verify/payment/abc.def'])assert.equal(lib.parseProviderRoute(e,'bkash',p,'GET'),null);
 const fetch=lib.createPaymentProxyFetcher(e,async()=>assert.fail('must not send'));
 await assert.rejects(fetch('tenant-two','bkash','/verify',{method:'POST'}),/tenant mismatch/);
});
test('both off use trusted direct origin, never send proxy header, never follow redirects',async()=>{
 const e=env();
 await set(e,'primary','https://primary.example.test:8443',false);
 const fetch=lib.createPaymentProxyFetcher(e,async (url,options)=>{
  assert.equal(url,'https://gateway.example.test/verify');assert.equal(options.redirect,'error');
  assert.equal(options.headers.get('x-proxy-secret'),null);assert.equal(options.headers.get('cookie'),null);
  return Response.json({ok:true});
 });
 assert.equal((await fetch(tenant,'bkash','/verify',{method:'POST',headers:{'X-Proxy-Secret':'untrusted','Cookie':'untrusted'}})).status,200);
});
test('read-only inquiry falls back once, sending the matching proxy token; enabled routes never leak to direct',async()=>{
 const e=env();
 const p=await set(e,'primary','https://primary.example.test:8443'),b=await set(e,'backup','https://backup.example.test');
 const calls=[];
 const fetch=lib.createPaymentProxyFetcher(e,async (url,options)=>{
  calls.push(url);
  assert.equal(options.headers.get('x-proxy-secret'),calls.length===1?p.secret:b.secret);
  assert.equal(options.headers.get('authorization'),'provider-token');
  assert.equal(options.redirect,'error');
  return new Response(null,{status:calls.length===1?503:200});
 });
 assert.equal((await fetch(tenant,'bkash','/verify',{method:'POST',headers:{Authorization:'provider-token'},body:'{}'})).status,200);
 assert.deepEqual(calls,['https://primary.example.test:8443/bkash/verify','https://backup.example.test/bkash/verify']);
 assert.equal(e.DB.sqlite.prepare("SELECT kind FROM payment_proxy_events").get().kind,'failover');
 const down=lib.createPaymentProxyFetcher(e,async url=>{assert.notEqual(new URL(url).origin,'https://gateway.example.test');throw Error('network');});
 await assert.rejects(down(tenant,'bkash','/verify',{method:'POST'}),/proxies unavailable/);
});
test('execute timeout is ambiguous, not replayed on another endpoint',async()=>{
 const e=env();await set(e,'primary','https://primary.example.test:8443');await set(e,'backup','https://backup.example.test');
 let calls=0;
 const fetch=lib.createPaymentProxyFetcher(e,async()=>{calls++;throw Error('connection timed out');});
 await assert.rejects(fetch(tenant,'bkash','/execute',{method:'POST',body:'{}'}),lib.PaymentProxyOutcomeUnknown);
 assert.equal(calls,1);
 assert.equal(e.DB.sqlite.prepare("SELECT kind FROM payment_proxy_events").get().kind,'outcome_unknown');
});
test('copied ciphertext cannot be unsealed in another tenant or slot',async()=>{
 const e=env();const vault=await set(e,'primary','https://primary.example.test:8443');
 assert.ok(!vault.encrypted_credentials.includes(vault.secret));
 await set(e,'backup','https://backup.example.test');
 e.DB.sqlite.prepare('UPDATE payment_proxy_configs SET encrypted_credentials=?,encryption_iv=? WHERE slot=?').run(vault.encrypted_credentials,vault.encryption_iv,'backup');
 const row=(await lib.readProxyRows(e,tenant))[1];
 let calls=0;const status=await lib.testPaymentProxy(e,row,1000,async()=>{calls++;return Response.json({ready:true});});
 assert.equal(status.state,'offline');assert.equal(calls,0);
});
test('health uses fixed path, does not invent outbound IP, retention deletes only tenant rows',async()=>{
 const e=env();await set(e,'primary','https://primary.example.test:8443');
 const row=(await lib.readProxyRows(e,tenant))[0];
 const reply=value=>{const body=JSON.stringify(value);return new Response(body,{headers:{'content-length':String(Buffer.byteLength(body))}});};
 let status=await lib.testPaymentProxy(e,row,1000,async (u,opts)=>{
  assert.ok(opts.headers.has('x-proxy-secret'));
  if(u.endsWith('/egress'))return new Response(null,{status:404});
  assert.equal(u,'https://primary.example.test:8443/_jupiter/payment-proxy/health');
  return reply({ready:true,outboundIp:'8.8.4.4'});
 });
 assert.equal(status.state,'online');assert.equal(status.outboundIp,null);
 status=await lib.testPaymentProxy(e,row,1000,async u=>reply(u.endsWith('/egress')?{ip:'10.0.0.1'}:{ready:true}));
 assert.equal(status.outboundIp,null);
 status=await lib.testPaymentProxy(e,row,1000,async u=>reply(u.endsWith('/egress')?{ip:'8.8.4.4'}:{ready:true}));
 assert.equal(status.outboundIp,'8.8.4.4');
 e.DB.sqlite.exec("INSERT INTO payment_proxy_events VALUES ('other','primary','r','health_online',1,0,10,NULL),('owner_standalone','primary','r','health_online',1,0,10,NULL)");
 await lib.pruneProxyEvents(e);
 assert.deepEqual(e.DB.sqlite.prepare('SELECT tenant_id FROM payment_proxy_events WHERE occurred_ms=0').all().map(x=>x.tenant_id),['other']);
});
function route(e,staff={role:'admin',staffId:1}){
 const code=fs.readFileSync(path.join(__dirname,'../app/routes/api.payment-proxy.settings.ts'),'utf8');
 const out=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const mod={exports:{}};
 const libLoader=modules();
 const imports={
  '../lib/auth.server':{getStaffSession:async()=>staff,isSameOrigin:r=>r.headers.get('origin')==='https://erp.example.test'},
  '../lib/installation-identity.server':{installationTenant:()=>tenant},
  '../lib/payment-settings-access.server':{canManageMfs:(s,t,unscoped)=>!!t&&unscoped&&s.role==='admin',canViewPaymentSettings:()=>true,paymentBranchScope:async (_,s)=>s.scoped?[{branch_id:4}]:null},
  '../lib/payment-tenant-policy.server':libLoader('payment-tenant-policy.server'),
  '../lib/payment-proxy.server':lib,
 };
 new Function('module','exports','require',out)(mod,mod.exports, s=>{assert.ok(imports[s],s);return imports[s];});
 const origin='https://erp.example.test';
 return {
  get:()=>mod.exports.loader({context:{cloudflare:{env:e}},request:new Request(origin+'/api/payment-proxy/settings')}),
  post:(data,from=origin)=>mod.exports.action({context:{cloudflare:{env:e}},request:new Request(origin+'/api/payment-proxy/settings',{method:'POST',headers:{origin:from,'Content-Type':'application/json'},body:JSON.stringify(data)})}),
 };
}
test('settings API rejects absent staff, branch scope and cross-origin mutation independent of UI',async()=>{
 const e=env();
 assert.equal((await route(e,null).get()).status,401);
 assert.equal((await route(e,{role:'admin',staffId:1,scoped:true}).get()).status,403);
 assert.equal((await route(e,{role:'staff',staffId:2}).get()).status,403);
 assert.equal((await route(e).post({slot:'primary',intent:'rotate'},'https://unrelated.example.test')).status,403);
 assert.deepEqual(await lib.readProxyRows(e,tenant),[]);
});
test('settings API drafts safely, rejects untested activation and never returns saved token in GET',async()=>{
 const e=env();
 const api=route(e);
 const settings={intent:'save',slot:'primary',label:'Fixture',endpoint:'https://primary.example.test:8443',port:null,timeoutMs:4000};
 assert.equal((await api.post({...settings,enabled:true})).status,409);
 let response=await api.post({...settings,enabled:false,tenant_id:'other'});
 assert.equal(response.status,200);
 const {secret}=await response.json();
 assert.match(secret,/^[0-9a-f]{64}$/);
 assert.equal((await lib.readProxyRows(e,'other')).length,0);
 assert.equal((await api.post({...settings,enabled:true})).status,409);
 response=await api.get();
 assert.equal(response.status,200);
 const raw=await response.text();
 assert.ok(!raw.includes(secret));
 assert.equal(JSON.parse(raw).slots.primary.enabled,false);
 const [row]=await lib.readProxyRows(e,tenant);
 await lib.proxyEvent(e,row,'health_online',32,null);
 assert.equal((await api.post({...settings,enabled:true})).status,200);
 assert.equal((await api.post({intent:'rotate',slot:'primary'})).status,409);
 assert.equal((await api.post({...settings,enabled:false})).status,200);
 assert.notEqual((await (await api.post({intent:'rotate',slot:'primary'})).json()).secret,secret);
 assert.equal((await api.post({...settings,enabled:true})).status,409);
});
test('revoking the selected backup collector does not send to it or silently fall back to direct',async()=>{
 const e=env();await set(e,'backup','https://backup.example.test');
 e.DB.sqlite.exec('UPDATE collector_hosts SET enabled=0');
 const fetch=lib.createPaymentProxyFetcher(e,async()=>assert.fail('an unavailable backup must not send'));
 await assert.rejects(fetch(tenant,'bkash','/verify',{method:'POST'}),/proxies unavailable/);
});
test('health probe reservation rejects a duplicate before an outbound call',async()=>{
 const e=env();await set(e,'primary','https://primary.example.test:8443');
 const row=(await lib.readProxyRows(e,tenant))[0];
 e.DB.sqlite.prepare("INSERT INTO payment_proxy_events(tenant_id,slot,revision,kind,bucket,occurred_ms) VALUES(?,?,?,'health_probe',?,?)").run(tenant,row.slot,row.revision,Math.floor(Date.now()/15000),Date.now());
 assert.equal((await route(e).post({slot:'primary',intent:'test'})).status,429);
});
test('an unprovisioned installation cannot create settings and never triggers a network probe',async()=>{
 const e=env();
 delete e.PAYMENT_PROXY_VAULT_KEY;
 const api=route(e);
 const result=await api.post({intent:'save',slot:'primary',label:'Fixture',endpoint:'https://primary.example.test:8443',enabled:false,timeoutMs:4000});
 assert.equal(result.status,503);
 for(const table of ['payment_proxy_configs','payment_proxy_preferences','payment_proxy_events'])
  assert.equal(e.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM '+table).get().n,0);
 assert.equal(e.DB.sqlite.prepare('SELECT name FROM legacy_payment_settings').get().name,'unchanged');
});
test('saving a disabled draft does not enqueue installs or send provider or proxy requests',async()=>{
 const e=env(),api=route(e);
 e.DB.sqlite.exec('CREATE TABLE collector_host_actions(id TEXT);');
 let observedRequest=0;
 const before=global.fetch;
 global.fetch=async()=>{observedRequest++;throw Error('No outbound request expected');};
 try{
  const result=await api.post({intent:'save',slot:'primary',label:'Fixture',endpoint:'https://primary.example.test:8443',enabled:false,timeoutMs:4000});
  assert.equal(result.status,200);
  assert.equal(observedRequest,0);
  assert.equal(e.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM collector_host_actions').get().n,0);
  assert.equal(e.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM payment_proxy_events').get().n,0);
  const received=[];
  const fetch=lib.createPaymentProxyFetcher(e,async(url)=>{received.push(url);return Response.json({ok:true});});
  await fetch(tenant,'bkash','/verify',{method:'POST'});
  assert.deepEqual(received,['https://gateway.example.test/verify']);
 }finally{global.fetch=before;}
});
