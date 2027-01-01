/** Entry of the JOSLink (commercial) installation: the same ERP Worker, run with
 * an ISP's own data when the request is for that ISP's address. The own-ISP
 * Worker keeps app.ts. */
import app from "./app";
import {hostedEnv,type HostingEnv} from "../app/lib/isp-db/tenant";
export {IspDatabase} from "./isp-database";

export default {
 ...app,
 async fetch(request:Request,env:Env,ctx:ExecutionContext){
  const chosen=await hostedEnv(env as Env & HostingEnv,request);
  return chosen instanceof Response?chosen:app.fetch!(request as Parameters<NonNullable<typeof app.fetch>>[0],chosen,ctx);
 }
};
