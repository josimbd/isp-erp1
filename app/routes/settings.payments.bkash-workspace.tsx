import {Navigate,Outlet,useLocation,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,type AuthEnv} from "../lib/auth.server";
import {settingsTabAccess} from "../lib/payment-settings-access.server";

export async function loader({request,context}:LoaderFunctionArgs){
 let show=false;
 try{
  const env=context.cloudflare.env as AuthEnv,staff=await getStaffSession(env,request);
  if(staff)show=(await settingsTabAccess(env,staff)).mfs;
 }catch{/* Fail closed only for the optional setup link. */}
 return Response.json({show},{headers:{"Cache-Control":"private, no-store"}});
}
export default function BkashPaybillSettingsWorkspace(){
 const {pathname,search,hash}=useLocation();
 const canonical=pathname.replace(/\/$/,"");
 if(canonical==="/settings/payments"||canonical==="/settings/payments/bkash-paybill-v14"||canonical==="/settings/payments/bkash-v2"){
  const target=canonical.replace("/settings/payments","/payments");
  const query=new URLSearchParams(search);query.delete("workspace");
  return <Navigate replace to={target+(query.size?"?"+query.toString():"")+hash}/>;
 }
 return <Outlet/>;
}
