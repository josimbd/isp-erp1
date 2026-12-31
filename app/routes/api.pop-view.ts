import type {ActionFunctionArgs} from "react-router";
import {isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {exitPopView,startPopView} from "../lib/pop-view.server";

export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))return new Response("Permission required",{status:403});
 const env=context.cloudflare.env as AuthEnv,f=await request.formData();
 try{return f.get("intent")==="exit"?await exitPopView(env,request):await startPopView(env,request,Number(f.get("pop_id")));}
 catch(error){
  if(!(error instanceof Response)||error.status===401)throw error;
  // The button is a plain form, so the reason is shown on the POP list.
  const to=new URL("/branches?tab=pops",request.url);to.searchParams.set("notice",await error.text());
  return new Response(null,{status:303,headers:{Location:to.toString(),"Cache-Control":"no-store"}});
 }
}
