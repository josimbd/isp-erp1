import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {movePayment,pendingMoves,previewMove,sendMove,transferAccess} from "../lib/payment-reassignment.server";

const staffAccess={getStaffSession,hasPermission};
export async function loader({context,request}:LoaderFunctionArgs){
  const query=new URL(request.url).searchParams;
  const preview=query.has("payment_id");
  const ctx=await transferAccess(context.cloudflare.env as AuthEnv,request,!preview,staffAccess);
  return preview?previewMove(ctx,query):pendingMoves(ctx);
}
export async function action({context,request}:ActionFunctionArgs){
  const ctx=await transferAccess(context.cloudflare.env as AuthEnv,request,false,staffAccess);
  const body=await request.json().catch(()=>null);
  if(!body||typeof body!=="object"||Array.isArray(body))return sendMove({success:false,error:"Invalid transfer"},400);
  return movePayment(ctx,body as Record<string,unknown>,false);
}
