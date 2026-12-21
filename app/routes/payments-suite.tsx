import {data,useLoaderData,type LoaderFunctionArgs,type ActionFunctionArgs,type ShouldRevalidateFunction} from "react-router";
import {loader as gatewayLoader,action as gatewayAction,PaymentGatewaysWorkspace} from "./settings-payments";
import {suiteDashboard,mutateSuite,jsonHeaders} from "../lib/payments-suite-control.server";
import {isSameOrigin} from "../lib/auth.server";
import type {SuiteEnv} from "../lib/payments-suite-policy.server";
import type {SuiteSnapshot} from "../components/PaymentsSuitePanels";

// The original Gateway UI is mounted here; both existing authorization paths
// remain authoritative. An unavailable optional module cannot break the original gateway UI.
// Switching already-authorized panels must not re-run the expensive gateway
// and proxy dashboard loaders. Explicit revalidation and mutations still do.
export const shouldRevalidate:ShouldRevalidateFunction=({currentUrl,nextUrl,formMethod,defaultShouldRevalidate})=>{
 const within=(u:URL)=>u.pathname==="/payments"||u.pathname.startsWith("/payments/");
 if(!formMethod&&within(currentUrl)&&within(nextUrl)&&currentUrl.href!==nextUrl.href)return false;
 return defaultShouldRevalidate;
};
export async function loader(args:LoaderFunctionArgs){
 const original=await gatewayLoader(args);
 const gateway=await original.json() as {success:boolean};
 if(!original.ok||!gateway.success)return data({...gateway,suite:null},{status:original.status,headers:jsonHeaders});
 let suite:SuiteSnapshot|null=null;
 try{suite=await suiteDashboard(args.context.cloudflare.env as SuiteEnv,args.request);}catch{/* fail closed for optional modules */}
 return data({...gateway,suite},{headers:jsonHeaders});
}
export async function action(args:ActionFunctionArgs){
 const {context,request}=args;
 if(request.method!=="POST"||!isSameOrigin(request)||Number(request.headers.get("content-length")||0)>3*1024*1024)return gatewayAction(args);
 // Old standalone POST contracts are preserved. The two existing "scope"
 // intents are distinguished by their original, disjoint field names.
 let form:FormData;
 try{form=await request.clone().formData();}catch{return data({ok:false,note:"Payment configuration unavailable",install:undefined},{status:400,headers:jsonHeaders});}
 const intent=String(form.get("intent")??"");
 const suiteIntent=["routing","scope_master","proxy_add","proxy_route","proxy_test","proxy_switch","proxy_rename","proxy_reinstall","proxy_nagad_upgrade","nagad_egress","expired","webhook","webhook_ping","webhook_approve"].includes(intent)||(intent==="scope"&&form.has("scope_id"));
 if(!suiteIntent)return gatewayAction(args);
 try{return data(await mutateSuite(context.cloudflare.env as SuiteEnv,request),{headers:jsonHeaders});}
 catch(err){if(err instanceof Response)return data({ok:false,note:await err.text(),install:undefined},{status:err.status,headers:jsonHeaders});return data({ok:false,note:"Payment configuration unavailable",install:undefined},{status:503,headers:jsonHeaders});}
}
export default function PaymentsSuite(){
 const {suite}=useLoaderData<typeof loader>();
 return <PaymentGatewaysWorkspace suite={suite}/>;
}
