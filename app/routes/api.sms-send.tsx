import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, verifyPassword, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { listActionGranted, listForStaff, readListLayout } from "../lib/list-layout.server";
import { mergeTable, tableSettings } from "../lib/ui-table.server";
import { isSmsGatewayProvider, isCustomSmsProvider, getSmsConfig, isSmsModuleEnabled, SMS_VAULT_LIVE_SETTING, smsManualLiveAllowed, smsVaultLiveAllowed, smsVaultLiveLocked, sendSms, renderSmsTemplate, countSmsMessage, smsCatalogRelay, SMS_GATEWAY_PRESETS, SMS_PENDING_NATIVE_CONTRACT, SMS_SERVICE_LABELS, type SmsService, readSmsTemplateLibrary, smsTemplateKey, type SmsGatewayProvider, type SmsLibraryTemplate } from "../lib/sms";
import { sealSmsRetry, openSmsRetry, retireCustomSmsGateway, revealSmsGatewayCredentials, sendSmsViaVault, smsGatewayConfigured, smsGatewayEnabled, setSmsGatewayEnabled, updateSmsGatewayCredentials, refreshSmsGatewayBalance, checkKhudebartaDelivery, probeBulk24Gateway, saveSmsGatewayPortal, setSmsGatewayService, smsGatewayServiceEnabled, type SmsVaultContext } from "../lib/sms-vault.server";
import {projectSmsLog} from "../lib/sms-log.server";
import type {NoticeGuard} from "../lib/outage-notice.server";
import {retentionAccess,retentionPreview} from "../lib/customer-retention.server";

async function retryEnvelope(selected:SelectedVault|undefined,outcome:import("../lib/sms").SmsResult,requestId:string,phone:string,message:string){
 if(!selected||!outcome.definiteRejection||outcome.success)return {};
 try{return {retry_envelope:await sealSmsRetry(selected.ctx,selected.provider,requestId,phone,message)};}catch{return {};}
}
function diagnosticFields(outcome:import("../lib/sms").SmsResult){
 return {...(outcome.requestPreview?{request_preview:outcome.requestPreview}:{}),
  ...(outcome.responsePreview?{response_preview:outcome.responsePreview}:{}),
  ...(outcome.error?{failure_reason:outcome.error}:{}),
  ...(outcome.definiteRejection?{definite_rejection:true}:{})};
}
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const phoneNumber=(value:unknown)=>{const raw=String(value||"").trim();if(!/^[+\d\s().-]+$/.test(raw))return null;let digits=raw.replace(/\D/g,"");if(/^01[3-9]\d{8}$/.test(digits))digits="88"+digits;return /^8801[3-9]\d{8}$/.test(digits)?digits:null;};
const optedOutSql="EXISTS(SELECT 1 FROM customer_notification_consent n WHERE n.customer_id=c.id AND (n.sms_opt_in=0 OR n.opted_out_at IS NOT NULL))";
// Custom entry must not bypass a customer's recorded opt-out.
const compactContact=(column:string)=>["' '","'+'","'-'","'.'","'('","')'","char(9)","char(10)","char(13)"].reduce((sql,ch)=>`replace(${sql},${ch},'')`,`coalesce(${column},'')`);
const optedOutPhoneSql=`EXISTS(SELECT 1 FROM customer_notification_consent n JOIN customers c ON c.id=n.customer_id
  WHERE (n.sms_opt_in=0 OR n.opted_out_at IS NOT NULL)
  AND (substr(${compactContact("c.phone")},-11)=? OR substr(${compactContact("c.mobile_number")},-11)=?))`;
