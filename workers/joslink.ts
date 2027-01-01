/** Entry of the JOSLink (commercial) installation: the same ERP Worker, run with
 * an ISP's own data when the request is for that ISP's address. The own-ISP
 * Worker keeps app.ts. */
import app from "./app";
import {hostedEnv,type HostingEnv} from "../app/lib/isp-db/tenant";
import {prepareIsp} from "../app/lib/isp-db/prepare";
import {fromEdge,type EdgeEnv} from "../app/lib/edge-forward.server";
import {lockedIsp,paymentCallback,softwareAccount,recoverPayments,type PayEnv} from "../app/lib/isp-packages/pay.server";
import {billingPortal} from "../app/lib/isp-packages/portal.server";
import {nodeCronPath} from "../app/lib/isp-nodes/link.server";
import {nodeTenant,sendToNode,type MainEnv} from "../app/lib/isp-nodes/main.server";
export {IspDatabase} from "./isp-database";

type Platform=Env & HostingEnv;
const open=(env:Platform,request:Request,cron?:string)=>hostedEnv(env,request,(own,tenant)=>prepareIsp(env.DB,env.SAAS_COMMERCE_DB!,own,tenant),
 (node,tenant,inbound)=>sendToNode(env as unknown as MainEnv,node,tenant,inbound,cron),
 (tenant,inbound)=>lockedIsp(env as unknown as PayEnv,inbound,tenant),tenant=>softwareAccount(env as unknown as PayEnv,tenant));

export default {
 ...app,
 async fetch(request:Request,env:Env,ctx:ExecutionContext){
  const inbound=fromEdge(env as Env & EdgeEnv,request);
  if(inbound instanceof Response)return inbound;
  const asked=await nodeTenant(env as unknown as MainEnv,inbound)??await paymentCallback(env as unknown as PayEnv,inbound)
   ??await billingPortal(env as unknown as PayEnv & HostingEnv,inbound);
  if(asked)return asked;
  const chosen=await open(env as Platform,inbound);
  return chosen instanceof Response?chosen:app.fetch!(inbound as Parameters<NonNullable<typeof app.fetch>>[0],chosen,ctx);
 },
 /** The installation's own jobs first, then each running ISP's, on its own data. */
 async scheduled(event:ScheduledController,env:Env,ctx:ExecutionContext){
  await app.scheduled!(event,env,ctx);
  const platform=env as Platform;
  await recoverPayments(env as unknown as PayEnv).catch(()=>console.warn("Software payment check failed"));
  if(platform.ISP_HOSTING_MODE!=="shared-v1"||!platform.SAAS_COMMERCE_DB)return;
  const {results}=await platform.SAAS_COMMERCE_DB.prepare("SELECT d.hostname FROM saas_domains d JOIN saas_tenants t ON t.tenant_id=d.tenant_id WHERE t.state='active' ORDER BY d.hostname").all<{hostname:string}>();
  for(const {hostname} of results){
   try{
    // For an ISP on a node this request is itself the job: the node runs it there.
    const chosen=await open(platform,new Request("https://"+hostname+nodeCronPath),event.scheduledTime+"|"+event.cron);
    // The installation's own address answers with its own env, already run above.
    if(!(chosen instanceof Response)&&chosen.DB!==env.DB)await app.scheduled!(event,chosen,ctx);
   }catch{console.warn("ISP scheduled work failed",{hostname});}
  }
 }
};
