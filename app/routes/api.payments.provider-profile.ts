import {nagadSandboxAction} from "../lib/nagad-sandbox.server";
import type {GlobalEnv} from "../lib/payment-global-profile.server";
import type {ActionFunctionArgs} from "react-router";
import {action as paymentSettingsAction} from "./settings-payments";
import {isSameOrigin} from "../lib/auth.server";
const fail=(error:string,status=400)=>Response.json({success:false,error},{status,headers:{"Cache-Control":"no-store"}});
const ops:Record<string,string>={"profile-save":"merchant","profile-reveal":"global_reveal","profile-mode":"global_mode","profile-test":"global_connection"};
const fields=new Set(["provider","environment","global_id","desired_enabled","account_name","merchant_id","merchant_number","api_base_url","api_username","api_password","api_key","api_secret","authorization_token","credit_short_code","merchant_private_key","merchant_public_key","gateway_public_key","store_password","verification_mode","webhook_url","admin_password"]);
export async function action(args:ActionFunctionArgs){
 const req=args.request,name=args.params.op??"";
 if(name==="ssl-sandbox-return")return new Response(null,{status:303,headers:{Location:"/payments?provider=sslcommerz","Cache-Control":"no-store"}});
 if(["uniform-history","uniform-start","uniform-verify"].includes(name))return (await import("../lib/payment-uniform-sandbox.server")).uniformSandboxAction(args.context.cloudflare.env as GlobalEnv,req,name);
 if(name.startsWith("upay-"))return (await import("../lib/upay-sandbox.server")).upayAction(args.context.cloudflare.env as import("../lib/upay-sandbox-model.server").UpayEnv,req,name);
 if(["sandbox-history","sandbox-start","sandbox-verify","sandbox-collection-history"].includes(name))return nagadSandboxAction(args.context.cloudflare.env as GlobalEnv,req,name);
 if(["relay-list","relay-overview","relay-save","relay-toggle","relay-test","relay-node-challenge","relay-node-verify"].includes(name))return (await import("../lib/payment-gateway-relay.server")).relayAction(args.context.cloudflare.env as GlobalEnv,req,name);
 if(name==="uat-profiles")return (await import("../lib/payment-uat-profiles.server")).uatProfiles(args.context.cloudflare.env as GlobalEnv,req);
 if(name==="nagad-audit")return (await import("../lib/nagad-api-audit.server")).nagadAuditAction(args.context.cloudflare.env as GlobalEnv,req);
 const op=Object.hasOwn(ops,name)?ops[name]:undefined;
 if(!op||req.method!=="POST")return fail("POST required",405);
 if(!isSameOrigin(req))return fail("Same origin required",403);
 if(!req.headers.get("content-type")?.startsWith("application/json")||!req.body)return fail("JSON required");
 const reader=req.body.getReader();let size=0;const decoder=new TextDecoder("utf-8",{fatal:true});let body="";
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>65536){await reader.cancel();return fail("Request too large",413);}body+=decoder.decode(value,{stream:true});}body+=decoder.decode();}catch{return fail("Invalid JSON");}finally{reader.releaseLock();}
 let values:unknown;try{values=JSON.parse(body);}catch{return fail("Invalid JSON");}
 if(!values||typeof values!=="object"||Array.isArray(values))return fail("Invalid profile payload");
 const form=new FormData();
 for(const [k,v] of Object.entries(values)){if(fields.has(k)){if(typeof v!=="string"||v.length>8192)return fail("Invalid profile field");form.set(k,v);}}
 if(["bkash","BKASH_TOKENIZED_CHECKOUT"].includes(String(form.get("provider"))))return fail("Use the dedicated bKash V2 profile");
 form.set("intent",op);form.set("branch_id","");
 const env=args.context.cloudflare.env as import("../lib/joslink-commercial-provisioning.server").JoslinkEnv;
 if(env.JOSLINK_COMMERCIAL_PROVISIONING==="true"&&name==="profile-save"&&!form.get("global_id")){
  const blocked=await import("../lib/joslink-commercial-provisioning.server").then(m=>m.requireJoslinkNewGlobalMerchant(env,req,String(form.get("provider")||""),String(form.get("environment")||"")));if(blocked)return blocked;
 }

 return paymentSettingsAction({...args,profileForm:form});
}
