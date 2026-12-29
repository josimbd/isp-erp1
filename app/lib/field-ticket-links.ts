export const fieldTicketHref="/field/tasks?view=tickets";
export const fieldTicketHistoryHref="/field/tasks?view=ticket-history";
export function fieldCallHref(phone:unknown){
 const raw=typeof phone==="string"?phone.trim():"";
 if(!/^\+?[\d ()-]{7,25}$/.test(raw))return null;
 const compact=raw.replace(/[ ()-]/g,"");
 return /^\+?\d{7,16}$/.test(compact)?"tel:"+compact:null;
}
export function fieldMapsHref(latitude:unknown,longitude:unknown){
 const valid=(v:unknown,min:number,max:number)=>typeof v==="number"&&Number.isFinite(v)&&v>=min&&v<=max;
 if(!valid(latitude,-90,90)||!valid(longitude,-180,180))return null;
 const url=new URL("https://www.google.com/maps/dir/");
 url.searchParams.set("api","1");url.searchParams.set("destination",String(latitude)+","+String(longitude));
 return url.toString();
}
