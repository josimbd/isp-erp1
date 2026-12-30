import {openStudio,readFields,StudioError} from "../services/zeroCodeEngine.server";
import {canManageCollector} from "../lib/collector-profiles.server";
import {addVendorProfile} from "../lib/network-vendors.server";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {deviceContext,deviceInventory,saveDevice,saveVisibility} from "../lib/device-workspace.server";
import {deviceOperation,deviceRows} from "../lib/device-workspace-jobs.server";
import {allowed,tabs,type Tab} from "../lib/device-workspace";
import {unavailable} from "../lib/mikrotik-workspace.server";
const json=(data:unknown)=>Response.json(data,{headers:{"Cache-Control":"private, no-store"}});
const jsonError=(error:string,status:number)=>Response.json({error},{status,headers:{"Cache-Control":"private,no-store"}});
const fault=(err:unknown)=>err instanceof Response?err:err instanceof StudioError?jsonError(err.message,err.status):String(err).includes("studio_conflict")?jsonError("studio.conflict",409):Response.json({error:"Device workspace unavailable. Check its migrations and database binding."},{status:503,headers:{"Cache-Control":"no-store"}});
async function contextOf(args:ActionFunctionArgs|LoaderFunctionArgs){
  const env=args.context.cloudflare.env as AuthEnv,actor=await getStaffSession(env,args.request);
  if(!actor)return unavailable(401,"Sign in required.");return {env,s:await deviceContext(env,actor)};
}
export async function loader(args:LoaderFunctionArgs){
 try{
  const {env,s}=await contextOf(args),data=await deviceInventory(env,s),q=new URL(args.request.url).searchParams;
  if(q.has("studio_vendor")){
    const vendor=data.vendors.find(v=>v.key===q.get("studio_vendor"));
    if(!vendor||vendor.family==="mikrotik")return unavailable(403,"Device unavailable.");
    const id=q.has("id")?Number(q.get("id")):undefined;
    if(id!==undefined?!data.devices.some(d=>d.id===id&&d.family===vendor.family&&d.canEdit):!data.canAdd.includes(vendor.family))
      return unavailable(403,"Device unavailable.");
    return json(await readFields(await openStudio(env),"network",id));
  }
  if(q.get("workspace")==="1"&&q.has("edit_id")){
    const family=q.get("family"),id=q.get("edit_id");
    if(family!=="switch"&&family!=="olt")return unavailable(400,"Unknown device family.");
    const devices=data.devices.filter(d=>d.family===family&&d.canEdit&&String(d.id)===id);
    if(id?!devices.length:!data.canAdd.includes(family))return unavailable(403,"Device settings unavailable.");
    return json({...data,devices,vendors:data.vendors.filter(v=>v.family===family),canAdd:data.canAdd.filter(f=>f===family)});
  }
  if(!q.has("tab"))return json(data);
  const tab=q.get("tab") as Tab;
  if(!Object.hasOwn(tabs,tab)||!allowed(s.disabled,"tab."+tab))return unavailable(403,"Tab unavailable.");
  const d=data.devices.find(d=>d.family===q.get("family")&&d.id===Number(q.get("id")));
  if(!d)return unavailable(403,"Device unavailable.");
  if(d.family==="mikrotik")return unavailable(400,"Use the router workspace for this device.");
  const rows=await deviceRows(env,s,d,tab,Number(q.get("page")??0));return json({rows:rows.slice(0,100),hasMore:rows.length>100});
 }catch(err){return fault(err)}
}
export async function action(args:ActionFunctionArgs){
 try{
  if(args.request.method!=="POST"||!isSameOrigin(args.request))return unavailable(403,"Same-origin POST required.");
  const {env,s}=await contextOf(args),data=await args.request.json<Parameters<typeof saveDevice>[2]&Parameters<typeof deviceOperation>[2]&{disabled?:unknown}>().catch(()=>null);
  if(!data||typeof data!=="object"||"tenant_id" in data)return unavailable(400,"Invalid request.");
  if(data.op==="add_vendor"){
    if(!canManageCollector(env,s.actor))return unavailable(403,"Collector Super Admin permission required.");
    return json(await addVendorProfile(env.DB,s,data));
  }
  if(data.op==="visibility"){await saveVisibility(env.DB,s,data.disabled);return json({message:"Visibility saved."})}
  if(data.op==="save")return json(await saveDevice(env,s,data,args.request));return json(await deviceOperation(env,s,data,args.request));
 }catch(err){return fault(err)}
}
