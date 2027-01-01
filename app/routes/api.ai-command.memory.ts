import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {aiCommandScope} from "../lib/ai-command/identity.server";
import {hubStatus,type HubEnv} from "../lib/system-hub-access.server";
import {approveLocalMemory,draftLocalMemory,localFailure,localJson,readLocalMemory,readLocalJson,localError,toggleLocalMemory,requireTrainingSchema} from "../lib/ai-command/local-brain.server";
const trainingSurface=(request:Request)=>new URL(request.url).searchParams.get("surface")==="system-hub";
async function requireTrainingHub(env:HubEnv,request:Request,scope:Awaited<ReturnType<typeof aiCommandScope>>){
 const {c,status}=await hubStatus(env,request);
 if(!status.unlocked||c.tenant!==scope.tenant||c.actor.staffId!==scope.actor.staffId||!scope.canConfigure)localError(403,"Unlock the System Hub first.");
}
export async function loader({request,context}:LoaderFunctionArgs) { try {
 const env=context.cloudflare.env as HubEnv,training=trainingSurface(request);
 const scope=await aiCommandScope(env,request,"read");
 if(training)await requireTrainingHub(env,request,scope);
 return localJson({success:true,solutions:await readLocalMemory(scope,training)});
} catch(error) {return localFailure(error);} }
export async function action({request,context}:ActionFunctionArgs) { try {
 const body=await readLocalJson(request);
 if(body.operation!=="draft"&&body.operation!=="approve"&&body.operation!=="toggle")localError(400,"Unknown operation.");
 const env=context.cloudflare.env as HubEnv,training=trainingSurface(request);
 const scope=await aiCommandScope(env,request,body.operation==="draft"?"operate":"approve");
 // Do not widen the native memory API's legacy draft/approve capability.
 if(body.operation==="toggle"||body.kind!==undefined||training){
  if(!training)localError(403,"Use the unlocked System Hub to manage knowledge switches.");
  await requireTrainingHub(env,request,scope);
  if(training&&body.operation==="approve")await requireTrainingSchema(scope);
  if(training&&body.operation==="draft"&&body.kind===undefined)localError(400,"Select a knowledge kind.");
 }
 if(body.operation==="toggle")return localJson({success:true,knowledge:await toggleLocalMemory(scope,body)});
 const solution=body.operation==="approve"?await approveLocalMemory(scope,body):await draftLocalMemory(scope,body);
 return localJson({success:true,solution});
} catch(error) {return localFailure(error);} }