async function phoneOptedOut(db:D1Database,phone:string){
  return Boolean(await db.prepare(`SELECT 1 WHERE ${optedOutPhoneSql}`).bind(phone.slice(-11),phone.slice(-11)).first());
}
const scopeAdminRows="SELECT staff_id FROM enterprise_staff_scopes UNION ALL SELECT staff_id FROM staff_branch_scopes UNION ALL SELECT staff_id FROM staff_direct_pop_scopes";
const adminScopeQuery="SELECT 1 FROM ("+scopeAdminRows+") WHERE staff_id=? LIMIT 1";
const noAdminScope="NOT EXISTS("+adminScopeQuery+")";
const customerScope=(actor:NonNullable<Awaited<ReturnType<typeof getStaffSession>>>)=>({
  sql:` AND ((?=1 AND ${noAdminScope}) OR ${STAFF_CUSTOMER_SCOPE_SQL})`,
  args:[["admin","super_admin"].includes(actor.role)?1:0,actor.staffId,actor.staffId]
});
async function smsListAccess(db:D1Database,actor:NonNullable<Awaited<ReturnType<typeof getStaffSession>>>,rows:Record<string,any>[]){
  for(const list of ["clients","billing"] as const){
    const layout=await mergeTable(db,list,await readListLayout(db,list),await tableSettings(db,list));
    if(!listActionGranted(actor,layout,"message"))throw json({success:false,error:"Message action permission required."},403);
    await listForStaff(db,actor,list,rows,layout);
  }
}
async function authorized(input:LoaderFunctionArgs|ActionFunctionArgs,id:number){
  const env=input.context.cloudflare.env as SmsSuiteEnv,actor=await getStaffSession(env,input.request);
  if(!actor)throw json({success:false,error:"Authentication required."},401);
  if(!hasPermission(actor,"customers.view"))throw json({success:false,error:"Customer view permission required."},403);
  if(!await isSmsModuleEnabled(env.DB))throw json({success:false,skipped:true,error:"SMS module is disabled."},403);
  const {sql:scope,args}=customerScope(actor);
  const customer=await env.DB.prepare(`SELECT c.id,c.name,c.client_code,c.phone,c.mobile_number,${optedOutSql} AS sms_opted_out FROM customers c WHERE c.id=? AND c.archived_at IS NULL${scope}`).bind(id,...args).first<Record<string,any>>();
  if(!customer)throw json({success:false,error:"Customer unavailable."},404);
  const storedPhone=String(customer.phone||customer.mobile_number||"");
  await smsListAccess(env.DB,actor,[customer]);
  const phone=phoneNumber(customer.phone||customer.mobile_number),config=await getSmsConfig(env.DB);
  let gatewayReady=false;try{gatewayReady=Boolean(config?.apiUrl&&new URL(config.apiUrl).protocol==="https:");}catch{/* Invalid gateway stays unavailable. */}
  const manualPolicy={manual:true,deploymentLiveSetting:env.SMS_VAULT_LIVE_ENABLED,vaultPresent:env.SMS_VAULT_ROOT_KEY!==undefined};
  return {db:env.DB,actor,customer,phone,storedPhone,scope,args,gatewayReady,manualPolicy,canSend:hasPermission(actor,"billing.create_invoice")};
}
export async function loader(input:LoaderFunctionArgs){
  const params=new URL(input.request.url).searchParams;
  if(params.get("outage_targets")==="1"||params.get("outage_history")==="1"){
    try{
      const env=input.context.cloudflare.env as SmsSuiteEnv,actor=await getStaffSession(env,input.request);
      if(!actor)return json({success:false,error:"Authentication required."},401);
      const {noticeOptions,noticeScope,noticeHistory}=await import("../lib/outage-notice.server");
      const scope=await noticeScope(env,actor);
      await smsListAccess(env.DB,actor,[]);
      return params.get("outage_history")==="1"?json(await noticeHistory(scope,params.get("incident"))):json({success:true,targets:await noticeOptions(scope)});
    }catch(error){if(error instanceof Response)return error;return json({success:false,error:"Notice targets unavailable."},503);}
  }
  if(params.get("lookup")==="1"){
    const env=input.context.cloudflare.env as SmsSuiteEnv,actor=await getStaffSession(env,input.request);
    if(!actor||!(actor.role==="admin"||actor.role==="super_admin")||!hasPermission(actor,"roles.manage")||!hasPermission(actor,"customers.view")||!hasPermission(actor,"billing.create_invoice")||env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB)return json({success:false,error:"Permission required"},403);
    if(!await isSmsModuleEnabled(env.DB))return json({success:false,error:"SMS module is disabled."},403);
    const q=(params.get("q")||"").trim().slice(0,80),pop=params.get("pop")||"",due=params.get("due")==="1";
    if(pop&&!/^[1-9]\d*$/.test(pop))return json({success:false,error:"Invalid POP"},400);
    const scope=customerScope(actor);
    const {results}=await env.DB.prepare(`SELECT c.id,c.name,c.client_code FROM customers c WHERE c.archived_at IS NULL${scope.sql} AND lower(coalesce(c.billing_status,''))<>'left' AND (instr(lower(c.name),lower(?))>0 OR instr(lower(c.client_code),lower(?))>0) AND (?='' OR c.pop_id=CAST(? AS INTEGER)) AND (?=0 OR EXISTS(SELECT 1 FROM invoices i WHERE i.customer_id=c.id AND i.archived_at IS NULL AND i.status NOT IN ('paid','cancelled'))) ORDER BY c.name,c.id LIMIT 200`).bind(...scope.args,q,q,pop,pop,due?1:0).all<Record<string,any>>();
    try{await smsListAccess(env.DB,actor,results);}catch(error){if(error instanceof Response)return error;throw error;}
    return json({success:true,data:results.map(row=>({id:row.id,name:row.name,client_code:row.client_code}))});
  }
  const raw=new URL(input.request.url).searchParams.get("customer_id")||"",id=Number(raw);
  if(!/^[1-9]\d*$/.test(raw)||!Number.isSafeInteger(id))return json({success:false,error:"Valid customer required."},400);
  try{const a=await authorized(input,id);return json({success:true,customer_id:id,name:a.customer.name,client_code:a.customer.client_code,phone:a.phone,can_send:a.canSend&&!a.customer.sms_opted_out,sms_opted_out:Boolean(a.customer.sms_opted_out),gateway_ready:a.gatewayReady&&await smsManualLiveAllowed(a.db,a.manualPolicy.deploymentLiveSetting,a.manualPolicy.vaultPresent)});}
  catch(error){if(error instanceof Response)return error;throw error;}
}
async function reviewBulk(input:ActionFunctionArgs,body:Record<string,unknown>){
  const env=input.context.cloudflare.env as SmsSuiteEnv,actor=await getStaffSession(env,input.request);
  if(!actor||!hasPermission(actor,"customers.view")||!hasPermission(actor,"billing.create_invoice")||!await isSmsModuleEnabled(env.DB))
    return json({success:false,error:"Message permission required or SMS is disabled."},403);
  const ids=body.customer_ids,message=typeof body.message==="string"?body.message.trim():"";
  if(!Array.isArray(ids)||!ids.length||ids.length>200||ids.some(id=>typeof id!=="number"||!Number.isSafeInteger(id)||id<1)||new Set(ids).size!==ids.length||!message||message.length>640||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(message))
    return json({success:false,error:"Select 1–200 distinct customers and a valid message."},400);
  const scope=customerScope(actor);
  const {results}=await env.DB.prepare(`SELECT c.id,c.name,c.client_code,c.phone,c.mobile_number,${optedOutSql} AS sms_opted_out
    FROM customers c WHERE c.id IN (SELECT value FROM json_each(?)) AND c.archived_at IS NULL
    AND lower(trim(coalesce(c.billing_status,'')))<>'left'${scope.sql}`).bind(JSON.stringify(ids),...scope.args).all<Record<string,any>>();
  if(results.length!==ids.length)return json({success:false,error:"One or more selected customers are unavailable."},404);
  await smsListAccess(env.DB,actor,results);
  const rows=results.map(row=>({customer_id:row.id,status:row.sms_opted_out?"opted_out":phoneNumber(row.phone||row.mobile_number)?"eligible":"contact_unavailable"}));
  const eligible=rows.filter(row=>row.status==="eligible").length;
  return json({success:true,simulation:true,selected:ids.length,eligible,opted_out:rows.filter(row=>row.status==="opted_out").length,contact_unavailable:rows.filter(row=>row.status==="contact_unavailable").length,estimated_units:eligible*countSmsMessage(message).parts,live_batch_limit:5});
}
export async function action(input:ActionFunctionArgs){
  if(input.request.method!=="POST")return json({success:false,error:"Method not allowed."},405);
  if(!isSameOrigin(input.request))return json({success:false,error:"Invalid request origin."},403);
  if(!(input.request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))return json({success:false,error:"JSON request required."},415);
  const raw=await input.request.text();if(raw.length>10000)return json({success:false,error:"Message is too long."},413);
  let body:Record<string,unknown>;try{body=JSON.parse(raw);}catch{return json({success:false,error:"Malformed JSON."},400);}
  if(!body||typeof body!=="object"||Array.isArray(body))return json({success:false,error:"Invalid request."},400);

  const mode=String(body.action??new URL(input.request.url).searchParams.get("action")??"individual");
  if(mode==="outage-toggle"||mode==="outage-review"||mode==="outage-send"){
    try{return await outageAction(input,body,mode);}catch(error){if(error instanceof Response)return error;return json({success:false,error:"Notice operation unavailable; check logs before retrying."},503);}
  }
  if(mode==="review-bulk"){try{return await reviewBulk(input,body);}catch(error){if(error instanceof Response)return error;return json({success:false,error:"Recipient review unavailable."},503);}}
  if(mode==="template-save"||mode==="template-toggle"||(mode==="balance-save"||mode==="balance-refresh")||mode==="delivery-refresh"||mode==="gateway-probe"||mode==="gateway-controls"||mode==="live-toggle"||mode==="custom"||mode==="reveal"||mode==="profile-save"||mode==="profile-toggle"||mode==="profile-delete"||mode==="retry"||mode==="test"||mode==="bulk"||mode==="scheduled"||mode==="individual"&&("provider" in body||"template" in body)){
    try{return await suiteAction(input,body,mode);}
    catch(error){if(error instanceof Response)return error;return json({success:false,error:"SMS operation unavailable."},503);}
  }
  if(mode!=="individual")return json({success:false,error:"Unsupported SMS action."},400);
  return sendIndividual(input,body);
}

