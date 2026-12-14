import assert from "node:assert/strict";
import {createNativeStorageAdapter,makeStorageRecord,openStorageRecord,retentionExpiry,routeStorageRecord,nativeProviderKinds,sha256,createTelegramBackupAdapter} from "../app/lib/storage-provider-native.server.mjs";
const tenant="fixture-a",id="11111111-1111-4111-8111-111111111111",key="ab".repeat(32),now=Date.now();
assert.equal(nativeProviderKinds.length,8);
assert.equal(retentionExpiry("ping",now),now+86400000);
assert.equal(retentionExpiry("monitoring",now),now+90*86400000);
assert.equal(retentionExpiry("btrc",now),0);
const backup=await makeStorageRecord({tenant,family:"backup",id:"snapshot-1",createdAt:now,payload:"synthetic customer fixture",keyHex:key});
assert.ok(!backup.wire.includes("synthetic customer fixture"));
assert.equal(await openStorageRecord(backup,key),"synthetic customer fixture");
await assert.rejects(()=>openStorageRecord(backup,"cd".repeat(32)));
await assert.rejects(()=>openStorageRecord({...backup,tenant:"fixture-b"},key));
await assert.rejects(()=>makeStorageRecord({tenant,family:"media",id:"document",createdAt:now,payload:"private"}));
const ping=await makeStorageRecord({tenant,family:"ping",id:"sample-1",createdAt:now,payload:{latency:13}});
const map=new Map();let writes=0;
const upstash=await createNativeStorageAdapter({id,kind:"upstash_redis",resourceRef:"https://fixture.upstash.io"}, {token:"x".repeat(32)},tenant,async(url,init)=>{
 assert.equal(url,"https://fixture.upstash.io");assert.equal(init.redirect,"error");
 const [command,k,value,expire,ttl,nx]=JSON.parse(init.body);
 if(command==="PING")return Response.json({result:"PONG"});
 if(command==="GET")return Response.json({result:map.get(k)??null});
 assert.equal(command,"SET");assert.equal(expire,"EX");assert.ok(ttl>0&&ttl<=86400);assert.equal(nx,"NX");
 writes++;if(map.has(k))return Response.json({result:null});map.set(k,value);return Response.json({result:"OK"});
});
assert.equal((await upstash.test()).write_verified,false);
assert.equal((await upstash.put(ping)).duplicate,false);
assert.equal((await upstash.put(ping)).duplicate,true);
assert.equal(await upstash.get(ping),ping.wire);assert.equal(writes,1);
await assert.rejects(()=>upstash.put(backup));
await assert.rejects(()=>createNativeStorageAdapter({id,kind:"upstash_redis",resourceRef:"https://fixture.upstash.io.evil.test"},{token:"x".repeat(32)},tenant));
const r2Map=new Map();const r2=await createNativeStorageAdapter({id,kind:"cloudflare_r2",accountRef:"a".repeat(32),resourceRef:"fixture-private"},{token:"y".repeat(32)},tenant,async(url,init)=>{
 assert.equal(new URL(url).hostname,"api.cloudflare.com");
 if(url.endsWith("/fixture-private"))return Response.json({success:true,result:{name:"fixture-private"}});
 if(init.method==="PUT"){r2Map.set(url,init.body);return Response.json({success:true,result:{}})}
 return r2Map.has(url)?new Response(r2Map.get(url)):new Response("",{status:404});
});
assert.equal((await r2.put(backup)).state,"verified");
assert.equal(await r2.get(backup),backup.wire);
await assert.rejects(()=>r2.put({...backup,tenant:"fixture-b"}));
const denied={test:async()=>{throw Error("offline")},put:async()=>{throw Error("not reached")}};
const good={test:async()=>({state:"verified_read"}),put:async()=>({state:"verified",digest:ping.digest})};
let result=await routeStorageRecord({enabled:true,mode:"failover",destinations:["offline","good"]},ping,new Map([["offline",denied],["good",good]]));
assert.equal(result.state,"verified");assert.equal(result.receipts[0].id,"good");
const ambiguous={test:async()=>({state:"verified_read"}),put:async()=>{throw Error("unknown commit")}};
result=await routeStorageRecord({enabled:true,mode:"failover",destinations:["ambiguous","good"]},ping,new Map([["ambiguous",ambiguous],["good",good]]));
assert.equal(result.state,"review_required");assert.equal(result.receipts.length,0);
result=await routeStorageRecord({enabled:true,mode:"mirror",destinations:["offline","good"]},ping,new Map([["offline",denied],["good",good]]));
assert.equal(result.state,"pending");assert.equal(result.receipts.length,1);
assert.equal(await sha256("abc"),"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
console.log("PASS native encrypted envelope, TTL policy, Upstash/R2 readback and retry/failover fixtures; no real provider contacted.");

let telegramWire=null;
const telegram=await createTelegramBackupAdapter({id,kind:"telegram_backup",resourceRef:"12345678"},{token:"123456:"+("a".repeat(32))},tenant,async(url,init)=>{
 const u=new URL(url);assert.equal(u.hostname,"api.telegram.org");assert.equal(init.redirect,"error");
 if(u.pathname.endsWith("/getMe"))return Response.json({ok:true,result:{is_bot:true}});
 if(u.pathname.endsWith("/getChat"))return Response.json({ok:true,result:{type:"private",id:12345678}});
 if(u.pathname.endsWith("/sendDocument")){telegramWire=await init.body.get("document").text();assert.equal(init.body.get("chat_id"),"12345678");return Response.json({ok:true,result:{message_id:1,chat:{id:12345678},document:{file_id:"fixture-file-id"}}})}
 if(u.pathname.endsWith("/getFile"))return Response.json({ok:true,result:{file_path:"documents/file.enc",file_size:telegramWire.length}});
 if(u.pathname.includes("/file/bot"))return new Response(telegramWire);
 throw Error("Unexpected Telegram request");
});
assert.equal((await telegram.test()).state,"verified_read");
const tg=await telegram.send(backup);assert.equal(tg.state,"verified");assert.equal(await telegram.retrieve(backup,tg.fileId),backup.wire);
await assert.rejects(()=>telegram.send(ping));
console.log("PASS encrypted Telegram send and readback with synthetic receipts.");
