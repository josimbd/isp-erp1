import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession,hasPermission,type AuthEnv } from "../lib/auth.server";
import {canReadOperationalAudit,readOperationalAudit} from "../../src/core/auditLogger";
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 let session: Awaited<ReturnType<typeof getStaffSession>>;
 try { session=await getStaffSession(env,request,false,{throwOnError:true}); }
 catch { return Response.json({success:false,error:"Session verification temporarily unavailable",retryable:true},{status:503,headers:{"Cache-Control":"no-store"}}); }
 if(!session)return Response.json({success:false,error:"Unauthorized"},{status:401,headers:{"Cache-Control":"no-store"}});
 if(session.role!=="admin"&&session.role!=="super_admin"&&!hasPermission(session,"security.activity.view"))return Response.json({success:false,error:"Forbidden"},{status:403,headers:{"Cache-Control":"no-store"}});
 const headers={"Cache-Control":"private, no-store"};
 const view=new URL(request.url).searchParams.get("view");
 if(view==="audit"){
  try{return Response.json({success:true,events:await readOperationalAudit(env,session)},{headers});}
  catch(error){if(error instanceof Response)return Response.json({success:false,error:"Forbidden"},{status:error.status,headers});return Response.json({success:false,error:"Audit records unavailable"},{status:503,headers});}
 }
 const {results}=await env.DB.prepare("SELECT a.id,a.staff_id,COALESCE(a.actor_type,'staff') AS actor_type,COALESCE(a.actor_label,s.name,c.name,'Unknown / unavailable') AS actor_label,COALESCE(a.actor_identifier,s.email,c.portal_username,'') AS actor_identifier,a.event_type,a.ip_address,a.user_agent,a.latitude,a.longitude,a.location_accuracy,a.created_at FROM staff_login_activity a LEFT JOIN staff s ON s.id=a.staff_id LEFT JOIN customers c ON c.id=CAST(a.actor_id AS INTEGER) WHERE COALESCE(a.actor_type,'staff') IN ('staff','customer') ORDER BY a.id DESC LIMIT 200").all();
 return Response.json({success:true,events:results,canAudit:await canReadOperationalAudit(env,session)},{headers:{"Cache-Control":"no-store"}});
}
