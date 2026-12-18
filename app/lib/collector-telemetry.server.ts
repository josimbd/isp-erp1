import { verifyDevelopmentQaReceipt } from "./development-qa-receipt";
import { installationTenant } from "./installation-identity.server";

export type CollectorTelemetryEnv = Parameters<typeof installationTenant>[0] & {
  COLLECTOR_TELEMETRY_MODE?: string;
  COLLECTOR_TELEMETRY_RECEIVER_PAIRS?: string;
  COLLECTOR_SESSION_PAGE_MIRROR?: string;
  COLLECTOR_SESSION_PAGE_STORAGE?: string;
  COLLECTOR_TELEMETRY_TENANT?: string;
  COLLECTOR_TELEMETRY_ORIGIN?: string;
  COLLECTOR_TELEMETRY_WRITE_TOKEN?: string;
  COLLECTOR_TELEMETRY_STANDBY_ORIGIN?: string;
  COLLECTOR_TELEMETRY_STANDBY_READ_TOKEN?: string;
  COLLECTOR_TELEMETRY_STANDBY_WRITE_TOKEN?: string;
  COLLECTOR_TELEMETRY_READ_TOKEN?: string;
};

const families = new Set(["ping", "bandwidth", "nms", "switch", "btrc", "pppoe"]);
const noStore = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const unavailable = () => Response.json({ error: "Collector telemetry is unavailable." }, { status: 503, headers: noStore });

type ReceiverPair = { id: string; primary: string; standby: string; readToken: string; writeToken: string; standbyReadToken: string; standbyWriteToken?: string };

function receiverPairs(env: CollectorTelemetryEnv): ReceiverPair[] {
  const raw: unknown = JSON.parse(env.COLLECTOR_TELEMETRY_RECEIVER_PAIRS ?? "[]");
  if (!Array.isArray(raw) || raw.length > 20) throw Error("Invalid receiver pair configuration");
  const ids = new Set<string>();
  const credentialOrigins = new Map<string, string>();
  for (const pair of raw) {
    if (!pair || typeof pair.id !== "string" || !/^[a-z0-9_-]{1,48}$/.test(pair.id) || ids.has(pair.id)) {
      throw Error("Invalid receiver pair ID");
    }
    ids.add(pair.id);
    for (const key of ["primary", "standby"] as const) {
      const origin = new URL(pair[key]);
      if (origin.protocol !== "https:" || origin.href !== origin.origin + "/") throw Error("Invalid receiver pair origin");
      pair[key] = origin.origin;
    }
    const tokens = [pair.readToken, pair.writeToken, pair.standbyReadToken];
    if (pair.standbyWriteToken !== undefined) tokens.push(pair.standbyWriteToken);
    if (pair.primary === pair.standby || new Set(tokens).size !== tokens.length) throw Error("Receiver pair must have distinct origins and credentials");
    const bindings = [[pair.readToken, pair.primary], [pair.writeToken, pair.primary], [pair.standbyReadToken, pair.standby]];
    if (pair.standbyWriteToken !== undefined) bindings.push([pair.standbyWriteToken, pair.standby]);
    for (const [token, origin] of bindings) {
      if (typeof token !== "string" || !/^[A-Za-z0-9_-]{32,256}$/.test(token) ||
          (credentialOrigins.has(token) && credentialOrigins.get(token) !== origin)) throw Error("Invalid receiver pair credential");
      credentialOrigins.set(token, origin);
    }
  }
  return raw as ReceiverPair[];
}

function receiverPairKey(tenant: string) {
  return "collector.telemetry.receiver-pair." + tenant;
}

async function selectedReceiverPair(env: CollectorTelemetryEnv, tenant: string) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(receiverPairKey(tenant)).first<{value: string}>();
  return row?.value ?? "";
}

export async function collectorReceiverPairs(env: CollectorTelemetryEnv, request: Request) {
  try {
    const tenant = await installationTenant(env);
    if (tenant !== env.COLLECTOR_TELEMETRY_TENANT) return Response.json({ pairs: [], selected: "" }, { headers: noStore });
    const pairs = receiverPairs(env).map(({id, primary, standby}) => ({id, primary, standby}));
    if (request.method === "POST") {
      const form = await request.formData();
      const id = form.get("pair");
      if (typeof id !== "string" || (id !== "" && !pairs.some(pair => pair.id === id))) {
        return Response.json({error: "Unknown receiver pair."}, {status: 400, headers: noStore});
      }
      await env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .bind(receiverPairKey(tenant), id).run();
    }
    return Response.json({ pairs, selected: pairs.length ? await selectedReceiverPair(env, tenant) : "" }, { headers: noStore });
  } catch {
    return unavailable();
  }
}

