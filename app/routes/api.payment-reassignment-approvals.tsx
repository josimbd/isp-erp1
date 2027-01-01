import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {movePayment,pendingMoves,sendMove,transferAccess} from "../lib/payment-reassignment.server";

const staffAccess={getStaffSession,hasPermission};
export async function loader({context,request}:LoaderFunctionArgs){
  return pendingMoves(await transferAccess(context.cloudflare.env as AuthEnv,request,true,staffAccess));
}
export async function action({context,request}:ActionFunctionArgs){
  const ctx=await transferAccess(context.cloudflare.env as AuthEnv,request,true,staffAccess);
  const body=await request.json().catch(()=>null);
  if(!body||typeof body!=="object"||Array.isArray(body))return sendMove({success:false,error:"Invalid decision"},400);
  return movePayment(ctx,body as Record<string,unknown>,true);
}
