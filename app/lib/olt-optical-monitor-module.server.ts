import {moduleGate} from "./module-access.server";
import {featureEnabled} from "./enterprise-controls.server";
import {installationTenant} from "./installation-identity.server";
import {deviceOverrides} from "./device-visibility.server";
import {hardwareAccess} from "./hardware-permissions.server";
import {hardwareAllowed} from "./hardware-permissions";
import {readHardwareHealth,readWeakOptics} from "./olt-network-health.server";
import type {OpticalMonitorDependencies,OpticalMonitorReader} from "./olt-optical-monitor-contract";
const readers=import.meta.glob<{createOpticalMonitorReader(deps:OpticalMonitorDependencies):OpticalMonitorReader}>("../../src/modules/olt-optical-monitor/reader.server.ts");
const views=import.meta.glob("../../src/modules/olt-optical-monitor/OpticalMonitor.tsx");
const load=readers["../../src/modules/olt-optical-monitor/reader.server.ts"];
export function oltOpticalMonitorAvailable(){return !!load&&Object.hasOwn(views,"../../src/modules/olt-optical-monitor/OpticalMonitor.tsx");}
export async function oltOpticalMonitorReader(allow:OpticalMonitorDependencies["allow"]){
 if(!oltOpticalMonitorAvailable()||!load)throw new Response("Optical monitoring unavailable",{status:404,headers:{"Cache-Control":"private, no-store"}});
 return (await load()).createOpticalMonitorReader({allow,readHardwareHealth,readWeakOptics,readDeviceSnapshots:<T>(...args:Parameters<OpticalMonitorDependencies["readDeviceSnapshots"]>)=>import("./collector-telemetry.server").then(m=>m.readDeviceSnapshots<T>(...args))});
}
// Menu visibility needs only existing authority/feature metadata, never optical samples.
export async function oltOpticalMonitorVisible(env:Parameters<OpticalMonitorReader>[0],actor:Parameters<OpticalMonitorReader>[1],allow:OpticalMonitorDependencies["allow"]){
 try{
  if(!oltOpticalMonitorAvailable()||!["admin","super_admin"].includes(actor.role)&&!allow("network.olt.view"))return false;
  if(await moduleGate(env,"/network/olt-snmp-monitoring")||!await featureEnabled(env,"network_device_workspace"))return false;
  const tenant=await installationTenant(env);
  const [access,disabled]=await Promise.all([hardwareAccess(env.DB,actor),deviceOverrides(env.DB,tenant,actor.role)]);
  if(access.head&&await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId,actor.staffId).first())access.head=false;
  return (access.head||allow("network.olt.view"))&&!disabled.includes("family.olt")&&hardwareAllowed(access,"olt.view")&&hardwareAllowed(access,"olt.optical");
 }catch{return false;}
}
