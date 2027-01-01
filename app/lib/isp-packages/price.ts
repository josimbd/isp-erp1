export const freeUnits=["day","week","month","year"] as const;
export type FreeUnit=typeof freeUnits[number];
export type IspStatus="pending"|"suspended"|"expired"|"free"|"active";
const day=86_400_000,dhaka=6*3_600_000;

/** Calendar months on the Dhaka date; a month end stays a month end at most. */
export function addMonths(ms:number,months:number){
 const d=new Date(ms+dhaka),date=d.getUTCDate();
 d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+months);
 const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
 d.setUTCDate(Math.min(date,last));
 return d.getTime()-dhaka;
}
export function freeEnd(start:number,count:number,unit:FreeUnit){
 if(unit==="day")return start+count*day;
 if(unit==="week")return start+count*7*day;
 return addMonths(start,unit==="year"?count*12:count);
}
/** Smallest enabled slab that holds the count; null means a custom price is needed. */
export function slabFor<T extends {limit:number;priceMinor:number}>(slabs:readonly T[],clients:number):T|null{
 return [...slabs].sort((a,b)=>a.limit-b.limit).find(slab=>clients<=slab.limit)??null;
}
export const termTotal=(monthlyMinor:number,months:number,discountBp:number)=>Math.round(monthlyMinor*months*(10_000-discountBp)/10_000);
export function ispStatus(state:string,term:string|null,expiresAt:number|null,now:number):IspStatus{
 if(state!=="active")return state==="suspended"?"suspended":"pending";
 if(term!=="lifetime"&&(expiresAt===null||expiresAt<=now))return "expired";
 return term==="trial"?"free":"active";
}
