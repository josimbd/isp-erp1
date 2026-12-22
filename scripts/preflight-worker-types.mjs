import {spawnSync} from "node:child_process"
import {randomUUID} from "node:crypto"
import {existsSync, readFileSync, renameSync, rmSync, writeFileSync} from "node:fs"
import {pathToFileURL} from "node:url"
import {cloudflareUnavailable, workerAdvisory, workerSignal} from "./preflight-policy.mjs"

const output = "worker-configuration.d.ts"

export function checkTypes(text) {
  if (!text.includes("interface Env") || !/\bDB:\s*D1Database\b/.test(text) ||
      !/\b(?:class|interface)\s+D1Database\b/.test(text) ||
      !text.includes('declare module "cloudflare:sockets"')) {
    throw Error("Missing Worker bindings or runtime declarations")
  }
}

// Use the pinned Wrangler library, which generates bindings from the checked-out
// config and runtime declarations with local workerd. Never trust a stale .d.ts.
export async function localTypes() {
  const {experimental_generateTypes} = await import("wrangler")
  const temp = ".erp-"+randomUUID()+".d.ts"
  try {
    const types = await experimental_generateTypes({
      config:"wrangler.jsonc", path:temp, envFile:[], includeRuntime:true, includeEnv:true,
    })
    if (!types.runtime || !types.env) throw Error("Worker type generation incomplete")
    checkTypes(types.content)
    writeFileSync(temp, types.content, {flag:"wx",mode:0o600})
    renameSync(temp, output)
  } finally {
    rmSync(temp,{force:true})
  }
}

export async function finishTypegen(result, allow, generate, verify, warn) {
  if (result.status !== 0 || result.error || result.signal) {
    if (!allow || !cloudflareUnavailable(result)) {
      throw Error("Wrangler type generation failed. Check configuration and the local runtime.")
    }
    warn(workerSignal)
    await generate()
  }
  verify()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const allow = workerAdvisory()
  const result = spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js","types"], {
    env:{...process.env, WRANGLER_SEND_METRICS:"false"},
    encoding:"utf8", timeout:120000, maxBuffer:16*1024*1024,
  })
  await finishTypegen(result, allow, localTypes, () => {
    if (!existsSync(output)) throw Error("No Worker type declarations")
    checkTypes(readFileSync(output,"utf8"))
  }, signal => {
    console.error(signal)
    console.warn("::warning title=Cloudflare connectivity::API offline during Worker type generation. Local Worker types, route generation and tsc remain required.")
  })
}
