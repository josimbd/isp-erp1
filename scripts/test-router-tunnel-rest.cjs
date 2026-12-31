// Signed private REST relay plus the existing ERP REST adapter. SQLite, real
// Ed25519/AES-GCM and synthetic HTTP only; no live router or VPN acceptance.
const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript'),crypto=require('node:crypto'),{DatabaseSync}=require('node:sqlite');
require.extensions['.ts']=(module,file)=>module._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const {relayTunnelRest,canonicalTunnelJson}=require('../app/lib/router-tunnel-bridge.server.ts');
const {withRest,routerFor,modesFor,routerOperationFailure}=require('../app/lib/mikrotik-cascade.server.ts');
const {encryptRouterPassword,routerEndpointCredentialScope}=require('../app/lib/mikrotik-credentials.server.ts');
const {legacyPolicy}=require('../app/lib/mikrotik-workspace.ts');
const {verifyTransportIdentity}=require('../app/lib/mikrotik-transport-identity.server.ts');
const key=()=>crypto.generateKeyPairSync('ed25519'),erp=key(),host=key(),b64=value=>Buffer.from(value).toString('base64url');
const tenant='owner_standalone',profileId='11111111-1111-4111-8111-111111111111',generation='22222222-2222-4222-8222-222222222222',created='33333333-3333-4333-8333-333333333333';
const address='10.77.20.2',connection={tenantIds:[tenant],hostId:'fixture-host',keyId:'fixture-erp',endpoint:'https://control.fixture.invalid',privateKeyPkcs8:b64(erp.privateKey.export({format:'der',type:'pkcs8'})),responseKeys:[{keyId:'fixture-host-key',publicKey:b64(host.publicKey.export({format:'der',type:'spki'}).subarray(-32))}]};
const bridge={ROUTER_TUNNEL_BRIDGE_CONFIG:JSON.stringify({schemaVersion:1,connections:[connection]})};
const scope={schemaVersion:1,tenantId:tenant,routerId:7,profileId,generation,transport:'direct_rest',port:443,serverName:address,timeoutMs:1000,
  path:'/rest/interface?.proplist=name,running',method:'GET',authorization:'Basic '+Buffer.from('fixture-user:fixture-secret').toString('base64'),body:null};
