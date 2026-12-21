import {Form,data,redirect,useActionData,useLoaderData,useNavigation,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {getClientSession} from "../lib/client-auth.server";
import {isSameOrigin} from "../lib/auth.server";
import {nagadAvailable,nagadInvoices,startNagad} from "../lib/nagad-checkout.server";
import {NagadError} from "../lib/nagad-checkout-provider.server";
import type {GlobalEnv} from "../lib/payment-global-profile.server";
const headers={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"};
export async function loader({request,context}:LoaderFunctionArgs){
 const env=context.cloudflare.env as GlobalEnv,session=await getClientSession(env,request,{touch:false,throwOnError:true});
 if(!session)throw redirect("/client/login");
 const available=await nagadAvailable(env,session.customerId);
 return data({available,invoices:available?await nagadInvoices(env,session.customerId):[],customerCode:session.clientCode},{headers});
}
export async function action({request,context}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))throw new Response("Forbidden",{status:403});
 const env=context.cloudflare.env as GlobalEnv,session=await getClientSession(env,request,{touch:false,throwOnError:true});
 if(!session)throw new Response("Forbidden",{status:403});
 const form=await request.formData(),invoice=Number(form.get("invoice_id"));
 if(!Number.isSafeInteger(invoice)||invoice<1)return data({error:"Invalid invoice"},{status:400,headers});
 try{
  const origin=new URL(request.url).origin;
  const result=await startNagad(env,session.customerId,invoice,request.headers.get("CF-Connecting-IP")??"",origin);
  return redirect(result,{status:303,headers});
 }catch(error){return data({error:error instanceof NagadError?error.code:"Payment could not start. Check existing payment status before retrying."},{status:409,headers});}
}
export default function NagadCheckout(){
 const {available,invoices,customerCode}=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),navigation=useNavigation();
 return <main className="mx-auto max-w-lg space-y-4 p-5"><h1 className="text-xl font-semibold">Nagad Checkout</h1><p>Customer Code: {customerCode}</p>{available&&invoices.length>0?<Form method="post" className="space-y-4"><label className="block">Outstanding invoice<select className="block w-full rounded border p-3" name="invoice_id" required defaultValue=""><option value="" disabled>Select invoice</option>{invoices.map(i=><option key={i.id} value={i.id}>Invoice #{i.id} · BDT {(i.due/100).toFixed(2)}</option>)}</select></label><button className="rounded bg-orange-600 px-5 py-3 font-semibold text-white" disabled={navigation.state!=="idle"}>{navigation.state==="idle"?"Pay with Nagad":"Please wait…"}</button></Form>:<p>{available?"No unpaid invoice is available.":"Nagad Online Checkout is not enabled for this account."}</p>}{result?.error&&<p role="alert">{result.error}</p>}<a href="/client?view=billing">Back to Customer Portal</a></main>;
}