async function destination(env: CollectorTelemetryEnv, method: "GET" | "POST") {
  if (env.COLLECTOR_TELEMETRY_MODE !== "receiver-v1" || !env.COLLECTOR_TELEMETRY_TENANT ||
      await installationTenant(env) !== env.COLLECTOR_TELEMETRY_TENANT) throw Error("Unconfigured collector");
  if (env.COLLECTOR_TELEMETRY_RECEIVER_PAIRS) {
    const id = await selectedReceiverPair(env, env.COLLECTOR_TELEMETRY_TENANT);
    if (id) {
      const pair = receiverPairs(env).find(candidate => candidate.id === id);
      if (!pair) throw Error("Selected collector pair unavailable");
      env = {...env, COLLECTOR_TELEMETRY_ORIGIN: pair.primary,
        COLLECTOR_TELEMETRY_READ_TOKEN: pair.readToken, COLLECTOR_TELEMETRY_WRITE_TOKEN: pair.writeToken,
        COLLECTOR_TELEMETRY_STANDBY_ORIGIN: pair.standby, COLLECTOR_TELEMETRY_STANDBY_READ_TOKEN: pair.standbyReadToken, COLLECTOR_TELEMETRY_STANDBY_WRITE_TOKEN: pair.standbyWriteToken};
    }
  }
  const origin = new URL(env.COLLECTOR_TELEMETRY_ORIGIN ?? "");
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.href !== origin.origin + "/") {
    throw Error("Collector origin must be HTTPS");
  }
  const token = method === "GET" ? env.COLLECTOR_TELEMETRY_READ_TOKEN : env.COLLECTOR_TELEMETRY_WRITE_TOKEN;
  if (!token || !/^[A-Za-z0-9_-]{32,256}$/.test(token) ||
      env.COLLECTOR_TELEMETRY_READ_TOKEN === env.COLLECTOR_TELEMETRY_WRITE_TOKEN) throw Error("Unconfigured collector credential");
  return { url: new URL("/telemetry", origin), authorization: "Bearer " + token, routingEnv: env };
}

function qaReceiptOrigin(value:unknown) {
  // Exact HTTPS DNS origin only. No credentials, URL path, nonstandard listener,
  // address literals, or referral data. Never fetch or proxy this destination.
  if(typeof value!=="string"||value.length>262||value.trim()!==value||!/^https:\/\/[a-z0-9.-]+\/?$/i.test(value))return null;
  let origin:URL;
  try{origin=new URL(value);}catch{return null;}
  const host=origin.hostname;
  if(!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)||
     /(?:^|\.)(?:localhost|local|internal|lan|home|invalid|test|example|onion)$/.test(host))return null;
  return origin.origin;
}

export type CollectorDevelopmentQaEnv=CollectorTelemetryEnv&{COLLECTOR_AI_TASK_REPORT_TOKEN?:string}&{
  COLLECTOR_DEVELOPMENT_QA_READ_TOKEN?:string;
  COLLECTOR_DEVELOPMENT_QA_ORIGIN?:string;
  COLLECTOR_DEVELOPMENT_QA_INSTALLATION?:string;
  COLLECTOR_DEVELOPMENT_QA_PUBLIC_KEY?:string;
};

