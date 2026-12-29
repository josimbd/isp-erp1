export const nodeServices = ["collector", "chr", "messaging-bridge"] as const;
export const instanceProfiles = ["radius", "syslog", "messaging"] as const;
export const hostOperations = [
  "start",
  "stop",
  "restart",
  "ping",
  "traceroute",
  "port-check",
  "deploy-now",
  "instance-create",
  "instance-start",
  "instance-stop",
  "instance-remove",
  "vault-sync",
  "vault-restore-drill",
  "rotate-logs",
  "clean-cache",
] as const;
export type HostOperation = (typeof hostOperations)[number];
export const hostCapabilities = [...hostOperations, "inspector-snmp-read"] as const;
export function validAction(op: string, target: string): boolean {
  if (["start", "stop", "restart"].includes(op)) return nodeServices.some((s) => s === target);
  if (["ping", "traceroute", "port-check"].includes(op)) return /^[1-9]\d{0,9}$/.test(target);
  if (op === "deploy-now") return target === "host";
  if (op.startsWith("instance-"))
    return hostOperations.some((s) => s === op) && instanceProfiles.some((s) => s === target);
  return (
    ["vault-sync", "vault-restore-drill", "rotate-logs", "clean-cache"].includes(op) && target === "host"
  );
}

const observationMaxAge=125_000;
function observed(value:unknown,now:number):value is number{
 return typeof value==="number"&&Number.isSafeInteger(value)&&value>=0&&value<=now&&now-value<=observationMaxAge;
}
export const nodeServiceStates=["active","inactive","failed","activating","deactivating","reloading","unknown"] as const;
export type NodeServiceState=(typeof nodeServiceStates)[number];
export function reportedServiceHealth(value:unknown,offered:readonly unknown[],now=Date.now()){
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const {observed_at_ms,states}=value as Record<string,unknown>;
 if(!observed(observed_at_ms,now)||!states||typeof states!=="object"||Array.isArray(states))return null;
 const wire=states as Record<string,unknown>,entries=nodeServices.flatMap(key=>{
  const state=nodeServiceStates.find(s=>s===wire[key]);
  return offered.includes(key)&&state?[[key,state] as const]:[];
 });
 return entries.length?{observed_at_ms,states:Object.fromEntries(entries) as Partial<Record<typeof nodeServices[number],NodeServiceState>>}:null;
}
/** Capacity evidence only: no local path, device UUID, cleanup claim or write authority. */
export function reportedSelectedStorage(value:unknown,now=Date.now()){
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const {observed_at_ms,used_bytes,total_bytes,threshold_percent}=value as Record<string,unknown>;
 if(!observed(observed_at_ms,now)||typeof used_bytes!=="number"||typeof total_bytes!=="number"||
  !Number.isSafeInteger(used_bytes)||!Number.isSafeInteger(total_bytes)||total_bytes<=0||used_bytes<0||used_bytes>total_bytes)return null;
 const threshold=typeof threshold_percent==="number"&&Number.isInteger(threshold_percent)&&threshold_percent>=50&&threshold_percent<=95?threshold_percent:null;
 return {observed_at_ms,used_bytes,total_bytes,...(threshold===null?{}:{threshold_percent:threshold})};
}
export function selectedStorageAtThreshold(used:number,total:number,threshold:number){
 return BigInt(used)*100n>=BigInt(total)*BigInt(threshold);
}
