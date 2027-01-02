import {Link,useLoaderData,type LoaderFunctionArgs,type MetaFunction} from "react-router";
import {getClientSession} from "../lib/client-auth.server";
import {billPreferences,billingHeaders,dueForPortal} from "../lib/billing-portal.server";
import {projectPortal,safeLanding} from "../lib/expired-portal-view.server";
import {ExpiryLookupForm} from "../components/ExpiryLookupForm";
import {ExpiredPortal} from "../components/ExpiredPortal";
import "../components/expired-portal.css";
export function headers(){return billingHeaders}
export async function loader({context,request}:LoaderFunctionArgs){
  const env=context.cloudflare.env,prefs=await billPreferences(env).catch(()=>null);
  if(!prefs)return {portal:safeLanding(),lookup:false,signedIn:false};
  const client=await getClientSession(env,request),due=client&&await dueForPortal(env,client.customerId);
  return {portal:await projectPortal(env,client?.customerId??null,!!due,true),lookup:prefs.lookup,signedIn:!!client};
}
export const meta:MetaFunction<typeof loader>=({data})=>[{title:[data?.portal.identity.name,"Bill Due"].filter(Boolean).join(" · ")}];
export default function ExpiryInformationPage(){
  const {portal,lookup,signedIn}=useLoaderData<typeof loader>();
  return <main className="expired-page"><ExpiredPortal portal={portal}/>{lookup&&!portal.design?.known&&<ExpiryLookupForm/>}<nav>{lookup&&portal.design?.known&&<p><Link to="/billing/lookup">বিল অনুসন্ধান</Link></p>}<Link to={signedIn?"/client?view=billing#billing-payment":"/client#billing-payment"}>{signedIn?"Customer account":"Customer sign-in"}</Link></nav></main>;
}