const originalFetch=global.fetch;
let calls=0,change=null,responseChange=null,handler=()=>({status:200,payload:'[{"name":"ether-fixture","running":"true"}]'}),lastRequest;
global.fetch=async(url,options)=>{
  calls++;options.signal.throwIfAborted();assert.equal(url,connection.endpoint+'/v1/router-tunnels/rest');assert.equal(options.method,'POST');assert.equal(options.redirect,'error');
  const input=JSON.parse(options.body),{signature,...unsigned}=input;lastRequest=input;
  assert(crypto.verify(null,Buffer.from(canonicalTunnelJson(unsigned)),erp.publicKey,Buffer.from(signature,'base64url')));
  assert.equal(input.operation,'rest');assert.equal(input.path,'/v1/router-tunnels/rest');assert(!Object.hasOwn(input.body,'address'),'Host reservation chooses the destination');
  const reply=await handler(input.body),payload=Buffer.from(reply.payload??''),status=reply.status,contentType=reply.contentType??'application/json';
  const receipt={schemaVersion:1,hostId:connection.hostId,keyId:'fixture-host-key',timestamp:new Date().toISOString(),nonce:input.nonce,operation:input.operation,path:input.path,
    requestHash:crypto.createHash('sha256').update(canonicalTunnelJson(unsigned)).digest('hex'),status,
    body:reply.error??{schemaVersion:1,tenantId:input.body.tenantId,routerId:input.body.routerId,profileId:input.body.profileId,generation:input.body.generation,
      transport:input.body.transport,port:input.body.port,serverName:input.body.serverName,address,status,contentType,bodySha256:crypto.createHash('sha256').update(payload).digest('hex'),
      bodyLength:payload.length,checkedAt:new Date().toISOString(),code:'private_rest_response'}};
  change?.(receipt);
  const signed={...receipt,signature:b64(crypto.sign(null,Buffer.from(canonicalTunnelJson(receipt)),host.privateKey))};
  if(reply.error)return Response.json(signed,{status});
  const result={status,headers:new Headers({'Content-Type':contentType,'X-Jupiter-VPN-Response':b64(Buffer.from(canonicalTunnelJson(signed))),
    'Set-Cookie':'fixture=never-forward','Location':'https://foreign.invalid','Content-Encoding':'identity'}),payload};
  responseChange?.(result);
  return new Response([204,205,304].includes(result.status)?null:result.payload,{status:result.status,headers:result.headers});
};
function database(){
  const sql=new DatabaseSync(':memory:');sql.exec(`CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
    INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,host TEXT,username TEXT,password_ciphertext TEXT,timeout_seconds INTEGER,connection_mode TEXT,is_active INTEGER);
    CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER,is_active INTEGER,last_seen_at TEXT);
    CREATE TABLE mikrotik_managed_routers(tenant_id TEXT,router_id INTEGER,endpoints_json TEXT,created_operation TEXT,revision INTEGER);
    CREATE TABLE mikrotik_sync_policy(tenant_id TEXT,router_id INTEGER,config_json TEXT,revision INTEGER);
    CREATE TABLE mikrotik_router_connection_modes(router_id INTEGER,mode_key TEXT,enabled INTEGER,priority INTEGER,endpoint_url TEXT,rest_username TEXT,rest_ciphertext TEXT,
      health_status TEXT,updated_at TEXT,last_checked_at TEXT,last_error TEXT,latency_ms INTEGER,is_active_route INTEGER);
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);`);
  const db={prepare(query){let values=[];return {bind(...args){values=args;return this;},async first(column){const row=sql.prepare(query).get(...values)??null;return column?row?.[column]??null:row;},
    async all(){return {results:sql.prepare(query).all(...values)};},async run(){const result=sql.prepare(query).run(...values);return {meta:{changes:Number(result.changes)},results:[]};}};},
    async batch(statements){sql.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());sql.exec('COMMIT');return results;}catch(error){sql.exec('ROLLBACK');throw error;}}};
  return {sql,db};
}
(async()=>{
  let sql;
  try{
    let response=await relayTunnelRest(bridge,scope,address);
    assert.deepEqual(await response.json(),[{name:'ether-fixture',running:'true'}]);
    for(const header of ['Set-Cookie','Location','Content-Encoding','X-Jupiter-VPN-Response'])assert.equal(response.headers.get(header),null,'Gateway headers are not forwarded');
    for(const mutate of [r=>r.body.tenantId='foreign',r=>r.body.routerId=8,r=>r.body.generation=crypto.randomUUID(),r=>r.body.address='10.77.20.3',r=>r.body.transport='api',
      r=>r.body.port=444,r=>r.body.serverName='foreign.invalid',r=>r.body.bodyLength++,r=>r.body.bodySha256='0'.repeat(64),r=>r.body.checkedAt='2000-01-01T00:00:00Z',
      r=>r.body.contentType='text/html',r=>r.nonce='foreign',r=>r.requestHash='0'.repeat(64),r=>r.status=201]){
      change=mutate;const before=calls;await assert.rejects(relayTunnelRest(bridge,scope,address),/could not be verified/);assert.equal(calls,before+1);
    }change=null;
    responseChange=r=>r.payload=Buffer.from('tampered body');await assert.rejects(relayTunnelRest(bridge,scope,address),/could not be verified/);responseChange=null;
    change=r=>r.body.bodyLength=16777217;await assert.rejects(relayTunnelRest(bridge,scope,address),/could not be verified/);change=null;
    for(const status of [204,205,304]){handler=()=>({status,payload:''});response=await relayTunnelRest(bridge,scope,address);assert.equal(response.status,status);assert.equal(response.body,null);}
    handler=()=>({status:502,error:{schemaVersion:1,ok:false,code:'private_tls_validation_failed',message:'raw secret=fixture-never-expose'}});
    await assert.rejects(relayTunnelRest(bridge,scope,address),error=>{assert.equal(routerOperationFailure(error),'TLS certificate validation failed on the private router connection.');assert(!error.message.includes('fixture-never-expose'));return true;});
    handler=()=>{throw Error('unknown mutation outcome fixture-only-secret');};let before=calls;
    await assert.rejects(relayTunnelRest(bridge,{...scope,method:'PATCH',path:'/rest/ppp/secret/*4',body:'{"disabled":"true"}'},address),/could not be verified/);
    assert.equal(calls,before+1,'An uncertain mutation is never replayed');
    const cancelled=new AbortController();cancelled.abort();before=calls;await assert.rejects(relayTunnelRest(bridge,scope,address,cancelled.signal));assert.equal(calls,before);
    for(const invalid of [{...scope,path:'/rest/system/script#fragment'},{...scope,path:'/rest/ppp/secret\n'},{...scope,method:'TRACE'},{...scope,authorization:'Bearer nope'}]){
      before=calls;await assert.rejects(relayTunnelRest(bridge,invalid,address));assert.equal(calls,before);
    }

    const fixture=database();sql=fixture.sql;const env={...bridge,DB:fixture.db,PAYMENT_POLICY_MODE:'owner_standalone',NID_ENCRYPTION_KEY:'ab'.repeat(32)},policy=legacyPolicy([],true);
    const cipher=await encryptRouterPassword('fixture-secret',env.NID_ENCRYPTION_KEY,routerEndpointCredentialScope(tenant,7,created,'direct_rest'));
    sql.prepare('INSERT INTO erp_mikrotik_routers VALUES(?,?,?,?,?,?,?,1)').run(7,'fixture-router',address,'fixture-user',cipher,3,'api_ssl');
    sql.prepare('INSERT INTO mikrotik_managed_routers VALUES(?,?,?,?,1)').run(tenant,7,'{}',created);
    sql.prepare('INSERT INTO mikrotik_sync_policy VALUES(?,?,?,1)').run(tenant,7,JSON.stringify(policy));
    sql.prepare('INSERT INTO mikrotik_router_connection_modes VALUES(?,?,1,1,?,?,?,\'connected\',\'2026-12-03 00:00:00\',NULL,NULL,NULL,1)')
      .run(7,'direct_rest','https://'+address+'/rest','fixture-user',cipher);
    const profile={version:1,tenantId:tenant,routerId:7,profileId,generation,address,createdOperation:created,state:'connected'},profileKey='mikrotik.tunnel.profile.v1.'+crypto.createHash('sha256').update(tenant).digest('hex')+'.7';
    const save=()=>sql.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(profileKey,JSON.stringify(profile));save();
    const paths=[];let failCommand=false,retireOnRead=false,mismatch=false;
    handler=body=>{
      assert.equal(body.authorization,scope.authorization,'Existing scope-bound encrypted REST credential is used');paths.push([body.method,body.path]);
      const path=body.path.split('?')[0];
      if(path==='/rest/system/resource')return {status:200,payload:JSON.stringify([{version:'7.24.5','board-name':'CHR'}])};
      if(path==='/rest/system/identity')return {status:200,payload:'[{"name":"fixture-router"}]'};
      if(path==='/rest/system/routerboard')return {status:200,payload:'[]'};
      if(path==='/rest/system/license')return {status:200,payload:JSON.stringify([{'system-id':mismatch?'FOREIGN-SYSTEM':'FIXTURE-SYSTEM'}])};
      if(path==='/rest/interface'){
        if(retireOnRead){profile.state='retiring';save();}
        return {status:200,payload:'[{"name":"ether-fixture","running":"true","password":"must-not-leak"}]'};
      }
      if(path==='/rest/interface/monitor-traffic'){
        assert.equal(body.method,'POST');assert.deepEqual(JSON.parse(body.body),{interface:'ether-fixture',once:'true'});
        return {status:200,payload:'[{"name":"ether-fixture","rx-bits-per-second":"0","tx-bits-per-second":"64"}]'};
      }
      if(path==='/rest/ppp/secret/*4'){
        assert.equal(body.method,'PATCH');assert.deepEqual(JSON.parse(body.body),{disabled:'true'});
        return failCommand?{status:403,payload:'{"detail":"not enough permissions; fixture-private-detail"}'}:{status:200,payload:'{".id":"*4","disabled":"true"}'};
      }
      if(path==='/rest/ppp/active/*5'){assert.equal(body.method,'DELETE');return {status:204,payload:''};}
      assert.fail('Unexpected fixture operation '+body.method+' '+path);
    };
    const router=await routerFor(env.DB,7,tenant),mode=(await modesFor(env.DB,7,tenant))[0];
    await withRest(env,router,mode,call=>verifyTransportIdentity(env,tenant,7,'direct_rest',call,{enrollActorId:1}),tenant);
    await withRest(env,router,mode,async call=>{
      assert.deepEqual(await call('/interface?.proplist=name,running'),[{name:'ether-fixture',running:'true'}]);
      assert.deepEqual(await call('/interface/monitor-traffic?interface=ether-fixture&once=true'),[{name:'ether-fixture','rx-bits-per-second':'0','tx-bits-per-second':'64'}]);
      await call('/ppp/secret/*4','PATCH',{disabled:'true'});assert.equal(await call('/ppp/active/*5','DELETE'),null);
    },tenant,{verifyIdentity:true});
    assert.equal(lastRequest.body.transport,'direct_rest');assert.equal(lastRequest.body.serverName,address);
    failCommand=true;await assert.rejects(withRest(env,router,mode,call=>call('/ppp/secret/*4','PATCH',{disabled:'true'}),tenant),error=>{
      assert.equal(routerOperationFailure(error),'Router REST HTTP 403: permission denied.');assert(!error.message.includes('fixture-private-detail'));return true;
    });failCommand=false;
    let writes=paths.filter(([method])=>method==='PATCH').length;mismatch=true;
    await assert.rejects(withRest(env,router,mode,call=>call('/ppp/secret/*4','PATCH',{disabled:'true'}),tenant),/hardware identity does not match/);mismatch=false;
    assert.equal(paths.filter(([method])=>method==='PATCH').length,writes,'Existing hardware identity check still precedes the writer');
    retireOnRead=true;await assert.rejects(withRest(env,router,mode,async call=>{
      await call('/interface?.proplist=name,running');await call('/ppp/secret/*4','PATCH',{disabled:'true'});
    },tenant,{verifyIdentity:true}),/tunnel changed during/);
    assert.equal(paths.filter(([method])=>method==='PATCH').length,writes,'A retiring profile cannot dispatch a later REST mutation');
    profile.state='connected';save();before=calls;
    await assert.rejects(withRest(env,router,mode,call=>call('/system/script?.proplist=source'),tenant),/Unsupported router fields/);assert.equal(calls,before,'Existing resource allowlist still rejects scripts');
    await assert.rejects(withRest(env,router,mode,()=>null,'foreign'),/tenant mismatch/);
    // Actual monitoring -> REST adapter -> private relay fetch cancellation.
    const {monitorPath}=require('../app/lib/mikrotik-monitor.server.ts'),previousFetch=global.fetch;
    try{
      for(const privatePath of [true,false]){
        if(!privatePath)sql.prepare("UPDATE mikrotik_router_connection_modes SET endpoint_url=? WHERE router_id=7").run('https://fixture.invalid/rest');
        const controller=new AbortController();let called=0,signalSeen;
        global.fetch=async(url,opts)=>{called++;assert.ok(String(url).startsWith(privatePath?connection.endpoint:'https://fixture.invalid/rest/'));signalSeen=opts.signal;
          return new Promise((_,reject)=>{opts.signal.addEventListener('abort',()=>reject(Error('fixture HTTP aborted')),{once:true});controller.abort();});};
        await assert.rejects(monitorPath(env,tenant,7,policy,'direct_rest',controller.signal));
        assert.equal(called,1);assert.equal(signalSeen.aborted,true);
      }
    }finally{global.fetch=previousFetch;}
    console.log('PASS real monitorPath -> direct REST / private relay: single authenticated fetch signal aborted, no retry');
    console.log('PASS private REST: signed response/body/status/identity binding, bounded bodies, TLS diagnostics, exact saved credentials, native allowlists and identity, sanitized MikroTik errors, no replay and retirement-before-write.');
  }finally{global.fetch=originalFetch;sql?.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
