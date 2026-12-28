// Existing collector-host typed protocol, deliberately limited to this
// receiver's lifecycle. Never run shell commands or send raw evidence.
import path from 'node:path';
import {readPrivateJson,writePrivateJson} from './standalone-store.mjs';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const operations=['start','stop','restart'];
const summaries=new Set(['Receiver started','Receiver stopped','Receiver restarted','Receiver unavailable','Receiver transition outcome unknown','Unsupported receiver target']);
export async function openHostSync({dir,origin,credentialsFile,logToken,control,metrics,available,fetcher=fetch,now=Date.now}){
 const endpoint=new URL('/api/collector/node',origin);
 if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password)throw Error('Host control requires trusted HTTPS');
 const cred=await readPrivateJson(credentialsFile);
 if(!uuid.test(cred?.node)||!/^[a-f0-9]{64}$/.test(cred?.token)||cred.token===logToken)throw Error('Dedicated collector host enrollment required');
 const file=path.join(dir,'portable-host-control.json');
 let state=await readPrivateJson(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
 if(state){
  if(state.node!==cred.node||typeof state.receiverStopped!=='boolean'||!Array.isArray(state.completed)||state.completed.length>64)throw Error('Host control state mismatch');
 }else{state={node:cred.node,receiverStopped:false,completed:[],pending:null};await writePrivateJson(file,state);}
 const validClaim=job=>job&&uuid.test(job.id)&&uuid.test(job.lease)&&Number.isSafeInteger(job.expires_ms);
 if(state.pending&&(!validClaim(state.pending)||!['claimed','receipt'].includes(state.pending.stage)||(state.pending.stage==='receipt'&&(!summaries.has(state.pending.result)||typeof state.pending.ok!=='boolean'))))throw Error('Invalid host control state');
 if(state.completed.some(c=>!validClaim(c)))throw Error('Invalid host control history');
 let busy=false;
 async function save(){await writePrivateJson(file,state);}
 async function rpc(body){
  const response=await fetcher(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+cred.token,'Content-Type':'application/json'},body:JSON.stringify({node:cred.node,...body})});
  if(!response.ok){await response.body?.cancel();return {status:response.status};}
  const stream=response.body?.getReader();let size=0;const chunks=[];
  if(!stream)throw Error('Host response unavailable');
  try{for(;;){const {done,value}=await stream.read();if(done)break;size+=value.length;if(size>32768)throw Error('Host response too large');chunks.push(value);}}finally{await stream.cancel().catch(()=>{});}
  return {status:response.status,data:JSON.parse(Buffer.concat(chunks))};
 }
 async function drain(){
  const p=state.pending;if(!p)return true;
  if(p.expires_ms<=now()){state.pending=null;await save();return true;}
  if(p.stage==='claimed'){p.stage='receipt';p.ok=false;p.result='Receiver transition outcome unknown';await save();}
  const {status,data}=await rpc({op:'ack',id:p.id,lease:p.lease,ok:p.ok,result:p.result});
  if(status===409||data?.accepted===true){
   state.completed.push({id:p.id,lease:p.lease,expires_ms:p.expires_ms});
   state.completed=state.completed.filter(c=>c.expires_ms>now()).slice(-64);state.pending=null;await save();return true;
  }
  return false;
 }
 return {
  get receiverStopped(){return state.receiverStopped;},
  async poll(){
   if(busy)return;busy=true;
   try{
    if(!await drain())return;
    const offer=available()?operations:[];
    const {status,data}=await rpc({op:'poll',capabilities:offer,targets:offer.length?['collector']:[],metrics:await metrics()});
    if(status===401||status===403)return;
    const job=data?.job;
    if(!validClaim(job)||job.expires_ms<=now()||state.completed.some(c=>c.id===job.id))return;
    state.pending={id:job.id,lease:job.lease,expires_ms:job.expires_ms,stage:'claimed'};
    if(offer.includes(job.operation)&&job.target==='collector')state.receiverStopped=job.operation==='stop';
    await save();
    let ok=false,result='Unsupported receiver target';
    if(offer.includes(job.operation)&&job.target==='collector'&&job.expires_ms>now()){
     try{ok=await control(job.operation);result=ok?({start:'Receiver started',stop:'Receiver stopped',restart:'Receiver restarted'}[job.operation]):'Receiver unavailable';}catch{result='Receiver unavailable';}
    }
    state.pending={...state.pending,stage:'receipt',ok:ok===true,result};await save();
    await drain();
   }finally{busy=false;}
  }
 };
}