/** Call from owner-gated Collector settings only; nothing here writes D1 or starts jobs. */
export async function readCollectorDevelopmentQaReceipt(env:CollectorDevelopmentQaEnv,fetcher=fetch){
  const token=env.COLLECTOR_DEVELOPMENT_QA_READ_TOKEN,
    expectedOrigin=env.COLLECTOR_DEVELOPMENT_QA_ORIGIN,
    installation=env.COLLECTOR_DEVELOPMENT_QA_INSTALLATION,pin=env.COLLECTOR_DEVELOPMENT_QA_PUBLIC_KEY;
  if(!token||!expectedOrigin||!installation||!pin||!/^[A-Za-z0-9_-]{32,256}$/.test(token)||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(installation)||!/^[0-9a-f]{64}$/.test(pin))return null;
  try{
    const {url,routingEnv}=await destination(env,"GET");
    const tenant=routingEnv.COLLECTOR_TELEMETRY_TENANT;
    if(!tenant||qaReceiptOrigin(url.origin)!==expectedOrigin||url.origin!==expectedOrigin||
      [env.COLLECTOR_AI_TASK_REPORT_TOKEN,env.COLLECTOR_TELEMETRY_READ_TOKEN,env.COLLECTOR_TELEMETRY_WRITE_TOKEN,
       env.COLLECTOR_TELEMETRY_STANDBY_READ_TOKEN,env.COLLECTOR_TELEMETRY_STANDBY_WRITE_TOKEN,
       routingEnv.COLLECTOR_TELEMETRY_READ_TOKEN,routingEnv.COLLECTOR_TELEMETRY_WRITE_TOKEN,
       routingEnv.COLLECTOR_TELEMETRY_STANDBY_READ_TOKEN,routingEnv.COLLECTOR_TELEMETRY_STANDBY_WRITE_TOKEN].includes(token))return null;
    if(receiverPairs(env).some(p=>[p.readToken,p.writeToken,p.standbyReadToken,p.standbyWriteToken].includes(token)))return null;
    const response=await fetcher(new URL("/qa/development/receipt",expectedOrigin),
      {method:"GET",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(5000),
       headers:{Authorization:"Bearer "+token,Accept:"application/json"}});
    if(!response.ok||!/^application\/json(?:\s*;|$)/i.test(response.headers.get("Content-Type")??"")){
      await response.body?.cancel();
      return null;
    }
    const stream=response.body?.getReader();
    if(!stream)return null;
    const decoder=new TextDecoder("utf-8",{fatal:true});
    let raw="",bytes=0,done=false;
    try{
      for(;;){
        const item=await stream.read();
        if(item.done){done=true;break;}
        bytes+=item.value.byteLength;
        if(bytes>16384)return null;
        raw+=decoder.decode(item.value,{stream:true});
      }
      raw+=decoder.decode();
    }finally{
      if(!done)await stream.cancel().catch(()=>undefined);
      stream.releaseLock();
    }
    return await verifyDevelopmentQaReceipt(raw,pin,tenant,installation);
  }catch{return null;}
}

function standbyDestination(env: CollectorTelemetryEnv, primary: URL, init: RequestInit, write: boolean) {
  const origin = new URL(env.COLLECTOR_TELEMETRY_STANDBY_ORIGIN ?? "");
  const token = write ? env.COLLECTOR_TELEMETRY_STANDBY_WRITE_TOKEN : env.COLLECTOR_TELEMETRY_STANDBY_READ_TOKEN;
  if (origin.protocol !== "https:" || origin.href !== origin.origin + "/" ||
      origin.origin === primary.origin || !token || !/^[A-Za-z0-9_-]{32,256}$/.test(token) ||
      (write && token === env.COLLECTOR_TELEMETRY_STANDBY_READ_TOKEN) ||
      token === env.COLLECTOR_TELEMETRY_WRITE_TOKEN || token === env.COLLECTOR_TELEMETRY_READ_TOKEN) {
    throw Error("Invalid collector standby configuration");
  }
  const url = new URL(primary.href);
  url.host = origin.host;
  const headers = new Headers(init.headers);
  headers.set("Authorization", "Bearer " + token);
  return {url, headers};
}

async function fetchWithStandby(env: CollectorTelemetryEnv, url: URL, init: RequestInit, write = false) {
  if (!env.COLLECTOR_TELEMETRY_STANDBY_ORIGIN || (write && !env.COLLECTOR_TELEMETRY_STANDBY_WRITE_TOKEN)) return fetch(url, init);
  const standby = standbyDestination(env, url, init, write);
  let primary: Response;
  try {
    primary = await fetch(url, init);
  } catch {
    return fetch(standby.url, {...init, headers: standby.headers, signal: AbortSignal.timeout(8000)});
  }
  if (![502, 503, 504].includes(primary.status)) return primary;
  await primary.body?.cancel();
  return fetch(standby.url, {...init, headers: standby.headers, signal: AbortSignal.timeout(8000)});
}

