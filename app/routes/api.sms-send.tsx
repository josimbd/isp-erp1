import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, verifyPassword, readSessionToken, digestHex, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { listActionGranted, listForStaff, readListLayout } from "../lib/list-layout.server";
import { mergeTable, tableSettings, readListPolicyGuard } from "../lib/ui-table.server";
import { allowsLegacySmsInstallation, getSmsConfig, isSmsModuleEnabled, normalizeSmsBangladeshMobile, sendSms, resolveCustomerSmsMessage, SMS_GATEWAY_PRESETS, type SmsGatewayProvider } from "../lib/sms";
import { resolveSmsVaultContext, SCHEDULED_SMS_ACTOR_PERMISSION_SQL, readSmsGatewayRevision, replaceSmsGatewayCredentials, revealSmsGatewayCredentials, saveSmsGatewayCredentials, sendSmsViaVault, smsGatewayConfigured, type SmsVaultContext, type SmsGatewayCredentials } from "../lib/sms-vault.server";
import {retentionAccess,retentionPreview} from "../lib/customer-retention.server";

const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const phoneNumber=normalizeSmsBangladeshMobile;
// Browser-generated and derived request identifiers must use one canonical
// lowercase representation. Do not derive different bulk IDs from case aliases.
const smsRequestIdPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$(?![\s\S])/;
async function authorized(input:LoaderFunctionArgs|ActionFunctionArgs,id:number,batch=false){
  const env=input.context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,input.request);
  if(!actor)throw json({success:false,error:"Authentication required."},401);
  if(!hasPermission(actor,"customers.view"))throw json({success:false,error:"Customer view permission required."},403);
  // Legacy contacts, settings and receipts are installation-scoped. Apply the
  // same fence to the composer and every send, including the legacy path.
  if(!allowsLegacySmsInstallation(env))throw json({success:false,error:"Isolated installation required."},403);
  if(!await isSmsModuleEnabled(env.DB))throw json({success:false,skipped:true,error:"SMS module is disabled."},403);
  const admin=actor.role==="admin"||actor.role==="super_admin",scope=admin?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL,args=admin?[]:[actor.staffId];
  const customer=await env.DB.prepare(`SELECT c.id,c.name,c.client_code,c.phone,c.mobile_number FROM customers c WHERE c.id=? AND c.archived_at IS NULL${scope}`).bind(id,...args).first<Record<string,any>>();
  if(!customer)throw json({success:false,error:"Customer unavailable."},404);
  const storedPhone=String(customer.phone||customer.mobile_number||"");
  // Capture the published list policy before evaluating its action grants.
  // The individual claim compares the same snapshot within its SQL mutation.
  const listPolicy=input.request.method==="POST"?await readListPolicyGuard(env.DB):null;
  for(const list of ["clients","billing"] as const){
    const layout=await mergeTable(env.DB,list,await readListLayout(env.DB,list),await tableSettings(env.DB,list));
    if(!listActionGranted(actor,layout,"message"))throw json({success:false,error:"Message action permission required."},403);
    // Selected-client SMS has its own published grant. A bulk request must
    // satisfy it as well as the row-message grant in both canonical lists.
    if(batch&&!listActionGranted(actor,layout,"sms"))throw json({success:false,error:"Selected SMS action permission required."},403);
    await listForStaff(env.DB,actor,list,[customer],layout);
  }
  const phone=phoneNumber(customer.phone||customer.mobile_number),config=await getSmsConfig(env.DB);
  let gatewayReady=false;try{gatewayReady=Boolean(config?.apiUrl&&new URL(config.apiUrl).protocol==="https:");}catch{/* Invalid gateway stays unavailable. */}
  return {db:env.DB,actor,customer,phone,storedPhone,scope,args,gatewayReady,listPolicy,canSend:hasPermission(actor,"billing.create_invoice")};
}
export async function loader(input:LoaderFunctionArgs){
  const raw=new URL(input.request.url).searchParams.get("customer_id")||"",id=Number(raw);
  if(!/^[1-9]\d*$/.test(raw)||!Number.isSafeInteger(id))return json({success:false,error:"Valid customer required."},400);
  try{const a=await authorized(input,id);return json({success:true,customer_id:id,name:a.customer.name,client_code:a.customer.client_code,phone:a.phone,can_send:a.canSend,gateway_ready:a.gatewayReady});}
  catch(error){if(error instanceof Response)return error;throw error;}
}
export async function action(input:ActionFunctionArgs){
  if(input.request.method!=="POST")return json({success:false,error:"Method not allowed."},405);
  if(!isSameOrigin(input.request))return json({success:false,error:"Invalid request origin."},403);
  if(!(input.request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))return json({success:false,error:"JSON request required."},415);
  const raw=await input.request.text();if(raw.length>10000)return json({success:false,error:"Message is too long."},413);
  let body:Record<string,unknown>;try{body=JSON.parse(raw);}catch{return json({success:false,error:"Malformed JSON."},400);}
  if(!body||typeof body!=="object"||Array.isArray(body))return json({success:false,error:"Invalid request."},400);

  const mode=String(body.action??new URL(input.request.url).searchParams.get("action")??"individual");
  if(mode==="reveal"||mode==="save"||mode==="revision"||mode==="replace"||mode==="test"||mode==="bulk"||mode==="scheduled"||mode==="individual"&&("provider" in body||"template" in body)){
    try{return await suiteAction(input,body,mode);}
    catch(error){if(error instanceof Response)return error;return json({success:false,error:"SMS operation unavailable."},503);}
  }
  if(mode!=="individual")return json({success:false,error:"Unsupported SMS action."},400);
  return sendIndividual(input,body);
}

