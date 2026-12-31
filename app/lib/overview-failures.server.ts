import {featureEnabled} from "./enterprise-controls.server";
import {installationTenant} from "./installation-identity.server";
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";

export type FailureSource="paybill"|"daily-preflight"|"monthly-billing";
export const failureKey=(tenant:string,source:FailureSource)=>"dashboard.central_overview."+tenant+".last_failure."+source;
// One bounded, optional timestamp per installation/source. Never store callback
// data, exception messages or credentials, or change the outcome of the job.
export async function noteOverviewFailure(env:PaymentPolicyEnv,source:FailureSource){
 try{
  if(!await featureEnabled(env,"central_overview"))return;
  const tenant=await installationTenant(env);
  if(tenant==="owner_standalone"){
   await env.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value='on') ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(settings.value AS INTEGER)<CAST(excluded.value AS INTEGER)-60000").bind(failureKey(tenant,source),String(Date.now()),"enterprise."+tenant+".central_overview").run();
   return;
  }
  await env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(settings.value AS INTEGER)<CAST(excluded.value AS INTEGER)-60000").bind(failureKey(tenant,source),String(Date.now())).run();
 }catch{/* Optional diagnostics cannot interrupt payment or scheduled work. */}
}