export class CollectorTelemetryConflict extends Error {}

export async function storeRouterTelemetry(env: CollectorTelemetryEnv, family: "ping" | "bandwidth",
  routerId: number, eventId: string, payload: Record<string, unknown>) {
  return storeCollectorSample(env, family, "router:" + routerId, eventId, payload);
}

export async function storeCollectorSample(env: CollectorTelemetryEnv, family: "ping" | "bandwidth" | "nms" | "switch" | "btrc" | "pppoe" | "olt" | "router_snapshot" | "pppoe_card" | "pppoe_summary",
  source: string, eventId: string, payload: Record<string, unknown>, alertRules?: unknown[], opticalGroups?: unknown[]) {
  const { url, authorization, routingEnv } = await destination(env, "POST");
  const response = await fetchWithStandby(routingEnv, url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: { Authorization: authorization, "Content-Type": "application/json" },
    body: JSON.stringify({ family, event_id: eventId, source, payload, ...(alertRules ? { alert_rules: alertRules } : {}), ...(opticalGroups ? { optical_groups: opticalGroups } : {}) }),
  }, true);
  if (response.status === 409) throw new CollectorTelemetryConflict("Telemetry ID conflict");
  if (!response.ok) throw Error("Collector rejected telemetry");
  const receipt = await response.json<{ ack?: boolean; event_id?: string; duplicate?: boolean }>();
  if (receipt.ack !== true || receipt.event_id !== eventId || typeof receipt.duplicate !== "boolean") {
    throw Error("Collector receipt mismatch");
  }
  return { meta: { changes: receipt.duplicate ? 0 : 1 } };
}

type PendingNmsDelivery = {
  id: number; rule_id: number; device_id: number; severity: string; message: string; detected_at: string;
};

/** Keep webhook destinations in the ERP control plane, and claim on the receiver before sending. */
export async function deliverReceiverNmsAlerts(env: CollectorTelemetryEnv) {
  const {url,authorization}=await destination(env,"POST");
  url.pathname="/nms-webhook-delivery";
  const receiverCall=async <T>(payload:Record<string,unknown>)=>{
    const result=await fetch(url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(8000),
      headers:{Authorization:authorization,"Content-Type":"application/json"},body:JSON.stringify(payload)});
    if(!result.ok)throw Error("Receiver webhook queue unavailable");
    return result.json<T>();
  };
  const {rows}=await receiverCall<{rows:PendingNmsDelivery[]}>({op:"list"});
  if(!Array.isArray(rows)||rows.length>25)throw Error("Invalid receiver webhook queue");
  for(const row of rows){
    if(!row||![row.id,row.rule_id,row.device_id].every(id=>Number.isSafeInteger(id)&&id>0)||
       typeof row.detected_at!=="string"||!Number.isFinite(Date.parse(row.detected_at))||
       typeof row.message!=="string"||!["critical","warning"].includes(row.severity))continue;
    const policy=await env.DB.prepare(`SELECT r.webhook_url FROM nms_alert_rules r JOIN network_devices d ON d.id=?
      WHERE r.id=? AND r.is_enabled=1 AND (r.branch_id IS NULL OR r.branch_id=d.branch_id)
        AND (r.pop_id IS NULL OR r.pop_id=d.pop_id)`).bind(row.device_id,row.rule_id).first<{webhook_url:string|null}>();
    let target:URL|undefined;
    if(policy?.webhook_url){
      try{
        const candidate=new URL(policy.webhook_url),host=candidate.hostname.replace(/\.$/,"");
        if(candidate.protocol==="https:"&&!candidate.username&&!candidate.password&&(!candidate.port||candidate.port==="443")&&
          /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(host)&&!/[.](?:localhost|local|internal|test|invalid)$/.test(host)){
          target=candidate;
        }
      }catch{/* Invalid configuration is recorded without contacting the destination. */}
    }
    const key={id:row.id,detected_at:row.detected_at};
    if(!(await receiverCall<{changed:boolean}>({op:"claim",...key})).changed)continue;
    let state="skipped";
    if(target){
      try{
        const result=await fetch(target,{method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
          headers:{"Content-Type":"application/json","Idempotency-Key":`nms-${row.id}-${Date.parse(row.detected_at)}`},
          body:JSON.stringify({source:"JOS ERP NMS",alert_id:row.id,severity:row.severity,message:row.message})});
        state=result.ok?"sent":"failed";
        await result.body?.cancel();
      }catch{state="unknown";}
    }
    // A transport error is ambiguous. Leave the claim terminal for review
    // rather than sending a potentially duplicate alert.
    await receiverCall({op:"finish",...key,state});
  }
}

