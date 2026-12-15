import assert from "node:assert/strict";
import {createNativeStorageAdapter,makeStorageRecord,openStorageRecord,retentionExpiry,routeStorageRecord,nativeProviderKinds,sha256,createTelegramBackupAdapter,validateFcmConnection} from "../app/lib/storage-provider-native.server.mjs";
const tenant="fixture-a",id="11111111-1111-4111-8111-111111111111",key="ab".repeat(32),now=Date.now();
assert.equal(nativeProviderKinds.length,11);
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

// Real Web Crypto + synthetic provider responses. No live network calls.
const kp=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
const pem="-----BEGIN PRIVATE KEY-----\n"+Buffer.from(await crypto.subtle.exportKey("pkcs8",kp.privateKey)).toString("base64")+"\n-----END PRIVATE KEY-----";
const gc={clientEmail:"fixture@fixture-project.iam.gserviceaccount.com",privateKey:pem};
let fbStore=null,tokenCalls=0,fcmCalls=0;
const googleFetch=async(url,init)=>{
 const u=new URL(url);
 if(u.hostname==="oauth2.googleapis.com"){
  tokenCalls++;const params=new URLSearchParams(init.body),jwt=params.get("assertion").split(".");
  assert.equal(params.get("grant_type"),"urn:ietf:params:oauth:grant-type:jwt-bearer");
  assert.equal(jwt.length,3);
  assert.ok(await crypto.subtle.verify("RSASSA-PKCS1-v1_5",kp.publicKey,Buffer.from(jwt[2],"base64url"),Buffer.from(jwt[0]+"."+jwt[1])));
  const claim=JSON.parse(Buffer.from(jwt[1],"base64url"));assert.equal(claim.iss,gc.clientEmail);
  return Response.json({access_token:"fixture-token-"+("x".repeat(24))});
 }
 if(u.hostname==="fcm.googleapis.com"){
  fcmCalls++;assert.equal(JSON.parse(init.body).validate_only,true);return Response.json({name:"projects/fixture/messages/mock"});
 }
 assert.equal(u.hostname,"fixture.firebaseio.com");assert.ok(init.headers.Authorization.startsWith("Bearer "));
 if(u.pathname.endsWith("connection-probe.json"))return Response.json(null);
 if(init.method==="PUT"){assert.equal(init.headers["If-Match"],"null_etag");fbStore=JSON.parse(init.body);return Response.json(fbStore)}
 return Response.json(fbStore);
};
const fb=await createNativeStorageAdapter({id,kind:"firebase_rtdb",resourceRef:"https://fixture.firebaseio.com"},gc,tenant,googleFetch);
assert.equal((await fb.put(ping)).state,"verified");assert.equal(await fb.get(ping),ping.wire);
assert.equal((await validateFcmConnection("fixture-project",gc,"r".repeat(30),googleFetch)).delivered,false);
assert.equal(tokenCalls,2);assert.equal(fcmCalls,1);

let sbStore=null;
const sb=await createNativeStorageAdapter({id,kind:"supabase_storage",accountRef:"fixture",resourceRef:"private-media"},{token:"s".repeat(32)},tenant,async(url,init)=>{
 assert.equal(new URL(url).hostname,"fixture.supabase.co");
 if(url.endsWith("/bucket/private-media"))return Response.json({id:"private-media",public:false});
 if(init.method==="POST"){assert.equal(init.headers["x-upsert"],"false");sbStore=init.body;return Response.json({Key:"fixture"});}
 return sbStore===null?new Response("",{status:404}):new Response(sbStore);
});
assert.equal((await sb.put(backup)).state,"verified");assert.equal(await sb.get(backup),backup.wire);
const publicBucket=await createNativeStorageAdapter({id,kind:"supabase_storage",accountRef:"fixture",resourceRef:"private-media"},{token:"s".repeat(32)},tenant,async()=>Response.json({id:"private-media",public:true}));
await assert.rejects(()=>publicBucket.test());

