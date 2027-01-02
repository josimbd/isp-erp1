import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "../lib/auth.server";
import {installationTenant} from "../lib/installation-identity.server";
import {centralControls} from "../lib/enterprise-controls.server";
import {hrmFinanceScope} from "../lib/hrm-finance-scope.server";
import {advanceRecoveryReady,recoveredMinor} from "../lib/hrm-payroll-advance.server";
import {SALARY_ADVANCE_PERMISSIONS} from "../lib/hrm-salary-advance-permissions";

const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
const deny=(message:string,status:number)=>json({success:false,error:message},status);
const [view,create,approve,record]=SALARY_ADVANCE_PERMISSIONS;
const methods=new Set(["bank_transfer","cash","bkash","nagad","cheque","other"]);
const amountOkay=(value:unknown):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>0&&value<=100000000000;
const idOkay=(value:unknown):value is string=>typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const text=(v:unknown,max:number)=>typeof v==="string"&&v.trim().length<=max&&!/[\u0000-\u001f\u007f]/.test(v)?v.trim():null;
const currentDay=()=>new Date(Date.now()+21600000).toISOString().slice(0,10);
const dayOkay=(v:unknown):v is string=>typeof v==="string"&&/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v)&&!Number.isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v&&v<=currentDay();

async function contextFor(env:AuthEnv,request:Request){
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor)return deny("Authentication required",401);
 if(!hasPermission(actor,view))return deny("Salary advance viewing permission required.",403);
 const tenant=await installationTenant(env);
 const controls=await centralControls(env).catch(()=>null);
 if(!controls||controls["feature.hrm_salary_advances"]==="locked")return deny("Feature unavailable.",404);
 const key="enterprise."+tenant+".hrm_salary_advances";
 const inherited=controls["feature.hrm_salary_advances"]==="default_on";
 const choice=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<{value:string}>();
 if(choice?choice.value!=="on":!inherited)return deny("Feature unavailable.",404);
 const tables=await env.DB.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('hrm_salary_advances','hrm_salary_advance_receipts')").first<{n:number}>();
 if(tables?.n!==2)return deny("Salary advance storage is not installed.",503);
 // The local feature state is checked again at every final-write predicate.
 const gate="(EXISTS(SELECT 1 FROM settings WHERE key=? AND value='on') OR (?=1 AND NOT EXISTS(SELECT 1 FROM settings WHERE key=?)))";
 return {actor,tenant,gate,gateArgs:[key,inherited?1:0,key],recovered:await advanceRecoveryReady(env.DB)?recoveredMinor("a"):receiptTotals};
}

const receiptTotals="COALESCE((SELECT sum(r.amount_minor) FROM hrm_salary_advance_receipts r WHERE r.tenant_id=a.tenant_id AND r.advance_id=a.id AND r.kind='repayment'),0)";
const disbursed="EXISTS(SELECT 1 FROM hrm_salary_advance_receipts r WHERE r.tenant_id=a.tenant_id AND r.advance_id=a.id AND r.kind='disbursement')";
function audit(db:D1Database,actor:StaffSession,action:string,id:string,details:object){
 return db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'hrm.salary_advance.'||?,'hrm','salary_advance',?,? WHERE changes()=1")
  .bind(actor.staffId,action,id,JSON.stringify(details));
}

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 try{
  const c=await contextFor(env,request);if(c instanceof Response)return c;
  const {actor,tenant,recovered}=c,scope=hrmFinanceScope(actor,"a.staff_id"),employeeScope=hrmFinanceScope(actor,"s.id");
  const [staff,advances,receipts]=await Promise.all([
   hasPermission(actor,create)?env.DB.prepare("SELECT s.id,s.name FROM staff s WHERE s.is_active=1 AND "+employeeScope.sql+" ORDER BY s.name,s.id LIMIT 400").bind(...employeeScope.args).all():Promise.resolve({results:[]}),
   env.DB.prepare(`SELECT a.id,a.staff_id,s.name AS staff_name,a.amount_minor,a.reason,a.state,a.created_by,a.created_at,a.reviewed_by,a.reviewed_at,a.review_note,
    ${disbursed} AS disbursed,${recovered} AS repaid_minor FROM hrm_salary_advances a JOIN staff s ON s.id=a.staff_id WHERE a.tenant_id=? AND ${scope.sql}
    ORDER BY a.created_at DESC,a.id DESC LIMIT 401`).bind(tenant,...scope.args).all(),
   env.DB.prepare(`SELECT r.id,r.advance_id,r.kind,r.amount_minor,r.payment_method,r.payment_reference,r.payment_date,r.recorded_at,r.recorded_by
    FROM hrm_salary_advance_receipts r JOIN hrm_salary_advances a ON a.tenant_id=r.tenant_id AND a.id=r.advance_id WHERE r.tenant_id=? AND ${scope.sql} ORDER BY r.recorded_at DESC,r.id DESC LIMIT 801`).bind(tenant,...scope.args).all()
  ]);
  return json({success:true,staff:staff.results,advances:advances.results.slice(0,400),receipts:receipts.results.slice(0,800),more_advances:advances.results.length>400,more_receipts:receipts.results.length>800,actor_id:actor.staffId,
   canCreate:hasPermission(actor,create),canApprove:hasPermission(actor,approve),canRecord:hasPermission(actor,record)});
 }catch(e){return e instanceof Response?e:deny("Salary advance records unavailable.",503);}
}