type BulkSmsReview={staffId:Awaited<ReturnType<typeof authorized>>["actor"]["staffId"];phone:string;storedPhone:string;message:string};
function bulkSmsReviewMatches(review:BulkSmsReview,current:BulkSmsReview):boolean{
  return review.staffId===current.staffId&&review.phone===current.phone&&review.storedPhone===current.storedPhone&&review.message===current.message;
}

type SelectedVault={ctx:SmsVaultContext;provider:SmsGatewayProvider};
type SmsSuiteEnv=AuthEnv & {SMS_VAULT_ROOT_KEY?:string;SMS_APPROVED_ENDPOINTS_JSON?:string;SMS_VAULT_LIVE_ENABLED?:string;SMS_VAULT_REPLACEMENT_ENABLED?:string};
function providerSelection(env:SmsSuiteEnv,raw:unknown):SelectedVault{
  // Legacy customer and settings tables are installation-scoped. Do not
  // enable new secret access or dispatch in a shared/managed database.
  if(!allowsLegacySmsInstallation(env))
    throw json({success:false,error:"Isolated installation required."},403);
  if(typeof raw!=="string"||!Object.prototype.hasOwnProperty.call(SMS_GATEWAY_PRESETS,raw))
    throw json({success:false,error:"Select a valid gateway."},400);
  const selected=resolveSmsVaultContext(env);
  if(selected.status==="isolated_required")throw json({success:false,error:"Isolated installation required."},403);
  if(selected.status==="vault_unavailable")throw json({success:false,error:"SMS vault unavailable."},503);
  if(selected.status!=="ready")throw json({success:false,error:"Gateway configuration unavailable."},503);
  return {ctx:selected.ctx,provider:raw as SmsGatewayProvider};
}

async function bulkChildRequestId(batchId:string,id:number):Promise<string>{
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(batchId+":"+id))),v=>v.toString(16).padStart(2,"0")).join("");
  return digest.slice(0,8)+"-"+digest.slice(8,12)+"-"+digest.slice(12,16)+"-"+digest.slice(16,20)+"-"+digest.slice(20,32);
}

// D1-authoritative session revocation must be checked in the same mutation
// as the SMS receipt. Legacy KV remains separately rechecked by getStaffSession;
// it cannot provide a cross-store atomic guarantee. Never switch stores on error.
type SmsSessionClaimGuard={condition:string;values:readonly string[]};
async function smsSessionClaimGuard(env:AuthEnv,request:Request):Promise<SmsSessionClaimGuard>{
  if(!env.STAFF_SESSION_D1_MODE||env.STAFF_SESSION_D1_MODE==="kv")return {condition:"1=1",values:[]};
  if(env.STAFF_SESSION_D1_MODE!=="authoritative"||!allowsLegacySmsInstallation(env))
    throw Error("SMS session authority unavailable");
  const token=readSessionToken(request);
  if(!token)throw Error("SMS session proof unavailable");
  const digest=await digestHex(token);
  if(!/^[a-f0-9]{64}$/.test(digest))throw Error("SMS session proof unavailable");
  // Reuse the existing vault's conservative SQLite expiry check and its
  // installation identity. The staff alias and account-control alias are
  // those of the surrounding permission predicate, not caller input.
  return {condition:"EXISTS(SELECT 1 FROM staff_auth_session_records r WHERE r.tenant_id=? AND r.session_digest=? AND r.staff_id=s.id AND r.revoked_at_ms IS NULL AND r.created_at_ms>COALESCE(a.revoked_after_ms,0) AND r.expires_at_ms>CAST(strftime('%s','now') AS INTEGER)*1000+999)",values:["owner_standalone",digest]};
}

