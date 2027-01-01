/** A JOSLink node: the same ERP Worker in another Cloudflare account, holding the
 * databases of the ISPs the System Hub places there. See docs/joslink-nodes.md. */
import app from "./app";
import {nodeRequest,type NodeEnv} from "../app/lib/isp-nodes/node.server";
export {IspDatabase} from "./isp-database";

export default {
 async fetch(request:Request,env:Env,ctx:ExecutionContext){
  const chosen=await nodeRequest(env as Env & NodeEnv,request);
  if(chosen instanceof Response)return chosen;
  // Scheduled jobs arrive from the installation, which alone knows which ISPs run.
  if(chosen.cron){
   await app.scheduled!({...chosen.cron,noRetry(){}} as ScheduledController,chosen.env as Env,ctx);
   return new Response(null,{status:204});
  }
  return app.fetch!(chosen.request as Parameters<NonNullable<typeof app.fetch>>[0],chosen.env as Env,ctx);
 }
};
