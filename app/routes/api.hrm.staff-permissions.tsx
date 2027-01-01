import {revokeAccess} from "../lib/staff-revocation.server";
import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import {moduleAccess} from "../lib/module-access.server";
import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {getStaffSession,readActiveRoles,isSameOrigin,type AuthEnv} from "../lib/auth.server";
const response=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
type PermissionRecord={permission_id:number;permission_key:string;module:string;action:string;description:string|null;role_granted:number;override_allowed:number|null};
const directMove="payments.reassign.direct";
const directAction="reassign_direct";
const validId=(v:unknown)=>Number.isSafeInteger(Number(v))&&Number(v)>0?Number(v):null;
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,request);
 if(!actor)return response({success:false,error:"Authentication required"},401);
 if(!await tenantSettingsAdmin(env,actor))return response({success:false,error:"ERP-wide employee permissions require administrator access"},403);
 const staffId=validId(new URL(request.url).searchParams.get("staff_id"));
 if(!staffId)return response({success:false,error:"Valid employee required"},400);
 const person=await env.DB.prepare("SELECT id,name,email,role,is_active FROM staff WHERE id=?").bind(staffId).first<{id:number;name:string;email:string;role:string;is_active:number}>();
 if(!person)return response({success:false,error:"Staff not found"},404);
 const roles=await env.DB.prepare("SELECT r.role_key,r.role_name FROM staff_role_assignments a JOIN roles r ON r.id=a.role_id WHERE a.staff_id=? ORDER BY r.role_name").bind(staffId).all<{role_key:string;role_name:string}>();
 const [perms,availableRoles]=await Promise.all([
  readActiveRoles(predicate=>env.DB.prepare(`SELECT p.id AS permission_id,p.permission_key,p.module,p.action,p.description,CASE WHEN EXISTS(SELECT 1 FROM staff_role_assignments a JOIN roles r ON r.id=a.role_id AND ${predicate} JOIN role_permissions rp ON rp.role_id=r.id AND rp.allowed=1 WHERE a.staff_id=? AND rp.permission_id=p.id) THEN 1 ELSE 0 END AS role_granted,o.allowed AS override_allowed FROM permissions p LEFT JOIN hrm_staff_permission_overrides o ON o.permission_id=p.id AND o.staff_id=? ORDER BY p.module,p.action,p.permission_key`).bind(staffId,staffId).all<PermissionRecord>()),
  readActiveRoles(predicate=>env.DB.prepare(`SELECT role_key,role_name FROM roles WHERE role_key NOT IN ('admin','super_admin') AND ${predicate} ORDER BY role_name`).all<{role_key:string;role_name:string}>(),false)
 ]);
 const access=await moduleAccess(env);
 // Make the individual switch available before the first assignment without a schema change.
 if(!perms.results.some(p=>p.permission_key===directMove)&&perms.results.some(p=>p.permission_key==="payments.reassign.request"))
   perms.results.push({permission_id:0,permission_key:directMove,module:"payments",action:directAction,
     description:"Allow immediate client payment transfer",role_granted:0,override_allowed:null});
 const data=(perms.results||[]).filter(p=>access.permissionAllowed(p.module,p.permission_key)).map(p=>({...p,effective:person.role==="admin"||person.role==="super_admin"||p.override_allowed===1||(p.permission_key!==directMove&&p.override_allowed===null&&p.role_granted===1)}));
 return response({success:true,staff:person,roles:roles.results||[],available_roles:availableRoles.results||[],permissions:data,mode:"inherit/allow/deny",
  canManage:staffId!==actor.staffId&&!["admin","super_admin"].includes(person.role),
  note:"Each permission applies to this employee only. Inherit follows their assigned roles; Allow grants this key; Deny removes this key. Existing server-side scope limits and protected administrator actions remain enforced."});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return response({success:false,error:"Invalid method or origin"},403);
 const env=context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,request);
 if(!actor)return response({success:false,error:"Authentication required"},401);
 if(!await tenantSettingsAdmin(env,actor))return response({success:false,error:"Administrator access required"},403);
 let b:any;try{b=await request.json()}catch{return response({success:false,error:"Valid JSON required"},400);}
 const staffId=validId(b?.staff_id),key=typeof b?.permission_key==="string"?b.permission_key.trim():"",mode=b?.mode;
 if(!staffId)return response({success:false,error:"Valid staff ID required"},400);
 if(staffId===actor.staffId)return response({success:false,error:"You cannot change your own ERP permissions"},403);
 const staff=await env.DB.prepare("SELECT id,role,is_active FROM staff WHERE id=?").bind(staffId).first<{id:number;role:string;is_active:number}>();
 if(!staff)return response({success:false,error:"Staff not found"},404);
 if(staff.role==="admin"||staff.role==="super_admin")return response({success:false,error:"Built-in administrator access is protected"},403);
 if(b?.operation==="clear_roles"){
  try{
   await env.DB.batch([
    revokeAccess(env.DB,actor.staffId,"staff",staffId),
    env.DB.prepare("DELETE FROM staff_role_assignments WHERE staff_id=?").bind(staffId),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.staff.roles.clear','security','staff',?,?)").bind(actor.staffId,String(staffId),JSON.stringify({role_assignments:0,permission_overrides_preserved:true}))
   ]);
   return response({success:true,message:"All assigned roles cleared for this employee. Individual Allow/Deny overrides remain unchanged."});
  }catch{return response({success:false,error:"Unable to clear assigned employee roles"},500);}
 }
 const access=await moduleAccess(env);
 if(b?.operation==="set_module_level"){
  const module=typeof b.module==="string"?b.module.trim():"",level=b.level;
  if(!module||module.length>100||!["inherit","none","read","write","full"].includes(level))
   return response({success:false,error:"Module and valid Inherit/None/Read/Write/Full level are required"},400);
  const records=await env.DB.prepare("SELECT id,permission_key,action FROM permissions WHERE module=? ORDER BY id LIMIT 201").bind(module).all<{id:number;permission_key:string;action:string}>();
  if(!records.results?.length||records.results.length>200)return response({success:false,error:"Module not found or has too many permissions for a single update"},400);
  if(records.results.some(p=>!access.permissionAllowed(module,p.permission_key)))return response({success:false,error:"Unavailable permission"},404);
  const read=(action:string)=>!/(export|download|delete)/i.test(action)&&/(view|read|list|search|history|report|dashboard|status)/.test(action.toLowerCase());
  const write=(action:string)=>read(action)||/(create|add|update|edit|upload|record|collect|receive|issue|reply|respond|resolve|close|manage|generate)/.test(action.toLowerCase());
  const setValue=(action:string)=>level==="full"?1:/(export|download|delete)/i.test(action)?0:level==="write"&&write(action)?1:level==="read"&&read(action)?1:0;
  try{
   const batch=records.results.filter(p=>p.permission_key!==directMove||level!=="full").map(p=>level==="inherit"?
     env.DB.prepare("DELETE FROM hrm_staff_permission_overrides WHERE staff_id=? AND permission_id=?").bind(staffId,p.id):
     env.DB.prepare("INSERT INTO hrm_staff_permission_overrides(staff_id,permission_id,allowed,changed_by,changed_at) VALUES(?,?,?,?,datetime('now')) ON CONFLICT(staff_id,permission_id) DO UPDATE SET allowed=excluded.allowed,changed_by=excluded.changed_by,changed_at=excluded.changed_at").bind(staffId,p.id,setValue(p.action),actor.staffId));
   if(level!=="full")batch.push(revokeAccess(env.DB,actor.staffId,"staff",staffId));
   batch.push(env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'hrm.staff.permissions.module_level','security','staff',?,?)").bind(actor.staffId,String(staffId),JSON.stringify({module,level,count:records.results.length})));
   await env.DB.batch(batch);
   return response({success:true,message:module+" permission level applied to this employee only",module,level,count:records.results.length});
  }catch{return response({success:false,error:"Module permission update failed"},500);}
 }
 if(!key||key.length>128||!["inherit","allow","deny"].includes(mode))
  return response({success:false,error:"Valid Permission and Inherit/Allow/Deny choice required"},400);
 if(key===directMove){
   if(!access.permissionAllowed("payments",key)||!access.permissionAllowed("payments","payments.reassign.request"))
     return response({success:false,error:"Transfer permission unavailable"},403);
   await env.DB.prepare("INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES(?,'payments',?,?)")
     .bind(directMove,directAction,"Allow immediate client payment transfer only with individual authorization").run();
 }
 const permission=await env.DB.prepare("SELECT id,module,permission_key FROM permissions WHERE permission_key=?").bind(key).first<{id:number;module:string;permission_key:string}>();
 if(!permission||!access.permissionAllowed(permission.module,permission.permission_key))return response({success:false,error:"Unknown ERP permission"},404);
 const previous=await env.DB.prepare("SELECT allowed FROM hrm_staff_permission_overrides WHERE staff_id=? AND permission_id=?").bind(staffId,permission.id).first<{allowed:number}>();
 const before=previous==null?"inherit":previous.allowed===1?"allow":"deny";
 if(before===mode)return response({success:true,message:"Permission already set",permission_key:key,mode});
 try{
  await env.DB.batch([
   ...(mode==="deny"||before==="allow"?[revokeAccess(env.DB,actor.staffId,"staff",staffId)]:[]),
   mode==="inherit"?env.DB.prepare("DELETE FROM hrm_staff_permission_overrides WHERE staff_id=? AND permission_id=?").bind(staffId,permission.id):
    env.DB.prepare("INSERT INTO hrm_staff_permission_overrides(staff_id,permission_id,allowed,changed_by,changed_at) VALUES(?,?,?,?,datetime('now')) ON CONFLICT(staff_id,permission_id) DO UPDATE SET allowed=excluded.allowed,changed_by=excluded.changed_by,changed_at=excluded.changed_at").bind(staffId,permission.id,mode==="allow"?1:0,actor.staffId),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'hrm.staff.permission.override','security','staff',?,?,?)").bind(actor.staffId,String(staffId),JSON.stringify({permission_key:key,mode:before}),JSON.stringify({permission_key:key,mode}))
  ]);
  return response({success:true,message:"Employee permission updated",permission_key:key,mode});
 }catch{return response({success:false,error:"Could not save this permission. No role template was changed."},500);}
}
