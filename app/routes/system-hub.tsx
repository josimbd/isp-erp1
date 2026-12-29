import {useLoaderData,type LoaderFunctionArgs} from "react-router";
import {hubStatus,hubHeaders,type HubEnv} from "../lib/system-hub-access.server";
import {hubProjection,hubSection,releaseTrackerUrl} from "../lib/system-hub-projections.server";
import {canManageLicenses} from "../lib/commercial-license-registry.server";
import {hasPermission} from "../lib/auth.server";
import {SystemHubWorkspace} from "../components/SystemHubWorkspace";
import "../styles/system-hub.css";
import "../styles/commercial-lifecycle.css";
export const headers=()=>hubHeaders;
export async function loader({context,request}:LoaderFunctionArgs){
 try{
  const {c,status}=await hubStatus(context.cloudflare.env as HubEnv,request);
  let section=hubSection(new URL(request.url).searchParams.get("section"));
  const legacyLicenseAvailable=status.unlocked&&await canManageLicenses(c.env,request,c.actor).catch(()=>false);
  const moduleHealthAvailable=status.unlocked&&hasPermission(c.actor,"roles.manage");
  const releaseTrackerAvailable=status.unlocked&&!!releaseTrackerUrl(c.env.SYSTEM_HUB_RELEASE_TRACKER_URL);
  if(status.unlocked&&(section==="release-tracker"&&!releaseTrackerAvailable||section==="licenses"&&!legacyLicenseAvailable||section==="module-health"&&!moduleHealthAvailable))section="overview";
  return Response.json({status,section,legacyLicenseAvailable,moduleHealthAvailable,releaseTrackerAvailable,projection:status.unlocked?await hubProjection(c,section):null},{headers:hubHeaders});
 }catch(e){if(e instanceof Response)throw e;throw new Response("System Hub unavailable",{status:503,headers:hubHeaders});}
}
export default function SystemHub(){return <SystemHubWorkspace data={useLoaderData<typeof loader>() as Parameters<typeof SystemHubWorkspace>[0]["data"]}/>;}
