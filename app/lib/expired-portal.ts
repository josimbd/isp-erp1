import {parseDesign,type Design} from "./expiry-design";
export const customerFields = ["mobile","username","client","package","expiry","due"] as const;
export const kinds = ["heading","notice","info","gateway","manual","trx","grace","package","voucher","links"] as const;
export type Kind = typeof kinds[number];
export const fieldLabels = {mobile:"Registered mobile",username:"PPPoE username",client:"Client ID",package:"Current package",expiry:"Expiry date",due:"Total due amount"};
export type Identity = {name:string;logo:string;favicon:string;tagline:string;primary:string;secondary:string;helplines:string;domain:string};
export type Block = {id:string;kind:Kind;enabled:boolean;shared:boolean;en:string;bn:string;style:"warning"|"critical"|"info";fields:(typeof customerFields[number])[];provider:string;value:string;hours:number};
export type PortalLink = {id:string;enabled:boolean;shared:boolean;label:string;url:string};
export type Template = {design?:Design;enabled:boolean;branding:boolean;overrides:boolean;identity:Identity;blocks:Block[];links:PortalLink[]};
export const emptyIdentity:Identity={name:"",logo:"",favicon:"",tagline:"",primary:"",secondary:"",helplines:"",domain:""};
export function newBlock(kind:Kind,id:string):Block {
  return {id,kind,enabled:kind!=="grace"&&kind!=="voucher",shared:false,en:"",bn:"",style:"info",fields:["due"],provider:"",value:"",hours:24};
}
export function defaultTemplate():Template {
  return {enabled:false,branding:false,overrides:false,identity:{...emptyIdentity},blocks:["heading","info","gateway"].map(kind=>newBlock(kind as Kind,kind)),links:[]};
}
export function httpsUrl(s:string) {
  if(!s||s.length>1600||/[\s\\\x00-\x1f]/.test(s))return "";
  try {const url=new URL(s);return url.protocol==="https:"&&!url.username&&!url.password?url.href:""} catch{return ""}
}
function invalid():never {throw new Response("Invalid portal configuration",{status:400})}
function plain(s:unknown,max=200):string {
  if(typeof s!=="string"||s.length>max||/[\x00-\x08\x0b-\x1f\x7f<>]/.test(s))invalid();
  return s.trim();
}
function bool(v:unknown){if(typeof v!=="boolean")invalid();return v}
function key(v:unknown){if(typeof v!=="string"||!/^[a-z0-9-]{1,64}$/i.test(v))invalid();return v}
function list<T>(v:unknown,parse:(v:any)=>T&{id:string}) {
  if(!Array.isArray(v)||v.length>40)invalid();
  const items=v.map(parse);if(new Set(items.map(i=>i.id)).size!==items.length)invalid();return items;
}
export function parseTemplate(raw:unknown):Template {
  if(!raw||typeof raw!=="object")invalid();
  const v=raw as Template;if(!v.identity||typeof v.identity!=="object")invalid();
  const identity={...emptyIdentity};
  for(const k of Object.keys(identity) as (keyof Identity)[]) {
    const val=plain(v.identity[k],["logo","favicon"].includes(k)?1600:240);
    if(val&&["logo","favicon"].includes(k)&&!httpsUrl(val)&&!/^\/ui-assets\/a[a-f0-9-]{36}$/.test(val))invalid();
    if(val&&["primary","secondary"].includes(k)&&!/^#[0-9a-f]{6}$/i.test(val))invalid();
    if(k==="domain"&&val&&!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(val))invalid();
    if(k==="helplines"&&val&&!/^[+\d\s,()-]+$/.test(val))invalid();
    identity[k]=val;
  }
  const blocks=list<Block>(v.blocks,b=>{
    if(!b||!kinds.includes(b.kind)||!["warning","critical","info"].includes(b.style)||!Array.isArray(b.fields)||b.fields.some((f:any)=>!customerFields.includes(f))||!Number.isInteger(b.hours)||b.hours<1||b.hours>720)invalid();
    const provider=plain(b.provider,64),value=plain(b.value,80);
    if(provider&&!/^[a-z0-9_-]+$/i.test(provider)||b.kind==="manual"&&b.enabled&&!/^\+?[\d -]{6,25}$/.test(value))invalid();
    if(b.kind==="voucher"&&b.enabled&&(!/^[A-Z0-9-]{2,32}$/.test(provider)||!/^([1-9]\d{0,4})(\.\d{1,2})?$/.test(value)))invalid();
    return {id:key(b.id),kind:b.kind,enabled:bool(b.enabled),shared:bool(b.shared),en:plain(b.en),bn:plain(b.bn),style:b.style,fields:[...new Set(b.fields)] as Block["fields"],hours:b.hours,provider,value};
  });
  const links=list<PortalLink>(v.links,l=>{
    if(!l)invalid();const url=httpsUrl(l.url);if(!url||!plain(l.label))invalid();
    return {id:key(l.id),enabled:bool(l.enabled),shared:bool(l.shared),label:plain(l.label),url};
  });
  const design=v.design===undefined?undefined:parseDesign(v.design);
  return {identity,blocks,links,design,enabled:bool(v.enabled),branding:bool(v.branding),overrides:bool(v.overrides)};
}
