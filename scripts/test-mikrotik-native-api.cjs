// Exercise the production RouterOS wire parser and native adapter, using bounded
// synthetic streams and SQLite. No live router or production credential is used.
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {DatabaseSync}=require("node:sqlite");
const Module=require("node:module");
const ts=require("typescript");
require.extensions[".ts"]=(module,filename)=>module._compile(ts.transpileModule(readFileSync(filename,"utf8"),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);
const {RouterSentenceReader,routerCommand,RouterApiCommandError}=require("../app/lib/mikrotik-wire.server.ts");
const {routerOperationFailure,dispatchPppoe}=require("../app/lib/mikrotik-cascade.server.ts");

// A fixture encoder independent of the production serializer; every fixture
// word in these cases is deliberately below the two-byte length boundary.
function frame(...words){
  return Buffer.concat([...words.flatMap(word=>{
    const data=Buffer.from(word,"utf8");assert.ok(data.length<16384);
    return [data.length<128?Buffer.from([data.length]):Buffer.from([0x80|(data.length>>8),data.length&255]),data];
  }),Buffer.from([0])]);
}
function streamReader(data,chunk=3){
  let offset=0;
  return new RouterSentenceReader(new ReadableStream({pull(controller){
    if(offset>=data.length)return controller.close();
    controller.enqueue(data.subarray(offset,offset+=chunk));
  }}).getReader());
}
const sink=()=>new WritableStream({write(){}}).getWriter();

async function wireTests(){
  const records=Buffer.concat([frame("!re","=name=গ্রাহক=é","=disabled=false"),frame("!done")]);
  assert.deepEqual(await routerCommand(sink(),streamReader(records,1),["/ppp/secret/print","=.proplist=name,disabled"]),[
    {name:"গ্রাহক=é",disabled:"false"},
  ],"Byte fragmentation and non-ASCII values preserve the actual record");

  const trap=streamReader(Buffer.concat([
    frame("!trap","=message=SECRET-MUST-NOT-ESCAPE"),frame("!done"),
    frame("!re","=name=after-trap"),frame("!done"),
  ]));
  await assert.rejects(routerCommand(sink(),trap,["/ppp/secret/print"]),error=>
    error.message==="Router API rejected the request."&&!error.message.includes("SECRET"));
  assert.deepEqual(await routerCommand(sink(),trap,["/system/identity/print"]),[{name:"after-trap"}],
    "A failed command drains its !done, so it cannot falsely confirm the next command");
  for(const [message,reason] of [["not enough permissions (9)","permission"],["invalid user name or password (6)","authentication"],["no such item (4)","missing_record"],["SECRET-MUST-NOT-ESCAPE","rejected"]]){
    await assert.rejects(routerCommand(sink(),streamReader(Buffer.concat([frame("!trap","=message="+message,"=category=7"),frame("!done")])),
      ["/ppp/secret/set","=.id=*1","=disabled=true"]),error=>{
        assert(error instanceof RouterApiCommandError);assert.equal(error.reason,reason);assert.equal(error.operation,"/ppp/secret/set");
        const detail=routerOperationFailure(error);assert(!detail.includes("SECRET"));assert(detail.includes("/ppp/secret/set"));
        if(reason==="permission")assert.match(detail,/permission denied/);
        return true;
      });
  }
  assert.deepEqual(await routerCommand(sink(),streamReader(Buffer.concat([frame("!empty"),frame("!done")])),["/ppp/active/print"]),[],
    "RouterOS 7.18+ empty replies remain compatible");
  await assert.rejects(routerCommand(sink(),streamReader(frame("!fatal","=message=PRIVATE")),["/login"]),
    error=>error.message==="Router API closed the connection after rejecting the request.");
  await assert.rejects(routerCommand(sink(),streamReader(frame("!done","=ret=unverified-legacy-challenge")),["/login"]),/login was not confirmed/);
  await assert.rejects(routerCommand(sink(),streamReader(Buffer.concat([frame("!re","=name=first","=name=second"),frame("!done")])),["/system/identity/print"]),/Ambiguous/);
  await assert.rejects(routerCommand(sink(),streamReader(frame("!unknown")),["/system/identity/print"]),/Unsupported/);
  const poisoned=streamReader(Buffer.concat([frame("!unknown"),frame("!done")]));let poisonedWrites=0;
  const poisonSink=new WritableStream({write(){poisonedWrites++;}}).getWriter();
  await assert.rejects(routerCommand(poisonSink,poisoned,["/system/identity/print"]),/Unsupported/);
  await assert.rejects(routerCommand(poisonSink,poisoned,["/ppp/secret/remove","=.id=*1"]),/cannot be reused/);
  assert.equal(poisonedWrites,1,"A malformed response poisons the connection before another operation can be sent");
  await assert.rejects(streamReader(Buffer.from([0xf0,0x7f,0xff,0xff,0xff])).sentence(),/exceeds the supported limit/,
    "An attacker-controlled word length fails before allocation or body read");
  await assert.rejects(streamReader(Buffer.from([0xf8])).sentence(),/Unsupported/);
  await assert.rejects(streamReader(Buffer.from([2,0xc0,0xaf,0])).sentence(),/Invalid RouterOS API text/);
  const many=Buffer.concat([...Array.from({length:5001},(_,i)=>frame("!re",`=name=fixture-${i}`,"=service=pppoe")),frame("!done")]);
  assert.equal((await routerCommand(sink(),streamReader(many,257),["/ppp/secret/print","=.proplist=name,service"])).length,5001,
    "Response bounds still permit a large production-sized inventory");
  console.log("PASS native wire: fragmented UTF-8, 5,001 rows, empty replies, trap draining, sanitized errors and malformed-frame bounds");
}

function database(){
  const sql=new DatabaseSync(":memory:");
  const db={prepare(query){const statement=sql.prepare(query);let args=[];return {
    bind(...values){args=values;return this;},
    async first(column){const row=statement.get(...args);return column?row?.[column]??null:row??null;},
    async all(){return {results:statement.all(...args)};},
    async run(){const results=statement.all(...args);return {results,meta:{changes:sql.prepare("SELECT changes() AS n").get().n}};},
  };},async batch(statements){sql.exec("BEGIN");try{const result=[];for(const statement of statements)result.push(await statement.run());sql.exec("COMMIT");return result;}catch(error){sql.exec("ROLLBACK");throw error;}}};
  sql.exec(`CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
    INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,host TEXT,port INTEGER,username TEXT,password_ciphertext TEXT,timeout_seconds INTEGER,connection_mode TEXT,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
    CREATE TABLE mikrotik_managed_routers(tenant_id TEXT,router_id INTEGER UNIQUE,endpoints_json TEXT,created_operation TEXT,revision INTEGER);
    CREATE TABLE mikrotik_sync_policy(tenant_id TEXT,router_id INTEGER,config_json TEXT,revision INTEGER);
    CREATE TABLE router_maintenance_policies(tenant_id TEXT,router_id INTEGER,paused INTEGER,revision INTEGER,outage_delay_minutes INTEGER);
    CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY,router_id INTEGER,customer_id INTEGER,operation TEXT,status TEXT);
    CREATE UNIQUE INDEX idx_mikrotik_agent_one_open_command ON mikrotik_agent_commands(router_id,customer_id) WHERE status IN ('pending','claimed');
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);`);
  return {sql,db};
}
function decodeRequest(data){
  const words=[];let offset=0;
  while(offset<data.length){let length=data[offset++];if(!length)break;
    if(length&128){assert.ok(length<192);length=((length&63)<<8)|data[offset++];}
    words.push(Buffer.from(data.subarray(offset,offset+length)).toString("utf8"));offset+=length;
  }
  return words;
}
function socketFixture(handler,{pendingOpen=false,delay=0}={}){
  let controller,closed=false,pending=false;
  const calls=[],state={calls,get closed(){return closed}};
  const readable=new ReadableStream({start(value){controller=value;}});
  const writable=new WritableStream({write(bytes){
    assert.equal(pending,false,"Untagged requests on one socket must be serialized");
    const words=decodeRequest(bytes);calls.push(words);pending=true;
    const response=handler(words);
    return new Promise(resolve=>setTimeout(()=>{
      pending=false;
      if(!closed)for(let at=0;at<response.length;at+=7)controller.enqueue(response.subarray(at,at+7));
      resolve();
    },delay));
  }});
  let finish;
  const socket={readable,writable,opened:pendingOpen?new Promise(()=>{}):Promise.resolve({}),closed:new Promise(resolve=>{finish=resolve}),
    async close(){if(!closed){closed=true;controller.close();finish();}}};
  return {socket,state};
}

async function nativeTests(){
  const {sql,db}=database();
  const env={DB:db,PAYMENT_POLICY_MODE:"owner_standalone",NID_ENCRYPTION_KEY:"12".repeat(32)};
  const tenant="owner_standalone",created="11111111-1111-4111-8111-111111111111";
  const {encryptRouterPassword,routerEndpointCredentialScope}=require("../app/lib/mikrotik-credentials.server.ts");
  const {legacyPolicy}=require("../app/lib/mikrotik-workspace.ts");
  const {verifyTransportIdentity}=require("../app/lib/mikrotik-transport-identity.server.ts");
  const policy=legacyPolicy([],true);
  policy.routes.find(route=>route.key==="api").enabled=true;
  const cipher=await encryptRouterPassword("fixture-api-ssl-secret",env.NID_ENCRYPTION_KEY,routerEndpointCredentialScope(tenant,1,created,"api_ssl"));
  const endpoint={host:"native.fixture.example",port:"18529",username:"fixture-ssl",cipher,tlsVerify:true};
  const apiCipher=await encryptRouterPassword("fixture-api-secret",env.NID_ENCRYPTION_KEY,routerEndpointCredentialScope(tenant,1,created,"api"));
  const apiEndpoint={host:"192.0.2.18",port:"18528",username:"fixture-api",cipher:apiCipher,tlsVerify:false};
  const endpoints={api_ssl:endpoint,api:apiEndpoint};
  sql.prepare("INSERT INTO erp_mikrotik_routers VALUES(?,?,?,?,?,?,?,1,NULL,NULL)").run(1,"wrong-legacy.example",19999,"wrong-legacy","wrong-cipher",3,"router_agent");
  sql.prepare("INSERT INTO mikrotik_managed_routers VALUES(?,?,?,?,1)").run(tenant,1,JSON.stringify(endpoints),created);
  sql.prepare("INSERT INTO mikrotik_sync_policy VALUES(?,?,?,1)").run(tenant,1,JSON.stringify(policy));
  let observed="CHR+SYSTEM/ONE",targetCalls=0,fixture,mutations=0,disabled="false",beforeReply,metadata="available";
  let liveSession=true,sessionKey="0xA",sessionDeletes=0,denySecretWrite=false,keepSession=false,replaceSessionOnExactRead=false;
  let expectedEndpoint=endpoint,expectedPassword="fixture-api-ssl-secret",expectedTransport="on";
  const handler=words=>{
    beforeReply?.(words);
    const path=words[0];
    if(path==="/login"){
      assert.ok(words.includes("=name="+expectedEndpoint.username)&&words.includes("=password="+expectedPassword),"Use the selected mode's credential");
      return frame("!done");
    }
    const row=value=>Buffer.concat([frame("!re",...Object.entries(value).map(([key,value])=>`=${key}=${value}`)),frame("!done")]);
    if(path==="/system/resource/print")return row({version:"7.24.5","board-name":"CHR",uptime:"1d00:00:00","cpu-load":"5"});
    if(path==="/system/identity/print")return row({name:"isolated-fixture"});
    if(path==="/system/routerboard/print")return Buffer.concat([frame("!empty"),frame("!done")]);
    if(path==="/system/license/print")return metadata==="missing"?row({}):metadata==="failed"?frame("!fatal","=message=fixture closed"):row({"system-id":observed});
    if(path==="/interface/print")return row({".id":"*1",name:"ether1",type:"ether",running:"true","rx-byte":"1200","tx-byte":"800",password:"SHOULD-NOT-LEAVE-ADAPTER"});
    if(path==="/queue/simple/print")return row({".id":"*2",name:"fixture-queue",target:"10.0.0.2/32","max-limit":"10M/10M",rate:"100/200",disabled:"false"});
    if(path==="/ip/route/print"){assert.ok(words.includes("?dst-address=0.0.0.0/0"));return row({"dst-address":"0.0.0.0/0",gateway:"192.0.2.1","immediate-gw":"192.0.2.1%ether1",active:"true"});}
    if(path==="/ping"){assert.ok(words.includes("=address=192.0.2.1")&&words.includes("=count=4"));return row({sent:"4",received:"4","packet-loss":"0",time:"1ms",private:"discard"});}
    if(path==="/interface/monitor-traffic"){assert.ok(words.includes("=interface=ether1")&&words.includes("=once=true"));return row({name:"ether1","rx-bits-per-second":"1000","tx-bits-per-second":"2000",private:"discard"});}
    if(path==="/ppp/active/print"){
      if(replaceSessionOnExactRead&&words.includes("?.id=*3"))sessionKey="0xREPLACED";
      return liveSession?row({".id":"*3",name:"fixture-user",service:"pppoe",uptime:"2d14:35:10","session-id":sessionKey,address:"10.0.0.2","caller-id":"02:00:00:00:00:01"}):frame("!done");
    }
    if(path==="/ppp/secret/print")return row({".id":"*4",name:"fixture-user",service:"pppoe",profile:"default",disabled});
    if(path==="/ppp/secret/set"){assert.ok(words.includes("=.id=*4"));if(denySecretWrite)return Buffer.concat([frame("!trap","=message=not enough permissions (9)","=category=7"),frame("!done")]);disabled=words.find(word=>word.startsWith("=disabled=")).split("=")[2];mutations++;return frame("!done");}
    if(path==="/ppp/active/remove"){assert.ok(words.includes("=.id=*3"));sessionDeletes++;if(!keepSession)liveSession=false;return frame("!done");}
    assert.fail("Unexpected native fixture command: "+path);
  };
  const original=Module._load;
  let socketOptions={delay:1},onConnect;
  Module._load=function(request,...args){
    if(request==="cloudflare:sockets")return {connect(address,options){
      targetCalls++;assert.deepEqual(address,{hostname:expectedEndpoint.host.replace(/^\[|\]$/g,""),port:Number(expectedEndpoint.port)});
      assert.equal(options.secureTransport,expectedTransport);assert.equal(options.allowHalfOpen,false);
      fixture=socketFixture(handler,socketOptions);onConnect?.();return fixture.socket;
    }};
    return original.call(this,request,...args);
  };
  try{
    const {withNativeApi}=require("../app/lib/mikrotik-native.server.ts");
    const options={mode:"api_ssl",tenantId:tenant};
    const output=await withNativeApi(env,1,async call=>Promise.all([
      call("/interface?.proplist=.id,name,type,running,rx-byte,tx-byte"),
      call("/queue/simple?.proplist=.id,name,target,max-limit,rate,disabled"),
      call("/ppp/active?.proplist=.id,name,service,uptime,address,caller-id,session-id"),
    ]),options);
    assert.equal(output[0][0].name,"ether1");assert.ok(!("password" in output[0][0]));
    assert.equal(output[1][0].rate,"100/200");assert.equal(output[2][0].uptime,"2d14:35:10");assert.ok(fixture.state.closed);
    await withNativeApi(env,1,async call=>{
      const route=await call("/ip/route?.proplist=dst-address,gateway,immediate-gw,active&dst-address=0.0.0.0/0");assert.equal(route[0].gateway,"192.0.2.1");
      const ping=await call("/ping?address=192.0.2.1&count=4");assert.equal(ping[0].received,"4");assert.ok(!("private" in ping[0]));
      const traffic=await call("/interface/monitor-traffic?interface=ether1&once=true");assert.equal(traffic[0]["rx-bits-per-second"],"1000");assert.ok(!("private" in traffic[0]));
      for(const path of ["/ping?address=192.0.2.1&count=5","/ping?address=192.0.2.1&count=4&size=65000","/ping?address=192.0.2.1%0A&count=4",
        "/interface/monitor-traffic?interface=all&once=true","/interface/monitor-traffic?interface=ether1,ether2&once=true","/interface/monitor-traffic?interface=ether1&once=false",
        "/ip/route?.proplist=gateway","/ip/route?.proplist=gateway&dst-address=192.0.2.0/24"]){
        const beforeCalls=fixture.state.calls.length;await assert.rejects(call(path));assert.equal(fixture.state.calls.length,beforeCalls,"Unbounded monitor commands never reach the wire");
      }
    },options);
    policy.pull=false;
    sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?,revision=revision+1 WHERE router_id=1").run(JSON.stringify(policy));
    await withNativeApi(env,1,async call=>{
      await call("/system/resource?.proplist=version");
      for(const path of ["/ping?address=192.0.2.1&count=4","/interface/monitor-traffic?interface=ether1&once=true","/ip/route?.proplist=gateway&dst-address=0.0.0.0/0"]){
        const count=fixture.state.calls.length;await assert.rejects(call(path),/monitoring reads are disabled/);assert.equal(fixture.state.calls.length,count);
      }
    },options);
    policy.pull=true;
    sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?,revision=revision+1 WHERE router_id=1").run(JSON.stringify(policy));
    assert.equal(sql.prepare("SELECT count(*) AS n FROM settings").get().n,0,"Reads do not silently enroll a router");
    await withNativeApi(env,1,call=>call("/ppp/secret/*4","PATCH",{disabled:"true"}),options);
    assert.equal(mutations,1,"Tenant/router credentials authorize writes without mandatory manual serial enrollment");
    assert.equal(sql.prepare("SELECT count(*) AS n FROM settings").get().n,0,"First write must not silently enroll hardware");
    metadata="missing";let identityResult="not-called";
    await withNativeApi(env,1,call=>call("/system/resource?.proplist=version"),{...options,enrollActorId:21,onIdentity:value=>{identityResult=value;}});
    assert.equal(identityResult,null,"Unavailable optional serial metadata does not turn authenticated Test Connection into failure");
    assert.equal(sql.prepare("SELECT count(*) AS n FROM settings").get().n,0,"Missing hardware metadata never fabricates a binding");
    metadata="failed";
    await assert.rejects(withNativeApi(env,1,call=>call("/system/resource?.proplist=version"),{...options,enrollActorId:21}),/closed the connection/,
      "A connection failure is not swallowed as optional missing metadata");
    metadata="available";
    await withNativeApi(env,1,call=>call("/system/identity?.proplist=name"),{...options,enrollActorId:21});
    assert.equal(sql.prepare("SELECT count(*) AS n FROM settings").get().n,2,"Binding and reverse claim are recorded together");
    assert.equal(sql.prepare("SELECT count(*) AS n FROM erp_audit_logs").get().n,1);
    metadata="missing";
    await assert.rejects(withNativeApi(env,1,call=>call("/system/resource?.proplist=version"),{...options,enrollActorId:21}),/could not be verified/,
      "A saved identity cannot be bypassed by hiding hardware metadata");
    metadata="available";
    await withNativeApi(env,1,call=>call("/ppp/secret/*4","PATCH",{disabled:"true"}),options);
    assert.equal(disabled,"true");assert.equal(mutations,2);
    observed="FOREIGN-CHR-SYSTEM";
    await assert.rejects(withNativeApi(env,1,call=>call("/ppp/secret/*4","PATCH",{disabled:"false"}),options),/does not match/);
    assert.equal(mutations,2);observed="CHR+SYSTEM/ONE";
    const directOptions={...options,mode:"cf_direct"};
    const directRoute=policy.routes.find(r=>r.key==="cf_direct");
    const saveDirect=()=>sql.prepare("UPDATE mikrotik_sync_policy SET config_json=? WHERE router_id=1").run(JSON.stringify(policy));
    const setEndpoints=value=>sql.prepare("UPDATE mikrotik_managed_routers SET endpoints_json=? WHERE router_id=1").run(JSON.stringify(value));
    const directStart=targetCalls;
    setEndpoints({...endpoints,cf_direct:endpoint});
    await assert.rejects(withNativeApi(env,1,async()=>{},directOptions));
    directRoute.enabled=true;saveDirect();
    await assert.rejects(withNativeApi(env,1,async()=>{},directOptions));
    const directCipher=await encryptRouterPassword("fixture-api-ssl-secret",env.NID_ENCRYPTION_KEY,routerEndpointCredentialScope(tenant,1,created,"cf_direct"));
    const directEndpoint={...endpoint,host:"direct.fixture.example",cipher:directCipher};
    setEndpoints({...endpoints,cf_direct:{...directEndpoint,tlsVerify:false}});
    await assert.rejects(withNativeApi(env,1,async()=>{},directOptions));
    assert.equal(targetCalls,directStart);
    expectedEndpoint=directEndpoint;
    setEndpoints({...endpoints,cf_direct:directEndpoint});
    await withNativeApi(env,1,call=>call("/system/identity?.proplist=name"),directOptions);
    assert.equal(targetCalls,directStart+1);
    const privateCipher=await encryptRouterPassword("fixture-api-ssl-secret",env.NID_ENCRYPTION_KEY,routerEndpointCredentialScope(tenant,1,created,"cf_private_api"));
    const privateEndpoint={...directEndpoint,protocol:"api",tlsVerify:false,cipher:privateCipher};
    setEndpoints({...endpoints,cf_direct:privateEndpoint});
    await assert.rejects(withNativeApi(env,1,async()=>{},directOptions),/private tunnel/);
    const bridge=require("../app/lib/router-tunnel-connection.server.ts");
    const resolveTunnel=bridge.privateRouterTunnel;
    let privateCalls=0;
    try{
      bridge.privateRouterTunnel=async(_env,owner,id,host)=>{
        assert.equal(owner,tenant);assert.equal(id,1);assert.equal(host,"10.1.2.3");
        return {assertCurrent:async()=>{},connect:async(protocol,port)=>{
          assert.equal(protocol,"api");assert.equal(port,Number(privateEndpoint.port));privateCalls++;
          fixture=socketFixture(handler,socketOptions);return fixture.socket;
        }};
      };
      setEndpoints({...endpoints,cf_direct:{...privateEndpoint,host:"10.1.2.3"}});
      await withNativeApi(env,1,call=>call("/system/identity?.proplist=name"),directOptions);
      assert.equal(privateCalls,1);
      assert.equal(targetCalls,directStart+1,"Private API must never create a public socket");
    }finally{bridge.privateRouterTunnel=resolveTunnel;}
    const publicCipher=await encryptRouterPassword("fixture-api-ssl-secret",env.NID_ENCRYPTION_KEY,routerEndpointCredentialScope(tenant,1,created,"cf_public_api"));
    const publicEndpoint={...privateEndpoint,protocol:"direct_api",cipher:publicCipher};
    setEndpoints({...endpoints,cf_direct:{...publicEndpoint,cipher:privateCipher}});
    await assert.rejects(withNativeApi(env,1,async()=>{},directOptions));
    assert.equal(targetCalls,directStart+1);
    expectedTransport="off";expectedEndpoint=publicEndpoint;
    setEndpoints({...endpoints,cf_direct:publicEndpoint});
    await withNativeApi(env,1,call=>call("/system/identity?.proplist=name"),directOptions);
    assert.equal(targetCalls,directStart+2);
    expectedTransport="on";
    directRoute.enabled=false;saveDirect();setEndpoints(endpoints);expectedEndpoint=endpoint;
    const before=targetCalls;
    await assert.rejects(withNativeApi(env,1,async()=>{}, {...options,tenantId:"foreign"}),/tenant mismatch/);
    assert.equal(targetCalls,before,"Wrong tenant fails before socket creation");
    await assert.rejects(withNativeApi(env,1,call=>call("/ppp/secret?.proplist=name,password"),options),/Unsupported router fields/);
    await assert.rejects(withNativeApi(env,1,call=>call("/system/script?.proplist=source"),options),/Unsupported router resource/);
    await assert.rejects(withNativeApi(env,1,call=>call("/ppp/active?.proplist=name&name=first&name=second"),options),/Unsupported router lookup/);
    beforeReply=words=>{if(words[0]==="/ppp/secret/print")sql.exec("UPDATE mikrotik_managed_routers SET revision=revision+1 WHERE router_id=1");};
    await assert.rejects(withNativeApi(env,1,async call=>{
      await call("/ppp/secret?.proplist=.id,name,disabled");
      await call("/ppp/secret/*4","PATCH",{disabled:"false"});
    },options),/connection or permissions changed/);
    beforeReply=null;assert.equal(mutations,2);
    sql.prepare("INSERT INTO erp_mikrotik_routers SELECT 2,host,port,username,password_ciphertext,timeout_seconds,connection_mode,is_active,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=1").run();
    const identityCall=async path=>path.startsWith("/system/resource")?[{version:"6.49.18","board-name":"x86"}]:path.startsWith("/system/identity")?[{name:"isolated-fixture"}]:path.startsWith("/system/routerboard")?[]:[{"system-id":observed}];
    await assert.rejects(verifyTransportIdentity(env,tenant,2,"direct_rest",identityCall,{enrollActorId:21}),/does not match/,
      "A physical identity already claimed by router 1 cannot be enrolled as router 2");
    assert.equal(sql.prepare("SELECT count(*) AS n FROM settings").get().n,2);
    const foreignCipher=await encryptRouterPassword("fixture-api-ssl-secret",env.NID_ENCRYPTION_KEY,routerEndpointCredentialScope(tenant,1,created,"api"));
    sql.prepare("UPDATE mikrotik_managed_routers SET endpoints_json=? WHERE router_id=1").run(JSON.stringify({...endpoints,api_ssl:{...endpoint,cipher:foreignCipher}}));
    const beforeCipher=targetCalls;
    await assert.rejects(withNativeApi(env,1,async()=>{},options));assert.equal(targetCalls,beforeCipher,"Ciphertext copied from another mode cannot be decrypted or sent");
    sql.prepare("UPDATE mikrotik_managed_routers SET endpoints_json=? WHERE router_id=1").run(JSON.stringify(endpoints));
    expectedEndpoint=apiEndpoint;expectedPassword=["fixture","api","secret"].join("-");expectedTransport="off";
    policy.ipBinding={enabled:true,cidrs:["192.0.2.0/24"]};
    sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?,revision=revision+1 WHERE router_id=1").run(JSON.stringify(policy));
    await withNativeApi(env,1,call=>call("/ppp/secret/*4","PATCH",{disabled:"false"}),{...options,mode:"api",verifyIdentity:true});
    assert.equal(disabled,"false","Explicit API mode uses its own endpoint/credential and plaintext transport");
    apiEndpoint.host="198.51.100.18";
    sql.prepare("UPDATE mikrotik_managed_routers SET endpoints_json=?,revision=revision+1 WHERE router_id=1").run(JSON.stringify(endpoints));
    const beforeBinding=targetCalls;
    await assert.rejects(withNativeApi(env,1,async()=>{}, {...options,mode:"api"}),/outside its optional IP binding/);
    await assert.rejects(withNativeApi(env,1,async()=>{}, options),/literal static IP/);
    assert.equal(targetCalls,beforeBinding,"Explicitly enabled static binding rejects before any socket or credential transmission");
    policy.ipBinding.enabled=false;
    sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?,revision=revision+1 WHERE router_id=1").run(JSON.stringify(policy));
    for(const host of ["10.23.45.67","100.64.0.2","router.changed.example","[2001:db8::17]"]){
      apiEndpoint.host=host;
      sql.prepare("UPDATE mikrotik_managed_routers SET endpoints_json=?,revision=revision+1 WHERE router_id=1").run(JSON.stringify(endpoints));
      await withNativeApi(env,1,call=>call("/ppp/secret/*4","PATCH",{disabled:"false"}),{...options,mode:"api",verifyIdentity:true});
    }
    assert.equal(sql.prepare("SELECT count(*) AS n FROM settings").get().n,2,"Changing route address never changes tenant/router identity binding");
    const focused={...policy,routes:policy.routes.map(route=>({...route,enabled:route.key==="api"}))};
    sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?,revision=revision+1 WHERE router_id=1").run(JSON.stringify(focused));
    const router={id:1,name:"Fixture",host:"wrong-legacy.example",username:"wrong-legacy",password_ciphertext:"wrong-cipher",connection_mode:"api_ssl",agent_last_seen:null};
    const failures=[],dispatch=enabled=>dispatchPppoe(env,router,[],{customerId:11,username:"fixture-user",enabled,create:false},
      async()=>assert.fail("Agent OFF must never enqueue a native API operation"),focused,{onFailure:value=>failures.push(value)});
    disabled="false";liveSession=true;sessionDeletes=0;
    assert.equal(await dispatch(false),"applied");assert.equal(disabled,"true");assert.equal(sessionDeletes,1);assert.equal(liveSession,false);
    const commands=fixture.state.calls.map(words=>words[0]);
    assert(commands.indexOf("/ppp/secret/set")<commands.indexOf("/ppp/active/remove"),"Disable prevents reconnect before removing the exact active session");
    assert.equal(commands.at(-1),"/ppp/secret/print","Final secret state is read back");
    assert(fixture.state.calls.some(words=>words[0]==="/ppp/active/print"&&words.includes("?.id=*3")),"Re-read exact active record and session identity before removing it");
    assert.equal(await dispatch(true),"applied");assert.equal(disabled,"false");
    router.connection_mode="router_agent";liveSession=true;sessionDeletes=0;
    assert.equal(await dispatch(false),"applied","A legacy Agent label cannot replace the saved API-only route");
    assert.equal(disabled,"true");assert.equal(sessionDeletes,1);assert.equal(liveSession,false);
    assert.equal(await dispatch(true),"applied");assert.equal(disabled,"false");
    sql.prepare("INSERT INTO router_maintenance_policies VALUES(?,?,1,1,NULL)").run(tenant,1);
    const pausedCalls=targetCalls,pausedMutations=mutations;failures.length=0;
    assert.equal(await dispatch(false),"failed","Maintenance preserves the pause without enabling Agent implicitly");
    assert.equal(targetCalls,pausedCalls);assert.equal(mutations,pausedMutations);assert.equal(disabled,"false");
    assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM mikrotik_agent_commands").get().n,0,"Agent OFF never queues during maintenance");
    assert.deepEqual(failures,[{transport:"maintenance",message:"Router is paused for maintenance. No enabled Router Agent route can retain this command.",mutationStarted:false}]);
    const agentPolicy={...focused,routes:focused.routes.map(route=>({...route,enabled:route.key==="api"||route.key==="outbound_agent"}))},authorized=[];
    sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?,revision=revision+1 WHERE router_id=1").run(JSON.stringify(agentPolicy));
    for(let attempt=0;attempt<2;attempt++)assert.equal(await dispatchPppoe(env,router,[],{customerId:11,username:"fixture-user",enabled:false,create:false},async()=>assert.fail("Paused dispatch retains only its existing durable queue"),agentPolicy,{beforeWrite:async transport=>{authorized.push(transport);}}),"queued");
    assert.deepEqual(authorized,["outbound_agent","outbound_agent"]);assert.equal(targetCalls,pausedCalls);assert.equal(mutations,pausedMutations);
    assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM mikrotik_agent_commands WHERE router_id=1 AND customer_id=11 AND status='pending'").get().n,1,"Enabled Agent retains one deduplicated pending intent without executing while paused");
    sql.exec("UPDATE router_maintenance_policies SET paused=0");sql.exec("DELETE FROM mikrotik_agent_commands");
    sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?,revision=revision+1 WHERE router_id=1").run(JSON.stringify(focused));
    const denyBefore=targetCalls;denySecretWrite=true;failures.length=0;
    assert.equal(await dispatch(false),"failed");assert.equal(targetCalls,denyBefore+1);assert.equal(disabled,"false");
    assert.deepEqual(failures,[{transport:"api",message:"Router API permission denied: /ppp/secret/set (category 7).",mutationStarted:true}]);
    denySecretWrite=false;liveSession=true;keepSession=true;sessionDeletes=0;failures.length=0;
    assert.equal(await dispatch(false),"failed");assert.equal(sessionDeletes,1,"Delayed teardown uses bounded readbacks and never repeats remove");
    assert.equal(failures.at(-1).message,"PPPoE sessions remain after disable.");
    keepSession=false;replaceSessionOnExactRead=true;sessionDeletes=0;failures.length=0;
    assert.equal(await dispatch(false),"failed");assert.equal(sessionDeletes,0,"A reused record ID cannot disconnect a replacement session");
    assert.equal(failures.at(-1).message,"PPPoE session changed before disconnect.");
    replaceSessionOnExactRead=false;sessionKey="0xA";
    console.log("PASS actual API-only dispatcher with Agent OFF: mode-scoped endpoint, legacy-mode independence, paused-route isolation, enable/disable readback, exact session removal, no replay, permission diagnostics and replacement-session protection");
    sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?,revision=revision+1 WHERE router_id=1").run(JSON.stringify(policy));
    expectedEndpoint=endpoint;expectedPassword="fixture-api-ssl-secret";expectedTransport="on";
    const preCancelled=new AbortController();preCancelled.abort();const beforeCancelled=targetCalls;
    await assert.rejects(withNativeApi(env,1,async()=>{}, {...options,signal:preCancelled.signal}),/request cancelled/);
    assert.equal(targetCalls,beforeCancelled,"A cancelled preview never opens a socket");
    const pendingAbort=new AbortController();socketOptions={pendingOpen:true};onConnect=()=>queueMicrotask(()=>pendingAbort.abort());
    await assert.rejects(withNativeApi(env,1,async()=>{}, {...options,signal:pendingAbort.signal}),/request cancelled/);
    assert.ok(fixture.state.closed);assert.equal(fixture.state.calls.length,0,"Cancellation closes a pending socket before sending credentials");
    onConnect=undefined;socketOptions={delay:1};const sampleAbort=new AbortController();
    beforeReply=words=>{if(words[0]==="/interface/monitor-traffic")sampleAbort.abort();};
    await assert.rejects(withNativeApi(env,1,call=>call("/interface/monitor-traffic?interface=ether1&once=true"),{...options,signal:sampleAbort.signal}),/request cancelled/);
    assert.ok(fixture.state.closed);assert.equal(fixture.state.calls.filter(words=>words[0]==="/interface/monitor-traffic").length,1);
    beforeReply=undefined;
    // Compose the actual monitoring entrypoint with the genuine native adapter.
    sql.exec("ALTER TABLE erp_mikrotik_routers ADD COLUMN name TEXT; CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER,is_active INTEGER,last_seen_at TEXT)");
    const {monitorPath}=require("../app/lib/mikrotik-monitor.server.ts"),monitorAbort=new AbortController();
    const beforeMonitor=targetCalls;socketOptions={pendingOpen:true};onConnect=()=>queueMicrotask(()=>monitorAbort.abort());
    await assert.rejects(monitorPath(env,tenant,1,policy,"api_ssl",monitorAbort.signal),/request cancelled/);
    assert.equal(targetCalls,beforeMonitor+1);assert.ok(fixture.state.closed);assert.equal(fixture.state.calls.length,0);
    onConnect=undefined;
    console.log("PASS real monitorPath -> native socket: one pending open, cancellation closes before login, no retry");
    sql.exec("UPDATE erp_mikrotik_routers SET timeout_seconds=1 WHERE id=1");socketOptions={pendingOpen:true};
    await assert.rejects(withNativeApi(env,1,async()=>{},options),/API-SSL timed out/);
    assert.ok(fixture.state.closed);assert.equal(fixture.state.calls.length,0,"Timeout closes a pending TLS session before credentials are written");
    console.log("PASS native adapter: explicit API/API-SSL, canonical scoped credentials, serialized reads, uptime, optional hardware enrollment/conflict checks, dynamic IP/hostname routes, tenant/config fences and timeout cleanup");
  }finally{Module._load=original;sql.close();}
}

(async()=>{await wireTests();await nativeTests()})().catch(error=>{console.error(error);process.exitCode=1});
