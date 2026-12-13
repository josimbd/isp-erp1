import { StudioTable } from "../components/StudioTable";
import { useState } from "react";
import { Form, Link, data, redirect, useActionData, useLoaderData, useNavigation } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type StaffSession } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { canSchedule, cancelCustomerSchedule, createCustomerSchedule, customerScheduleRows,
 schedulerCustomer, schedulerEligibility, schedulerKind, schedulerPackages, schedulerSchemaReady, schedulerSnapshotKey,
 schedulerUnavailable, schedulerSourceAccess, schedulerPermissionError, type ScheduleKind } from "../lib/customer-scheduler.server";
import { useUiLanguage } from "../lib/use-ui-language";
import { formatPingTimestamp } from "../lib/ping-timestamp";

const noStore={"Cache-Control":"no-store"};
const isAdmin=(session:StaffSession)=>session.role==="admin"||session.role==="super_admin";
const idValue=(value:unknown)=>/^\d+$/.test(String(value||""))&&Number.isSafeInteger(Number(value))&&Number(value)>0?Number(value):null;
function contextFor(request:Request){
 const url=new URL(request.url),raw=url.searchParams.get("kind"),kind=schedulerKind(raw);
 if(raw&&!kind)throw new Response("Invalid schedule kind",{status:400,headers:noStore});
 const customerId=idValue(url.searchParams.get("customer_id"));
 if((kind||url.searchParams.has("customer_id"))&&!customerId)throw new Response("Select a valid customer",{status:400,headers:noStore});
 const from=url.searchParams.get("from");
 const back=from==="billing"?"/billing/list":from==="monitoring"?"/network/online-clients":"/customers";
 return {kind,customerId,back,from:from==="billing"||from==="monitoring"?from:"clients"};
}
async function sessionFor(env:Env,request:Request,write=false){
 const session=await getStaffSession(env,request);
 if(!session)throw new Response("Unauthorized",{status:401,headers:noStore});
 if(!hasPermission(session,"customers.view")||(write&&!hasPermission(session,"customers.update")))
  throw new Response("Customer permission required",{status:403,headers:noStore});
 return session;
}
async function scopedCustomer(db:D1Database,session:StaffSession,id:number){
 return db.prepare(`SELECT c.id,c.name,c.username FROM customers c WHERE c.id=? AND c.archived_at IS NULL
  AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL})`).bind(id,isAdmin(session)?1:0,session.staffId).first<{id:number;name:string;username:string|null}>();
}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as Env,session=await sessionFor(env,request),view=contextFor(request);
 if(view.kind){
  if(!canSchedule(session))throw new Response("Customer and MikroTik permissions required",{status:403,headers:noStore});
  if(!(await schedulerSourceAccess(env.DB,session,view.kind)).allowed)throw new Response(schedulerPermissionError,{status:403,headers:noStore});
  const identity=await scopedCustomer(env.DB,session,view.customerId!);
  if(!identity)throw new Response("Customer unavailable in your assigned Branch/POP",{status:404,headers:noStore});
  const ready=await schedulerSchemaReady(env.DB);
  if(!ready)return data({...view,ready:false,customer:identity,eligibility:schedulerUnavailable,packages:[],schedules:[],snapshotKey:"",number:"",customers:[],staff:[],canWrite:false},{headers:noStore});
  const customer=await schedulerCustomer(env.DB,session,view.customerId!);
  if(!customer)throw new Response("Customer unavailable in your assigned Branch/POP",{status:404,headers:noStore});
  const [packages,schedules]=await Promise.all([
   view.kind==="package"&&customer.router_id?schedulerPackages(env.DB,Number(customer.router_id)):Promise.resolve([]),
   customerScheduleRows(env.DB,view.customerId!,view.kind)
  ]);
  const publicCustomer={id:customer.id,name:customer.name,username:customer.username,
   desired_state:customer.control_username===String(customer.username||"").trim()?customer.desired_state:null,
   ...(view.kind==="package"?{package_id:customer.package_id,package_name:customer.package_name,monthly_bill:customer.monthly_bill}:{})};
  return data({...view,ready:true,customer:publicCustomer,eligibility:schedulerEligibility(customer,view.kind),packages,schedules,
   snapshotKey:await schedulerSnapshotKey(customer),number:"JBD-SCH-"+crypto.randomUUID(),customers:[],staff:[],canWrite:true},{headers:noStore});
 }
 const ready=await schedulerSchemaReady(env.DB);
 const [customers,staff,schedules]=await Promise.all([
  env.DB.prepare(`SELECT c.id,c.name,c.phone FROM customers c WHERE c.archived_at IS NULL AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL}) ORDER BY c.name LIMIT 1000`)
   .bind(isAdmin(session)?1:0,session.staffId).all(),
  env.DB.prepare(`SELECT st.id,st.name FROM staff st WHERE st.is_active=1 AND (?=1 OR st.id=? OR EXISTS(
   SELECT 1 FROM staff_branch_scopes theirs JOIN staff_branch_scopes mine ON mine.staff_id=? AND mine.branch_id=theirs.branch_id
   AND (mine.pop_id IS NULL OR theirs.pop_id IS NULL OR mine.pop_id=theirs.pop_id) WHERE theirs.staff_id=st.id)) ORDER BY st.name LIMIT 500`)
   .bind(isAdmin(session)?1:0,session.staffId,session.staffId).all(),
  env.DB.prepare(`SELECT s.id,s.schedule_number,s.customer_id,s.purpose,s.scheduled_at,s.status,c.name AS customer_name,c.phone,st.name AS staff_name
   FROM customer_schedules s JOIN customers c ON c.id=s.customer_id LEFT JOIN staff st ON st.id=s.assigned_staff_id
   WHERE c.archived_at IS NULL AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL}) ${ready?"AND s.action_kind='appointment'":""} ORDER BY s.scheduled_at DESC LIMIT 200`)
   .bind(isAdmin(session)?1:0,session.staffId).all()
 ]);
 return data({...view,ready:true,customer:null,eligibility:null,packages:[],schedules:schedules.results||[],snapshotKey:"",number:"",
  customers:customers.results||[],staff:staff.results||[],canWrite:hasPermission(session,"customers.update")},{headers:noStore});
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as Env;
 if(request.method!=="POST")return data({error:"Method not allowed"},{status:405,headers:noStore});
 const authorizationStartedAt=Date.now();
 const session=await sessionFor(env,request,true),view=contextFor(request);
 if(!isSameOrigin(request))return data({error:"Invalid request origin"},{status:403,headers:noStore});
 const content=request.headers.get("Content-Type")||"";
 if(!content.includes("application/x-www-form-urlencoded")&&!content.includes("multipart/form-data"))return data({error:"Form data required"},{status:415,headers:noStore});
 let form:FormData;try{form=await request.formData();}catch{return data({error:"Invalid form data"},{status:400,headers:noStore});}
 const customerId=idValue(form.get("customer_id"));
 if(!customerId||(view.customerId&&view.customerId!==customerId))return data({error:"This form belongs to the selected customer. Reload their scheduler."},{status:400,headers:noStore});
 if(view.kind){
  if(String(form.get("kind"))!==view.kind||!canSchedule(session))return data({error:"Schedule permission or kind is invalid"},{status:403,headers:noStore});
  const intent=String(form.get("intent")||"create");
  if(intent==="cancel"){
   const id=idValue(form.get("schedule_id")),version=idValue(form.get("expected_version"));
   if(!id||!version)return data({error:"Reload the schedule before cancelling"},{status:400,headers:noStore});
   const result=await cancelCustomerSchedule(env.DB,session,customerId,view.kind,id,version,authorizationStartedAt);
   return data(result.success?{success:true,message:"Schedule cancelled before execution."}:{error:result.error},{status:result.status||200,headers:noStore});
  }
  if(intent!=="create"||form.get("confirmed")!=="yes")return data({error:"Review and confirm this customer's scheduled change."},{status:400,headers:noStore});
  const state=String(form.get("target_state")||"");
  const result=await createCustomerSchedule(env.DB,session,{kind:view.kind,customerId,
   scheduledAt:String(form.get("scheduled_at")||""),snapshotKey:String(form.get("snapshot_key")||""),
   targetPackageId:idValue(form.get("target_package_id")),targetState:state==="on"||state==="off"?state:null,
   notes:String(form.get("notes")||"").trim(),number:String(form.get("schedule_number")||"")},new Date(),authorizationStartedAt);
  return data(result.success?{success:true,message:result.duplicate?"This schedule was already recorded. Check its current result below.":"Schedule saved. The customer and your access will be checked again at execution."}:{error:result.error},{status:result.status||200,headers:noStore});
 }
 const customer=await scopedCustomer(env.DB,session,customerId);
 if(!customer)return data({error:"Customer unavailable in your assigned Branch/POP"},{status:404,headers:noStore});
 const purpose=String(form.get("purpose")||""),scheduledAt=String(form.get("scheduled_at")||""),notes=String(form.get("notes")||"").trim();
 if(!["installation","maintenance","complaint_visit","relocation","other"].includes(purpose)||notes.length>1500)
  return data({error:"Choose a valid visit purpose and notes up to 1,500 characters."},{status:400,headers:noStore});
 const milliseconds=Date.parse(scheduledAt+":00+06:00");
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(scheduledAt)||!Number.isFinite(milliseconds)||new Date(milliseconds+6*3600000).toISOString().slice(0,16)!==scheduledAt)
  return data({error:"Enter a valid Bangladesh date and time."},{status:400,headers:noStore});
 const assignedRaw=String(form.get("assigned_staff_id")||""),assignedId=idValue(assignedRaw);
 if(assignedRaw&&!assignedId)return data({error:"Choose an active staff member."},{status:400,headers:noStore});
 if(assignedId){
  const allowed=await env.DB.prepare(`SELECT st.id FROM staff st WHERE st.id=? AND st.is_active=1 AND (?=1 OR st.id=? OR EXISTS(
   SELECT 1 FROM staff_branch_scopes theirs JOIN staff_branch_scopes mine ON mine.staff_id=? AND mine.branch_id=theirs.branch_id
   AND (mine.pop_id IS NULL OR theirs.pop_id IS NULL OR mine.pop_id=theirs.pop_id) WHERE theirs.staff_id=st.id))`)
   .bind(assignedId,isAdmin(session)?1:0,session.staffId,session.staffId).first();
  if(!allowed)return data({error:"Staff member unavailable in your assigned Branch/POP."},{status:403,headers:noStore});
 }
 const number="JBD-SCH-"+crypto.randomUUID();
 const saved=await env.DB.batch([
  env.DB.prepare(`INSERT INTO customer_schedules(schedule_number,customer_id,assigned_staff_id,purpose,scheduled_at,notes)
   SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM customers c WHERE c.id=? AND c.archived_at IS NULL AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL}))`)
   .bind(number,customerId,assignedId,purpose,scheduledAt.replace("T"," ")+":00",notes||null,customerId,isAdmin(session)?1:0,session.staffId),
  env.DB.prepare(`INSERT INTO customer_audit_logs(customer_id,actor_staff_id,action,changes_json) SELECT ?,?,'customer-appointment-created',? WHERE changes()=1`)
   .bind(customerId,session.staffId,JSON.stringify({schedule:number,purpose,scheduled_at_dhaka:scheduledAt,assigned_staff_id:assignedId}))
 ]);
 if(Number(saved[0].meta?.changes)!==1)return data({error:"Customer scope changed. Reload before scheduling."},{status:409,headers:noStore});
 return redirect("/customers/scheduler");
}

