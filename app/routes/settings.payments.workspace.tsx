import {Link, Outlet, useLoaderData, useLocation, type LoaderFunctionArgs} from "react-router";
import {getStaffSession, type AuthEnv} from "../lib/auth.server";
import {settingsTabAccess} from "../lib/payment-settings-access.server";
import {useUiLanguage} from "../lib/use-ui-language";
import "../styles/payment-static-ip-proxy.css";

export async function loader({request,context}:LoaderFunctionArgs){
  let canConfigureProxy=false;
  try{
    const env=context.cloudflare.env as AuthEnv;
    const staff=await getStaffSession(env,request);
    if(staff)canConfigureProxy=(await settingsTabAccess(env,staff)).mfs;
  }catch{/* Only this optional link fails closed; preserve the existing Payments route. */}
  return Response.json({canConfigureProxy},{headers:{"Cache-Control":"private, no-store"}});
}

export default function PaymentSettingsWorkspace(){
  const {canConfigureProxy}=useLoaderData<typeof loader>();
  const {pathname}=useLocation();
  const {t}=useUiLanguage();
  return <>
    {canConfigureProxy&&pathname.replace(/\/$/,"")==="/settings/payments"&&
      <nav className="ppx-workspace-navigation" aria-label={t("Payment proxy settings")}>
        <Link to="/settings/payments/static-ip-proxy">{t("Static IP Proxy & Failover")}</Link>
      </nav>}
    <Outlet/>
  </>;
}
