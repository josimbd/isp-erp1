import {revokeAccess} from "../lib/staff-revocation.server";
import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, isSameOrigin, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !await tenantSettingsAdmin(env,session)) {
    return Response.json({success:false,error:"Administrator permission required"},{status:403});
  }
  const {results:roles}=await env.DB.prepare(
    "SELECT id,role_key,role_name,description,is_active,is_system FROM roles WHERE role_key NOT IN ('admin','super_admin') ORDER BY role_name"
  ).all();
  const {results:staff}=await env.DB.prepare(
    "SELECT s.id,s.name,s.email,s.role,s.is_active,r.role_key,r.role_name "+
    "FROM staff s LEFT JOIN staff_role_assignments a ON a.staff_id=s.id "+
    "LEFT JOIN roles r ON r.id=a.role_id ORDER BY s.name"
  ).all();
  return Response.json({success:true,roles,staff},{headers:{"Cache-Control":"no-store"}});
}

export async function action({context,request}:ActionFunctionArgs) {
  if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !await tenantSettingsAdmin(env,session)) {
    return Response.json({success:false,error:"Administrator permission required"},{status:403});
  }
  if(!isSameOrigin(request)) return Response.json({success:false,error:"Invalid request origin"},{status:403});
  if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) {
    return Response.json({success:false,error:"JSON request body required"},{status:415});
  }
  let body:unknown;
  try { body=await request.json(); } catch { return Response.json({success:false,error:"Malformed JSON"},{status:400}); }
  if(!body || typeof body!=="object" || Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input=body as Record<string,unknown>;
  const operation=String(input.operation||"assign");
  const roleKey=typeof input.role_key==="string"?input.role_key.trim():"";
  if(operation==="create_role"||operation==="update_role"||operation==="set_role_status"||operation==="delete_role"){
    const roleName=typeof input.role_name==="string"?input.role_name.trim():"";
    const description=typeof input.description==="string"?input.description.trim().slice(0,500):"";
    const id=Number(input.id);
    if(operation==="create_role"){
      const key=typeof input.role_key==="string"?input.role_key.trim().toLowerCase():"";
      if(!/^[a-z][a-z0-9_]{2,39}$/.test(key)||!roleName||roleName.length>80)return Response.json({success:false,error:"Use a unique role key and a role name up to 80 characters."},{status:400});
      try{await env.DB.batch([
        env.DB.prepare("INSERT INTO roles(role_key,role_name,description,is_system,is_active) VALUES(?,?,?,0,1)").bind(key,roleName,description||null),
        env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'role.create','security','role',?,?)").bind(session.staffId,key,JSON.stringify({role_name:roleName,description}))
      ]);return Response.json({success:true,message:"Custom role created"},{status:201});}catch{return Response.json({success:false,error:"Role key is already in use or role could not be created"},{status:409});}
    }
    if(!Number.isSafeInteger(id)||id<=0)return Response.json({success:false,error:"Valid role ID required"},{status:400});
    const target=await env.DB.prepare("SELECT id,role_key,is_system FROM roles WHERE id=?").bind(id).first<{id:number;role_key:string;is_system:number}>();
    if(!target||target.is_system===1||["admin","super_admin"].includes(target.role_key))return Response.json({success:false,error:"Built-in role is protected"},{status:403});
    if(operation==="delete_role"){
      // The assignment check runs again inside the batch, so a role given to someone meanwhile survives.
      const unused="is_system=0 AND NOT EXISTS(SELECT 1 FROM staff_role_assignments a WHERE a.role_id=roles.id)";
      const done=await env.DB.batch([
        env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json) SELECT ?,'role.delete','security','role',role_key,json_object('role_name',role_name) FROM roles WHERE id=? AND "+unused).bind(session.staffId,id),
        env.DB.prepare("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE id=? AND "+unused+")").bind(id),
        env.DB.prepare("DELETE FROM roles WHERE id=? AND "+unused).bind(id)
      ]);
      return done[2].meta.changes?Response.json({success:true,message:"Role deleted"}):Response.json({success:false,error:"Staff still use this role. Give them another role first."},{status:409});
    }
    if(operation==="update_role"){
      if(!roleName||roleName.length>80)return Response.json({success:false,error:"Role name is required"},{status:400});
      await env.DB.batch([
        env.DB.prepare("UPDATE roles SET role_name=?,description=? WHERE id=? AND is_system=0").bind(roleName,description||null,id),
        env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'role.update','security','role',?,?)").bind(session.staffId,target.role_key,JSON.stringify({role_name:roleName,description}))
      ]);
      return Response.json({success:true,message:"Role updated"});
    }
    if(typeof input.is_active!=="boolean")return Response.json({success:false,error:"Explicit role status required"},{status:400});
    await env.DB.batch([
      ...(!input.is_active?[revokeAccess(env.DB,session.staffId,"role",id)]:[]),
      env.DB.prepare("UPDATE roles SET is_active=? WHERE id=? AND is_system=0").bind(input.is_active?1:0,id),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'role.status.update','security','role',?,?)").bind(session.staffId,target.role_key,JSON.stringify({is_active:input.is_active}))
    ]);
    return Response.json({success:true,message:input.is_active?"Role activated":"Role deactivated; assigned staff no longer receive this role's permissions"});
  }
  const staffId=Number(input.staff_id);
  if(!Number.isSafeInteger(staffId)||staffId<=0||!roleKey) return Response.json({success:false,error:"Valid staff_id and role_key are required"},{status:400});
  if(roleKey==="super_admin" || roleKey==="admin") return Response.json({success:false,error:"Built-in administrator roles cannot be assigned through staff role mapping"},{status:403});
  const target=await env.DB.prepare("SELECT id,role FROM staff WHERE id=? AND is_active=1").bind(staffId).first<{id:number;role:string}>();
  if(!target) return Response.json({success:false,error:"Active staff member not found"},{status:404});
  if(target.role==="admin" || target.role==="super_admin") return Response.json({success:false,error:"Built-in administrator access cannot be downgraded here"},{status:409});
  const role=await env.DB.prepare("SELECT id,role_key FROM roles WHERE role_key=? AND is_active=1").bind(roleKey).first<{id:number;role_key:string}>();
  if(!role) return Response.json({success:false,error:"Unknown role"},{status:404});
  try {
    await env.DB.batch([
      revokeAccess(env.DB,session.staffId,"staff",staffId),
      env.DB.prepare("DELETE FROM staff_role_assignments WHERE staff_id=?").bind(staffId),
      env.DB.prepare("INSERT INTO staff_role_assignments(staff_id,role_id,assigned_by) VALUES(?,?,?)").bind(staffId,role.id,session.staffId),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
        .bind(session.staffId,"staff.role.assign","security","staff",String(staffId),JSON.stringify({role_key:roleKey}))
    ]);
    return Response.json({success:true,message:"Staff role updated. The staff member should sign in again to refresh access."},{headers:{"Cache-Control":"no-store"}});
  } catch {
    return Response.json({success:false,error:"Role assignment could not be saved"},{status:500});
  }
}
