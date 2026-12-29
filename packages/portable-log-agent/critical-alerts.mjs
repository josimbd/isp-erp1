// Alerts are local observations, not claims about router reachability based on
// missing telemetry. Per-source alerts are evaluated only with an explicit SLA.
export class CriticalAlerts{
 constructor({cooldownMs=300000,now=Date.now}={}){this.now=now;this.cooldownMs=cooldownMs;this.active=new Map();this.history=[];}
 observe(key,condition,label){
  const now=this.now(),previous=this.active.get(key);
  if(!condition){this.active.delete(key);return null;}
  if(previous&&now-previous.lastAt<this.cooldownMs)return null;
  const event={key,label,at:new Date(now).toISOString()};
  this.active.set(key,{...event,lastAt:now});this.history.unshift(event);this.history.length=Math.min(this.history.length,100);
  return event;
 }
 snapshot(){return [...this.active.values()].map(({lastAt,...e})=>e);}
}
