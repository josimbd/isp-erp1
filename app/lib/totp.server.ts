/** Optional second sign-in factor for staff: a standard authenticator app (RFC 6238).
 * The secret and the hashed backup codes are kept encrypted in the installation's
 * own database. Nothing here is used unless that employee turned it on. */
export type TotpEnv={DB:D1Database;SMS_VAULT_ROOT_KEY?:string};
type Active={secret:string;step:number;codes:string[]};
type Pending={secret:string;until:number};
const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const active=(id:number)=>"totp_staff_"+id,pending=(id:number)=>"totp_pending_"+id;
const usable=(env:TotpEnv)=>/^[a-f0-9]{64}$/i.test(env.SMS_VAULT_ROOT_KEY??"");

export function base32(bytes:Uint8Array){
 let bits=0,value=0,out="";
 for(const byte of bytes){value=(value<<8)|byte;bits+=8;while(bits>=5){out+=alphabet[(value>>>(bits-5))&31];bits-=5;}}
 return bits?out+alphabet[(value<<(5-bits))&31]:out;
}
function unbase32(text:string){
 let bits=0,value=0;const out:number[]=[];
 for(const letter of text){value=(value<<5)|alphabet.indexOf(letter);bits+=5;if(bits>=8){out.push((value>>>(bits-8))&255);bits-=8;}}
 return Uint8Array.from(out);
}
export async function totpCode(secret:string,step:number){
 const key=await crypto.subtle.importKey("raw",unbase32(secret),{name:"HMAC",hash:"SHA-1"},false,["sign"]);
 const counter=new DataView(new ArrayBuffer(8));counter.setBigUint64(0,BigInt(step));
 const mac=new Uint8Array(await crypto.subtle.sign("HMAC",key,counter.buffer));
 const at=mac[19]&15;
 return String((new DataView(mac.buffer).getUint32(at)&0x7fffffff)%1000000).padStart(6,"0");
}
/** The matching 30-second step, allowing one step of clock drift; never a used one. */
async function matchStep(secret:string,code:string,after:number){
 const now=Math.floor(Date.now()/30000);
 for(const step of [now,now-1,now+1])if(step>after&&await totpCode(secret,step)===code)return step;
 return null;
}
const digest=async(text:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text))),b=>b.toString(16).padStart(2,"0")).join("");
async function cipherKey(env:TotpEnv,row:string){
 const raw=Uint8Array.from(env.SMS_VAULT_ROOT_KEY!.match(/../g)!,part=>parseInt(part,16));
 const base=await crypto.subtle.importKey("raw",raw,"HKDF",false,["deriveKey"]);
 return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:new Uint8Array(0),info:new TextEncoder().encode(row)},base,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
}
const encode=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)),decode=(text:string)=>Uint8Array.from(atob(text),c=>c.charCodeAt(0));
async function seal(env:TotpEnv,row:string,value:Active|Pending){
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const data=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},await cipherKey(env,row),new TextEncoder().encode(JSON.stringify(value))));
 return JSON.stringify({iv:encode(iv),data:encode(data)});
}
const stored=(env:TotpEnv,row:string)=>env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(row).first<{value:string}>();
async function open<T>(env:TotpEnv,row:string,value:string){
 const {iv,data}=JSON.parse(value) as {iv:string;data:string};
 return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:decode(iv)},await cipherKey(env,row),decode(data)))) as T;
}
const write=(env:TotpEnv,row:string,value:string)=>env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP").bind(row,value);
const drop=(env:TotpEnv,row:string)=>env.DB.prepare("DELETE FROM settings WHERE key=?").bind(row);
const audit=(env:TotpEnv,actor:number,action:string,staff:number)=>env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) VALUES(?,?,'account_security','staff',?)").bind(actor,action,String(staff));

export async function totpEnabled(env:TotpEnv,staff:number){return !!await stored(env,active(staff));}
/** Starts setup. The secret counts only after the app's first code is confirmed. */
export async function beginTotp(env:TotpEnv,staff:number,account:string){
 if(!usable(env)||await totpEnabled(env,staff))return null;
 const secret=base32(crypto.getRandomValues(new Uint8Array(20)));
 await write(env,pending(staff),await seal(env,pending(staff),{secret,until:Date.now()+600000})).run();
 return {secret,uri:"otpauth://totp/"+encodeURIComponent("ISP ERP:"+account)+"?secret="+secret+"&issuer="+encodeURIComponent("ISP ERP")};
}
/** Turns it on and returns the eight backup codes, shown once. */
export async function confirmTotp(env:TotpEnv,staff:number,code:string){
 const row=usable(env)?await stored(env,pending(staff)):null;
 if(!row)return null;
 const setup=await open<Pending>(env,pending(staff),row.value);
 const step=setup.until>Date.now()?await matchStep(setup.secret,code,0):null;
 if(step===null)return null;
 const codes=Array.from({length:8},()=>Array.from(crypto.getRandomValues(new Uint8Array(5)),b=>b.toString(16).padStart(2,"0")).join(""));
 const value=await seal(env,active(staff),{secret:setup.secret,step,codes:await Promise.all(codes.map(digest))});
 await env.DB.batch([write(env,active(staff),value),drop(env,pending(staff)),audit(env,staff,"totp.enabled",staff)]);
 return codes;
}
/** Accepts an app code or an unused backup code, each only once. */
export async function verifyTotp(env:TotpEnv,staff:number,input:unknown){
 const code=typeof input==="string"?input.replace(/[\s-]/g,"").toLowerCase():"";
 const row=usable(env)?await stored(env,active(staff)):null;
 if(!row)return false;
 const saved=await open<Active>(env,active(staff),row.value);
 if(/^\d{6}$/.test(code)){
  const step=await matchStep(saved.secret,code,saved.step);
  if(step===null)return false;
  saved.step=step;
 }else{
  const hash=/^[0-9a-f]{10}$/.test(code)?await digest(code):"";
  if(!saved.codes.includes(hash))return false;
  saved.codes=saved.codes.filter(item=>item!==hash);
 }
 // Compare-and-swap, so two sign-ins cannot spend the same code.
 const done=await env.DB.prepare("UPDATE settings SET value=?,updated_at=CURRENT_TIMESTAMP WHERE key=? AND value=?").bind(await seal(env,active(staff),saved),active(staff),row.value).run();
 return done.meta.changes===1;
}
export async function removeTotp(env:TotpEnv,actor:number,staff:number){
 await env.DB.batch([drop(env,active(staff)),drop(env,pending(staff)),audit(env,actor,"totp.removed",staff)]);
}
