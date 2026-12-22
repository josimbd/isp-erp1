import {execFileSync} from "node:child_process"
import {readFileSync,appendFileSync} from "node:fs"
import {pathToFileURL} from "node:url"
import assert from "node:assert/strict"
import {domain} from "./module-boundaries.mjs"

export const suites={
  ui:["test-sidebar-menu.cjs","test-master-settings-isolation.mjs","test-master-settings-workspace.mjs","test-sidebar-config.mjs"],
  Billing:["test-billing-proration.mjs","test-billing-status-action.mjs","test-payment-settlement.py"],
  MikroTik_API:["test-mikrotik-api-profiles.cjs","test-mikrotik-direct-operations.cjs","test-pppoe-control-bridge.py"],
  OLT_SNMP:["test-route-error-boundary.cjs","test-olt-collector-contract.py","test-olt-onu-distance.mjs","test-olt-router-discovery.py"],
  SMS_Gateway:["test-sms-preview.mjs","test-sms-master-switch.mjs","test-sms-dispatch-policy.mjs"],
  Auth:["test-session-location-guard.mjs","test-native-staff-passkey.mjs","test-mobile-unified-login.py","test-storage-security-audit.cjs"],
  Storage:["test-storage-routing-draft.mjs","test-storage-provider-native.mjs","test-storage-dynamic.mjs"],
  Client_POP:["test-pop-authorization.mjs","test-client-roster-ui.cjs"],
  Attendance:["test-hrm-punch-state.mjs","test-shared-browser-kiosk.mjs"],
  shared:["test-qa-fixture-preflight.mjs","test-module-events.mjs","test-smart-test.mjs","test-preflight-contracts.mjs","test-preflight-policy.mjs","test-reliability.mjs"],
}
export function select(paths,main=false){
  const groups=new Set()
  let heavy=main
  for(const p of paths){
    if(/^(?:src\/core\/|workers\/app\.ts$|app\/routes\.ts$|\.github\/workflows\/|scripts\/(?:preflight|qa-fixture|module-boundaries|smart-test|dead-code)|(?:.*\/)?(?:package(?:-lock)?\.json|tsconfig(?:\.[^/]+)?\.json|wrangler\.jsonc?|schema\.sql)$)|(?:^|\/)migrations?\/|\.sql$/i.test(p)){
      heavy=true
    }else if(/\.(css|scss|sass|less)$|(?:^|\/)(?:[^/]*sidebar[^/]*|PublishedUi|root|ui-catalog|ui-settings\.server|master-settings-menu)\.[tj]sx?$/i.test(p))groups.add("ui")
    else if(/^(?:app\/(?:lib|routes|components)\/[^/]*(?:storage|backup)[^/]*\.[tj]sx?|scripts\/test-storage-(?:dynamic|routing-draft|provider-native)\.[cm]js)$/i.test(p)){groups.add("Storage");if(/\.tsx$/.test(p))groups.add("ui")}
    else if(/^(?:app\/routes\/(?:api\.)?security-activity\.tsx|scripts\/test-storage-security-audit\.cjs)$/i.test(p)){groups.add("Auth");if(/\.tsx$/.test(p))groups.add("ui")}
    else if(domain(p))groups.add(domain(p))
    else if(/^(?:app|src)\/(?:components|ui|styles)\/|\.tsx$/.test(p))groups.add("ui")
    else if(!/^(?:docs\/|.*\.md$)/.test(p))groups.add("shared")
  }
  return {heavy,groups:heavy?Object.keys(suites):[...groups].sort()}
}
export function plan(event,name,ref,git){
  if(name==="push"&&ref==="refs/heads/main")return select([],true)
  const base=name==="pull_request"?event.pull_request?.base?.sha:
    name==="merge_group"?event.merge_group?.base_sha:event.before
  // A first branch push has no before SHA. Use its common ancestor, never HEAD^.
  const start=/^0{40}$/.test(base??"")||name==="workflow_dispatch"?
    git("merge-base","HEAD","origin/main").trim():base
  assert.match(start??"",/^[a-f0-9]{40}$/,"Missing trusted base")
  const files=git("diff","--name-only","--no-renames","-z",start,"HEAD","--").split("\0").filter(Boolean)
  return select(files)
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