export async function readCollectorOnuMatches(env:CollectorTelemetryEnv,links:{device_id:number;router_id:number}[]){
  if(!links.length)return [];
  const {url,authorization}=await destination(env,"GET");
  url.pathname="/onu-matches";
  url.search=new URLSearchParams({links:links.map(link=>link.device_id+":"+link.router_id).join(",")}).toString();
  const result=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(8000),headers:{Authorization:authorization}});
  if(!result.ok)throw Error("Collector ONU matching unavailable");
  const data=await result.json<{rows:{device_id:number;router_id:number;customer_id:number;pon:string;onu:string;mac:string}[]}>();
  if(!Array.isArray(data.rows)||data.rows.length>300)throw Error("Invalid ONU matching response");
  return data.rows;
}

export async function readNmsSampleAlerts(env: CollectorTelemetryEnv, devices:number[], rules:number[]) {
  if(!devices.length||!rules.length)return [];
  const {url,authorization}=await destination(env,"GET");
  url.pathname="/nms-sample-alerts";
  url.search=new URLSearchParams({devices:devices.join(","),rules:rules.join(",")}).toString();
  const response=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(8000),headers:{Authorization:authorization}});
  if(!response.ok)throw Error("Collector alerts unavailable");
  const data=await response.json<{rows:{device_id:number;[key:string]:unknown}[]}>();
  if(!Array.isArray(data.rows))throw Error("Invalid collector alert response");
  return data.rows;
}

export async function mirrorCollectorSessionPage(env:CollectorTelemetryEnv,router:number,generation:string,
  expected:number,expiresAt:number,page?:{offset:number;rows:Record<string,unknown>[]},validateOnly=false,customers?:{id:number;username:string}[]){
  const {url,authorization}=await destination(env,"POST");
  url.pathname="/session-pages";
  const result=await fetch(url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(8000),
    headers:{Authorization:authorization,"Content-Type":"application/json"},
    body:JSON.stringify({op:page?"page":validateOnly?"validate":"publish",router,generation,expected,expires_at:expiresAt,...page,...(customers?{customers}:{})})});
  if(!result.ok||(await result.json<{ack?:boolean}>()).ack!==true)throw Error("Receiver session snapshot unavailable");
}

export async function readCollectorSessionProjection(env: CollectorTelemetryEnv, router: number, generation: string,
  expected: number, expiresAt: number) {
  const {url, authorization} = await destination(env, "POST");
  url.pathname = "/session-pages";
  const result = await fetch(url, {method:"POST", redirect:"error", signal:AbortSignal.timeout(8000),
    headers:{Authorization:authorization,"Content-Type":"application/json"},
    body:JSON.stringify({op:"project",router,generation,expected,expires_at:expiresAt})});
  if (!result.ok) throw Error("Receiver session projection unavailable");
  const {ack,rows} = await result.json<{ack?:boolean;rows?:unknown[]}>();
  if (ack !== true || !Array.isArray(rows) || rows.length !== expected) throw Error("Invalid receiver projection");
  return rows;
}

export type CollectorCustomerSession = {
  customer: number; username: string; session_id: string; incarnation: string; uptime_seconds: number; observed_at_ms: number;
};

export async function readCollectorCustomerSessions(env: CollectorTelemetryEnv, router: number, generation: string,
  customers: number[], claim?: {request: string; session_id: string; incarnation: string}) {
  if (!customers.length) return [];
  const {url, authorization} = await destination(env, claim?"POST":"GET");
  url.pathname = claim?"/customer-session-claim":"/customer-sessions";
  const response = await fetch(url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(8000),
    headers:{Authorization:authorization,"Content-Type":"application/json"},
    body:JSON.stringify({router,generation,customers,...claim})});
  if (!response.ok) throw Error("Collector customer session unavailable");
  const {rows} = await response.json<{rows:CollectorCustomerSession[]}>();
  if(!Array.isArray(rows)||rows.length>customers.length)throw Error("Invalid customer session response");
  return rows;
}

