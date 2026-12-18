import {centralControls} from "./enterprise-controls.server";
import {installationTenant} from "./installation-identity.server";
import type {AuthEnv} from "./auth.server";

export type InventorySetup={business_name:string;currency_symbol:string;timezone:string;enable_pos_profile:number;revision:number};

export async function readInventorySetup(db:D1Database,tenant:string){
 try{
   return await db.prepare("SELECT business_name,currency_symbol,timezone,enable_pos_profile,revision FROM inv_settings WHERE tenant_id=?").bind(tenant).first<InventorySetup>();
 }catch(error){
   if(/no such table: inv_settings\b/i.test(String(error)))return undefined;
   throw error;
 }
}

export async function inventorySetupAccess(env:AuthEnv){
 const tenant=await installationTenant(env);
 if(env.PAYMENT_POLICY_MODE==="central_managed" && !["allow","default_on","default_off"].includes((await centralControls(env))["feature.inventory_setup"]??"")){
   throw new Response(null,{status:404});
 }
 return tenant;
}

export function cleanField(form:FormData,key:string,max:number,required=true,multiline=false){
 const input=form.get(key),value=typeof input==="string"?input.trim():"";
 const control=multiline?/[^\P{Cc}\r\n\t]|\p{Cf}/u:/[\p{Cc}\p{Cf}]/u;
 if((required&&!value)||value.length>max||control.test(value))throw new Response("Invalid field: "+key,{status:400});
 return value;
}

export function parseInventorySetup(form:FormData):InventorySetup{
 const business_name=cleanField(form,"business_name",140),currency_symbol=cleanField(form,"currency_symbol",12),timezone=cleanField(form,"timezone",80);
 const raw=form.get("revision"),revision=typeof raw==="string"&&/^\d{1,12}$/.test(raw)?Number(raw):-1;
 const mode=form.get("enable_pos_profile");
 if(revision<0||(mode!=="on"&&mode!=="off"))throw new Response("Invalid settings version or mode",{status:400});
 try{new Intl.DateTimeFormat("en",{timeZone:timezone});}catch{throw new Response("Invalid timezone",{status:400});}
 return {business_name,currency_symbol,timezone,revision,enable_pos_profile:mode==="on"?1:0};
}

export async function publishInventorySetup(db:D1Database,tenant:string,actor:number,setup:InventorySetup){
 const {business_name,currency_symbol,timezone,revision,enable_pos_profile}=setup;
 const newRevision=revision+1;
 const write=revision===0
   ?db.prepare("INSERT INTO inv_settings(tenant_id,business_name,currency_symbol,timezone,enable_pos_profile,revision) VALUES(?,?,?,?,?,1) ON CONFLICT(tenant_id) DO NOTHING").bind(tenant,business_name,currency_symbol,timezone,enable_pos_profile)
   :db.prepare("UPDATE inv_settings SET business_name=?,currency_symbol=?,timezone=?,enable_pos_profile=?,revision=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND revision=?").bind(business_name,currency_symbol,timezone,enable_pos_profile,newRevision,tenant,revision);
 const [saved]=await db.batch([write,db.prepare(`INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id,revision)
   SELECT ?,?,?,'publish','settings',?,? WHERE changes()=1`).bind(crypto.randomUUID(),tenant,actor,tenant,newRevision)]);
 if(saved.meta.changes!==1)throw new Response("Settings changed. Reload before publishing.",{status:409});
}