type SelectedVault={ctx:SmsVaultContext;provider:SmsGatewayProvider};
// Both custom sends and an explicitly consented, atomically claimed retry use
// the same selected vault transport. Each caller owns its own authorization.
function submitSelectedSms(selected:SelectedVault,phone:string,message:string,requestId:string){
 return sendSmsViaVault(selected.ctx,selected.provider,phone,message,requestId);
}
type SmsSuiteEnv=AuthEnv & {SMS_VAULT_ROOT_KEY?:string;SMS_APPROVED_ENDPOINTS_JSON?:string;SMS_VAULT_LIVE_ENABLED?:string};
function providerSelection(env:SmsSuiteEnv,raw:unknown):SelectedVault{
  // Legacy customer and settings tables are installation-scoped. Do not
  // enable new secret access or dispatch in a shared/managed database.
  if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB)
    throw json({success:false,error:"Isolated installation required."},403);
  if(!isSmsGatewayProvider(raw))
    throw json({success:false,error:"Select a valid gateway."},400);
  if(!/^[a-f0-9]{64}$/i.test(env.SMS_VAULT_ROOT_KEY||""))
    throw json({success:false,error:"SMS vault unavailable."},503);
  let parsed:unknown;
  try{parsed=JSON.parse(env.SMS_APPROVED_ENDPOINTS_JSON||"{}");}catch{throw json({success:false,error:"Gateway configuration unavailable."},503);}
  if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw json({success:false,error:"Gateway configuration unavailable."},503);
  const approvedEndpoints:Partial<Record<SmsGatewayProvider,string>>={};
  for(const key of Object.keys(SMS_GATEWAY_PRESETS) as SmsGatewayProvider[]){
    const value=(parsed as Record<string,unknown>)[key];
    if(typeof value==="string")approvedEndpoints[key]=value;
  }
  return {ctx:{db:env.DB,tenantId:"owner_standalone",rootSecret:env.SMS_VAULT_ROOT_KEY!,approvedEndpoints,deploymentLiveSetting:env.SMS_VAULT_LIVE_ENABLED},provider:raw as SmsGatewayProvider};
}
async function suiteAction(input:ActionFunctionArgs,body:Record<string,unknown>,mode:string):Promise<Response>{
  const env=input.context.cloudflare.env as SmsSuiteEnv;
  const actor=await getStaffSession(env,input.request);
  if(!actor)return json({success:false,error:"Authentication required."},401);
  if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB)
    return json({success:false,error:"Isolated installation required."},403);
  if(!["reveal","profile-save","profile-toggle","profile-delete","template-save","template-toggle","balance-save","balance-refresh","gateway-probe","gateway-controls","live-toggle"].includes(mode)&&!await isSmsModuleEnabled(env.DB))return json({success:false,skipped:true,error:"SMS module is disabled."},403);
  const admin=(actor.role==="admin"||actor.role==="super_admin")&&hasPermission(actor,"roles.manage")&&!await env.DB.prepare(adminScopeQuery).bind(actor.staffId).first();
  if(mode==="template-save"||mode==="template-toggle"){
    if(!admin)return json({success:false,error:"Administrator permission required."},403);
    const id=String(body.id||"");
    const existing=(await readSmsTemplateLibrary(env.DB)).find(row=>row.id===id);
    if(!existing&&!(mode==="template-save"&&/^custom_[a-f0-9-]{36}$/i.test(id)))return json({success:false,error:"Invalid template."},400);
    // Never silently replace an unreadable or malformed stored setting.
    if(!existing&&await env.DB.prepare("SELECT 1 FROM settings WHERE key=?").bind(smsTemplateKey(id)).first())return json({success:false,error:"Template already exists."},409);
    let next:SmsLibraryTemplate;
    if(mode==="template-toggle"){
      if(!existing||typeof body.enabled!=="boolean")return json({success:false,error:"Invalid template switch."},400);
      if(body.enabled&&!(existing.language==="bn"?existing.bn:existing.en).trim())return json({success:false,error:"Save a message body first."},400);
      next={...existing,enabled:body.enabled};
    }else{
      const name=typeof body.name==="string"?body.name.trim():"",bn=typeof body.bn==="string"?body.bn.trim():"",en=typeof body.en==="string"?body.en.trim():"";
      const language=body.language;
      if(!name||name.length>100||bn.length>640||en.length>640||!(language==="bn"||language==="en")||!(language==="bn"?bn:en)||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(name+bn+en))return json({success:false,error:"Enter a valid name and message body."},400);
      // Do not seed or use a real password in notifications.
      next={id,name,bn,en,language,enabled:existing?.enabled??false};
    }
    await env.DB.batch([
      env.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(smsTemplateKey(id),JSON.stringify(next)),
      env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-settings',?,?)").bind(JSON.stringify({action:mode,id,enabled:next.enabled}),actor.staffId)
    ]);
    return json({success:true,template:next});
  }
  if((mode==="balance-save"||mode==="balance-refresh")){
    if(!admin)return json({success:false,error:"Administrator permission required."},403);
    const raw=body.provider,live=mode==="balance-refresh";
    let amount=String(body.amount??"");
    if(!isSmsGatewayProvider(raw))return json({success:false,error:"Invalid balance provider."},400);
    if(live){
      const claim=await env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','sms-balance',?,? WHERE (SELECT COUNT(*) FROM system_logs WHERE category='sms-balance' AND staff_id=? AND created_at>=datetime('now','-30 seconds'))=0").bind(JSON.stringify({action:"balance_refresh",provider:raw}),actor.staffId,actor.staffId).run();
      if(!claim.meta.changes)return json({success:false,error:"Wait 30 seconds before refreshing balance."},429);
      const selected=providerSelection(env,raw);
      if(body.automatic===true&&!await smsGatewayServiceEnabled(selected.ctx,selected.provider,"balance"))return json({success:false,error:"Live balance sync is OFF."},403);
      try{amount=String(await refreshSmsGatewayBalance(selected.ctx,selected.provider));}catch{return json({success:false,error:"Live balance unavailable; use manual balance."},503);}
    }
    if(!/^\d{1,9}(?:\.\d{1,4})?$/.test(amount))return json({success:false,error:"Invalid balance."},400);
    const unit=live?"BDT":body.unit==="sms"?"sms":body.unit==="BDT"?"BDT":null;
    if(!unit)return json({success:false,error:"Invalid balance unit."},400);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind("sms_balance:owner_standalone:"+raw,JSON.stringify({amount:Number(amount),unit,source:live?"live":"manual"})),
      env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-settings',?,?)").bind(JSON.stringify({action:live?"live_balance_checked":"manual_balance_saved",provider:raw}),actor.staffId)
    ]);
    return json({success:true});
  }
  if(mode==="gateway-controls"){
    if(!admin)return json({success:false,error:"Administrator permission required."},403);
    const selected=providerSelection(env,body.provider);
    try{
      if(typeof body.portal==="string"&&body.portal.length<=500)await saveSmsGatewayPortal(selected.ctx,selected.provider,body.portal,actor.staffId);
      else if(typeof body.service==="string"&&Object.hasOwn(SMS_SERVICE_LABELS,body.service)&&typeof body.enabled==="boolean")await setSmsGatewayService(selected.ctx,selected.provider,body.service as SmsService,body.enabled,actor.staffId);
      else return json({success:false,error:"Invalid SMS gateway control."},400);
      return json({success:true});
    }catch{return json({success:false,error:"Use a public HTTPS portal or a supported service."},400);}
  }
  if(mode==="gateway-probe"){
    if(!admin||body.provider!=="bulk24_sms_bd")return json({success:false,error:"Administrator permission and 24BulkSMSBD profile required."},403);
    const selected=providerSelection(env,body.provider);
    const claim=await env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','sms-probe',?,? WHERE (SELECT count(*) FROM system_logs WHERE category='sms-probe' AND staff_id=? AND created_at>=datetime('now','-30 seconds'))=0").bind(JSON.stringify({provider:selected.provider,status:"checking"}),actor.staffId,actor.staffId).run();
    if(!claim.meta.changes)return json({success:false,error:"Wait 30 seconds before testing connection."},429);
    try{
      const result=await probeBulk24Gateway(selected.ctx);
      const status="api_response_unverified";
      await env.DB.prepare("UPDATE system_logs SET message=? WHERE id=? AND category='sms-probe' AND staff_id=?").bind(JSON.stringify({provider:selected.provider,status,http_status:result.httpStatus,response_shape:result.responseShape}),claim.meta.last_row_id,actor.staffId).run();
      return json({success:true,status,httpStatus:result.httpStatus,responseShape:result.responseShape});
    }catch{
      await env.DB.prepare("UPDATE system_logs SET level='warning',message=? WHERE id=? AND category='sms-probe' AND staff_id=?").bind(JSON.stringify({provider:selected.provider,status:"api_unavailable"}),claim.meta.last_row_id,actor.staffId).run();
      return json({success:false,error:"API response unavailable; verify the saved profile."},503);
    }
  }
  if(mode==="delivery-refresh"){
    if(!admin)return json({success:false,error:"Administrator permission required."},403);
    const id=body.id;
    if(typeof id!=="number"||!Number.isSafeInteger(id)||id<1)return json({success:false,error:"Invalid SMS log."},400);
    const selected=providerSelection(env,"khudebarta_v2");
    if(!await smsGatewayServiceEnabled(selected.ctx,selected.provider,"dlr"))return json({success:false,error:"Delivery report service is OFF."},403);
    const row=await env.DB.prepare("SELECT message FROM system_logs WHERE category='sms' AND id=?").bind(id).first<{message:string}>();
    if(!row)return json({success:false,error:"SMS log unavailable."},404);
    let record:Record<string,unknown>;try{record=JSON.parse(row.message);}catch{return json({success:false,error:"Delivery report unavailable."},400);}
    if(!record||record.provider!=="khudebarta_v2"||record.transport!=="vault"||record.status!=="accepted"||typeof record.provider_message_id!=="string"||typeof record.provider_profile_id!=="string")return json({success:false,error:"No tracked Khudebarta submission."},400);
    if(record.delivery_status==="delivered"||record.delivery_status==="failed")return json({success:true});
    const claim=await env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','sms-delivery',?,? WHERE (SELECT count(*) FROM system_logs WHERE category='sms-delivery' AND staff_id=? AND created_at>=datetime('now','-30 seconds'))=0").bind(JSON.stringify({action:"delivery_refresh",id}),actor.staffId,actor.staffId).run();
    if(!claim.meta.changes)return json({success:false,error:"Wait 30 seconds before refreshing delivery."},429);
    try{
      const delivery=await checkKhudebartaDelivery(selected.ctx,record.provider_message_id,record.provider_profile_id);
      const update=await env.DB.prepare("UPDATE system_logs SET message=? WHERE id=? AND category='sms' AND message=?").bind(JSON.stringify({...record,delivery_status:delivery}),id,row.message).run();
      if(!update.meta.changes)return json({success:false,error:"Delivery log changed; refresh the report."},409);
      return json({success:true});
    }catch{return json({success:false,error:"Delivery report unavailable or gateway profile changed."},503);}
  }
  if(mode==="reveal"||mode==="profile-save"||mode==="profile-toggle"||mode==="profile-delete"||mode==="live-toggle"){
    if(!admin)return json({success:false,error:"Administrator permission required."},403);
    const selected=providerSelection(env,mode==="live-toggle"?"khudebarta_v2":body.provider);
    if(mode==="reveal"||mode==="profile-delete"){
      const password=body.password;
      if(typeof password!=="string"||!password.length||password.length>1024)return json({success:false,error:"Current password required."},400);
      // Atomic admission prevents parallel password attempts bypassing the limit.
      const claim=await env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','sms-reauth',?,? WHERE (SELECT COUNT(*) FROM system_logs WHERE category='sms-reauth' AND staff_id=? AND created_at>=datetime('now','-10 minutes'))<5")
        .bind(JSON.stringify({action:mode+"_attempt",provider:selected.provider}),actor.staffId,actor.staffId).run();
      if(Number(claim.meta.changes)!==1)return json({success:false,error:"Too many re-authentication attempts."},429);
      const row=await env.DB.prepare("SELECT a.* FROM staff_auth a JOIN staff s ON s.id=a.staff_id WHERE a.staff_id=? AND s.is_active=1").bind(actor.staffId).first<Record<string,unknown>>();
      const iterations=row?.password_iterations??row?.iterations;
      if(!row||typeof row.password_hash!=="string"||typeof row.password_salt!=="string"||typeof iterations!=="number"||
        !await verifyPassword(password,row.password_hash,row.password_salt,iterations))
        return json({success:false,error:"Re-authentication failed."},403);
    }
    const current=await getStaffSession(env,input.request);
    if(!current||current.staffId!==actor.staffId||!(current.role==="admin"||current.role==="super_admin")||!hasPermission(current,"roles.manage")||await env.DB.prepare(adminScopeQuery).bind(current.staffId).first())
      return json({success:false,error:"Authorization changed."},403);
    if(mode==="live-toggle"){
      if(typeof body.enabled!=="boolean")return json({success:false,error:"Invalid Live SMS switch."},400);
      if(body.enabled&&smsVaultLiveLocked(env.SMS_VAULT_LIVE_ENABLED))return json({success:false,error:"Live delivery is locked OFF by deployment policy."},403);
      await env.DB.batch([
        env.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(SMS_VAULT_LIVE_SETTING,body.enabled?"1":"0"),
        env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-settings',?,?)").bind(JSON.stringify({action:"live_toggle",tenant:selected.ctx.tenantId,enabled:body.enabled}),actor.staffId)
      ]);
      return json({success:true,enabled:body.enabled});
    }
    if(mode==="profile-save"){
      const fields=["apiKey","apiSecret","senderId","accountSid","chatId","receiverId","apiVersion","smsType",
       "user","password","requestMethod","parameterMap","headerMap","allowSecretQuery","acceptanceRule","rejectionRule","priority","name","balanceEndpoint","balanceMethod","balanceParameterMap","balanceHeaderMap","balanceField"];
      const source=body.credentials;
      if(!source||typeof source!=="object"||Array.isArray(source))return json({success:false,error:"Credentials required."},400);
      const patch:Record<string,string>={};
      for(const key of [...fields,...Object.keys(source).filter(k=>/^credential_[a-zA-Z0-9_]{1,25}$/.test(k))]){
        const value=(source as Record<string,unknown>)[key];if(typeof value==="string"&&(value.trim()||(selected.provider==="sms_bangladesh"&&key==="senderId"&&Object.hasOwn(source,key))))patch[key]=value.trim();
      }
      const endpoint=String(body.endpoint||"").trim(); 
      try{await updateSmsGatewayCredentials(selected.ctx,selected.provider,patch,endpoint,actor.staffId);}
      catch{return json({success:false,error:smsCatalogRelay(selected.provider)?"Check the relay token, sender ID and SMS type. Turn the gateway OFF before saving.":SMS_PENDING_NATIVE_CONTRACT[selected.provider]?"Check required account credentials, SMS type and mapped contract.":selected.provider==="khudebarta_v2"?"Check API Key, Secret Key and Sender ID; turn the gateway OFF before changing an active profile.":selected.provider==="bulk24_sms_bd"?"Check Customer ID, API Key and SMS type; turn OFF before changing an active profile.":"Check required credentials and approved HTTPS endpoint."},400);}
      return json({success:true,provider:selected.provider});
    }
    if(mode==="profile-delete"){
      try{await retireCustomSmsGateway(selected.ctx,selected.provider,actor.staffId);return json({success:true,provider:selected.provider});}
      catch{return json({success:false,error:"Turn OFF an existing custom gateway before removing it."},409);}
    }
    if(mode==="profile-toggle"){
      if(typeof body.enabled!=="boolean")return json({success:false,error:"Invalid gateway switch."},400);
      try{await setSmsGatewayEnabled(selected.ctx,selected.provider,body.enabled,actor.staffId);}
      catch{return json({success:false,error:"Configure a valid HTTPS gateway before enabling."},400);}
      return json({success:true,provider:selected.provider});
    }
    const credentials=await revealSmsGatewayCredentials(selected.ctx,selected.provider,actor.staffId);
    const {approvedEndpoint:_binding,profileId:_identity,...visibleCredentials}=credentials;
    return json({success:true,provider:selected.provider,credentials:visibleCredentials});
  }
  if(!hasPermission(actor,"customers.view")||!hasPermission(actor,"billing.create_invoice"))
    return json({success:false,error:"Message permission required."},403);
  if(mode==="retry"){
    // Only newly captured, definitively rejected, original-actor submissions
    // can be retried once within 24 hours. Never retry ambiguous or accepted I/O.
    if(!admin||body.source!=="manual"||body.consent_confirmed!==true||
      !Number.isSafeInteger(body.id)||Number(body.id)<1||typeof body.request_id!=="string"||!/^[-a-f0-9]{36}$/i.test(body.request_id))
      return json({success:false,error:"Administrator, original log and consent required."},403);
    const id=Number(body.id);
    const row=await env.DB.prepare("SELECT message,entity_type,entity_id,staff_id FROM system_logs WHERE category='sms' AND id=? AND staff_id=? AND created_at>=datetime('now','-1 day')").bind(id,actor.staffId).first<{message:string;entity_type:string;entity_id:number;staff_id:number}>();
    if(!row)return json({success:false,error:"Retry log unavailable."},404);
    const prior=JSON.parse(row.message);
    if(prior.status!=="rejected"||prior.definite_rejection!==true||prior.transport!=="vault"||prior.purpose==="retention"||!prior.retry_envelope||!isSmsGatewayProvider(prior.provider)||typeof prior.request_id!=="string")
      return json({success:false,error:"Provider rejection is not confirmed or retry has expired."},409);
    const selected=providerSelection(env,prior.provider);
    if(!await smsVaultLiveAllowed(env.DB,env.SMS_VAULT_LIVE_ENABLED)||!await smsGatewayEnabled(selected.ctx,selected.provider))return json({success:false,error:"Gateway is OFF."},403);
    const payload=await openSmsRetry(selected.ctx,selected.provider,prior.request_id,prior.retry_envelope);
    const phone=phoneNumber(payload.phone),message=payload.message;
    if(!phone||!message||message.length>640)return json({success:false,error:"Retry payload unavailable."},409);
    if(row.entity_type==="customer"){
      const a=await authorized(input,row.entity_id);
      if(!a.canSend||a.phone!==phone)return json({success:false,error:"Customer contact or permission changed."},409);
      const optedOut=await env.DB.prepare("SELECT 1 FROM customer_notification_consent WHERE customer_id=? AND (sms_opt_in=0 OR opted_out_at IS NOT NULL)").bind(row.entity_id).first();
      if(optedOut)return json({success:false,error:"Recipient consent withdrawn."},403);
    }else if(row.entity_type!=="custom")return json({success:false,error:"Retry unavailable for this log."},409);
    if(await phoneOptedOut(env.DB,phone))return json({success:false,error:"Recipient consent withdrawn."},403);
    const audit={action:"sms_retry",retry_of:id,request_id:body.request_id,phone:"***"+phone.slice(-4),provider:selected.provider,transport:"vault",status:"sending",consent_confirmed:true};
    const claim=await env.DB.prepare(`INSERT INTO system_logs(level,category,message,entity_type,entity_id,staff_id)
      SELECT 'info','sms',?,?,?,? WHERE
      EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')
      AND NOT ${optedOutPhoneSql}
      AND NOT EXISTS(SELECT 1 FROM system_logs WHERE category='sms' AND (json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.retry_of')=? OR json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.request_id')=?))
      AND (SELECT COUNT(*) FROM system_logs WHERE category='sms' AND staff_id=? AND created_at>=datetime('now','-1 minute'))<30`).bind(JSON.stringify(audit),row.entity_type,row.entity_id,actor.staffId,phone.slice(-11),phone.slice(-11),id,body.request_id,actor.staffId).run();
    if(!claim.meta.changes)return json({success:false,error:"Retry already claimed or rate limited."},409);
    const outcome:import("../lib/sms").SmsResult=await phoneOptedOut(env.DB,phone)?{success:false,skipped:true,error:"Recipient consent withdrawn."}:await submitSelectedSms(selected,phone,message,body.request_id);
    const status=outcome.success?"accepted":outcome.skipped?"skipped_off":outcome.definiteRejection?"rejected":"unknown";
    await env.DB.prepare("UPDATE system_logs SET level=?,message=? WHERE id=? AND staff_id=?").bind(outcome.success?"info":"warning",JSON.stringify({...audit,status,...diagnosticFields(outcome),provider_http_status:outcome.providerHttpStatus,provider_response_shape:outcome.providerResponseShape}),claim.meta.last_row_id,actor.staffId).run();
    await projectSmsLog(env.DB,selected.ctx.tenantId,claim.meta.last_row_id,"manual");
    return json({success:outcome.success,status,error:outcome.success?undefined:"Retry not confirmed; inspect log."},outcome.success?200:502);
  }
  if(mode==="scheduled"){
    // No durable arbitrary-message consumer exists in this route. Never
    // falsely acknowledge a scheduled send or overload the invoice queue.
    return json({success:false,error:"Scheduled custom SMS requires the durable background dispatcher.",status:"not_available"},501);
  }
  let selected:SelectedVault|undefined;
  if(mode==="test"||mode==="custom"||"provider" in body){
    if((mode==="test"||mode==="custom")&&!admin)return json({success:false,error:"Administrator permission required."},403);
    selected=providerSelection(env,body.provider);
    if(!await smsVaultLiveAllowed(env.DB,env.SMS_VAULT_LIVE_ENABLED)||!await smsGatewayConfigured(selected.ctx,selected.provider)||!await smsGatewayEnabled(selected.ctx,selected.provider))
      return json({success:false,error:"Encrypted gateway is not enabled for sending."},503);
    if(body.consent_confirmed!==true)return json({success:false,error:"Recipient consent confirmation required."},403);
  }
  if(mode==="custom"){
    if(!admin||!selected||body.consent_confirmed!==true)return json({success:false,error:"Administrator and recipient consent confirmation required."},403);
    if(["telegram_bot","viber"].includes(selected.provider))return json({success:false,error:"Verified recipient mapping required."},400);
    const raw=body.mobile_numbers,message=typeof body.message==="string"?body.message.trim():"",batchId=String(body.request_id||"");
    if(!Array.isArray(raw)||raw.length<1||raw.length>5||raw.some(n=>typeof n!=="string")||!message||message.length>640||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(message)||!/^[a-f0-9-]{36}$/i.test(batchId))
      return json({success:false,error:"Enter 1–5 mobile numbers and a valid message."},400);
    const numbers=raw.map(phoneNumber);
    if(numbers.some(n=>!n)||new Set(numbers).size!==numbers.length)return json({success:false,error:"Use distinct valid Bangladesh mobile numbers."},400);
    // Owner-only consent-confirmed custom sending. No raw recipient or text is
    // written to logs; the authenticated batch claim prevents duplicate I/O.
    const hmac=await crypto.subtle.importKey("raw",new TextEncoder().encode(selected.ctx.rootSecret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
    const results:Array<{status:string;success:boolean}>=[];
    for(let i=0;i<numbers.length;i++){
      const current=await getStaffSession(env,input.request);
      if(!current||current.staffId!==actor.staffId||!(current.role==="admin"||current.role==="super_admin")||!hasPermission(current,"roles.manage")||!hasPermission(current,"customers.view")||!hasPermission(current,"billing.create_invoice")||!await isSmsModuleEnabled(env.DB)||await env.DB.prepare(adminScopeQuery).bind(current.staffId).first())break;
      const phone=numbers[i]!;
      if(await phoneOptedOut(env.DB,phone)){results.push({status:"opted_out",success:false});continue;}
      const digest=Array.from(new Uint8Array(await crypto.subtle.sign("HMAC",hmac,new TextEncoder().encode(JSON.stringify([selected.provider,phone,message])))),x=>x.toString(16).padStart(2,"0")).join("");
      const requestId=batchId+":"+i;
      const audit={action:"custom_sms",request_id:requestId,message_hash:digest,phone:"***"+phone.slice(-4),provider:selected.provider,transport:"vault",consent_confirmed:true,status:"sending"};
      const claim=await env.DB.prepare(`INSERT INTO system_logs(level,category,message,entity_type,staff_id) SELECT 'info','sms',?,'custom',? WHERE
        EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1') AND ${noAdminScope} AND NOT ${optedOutPhoneSql} AND NOT EXISTS(SELECT 1 FROM system_logs WHERE category='sms' AND json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.request_id')=?)
        AND (SELECT COUNT(*) FROM system_logs WHERE category='sms' AND staff_id=? AND created_at>=datetime('now','-1 minute'))<30`).bind(JSON.stringify(audit),actor.staffId,actor.staffId,phone.slice(-11),phone.slice(-11),requestId,actor.staffId).run();
      if(!claim.meta.changes){
        const prior=await env.DB.prepare(`SELECT message FROM system_logs WHERE category='sms'
          AND entity_type='custom' AND staff_id=? AND json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.request_id')=? LIMIT 1`)
          .bind(actor.staffId,requestId).first<{message:string}>();
        const recorded=prior?JSON.parse(prior.message):null;
        const same=recorded?.message_hash===digest&&recorded.provider===selected.provider;
        const status=same?recorded.status:"already_claimed";
        results.push({status,success:status==="accepted"});continue;
      }
      const outcome:import("../lib/sms").SmsResult=await phoneOptedOut(env.DB,phone)?{success:false,skipped:true,error:"Recipient consent withdrawn."}:await submitSelectedSms(selected,phone,message,requestId);
      const status=outcome.success?"accepted":outcome.skipped?"skipped_off":/^(?:Gateway HTTP 4\d\d|Gateway rejected message)$/.test(outcome.error||"")?"rejected":"unknown";
      await env.DB.prepare("UPDATE system_logs SET level=?,message=? WHERE id=? AND staff_id=?").bind(outcome.success?"info":"warning",JSON.stringify({...audit,status,...diagnosticFields(outcome),...(await retryEnvelope(selected,outcome,requestId,phone,message)),...(outcome.providerMessageId&&outcome.providerProfileId?{provider_message_id:outcome.providerMessageId,provider_profile_id:outcome.providerProfileId}:{}),...(outcome.providerHttpStatus!==undefined?{provider_http_status:outcome.providerHttpStatus,provider_response_shape:outcome.providerResponseShape}:{})}),claim.meta.last_row_id,actor.staffId).run();
      await projectSmsLog(env.DB,selected.ctx.tenantId,claim.meta.last_row_id,"manual");
      results.push({status,success:outcome.success});
    }
    return json({success:results.length===numbers.length&&results.every(r=>r.success),results,unattempted:numbers.length-results.length});
  }
  if(mode==="bulk"){
    if(body.consent_confirmed!==true)return json({success:false,error:"Confirm recipient consent before sending."},403);
    const ids=body.customer_ids;
    const batchId=body.request_id;
    if(!Array.isArray(ids)||ids.length<1||ids.length>5||ids.some(id=>typeof id!=="number"||!Number.isSafeInteger(id)||id<1)||new Set(ids).size!==ids.length||
      typeof batchId!=="string"||!/^[-a-f0-9]{36}$/i.test(batchId))
      return json({success:false,error:"Select 1–5 distinct customer IDs and a valid batch request ID."},400);
    if(typeof body.template!=="string"&&typeof body.message!=="string")return json({success:false,error:"Message or template required."},400);
    // Authorize every target before external I/O; the individual handler
    // rechecks the target and uses its existing atomic send claim.
    for(const id of ids){
      const a=await authorized(input,id);
      if(!a.canSend||!a.phone||a.customer.sms_opted_out)return json({success:false,error:"A selected customer is unavailable or has opted out."},403);
      if(typeof body.template==="string")renderSmsTemplate(body.template,{customer_name:String(a.customer.name??""),customer_code:String(a.customer.client_code??"")});
    }
    const results:Array<{customer_id:number;status:number;success:boolean}>=[];
    for(const id of ids){
      if(!await isSmsModuleEnabled(env.DB))break;
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(batchId+":"+id))),v=>v.toString(16).padStart(2,"0")).join("");
      const requestId=digest.slice(0,8)+"-"+digest.slice(8,12)+"-"+digest.slice(12,16)+"-"+digest.slice(16,20)+"-"+digest.slice(20,32);
      const response=await sendIndividual(input,{...body,customer_id:id,request_id:requestId},selected);
      results.push({customer_id:id,status:response.status,success:response.ok});
    }
    return json({success:results.length===ids.length&&results.every(row=>row.success),results,unattempted:ids.length-results.length});
  }
  // Tests use a real authorized customer contact, not an arbitrary recipient
  // supplied by the caller; the same idempotency and permission gates apply.
  return sendIndividual(input,body,selected);
}

