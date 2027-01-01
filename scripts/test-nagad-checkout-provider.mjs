// Synthetic Nagad provider protocol: no credentials, external network or D1.
import assert from "node:assert/strict";
import {generateKeyPairSync,sign,verify,publicEncrypt,privateDecrypt,constants} from "node:crypto";
import {build} from "esbuild";
const {outputFiles}=await build({entryPoints:["app/lib/nagad-checkout-provider.server.ts"],bundle:true,platform:"node",format:"esm",write:false});
const n=await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
const pair=()=>generateKeyPairSync("rsa",{modulusLength:2048});
const merchant=pair(),gateway=pair(),wrong=pair();
const credentials={merchantId:"123456789012345",merchantNumber:"01700000000",merchantPrivateKey:merchant.privateKey.export({format:"pem",type:"pkcs8"}),gatewayPublicKey:gateway.publicKey.export({format:"pem",type:"spki"})};
const c=n.nagadCredentials(credentials,"sandbox"),id=n.nagadOrderId(),ip="203.0.113.45",reference="sampleReference123456",challenge="A".repeat(40);
for(const [privateType,publicType] of [["pkcs8","spki"],["pkcs1","pkcs1"]]){
 const raw={...credentials,merchantPrivateKey:merchant.privateKey.export({format:"der",type:privateType}).toString("base64"),gatewayPublicKey:gateway.publicKey.export({format:"der",type:publicType}).toString("base64")};
 const canonical=n.normalizedNagadKeys(raw,"sandbox");
 assert.match(canonical.merchantPrivateKey,/^-----BEGIN PRIVATE KEY-----/);
 assert.match(canonical.gatewayPublicKey,/^-----BEGIN PUBLIC KEY-----/);
 assert.deepEqual(n.normalizedNagadKeys({...raw,...canonical},"sandbox"),canonical);
}
assert.throws(()=>n.normalizedNagadKeys({...credentials,merchantPrivateKey:"NotAK3y"},"sandbox"),/NAGAD_INVALID_RSA_KEY/);
let count=0,wrongSignature=false,wrongAmount=false,wrongStatus=false,statusCode="00_000_00";
const reply=async(url,options)=>{
 count++;
 assert.equal(options.redirect,"manual");assert.ok(options.signal);
 assert.equal(options.headers["X-KM-IP-V4"],ip);assert.equal(options.headers["X-KM-Client-Type"],"PC_WEB");assert.equal(options.headers["X-KM-Api-Version"],"v-0.2.0");
 assert.ok(url.startsWith(n.NAGAD_BASE.sandbox+"/"));
 if(options.method==="POST"){
  const body=JSON.parse(options.body);
  const plain=privateDecrypt({key:gateway.privateKey,padding:constants.RSA_PKCS1_PADDING},Buffer.from(body.sensitiveData,"base64"));
  assert.equal(verify("RSA-SHA1",plain,merchant.publicKey,Buffer.from(body.signature,"base64")),true);
  const data=JSON.parse(plain);assert.equal(data.merchantId,credentials.merchantId);assert.equal(data.orderId,id);
  if(url.includes("/initialize/")){
   assert.match(data.challenge,/^[A-F0-9]{40}$/);assert.match(body.dateTime,/^\d{14}$/);assert.equal(body.accountNumber,credentials.merchantNumber);
   const response=Buffer.from(JSON.stringify({paymentReferenceId:reference,random:challenge,acceptDateTime:body.dateTime}));
   return Response.json({sensitiveData:publicEncrypt({key:merchant.publicKey,padding:constants.RSA_PKCS1_PADDING},response).toString("base64"),signature:sign("RSA-SHA1",response,(wrongSignature?wrong:gateway).privateKey).toString("base64")});
  }
  assert.equal(data.amount,"10.05");assert.equal(data.currencyCode,"050");assert.equal(data.challenge,challenge);
  assert.equal(body.merchantCallbackURL,"https://erp.example.test/api/nagad-callback");
  return Response.json({callBackUrl:"https://sandbox.mynagad.com/pay/demo"});
 }
 assert.ok(url.endsWith("/verify/payment/"+reference));
 return Response.json({merchantId:credentials.merchantId,orderId:id,paymentRefId:reference,amount:wrongAmount?"10.04":"10.05",merchantMobileNo:credentials.merchantNumber,status:wrongStatus?"Success\n":"Success",statusCode,issuerPaymentRefNo:"ABCDE123"});
};
const initialized=await n.nagadInitialize(c,ip,id,reply);
assert.equal(initialized.paymentReferenceId,reference);
assert.equal(await n.nagadComplete(c,ip,id,1005,initialized,"https://erp.example.test/api/nagad-callback",reply),"https://sandbox.mynagad.com/pay/demo");
const expected={orderId:id,paymentReferenceId:reference,amountMinor:1005};
assert.equal((await n.nagadVerify(c,ip,expected,reply)).transactionId,"ABCDE123");
wrongSignature=true;await assert.rejects(n.nagadInitialize(c,ip,id,reply),/NAGAD_INVALID_SIGNED_RESPONSE/);
wrongAmount=true;await assert.rejects(n.nagadVerify(c,ip,expected,reply),/NAGAD_VERIFICATION_MISMATCH/);wrongAmount=false;
wrongStatus=true;await assert.rejects(n.nagadVerify(c,ip,expected,reply),/NAGAD_PAYMENT_NOT_SUCCESS/);wrongStatus=false;
for(statusCode of ["000","00_000_000"])assert.equal((await n.nagadVerify(c,ip,expected,reply)).transactionId,"ABCDE123");
statusCode="00_000_001";await assert.rejects(n.nagadVerify(c,ip,expected,reply),/NAGAD_PAYMENT_NOT_SUCCESS/);statusCode="00_000_00";
await assert.rejects(n.nagadInitialize(c,ip,id,async()=>new Response(null,{status:302,headers:{Location:"https://evil.test"}})),/NAGAD_HTTP_302/);
assert.throws(()=>n.nagadCredentials({...credentials,apiBase:"https://evil.test"},"live"),/NAGAD_UNAPPROVED_ENDPOINT/);
assert.throws(()=>n.nagadCheckoutUrl("https://mynagad.com.evil.test/pay","live"),/NAGAD_INVALID_CHECKOUT_URL/);
assert.throws(()=>n.nagadCheckoutUrl("https://sandbox.mynagad.com/pay","live"),/NAGAD_ENVIRONMENT_MISMATCH/);
assert.throws(()=>n.nagadCheckoutUrl("https://api.mynagad.com/pay","sandbox"),/NAGAD_ENVIRONMENT_MISMATCH/);
await assert.rejects(n.nagadInitialize(c,ip,id,async()=>Response.json({error:"NAGAD_PROXY_DNS"},{status:502})),/NAGAD_PROXY_DNS/);
assert.throws(()=>n.nagadAmountMinor("10.001"),/NAGAD_INVALID_AMOUNT/);
console.log("PASS Nagad v3.3 initialize, signed response, complete, verify, mismatch, status, redirect and host rejection (synthetic; no remote provider).");
await assert.rejects(n.nagadInitialize(c,ip,id,async()=>new Response('<html>secret-token-should-never-appear</html>',{status:200})),e=>e.code==="NAGAD_INVALID_JSON"&&e.diagnostic.includes("HTTP 200")&&e.diagnostic.includes("HTML")&&!e.diagnostic.includes("secret-token"));
await assert.rejects(n.nagadInitialize(c,ip,id,async()=>new Response('{"statusCode":"00_0000_001","message":"error\ntext","key":"private-secret"}',{status:400})),e=>e.code==="NAGAD_HTTP_400"&&e.diagnostic.includes("00_0000_001")&&!e.diagnostic.includes("private-secret"));
console.log("PASS Nagad redacted HTML diagnostics, HTTP and provider-code evidence, raw newline recovery.");
