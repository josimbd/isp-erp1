import {transferScope} from "../lib/payment-transfer.server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.view")) return Response.json({success:false,error:"Payment view permission required"},{status:403});
  const {results}=await env.DB.prepare(
    "SELECT id,request_number,from_account,to_account,amount,currency,reference,reason,status,requested_by,approved_by,approved_at,created_at "+
    "FROM payment_transfer_requests WHERE "+transferScope+" ORDER BY created_at DESC LIMIT 100"
  ).bind(session.staffId,session.staffId).all();;
  return Response.json({success:true,data:results},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs) {
  if(request.method!=="POST") return Response.json({success:false,error:"Method not allowed"},{status:405});
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !hasPermission(session,"payments.transfer.request")) return Response.json({success:false,error:"Payment transfer request permission required"},{status:403});
  if(!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) return Response.json({success:false,error:"JSON request body required"},{status:415});
  let body:unknown; try{body=await request.json();}catch{return Response.json({success:false,error:"Malformed JSON"},{status:400});}
  if(!body||typeof body!=="object"||Array.isArray(body)) return Response.json({success:false,error:"Invalid request body"},{status:400});
  const input=body as Record<string,unknown>;
  const from=typeof input.from_account==="string"?input.from_account.trim().slice(0,100):"";
  const to=typeof input.to_account==="string"?input.to_account.trim().slice(0,100):"";
  const amount=Number(input.amount);
  const reason=typeof input.reason==="string"?input.reason.trim().slice(0,500):"";
  const reference=typeof input.reference==="string"?input.reference.trim().slice(0,100):"";
  if(!from||!to||from===to||!reason||!Number.isFinite(amount)||amount<=0||amount>100000000) return Response.json({success:false,error:"Provide different source/destination accounts, a valid amount and reason"},{status:400});
  const [fromAccount,toAccount]=await Promise.all([
    env.DB.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active'").bind(from).first(),
    env.DB.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active'").bind(to).first()
  ]);
  if(!fromAccount||!toAccount) return Response.json({success:false,error:"Create both source and destination as active Finance Accounts before requesting a transfer"},{status:400});
  const requestNumber="PTR-"+new Date().getFullYear()+"-"+crypto.randomUUID().slice(0,8).toUpperCase();
  try{
    await env.DB.batch([
      env.DB.prepare("INSERT INTO payment_transfer_requests(request_number,from_account,to_account,amount,reference,reason,requested_by) VALUES(?,?,?,?,?,?,?)").bind(requestNumber,from,to,amount,reference||null,reason,session.staffId),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(session.staffId,"payment_transfer.request","payments","payment_transfer",requestNumber,JSON.stringify({from,to,amount,reference,reason}))
    ]);
    return Response.json({success:true,request_number:requestNumber,message:"Transfer request submitted for approval"},{status:201});
  }catch{return Response.json({success:false,error:"Transfer request could not be saved"},{status:500});}
}
