import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import {isSmsModuleEnabled} from "../lib/sms";
import {smsReportReader} from "../lib/sms-report-module.server";
import {readSmsReportBalances} from "../lib/sms-report-balance.server";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const headers={"Cache-Control":"no-store"};
  try{
  const actor=await getStaffSession(env,request);
  if(!actor)return Response.json({success:false,error:"Authentication required."},{status:401,headers});
  if(!(actor.role==="admin"||actor.role==="super_admin")||!hasPermission(actor,"roles.manage")||!await tenantSettingsAdmin(env,actor))
    return Response.json({success:false,error:"SMS administration permission required."},{status:403,headers});
  if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB)return Response.json({success:false,error:"Isolated installation required."},{status:403,headers});
  // Cached balance metadata is part of gateway configuration, not report access.
  // It has exactly the same owner authorization and never calls a provider.
  const balanceOnly=new URL(request.url).searchParams.get("scope")==="balances";
  if(balanceOnly){const gaps:string[]=[];const balances=await readSmsReportBalances(env.DB,gaps);
   return Response.json({success:gaps.length===0,balances},{status:gaps.length?503:200,headers});
  }
  if(!await isSmsModuleEnabled(env.DB))return Response.json({success:false,error:"SMS module is disabled."},{status:403,headers});
  const reader=await smsReportReader();
  if(!reader)return Response.json({success:false,error:"Delivery logs unavailable"},{status:404,headers});
  return await reader(env,actor,request);
  }catch{return Response.json({success:false,error:"Delivery logs unavailable",coverage:{complete:false,unavailable_sources:["report"]}},{status:503,headers});}
}
