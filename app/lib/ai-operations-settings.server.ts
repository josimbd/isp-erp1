import { verifyPassword, type AuthEnv, type StaffSession } from "./auth.server";
import { installationTenant } from "./installation-identity.server";
import { platformSettingsOwner } from "./master-settings-access.server";
import { approvedCollectorAITaskOrigin, readCollectorAITaskReport, type CollectorAITaskEnv } from "./collector-telemetry.server";
import { consoleOrigin } from "./server-console.server";
import { decryptMerchant, encryptMerchant } from "./payment-merchant-vault.server";
import {
  aiClientKinds, aiOperations, aiPresets, isAIGrantMode, isAIOperation, isAIOperationResource, validAIGrant,
  type AIClient, type AIClientKind, type AIGrant, type AIOperation,
} from "./ai-operations-policy";

const headers = { "Cache-Control": "private, no-store" };
const fail = (status: number) => new Response("AI access settings request rejected", { status, headers });
const hash = (x: unknown): x is string => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
const label = (x: unknown): x is string => typeof x === "string" && x === x.trim() &&
  x.length >= 1 && x.length <= 64 && !/[\x00-\x1f\x7f]/.test(x);
const kind = (x: unknown): x is AIClientKind => aiClientKinds.some(candidate => candidate === x);
const obj = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === "object" && !Array.isArray(x);
const maxClients = 24, maxGrants = 36;
type ReportCredential = {origin:string;installation:string;encrypted_credentials:string;encryption_iv:string};
type Policy = { revision: string; emergencyStopped: boolean; clients: AIClient[]; reportCredential?:ReportCredential|null };
type SettingsEnv = AuthEnv & CollectorAITaskEnv & {STORAGE_VAULT_ROOT_KEY?:string};
const settingKey = (tenant: string) => "security.ai_operations.v1." + tenant;
const installationID=(x:unknown):x is string=>typeof x==="string"&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(x);
const readToken=(x:unknown):x is string=>typeof x==="string"&&/^[A-Za-z0-9_-]{32,256}$/.test(x);
const reportScope=(tenant:string,origin:string,installation:string)=>({
  provider:"ai-task-report-v1",branch_id:0,pop_id:null,environment:tenant,
  account_name:JSON.stringify([origin,installation]),
});
function validReportCredential(x:unknown):x is ReportCredential {
  return obj(x)&&typeof x.origin==="string"&&consoleOrigin(x.origin)===x.origin&&installationID(x.installation)&&
    typeof x.encrypted_credentials==="string"&&x.encrypted_credentials.length<=2048&&
    /^hkdf-v1:[a-f0-9]{64}:[A-Za-z0-9+/]+={0,2}$/.test(x.encrypted_credentials)&&
    typeof x.encryption_iv==="string"&&/^[a-f0-9]{24}$/.test(x.encryption_iv);
}

function validClient(client: AIClient) {
  return obj(client) && isAIOperationResource(client.id) && label(client.label) && kind(client.kind) &&
    typeof client.active === "boolean" && (client.active ? hash(client.credentialHash) : client.credentialHash === "") &&
    Number.isSafeInteger(client.expiresAt) && client.expiresAt > 0 && client.expiresAt <= 8.64e15 &&
    isAIOperationResource(client.credentialRevision) &&
    Array.isArray(client.grants) && client.grants.length <= maxGrants &&
    client.grants.every(grant => obj(grant) && validAIGrant(grant));
}

async function getPolicy(env: AuthEnv) {
  const tenant = await installationTenant(env), key = settingKey(tenant);
  if (!isAIOperationResource(tenant)) throw fail(503);
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<{value:string}>();
  if (!row) return { raw: "", key, tenant, policy: { revision: "0", emergencyStopped: true, clients: [] } as Policy };
  try {
    if (row.value.length > 300_000) throw Error();
    const policy: Policy = JSON.parse(row.value);
    if (!obj(policy) || !isAIOperationResource(policy.revision) || typeof policy.emergencyStopped !== "boolean" ||
        !Array.isArray(policy.clients) || policy.clients.length > maxClients || !policy.clients.every(validClient) ||
        (policy.reportCredential!==undefined&&policy.reportCredential!==null&&!validReportCredential(policy.reportCredential)) ||
        new Set(policy.clients.map(c => c.id)).size !== policy.clients.length) throw Error();
    return { raw: row.value, key, tenant, policy };
  } catch {
    throw fail(503);
  }
}

