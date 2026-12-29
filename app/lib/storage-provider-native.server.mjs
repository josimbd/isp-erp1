// Isolated native transport foundation. No production ingest or cron imports this file.
// Callers must supply a verified tenant, admitted profile and server-side credentials.
// A receipt proves a bounded object readback, not an active route or restored database.
const MAX_BYTES=256*1024;
const MAX_REPLY=2*1024*1024;
const encoder=()=>new TextEncoder();
const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const segment=(x,max=128)=>typeof x==="string"&&x.length<=max&&/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(x);
const uuid=x=>typeof x==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const hex32=x=>typeof x==="string"&&/^[a-f0-9]{32}$/.test(x);
const bucket=x=>typeof x==="string"&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,62}$/.test(x);
const safeToken=x=>typeof x==="string"&&x.length>=16&&x.length<=8192&&!/[\s\x00-\x1f\x7f]/.test(x);
const families=["ping","graph","monitoring","btrc","media","backup"];
const allow={
 firebase_rtdb:["ping","graph"],upstash_redis:["ping","graph"],
 supabase_storage:["media","backup"],cloudflare_r2:["media","backup","monitoring","btrc","ping","graph"],
 backblaze_b2:["media","backup"],cloudinary:["media"],
 github_private_vault:["backup"],gitlab_private_vault:["backup"],cloudflare_d1_backup:["backup"],
 firebase_storage:families,firebase_firestore:families,cloudflare_kv:families,
 s3_compatible:families,custom_rest:families,webdav:["backup","media"],
 oracle_storage:["ping","graph","monitoring","btrc","media","backup"],external_storage:["monitoring","btrc"],prometheus_grafana:["ping","graph"],
};
export const nativeProviderKinds=Object.freeze(Object.keys(allow));
export class StorageTransportError extends Error{
 constructor(code){super("Storage transport "+code);this.code=code;}
}
const fail=code=>{throw new StorageTransportError(code)};
const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,"0")).join("");
const bytes=x=>typeof x==="string"?encoder().encode(x):x;
const base64=b=>{let s="";for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192));return btoa(s)};
const unbase64=s=>Uint8Array.from(atob(s.replace(/\s/g,"")),c=>c.charCodeAt(0));
const b64url=b=>base64(b).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
export async function sha256(value){return hex(await crypto.subtle.digest("SHA-256",bytes(value)))}
const path=x=>x.split("/").map(s=>encodeURIComponent(s)).join("/");
const auth=t=>({Authorization:"Bearer "+t});
const jsonHeaders={"Content-Type":"application/json"};
const required=(c,k)=>{if(!safeToken(c[k]))fail("credentials");return c[k]};
const exactOrigin=(raw,rx)=>{
 let u;try{u=new URL(raw)}catch{fail("endpoint")}
 if(u.protocol!=="https:"||u.username||u.password||u.port||u.pathname!=="/"||u.search||u.hash||!rx.test(u.hostname))fail("endpoint");
 return u.origin;
};
const dnsOrigin=/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/;
function admittedOrigin(raw,p,tenant,archiveAdmissions,archive){
 const origin=exactOrigin(raw,dnsOrigin);
 if(!Array.isArray(archiveAdmissions)||archiveAdmissions.length>100||
    archiveAdmissions.filter(a=>obj(a)&&a.tenant===tenant&&a.profileId===p.id&&a.kind===p.kind&&a.origin===origin&&a.archive===archive).length!==1)fail("not_admitted");
 return origin;
}
async function boundedBody(response,limit){
 const reader=response.body?.getReader();if(!reader)fail("response");
 const parts=[];let n=0;
 try{for(;;){const p=await reader.read();if(p.done)break;n+=p.value.byteLength;if(n>limit){await reader.cancel();fail("response_size")}parts.push(p.value)}}finally{reader.releaseLock()}
 const output=new Uint8Array(n);let offset=0;for(const p of parts){output.set(p,offset);offset+=p.length}return output;
}
async function request(fetcher,url,init={},missing=false){
 let r;try{r=await fetcher(url,{...init,redirect:"error",signal:AbortSignal.timeout(12000)})}catch{fail("unavailable")}
 if(missing&&r.status===404)return null;
 if(!r.ok)fail(r.status===401||r.status===403?"denied":r.status===409||r.status===412?"conflict":r.status===429?"rate_limit":"unavailable");
 return r;
}
const readJson=async(r,limit=MAX_REPLY)=>{if(r===null)return null;try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await boundedBody(r,limit)))}catch(e){if(e instanceof StorageTransportError)throw e;fail("response")}};
const readText=async(r)=>r===null?null:new TextDecoder("utf-8",{fatal:true}).decode(await boundedBody(r,MAX_BYTES));
const jsonRequest=async(fetcher,url,init={},missing=false)=>readJson(await request(fetcher,url,init,missing));
function checkProfile(p,tenant){
 if(!obj(p)||!segment(tenant,64)||!uuid(p.id)||!Object.hasOwn(allow,p.kind))fail("profile");
}
function objectKey(r){return "erp-v1/"+r.tenant+"/"+r.family+"/"+r.id+"/"+r.digest+".json"}
async function validateRecord(r,tenant,kind){
 if(!obj(r)||r.tenant!==tenant||!allow[kind].includes(r.family)||!segment(r.id,128)||
    typeof r.wire!=="string"||bytes(r.wire).length>MAX_BYTES||typeof r.digest!=="string"||
    !/^[a-f0-9]{64}$/.test(r.digest)||await sha256(r.wire)!==r.digest)fail("record");
 if(!Number.isSafeInteger(r.createdAt)||r.createdAt<0||r.expiresAt!==retentionExpiry(r.family,r.createdAt))fail("retention");
 // Sensitive objects are always sealed before leaving the ERP.
 let v;try{v=JSON.parse(r.wire)}catch{fail("integrity")}
 if(!obj(v)||v.version!==1||["tenant","family","id","createdAt","expiresAt"].some(k=>v[k]!==r[k]))fail("integrity");
 if(!["ping","graph"].includes(r.family)){
  if(v.algorithm!=="A256GCM"||typeof v.iv!=="string"||typeof v.ciphertext!=="string"||! /^[A-Za-z0-9+/]{16}$/.test(v.iv)||v.ciphertext.length<24)fail("encryption_required");
 }else if(typeof v.payload!=="string")fail("integrity");
 return objectKey(r);
}
export function retentionExpiry(family,createdAt){
 if(!families.includes(family)||!Number.isSafeInteger(createdAt)||createdAt<0)fail("retention");
 if(family==="ping")return createdAt+86400000;
 if(family==="monitoring")return createdAt+90*86400000;
 return 0; // BTRC, media, graph and backups require their own approved policy.
}
export async function makeStorageRecord({tenant,family,id,createdAt,payload,keyHex}){
 if(!segment(tenant,64)||!families.includes(family)||!segment(id)||!Number.isSafeInteger(createdAt)||createdAt<0)fail("record");
 const expiresAt=retentionExpiry(family,createdAt);
 if(!Number.isSafeInteger(expiresAt))fail("retention");
 const raw=typeof payload==="string"?payload:JSON.stringify(payload);
 if(typeof raw!=="string"||bytes(raw).length>MAX_BYTES/2)fail("record_size");
 let wire;
 if(["ping","graph"].includes(family))wire=JSON.stringify({version:1,tenant,family,id,createdAt,expiresAt,payload:raw});
 else{
  if(typeof keyHex!=="string"||!/^[a-f0-9]{64}$/i.test(keyHex))fail("encryption_required");
  const key=await crypto.subtle.importKey("raw",Uint8Array.from(keyHex.match(/../g),x=>parseInt(x,16)),"AES-GCM",false,["encrypt"]);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const aad=bytes(JSON.stringify(["erp-storage-v1",tenant,family,id,createdAt,expiresAt]));
  const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad},key,bytes(raw));
  wire=JSON.stringify({version:1,algorithm:"A256GCM",tenant,family,id,createdAt,expiresAt,iv:base64(iv),ciphertext:base64(new Uint8Array(encrypted))});
 }
 if(bytes(wire).length>MAX_BYTES)fail("record_size");
 return Object.freeze({tenant,family,id,createdAt,expiresAt,wire,digest:await sha256(wire)});
}
export async function openStorageRecord(record,keyHex){
 if(!obj(record)||typeof record.wire!=="string"||bytes(record.wire).length>MAX_BYTES||await sha256(record.wire)!==record.digest)fail("integrity");
 let v;try{v=JSON.parse(record.wire)}catch{fail("integrity")}
 for(const k of ["tenant","family","id","createdAt","expiresAt"])if(v[k]!==record[k])fail("integrity");
 if(["ping","graph"].includes(record.family)){if(typeof v.payload!=="string")fail("integrity");return v.payload}
 if(v.algorithm!=="A256GCM"||typeof keyHex!=="string"||!/^[a-f0-9]{64}$/i.test(keyHex))fail("encryption_required");
 try{
  const key=await crypto.subtle.importKey("raw",Uint8Array.from(keyHex.match(/../g),x=>parseInt(x,16)),"AES-GCM",false,["decrypt"]);
  const aad=bytes(JSON.stringify(["erp-storage-v1",record.tenant,record.family,record.id,record.createdAt,record.expiresAt]));
  return new TextDecoder("utf-8",{fatal:true}).decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:unbase64(v.iv),additionalData:aad},key,unbase64(v.ciphertext)));
 }catch{fail("integrity")}
}
async function googleToken(c,scope,fetcher){
 if(typeof c.clientEmail!=="string"||! /^[A-Za-z0-9_.+-]+@[A-Za-z0-9.-]+\.gserviceaccount\.com$/.test(c.clientEmail)||
    typeof c.privateKey!=="string"||c.privateKey.length>20000)fail("credentials");
 const pem=/^-----BEGIN PRIVATE KEY-----\s+([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----\s*$/.exec(c.privateKey);
 if(!pem)fail("credentials");
 const now=Math.floor(Date.now()/1000),aud="https://oauth2.googleapis.com/token";
 const header=b64url(bytes(JSON.stringify({alg:"RS256",typ:"JWT"})));
 const claims=b64url(bytes(JSON.stringify({iss:c.clientEmail,scope,aud,iat:now,exp:now+3300})));
 let key;try{key=await crypto.subtle.importKey("pkcs8",unbase64(pem[1]),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"])}catch{fail("credentials")}
 const signed=header+"."+claims+"."+b64url(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,bytes(header+"."+claims))));
 const v=await jsonRequest(fetcher,aud,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion:signed}).toString()});
 if(!obj(v)||!safeToken(v.access_token))fail("credentials");return v.access_token;
}
async function hmac(key,value){
 const k=await crypto.subtle.importKey("raw",bytes(key),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return new Uint8Array(await crypto.subtle.sign("HMAC",k,bytes(value)));
}
async function b2Request(p,c,fetcher,method,key,body){
 if(!bucket(p.resourceRef)||typeof c.region!=="string"||!/^[a-z]{2}-[a-z0-9-]+-\d{3}$/.test(c.region)||!segment(c.keyId,128)||!safeToken(c.applicationKey))fail("credentials");
 const host="s3."+c.region+".backblazeb2.com",uri="/"+encodeURIComponent(p.resourceRef)+(key?"/"+path(key):"");
 const stamp=new Date().toISOString().replace(/[:-]|\.\d{3}/g,""),day=stamp.slice(0,8),payloadHash=await sha256(body??"");
 const canonical="host:"+host+"\n"+"x-amz-content-sha256:"+payloadHash+"\n"+"x-amz-date:"+stamp+"\n";
 const signed="host;x-amz-content-sha256;x-amz-date",scope=day+"/"+c.region+"/s3/aws4_request";
 const canonicalRequest=[method,uri,"",canonical,signed,payloadHash].join("\n");
 const stringToSign=["AWS4-HMAC-SHA256",stamp,scope,await sha256(canonicalRequest)].join("\n");
 const sig=hex(await hmac(await hmac(await hmac(await hmac(await hmac("AWS4"+c.applicationKey,day),c.region),"s3"),"aws4_request"),stringToSign));
 return request(fetcher,"https://"+host+uri,{method,headers:{Authorization:"AWS4-HMAC-SHA256 Credential="+c.keyId+"/"+scope+", SignedHeaders="+signed+", Signature="+sig,"x-amz-content-sha256":payloadHash,"x-amz-date":stamp,...(body===undefined?{}:{"Content-Type":"application/octet-stream"})},...(body===undefined?{}:{body})},method==="GET");
}
const awsPart=x=>encodeURIComponent(x).replace(/[!'()*]/g,ch=>"%"+ch.charCodeAt(0).toString(16).toUpperCase());
async function s3Request(p,c,fetcher,origin,method,key,body){
 const host=new URL(origin).host;
 const uri="/"+awsPart(p.resourceRef)+(key?"/"+key.split("/").map(awsPart).join("/"):"");
 const stamp=new Date().toISOString().replace(/[:-]|\.\d{3}/g,""),day=stamp.slice(0,8),payloadHash=await sha256(body??"");
 const headers={"x-amz-content-sha256":payloadHash,"x-amz-date":stamp,...(method==="PUT"?{"if-none-match":"*"}:{})};
 const canonicalValues={host,...headers},selected=Object.keys(canonicalValues).sort();
 const canonical=selected.map(k=>k+":"+canonicalValues[k]+"\n").join(""),signed=selected.join(";");
 const scope=day+"/"+p.accountRef+"/s3/aws4_request";
 const req=[method,uri,"",canonical,signed,payloadHash].join("\n");
 const msg=["AWS4-HMAC-SHA256",stamp,scope,await sha256(req)].join("\n");
 const signingKey=await hmac(await hmac(await hmac(await hmac("AWS4"+c.secretAccessKey,day),p.accountRef),"s3"),"aws4_request");
 const sig=hex(await hmac(signingKey,msg));
 return request(fetcher,origin+uri,{method,headers:{...headers,Authorization:"AWS4-HMAC-SHA256 Credential="+c.accessKeyId+"/"+scope+", SignedHeaders="+signed+", Signature="+sig},...(body===undefined?{}:{body})},method==="GET");
}
function githubRepo(p){if(typeof p.resourceRef!=="string"||!/^[-A-Za-z0-9_.]+\/[-A-Za-z0-9_.]+$/.test(p.resourceRef)||p.resourceRef.split("/").some(x=>x==="."||x===".."))fail("profile");return "https://api.github.com/repos/"+path(p.resourceRef)}
const cloudBase=p=>{if(!hex32(p.accountRef))fail("profile");return "https://api.cloudflare.com/client/v4/accounts/"+p.accountRef};
function assertCF(v){if(!obj(v)||v.success!==true)fail("provider_rejected");return v.result}
function cloudinaryBase(p){if(!segment(p.accountRef,80))fail("profile");return "https://api.cloudinary.com/v1_1/"+encodeURIComponent(p.accountRef)}
async function cloudSignature(c,params){return sha256(Object.keys(params).sort().map(k=>k+"="+params[k]).join("&")+required(c,"apiSecret"))}
export async function createNativeStorageAdapter(profile,credentials,tenant,fetcher=fetch,archiveAdmissions=[]){
 checkProfile(profile,tenant);if(!obj(credentials))fail("credentials");
 const p=profile,c=credentials;
 let probe,read,write;
 if(["oracle_storage","external_storage","prometheus_grafana","custom_rest"].includes(p.kind)){
  // A tenant admin supplies the URL and scoped tokens in the UI. Independently
  // registered HTTPS endpoints prevent arbitrary SSRF and cross-tenant egress.
  if(!segment(p.accountRef,128))fail("not_admitted");
  const origin=admittedOrigin(p.resourceRef,p,tenant,archiveAdmissions,p.accountRef);
  const readToken=required(c,"readToken"),writeToken=required(c,"writeToken");
  if(!/^[A-Za-z0-9_-]{32,128}$/.test(readToken)||! /^[A-Za-z0-9_-]{32,128}$/.test(writeToken)||readToken===writeToken)fail("credentials");
  const base=origin+"/storage-archive/v1";
  const expectedFamilies=allow[p.kind];
  let capabilities=[];
  probe=async()=>{
   const v=await jsonRequest(fetcher,base+"/health",{headers:auth(readToken)});
   if(!obj(v)||v.protocol!=="erp-isolated-storage-archive-v1"||v.tenant!==tenant||v.archive!==p.accountRef||
      !Array.isArray(v.families)||v.families.length===0||new Set(v.families).size!==v.families.length||
      !v.families.every(f=>expectedFamilies.includes(f))||typeof v.metricsEnabled!=="boolean"||
      (p.kind==="prometheus_grafana"&&!v.metricsEnabled))return false;
   capabilities=v.families;
   return true;
  };
  const url=k=>base+"/record?"+new URLSearchParams({key:k});
  read=async k=>{if(!capabilities.includes(k.split("/")[2]))fail("not_admitted");return readText(await request(fetcher,url(k),{headers:auth(readToken)},true));};
  write=async(k,r)=>{
   if(!capabilities.includes(r.family))fail("not_admitted");
   const v=await jsonRequest(fetcher,url(k),{method:"PUT",headers:{...auth(writeToken),...jsonHeaders},body:JSON.stringify(r)});
   if(!obj(v)||v.state!=="verified"||v.key!==k||v.digest!==r.digest||typeof v.duplicate!=="boolean")fail("uncertain");
  };
 }else if(p.kind==="firebase_rtdb"){
  const origin=exactOrigin(p.resourceRef,/^[a-z0-9-]+(?:\.[a-z0-9-]+)?\.(?:firebaseio\.com|firebasedatabase\.app)$/);
  const token=await googleToken(c,"https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email",fetcher);
  const url=k=>origin+"/"+path(k)+".json";
  probe=async()=>{await jsonRequest(fetcher,url("erp-v1/"+tenant+"/connection-probe"),{headers:auth(token)});return true};
  read=async k=>{const v=await jsonRequest(fetcher,url(k),{headers:auth(token)});if(v===null)return null;if(typeof v!=="string")fail("integrity");return v};
  write=async(k,r)=>{await request(fetcher,url(k),{method:"PUT",headers:{...auth(token),...jsonHeaders,"If-Match":"null_etag"},body:JSON.stringify(r.wire)})};
 }else if(p.kind==="firebase_storage"){
  if(!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(p.accountRef)||!bucket(p.resourceRef))fail("profile");
  const token=await googleToken(c,"https://www.googleapis.com/auth/devstorage.read_write",fetcher);
  const b="/storage/v1/b/"+encodeURIComponent(p.resourceRef),base="https://storage.googleapis.com",headers=auth(token);
  probe=async()=>{
   const v=await jsonRequest(fetcher,base+b+"?fields=name,iamConfiguration", {headers});
   return obj(v)&&v.name===p.resourceRef&&v.iamConfiguration?.publicAccessPrevention==="enforced";
  };
  read=async k=>readText(await request(fetcher,base+b+"/o/"+encodeURIComponent(k)+"?alt=media",{headers},true));
  write=async(k,r)=>{
   const q=new URLSearchParams({uploadType:"media",name:k,ifGenerationMatch:"0"});
   await request(fetcher,base+"/upload"+b+"/o?"+q,{method:"POST",headers:{...headers,"Content-Type":"application/octet-stream"},body:r.wire});
  };
 }else if(p.kind==="firebase_firestore"){
  if(!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(p.accountRef)||
     !(p.resourceRef==="(default)"||/^[a-z][a-z0-9-]{2,61}[a-z0-9]$/.test(p.resourceRef)))fail("profile");
  const token=await googleToken(c,"https://www.googleapis.com/auth/datastore",fetcher),headers=auth(token);
  const root="projects/"+p.accountRef+"/databases/"+p.resourceRef+"/documents/erp_storage_v1/"+tenant;
  const base="https://firestore.googleapis.com/v1/"+root;
  const relative=k=>{const [, , family,id,digest]=k.split("/");return {family,documentId:id+"-"+digest.slice(0,-5)}};
  // One bounded, read-only operation tests access without creating a probe record.
  probe=async()=>obj(await jsonRequest(fetcher,base+"/storage_probe?pageSize=1&mask.fieldPaths=wire",{headers}));
  read=async k=>{
   const {family,documentId}=relative(k);
   const v=await jsonRequest(fetcher,base+"/"+family+"/"+documentId+"?mask.fieldPaths=wire",{headers},true);
   if(v===null)return null;
   if(!obj(v)||v.name!==root+"/"+family+"/"+documentId||typeof v.fields?.wire?.stringValue!=="string")fail("integrity");
   return v.fields.wire.stringValue;
  };
  write=async(k,r)=>{
   const {family,documentId}=relative(k);
   await request(fetcher,base+"/"+family+"?"+new URLSearchParams({documentId}),{method:"POST",headers:{...headers,...jsonHeaders},body:JSON.stringify({fields:{wire:{stringValue:r.wire}}})});
  };
 }else if(p.kind==="upstash_redis"){
  const origin=exactOrigin(p.resourceRef,/^[a-z0-9-]+\.upstash\.io$/),token=required(c,"token");
  const command=async args=>{const v=await jsonRequest(fetcher,origin,{method:"POST",headers:{...auth(token),...jsonHeaders},body:JSON.stringify(args)});if(!obj(v)||Object.hasOwn(v,"error")||!Object.hasOwn(v,"result"))fail("provider_rejected");return v.result};
  probe=async()=>await command(["PING"])==="PONG";
  read=async k=>{const v=await command(["GET",k]);if(v!==null&&typeof v!=="string")fail("integrity");return v};
  write=async(k,r)=>{const ttl=r.family==="ping"?Math.floor((r.expiresAt-Date.now())/1000):86400;if(ttl<1||ttl>86400)fail("retention");const v=await command(["SET",k,r.wire,"EX",ttl,"NX"]);if(v!=="OK"&&v!==null)fail("provider_rejected")};
 }else if(p.kind==="supabase_storage"){
  if(!segment(p.accountRef,64)||!bucket(p.resourceRef))fail("profile");
  const base="https://"+p.accountRef+".supabase.co/storage/v1",token=required(c,"token");
  const headers={...auth(token),apikey:token};
  const b=encodeURIComponent(p.resourceRef);
  probe=async()=>{const v=await jsonRequest(fetcher,base+"/bucket/"+b,{headers});return obj(v)&&v.id===p.resourceRef&&v.public===false};
  read=async k=>readText(await request(fetcher,base+"/object/authenticated/"+b+"/"+path(k),{headers},true));
  write=async(k,r)=>{await request(fetcher,base+"/object/"+b+"/"+path(k),{method:"POST",headers:{...headers,"Content-Type":"application/octet-stream","x-upsert":"false"},body:r.wire})};
 }else if(p.kind==="cloudflare_r2"){
  if(!bucket(p.resourceRef))fail("profile");
  const base=cloudBase(p)+"/r2/buckets/"+encodeURIComponent(p.resourceRef),headers=auth(required(c,"token"));
  probe=async()=>{const v=assertCF(await jsonRequest(fetcher,base,{headers}));return obj(v)&&v.name===p.resourceRef};
  read=async k=>readText(await request(fetcher,base+"/objects/"+path(k),{headers},true));
  write=async(k,r)=>{assertCF(await jsonRequest(fetcher,base+"/objects/"+path(k),{method:"PUT",headers:{...headers,"Content-Type":"application/octet-stream"},body:r.wire}))};
 }else if(p.kind==="cloudflare_kv"){
  if(!hex32(p.resourceRef))fail("profile");
  const base=cloudBase(p)+"/storage/kv/namespaces/"+p.resourceRef,headers=auth(required(c,"token"));
  const valueUrl=k=>base+"/values/"+encodeURIComponent(k);
  probe=async()=>Array.isArray(assertCF(await jsonRequest(fetcher,base+"/keys?"+new URLSearchParams({prefix:"erp-v1/"+tenant+"/",limit:"10"}),{headers})));
  read=async k=>readText(await request(fetcher,valueUrl(k),{headers},true));
  // KV may not return a just-written key immediately. The shared receipt
  // verifier treats inconclusive readback as uncertain, never as failover-safe.
  write=async(k,r)=>{
   const ttl=r.expiresAt?Math.floor((r.expiresAt-Date.now())/1000):0;
   if(r.expiresAt&&ttl<60)fail("retention");
   const url=valueUrl(k)+(ttl?"?"+new URLSearchParams({expiration_ttl:String(ttl)}):"");
   assertCF(await jsonRequest(fetcher,url,{method:"PUT",headers:{...headers,"Content-Type":"application/octet-stream"},body:r.wire}));
  };
 }else if(p.kind==="s3_compatible"){
  if(!bucket(p.resourceRef)||!segment(p.accountRef,64)||!segment(c.accessKeyId,128)||!safeToken(c.secretAccessKey))fail("credentials");
  const origin=admittedOrigin(c.endpoint,p,tenant,archiveAdmissions,p.resourceRef);
  probe=async()=>!!await s3Request(p,c,fetcher,origin,"HEAD","");
  read=async k=>readText(await s3Request(p,c,fetcher,origin,"GET",k));
  write=async(k,r)=>{await s3Request(p,c,fetcher,origin,"PUT",k,r.wire)};
 }else if(p.kind==="webdav"){
  // RFC 4918 WebDAV and RFC 9110 conditional PUT. The platform admits the
  // exact existing private HTTPS collection; do not create directories, accept
  // redirects, contact private IPs, or follow server-provided links.
  let collection;try{collection=new URL(p.resourceRef)}catch{fail("endpoint")}
  if(collection.href!==p.resourceRef||collection.pathname==="/"||
   !/^\/(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)+$/.test(collection.pathname)||
   collection.pathname.length>480||collection.username||collection.password||collection.port||collection.search||collection.hash)fail("endpoint");
  admittedOrigin(collection.origin+"/",p,tenant,archiveAdmissions,p.resourceRef);
  const user=c.username,password=required(c,"password");
  if(typeof user!=="string"||user.length<1||user.length>256||/[:\x00-\x20\x7f]/.test(user))fail("credentials");
  const headers={Authorization:"Basic "+base64(bytes(user+":"+password))};
  const url=async k=>collection.href+"erp-"+await sha256(k)+".json";
  probe=async()=>{
   // A public collection must never be admitted as an encrypted backup target.
   // A private collection may return 401 or 403 before authentication.
   let naked;try{naked=await fetcher(collection.href,{method:"HEAD",redirect:"error",signal:AbortSignal.timeout(12000)})}catch{fail("unavailable")}
   if(naked.status!==401&&naked.status!==403)return false;
   const opts=await request(fetcher,collection.href,{method:"OPTIONS",headers});
   const capabilities=(opts.headers.get("dav")??"").split(",").map(x=>x.trim());
   if(!capabilities.includes("1"))return false;
   return !!await request(fetcher,collection.href,{method:"HEAD",headers});
  };
  read=async k=>readText(await request(fetcher,await url(k),{method:"GET",headers},true));
  write=async(k,r)=>{await request(fetcher,await url(k),{method:"PUT",headers:{...headers,"Content-Type":"application/octet-stream","If-None-Match":"*"},body:r.wire})};
 }else if(p.kind==="backblaze_b2"){
  probe=async()=>!!await b2Request(p,c,fetcher,"HEAD","");
  read=async k=>readText(await b2Request(p,c,fetcher,"GET",k));
  write=async(k,r)=>{await b2Request(p,c,fetcher,"PUT",k,r.wire)};
 }else if(p.kind==="github_private_vault"){
  const base=githubRepo(p),token=required(c,"token");
  if(typeof c.branch!=="string"||! /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(c.branch)||c.branch.includes(".."))fail("credentials");
  const headers={...auth(token),Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28"};
  probe=async()=>{const v=await jsonRequest(fetcher,base,{headers});return obj(v)&&v.private===true&&v.full_name?.toLowerCase()===p.resourceRef.toLowerCase()&&v.default_branch!==undefined};
  const url=k=>base+"/contents/"+path(k);
  read=async k=>{const v=await jsonRequest(fetcher,url(k)+"?ref="+encodeURIComponent(c.branch),{headers},true);if(v===null)return null;if(!obj(v)||v.type!=="file"||v.encoding!=="base64"||typeof v.content!=="string"||v.path!==k)fail("integrity");const b=unbase64(v.content);if(b.length>MAX_BYTES)fail("response_size");return new TextDecoder("utf-8",{fatal:true}).decode(b)};
  write=async(k,r)=>{await request(fetcher,url(k),{method:"PUT",headers:{...headers,...jsonHeaders},body:JSON.stringify({message:"Add encrypted ERP archive chunk",branch:c.branch,content:base64(bytes(r.wire))})})};
 }else if(p.kind==="gitlab_private_vault"){
  // Repository files API: POST creates a new file only; no update/force push.
  // Require the exact independently admitted HTTPS instance/project pair.
  if(typeof p.resourceRef!=="string"||!/^[1-9][0-9]{0,14}$/.test(p.resourceRef)||
   typeof c.branch!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(c.branch)||c.branch.includes(".."))fail("credentials");
  const origin=admittedOrigin(p.accountRef,p,tenant,archiveAdmissions,p.resourceRef);
  const base=origin+"/api/v4/projects/"+p.resourceRef,headers={ "PRIVATE-TOKEN":required(c,"token") };
  probe=async()=>{
   const project=await jsonRequest(fetcher,base,{headers});
   if(!obj(project)||String(project.id)!==p.resourceRef||project.visibility!=="private"||project.archived!==false||typeof project.default_branch!=="string")return false;
   const branch=await jsonRequest(fetcher,base+"/repository/branches/"+encodeURIComponent(c.branch),{headers});
   return obj(branch)&&branch.name===c.branch&&branch.can_push===true;
  };
  const url=k=>base+"/repository/files/"+encodeURIComponent(k);
  read=async k=>{
   const v=await jsonRequest(fetcher,url(k)+"?ref="+encodeURIComponent(c.branch),{headers},true);
   if(v===null)return null;
   if(!obj(v)||v.file_path!==k||v.encoding!=="base64"||typeof v.content!=="string"||
      !Number.isSafeInteger(v.size)||v.size<0||v.size>MAX_BYTES||typeof v.content_sha256!=="string")fail("integrity");
   const b=unbase64(v.content);
   if(b.length!==v.size||await sha256(b)!==v.content_sha256)fail("integrity");
   return new TextDecoder("utf-8",{fatal:true}).decode(b);
  };
  write=async(k,r)=>{
   const v=await jsonRequest(fetcher,url(k),{method:"POST",headers:{...headers,...jsonHeaders},
     body:JSON.stringify({branch:c.branch,commit_message:"Add encrypted ERP archive chunk",encoding:"base64",content:base64(bytes(r.wire))})});
   if(!obj(v)||v.file_path!==k||v.branch!==c.branch)fail("uncertain");
  };
 }else if(p.kind==="cloudflare_d1_backup"){
  if(!uuid(p.resourceRef))fail("profile");
  const base=cloudBase(p)+"/d1/database/"+p.resourceRef,headers={...auth(required(c,"token")),...jsonHeaders};
  const query=async(sql,params)=>{const v=assertCF(await jsonRequest(fetcher,base+"/query",{method:"POST",headers,body:JSON.stringify({sql,params})}));if(!Array.isArray(v)||v.length!==1||v[0].success!==true||!Array.isArray(v[0].results))fail("provider_rejected");return v[0].results};
  probe=async()=>{const meta=assertCF(await jsonRequest(fetcher,base,{headers}));if(!obj(meta)||meta.uuid!==p.resourceRef)return false;
   const rows=await query("SELECT tenant_id,purpose FROM erp_storage_archive_config_v1",[]);
   return rows.length===1&&rows[0].tenant_id===tenant&&rows[0].purpose==="encrypted_backup"};
  read=async k=>{const rows=await query("SELECT payload FROM erp_storage_archive_v1 WHERE tenant_id=? AND object_key=?",[tenant,k]);if(rows.length>1||rows.length===1&&typeof rows[0].payload!=="string")fail("integrity");return rows.length?rows[0].payload:null};
  write=async(k,r)=>{await query("INSERT INTO erp_storage_archive_v1(tenant_id,object_key,payload) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM erp_storage_archive_config_v1 WHERE tenant_id=? AND purpose='encrypted_backup') ON CONFLICT(tenant_id,object_key) DO NOTHING",[tenant,k,r.wire,tenant])};
 }else if(p.kind==="cloudinary"){
  const base=cloudinaryBase(p),apiKey=c.apiKey,apiSecret=required(c,"apiSecret");
  // API keys are bounded public numeric identifiers, including Cloudinary's
  // documented 15-digit example. Secret/bearer-token validation stays separate.
  if(typeof apiKey!=="string"||!/^[0-9]{1,64}$/.test(apiKey))fail("credentials");
  // A Cloudinary account stores opaque encrypted RAW assets, not exposed images.
  const basic={Authorization:"Basic "+btoa(apiKey+":"+apiSecret)};
  probe=async()=>{const v=await jsonRequest(fetcher,base+"/ping",{headers:basic});return obj(v)&&v.status==="ok"};
  const publicId=k=>k.replaceAll("/","_");
  read=async k=>{
   const params={public_id:publicId(k),timestamp:String(Math.floor(Date.now()/1000)),type:"authenticated"};
   const signature=await cloudSignature(c,params);
   const q=new URLSearchParams({...params,api_key:apiKey,signature});
   return readText(await request(fetcher,base+"/raw/download?"+q.toString(),{},true));
  };
  write=async(k,r)=>{const params={overwrite:"false",public_id:publicId(k),timestamp:String(Math.floor(Date.now()/1000)),type:"authenticated"};
   const form=new FormData();for(const [key,value] of Object.entries(params))form.set(key,value);
   form.set("api_key",apiKey);form.set("signature",await cloudSignature(c,params));form.set("file",new Blob([r.wire],{type:"application/octet-stream"}),"archive.json");
   const v=await jsonRequest(fetcher,base+"/raw/upload",{method:"POST",body:form});
   if(!obj(v)||v.public_id!==publicId(k)||v.type!=="authenticated"||v.resource_type!=="raw")fail("provider_rejected")};
 }
 if(!probe||!read||!write)fail("unsupported");
 const ready=async()=>{if(!await probe())fail("not_verified")};
 return Object.freeze({
  kind:p.kind,
  async test(){await ready();return {state:"verified_read",write_verified:false,applied:false}},
  async get(record){const k=await validateRecord(record,tenant,p.kind);await ready();const actual=await read(k);if(actual===null)return null;if(await sha256(actual)!==record.digest)fail("integrity");return actual},
  // Read only an exact content-addressed object in this admitted tenant,
  // family and object ID. Verify the downloaded wire digest and envelope
  // before giving the internal restore verifier the encrypted record.
  async readVerifiedKey(family,id,key){
   if(!allow[p.kind].includes(family)||!segment(id,128))fail("record");
   const prefix="erp-v1/"+tenant+"/"+family+"/"+id+"/";
   if(typeof key!=="string"||!key.startsWith(prefix)||! /^[a-f0-9]{64}\.json$/.test(key.slice(prefix.length)))fail("record");
   const digest=key.slice(prefix.length,-5);
   await ready();const wire=await read(key);if(wire===null||await sha256(wire)!==digest)fail("integrity");
   let v;try{v=JSON.parse(wire)}catch{fail("integrity")}
   const record={tenant,family,id,createdAt:v.createdAt,expiresAt:v.expiresAt,wire,digest};
   if(await validateRecord(record,tenant,p.kind)!==key)fail("integrity");return record;
  },
  async put(record){
   const k=await validateRecord(record,tenant,p.kind);
   // Redis is only a short-lived live cache. All providers are content-addressed.
   await ready();
   const existing=await read(k);
   if(existing!==null){if(existing!==record.wire)fail("conflict");return {state:"verified",key:k,digest:record.digest,duplicate:true}}
   try{await write(k,record)}catch(e){
    // A remote timeout can hide a successful write. Only exact readback resolves it.
    const actual=await read(k).catch(()=>null);if(actual===record.wire)return {state:"verified",key:k,digest:record.digest,duplicate:true};
    fail("uncertain");
   }
   const actual=await read(k).catch(()=>null);if(actual!==record.wire)fail("uncertain");
   return {state:"verified",key:k,digest:record.digest,duplicate:false};
  }
 });
}
// Relay callers must persist the full encrypted record and destination receipts.
// On an unknown write result do not blindly fail over, acknowledge or drop a record.
export async function routeStorageRecord(rule,record,adapters){
 if(!obj(rule)||typeof rule.enabled!=="boolean"||!["mirror","failover"].includes(rule.mode)||!Array.isArray(rule.destinations)||new Set(rule.destinations).size!==rule.destinations.length||rule.destinations.length>8)fail("rule");
 if(!rule.enabled)return {state:"disabled",receipts:[],pending:[],applied:false};
 if(!rule.destinations.length)fail("rule");
 const receipts=[],pending=[];
 for(const id of rule.destinations){
  const a=adapters.get(id);
  if(!a){pending.push({id,reason:"not_admitted"});continue}
  try{const health=await a.test();if(health?.state!=="verified_read")fail("not_verified")}catch(e){pending.push({id,reason:e instanceof StorageTransportError?e.code:"unavailable"});continue}
  try{const v=await a.put(record);if(v.state!=="verified"||v.digest!==record.digest)fail("uncertain");receipts.push({id,...v});if(rule.mode==="failover")return {state:"verified",receipts,pending,applied:false}}
  catch(e){pending.push({id,reason:e instanceof StorageTransportError?e.code:"uncertain"});if(rule.mode==="failover")return {state:"review_required",receipts,pending,applied:false}}
 }
 return {state:pending.length?"pending":"verified",receipts,pending,applied:false};
}
// FCM is not a storage destination. This verifies credentials and a separately
// admitted test recipient without delivering a real push notification.
export async function validateFcmConnection(projectId,credentials,registrationToken,fetcher=fetch){
 if(!segment(projectId,128)||!safeToken(registrationToken))fail("credentials");
 const token=await googleToken(credentials,"https://www.googleapis.com/auth/firebase.messaging",fetcher);
 const v=await jsonRequest(fetcher,"https://fcm.googleapis.com/v1/projects/"+encodeURIComponent(projectId)+"/messages:send",{method:"POST",headers:{...auth(token),...jsonHeaders},body:JSON.stringify({validate_only:true,message:{token:registrationToken,data:{kind:"erp_connection_test"}}})});
 if(!obj(v)||typeof v.name!=="string")fail("provider_rejected");return {state:"validated_only",delivered:false};
}

// Telegram is a receipt-based encrypted backup transport, not a key-addressable
// primary database. The caller must persist the returned locator. Never resend
// after an uncertain sendDocument result without an independently checked receipt.
export async function createTelegramBackupAdapter(profile,credentials,tenant,fetcher=fetch){
 if(!obj(profile)||!uuid(profile.id)||profile.kind!=="telegram_backup"||!segment(tenant,64)||!obj(credentials))fail("profile");
 const token=credentials.token;
 if(typeof token!=="string"||!/^[0-9]{5,15}:[A-Za-z0-9_-]{25,100}$/.test(token)||
   typeof profile.resourceRef!=="string"||!/^[1-9][0-9]{4,15}$/.test(profile.resourceRef))fail("credentials");
 const api="https://api.telegram.org/bot"+token+"/",chat=profile.resourceRef;
 const telegram=async(method,body)=>{const r=await jsonRequest(fetcher,api+method,body instanceof FormData?{method:"POST",body}:body?{method:"POST",headers:jsonHeaders,body:JSON.stringify(body)}:{method:"GET"});if(!obj(r)||r.ok!==true||!obj(r.result))fail("provider_rejected");return r.result};
 async function verify(){
  const me=await telegram("getMe"),dest=await telegram("getChat",{chat_id:chat});
  if(me.is_bot!==true||dest.type!=="private"||String(dest.id)!==chat)fail("not_verified");
 }
 async function download(fileId){
  if(typeof fileId!=="string"||!segment(fileId,512))fail("receipt");
  const file=await telegram("getFile",{file_id:fileId});
  const key=file.file_path;
  if(typeof key!=="string"||key.length>512||!key.split("/").every(x=>/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(x)&&x!=="."&&x!==".."))fail("receipt");
  if(Number(file.file_size)>MAX_BYTES)fail("response_size");
  return readText(await request(fetcher,"https://api.telegram.org/file/bot"+token+"/"+path(key),{method:"GET"}));
 }
 return Object.freeze({
  kind:"telegram_backup",
  async test(){await verify();return {state:"verified_read",write_verified:false,applied:false}},
  async send(record){
   await validateRecord(record,tenant,"github_private_vault"); // same backup-only sealed record contract
   await verify();
   const form=new FormData();form.set("chat_id",chat);form.set("disable_notification","true");
   form.set("document",new Blob([record.wire],{type:"application/octet-stream"}),"erp-"+record.id+".enc");
   let receipt;try{receipt=await telegram("sendDocument",form)}catch{fail("uncertain")}
   const fileId=receipt.document?.file_id,messageId=receipt.message_id;
   if(typeof fileId!=="string"||!Number.isSafeInteger(messageId)||String(receipt.chat?.id)!==chat)fail("uncertain");
   const body=await download(fileId).catch(()=>null);
   if(body!==record.wire)fail("uncertain");
   return {state:"verified",digest:record.digest,fileId,messageId,duplicate:false};
  },
  async retrieve(record,fileId){
   await validateRecord(record,tenant,"github_private_vault");await verify();
   const body=await download(fileId);
   if(body===null||await sha256(body)!==record.digest)fail("integrity");
   return body;
  }
 });
}
