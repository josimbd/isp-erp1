import {revokeAccess} from "../lib/staff-revocation.server";
import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import {moduleAccess} from "../lib/module-access.server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, isSameOrigin, type AuthEnv } from "../lib/auth.server";

async function requireAdmin(env:AuthEnv,request:Request) {
  const session=await getStaffSession(env,request);
  if(!session || !await tenantSettingsAdmin(env,session)) return null;
  return session;
}
export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  if(!await requireAdmin(env,request)) return Response.json({success:false,error:"Administrator permission required"},{status:403});
  const {results}=await env.DB.prepare(
    "SELECT r.role_key,r.role_name,p.permission_key,p.module,p.action,COALESCE(rp.allowed,0) AS allowed "+
    "FROM roles r CROSS JOIN permissions p LEFT JOIN role_permissions rp ON rp.role_id=r.id AND rp.permission_id=p.id "+
    "WHERE r.role_key<>'super_admin' AND r.is_active=1 ORDER BY r.role_name,p.module,p.action"
  ).all();
  const access=await moduleAccess(env);
  return Response.json({success:true,data:results.filter(p=>access.permissionAllowed(String(p.module),String(p.permission_key)))},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs) {
  if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  const env=context.cloudflare.env as AuthEnv;
  const session=await requireAdmin(env,request);
  if(!session) return Response.json({success:false,error:"Administrator permission required"},{status:403});
  if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) return Response.json({success:false,error:"JSON request body required"},{status:415});
  let body:unknown; try{body=await request.json();}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400});}
  if(!body||typeof body!=="object"||Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input=body as Record<string,unknown>;
  const roleKey=typeof input.role_key==="string"?input.role_key.trim():"";
  if(!isSameOrigin(request))return Response.json({success:false,error:"Invalid origin"},{status:403});
  const changes=Array.isArray(input.changes)?input.changes:[input];
  if(!roleKey||!changes.length||changes.some(p=>!p||typeof p.permission_key!=="string"||!p.permission_key||typeof p.allowed!=="boolean")
     ||new Set(changes.map(p=>p.permission_key)).size!==changes.length)
    return Response.json({success:false,error:"Unique permission keys and boolean values required"},{status:400});
  if(roleKey==="super_admin"||roleKey==="admin") return Response.json({success:false,error:"Built-in administrator permissions are protected"},{status:403});
  const role=await env.DB.prepare("SELECT id FROM roles WHERE role_key=? AND is_active=1").bind(roleKey).first<{id:number}>();
  if(!role)return Response.json({success:false,error:"Role unavailable"},{status:404});
  const access=await moduleAccess(env);
  const records=await env.DB.prepare("SELECT id,module,permission_key FROM permissions").all<{id:number;module:string;permission_key:string}>();
  const ids=new Map(records.results.filter(p=>access.permissionAllowed(p.module,p.permission_key)).map(p=>[p.permission_key,p.id]));
  const values=changes.map(({permission_key,allowed})=>({permission_key,allowed}));
  if(values.some(p=>!ids.has(p.permission_key)))return Response.json({success:false,error:"Permission unavailable"},{status:404});
  try{
    const statements:D1PreparedStatement[]=[];
    for(let i=0;i<values.length;i+=16){
      const chunk=values.slice(i,i+16);
      statements.push(env.DB.prepare("INSERT INTO role_permissions(role_id,permission_id,allowed) VALUES "+chunk.map(()=>"(?,?,?)").join(",")+" ON CONFLICT(role_id,permission_id) DO UPDATE SET allowed=excluded.allowed").bind(...chunk.flatMap(p=>[role.id,ids.get(p.permission_key)!,p.allowed?1:0])));
    }
    await env.DB.batch([
      ...(values.some(p=>!p.allowed)?[revokeAccess(env.DB,session.staffId,"role",role.id)]:[]),
      ...statements,
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,"role.permission.update","security","role",roleKey,JSON.stringify(values))
    ]);
    return Response.json({success:true,message:"Role permission updated"});
  }catch{return Response.json({success:false,error:"Permission could not be updated"},{status:500});}
}
