import {getStaffSession,hasPermission,isSameOrigin,digestHex,type AuthEnv,type StaffSession} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {featureEnabled} from "./enterprise-controls.server";
import {moduleAccess} from "./module-access.server";
import {cascade} from "./cascade.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "./customer-branch-scope.server";
import {VERIFIED_CUSTOMER_ONU_SQL} from "./verified-customer-onu.server";
import {validateDocMagic,staffDocumentFormats} from "./hrm-staff-document-utils";
import {fieldCallHref,fieldMapsHref} from "./field-ticket-links";

type FieldTicketEnv=AuthEnv&{CUSTOMER_DOCUMENTS?:R2Bucket};
const headers={"Cache-Control":"private, no-store"};
function fail(message:string,status=400):never{throw new Response(message,{status,headers})}
const scopeSql="(?=1 OR "+STAFF_CUSTOMER_SCOPE_SQL+")";
const active="t.status IN ('open','pending','in_progress')";
const notPendingVisit="NOT EXISTS(SELECT 1 FROM field_dispatch_tasks f WHERE f.ticket_id=t.id AND (f.tenant_id<>? OR f.completed_at IS NULL))";
const can=(actor:StaffSession,permission:string)=>hasPermission(actor,permission);
async function ticketScope(env:FieldTicketEnv,actor:StaffSession){
 if(!await featureEnabled(env,"field_mobile_support"))fail("Field tickets are unavailable",404);
 const tenant=await installationTenant(env);
 const [modules,rights]=await Promise.all([moduleAccess(env),cascade(env,actor)]);
 const base=modules.has("support")&&modules.pathAllowed("/field/tasks")&&rights.pathLevel("/field/tasks")>0&&can(actor,"customers.view")&&rights.permission("customers.view");
 const work=base&&can(actor,"field.dispatch.work")&&rights.permission("field.dispatch.work");
 const manage=base&&can(actor,"field.dispatch.manage")&&rights.permission("field.dispatch.manage");
 if(!work&&!manage)fail("Field ticket permission required",403);
 const head=["admin","super_admin"].includes(actor.role)&&!await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId,actor.staffId).first();
 // Fail closed until the additive evidence schema is present.
 await env.DB.prepare("SELECT id FROM field_ticket_resolutions WHERE tenant_id=? LIMIT 1").bind(tenant).first().catch(()=>fail("Field tickets are not ready",503));
 return {actor,tenant,head,work,manage,write:work&&rights.pathLevel("/field/tasks")>=3,optical:modules.has("olt_onu")&&rights.pathLevel("/network/olt-dashboard")>0&&can(actor,"network.nms.view")&&rights.permission("network.nms.view")};
}
export async function fieldTicketMenuVisible(env:FieldTicketEnv,actor:StaffSession){
 try{await ticketScope(env,actor);return true}catch{return false;}
}
async function authenticated(env:FieldTicketEnv,request:Request){
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor)fail("Sign in required",401);
 return ticketScope(env,actor);
}
type BaseTicket={id:number;ticket_number:string;subject:string;description:string|null;status:string;updated_at:string|null;customer_id:number;customer_name:string;phone:string|null;address:string|null;latitude:number|null;longitude:number|null;priority:string;visit_blocked:number;};
export async function fieldTicketBoard(env:FieldTicketEnv,request:Request,history=false){
 const s=await authenticated(env,request),args=[Number(s.head),s.actor.staffId];
 const requested=new URL(request.url).searchParams.get("page")??"1",page=/^\d{1,6}$/.test(requested)?Math.max(1,Number(requested)):1,offset=(page-1)*50;
 if(history&&!s.manage)fail("Dispatcher permission required",403);
 if(!history&&!s.work) return {view:"tickets" as const,canManage:s.manage,canResolve:false,photoAvailable:false,rows:[],page,hasMore:false};
 if(history){
  const rows=(await env.DB.prepare(`SELECT e.id,e.ticket_id,t.ticket_number,c.name AS customer_name,e.note,e.created_at,st.name AS staff_name,e.photo_key IS NOT NULL AS has_photo
    FROM field_ticket_resolutions e JOIN tickets t ON t.id=e.ticket_id JOIN customers c ON c.id=t.customer_id JOIN staff st ON st.id=e.staff_id
    WHERE e.tenant_id=? AND c.archived_at IS NULL AND ${scopeSql} ORDER BY e.created_at DESC,e.id DESC LIMIT 51 OFFSET ?`)
    .bind(s.tenant,...args,offset).all<{id:string;ticket_id:number;ticket_number:string;customer_name:string;note:string;created_at:string;staff_name:string;has_photo:number}>()).results;
  return {view:"ticket-history" as const,canManage:true,rows:rows.slice(0,50),page,hasMore:rows.length>50};
 }
 const raw=(await env.DB.prepare(`SELECT t.id,t.ticket_number,t.subject,t.description,t.status,t.updated_at,t.priority,c.id AS customer_id,c.name AS customer_name,
    COALESCE(NULLIF(trim(c.mobile_number),''),c.phone) AS phone,COALESCE(NULLIF(trim(c.present_address),''),c.address) AS address,c.latitude,c.longitude,
    NOT (${notPendingVisit}) AS visit_blocked
    FROM tickets t JOIN customers c ON c.id=t.customer_id
    WHERE t.assigned_to=? AND ${active} AND c.archived_at IS NULL AND ${scopeSql}
    ORDER BY CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,t.id LIMIT 51 OFFSET ?`)
    .bind(s.tenant,s.actor.staffId,...args,offset).all<BaseTicket>()).results;
 const visible=raw.slice(0,50);
 const optical=new Map<number,{mac:string|null;pon:string|null}>();
 // Use the shared verified mapping guard; missing optional NMS schema or an ambiguous mapping reveals nothing.
 if(visible.length&&s.optical){
  const ids=[...new Set(visible.map(r=>r.customer_id))];
  try{
   const found=await env.DB.prepare(`SELECT m.customer_id,o.learned_mac AS mac,o.pon_port_key as pon
      FROM nms_onu_pppoe_mappings m JOIN customers c ON c.id=m.customer_id LEFT JOIN packages p ON p.id=c.package_id
      JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id) AND r.is_active=1
      JOIN nms_olt_onus o ON o.id=m.onu_id JOIN network_devices d ON d.id=o.olt_device_id
      WHERE m.customer_id IN (${ids.map(()=>"?").join(",")}) AND ${VERIFIED_CUSTOMER_ONU_SQL}
      AND NOT EXISTS(SELECT 1 FROM network_workspace_devices w WHERE w.device_id=d.id AND w.tenant_id<>?)`)
      .bind(...ids,...args,s.tenant).all<{customer_id:number;mac:string|null;pon:string|null}>();
   for(const row of found.results)optical.set(row.customer_id,{mac:row.mac&&/^[0-9a-f]{12}$/i.test(row.mac.replace(/[:-]/g,""))?row.mac:null,pon:row.pon});
  }catch{/* Optional optical evidence unavailable. */}
 }
 return {view:"tickets" as const,canManage:s.manage,canResolve:s.write,photoAvailable:!!env.CUSTOMER_DOCUMENTS,page,hasMore:raw.length>50,
    rows:visible.map(({customer_id,latitude,longitude,phone,...row})=>({...row,phone,callHref:fieldCallHref(phone),mapsHref:fieldMapsHref(latitude,longitude),onu:optical.get(customer_id)??null}))};
}

