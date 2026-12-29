#!/usr/bin/env python3
"""Static compatibility checks for the optional LAN OLT SNMP collector and Worker receiver.
No network calls, secrets, production database, or device changes.
"""
from pathlib import Path

collector = Path("scripts/olt-snmp-readonly-collector.mjs").read_text()
receiver = Path("app/routes/api.olt-collector.tsx").read_text()
assert 'endpoint.protocol !== "https:"' in collector
assert 'endpoint.pathname !== "/api/olt/collector"' in collector
assert 'OLT_COLLECTOR_TOKEN' in collector and 'OLT_COLLECTOR_TOKEN' in receiver
assert 'snmp.createSession' in collector and 'snmp.createV3Session' in collector
assert 'snmp.set(' not in collector and 'session.set(' not in collector
assert 'process.on("SIGTERM"' in collector and 'process.on("SIGINT"' in collector
assert 'Number.isSafeInteger(port) || port < 1 || port > 65535' in collector
assert 'typeof olt.host !== "string"' in collector
assert '["up", "down", "degraded", "unknown"]' in collector
assert '["up", "down", "degraded", "unknown"]' in receiver
assert '["online", "offline", "los", "unknown"]' in collector
assert '["online", "offline", "los", "unknown"]' in receiver
assert 'reading >= -80 && reading <= 25' in collector
assert 'value >= -80 && value <= 25' in receiver
assert 'validKey(row.key)' in collector
assert 'itemKey(r.key)' in receiver
assert 'rows.slice(i, i + 100)' in collector
assert 'data.readings.length > 150' in receiver
assert 'source_timestamp: timestamp' in collector
assert 'safeSecretEqual(auth[1], expected)' in receiver
assert 'ON CONFLICT(device_id) DO UPDATE' in receiver
assert collector.index("assertUniqueSnmpItemKeys(rows)") < collector.index("await submit(olt, rows, new Date().toISOString())")
assert "await walkSnmpColumn(session,oid" in collector
switch_collector = Path("scripts/switch-snmp-readonly-collector.mjs").read_text()
assert "return walkSnmpColumn(session,oid" in switch_collector
assert "previousSample?.name===name" in switch_collector
assert "performance.now()" in switch_collector
assert "previous.delete(key)" in switch_collector
assert "calculateSnmpRateBps(rx,prev?.rx,elapsed,maxGap)" in switch_collector
assert "boundedSwitchIndexes(columns.ifName,columns.ifDescr)" in switch_collector
assert "if(ports.length>=450)break" not in switch_collector
assert "ports.slice(i,i+80)" in switch_collector
assert "openSwitchSnmpSession(snmp,device,path,credential)" in switch_collector
assert "openSwitchSnmpSession(snmp,sync.device,path,sync.credential)" in switch_collector
assert "snmp_version:version" in switch_collector
print("OLT collector/receiver compatibility checks passed")

