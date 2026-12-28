import type {ActionFunctionArgs} from "react-router";
import {opticalBody,opticalJson,opticalScope,type OpticalEnv} from "../lib/optical/optical-identity.server";
import {syncOptical} from "../lib/optical/optical-discovery.server";
export async function action({context,request}:ActionFunctionArgs){
 const s=await opticalScope(context.cloudflare.env as OpticalEnv,request,"write");return opticalJson(await syncOptical(s,await opticalBody(request)));
}
