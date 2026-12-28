import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {aiCommandScope,aiCommandInput,aiCommandFail,aiCommandJson,ensureAiSettings,type AiCommandEnv} from "../lib/ai-command/identity.server";
import {hasPermission} from "../lib/auth.server";
import {cascade} from "../lib/cascade.server";
import {encryptMerchant} from "../lib/payment-merchant-vault.server";

const reason="Release integration has no independently verified coding runner, GitHub repository scope and protected release adapter. No PR, merge or deploy can execute.";
const safeRef=(x:unknown)=>typeof x==="string"&&/^[A-Za-z0-9_.:-]{1,100}$/.test(x);
const safeRepository=(x:unknown):x is string=>typeof x==="string"&&x.length<=180&&/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/.test(x)&&!x.includes("..")&&!x.endsWith(".git");
const safeBranch=(x:unknown):x is string=>typeof x==="string"&&x.length<=150&&/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(x)&&!x.includes("..")&&!x.includes("//")&&!x.endsWith("/")&&!x.endsWith(".")&&!x.split("/").some(s=>s.startsWith(".")||s.endsWith(".lock"));
const revision=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0;
type Connection={repository:string;base_branch:string;enabled:number;verification_state:string;revision:number;updated_at:string};
async function scoped(env:AiCommandEnv,request:Request){
 const s=await aiCommandScope(env,request,"configure");
 if(!hasPermission(s.actor,"ai.command.release")||!(await cascade(env,s.actor)).permission("ai.command.release"))throw aiCommandFail(403,"Release configuration permission required");
 return s;
}
async function metadata(s:Awaited<ReturnType<typeof scoped>>){
 if(!s.installed)return {success:true,available:false,connection:null,drafts:[],reason};
 const connection=await s.db.prepare("SELECT repository,base_branch,enabled,verification_state,revision,updated_at FROM ai_release_connections WHERE tenant_id=?").bind(s.tenant).first<Connection>();
 const stored=!!connection&&!!await s.db.prepare("SELECT 1 FROM ai_release_credentials WHERE tenant_id=? AND connection_revision=? LIMIT 1").bind(s.tenant,connection.revision).first();
 const drafts=(await s.db.prepare("SELECT draft_id,repository,base_branch,status,base_sha,review_head_sha,pr_number,created_at FROM ai_release_drafts WHERE tenant_id=? ORDER BY created_at DESC LIMIT 50").bind(s.tenant).all()).results;
 return {success:true,available:false,connection:connection?{...connection,credential_stored:stored,credential_configured:stored}:null,drafts,reason};
}
export async function loader({context,request}:LoaderFunctionArgs){
 try{return aiCommandJson(await metadata(await scoped(context.cloudflare.env as AiCommandEnv,request)));}
 catch(e){if(e instanceof Response)throw e;return aiCommandFail(503,"Release configuration unavailable");}
}
export async function action({context,request}:ActionFunctionArgs){
 try{
 const env=context.cloudflare.env as AiCommandEnv,body=await aiCommandInput(request),s=await scoped(env,request);
 if(!safeRef(body.request_id)||!revision(body.expected_revision))return aiCommandFail(400,"Valid request ID and expected revision required");
 if(!["configure","credential","revoke"].includes(String(body.operation)))return aiCommandFail(409,"Only safe review configuration is available; external execution is not enabled");
 const allowed=body.operation==="configure"?["operation","request_id","expected_revision","repository","base_branch"]:body.operation==="credential"?["operation","request_id","expected_revision","token"]:["operation","request_id","expected_revision"];
 if(Object.keys(body).some(k=>!allowed.includes(k)))return aiCommandFail(400,"Unexpected configuration field");
 await ensureAiSettings(s);
 const current=await s.db.prepare("SELECT repository,base_branch,revision FROM ai_release_connections WHERE tenant_id=?").bind(s.tenant).first<{repository:string;base_branch:string;revision:number}>();
 if((current?.revision??0)!==body.expected_revision)return aiCommandFail(409,"Configuration changed; refresh and try again");
 const prior=await s.db.prepare("SELECT 1 FROM ai_release_config_events WHERE tenant_id=? AND request_id=?").bind(s.tenant,body.request_id).first();
 if(prior)return aiCommandFail(409,"Request already recorded; refresh current configuration");
 let write:D1PreparedStatement,auditKind:string,nextRevision:number;
 if(body.operation==="configure"){
  if(!safeRepository(body.repository)||!safeBranch(body.base_branch))return aiCommandFail(400,"Use an owner/repository and valid branch name");
  if(current){
   nextRevision=current.revision+1;
   write=s.db.prepare("UPDATE ai_release_connections SET repository=?,base_branch=?,enabled=0,verification_state='UNVERIFIED',revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND revision=?").bind(body.repository,body.base_branch,s.tenant,current.revision);
  }else{
   nextRevision=1;
   write=s.db.prepare("INSERT INTO ai_release_connections(tenant_id,repository,base_branch) VALUES(?,?,?) ON CONFLICT(tenant_id) DO NOTHING").bind(s.tenant,body.repository,body.base_branch);
  }
  auditKind="CONFIGURED";
 }else if(body.operation==="credential"){
  if(!current)return aiCommandFail(409,"Configure a repository first");
  if(typeof body.token!=="string"||body.token.length<12||body.token.length>4096||/\s|[\p{Cc}\p{Cf}]/u.test(body.token))return aiCommandFail(400,"A valid token is required");
  if(!env.AI_VAULT_ROOT_KEY||!/^[a-f0-9]{64}$/i.test(env.AI_VAULT_ROOT_KEY))return aiCommandFail(503,"The installation AI vault has not been provisioned");
  const version=crypto.randomUUID(),envelope=await encryptMerchant({token:body.token},env.AI_VAULT_ROOT_KEY,["ai-release-v1",s.tenant,current.repository,current.base_branch,current.revision,version]);
  nextRevision=current.revision;
  write=s.db.prepare("INSERT INTO ai_release_credentials(tenant_id,credential_version,connection_revision,encrypted_credentials,encryption_iv,key_version,enabled) SELECT tenant_id,?,?,?,?,?,0 FROM ai_release_connections WHERE tenant_id=? AND revision=?").bind(version,current.revision,envelope.encrypted_credentials,envelope.encryption_iv,"v1",s.tenant,current.revision);
  auditKind="CREDENTIAL_STORED";
 }else{
  if(!current)return aiCommandFail(404,"Repository configuration missing");
  nextRevision=current.revision+1;
  write=s.db.prepare("UPDATE ai_release_connections SET enabled=0,verification_state='REVOKED',revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND revision=?").bind(s.tenant,current.revision);
  auditKind="CREDENTIAL_REVOKED";
 }
 // An audit insert always follows the guarded mutation. A zero-row write
 // aborts the entire D1 batch; there is no successful stale credential save.
 const audit=s.db.prepare("INSERT INTO ai_release_config_events(tenant_id,request_id,actor_ref,event_kind,revision) VALUES(CASE WHEN changes()=1 THEN ? ELSE NULL END,?,?,?,?)").bind(s.tenant,body.request_id,"staff:"+s.actor.staffId,auditKind,nextRevision);
 const result=await s.db.batch([write,audit]);
 if(result.some(r=>!r.success))return aiCommandFail(409,"Release configuration not saved");
 return aiCommandJson(await metadata(s));
 }catch(e){if(e instanceof Response)throw e;return aiCommandFail(409,"Release configuration could not be saved; refresh first");}
}
