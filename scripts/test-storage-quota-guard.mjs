import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";

const source=readFileSync(new URL("../app/lib/storage-governance.server.ts",import.meta.url),"utf8");
const {outputText}=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
const api={};
new Function("exports",outputText)(api);

const binding=(size, sample)=>({prepare:sql=>({
  all:async()=>({success:true,meta:{size_after:size}}),
  first:async()=>{assert.match(sql,/storage_cloudflare_account_usage/);return {value:JSON.stringify(sample)};},
})});
assert.equal(await api.readD1BindingBytes(binding(398_999_999)),398_999_999);
assert.equal(await api.canWriteD1Telemetry(binding(398_999_999)),true);
assert.equal(await api.canWriteD1Telemetry(binding(399_000_000)),false);
assert.equal(await api.canWriteD1Telemetry(binding(400_000_000)),false);
assert.equal(api.D1_STORAGE_GUARD_BYTES,400_000_000);
assert.equal(api.D1_TELEMETRY_ADMISSION_BYTES,399_000_000);
const fifoSource=readFileSync(new URL("./d1-switch-fifo-size-guard.mjs",import.meta.url),"utf8");
assert.equal(Number(fifoSource.match(/if\(fileSize<([0-9_]+)\)/)?.[1].replaceAll("_","")),api.D1_STORAGE_GUARD_BYTES);
for(const missing of [undefined,null,0,-1,NaN,Infinity,0.5,"398999999"]){
  assert.equal(await api.readD1BindingBytes(binding(missing)),null);
  assert.equal(await api.canWriteD1Telemetry(binding(missing)),false);
}
assert.equal(await api.canWriteD1Telemetry({prepare:()=>({all:async()=>({success:false,meta:{size_after:1}})})}),false);
assert.equal(await api.canWriteD1Telemetry({prepare:()=>({all:async()=>{throw new Error("HTTP 429");}})}),false);
assert.equal(await api.readAccountStorageUsage(binding(1,{observed_at:new Date(0).toISOString()})),null);
const fresh=await api.readAccountStorageUsage(binding(1,{
  observed_at:new Date().toISOString(),d1_daily_rows_read:0,r2_storage_bytes:123,r2_class_b_operations:-1,
  workers_daily_requests:70000,workers_daily_requests_limit:100000,
  billing:{source:"cloudflare_account_billing",currency:"USD",amount_usd_micros:0,period:new Date().toISOString().slice(0,7)},
}));
assert.equal(fresh.values.d1_daily_rows_read,0);
assert.equal(fresh.values.r2_storage_bytes,123);
assert.equal(fresh.values.r2_class_b_operations,null);
assert.equal(fresh.values.workers_daily_requests,70000);
assert.equal(fresh.billing.amount_usd_micros,0);
for(const billing of [{source:"estimate",currency:"USD",amount_usd_micros:0,period:new Date().toISOString().slice(0,7)},
 {source:"cloudflare_account_billing",currency:"USD",amount_usd_micros:3,period:"2000-01"}]){
 assert.equal((await api.readAccountStorageUsage(binding(1,{observed_at:new Date().toISOString(),billing}))).billing,null);
}
console.log("PASS D1 measured telemetry guard and D1/R2 account sample validation");
