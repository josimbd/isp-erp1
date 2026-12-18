import {DeviceWorkspace} from "./network-devices";
import {OltSwitchInspector} from "./network-olt-switch";
import {deviceContext, deviceInventory} from "../lib/device-workspace.server";
import {inventory} from "../lib/olt-switch-inventory.server";
import { data as routeData, useLoaderData, useRouteLoaderData, type LoaderFunctionArgs } from "react-router";
import OracleSetupCard from "../components/OracleSetupCard";
import CollectorHosts from "../components/CollectorHosts";
import { requireCollectorOperator, canManageCollector, type CatalogEnv } from "../lib/collector-profiles.server";
import { installationTenant } from "../lib/installation-identity.server";
import { collectorScope } from "../lib/collector-policy.server";
import { networkBackupBoard, type NetworkBackupEnv } from "../lib/network-config-backup.server";
import NetworkConfigBackups from "../components/NetworkConfigBackups";
import {hasPermission} from "../lib/auth.server";
import {upstreamAdmin} from "../lib/upstream-failover.server";

import {platformSettingsOwner} from "../lib/master-settings-access.server";
import {readCollectorDevelopmentQaReceipt,type CollectorDevelopmentQaEnv} from "../lib/collector-telemetry.server";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env=context.cloudflare.env as CatalogEnv;
  const staff=await requireCollectorOperator(env,request);
  const canViewCatalog=canManageCollector(env,staff);
  const search=new URL(request.url).searchParams;
  collectorScope(await installationTenant(env),search.get("isp"));
  const contextualLinks={ip:hasPermission(staff,"network.view"),upstream:await upstreamAdmin(env,request).then(()=>true,()=>false)};
  if(search.get("view")==="backups")
    return {canViewCatalog,contextualLinks,panel:null,networkBackups:await networkBackupBoard(env as NetworkBackupEnv,staff)};
  if(search.get("view")==="inspector"&&search.get("controls")==="qa-receipt"){
    if(!await platformSettingsOwner(env,staff))
      throw new Response("Platform settings access required",{status:403,headers:{"Cache-Control":"private, no-store"}});
    const qaReceipt=await readCollectorDevelopmentQaReceipt(env as CatalogEnv&CollectorDevelopmentQaEnv);
    return routeData({canViewCatalog,contextualLinks,panel:null,qaReceipt},{headers:{"Cache-Control":"private, no-store"}});
  }
  const panel=search.get("controls")??(search.get("view")==="inspector"?"inspector":null);
  if(panel==="devices"||panel==="inspector"){
    try{
      const scope=await deviceContext(env,staff);
      if(panel==="devices")return {canViewCatalog,contextualLinks,panel,devices:{...await deviceInventory(env,scope),canManageProfiles:canViewCatalog}};
      return {canViewCatalog,contextualLinks,panel,inspector:{...await inventory(env,scope),showVendorProfiles:scope.grant("olt","view")&&!scope.disabled.includes("action.vendor_profiles")}};
    }catch(e){
      if(e instanceof Response&&e.status>=500)throw e;
      if(!(e instanceof Response))throw e;
      return {canViewCatalog,contextualLinks,panel,error:"Device controls are unavailable for this account."};
    }
  }
  return {canViewCatalog,contextualLinks,panel:null};
}

export default function UbuntuCollector() {
  const data=useLoaderData<typeof loader>();
  const rootData=useRouteLoaderData("root") as {hiddenMenuPaths?:string[];platformOwner?:boolean}|undefined;
  const backups="networkBackups" in data?data.networkBackups:undefined;
  const devices="devices" in data?data.devices:undefined;
  const inspector="inspector" in data?data.inspector:undefined;
  return <CollectorHosts
    canViewCatalog={data.canViewCatalog}
    canViewDevelopmentQa={rootData?.platformOwner===true}
    contextualLinks={rootData?data.contextualLinks:undefined}
    hiddenMenuPaths={rootData?.hiddenMenuPaths}
    error={"error" in data?data.error:undefined}
    developmentQaReceipt={"qaReceipt" in data?data.qaReceipt:undefined}
    setup={<OracleSetupCard managed/>}
    backups={backups?.available?<NetworkConfigBackups data={backups} autoSchedules/>:undefined}
    backupUnavailable={backups&&!backups.available?backups.message:undefined}
    deviceControls={devices?<DeviceWorkspace data={devices} oracle/>:undefined}
    inspector={inspector?<OltSwitchInspector initial={inspector} oracleHost/>:undefined}
  />;
}
