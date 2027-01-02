import {useLoaderData,type LoaderFunctionArgs} from "react-router";
import {hubStatus,hubHeaders,type HubEnv} from "../lib/system-hub-access.server";
import {moduleHealthAllowed} from "../lib/module-health-review.server";
import {readReleaseTracker} from "../lib/system-hub-tracker.server";
import {hubProjection,hubSection} from "../lib/system-hub-projections.server";
import {SystemHubWorkspace} from "../components/SystemHubWorkspace";
import "../styles/system-hub.css";
import "../styles/commercial-lifecycle.css";
import "../styles/isp-packages.css";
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
  const tracker=status.unlocked?await readReleaseTracker(c).catch(()=>null):null;
  if(section==="release-tracker"&&status.unlocked&&!tracker?.enabled)throw new Response(null,{status:404,headers:hubHeaders});
  const projection=status.unlocked?await hubProjection(c,section):null;
  const releaseTracker=section==="overview"?tracker:{enabled:tracker?.enabled===true};
  if((section==="module-health"||section==="release-tracker")&&projection){
   const fresh=await hubStatus(context.cloudflare.env as HubEnv,new Request(request.url,{method:"GET",headers:request.headers}));
   if(!fresh.status.unlocked||(section==="module-health"&&!moduleHealthAllowed(fresh.c))||fresh.c.actor.staffId!==c.actor.staffId||fresh.c.tenant!==c.tenant)throw new Response(null,{status:403,headers:hubHeaders});
   if(section==="release-tracker"){const current=await readReleaseTracker(fresh.c);if(!current?.enabled||current.revision!==tracker?.revision)throw new Response(null,{status:403,headers:hubHeaders});}
  }
  return Response.json({status,section,moduleHealthAvailable,ispPackagesAvailable,projection,releaseTracker},{headers:hubHeaders});
 }catch(e){if(e instanceof Response)throw e;throw new Response("System Hub unavailable",{status:503,headers:hubHeaders});}
}
export default function SystemHub(){return <SystemHubWorkspace data={useLoaderData<typeof loader>() as Parameters<typeof SystemHubWorkspace>[0]["data"]}/>;}
