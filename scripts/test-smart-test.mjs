import assert from "node:assert/strict"
import {unreachable} from "./dead-code.mjs"
import {existsSync,readFileSync} from "node:fs"
import {select,plan,suites,docsOnly,moduleOwner,moduleFeedback,feedbackPlan,prioritizeFull,runModule,addHosted,canonicalGroupInventory} from "./smart-test.mjs"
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
assert.equal(plan({before:"--help"},"push","refs/heads/new",()=>assert.fail()).heavy,true)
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
 if(args[0]==="merge-base"){assert.deepEqual(args,["merge-base","--is-ancestor",sha,"HEAD"]);return ""}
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
const owned=[
 ["app/routes/billing.tsx","Billing"],["app/routes/sms-management.tsx","SMS_Gateway"],
 ["app/routes/api.mikrotik.workspace.ts","MikroTik_API"],["app/routes/network-olt-dashboard.tsx","OLT_SNMP"],
 ["app/routes/hrm-my-attendance.tsx","Attendance"],["app/routes/inventory-pos.tsx","Inventory"],
 ["app/routes/bandwidth-buy.tsx","Bandwidth"],["app/routes/customers.new.tsx","Client_POP"],
]
const sourceGraph=files=>({syntax:[],links:new Map(files.map(file=>[file,new Set()]))})
for(const [file,group] of owned){
 assert.equal(moduleOwner(file),group,file)
 const feedback=moduleFeedback([file],sourceGraph([file]))
 assert.equal(feedback.scope,"module",file)
 assert.ok(feedback.groups.includes(group),file)
 assert.ok(feedback.tests.length,file)
 for(const name of [...feedback.tests,...feedback.browser])assert.ok(existsSync("scripts/"+name),name)
 assert.equal(new Set(feedback.tests).size,feedback.tests.length)
 const full=Object.keys(suites),priority=prioritizeFull(full,feedback)
 assert.deepEqual([...priority].sort(),[...full].sort(),"Full selected suite inventory cannot shrink")
 assert.equal(priority.length,full.length)
}
const sms="app/routes/sms-management.tsx",billing="app/routes/billing.tsx"
assert.deepEqual(moduleFeedback([sms],sourceGraph([sms])).groups,["SMS_Gateway"])
const linked=sourceGraph([sms,billing]);linked.links.get(billing).add(sms)
assert.ok(moduleFeedback([sms],linked).groups.includes("Billing"))
const shared="app/lib/shared.ts";linked.links.set(shared,new Set([billing]));assert.equal(moduleFeedback([sms],linked).scope,"full")
for(const path of ["app/root.tsx","app/routes.ts","app/lib/auth.server.ts","app/lib/sms-vault.server.ts","app/styles/main.css","workers/app.ts","migrations/001.sql","scripts/test-sms-events.mjs",".github/workflows/check.yml","package.json","docs/AI_RULES.md"])
 assert.equal(moduleFeedback([path],sourceGraph([path])).scope,"full",path)
assert.equal(moduleFeedback([sms],{syntax:["unresolved"],links:new Map()}).scope,"full")
assert.equal(moduleFeedback([sms],sourceGraph([])).scope,"full")
// Whole-job pre-push inventory is sourced from the actual hosted workflow.
const monitor="app/routes/network-online-clients.tsx"
const monitorFeedback=addHosted(moduleFeedback([monitor],sourceGraph([monitor])))
assert.equal(monitorFeedback.scope,"module")
assert.equal(new Set(monitorFeedback.hosted.map(g=>g.job)).size,4)
const canonical=Object.fromEntries(monitorFeedback.hosted.map(g=>[g.job,g.tests]))
for(const name of ["test-online-clients-monitoring.mjs","test-mobile-native-role-navigation.mjs","test-customer-monitoring-freshness.mjs"])
 assert.ok(canonical["network-and-mobile"].includes(name),name)
for(const name of ["test-brand-shell-browser.cjs","test-billing-reference-cross-list-browser.cjs","test-monitoring-navigation-browser.cjs","test-license-manager-browser.cjs","test-global-date-picker-browser.cjs"])
 assert.ok(canonical["client-roster-browser"].includes(name),name)
