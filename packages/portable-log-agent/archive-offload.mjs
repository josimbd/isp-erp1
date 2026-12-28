import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readPrivateJson,writePrivateJson} from './standalone-store.mjs';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const validName=n=>/^log-\d{4}-\d\d-\d\d-\d{13}-[a-f0-9-]{36}\.jsonl\.gz$/.test(n);
export async function ownsChunk(file,endpoint,node,data){
 const own=await readPrivateJson(file+'.owner.json').catch(()=>null);
 return !!own&&!!node&&own.node===node&&own.origin===new URL(endpoint).origin&&
  (!data||own.digest===sha(data)&&own.bytes===data.length);
}
export async function markOwnChunk(file,data,endpoint,node){
 if(!node||!validName(path.basename(file)))throw Error('Invalid archive chunk');
 await writePrivateJson(file+'.owner.json',{node,origin:new URL(endpoint).origin,digest:sha(data),bytes:data.length});
}
export function archiveOffload({endpoint,token,node,prune=false,fetcher=fetch}){
 const request=async(op,value)=>{
  const url=new URL(endpoint);url.searchParams.set('op',op);
  if(url.protocol!=='https:'||url.username||url.password)throw Error('Trusted archive endpoint required');
  const res=await fetcher(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(55000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({node,...value})});
  if(!res.ok){await res.body?.cancel();throw Error('Archive service unavailable');}
  const reader=res.body?.getReader();if(!reader)throw Error('Archive response unavailable');let size=0,parts=[];
  try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>4096)throw Error('Archive response too large');parts.push(r.value);}}finally{await reader.cancel().catch(()=>{});}
  return JSON.parse(Buffer.concat(parts));
 };
 let busy=false;
 return {async reconcile(file,{pressure=false}={}){
  if(busy||!validName(path.basename(file)))return false;busy=true;
  try{
   const stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>600000)return false;
   const data=await fs.readFile(file);
   const digest=sha(data),bytes=data.length;if(!await ownsChunk(file,endpoint,node,data))return false;
   const require_readback=prune&&pressure;
   const match=r=>r?.success===true&&r.verified===true&&r.digest===digest&&r.bytes===bytes&&r.node===node&&(!require_readback||r.readback===true);
   let receipt=await request('archive-status',{digest,bytes,require_readback});
   if(receipt?.success!==true||receipt.node!==node||receipt.digest!==digest||receipt.bytes!==bytes)return false;
   if(receipt.verified===false)receipt=await request('archive-put',{digest,bytes,require_readback,data:data.toString('base64')});
   if(!match(receipt))return false;
   // Only own unchanged files, only actual pressure, only explicit pruning.
   if(prune&&pressure){
    const final=await fs.lstat(file);
    if(!await ownsChunk(file,endpoint,node,data)||!final.isFile()||final.isSymbolicLink()||final.ino!==stat.ino||final.dev!==stat.dev||sha(await fs.readFile(file))!==digest)return false;
    await fs.unlink(file);
    await fs.unlink(file+'.owner.json').catch(()=>{});
   }
   return true;
  }catch{return false;}finally{busy=false;}
 }};
}