export const listTypes=["BRAND","UNIT","WAREHOUSE_BRANCH","ASSIGN_MODE","GIFT_REASON","CLEARANCE_REASON","PAYMENT_METHOD","EXPENSE_HEAD"] as const;
const catalogTables={list:"inv_master_lists",vendor:"inv_vendors",category:"inv_categories",warranty:"inv_warranty_policies"} as const;
type CatalogKind=keyof typeof catalogTables;
type CatalogRow={id:string;name:string;status:number;list_type?:string};
export async function readInventoryCatalog(db:D1Database,tenant:string){
 const [lists,vendors,categories,warranties]=await db.batch<CatalogRow>([
   db.prepare("SELECT id,label AS name,status,list_type FROM inv_master_lists WHERE tenant_id=? ORDER BY list_type,label LIMIT 250").bind(tenant),
   ...["inv_vendors","inv_categories","inv_warranty_policies"].map(table=>db.prepare(`SELECT id,name,status FROM ${table} WHERE tenant_id=? ORDER BY name LIMIT 250`).bind(tenant)),
 ]);
 return {list:lists.results,vendor:vendors.results,category:categories.results,warranty:warranties.results};
}

export async function writeInventoryCatalog(db:D1Database,tenant:string,actor:number,form:FormData){
 const kind=cleanField(form,"kind",20) as CatalogKind;
 if(!Object.hasOwn(catalogTables,kind))throw new Response("Invalid catalog",{status:400});
 const table=catalogTables[kind],op=form.get("op"),status=form.get("status");
 let write:D1PreparedStatement,id:string;
 if(op==="status"){
   id=cleanField(form,"id",36);
   if(!/^[a-f0-9-]{36}$/.test(id)||(status!=="0"&&status!=="1"))throw new Response("Invalid catalog state",{status:400});
   write=db.prepare(`UPDATE ${table} SET status=? WHERE tenant_id=? AND id=? AND status<>?`).bind(Number(status),tenant,id,Number(status));
 }else if(op==="create"){
   id=crypto.randomUUID();
   const name=cleanField(form,"name",140);
   if(kind==="list"){
     const type=cleanField(form,"list_type",24);
     if(!listTypes.some(value=>value===type))throw new Response("Invalid list type",{status:400});
     write=db.prepare("INSERT INTO inv_master_lists(id,tenant_id,list_type,label,status) VALUES(?,?,?,?,1)").bind(id,tenant,type,name);
   }else if(kind==="vendor"){
     const email=cleanField(form,"email",254,false),phone=cleanField(form,"phone",40,false);
     if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new Response("Invalid email",{status:400});
     write=db.prepare("INSERT INTO inv_vendors(id,tenant_id,name,phone,email,status) VALUES(?,?,?,?,?,1)").bind(id,tenant,name,phone,email);
   }else if(kind==="category"){
     const policy=cleanField(form,"policy",36,false);
     write=db.prepare(`INSERT INTO inv_categories(id,tenant_id,name,is_serialized,default_warranty_policy_id,status)
       SELECT ?,?,?,?,?,1 WHERE ? IS NULL OR EXISTS(SELECT 1 FROM inv_warranty_policies WHERE tenant_id=? AND id=? AND status=1)`)
       .bind(id,tenant,name,form.get("serialized")==="on"?1:0,policy||null,policy||null,tenant,policy);
   }else{
     const days=cleanField(form,"days",5);
     if(!/^\d+$/.test(days)||Number(days)<1||Number(days)>36525)throw new Response("Invalid warranty duration",{status:400});
     write=db.prepare("INSERT INTO inv_warranty_policies(id,tenant_id,name,duration_days,terms,status) VALUES(?,?,?,?,?,1)").bind(id,tenant,name,Number(days),cleanField(form,"terms",4000,false,true));
   }
 }else throw new Response("Invalid catalog operation",{status:400});
 try{
   const [saved]=await db.batch([write,db.prepare(`INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id)
     SELECT ?,?,?,?,?,? WHERE changes()=1`).bind(crypto.randomUUID(),tenant,actor,op,kind,id)]);
   if(saved.meta.changes!==1)throw new Response("Catalog entry unavailable or unchanged",{status:409});
 }catch(error){
   if(/UNIQUE constraint failed: inv_/i.test(String(error)))throw new Response("This catalog name already exists",{status:409});
   throw error;
 }
}