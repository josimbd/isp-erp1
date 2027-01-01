import { aiCommandScope, aiCommandJson, aiCommandInput } from "./identity.server";
import {builtinGuides,type BuiltinGuide} from "./builtin-guides";

export type LocalScope = Awaited<ReturnType<typeof aiCommandScope>>;
export const localJson = aiCommandJson;
export const readLocalJson = (request:Request) => aiCommandInput(request,32768);
export function localError(status: number, error: string): never { throw localJson({success:false,error},status); }
export function localFailure(error: unknown) { return error instanceof Response ? error : localJson({success:false,error:"AI workspace unavailable."},503); }
export async function digest(value: unknown) { return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(value))))).map(n=>n.toString(16).padStart(2,"0")).join(""); }
function required(value: unknown, max: number) { if(typeof value!=="string" || !value.trim() || value.length>max) return localError(400,"Invalid or missing field."); return value.trim(); }
function identifier(value: unknown) { const id=required(value,128); if(!/^[A-Za-z0-9_-]+$/.test(id)) localError(400,"Invalid identifier."); return id; }
function normalize(value:string) { return value.normalize("NFKC").trim().toLocaleLowerCase("en-US").replace(/[\s\p{P}]+/gu," ").trim(); }
export function hasExactRuleMatch(message:string, rule:{title_bn:string;title_en:string;category:string}) {
  const query=normalize(message); return Boolean(query) && [rule.title_bn,rule.title_en].some(title=>normalize(title)===query);
}
type Rule={kind?:"QA"|"POLICY";enabled?:number;knowledge_revision?:number;solution_id:string;version:number;origin:string;scope_kind:string;scope_ref:string|null;category:string;hardware_profile_ref:string|null;title_bn:string;title_en:string;guidance_bn:string;guidance_en:string;content_digest:string;status:string;approved_by:string|null;approved_at:string|null;created_at:string};
const ruleColumns="solution_id,version,origin,scope_kind,scope_ref,category,hardware_profile_ref,title_bn,title_en,guidance_bn,guidance_en,content_digest,status,approved_by,approved_at,created_at";
const noMatch={bn:"অনুমোদিত স্থানীয় নির্দেশনায় এই প্রশ্নের নির্ভরযোগ্য উত্তর পাওয়া যায়নি। সঠিক শিরোনাম দিয়ে চেষ্টা করুন অথবা অনুমোদিত প্রশাসকের সহায়তা নিন। কোনো পরিবর্তন করা হয়নি।",en:"No reliable answer was found in approved local guidance. Try an exact guidance title or ask an authorized administrator. No changes were made."};

