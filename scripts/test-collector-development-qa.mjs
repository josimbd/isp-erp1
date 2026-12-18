import assert from "node:assert/strict";
import {generateKeyPairSync, sign} from "node:crypto";
import {build} from "esbuild";

const {outputFiles}=await build({entryPoints:["app/lib/collector-telemetry.server.ts"],bundle:true,
  format:"esm",platform:"node",write:false});
const {readCollectorDevelopmentQaReceipt}=await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
const {privateKey,publicKey}=generateKeyPairSync("ed25519");
const pin=publicKey.export({type:"spki",format:"der"}).subarray(-32).toString("hex");
const origin="https://collector.qa-fixture.org",secret="d".repeat(40);
const env={PAYMENT_POLICY_MODE:"owner_standalone",COLLECTOR_TELEMETRY_MODE:"receiver-v1",
  COLLECTOR_TELEMETRY_TENANT:"owner_standalone",COLLECTOR_TELEMETRY_ORIGIN:origin,
  COLLECTOR_TELEMETRY_READ_TOKEN:"r".repeat(40),COLLECTOR_TELEMETRY_WRITE_TOKEN:"w".repeat(40),
  COLLECTOR_DEVELOPMENT_QA_READ_TOKEN:secret,COLLECTOR_DEVELOPMENT_QA_ORIGIN:origin,
  COLLECTOR_DEVELOPMENT_QA_INSTALLATION:"fixture",COLLECTOR_DEVELOPMENT_QA_PUBLIC_KEY:pin,
  DB:{prepare(){throw Error("No receipt writes/selections expected");}}};
const run={lane:"development-only",tenant:"owner_standalone",installation:"fixture",candidate:"f".repeat(40),
  attempt:2,observed_at_ms:Date.now()-1000,checks:[
    {id:"billing-date-modes",status:"Reused Evidence",evidence_attempt:1,raw_log:"not_public"},
    {id:"pop-security",status:"FAIL"}]};
const envelope=(sample=run)=>{const payload=JSON.stringify(sample);return {
  payload,signature:sign(null,Buffer.from("jupiter-dev-qa-receipt-v1\n"+payload),privateKey).toString("hex")};};
const transport=(body=envelope())=>async (url,init)=>{
  assert.equal(url.href,origin+"/qa/development/receipt");
  assert.equal(init.headers.Authorization,"Bearer "+secret);
  assert.equal(init.cache,"no-store");
  assert.equal(init.redirect,"error");
  return Response.json(body);
};
const found=await readCollectorDevelopmentQaReceipt(env,transport());
assert.equal(found.lane,"development-only");
assert.deepEqual(found.checks.map(x=>x.status),["Reused Evidence","FAIL"]);
assert.equal(found.checks[0].evidenceAttempt,1);
assert.ok(!JSON.stringify(found).includes("not_public"));
const reviewed={mode:"smart",base_sha:"e".repeat(40),module:null};
assert.deepEqual((await readCollectorDevelopmentQaReceipt(env,transport(envelope({...run,development_plan:reviewed})))).plan,
  {mode:"smart",baseSha:"e".repeat(40),module:null});
for(const [label,a] of [
 ["tenant",envelope({...run,tenant:"wrong"})],
 ["installation",envelope({...run,installation:"other"})],
 ["stale",envelope({...run,observed_at_ms:Date.now()-8*86400000})],
 ["lane",envelope({...run,lane:"canonical"})],
 ["canonical as plan label",envelope({...run,development_plan:{...reviewed,mode:"canonical"}})],
 ["unrelated module",envelope({...run,development_plan:{...reviewed,mode:"module",module:"pop-security-smoke"}})],
 ["base cannot be the candidate",envelope({...run,development_plan:{...reviewed,base_sha:run.candidate}})],
 ["plan cannot include raw paths",envelope({...run,development_plan:{...reviewed,changed_files:["secret"]}})],
 ["tampering",{...envelope(),payload:envelope().payload+" "}],
 ["duplicate",envelope({...run,checks:[run.checks[0],run.checks[0]]})],
 ["missing receipt",envelope({...run,checks:[run.checks[0]]})],
 ["bad lineage",envelope({...run,checks:[{...run.checks[0],evidence_attempt:2},run.checks[1]]})],
 ["oversize",{payload:"x".repeat(18000),signature:"0".repeat(128)}],
]) assert.equal(await readCollectorDevelopmentQaReceipt(env,transport(a)),null,label);
let unexpectedCalls=0;
for(const bad of [
 {COLLECTOR_DEVELOPMENT_QA_ORIGIN:"https://other.org"},{COLLECTOR_DEVELOPMENT_QA_PUBLIC_KEY:""},
 {COLLECTOR_DEVELOPMENT_QA_READ_TOKEN:env.COLLECTOR_TELEMETRY_WRITE_TOKEN},
 {COLLECTOR_AI_TASK_REPORT_TOKEN:secret},
])assert.equal(await readCollectorDevelopmentQaReceipt({...env,...bad},()=>{unexpectedCalls++;throw Error("Unexpected network request");}),null);
assert.equal(unexpectedCalls,0);
console.log("PASS signed development QA projection: Oracle scope pin, exact evidence lineage, never canonical, and no log/credential exposure.");

// End-to-end isolated bridge: real Git archive and QA SQLite projection,
// real OpenSSL signing/atomic staging, HTTP receiver, then ERP verification.
const {spawn}=await import("node:child_process");
const {createInterface}=await import("node:readline");
const {once}=await import("node:events");
const fixture=spawn("python3",["-I","-B","scripts/test-development-qa-stager.py","--serve"],
  {stdio:["ignore","pipe","inherit"]});
const fixtureExit=once(fixture,"exit");
let timeout;
try{
  const lines=createInterface({input:fixture.stdout});
  const ready=await Promise.race([
    once(lines,"line").then(([line])=>JSON.parse(line)),
    fixtureExit.then(([code])=>{throw Error("Development QA fixture exited: "+code);}),
    new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error("Development QA fixture timed out")),15000);}),
  ]);
  const wire=async(url,init)=>{
    assert.equal(url.href,origin+"/qa/development/receipt");
    return fetch("http://127.0.0.1:"+ready.port+url.pathname,init);
  };
  const verified=await readCollectorDevelopmentQaReceipt({...env,COLLECTOR_DEVELOPMENT_QA_PUBLIC_KEY:ready.pin},wire);
  assert.equal(verified?.candidate,ready.candidate);
  assert.deepEqual(verified.checks.map(x=>x.status),["PASS","Not Applicable"]);
  assert.deepEqual(verified.plan,{mode:"smart",baseSha:"b".repeat(40),module:null});
  const denied=await readCollectorDevelopmentQaReceipt({...env,COLLECTOR_DEVELOPMENT_QA_PUBLIC_KEY:ready.pin,
    COLLECTOR_DEVELOPMENT_QA_READ_TOKEN:"x".repeat(40)},wire);
  assert.equal(denied,null);
  console.log("PASS real local runner → signer → staged receiver → ERP; isolated SQLite and ephemeral key only.");
}finally{
  clearTimeout(timeout);
  if(fixture.exitCode===null)fixture.kill("SIGTERM");
  await fixtureExit;
}