# Exercise the shared transport with synthetic HTTP responses only, no network.
import subprocess
subprocess.run(["node", "--input-type=module", "-e", r"""
import assert from 'node:assert/strict';
import {deliverSnmpBatch,resolveSnmpPaths,collectSnmpPaths,pullOracleSnmpConfig,ackOracleSnmpConfig,verifyOracleSnmpConfig,walkSnmpColumn,assertUniqueSnmpItemKeys,parseSnmpUint32,parseSnmpCounter64,calculateSnmpRateBps,boundedSwitchIndexes,switchSnmpVersion,openSwitchSnmpSession} from './scripts/snmp-collector-delivery.mjs';
// Poll more than the former 450-port cutoff without truncating, and reject
// oversized combined columns before the collector starts sending chunks.
const names=new Map(Array.from({length:600},(_,i)=>[600-i,'port']));
const descriptions=new Map([[1,'duplicate'],[601,'extra'],[1000,'extra']]);
const complete=boundedSwitchIndexes(names,descriptions);
assert.equal(complete.length,602);
assert.deepEqual(complete.slice(-3),[600,601,1000]);
assert.equal(boundedSwitchIndexes(new Map(Array.from({length:1000},(_,i)=>[i+1,'p'])),new Map()).length,1000);
assert.throws(()=>boundedSwitchIndexes(new Map(Array.from({length:1000},(_,i)=>[i+1,'p'])),new Map([[1001,'extra']])),/sample limit/);
// Unknown SNMP fields and imprecise counters must not become zero traffic.
for(const bad of [undefined,null,'',' ','-1','1.5','1e3',false,4294967296,NaN])
 assert.equal(parseSnmpUint32(bad),null);
assert.equal(parseSnmpUint32(0),0);
assert.equal(parseSnmpUint32('4294967295'),4294967295);
assert.equal(parseSnmpUint32(Buffer.from('1000')),1000);
for(const bad of [undefined,null,'',' ',false,-1,-1n,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'18446744073709551616',1n<<64n])
 assert.equal(parseSnmpCounter64(bad),null);
assert.equal(parseSnmpCounter64('18446744073709551615'),(1n<<64n)-1n);
assert.equal(parseSnmpCounter64(Buffer.from('0000000000000064','hex')),100n);
assert.equal(parseSnmpCounter64(0),0n);
assert.equal(calculateSnmpRateBps(200n,100n,10,120),80);
assert.equal(calculateSnmpRateBps(100n,100n,10,120),0);
for(const [current,prior,elapsed] of [[100n,200n,10],[100n,null,10],[null,100n,10],[200n,100n,0],[200n,100n,121],[200n,100n,NaN],[(1n<<64n)-1n,0n,10],[1000000000000n,0n,2]])
 assert.equal(calculateSnmpRateBps(current,prior,elapsed,120),null);
const token='x'.repeat(32), stamp='2026-11-24T00:00:00.000Z';
const batch={device_id:7,snmp_version:'v2c',source_timestamp:stamp,readings:[{key:'fixture'}]};
const url='https://erp.jupiterbd.net/api/olt/collector';
const calls=[], delays=[];
const response=(value,status=200)=>new Response(JSON.stringify(value),{status});
const ack={success:true,device_id:7,accepted:1,timestamp:stamp};
await deliverSnmpBatch(url,token,batch,{
  fetcher:async (u,o)=>{calls.push(o);return calls.length===1?response({},503):response(ack)},
  pause:async ms=>delays.push(ms)
});
assert.equal(calls.length,2);
assert.equal(calls[0].body,calls[1].body);
assert.equal(calls[0].redirect,'error');
assert.deepEqual(delays,[1000]);
for(const bad of [{...ack,accepted:0},{...ack,device_id:8},{...ack,timestamp:'wrong'},{success:false}]){
  let n=0;await assert.rejects(deliverSnmpBatch(url,token,batch,{fetcher:async()=>{n++;return response(bad)},pause:async()=>{}}));assert.equal(n,1);
}
// Contradictory keys, escaped equivalent keys and non-finite values must
// fail closed even when the last value would otherwise match a valid ACK.
for(const raw of [
 JSON.stringify(ack).replace('"success":true','"success":false,"success":true'),
 JSON.stringify(ack).replace('"device_id":7','"device_id":8,"device_\\u0069d":7'),
 JSON.stringify(ack).replace(/}$/,' ,"extra":{"a":1,"a":2}}'),
 JSON.stringify(ack).replace(/}$/,' ,"extra":1e999}'),
 'null','[]','{'
]){
 let n=0;await assert.rejects(deliverSnmpBatch(url,token,batch,{fetcher:async()=>{n++;return new Response(raw)},pause:async()=>{}}));assert.equal(n,1);
}
// Repeated field names in separate nested objects and escaped quotes in string
// values are legitimate and must not be mistaken for duplicate keys.
const validExtra={...ack,extra:[{a:1},{a:2}],text:'{"a":1,"a":2}'};
await deliverSnmpBatch(url,token,batch,{fetcher:async()=>response(validExtra)});
for(const status of [401,403,422]) {
  let n=0;await assert.rejects(deliverSnmpBatch(url,token,batch,{fetcher:async()=>{n++;return response({},status)},pause:async()=>{}}));assert.equal(n,1);
}
let attempts=0;await assert.rejects(deliverSnmpBatch(url,token,batch,{fetcher:async()=>{attempts++;throw Error('offline')},pause:async()=>{}}));assert.equal(attempts,3);
const sw={device_id:7,source_timestamp:stamp,ports:[{}]};
await deliverSnmpBatch('https://erp.jupiterbd.net/api/switch/collector',token,sw,{fetcher:async()=>response({success:true,device_id:7,accepted:1,source_timestamp:stamp})});
await assert.rejects(deliverSnmpBatch('https://user:pass@erp.jupiterbd.net/api/olt/collector',token,batch,{fetcher:async()=>assert.fail('unexpected fetch')}));
// HTTP headers may arrive after the receiver commits, then the ACK stream
// can fail. Both existing collectors must resend only the original sample.
const switchUrl='https://erp.jupiterbd.net/api/switch/collector';
const switchAck={success:true,device_id:7,accepted:1,source_timestamp:stamp};
function interruptedAck(){
 let sent=false;
 return new Response(new ReadableStream({pull(controller){
   if(!sent){sent=true;controller.enqueue(new TextEncoder().encode('{"success":'));return;}
   controller.error(new Error('fixture connection reset'));
 }}),{status:200});
}
for(const [endpoint,payload,receipt] of [[url,batch,ack],[switchUrl,sw,switchAck]]){
 const bodies=[],waits=[];
 const got=await deliverSnmpBatch(endpoint,token,payload,{
   fetcher:async(_u,o)=>{bodies.push(o.body);return bodies.length===1?interruptedAck():response(receipt)},
   pause:async ms=>waits.push(ms)
 });
 assert.deepEqual(got,receipt);
 assert.deepEqual(bodies,[JSON.stringify(payload),JSON.stringify(payload)]);
 assert.deepEqual(waits,[1000]);
 let n=0;const delays=[];
 await assert.rejects(deliverSnmpBatch(endpoint,token,payload,{
   fetcher:async()=>{n++;return interruptedAck()},pause:async ms=>delays.push(ms)
 }),/ACK transport failed; batch not acknowledged/);
 assert.equal(n,3);assert.deepEqual(delays,[1000,2000]);
 // A clean EOF with malformed JSON or invalid UTF-8 is a protocol failure,
 // not an interrupted transport. Never acknowledge it or keep retrying.
 for(const badBody of ['{"success":',new Uint8Array([255])]){
   let badCalls=0;
   await assert.rejects(deliverSnmpBatch(endpoint,token,payload,{
     fetcher:async()=>{badCalls++;return new Response(badBody)},pause:async()=>assert.fail('malformed ACK retried')
   }),/ACK missing or invalid/);
   assert.equal(badCalls,1);
 }
}

const privatePath={mode:'private',host:'10.44.0.2',port:161};
const natPath={mode:'dst_nat',host:'8.8.8.8',port:1161};
const d={host:natPath.host,port:natPath.port,expected_sys_name:'fixture',
 expected_sys_object_id:'1.3.6.1.4.1.99999',access_paths:[natPath,privatePath]};
assert.equal(resolveSnmpPaths({host:'10.1.0.2'},'v2c')[0].mode,'legacy');
assert.equal(resolveSnmpPaths(d,'v3').length,2);
assert.throws(()=>resolveSnmpPaths(d,'v2c'));
// Verify the actual shared Switch session factory without sockets or secrets.
const swV3={...d,snmp_version:'v3',source_restriction_confirmed:true,user:'fixture-user',auth_key_env:'FIXTURE_AUTH',priv_key_env:'FIXTURE_PRIV'};
const fakeSnmp={Version2c:1,SecurityLevel:{authPriv:3},AuthProtocols:{sha:4},PrivProtocols:{aes:5},
 createSession:(host,community,options)=>({host,community,options}),
 createV3Session:(host,user,options)=>({host,user,options})};
const fixtureEnv={FIXTURE_AUTH:'fixture-auth-password',FIXTURE_PRIV:'fixture-priv-password',SWITCH_SNMP_COMMUNITY:'fixture-private'};
const oldSwitch={host:'10.44.0.2',port:2161};
assert.equal(switchSnmpVersion(oldSwitch),'v2c');
assert.deepEqual(openSwitchSnmpSession(fakeSnmp,oldSwitch,{mode:'legacy',host:oldSwitch.host,port:2161},null,fixtureEnv),
 {host:oldSwitch.host,community:'fixture-private',options:{port:2161,timeout:3500,retries:1,transport:'udp4',version:1}});
const v3Session=openSwitchSnmpSession(fakeSnmp,swV3,natPath,null,fixtureEnv);
assert.equal(v3Session.options.port,1161);
assert.deepEqual(v3Session.user,{name:'fixture-user',level:3,authProtocol:4,authKey:fixtureEnv.FIXTURE_AUTH,privProtocol:5,privKey:fixtureEnv.FIXTURE_PRIV});
const syncSession=openSwitchSnmpSession(fakeSnmp,swV3,natPath,{auth_password:'fixture-remote-auth',privacy_password:'fixture-remote-priv'},{});
assert.equal(syncSession.user.authKey,'fixture-remote-auth');
assert.throws(()=>switchSnmpVersion({...swV3,source_restriction_confirmed:false}),/source restriction/);
assert.throws(()=>switchSnmpVersion({...oldSwitch,snmp_version:'v3'}),/identity-pinned/);
assert.throws(()=>switchSnmpVersion({...oldSwitch,snmp_version:'v1'}));
assert.throws(()=>openSwitchSnmpSession(fakeSnmp,swV3,{...natPath,port:9999},null,fixtureEnv),/path mismatch/);
assert.throws(()=>openSwitchSnmpSession(fakeSnmp,swV3,natPath,null,{}),/protected/);
assert.throws(()=>openSwitchSnmpSession(fakeSnmp,swV3,natPath,{auth_password:'short',privacy_password:'fixture-remote-priv'},{}),/authPriv/);
assert.equal(switchSnmpVersion({...swV3,host:privatePath.host,port:privatePath.port,access_paths:[privatePath],source_restriction_confirmed:false}),'v3');
assert.throws(()=>resolveSnmpPaths({...d,expected_sys_name:''},'v3'));
assert.throws(()=>resolveSnmpPaths({...d,access_paths:[natPath,natPath]},'v3'));
assert.throws(()=>resolveSnmpPaths({...d,access_paths:[natPath,{...privatePath,host:'1.1.1.1'}]},'v3'));
let opened=[],closed=[],collected=[];
function session(path,kind){
 opened.push(path.mode);
 return {
   get(oids,cb){
     if(kind==='timeout'&&path.mode==='dst_nat'){cb(Object.assign(Error('offline'),{name:'RequestTimedOutError'}));return;}
     if(kind==='auth'){cb(Error('auth denied'));return;}
     cb(null,[{oid:oids[0],value:Buffer.from(kind==='wrong'?'other':'fixture')},
       {oid:oids[1],value:'1.3.6.1.4.1.99999'}]);
   },
   close(){closed.push(path.mode);}
 };
}
const result=await collectSnmpPaths(d,'v3',p=>session(p,'timeout'),async()=>{collected.push('sample');return [1]},()=>false);
assert.equal(result.mode,'private');
assert.deepEqual(opened,['dst_nat','private']);assert.deepEqual(closed,opened);assert.deepEqual(collected,['sample']);
for(const [kind,message] of [['wrong',/identity mismatch/],['auth',/auth denied/]]){
 opened=[];closed=[];
 await assert.rejects(collectSnmpPaths(d,'v3',p=>session(p,kind),async()=>assert.fail('unexpected poll'),()=>false),message);
 assert.deepEqual(opened,['dst_nat']);assert.deepEqual(closed,opened);
}
opened=[];closed=[];
const ok=await collectSnmpPaths(d,'v3',p=>session(p,'ok'),async()=>[2],()=>false);
assert.equal(ok.mode,'dst_nat');assert.deepEqual(opened,['dst_nat']);assert.deepEqual(closed,opened);

// Duplicate indexes across successive GET-BULK callbacks must not produce a
// last-wins status/counter. A failure is not a reason to poll the alternate.
const columnOid='1.3.6.1.2.1.2.2.1.8';
function fakeWalk(chunks,error=null){
 return {subtree(oid,repetitions,feed,done){
   assert.equal(oid,columnOid);
   for(const chunk of chunks)if(feed(chunk))break;
   done(error);
 }};
}
const vb=(index,value)=>({oid:columnOid+'.'+index,value});
const options={repetitions:12,maxRows:2,parseIndex:s=>/^[1-9]\d*$/.test(s)?Number(s):null,isVarbindError:v=>v.unsupported===true};
assert.deepEqual([...await walkSnmpColumn(fakeWalk([[vb('1',1)],[vb('2',2)]]),columnOid,options)],[[1,1],[2,2]]);
assert.deepEqual([...await walkSnmpColumn(fakeWalk([[{...vb('1',0),unsupported:true},vb('1',2),vb('1.2',9)]]),columnOid,options)],[[1,2]]);
for(const chunks of [[[vb('1',1),vb('1',2)]],[[vb('1',1)],[vb('1',2)]]])
 await assert.rejects(walkSnmpColumn(fakeWalk(chunks),columnOid,options),/Ambiguous SNMP column index/);
await assert.rejects(walkSnmpColumn(fakeWalk([[vb('1',1),vb('2',1),vb('3',1)]]),columnOid,options),/SNMP table limit/);
await assert.rejects(walkSnmpColumn(fakeWalk([[vb('1',1)]],Error('timeout')),columnOid,options),/timeout/);
opened=[];closed=[];
await assert.rejects(collectSnmpPaths(d,'v3',p=>session(p,'ok'),async()=>walkSnmpColumn(fakeWalk([[vb('1',1),vb('1',2)]]),columnOid,options),()=>false),/Ambiguous SNMP column index/);
assert.deepEqual(opened,['dst_nat']);assert.deepEqual(closed,opened);
const onus=Array.from({length:101},(_,i)=>({type:'onu',key:'ONU-'+i}));
assertUniqueSnmpItemKeys([...onus,{type:'pon',key:'ONU-0'}]);
assert.throws(()=>assertUniqueSnmpItemKeys([...onus,{type:'onu',key:'ONU-0'}]),/Ambiguous SNMP item key/);

const syncKey="a".repeat(64),revision="b".repeat(64);
const local={device_id:7,oracle_sync:"test",expected_sys_name:"fixture",expected_sys_object_id:"1.3.6.1.4.1.99999",host:"10.1.0.2",port:161};
const candidate={success:true,device_id:7,kind:"switch",host:"10.44.0.2",port:161,version:"v2c",path_mode:"private",revision,approved:true,expected_sys_name:local.expected_sys_name,expected_sys_object_id:local.expected_sys_object_id,credential:{community:"fixture-read-only"}};
const syncEndpoint="https://erp.example.net:8443/api/switch/collector";
const pulled=await pullOracleSnmpConfig(local,"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async(u,o)=>{
 assert.equal(u.origin,"https://erp.example.net:8443");assert.equal(u.pathname,"/api/nms/agent-config");assert.equal(u.searchParams.get("device_id"),"7");assert.equal(o.redirect,"error");assert.equal(o.headers.Authorization,"Bearer "+syncKey);return response(candidate);
}});
assert.equal(pulled.collectorEndpoint,syncEndpoint);assert.equal(pulled.allowCollect,false);assert.equal(pulled.device.host,"10.44.0.2");assert.equal(local.host,"10.1.0.2");
for(const bad of [{...candidate,device_id:8},{...candidate,expected_sys_name:"different"},{...candidate,host:"8.8.8.8",path_mode:"dst_nat"},{...candidate,credential:{community:"public"}}]){
 await assert.rejects(pullOracleSnmpConfig(local,"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response(bad)}));
}
await assert.rejects(pullOracleSnmpConfig(local,"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response({},403)}));
for(const raw of [
 JSON.stringify(candidate).replace('"approved":true','"approved":false,"approved":true'),
 JSON.stringify(candidate).replace('"community":"fixture-read-only"','"community":"other","community":"fixture-read-only"'),
 JSON.stringify(candidate).replace(/}$/,' ,"extra":1e999}')
]){
 await assert.rejects(pullOracleSnmpConfig({...local,oracle_sync:"collect"},"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>new Response(raw)}));
}
// Fail before sending credentials for missing, insecure or unrelated paths.
for(const endpoint of [undefined,"http://erp.example.net/api/switch/collector","https://user:pass@erp.example.net/api/switch/collector","https://erp.example.net/api/olt/collector","https://erp.example.net/api/switch/collector?x=1","https://erp.example.net/api/switch/collector#x"]){
 await assert.rejects(pullOracleSnmpConfig(local,"switch",syncKey,{collectorEndpoint:endpoint,fetcher:async()=>assert.fail("unexpected fetch")}));
}
const remoteOverride=await pullOracleSnmpConfig(local,"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response({...candidate,collectorEndpoint:"https://unrelated.example.net/api/switch/collector"})});
assert.equal(remoteOverride.collectorEndpoint,syncEndpoint);
await pullOracleSnmpConfig(local,"switch",syncKey,{collectorEndpoint:"https://erp.jupiterbd.net/api/switch/collector",fetcher:async u=>{assert.equal(u.origin,"https://erp.jupiterbd.net");return response(candidate)}});
const publicLocal={...local,snmp_version:'v3',host:natPath.host,port:natPath.port,source_restriction_confirmed:true};
const publicCandidate={...candidate,version:'v3',host:natPath.host,port:natPath.port,path_mode:'dst_nat',credential:{security_name:'fixture-user',auth_password:'fixture-auth-password',privacy_password:'fixture-priv-password'}};
const publicGrant=await pullOracleSnmpConfig(publicLocal,"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response(publicCandidate)});
assert.equal(publicGrant.device.snmp_version,'v3');assert.equal(publicGrant.allowCollect,false);
assert.equal(openSwitchSnmpSession(fakeSnmp,publicGrant.device,natPath,publicGrant.credential,{}).options.port,1161);
for(const badLocal of [local,{...publicLocal,source_restriction_confirmed:false},{...publicLocal,port:1162},{...publicLocal,host:'1.1.1.1'}])
 await assert.rejects(pullOracleSnmpConfig(badLocal,"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response(publicCandidate)}));
// OLT remote grants must use the same locally verified public path contract.
const oltEndpoint="https://erp.example.net:8443/api/olt/collector";
const oltCandidate={...publicCandidate,kind:"olt"};
const oltGrant=await pullOracleSnmpConfig(publicLocal,"olt",syncKey,{collectorEndpoint:oltEndpoint,fetcher:async()=>response(oltCandidate)});
assert.equal(oltGrant.device.host,natPath.host);assert.equal(oltGrant.device.port,natPath.port);assert.equal(oltGrant.allowCollect,false);
for(const badLocal of [local,{...publicLocal,source_restriction_confirmed:false},{...publicLocal,port:1162},{...publicLocal,host:'1.1.1.1'}])
 await assert.rejects(pullOracleSnmpConfig(badLocal,"olt",syncKey,{collectorEndpoint:oltEndpoint,fetcher:async()=>response({...oltCandidate,source_restriction_confirmed:true})}),/locally verified source restriction/);
const oltPrivate=await pullOracleSnmpConfig(local,"olt",syncKey,{collectorEndpoint:oltEndpoint,fetcher:async()=>response({...candidate,kind:"olt"})});
assert.equal(oltPrivate.device.host,candidate.host);assert.equal(oltPrivate.device.snmp_version,"v2c");
const privateGrant=await pullOracleSnmpConfig({...local,snmp_version:'v3'},"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response({...publicCandidate,host:privatePath.host,port:privatePath.port,path_mode:'private'})});
assert.equal(privateGrant.device.snmp_version,'v3');
const active=await pullOracleSnmpConfig({...local,oracle_sync:"collect"},"switch",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response(candidate)});
assert.equal(active.allowCollect,true);
const ackFetch=async(u,o)=>{assert.equal(u.origin,"https://erp.example.net:8443");assert.equal(u.pathname,"/api/nms/agent-config");const body=JSON.parse(o.body);assert.deepEqual(Object.keys(body).sort(),["result","revision"]);return response({success:true,device_id:7,revision,result:body.result,approved:body.result==="passed"})};
assert.equal(await verifyOracleSnmpConfig(pulled,p=>session(p,"ok"),()=>false,syncKey,{fetcher:ackFetch}),false);
assert.equal(await verifyOracleSnmpConfig(active,p=>session(p,"wrong"),()=>false,syncKey,{fetcher:ackFetch}),false);
assert.equal(await verifyOracleSnmpConfig(active,p=>session(p,"ok"),()=>false,syncKey,{fetcher:ackFetch,collectorEndpoint:"https://unrelated.example.net/api/switch/collector"}),true);
await assert.rejects(ackOracleSnmpConfig(7,revision,"passed",syncKey,{collectorEndpoint:syncEndpoint,fetcher:async()=>response({success:true,device_id:8,revision,result:"passed",approved:true})}));
"""],check=True)
print("Synthetic SNMP shared delivery retry and ACK checks passed")

