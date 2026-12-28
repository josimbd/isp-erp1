import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {opticalScope,opticalBody,opticalJson,type OpticalEnv} from "../lib/optical/optical-identity.server";
import {treeView,treeMutation} from "../lib/optical/optical-tree.server";
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as OpticalEnv&{CUSTOMER_DOCUMENTS?:R2Bucket};
 const s=await opticalScope(env,request),data=await treeView(s,new URL(request.url).searchParams.get("port_id"));
 return opticalJson({...data,boxes:data.boxes.map(b=>({...b,photo_available:!!env.CUSTOMER_DOCUMENTS&&Boolean(b.has_photo)})),canUploadPhoto:!!env.CUSTOMER_DOCUMENTS&&s.canWrite});
}
export async function action({context,request}:ActionFunctionArgs){
 const s=await opticalScope(context.cloudflare.env as OpticalEnv,request,"write");return opticalJson(await treeMutation(s,await opticalBody(request)));
}
