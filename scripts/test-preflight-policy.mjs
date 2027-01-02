import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {test} from "node:test"
import {execFileSync} from "node:child_process"
import {advisory,cloudflareUnavailable,workerSignal} from "./preflight-policy.mjs"
import {checkTypes,finishTypegen} from "./preflight-worker-types.mjs"

test("automatic expiry on Full QA and strict Ubuntu override",()=>{
  assert.equal(advisory("BUILD_ONLY"),true)
  for(const mode of ["FULL_QA","", "invalid"])assert.equal(advisory(mode),false)
  assert.equal(advisory("BUILD_ONLY","1"),false)
  const pkg=JSON.parse(readFileSync("package.json","utf8"))
  assert.equal(pkg.scripts.typegen,"node scripts/preflight-worker-types.mjs")
  assert.equal(pkg.scripts.typecheck,"npm run typegen && react-router typegen && tsc --noEmit")
})

const offline={status:1,stdout:"",stderr:"Error: getaddrinfo ENOTFOUND api.cloudflare.com"}
test("only unambiguous Cloudflare API network diagnostics qualify",()=>{
  assert.equal(cloudflareUnavailable(offline),true)
  for(const stderr of ["fetch failed","workerd failed","ETIMEDOUT localhost",
    "getaddrinfo ENOTFOUND api.cloudflare.com.invalid","Error: ECONNRESET elsewhere",
    "api.cloudflare.com 403 forbidden",offline.stderr+"\nerror TS1005",
    offline.stderr+"\n[ERROR] binding conflict",offline.stderr+"\npermission denied"]){
    assert.equal(cloudflareUnavailable({...offline,stderr}),false,stderr)
  }
  for(const change of [{error:Error()},{signal:"SIGTERM"},{status:2},{status:0}]){
    assert.equal(cloudflareUnavailable({...offline,...change}),false)
  }
})

test("local generation and subsequent validation still block, even after a warning",async()=>{
  const calls=[]
  const generate=()=>calls.push("generate")
  const verify=()=>calls.push("verify")
  const warn=signal=>calls.push(signal)
  await finishTypegen({status:0},true,generate,verify,warn)
  assert.deepEqual(calls,["verify"])
  calls.length=0
  await assert.rejects(finishTypegen(offline,false,generate,verify,warn))
  assert.deepEqual(calls,[])
  await finishTypegen(offline,true,generate,verify,warn)
  assert.deepEqual(calls,[workerSignal,"generate","verify"])
  await assert.rejects(finishTypegen(offline,true,()=>{throw Error("compiler")},verify,warn),/compiler/)
  await assert.rejects(finishTypegen(offline,true,generate,()=>checkTypes("interface Env {}"),warn),/Missing Worker/)
})

test("isolated preflight uses the same file-based graph entrypoint from ERP root",()=>{
  const gate=readFileSync("scripts/preflight.js","utf8")
  assert.match(gate,/await import\("\.\/preflight-architecture\.mjs"\)/)
  assert.ok(gate.includes('step("module isolation",process.execPath,["scripts/preflight-architecture.mjs"],true)'))
  const output=execFileSync(process.execPath,["scripts/preflight-architecture.mjs"],{encoding:"utf8"})
  assert.match(output,/PASS orphan guard/)
  assert.match(output,/PASS import resolution and reviewed module boundaries/)
})

test("Oracle isolated matrix uses its pinned schema interpreter",()=>{
  const job=readFileSync(".github/workflows/preflight-check.yml","utf8")
  const gate=readFileSync("scripts/preflight.js","utf8")
  const order=["-I -m venv","export ORACLE_SCHEMA_PYTHON=","-r scripts/oracle-deploy/schema-requirements.txt","-I -m pip check","node scripts/preflight.js\n"]
  let at=-1
  for(const token of order){
    const next=job.indexOf(token,at+1)
    assert.ok(next>at,token)
    at=next
  }
  assert.ok(gate.includes('process.env.ORACLE_SCHEMA_PYTHON||"python3"'))
  assert.ok(gate.includes('f==="test-white-label-schema.py"?schemaPython:"python3"'))
})