export async function loadAISettings(env: SettingsEnv,includeReport=false) {
  const { tenant, policy: { revision, emergencyStopped, clients,reportCredential } } = await getPolicy(env);
  let taskReport:Awaited<ReturnType<typeof readCollectorAITaskReport>>=null;
  if(includeReport&&env.COLLECTOR_AI_TASK_REPORT_ENABLED==="1"){
    // No stored override preserves the existing runtime configuration. An
    // explicit disconnect is sticky and does not fall back to that credential.
    if(reportCredential===undefined)taskReport=await readCollectorAITaskReport(env);
    else if(reportCredential&&hash(env.STORAGE_VAULT_ROOT_KEY)){
      try{
        const entry=await decryptMerchant({...reportScope(tenant,reportCredential.origin,reportCredential.installation),
          encrypted_credentials:reportCredential.encrypted_credentials,encryption_iv:reportCredential.encryption_iv},
          env.STORAGE_VAULT_ROOT_KEY);
        taskReport=await readCollectorAITaskReport({...env,COLLECTOR_AI_TASK_REPORT_INSTALLATION:reportCredential.installation,
          COLLECTOR_AI_TASK_REPORT_TOKEN:entry.token,COLLECTOR_AI_TASK_REPORT_EXPECTED_ORIGIN:reportCredential.origin});
      }catch{/* A missing key, failed decryption, or changed collector must not fall back. */}
    }
  }
  return {
    tenant, revision, emergencyStopped, gatewayConnected: false as const,taskReport,
    reportCredentialSaved:!!reportCredential,
    reportRuntimeAllowed:env.COLLECTOR_AI_TASK_REPORT_ENABLED==="1",
    reportVaultReady:hash(env.STORAGE_VAULT_ROOT_KEY),
    reportDisconnected:reportCredential===null,
    clients: clients.map(({ id, label, kind, active, expiresAt, grants }) => ({
      id, label, kind, active, expiresAt, grants, expired: expiresAt<=Date.now(),
    })),
  };
}

async function passwordProof(env: AuthEnv, actor: StaffSession, password: unknown) {
  if (typeof password !== "string" || !password || password.length > 1024) throw fail(403);
  const rate = await env.DB.prepare(`INSERT INTO system_logs(level,category,message,staff_id)
    SELECT 'info','ai-settings-reauth','AI settings verification',?
    WHERE (SELECT count(*) FROM system_logs WHERE category='ai-settings-reauth' AND staff_id=?
           AND created_at>=datetime('now','-10 minutes'))<8`).bind(actor.staffId,actor.staffId).run();
  if (!rate.success || rate.meta.changes!==1) throw fail(429);
  const row = await env.DB.prepare("SELECT * FROM staff_auth WHERE staff_id=?").bind(actor.staffId)
    .first<{password_hash?:string;password_salt?:string;password_iterations?:number;iterations?:number}>();
  const rounds = row?.password_iterations ?? row?.iterations;
  if (!row?.password_hash || !row.password_salt || typeof rounds !== "number" ||
      !await verifyPassword(password,row.password_hash,row.password_salt,rounds)) throw fail(403);
  return row.password_hash;
}

function expires(now: number, hours: unknown) {
  if (typeof hours !== "number" || !Number.isSafeInteger(hours) || hours<1 || hours>720) throw fail(400);
  return now + hours*3_600_000;
}
const fields = {
  register: ["label","kind","credentialHash","hours","password"],
  rotate: ["id","credentialHash","hours","password"],
  revoke: ["id"],
  grant: ["id","tenant","server","account","operation","mode","password"],
  preset: ["id","tenant","server","account","preset","password"],
  stop: [],
  resume: ["password"],
  report_credential: ["installation","readToken","password"],
  report_disconnect: [],
} as const;
type Command = keyof typeof fields;
const command = (value:unknown): value is Command => typeof value === "string" && Object.hasOwn(fields,value);

