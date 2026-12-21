import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "./auth.server";
import {inventoryGlobalAccess} from "./inventory-workspace-scope.server";
import {cleanField} from "./enterprise-inventory.server";
import {installationTenant} from "./installation-identity.server";

const standardFlags={inventory:true,pos:true,walkIn:true,vendorLinks:true,serialTracking:true,requireSerial:false,requireMac:false,ispOnly:false,industryCatalog:true,cameraScan:false,photoAutofill:false,stockTransfer:true,subscriberDeviceLink:true};
type Flags=typeof standardFlags;
type Unit={id:string;name:string;active:boolean};
type Category=Unit&{isp:boolean;serialized:boolean};
type Rules={warrantyMonths:number;lowStockThreshold:number;receiptFooter:string};
export type InventoryWorkspaceSettings={revision:number;flags:Flags;rules:Rules;categories:Category[];units:Unit[];hiddenBranchIds:number[];hiddenItemIds:number[]};
type Policy=Omit<InventoryWorkspaceSettings,"categories"|"units">&{ispCategoryIds:string[]};
const defaults=():Policy=>({revision:0,flags:{...standardFlags},rules:{warrantyMonths:0,lowStockThreshold:0,receiptFooter:""},ispCategoryIds:[],hiddenBranchIds:[],hiddenItemIds:[]});
const MAX_ENTRIES=100;
const integer=(n:unknown,max:number)=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0&&n<=max;
const invalid=(message="Invalid inventory settings")=>new Response(message,{status:400});
const key=(tenant:string)=>"inventory.workspace.v1."+tenant;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const validIds=(values:unknown)=>Array.isArray(values)&&values.length<=MAX_ENTRIES&&values.every(x=>integer(x,Number.MAX_SAFE_INTEGER)&&x>0)&&new Set(values).size===values.length;
function validSettings(settings:Policy){
 const {revision,flags,rules,ispCategoryIds,hiddenBranchIds,hiddenItemIds}=settings;
 return integer(revision,Number.MAX_SAFE_INTEGER)&&!!flags&&Object.keys(standardFlags).every(k=>typeof flags[k as keyof Flags]==="boolean")&&
  (!flags.requireMac||flags.requireSerial)&&(!(flags.requireMac||flags.requireSerial)||flags.serialTracking)&&
  validIds(hiddenBranchIds)&&validIds(hiddenItemIds)&&!!rules&&integer(rules.warrantyMonths,120)&&integer(rules.lowStockThreshold,1_000_000)&&typeof rules.receiptFooter==="string"&&
  rules.receiptFooter.length<=500&&!/[^\P{Cc}\r\n\t]|\p{Cf}/u.test(rules.receiptFooter)&&
  Array.isArray(ispCategoryIds)&&ispCategoryIds.length<=MAX_ENTRIES&&ispCategoryIds.every(id=>uuid.test(id))&&new Set(ispCategoryIds).size===ispCategoryIds.length;
}
function parse(value:string|null){
 if(value===null)return defaults();
 try{const settings=JSON.parse(value) as Policy;
  // Only newly introduced flags have defaults on previously saved settings.
  if(settings?.flags){if(settings.flags.stockTransfer===undefined)settings.flags.stockTransfer=true;if(settings.flags.subscriberDeviceLink===undefined)settings.flags.subscriberDeviceLink=true;}
  if(validSettings(settings))return settings;}
 catch{/* invalid stored configuration fails closed */}
 throw new Response("Inventory settings unavailable",{status:503});
}
async function stored(db:D1Database,tenant:string){
 if(!tenant)throw new Response("Inventory tenant unavailable",{status:403});
 return (await db.prepare("SELECT value FROM settings WHERE key=?").bind(key(tenant)).first<{value:string|null}>())?.value??null;
}
export async function readInventoryWorkspaceFlags(db:D1Database,tenant:string){return parse(await stored(db,tenant)).flags;}
export async function readInventoryWorkspaceSettings(db:D1Database,tenant:string){
 const {ispCategoryIds,...policy}=parse(await stored(db,tenant));
 const [categories,units]=await db.batch<{id:string;name:string;status:number;is_serialized?:number}>([
  db.prepare("SELECT id,name,status,is_serialized FROM inv_categories WHERE tenant_id=? ORDER BY name LIMIT 500").bind(tenant),
  db.prepare("SELECT id,label name,status FROM inv_master_lists WHERE tenant_id=? AND list_type='UNIT' ORDER BY label LIMIT 500").bind(tenant),
 ]).catch(error=>{
   if(policy.revision===0&&/no such table: (?:main\.)?inv_(?:categories|master_lists)\b/i.test(String(error)))
     return [{success:true,results:[]},{success:true,results:[]}];
   throw error;
 });
 if(!categories.success||!units.success)throw new Response("Inventory taxonomy unavailable",{status:503});
 return {...policy,categories:categories.results.map(x=>({id:x.id,name:x.name,active:x.status===1,serialized:x.is_serialized===1,isp:ispCategoryIds.includes(x.id)})),
  units:units.results.map(x=>({id:x.id,name:x.name,active:x.status===1}))};
}
export async function inventoryWorkspaceSettingsAccess(env:AuthEnv,actor:StaffSession){
 return hasPermission(actor,"inventory.manage")&&await inventoryGlobalAccess(env,actor);
}
/** Call this before accepting Settings submissions, in addition to workspace permissions. */
export async function verifyInventoryWorkspaceSettingsWrite(env:AuthEnv,request:Request){
 if(request.method!=="POST"||!isSameOrigin(request))throw new Response("Invalid request",{status:403});
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor||!await inventoryWorkspaceSettingsAccess(env,actor))throw new Response("Inventory settings permission required",{status:actor?403:401});
 return {tenant:await installationTenant(env),actor};
}
function toggle(form:FormData,name:string){
 const value=form.get(name);
 if(value==="1")return true;
 if(value===null||value==="0")return false;
 throw invalid();
}
function intField(form:FormData,name:string,max:number){
 const raw=form.get(name);
 if(typeof raw!=="string"||!/^\d+$/.test(raw)||!integer(Number(raw),max))throw invalid();
 return Number(raw);
}
export async function saveInventoryWorkspaceSettings(db:D1Database,tenant:string,actor:number,form:FormData,allowed?:{branchIds:readonly number[];itemIds:readonly number[]}){
 if(!integer(actor,Number.MAX_SAFE_INTEGER)||!actor)throw new Response("Inventory settings permission required",{status:403});
 const raw=await stored(db,tenant),previous=parse(raw),revision=intField(form,"revision",Number.MAX_SAFE_INTEGER-1);
 const conflict=()=>new Response("Inventory settings changed. Reload and try again.",{status:409});
 if(revision!==previous.revision)throw conflict();
 const next:Policy={...previous,revision:revision+1};
 let taxonomyWrite:D1PreparedStatement|undefined;
 const intent=form.get("intent");
 if(intent==="inventory-settings-save"){
   next.flags=Object.fromEntries(Object.keys(standardFlags).map(k=>[k,toggle(form,k)])) as Flags;
   next.rules={warrantyMonths:intField(form,"warrantyMonths",120),lowStockThreshold:intField(form,"lowStockThreshold",1_000_000),
    receiptFooter:cleanField(form,"receiptFooter",500,false,true)};
 }else if(intent==="inventory-exclusions-save"){
   if(!allowed)throw new Response("Inventory exclusions permission required",{status:403});
   const ids=(name:string,approved:readonly number[])=>{
    const raw=form.getAll(name),values=raw.map(Number);
    if(raw.some(x=>typeof x!=="string"||!/^[1-9]\d*$/.test(x))||!validIds(values)||values.some(x=>!approved.includes(x)))
      throw invalid("Invalid or unauthorized inventory exclusion");
    return values;
   };
   next.hiddenBranchIds=ids("hiddenBranchId",allowed.branchIds);
   next.hiddenItemIds=ids("hiddenItemId",allowed.itemIds);
 }else if(intent==="inventory-category-save"||intent==="inventory-unit-save"){
   const category=intent==="inventory-category-save",id=cleanField(form,"id",36,false),name=cleanField(form,"name",category?140:80);
   const catalog=await readInventoryWorkspaceSettings(db,tenant),old=category?catalog.categories:catalog.units;
   const existing=id?old.find(x=>x.id===id):undefined;
   if(id&&!existing)throw new Response("Inventory entry unavailable",{status:404});
   if(existing&&existing.name.toLowerCase()!==name.toLowerCase()){
     const field=category?"category":"unit";
     const inUse=await db.prepare("SELECT 1 FROM inventory_items WHERE lower(trim("+field+"))=lower(?) LIMIT 1").bind(existing.name).first();
     if(inUse)throw new Response("This name is used by inventory records. Add a replacement or change its enabled status instead.",{status:409});
   }
   if(old.some(x=>x.id!==id&&x.name.toLowerCase()===name.toLowerCase()))throw new Response("That inventory name already exists",{status:409});
   const rowId=id||crypto.randomUUID(),active=Number(toggle(form,"active"));
   if(category){
    const serialized=Number(toggle(form,"serialized"));
    next.ispCategoryIds=next.ispCategoryIds.filter(value=>value!==rowId);
    if(toggle(form,"isp"))next.ispCategoryIds.push(rowId);
    taxonomyWrite=id?db.prepare("UPDATE inv_categories SET name=?,status=?,is_serialized=? WHERE tenant_id=? AND id=? AND changes()=1")
     .bind(name,active,serialized,tenant,rowId):db.prepare("INSERT INTO inv_categories(id,tenant_id,name,status,is_serialized) SELECT ?,?,?,?,? WHERE changes()=1")
     .bind(rowId,tenant,name,active,serialized);
   }else{
    taxonomyWrite=id?db.prepare("UPDATE inv_master_lists SET label=?,status=? WHERE tenant_id=? AND list_type='UNIT' AND id=? AND changes()=1")
     .bind(name,active,tenant,rowId):db.prepare("INSERT INTO inv_master_lists(id,tenant_id,list_type,label,status) SELECT ?,?,'UNIT',?,? WHERE changes()=1")
     .bind(rowId,tenant,name,active);
   }
 }else throw invalid("Invalid inventory settings operation");
 if(!validSettings(next))throw invalid("Invalid inventory settings or conflicting serial rules");
 const payload=JSON.stringify(next);
 const write=raw===null?db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING").bind(key(tenant),payload):
  db.prepare("UPDATE settings SET value=?,updated_at=CURRENT_TIMESTAMP WHERE key=? AND value=?").bind(payload,key(tenant),raw);
 const results=await db.batch([write,...(taxonomyWrite?[taxonomyWrite]:[]),db.prepare(`INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id,revision)
  SELECT ?,?,?,'publish','inventory_workspace_settings',?,? WHERE changes()=1`)
  .bind(crypto.randomUUID(),tenant,actor,tenant,next.revision)]);
 const [saved]=results,audit=results.at(-1)!;
 if(results.some(r=>!r.success))throw new Response("Inventory settings could not be saved",{status:503});
 if(saved.meta.changes!==1||audit.meta.changes!==1)throw conflict();
 return readInventoryWorkspaceSettings(db,tenant);
}