let b2Store=null;
const b2=await createNativeStorageAdapter({id,kind:"backblaze_b2",resourceRef:"private-media"},{region:"us-east-005",keyId:"fixture-key",applicationKey:"b".repeat(32)},tenant,async(url,init)=>{
 assert.equal(new URL(url).hostname,"s3.us-east-005.backblazeb2.com");
 assert.match(init.headers.Authorization,/^AWS4-HMAC-SHA256 Credential=fixture-key\//);
 assert.match(init.headers.Authorization,/Signature=[a-f0-9]{64}$/);
 if(init.method==="HEAD")return new Response(null);
 if(init.method==="PUT"){b2Store=init.body;return new Response(null)}
 return b2Store===null?new Response("",{status:404}):new Response(b2Store);
});
assert.equal((await b2.put(backup)).state,"verified");assert.equal(await b2.get(backup),backup.wire);

let ghStore=null;
const gh=await createNativeStorageAdapter({id,kind:"github_private_vault",resourceRef:"fixture/private-vault"},{token:"g".repeat(32),branch:"archive"},tenant,async(url,init)=>{
 const u=new URL(url);assert.equal(u.hostname,"api.github.com");
 if(u.pathname==="/repos/fixture/private-vault")return Response.json({private:true,full_name:"fixture/private-vault",default_branch:"main"});
 if(init.method==="PUT"){const b=JSON.parse(init.body);assert.equal(b.branch,"archive");assert.ok(!Object.hasOwn(b,"sha"));ghStore=b.content;return Response.json({content:{}},{status:201})}
 assert.equal(u.searchParams.get("ref"),"archive");
 return ghStore===null?new Response("",{status:404}):Response.json({type:"file",encoding:"base64",content:ghStore,path:decodeURIComponent(u.pathname.split("/contents/")[1])});
});
assert.equal((await gh.put(backup)).state,"verified");assert.equal(await gh.get(backup),backup.wire);
const ghPublic=await createNativeStorageAdapter({id,kind:"github_private_vault",resourceRef:"fixture/private-vault"},{token:"g".repeat(32),branch:"archive"},tenant,async()=>Response.json({private:false,full_name:"fixture/private-vault",default_branch:"main"}));
await assert.rejects(()=>ghPublic.put(backup));

let d1Store=null;
const d1=await createNativeStorageAdapter({id,kind:"cloudflare_d1_backup",accountRef:"a".repeat(32),resourceRef:id},{token:"d".repeat(32)},tenant,async(url,init)=>{
 assert.equal(new URL(url).hostname,"api.cloudflare.com");
 if(!url.endsWith("/query"))return Response.json({success:true,result:{uuid:id}});
 const body=JSON.parse(init.body);let results;
 if(body.sql.startsWith("SELECT tenant_id"))results=[{tenant_id:tenant,purpose:"encrypted_backup"}];
 else if(body.sql.startsWith("SELECT payload"))results=d1Store===null?[]:[{payload:d1Store}];
 else{assert.ok(body.sql.startsWith("INSERT INTO erp_storage_archive_v1"));assert.equal(body.params[0],tenant);d1Store=body.params[2];results=[]}
 return Response.json({success:true,result:[{success:true,results}]});
});
assert.equal((await d1.put(backup)).state,"verified");assert.equal(await d1.get(backup),backup.wire);

let clStore=null;
const media=await makeStorageRecord({tenant,family:"media",id:"fixture-image",createdAt:now,payload:"synthetic-only",keyHex:key});
// Public example from https://cloudinary.com/documentation/get_started_with_the_cli_tutorial
const cloudinaryApiKey="123456789012345";
const cloudinaryProfile={id,kind:"cloudinary",accountRef:"fixture",resourceRef:"private"};
const cl=await createNativeStorageAdapter(cloudinaryProfile,{apiKey:cloudinaryApiKey,apiSecret:"c".repeat(32)},tenant,async(url,init)=>{
 const u=new URL(url);assert.equal(u.hostname,"api.cloudinary.com");
 if(u.pathname.endsWith("/ping")){assert.equal(init.headers.Authorization,"Basic "+btoa(cloudinaryApiKey+":"+"c".repeat(32)));return Response.json({status:"ok"});}
 if(u.pathname.endsWith("/raw/upload")){
  const form=init.body;assert.equal(form.get("type"),"authenticated");assert.equal(form.get("overwrite"),"false");
  assert.ok(/^[a-f0-9]{64}$/.test(form.get("signature")));clStore=await form.get("file").text();
  return Response.json({public_id:form.get("public_id"),type:"authenticated",resource_type:"raw"});
 }
 assert.equal(u.searchParams.get("type"),"authenticated");
 return clStore===null?new Response("",{status:404}):new Response(clStore);
});
assert.equal((await cl.test()).state,"verified_read");
assert.equal((await cl.put(media)).state,"verified");assert.equal(await cl.get(media),media.wire);
let malformedCalls=0;
const rejectFetch=async()=>{malformedCalls++;throw Error("Malformed credentials must not contact a provider");};
for(const apiKey of ["","12345678901234x","123456789012345:extra","123456789012345\n"," 123456789012345","1".repeat(65),123456789012345,undefined]){
 await assert.rejects(()=>createNativeStorageAdapter(cloudinaryProfile,{apiKey,apiSecret:"c".repeat(32)},tenant,rejectFetch));
}
for(const apiSecret of ["short","c".repeat(15),"c".repeat(32)+"\n"]){
 await assert.rejects(()=>createNativeStorageAdapter(cloudinaryProfile,{apiKey:cloudinaryApiKey,apiSecret},tenant,rejectFetch));
}
await assert.rejects(()=>createNativeStorageAdapter({id,kind:"upstash_redis",resourceRef:"https://fixture.upstash.io"},{token:"t".repeat(15)},tenant,rejectFetch));
assert.equal(malformedCalls,0);
console.log("PASS Cloudinary 15-digit public API key, malformed identifier rejection and unchanged secret/token checks.");
console.log("PASS remaining native transport synthetic API contract fixtures, OAuth signature and FCM validate-only.");

for(const kind of ["oracle_storage","external_storage","prometheus_grafana"]){
 const profile={id,kind,accountRef:"fixture-archive",resourceRef:"https://archive.example.test"};
 const admitted=[{tenant,profileId:id,kind,origin:"https://archive.example.test",archive:"fixture-archive"}];
 const creds={readToken:"r".repeat(40),writeToken:"w".repeat(40)};
 const families=kind==="external_storage"?["monitoring","btrc"]:kind==="prometheus_grafana"?["ping","graph"]:["ping","graph","monitoring","btrc","media","backup"];
 const record=kind==="external_storage"?await makeStorageRecord({tenant,family:"monitoring",id:"fixture-log",createdAt:now,payload:"synthetic system log",keyHex:key}):ping;
 let stored=null,calls=0;
 const fetcher=async(url,init)=>{
  calls++;const u=new URL(url);assert.equal(u.origin,"https://archive.example.test");
  if(u.pathname.endsWith("/health")){assert.equal(init.headers.Authorization,"Bearer "+creds.readToken);return Response.json({protocol:"erp-isolated-storage-archive-v1",tenant,archive:profile.accountRef,families,metricsEnabled:kind==="prometheus_grafana"});}
  assert.equal(u.pathname,"/storage-archive/v1/record");
  if(init.method==="PUT"){
   assert.equal(init.headers.Authorization,"Bearer "+creds.writeToken);const r=JSON.parse(init.body);stored=r.wire;
   return Response.json({state:"verified",key:u.searchParams.get("key"),digest:r.digest,duplicate:false});
  }
  assert.equal(init.headers.Authorization,"Bearer "+creds.readToken);
  return stored===null?new Response("",{status:404}):new Response(stored);
 };
 await assert.rejects(()=>createNativeStorageAdapter(profile,creds,tenant,fetcher,[]));assert.equal(calls,0);
 await assert.rejects(()=>createNativeStorageAdapter(profile,creds,"other-tenant",fetcher,admitted));assert.equal(calls,0);
 const driver=await createNativeStorageAdapter(profile,creds,tenant,fetcher,admitted);
 assert.equal((await driver.test()).state,"verified_read");
 assert.equal((await driver.put(record)).state,"verified");
 assert.equal((await driver.put(record)).duplicate,true);
 assert.equal(await driver.get(record),record.wire);
 const wrong=await createNativeStorageAdapter(profile,creds,tenant,async()=>Response.json({protocol:"erp-isolated-storage-archive-v1",tenant:"wrong",archive:profile.accountRef,families,metricsEnabled:true}),admitted);
 await assert.rejects(()=>wrong.test());
}
console.log("PASS admitted Oracle/external/Prometheus archive connector mock contracts and tenant isolation.");