// A bulk request is a one-shot admission, not permission to resume a partially
// dispatched batch. The candidate scheduling migration must exist on this same
// isolated DB before release: missing schema fails closed, never bypasses the
// scheduled reservation namespace. Use the existing durable audit store and never log message
// text or recipient phone numbers. Each customer still requires its own claim.
async function claimCustomerSmsBatch(db:D1Database,staffId:number,batchId:string,childIds:readonly string[],listPolicy:Awaited<ReturnType<typeof readListPolicyGuard>>,staffRole:string,sessionGuard:SmsSessionClaimGuard):Promise<"claimed"|"conflict"|"unknown">{
  if(!Number.isSafeInteger(staffId)||staffId<1||!smsRequestIdPattern.test(batchId)||
    childIds.length<1||childIds.length>5||new Set(childIds).size!==childIds.length||childIds.includes(batchId)||
    childIds.some(id=>!smsRequestIdPattern.test(id)))return "unknown";
  const path="lower(json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.request_id'))";
  const audit=JSON.stringify({action:"customer_sms_bulk",request_id:batchId,recipient_count:childIds.length,child_request_ids:[...childIds],status:"claimed"});
  try{
    const receipt=await db.prepare(`INSERT INTO system_logs(level,category,message,staff_id)
      SELECT 'info','sms-bulk',?,?
      WHERE EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')
      AND NOT EXISTS(SELECT 1 FROM system_logs WHERE category IN ('sms','sms-bulk') AND ${path} IN (?,${childIds.map(()=>"?").join(",")}))
      AND NOT EXISTS(SELECT 1 FROM system_logs reserved, json_each(CASE WHEN json_valid(reserved.message) THEN reserved.message ELSE '{}' END,'$.child_request_ids') child WHERE reserved.category='sms-bulk' AND lower(child.value) IN (?,${childIds.map(()=>"?").join(",")}))
      AND NOT EXISTS(SELECT 1 FROM scheduled_custom_sms scheduled WHERE scheduled.tenant_id='owner_standalone' AND scheduled.request_id COLLATE NOCASE IN (?,${childIds.map(()=>"?").join(",")}))
      AND (SELECT COUNT(*) FROM system_logs WHERE category='sms-bulk' AND staff_id=? AND created_at>=datetime('now','-1 minute'))<30
      AND (${listPolicy.condition})
      AND EXISTS(SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id
        WHERE s.id=? AND s.role=? AND s.is_active=1 AND COALESCE(a.login_enabled,1)=1
        AND ${SCHEDULED_SMS_ACTOR_PERMISSION_SQL} AND (${sessionGuard.condition}))`)
      .bind(audit,staffId,batchId,...childIds,batchId,...childIds,batchId,...childIds,staffId,...listPolicy.values,staffId,staffRole,...sessionGuard.values).run();
    if(receipt?.success!==true||!Number.isInteger(receipt.meta?.changes)||![0,1].includes(receipt.meta.changes))return "unknown";
    if(receipt.meta.changes===0)return "conflict";
    return Number.isSafeInteger(receipt.meta.last_row_id)&&receipt.meta.last_row_id>0?"claimed":"unknown";
  }catch{return "unknown";}
}

