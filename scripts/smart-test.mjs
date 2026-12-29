import {execFileSync} from "node:child_process"
import {readFileSync,appendFileSync} from "node:fs"
import {pathToFileURL} from "node:url"
import assert from "node:assert/strict"
import {domain} from "./module-boundaries.mjs"

export const suites={
  ui:["test-system-hub-ui.mjs","test-sidebar-menu.cjs","test-master-settings-isolation.mjs","test-master-settings-workspace.mjs","test-sidebar-config.mjs"],
  Billing:["test-permanent-monthly-discount.py","test-billing-proration.mjs","test-billing-status-action.mjs","test-payment-settlement.py"],
  MikroTik_API:["test-mikrotik-api-profiles.cjs","test-mikrotik-direct-operations.cjs","test-pppoe-control-bridge.py"],
  OLT_SNMP:["test-route-error-boundary.cjs","test-olt-collector-contract.py","test-olt-onu-distance.mjs","test-olt-router-discovery.py","test-optical-migration.py","test-optical-budget.mjs","test-optical-integration.cjs"],
  SMS_Gateway:["test-sms-preview.mjs","test-sms-master-switch.mjs","test-sms-dispatch-policy.mjs","test-sms-events.mjs"],
  Auth:["test-security-audit-monitor.mjs","test-ai-constitution.mjs","test-source-privacy.mjs","test-system-hub.mjs","test-session-location-guard.mjs","test-native-staff-passkey.mjs"],
  Client_POP:["test-pop-authorization.mjs","test-client-roster-ui.cjs","test-client-request-workflow.mjs","test-left-client-workflow.mjs"],
  Attendance:["test-hrm-punch-state.mjs","test-shared-browser-kiosk.mjs","test-hrm-finance-scope.mjs","test-hrm-cumulative-attendance.mjs","test-hrm-salary-advances.mjs"],
  Bandwidth:["test-bandwidth-money.mjs","test-bandwidth-buy.mjs","test-bandwidth-sale.mjs","test-bandwidth-access.mjs","test-oracle-release-migrations.py","test-oracle-auto-deploy.py"],
  shared:["test-qa-fixture-preflight.mjs","test-module-events.mjs","test-smart-test.mjs","test-preflight-contracts.mjs","test-preflight-policy.mjs","test-reliability.mjs","test-cache-server-backend.cjs","test-cache-client-bypass.cjs","test-cache-router-script.mjs","test-cache-router-preview.cjs","test-cache-agent-packages.mjs","test-cache-central-license.mjs","test-cache-enrollment.cjs","test-cache-tunnel-plan.mjs","test-cache-engine-plan.mjs","test-cache-provision-packages.mjs","test-cache-central-trial.mjs","test-cache-storage-selection.cjs","test-ai-command-schema.py","test-ai-command-local.mjs","test-ai-command-providers.cjs","test-ai-command-policy.mjs","test-ai-command-storage.mjs"],
}
export function select(paths,main=false){
  const groups=new Set()
  let heavy=main
  for(const p of paths){
    // Changes to cross-page browser contracts need the full browser lanes.
    if(["scripts/test-built-in-language-browser.cjs","scripts/test-mobile-header.cjs","scripts/test-brand-shell-browser.cjs","scripts/test-billing-reference-cross-list-browser.cjs","scripts/test-hrm-checkout-summary-browser.cjs","scripts/test-hrm-salary-advances-browser.cjs"].includes(p)){heavy=true;continue}
    if(p==="scripts/test-global-date-picker-browser.cjs"){heavy=true;continue}
    // This regression runs exclusively in the full dashboard/billing lane.
    // A fixture correction must exercise the actual test, not just shared QA.
    if(p==="scripts/test-dashboard-scope.mjs"||p==="scripts/test-ipam-router-map.cjs"||p==="scripts/test-mikrotik-discovery-cascade.cjs"||p==="app/lib/mikrotik-cascade.server.ts"){heavy=true;continue}
    if(/^(?:src\/core\/|workers\/app\.ts$|app\/routes\.ts$|\.github\/workflows\/|scripts\/(?:preflight|qa-fixture|module-boundaries|smart-test|dead-code)|(?:.*\/)?(?:package(?:-lock)?\.json|tsconfig(?:\.[^/]+)?\.json|wrangler\.jsonc?|schema\.sql)$)|(?:^|\/)migrations?\/|\.sql$/i.test(p)){
      heavy=true
    }else if(/^app\/routes\/(?:api\.hrm\.(?:payroll(?:[-.](?:payments|advances|rules)|\.approve)?|final-settlements)|hrm-payslip)\.tsx$|^app\/lib\/hrm-(?:finance-scope\.server|salary-advance-permissions|mixed-attendance)\.ts$|^scripts\/test-hrm-(?:finance-scope|cumulative-attendance|salary-advances)\.mjs$/.test(p))groups.add("Attendance")
    else if(/(?:^|\/)(?:test-)?bandwidth[._-]/i.test(p))groups.add("Bandwidth")
    else if(/\.(css|scss|sass|less)$|(?:^|\/)(?:[^/]*sidebar[^/]*|PublishedUi|root|ui-catalog|ui-settings\.server|master-settings-menu)\.[tj]sx?$/i.test(p))groups.add("ui")
    else if(/^app\/routes\/(?:customer-requests|customers-left)\.tsx$/.test(p)){groups.add("Client_POP");groups.add("ui")}
    else if(/^app\/lib\/(?:(?:request-intake|left-client-workflow)\.server|left-client-export\.client)\.ts$|^scripts\/test-left-client-workflow\.mjs$/.test(p))groups.add("Client_POP")
    else if(domain(p))groups.add(domain(p))
    else if(/^(?:app|src)\/(?:components|ui|styles)\/|\.tsx$/.test(p))groups.add("ui")
    else if(!/^(?:docs\/|.*\.md$)/.test(p))groups.add("shared")
  }
  return {heavy,groups:heavy?Object.keys(suites):[...groups].sort()}
}
export function docsOnly(paths){
  return paths.length>0&&paths.every(p=>/^(?:README(?:\.[a-z-]+)?\.md|CHANGELOG\.md|docs\/(?:[^/]+\/)*[^/]+\.(?:md|rst|txt))$/i.test(p)&&!/(?:^|\/)(?:AGENTS|AI_RULES)\.md$/i.test(p))
}
export function plan(event,name,ref,git){
  if(name==="workflow_dispatch"||name==="merge_group")return select([],true)
  if(name==="push"&&ref==="refs/heads/main"&&!/^[a-f0-9]{40}$/.test(event.before??""))return select([],true)
  const base=name==="pull_request"?event.pull_request?.base?.sha:
    name==="merge_group"?event.merge_group?.base_sha:event.before
  // A first branch push has no before SHA. Use its common ancestor, never HEAD^.
  const start=/^0{40}$/.test(base??"")||name==="workflow_dispatch"?
    git("merge-base","HEAD","origin/main").trim():base
  assert.match(start??"",/^[a-f0-9]{40}$/,"Missing trusted base")
  const files=git("diff","--name-only","--no-renames","-z",start,"HEAD","--").split("\0").filter(Boolean)
  return docsOnly(files)?{heavy:false,groups:[]}:select(files,true)
}
export function run(groups) {
  assert.ok(Array.isArray(groups)&&groups.every(s=>Object.hasOwn(suites,s)),"Invalid suite")
  if(groups.includes("ui")){
    // TypeScript parser diagnostics already ran during --bail. Validate CSS as CSS.
    execFileSync(process.execPath,["scripts/lint-ui.mjs"],{stdio:"inherit"})
  }
  const tests=new Set(groups.flatMap(s=>suites[s]))
  for(const test of tests){
    console.log("CHECK",test)
    const py=test.endsWith(".py")
    execFileSync(py?"python3":process.execPath,[...(py?["-I","-B"]:["--experimental-vm-modules"]),"scripts/"+test],{
      stdio:"inherit",env:{...process.env,WRANGLER_SEND_METRICS:"false"},timeout:240000,
    })
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv[2]==="--plan"){
    const e=process.env
    const value=plan(JSON.parse(readFileSync(e.GITHUB_EVENT_PATH,"utf8")),e.GITHUB_EVENT_NAME,e.GITHUB_REF,
      (...args)=>execFileSync("git",args,{encoding:"utf8",maxBuffer:32*1024*1024}))
    console.log(value)
    appendFileSync(e.GITHUB_OUTPUT,"heavy="+value.heavy+"\ngroups="+JSON.stringify(value.groups)+"\n")
  }else if(process.argv[2]==="--run")run(JSON.parse(process.env.TEST_GROUPS))
  else throw Error("Expected --plan or --run")
}
