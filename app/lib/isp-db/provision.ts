/** Builds and updates an ISP's own database from the installation's database,
 * which is already migrated. Structure is copied whole. Of the data, only the
 * shipped defaults listed here are copied, never business or personal records.
 * Updates only add: nothing of an ISP's is dropped or overwritten. */
type Row=Record<string,unknown>;
type Seed={table:string;where?:string;set?:Row;refresh?:boolean};
const system="SELECT id FROM roles WHERE is_system=1";
// `refresh` tables also receive new shipped rows on later releases.
export const seeds:Seed[]=[
 {table:"roles",where:"is_system=1",refresh:true},
 {table:"permissions",refresh:true},
 {table:"role_permissions",where:"role_id IN ("+system+")",refresh:true},
 {table:"d1_migrations",refresh:true},
 {table:"config_options",where:"category IN ('billing-status','client-type','connection-type','protocol-type') AND created_at<=(SELECT min(created_at) FROM roles)"},
 {table:"finance_accounts",where:"created_by IS NULL AND branch_id IS NULL AND pop_id IS NULL AND created_at<=(SELECT min(created_at) FROM roles)"},
 {table:"notification_settings"},
 {table:"monthly_billing_settings",set:{enabled:0,updated_by:null,updated_by_name:null}},
 {table:"erp_backup_settings",set:{daily_enabled:0,weekly_enabled:0,monthly_enabled:0,recipient_email:"",updated_by:null}},
 {table:"hrm_payroll_rules",where:"is_default=1"},
 {table:"hrm_leave_policies",set:{updated_by:null}},
 {table:"hrm_device_adapters",where:"adapter_code LIKE 'generic-%'"},
 {table:"olt_vendor_profiles",refresh:true},
 {table:"network_workspace_vendors",refresh:true},
 {table:"payment_gateway_settlement_modes",set:{settlement_mode:"manual",updated_by:null}},
 {table:"erp_ui_publication",set:{revision_id:null}},
 {table:"configuration_seed_history"},
 {table:"switch_snmp_fifo_state",set:{sample_count:0}},
 {table:"reseller_wallet_installation"},
 {table:"studio_tenant",set:{revision:0}},
 {table:"studio_default",refresh:true},
 {table:"studio_item",where:"revision=0",refresh:true}
];
type Part={type:"table"|"index"|"view"|"trigger";name:string;sql:string};
const quote=(name:string)=>"\""+name.replaceAll("\"","\"\"")+"\"";
const catalogue="SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name<>'isp_meta' ORDER BY rowid";
const all=async<T=Row>(db:D1Database,sql:string,...args:unknown[])=>(await db.prepare(sql).bind(...args).all<T>()).results;

export async function stampOf(template:D1Database){
 const row=await template.prepare("SELECT count(*) n,COALESCE(max(id),0) last FROM d1_migrations").first<{n:number;last:number}>();
 return row!.n+":"+row!.last;
}
async function built(target:D1Database){
 if(!await target.prepare("SELECT 1 found FROM sqlite_master WHERE name='isp_meta'").first())return null;
 return (await target.prepare("SELECT value FROM isp_meta WHERE key='schema'").first<{value:string}>())?.value??null;
}
type Column={name:string;type:string;notnull:number;dflt_value:string|null};
/** Everything needed from the template to build or update a database, as plain
 * data, so it can also be sent to an installation in another Cloudflare account. */
export type Snapshot={stamp:string;parts:Part[];columns:Record<string,Column[]>;seeds:Record<string,Row[]>};
export async function snapshot(template:D1Database):Promise<Snapshot>{
 const stamp=await stampOf(template),parts=await all<Part>(template,catalogue),columns:Snapshot["columns"]={},found:Snapshot["seeds"]={};
 const info=await all<Column&{t:string}>(template,"SELECT m.name t,p.name,p.type,p.\"notnull\",p.dflt_value FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type='table' AND m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND m.name NOT LIKE '\\_cf\\_%' ESCAPE '\\'");
 for(const {t,...column} of info)(columns[t]??=[]).push(column);
 for(const seed of seeds)if(parts.some(part=>part.type==="table"&&part.name===seed.table))
  found[seed.table]=await all(template,"SELECT * FROM "+quote(seed.table)+(seed.where?" WHERE "+seed.where:""));
 return {stamp,parts,columns,seeds:found};
}
function rows(from:Snapshot,target:D1Database,seed:Seed){
 return (from.seeds[seed.table]??[]).map(row=>{
  const names=Object.keys(row),values=names.map(name=>seed.set&&Object.hasOwn(seed.set,name)?seed.set[name]:row[name]);
  return target.prepare("INSERT OR IGNORE INTO "+quote(seed.table)+"("+names.map(quote).join(",")+") VALUES("+names.map(()=>"?").join(",")+")").bind(...values);
 });
}
async function newColumns(from:Snapshot,target:D1Database,table:string){
 const have=new Set((await all<Column>(target,"SELECT name FROM pragma_table_info(?)",table)).map(column=>column.name));
 return (from.columns[table]??[]).filter(column=>!have.has(column.name)).map(column=>{
  // SQLite only adds a NOT NULL or computed-default column under these conditions.
  const fallback=column.dflt_value===null?null:/\(|CURRENT_/i.test(column.dflt_value)?null:column.dflt_value;
  return target.prepare("ALTER TABLE "+quote(table)+" ADD COLUMN "+quote(column.name)+" "+column.type+(fallback===null?"":(column.notnull?" NOT NULL":"")+" DEFAULT "+fallback));
 });
}
/** Whether the database still has to be built or updated to this stamp. */
export const outdated=async(target:D1Database,stamp:string)=>await built(target)!==stamp;
/** Returns true when this call created the database. Every change is one transaction. */
export async function provision(template:D1Database,target:D1Database):Promise<boolean>{
 return await outdated(target,await stampOf(template))&&apply(await snapshot(template),target);
}
export async function apply(from:Snapshot,target:D1Database):Promise<boolean>{
 const {stamp,parts}=from,current=await built(target);
 if(current===stamp)return false;
 const have=new Map((current===null?[]:await all<Part>(target,catalogue)).map(part=>[part.type+" "+part.name,part.sql]));
 const work:D1PreparedStatement[]=[target.prepare("PRAGMA defer_foreign_keys=ON"),target.prepare("CREATE TABLE IF NOT EXISTS isp_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)")];
 const create=(type:Part["type"])=>{
  for(const part of parts){
   if(part.type!==type)continue;
   const old=have.get(type+" "+part.name);
   if(old===part.sql||old!==undefined&&type==="table")continue;
   // Indexes, views and triggers hold no data, so a changed one is rebuilt.
   if(old!==undefined)work.push(target.prepare("DROP "+type.toUpperCase()+" "+quote(part.name)));
   work.push(target.prepare(part.sql));
  }
 };
 create("table");
 if(current!==null)for(const part of parts)if(part.type==="table"&&have.has("table "+part.name)&&have.get("table "+part.name)!==part.sql)work.push(...await newColumns(from,target,part.name));
 // Defaults go in before triggers exist, exactly as they stand in the template.
 for(const seed of seeds)if(current===null||seed.refresh)work.push(...rows(from,target,seed));
 create("index");create("view");create("trigger");
 work.push(target.prepare("INSERT INTO isp_meta(key,value) VALUES('schema',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(stamp));
 await target.batch(work);
 return current===null;
}