export async function readCollectorPresence(env:CollectorTelemetryEnv,routers:[number,string][]) {
  if(!routers.length)return [];
  const {url,authorization}=await destination(env,"GET");
  url.pathname="/customer-presence";
  const response=await fetch(url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(8000),
    headers:{Authorization:authorization,"Content-Type":"application/json"},body:JSON.stringify(routers)});
  if(!response.ok)throw Error("Collector presence unavailable");
  const {rows}=await response.json<{rows:[number,number,string,"online"|"offline",number][]}>();
  if(!Array.isArray(rows)||rows.length>25000)throw Error("Invalid collector presence response");
  return rows;
}

export async function collectorSessionGeneration(env: CollectorTelemetryEnv, tenant: string, router: number, tokenHash?: string) {
  const tokenClause=tokenHash?"AND b.published_token_hash=?":"";
  return env.DB.prepare(`SELECT b.published_generation,b.published_at_ms FROM mikrotik_agent_sync_batches b
    JOIN mikrotik_router_agent_tokens t ON t.router_id=b.router_id AND t.is_active=1
     AND (t.token_hash=b.published_token_hash OR t.pending_token_hash=b.published_token_hash)
    WHERE b.tenant_id=? AND b.router_id=? AND b.stream='sessions' AND b.published_at_ms>=? ${tokenClause}`)
    .bind(tenant,router,Date.now()-120000,...(tokenHash?[tokenHash]:[]))
    .first<{published_generation:string|null;published_at_ms:number}>();
}

export async function countCollectorOnlineAccounts(env: CollectorTelemetryEnv, router: number, generation: string, names: string[]) {
  const {url, authorization} = await destination(env, "GET");
  url.pathname = "/session-membership";
  const response = await fetch(url, {method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
    headers: {Authorization: authorization, "Content-Type": "application/json"},
    body: JSON.stringify({router, generation, names})});
  if (!response.ok) throw Error("Collector published session membership unavailable");
  const {online} = await response.json<{online: number}>();
  if (!Number.isSafeInteger(online) || online < 0 || online > names.length) throw Error("Invalid collector membership count");
  return online;
}

export async function readCollectorSessionUptime(env:CollectorTelemetryEnv,router:number,generation:string,username:string,sessionId:string){
  const {url,authorization}=await destination(env,"GET");
  url.pathname="/session-identity";
  url.search=new URLSearchParams({router:String(router),generation,username,session_id:sessionId}).toString();
  const result=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(8000),headers:{Authorization:authorization}});
  if(!result.ok)throw Error("Receiver session evidence unavailable");
  const {match}=await result.json<{match?:{session_id:string;uptime_seconds:number}|null}>();
  return match?.session_id===sessionId&&Number.isSafeInteger(match.uptime_seconds)&&match.uptime_seconds>=3 ? match.uptime_seconds : null;
}

export async function readDeviceSnapshots<T>(env:CollectorTelemetryEnv,family:"olt"|"router_snapshot"|"pppoe_card"|"pppoe_summary",ids:number[]) {
  if(!ids.length)return [];
  const {url,authorization}=await destination(env,"GET");
  url.pathname="/device-snapshots";
  url.search=new URLSearchParams({family,ids:ids.join(",")}).toString();
  const result=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(8000),headers:{Authorization:authorization}});
  if(!result.ok)throw Error("Collector snapshots unavailable");
  const data=await result.json<{rows:T[]}>();
  if(!Array.isArray(data.rows))throw Error("Invalid collector snapshot response");
  return data.rows;
}

export async function readNmsHistory(env: CollectorTelemetryEnv, device:number, selection:{
  metric:string;entity:string;start:string;end:string;bucket:string;
}) {
  const {url, authorization, routingEnv}=await destination(env,"GET");
  url.pathname="/nms-history";
  url.search=new URLSearchParams({device:String(device),...selection}).toString();
  const response=await fetchWithStandby(routingEnv, url,{redirect:"error",signal:AbortSignal.timeout(8000),headers:{Authorization:authorization}});
  if(!response.ok)throw Error("Collector NMS history unavailable");
  const data=await response.json<{rows:{source_timestamp:string;metric_value:number|null;metric_text:string|null}[]}>();
  if(!Array.isArray(data.rows))throw Error("Invalid collector NMS response");
  return data.rows;
}