/** Bounded policy change evidence from the existing ERP audit table, not task telemetry. */
export async function loadAISettingsAudit(env:AuthEnv){
  const tenant=await installationTenant(env);
  const results=await env.DB.prepare(`SELECT id,actor_staff_id,action,entity_id,created_at,after_json
    FROM erp_audit_logs WHERE module='security' AND entity_type='ai_operations'
    AND CASE WHEN json_valid(after_json)=1 THEN json_extract(after_json,'$.installation') ELSE NULL END=?
    ORDER BY id DESC LIMIT 30`).bind(tenant).all<{
      id:number;actor_staff_id:number;action:string;entity_id:string;created_at:string;after_json:string;
    }>();
  if(!results.success)throw fail(503);
  const receipts=results.results.flatMap(row=>{
    const action=row.action.startsWith("security.ai_operations.")?row.action.slice("security.ai_operations.".length):null;
    if(!command(action)||!isAIOperationResource(row.entity_id)||!Number.isSafeInteger(row.id)||
        !Number.isSafeInteger(row.actor_staff_id)||!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(row.created_at))return [];
    const payload=JSON.parse(row.after_json) as Record<string,unknown>;
    const safeGrants=(list:unknown)=>Array.isArray(list)?list.filter(g=>obj(g)&&validAIGrant(g as AIGrant))
      .slice(0,maxGrants).map(({tenant,server,account,operation,mode}:AIGrant)=>({tenant,server,account,operation,mode})):[];
    return [{id:row.id,operatorId:row.actor_staff_id,subject:row.entity_id,action,at:row.created_at,
      previous:safeGrants(payload.beforeGrants),current:safeGrants(payload.afterGrants)}];
  });
  return receipts;
}

