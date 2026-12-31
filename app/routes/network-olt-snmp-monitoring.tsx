import {lazy,Suspense,type ComponentType} from "react";
import {useStaffListRefresh} from "../components/use-staff-list-refresh";
import {useUiLanguage} from "../lib/use-ui-language";
import type { CollectorTelemetryEnv } from "../lib/collector-telemetry.server";
import {liveState} from "../../src/core/eventBus";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { UiText } from "../components/UiText";
import "./network-olt-switch.css";
import { ECOM_OLT_POLICY } from "../lib/ecom-olt-policy";
import {redirect,useLoaderData} from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import {moduleGate} from "../lib/module-access.server";
import {oltOpticalMonitorReader} from "../lib/olt-optical-monitor-module.server";
import type {OpticalMonitorProps} from "../lib/olt-optical-monitor-contract";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv & CollectorTelemetryEnv;
  // A temporary session-store failure is retryable, not a sign-out.
  const session = await getStaffSession(env, request, false, { throwOnError: true })
    .catch(() => { throw new Response("Session verification temporarily unavailable; retry shortly", { status: 503, headers: { "Cache-Control": "private, no-store" } }); });
  if (!session) throw redirect("/login");
  const privileged=session.role==="admin"||session.role==="super_admin";
  if(!privileged&&!hasPermission(session,"network.olt.view"))throw new Response("OLT view permission required",{status:403,headers:{"Cache-Control":"private, no-store"}});
  const denied=await moduleGate(env,"/network/olt-snmp-monitoring");
  if(denied)throw denied;
  try{return await (await oltOpticalMonitorReader(key=>hasPermission(session,key)))(env,session,request);}
  catch(error){if(error instanceof Response)throw error;throw new Response("Optical monitoring temporarily unavailable",{status:503,headers:{"Cache-Control":"private, no-store"}});}
}
const views=import.meta.glob<{default:ComponentType<OpticalMonitorProps>}>("../../src/modules/olt-optical-monitor/OpticalMonitor.tsx");
const load=views["../../src/modules/olt-optical-monitor/OpticalMonitor.tsx"];
const Monitor=lazy(async()=>{if(!load)throw Error("Optical monitoring unavailable");return load();});
export default function OltSnmpMonitoring(){
 const {t}=useUiLanguage(),data=useLoaderData<typeof loader>();
 return <Suspense fallback={<p role="status">{t("Loading")}</p>}><Monitor data={data} t={t} Search={UnifiedSearchBar} Text={UiText} useRefresh={useStaffListRefresh} createStream={liveState} policy={ECOM_OLT_POLICY}/></Suspense>;
}
export {OptionalModuleBoundary as ErrorBoundary} from "../components/OptionalModuleBoundary";