export async function readCollectorPing(env: CollectorTelemetryEnv, routers:number[], selection:{
  target:string;start:string;end:string;limit:number;offset:number;
}) {
  const {url, authorization, routingEnv}=await destination(env,"GET");
  url.pathname="/ping-history";
  url.search=new URLSearchParams({routers:routers.join(","),target:selection.target,
    start:selection.start,end:selection.end,limit:String(selection.limit),offset:String(selection.offset)}).toString();
  const response=await fetchWithStandby(routingEnv, url,{redirect:"error",signal:AbortSignal.timeout(8000),headers:{Authorization:authorization}});
  if(!response.ok)throw Error("Collector ping history unavailable");
  const result=await response.json<{rows:{router_id:number;[key:string]:unknown}[];summary:unknown[];hourly:unknown[];total:number;metadata:unknown;hourlyPeriod:string;limit:number;offset:number}>();
  if(!Array.isArray(result.rows)||!Array.isArray(result.summary)||!Array.isArray(result.hourly))throw Error("Invalid collector ping response");
  return result;
}

export async function readCollectorGraph(env: CollectorTelemetryEnv, router: number, selection: {
  interface: string; start: string; end: string; group: string;
}) {
  const {url, authorization, routingEnv}=await destination(env,"GET");
  url.pathname="/bandwidth-graph";
  url.search=new URLSearchParams({router:String(router),...selection}).toString();
  const response=await fetchWithStandby(routingEnv, url,{redirect:"error",signal:AbortSignal.timeout(8000),headers:{Authorization:authorization}});
  if(!response.ok)throw Error("Collector graph unavailable");
  const result=await response.json<{interfaces:string[];measured:{name:string;last_source_timestamp:string;sample_count:number}[];samples:Record<string,unknown>[]}>();
  if(!Array.isArray(result.interfaces)||!Array.isArray(result.measured)||!Array.isArray(result.samples))throw Error("Invalid collector graph response");
  return result;
}

export type CollectorUsageRow = { date: string; upload_bytes: number; download_bytes: number; total_bytes: number };

export async function readCollectorCustomerHistory(env: CollectorTelemetryEnv, customer:number, start:string, end:string) {
  const {url, authorization, routingEnv}=await destination(env,"GET");
  url.pathname="/pppoe-history";
  url.search=new URLSearchParams({customer:String(customer),start,end}).toString();
  const response=await fetchWithStandby(routingEnv, url,{redirect:"error",signal:AbortSignal.timeout(8000),headers:{Authorization:authorization}});
  if(!response.ok)throw Error("Collector customer history unavailable");
  const result=await response.json<{traffic:Record<string,unknown>[];sessions:Record<string,unknown>[]}>();
  if(!Array.isArray(result.traffic)||!Array.isArray(result.sessions))throw Error("Invalid collector customer history");
  return result;
}

export async function readCollectorUsage(env: CollectorTelemetryEnv, customer: number, days: number) {
  const {url, authorization, routingEnv}=await destination(env,"GET");
  url.pathname="/pppoe-usage";
  url.search=new URLSearchParams({customer:String(customer),days:String(days)}).toString();
  const response=await fetchWithStandby(routingEnv, url,{redirect:"error",signal:AbortSignal.timeout(8000),headers:{Authorization:authorization}});
  if(!response.ok)throw Error("Collector usage unavailable");
  const data=await response.json<{rows?:CollectorUsageRow[]}>();
  if(!Array.isArray(data.rows)||data.rows.length>days||data.rows.some(row=>!row||!/^\d{4}-\d{2}-\d{2}$/.test(row.date)||
    ![row.upload_bytes,row.download_bytes,row.total_bytes].every(v=>Number.isSafeInteger(v)&&v>=0))){
    throw Error("Invalid collector usage response");
  }
  return data.rows;
}

