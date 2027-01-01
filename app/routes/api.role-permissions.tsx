import {revokeAccess} from "../lib/staff-revocation.server";
import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import {moduleAccess} from "../lib/module-access.server";
import {cascade} from "../lib/cascade.server";
import {actionPage} from "../lib/access-levels";
import catalog from "../config/access-actions.json";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, isSameOrigin, type AuthEnv, type StaffSession } from "../lib/auth.server";

async function requireAdmin(env:AuthEnv,request:Request) {
  const session=await getStaffSession(env,request);
  if(!session || !await tenantSettingsAdmin(env,session)) return null;
  return session;
}
type Permission={permission_key:string;module:string;action:string;description:string|null};
/** Actions used by the code but not stored yet. They are listed at once and stored on first save. */
async function unlistedActions(env:AuthEnv):Promise<Permission[]>{
  const stored=new Set((await env.DB.prepare("SELECT permission_key FROM permissions").all<{permission_key:string}>()).results.map(p=>p.permission_key));
  return catalog.filter(key=>!stored.has(key)).map(key=>({permission_key:key,module:key.split(".")[0],action:key.split(".").slice(1).join("_"),description:null}));
}
const roleList=(env:AuthEnv)=>
    env.DB.prepare("SELECT r.id,r.role_key,r.role_name,r.description,r.is_active,r.is_system,r.created_at,(SELECT COUNT(DISTINCT a.staff_id) FROM staff_role_assignments a WHERE a.role_id=r.id) AS users FROM roles r WHERE r.role_key NOT IN ('admin','super_admin') ORDER BY r.role_name").all();
/** Login accounts. Pass a staff id to read only that person, or 0 for everyone. */
const userList=(env:AuthEnv,staffId:number)=>
    env.DB.prepare(`SELECT s.id,s.name,s.email,s.phone,s.role,s.department,s.is_active,p.employee_code,c.login_id,COALESCE(c.login_enabled,1) AS login_enabled,
      CASE WHEN a.staff_id IS NULL THEN 0 ELSE 1 END AS has_password,
      COALESCE((SELECT e.new_status FROM hrm_staff_lifecycle_events e WHERE e.staff_id=s.id ORDER BY e.id DESC LIMIT 1),CASE WHEN s.is_active=1 THEN 'active' ELSE 'inactive' END) AS employment,
      (SELECT GROUP_CONCAT(r.role_key) FROM staff_role_assignments x JOIN roles r ON r.id=x.role_id WHERE x.staff_id=s.id) AS roles
      FROM staff s LEFT JOIN hrm_staff_profiles p ON p.staff_id=s.id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id LEFT JOIN staff_auth a ON a.staff_id=s.id
      WHERE (?1=0 OR s.id=?1) ORDER BY s.name,s.id`).bind(staffId).all();
async function workspace(env:AuthEnv,session:StaffSession){
  const [roles,users,stored,grants,extra,access,rules]=await Promise.all([
    roleList(env),
    userList(env,0),
    env.DB.prepare("SELECT permission_key,module,action,description FROM permissions ORDER BY module,action").all<Permission>(),
    env.DB.prepare("SELECT r.role_key,p.permission_key FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE rp.allowed=1 AND r.role_key NOT IN ('admin','super_admin')").all<{role_key:string;permission_key:string}>(),
    unlistedActions(env),moduleAccess(env),cascade(env,session).then(c=>c.editor())
  ]);
  const actions=[...stored.results,...extra].filter(p=>access.permissionAllowed(p.module,p.permission_key)).map(p=>({...p,page:actionPage(p.permission_key)}));
  const granted:Record<string,string[]>={};
  for(const g of grants.results)(granted[g.role_key]??=[]).push(g.permission_key);
  return {success:true,roles:roles.results,users:users.results,actions,granted,pages:rules.pages,labels:rules.labels,
    limits:rules.targets.filter(t=>t.id.startsWith("role:")).map(({id,levels,options,on})=>({id:Number(id.slice(5)),levels,options,on})),selfId:session.staffId};
}
export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await requireAdmin(env,request);
  const params=new URL(request.url).searchParams;
  if(session&&params.get("view")==="wizard"){
    const staffId=Number(params.get("staff_id")??0);
    if(!Number.isSafeInteger(staffId)||staffId<0)return Response.json({success:false,error:"Invalid staff"},{status:400});
    const [roles,users]=await Promise.all([roleList(env),userList(env,staffId)]);
    return Response.json({success:true,roles:roles.results,users:users.results,selfId:session.staffId},{headers:{"Cache-Control":"private, no-store"}});
  }
  if(session&&params.get("view")==="workspace")
    return Response.json(await workspace(env,session),{headers:{"Cache-Control":"private, no-store"}});
  if(!session) return Response.json({success:false,error:"Administrator permission required"},{status:403});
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
  const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
  const levels=record(input.levels)?input.levels:{},rights=record(input.rights)?input.rights:{};
  const limited=Object.keys(levels).length+Object.keys(rights).length>0;
  const changes=Array.isArray(input.changes)?input.changes:limited?[]:[input];
  if(!roleKey||!changes.length&&!limited||changes.some(p=>!p||typeof p.permission_key!=="string"||!p.permission_key||typeof p.allowed!=="boolean")
     ||new Set(changes.map(p=>p.permission_key)).size!==changes.length)
    return Response.json({success:false,error:"Unique permission keys and boolean values required"},{status:400});
  if(roleKey==="super_admin"||roleKey==="admin") return Response.json({success:false,error:"Built-in administrator permissions are protected"},{status:403});
  const role=await env.DB.prepare("SELECT id FROM roles WHERE role_key=? AND is_active=1").bind(roleKey).first<{id:number}>();
  if(!role)return Response.json({success:false,error:"Role unavailable"},{status:404});
  const access=await moduleAccess(env);
  const fresh=(await unlistedActions(env)).filter(p=>changes.some(c=>c.permission_key===p.permission_key)&&access.permissionAllowed(p.module,p.permission_key));
  if(fresh.length)await env.DB.batch(fresh.map(p=>env.DB.prepare("INSERT OR IGNORE INTO permissions(permission_key,module,action) VALUES(?,?,?)").bind(p.permission_key,p.module,p.action)));
  const records=await env.DB.prepare("SELECT id,module,permission_key FROM permissions").all<{id:number;module:string;permission_key:string}>();
  const ids=new Map(records.results.filter(p=>access.permissionAllowed(p.module,p.permission_key)).map(p=>[p.permission_key,p.id]));
  const values=changes.map(({permission_key,allowed})=>({permission_key,allowed}));
  if(values.some(p=>!ids.has(p.permission_key)))return Response.json({success:false,error:"Permission unavailable"},{status:404});
  if(limited){
    try{await (await cascade(env,session)).saveRole(role.id,levels as Record<string,number>,rights as Record<string,boolean>);}
    catch(e){
      const status=e instanceof Response?e.status:500;
      return Response.json({success:false,error:status===409?"Permissions changed in another window. Reload and try again.":status===403?"A menu or right is outside this installation's access":"Menu access could not be saved"},{status});
    }
    if(!values.length)return Response.json({success:true,message:"Role access updated"});
  }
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
