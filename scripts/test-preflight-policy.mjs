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
