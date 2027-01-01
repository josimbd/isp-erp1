import {createAdminSession,destroyAdminSession,digestHex,getStaffSession,readSessionToken,sessionCookie,type AuthEnv} from "./auth.server";
import {optional,suiteActor} from "./branch-suite.server";
import {isArchivedPop} from "./pop-archive.server";
import {ensurePopLogin} from "./pop-setup.server";

/* A Super Admin opens the ERP as one POP. The view is a real session of the POP's own login,
 * so every page keeps the POP's limits. The admin's session waits in a second cookie. */
const MAX_VIEW_MS=8*60*60_000,RETURN="jupiter_pop_return";
const returnCookie=(token:string,seconds:number)=>`${RETURN}=${token}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=${seconds}`;
const returnToken=(request:Request)=>new RegExp("(?:^|;\\s*)"+RETURN+"=([0-9a-f]{64})(?:;|$)").exec(request.headers.get("Cookie")??"")?.[1]??null;
const as=(request:Request,token:string)=>new Request(request.url,{headers:{Cookie:"jupiter_session="+token}});
const audit=(env:AuthEnv,admin:number,action:string,pop:number,after:unknown)=>
 env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'security','pop',?,?)").bind(admin,action,String(pop),JSON.stringify(after));

export type PopView={popId:number;name:string;adminId:number;valid:boolean};
/** Null for a normal session. valid turns false after 8 hours, after Exit, or when the admin loses the role. */
export async function popView(env:AuthEnv,request:Request):Promise<PopView|null>{
 const token=readSessionToken(request);
 if(!token)return null;
 const row=await optional(env.DB.prepare(`SELECT v.pop_id,p.name,v.admin_id,v.started_at_ms,v.ended_at_ms,s.is_active,s.role,COALESCE(a.login_enabled,1) AS open,
   COALESCE(a.revoked_after_ms,0) AS revoked,EXISTS(SELECT 1 FROM enterprise_staff_scopes e WHERE e.staff_id=s.id) AS scoped
  FROM pop_view_sessions v JOIN pops p ON p.id=v.pop_id JOIN staff s ON s.id=v.admin_id LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id WHERE v.session_digest=?`)
  .bind(await digestHex(token)).first<{pop_id:number;name:string;admin_id:number;started_at_ms:number;ended_at_ms:number|null;is_active:number;role:string;open:number;revoked:number;scoped:number}>());
 return row&&{popId:row.pop_id,name:row.name,adminId:row.admin_id,valid:row.ended_at_ms===null&&Date.now()-row.started_at_ms<MAX_VIEW_MS&&row.started_at_ms>row.revoked
  &&row.is_active===1&&row.open===1&&row.role==="super_admin"&&!row.scoped};
}
/** Records who really made a change during a view. The POP's own profile and password stay out of reach. */
export async function popViewWrite(env:AuthEnv,view:PopView,method:string,path:string){
 if(/\/(my-profile|staff-security|[\w-]*(password|passkey|webauthn))/.test(path))return false;
 await audit(env,view.adminId,"pop.view.write",view.popId,{method,path}).run();
 return true;
}
export async function startPopView(env:AuthEnv,request:Request,popId:number){
 const s=await suiteActor(env,request,"branches.manage"),own=readSessionToken(request);
 if(!s.superAdmin||!own||request.headers.has("Authorization"))throw new Response("Only the ISP Super Admin can open a POP view.",{status:403});
 if(!Number.isSafeInteger(popId)||popId<1||await isArchivedPop(env.DB,popId))throw new Response("Select a POP.",{status:404});
 // No account is made while the view itself cannot be recorded.
 if(!await optional(env.DB.prepare("SELECT 1 FROM pop_view_sessions LIMIT 1").all()))throw new Response("Setup is pending. Apply the Branch & POPs database update first.",{status:503});
 const login=await ensurePopLogin(env.DB,s.actor,popId);
 if(!login)throw new Response("This POP has no login yet. Create one in Edit POP first.",{status:409});
 if(!login.login_enabled)throw new Response("This POP login is locked. Unlock it first.",{status:409});
 const token=await createAdminSession(env,login.staff_id);
 try{
  // The record and its audit come first. Without them the session is not handed out.
  await env.DB.batch([env.DB.prepare("INSERT INTO pop_view_sessions(session_digest,pop_id,staff_id,admin_id,started_at_ms) VALUES(?,?,?,?,?)").bind(await digestHex(token),popId,login.staff_id,s.actor.staffId,Date.now()),
   audit(env,s.actor.staffId,"pop.view.start",popId,{staff_id:login.staff_id})]);
  if((await getStaffSession(env,as(request,token)))?.staffId!==login.staff_id)throw new Response("This POP login has no menu yet. Give it a role first.",{status:409});
 }catch(error){
  await destroyAdminSession(env,as(request,token));
  if(/no such table/i.test(String(error)))throw new Response("Setup is pending. Apply the Branch & POPs database update first.",{status:503});
  throw error;
 }
 return redirect(request,"/",[sessionCookie(token),returnCookie(own,MAX_VIEW_MS/1000)]);
}
export async function exitPopView(env:AuthEnv,request:Request){
 const token=readSessionToken(request),view=await popView(env,request),own=returnToken(request);
 if(!token||!view)throw new Response("No POP view is open.",{status:409});
 await env.DB.batch([env.DB.prepare("UPDATE pop_view_sessions SET ended_at_ms=? WHERE session_digest=? AND ended_at_ms IS NULL").bind(Date.now(),await digestHex(token)),audit(env,view.adminId,"pop.view.exit",view.popId,{})]);
 await destroyAdminSession(env,as(request,token));
 // Only the same admin's own live session comes back. Otherwise they sign in again.
 const admin=own?await getStaffSession(env,as(request,own)):null,back=own&&admin?.staffId===view.adminId;
 return redirect(request,back?"/branches?tab=pops":"/login",[back?sessionCookie(own):"jupiter_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",returnCookie("",0)]);
}
/** Sign out during a view also ends the waiting admin session. */
export async function endReturnSession(env:AuthEnv,request:Request){
 const own=returnToken(request);
 if(!own)return null;
 await destroyAdminSession(env,as(request,own));
 return returnCookie("",0);
}
function redirect(request:Request,to:string,cookies:string[]){
 const headers=new Headers({Location:new URL(to,request.url).toString(),"Cache-Control":"no-store"});
 for(const cookie of cookies)headers.append("Set-Cookie",cookie);
 return new Response(null,{status:303,headers});
}
