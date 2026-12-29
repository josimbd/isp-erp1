import fs from 'node:fs/promises';
const kinds=new Set(['webhook','telegram','discord','slack','sms','email','whatsapp']);
export async function loadAlertTransports(file,{fetcher=fetch,now=Date.now}={}){
 if(!file)return new AlertTransports([],{fetcher,now});
 const st=await fs.lstat(file);
 if(!st.isFile()||st.isSymbolicLink()||st.size>65536||(process.platform!=='win32'&&(st.mode&0o077)))throw Error('Alert configuration must be privately provisioned');
 return new AlertTransports(JSON.parse(await fs.readFile(file,'utf8')),{fetcher,now});
}
export class AlertTransports{
 constructor(profiles,{fetcher=fetch,now=Date.now}={}){
  if(!Array.isArray(profiles)||profiles.length>32)throw Error('Invalid alert profiles');
  this.fetcher=fetcher;this.now=now;this.profiles=[];this.history=[];this.cooldowns=new Map();this.inflight=0;
  const ids=new Set();
  for(const p of profiles){
   // OFF means no endpoint validation, network request, failure or quota count.
   if(p.enabled!==true)continue;
   if(typeof p.id!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(p.id)||ids.has(p.id)||!kinds.has(p.kind))throw Error('Invalid enabled alert profile');
   ids.add(p.id);
   const url=new URL(p.url);if(url.protocol!=='https:'||url.username||url.password||url.hash)throw Error('Alert endpoint requires authenticated HTTPS');
   const headers=new Headers();
   for(const [k,v] of Object.entries(p.headers??{})){if(!['authorization','x-api-key'].includes(k.toLowerCase()))throw Error('Unapproved alert header');headers.set(k,v);}
   headers.set('Content-Type','application/json');
   if(p.kind!=='webhook'&&(p.transport!=='json-relay'||typeof p.relay_profile!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(p.relay_profile)))throw Error('Named channel requires verified owner-managed JSON relay; keep OFF');
   this.profiles.push({id:p.id,url,headers,kind:p.kind,relayProfile:p.kind==='webhook'?null:p.relay_profile});
  }
 }
 async send(event){
  if(!event||this.inflight>=4)return;
  this.inflight++;
  try{
   for(const p of this.profiles){
    // Reports carry event class only; never raw syslog, router IP, license, or PII.
    const type=event.key.split(':')[0],key=p.id+':'+type,at=this.now();
    if((this.cooldowns.get(key)??-Infinity)+300000>at)continue;
    for(const [previous,when] of this.cooldowns)if(when+300000<=at)this.cooldowns.delete(previous);
    if(this.cooldowns.size>=256&&!this.cooldowns.has(key))continue;
    this.cooldowns.set(key,at);
    let status='outcome_unknown';
    try{
     const response=await this.fetcher(p.url,{method:'POST',redirect:'error',headers:p.headers,signal:AbortSignal.timeout(8000),body:JSON.stringify({event:type,observed_at:event.at,...(p.relayProfile?{channel:p.kind,relay_profile:p.relayProfile}:{})})});
     status=response.ok?'http_accepted':'http_rejected';
     await response.body?.cancel();
    }catch{/* no ambiguous automatic retry */}
    this.history.unshift({profile:p.id,event:type,at:new Date(at).toISOString(),status});
    this.history.length=Math.min(100,this.history.length);
   }
  }finally{this.inflight--;}
 }
 snapshot(){return this.history.slice();}
}
