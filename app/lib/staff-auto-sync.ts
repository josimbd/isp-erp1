import {createContext,type ReactNode} from "react";

export const syncIntervals=[30,60,120,300] as const;
export type SyncInterval=typeof syncIntervals[number];
export const syncModules=["dashboard","clients","requests","monitoring","billing","collection","settlements","profile","branches","network","inventory","accounting","bandwidth","support","hrm","btrc","sms"] as const;
export type SyncModule=typeof syncModules[number];
export type SyncPrefs={enabled:boolean;modules:Partial<Record<SyncModule,{enabled:boolean;seconds:SyncInterval}>>};
export type SyncPolicy={module:SyncModule;seconds:SyncInterval;dedicated:boolean;eventOnly?:boolean;customerId?:number};
const paths:Record<string,SyncPolicy>=Object.create(null);
function add(module:SyncModule,seconds:SyncInterval,dedicated:boolean,...list:string[]){
 for(const path of list)paths[path]={module,seconds,dedicated};
}
add("dashboard",60,true,"/");
add("clients",30,true,"/customers","/customers/inactive-pending");
add("clients",120,false,"/customers/left");
add("requests",120,false,"/customers/requests");
add("monitoring",30,true,"/network/online-clients");
add("billing",30,true,"/billing/list");
add("collection",30,true,"/billing/collections");
add("settlements",120,false,"/billing/payment-settlements");
add("branches",120,false,"/branches");
add("network",60,true,"/network/olt-snmp-monitoring");
add("network",120,false,"/network/devices","/network/olt-dashboard");
add("inventory",120,false,"/inventory/items","/inventory/vendors","/inventory/customers");
add("accounting",120,false,"/finance/journal","/finance/reseller-wallets");
add("bandwidth",120,false,"/modules/bandwidth-buy","/modules/bandwidth-sale");
add("support",120,false,"/support");
add("hrm",120,true,"/modules/hrm-staff","/modules/hrm-attendance-history","/modules/hrm-attendance-report");
add("sms",120,true,"/modules/sms");
add("btrc",300,false,"/reports/btrc-dis","/reports/btrc-upstream","/reports/btrc-client-detail","/reports/btrc-ip-log");
export function syncPolicy(path:string,search:string):SyncPolicy|null{
 const p=path.replace(/\/$/,"")||"/",params=new URLSearchParams(search);
 for(const key of params.keys())if(/^(format|export(?:_.*)?|download|print|new|edit(?:_.*)?)$/i.test(key))return null;
 const profile=p.match(/^\/customers\/(\d+)$/);
 if(profile)return {module:"profile",seconds:30,dedicated:true,eventOnly:!["monitoring","usage","devices"].includes(params.get("tab")||""),customerId:Number(profile[1])};
 return paths[p]||null;
}
export function normalizeSyncPrefs(raw:unknown):SyncPrefs{
 const data=raw&&typeof raw==="object"?raw as {enabled?:unknown;modules?:Record<string,unknown>}:{};
 const modules:SyncPrefs["modules"]={};
 for(const key of syncModules){
  const val=data.modules?.[key] as {enabled?:unknown;seconds?:unknown}|undefined;
  if(val&&typeof val==="object"&&syncIntervals.includes(val.seconds as SyncInterval))modules[key]={enabled:val.enabled!==false,seconds:val.seconds as SyncInterval};
 }
 return {enabled:data.enabled!==false,modules};
}
export function appliesCustomerEvent(policy:SyncPolicy|null,id:number){
 if(!policy)return false;
 if(policy.module==="profile")return policy.customerId===id;
 return ["dashboard","clients","requests","monitoring","billing","collection","settlements","branches","accounting","btrc"].includes(policy.module);
}
export type SyncPhase="inactive"|"ready"|"syncing"|"deferred"|"success"|"failed";
export type SyncStatus={phase:SyncPhase;last:number|null;manual:boolean};
export type SyncContext={key:string;policy:SyncPolicy|null;ready:boolean;enabled:boolean;interval:number;busy:boolean;manual:number;update:(key:string,status:SyncStatus)=>void;menu?:ReactNode};
export const AutoSyncContext=createContext<SyncContext|null>(null);
