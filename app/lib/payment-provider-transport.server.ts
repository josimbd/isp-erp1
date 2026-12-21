export class ProviderJsonError extends Error {}
// Escape literal JSON string-value controls without deleting or changing their
// decoded value. Never repair keys, structure, numbers, or existing escapes.
// In particular, do not turn "Completed\n" into the payment status "Completed".
function escapeRawJsonControls(raw:string):{text:string;repaired:boolean}{
 let out="",inString=false,escaped=false,stringRepaired=false,repaired=false;
 for(let i=0;i<raw.length;i++){
  const ch=raw[i];
  if(!inString){if(ch==='"'){inString=true;stringRepaired=false;}out+=ch;continue;}
  if(escaped){out+=ch;escaped=false;continue;}
  if(ch==="\\"){out+=ch;escaped=true;continue;}
  if(ch==='"'){
   if(stringRepaired&&/^\s*:/.test(raw.slice(i+1)))throw new ProviderJsonError("INVALID_GATEWAY_JSON");
   out+=ch;inString=false;continue;
  }
  if(ch.charCodeAt(0)<32){out+="\\u"+ch.charCodeAt(0).toString(16).padStart(4,"0");stringRepaired=true;repaired=true;continue;}
  out+=ch;
 }
 return {text:out,repaired};
}
// A malformed body cannot be reliably field-redacted. Preserve only syntax
// and escaped control-code positions from the first 200 characters; mask
// ALL substrings (including names, unknown fields and unquoted literals).
export function malformedResponsePreview(raw:string){
 let preview="",quoted=false,escaped=false,masked=false;
 const mask=()=>{if(!masked)preview+="[REDACTED]";masked=true;};
 for(const ch of raw.slice(0,200)){
  if(ch.charCodeAt(0)<32){preview+="\\u"+ch.charCodeAt(0).toString(16).padStart(4,"0");masked=false;escaped=false;continue;}
  if(quoted){
   if(escaped){mask();escaped=false;continue;}
   if(ch==="\\"){mask();escaped=true;continue;}
   if(ch==='"'){preview+=ch;quoted=false;masked=false;continue;}
   mask();continue;
  }
  if(ch==='"'){preview+=ch;quoted=true;masked=false;continue;}
  if("{}[],: ".includes(ch)){preview+=ch;masked=false;continue;}
  mask();
 }
 return {prefix:preview,sourceChars:Math.min(raw.length,200),truncated:raw.length>200};
}
/** Parse provider response text without changing decoded payment status, IDs or numbers. */
export function parseProviderObject(raw:string):{data:Record<string,unknown>;escapedControls:boolean}{
 if(raw.length>65536)throw new ProviderJsonError("INVALID_GATEWAY_JSON");
 let decoded:unknown,escapedControls=false;
 try{decoded=JSON.parse(raw);}catch{
  const fixed=escapeRawJsonControls(raw);
  if(!fixed.repaired)throw new ProviderJsonError("INVALID_GATEWAY_JSON");
  try{decoded=JSON.parse(fixed.text);}catch{throw new ProviderJsonError("INVALID_GATEWAY_JSON");}
  escapedControls=true;
 }
 if(!decoded||typeof decoded!=="object"||Array.isArray(decoded))throw new ProviderJsonError("INVALID_GATEWAY_RESPONSE");
 return {data:decoded as Record<string,unknown>,escapedControls};
}

// Provider prose is untrusted. Preserve ordinary diagnostic text, but remove
// credentials from both the request and response, URLs, identifiers and
// opaque strings. Never serialize arbitrary response fields.
export function safeProviderMessage(value:unknown,secrets:unknown[]=[]):string|undefined{
 if(typeof value!=="string"||!value)return undefined;
 if(value.length>8192)return "[REDACTED: oversized provider message]";
 let msg=value.normalize("NFKC");
 const replace=(v:string)=>{if(v)msg=msg.split(v).join("[REDACTED]");};
 for(const v of secrets.filter((x):x is string=>typeof x==="string"&&!!x).sort((a,b)=>b.length-a.length)){
  replace(v.normalize("NFKC"));try{replace(encodeURIComponent(v));}catch{/* malformed unicode is never allowed to break provider success */}replace(JSON.stringify(v).slice(1,-1));
 }
 msg=msg.replace(/-----BEGIN [^-]+-----[\s\S]*?(?:-----END [^-]+-----|$)/gi,"[REDACTED]")
 .replace(/https?:\/\/[^\s"'<>]+/gi,"[REDACTED URL]")
 .replace(/\b(?:bearer|basic|upay)\s+[A-Za-z0-9._~+\/=-]{8,}/gi,"[REDACTED AUTH]")
 .replace(/(?:"?(?:password|passwd|secret|token|api[_ -]?key|merchant[_ -]?key|private[_ -]?key|authorization|pin|otp|signature|sensitiveData)"?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi,"[REDACTED]")
 .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,"[REDACTED EMAIL]")
 .replace(/\b(?:\d[ -]?){8,}\b/g,"[REDACTED NUMBER]")
 .replace(/[A-Za-z0-9_~+\/=-]{24,}(?:\.[A-Za-z0-9_~+\/=-]+)*/g,"[REDACTED OPAQUE]")
 .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g," ");
 return msg;
}