export async function readDisParticipants(env: CollectorTelemetryEnv, start:string, end:string) {
  const {url,authorization}=await destination(env,"GET");
  url.pathname="/dis-participants";
  const participants:{customer_id:number;session_count:number}[]=[];
  let after=0;
  for(let page=0;page<40;page++){
    url.search=new URLSearchParams({start,end,after:String(after)}).toString();
    const response=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(8000),headers:{Authorization:authorization}});
    if(!response.ok) throw Error("Collector participation query failed");
    const data=await response.json<{rows?:{customer_id:number;session_count:number}[]}>();
    if(!Array.isArray(data.rows)||data.rows.length>250) throw Error("Invalid participation response");
    for(const row of data.rows){
      if(!row||!Number.isSafeInteger(row.customer_id)||row.customer_id<=after||
          !Number.isSafeInteger(row.session_count)||row.session_count<1) throw Error("Invalid participation row");
      after=row.customer_id;
      participants.push(row);
    }
    if(data.rows.length<250) return participants;
  }
  throw Error("Collector participation limit exceeded");
}

export async function readBtrcSnapshots(env: CollectorTelemetryEnv, month?:string) {
  const { url,authorization } = await destination(env,"GET");
  const params = new URLSearchParams({family:"btrc",format:"json",limit:month?"1":"60",source:"dis-monthly"});
  if(month) params.set("event_id",month);
  url.search = params.toString();
  const response = await fetch(url,{redirect:"error",signal:AbortSignal.timeout(8000),headers:{Authorization:authorization}});
  if(!response.ok) throw Error("BTRC archive unavailable");
  const data = await response.json<{rows?:{event_id:string;received_at:string;payload:unknown}[]}>();
  if(!Array.isArray(data.rows)) throw Error("Invalid BTRC archive response");
  return data.rows;
}

export async function collectorRetention(env: CollectorTelemetryEnv, request: Request) {
  const update = request.method === "POST";
  try {
    const { url,authorization } = await destination(env,update ? "POST" : "GET");
    url.pathname = "/retention";
    let body: string | undefined;
    if (update) {
      // Read a single bounded body before allowing the pinned destination to apply policy.
      const reader = request.body?.getReader();
      if (!reader) return Response.json({error:"Retention policy required."},{status:400,headers:noStore});
      const decoder = new TextDecoder("utf-8", {fatal:true});
      let size = 0;
      body = "";
      try {
        while (true) {
          const item = await reader.read();
          if (item.done) break;
          size += item.value.byteLength;
          if (size > 512) {
            await reader.cancel();
            return Response.json({error:"Retention policy exceeds size limit."},{status:413,headers:noStore});
          }
          body += decoder.decode(item.value,{stream:true});
        }
        body += decoder.decode();
      } finally {
        reader.releaseLock();
      }
    }
    const response = await fetch(url, {method:update?"POST":"GET",redirect:"error",
      signal:AbortSignal.timeout(8000),headers:{Authorization:authorization,"Content-Type":"application/json"},body});
    if (response.status === 400) return Response.json({error:"Invalid retention policy."},{status:400,headers:noStore});
    if (!response.ok) return unavailable();
    return Response.json(await response.json(), {headers:noStore});
  } catch {
    return unavailable();
  }
}

// Caller verifies the installation operator session before forwarding a query.
export async function readCollectorTelemetry(env: CollectorTelemetryEnv, params: URLSearchParams, source?: string) {
  const family = params.get("telemetry") ?? "";
  const format = params.get("format") ?? "json";
  const limit = params.get("limit") ?? "100";
  if (!families.has(family) || !["json", "csv"].includes(format) ||
      !/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 500) {
    return Response.json({ error: "Invalid telemetry query." }, { status: 400, headers: noStore });
  }
  try {
    const { url, authorization, routingEnv } = await destination(env, "GET");
    const query = new URLSearchParams({ family, format, limit });
    if (source) query.set("source", source);
    url.search = query.toString();
    const response = await fetchWithStandby(routingEnv, url, {
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: { Authorization: authorization },
    });
    const type = format === "csv" ? "text/csv" : "application/json";
    if (!response.ok || response.headers.get("Content-Type")?.split(";")[0] !== type) {
      await response.body?.cancel();
      return unavailable();
    }
    const headers = new Headers({ ...noStore, "Content-Type": type + "; charset=utf-8" });
    if (format === "csv" || params.get("download") === "1")
      headers.set("Content-Disposition", 'attachment; filename="collector-' + family + '.' + format + '"');
    return new Response(response.body, { headers });
  } catch {
    return unavailable();
  }
}