async function suiteAction(input:ActionFunctionArgs,body:Record<string,unknown>,mode:string):Promise<Response>{
  const env=input.context.cloudflare.env as SmsSuiteEnv;
  const actor=await getStaffSession(env,input.request);
  if(!actor)return json({success:false,error:"Authentication required."},401);
  if(!allowsLegacySmsInstallation(env))
    return json({success:false,error:"Isolated installation required."},403);
  if(!await isSmsModuleEnabled(env.DB))return json({success:false,skipped:true,error:"SMS module is disabled."},403);
  const admin=(actor.role==="admin"||actor.role==="super_admin")&&hasPermission(actor,"roles.manage");
  if(mode==="reveal"||mode==="save"||mode==="revision"||mode==="replace"){
    if(!admin)return json({success:false,error:"Administrator permission required."},403);
    // Candidate-only replacement flow; never enable it through request data or the send switch.
    if((mode==="revision"||mode==="replace")&&env.SMS_VAULT_REPLACEMENT_ENABLED!=="1")
      return json({success:false,error:"Gateway replacement is not enabled."},503);
    const selected=providerSelection(env,body.provider);
    const password=body.password;
    if(typeof password!=="string"||!password.length||password.length>1024)return json({success:false,error:"Current password required."},400);
    // Atomic admission prevents parallel password attempts bypassing the limit.
    const claim=await env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','sms-reauth',?,? WHERE (SELECT COUNT(*) FROM system_logs WHERE category='sms-reauth' AND staff_id=? AND created_at>=datetime('now','-10 minutes'))<5")
      .bind(JSON.stringify({action:mode+"_attempt",provider:selected.provider}),actor.staffId,actor.staffId).run();
    if(claim.success!==true||!Number.isInteger(claim.meta?.changes)||![0,1].includes(claim.meta.changes))
      return json({success:false,error:"SMS re-authentication admission unavailable."},503);
    if(claim.meta.changes===0)return json({success:false,error:"Too many re-authentication attempts."},429);
    const readAuthSnapshot=()=>env.DB.prepare("SELECT a.* FROM staff_auth a JOIN staff s ON s.id=a.staff_id WHERE a.staff_id=? AND s.is_active=1").bind(actor.staffId).first<Record<string,unknown>>();
    const row=await readAuthSnapshot();
    const iterations=row?.password_iterations??row?.iterations;
    if(!row||typeof row.password_hash!=="string"||typeof row.password_salt!=="string"||typeof iterations!=="number"||
      !await verifyPassword(password,row.password_hash,row.password_salt,iterations))
      return json({success:false,error:"Re-authentication failed."},403);
    const stillAuthorized=async()=>{
      const current=await getStaffSession(env,input.request);
      if(!current||current.staffId!==actor.staffId||(current.role!=="admin"&&current.role!=="super_admin")||
        !hasPermission(current,"roles.manage")||!allowsLegacySmsInstallation(env)||!await isSmsModuleEnabled(env.DB))return false;
      // The password verified above must still be the current credential after
      // asynchronous session, vault or encryption work. Do not re-use a proof
      // for a superseded password, even if the session has not been revoked yet.
      const fresh=await readAuthSnapshot();
      return !!fresh&&fresh.password_hash===row.password_hash&&fresh.password_salt===row.password_salt&&
        (fresh.password_iterations??fresh.iterations)===iterations;
    };
    if(!await stillAuthorized())return json({success:false,error:"Authorization changed."},403);
    if(mode==="save"||mode==="replace"||mode==="revision"){
      const candidate=body.credentials;
      const revision=body.expectedRevision;
      // Never accept a raw stored value; create-only save cannot overwrite.
      if("expectedValue" in body||
        (mode==="save"&&"expectedRevision" in body)||
        (mode==="revision"&&("credentials" in body||"expectedRevision" in body)))
        return json({success:false,error:"Invalid gateway revision request."},400);
      if(mode!=="revision"&&(!candidate||typeof candidate!=="object"||Array.isArray(candidate)))
        return json({success:false,error:"New gateway credentials required."},400);
      if(mode==="replace"&&(typeof revision!=="string"||!/^[a-f0-9]{64}$/.test(revision)||revision.length!==64))
        return json({success:false,error:"Valid gateway revision required."},400);
      // New vault operations require the D1-authoritative session. Preserve
      // existing KV login and reveal behavior; never silently switch authority.
      const token=readSessionToken(input.request);
      if(env.STAFF_SESSION_D1_MODE!=="authoritative"||!token)return json({success:false,error:"Authoritative session required for gateway save."},503);
      if(mode==="revision"){
        const current=await readSmsGatewayRevision(selected.ctx,selected.provider,stillAuthorized);
        if(!await stillAuthorized())return json({success:false,error:"Authorization changed."},403);
        return json({success:true,provider:selected.provider,revision:current});
      }
      const sessionDigest=await digestHex(token);
      const proof={hash:row.password_hash,salt:row.password_salt,iterations,sessionDigest};
      const credentials=candidate as SmsGatewayCredentials;
      if(mode==="replace"){
        if(typeof revision!=="string")return json({success:false,error:"Valid gateway revision required."},400);
        await replaceSmsGatewayCredentials(selected.ctx,selected.provider,credentials,actor.staffId,stillAuthorized,proof,revision);
        return json({success:true,provider:selected.provider,status:"replaced_local_only"});
      }
      await saveSmsGatewayCredentials(selected.ctx,selected.provider,credentials,actor.staffId,stillAuthorized,proof);
      return json({success:true,provider:selected.provider,status:"saved_local_only"});
    }
    const credentials=await revealSmsGatewayCredentials(selected.ctx,selected.provider,actor.staffId);
    // Vault decryption and mandatory audit are asynchronous. Recheck before
    // disclosing credentials, including a switch OFF or permission revocation
    // that happened while those operations were in progress.
    if(!await stillAuthorized())return json({success:false,error:"Authorization changed."},403);
    return json({success:true,provider:selected.provider,credentials});
  }
  if(!hasPermission(actor,"customers.view")||!hasPermission(actor,"billing.create_invoice"))
    return json({success:false,error:"Message permission required."},403);
  if(mode==="scheduled"){
    // No durable arbitrary-message consumer exists in this route. Never
    // falsely acknowledge a scheduled send or overload the invoice queue.
    return json({success:false,error:"Scheduled custom SMS requires the durable background dispatcher.",status:"not_available"},501);
  }
  let selected:SelectedVault|undefined;
  if(mode==="test"||"provider" in body){
    if(mode==="test"&&!admin)return json({success:false,error:"Administrator permission required."},403);
    selected=providerSelection(env,body.provider);
    if(env.SMS_VAULT_LIVE_ENABLED!=="1"||!await smsGatewayConfigured(selected.ctx,selected.provider))
      return json({success:false,error:"Encrypted gateway is not enabled for sending."},503);
  }
  if(mode==="bulk"){
    const ids=body.customer_ids;
    const batchId=body.request_id;
    if(!Array.isArray(ids)||ids.length<1||ids.length>5||ids.some(id=>typeof id!=="number"||!Number.isSafeInteger(id)||id<1)||new Set(ids).size!==ids.length||
      typeof batchId!=="string"||!smsRequestIdPattern.test(batchId))
      return json({success:false,error:"Select 1–5 distinct customer IDs and a valid batch request ID."},400);
    if(typeof body.template!=="string"&&typeof body.message!=="string")return json({success:false,error:"Message or template required."},400);
    // Authorize every target before external I/O; the individual handler
    // rechecks the target and uses its existing atomic send claim.
    // All recipients must be reviewed against the same published policy, and
    // the parent claim must atomically compare it before reserving any IDs.
    const listPolicy=await readListPolicyGuard(env.DB);
    const reviews=new Map<number,BulkSmsReview>();
    for(const id of ids){
      const a=await authorized(input,id,true);
      if(a.listPolicy?.stamp!==listPolicy.stamp)return json({success:false,error:"SMS list policy changed. Review the batch again."},409);
      if(a.actor.staffId!==actor.staffId||a.actor.role!==actor.role||!a.canSend||!a.phone)return json({success:false,error:"A selected customer is unavailable."},403);
      const message=resolveCustomerSmsMessage(body.message,body.template,a.customer);
      if(!message)return json({success:false,error:"Invalid message or template for a selected customer."},400);
      reviews.set(id,{staffId:a.actor.staffId,phone:a.phone,storedPhone:a.storedPhone,message});
    }
    // Resolve every child identity and claim the whole batch once before any
    // provider I/O. Replaying a batch ID with new recipients must not send them.
    const childIds=new Map<number,string>();
    for(const id of ids)childIds.set(id,await bulkChildRequestId(batchId,id));
    const current=await getStaffSession(env,input.request);
    if(!current||current.staffId!==actor.staffId||current.role!==actor.role||!hasPermission(current,"customers.view")||
      !hasPermission(current,"billing.create_invoice")||!allowsLegacySmsInstallation(env)||!await isSmsModuleEnabled(env.DB))
      return json({success:false,error:"SMS batch authorization changed."},403);
    const sessionGuard=await smsSessionClaimGuard(env,input.request);
    const admission=await claimCustomerSmsBatch(env.DB,actor.staffId,batchId,[...childIds.values()],listPolicy,actor.role,sessionGuard);
    if(admission!=="claimed")
      return json({success:false,status:admission==="unknown"?"unknown":"conflict",error:"SMS batch could not be admitted. Check the original request before submitting again."},admission==="unknown"?503:409);
    const results:Array<{customer_id:number;status:number;success:boolean;delivery_unknown?:boolean}>=[];
    for(const id of ids){
      if(!await isSmsModuleEnabled(env.DB))break;
      const review=reviews.get(id);
      if(!review)break;
      const requestId=childIds.get(id);
      if(!requestId)break;
      try{
        const response=await sendIndividual(input,{...body,customer_id:id,request_id:requestId},selected,review,batchId);
        const receipt=await response.json() as {status?:string};
        // Explicit unknown/in-flight receipts are as unsafe to continue past as
        // thrown audit failures. A definitive provider rejection is not uncertain.
        const accepted=response.ok&&receipt.status==="accepted";
        const rejected=!response.ok&&receipt.status==="rejected"&&(response.status===409||response.status===502);
        const uncertain=receipt.status==="unknown"||receipt.status==="sending"||
          (response.ok&&!accepted)||(!response.ok&&receipt.status==="accepted")||
          (response.status>=500&&!rejected);
        results.push({customer_id:id,status:response.status,success:accepted,...(uncertain?{delivery_unknown:true}:{})});
        // Only an explicit accepted receipt or a definitive provider rejection
        // permits continuing. Authorization, input, claim or rate-limit errors
        // invalidate the remaining bulk review even if delivery is not ambiguous.
        if(!accepted&&!rejected)break;
      }catch{
        // A gateway submission may already have happened before the audit failed.
        // Keep prior receipts, flag this target as uncertain and do not send later targets.
        results.push({customer_id:id,status:503,success:false,delivery_unknown:true});
        break;
      }
    }
    return json({success:results.length===ids.length&&results.every(row=>row.success),results,unattempted:ids.length-results.length});
  }
  // Tests use a real authorized customer contact, not an arbitrary recipient
  // supplied by the caller; the same idempotency and permission gates apply.
  return sendIndividual(input,body,selected);
}