assert.ok(canonical["dashboard-and-billing-regressions"].includes("test-dashboard-scope.mjs"))
assert.ok(addHosted(moduleFeedback(["app/components/PublishedUi.tsx"],sourceGraph(["app/components/PublishedUi.tsx"]))).hosted.length===4)
for(const file of ["scripts/test-online-clients-monitoring.mjs","scripts/test-brand-shell-browser.cjs","app/root.tsx","package-lock.json","migrations/test.sql",".github/workflows/preflight-check.yml"]){
 const fallback=addHosted(moduleFeedback([file],sourceGraph([file])))
 assert.equal(fallback.scope,"full",file);assert.equal(fallback.hosted.length,4,file)
}
assert.deepEqual(addHosted(moduleFeedback(["docs/guide.md"],null)).hosted,[])
for(const group of monitorFeedback.hosted){assert.equal(new Set(group.tests).size,group.tests.length);assert.ok(group.tests.length>0)}
assert.throws(()=>canonicalGroupInventory(["network-and-mobile"],"  network-and-mobile:\n"),/inventory drift/)
assert.throws(()=>canonicalGroupInventory(["not-a-job"]),/Unknown full QA group/)
const raw=(file,mode="100644 100644",status="M")=>`:${mode} 123abcd 456abcd ${status}\0${file}\0`
const diffGit=(file=sms,status=raw(file),patch="+value = 1")=>(...args)=>{
 if(args[0]==="merge-base"){assert.deepEqual(args,["merge-base","--is-ancestor",sha,"HEAD"]);return ""}
 if(args.includes("--name-only"))return file+"\0"
 if(args.includes("--raw"))return status
 if(args.includes("--unified=3"))return patch
 assert.fail(args.join(" "))
}
assert.equal(feedbackPlan(sha,diffGit(),()=>sourceGraph([sms])).scope,"module")
for(const status of [raw(sms,"000000 100644","A"),raw(sms,"100644 000000","D"),raw(sms,"100644 100755"),raw(sms,"100644 100644","T"),raw(sms,"100644 100644","R100"),"garbage\0"])
 assert.equal(feedbackPlan(sha,diffGit(sms,status),()=>sourceGraph([sms])).scope,"full",status)
assert.equal(feedbackPlan(sha,diffGit(sms,raw(sms),"+CREATE\n+TABLE x (id int)"),()=>sourceGraph([sms])).scope,"full")
assert.equal(feedbackPlan(sha,diffGit(),()=>{throw Error("graph missing")}).scope,"full")
assert.equal(feedbackPlan("--help",()=>assert.fail()).scope,"full")
assert.equal(feedbackPlan(sha,()=>{throw Error("git unavailable")}).scope,"full")
assert.equal(plan({before:sha},"push","refs/heads/main",()=>{throw Error("git unavailable")}).heavy,true)
assert.equal(feedbackPlan(sha,diffGit("docs/guide.md"),()=>assert.fail()).scope,"docs")
assert.equal(plan({pull_request:{base:{sha}}},"pull_request","",diffGit()).heavy,true)
const original=process.env.GITHUB_ACTIONS,executed=[]
try{
 process.env.GITHUB_ACTIONS="true"
 assert.throws(()=>runModule({scope:"module",tests:["test-sms-events.mjs"]},()=>assert.fail()),/not a CI/)
 delete process.env.GITHUB_ACTIONS
 assert.throws(()=>runModule({scope:"full",tests:[]},()=>assert.fail()),/canonical full QA/)
 runModule({scope:"module",tests:["test-sms-events.mjs","test-sms-events.mjs"]},(cmd,args,options)=>{
   executed.push(args);assert.equal(options.env.WRANGLER_SEND_METRICS,"false");assert.equal(options.env.CLOUDFLARE_API_TOKEN,undefined)
 })
 assert.deepEqual(executed,[["scripts/preflight.js","--bail"],["--experimental-vm-modules","--experimental-strip-types","scripts/test-sms-events.mjs"]])
}finally{if(original===undefined)delete process.env.GITHUB_ACTIONS;else process.env.GITHUB_ACTIONS=original}
const workflow=readFileSync(".github/workflows/preflight-check.yml","utf8")
assert.match(workflow,/heavy: \$\{\{ needs.preflight.outputs.heavy == 'true' \}\}/)
assert.match(workflow,/qa-tree-proof.py verify/)
assert.match(readFileSync(".github/workflows/smart-test.yml","utf8"),/full:\n    needs: selected/)
console.log("PASS eight module feedback maps, reverse dependencies, diff/DDL fallback, no CI gate relaxation, local-only fixture command and full selected inventory preservation")
