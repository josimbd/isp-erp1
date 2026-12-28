import type {Provider} from "./security-audit-vault.server";
export type Capability="ok"|"denied"|"limited"|"unavailable"|"unsupported";
type Result={state:Capability;data?:unknown;next?:string};
type Requester=(url:URL,token:string)=>Promise<Result>;
export const targetValid=(provider:Provider,target:string)=>provider==="github"?/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/.test(target)&&!target.split("/").some(s=>s==="."||s===".."):/^[a-f0-9]{32}$/i.test(target);
const maxBytes=512*1024;
export async function officialGet(url:URL,token:string,transport:typeof fetch=fetch):Promise<Result>{
 if(!["https://api.github.com","https://api.cloudflare.com"].includes(url.origin)||url.username||url.password)return {state:"unsupported"};
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
 try{
  const r=await transport(url,{method:"GET",headers:{Authorization:"Bearer "+token,Accept:"application/json",...(url.hostname==="api.github.com"?{"X-GitHub-Api-Version":"2022-11-28","User-Agent":"ERP-Security-Audit"}:{})},redirect:"error",signal:controller.signal});
  if(!r.ok){await r.body?.cancel();return {state:r.status===429||r.status===403&&(r.headers.get("x-ratelimit-remaining")==="0"||r.headers.has("retry-after"))?"limited":r.status===401||r.status===403?"denied":r.status===404?"unsupported":"unavailable"};}
  if(!r.body)return {state:"unavailable"};
  const reader=r.body.getReader(), decoder=new TextDecoder();let body="",size=0;
  while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>maxBytes){await reader.cancel();return {state:"limited"};}body+=decoder.decode(part.value,{stream:true});}
  body+=decoder.decode();
  return {state:"ok",data:JSON.parse(body),next:r.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1]};
 }catch{return {state:"unavailable"};}finally{clearTimeout(timer);}
}
type Item=Record<string,unknown>;
const object=(v:unknown):Item|null=>v&&typeof v==="object"&&!Array.isArray(v)?v as Item:null;
const id=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0?String(v):typeof v==="string"&&/^[a-zA-Z0-9_-]{1,100}$/.test(v)?v:null;
const count=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0?v:null;
export type Detail={identity?:string;role?:string;ip?:string;kind?:string;time?:string;outcome?:string;httpStatus?:number};
export type Section={status:Capability;count?:number;unique?:number;ids?:string[];daily?:{day:string;count:number;unique:number}[];details?:Detail[];repositoryId?:string;subjects?:Record<string,string>};
const loginName=(v:unknown)=>typeof v==="string"&&/^[a-zA-Z0-9_\[\]-]{1,80}$/.test(v)?v:undefined;
const actorName=(v:unknown)=>typeof v==="string"&&/^[a-zA-Z0-9_+.%@-]{1,120}$/.test(v)?v:undefined;
const actorIp=(v:unknown)=>typeof v==="string"&&v.length<=45&&/^[a-fA-F0-9:.]+$/.test(v)?v:undefined;
const timeOf=(v:unknown)=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(v)&&Number.isFinite(Date.parse(v))?v:undefined;
export type Snapshot=Record<string,Section>;
export async function collectSecurityMetadata(provider:Provider,target:string,token:string,hash:(kind:string,id:string)=>Promise<string>,request:Requester=officialGet,now=Date.now()):Promise<Snapshot>{
 if(!targetValid(provider,target))throw new Error("Invalid target");
 const result:Snapshot={};
 const send=request;let limited=false,transient=false;
 request=async(url,key)=>{if(limited)return {state:"limited"};const r=await send(url,key);if(r.state==="limited")limited=true;if(r.state==="limited"||r.state==="unavailable")transient=true;return r;};
 const complete=()=>{result.poll_health={status:limited?"limited":transient?"unavailable":"ok"};return result;};
 async function list(name:string,path:string,pluck:(row:Item)=>string|null,extract:(value:unknown)=>unknown= v=>v){
  const values:string[]=[],details:Detail[]=[],subjects:Record<string,string>={},hooks:number[]=[];let page=1;
   let url=new URL(path,"https://api.github.com");url.searchParams.set("per_page","30");
  for(;page<=3;page++){
   const r=await request(url,token);
   if(r.state!=="ok"){result[name]={status:r.state};return;}
   const rows=extract(r.data);
   if(!Array.isArray(rows)||rows.length>30){result[name]={status:"unavailable"};return;}
   for(const row of rows){const obj=object(row),value=obj&&pluck(obj);if(!obj||!value){result[name]={status:"unavailable"};return;}const key=await hash(name,value);values.push(key);
    if(name==="collaborators")subjects[await hash("member-id",String(obj.id))]=key;
    if(name==="webhooks"&&Number.isSafeInteger(obj.id)&&Number(obj.id)>0&&hooks.length<3)hooks.push(Number(obj.id));
    if(details.length<30){
     const identity=name==="forks"?loginName(object(obj.owner)?.login):name==="collaborators"?loginName(obj.login):undefined;
     const role=name==="collaborators"&&typeof obj.role_name==="string"&&/^[a-zA-Z0-9_ -]{1,80}$/.test(obj.role_name)?obj.role_name:undefined;
     const time=timeOf(obj.pushed_at??obj.created_at??obj.updated_at);
     const status=name==="actions"&&typeof obj.status==="string"&&["queued","in_progress","completed","waiting","requested","pending"].includes(obj.status)?obj.status:undefined;
     const conclusion=name==="actions"&&typeof obj.conclusion==="string"&&["success","failure","cancelled","skipped","timed_out","neutral","action_required","stale"].includes(obj.conclusion)?obj.conclusion:undefined;
     const kind=name==="pushes"&&typeof obj.push_type==="string"&&["normal","force","merge","branch_creation","branch_deletion","pr_merge","merge_queue_merge"].includes(obj.push_type)?obj.push_type:name==="webhooks"?obj.active===true?"active":"inactive":status;
     if(identity||role||time||kind||conclusion)details.push({identity,role,time,kind,outcome:conclusion});
    }}
   if(!r.next){result[name]={status:"ok",count:new Set(values).size,ids:[...new Set(values)].sort(),details,...(name==="collaborators"?{subjects}:{})};return hooks;}
   try{const next=new URL(r.next);if(next.origin!==url.origin||next.pathname!==url.pathname||next.username||next.password||next.href===url.href||next.href.length>2048)throw Error();url=next;}catch{result[name]={status:"limited"};return;}
  }
  result[name]={status:"limited"};
 }
 if(provider==="github"){
  const base="/repos/"+target;
  const identity=await request(new URL(base,"https://api.github.com"),token),repo=object(identity.data);
  const repoId=typeof repo?.id==="number"&&Number.isSafeInteger(repo.id)&&repo.id>0?String(repo.id):null;
  result.repository=identity.state!=="ok"?{status:identity.state}:repoId&&typeof repo?.full_name==="string"&&repo.full_name.toLowerCase()===target.toLowerCase()?{status:"ok",repositoryId:repoId}:{status:"unavailable"};
  for(const name of ["clones","views"]){
   const r=await request(new URL(base+"/traffic/"+name,"https://api.github.com"),token);
   const obj=object(r.data),total=count(obj?.count),unique=count(obj?.uniques);
   const raw=obj?.[name],daily:{day:string;count:number;unique:number}[]=[];
   if(Array.isArray(raw)&&raw.length<=14)for(const item of raw){
    const d=object(item),c=count(d?.count),u=count(d?.uniques),day=typeof d?.timestamp==="string"&&/^\d{4}-\d{2}-\d{2}T00:00:00Z$/.test(d.timestamp)?d.timestamp.slice(0,10):null;
    if(day&&c!==null&&u!==null)daily.push({day,count:c,unique:u});
   }
   result[name]=r.state!=="ok"?{status:r.state}:total===null||unique===null||!Array.isArray(raw)||daily.length!==raw.length?{status:"unavailable"}:{status:"ok",count:total,unique,daily};
  }
  await list("forks",base+"/forks",x=>id(x.id));
  await list("collaborators",base+"/collaborators",x=>{const i=id(x.id),role=x.role_name;return i&&typeof role==="string"&&/^[a-zA-Z0-9_ -]{1,80}$/.test(role)?i+":"+role:null;});
  await list("pushes",base+"/activity",x=>id(x.id));
  await list("actions",base+"/actions/runs",x=>id(x.id),v=>object(v)?.workflow_runs);
  const hooks=await list("webhooks",base+"/hooks",x=>{const i=id(x.id);return i&&typeof x.active==="boolean"?i+":"+x.active:null;});
  const deliveryDetails:Detail[]=[];
  if(result.webhooks?.status!=="ok")result.deliveries={status:result.webhooks?.status??"unavailable"};
  else {
   // Bounded recent deliveries (first three hooks, ten deliveries per hook).
   let state:Capability="ok",truncated=(result.webhooks.count??0)>(hooks?.length??0);
   for(const hook of hooks??[]){
    const url=new URL(base+"/hooks/"+hook+"/deliveries","https://api.github.com");url.searchParams.set("per_page","10");
    const delivery=await request(url,token);
    if(delivery.state!=="ok"){state=delivery.state;break;}
    if(!Array.isArray(delivery.data)||delivery.data.length>10){state="unavailable";break;}
    for(const item of delivery.data){
     const d=object(item);if(!d){state="unavailable";break;}
     const event=typeof d.event==="string"&&["fork","member","push","workflow_run","ping","pull_request","release","issues"].includes(d.event)?d.event:"other";
     const code=Number.isSafeInteger(d.status_code)&&Number(d.status_code)>=100&&Number(d.status_code)<=599?Number(d.status_code):undefined;
     deliveryDetails.push({kind:event,time:timeOf(d.delivered_at),httpStatus:code,outcome:code!==undefined?(code>=200&&code<300?"success":"failure"):undefined});
    }
    if(state!=="ok")break;
    if(delivery.next)truncated=true;
   }
   result.deliveries={status:state==="ok"&&truncated?"limited":state,count:deliveryDetails.length,details:deliveryDetails};
  }
 }else{
  const hashes:string[]=[],details:Detail[]=[];let cursor="";const categories:Record<string,Set<string>>={workers:new Set(),d1:new Set(),r2:new Set(),dns:new Set(),secrets:new Set(),login:new Set(),other:new Set()};
  for(let p=0;p<3;p++){
   const url=new URL("/client/v4/accounts/"+target+"/logs/audit","https://api.cloudflare.com");
   url.searchParams.set("since",new Date(now-24*3600000).toISOString());url.searchParams.set("before",new Date(now).toISOString());url.searchParams.set("limit","100");
   if(cursor)url.searchParams.set("cursor",cursor);
   const r=await request(url,token),data=object(r.data);
   if(r.state==="unsupported"&&p===0){
    const fallback=new URL("/client/v4/accounts/"+target+"/audit_logs","https://api.cloudflare.com");
    fallback.searchParams.set("since",new Date(now-24*3600000).toISOString());fallback.searchParams.set("before",new Date(now).toISOString());fallback.searchParams.set("per_page","30");
    const legacy=await request(fallback,token),old=object(legacy.data);
    if(legacy.state!=="ok"||old?.success!==true||!Array.isArray(old.result)||old.result.length>30){result.audit={status:legacy.state==="ok"?"unavailable":legacy.state};return complete();}
    for(const row of old.result){const obj=object(row),action=object(obj?.action),actor=object(obj?.actor);
     details.push({identity:actorName(actor?.email)??actorName(actor?.id),ip:actorIp(actor?.ip),time:timeOf(obj?.when),outcome:action?.result===true?"success":action?.result===false?"failure":undefined});
    }
    const total=count(object(old.result_info)?.total_count);
    // Legacy display is an explicitly bounded page, never asserted complete.
    result.audit={status:"unsupported"};result.legacy_audit={status:"ok",count:details.length,details};
    if(total===null||total>details.length)result.audit_scope={status:"limited"};
    return complete();
   }
   if(r.state!=="ok"){result.audit={status:r.state};return complete();}
   if(data?.success!==true||!Array.isArray(data.result)||data.result.length>100){result.audit={status:"unavailable"};return complete();}
   for(const row of data.result){
    const obj=object(row),i=id(obj?.id);if(!i){result.audit={status:"unavailable"};return complete();}
    const h=await hash("audit",i);hashes.push(h);
    const resource=object(obj?.resource),action=object(obj?.action);
    const category=String(resource?.product??"").toLowerCase(), description=String(action?.description??"").toLowerCase();
    const type=description.includes("secret")?"secrets":description.includes("login")?"login":category.includes("worker")?"workers":category==="d1"?"d1":category==="r2"?"r2":category.includes("dns")?"dns":"other";
    categories[type].add(h);
    if(details.length<30){
     const actor=object(obj?.actor);
     details.push({identity:actorName(actor?.email)??actorName(actor?.id),ip:actorIp(actor?.ip_address),kind:type,time:timeOf(action?.time),outcome:action?.result==="success"?"success":action?.result==="failure"?"failure":undefined});
    }
   }
   const next=object(data.result_info)?.cursor;
   if(!next){result.audit={status:"ok",count:new Set(hashes).size,details};for(const [kind,items] of Object.entries(categories))result[kind]={status:"ok",count:items.size};return complete();}
   if(typeof next!=="string"||next.length>512||next===cursor){result.audit={status:"limited"};return complete();}cursor=next;
  }
  result.audit={status:"limited"};
 }
 return complete();
}
