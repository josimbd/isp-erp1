import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {build} from "esbuild";
const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),contents:`
 export {readCollectorAITaskReport} from "./app/lib/collector-telemetry.server";
 export {parseAITaskReport} from "./app/lib/ai-task-report";
`},bundle:true,format:"esm",platform:"node",write:false});
const {readCollectorAITaskReport,parseAITaskReport}=await import(
 "data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
const now=Date.now(),installation="fixture-installation",tenant="owner_standalone";
const scope=createHash("sha256").update(["ai-task-report-v1",tenant,installation].join("\0")).digest("hex");
const token="r".repeat(48);
const env={
 DB:{},PAYMENT_POLICY_MODE:tenant,COLLECTOR_AI_TASK_REPORT_ENABLED:"1",
 COLLECTOR_AI_TASK_REPORT_TOKEN:token,COLLECTOR_AI_TASK_REPORT_INSTALLATION:installation,
 COLLECTOR_TELEMETRY_MODE:"receiver-v1",COLLECTOR_TELEMETRY_TENANT:tenant,
 COLLECTOR_TELEMETRY_ORIGIN:"https://collector-sandbox.example.com",
 COLLECTOR_TELEMETRY_READ_TOKEN:"a".repeat(48),COLLECTOR_TELEMETRY_WRITE_TOKEN:"b".repeat(48),
};
const item={task_ref:"task-"+"1".repeat(24),worker_ref:"worker-"+"2".repeat(24),kind:"backup_verify",
 state:"running",updated_at_ms:now-1000,lease_expired:true};
const data={counts:{queued:0,running:1,paused:0,review_required:0,succeeded:0,failed:0,cancelled:0},
 items:[item],total:1,observed_at_ms:now,next_offset:null};
let calls=0;
const send=(body=data,binding=scope,status=200)=>(url,init)=>{
 calls++;
 assert.equal(url.href,"https://collector-sandbox.example.com/ai-operations/tasks?limit=25&offset=0");
 assert.equal(init.method,"GET");
 assert.equal(init.redirect,"error");
 assert.equal(init.cache,"no-store");
 assert.equal(init.headers.Authorization,"Bearer "+token);
 assert.equal(init.body,undefined);
 return Promise.resolve(Response.json(body,{status,headers:{"X-Collector-AI-Task-Scope":binding}}));
};
const report=await readCollectorAITaskReport(env,send());
assert.equal(report.total,1);
assert.deepEqual(report.items,[item]);
assert.equal(calls,1);
assert.ok(!JSON.stringify(report).includes(token));
for(const change of [
 {COLLECTOR_AI_TASK_REPORT_ENABLED:undefined},{COLLECTOR_AI_TASK_REPORT_TOKEN:undefined},
 {COLLECTOR_AI_TASK_REPORT_TOKEN:env.COLLECTOR_TELEMETRY_READ_TOKEN},
 {COLLECTOR_TELEMETRY_TENANT:"unrelated"},{COLLECTOR_TELEMETRY_ORIGIN:"https://127.0.0.1"},
 {COLLECTOR_TELEMETRY_ORIGIN:"https://collector-sandbox.example.com/route"},
])assert.equal(await readCollectorAITaskReport({...env,...change},send()),null);
assert.equal(calls,1,"invalid or unset config never contacts any destination");
assert.equal(await readCollectorAITaskReport(env,send(data,"0".repeat(64))),null);
assert.equal(await readCollectorAITaskReport(env,send(data,scope,503)),null);
assert.equal(await readCollectorAITaskReport(env,send({stuff:"x".repeat(17_000)})),null);
for(const x of [
 {...data,observed_at_ms:now-120_001},{...data,total:2},
 {...data,items:[{...item,customer_name:"synthetic-unapproved"}]},
 {...data,items:[{...item,state:"not-a-state"}]},
 {...data,items:[{...item,state:"succeeded"}]},
 {...data,counts:{...data.counts,running:0,queued:1}},
 {...data,next_offset:17},
])assert.equal(parseAITaskReport(x,now),null);
console.log("PASS collector task report: static HTTPS destination, distinct read token, exact installation scope header, strict freshness/shape, no requests when off and no write.");
