/** Diagnostic representations deliberately exclude message contents, recipients,
 * credentials and arbitrary provider strings, including reflected secrets. */
export function smsRequestPreview(url:URL,init:RequestInit){
 const headers=Object.keys(Object.fromEntries(new Headers(init.headers)));
 const keys=[...url.searchParams.keys()];
 let bodyKeys:string[]=[];
 if(typeof init.body==="string"){
  try{const data:unknown=JSON.parse(init.body);if(data&&typeof data==="object"&&!Array.isArray(data))bodyKeys=Object.keys(data);}
  catch{bodyKeys=[...new URLSearchParams(init.body).keys()];}
 }
 const safe=(values:string[])=>values.filter(k=>/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(k)).slice(0,24).map(k=>[k,"[masked]"]);
 // Path segments may themselves carry secrets; retain the origin and count,
 // not a guarantee that arbitrary endpoint paths are safe to serialize.
 return JSON.stringify({method:init.method,origin:url.origin,path:"[redacted path]",query:Object.fromEntries(safe(keys)),headers:Object.fromEntries(safe(headers)),payload:Object.fromEntries(safe(bodyKeys))}).slice(0,4096);
}
const allowedText=/^(?:user ?name empty|password empty|invalid (?:user ?name|password|api key|sender id|mobile number|recipient|credentials)|insufficient (?:balance|credit)|authentication failed|unauthorized|success|failed|accepted|rejected|queued|sent|invalid|blocked|duplicate)$/i;
export function smsResponsePreview(data:unknown){
 if(!data||typeof data!=="object"||Array.isArray(data))return "[unverified provider response; body redacted]";
 const record=data as Record<string,unknown>,result:Record<string,unknown>={};
 for(const key of ["success","response_code","status","code","error","message","error_description","statusCode"]){
  if(!Object.hasOwn(record,key))continue;
  const value=record[key];
  result[key]=typeof value==="boolean"||typeof value==="number"&&Number.isSafeInteger(value)&&Math.abs(value)<=999999?value:typeof value==="string"&&(allowedText.test(value)||/^\d{1,6}$/.test(value))?value:"[redacted]";
 }
 return JSON.stringify(result).slice(0,1024);
}
