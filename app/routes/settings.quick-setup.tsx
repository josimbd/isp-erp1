import {data,redirect,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin} from "../lib/auth.server";
import {quickSetupAccess,quickSetupHeaders,quickSetupSnapshot,saveSetupState} from "../lib/quick-setup.server";
import {published,persist,type UiEnv} from "../lib/ui-settings.server";
import {saveBrandImage} from "../lib/brand-image.server";
import {validateUi} from "../lib/ui-contract";
import {quickSetupPath,setupComplete} from "../lib/quick-setup";
export {default} from "../components/QuickSetupWizard";

const reject=(message:string,status:number)=>new Response(message,{status,headers:quickSetupHeaders});
async function setupContext({context,request}:LoaderFunctionArgs|ActionFunctionArgs){
 const env=context.cloudflare.env as UiEnv;
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor)throw reject("Authentication required",401);
 const access=await quickSetupAccess(env,actor).catch(()=>null);
 if(!access)throw reject("Setup unavailable",404);
 return {env,actor,access};
}
export async function loader(args:LoaderFunctionArgs){
 const {env,actor,access}=await setupContext(args);
 return data(await quickSetupSnapshot(env,actor,access),{headers:quickSetupHeaders});
}
const clean=(value:FormDataEntryValue|null,max:number)=>{
 if(typeof value!=="string"||!value.trim()||value.length>max||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value))throw reject("Check company and support details.",400);
 return value.trim();
};
export async function action(args:ActionFunctionArgs){
 const {request}=args;
 if(request.method!=="POST"||!isSameOrigin(request))throw reject("Invalid request",403);
 const {env,actor,access}=await setupContext(args);
 if(Number(request.headers.get("content-length")||0)>3*1024*1024)throw reject("Form too large",413);
 const form=await request.formData(),intent=form.get("intent");
 const snapshot=await quickSetupSnapshot(env,actor,access);
 if(intent==="save-brand"){
  if(!snapshot.brandAllowed||!snapshot.brand)throw reject("Branding permission required",403);
  if(String(snapshot.brand.revision)!==form.get("revision"))throw reject("Branding changed. Reload and try again.",409);
  const latest=await published(env.DB,undefined,access.tenant);
  if(latest.revision!==snapshot.brand.revision||!latest.revision)throw reject("Branding revision unavailable. Reload and try again.",409);
  const branding={...latest.config.branding,companyName:clean(form.get("companyName"),150),helpline:clean(form.get("helpline"),45),address:clean(form.get("address"),500)};
  const file=form.get("logo");
  const config={...latest.config,branding};
  validateUi(config);
  if(file instanceof File&&file.size){
   if(!snapshot.canUpload)throw reject("Logo upload permission required",403);
   if(!env.BRAND_ASSETS)throw reject("Logo storage is unavailable",503);
   const asset=await saveBrandImage(env,file,"logo",actor.staffId);
   branding.logoAsset=asset;branding.logoMode="uploaded";
  }
  if(branding.logoMode!=="uploaded"||!branding.logoAsset)throw reject("Upload a company logo first",400);
  // Publish through the same immutable UI revision workflow as Settings;
  // never replace navigation, other fields, theme or another staff draft.
  const headers=new Headers(request.headers);
  headers.set("content-type","application/json");headers.delete("content-length");
  const update=new Request(request.url,{method:"POST",headers,body:JSON.stringify({op:"publish",base:latest.revision,version:0,requestId:crypto.randomUUID(),config})});
  await persist(env,update);
  return redirect(quickSetupPath+"?step=2",303);
 }
 const expected=form.get("expected");
 if(typeof expected!=="string"||(expected||null)!==snapshot.expected)throw reject("Setup changed. Reload and try again.",409);
 if(intent==="later"){
  if(!setupComplete(snapshot.state))await saveSetupState(env.DB,access.tenant,actor,snapshot.expected,"later");
  return redirect("/",303);
 }
 if(intent==="finish"||intent==="skip-integrations"){
  if(!Object.values(snapshot.ready).every(Boolean))throw reject("Complete the first three setup steps before finishing.",409);
  if(!setupComplete(snapshot.state))await saveSetupState(env.DB,access.tenant,actor,snapshot.expected,intent==="skip-integrations"?"complete_deferred":"complete_reviewed");
  return redirect("/",303);
 }
 throw reject("Unsupported operation",400);
}
