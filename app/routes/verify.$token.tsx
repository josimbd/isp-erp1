import {data,useLoaderData,type LoaderFunctionArgs} from "react-router";
import type {AuthEnv} from "../lib/auth.server";
import {publicInvoiceTenant,verificationHeaders,verifyPublicInvoice} from "../lib/enterprise-public-invoice.server";
import "../components/expired-portal.css";

export function headers(){return verificationHeaders;}

export async function loader({context,params}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,token=params.token;
 const tenant=token&&/^[a-f0-9]{64}$/.test(token)?await publicInvoiceTenant(env):null;
 const invoice=tenant&&token?await verifyPublicInvoice(env.DB,tenant,token):null;
 if(!invoice)throw new Response(null,{status:404,headers:verificationHeaders});
 return data(invoice,{headers:verificationHeaders});
}

export default function PublicInvoiceVerification(){
 const invoice=useLoaderData<typeof loader>();
 return <main className="support-workspace" data-section-key="inventory-public-verification">
   <section className="expired-editor"><h1>Verified sales invoice</h1><p>{invoice.business_name}</p>
   <dl><dt>Verification reference</dt><dd>{invoice.public_ref}</dd><dt>Issued (UTC)</dt><dd>{invoice.issued_at}</dd>
   <dt>Invoice lines</dt><dd>{invoice.line_count}</dd></dl></section>
 </main>;
}