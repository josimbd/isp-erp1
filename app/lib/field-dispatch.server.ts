import {getStaffSession,hasPermission,currentStaffPermissions,type AuthEnv,isSameOrigin} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {customerOtpHmacHex,getCustomerOtpSecret,normalizeBangladeshMobile,type CustomerOtpSecretEnv} from "./customer-onboarding-otp.server";
import {sendSms,isSmsModuleEnabled} from "./sms";
import {featureEnabled} from "./enterprise-controls.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "./customer-branch-scope.server";
import {fieldOnuProof,findFieldOnu,noPendingOnuSql,pendingOnuValidSql,stageOnuStatement} from "./field-onu.server";

type FieldEnv=AuthEnv & CustomerOtpSecretEnv & {SMS_VAULT_LIVE_ENABLED?:string};
function fail(message:string,status=400):never{throw new Response(message,{status,headers:{"Cache-Control":"no-store"}})}
const scope=`(?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL})`;
async function allBranches(db:D1Database,staff:number,role:string){
 return ["admin","super_admin"].includes(role)&&!await db.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(staff).first();
}
const audit=(db:D1Database,staff:number,tenant:string,task:number,action:string,detail:Record<string,unknown>)=>db.prepare(`
 INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
 SELECT ?,?,'field','field_task',?,? WHERE changes()=1`).bind(staff,action,String(task),JSON.stringify({tenant,...detail}));
