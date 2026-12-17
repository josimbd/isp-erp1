import {Link,Outlet,useLoaderData,useLocation,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,type AuthEnv} from "../lib/auth.server";
import {settingsTabAccess} from "../lib/payment-settings-access.server";
import {useUiLanguage} from "../lib/use-ui-language";

export async function loader({request,context}:LoaderFunctionArgs){
 let show=false;
 try{
  const env=context.cloudflare.env as AuthEnv,staff=await getStaffSession(env,request);
  if(staff)show=(await settingsTabAccess(env,staff)).mfs;
 }catch{/* Fail closed only for the optional setup link. */}
 return Response.json({show},{headers:{"Cache-Control":"private, no-store"}});
}
export default function BkashPaybillSettingsWorkspace(){
 const {show}=useLoaderData<typeof loader>(),{pathname}=useLocation(),{t}=useUiLanguage();
 return <>
  {show&&pathname.replace(/\/$/,"")==="/settings/payments"&&<nav aria-label={t("bKash PayBill setup")}><Link to="/settings/payments/bkash-paybill-v14">{t("bKash PayBill Outbound API")}</Link></nav>}
  <Outlet/>
 </>;
}
