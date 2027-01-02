import {data,Link,useLoaderData,type LoaderFunctionArgs} from "react-router";
import {getClientSession} from "../lib/client-auth.server";
import {suiteSettings,suiteChannelAllowed,type SuiteEnv} from "../lib/payments-suite-policy.server";
import {projectPortal} from "../lib/expired-portal-view.server";
import {checkoutLinkAvailable} from "../lib/bkash-v2-live-uat.server";
import {paymentPortalTenant} from "../lib/payment-tenant-policy.server";
import {ExpiredPortal} from "../components/ExpiredPortal";
import "../components/expired-portal.css";
export async function loader({context,request}:LoaderFunctionArgs){
 const e=context.cloudflare.env as SuiteEnv,s=await suiteSettings(e);
 if(!s?.expired_enabled)throw new Response("Not found",{status:404});
 const client=await getClientSession(e,request,{touch:false});
 if(client&&!await suiteChannelAllowed(e,client.customerId,"expired"))throw new Response("Not found",{status:404});
 const tenant=paymentPortalTenant(e);
 const checkout=!!client&&!!tenant&&await suiteChannelAllowed(e,client.customerId,"checkout")&&await checkoutLinkAvailable(e,tenant,client.customerId,client.clientCode);
 return data({portal:await projectPortal(e,client?.customerId??null,!!client,true),notice:s.notice,signedIn:!!client,checkout},{headers:{"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}});
}
export default function PayExpired(){
 const d=useLoaderData<typeof loader>();return <main className="expired-page"><ExpiredPortal portal={d.portal}/>{d.notice&&<p>{d.notice}</p>}<nav>{d.checkout&&<Link to="/client/pay/bkash-v2">bKash Checkout</Link>}<Link to={d.signedIn?"/client?view=billing#billing-payment":"/client"}>{d.signedIn?"Customer account":"Sign in to verify your account"}</Link></nav></main>;
}
