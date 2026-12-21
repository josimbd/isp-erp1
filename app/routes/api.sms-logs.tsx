import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const actor=await getStaffSession(env,request);
  const headers={"Cache-Control":"no-store"};
  if(!actor)return Response.json({success:false,error:"Authentication required."},{status:401,headers});
  if(!(actor.role==="admin"||actor.role==="super_admin")||!hasPermission(actor,"roles.manage"))
    return Response.json({success:false,error:"SMS administration permission required."},{status:403,headers});
  if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB)return Response.json({success:false,error:"Isolated installation required."},{status:403,headers});
  const raw=new URL(request.url).searchParams.get("limit")??"50";
  const limit=/^[1-9]\d{0,2}$/.test(raw)?Math.min(100,Number(raw)):50;
  const {results}=await env.DB.prepare(`SELECT * FROM (
    SELECT 'legacy' AS source,id,CASE WHEN message LIKE 'SMS submitted:%' THEN 'submitted' ELSE 'failed' END AS status,created_at FROM system_logs WHERE category='system' AND (message LIKE 'SMS submitted:%' OR message LIKE 'SMS failed:%')
    UNION ALL SELECT 'manual',id,CASE WHEN json_valid(message) THEN json_extract(message,'$.status') ELSE 'unknown' END,created_at FROM system_logs WHERE category='sms'
    UNION ALL SELECT 'invoice',id,status,created_at FROM invoice_notifications WHERE channel='sms'
    UNION ALL SELECT 'invoice_queue',id,status,created_at FROM invoice_notification_queue WHERE channel='sms'
    UNION ALL SELECT 'outbox',id,status,created_at FROM notification_outbox WHERE channel='sms' AND (support_tenant IS NULL OR support_tenant='owner_standalone')
  ) ORDER BY created_at DESC,id DESC LIMIT ?`).bind(limit).all();
  return Response.json({success:true,data:results},{headers});
}
