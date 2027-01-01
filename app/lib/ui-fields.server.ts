import type {UiForm,UiSection,UiField} from "./ui-types";
type Entity=UiForm["entity"];
const records={customer:"customer_id",package:"package_id",billing:"invoice_id",expense:"expense_id"} as const;
export async function formSections(db:D1Database,entity:Entity):Promise<UiSection[]>{
 try{const row=await db.prepare("SELECT f.value AS form FROM erp_ui_publication p JOIN erp_ui_revisions r ON r.id=p.revision_id,json_each(r.config_json,'$.forms') f WHERE p.singleton=1 AND json_extract(f.value,'$.entity')=?").bind(entity).first<{form:string}>();
 return row?(JSON.parse(row.form) as UiForm).sections.filter(s=>s.visible).map(s=>({...s,fields:s.fields.filter(f=>f.source==="custom"&&f.visible)})).filter(s=>s.fields.length):[];
 }catch(e){if(String(e).includes("no such table: erp_ui_publication"))return [];throw e;}
}
export function fieldInput(data:FormData){const result:Record<string,string[]>={};for(const [name,v] of data)if(name.startsWith("ui_field.")&&typeof v==="string"){const key=name.slice(9);if(!Object.hasOwn(result,key))Object.defineProperty(result,key,{value:[],enumerable:true});result[key].push(v);}return result;}
function resolveValue(f:UiField,raw:unknown){
 const list=Array.isArray(raw)?raw:raw==null?[]:[raw];
 if(list.some(v=>typeof v!=="string"))throw Error("Invalid value");
 if(f.type!=="multiChoice"&&list.length>1)throw Error("Choose one value");
 const text=String(list[0]??"").trim();
 if(!text){if(f.required)throw Error("Required");return null;}
 if(f.type==="choice"||f.type==="multiChoice"){const options=new Set(f.options?.filter(o=>o.active!==false).map(o=>o.key));if(list.some(v=>!options.has(v)))throw Error("Unknown option");return f.type==="multiChoice"?[...new Set(list)]:text;}
 if(f.type==="boolean"){if(!["true","false"].includes(text))throw Error("Choose yes or no");return text==="true";}
 if(f.type==="number"){const n=Number(text);if(!Number.isFinite(n)||f.rules?.min!=null&&n<f.rules.min||f.rules?.max!=null&&n>f.rules.max)throw Error("Number outside allowed range");return n;}
 if(f.type==="date"&&(!/^\d{4}-\d{2}-\d{2}$/.test(text)||Number.isNaN(Date.parse(text))||new Date(text).toISOString().slice(0,10)!==text))throw Error("Invalid date");
 if(text.length>(f.rules?.maxLength||4000))throw Error("Value too long");
 const format=f.rules?.format;
 if(format==="email"&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)||format==="phone"&&!/^\+?[\d ()-]{5,24}$/.test(text)||format==="mac"&&!/^(?:[a-f\d]{2}[:-]){5}[a-f\d]{2}$/i.test(text)||format==="url"&&!/^https?:\/\/[^\s/]+/i.test(text))throw Error("Invalid "+format);
 if(format==="ip"){try{new URL("http://"+(text.includes(":")?"["+text+"]":text));if(!text.includes(":")&&!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(text))throw Error();}catch{throw Error("Invalid IP address");}}
 return text;
}
export async function captureFields(db:D1Database,entity:Entity,data:unknown){
 const fields=(await formSections(db,entity)).flatMap(s=>s.fields);const input=data==null?{}:data;
 if(typeof input!=="object"||Array.isArray(input))throw Error("Invalid form values");
 const known=new Set(fields.map(f=>f.key));for(const key of Object.keys(input))if(!known.has(key))throw Error("Form field changed. Reload before saving.");
 const rows:{key:string;json:string|null}[]=[];
 for(const f of fields){const raw=Object.hasOwn(input,f.key)?(input as Record<string,unknown>)[f.key]:f.default==null?null:Array.isArray(f.default)?f.default:[String(f.default)];try{const v=resolveValue(f,raw);rows.push({key:f.key,json:v===null?null:JSON.stringify(v)});}catch(e){throw Error(f.label.en+" · "+f.label.bn+" — "+(e as Error).message);}}
 return rows;
}
// Place immediately after the owning insert. A materialized CTE freezes its ID before the value rows are inserted.
export function fieldWrites(db:D1Database,entity:Entity,actor:number,rows:Awaited<ReturnType<typeof captureFields>>,id?:number):D1PreparedStatement[]{
 if(!rows.length)return [];
 const column=records[entity],out:D1PreparedStatement[]=[];
 const sql="WITH owner(id) AS MATERIALIZED (SELECT COALESCE(?,last_insert_rowid()) WHERE ? IS NOT NULL OR changes()=1) INSERT INTO erp_ui_field_values(entity,field_key,"+column+",value_json,edited_by) SELECT ?,json_extract(v.value,'$.key'),owner.id,json_extract(v.value,'$.json'),? FROM owner,json_each(?) v WHERE json_type(v.value,'$.json')='text' ON CONFLICT DO UPDATE SET value_json=excluded.value_json,edited_by=excluded.edited_by,updated_at=CURRENT_TIMESTAMP";
 out.push(db.prepare(sql).bind(id??null,id??null,entity,actor,JSON.stringify(rows)));if(id)out.push(db.prepare("DELETE FROM erp_ui_field_values WHERE "+column+"=? AND field_key IN(SELECT json_extract(value,'$.key') FROM json_each(?) WHERE json_type(value,'$.json')='null')").bind(id,JSON.stringify(rows)));return out;
}
export async function existingValues(db:D1Database,entity:Entity){const col=records[entity];const rows=await db.prepare("SELECT "+col+" AS id,field_key,value_json FROM erp_ui_field_values WHERE entity=?").bind(entity).all<{id:number;field_key:string;value_json:string}>();const values:Record<number,Record<string,unknown>>={};for(const r of rows.results){(values[r.id]||={})[r.field_key]=JSON.parse(r.value_json);}return values;}


