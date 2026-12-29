import assert from "node:assert/strict"
import {existsSync,readFileSync} from "node:fs"
import {unreachable} from "./dead-code.mjs"
import {owner,select,plan,suites,docsOnly,scopedTests,scopedBrowserTests} from "./smart-test.mjs"

const modules=[
 ["app/routes/billing.tsx","Billing"],
 ["app/routes/api.sms-send.tsx","SMS_Gateway"],
 ["src/modules/MikroTik_API/sample.ts","MikroTik_API"],
 ["app/routes/network-olt-dashboard.tsx","OLT_SNMP"],
 ["app/routes/hrm-my-attendance.tsx","Attendance"],
 ["app/routes/inventory-pos.tsx","Inventory"],
 ["app/routes/bandwidth-buy.tsx","Bandwidth"],
 ["app/routes/customers.new.tsx","Client_POP"],
]
for(const [p,g] of modules){
  assert.equal(owner(p),g,p)
  const selected=select([p])
  assert.equal(selected.heavy,false,p)
  assert.ok(selected.groups.includes(g),p)
  for(const test of [...scopedTests(selected.groups),...scopedBrowserTests(selected.groups)])assert.ok(existsSync("scripts/"+test),test)
}
assert.deepEqual(select(["app/routes/api.sms-send.tsx"]),{heavy:false,groups:["SMS_Gateway"]})
assert.deepEqual(scopedBrowserTests(["SMS_Gateway"]),[])
assert.ok(scopedTests(["Inventory"]).includes("test-inventory-pos.py"))
assert.ok(scopedTests(["Attendance"]).includes("test-hrm-salary-advances.mjs"))
assert.ok(scopedBrowserTests(["Attendance"]).includes("test-hrm-salary-advances-browser.cjs"))
assert.ok(scopedBrowserTests(["Billing"]).includes("test-billing-reference-cross-list-browser.cjs"))
assert.ok(scopedBrowserTests(["OLT_SNMP"]).includes("test-olt-switch-browser.cjs"))
assert.ok(select(["app/routes/billing.tsx"]).groups.includes("Client_POP"))
assert.ok(select(["app/routes/inventory-pos.tsx"]).groups.includes("Billing"))
assert.ok(select(["app/routes/network-olt-dashboard.tsx"]).groups.includes("MikroTik_API"))
for(const p of [
 "app/styles/main.css","app/lib/sidebar-menu.ts","src/config/sidebarMenuConfig.ts",
 "app/root.tsx","app/routes.ts","app/components/GlobalAutoSync.tsx","app/lib/auth.server.ts",
 "app/lib/sms-vault.server.ts","app/lib/hrm-finance-scope.server.ts",
 "package.json","package-lock.json","src/core/eventBus.ts","migrations/001.sql",
 "db/migrations/up.ts","workers/app.ts","app/unknown.ts","scripts/test-sms-events.mjs",
 ".github/workflows/ci.yml","wrangler.jsonc","docs/AGENTS.md",
 "scripts/test-built-in-language-browser.cjs","scripts/test-mobile-header.cjs",
 "scripts/test-brand-shell-browser.cjs","scripts/test-billing-reference-cross-list-browser.cjs",
 "scripts/test-global-date-picker-browser.cjs",
])assert.deepEqual(select([p]),{heavy:true,groups:Object.keys(suites)},p)
assert.equal(select(["app/routes/api.sms-send.tsx","new-unmapped.ts"]).heavy,true)
const source="app/lib/sms.ts"
assert.equal(select([source],false,new Map([["app/lib/common.ts",new Set([source])]])).heavy,true)
const graph=new Map([["app/routes/billing.tsx",new Set([source])]])
assert.ok(select([source],false,graph).groups.includes("Billing"))
const sha="a".repeat(40),event={pull_request:{base:{sha,ref:"main"}}}
const git=(...args)=>{assert.equal(args[0],"diff");assert.ok(args.includes(sha));return args.includes("--diff-filter=ACDRTUXB")?"":"app/routes/api.sms-send.tsx\0"}
assert.deepEqual(plan(event,"pull_request","",git,()=>new Map()),{heavy:false,groups:["SMS_Gateway"]})
assert.equal(plan(event,"pull_request","",git,()=>{throw Error("unresolved")}).heavy,true)
assert.equal(plan(event,"pull_request","",(...args)=>args.includes("--diff-filter=ACDRTUXB")?"app/routes/api.sms-send.tsx\0":git(...args),()=>new Map()).heavy,true)
assert.equal(plan({pull_request:{base:{sha,ref:"release"}}},"pull_request","",git,()=>new Map()).heavy,true)
assert.equal(plan({before:sha},"push","refs/heads/main",git).heavy,true)
assert.equal(plan(event,"pull_request","",()=>{throw Error("git unavailable")}).heavy,true)
assert.equal(plan({before:"--help"},"push","refs/heads/main",()=>assert.fail()).heavy,true)
assert.equal(plan({before:"0".repeat(40)},"push","refs/heads/main",()=>assert.fail()).heavy,true)
assert.equal(plan({},"workflow_dispatch","refs/heads/main",()=>assert.fail()).heavy,true)
assert.equal(plan({},"merge_group","refs/heads/main",()=>assert.fail()).heavy,true)
for(const p of ["README.md","docs/guide.md","docs/setup/help.txt","CHANGELOG.md"])assert.equal(docsOnly([p]),true,p)
for(const p of ["app/root.tsx","migrations/001.sql","docs/script.sql","AI_RULES.md","docs/AGENTS.md","docs/config.json","package-lock.json",".github/workflows/check.yml"])assert.equal(docsOnly([p]),false,p)
assert.equal(plan({before:sha},"push","refs/heads/main",()=>"docs/guide.md\0").heavy,false)
assert.equal(plan({before:sha},"push","refs/heads/main",()=>"docs/guide.md\0migrations/001.sql\0").heavy,true)
assert.throws(()=>scopedTests(["shared"]),/Unknown scoped/)
const w=readFileSync(".github/workflows/validate.yml","utf8")
for(const command of ["npm run typecheck","npm run build","node scripts/test-worker-navigation.mjs"])assert.match(w,new RegExp("run: "+command.replaceAll(".","\\.")+"\n"))
const smart=readFileSync(".github/workflows/smart-test.yml","utf8")
assert.match(smart,/full:\n    if: inputs.heavy/)
assert.match(smart,/scoped-browser:\n    if: inputs.scoped && inputs.browser/)
const preflight=readFileSync(".github/workflows/preflight-check.yml","utf8")
assert.match(preflight,/node scripts\/smart-test.mjs --run-core/)
assert.match(preflight,/needs.preflight.outputs.heavy == 'true'/)
const edges=new Map([["start",["a"]],["a",[]],["b",["c"]],["c",["b"]],["orphan",[]]])
assert.deepEqual(unreachable(edges,["start"]),["b","c","orphan"])
assert.deepEqual(unreachable(edges,["start","b"]),["orphan"])
console.log("PASS: eight routed modules, dependencies, full fallback, exact diff, docs, browser and core workflow gates")