function customerSmsRequestFingerprint(phone:string,message:string,provider:SmsGatewayProvider|undefined,retention:boolean):string{
  return JSON.stringify(["customer_sms_v2",provider??null,phone,message,retention]);
}
function smsReceiptMatches(state:unknown,hash:string):boolean{
  if(!state||typeof state!=="object"||Array.isArray(state))return false;
  const receipt=state as Record<string,unknown>;
  return receipt.hash_version===2&&receipt.message_hash===hash&&
    typeof receipt.status==="string"&&["accepted","rejected","sending","unknown","skipped_off","skipped_changed"].includes(receipt.status);
}

async function sendIndividual(input:ActionFunctionArgs,body:Record<string,unknown>,selected?:SelectedVault,review?:BulkSmsReview,batchId?:string):Promise<Response>{
  const id=Number(body.customer_id),requestId=body.request_id;
  if(!Number.isSafeInteger(id)||id<1||typeof requestId!=="string"||!smsRequestIdPattern.test(requestId))return json({success:false,error:"Choose a customer and enter a message of 1–640 characters."},400);
  try{
    const a=await authorized(input,id,batchId!==undefined);
    const message=resolveCustomerSmsMessage(body.message,body.template,a.customer);
    if(!message)return json({success:false,error:"Choose a customer and enter a valid message of 1–640 characters."},400);
    // Preserve the actual recipient and rendered message admitted during bulk
    // preflight. A changed target must not consume a claim or submit to a gateway.
    if(review&&(!a.phone||!bulkSmsReviewMatches(review,{staffId:a.actor.staffId,phone:a.phone,storedPhone:a.storedPhone,message})))
      return json({success:false,status:"skipped_changed",error:"Bulk SMS review changed. Review the recipients again."},409);
    const retention=body.purpose==="retention"?await retentionAccess(input.context.cloudflare.env,input.request):null;
    if(retention){
      if(retention.actor.staffId!==a.actor.staffId)return json({success:false,error:"Retention authorization changed."},403);
      const review=await retentionPreview(input.context.cloudflare.env,retention,id);
      if(!review.smsAllowed||body.retention_snapshot!==review.snapshot)return json({success:false,error:"Retention review changed or customer SMS consent is unavailable."},409);
    }
    if(!a.canSend)return json({success:false,error:"Invoice notification permission required."},403);
    if(!a.listPolicy)return json({success:false,error:"SMS list policy unavailable."},503);
    if(!a.phone)return json({success:false,error:"A readable, valid customer mobile number is required."},400);
    if(!selected&&!a.gatewayReady)return json({success:false,error:"SMS gateway is not configured."},503);
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(customerSmsRequestFingerprint(a.phone,message,selected?.provider,!!retention)))),v=>v.toString(16).padStart(2,"0")).join("");
    // Legacy individual receipts may contain uppercase IDs. Match them too
    // rather than allowing a lowercase replay to create a second claim.
    const requestPath="lower(json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.request_id'))";
    // Duplicate historical receipts or an unsuccessful lookup are ambiguous.
    // Never let LIMIT 1 select an arbitrary accepted receipt or authorize a new send.
    const lookup=await a.db.prepare(`SELECT entity_id,staff_id,message FROM system_logs WHERE category='sms' AND ${requestPath}=? LIMIT 2`).bind(requestId).all<{entity_id:number;staff_id:number;message:string}>();
    if(lookup?.success!==true||!Array.isArray(lookup.results)||lookup.results.length>1)
      return json({success:false,status:"unknown",error:"SMS receipt lookup could not be confirmed. Check its original receipt before sending again."},503);
    if(lookup.results.length===1){
      const existing=lookup.results[0];
      if(!existing||typeof existing.message!=="string")
        return json({success:false,status:"unknown",error:"SMS receipt lookup could not be confirmed. Check its original receipt before sending again."},503);
      let state;
      try{state=JSON.parse(existing.message);}catch{return json({success:false,status:"unknown",error:"SMS receipt lookup could not be confirmed. Check its original receipt before sending again."},503);}
      if(existing.entity_id!==id||existing.staff_id!==a.actor.staffId||!smsReceiptMatches(state,hash))return json({success:false,error:"Message request has already been used. Check its original receipt before sending again."},409);
      return json({success:state.status==="accepted",customer_id:id,status:state.status,error:state.status==="accepted"?undefined:"This message was already submitted. Check its status before sending again."},state.status==="accepted"?200:409);
    }
    const audit={action:"customer_sms",request_id:requestId,hash_version:2,message_hash:hash,phone:"***"+a.phone.slice(-4),status:"sending",...(retention?{purpose:"retention",tenant:retention.tenant}:{})};
    // The claim and scope/contact recheck are one SQLite statement. A repeated
    // browser request cannot submit the same message to the gateway twice.
    // Bulk receipts reserve the parent and every admitted child ID. Only the
    // in-process bulk dispatcher may use a child of its own staff/batch receipt;
    // the public body cannot supply this optional internal argument.
    const sessionGuard=await smsSessionClaimGuard(input.context.cloudflare.env as AuthEnv,input.request);
    const claim=await a.db.prepare(`INSERT INTO system_logs(level,category,message,entity_type,entity_id,staff_id)
      SELECT 'info','sms',?,'customer',c.id,? FROM customers c WHERE c.id=? AND c.archived_at IS NULL${a.scope}
      AND EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')
      AND COALESCE(NULLIF(c.phone,''),c.mobile_number,'')=?
      ${retention?`AND ${retention.scope} AND EXISTS(SELECT 1 FROM customer_notification_consent consent WHERE consent.customer_id=c.id AND consent.sms_opt_in=1)
      AND NOT EXISTS(SELECT 1 FROM system_logs recent WHERE recent.category='sms' AND recent.entity_id=c.id AND datetime(recent.created_at)>=datetime('now','-1 day') AND json_extract(CASE WHEN json_valid(recent.message) THEN recent.message ELSE '{}' END,'$.purpose')='retention')`:''}
      AND NOT EXISTS(SELECT 1 FROM system_logs WHERE category IN ('sms','sms-bulk') AND ${requestPath}=?)
      AND NOT EXISTS(SELECT 1 FROM system_logs reserved, json_each(CASE WHEN json_valid(reserved.message) THEN reserved.message ELSE '{}' END,'$.child_request_ids') child WHERE reserved.category='sms-bulk' AND lower(child.value)=? AND (? IS NULL OR reserved.staff_id IS NOT ? OR COALESCE(lower(json_extract(CASE WHEN json_valid(reserved.message) THEN reserved.message ELSE '{}' END,'$.request_id')),'')<>?))
      AND NOT EXISTS(SELECT 1 FROM scheduled_custom_sms scheduled WHERE scheduled.tenant_id='owner_standalone' AND scheduled.request_id=? COLLATE NOCASE)
      AND (SELECT COUNT(*) FROM system_logs WHERE category='sms' AND staff_id=? AND created_at>=datetime('now','-1 minute'))<30
      AND (${a.listPolicy.condition})
      AND EXISTS(SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id
        WHERE s.id=? AND s.role=? AND s.is_active=1 AND COALESCE(a.login_enabled,1)=1
        AND ${SCHEDULED_SMS_ACTOR_PERMISSION_SQL} AND (${sessionGuard.condition}))`)
      .bind(JSON.stringify(audit),a.actor.staffId,id,...a.args,a.storedPhone,...(retention?.args??[]),requestId,requestId,batchId??null,a.actor.staffId,batchId??null,requestId,a.actor.staffId,...a.listPolicy.values,a.actor.staffId,a.actor.role,...sessionGuard.values).run();
    // An uncertain claim result is not permission to submit a message. Only
    // a successful single-row insert with a usable receipt ID may dispatch.
    if(claim.success!==true||!Number.isInteger(claim.meta?.changes)||![0,1].includes(claim.meta.changes))
      return json({success:false,status:"unknown",error:"SMS claim could not be confirmed. Check its receipt before sending again."},503);
    if(claim.meta.changes===0)return json({success:false,error:"Message already submitted, customer changed, or sending limit reached. Refresh before continuing."},409);
    if(!Number.isSafeInteger(claim.meta.last_row_id)||claim.meta.last_row_id<=0)
      return json({success:false,status:"unknown",error:"SMS claim could not be confirmed. Check its receipt before sending again."},503);
    let consentCurrent=true;
    try{
      const fresh=await authorized(input,id,batchId!==undefined);
      consentCurrent=fresh.actor.staffId===a.actor.staffId&&fresh.canSend&&fresh.phone===a.phone&&
        fresh.storedPhone===a.storedPhone&&(!!selected||fresh.gatewayReady)&&
        resolveCustomerSmsMessage(body.message,body.template,fresh.customer)===message;
    }catch{consentCurrent=false;}
    if(consentCurrent&&retention){
      try{
        const fresh=await retentionAccess(input.context.cloudflare.env,input.request);
        if(fresh.actor.staffId!==a.actor.staffId||fresh.tenant!==retention.tenant)consentCurrent=false;
        else{
          const review=await retentionPreview(input.context.cloudflare.env,fresh,id);
          consentCurrent=review.smsAllowed&&review.snapshot===body.retention_snapshot;
        }
      }catch{consentCurrent=false;}
    }
    let outcome:Awaited<ReturnType<typeof sendSms>>;
    try{
      outcome=!consentCurrent?{success:false,skipped:true,error:"SMS authorization, recipient, message or consent changed"}:selected?await sendSmsViaVault(selected.ctx,selected.provider,a.phone,message,requestId):await sendSms(a.db,a.phone,message,requestId);
    }catch{
      // Once claimed, an unexpected adapter exception cannot prove that the
      // provider did not receive the message. Finalize as unknown, not retryable.
      outcome={success:false,error:"Gateway delivery unconfirmed"};
    }
    // Only the existing legacy validation-error convention permits continuing a bulk send.
    // Timeouts, throttling, authentication/configuration failures and other HTTP
    // errors are not safe to continue past; preserve the claim as unknown.
    const status=outcome.success?"accepted":outcome.skipped?(consentCurrent?"skipped_off":"skipped_changed"):/^HTTP (?:400|422)$/.test(outcome.error||"")?"rejected":"unknown";
    // A provider response is not a durable receipt until the exact claim is
    // finalized. Bind the complete original claim, not just its request ID and
    // sending status: a concurrent payload/metadata replacement is ambiguous.
    // never report success or automatically retry in this state.
    try {
      const finalized=await a.db.prepare(`UPDATE system_logs SET level=?,message=? WHERE id=? AND staff_id=? AND entity_id=? AND category='sms' AND ${requestPath}=? AND json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.status')='sending' AND message=?`)
        .bind(outcome.success?"info":"warning",JSON.stringify({...audit,status}),claim.meta.last_row_id,a.actor.staffId,id,requestId,JSON.stringify(audit)).run();
      if(finalized.success!==true||finalized.meta?.changes!==1)throw Error("SMS receipt not finalized");
    }catch{
      return json({success:false,customer_id:id,status:"unknown",error:"Delivery could not be confirmed. Check the gateway before sending again."},503);
    }
    return json({success:outcome.success,customer_id:id,status,message:outcome.success?"Message submitted to the SMS gateway.":undefined,error:outcome.success?undefined:outcome.skipped?(consentCurrent?"SMS module is disabled.":"SMS authorization, recipient, message or consent changed."):"Delivery could not be confirmed. Check the gateway before sending again."},outcome.success?200:outcome.skipped?403:502);
  }catch(error){if(error instanceof Response)return error;return json({success:false,status:"unknown",error:"SMS operation could not be confirmed. Check the original request before sending again."},503);}
}
