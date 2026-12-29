import {Form,Link,useActionData,useLoaderData} from "react-router";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {billPreferences,billingHeaders,publicBillLookup} from "../lib/billing-portal.server";
import {UnifiedSearchBar,SearchButton} from "../components/UnifiedSearchBar";
import {projectPortal,type PortalView} from "../lib/expired-portal-view.server";
import {ExpiredPortal} from "../components/ExpiredPortal";
import "../components/expired-portal.css";
export const meta=()=>[{title:"Billing lookup"}];
export async function loader({context}:LoaderFunctionArgs){
  if(!(await billPreferences(context.cloudflare.env)).lookup)throw new Response("Unavailable",{status:404,headers:billingHeaders});
  return {portal:await projectPortal(context.cloudflare.env,null,false)};
}
export async function action({context,request}:ActionFunctionArgs){return publicBillLookup(context.cloudflare.env,request)}
export function headers(){return billingHeaders}
export default function PublicBillLookup(){
  const result=useActionData() as {error?:string;portal?:PortalView}|undefined,base=useLoaderData<typeof loader>();
  return <main className="expired-page"><ExpiredPortal portal={result?.portal??base.portal}/><h1>বিল অনুসন্ধান · Billing lookup</h1><Form method="post" autoComplete="off" reloadDocument>
    <label>Client code<UnifiedSearchBar name="code" required separateButton maxLength={80}/></label><label>Registered mobile<input type="password" inputMode="tel" autoComplete="off" name="mobile" required maxLength={25}/></label><SearchButton/>
  </Form>{result?.error?<p role="alert">{result.error}</p>:null}
  <Link to="/login">Customer sign-in</Link></main>;
}