# Test the actual existing Switch receiver and storage helper with a fake D1.
# No production access; failures must be retryable, malformed inputs must not.
subprocess.run(["node", "--input-type=module", "-e", r"""
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {deliverSnmpBatch} from './scripts/snmp-collector-delivery.mjs';
const load = path => stripTypeScriptTypes(readFileSync(path,'utf8')).replace(/^import .*$/gm,'').replace(/^export /gm,'');
const {ingestSwitchSnmpPayload,SwitchSnmpValidationError}=new Function('storageGuard',load('app/lib/switch-snmp.server.ts').replace('await import("./storage-governance.server")','storageGuard')+'\nreturn {ingestSwitchSnmpPayload,SwitchSnmpValidationError};')({canWriteD1Telemetry:async()=>!storageFull});
const action=new Function('safeSecretEqual','ingestSwitchSnmpPayload','SwitchSnmpValidationError',load('app/routes/api.switch-collector.tsx')+'\nreturn action;')((a,b)=>a===b,ingestSwitchSnmpPayload,SwitchSnmpValidationError);
const token='z'.repeat(32),endpoint='https://erp.example.test/api/switch/collector';
const batch={device_id:7,snmp_version:'v2c',source_timestamp:new Date().toISOString(),ports:[{if_index:1,status:'up'}]};
let failAt=null,batchCalls=0,registered=true,storageFull=false;
const db={prepare(sql){
 if(failAt==='prepare')throw Error('private database detail');
 return {bind(...args){return {first:async()=>{if(failAt==='read')throw Error('private database detail');return registered?{id:7}:null;},sql,args};}};
},async batch(writes){batchCalls++;assert.equal(writes.length,2);if(failAt==='batch')throw Error('private database detail');}};
const send=(payload,auth=token)=>action({request:new Request(endpoint,{method:'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify(payload)}),context:{cloudflare:{env:{DB:db,SWITCH_COLLECTOR_TOKEN:token}}}});
for(const phase of ['prepare','read','batch']){
 failAt=phase;const response=await send(batch);
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{success:false,error:'Could not store switch observations'});
}
failAt=null;const before=batchCalls;
for(const invalid of [{...batch,ports:[]},{...batch,ports:[{if_index:1,status:'bogus'}]},{...batch,source_timestamp:'invalid'}]) assert.equal((await send(invalid)).status,422);
registered=false;assert.equal((await send(batch)).status,422);registered=true;
assert.equal((await send(batch,'wrong')).status,401);
assert.equal(batchCalls,before);
storageFull=true;
assert.equal((await send(batch)).status,503);
assert.equal(batchCalls,before);
storageFull=false;
const bodies=[],delays=[];
const ack=await deliverSnmpBatch(endpoint,token,batch,{fetcher:async (_u,o)=>{
 bodies.push(o.body);failAt=bodies.length===1?'batch':null;
 return send(JSON.parse(o.body));
},pause:async ms=>delays.push(ms)});
assert.equal(ack.success,true);assert.equal(ack.accepted,1);assert.equal(ack.source_timestamp,batch.source_timestamp);
assert.equal(bodies.length,2);assert.equal(bodies[0],bodies[1]);assert.deepEqual(delays,[1000]);
let invalidCalls=0;
await assert.rejects(deliverSnmpBatch(endpoint,token,{...batch,ports:[{if_index:1,status:'bogus'}]},{fetcher:async(_u,o)=>{invalidCalls++;return send(JSON.parse(o.body));},pause:async()=>assert.fail('permanent validation error retried')}),/HTTP 422/);
assert.equal(invalidCalls,1);
const localWrites=[];
const localIngest=new Function('receiver',load('app/lib/switch-snmp.server.ts').replace('await import("./collector-telemetry.server")','receiver')+'\nreturn ingestSwitchSnmpPayload;')({
 storeCollectorSample:async(_env,family,source,eventId,payload)=>localWrites.push({family,source,eventId,payload})
});
const beforeLocal=batchCalls;
const local=await localIngest(db,batch,{COLLECTOR_TELEMETRY_MODE:"receiver-v1"});
assert.equal(local.retention_mode,"collector");assert.equal(localWrites.length,1);
assert.equal(localWrites[0].family,"switch");assert.equal(localWrites[0].source,"device:7");
assert.equal(localWrites[0].payload.ports[0].if_index,1);assert.equal(batchCalls,beforeLocal);
"""],check=True)
print("Switch receiver storage failure/identical retry and validation status regression passed")