async function placement(scope:LocalScope) {
  const rows=(await scope.db.prepare("SELECT DISTINCT branch_id,pop_id FROM enterprise_staff_scopes WHERE staff_id=? ORDER BY branch_id,pop_id").bind(scope.actor.staffId).all<{branch_id:number|null;pop_id:number|null}>()).results;
  return {rows,owner:scope.canConfigure && rows.length===0};
}
// The ON/OFF switch exists once the additive training migration is installed.
async function knowledgeReady(db:D1Database) {
  // Time Travel can restore a schema without this table. Do not cache a positive result.
  return !!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ai_training_knowledge'").bind().first();
}
async function visibleRules(scope:LocalScope,includeDrafts=false,includeOff=false,withKnowledge=false,requireKnowledge=false) {
  const place=await placement(scope),switched=await knowledgeReady(scope.db);
  if(requireKnowledge&&!switched) localError(503,"AI training migration required.");
  const joined=switched&&withKnowledge;
  const columns=joined?ruleColumns.split(",").map(column=>"s."+column).join(",")+",COALESCE(k.kind,'QA') AS kind,COALESCE(k.enabled,1) AS enabled,COALESCE(k.revision,0) AS knowledge_revision":ruleColumns;
  const join=joined?" LEFT JOIN ai_training_knowledge k ON k.tenant_id=s.tenant_id AND k.solution_id=s.solution_id":"";
  // The tenant-specific DB is resolved by the identity gate. Only explicit
  // local approved rules are eligible: global import/revocation is separate.
  return (await scope.db.prepare(`SELECT ${columns} FROM ai_learned_solutions s${join} WHERE s.tenant_id=? AND s.origin='TENANT' AND
  (?=1 OR (status='APPROVED' AND (scope_kind='TENANT'
  OR (scope_kind='BRANCH' AND EXISTS(SELECT 1 FROM enterprise_staff_scopes e WHERE e.staff_id=? AND e.pop_id IS NULL AND CAST(e.branch_id AS TEXT)=s.scope_ref))
  OR (scope_kind='POP' AND EXISTS(SELECT 1 FROM enterprise_staff_scopes e JOIN pops p ON CAST(p.id AS TEXT)=s.scope_ref WHERE e.staff_id=? AND (e.pop_id=p.id OR (e.pop_id IS NULL AND e.branch_id=p.branch_id)))))))
  AND (?=1 OR status='APPROVED')${switched?" AND (?=1 OR NOT EXISTS(SELECT 1 FROM ai_training_knowledge k WHERE k.tenant_id=s.tenant_id AND k.solution_id=s.solution_id AND k.enabled=0))":""} ORDER BY s.solution_id,s.version DESC LIMIT 501`)
    .bind(scope.tenant,place.owner?1:0,scope.actor.staffId,scope.actor.staffId,includeDrafts&&place.owner?1:0,...(switched?[includeOff&&place.owner?1:0]:[])).all<Rule>()).results;
}
function result(requestId:string, lang:"bn"|"en",rule?:Rule,builtin?:BuiltinGuide) {
  const guidance=rule??builtin;
  return {success:true,answer:guidance?(lang==="bn"?guidance.guidance_bn:guidance.guidance_en):noMatch[lang],matched:!!guidance,source:rule?"LOCAL_APPROVED_MEMORY":builtin?"LOCAL_BUILTIN_GUIDE":"LOCAL_NO_MATCH",request_id:requestId,cost_usd_micros:0};
}
export async function runLocalChat(scope:LocalScope,body:Record<string,unknown>) {
  const message=required(body.message,4000),requestId=identifier(body.request_id);
  if(body.language!=="bn"&&body.language!=="en") localError(400,"Invalid language.");
  const lang=body.language as "bn"|"en", actor=String(scope.actor.staffId);
  const place=await placement(scope);
  const scopeDigest=await digest([scope.tenant,actor,place.rows,place.owner]);
  const inputDigest=await digest([scope.tenant,requestId,actor,message,lang]);
  const existing=()=>scope.db.prepare(`SELECT r.actor_ref,r.scope_digest,r.input_digest,r.state,l.evidence_ref,l.reason_code FROM ai_execution_requests r
   LEFT JOIN ai_execution_logs l ON l.tenant_id=r.tenant_id AND l.request_id=r.request_id AND l.event_type='RESULT'
   WHERE r.tenant_id=? AND r.request_id=?`).bind(scope.tenant,requestId).first<{actor_ref:string;scope_digest:string;input_digest:string;state:string;evidence_ref:string|null;reason_code:string|null}>();
  async function replay(row:NonNullable<Awaited<ReturnType<typeof existing>>>) {
    if(row.actor_ref!==actor||row.scope_digest!==scopeDigest||row.input_digest!==inputDigest||row.state!=="SUCCEEDED") localError(409,"Request ID conflict.");
    if(row.reason_code==="NO_APPROVED_MATCH") return result(requestId,lang);
    if(row.reason_code==="BUILTIN_GUIDE_MATCH"){const builtin=builtinGuides.find(g=>row.evidence_ref==="builtin:"+g.id+":"+g.version);if(!builtin)return localError(409,"Previous guidance is no longer available.");return result(requestId,lang,undefined,builtin);}
    if(row.reason_code!=="APPROVED_RULE_MATCH") localError(409,"Request result unavailable.");
    const rule=(await visibleRules(scope)).find(r=>r.status==="APPROVED"&&row.evidence_ref===r.solution_id+":"+r.version);
    if(!rule) return localError(409,"Previous guidance is no longer available.");
    return result(requestId,lang,rule);
  }
  const previous=await existing();if(previous)return replay(previous);
  const visible=await visibleRules(scope);
  const candidates=visible.length>500?[]:visible.filter(r=>r.status==="APPROVED"&&hasExactRuleMatch(message,r));
  // Multiple matching rules may disagree. Never guess.
  const rule=candidates.length===1?candidates[0]:undefined;
  const builtins=candidates.length===0&&visible.length<=500?builtinGuides.filter(g=>[g.title_en,g.title_bn].some(title=>normalize(title)===normalize(message))):[];
  const builtin=builtins.length===1?builtins[0]:undefined;
  const reason=rule?"APPROVED_RULE_MATCH":builtin?"BUILTIN_GUIDE_MATCH":"NO_APPROVED_MATCH";
  try {
    const changes=await scope.db.batch([
      scope.db.prepare(`INSERT INTO ai_execution_requests(tenant_id,request_id,actor_ref,scope_digest,input_digest,task_kind,control_level,state,config_revision) SELECT ?,?,?,?,?,'READ_DIAGNOSTIC',?,'SUCCEEDED',? WHERE EXISTS(SELECT 1 FROM ai_command_settings WHERE tenant_id=? AND enabled=1 AND revision=?)`).bind(scope.tenant,requestId,actor,scopeDigest,inputDigest,scope.settings.control_level,scope.settings.revision,scope.tenant,scope.settings.revision),
      scope.db.prepare(`INSERT INTO ai_execution_logs(tenant_id,request_id,event_no,event_type,status,reason_code,root_cause_bn,root_cause_en,cost_usd_micros,cost_evidence,evidence_ref) SELECT ?,?,1,'RESULT','SUCCEEDED',?,?,?,0,'LOCAL_ZERO_EXTERNAL_COST',? WHERE EXISTS(SELECT 1 FROM ai_execution_requests WHERE tenant_id=? AND request_id=?)`).bind(scope.tenant,requestId,reason,rule?"অনুমোদিত স্থানীয় নির্দেশনা পাওয়া গেছে":builtin?"প্রাথমিক নিরাপদ নির্দেশনা পাওয়া গেছে":"নির্ভরযোগ্য মিল পাওয়া যায়নি",rule?"Approved local guidance matched":builtin?"Built-in safe guidance matched":"No reliable match",rule?rule.solution_id+":"+rule.version:builtin?"builtin:"+builtin.id+":"+builtin.version:null,scope.tenant,requestId)
    ]);
    if(changes.some(c=>c.meta.changes!==1))localError(409,"AI settings changed; try again.");
  } catch(error) { const race=await existing(); if(race)return replay(race); throw error; }
  // Re-read authorization and status to avoid serving a concurrently retired answer.
  return replay((await existing())!);
}
export async function readLocalHistory(scope:LocalScope) {
  // Only owner's tenant-wide access or caller's own history. No input digest,
  // actor identifiers, scope identifiers or content from the original prompt.
  const place=await placement(scope);
  const historyScope=await digest([scope.tenant,String(scope.actor.staffId),place.rows,place.owner]);
  return (await scope.db.prepare(`SELECT l.request_id,l.event_no,l.event_type,l.status,l.reason_code,l.root_cause_bn,l.root_cause_en,l.suggestion_bn,l.suggestion_en,l.cost_usd_micros,l.cost_evidence,l.created_at
    FROM ai_execution_logs l JOIN ai_execution_requests r ON r.tenant_id=l.tenant_id AND r.request_id=l.request_id
    WHERE l.tenant_id=? AND (?=1 OR (r.actor_ref=? AND r.scope_digest=?)) ORDER BY l.created_at DESC,l.request_id,l.event_no DESC LIMIT 200`)
    .bind(scope.tenant,place.owner?1:0,String(scope.actor.staffId),historyScope).all()).results;
}
type Knowledge={solution_id:string;kind:"QA"|"POLICY";enabled:number;revision:number};
export async function readLocalMemory(scope:LocalScope,requireTraining=false) {
  return visibleRules(scope,true,requireTraining,requireTraining,requireTraining);
}
export async function requireTrainingSchema(scope:LocalScope) {
  if(!await knowledgeReady(scope.db)) localError(503,"AI training migration required.");
}
export async function toggleLocalMemory(scope:LocalScope,body:Record<string,unknown>) {
  if(!(await placement(scope)).owner) localError(403,"Owner permission required.");
  if(!await knowledgeReady(scope.db)) localError(503,"AI training migration required.");
  const id=identifier(body.solution_id),revision=body.revision,enabled=body.enabled;
  if(typeof enabled!=="boolean"||!Number.isSafeInteger(revision)||Number(revision)<0) localError(400,"Invalid switch or revision.");
  if(!await scope.db.prepare("SELECT 1 FROM ai_learned_solutions WHERE tenant_id=? AND solution_id=? AND origin='TENANT' LIMIT 1").bind(scope.tenant,id).first()) localError(404,"Knowledge entry not found.");
  const actor=String(scope.actor.staffId),value=enabled?1:0;
  // Optimistic revision: a stale screen can never overwrite a newer switch.
  const write=revision===0
    ?scope.db.prepare("INSERT OR IGNORE INTO ai_training_knowledge(tenant_id,solution_id,enabled,revision,updated_by) VALUES(?,?,?,1,?)").bind(scope.tenant,id,value,actor)
    :scope.db.prepare("UPDATE ai_training_knowledge SET enabled=?,revision=revision+1,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND solution_id=? AND revision=?").bind(value,actor,scope.tenant,id,Number(revision));
  const [saved]=await scope.db.batch([write,
    scope.db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'ai.knowledge.toggle','ai','ai_training_knowledge',?,? WHERE changes()=1").bind(scope.actor.staffId,id,JSON.stringify({enabled}))]);
  if(saved.meta.changes!==1) localError(409,"Knowledge switch changed. Reload and try again.");
  return scope.db.prepare("SELECT solution_id,kind,enabled,revision FROM ai_training_knowledge WHERE tenant_id=? AND solution_id=?").bind(scope.tenant,id).first<Knowledge>();
}

export async function draftLocalMemory(scope:LocalScope,body:Record<string,unknown>) {
  if(!(await placement(scope)).owner) localError(403,"Owner permission required.");
  const kind=body.kind;
  if(kind!==undefined&&kind!=="QA"&&kind!=="POLICY") localError(400,"Invalid knowledge kind.");
  if(kind!==undefined&&!await knowledgeReady(scope.db)) localError(503,"AI training migration required.");
  const id=body.solution_id===undefined?crypto.randomUUID():identifier(body.solution_id);
  const scopeKind=body.scope_kind;if(scopeKind!=="TENANT"&&scopeKind!=="BRANCH"&&scopeKind!=="POP") localError(400,"Invalid scope.");
  const scopeRef=scopeKind==="TENANT"?null:required(body.scope_ref,30);
  if(scopeRef!==null&&(!/^\d+$/.test(scopeRef)||!await scope.db.prepare(scopeKind==="BRANCH"?"SELECT 1 FROM branches WHERE CAST(id AS TEXT)=?":"SELECT 1 FROM pops WHERE CAST(id AS TEXT)=?").bind(scopeRef).first())) localError(400,"Invalid scope reference.");
  const category=required(body.category,120),titleBn=required(body.title_bn,240),titleEn=required(body.title_en,240);
  const guidanceBn=required(body.guidance_bn,4000),guidanceEn=required(body.guidance_en,4000);
  const contentDigest=await digest([scope.tenant,id,scopeKind,scopeRef,category,titleBn,titleEn,guidanceBn,guidanceEn]);
  const previous=await scope.db.prepare("SELECT MAX(version) AS version FROM ai_learned_solutions WHERE tenant_id=? AND solution_id=?").bind(scope.tenant,id).first<{version:number|null}>();
  const version=(previous?.version??0)+1;
  const draftWrite=scope.db.prepare(`INSERT INTO ai_learned_solutions(tenant_id,solution_id,version,origin,category,scope_kind,scope_ref,title_bn,title_en,guidance_bn,guidance_en,content_digest,status) VALUES(?,?,?,'TENANT',?,?,?,?,?,?,?,?,'DRAFT')`).bind(scope.tenant,id,version,category,scopeKind,scopeRef,titleBn,titleEn,guidanceBn,guidanceEn,contentDigest);
  if(kind===undefined)await draftWrite.run();
  else await scope.db.batch([draftWrite,scope.db.prepare(`INSERT INTO ai_training_knowledge(tenant_id,solution_id,kind,updated_by) VALUES(?,?,?,?)
      ON CONFLICT(tenant_id,solution_id) DO UPDATE SET kind=excluded.kind,revision=revision+1,updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP WHERE kind<>excluded.kind`).bind(scope.tenant,id,kind,String(scope.actor.staffId))]);
  return scope.db.prepare(`SELECT ${ruleColumns} FROM ai_learned_solutions WHERE tenant_id=? AND solution_id=? AND version=? AND origin='TENANT'`).bind(scope.tenant,id,Number(version)).first<Rule>();
}
export async function approveLocalMemory(scope:LocalScope,body:Record<string,unknown>) {
  if(!(await placement(scope)).owner) localError(403,"Owner permission required.");
  const id=identifier(body.solution_id),version=body.version,hash=required(body.content_digest,64);
  if(!Number.isSafeInteger(version)||Number(version)<1||!/^[0-9a-f]{64}$/.test(hash))localError(400,"Invalid version or digest.");
  // Exact immutable reviewed draft. Old versions are retired only if the new
  // version was successfully approved inside this same D1 atomic batch.
  const actor=String(scope.actor.staffId);
  const draft=await scope.db.prepare(`SELECT ${ruleColumns} FROM ai_learned_solutions WHERE tenant_id=? AND solution_id=? AND version=? AND origin='TENANT' AND status='DRAFT' AND content_digest=? AND NOT EXISTS(SELECT 1 FROM ai_learned_solutions later WHERE later.tenant_id=? AND later.solution_id=? AND later.version>? AND later.status='APPROVED')`).bind(scope.tenant,id,Number(version),hash,scope.tenant,id,Number(version)).first<Rule>();
  if(!draft)return localError(409,"Reviewed draft is not available.");
  const updates=await scope.db.batch([
    scope.db.prepare(`UPDATE ai_learned_solutions SET status='APPROVED',approved_by=?,approved_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND solution_id=? AND version=? AND origin='TENANT' AND status='DRAFT' AND content_digest=? AND NOT EXISTS(SELECT 1 FROM ai_learned_solutions later WHERE later.tenant_id=? AND later.solution_id=? AND later.version>? AND later.status='APPROVED')`).bind(actor,scope.tenant,id,Number(version),hash,scope.tenant,id,Number(version)),
    scope.db.prepare(`UPDATE ai_learned_solutions SET status='RETIRED' WHERE tenant_id=? AND solution_id=? AND version<? AND status='APPROVED' AND origin='TENANT' AND EXISTS(SELECT 1 FROM ai_learned_solutions approved WHERE approved.tenant_id=? AND approved.solution_id=? AND approved.version=? AND approved.status='APPROVED' AND approved.content_digest=?)`).bind(scope.tenant,id,Number(version),scope.tenant,id,Number(version),hash)
  ]);
  if(updates[0].meta.changes!==1)return localError(409,"Draft approval changed concurrently.");
  return scope.db.prepare(`SELECT ${ruleColumns} FROM ai_learned_solutions WHERE tenant_id=? AND solution_id=? AND version=? AND origin='TENANT'`).bind(scope.tenant,id,Number(version)).first<Rule>();
}