const mime=(s:string):s is "image/png"|"image/jpeg"|"image/webp"=>["image/png","image/jpeg","image/webp"].includes(s);
const maxPhoto=2*1024*1024,maxBody=maxPhoto+65536;
async function boundedForm(request:Request){
 const type=request.headers.get("Content-Type")??"";
 if(!/^multipart\/form-data\s*;/i.test(type)&&!/^application\/x-www-form-urlencoded(?:;|$)/i.test(type))fail("Valid form required",415);
 const supplied=request.headers.get("Content-Length");
 if(supplied!==null&&(!/^\d+$/.test(supplied)||Number(supplied)>maxBody))fail("Photo is too large",413);
 if(!request.body)fail("Form body required");
 const reader=request.body!.getReader(),parts:Uint8Array[]=[];let size=0;
 try{for(;;){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>maxBody){await reader.cancel();fail("Photo is too large",413);}parts.push(next.value);}}finally{reader.releaseLock()}
 const bytes=new Uint8Array(size);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.length}
 try{return await new Response(bytes,{headers:{"Content-Type":type}}).formData()}catch{return fail("Malformed form")}
}
const mediaPrefix=async(tenant:string,id:string)=>"field/ticket/"+await digestHex(tenant)+"/"+id;
export async function resolveFieldTicket(env:FieldTicketEnv,request:Request){
 if(request.method!=="POST"||!isSameOrigin(request))fail("Invalid request",403);
 const s=await authenticated(env,request);if(!s.write)fail("Field ticket write permission required",403);
 const form=await boundedForm(request);
 const idRaw=form.get("ticket_id"),stamp=form.get("updated_at"),expected=form.get("expected_status"),rawNote=form.get("note");
 if(typeof idRaw!=="string"||!/^\d+$/.test(idRaw)||!Number.isSafeInteger(Number(idRaw))||Number(idRaw)<1||typeof stamp!=="string"||stamp.length>80||typeof expected!=="string"||!["open","pending","in_progress"].includes(expected)||typeof rawNote!=="string"||rawNote.length>2000)fail("Invalid ticket resolution");
 const id=Number(idRaw),note=(rawNote as string).trim(),rawFile=form.get("photo");
 let file:File|null=null;
 if(rawFile!==null&&typeof rawFile!=="string"&&rawFile.size){if(rawFile.size>maxPhoto||!mime(rawFile.type))fail("Choose a JPEG, PNG or WebP photo up to 2 MB",415);file=rawFile;}
 else if(typeof rawFile==="string"&&rawFile)fail("Invalid photo");
 if(!note&&!file)fail("Add a resolution note or photo");
 const args=[id,s.actor.staffId,expected,stamp||null,Number(s.head),s.actor.staffId,s.tenant];
 const eligible=`FROM tickets t JOIN customers c ON c.id=t.customer_id WHERE t.id=? AND t.assigned_to=? AND t.status=? AND t.updated_at IS ? AND ${active} AND c.archived_at IS NULL AND ${scopeSql} AND ${notPendingVisit}`;
 if(!await env.DB.prepare("SELECT 1 "+eligible).bind(...args).first())fail("Ticket or assignment changed, or a customer-confirmed visit is still pending",409);
 const ref=crypto.randomUUID();let key:string|null=null,sha:string|null=null,contentType:string|null=null;
 if(file){
  const storage=env.CUSTOMER_DOCUMENTS;if(!storage)fail("Private photo storage unavailable",503);
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(!mime(file.type)||!validateDocMagic(bytes,file.type))fail("Invalid image signature",415);
  sha=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),v=>v.toString(16).padStart(2,"0")).join("");
  contentType=file.type;key=(await mediaPrefix(s.tenant,ref))+staffDocumentFormats[file.type];
  const stored=await storage!.put(key,bytes,{onlyIf:{etagDoesNotMatch:"*"},httpMetadata:{contentType},customMetadata:{sha256:sha,classification:"private-field-ticket"}});
  if(!stored)fail("Private photo could not be stored",503);
 }
 // Re-evaluate permission after optional upload. The batch rechecks the customer scope, status, assignee and unfinished OTP visit.
 const fresh=await authenticated(env,request);if(fresh.tenant!==s.tenant||!fresh.write||fresh.actor.staffId!==s.actor.staffId||fresh.head!==s.head)fail("Access changed",403);
 // NOT NULL guards abort the entire batch if the ticket or mandatory audit did not change exactly once.
 const result=await env.DB.batch([
  env.DB.prepare("UPDATE tickets SET status='resolved',resolved_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id IN (SELECT t.id "+eligible+")").bind(...args),
  env.DB.prepare(`INSERT INTO field_ticket_resolutions(id,tenant_id,ticket_id,staff_id,note,photo_key,photo_type,photo_sha256)
    VALUES(CASE WHEN changes()=1 THEN ? ELSE NULL END,?,?,?,?,?,?,?)`).bind(ref,s.tenant,id,s.actor.staffId,note,key,contentType,sha),
  env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
    SELECT ?,'field.ticket.resolved','support','ticket',?,? WHERE changes()=1`).bind(s.actor.staffId,String(id),JSON.stringify({tenant:s.tenant,resolution_id:ref,has_photo:!!key})),
  env.DB.prepare("INSERT INTO field_ticket_resolutions(id,tenant_id,ticket_id,staff_id,note) SELECT NULL,?,?,?,'audit guard' WHERE changes()<>1").bind(s.tenant,id,s.actor.staffId)
 ]).catch(()=>fail("Ticket changed; reload and retry",409));
 if(result.some(r=>!r.success)||result[0].meta.changes!==1||result[1].meta.changes!==1||result[2].meta.changes!==1)fail("Ticket changed; reload and retry",409);
 return {message:"Ticket resolved",success:true};
}
export async function readFieldTicketPhoto(env:FieldTicketEnv,request:Request){
 const s=await authenticated(env,request);if(!s.manage)fail("Dispatcher permission required",403);
 const id=new URL(request.url).searchParams.get("ticket_photo");
 if(!id||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))fail("Photo unavailable",404);
 const row=await env.DB.prepare(`SELECT e.photo_key,e.photo_type,e.photo_sha256 FROM field_ticket_resolutions e JOIN tickets t ON t.id=e.ticket_id JOIN customers c ON c.id=t.customer_id
   WHERE e.tenant_id=? AND e.id=? AND c.archived_at IS NULL AND ${scopeSql}`).bind(s.tenant,id,Number(s.head),s.actor.staffId).first<{photo_key:string|null;photo_type:string|null;photo_sha256:string|null}>();
 if(!row?.photo_key||!row.photo_type||!mime(row.photo_type)||row.photo_key!==(await mediaPrefix(s.tenant,id))+staffDocumentFormats[row.photo_type]||!env.CUSTOMER_DOCUMENTS)fail("Photo unavailable",404);
 const object=await env.CUSTOMER_DOCUMENTS!.get(row!.photo_key!);
 if(!object||object.httpMetadata?.contentType!==row!.photo_type||object.customMetadata?.sha256!==row!.photo_sha256)fail("Photo unavailable",404);
 return new Response(object!.body,{headers:{...headers,"Content-Type":row!.photo_type!,"Content-Disposition":"inline","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"}});
}
