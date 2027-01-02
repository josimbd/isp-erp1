import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {runInNewContext} from "node:vm";
import ts from "typescript";

// Synthetic data only. Never contacts a gateway or any database.
const require=createRequire(import.meta.url);
function load(file,imports={}){
 const code=ts.transpileModule(readFileSync(file,"utf8"),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,exports={};
 runInNewContext(code,{exports,Date,URL,Request,Response,JSON,Array,Object,String,Number,Boolean,Error,Promise,require:k=>{if(k in imports)return imports[k];if(k.startsWith("."))throw Error("Unmapped "+k+" in "+file);return require(k);}});return exports;
}
const ui=load("app/components/SystemHubGatewayUat.tsx",{react:{useState:()=>{throw Error("render")},useEffect:()=>{}},"react/jsx-runtime":{jsx:()=>null,jsxs:()=>null,Fragment:null}});

// bKash sandbox evidence: ids, coverage and each logged step.
const bkash=ui.normalizeRun("bkash","sandbox",{needsAuthorization:false,refundStatus:"completed",report:{merchantInvoiceNumber:"S3-ABC",status:"settled",paymentId:"TR0011XYZ",trxId:"BFD90JRLST",
 coverage:[{operation:"create",recorded:true,httpSuccess:true},{operation:"refund",recorded:true,httpSuccess:false},{operation:"search",recorded:false,httpSuccess:false}],
 evidence:[{operation:"create",request:{amount:"10.00"},response:{statusCode:"0000"},httpStatus:200,at:"2027-01-02T10:00:00.000Z"}]}});
assert.equal(bkash.status,"settled");
assert.equal(bkash.ids.paymentId,"TR0011XYZ");assert.equal(bkash.ids.trxId,"BFD90JRLST");assert.equal(bkash.ids.refundStatus,"completed");
assert.equal(bkash.steps.length,1);assert.equal(bkash.steps[0].name,"create");assert.equal(bkash.steps[0].http,200);
assert.equal(ui.normalizeRun("bkash","sandbox",{needsAuthorization:true,checkoutUrl:"https://sandbox.payment.bkash.com/x",report:{status:"initiated"}}).status,"waiting_for_payment");
console.log("PASS bKash sandbox evidence becomes one report with ids, coverage and steps");

// Nagad, UPay and SSLCOMMERZ runs read the same way; only HTTPS checkout links are kept.
const nagad=ui.normalizeRun("nagad","sandbox",{run:{orderId:"NG1",paymentReferenceId:"REF9",status:"checkout_ready",checkoutUrl:"https://sandbox-ssl.mynagad.com/x",steps:[{step:"Initialize",method:"POST",request:{},httpStatus:200,response:{},at:"2027-01-02T10:00:00.000Z"}]}});
assert.deepEqual([nagad.ids.orderId,nagad.ids.paymentReferenceId,nagad.steps[0].name,nagad.checkoutUrl],["NG1","REF9","Initialize","https://sandbox-ssl.mynagad.com/x"]);
const upay=ui.normalizeRun("upay","sandbox",{run:{txnId:"UP1",status:"verified",steps:[]}});
assert.equal(upay.ids.txnId,"UP1");
assert.equal(ui.normalizeRun("sslcommerz","sandbox",{report:{reference:"JSSL1",status:"checkout_pending"},checkoutUrl:"javascript:alert(1)"}).checkoutUrl,null);
console.log("PASS Nagad, UPay and SSLCOMMERZ runs share one shape and unsafe links are dropped");

const report=ui.uatReportText([bkash,nagad],"erp.example.com");
assert.match(report,/Payment gateway UAT report/);assert.match(report,/\[PASS\] create/);assert.match(report,/\[FAIL\] refund/);assert.match(report,/\[NOT RUN\] search/);
assert.match(report,/trxId: BFD90JRLST/);assert.match(report,/== Nagad · sandbox · checkout_ready/);
console.log("PASS the downloadable report lists each gateway, its ids and step results");

// Saved profile names only: nothing is decrypted, other gateways' profiles follow policy.
let manage=true,assigned=null;
const profiles=load("app/lib/payment-uat-profiles.server.ts",{
 "./payments-suite-control.server":{jsonHeaders:{},access:async()=>({tenant:"t1",manage,assigned,policy:{deny:["upay"]}})},
 "./payment-tenant-policy.server":{permitsGateway:(p,g)=>!p.deny.includes(g)},
 "./payment-global-profile.server":{listGlobalProfiles:async(e,t,withPresence)=>{assert.equal(t,"t1");assert.ok(!withPresence,"no decryption");return [
  {id:"a",provider:"sslcommerz",environment:"sandbox",accountName:"SSL test",secretField:"SECRET"},
  {id:"b",provider:"upay",environment:"sandbox",accountName:"UPay"},
  {id:"c",provider:"nagad",environment:"draft",accountName:"Draft"}];}},
});
const req=()=>new Request("https://erp.example.com/api/payments/provider-profile/uat-profiles",{method:"POST"});
let r=await profiles.uatProfiles({},req()),body=await r.json();
assert.equal(r.status,200);assert.equal(JSON.stringify(body.profiles),JSON.stringify([{id:"a",provider:"sslcommerz",environment:"sandbox",name:"SSL test"}]));
manage=false;assert.equal((await profiles.uatProfiles({},req())).status,403);
manage=true;assigned=[{branch_id:1}];assert.equal((await profiles.uatProfiles({},req())).status,403);
console.log("PASS profile list returns names only, follows gateway policy and needs a global payment administrator");
