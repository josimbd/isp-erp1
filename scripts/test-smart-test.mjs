import assert from "node:assert/strict"
import {unreachable} from "./dead-code.mjs"
import {select,plan} from "./smart-test.mjs"
for(const [p,g] of [
 ["app/styles/main.css","ui"], ["app/lib/sidebar-menu.ts","ui"], ["src/config/sidebarMenuConfig.ts","ui"],
 ["app/routes/billing.tsx","Billing"],["app/routes/api.sms-send.tsx","SMS_Gateway"],
 ["src/modules/MikroTik_API/sample.ts","MikroTik_API"],["app/routes/network-olt-dashboard.tsx","OLT_SNMP"],
 ["src/modules/Attendance/entry.ts","Attendance"],["app/lib/auth.server.ts","Auth"],["app/lib/storage-dynamic.server.ts","Storage"]
])assert.deepEqual(select([p]),{heavy:false,groups:[g]},p)
assert.deepEqual(select(["app/components/StorageProviderRoutingPanel.tsx"]),{heavy:false,groups:["Storage","ui"]})
assert.deepEqual(select(["app/routes/storage-governance.tsx"]),{heavy:false,groups:["Storage","ui"]})
assert.deepEqual(select(["app/routes/security-activity.tsx"]),{heavy:false,groups:["Auth","ui"]})
for(const p of ["package.json","package-lock.json","src/core/eventBus.ts","migrations/001.sql","db/migrations/up.ts","app/routes.ts"])
  assert.equal(select([p]).heavy,true,p)
assert.equal(plan({},"push","refs/heads/main",()=>assert.fail()).heavy,true)
assert.throws(()=>plan({before:"--help"},"push","refs/heads/new",()=>assert.fail()),/Missing trusted base/)
const sha="a".repeat(40)
const paths=plan({pull_request:{base:{sha}}},"pull_request","",(...args)=>{
 assert.deepEqual(args,["diff","--name-only","--no-renames","-z",sha,"HEAD","--"])
 return "app/lib/sms.ts\0app/routes/billing.tsx\0"
})
assert.deepEqual(paths,{heavy:false,groups:["Billing","SMS_Gateway"]})
assert.equal(plan({before:"0".repeat(40)},"push","refs/heads/t",op=>op==="merge-base"?sha:"src/core/new.ts\0").heavy,true)
const graph=new Map([["start",["a"]],["a",[]],["b",["c"]],["c",["b"]],["orphan",[]]])
assert.deepEqual(unreachable(graph,["start"]),["b","c","orphan"])
assert.deepEqual(unreachable(graph,["start","b"]),["orphan"])
console.log("PASS targeted UI, module union, first push, main and core selection")
