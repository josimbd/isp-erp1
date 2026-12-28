import type {LoaderFunctionArgs} from "react-router";
import {opticalJson,opticalScope,type OpticalEnv} from "../lib/optical/optical-identity.server";
import {outageImpact} from "../lib/optical/optical-outage.server";
export async function loader({context,request}:LoaderFunctionArgs){
 const s=await opticalScope(context.cloudflare.env as OpticalEnv,request),q=new URL(request.url).searchParams;
 return opticalJson(await outageImpact(s,q.get("entity_type"),q.get("entity_id")));
}
