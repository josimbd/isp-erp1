/** Server-only, configuration-driven SMS HTTP adapter. No provider-specific
 * credentials, field names or destinations are embedded here. The caller pins
 * the vetted HTTPS endpoint and re-checks all live/tenant/service switches.
 */
type Credentials = Readonly<Record<string, string>>;
type Scalar = string | number | boolean | null;
type Rule = Record<string, Scalar>;
const fieldPattern = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const semantic = new Set(["user", "password", "apiKey", "apiSecret", "senderId", "to", "message", "notificationId"]);
const confidential = new Set(["user", "password", "apiKey", "apiSecret"]);
const customSemantic = /^credential_[a-zA-Z0-9_]{1,28}$/;
const forbidden = new Set(["constructor", "prototype", "__proto__"]);
const forbiddenHeader = /^(?:host|cookie2?|connection|content-(?:length|type)|transfer-encoding|upgrade|te|trailer|origin|referer|proxy-.*|sec-.*|cf-.*|x-forwarded-.*|forwarded|accept-encoding|cache-control|pragma|keep-alive)$/i;

function jsonRecord(raw: string | undefined, optional = false): Record<string, unknown> {
  if (!raw && optional) return {};
  const parsed: unknown = JSON.parse(raw || "");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Expected a JSON object");
  const row = parsed as Record<string, unknown>;
  if (Object.keys(row).length > 24) throw new Error("Too many SMS mapping keys");
  return row;
}
function readMap(raw: string | undefined, headers = false): Record<string, string> {
  const row = jsonRecord(raw, headers);
  const seenHeaders = new Set<string>();
  for (const [key, value] of Object.entries(row)) {
    if (!fieldPattern.test(key) || forbidden.has(key) || typeof value !== "string" || (!semantic.has(value) && !customSemantic.test(value))) throw new Error("Invalid SMS mapping");
    if (headers) {
      const lower = key.toLowerCase();
      if (forbiddenHeader.test(key) || seenHeaders.has(lower) || ["to", "message"].includes(value)) throw new Error("Invalid SMS header mapping");
      seenHeaders.add(lower);
    }
  }
  return row as Record<string, string>;
}
function readRule(raw: string | undefined): Rule {
  const row = jsonRecord(raw, true);
  for (const [key,value] of Object.entries(row)) {
    if (!fieldPattern.test(key) || forbidden.has(key) || !(value === null || typeof value === "boolean" || typeof value === "string" && value.length <= 256 || typeof value === "number" && Number.isFinite(value))) throw new Error("Invalid SMS result rule");
  }
  return row as Rule;
}
function validateEndpoint(endpoint: URL) {
  const url = new URL(endpoint.href);
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search || url.port && url.port !== "443" || !url.hostname.includes(".") || /^[\d.]+$/.test(url.hostname) || /\.(?:localhost|local|internal|test|invalid)$/.test(url.hostname)) throw new Error("Invalid approved SMS endpoint");
  return url;
}
function valueFor(key: string, c: Credentials, to: string, message: string, notificationId?: string): string {
  if (key === "to") return to;
  if (key === "message") return message;
  if (key === "notificationId") return notificationId || crypto.randomUUID();
  const value = Object.hasOwn(c, key) ? c[key] : "";
  if (typeof value !== "string" || !value.trim() || value.length > 2048 || /[\r\n\u0000]/.test(value)) throw new Error("Missing or invalid mapped SMS credential");
  return value;
}
/** Pure local validation; does not test the provider or make network calls. */
export function validateMappedSmsCredentials(c: Credentials, requiredSemantic: readonly string[] = [], options: {balance?:boolean} = {}) {
  const parameters = readMap(c.parameterMap);
  const headers = readMap(c.headerMap, true);
  const method = c.requestMethod;
  if (!["GET", "POST_FORM", "POST_JSON"].includes(method)) throw new Error("Invalid SMS HTTP method");
  const values = Object.values(parameters);
  const allValues = [...values, ...Object.values(headers)];
  if (options.balance ? allValues.some(key => ["to","message","notificationId"].includes(key)) :
      !values.includes("to") || !values.includes("message")) throw new Error("Required or forbidden SMS mapping");
  if (requiredSemantic.some(key => !allValues.includes(key))) throw new Error("Required SMS mapping missing");
  if (method === "GET" && values.some(key => confidential.has(key) || customSemantic.test(key)) && c.allowSecretQuery !== "1") throw new Error("Credential in URL requires explicit acknowledgement");
  const acceptance = readRule(c.acceptanceRule);
  const rejection = readRule(c.rejectionRule);
  if (Object.keys(acceptance).length && Object.entries(acceptance).every(([key, value]) => Object.hasOwn(rejection, key) && rejection[key] === value)) throw new Error("Contradictory SMS result rules");
  for (const key of new Set([...values, ...Object.values(headers)])) valueFor(key, c, "0", "configuration check", "configuration-check");
  return {parameters, headers, method};
}
/** Callers must never log the returned URL or body without masking all mapped
 * values. Fetch is HTTPS only and cannot follow a credential-bearing redirect. */
export function buildMappedSmsRequest(endpoint: URL, c: Credentials, to: string, message: string, notificationId?: string, options: {balance?:boolean} = {}) {
  const url = validateEndpoint(endpoint);
  const {parameters, headers: mapping, method} = validateMappedSmsCredentials(c, [], options);
  const id = notificationId || crypto.randomUUID();
  const mapped = Object.fromEntries(Object.entries(parameters).map(([key, value]) => [key, valueFor(value, c, to, message, id)]));
  const headers = new Headers({"Accept":"application/json","Cache-Control":"no-store","Pragma":"no-cache"});
  for (const [key, value] of Object.entries(mapping)) headers.set(key, valueFor(value, c, to, message, id));
  let body: string | undefined;
  if (method === "GET") {
    url.search = new URLSearchParams(mapped).toString();
  } else if (method === "POST_FORM") {
    headers.set("Content-Type","application/x-www-form-urlencoded");
    body = new URLSearchParams(mapped).toString();
  } else {
    headers.set("Content-Type","application/json");
    body = JSON.stringify(mapped);
  }
  return {url,init:{method: method === "GET" ? "GET" : "POST", headers, ...(body === undefined ? {} : {body}), cache:"no-store", redirect:"error", signal:AbortSignal.timeout(10_000)} satisfies RequestInit};
}
function matches(value: Record<string, unknown>, rule: Rule) {
  const entries = Object.entries(rule);
  return entries.length > 0 && entries.every(([key,expected]) => Object.hasOwn(value,key) && value[key] === expected);
}
/** A configured, exact positive receipt indicates submission acceptance only,
 * never handset delivery. Malformed, unconfigured or contradictory responses
 * remain unknown. No result is used for automatic retry. */
export function classifyMappedSmsResponse(c: Credentials,data: unknown): "accepted" | "rejected" | "unknown" {
  if (!data || typeof data !== "object" || Array.isArray(data)) return "unknown";
  try {
    const row = data as Record<string, unknown>;
    const accepted = matches(row, readRule(c.acceptanceRule));
    const rejected = matches(row, readRule(c.rejectionRule));
    // An explicit negative success flag must never pass a response-code-only rule.
    const negative = Object.hasOwn(row,"success") && (row.success === 0 || row.success === "0" || row.success === false);
    if (accepted && !rejected && !negative) return "accepted";
    if (rejected && !accepted) return "rejected";
    return "unknown";
  } catch { return "unknown"; }
}

