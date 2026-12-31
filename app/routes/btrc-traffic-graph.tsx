import {lazy,Suspense,type ComponentType} from "react";
import {useLoaderData,type LoaderFunctionArgs} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import {requireBtrcTenant,reportHeaders} from "../lib/btrc-reporting.server";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {moduleGate} from "../lib/module-access.server";
import {btrcTrafficReader} from "../lib/btrc-traffic-module.server";
import type {BtrcTrafficViewProps} from "../lib/btrc-traffic-contract";

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,session=await getStaffSession(env,request);
 if(!session)throw new Response("Authentication required",{status:401,headers:reportHeaders});
 if(!hasPermission(session,"btrc.traffic_graph.view"))throw new Response("BTRC traffic graph view permission required",{status:403,headers:reportHeaders});
 const denied=await moduleGate(env,"/reports/btrc-traffic-graph");
 if(denied)throw denied;
 await requireBtrcTenant(env);
 // Report-specific SQL and exports are available only after the existing authority checks.
 try{return await (await btrcTrafficReader())(env,session,request);}
 catch(error){if(error instanceof Response)throw error;throw new Response("BTRC traffic report temporarily unavailable",{status:503,headers:reportHeaders});}
}
const views=import.meta.glob<{default:ComponentType<BtrcTrafficViewProps>}>("../../src/modules/btrc-traffic/TrafficGraph.tsx");
const load=views["../../src/modules/btrc-traffic/TrafficGraph.tsx"];
const Report=lazy(async()=>{if(!load)throw Error("BTRC traffic report unavailable");return load();});
export default function BtrcTrafficGraph(){
 const {t}=useUiLanguage();
 const data=useLoaderData<typeof loader>();
 return <Suspense fallback={<p role="status">{t("Loading")}</p>}><Report data={data} t={t}/></Suspense>;
}
export {OptionalModuleBoundary as ErrorBoundary} from "../components/OptionalModuleBoundary";
