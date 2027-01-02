import {execFileSync} from "node:child_process"
import {readFileSync,appendFileSync,mkdtempSync,rmSync,existsSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {pathToFileURL} from "node:url"
import assert from "node:assert/strict"
import {domain,imports} from "./module-boundaries.mjs"

export const suites={
  ui:["test-system-hub-ui.mjs","test-sidebar-menu.cjs","test-master-settings-isolation.mjs","test-master-settings-workspace.mjs","test-sidebar-config.mjs"],
  Billing:["test-permanent-monthly-discount.py","test-billing-proration.mjs","test-billing-engine.mjs","test-billing-status-action.mjs","test-payment-settlement.py"],
  MikroTik_API:["test-mikrotik-api-profiles.cjs","test-mikrotik-direct-operations.cjs","test-pppoe-control-bridge.py"],
  OLT_SNMP:["test-route-error-boundary.cjs","test-olt-collector-contract.py","test-olt-onu-distance.mjs","test-olt-router-discovery.py","test-optical-migration.py","test-optical-budget.mjs","test-optical-integration.cjs"],
  SMS_Gateway:["test-sms-preview.mjs","test-sms-master-switch.mjs","test-sms-dispatch-policy.mjs","test-sms-events.mjs"],
  Auth:["test-security-audit-monitor.mjs","test-ai-constitution.mjs","test-source-privacy.mjs","test-system-hub.mjs","test-system-hub-command-center.mjs","test-session-location-guard.mjs","test-native-staff-passkey.mjs"],
  Client_POP:["test-pop-authorization.mjs","test-client-roster-ui.cjs","test-client-request-workflow.mjs","test-left-client-workflow.mjs"],
  Attendance:["test-hrm-punch-state.mjs","test-shared-browser-kiosk.mjs","test-hrm-finance-scope.mjs","test-hrm-cumulative-attendance.mjs","test-hrm-salary-advances.mjs"],
  Bandwidth:["test-bandwidth-money.mjs","test-bandwidth-buy.mjs","test-bandwidth-sale.mjs","test-bandwidth-access.mjs","test-oracle-release-migrations.py","test-oracle-auto-deploy.py"],
  shared:["test-qa-fixture-preflight.mjs","test-module-events.mjs","test-smart-test.mjs","test-preflight-contracts.mjs","test-preflight-policy.mjs","test-reliability.mjs","test-cache-server-backend.cjs","test-cache-client-bypass.cjs","test-cache-router-script.mjs","test-cache-router-preview.cjs","test-cache-agent-packages.mjs","test-cache-central-license.mjs","test-cache-enrollment.cjs","test-cache-tunnel-plan.mjs","test-cache-engine-plan.mjs","test-cache-provision-packages.mjs","test-cache-central-trial.mjs","test-cache-storage-selection.cjs","test-ai-command-schema.py","test-ai-command-local.mjs","test-ai-command-providers.cjs","test-ai-command-policy.mjs","test-ai-command-storage.mjs"],
}
const moduleTests={
  Billing:["test-billing-list-scope.mjs","test-billing-pay-prefill.mjs","test-bill-advance.mjs","test-bill-receive-customizer.cjs","test-bill-receive-invoice-print.mjs","test-client-billing-date-modes.py","test-customer-billing-settings.mjs","test-customer-due-kpi.py","test-customer-scheduler.mjs","test-invoice-editor.mjs","test-manual-invoice-inactive.py","test-daily-billing-preflight.mjs","test-month-end-inactivity.mjs","test-payment-logo-security.mjs","test-approved-payment-receipt.mjs","test-pay-linked-invoice-scope.mjs","test-daily-collection-branch-scope.py","test-accounting-journal.py","test-accounting-corrections.mjs","test-reseller-wallets.py","test-pop-financial-scope.py","test-bkash-v2-live-uat.mjs","test-bkash-v2-live-bridge.mjs","test-bkash-v2-credential-save-reveal.mjs","test-package-tariff-flows.py"],
  Client_POP:["test-client-bulk-import.mjs","test-client-registration.mjs","test-client-presence-cards.mjs","test-customer-connection-queue.py","test-customer-connection-polling.mjs","test-customer-monitoring-freshness.mjs","test-customer-nid-documents.mjs","test-customer-nid-form-actions.mjs","test-customer-audit-legacy.mjs","test-new-client-reference-fields.mjs","test-kyc-document-detection.mjs","test-pop-security.py","test-pop-insert-scope.py","test-pop-status-scope.py"],
  MikroTik_API:["test-jos-r5-pppoe-control.py","test-mikrotik-pppoe-agent-migration.py","test-mikrotik-service-state-schema.py","test-router-agent-schema-compat.mjs","test-pppoe-agent-online-duration.mjs","test-pppoe-accounting-customer-scope.mjs","test-mikrotik-discovery-cascade.cjs","test-mikrotik-api-observations.cjs","test-mikrotik-tunnel.cjs","test-mikrotik-pppoe-freeze.mjs","test-mikrotik-frozen-v7.mjs","test-mikrotik-frozen-ingest.mjs","test-phase1-api-baseline.mjs","test-router-agent-upgrade.mjs","test-online-clients-monitoring.mjs","test-customer-monitoring-freshness.mjs","test-monitoring-source-diagnostics.mjs","test-package-network-options.mjs","test-traffic-graph-gaps.cjs","test-ipam-router-map.cjs","test-oracle-mikrotik-api-config.py"],
  OLT_SNMP:["test-olt-switch-management.cjs","test-olt-switch-collector.py","test-network-discovery-switch-fifo.py","test-network-inventory-ssr.cjs","test-nms-runtime-schema.py","test-nms-onu-pppoe-mapping.py","test-nms-ingest-body.mjs","test-olt-four-vendor-profiles.py","test-fiber-gis.mjs","test-network-location.cjs"],
  SMS_Gateway:["test-customer-onboarding-otp.mjs","test-field-dispatch.mjs","test-phase2-business.mjs","test-collector-schedule-hook.mjs"],
  Attendance:["test-hrm-weekly-off.mjs","test-hrm-login-geofence.mjs","test-hrm-private-staff.mjs","test-hrm-absence.mjs","test-hrm-erp-route-audit.mjs","test-hrm-device-status.mjs","test-hrm-device-migration.py","test-hrm-employee-migrations.py","test-hrm-login-geofence-migration.py","test-hrm-security-archive-migration.py","test-hrm-staff-security-migrations.py","test-hrm-weekly-off-migration.py","test-staff-list-layout.mjs","test-field-dispatch.mjs"],
  Inventory:["test-inventory-workspace.mjs","test-inventory-manual-product.mjs","test-inventory-sku-allocation.mjs","test-inventory-transit.mjs","test-inventory-vendor-finance.mjs","test-inventory-pos.py","test-jos-inventory-migrations.py"],
  Bandwidth:["test-bandwidth-money.mjs","test-bandwidth-buy.mjs","test-bandwidth-sale.mjs","test-bandwidth-access.mjs"],
}
const browserTests={
  Billing:["test-billing-reference-cross-list-browser.cjs","test-first-service-preview-browser.cjs","test-btrc-vat-browser.cjs"],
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
// The canonical hosted job is the retry/pre-push boundary. Read its existing
// fixture inventory rather than maintaining a second chain.
const hostedJobs=["security-and-billing","dashboard-and-billing-regressions","network-and-mobile","client-roster-browser"]
const hostedByModule={
  Billing:["dashboard-and-billing-regressions","client-roster-browser"],
  Client_POP:["dashboard-and-billing-regressions","network-and-mobile","client-roster-browser"],
  MikroTik_API:["network-and-mobile","dashboard-and-billing-regressions","client-roster-browser"],
  OLT_SNMP:["network-and-mobile","dashboard-and-billing-regressions","client-roster-browser"],
  SMS_Gateway:["dashboard-and-billing-regressions"],
  Attendance:["dashboard-and-billing-regressions","client-roster-browser"],
  Inventory:["dashboard-and-billing-regressions","client-roster-browser"],
  Bandwidth:["dashboard-and-billing-regressions"],
}
export function canonicalGroupInventory(groups,source=readFileSync(".github/workflows/fast-erp-checks.yml","utf8")){
  assert.ok(Array.isArray(groups)&&groups.every(g=>hostedJobs.includes(g)),"Unknown full QA group")
  const lines=source.split(/\r?\n/),starts=new Map()
  for(const [i,line] of lines.entries()){
    const key=line.match(/^  ([a-z][a-z0-9-]*):\s*$/)?.[1]
    if(key&&hostedJobs.includes(key)){
      assert.ok(!starts.has(key),"Duplicate canonical QA job")
      starts.set(key,i)
    }
  }
  assert.equal(starts.size,hostedJobs.length,"Canonical QA job inventory drift")
  return [...new Set(groups)].map(group=>{
    const start=starts.get(group)
    const relativeEnd=lines.slice(start+1).findIndex(line=>/^  [a-z][a-z0-9-]*:\s*$/.test(line))
    const end=relativeEnd<0?lines.length:start+relativeEnd+1
    const text=lines.slice(start,end).join("\n")
    const tests=[...new Set([...text.matchAll(/(?:^|[\s"'])scripts\/(test-[a-z0-9-]+\.(?:cjs|mjs|py))(?=$|[\s"'])/gm)].map(m=>m[1]))]
    assert.ok(tests.length&&tests.every(name=>existsSync("scripts/"+name)),"Missing canonical QA job fixture")
    return {job:group,tests}
  })
}
export function addHosted(feedback){
  if(feedback.scope==="docs")return {...feedback,hosted:[]}
  const groups=feedback.scope==="full"?hostedJobs:
    ["security-and-billing",...feedback.groups.flatMap(g=>hostedByModule[g]??hostedJobs)]
  return {...feedback,hosted:canonicalGroupInventory(groups)}
}
const fullFeedback=reason=>({scope:"full",reason,groups:Object.keys(suites),tests:[],browser:[]})

export function moduleOwner(file){
  if(!/^(?:app\/(?:routes|lib)\/[^/]+|src\/modules\/[^/]+\/[^/]+)\.[cm]?[tj]sx?$/.test(file))return null
  if(/(?:auth|login|session|security|permission|scope|schema|middleware|shared|common|core|settings|policy|tenant|credentials|vault|cache|migration|\.d\.ts)/i.test(file))return null
  const explicit=file.match(/^src\/modules\/([^/]+)\//)?.[1]
  if(explicit)return Object.hasOwn(moduleTests,explicit)?explicit:null
  if(file==="app/routes/network-online-clients.tsx")return "MikroTik_API"
  const name=file.split("/").at(-1).replace(/^api\./,"")
  return ownerRules.find(([,re])=>re.test(name))?.[0]??null
}

export function moduleFeedback(paths,graph){
  if(!paths.length)return fullFeedback("empty-diff")
  if(docsOnly(paths))return {scope:"docs",reason:"documentation-only",groups:[],tests:[],browser:[]}
  if(!graph||!(graph.links instanceof Map)||!Array.isArray(graph.syntax)||graph.syntax.length)return fullFeedback("unverified-import-graph")
  const pending=paths.filter(p=>!docsOnly([p])),seen=new Set(),groups=new Set()
  while(pending.length){
    const file=pending.pop()
    if(seen.has(file))continue
    seen.add(file)
    const group=moduleOwner(file)
    if(!group||!graph.links.has(file))return fullFeedback("shared-or-unmapped-path")
    groups.add(group)
    for(const [consumer,refs] of graph.links){
      if(!(refs instanceof Set))return fullFeedback("unverified-import-graph")
      if(refs.has(file))pending.push(consumer)
    }
  }
  const selected=new Set(groups),queue=[...groups]
  while(queue.length){
    for(const dep of dependencies[queue.pop()]??[])if(!selected.has(dep)){selected.add(dep);queue.push(dep)}
  }
  const related=[...selected].sort()
  return {scope:"module",reason:"reviewed-leaf-and-dependencies",groups:related,
    tests:[...new Set(related.flatMap(g=>[...(suites[g]??[]),...moduleTests[g]]))],
    browser:[...new Set(related.flatMap(g=>browserTests[g]??[]))]}
}

export function feedbackPlan(base,git,graph=imports){
  if(!/^[a-f0-9]{40}$/.test(base??"")||/^0{40}$/.test(base))return fullFeedback("unverified-base")
  try{
    git("merge-base","--is-ancestor",base,"HEAD")
    const paths=git("diff","--name-only","--no-renames","-z",base,"HEAD","--").split("\0").filter(Boolean)
    if(docsOnly(paths))return {scope:"docs",reason:"documentation-only",groups:[],tests:[],browser:[]}
    if(!paths.length||paths.some(p=>!docsOnly([p])&&!moduleOwner(p)))return fullFeedback("shared-or-unmapped-path")
    const raw=git("diff","--raw","--no-renames","-z",base,"HEAD","--").split("\0")
    if(raw.pop()!==""||raw.length%2!==0||raw.length/2!==paths.length)return fullFeedback("unverified-change-status")
    const seen=new Set()
    for(let i=0;i<raw.length;i+=2){
      const path=raw[i+1]
      if(!paths.includes(path)||seen.has(path))return fullFeedback("unverified-change-status")
      seen.add(path)
      if(!docsOnly([path])&&!/^:100644 100644 [a-f0-9]+ [a-f0-9]+ M$/.test(raw[i]))return fullFeedback("non-leaf-change")
    }
    const diff=git("diff","--unified=3","--no-renames",base,"HEAD","--","app/","workers/","src/")
    const context=diff.split("\n").filter(line=>/^[+ -]/.test(line)).map(line=>line.slice(1)).join("\n")
    if(/\b(?:CREATE|ALTER|DROP)\s+(?:VIRTUAL\s+|UNIQUE\s+|TEMP(?:ORARY)?\s+)?(?:TABLE|INDEX|TRIGGER|VIEW)\b|\bPRAGMA\s+|\b(?:migrate|migration|schema_version)\b/i.test(context))return fullFeedback("schema-change")
    return moduleFeedback(paths,graph())
  }catch{return fullFeedback("diff-or-graph-unavailable")}
}

export function runModule(feedback,execute=execFileSync){
  assert.equal(process.env.GITHUB_ACTIONS==="true",false,"Developer module checks are not a CI or release gate")
  assert.equal(feedback.scope,"module","No verified module scope. Run canonical full QA instead.")
  assert.ok(feedback.tests.length,"No registered module fixture")
  const home=mkdtempSync(join(tmpdir(),"erp-module-feedback-"))
  const env={PATH:process.env.PATH,HOME:home,CI:"true",LANG:"C.UTF-8",TZ:"UTC",WRANGLER_SEND_METRICS:"false",PYTHONDONTWRITEBYTECODE:"1"}
  try{
    execute(process.execPath,["scripts/preflight.js","--bail"],{stdio:"inherit",env,timeout:600000})
    for(const test of new Set(feedback.tests)){
      assert.match(test,/^test-[a-z0-9-]+\.(?:mjs|cjs|py)$/)
      assert.ok(!Object.values(browserTests).flat().includes(test),"Browser QA uses the existing canonical evidence workflow")
      console.log("DEVELOPER CHECK",test)
      const py=test.endsWith(".py")
      execute(py?"python3":process.execPath,[...(py?["-I","-B"]:["--experimental-vm-modules","--experimental-strip-types"]),"scripts/"+test],{stdio:"inherit",env,timeout:900000})
    }
  }finally{rmSync(home,{recursive:true,force:true})}
}

export function prioritizeFull(groups,feedback){
  // Prioritize existing selected fixtures, but never drop mandatory groups or full QA.
  if(feedback.scope!=="module")return groups
  const related=new Set(feedback.groups)
  return [...groups.filter(g=>related.has(g)),...groups.filter(g=>!related.has(g))]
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
  if(!/^[a-f0-9]{40}$/.test(base??"")||/^0{40}$/.test(base))return select([],true)
  try{
    git("merge-base","--is-ancestor",base,"HEAD")
    const files=git("diff","--name-only","--no-renames","-z",base,"HEAD","--").split("\0").filter(Boolean)
    return docsOnly(files)?{heavy:false,groups:[]}:select(files,true)
  }catch{return select([],true)}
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
    const event=JSON.parse(readFileSync(e.GITHUB_EVENT_PATH,"utf8"))
    const git=(...args)=>execFileSync("git",args,{encoding:"utf8",maxBuffer:32*1024*1024})
    const value=e.GITHUB_EVENT_NAME==="pull_request" && e.ERP_FULL_PR==="true" ? select([],true) : plan(event,e.GITHUB_EVENT_NAME,e.GITHUB_REF,git)
    const pr=event.pull_request
    if(value.heavy&&e.GITHUB_EVENT_NAME==="pull_request"&&pr?.base?.ref==="main"&&pr.head?.repo?.full_name==="josimbd/isp-erp1"){
      let feedback=fullFeedback("unverified-merge-identity")
      try{
        const parents=git("show","-s","--format=%P","HEAD").trim().split(/\s+/)
        if(parents.length===2&&parents[0]===pr.base.sha&&parents[1]===pr.head.sha)feedback=feedbackPlan(pr.base.sha,git)
      }catch{/* A missing local identity leaves full QA and original ordering unchanged. */}
      value.groups=prioritizeFull(value.groups,feedback)
      console.log("Module feedback only; mandatory QA unchanged:",JSON.stringify(addHosted(feedback)))
    }
    console.log(value)
    appendFileSync(e.GITHUB_OUTPUT,"heavy="+value.heavy+"\ngroups="+JSON.stringify(value.groups)+"\n")
  }else if(process.argv[2]==="--plan-module"){
    const git=(...args)=>execFileSync("git",args,{encoding:"utf8",maxBuffer:32*1024*1024})
    console.log(JSON.stringify({qualification:"DEVELOPER_FEEDBACK_ONLY",...addHosted(feedbackPlan(process.argv[3],git))},null,2))
  }else if(process.argv[2]==="--run-module"){
    const git=(...args)=>execFileSync("git",args,{encoding:"utf8",maxBuffer:32*1024*1024})
    const feedback=addHosted(feedbackPlan(process.argv[3],git))
    console.log("Whole affected canonical QA groups (not certified by the local native feedback command):",JSON.stringify(feedback.hosted))
    runModule(feedback)
  }else if(process.argv[2]==="--run")run(JSON.parse(process.env.TEST_GROUPS))
  else throw Error("Expected --plan, --plan-module <base SHA>, --run-module <base SHA> or --run")
}
