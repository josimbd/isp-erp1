import {decideTransfer,transferHeadOffice,transferScope} from "../lib/payment-transfer.server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.transfer.approve")) return Response.json({success:false,error:"Transfer approval permission required"},{status:403});
  const {results}=await env.DB.prepare("SELECT * FROM payment_transfer_requests WHERE status='pending' AND "+transferScope+" ORDER BY created_at ASC LIMIT 100").bind(session.staffId,session.staffId).all();
  return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs) {
  if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.transfer.approve")) return Response.json({success:false,error:"Transfer approval permission required"},{status:403});
  if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) return Response.json({success:false,error:"JSON request body required"},{status:415});
  let body:unknown; try{body=await request.json();}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400});}
  if(!body||typeof body!=="object"||Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input=body as Record<string,unknown>;
  const id=Number(input.request_id);
  const decision=input.decision==="approve"?"approved":input.decision==="reject"?"rejected":null;
  const reason=typeof input.reason==="string"?input.reason.trim().slice(0,500):"";
  if(!Number.isSafeInteger(id)||id<=0||!decision) return Response.json({success:false,error:"Valid request_id and decision are required"},{status:400});
  if(!await transferHeadOffice(env.DB,session.staffId))return Response.json({success:false,error:"Head Office approval required"},{status:403});
  const result=await decideTransfer(env.DB,session.staffId,id,decision,reason);
  return result.ok?Response.json({success:true,message:result.message}):Response.json({success:false,error:result.error},{status:result.status});
}
