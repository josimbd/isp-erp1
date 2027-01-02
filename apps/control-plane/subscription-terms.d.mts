export function subscriptionTermEnd(startMs:number,unit:'day'|'week'|'month'|'year',quantity:number):number;
export function renewalTermEnd(nowMs:number,currentExpiryMs:number|null,unit:'month'|'year',quantity:number):number;
