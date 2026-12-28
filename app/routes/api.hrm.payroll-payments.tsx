import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "../lib/auth.server";
import {hrmFinanceScope} from "../lib/hrm-finance-scope.server";
const json=(d:unknown,status=200)=>Response.json(d,{status,headers:{"Cache-Control":"no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const allowed=(s:StaffSession,p:string)=>admin(s)||hasPermission(s,p);
const monthOkay=(s:string)=>/^20\d{2}-(0[1-9]|1[0-2])$/.test(s);
const dayOkay=(s:unknown):s is string=>typeof s==="string"&&/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s)&&!Number.isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!allowed(s,"hrm.payroll.payment.view"))return json({success:false,error:"Payroll disbursement viewing permission required"},403);
 const month=new URL(request.url).searchParams.get("month")||new Date(Date.now()+21600000).toISOString().slice(0,7);
 if(!monthOkay(month))return json({success:false,error:"Use month YYYY-MM"},400);
 const scope=hrmFinanceScope(s,"p.staff_id");
 const [approved,paid]=await Promise.all([
  env.DB.prepare("SELECT p.id,p.staff_id,st.name AS staff_name,p.month,p.net_salary,p.status,p.approved_at,p.approved_by FROM payroll p JOIN staff st ON st.id=p.staff_id WHERE p.month=? AND p.status='approved' AND "+scope.sql+" ORDER BY st.name LIMIT 400").bind(month,...scope.args).all(),
  env.DB.prepare("SELECT d.id,d.payroll_id,d.staff_id,st.name AS staff_name,p.month,d.amount,d.payment_method,d.payment_reference,d.payment_date,d.note,d.recorded_by,d.recorded_at FROM hrm_payroll_disbursements d JOIN payroll p ON p.id=d.payroll_id JOIN staff st ON st.id=d.staff_id WHERE p.month=? AND "+scope.sql+" ORDER BY d.payment_date DESC,d.id DESC LIMIT 400").bind(month,...scope.args).all()
 ]);
 return json({success:true,month,approved:approved.results||[],payments:paid.results||[],canRecord:allowed(s,"hrm.payroll.payment.record"),
  note:"This ledger records verified external salary payments; submitting does not transfer money or connect to a payment gateway."});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return json({success:false,error:"POST required"},405);
 if(!isSameOrigin(request))return json({success:false,error:"Invalid request origin"},403);
 const env=context.cloudflare.env as AuthEnv,s=await getStaffSession(env,request);
 if(!s)return json({success:false,error:"Authentication required"},401);
 if(!allowed(s,"hrm.payroll.payment.record"))return json({success:false,error:"Salary payment recording permission required"},403);
 let b:Record<string,unknown>;try{const x=await request.json();if(!x||typeof x!=="object"||Array.isArray(x))throw Error();b=x as Record<string,unknown>;}catch{return json({success:false,error:"JSON required"},400);}
 if(b.operation!=="record")return json({success:false,error:"Unknown operation"},400);
 const id=Number(b.payroll_id),amount=Number(b.amount),method=String(b.payment_method||""),ref=typeof b.payment_reference==="string"?b.payment_reference.trim():"",
  day=b.payment_date,note=typeof b.note==="string"?b.note.trim():"";
 const today=new Date(Date.now()+21600000).toISOString().slice(0,10);
 if(!Number.isSafeInteger(id)||id<1||!Number.isFinite(amount)||amount<0||amount>1e9||Math.abs(Math.round(amount*100)-amount*100)>1e-6||
  !["bank_transfer","cash","bkash","nagad","cheque","other"].includes(method)||ref.length<4||ref.length>120||note.length>1000||!dayOkay(day)||day>today)
  return json({success:false,error:"Provide approved payroll ID, full amount, payment method, verified unique reference (4–120), valid date and optional note"},400);
 const scope=hrmFinanceScope(s,"p.staff_id"),writeScope=hrmFinanceScope(s,"payroll.staff_id");
 const row=await env.DB.prepare("SELECT p.id,p.staff_id,p.status,p.net_salary,p.approved_by,p.approved_at,p.month FROM payroll p WHERE p.id=? AND "+scope.sql).bind(id,...scope.args)
  .first<{id:number;staff_id:number;status:string;net_salary:number;approved_by:number|null;approved_at:string|null;month:string}>();
 if(!row)return json({success:false,error:"Payroll outside permitted Branch/POP or not found"},404);
 if(row.status!=="approved"||!row.approved_by||!row.approved_at)return json({success:false,error:"Only an independently approved salary can be recorded paid"},409);
 if(row.staff_id===s.staffId||Number(row.approved_by)===s.staffId)return json({success:false,error:"Cannot record your own salary or a salary you approved"},403);
 if(Math.abs(Number(row.net_salary||0)-amount)>0.009)return json({success:false,error:"Recorded amount must exactly match approved net salary; use authorized adjustments before approval"},409);
 if(day<row.month+"-01")return json({success:false,error:"Payment date cannot predate the payroll month"},400);
 try{
  const rs=await env.DB.batch([
   env.DB.prepare("INSERT INTO hrm_payroll_disbursements(payroll_id,staff_id,amount,payment_method,payment_reference,payment_date,note,recorded_by) SELECT id,staff_id,?,?,?,?,?,? FROM payroll WHERE id=? AND status='approved' AND approved_by=? AND approved_at=? AND staff_id=? AND net_salary=? AND "+writeScope.sql)
    .bind(amount,method,ref,day,note||null,s.staffId,id,row.approved_by,row.approved_at,row.staff_id,row.net_salary,...writeScope.args),
   env.DB.prepare("UPDATE payroll SET status='paid',paid_date=? WHERE id=? AND status='approved' AND changes()=1 AND EXISTS(SELECT 1 FROM hrm_payroll_disbursements WHERE payroll_id=? AND payment_reference=?)")
    .bind(day,id,id,ref),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,'hrm.payroll.record_paid','hrm','payroll',?,?,? WHERE changes()=1")
    .bind(s.staffId,String(id),JSON.stringify({status:"approved"}),JSON.stringify({status:"paid",amount,method,reference:ref,paid_date:day}))
  ]);
  if(Number(rs[0].meta.changes)!==1||Number(rs[1].meta.changes)!==1)return json({success:false,error:"Payroll was already paid or changed; please refresh"},409);
  return json({success:true,message:"External salary payment recorded and salary marked Paid. No funds were transferred by ERP."});
 }catch{return json({success:false,error:"Could not record payment; check duplicate reference or payroll status"},409);}
}
