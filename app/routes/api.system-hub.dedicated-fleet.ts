import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {fleetAction,fleetProjection,reply} from "../lib/dedicated-fleet.server";
const unavailable=(e:unknown)=>e instanceof Response?e:reply({ok:false,message:"Fleet review unavailable"},503);
export async function loader({context,request}:LoaderFunctionArgs){
 try{return reply(await fleetProjection(context.cloudflare.env,request));}catch(e){return unavailable(e);}
}
export async function action({context,request}:ActionFunctionArgs){
 try{return await fleetAction(context.cloudflare.env,request);}catch(e){return unavailable(e);}
}
