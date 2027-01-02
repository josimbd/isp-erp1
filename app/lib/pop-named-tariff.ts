import {protocolNames,type Protocol} from "./package-network";
export const tariffTypes=["custom","date_to_date"] as const;
export type TariffType=typeof tariffTypes[number];
export type TariffDraft={id:string|null;revision:number;name:string;type:TariffType;applyMinimum:boolean;popIds:number[];packages:TariffDraftPackage[]};
export type TariffDraftPackage={packageId:number;serverId:number;protocol:Protocol;profile:string|null;validityDays:number;minimumDays:number;monthlyMinor:number;buyMinor:number;sellMinor:number};
export type TariffPackage=TariffDraftPackage&{packageName:string;serverName:string};
export type TariffPop={id:number;name:string;branch_id:number|null;pop_mode:string};
export type NamedTariff={id:string;revision:number;name:string;type:TariffType;applyMinimum:boolean;pops:TariffPop[];packages:TariffPackage[];createdAt:number;createdBy:string;changedAt:number;changedBy:string;effectiveTo:number|null};
export const MAX_TARIFF_PAIRS=50;
const id=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
const int=(v:unknown,min:number,max:number)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max;
export function monthDays(now=new Date()){
 const day=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"numeric"}).formatToParts(now);
 const y=Number(day.find(x=>x.type==="year")?.value),m=Number(day.find(x=>x.type==="month")?.value);
 return new Date(Date.UTC(y,m,0)).getUTCDate();
}
export function tariffDuration(type:TariffType,validityDays:number,now=new Date()){return type==="date_to_date"?monthDays(now):validityDays;}
export function tariffRechargeDuration(type:TariffType,row:Pick<TariffDraftPackage,"validityDays"|"minimumDays">,applyMinimum:boolean,popMode:string,days:number,now=new Date()){
 const validity=tariffDuration(type,row.validityDays,now);
 const minimum=applyMinimum&&popMode==="mac_reseller"?row.minimumDays:1;
 if(!int(validity,1,3650)||!int(minimum,1,3650)||minimum>validity)throw Error("Configured minimum exceeds the current tariff validity. Review the tariff.");
 if(!int(days,minimum,validity))throw Error("Recharge days must be between "+minimum+" and "+validity+".");
 return {minimum,validity,days,fullTerm:days===validity};
}
export function parseTariffDraft(raw:unknown,now=new Date()):TariffDraft{
 if(!raw||typeof raw!=="object"||Array.isArray(raw))throw Error("Enter a valid tariff.");
 const v=raw as Record<string,unknown>;
 if(v.id!==null&&(typeof v.id!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v.id)))throw Error("Invalid tariff identity.");
 if(!int(v.revision,v.id===null?0:1,v.id===null?0:1000000000)||typeof v.name!=="string"||!v.name.trim()||v.name.trim().length>120||/[\p{Cc}\p{Cf}]/u.test(v.name)||!tariffTypes.includes(v.type as TariffType)||typeof v.applyMinimum!=="boolean")throw Error("Enter a tariff name, type and current revision.");
 if(!Array.isArray(v.popIds)||v.popIds.length<1||v.popIds.length>20||!v.popIds.every(id)||new Set(v.popIds).size!==v.popIds.length)throw Error("Select up to 20 distinct active POPs.");
 if(!Array.isArray(v.packages)||v.packages.length<1||v.packages.length>20||v.packages.length*v.popIds.length>MAX_TARIFF_PAIRS)throw Error("Select packages and POPs in groups of at most 50 assignments.");
 const type=v.type as TariffType;
 const packages:TariffDraftPackage[]=v.packages.map((p:unknown)=>{
  if(!p||typeof p!=="object"||Array.isArray(p))throw Error("Invalid tariff package row.");
  const r=p as Record<string,unknown>;
  const validityDays=type==="date_to_date"?monthDays(now):r.validityDays;
  if(!id(r.packageId)||!id(r.serverId)||typeof r.protocol!=="string"||!Object.hasOwn(protocolNames,r.protocol)
   ||(r.protocol==="pppoe"?(typeof r.profile!=="string"||!r.profile.trim()||r.profile.length>180||/[\p{Cc}\p{Cf}]/u.test(r.profile)):r.profile!==null)
   ||!int(validityDays,1,3650)||!int(r.minimumDays,v.applyMinimum?1:0,Number(validityDays))
   ||!int(r.monthlyMinor,0,10000000000)||!int(r.buyMinor,0,10000000000)||!int(r.sellMinor,Math.max(1,Number(r.buyMinor)),10000000000))throw Error("Select a valid package/server/protocol/profile, validity, minimum days and existing monthly/buy/sell rates.");
  return {packageId:Number(r.packageId),serverId:Number(r.serverId),protocol:r.protocol as Protocol,profile:r.profile===null?null:String(r.profile),validityDays:Number(validityDays),minimumDays:Number(r.minimumDays),monthlyMinor:Number(r.monthlyMinor),buyMinor:Number(r.buyMinor),sellMinor:Number(r.sellMinor)};
 }).sort((a,b)=>a.packageId-b.packageId);
 if(new Set(packages.map(p=>p.packageId)).size!==packages.length)throw Error("A package may occur only once in a named tariff.");
 return {id:v.id as string|null,revision:Number(v.revision),name:v.name.trim(),type,applyMinimum:v.applyMinimum,popIds:[...v.popIds].sort((a,b)=>a-b),packages};
}
