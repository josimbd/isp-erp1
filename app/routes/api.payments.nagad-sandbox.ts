import {redirect,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {handleNagadSandbox} from "../lib/nagad-sandbox.server";
import type {SuiteEnv} from "../lib/payments-suite-policy.server";
export async function action({request,context}:ActionFunctionArgs){return handleNagadSandbox(context.cloudflare.env as SuiteEnv,request);}
export async function loader({request}:LoaderFunctionArgs){
 const u=new URL(request.url);
 if(!u.pathname.endsWith("/callback"))return new Response("POST only",{status:405});
 const id=u.searchParams.get("order_id")??"";
 // Untrusted browser callback cannot mark a transaction verified or change any order.
 return redirect("/payments/nagad-sandbox"+(/^[A-Za-z0-9]{5,20}$/.test(id)?"?order="+encodeURIComponent(id):""),{headers:{"Cache-Control":"no-store"}});
}
