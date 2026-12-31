import type {LoaderFunctionArgs} from "react-router";
import {suiteActor} from "../lib/branch-suite.server";
import {decryptNid} from "../lib/nid-encryption.server";
import type {IdentityEnv} from "../lib/pop-identity.server";

/** The POP owner's National ID. Head Office only, and every view is recorded before anything is read. */
export async function loader({context,request,params}:LoaderFunctionArgs){
 const env=context.cloudflare.env as IdentityEnv,s=await suiteActor(env,request,"branches.manage"),id=Number(params.popId),part=String(params.part);
 if(!s.headOffice)throw new Response("Permission required",{status:403});
 if(!Number.isSafeInteger(id)||id<1||!["number","front","back"].includes(part))throw new Response("Not found",{status:404});
 const row=await s.db.prepare("SELECT nid_number_ciphertext AS number,nid_front_key AS front,nid_back_key AS back FROM pop_profiles WHERE pop_id=?").bind(id).first<Record<string,string|null>>();
 const value=row?.[part];
 if(!value)throw new Response("Not found",{status:404});
 await s.db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'pop.identity.view','security','pop',?,?)").bind(s.actor.staffId,String(id),JSON.stringify({part})).run();
 const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
 if(part==="number")return Response.json({number:await decryptNid(value,env.NID_ENCRYPTION_KEY)},{headers});
 const object=value.startsWith("pop-private/")?await env.CUSTOMER_DOCUMENTS?.get(value):null;
 if(!object)throw new Response("Not found",{status:404});
 return new Response(object.body,{headers:{...headers,"Content-Type":object.httpMetadata?.contentType??"application/octet-stream","Content-Disposition":"inline"}});
}
