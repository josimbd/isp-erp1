import {execFileSync} from "node:child_process"
import {readFileSync,appendFileSync} from "node:fs"
import {pathToFileURL} from "node:url"
import assert from "node:assert/strict"
import {imports} from "./module-boundaries.mjs"

export const suites={
  ui:["test-system-hub-ui.mjs","test-sidebar-menu.cjs","test-master-settings-isolation.mjs","test-master-settings-workspace.mjs","test-sidebar-config.mjs"],
  Billing:["test-permanent-monthly-discount.py","test-billing-proration.mjs","test-billing-status-action.mjs","test-payment-settlement.py","test-payment-global-profiles.mjs","test-payment-integration-keys.mjs","test-payment-profile-webhook-review.mjs","test-uniform-payment-providers.mjs"],
  MikroTik_API:["test-mikrotik-api-profiles.cjs","test-mikrotik-direct-operations.cjs","test-pppoe-control-bridge.py"],
  OLT_SNMP:["test-route-error-boundary.cjs","test-olt-collector-contract.py","test-olt-onu-distance.mjs","test-olt-router-discovery.py","test-optical-migration.py","test-optical-budget.mjs","test-optical-integration.cjs"],
  SMS_Gateway:["test-sms-preview.mjs","test-sms-master-switch.mjs","test-sms-dispatch-policy.mjs","test-sms-events.mjs"],
  Auth:["test-security-audit-monitor.mjs","test-ai-constitution.mjs","test-source-privacy.mjs","test-system-hub.mjs","test-session-location-guard.mjs","test-native-staff-passkey.mjs"],
  Client_POP:["test-pop-authorization.mjs","test-client-roster-ui.cjs","test-client-request-workflow.mjs","test-left-client-workflow.mjs"],
  Attendance:["test-hrm-punch-state.mjs","test-shared-browser-kiosk.mjs","test-hrm-finance-scope.mjs","test-hrm-cumulative-attendance.mjs","test-hrm-salary-advances.mjs"],
  Bandwidth:["test-bandwidth-money.mjs","test-bandwidth-buy.mjs","test-bandwidth-sale.mjs","test-bandwidth-access.mjs","test-oracle-release-migrations.py","test-oracle-auto-deploy.py"],
  Inventory:["test-inventory-workspace.mjs","test-inventory-workspace-settings.mjs","test-inventory-manual-product.mjs","test-inventory-sku-allocation.mjs","test-inventory-stock-operations.mjs","test-inventory-transit.mjs","test-inventory-vendor-finance.mjs","test-inventory-label.mjs","test-inventory-pos.py","test-jos-inventory-migrations.py"],
  shared:["test-qa-fixture-preflight.mjs","test-module-events.mjs","test-smart-test.mjs","test-preflight-contracts.mjs","test-preflight-policy.mjs","test-reliability.mjs","test-cache-server-backend.cjs","test-cache-client-bypass.cjs","test-cache-router-script.mjs","test-cache-router-preview.cjs","test-cache-agent-packages.mjs","test-cache-central-license.mjs","test-cache-enrollment.cjs","test-cache-tunnel-plan.mjs","test-cache-engine-plan.mjs","test-cache-provision-packages.mjs","test-cache-central-trial.mjs","test-cache-storage-selection.cjs","test-ai-command-schema.py","test-ai-command-local.mjs","test-ai-command-providers.cjs","test-ai-command-policy.mjs","test-ai-command-storage.mjs"],
}
const moduleTests={
  Billing:["test-billing-list-scope.mjs","test-billing-pay-prefill.mjs","test-bill-advance.mjs","test-bill-receive-customizer.cjs","test-bill-receive-invoice-print.mjs","test-client-billing-date-modes.py","test-customer-billing-settings.mjs","test-customer-due-kpi.py","test-customer-scheduler.mjs","test-invoice-editor.mjs","test-manual-invoice-inactive.py","test-daily-billing-preflight.mjs","test-month-end-inactivity.mjs","test-payment-logo-security.mjs","test-approved-payment-receipt.mjs","test-pay-linked-invoice-scope.mjs","test-daily-collection-branch-scope.py","test-accounting-journal.py","test-accounting-corrections.mjs","test-reseller-wallets.py","test-pop-financial-scope.py","test-payment-global-profiles.mjs","test-payment-integration-keys.mjs","test-payment-profile-webhook-review.mjs","test-uniform-payment-providers.mjs","test-bkash-v2-live-uat.mjs","test-bkash-v2-live-bridge.mjs","test-bkash-v2-credential-save-reveal.mjs","test-package-tariff-flows.py"],
  Client_POP:["test-client-bulk-import.mjs","test-client-registration.mjs","test-client-presence-cards.mjs","test-customer-connection-queue.py","test-customer-connection-polling.mjs","test-customer-monitoring-freshness.mjs","test-customer-nid-documents.mjs","test-customer-nid-form-actions.mjs","test-customer-audit-legacy.mjs","test-new-client-reference-fields.mjs","test-kyc-document-detection.mjs","test-pop-security.py","test-pop-insert-scope.py","test-pop-status-scope.py"],
  MikroTik_API:["test-jos-r5-pppoe-control.py","test-mikrotik-pppoe-agent-migration.py","test-mikrotik-service-state-schema.py","test-router-agent-schema-compat.mjs","test-pppoe-agent-online-duration.mjs","test-pppoe-accounting-customer-scope.mjs","test-mikrotik-discovery-cascade.cjs","test-mikrotik-api-observations.cjs","test-mikrotik-tunnel.cjs","test-mikrotik-pppoe-freeze.mjs","test-mikrotik-frozen-v7.mjs","test-mikrotik-frozen-ingest.mjs","test-phase1-api-baseline.mjs","test-router-agent-upgrade.mjs","test-online-clients-monitoring.mjs","test-customer-monitoring-freshness.mjs","test-monitoring-source-diagnostics.mjs","test-package-network-options.mjs","test-traffic-graph-gaps.cjs","test-ipam-router-map.cjs","test-oracle-mikrotik-api-config.py"],
  OLT_SNMP:["test-olt-switch-management.cjs","test-olt-switch-collector.py","test-network-discovery-switch-fifo.py","test-network-inventory-ssr.cjs","test-nms-runtime-schema.py","test-nms-onu-pppoe-mapping.py","test-nms-ingest-body.mjs","test-olt-four-vendor-profiles.py","test-fiber-gis.mjs","test-network-location.cjs"],
  SMS_Gateway:["test-customer-onboarding-otp.mjs","test-field-dispatch.mjs","test-phase2-business.mjs","test-collector-schedule-hook.mjs"],
  Attendance:["test-hrm-weekly-off.mjs","test-hrm-login-geofence.mjs","test-hrm-private-staff.mjs","test-hrm-absence.mjs","test-hrm-erp-route-audit.mjs","test-hrm-device-status.mjs","test-hrm-device-migration.py","test-hrm-employee-migrations.py","test-hrm-login-geofence-migration.py","test-hrm-security-archive-migration.py","test-hrm-staff-security-migrations.py","test-hrm-weekly-off-migration.py","test-staff-list-layout.mjs","test-field-dispatch.mjs"],
  Inventory:[],
  Bandwidth:[],
}
const browserTests={
  Billing:["test-billing-reference-cross-list-browser.cjs","test-first-service-preview-browser.cjs","test-billing-run-browser.cjs","test-btrc-vat-browser.cjs"],
  Client_POP:["test-client-roster-browser.cjs","test-client-import-review-browser.cjs","test-roster-photo-browser.cjs"],
  MikroTik_API:["test-router-live-preview-browser.cjs","test-mikrotik-tunnel-browser.cjs"],
  OLT_SNMP:["test-olt-switch-browser.cjs","test-optical-distribution-browser.cjs","test-optical-settings-browser.cjs"],
  Attendance:["test-hrm-checkout-summary-browser.cjs","test-hrm-salary-advances-browser.cjs"],
}
const ownerRules=[
  ["Billing",/^(?:billing|bill-receive|invoices?|payments?|finance|accounting|ledger|bkash|nagad|paybill)(?:[._-]|$)/i],
  ["SMS_Gateway",/^(?:sms|whatsapp)(?:[._-]|$)/i],
  ["MikroTik_API",/^(?:mikrotik|pppoe|routeros|router|simple-queue)(?:[._-]|$)/i],
  ["OLT_SNMP",/^(?:(?:network[-.])?(?:olt|onu|snmp|switch|optical-distribution)|optical|fiber-gis)(?:[._-]|$)/i],
  ["Attendance",/^(?:hrm|attendance|kiosk)(?:[._-]|$)/i],
  ["Inventory",/^(?:inventory|jos-inventory)(?:[._-]|$)/i],
  ["Bandwidth",/^bandwidth(?:[._-]|$)/i],
  ["Client_POP",/^(?:customers?|clients?|pop|branch|reseller|request-intake|left-client)(?:[._-]|$)/i],
]
const dependencies={Billing:["Client_POP","MikroTik_API","SMS_Gateway"],Client_POP:["Billing","MikroTik_API","SMS_Gateway"],MikroTik_API:["Client_POP","OLT_SNMP"],OLT_SNMP:["MikroTik_API"],Inventory:["Billing"],Attendance:["Billing"],SMS_Gateway:[],Bandwidth:["Billing"]}
// These are module-owned leaf changes only. Shared components, central routing,
// tooling, auth, schema, deleted/renamed paths and unknown files require full QA.
export function owner(p){
  if(!/^(?:app\/(?:routes|lib)\/[^/]+|src\/modules\/[^/]+\/[^/]+)\.[cm]?[tj]sx?$/.test(p))return null
  if(/(?:auth|login|session|security|permission|scope|schema|middleware|shared|common|core|settings|policy|tenant|credentials|vault|cache|migration|\.d\.ts)/i.test(p))return null
  const explicit=p.match(/^src\/modules\/([^/]+)\//)?.[1]
  if(explicit)return Object.hasOwn(moduleTests,explicit)?explicit:null
  const name=p.split("/").at(-1).replace(/^api\./,"")
  return ownerRules.find(([,re])=>re.test(name))?.[0]??null
}
export function select(paths,main=false,links=new Map()){
  const full=()=>({heavy:true,groups:Object.keys(suites)})
  if(main||!paths.length)return full()
  const groups=new Set(),seen=new Set(),pending=paths.filter(p=>!docsOnly([p]))
  while(pending.length){
    const p=pending.pop()
    if(seen.has(p))continue
    seen.add(p)
    const g=owner(p)
    if(!g)return full()
    groups.add(g)
    for(const [file,refs] of links)if(refs.has(p))pending.push(file)
  }
  // Cross-module behavior (billing/service activation/notifications, shared
  // network monitoring and stock ledgers) is covered by linked regression sets.
  const selected=new Set(groups)
  for(const g of groups)for(const dep of dependencies[g])selected.add(dep)
  return selected.size?{heavy:false,groups:[...selected].sort()}:{heavy:false,groups:[]}
}
export function scopedTests(groups){
  assert.ok(Array.isArray(groups)&&groups.length&&groups.every(g=>Object.hasOwn(moduleTests,g)),"Unknown scoped QA group")
  return [...new Set(groups.flatMap(g=>[...suites[g],...moduleTests[g]]))]
}
export function scopedBrowserTests(groups){
  scopedTests(groups)
  return [...new Set(groups.flatMap(g=>browserTests[g]??[]))]
}
export function docsOnly(paths){
  return paths.length>0&&paths.every(p=>/^(?:README(?:\.[a-z-]+)?\.md|CHANGELOG\.md|docs\/(?:[^/]+\/)*[^/]+\.(?:md|rst|txt))$/i.test(p)&&!/(?:^|\/)(?:AGENTS|AI_RULES)\.md$/i.test(p))
}
export function plan(event,name,ref,git,graph=()=>imports().links){
  if(name==="workflow_dispatch"||name==="merge_group")return select([],true)
  const base=name==="pull_request"?event.pull_request?.base?.sha:event.before
  if(!/^[a-f0-9]{40}$/.test(base??"")||/^0{40}$/.test(base))return select([],true)
  let files,changed
  try{
    files=git("diff","--name-only","--no-renames","-z",base,"HEAD","--").split("\0").filter(Boolean)
    if(docsOnly(files))return {heavy:false,groups:[]}
    if(name!=="pull_request"||event.pull_request?.base?.ref!=="main")return select([],true)
    changed=git("diff","--name-only","--diff-filter=ACDRTUXB","--no-renames","-z",base,"HEAD","--")
    if(changed)return select([],true)
    const preliminary=select(files)
    if(preliminary.heavy)return preliminary
    return select(files,false,graph())
  }catch{return select([],true)}
}
function runTests(tests,schemaPython="python3",timeout=240000){
  for(const test of new Set(tests)){
    assert.match(test,/^test-[a-z0-9-]+\.(?:mjs|cjs|py)$/)
    console.log("CHECK",test)
    const py=test.endsWith(".py")
    const runner=py?(test==="test-white-label-schema.py"?schemaPython:"python3"):process.execPath
    execFileSync(runner,[...(py?["-I","-B"]:["--experimental-vm-modules","--experimental-strip-types"]),"scripts/"+test],{
      stdio:"inherit",env:{...process.env,WRANGLER_SEND_METRICS:"false"},timeout,
    })
  }
}
export function run(groups) {
  assert.ok(Array.isArray(groups)&&groups.every(s=>Object.hasOwn(suites,s)),"Invalid suite")
  if(groups.includes("ui"))execFileSync(process.execPath,["scripts/lint-ui.mjs"],{stdio:"inherit"})
  runTests(groups.flatMap(s=>suites[s]))
}
export function runCore(){
  const matrix=JSON.parse(readFileSync("scripts/preflight-tests.json","utf8"))
  runTests([...matrix.auth,...matrix.schema,"test-mobile-unified-login.py","test-mobile-unified-login-runtime.mjs","test-staff-api-scope.mjs","test-pop-security.py","test-pop-authorization.mjs","test-phase1-api-baseline.mjs"],process.env.ORACLE_SCHEMA_PYTHON)
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv[2]==="--plan"){
    const e=process.env
    const value=plan(JSON.parse(readFileSync(e.GITHUB_EVENT_PATH,"utf8")),e.GITHUB_EVENT_NAME,e.GITHUB_REF,
      (...args)=>execFileSync("git",args,{encoding:"utf8",maxBuffer:32*1024*1024}))
    console.log(value)
    const scoped=!value.heavy&&value.groups.length>0
    const browser=scoped&&scopedBrowserTests(value.groups).length>0
    appendFileSync(e.GITHUB_OUTPUT,"heavy="+value.heavy+"\ngroups="+JSON.stringify(value.groups)+"\nscoped="+scoped+"\nbrowser="+browser+"\n")
  }else if(process.argv[2]==="--run")run(JSON.parse(process.env.TEST_GROUPS))
  else if(process.argv[2]==="--run-core")runCore()
  else if(process.argv[2]==="--run-scoped")runTests(scopedTests(JSON.parse(process.env.TEST_GROUPS)),"python3",900000)
  else if(process.argv[2]==="--run-browser")runTests(scopedBrowserTests(JSON.parse(process.env.TEST_GROUPS)),"python3",6000000)
  else throw Error("Expected --plan or --run")
}
