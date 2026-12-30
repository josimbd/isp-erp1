import {revokeAccess} from "../lib/staff-revocation.server";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "../lib/auth.server";

const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const admin=(s:StaffSession)=>s.role==="admin"||s.role==="super_admin";
const permitted=(s:StaffSession,p:string)=>admin(s)||hasPermission(s,p);
const intId=(x:unknown)=>Number.isSafeInteger(Number(x))&&Number(x)>0?Number(x):null;
const validDate=(s:unknown):s is string=>typeof s==="string"&&/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s)&&!Number.isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const todayBd=()=>new Date(Date.now()+6*3600000).toISOString().slice(0,10);
const scopeSql=`EXISTS(SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer
 ON member.branch_id=viewer.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id)
 WHERE member.staff_id=s.id AND viewer.staff_id=?)`;
type StaffRow={id:number;name:string;role:string;is_active:number;hire_date:string|null;salary:number|null};
type Lifecycle={action:string;new_status:string;effective_date:string;id:number};
async function scopedStaff(env:AuthEnv,actor:StaffSession,staffId:number){
 return env.DB.prepare("SELECT s.id,s.name,s.role,s.is_active,s.hire_date,s.salary FROM staff s WHERE s.id=? AND (?=1 OR (s.role NOT IN ('admin','super_admin') AND "+scopeSql+"))")
 .bind(staffId,admin(actor)?1:0,actor.staffId).first<StaffRow>();
}
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,request);
 if(!actor)return reply({success:false,error:"Authentication required"},401);
 if(!permitted(actor,"hrm.staff.lifecycle.view"))return reply({success:false,error:"Lifecycle history permission required"},403);
 const staffId=intId(new URL(request.url).searchParams.get("staff_id"));
 if(!staffId)return reply({success:false,error:"Staff ID required"},400);
 const staff=await scopedStaff(env,actor,staffId);
 if(!staff)return reply({success:false,error:"Staff not found within authorized Branch/POP"},404);
 const [ev,period]=await Promise.all([
  env.DB.prepare("SELECT id,action,effective_date,reason,previous_status,new_status,actor_staff_id,salary_before,salary_after,created_at FROM hrm_staff_lifecycle_events WHERE staff_id=? ORDER BY id DESC LIMIT 100").bind(staffId).all(),
  env.DB.prepare("SELECT id,start_date,end_date,end_type,exit_reason,start_salary,end_salary,started_by,ended_by FROM hrm_employment_periods WHERE staff_id=? ORDER BY id DESC LIMIT 100").bind(staffId).all()
 ]);
 const latest=(ev.results||[])[0] as {new_status:string}|undefined;
 const status=latest?.new_status||(staff.is_active?"active":"inactive");
 return reply({success:true,staff:{id:staff.id,name:staff.name,role:staff.role,is_active:staff.is_active,current_status:status,original_hire_date:staff.hire_date},events:ev.results||[],periods:period.results||[],
  canManage:permitted(actor,"hrm.staff.lifecycle.manage"),canRejoin:permitted(actor,"hrm.staff.lifecycle.rehire"),
  canChangeSalary:permitted(actor,"hrm.staff.salary.manage"),note:"Historical payroll and attendance are never deleted. Rejoining restores the existing account permissions; admin authorization is required."});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST")return reply({success:false,error:"POST required"},405);
 if(!isSameOrigin(request))return reply({success:false,error:"Invalid origin"},403);
 const env=context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,request);
 if(!actor)return reply({success:false,error:"Authentication required"},401);
 let body:Record<string,unknown>;
 try{const x=await request.json();if(!x||typeof x!=="object"||Array.isArray(x))throw Error();body=x as Record<string,unknown>;}catch{return reply({success:false,error:"Valid JSON required"},400);}
 const staffId=intId(body.staff_id),op=body.operation,reason=typeof body.reason==="string"?body.reason.trim():"";
 const day=body.effective_date??todayBd();
 if(!staffId||!["resign","terminate","suspend","resume","rejoin"].includes(String(op))||reason.length<5||reason.length>1000||!validDate(day)||day>todayBd())
  return reply({success:false,error:"Choose staff, valid action, effective date (not future), and reason (5–1000 characters)"},400);
 if(!permitted(actor,op==="rejoin"?"hrm.staff.lifecycle.rehire":"hrm.staff.lifecycle.manage"))
  return reply({success:false,error:"Permission required for this staff lifecycle action"},403);
 if(staffId===actor.staffId)return reply({success:false,error:"You cannot change your own employment status"},403);
 const staff=await scopedStaff(env,actor,staffId);
 if(!staff)return reply({success:false,error:"Staff not found in your assigned Branch/POP scope"},404);
 if(["admin","super_admin"].includes(staff.role))return reply({success:false,error:"Administrator accounts must be handled through the Security administrator workflow"},403);
 const latest=await env.DB.prepare("SELECT id,action,new_status,effective_date FROM hrm_staff_lifecycle_events WHERE staff_id=? ORDER BY id DESC LIMIT 1").bind(staffId).first<Lifecycle>();
 const oldStatus=latest?.new_status||(staff.is_active?"active":"inactive");
 const available:Record<string,string[]>={
  resign:["active","suspended"],terminate:["active","suspended"],suspend:["active"],resume:["suspended"],rejoin:["resigned","terminated","inactive"]
 };
 if(!available[String(op)].includes(oldStatus))return reply({success:false,error:"Not a valid transition from "+oldStatus+" to "+String(op)},409);
 if(op==="rejoin"&&day!==todayBd())return reply({success:false,error:"For security, rejoining and account reactivation must use today's date"},400);
 const next=op==="resign"?"resigned":op==="terminate"?"terminated":op==="suspend"?"suspended":"active";
 const newActive=next==="active"?1:0;
 let salaryAfter=Number(staff.salary||0);
 if(Object.prototype.hasOwnProperty.call(body,"salary")){
  if(op!=="rejoin"||!permitted(actor,"hrm.staff.salary.manage"))return reply({success:false,error:"Only authorized rejoining salary changes are allowed"},403);
  const value=Number(body.salary);
  if(!Number.isFinite(value)||value<0||value>1e9||Math.abs(Math.round(value*100)-value*100)>1e-6)return reply({success:false,error:"Salary must be a valid BDT amount with up to two decimals"},400);
  salaryAfter=value;
 }
 const initialDate=validDate(staff.hire_date)&&staff.hire_date<=day?staff.hire_date:day;
 const clauses=[env.DB.prepare("UPDATE staff SET is_active=?,salary=? WHERE id=? AND is_active=?").bind(newActive,salaryAfter,staffId,Number(staff.is_active))];
 if(!newActive)clauses.push(revokeAccess(env.DB,actor.staffId,"staff",staffId));
 // If an existing active employment episode has not been recorded yet, archive the original hire period first.
 if(oldStatus==="active"||oldStatus==="suspended")clauses.push(
  env.DB.prepare("INSERT INTO hrm_employment_periods(staff_id,start_date,start_salary,started_by) SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM hrm_employment_periods WHERE staff_id=? AND end_date IS NULL)")
   .bind(staffId,initialDate,Number(staff.salary||0),actor.staffId,staffId)
 );
 if(op==="resign"||op==="terminate")clauses.push(
  env.DB.prepare("UPDATE hrm_employment_periods SET end_date=?,end_type=?,exit_reason=?,end_salary=?,ended_by=? WHERE staff_id=? AND end_date IS NULL")
   .bind(day,op==="resign"?"resigned":"terminated",reason,Number(staff.salary||0),actor.staffId,staffId)
 );
 if(op==="rejoin")clauses.push(
  env.DB.prepare("INSERT INTO hrm_employment_periods(staff_id,start_date,start_salary,started_by) VALUES(?,?,?,?)")
   .bind(staffId,day,salaryAfter,actor.staffId)
 );
 clauses.push(env.DB.prepare("INSERT INTO hrm_staff_lifecycle_events(staff_id,action,effective_date,reason,previous_status,new_status,actor_staff_id,salary_before,salary_after) VALUES(?,?,?,?,?,?,?,?,?)")
  .bind(staffId,op,day,reason,oldStatus,next,actor.staffId,Number(staff.salary||0),salaryAfter));
 clauses.push(env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'hrm.staff.lifecycle.change','hrm','staff',?,?,?)")
  .bind(actor.staffId,String(staffId),JSON.stringify({status:oldStatus,is_active:staff.is_active,salary:staff.salary}),JSON.stringify({status:next,is_active:newActive,effective_date:day,operation:op,reason,salary:salaryAfter})));
 try{
  const results=await env.DB.batch(clauses);
  if(Number(results[0]?.meta?.changes||0)!==1) return reply({success:false,error:"Another staff status update occurred; please refresh"},409);
 }catch{
  return reply({success:false,error:"Status change failed safely. Check employment history and retry."},409);
 }
 return reply({success:true,message:op==="rejoin"?"Rejoined with original Staff ID; prior records retained, login access reactivated.":op==="resume"?"Employee resumed; existing employment period retained.":"Employment status updated; new login/attendance blocked until authorized reactivation.",status:next,staff_id:staffId});
}