/** Read only the authorized customer record, not the tenant's other values. */
export async function readCustomerEditFields(db:D1Database,id:number){
 const sections=await formSections(db,"customer");
 const values:Record<string,unknown>=Object.create(null);
 if(sections.length){
  const rows=await db.prepare("SELECT field_key,value_json FROM erp_ui_field_values WHERE entity='customer' AND customer_id=?").bind(id).all<{field_key:string;value_json:string}>();
  const known=new Set(sections.flatMap(s=>s.fields.map(f=>f.key)));
  for(const r of rows.results)if(known.has(r.field_key))values[r.field_key]=JSON.parse(r.value_json);
 }
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(sections)));
 const revision=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
 return {sections,values,revision};
}

/** Keep saved legacy choices visible on edit without accepting newly selected inactive options. */
export function editFieldSections(sections:UiSection[],values:Record<string,unknown>):UiSection[]{
 return sections.map(s=>({...s,fields:s.fields.map(f=>{
  if(f.type!=="choice"&&f.type!=="multiChoice")return f;
  const stored=values[f.key],selected=Array.isArray(stored)?stored.map(String):stored==null?[]:[String(stored)];
  const options=(f.options||[]).filter(o=>o.active!==false);
  for(const key of selected)if(key&&!options.some(o=>o.key===key)){
   const previous=f.options?.find(o=>o.key===key);
   options.push({key,label:previous?.label||{en:key,bn:key},active:true});
  }
  return {...f,options};
 })}));
}

/** An edit only writes changed, currently visible values. Hidden/omitted data stays intact. */
export async function captureCustomerEditFields(db:D1Database,id:number,data:FormData){
 const input=fieldInput(data);
 const revision=data.get("published_revision");
 if(revision===null){
  if(Object.keys(input).length)throw Error("Form settings changed. Reload before saving.");
  return [];
 }
 const {sections,values,revision:currentRevision}=await readCustomerEditFields(db,id);
 if(revision!==currentRevision)throw Error("Form settings changed. Reload before saving.");
 const fields=sections.flatMap(s=>s.fields);
 const known=new Set(fields.map(f=>f.key));
 for(const key of Object.keys(input))if(!known.has(key))throw Error("Form field changed. Reload before saving.");
 const rows:{key:string;json:string|null}[]=[];
 for(const f of fields){
  if(!Object.hasOwn(input,f.key)&&f.type!=="multiChoice")continue;
  const raw=Object.hasOwn(input,f.key)?input[f.key]:[];
  const previous=Object.hasOwn(values,f.key)?values[f.key]:f.default;
  const normalize=(value:unknown)=>{const list=Array.isArray(value)?value:value==null?[]:[value];return list.map(String).map(v=>v.trim()).filter(Boolean);};
  const old=normalize(previous),next=normalize(raw);
  if(f.type==="multiChoice"){old.sort();next.sort();}
  if(JSON.stringify(old)===JSON.stringify(next))continue;
  try{const v=resolveValue(f,raw);rows.push({key:f.key,json:v===null?null:JSON.stringify(v)});}
  catch(e){throw Error(f.label.en+" · "+f.label.bn+" — "+(e as Error).message);}
 }
 return rows;
}

// During a rolling web/D1 upgrade, old installations continue using their
// published forms. A failed identity/permission check on a migrated DB is fatal.
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
import type {Entity as StudioEntity,FieldView} from "../services/zeroCodeEngine.server";
// A found table is remembered for this running instance; a missing one is not.
const studioTables=new WeakMap<D1Database,Set<string>>();
export async function hasStudioTables(db:D1Database, inspector=false){
  const name=inspector?"erp_page_table_columns":"studio_tenant";
  if(studioTables.get(db)?.has(name))return true;
  const found=Boolean(await db.prepare("SELECT 1 AS ready FROM sqlite_master WHERE type='table' AND name=?").bind(name).first());
  if(found)studioTables.set(db,(studioTables.get(db)??new Set()).add(name));
  return found;
}
export async function studioFieldsFor(env:PaymentPolicyEnv,entity:StudioEntity,record?:number):Promise<FieldView>{
  if(!await hasStudioTables(env.DB))return {fields:[],values:{},version:0,schema:0};
  const engine=await import("../services/zeroCodeEngine.server");
  return engine.readFields(await engine.openStudio(env),entity,record);
}
export async function studioWritesFor(env:PaymentPolicyEnv,entity:StudioEntity,actor:number,input:unknown,
  owner:{sql:string;args:(string|number)[]},record?:number):Promise<D1PreparedStatement[]>{
  if(!await hasStudioTables(env.DB))return [];
  const engine=await import("../services/zeroCodeEngine.server");
  const values=input instanceof FormData?engine.studioFormData(input):input;
  return engine.metadataWrite(await engine.openStudio(env),entity,actor,values,owner,record);
}
export async function pageColumnsFor(env:PaymentPolicyEnv,page:string){
  if(!await hasStudioTables(env.DB,true))return [];
  const engine=await import("../services/zeroCodeEngine.server");
  return engine.pageColumns(await engine.openStudio(env),page);
}