// Chromium lives in the separately provisioned Browser job (not the fast lock-only preflight).
test("mobile header regression is executed in both canonical browser entrypoints",()=>{
  const worker=readFileSync("scripts/cloudflare-workers-build.sh","utf8")
  const qa=readFileSync(".github/workflows/fast-erp-checks.yml","utf8")
  const brand=readFileSync("scripts/test-brand-shell-browser.cjs","utf8")
  assert.match(worker,/^  node scripts\/test-brand-shell-browser\.cjs$/m)
  assert.match(brand,/\.then\(\(\)=>require\("\.\/test-mobile-header\.cjs"\)\(\)\)/)
  assert.doesNotMatch(worker,/^  node scripts\/test-mobile-header\.cjs$/m)
  const brandStep=qa.replaceAll("\r","").split("      - name: Verify canonical Brand Shell and mobile header regression\n")
  assert.equal(brandStep.length,2,"Exactly one canonical Brand regression step")
  assert.equal(brandStep[1].split("\n      - name:")[0].trimEnd(),[
    "        id: qa_brand",
    "        run: |",
    "          node scripts/test-brand-shell-browser.cjs",
    "          node scripts/test-monitoring-navigation-browser.cjs",
  ].join("\n"))
  assert.equal((qa.match(/^[ \t]*(?:run:[ \t]*)?node scripts\/test-brand-shell-browser\.cjs\r?$/gm)||[]).length,1)
  assert.equal((qa.match(/^[ \t]*(?:run:[ \t]*)?node scripts\/test-monitoring-navigation-browser\.cjs\r?$/gm)||[]).length,1)
  assert.doesNotMatch(qa,/^[ \t]*(?:run:[ \t]*)?node scripts\/test-mobile-header\.cjs\r?$/m)
  assert.ok(qa.indexOf("playwright\" install --with-deps chromium")>=0)
  assert.ok(qa.indexOf("playwright\" install --with-deps chromium")<qa.indexOf("node scripts/test-brand-shell-browser.cjs"))
})

// Workflow event deduplication must never remove an actual release gate.
test("ERP Preflight runs once on PR revisions, retaining main, merge queue and manual events",()=>{
  const workflow=readFileSync(".github/workflows/preflight-check.yml","utf8").replaceAll("\r", "")
  const eventBlock=workflow.slice(workflow.indexOf("\non:\n")+5,workflow.indexOf("\nconcurrency:"))
  const eventLines=eventBlock.split("\n").filter(line=>line.trim()&&!line.trim().startsWith("#"))
  assert.deepEqual(eventLines,["  push:","    branches: [main]","  pull_request:","    types: [opened, synchronize, reopened, labeled]","  merge_group:","  workflow_dispatch:"])
  assert.match(workflow,/name: ERP preflight\n/)
  assert.match(workflow,/name: Deny fork execution before checkout[\s\S]*?exit 1/)
  assert.match(workflow,/name: Check out exact event revision[\s\S]*?ref: \$\{\{ github.sha \}\}/)
  assert.match(workflow,/run: node scripts\/preflight\.js --bail/)
  assert.match(workflow,/run: node scripts\/smart-test\.mjs --plan/)
  assert.match(workflow,/test "\$\(git rev-parse HEAD\)" = "\$GITHUB_SHA"/)
  assert.match(workflow,/node scripts\/preflight\.js\n/)
  assert.match(workflow,/smart:\n    if: [^\n]+\n    needs: preflight\n    uses: \.\/\.github\/workflows\/smart-test\.yml/)
  const fast=readFileSync(".github/workflows/fast-erp-checks.yml","utf8").replaceAll("\r", "")
  assert.match(fast,/push:\n    branches: \[main\]/)
  assert.match(fast,/erp-build-only:[\s\S]*?github.event_name == 'push'/)
})

test("only a superseded PR can cancel its earlier preflight; release and manual runs stay isolated",()=>{
  const workflow=readFileSync(".github/workflows/preflight-check.yml","utf8")
  const group="  group: ${{ github.event_name == 'pull_request' && (github.event.action != 'labeled' || github.event.label.name == 'run-full-preflight') && format('erp-preflight-pr-{0}', github.event.pull_request.number) || format('erp-preflight-run-{0}', github.run_id) }}"
  const cancel="  cancel-in-progress: ${{ github.event_name == 'pull_request' && (github.event.action != 'labeled' || github.event.label.name == 'run-full-preflight') }}"
  const actual=workflow.split("\nconcurrency:\n")[1].split("\n\n")[0].split("\n")
  assert.deepEqual(actual,[group,cancel])
  // No shared branch key can cancel an exact Main, merge-group or manual run.
  assert.doesNotMatch(actual.join("\n"),/github\.ref|github\.head_ref|github\.sha/)
})