/** Writes scoped policy and a redacted audit receipt atomically. No transport, command or provider can call this. */
export async function changeAISettings(env: SettingsEnv, actor: StaffSession, input: unknown) {
  if (!await platformSettingsOwner(env,actor)) throw fail(403);
  if (!obj(input) || !command(input.op) || typeof input.revision !== "string") throw fail(400);
  const op = input.op, allowed = new Set(["op","revision",...fields[op]]);
  if (Object.keys(input).length !== allowed.size || Object.keys(input).some(key => !allowed.has(key))) throw fail(400);
  const { raw, key, tenant, policy } = await getPolicy(env);
  if (policy.revision !== input.revision) throw fail(409);
  const now = Date.now();
  const audit: Record<string, unknown> = { previousRevision: policy.revision };
  const proof = op==="stop" || op==="revoke" || op==="report_disconnect" ? null : await passwordProof(env,actor,input.password);
  let subject = "emergency-switch";
  if(op==="report_credential"||op==="report_disconnect"){
    subject="collector-task-report";
    if(op==="report_disconnect"){
      if(policy.reportCredential===null)return false;
      policy.reportCredential=null;
    }else{
      if(!installationID(input.installation)||!readToken(input.readToken))throw fail(400);
      const root=env.STORAGE_VAULT_ROOT_KEY,origin=await approvedCollectorAITaskOrigin(env);
      if(!hash(root)||!origin)throw fail(503);
      const envelope=await encryptMerchant({token:input.readToken},root,Object.values(reportScope(tenant,origin,input.installation)));
      policy.reportCredential={origin,installation:input.installation,...envelope};
    }
    audit.reportCredentialSaved=!!policy.reportCredential;
  } else if (op==="stop" || op==="resume") {
    if (policy.emergencyStopped === (op==="stop")) return false;
    audit.previousStopped = policy.emergencyStopped;
    policy.emergencyStopped = op==="stop";
    audit.emergencyStopped = policy.emergencyStopped;
  } else if (op==="register") {
    if (!label(input.label) || !kind(input.kind) || !hash(input.credentialHash) ||
        policy.clients.length>=maxClients || policy.clients.some(c => c.credentialHash===input.credentialHash)) throw fail(400);
    subject = crypto.randomUUID();
    policy.clients.push({ id:subject, label:input.label, kind:input.kind, active:true, expiresAt:expires(now,input.hours),
      credentialHash:input.credentialHash, credentialRevision:crypto.randomUUID(), grants:[] });
    audit.clientKind = input.kind;
  } else {
    const client = policy.clients.find(c => c.id===input.id && c.active);
    if (!client) throw fail(404);
    subject = client.id;
    if (op==="revoke") {
      client.active = false;
      client.credentialHash = "";
      client.credentialRevision = crypto.randomUUID();
    } else if (op==="rotate") {
      if (!hash(input.credentialHash) || policy.clients.some(c => c.credentialHash===input.credentialHash)) throw fail(400);
      client.credentialHash = input.credentialHash;
      client.credentialRevision = crypto.randomUUID();
      client.expiresAt = expires(now,input.hours);
      audit.expiresAt = client.expiresAt;
    } else {
      if (!isAIOperationResource(input.tenant) || !isAIOperationResource(input.server) ||
          !isAIOperationResource(input.account)) throw fail(400);
      const scope = { tenant:input.tenant, server:input.server, account:input.account };
      let changes: AIGrant[];
      if (op==="grant") {
        if (!isAIOperation(input.operation) || !isAIGrantMode(input.mode)) throw fail(400);
        changes = [{...scope,operation:input.operation,mode:input.mode}];
      } else {
        if (typeof input.preset!=="string" || !Object.hasOwn(aiPresets,input.preset)) throw fail(400);
        changes = aiPresets[input.preset as keyof typeof aiPresets].map((operation:AIOperation) =>
          ({...scope,operation,mode:aiOperations[operation].automatic?"automatic":"approval_required"}));
      }
      const same = (a:AIGrant,b:AIGrant)=>a.tenant===b.tenant && a.server===b.server && a.account===b.account && a.operation===b.operation;
      if (op==="preset" && client.grants.some(grant=>changes.some(change=>same(grant,change)))) throw fail(409);
      const before=client.grants.filter(grant=>changes.some(change=>same(grant,change)));
      const next=[...client.grants.filter(grant=>!changes.some(change=>same(grant,change))),...changes];
      if (next.length>maxGrants || !changes.every(validAIGrant)) throw fail(400);
      client.grants=next;
      audit.beforeGrants=before;
      audit.afterGrants=changes;
    }
  }
  policy.revision = crypto.randomUUID();
  audit.revision = policy.revision;
  audit.installation = tenant;
  // Both operations use the existing staff and ERP audit schema. No raw
  // credential/hash, password, customer payload, or provider exception enters audit.
  const rows = await env.DB.batch([
    env.DB.prepare(`INSERT INTO settings(key,value) SELECT ?,?
      WHERE EXISTS (
        SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id
        WHERE s.id=? AND s.role='super_admin' AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1
        AND NOT EXISTS (SELECT 1 FROM enterprise_staff_scopes e WHERE e.staff_id=s.id)
        AND NOT EXISTS (SELECT 1 FROM staff_branch_scopes b WHERE b.staff_id=s.id)
        AND NOT EXISTS (SELECT 1 FROM staff_direct_pop_scopes p WHERE p.staff_id=s.id))
      AND (? IS NULL OR EXISTS(SELECT 1 FROM staff_auth WHERE staff_id=? AND password_hash=?))
      AND COALESCE((SELECT value FROM settings WHERE key=?),'')=?
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')`)
      .bind(key,JSON.stringify(policy),actor.staffId,proof,actor.staffId,proof,key,raw),
    env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json)
      SELECT ?,?,'security','ai_operations',?,?,? WHERE changes()=1`)
      .bind(actor.staffId,"security.ai_operations."+op,subject,"{}",JSON.stringify(audit)),
  ]);
  if (rows.length!==2 || !rows.every(row=>row.success && row.meta.changes===1)) throw fail(409);
  return true;
}