# Actual OLT receiver: transient storage failures must never emit a receipt.
# The shared transport retries the original payload without repolling.
subprocess.run(["node", "--input-type=module", "-e", r"""
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {deliverSnmpBatch} from './scripts/snmp-collector-delivery.mjs';
const source=stripTypeScriptTypes(readFileSync('app/routes/api.olt-collector.tsx','utf8')).replace(/^import .*$/gm,'').replace(/^export /gm,'');
const action=new Function('safeSecretEqual','canWriteD1Telemetry',source+'\nreturn action;')((a,b)=>a===b,async()=>true);
const token='x'.repeat(32),endpoint='https://erp.example.test/api/olt/collector';
const batch={device_id:7,snmp_version:'v2c',source_timestamp:new Date().toISOString(),readings:[{type:'onu',key:'ONU-1',status:'online'}]};
let failAt=null,registered=true,batchCalls=0;
const db={prepare(sql){
 if(failAt==='prepare')throw Error('private database detail');
 return {bind(...args){return {sql,args,first:async()=>{
 if(failAt==='read')throw Error('private database detail');
 return registered?{id:7,vendor:'fixture',host:'10.0.0.2'}:null;
 }};}};
},async batch(writes){batchCalls++;assert.equal(writes.length,2);if(failAt==='batch')throw Error('private database detail');}};
const send=(payload,auth=token)=>action({request:new Request(endpoint,{method:'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify(payload)}),context:{cloudflare:{env:{DB:db,OLT_COLLECTOR_TOKEN:token}}}});
for(const phase of ['prepare','read','batch']){
 failAt=phase;const result=await send(batch);
 assert.equal(result.status,503);
 assert.deepEqual(await result.json(),{success:false,error:'Could not store OLT observations'});
}
failAt=null;const before=batchCalls;
assert.equal((await send({...batch,readings:[]})).status,422);
assert.equal((await send({...batch,source_timestamp:new Date(Date.now()-11*60_000).toISOString()})).status,422);
registered=false;assert.equal((await send(batch)).status,404);registered=true;
assert.equal((await send(batch,'wrong')).status,401);
assert.equal(batchCalls,before);
const bodies=[],delays=[];
const ack=await deliverSnmpBatch(endpoint,token,batch,{fetcher:async(_u,o)=>{
 bodies.push(o.body);failAt=bodies.length===1?'batch':null;
 return send(JSON.parse(o.body));
},pause:async ms=>delays.push(ms)});
assert.deepEqual(ack,{success:true,device_id:7,accepted:1,timestamp:batch.source_timestamp});
assert.deepEqual(bodies,[JSON.stringify(batch),JSON.stringify(batch)]);
assert.deepEqual(delays,[1000]);
"""],check=True)
print("OLT receiver storage failure and identical retry regression passed")
