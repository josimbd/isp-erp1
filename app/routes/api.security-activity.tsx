import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession,hasPermission,type AuthEnv } from "../lib/auth.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 let session: Awaited<ReturnType<typeof getStaffSession>>;
 try { session=await getStaffSession(env,request,false,{throwOnError:true}); }
 catch { return Response.json({success:false,error:"Session verification temporarily unavailable",retryable:true},{status:503,headers:{"Cache-Control":"no-store"}}); }
 if(!session)return Response.json({success:false,error:"Unauthorized"},{status:401,headers:{"Cache-Control":"no-store"}});
 if(session.role!=="admin"&&session.role!=="super_admin"&&!hasPermission(session,"security.activity.view"))return Response.json({success:false,error:"Forbidden"},{status:403,headers:{"Cache-Control":"no-store"}});
 const headers={"Cache-Control":"no-store"};
 try{
  const admin=["admin","super_admin"].includes(session.role);
  const global=admin&&!await env.DB.prepare(`SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?
   UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=?
   UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=? LIMIT 1`).bind(session.staffId,session.staffId,session.staffId).first().catch(()=>({denied:true}));
  // Unknown login identities and installation-wide location data require an
  // unscoped administrator. Scoped readers may only see their own or mapped accounts.
  const scope=global?"":` AND ((COALESCE(a.actor_type,'staff')='staff'
    AND (a.staff_id=? OR EXISTS(SELECT 1 FROM enterprise_staff_scopes member
      JOIN enterprise_staff_scopes viewer ON viewer.branch_id IS member.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id)
      WHERE member.staff_id=a.staff_id AND viewer.staff_id=?)))
    OR (a.actor_type='customer' AND ?=1 AND CAST(c.id AS TEXT)=CAST(a.actor_id AS TEXT) AND ${STAFF_CUSTOMER_SCOPE_SQL}))`;
  const networks=!!await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='login_networks'").first();
  const {results}=await env.DB.prepare("SELECT a.id,a.staff_id,COALESCE(a.actor_type,'staff') AS actor_type,COALESCE(a.actor_label,s.name,c.name,'Unknown / unavailable') AS actor_label,COALESCE(a.actor_identifier,s.email,c.portal_username,'') AS actor_identifier,a.event_type,a.ip_address,a.user_agent,a.latitude,a.longitude,a.location_accuracy,a.created_at,"+(networks?"n.provider":"NULL")+" AS provider,CASE WHEN a.event_type='login' AND COALESCE(a.actor_type,'staff')='staff' THEN (SELECT CASE WHEN e.event_type IN ('logout','idle_timeout') THEN CAST((julianday(e.created_at)-julianday(a.created_at))*86400 AS INTEGER) END FROM staff_login_activity e WHERE e.staff_id=a.staff_id AND e.id>a.id AND COALESCE(e.actor_type,'staff')='staff' AND e.event_type IN ('login','logout','idle_timeout') ORDER BY e.id LIMIT 1) END AS duration_seconds FROM staff_login_activity a"+(networks?" LEFT JOIN login_networks n ON n.ip_address=a.ip_address":"")+" LEFT JOIN staff s ON s.id=a.staff_id LEFT JOIN customers c ON c.id=CAST(a.actor_id AS INTEGER) WHERE COALESCE(a.actor_type,'staff') IN ('staff','customer')"+scope+" ORDER BY a.id DESC LIMIT 200").bind(...(global?[]:[session.staffId,session.staffId,admin||hasPermission(session,"customers.view")?1:0,session.staffId])).all();
  return Response.json({success:true,events:results},{headers});
 }catch{return Response.json({success:false,error:"Security activity is temporarily unavailable."},{status:503,headers});}
}
