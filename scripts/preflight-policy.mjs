import {readFileSync} from "node:fs"
import {stripVTControlCharacters} from "node:util"

export const workerSignal = "ERP_CLOUDFLARE_CONNECTION_WARNING"

// The owner-approved exception ends with BUILD_ONLY. Any explicit strict setting
// makes the connectivity check blocking, including in the isolated child.
export function advisory(mode, strict = "") {
  return mode === "BUILD_ONLY" && !strict
}

export function workerAdvisory() {
  const mode = readFileSync(new URL("./oracle-deploy/release-mode",import.meta.url),"utf8").trim()
  return advisory(mode, process.env.ERP_STRICT_QA)
}

// A local workerd error, ambiguous "fetch failed", a missing executable, a
// permission problem, a compiler diagnostic or any mixed failure stays blocking.
// Never print the captured diagnostic here. It can include binding values.
export function cloudflareUnavailable(result) {
  if (result.error || result.signal || result.status !== 1) return false
  const message = stripVTControlCharacters(result.stderr + "\n" + result.stdout)
  if (/(\bTS\d{4,}\b|[45]0[13]\b|unauthori[sz]ed|permission denied|forbidden|invalid config|parse error|syntaxerror|validation error|EACCES|EPERM|workerd failed)/i.test(message)) return false
  const errors = message.split(/\r?\n/).filter(s => /\[error\]|\berror:|[✘✖]|^\s*fatal\b/i.test(s))
  const connection = s => /(?:^|\s|\/\/|\[|\()api\.cloudflare\.com(?=$|[\s/:)\],])/i.test(s) &&
    /\b(?:EAI_AGAIN|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|ECONNRESET|ECONNREFUSED|UND_ERR_CONNECT_TIMEOUT)\b/.test(s)
  return message.split(/\r?\n/).some(connection) && errors.every(connection)
}
