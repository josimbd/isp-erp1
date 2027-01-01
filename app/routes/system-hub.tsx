import {useLoaderData,type LoaderFunctionArgs} from "react-router";
import {hubStatus,hubHeaders,type HubEnv} from "../lib/system-hub-access.server";
import {moduleHealthAllowed} from "../lib/module-health-review.server";
import {readReleaseTracker} from "../lib/system-hub-tracker.server";
import {hubProjection,hubSection} from "../lib/system-hub-projections.server";
import {SystemHubWorkspace} from "../components/SystemHubWorkspace";
import "../styles/system-hub.css";
import "../styles/commercial-lifecycle.css";
import "../styles/isp-packages.css";
import "../styles/otp-channels.css";
import {isLicenseAuthority,type LicenseEnv} from "../lib/commercial-license-config.server";
export const headers=()=>hubHeaders;
export async function loader({context,request}:LoaderFunctionArgs){
 try{
  const {c,status}=await hubStatus(context.cloudflare.env as HubEnv,request);
  const section=hubSection(new URL(request.url).searchParams.get("section"));
  const moduleHealthAvailable=status.unlocked&&moduleHealthAllowed(c);
  if(section==="module-health"&&status.unlocked&&!moduleHealthAvailable)throw new Response(null,{status:403,headers:hubHeaders});
  // Only the licence authority's own Hub manages other ISPs.
  const ispPackagesAvailable=status.unlocked&&isLicenseAuthority(context.cloudflare.env as LicenseEnv,request);
  if(section==="isp-packages"&&status.unlocked&&!ispPackagesAvailable)throw new Response(null,{status:403,headers:hubHeaders});
  const [projection,tracker]=status.unlocked?await Promise.all([
   hubProjection(c,section),readReleaseTracker(c).catch(()=>null)
  ]):[null,null];
  const releaseTracker=section==="overview"?tracker:{enabled:tracker?.enabled===true};
  if(section==="module-health"&&projection){
   const fresh=await hubStatus(context.cloudflare.env as HubEnv,new Request(request.url,{method:"GET",headers:request.headers}));
   if(!fresh.status.unlocked||!moduleHealthAllowed(fresh.c)||fresh.c.actor.staffId!==c.actor.staffId||fresh.c.tenant!==c.tenant)throw new Response(null,{status:403,headers:hubHeaders});
  }
  return Response.json({status,section,moduleHealthAvailable,ispPackagesAvailable,projection,releaseTracker},{headers:hubHeaders});
 }catch(e){if(e instanceof Response)throw e;throw new Response("System Hub unavailable",{status:503,headers:hubHeaders});}
}
export default function SystemHub(){return <SystemHubWorkspace data={useLoaderData<typeof loader>() as Parameters<typeof SystemHubWorkspace>[0]["data"]}/>;}
