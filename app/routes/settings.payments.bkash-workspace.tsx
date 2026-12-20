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
  {show&&[ "/settings/payments", "/settings/payments/bkash-paybill-v14", "/settings/payments/bkash-v2" ].includes(pathname.replace(/\/$/,""))&&<nav aria-label="bKash payment products" className="flex flex-wrap gap-3 py-2"><Link to="/settings/payments/bkash-paybill-v14">{t("bKash PayBill Outbound API")}</Link><Link to="/settings/payments/bkash-v2">bKash Tokenized Checkout V2</Link></nav>}
  <Outlet/>
 </>;
}
