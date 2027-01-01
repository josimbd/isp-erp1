import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {ispPackagesRead,ispPackagesWrite,type IspHubEnv} from "../lib/isp-packages/hub.server";
import {hubHeaders} from "../lib/system-hub-access.server";
const failed=(error:unknown)=>error instanceof Response?error:Response.json({ok:false,error:"unavailable"},{status:503,headers:hubHeaders});
export async function loader(args:LoaderFunctionArgs){
 try{return await ispPackagesRead(args.context.cloudflare.env as IspHubEnv,args.request);}catch(error){return failed(error);}
}
export async function action(args:ActionFunctionArgs){
 try{return await ispPackagesWrite(args.context.cloudflare.env as IspHubEnv,args.request);}catch(error){return failed(error);}
}
