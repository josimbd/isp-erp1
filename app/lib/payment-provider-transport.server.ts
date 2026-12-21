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
