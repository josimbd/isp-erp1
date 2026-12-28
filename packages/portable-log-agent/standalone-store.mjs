import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import net from 'node:net';
const MAX_ROUTERS=32;
const validSource=s=>typeof s==='string'&&net.isIP(s)===4;
function profile(row){
 if(!row||typeof row.id!=='string'||!/^[a-f0-9-]{36}$/.test(row.id)||typeof row.name!=='string'||!row.name.trim()||row.name.length>80||/[\x00-\x1f\x7f]/.test(row.name)||!validSource(row.source)||typeof row.enabled!=='boolean'||!Number.isInteger(row.expectedInterval)||row.expectedInterval<0||row.expectedInterval>86400)throw Error('Invalid router profile');
 return {id:row.id,name:row.name.trim(),source:row.source,enabled:row.enabled,expectedInterval:row.expectedInterval};
}
function validated(record){
 if(!Number.isSafeInteger(record?.revision)||record.revision<1||!Array.isArray(record.routers)||record.routers.length>MAX_ROUTERS)throw Error('Invalid router profile store');
 const routers=record.routers.map(profile);
 if(new Set(routers.map(r=>r.source)).size!==routers.length||new Set(routers.map(r=>r.id)).size!==routers.length)throw Error('Duplicate router profile');
 return {revision:record.revision,routers};
}
export async function readPrivateJson(file){
 const st=await fs.lstat(file);
 if(!st.isFile()||st.isSymbolicLink()||st.size>65536||(process.platform!=='win32'&&(st.mode&0o077)))throw Error('Invalid private collector state');
 return JSON.parse(await fs.readFile(file,'utf8'));
}
export async function writePrivateJson(file,value){
 const tmp=file+'.'+randomUUID()+'.tmp';
 try{
  const current=await fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
  if(current&&(!current.isFile()||current.isSymbolicLink()||(process.platform!=='win32'&&(current.mode&0o077))))throw Error('Invalid private collector state');
  const handle=await fs.open(tmp,'wx',0o600);
  try{await handle.writeFile(JSON.stringify(value));await handle.sync();}finally{await handle.close();}
  await fs.rename(tmp,file);
  if(process.platform!=='win32'){const parent=await fs.open(path.dirname(file),'r');try{await parent.sync();}finally{await parent.close();}}
 }finally{await fs.unlink(tmp).catch(()=>{});}
}
export async function openRouterStore(dir,sources,expectedInterval){
 const file=path.join(dir,'standalone-router-profiles.json');
 let state=await readPrivateJson(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
 if(!state){
  state=validated({revision:1,routers:[...sources].map((source,i)=>({id:randomUUID(),name:'Router '+(i+1),source,enabled:true,expectedInterval}))});
  await writePrivateJson(file,state);
 }else state=validated(state);
 let busy=false;
 return {
  snapshot:()=>structuredClone(state),
  async save(input){
   if(busy||input?.revision!==state.revision)throw Error('Router profile revision changed');
   busy=true;
   try{
    if(!Array.isArray(input.routers))throw Error('Router profiles required');
    const next=validated({revision:state.revision+1,routers:input.routers.map(row=>profile({...row,id:row.id||randomUUID()}))});
    await writePrivateJson(file,next);state=next;return structuredClone(state);
   }finally{busy=false;}
  }
 };
}