export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return deny("POST required",405);
 if(!isSameOrigin(request))return deny("Invalid request origin",403);
 const env=context.cloudflare.env as AuthEnv,db=env.DB;
 let b:Record<string,unknown>;try{const p=await request.json();if(!p||typeof p!=="object"||Array.isArray(p))throw Error();b=p as Record<string,unknown>;}catch{return deny("Invalid request",400);}
 try{
  const c=await contextFor(env,request);if(c instanceof Response)return c;
  const {tenant,actor,gate,gateArgs,recovered}=c,id=b.id;
  if(!idOkay(id))return deny("Invalid request ID",400);
  if(b.operation==="create"){
   if(!hasPermission(actor,create))return deny("Request permission required.",403);
   const staffId=b.staff_id,reason=text(b.reason,500),amount=b.amount_minor;
   if(typeof staffId!=="number"||!Number.isSafeInteger(staffId)||staffId<1||!amountOkay(amount)||!reason)return deny("Enter employee, positive amount and reason.",400);
   const scope=hrmFinanceScope(actor,"s.id");
   const [result]=await db.batch([
    db.prepare("INSERT INTO hrm_salary_advances(tenant_id,id,staff_id,amount_minor,reason,created_by) SELECT ?,?,s.id,?,?,? FROM staff s WHERE s.id=? AND s.is_active=1 AND "+scope.sql+" AND "+gate+" ON CONFLICT(tenant_id,id) DO NOTHING")
     .bind(tenant,id,amount,reason,actor.staffId,staffId,...scope.args,...gateArgs),
    audit(db,actor,"request",id,{tenant_id:tenant,staff_id:staffId,amount_minor:amount})
   ]);
   if(result.meta.changes===1)return json({success:true,id},201);
   const existing=await db.prepare("SELECT a.id FROM hrm_salary_advances a WHERE a.tenant_id=? AND a.id=? AND a.staff_id=? AND a.amount_minor=? AND a.reason=? AND a.created_by=? AND "+hrmFinanceScope(actor,"a.staff_id").sql+" AND "+gate)
    .bind(tenant,id,staffId,amount,reason,actor.staffId,...hrmFinanceScope(actor,"a.staff_id").args,...gateArgs).first();
   return existing?json({success:true,id,replayed:true}):deny("Employee scope or request changed. Refresh.",409);
  }
  const scope=hrmFinanceScope(actor,"a.staff_id");
  if(b.operation==="approve"||b.operation==="reject"){
   if(!hasPermission(actor,approve))return deny("Independent review permission required.",403);
   const note=text(b.note,500),next=b.operation==="approve"?"approved":"rejected";
   if(!note)return deny("Enter a review note.",400);
   const [result]=await db.batch([
    db.prepare("UPDATE hrm_salary_advances AS a SET state=?,reviewed_by=?,reviewed_at=datetime('now'),review_note=? WHERE a.tenant_id=? AND a.id=? AND a.state='pending' AND a.created_by<>? AND a.staff_id<>? AND "+scope.sql+" AND "+gate)
     .bind(next,actor.staffId,note,tenant,id,actor.staffId,actor.staffId,...scope.args,...gateArgs),
    audit(db,actor,next,id,{tenant_id:tenant})
   ]);
   return result.meta.changes===1?json({success:true,id}):deny("Request unavailable, already reviewed, or cannot be reviewed by this employee.",409);
  }
  if(b.operation!=="disbursement"&&b.operation!=="repayment")return deny("Unknown operation",400);
  if(!hasPermission(actor,record))return deny("External evidence recording permission required.",403);
  const kind=b.operation,receiptId=b.receipt_id,amount=b.amount_minor,method=b.payment_method,reference=text(b.payment_reference,120),day=b.payment_date;
  if(!idOkay(receiptId)||!amountOkay(amount)||typeof method!=="string"||!methods.has(method)||!reference||reference.length<4||!dayOkay(day))return deny("Provide amount, method, verified reference and valid date.",400);
  // Payment evidence is immutable. No funds are transferred and no existing salary, settlement or accounting row is modified.
  // Existing salary/settlement references are excluded at admission to avoid importing those records as advances.
  const kindGuard=kind==="disbursement"?`NOT (${disbursed}) AND a.amount_minor=? AND date(a.reviewed_at,'+6 hours')<=?`:
   `${disbursed} AND a.amount_minor-${recovered}>=? AND EXISTS(SELECT 1 FROM hrm_salary_advance_receipts r WHERE r.tenant_id=a.tenant_id AND r.advance_id=a.id AND r.kind='disbursement' AND r.payment_date<=?)`;
  const [result]=await db.batch([
   db.prepare(`INSERT INTO hrm_salary_advance_receipts(tenant_id,id,advance_id,kind,amount_minor,payment_method,payment_reference,payment_date,recorded_by)
    SELECT a.tenant_id,?,a.id,?,?,?,?,?,? FROM hrm_salary_advances a
    WHERE a.tenant_id=? AND a.id=? AND a.state='approved' AND a.staff_id<>? AND a.reviewed_by<>? AND ${scope.sql} AND ${gate} AND ${kindGuard}
    AND NOT EXISTS(SELECT 1 FROM hrm_payroll_disbursements WHERE payment_method=? AND payment_reference=? COLLATE NOCASE)
    AND NOT EXISTS(SELECT 1 FROM hrm_final_settlements WHERE payment_method=? AND payment_reference=? COLLATE NOCASE)
    ON CONFLICT(tenant_id,id) DO NOTHING`)
    .bind(receiptId,kind,amount,method,reference,day,actor.staffId,tenant,id,actor.staffId,actor.staffId,...scope.args,...gateArgs,amount,day,method,reference,method,reference),
   audit(db,actor,kind,id,{tenant_id:tenant,receipt_id:receiptId,amount_minor:amount,payment_method:method})
  ]);
  if(result.meta.changes===1)return json({success:true,id,receipt_id:receiptId},201);
  const existing=await db.prepare(`SELECT r.id FROM hrm_salary_advance_receipts r JOIN hrm_salary_advances a ON a.tenant_id=r.tenant_id AND a.id=r.advance_id WHERE a.tenant_id=? AND a.id=? AND r.id=? AND r.kind=? AND r.amount_minor=? AND r.payment_method=? AND r.payment_reference=? AND r.payment_date=? AND r.recorded_by=? AND ${scope.sql} AND ${gate}`)
   .bind(tenant,id,receiptId,kind,amount,method,reference,day,actor.staffId,...scope.args,...gateArgs).first();
  return existing?json({success:true,id,receipt_id:receiptId,replayed:true}):deny("Request, scope, balance or reference changed. Refresh.",409);
 }catch(e){return e instanceof Response?e:deny("Could not record advance evidence; check unique reference or current status.",409);}
}