async function outageAction(input:ActionFunctionArgs,body:Record<string,unknown>,mode:string){
  const env=input.context.cloudflare.env as SmsSuiteEnv,actor=await getStaffSession(env,input.request);
  if(!actor)return json({success:false,error:"Authentication required."},401);
  const {noticeScope,noticeSpec,noticeReview,noticeGuard,toggleNotice,freshNoticeScope}=await import("../lib/outage-notice.server");
  const scope=await noticeScope(env,actor,mode!=="outage-toggle");
  if(mode==="outage-toggle")return json(await toggleNotice(scope,body.enabled));
  await smsListAccess(env.DB,actor,[]);
  const spec=noticeSpec(body),review=await noticeReview(env,scope,spec);
  if(mode==="outage-review"){
    const {delivery,...safe}=review;
    return json({...safe,customer_ids:delivery.map(row=>row.id)});
  }
  if(body.consent_confirmed!==true||spec.phase==="restored"&&body.restoration_confirmed!==true||!review.token||body.review_token!==review.token)
    return json({success:false,error:"Confirm consent and refresh the reviewed recipient list."},409);
  const ids=body.customer_ids;
  if(!Array.isArray(ids)||ids.length<1||ids.length>5||new Set(ids).size!==ids.length||ids.some(id=>!review.delivery.some(row=>id===row.id)))return json({success:false,error:"Choose at most 5 reviewed eligible customers."},400);
  const selected=providerSelection(env,spec.provider);
  if(!await smsVaultLiveAllowed(env.DB,env.SMS_VAULT_LIVE_ENABLED)||!await smsGatewayConfigured(selected.ctx,selected.provider)||!await smsGatewayEnabled(selected.ctx,selected.provider))return json({success:false,error:"Encrypted gateway is not enabled for sending."},503);
  for(const id of ids){
    const access=await authorized(input,id);
    if(!access.canSend||!access.phone)return json({success:false,error:"Recipient unavailable."},409);
  }
  const results:Array<{customer_id:number;status:string;success:boolean}>=[];
  for(const id of ids){
    const current=await freshNoticeScope(env,input.request,actor.staffId),guard=noticeGuard(current,spec);
    const row=review.delivery.find(item=>item.id===id)!;
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([current.tenant,spec.incident,spec.phase,id])))),v=>v.toString(16).padStart(2,"0")).join("");
    const requestId=digest.slice(0,8)+"-"+digest.slice(8,12)+"-"+digest.slice(12,16)+"-"+digest.slice(16,20)+"-"+digest.slice(20,32);
    const result=await sendIndividual(input,{customer_id:id,request_id:requestId,message:row.message},selected,{guard,expectedPhone:row.phone});
    const summary=await result.json() as {success?:boolean;status?:string};
    results.push({customer_id:id,status:summary.status??"unconfirmed",success:result.ok&&summary.success===true});
    if(!result.ok||summary.success!==true)break;
  }
  return json({success:results.length===ids.length&&results.every(row=>row.success),results,unattempted:ids.length-results.length});
}
async function sendIndividual(input:ActionFunctionArgs,body:Record<string,unknown>,selected?:SelectedVault,outage?:{guard:NoticeGuard;expectedPhone:string}):Promise<Response>{
  const id=Number(body.customer_id),requestId=String(body.request_id||"");
  let message=typeof body.message==="string"?body.message.trim():"";
  if(typeof body.template==="string"){
    if(!Number.isSafeInteger(id)||id<1)return json({success:false,error:"Valid customer required."},400);
    const a=await authorized(input,id);
    try{message=renderSmsTemplate(body.template,{customer_name:String(a.customer.name??""),customer_code:String(a.customer.client_code??"")}).message.trim();}
    catch{return json({success:false,error:"Invalid template or variable."},400);}
  }

  if(!Number.isSafeInteger(id)||id<1||!message||message.length>640||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(message)||!/^[-a-f0-9]{36}$/i.test(requestId))return json({success:false,error:"Choose a customer and enter a message of 1–640 characters."},400);
  try{
    const a=await authorized(input,id);
    const retention=body.purpose==="retention"?await retentionAccess(input.context.cloudflare.env,input.request):null;
    if(retention){
      const review=await retentionPreview(input.context.cloudflare.env,retention,id);
      if(!review.smsAllowed||body.retention_snapshot!==review.snapshot)return json({success:false,error:"Retention review changed or customer SMS consent is unavailable."},409);
    }
    if(outage&&a.phone!==outage.expectedPhone)return json({success:false,error:"Recipient contact changed."},409);
    if(!a.canSend)return json({success:false,error:"Invoice notification permission required."},403);
    if(!a.phone){
      // Log only the authorized validation outcome, never the original number.
      const invalid=JSON.stringify({action:"customer_sms",request_id:requestId,transport:"validation",status:"invalid",...(selected?{provider:selected.provider}:{})});
      await a.db.prepare(`INSERT INTO system_logs(level,category,message,entity_type,entity_id,staff_id) SELECT 'warning','sms',?,'customer',?,? WHERE NOT EXISTS(SELECT 1 FROM system_logs WHERE category='sms' AND json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.request_id')=?) AND (SELECT COUNT(*) FROM system_logs WHERE category='sms' AND staff_id=? AND created_at>=datetime('now','-1 minute'))<30`).bind(invalid,id,a.actor.staffId,requestId,a.actor.staffId).run();
      return json({success:false,error:"A readable, valid customer mobile number is required."},400);
    }
    if(!selected&&!a.gatewayReady)return json({success:false,error:"SMS gateway is not configured."},503);
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(selected?JSON.stringify([selected.provider,message]):message))),v=>v.toString(16).padStart(2,"0")).join("");
    const requestPath="json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.request_id')";
    const existing=await a.db.prepare(`SELECT entity_id,staff_id,message FROM system_logs WHERE category='sms' AND ${requestPath}=? LIMIT 1`).bind(requestId).first<{entity_id:number;staff_id:number;message:string}>();
    if(existing){const state=JSON.parse(existing.message);if(existing.entity_id!==id||existing.staff_id!==a.actor.staffId||state.message_hash!==hash)return json({success:false,error:"Message request has already been used."},409);return json({success:state.status==="accepted",customer_id:id,status:state.status,error:state.status==="accepted"?undefined:"This message was already submitted. Check its status before sending again."},state.status==="accepted"?200:409);}
    if(!outage&&a.customer.sms_opted_out)return json({success:false,error:"Recipient has opted out of SMS."},403);
    if(!selected&&!await smsManualLiveAllowed(a.db,a.manualPolicy.deploymentLiveSetting,a.manualPolicy.vaultPresent))
      return json({success:false,skipped:true,error:"Manual SMS delivery is disabled."},403);
    const audit={action:"customer_sms",request_id:requestId,message_hash:hash,phone:"***"+a.phone.slice(-4),status:"sending",transport:selected?"vault":"legacy",...(selected?{provider:selected.provider,consent_confirmed:true}:{}),...(retention?{purpose:"retention",tenant:retention.tenant}:{}),...(outage?{outage_incident:outage.guard.incident,outage_phase:outage.guard.phase,outage_tenant:outage.guard.tenant,outage_channel:outage.guard.channel}:{})};
    // The claim and scope/contact recheck are one SQLite statement. A repeated
    // browser request cannot submit the same message to the gateway twice.
    const claim=await a.db.prepare(`INSERT INTO system_logs(level,category,message,entity_type,entity_id,staff_id)
      SELECT 'info','sms',?,'customer',c.id,? FROM customers c WHERE c.id=? AND c.archived_at IS NULL${a.scope}
      AND EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')
      AND COALESCE(NULLIF(c.phone,''),c.mobile_number,'')=? ${outage?outage.guard.sql:`AND NOT ${optedOutSql}`}
      ${retention?`AND ${retention.scope} AND EXISTS(SELECT 1 FROM customer_notification_consent consent WHERE consent.customer_id=c.id AND consent.sms_opt_in=1)
      AND NOT EXISTS(SELECT 1 FROM system_logs recent WHERE recent.category='sms' AND recent.entity_id=c.id AND datetime(recent.created_at)>=datetime('now','-1 day') AND json_extract(CASE WHEN json_valid(recent.message) THEN recent.message ELSE '{}' END,'$.purpose')='retention')`:''}
      AND NOT EXISTS(SELECT 1 FROM system_logs WHERE category='sms' AND ${requestPath}=?)
      AND (SELECT COUNT(*) FROM system_logs WHERE category='sms' AND staff_id=? AND created_at>=datetime('now','-1 minute'))<30`)
      .bind(JSON.stringify(audit),a.actor.staffId,id,...a.args,a.storedPhone,...(outage?.guard.args??[]),...(retention?.args??[]),requestId,a.actor.staffId).run();
    if(!claim.meta.changes)return json({success:false,error:"Message already submitted, customer changed, or sending limit reached. Refresh before continuing."},409);
    let consentCurrent=false;
    try{consentCurrent=Boolean(await a.db.prepare(`SELECT 1 FROM customers c WHERE c.id=? AND c.archived_at IS NULL${a.scope} AND COALESCE(NULLIF(c.phone,''),c.mobile_number,'')=? ${outage?outage.guard.sql:`AND NOT ${optedOutSql}`}`).bind(id,...a.args,a.storedPhone,...(outage?.guard.args??[])).first());}catch{/* Fail closed before provider I/O. */}
    if(outage&&consentCurrent){try{await import("../lib/outage-notice.server").then(m=>m.freshNoticeScope(input.context.cloudflare.env as SmsSuiteEnv,input.request,a.actor.staffId));}catch{consentCurrent=false;}}
    if(retention&&consentCurrent){
      try{const fresh=await retentionAccess(input.context.cloudflare.env,input.request);consentCurrent=(await retentionPreview(input.context.cloudflare.env,fresh,id)).smsAllowed;}catch{consentCurrent=false;}
    }
    const outcome:import("../lib/sms").SmsResult=!consentCurrent?{success:false,skipped:true,error:"Recipient consent or access changed"}:selected?await sendSmsViaVault(selected.ctx,selected.provider,a.phone,message,requestId):await sendSms(a.db,a.phone,message,requestId,a.manualPolicy),status=outcome.success?"accepted":outcome.skipped?"skipped_off":/^(?:(?:Gateway )?HTTP 4\d\d|Gateway rejected message)$/.test(outcome.error||"")?"rejected":"unknown";
    await a.db.prepare("UPDATE system_logs SET level=?,message=? WHERE id=? AND staff_id=? AND entity_id=?")
      .bind(outcome.success?"info":"warning",JSON.stringify({...audit,status,...diagnosticFields(outcome),...(!retention&&!outage?await retryEnvelope(selected,outcome,requestId,a.phone,message):{}),...(outcome.providerMessageId&&outcome.providerProfileId?{provider_message_id:outcome.providerMessageId,provider_profile_id:outcome.providerProfileId}:{}),...(outcome.providerHttpStatus!==undefined?{provider_http_status:outcome.providerHttpStatus,provider_response_shape:outcome.providerResponseShape}:{})}),claim.meta.last_row_id,a.actor.staffId,id).run();
    const auditEnv=input.context.cloudflare.env as SmsSuiteEnv;
    if(auditEnv.PAYMENT_POLICY_MODE==="owner_standalone"&&!auditEnv.PAYMENT_POLICY_TENANT_ID&&!auditEnv.PAYMENT_POLICY_DB)await projectSmsLog(a.db,auditEnv.PAYMENT_POLICY_MODE,claim.meta.last_row_id,"manual");
    return json({success:outcome.success,customer_id:id,status,message:outcome.success?"Message submitted to the SMS gateway.":undefined,error:outcome.success?undefined:outcome.skipped?(consentCurrent?"SMS module is disabled.":"Recipient consent or access changed."):"Delivery could not be confirmed. Check the gateway before sending again."},outcome.success?200:outcome.skipped?403:502);
  }catch(error){if(error instanceof Response)return error;throw error;}
}
