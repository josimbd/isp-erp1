import assert from "node:assert/strict"
import {unreachable} from "./dead-code.mjs"
import {select,plan,suites,docsOnly} from "./smart-test.mjs"
for(const [p,g] of [
 ["app/styles/main.css","ui"], ["app/lib/sidebar-menu.ts","ui"], ["src/config/sidebarMenuConfig.ts","ui"],
 ["app/routes/billing.tsx","Billing"],["app/routes/api.sms-send.tsx","SMS_Gateway"],
 ["src/modules/MikroTik_API/sample.ts","MikroTik_API"],["app/routes/network-olt-dashboard.tsx","OLT_SNMP"],
 ["src/modules/Attendance/entry.ts","Attendance"],["app/lib/auth.server.ts","Auth"],
 ["app/routes/bandwidth-buy.tsx","Bandwidth"], ["app/lib/bandwidth-sale.server.ts","Bandwidth"],
 ["app/styles/bandwidth-sale.css","Bandwidth"], ["scripts/test-bandwidth-money.mjs","Bandwidth"],["scripts/test-bandwidth-access.mjs","Bandwidth"]
])assert.deepEqual(select([p]),{heavy:false,groups:[g]},p)
for(const p of ["scripts/test-built-in-language-browser.cjs","scripts/test-mobile-header.cjs","scripts/test-brand-shell-browser.cjs","scripts/test-billing-reference-cross-list-browser.cjs","package.json","package-lock.json","src/core/eventBus.ts","migrations/001.sql","db/migrations/up.ts","app/routes.ts","scripts/test-dashboard-scope.mjs","scripts/test-ipam-router-map.cjs","scripts/test-mikrotik-discovery-cascade.cjs","app/lib/mikrotik-cascade.server.ts"])
  assert.equal(select([p]).heavy,true,p)
assert.equal(select(["scripts/test-global-date-picker-browser.cjs"]).heavy,true)
assert.ok(select(["migrations/2026-12-22-bandwidth-buy.sql"]).groups.includes("Bandwidth"))
assert.equal(plan({},"push","refs/heads/main",()=>assert.fail()).heavy,true)
assert.throws(()=>plan({before:"--help"},"push","refs/heads/new",()=>assert.fail()),/Missing trusted base/)
for(const p of ["app/lib/request-intake.server.ts","app/lib/left-client-workflow.server.ts","app/lib/left-client-export.client.ts","scripts/test-left-client-workflow.mjs","scripts/test-client-request-workflow.mjs"])
  assert.deepEqual(select([p]),{heavy:false,groups:["Client_POP"]},p)
for(const p of ["app/routes/customer-requests.tsx","app/routes/customers-left.tsx"])
  assert.deepEqual(select([p]),{heavy:false,groups:["Client_POP","ui"]},p)
assert.ok(suites.Client_POP.includes("test-client-request-workflow.mjs"))
assert.ok(suites.Client_POP.includes("test-left-client-workflow.mjs"))
for(const p of ["migrations/2026-12-22-client-request-workflow.sql","migrations/2026-12-22-left-client-recovery-workflow.sql"]){
  const selected=select([p]);assert.equal(selected.heavy,true,p);assert.ok(selected.groups.includes("Client_POP"),p)
}
for(const p of ["app/routes/api.hrm.payroll.tsx","app/routes/api.hrm.payroll.approve.tsx","app/routes/api.hrm.payroll-payments.tsx","app/routes/api.hrm.final-settlements.tsx","app/routes/hrm-payslip.tsx","app/lib/hrm-finance-scope.server.ts","scripts/test-hrm-finance-scope.mjs"])assert.deepEqual(select([p]),{heavy:false,groups:["Attendance"]},p)
assert.ok(suites.Attendance.includes("test-hrm-finance-scope.mjs"))
assert.ok(suites.Attendance.includes("test-hrm-cumulative-attendance.mjs"))
assert.deepEqual(select(["scripts/test-hrm-cumulative-attendance.mjs"]),{heavy:false,groups:["Attendance"]})
assert.ok(suites.Attendance.includes("test-hrm-salary-advances.mjs"))
for(const p of ["app/routes/api.hrm.payroll-advances.tsx","app/lib/hrm-salary-advance-permissions.ts","app/lib/hrm-mixed-attendance.ts","app/routes/api.hrm.payroll-rules.tsx","scripts/test-hrm-salary-advances.mjs"])assert.deepEqual(select([p]),{heavy:false,groups:["Attendance"]},p)
const sha="a".repeat(40)
const paths=plan({pull_request:{base:{sha}}},"pull_request","",(...args)=>{
 assert.deepEqual(args,["diff","--name-only","--no-renames","-z",sha,"HEAD","--"])
 return "app/lib/sms.ts\0app/routes/billing.tsx\0"
})
assert.equal(paths.heavy,true);assert.deepEqual(paths.groups,Object.keys(suites))
assert.equal(plan({before:"0".repeat(40)},"push","refs/heads/t",op=>op==="merge-base"?sha:"src/core/new.ts\0").heavy,true)
for(const p of ["README.md","docs/guide.md","docs/setup/help.txt","CHANGELOG.md"])assert.equal(docsOnly([p]),true,p)
for(const p of ["app/root.tsx","migrations/001.sql","docs/script.sql","AI_RULES.md","docs/AGENTS.md","docs/config.json","package-lock.json",".github/workflows/check.yml"])assert.equal(docsOnly([p]),false,p)
assert.equal(plan({before:sha},"push","refs/heads/main",()=>"docs/guide.md\0").heavy,false)
assert.equal(plan({before:sha},"push","refs/heads/main",()=>"docs/guide.md\0migrations/001.sql\0").heavy,true)
assert.equal(plan({},"workflow_dispatch","refs/heads/main",()=>assert.fail()).heavy,true)
const graph=new Map([["start",["a"]],["a",[]],["b",["c"]],["c",["b"]],["orphan",[]]])
assert.deepEqual(unreachable(graph,["start"]),["b","c","orphan"])
assert.deepEqual(unreachable(graph,["start","b"]),["orphan"])
console.log("PASS targeted UI, module union, first push, main and core selection")
