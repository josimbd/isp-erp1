import {belowBuyRate,priceLockMessage} from "./price-lock.server";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv, type StaffSession } from "./auth.server";
import { readWebsiteRequests } from "./website-request-schema.server";
import { validCalendarDate } from "./customer-grace";
import { customerPackages } from "./customer-onboarding-options.server";
import { encryptNid } from "./nid-encryption.server";
import { normalizeBangladeshMobile } from "./customer-onboarding-otp.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";
import { installationTenant } from "./installation-identity.server";
import { authorizeExport, markCsv } from "./export-guard.server";
import { data, redirect, type LoaderFunctionArgs, type ActionFunctionArgs } from "react-router";

export const setupStates=["pending","assigned","completed","cancelled"];
export const connectivityStates=["pending","connected","unavailable"];
export const otcStates=["unverified","unpaid","reported_paid","not_required"];
const requestTypes=["new_connection","change_package","relocation","disconnection","other"];
const billingStates=["Active","Inactive","Personal","Free","Left"];
const noStore={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
type Value=string|number|null;
type Env=AuthEnv & {NID_ENCRYPTION_KEY?:string};
type Location={branch_id:number|null;pop_id:number|null};
type RequestScope={tenant:string;head:boolean;sql:string;args:Value[]};
type Row={id:number;revision:number;request_number:string;request_type:string;phone:string;status:string;setup_status:string;connectivity:string;assigned_to:number|null;assigned_staff_json:string;branch_id:number|null;pop_id:number|null;requested_package_id:number|null;client_type:string|null;connection_type:string|null;otc_state:string;document_present:number;tenant_id:string|null;converted_customer_id:number|null};
const positive=(v:string)=>/^[1-9]\d*$/.test(v)&&Number.isSafeInteger(Number(v))?Number(v):null;
const isHead=(s:StaffSession)=>["admin","super_admin"].includes(s.role);
const branch="CASE WHEN w.request_id IS NULL THEN router.branch_id ELSE w.branch_id END";
const pop="CASE WHEN w.request_id IS NULL THEN router.pop_id ELSE w.pop_id END";
const sourceFrom=" FROM customer_requests r LEFT JOIN customer_request_workflow w ON w.request_id=r.id LEFT JOIN packages p ON p.id=r.requested_package_id LEFT JOIN erp_mikrotik_routers router ON router.id=p.mikrotik_router_id AND router.is_active=1 LEFT JOIN config_options z ON z.id=r.zone_id LEFT JOIN config_options sz ON sz.id=r.subzone_id LEFT JOIN staff creator ON creator.id=r.created_by LEFT JOIN staff tech ON tech.id=r.assigned_to";
async function scopeFor(env:Env,staff:StaffSession):Promise<RequestScope>{
 const tenant=await installationTenant(env);
 const head=isHead(staff)&&!await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(staff.staffId,staff.staffId).first();
 // Unattributed legacy rows remain accessible to the standalone unscoped administrators only.
 const clauses=["(w.tenant_id=? OR (?=1 AND w.request_id IS NULL))"],args:Value[]=[tenant,head&&tenant==="owner_standalone"?1:0];
 if(!head){
  clauses.push("(("+branch+") IS NOT NULL OR ("+pop+") IS NOT NULL) AND EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=? AND sc.branch_id IS ("+branch+") AND (sc.pop_id IS NULL OR sc.pop_id=("+pop+")) AND (("+branch+") IS NULL OR EXISTS(SELECT 1 FROM branches b WHERE b.id=("+branch+") AND b.status='active')) AND (("+pop+") IS NULL OR EXISTS(SELECT 1 FROM pops pp WHERE pp.id=("+pop+") AND pp.branch_id IS ("+branch+") AND pp.status='active')))");
  args.push(staff.staffId);
 }
 return {tenant,head,sql:clauses.join(" AND "),args};
}
const personScope=(scope:RequestScope)=>scope.head?"1=1":"(s.id=? OR (s.role NOT IN ('admin','super_admin') AND EXISTS(SELECT 1 FROM enterprise_staff_scopes member JOIN enterprise_staff_scopes viewer ON viewer.branch_id IS member.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id) WHERE member.staff_id=s.id AND viewer.staff_id=?)))";
const personArgs=(scope:RequestScope,staff:StaffSession)=>scope.head?[]:[staff.staffId,staff.staffId];
const assignmentScope="(sc.branch_id IS ? AND (sc.pop_id IS NULL OR (? IS NOT NULL AND sc.pop_id=?)))";
const activeLocationSql="(router.branch_id IS NULL OR EXISTS(SELECT 1 FROM branches b WHERE b.id=router.branch_id AND b.status='active')) AND (router.pop_id IS NULL OR EXISTS(SELECT 1 FROM pops pp WHERE pp.id=router.pop_id AND pp.branch_id IS router.branch_id AND pp.status='active'))";
const scopedPackageSql="(router.branch_id IS NOT NULL OR router.pop_id IS NOT NULL) AND EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=? AND sc.branch_id IS router.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=router.pop_id))";
async function requestPackages(db:D1Database,staff:StaffSession,scope:RequestScope){
 const result=await customerPackages(db,staff);
 const eligible=await db.prepare("SELECT p.id FROM packages p LEFT JOIN erp_mikrotik_routers router ON router.id=p.mikrotik_router_id AND router.is_active=1 WHERE p.is_active=1 AND "+activeLocationSql+(scope.head?"":" AND "+scopedPackageSql)).bind(...(scope.head?[]:[staff.staffId])).all<{id:number}>();
 const ids=new Set(eligible.results.map(p=>p.id));
 return {results:result.results.filter(p=>ids.has(p.id))};
}
const selectedColumns="r.id,r.request_number,r.applicant_name,r.phone,r.address,r.requested_package_id,r.request_type,r.status,r.created_at,r.updated_at,r.zone_id,r.subzone_id,r.client_type,r.connection_type,r.monthly_bill,r.billing_day,r.connection_charge,r.created_by,r.assigned_to,r.setup_status,r.connectivity,r.setup_time,p.name AS package_name,z.name AS zone,sz.name AS subzone,creator.name AS creator,tech.name AS technician,w.tenant_id,("+branch+") AS branch_id,("+pop+") AS pop_id,coalesce(w.revision,0) AS revision,coalesce(w.assigned_staff_json,CASE WHEN r.assigned_to IS NULL THEN '[]' ELSE json_array(r.assigned_to) END) AS assigned_staff_json,w.assigned_department,coalesce(w.otc_state,'unverified') AS otc_state,w.converted_customer_id";
const editColumns=",r.email,r.notes,w.gender,w.occupation,w.birth_date,w.father_name,w.mother_name,w.document_type,CASE WHEN w.document_ciphertext IS NOT NULL THEN 1 ELSE 0 END AS document_present,w.registration_number,w.alternate_phone,w.facebook,w.linkedin,w.district,w.upazila,w.road,w.house,w.permanent_address,w.requested_billing_status,w.reference_name,w.reference_phone";
const canReview=(staff:StaffSession)=>isHead(staff)&&hasPermission(staff,"customers.update");
const canView=(staff:StaffSession)=>["customers.view","customers.create","customers.requests.assign","customers.update"].some(p=>hasPermission(staff,p));
export function csvCell(value:unknown){
 let s=String(value??"");if(/^[\s\u0000-\u001f]*[=+\-@]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;
 return '"'+s.replaceAll('"','""')+'"';
}
export function setupTransitionAllowed(previous:string,next:string,connection:string,type:string){
 if(!setupStates.includes(next)||!connectivityStates.includes(connection))return false;
 if(previous==="completed"||previous==="cancelled")return false;
 if(previous==="pending"&&!["pending","assigned","cancelled"].includes(next))return false;
 if(previous==="assigned"&&!["assigned","completed","cancelled"].includes(next))return false;
 return next!=="completed"||type!=="new_connection"||connection==="connected";
}
export async function requestList({context,request}:LoaderFunctionArgs) {
 const env=context.cloudflare.env as Env,staff=await getStaffSession(env,request);
 if(!staff)throw redirect("/login");
 if(!canView(staff))throw new Response("Forbidden",{status:403,headers:noStore});
 const db=env.DB,scope=await scopeFor(env,staff),url=new URL(request.url),get=(k:string)=>url.searchParams.get(k)||"";
 const canAdd=hasPermission(staff,"customers.create"),canAssign=hasPermission(staff,"customers.requests.assign"),canEdit=hasPermission(staff,"customers.update"),canApprove=canReview(staff),canExport=hasPermission(staff,"customers.export");
 const filters={from:get("from"),to:get("to"),state:get("state"),assigned:get("assigned"),creator:get("creator"),q:get("q").trim().slice(0,150),otc:get("otc")};
 const clauses=[scope.sql],args:Value[]=[...scope.args];
 function filter(sql:string,value:string){if(value){clauses.push(sql);args.push(value);}}
 if(validCalendarDate(filters.from))filter("date(r.created_at,'+6 hours')>=?",filters.from);
 if(validCalendarDate(filters.to))filter("date(r.created_at,'+6 hours')<=?",filters.to);
 if(setupStates.includes(filters.state))filter("r.setup_status=?",filters.state);
 if(positive(filters.assigned)){clauses.push("(r.assigned_to=? OR EXISTS(SELECT 1 FROM json_each(w.assigned_staff_json) x WHERE x.value=?))");args.push(Number(filters.assigned),Number(filters.assigned));}
 if(positive(filters.creator))filter("r.created_by=?",filters.creator);
 if(otcStates.includes(filters.otc))filter("coalesce(w.otc_state,'unverified')=?",filters.otc);
 if(filters.q){clauses.push("instr(lower(coalesce(r.request_number,'')||' '||r.applicant_name||' '||r.phone||' '||coalesce(r.address,'')||' '||coalesce(z.name,'')||' '||coalesce(sz.name,'')||' '||coalesce(p.name,'')),lower(?))>0");args.push(filters.q);}
 const source=sourceFrom+" WHERE "+clauses.join(" AND ");
 const total=(await db.prepare("SELECT count(*) n"+source).bind(...args).first<{n:number}>())?.n||0;
 if(get("format")==="csv"){
  if(!canExport)throw new Response("Forbidden",{status:403,headers:noStore});
  const fingerprint=await authorizeExport(env,staff,"customer_requests");
  if(total>5000)return new Response("Narrow the filters to 5000 or fewer requests.",{status:400,headers:noStore});
  // Only the visible list fields, never private identity metadata, IP or documents.
  const result=await db.prepare("SELECT r.request_number,r.applicant_name,r.phone,r.address,z.name AS zone,sz.name AS subzone,r.client_type,r.connection_type,p.name AS package_name,r.monthly_bill,r.billing_day,r.connection_charge,coalesce(w.otc_state,'unverified') AS otc_state,r.connectivity,creator.name AS creator,r.created_at,r.setup_status,tech.name AS technician,r.setup_time,r.request_type,r.status"+source+" ORDER BY r.created_at DESC,r.id DESC LIMIT 5000").bind(...args).all<Record<string,unknown>>();
  const keys=["request_number","applicant_name","phone","address","zone","subzone","client_type","connection_type","package_name","monthly_bill","billing_day","connection_charge","otc_state","connectivity","creator","created_at","setup_status","technician","setup_time","request_type","status"];
  const csv="\ufeff"+[keys.map(csvCell).join(","),...result.results.map(r=>keys.map(k=>csvCell(r[k])).join(","))].join("\r\n");
  return new Response(markCsv(csv,fingerprint),{headers:{...noStore,"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="client-requests.csv"'}});
 }
 const size=["10","25","50","100","all"].includes(get("size"))?get("size"):"100",limit=size==="all"?Math.max(1,Math.min(total,1000)):Number(size);
 const pages=Math.max(1,Math.ceil(total/limit)),page=Math.min(Math.max(1,parseInt(get("page"),10)||1),pages);
 const editId=positive(get("edit"));
 const [rows,packages,zones,people,web,editRecord]=await Promise.all([
  db.prepare("SELECT "+selectedColumns+source+" ORDER BY r.created_at DESC,r.id DESC LIMIT ? OFFSET ?").bind(...args,limit,(page-1)*limit).all<any>(),
  requestPackages(db,staff,scope),
  db.prepare("SELECT id,name,category,parent_id FROM config_options WHERE category IN ('zone','sub-zone','connection-type','client-type','district','upazila') AND status='active' ORDER BY name").all<{id:number;name:string;category:string;parent_id:number|null}>(),
  db.prepare("SELECT s.id,s.name,s.department,s.is_active FROM staff s WHERE "+personScope(scope)+" ORDER BY s.name").bind(...personArgs(scope,staff)).all<{id:number;name:string;department:string|null;is_active:number}>(),
  // Preserve the original public website inbox for standalone head staff only: it has no tenant/Branch/POP attribution.
  scope.head&&scope.tenant==="owner_standalone"?readWebsiteRequests(db,()=>db.prepare("SELECT request_number,applicant_name,phone,address,package_name,ip_address,latitude,longitude,status,created_at FROM website_connection_requests ORDER BY created_at DESC LIMIT 200").all<any>()):Promise.resolve({results:[]}),
  canEdit&&editId?db.prepare("SELECT "+selectedColumns+editColumns+sourceFrom+" WHERE r.id=? AND r.status='pending' AND r.setup_status='pending' AND r.assigned_to IS NULL AND coalesce(json_array_length(w.assigned_staff_json),0)=0 AND "+scope.sql).bind(editId,...scope.args).first<any>():Promise.resolve(null)
 ]);
 // Coverage found when the request came from the public form. Absent for office entries.
 type Found={request_id:number;coverage:string;area_name:string|null;distance_m:number|null;latitude:number|null;longitude:number|null};
 const found=await (async()=>{
  try{return await db.prepare("SELECT request_id,coverage,area_name,distance_m,latitude,longitude FROM customer_request_coverage WHERE request_id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(rows.results.map((r:any)=>r.id))).all<Found>();}
  catch(error){if(/no such table/i.test(String(error)))return {results:[] as Found[]};throw error;}
 })();
 const coverage=Object.fromEntries(found.results.map(c=>[c.request_id,c]));
 return data({coverage,requests:rows.results,packages:packages.results,zones:zones.results,people:people.results,webRequests:web.results,showWeb:scope.head&&scope.tenant==="owner_standalone",editRecord,filters,canAdd,canAssign,canEdit,canApprove,canExport,total,page,pages,size,offset:(page-1)*limit},{headers:noStore});
}
async function loadCurrent(db:D1Database,scope:RequestScope,id:number){
 return db.prepare("SELECT "+selectedColumns+editColumns+sourceFrom+" WHERE r.id=? AND "+scope.sql).bind(id,...scope.args).first<Row>();
}
const mutation=(db:D1Database,scope:RequestScope,row:Row,op:string,changes:Record<string,Value>,core:Record<string,Value>,staff:StaffSession,type:string,audit:Record<string,unknown>,extraGuard="1=1",extraArgs:Value[]=[])=>{
 const id=row.id;
 // The first accepted update creates the sidecar for standalone legacy rows. No bulk backfill.
 const adopt=db.prepare("INSERT OR IGNORE INTO customer_request_workflow(request_id,tenant_id,branch_id,pop_id,assigned_staff_json,last_operation) SELECT r.id,?,("+branch+"),("+pop+"),CASE WHEN r.assigned_to IS NULL THEN '[]' ELSE json_array(r.assigned_to) END,?"+sourceFrom+" WHERE r.id=? AND w.request_id IS NULL AND "+scope.sql+" AND ("+extraGuard+")").bind(scope.tenant,op+":adopt",id,...scope.args,...extraArgs);
 const set=Object.keys(changes).map(k=>k+"=?").join(",");
 const update=db.prepare("UPDATE customer_request_workflow SET "+(set?set+",":"")+"revision=revision+1,last_operation=? WHERE request_id=? AND tenant_id=? AND revision=? AND EXISTS(SELECT 1"+sourceFrom+" WHERE r.id=? AND "+scope.sql+") AND ("+extraGuard+")").bind(...Object.values(changes),op,id,scope.tenant,row.revision,id,...scope.args,...extraArgs);
 const coreSet=Object.keys(core).map(k=>k+"=?").join(",");
 const guard="EXISTS(SELECT 1 FROM customer_request_workflow WHERE request_id=? AND tenant_id=? AND last_operation=?)";
 const save=db.prepare("UPDATE customer_requests SET "+(coreSet?coreSet+",":"")+"updated_at=CURRENT_TIMESTAMP WHERE id=? AND "+guard).bind(...Object.values(core),id,id,scope.tenant,op);
 const log=db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,?,'customers','customer_request',?,? WHERE "+guard).bind(staff.staffId,type,String(id),JSON.stringify({tenant_id:scope.tenant,revision:row.revision+1,...audit}),id,scope.tenant,op);
 return db.batch([adopt,update,save,log]);
};
const fieldError=(field:string,error:string)=>data({field,error},{headers:noStore,status:400});
const stale=()=>fieldError("revision","Record changed or unavailable. Reload and try again.");
const redirectBack=(r:Request)=>{const url=new URL(r.url);url.searchParams.delete("edit");url.searchParams.delete("format");return redirect(url.pathname+url.search,{headers:noStore});};
export async function saveRequest({context,request}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))throw new Response("Invalid request",{status:403,headers:noStore});
 const env=context.cloudflare.env as Env,staff=await getStaffSession(env,request);
 if(!staff)throw redirect("/login");
 const db=env.DB,scope=await scopeFor(env,staff);
 if(Number(request.headers.get("content-length")||0)>40000)return fieldError("form","Request is too large.");
 const f=await request.formData(),v=(key:string)=>String(f.get(key)||"").trim(),intent=v("intent")||"create";
 if([...f.values()].some(x=>typeof x!=="string")||[...f.values()].reduce((n,x)=>n+String(x).length,0)>20000)return fieldError("form","Request is too large or has unsupported uploads.");
 const op=crypto.randomUUID();
 if(!["create","edit","setup","decision","otc","link_customer"].includes(intent))return fieldError("intent","Invalid request action.");
 if(intent==="create"&&!hasPermission(staff,"customers.create")||intent==="edit"&&!hasPermission(staff,"customers.update")||intent==="setup"&&!hasPermission(staff,"customers.requests.assign")||["decision","otc","link_customer"].includes(intent)&&!canReview(staff)||intent==="link_customer"&&!hasPermission(staff,"customers.create"))throw new Response("Forbidden",{status:403,headers:noStore});
 let row:Row|null=null;
 if(intent!=="create"){
  const id=positive(v("id"));
  if(!id||!/^\d+$/.test(v("revision")))return stale();
  row=await loadCurrent(db,scope,id);
  if(!row||row.revision!==Number(v("revision")))return stale();
 }
 if(intent==="setup"&&row){
  if(!["pending","approved"].includes(row.status))return fieldError("setup_status","This request is closed for setup changes.");
  const state=v("setup_status"),physical=v("connectivity");
  if(!setupTransitionAllowed(row.setup_status,state,physical,row.request_type))return fieldError("setup_status","Choose a valid setup transition.");
  const staffIds=f.getAll("assigned_staff_ids").map(x=>positive(String(x)));
  const uniq=[...new Set(staffIds)];
  if(uniq.includes(null)||uniq.length>10||(["assigned","completed"].includes(state)&&!uniq.length))return fieldError("assigned_staff_ids","Choose up to 10 active employees.");
  const ids=uniq as number[],department=v("department");
  if(state==="pending"&&ids.length)return fieldError("setup_status","Choose Processing when employees are assigned.");
  const located=row.branch_id!=null||row.pop_id!=null;
  const employeeGuard=ids.length?"(SELECT count(*) FROM staff s WHERE s.id IN ("+ids.map(()=>"?").join(",")+") AND s.is_active=1 AND (?='' OR s.department=?) AND "+personScope(scope)+(located?" AND ((s.role IN ('admin','super_admin') AND ?=1 AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=s.id) AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=s.id)) OR EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=s.id AND "+assignmentScope+"))":"")+")=?":"1=1";
  const employeeArgs:Value[]=ids.length?[...ids,department,department,...personArgs(scope,staff),...(located?[scope.head?1:0,row.branch_id,row.pop_id,row.pop_id]:[]),ids.length]:[];
  if(!await db.prepare("SELECT 1 WHERE "+employeeGuard).bind(...employeeArgs).first())return fieldError("assigned_staff_ids","Employee is inactive or outside the department or request scope.");
  if(department&&!ids.length)return fieldError("department","Choose an employee from the department.");
  const otc=v("otc_state")||row.otc_state;
  if(!otcStates.includes(otc)||(!canReview(staff)&&otc!==row.otc_state))return fieldError("otc_state","Not authorized to change the reported connection charge status.");
  const updates=await mutation(db,scope,row,op,{assigned_department:department||null,assigned_staff_json:JSON.stringify(ids),otc_state:otc},{assigned_to:ids[0]??null,connectivity:physical,setup_status:state,setup_time:state==="completed"?new Date().toISOString().slice(0,19).replace("T"," "):null},staff,"request.setup",{from:row.setup_status,to:state,connectivity:physical,assigned_staff:ids,reported_otc:otc},employeeGuard,employeeArgs);
  return updates[1]?.meta.changes===1?redirectBack(request):stale();
 }
 if(intent==="decision"&&row){
  if(row.status!=="pending"||!["approved","rejected"].includes(v("decision")))return fieldError("decision","Only a pending request can be reviewed.");
  if(v("decision")==="approved"&&row.setup_status==="cancelled")return fieldError("decision","Cancelled requests cannot be approved.");
  const results=await mutation(db,scope,row,op,{}, {status:v("decision")},staff,"request.review",{from:row.status,to:v("decision")});
  return results[1]?.meta.changes===1?redirectBack(request):stale();
 }
 if(intent==="otc"&&row){
  if(!["pending","approved"].includes(row.status)||!otcStates.includes(v("otc_state")))return fieldError("otc_state","Choose a valid reported connection charge status.");
  const results=await mutation(db,scope,row,op,{otc_state:v("otc_state")},{},staff,"request.otc_report",{from:row.otc_state,to:v("otc_state"),settlement:false});
  return results[1]?.meta.changes===1?redirectBack(request):stale();
 }
 if(intent==="link_customer"&&row){
  if(row.status!=="approved"||row.setup_status!=="completed"||row.connectivity!=="connected"||row.request_type!=="new_connection"||(row.branch_id===null&&row.pop_id===null))return fieldError("customer_code","Approve and complete the scoped new connection before linking onboarding.");
  if(v("confirm_link")!=="yes"||!v("customer_code")||v("customer_code").length>60)return fieldError("customer_code","Enter the exact customer code and confirm the link.");
  const expectedPhone=normalizeBangladeshMobile(row.phone);
  if(!expectedPhone)return fieldError("customer_code","The request mobile number cannot be verified.");
  // Link an already-created, matching, non-archived customer only. Never invoke customer creation, billing, or router service writes.
  const matchFrom=" FROM customers c LEFT JOIN packages p ON p.id=c.package_id JOIN erp_mikrotik_routers router ON router.id=COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(p.mikrotik_router_id,0),(SELECT d.router_id FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status!='retired' LIMIT 1)) AND router.is_active=1 WHERE c.archived_at IS NULL AND lower(trim(c.client_code))=lower(trim(?)) AND router.branch_id IS ? AND router.pop_id IS ? AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status!='retired' AND d.router_id<>router.id)"+(scope.head?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL);
  const matchArgs:Value[]=[v("customer_code"),row.branch_id,row.pop_id,...(scope.head?[]:[staff.staffId])];
  const matched=await db.prepare("SELECT DISTINCT c.id,c.phone"+matchFrom+" LIMIT 2").bind(...matchArgs).all<{id:number;phone:string}>();
  if(matched.results.length!==1||normalizeBangladeshMobile(matched.results[0].phone)!==expectedPhone)return fieldError("customer_code","No unique customer with matching code, mobile and Branch/POP.");
  const customerId=matched.results[0].id;
  if(await db.prepare("SELECT 1 FROM customer_request_workflow WHERE converted_customer_id=?").bind(customerId).first())return fieldError("customer_code","This customer is already linked to a request.");
  try{
   const guard="(SELECT count(DISTINCT c.id)"+matchFrom+")=1 AND EXISTS(SELECT 1"+matchFrom+" AND c.id=? AND c.phone=?)";
   const result=await mutation(db,scope,row,op,{converted_customer_id:customerId},{status:"converted"},staff,"request.link_customer",{customer_id:customerId},guard,[...matchArgs,...matchArgs,customerId,matched.results[0].phone]);
   return result[1]?.meta.changes===1?redirectBack(request):stale();
  }catch(err){if(/UNIQUE constraint failed.*customer_request_workflow\.converted_customer_id/i.test(String(err)))return fieldError("customer_code","This customer is already linked to a request.");throw err;}
 }
 if(intent==="edit"&&row&&(row.status!=="pending"||row.setup_status!=="pending"||row.assigned_to!==null||row.assigned_staff_json!=="[]"))return fieldError("revision","Only pending, unassigned requests can be edited.");
 if(!v("applicant_name")||v("applicant_name").length>150)return fieldError("applicant_name","Enter the applicant name.");
 if(!/^\+?[0-9][0-9\s-]{5,24}$/.test(v("phone")))return fieldError("phone","Enter a valid mobile number.");
 if(v("email")&&(v("email").length>150||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v("email"))))return fieldError("email","Enter a valid email.");
 const type=v("request_type")||"new_connection";
 if(!requestTypes.includes(type))return fieldError("request_type","Select a request type.");
 const pkgId=v("requested_package_id")?positive(v("requested_package_id")):null;
 const pkg=pkgId?(await requestPackages(db,staff,scope)).results.find(p=>p.id===pkgId):undefined;
 if(v("requested_package_id")&&!pkg)return fieldError("requested_package_id","Select an active package.");
 const location:Location=pkg?await db.prepare("SELECT router.branch_id,router.pop_id FROM packages p LEFT JOIN erp_mikrotik_routers router ON router.id=p.mikrotik_router_id AND router.is_active=1 WHERE p.id=? AND p.is_active=1").bind(pkg.id).first<Location>()??{branch_id:null,pop_id:null}:{branch_id:null,pop_id:null};
 if(!scope.head&&(location.branch_id==null&&location.pop_id==null||!await db.prepare("SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=? AND "+assignmentScope).bind(staff.staffId,location.branch_id,location.pop_id,location.pop_id).first()))return fieldError("requested_package_id","Select a package mapped to your Branch/POP.");
 const zone=v("zone_id"),sub=v("subzone_id");
 if(zone&&!await db.prepare("SELECT 1 FROM config_options WHERE id=? AND category='zone' AND status='active'").bind(zone).first())return fieldError("zone_id","Select a zone.");
 if(sub&&!await db.prepare("SELECT 1 FROM config_options WHERE id=? AND parent_id=? AND category='sub-zone' AND status='active'").bind(sub,zone).first())return fieldError("subzone_id","Select a subzone in this zone.");
 for(const [key,category] of [["client_type","client-type"],["connection_type","connection-type"]] as const){
  if(v(key)&&v(key)!==row?.[key]&&!await db.prepare("SELECT 1 FROM config_options WHERE name=? AND category=? AND status='active'").bind(v(key),category).first())return fieldError(key,"Select an active option.");
 }
 for(const k of ["monthly_bill","connection_charge"])if(v(k)&&!(/^\d{1,8}(\.\d{1,2})?$/.test(v(k))))return fieldError(k,"Enter a valid amount.");
 if(v("monthly_bill")&&pkg&&Number(v("monthly_bill"))!==pkg.price&&!hasPermission(staff,"customers.update"))return fieldError("monthly_bill","Customer edit permission is required to change the package rate.");
 if(v("monthly_bill")&&pkg){
  const floor=await belowBuyRate(db,{packageId:pkg.id,amount:Number(v("monthly_bill"))});
  if(floor!==null)return fieldError("monthly_bill",priceLockMessage(floor,false));
 }
 if(v("billing_day")&&(!/^\d{1,2}$/.test(v("billing_day"))||Number(v("billing_day"))<1||Number(v("billing_day"))>31))return fieldError("billing_day","Choose a billing day from 1 to 31.");
 const extra:Record<string,Value>={};
 for(const [k,max] of Object.entries({gender:40,occupation:100,birth_date:10,father_name:150,mother_name:150,registration_number:100,alternate_phone:30,facebook:200,linkedin:200,district:100,upazila:100,road:150,house:100,permanent_address:500,reference_name:150,reference_phone:30})){
  if(v(k).length>max)return fieldError(k,"Value is too long.");
  extra[k]=v(k)||null;
 }
 if(v("birth_date")&&(!validCalendarDate(v("birth_date"))||v("birth_date")>new Date().toISOString().slice(0,10)))return fieldError("birth_date","Enter a valid birth date.");
 for(const k of ["alternate_phone","reference_phone"])if(v(k)&&!/^\+?[0-9][0-9\s-]{5,24}$/.test(v(k)))return fieldError(k,"Enter a valid mobile number.");
 if(v("requested_billing_status")&&!billingStates.includes(v("requested_billing_status")))return fieldError("requested_billing_status","Select a billing preference.");
 extra.requested_billing_status=v("requested_billing_status")||null;
 if(v("document_number")){
  if(!["nid","birth_certificate"].includes(v("document_type"))||v("document_number").length>40)return fieldError("document_number","Choose the identity document type and a valid number.");
  try{extra.document_ciphertext=await encryptNid(v("document_number"),env.NID_ENCRYPTION_KEY);extra.document_type=v("document_type");}catch{return fieldError("document_number","Secure identity storage is unavailable. No request was saved.");}
 }
 const core:Record<string,Value>={applicant_name:v("applicant_name"),phone:v("phone"),email:v("email")||null,address:v("address").slice(0,500)||null,requested_package_id:pkg?.id??null,request_type:type,notes:v("notes").slice(0,2000)||null,zone_id:zone||null,subzone_id:sub||null,client_type:v("client_type")||null,connection_type:v("connection_type")||null,monthly_bill:v("monthly_bill")?Number(v("monthly_bill")):pkg?.price??null,billing_day:v("billing_day")?Number(v("billing_day")):null,connection_charge:v("connection_charge")?Number(v("connection_charge")):null};
 Object.assign(extra,location);
 const packageGuard=pkg?"EXISTS(SELECT 1 FROM packages p LEFT JOIN erp_mikrotik_routers router ON router.id=p.mikrotik_router_id AND router.is_active=1 WHERE p.id=? AND p.is_active=1 AND router.branch_id IS ? AND router.pop_id IS ? AND "+activeLocationSql+(scope.head?"":" AND "+scopedPackageSql)+")":"1=1";
 const packageArgs:Value[]=pkg?[pkg.id,location.branch_id,location.pop_id,...(scope.head?[]:[staff.staffId])]:[];
 if(row){
  const result=await mutation(db,scope,row,op,extra,core,staff,"request.edit",{fields:Object.keys(core).concat(Object.keys(extra).filter(k=>k!=="document_ciphertext"))},packageGuard,packageArgs);
  return result[1]?.meta.changes===1?redirectBack(request):stale();
 }
 const num="REQ-"+crypto.randomUUID();
 const columns=Object.keys(core),cols=Object.keys(extra);
 const inserted=await db.batch([
  db.prepare("INSERT INTO customer_requests(request_number,"+columns.join(",")+",created_by) SELECT "+Array(columns.length+2).fill("?").join(",")+" WHERE "+packageGuard).bind(num,...Object.values(core),staff.staffId,...packageArgs),
  db.prepare("INSERT INTO customer_request_workflow(request_id,tenant_id,last_operation,"+cols.join(",")+") SELECT id,"+Array(cols.length+2).fill("?").join(",")+" FROM customer_requests WHERE request_number=?").bind(scope.tenant,op,...Object.values(extra),num),
  db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'request.create','customers','customer_request',CAST(id AS TEXT),? FROM customer_requests WHERE request_number=?").bind(staff.staffId,JSON.stringify({tenant_id:scope.tenant,revision:0,request_type:type}),num)
 ]);
 if(!inserted.every(r=>r.success&&r.meta.changes===1))return fieldError("form","Unable to confirm the request save; reload before retrying.");
 return redirect("/customers/requests",{headers:noStore});
}