function AutomaticSchedule({view}:{view:any}){
 const result=useActionData<typeof action>() as {error?:string;message?:string}|undefined,navigation=useNavigation();
 const [selectedPackage,setSelectedPackage]=useState(""),[targetState,setTargetState]=useState("");
 const pending=navigation.state!=="idle",kind=view.kind as ScheduleKind,customer=view.customer;
 const target=view.packages.find((pkg:any)=>String(pkg.id)===selectedPackage);
 return <>
  <header className="customer-scheduler-identity"><strong>{customer.name}</strong><span>#{customer.id}{customer.username?" · "+customer.username:""}</span></header>
  <nav aria-label="Customer scheduling"><Link to={`?customer_id=${customer.id}&kind=package&from=${view.from}`} data-menu-key="package-scheduler">Package Scheduler</Link><Link to={`?customer_id=${customer.id}&kind=status&from=${view.from}`} data-menu-key="status-scheduler">Status Scheduler</Link></nav>
  {result?.error&&<p className="scheduler-message" role="alert">{result.error}</p>}{result?.message&&<p className="scheduler-message" role="status">{result.message}</p>}
  <section className="scheduler-panel">
   <h2>{kind==="package"?"Schedule a package change":"Schedule Internet ON / OFF"}</h2>
   <p>{kind==="package"?"Change this client's package, monthly bill and verified MikroTik profile at the chosen time. Existing invoices stay as issued; the current Internet ON/OFF setting is preserved.":"Change this client's PPPoE Internet setting at the chosen time. Billing lifecycle, invoices and payments stay unchanged."}</p>
   <p className="scheduler-muted">Time zone: Bangladesh (Asia/Dhaka). The scheduler checks every five minutes. It blocks stale changes and schedules missed by more than 15 minutes. A change made after scheduling, including another scheduled change, requires the remaining schedule to be reviewed and created again.</p>
   {view.eligibility?<p className="scheduler-message" role="status">{view.eligibility}</p>:<Form method="post" className="scheduler-form" key={view.number}>
    <input type="hidden" name="customer_id" value={customer.id}/><input type="hidden" name="kind" value={kind}/><input type="hidden" name="intent" value="create"/>
    <input type="hidden" name="snapshot_key" value={view.snapshotKey}/><input type="hidden" name="schedule_number" value={view.number}/>
    {kind==="package"?<label>New package<select name="target_package_id" required value={selectedPackage} onChange={event=>setSelectedPackage(event.target.value)} data-menu-key="schedule-target-package"><option value="">Select a different package</option>{view.packages.filter((pkg:any)=>pkg.id!==customer.package_id).map((pkg:any)=><option key={pkg.id} value={pkg.id}>{pkg.name} · ৳{Number(pkg.price).toFixed(2)}/month</option>)}</select></label>
     :<label>Internet setting<select name="target_state" required value={targetState} onChange={event=>setTargetState(event.target.value)} data-menu-key="schedule-internet-state"><option value="">Select ON or OFF</option><option value="on" disabled={customer.desired_state==="on"}>Internet ON</option><option value="off" disabled={customer.desired_state==="off"}>Internet OFF</option></select></label>}
    <label>Date and time in Bangladesh<input name="scheduled_at" type="datetime-local" required data-menu-key="schedule-date-time"/></label>
    <label className="scheduler-wide">Notes<textarea name="notes" maxLength={1500} rows={2} data-menu-key="schedule-notes"/></label>
    <p className="scheduler-wide scheduler-preview">{kind==="package"?`Current: ${customer.package_name||"No package"} · ৳${Number(customer.monthly_bill||0).toFixed(2)}/month. ${target?`Scheduled: ${target.name} · ৳${Number(target.price).toFixed(2)}/month. Internet remains ${String(customer.desired_state).toUpperCase()}.`:"Choose a package to review its monthly bill."}`:`Current requested Internet setting: ${customer.desired_state?String(customer.desired_state).toUpperCase():"Unknown"}. ${targetState?"Scheduled setting: "+targetState.toUpperCase()+".":"Choose ON or OFF."}`}</p>
    <label className="scheduler-wide scheduler-confirm"><input type="checkbox" name="confirmed" value="yes" required data-menu-key="schedule-confirm"/>I confirm this scheduled change for {customer.name} (#{customer.id}).</label>
    <button type="submit" disabled={pending} data-menu-key="create-customer-schedule">{pending?"Saving…":"Save Schedule"}</button>
   </Form>}
  </section>
  {view.ready&&<section className="scheduler-panel"><h2>Recent {kind==="package"?"package":"Internet"} schedules</h2><Link to={`?customer_id=${customer.id}&kind=${kind}&from=${view.from}`} data-menu-key="refresh-customer-schedules">Refresh results</Link>
   <div className="scheduler-table-wrap"><StudioTable tableId="t1"><thead><tr><th>Scheduled time (Bangladesh)</th><th>Change</th><th>Result</th><th>Action</th></tr></thead><tbody>{view.schedules.map((schedule:any)=><tr key={schedule.id}><td>{formatPingTimestamp(schedule.scheduled_at)}<small>{schedule.schedule_number}</small></td><td>{kind==="package"?`${schedule.target_package_name||"Package"} · ৳${Number(schedule.target_price||0).toFixed(2)}/month`:`Internet ${String(schedule.target_connection_state||"").toUpperCase()}`}</td><td><strong>{schedule.result_state==="queued"?(schedule.router_confirmed?"Router confirmed":schedule.command_status==="failed"?"Router request failed":schedule.command_status==="completed"?"Router acknowledged · Check result":"Queued · Awaiting router"):schedule.result_state}</strong><small>{schedule.result_message}</small>{schedule.command_error&&<small>{schedule.command_error}</small>}</td><td>{schedule.status==="scheduled"&&<Form method="post"><input type="hidden" name="customer_id" value={customer.id}/><input type="hidden" name="kind" value={kind}/><input type="hidden" name="intent" value="cancel"/><input type="hidden" name="schedule_id" value={schedule.id}/><input type="hidden" name="expected_version" value={schedule.version}/><button type="submit" disabled={pending} data-menu-key="cancel-customer-schedule">Cancel schedule</button></Form>}</td></tr>)}{!view.schedules.length&&<tr><td colSpan={4}>No schedules for this customer yet.</td></tr>}</tbody></StudioTable></div>
  </section>}
 </>;
}
export default function CustomerSchedulerPage(){
 const {t}=useUiLanguage(),view=useLoaderData<typeof loader>() as any,result=useActionData<typeof action>() as {error?:string}|undefined;
 return <main className="customer-scheduler"><Link to={view.back}>{t("← Back to client list")}</Link><h1>{view.kind==="package"?"Package Scheduler":view.kind==="status"?"Status Scheduler":t("Customer Scheduler")}</h1>
  {view.kind?<AutomaticSchedule key={`${view.customer.id}:${view.kind}`} view={view}/>:<>
   <p>{t("Schedule customer installation, maintenance and visits.")}</p>{result?.error&&<p role="alert" className="scheduler-message">{result.error}</p>}
   {view.canWrite&&<section className="scheduler-panel"><Form method="post" className="scheduler-form"><label>{t("Customer")}<select name="customer_id" required defaultValue={view.customerId||""}><option value="">{t("Select customer")}</option>{view.customers.map((customer:any)=><option key={customer.id} value={customer.id}>#{customer.id} · {customer.name} · {customer.phone}</option>)}</select></label><label>{t("Visit Purpose")}<select name="purpose" required>{["installation","maintenance","complaint_visit","relocation","other"].map(purpose=><option key={purpose} value={purpose}>{purpose.replaceAll("_"," ")}</option>)}</select></label><label>{t("Date and time (Bangladesh)")}<input name="scheduled_at" type="datetime-local" required/></label><label>{t("Assign Staff")}<select name="assigned_staff_id"><option value="">{t("Unassigned")}</option>{view.staff.map((staff:any)=><option key={staff.id} value={staff.id}>{staff.name}</option>)}</select></label><label className="scheduler-wide">{t("Notes")}<textarea name="notes" maxLength={1500}/></label><button type="submit" data-menu-key="create-customer-appointment">{t("Create Schedule")}</button></Form></section>}
   <section className="scheduler-panel"><h2>{t("Schedules")}</h2><div className="scheduler-table-wrap"><StudioTable tableId="t2"><thead><tr>{["Schedule","Customer","Purpose","Date & Time","Staff","Status"].map(label=><th key={label}>{t(label)}</th>)}</tr></thead><tbody>{view.schedules.map((schedule:any)=><tr key={schedule.id}>{[schedule.schedule_number,schedule.customer_name,schedule.purpose.replaceAll("_"," "),schedule.scheduled_at,schedule.staff_name||"Unassigned",schedule.status].map((value:any,index:number)=><td key={index}>{value}</td>)}</tr>)}{!view.schedules.length&&<tr><td colSpan={6}>{t("No schedules yet.")}</td></tr>}</tbody></StudioTable></div></section>
  </>}
  <style>{`.customer-scheduler{max-width:1100px;margin:0 auto;color:var(--jos-ink,#172b4d)}.customer-scheduler a{color:var(--jos-link,#075ad8)}.customer-scheduler h1{font-size:26px;margin:16px 0}.customer-scheduler h2{font-size:19px;margin:0 0 12px}.customer-scheduler p{line-height:1.5}.customer-scheduler nav{display:flex;flex-wrap:wrap;gap:20px;margin:14px 0}.customer-scheduler-identity{display:grid;gap:4px;padding:14px;border:1px solid var(--jos-line,#d8e1ef);border-radius:10px;background:var(--jos-wash,#f4f7fe)}.scheduler-panel{padding:18px;border:1px solid var(--jos-line,#d8e1ef);border-radius:12px;background:var(--jos-paper,#fff);margin:18px 0}.scheduler-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr));gap:16px}.scheduler-form label{display:grid;gap:7px;min-width:0;font-weight:600}.scheduler-form :is(select,input,textarea){box-sizing:border-box;min-width:0;width:100%;min-height:42px;border:1px solid var(--jos-line,#cbd5e1);border-radius:8px;padding:10px;background:var(--jos-paper,#fff);color:var(--jos-ink,#172b4d);font:inherit}.scheduler-form .scheduler-confirm{display:flex;align-items:center;font-size:14px}.scheduler-confirm input{width:18px;height:18px;min-height:0;flex:none}.scheduler-wide{grid-column:1/-1}.customer-scheduler button{padding:10px 14px;min-height:42px;border:1px solid var(--jos-line,#cbd5e1);border-radius:8px;background:var(--jos-action,#075ad8);color:var(--jos-action-text,#fff);font:inherit;font-weight:700;cursor:pointer}.customer-scheduler button:disabled{opacity:.6;cursor:wait}.customer-scheduler :is(input,select,textarea,button,a):focus-visible{outline:3px solid var(--jos-cyan,#0098d2);outline-offset:3px}.scheduler-message,.scheduler-preview{padding:12px;border:1px solid var(--jos-line,#d8e1ef);border-radius:8px;background:var(--jos-wash,#f4f7fe)}.scheduler-muted,.customer-scheduler small{color:var(--jos-muted,#64748b)}.scheduler-table-wrap{overflow-x:auto;margin-top:14px}.customer-scheduler table{width:100%;border-collapse:collapse;text-align:left;font-size:14px}.customer-scheduler :is(th,td){padding:12px;vertical-align:top;border-bottom:1px solid var(--jos-line,#d8e1ef);overflow-wrap:anywhere}.customer-scheduler td small{display:block;margin-top:6px;max-width:360px}.customer-scheduler td button{white-space:nowrap}@media(max-width:520px){.scheduler-panel{padding:14px}.customer-scheduler h1{font-size:23px}.scheduler-form :is(input,select,textarea){font-size:16px}.customer-scheduler table{min-width:620px}}`}</style>
 </main>;
}
