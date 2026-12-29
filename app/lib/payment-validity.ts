// UTC date-only metadata; validity never itself verifies or activates a merchant.
export type PaymentValidity={activationAtMs:number|null;expiryAtMs:number|null};
export const emptyValidity:PaymentValidity={activationAtMs:null,expiryAtMs:null};
export function dateValue(ms:number|null|undefined){return typeof ms==="number"&&Number.isSafeInteger(ms)&&Number.isFinite(new Date(ms).getTime())?new Date(ms).toISOString().slice(0,10):"";}
export function parseValidity(activation:unknown,expiry:unknown):PaymentValidity|null{
 const parse=(value:unknown)=>{if(value==="")return null;if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return NaN;const n=Date.parse(value+"T00:00:00Z");return Number.isFinite(n)&&dateValue(n)===value?n:NaN;};
 const a=parse(activation),b=parse(expiry);
 if(a!==null&&!Number.isSafeInteger(a)||b!==null&&(!Number.isSafeInteger(b)||a===null||b<=a))return null;
 return {activationAtMs:a,expiryAtMs:b};
}