export async function fieldActor(env:FieldEnv,request:Request){
 const user=await getStaffSession(env,request,false,{throwOnError:true});if(!user)fail("Sign in required",401);
 const manage=hasPermission(user,"field.dispatch.manage"),work=hasPermission(user,"field.dispatch.work");
 if(!work&&!manage)fail("Field permission required",403);
 return {user,manage,work,head:await allBranches(env.DB,user.staffId,user.role),tenant:await installationTenant(env)};
}
export async function fieldBoard(env:FieldEnv,request:Request){
 const {user,manage,work,head,tenant}=await fieldActor(env,request);
 const barcodeEnabled=await featureEnabled(env,"field_onu_barcode");
 const tasks=await env.DB.prepare(`SELECT f.id,f.kind,f.assigned_to,s.name AS technician,c.name AS customer,c.client_code,t.ticket_number,f.created_at,f.completed_at,
 b.onu_id,b.identifier_kind,b.identifier_value,b.confirmed_at AS onu_confirmed_at
 FROM field_dispatch_tasks f JOIN customers c ON c.id=f.customer_id JOIN staff s ON s.id=f.assigned_to
 LEFT JOIN tickets t ON t.id=f.ticket_id LEFT JOIN field_dispatch_onu_confirmations b ON b.tenant_id=f.tenant_id AND b.task_id=f.id
 WHERE f.tenant_id=? AND (?=1 OR f.assigned_to=?) AND c.archived_at IS NULL AND ${scope}
 ORDER BY (f.completed_at IS NULL) DESC,f.id DESC LIMIT 200`).bind(tenant,Number(manage),user.staffId,Number(head),user.staffId)
 .all<{id:number;kind:string;assigned_to:number;technician:string;customer:string;client_code:string;ticket_number:string|null;created_at:string;completed_at:string|null;onu_id:number|null;identifier_kind:string|null;identifier_value:string|null;onu_confirmed_at:string|null}>();
 const staff=manage?(await env.DB.prepare(`SELECT s.id,s.name FROM staff s WHERE s.is_active=1 AND (?=1 OR EXISTS(
 SELECT 1 FROM enterprise_staff_scopes a JOIN enterprise_staff_scopes b ON a.branch_id IS b.branch_id
 AND (a.pop_id IS NULL OR b.pop_id IS NULL OR a.pop_id=b.pop_id) WHERE a.staff_id=? AND b.staff_id=s.id)) ORDER BY s.name LIMIT 200`)
 .bind(Number(head),user.staffId).all<{id:number;name:string}>()).results:[];
 // A technician with an active assignment outside this manager's scope must
 // not reveal their global position through an unrelated visible assignment.
 const positions=manage?(await env.DB.prepare(`SELECT s.id,s.name,l.latitude,l.longitude,l.accuracy,l.observed_ms
 FROM field_dispatch_locations l JOIN staff s ON s.id=l.staff_id AND s.is_active=1
 JOIN field_dispatch_sharing sharing ON sharing.tenant_id=l.tenant_id AND sharing.staff_id=l.staff_id AND sharing.expires_ms>=?
 WHERE l.tenant_id=? AND l.observed_ms>=?
 AND EXISTS(SELECT 1 FROM field_dispatch_tasks f JOIN customers c ON c.id=f.customer_id
  WHERE f.tenant_id=l.tenant_id AND f.assigned_to=l.staff_id AND f.completed_at IS NULL AND c.archived_at IS NULL AND ${scope})
 AND NOT EXISTS(SELECT 1 FROM field_dispatch_tasks f JOIN customers c ON c.id=f.customer_id
  WHERE f.tenant_id=l.tenant_id AND f.assigned_to=l.staff_id AND f.completed_at IS NULL AND NOT ${scope})`)
 .bind(Date.now(),tenant,Date.now()-120000,Number(head),user.staffId,Number(head),user.staffId)
 .all<{id:number;name:string;latitude:number;longitude:number;accuracy:number;observed_ms:number}>()).results:[];
 return {tasks:barcodeEnabled?tasks.results:tasks.results.map(task=>({...task,onu_id:null,identifier_kind:null,identifier_value:null,onu_confirmed_at:null})),staff,positions,manage,work,staffId:user.staffId,ref:crypto.randomUUID(),
  canBindOnu:work&&hasPermission(user,"field.dispatch.onu.bind")&&barcodeEnabled,
  otpAvailable:!!getCustomerOtpSecret(env)&&await isSmsModuleEnabled(env.DB,env.SMS_VAULT_LIVE_ENABLED)};
}
export async function fieldChange(env:FieldEnv,request:Request,v:Record<string,unknown>){
 if(request.method!=="POST"||!isSameOrigin(request))fail("Same-origin POST required",403);
 const {user,manage,work,head,tenant}=await fieldActor(env,request),op=v.op,now=Date.now(),db=env.DB;
 const actorScope=[Number(head),user.staffId];
 if(op==="assign"){
  const tech=Number(v.staff),kind=v.kind,code=String(v.customer||"").trim(),ticket=kind==="support"?String(v.ticket||"").trim():null,ref=String(v.ref||"");
  if(!manage)fail("Dispatch permission required",403);
  if(!["connection","support"].includes(String(kind))||!Number.isSafeInteger(tech)||tech<1||!code||code.length>100||!/^[-\da-f]{36}$/i.test(ref))fail("Invalid assignment");
  const target=await db.prepare("SELECT role FROM staff WHERE id=? AND is_active=1").bind(tech).first<{role:string}>();
  if(!target)fail("Technician unavailable");
  const rights=await currentStaffPermissions(db,tech,target.role);if(!rights.includes("*")&&!rights.includes("field.dispatch.work"))fail("Technician needs field work permission");
  const targetHead=await allBranches(db,tech,target.role);
  const [res]=await db.batch([
   db.prepare(`INSERT OR IGNORE INTO field_dispatch_tasks(tenant_id,ref,kind,customer_id,ticket_id,assigned_to,created_by)
    SELECT ?,?,?,c.id,t.id,s.id,? FROM customers c JOIN staff s ON s.id=? AND s.is_active=1
    LEFT JOIN tickets t ON t.customer_id=c.id AND t.ticket_number=?
    WHERE c.client_code=? AND c.archived_at IS NULL AND ${scope} AND ${scope}
    AND (SELECT count(*) FROM customers unique_customer WHERE unique_customer.client_code=c.client_code AND unique_customer.archived_at IS NULL)=1
    AND (?='connection' OR (t.id IS NOT NULL AND t.status NOT IN ('closed','resolved')))`)
    .bind(tenant,ref,kind,user.staffId,tech,ticket,code,...actorScope,Number(targetHead),tech,kind),
   db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
    SELECT ?,'field.task.assigned','field','field_task',cast(id AS TEXT),? FROM field_dispatch_tasks WHERE tenant_id=? AND ref=? AND changes()=1`)
    .bind(user.staffId,JSON.stringify({tenant,staff:tech,kind}),tenant,ref)
  ]);
  if(!res.meta.changes)fail("Check the customer, open ticket and both staff Branch/POP assignments; this request may already exist",409);
  return {message:"Task assigned"};
 }
 if(!work)fail("Technician permission required",403);
 const ownActive=`SELECT 1 FROM field_dispatch_tasks f JOIN customers c ON c.id=f.customer_id WHERE f.tenant_id=? AND f.assigned_to=? AND f.completed_at IS NULL AND c.archived_at IS NULL AND ${scope}`;
 const ownParams=[tenant,user.staffId,...actorScope];
 if(op==="start"){
  const share=crypto.randomUUID();const r=await db.prepare(`INSERT INTO field_dispatch_sharing(tenant_id,staff_id,nonce,expires_ms)
   SELECT ?,?,?,? WHERE EXISTS(${ownActive}) ON CONFLICT(tenant_id,staff_id) DO UPDATE SET nonce=excluded.nonce,expires_ms=excluded.expires_ms`)
   .bind(tenant,user.staffId,share,now+8*3600000,...ownParams).run();
  if(!r.meta.changes)fail("An active assigned task in your Branch/POP is required",409);return {message:"Foreground location sharing started",share};
 }
 if(op==="stop"){
  await db.batch([db.prepare("DELETE FROM field_dispatch_sharing WHERE tenant_id=? AND staff_id=?").bind(tenant,user.staffId),
   db.prepare("DELETE FROM field_dispatch_locations WHERE tenant_id=? AND staff_id=?").bind(tenant,user.staffId)]);
  return {message:"Location sharing stopped"};
 }
 if(op==="position"){
  const {latitude,longitude,accuracy,stamp}=v;
  if(typeof latitude!=="number"||!Number.isFinite(latitude)||Math.abs(latitude)>90||typeof longitude!=="number"||!Number.isFinite(longitude)||Math.abs(longitude)>180||typeof accuracy!=="number"||!Number.isFinite(accuracy)||accuracy<0||accuracy>500||typeof stamp!=="number"||!Number.isSafeInteger(stamp)||now-stamp>90000||stamp>now+5000)fail("A fresh accurate position is required");
  const r=await db.prepare(`INSERT INTO field_dispatch_locations(tenant_id,staff_id,latitude,longitude,accuracy,observed_ms)
   SELECT ?,?,?,?,?,? WHERE EXISTS(${ownActive}) AND EXISTS(SELECT 1 FROM field_dispatch_sharing WHERE tenant_id=? AND staff_id=? AND nonce=? AND expires_ms>=?)
   ON CONFLICT(tenant_id,staff_id) DO UPDATE SET latitude=excluded.latitude,longitude=excluded.longitude,accuracy=excluded.accuracy,observed_ms=excluded.observed_ms
   WHERE excluded.observed_ms>field_dispatch_locations.observed_ms AND excluded.observed_ms-field_dispatch_locations.observed_ms>=30000`)
   .bind(tenant,user.staffId,latitude,longitude,accuracy,stamp,...ownParams,tenant,user.staffId,String(v.share||""),now).run();
  return {message:r.meta.changes?"Location shared":"No new location recorded"};
 }
 if(!["send","complete","scan_onu","clear_onu"].includes(String(op)))fail("Unknown action");
 const id=Number(v.task);if(!Number.isSafeInteger(id)||id<1)fail("Invalid task");
 const task=await db.prepare(`SELECT f.customer_id,f.otp_nonce,c.mobile_number,c.phone,b.onu_id,b.identifier_kind,b.identifier_value
 FROM field_dispatch_tasks f JOIN customers c ON c.id=f.customer_id
 LEFT JOIN field_dispatch_onu_confirmations b ON b.tenant_id=f.tenant_id AND b.task_id=f.id
 WHERE f.tenant_id=? AND f.id=? AND f.assigned_to=? AND f.completed_at IS NULL AND c.archived_at IS NULL AND ${scope}`)
 .bind(tenant,id,user.staffId,...actorScope)
 .first<{customer_id:number;otp_nonce:string|null;mobile_number:string|null;phone:string|null;onu_id:number|null;identifier_kind:string|null;identifier_value:string|null}>();
 if(!task)fail("Assigned task unavailable",404);
 const binding=task.onu_id===null?null:{onu_id:task.onu_id,identifier_kind:task.identifier_kind!,identifier_value:task.identifier_value!};
 const bindAllowed=async()=>hasPermission(user,"field.dispatch.onu.bind")&&await featureEnabled(env,"field_onu_barcode");
 const invalidate=db.prepare(`UPDATE field_dispatch_tasks AS f SET otp_nonce=NULL,otp_hash=NULL,otp_until=NULL,otp_attempts=0
  WHERE tenant_id=? AND id=? AND assigned_to=? AND completed_at IS NULL AND EXISTS(SELECT 1 FROM customers c WHERE c.id=f.customer_id AND c.archived_at IS NULL AND ${scope})`)
  .bind(tenant,id,user.staffId,...actorScope);
 if(op==="scan_onu"){
  if(!await bindAllowed())fail("ONU barcode binding is off or permission is missing",403);
  const found=await findFieldOnu(db,tenant,id,user.staffId,head,v.barcode);
  const [changed]=await db.batch([invalidate,stageOnuStatement(db,tenant,id,user.staffId,found.onu.id,found.identifier),
   audit(db,user.staffId,tenant,id,"field.onu.staged",{onu:found.onu.id})]);
  if(!changed.meta.changes)fail("Task changed; reload before scanning",409);
  return {message:`ONU ${found.identifier.value} verified on ${found.onu.olt_name} / ${found.onu.pon_port_key}. Request a new customer code to confirm the link.`};
 }
 if(op==="clear_onu"){
  await db.batch([invalidate,db.prepare("DELETE FROM field_dispatch_onu_confirmations WHERE tenant_id=? AND task_id=? AND confirmed_at IS NULL AND changes()=1").bind(tenant,id),
   audit(db,user.staffId,tenant,id,"field.onu.cleared",{})]);
  return {message:"Pending ONU selection cleared. Request a new completion code."};
 }
 if(binding){
  if(!await bindAllowed())fail("ONU binding is unavailable. Clear the pending ONU selection before completing this visit.",409);
  const candidate=await findFieldOnu(db,tenant,id,user.staffId,head,(binding.identifier_kind==="serial"?"SN:":"MAC:")+binding.identifier_value);
  if(candidate.onu.id!==binding.onu_id)fail("ONU observation changed. Scan the label again.",409);
 }
 const secret=getCustomerOtpSecret(env);if(!secret||!await isSmsModuleEnabled(db,op==="send"?env.SMS_VAULT_LIVE_ENABLED:undefined))fail("Customer OTP unavailable",503);
 const phone=normalizeBangladeshMobile(task.mobile_number||task.phone||"");if(!phone)fail("Customer mobile unavailable");
 const proof=fieldOnuProof(binding);
 const hash=(nonce:string,code:string)=>customerOtpHmacHex(secret,JSON.stringify(["field-task",tenant,id,task.customer_id,user.staffId,phone,nonce,code,proof]));
 if(op==="send"){
  const nonce = "v2:" + crypto.randomUUID();
  const random = new Uint16Array(1);
  do { crypto.getRandomValues(random); } while (random[0] >= 60000);
  const code = String(random[0] % 10000).padStart(4, "0");
  const reserve=await db.prepare(`UPDATE field_dispatch_tasks SET otp_nonce=?,otp_hash=NULL,otp_until=NULL,otp_attempts=0,last_send=?,send_count=CASE WHEN send_day=date('now') THEN send_count+1 ELSE 1 END,send_day=date('now')
   WHERE id=? AND tenant_id=? AND assigned_to=? AND completed_at IS NULL AND last_send<=? AND (send_day IS NULL OR send_day<>date('now') OR send_count<5)`)
   .bind(nonce,now,id,tenant,user.staffId,now-60000).run();
  if(!reserve.meta.changes)fail("Please wait before requesting another code",429);
  const sent=await sendSms(db,phone,"Field visit "+id+" completion code: "+code+". Valid for 5 minutes. Share only after the work is complete."+(binding?" This confirms ONU "+binding.identifier_value+".":""),undefined,{deploymentLiveSetting:env.SMS_VAULT_LIVE_ENABLED});
  if(!sent.success)fail("Code could not be delivered",503);
  await db.prepare("UPDATE field_dispatch_tasks SET otp_hash=?,otp_until=? WHERE id=? AND tenant_id=? AND otp_nonce=? AND completed_at IS NULL")
   .bind(await hash(nonce,code),now+300000,id,tenant,nonce).run();
  return {message:"Code sent to the registered customer"};
 }
 const value = typeof v.code === "string" ? v.code : "";
 if (!task.otp_nonce || !(task.otp_nonce.startsWith("v2:") ? /^\d{4}$/ : /^\d{6}$/).test(value))
   fail("Invalid or expired code",409);
 const signature=await hash(task.otp_nonce,value);
 const [updated]=await db.batch([
  db.prepare(`UPDATE field_dispatch_tasks AS f SET otp_attempts=otp_attempts+1,
   completed_at=CASE WHEN otp_hash=? AND (${noPendingOnuSql} OR ${pendingOnuValidSql}) THEN CURRENT_TIMESTAMP ELSE NULL END,
   otp_hash=CASE WHEN otp_hash=? OR otp_attempts>=4 THEN NULL ELSE otp_hash END
   WHERE id=? AND tenant_id=? AND assigned_to=? AND otp_nonce=? AND otp_hash IS NOT NULL AND otp_until>=? AND otp_attempts<5 AND completed_at IS NULL
   AND EXISTS(SELECT 1 FROM customers c WHERE c.id=f.customer_id AND c.archived_at IS NULL AND ${scope}) RETURNING completed_at`)
   .bind(signature,signature,id,tenant,user.staffId,task.otp_nonce,now,...actorScope),
  db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
   SELECT ?,'field.task.completed','field','field_task',cast(id AS TEXT),? FROM field_dispatch_tasks
   WHERE tenant_id=? AND id=? AND assigned_to=? AND otp_nonce=? AND completed_at IS NOT NULL AND changes()=1`)
   .bind(user.staffId,JSON.stringify({tenant,onu:binding?.onu_id??null}),tenant,id,user.staffId,task.otp_nonce),
  db.prepare(`INSERT INTO nms_onu_pppoe_mappings(onu_id,customer_id,pppoe_username,confidence,last_confirmed_at)
   SELECT b.onu_id,f.customer_id,c.username,'manual',CURRENT_TIMESTAMP FROM field_dispatch_tasks f
   JOIN customers c ON c.id=f.customer_id JOIN field_dispatch_onu_confirmations b ON b.tenant_id=f.tenant_id AND b.task_id=f.id
   WHERE f.tenant_id=? AND f.id=? AND f.assigned_to=? AND f.otp_nonce=? AND f.completed_at IS NOT NULL AND b.confirmed_at IS NULL AND changes()=1
   ON CONFLICT(onu_id) DO UPDATE SET customer_id=excluded.customer_id,pppoe_username=excluded.pppoe_username,confidence='manual',
    caller_id_mac=NULL,last_confirmed_at=excluded.last_confirmed_at,linked_at=CURRENT_TIMESTAMP WHERE nms_onu_pppoe_mappings.customer_id IS NULL`)
   .bind(tenant,id,user.staffId,task.otp_nonce),
  db.prepare(`UPDATE field_dispatch_onu_confirmations SET confirmed_at=CURRENT_TIMESTAMP
   WHERE tenant_id=? AND task_id=? AND confirmed_at IS NULL AND EXISTS(SELECT 1 FROM field_dispatch_tasks f
   JOIN customers c ON c.id=f.customer_id JOIN nms_onu_pppoe_mappings m ON m.customer_id=c.id AND m.onu_id=field_dispatch_onu_confirmations.onu_id
   WHERE f.tenant_id=field_dispatch_onu_confirmations.tenant_id AND f.id=field_dispatch_onu_confirmations.task_id
   AND f.assigned_to=? AND f.otp_nonce=? AND f.completed_at IS NOT NULL AND lower(trim(m.pppoe_username))=lower(trim(c.username)))`)
   .bind(tenant,id,user.staffId,task.otp_nonce),
  db.prepare(`DELETE FROM field_dispatch_locations WHERE tenant_id=? AND staff_id=? AND NOT EXISTS(${ownActive})`).bind(tenant,user.staffId,...ownParams),
  db.prepare(`DELETE FROM field_dispatch_sharing WHERE tenant_id=? AND staff_id=? AND NOT EXISTS(${ownActive})`).bind(tenant,user.staffId,...ownParams)
 ]);
 if(!(updated.results[0] as {completed_at?:string}|undefined)?.completed_at)fail("Invalid, expired or changed confirmation; request a new code if the ONU mapping changed",409);
 return {message:binding?"Visit completed and verified ONU linked with customer confirmation":"Visit completed with customer confirmation"};
}
