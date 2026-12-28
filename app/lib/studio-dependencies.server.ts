import type {Item,Store} from "../services/zeroCodeEngine.server";

type Param=string|number;
type Query={sql:string;args:Param[]};
export const dependencyMessage=(n:number)=>"Cannot Delete: এই ফিল্ড বা মেনুতে বর্তমানে "+n+"টি তথ্য জমা আছে। এটি ডিলিট করতে হলে আগে তথ্যগুলো অন্য ফিল্ডে ট্রান্সফার করুন অথবা খালি করুন।";
export class DependencyConflict extends Error {
 readonly count:number;readonly snapshot?:string;
 constructor(count:number,snapshot?:string){
  super(dependencyMessage(count));this.count=count;this.snapshot=snapshot;
 }
}
const changed=():never=>{throw new Response("Data changed. তথ্য পরিবর্তিত হয়েছে। আবার যাচাই করুন।",{status:409});};
const present="v.type NOT IN ('null') AND (v.type<>'text' OR length(trim(v.value))>0)";
function fieldRows(tenant:string,scope:string,id:string):Query{
 return {sql:`SELECT m.record_id,m.version FROM studio_metadata m WHERE m.tenant_id=? AND m.entity=?
  AND EXISTS(SELECT 1 FROM json_each(m.metadata) v WHERE v.key=? AND ${present})`,args:[tenant,scope,id]};
}
const sources:Record<string,string>={
 customers:"SELECT id FROM customers","customers-new":"SELECT id FROM customers",
 billing:"SELECT id FROM invoices","billing-list":"SELECT id FROM invoices",
 "billing-collections":"SELECT id FROM payments","inventory-items":"SELECT id FROM inventory_items",
 active:"SELECT id FROM customers WHERE lower(status)='active'",
 collections:"SELECT id FROM payments",dues:"SELECT id FROM invoices WHERE lower(status) IN ('unpaid','partial','overdue')"
};
export function sourceQuery(key:string){
 return Object.hasOwn(sources,key)?sources[key]:undefined;
}
export async function dependencies(store:Store,row:Item,nextOptions?:string[]):Promise<Query>{
 if(row.kind==="field"){
  const q=fieldRows(store.tenant,row.scope,row.id);
  if(!nextOptions)return q;
  return {sql:q.sql+` AND EXISTS(SELECT 1 FROM json_each(m.metadata) d WHERE d.key=?
   AND NOT EXISTS(SELECT 1 FROM json_each(?) opt WHERE opt.value=d.value))`,
   args:[...q.args,row.id,JSON.stringify(nextOptions)]};
 }
 const args:Param[]=[],parts:string[]=[];
 if(row.kind==="menu"){
  parts.push("SELECT 'child:'||id AS record_id,revision AS version FROM studio_item WHERE tenant_id=? AND kind='menu' AND scope=? AND archived=0");
  args.push(store.tenant,row.id);
  if(await store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='erp_ui_record_links'").first()){
   parts.push("SELECT 'link:'||id,0 FROM erp_ui_record_links WHERE kind='menu' AND resource_key=?");
   args.push(row.id);
  }
 }
 const sql=sourceQuery((row.kind==="menu"?row.spec.route:row.spec.source)??"");
 if(sql)parts.push("SELECT 'record:'||id AS record_id,0 AS version FROM ("+sql+")");
 if(row.kind==="card"&&row.spec.type!=="builtin"&&!sql)return changed();
 return {sql:parts.join(" UNION ALL ")||"SELECT 0 AS record_id,0 AS version WHERE 0",args};
}
const stamp=(q:Query)=>"SELECT coalesce(group_concat(record_id||':'||version,','),'') FROM ("+q.sql+" ORDER BY record_id)";
async function state(db:D1Database,q:Query){
 const records=await db.prepare("SELECT count(*) AS n,("+stamp(q)+") AS ids FROM ("+q.sql+")")
  .bind(...q.args,...q.args).first<{n:number;ids:string}>();
 if(!records)throw Error("Dependency count unavailable");
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([q.args,records.ids])));
 return {count:records.n,ids:records.ids,snapshot:Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("")};
}
export async function assertEmpty(store:Store,q:Query,enableTransfer=true){
 if(!enableTransfer){
  const count=await countValues(store.db,q);
  if(count>0)throw new DependencyConflict(count);
  return;
 }
 const {count,snapshot}=await state(store.db,q);
 if(count>0)throw new DependencyConflict(count,snapshot);
}
// studio_change_check rejects a non-successor revision, rolling back the
// entire D1 batch even if a record appeared between the preview and write.
export function archiveGuard(store:Store,q:Query,row:Item,actor:number,revision:number,op:"archive"|"save"="archive"){
 return store.db.prepare(`INSERT INTO studio_change(tenant_id,revision,actor_id,operation,item_kind,item_id)
 VALUES(?,CASE WHEN EXISTS(${q.sql}) THEN -1 ELSE ? END,?,?,?,?)`)
 .bind(store.tenant,...q.args,revision,actor,op,row.kind,row.id);
}
export async function relocate(store:Store,actor:number,form:FormData){
 const {db,tenant}=store;
 const get=(k:string)=>String(form.get(k)??"");
 const source=get("id"),target=get("target"),purge=get("op")==="purge";
 const revision=Number(get("revision"));
 if(get("kind")!=="field"||!["transfer","purge"].includes(get("op"))||!source||
   !get("revision")||!Number.isSafeInteger(revision)||revision<0||get("confirm")!==source||
   (purge?target!==""||get("erase")!=="DELETE":!target||target===source))return changed();
 const defs=(await db.prepare("SELECT id,scope,spec,enabled FROM studio_item WHERE tenant_id=? AND kind='field' AND archived=0 AND id IN (?,?)")
  .bind(tenant,source,target).all<{id:string;scope:string;spec:string;enabled:number}>()).results;
 const from=defs.find(f=>f.id===source),to=defs.find(f=>f.id===target);
 if(!from)return changed();
 const type=JSON.parse(from.spec).type;
 if(!["shortText","number","date","dropdown","photo"].includes(type)||!/^[-a-zA-Z0-9_.:]+$/.test(source))return changed();
 const q=fieldRows(tenant,from.scope,source);
 const current=await state(db,q);
 if(!current.count||current.snapshot!==get("snapshot"))return changed();
 const src='$."'+source+'"',dst='$."'+target+'"';
 if(!purge){
  if(!to?.enabled||to.scope!==from.scope||!/^[-a-zA-Z0-9_.:]+$/.test(target)||JSON.parse(to.spec).type!==type)return changed();
  const incompatible=await db.prepare(`SELECT 1 FROM studio_metadata m WHERE m.tenant_id=? AND m.entity=?
    AND m.record_id IN (SELECT record_id FROM (${q.sql})) AND
    (EXISTS(SELECT 1 FROM json_each(m.metadata) v WHERE v.key=? AND ${present})
    OR (?='dropdown' AND NOT EXISTS(SELECT 1 FROM json_each(?,'$.options') o WHERE o.value=json_extract(m.metadata,?)))) LIMIT 1`)
   .bind(tenant,from.scope,...q.args,target,type,to.spec,src).first();
  if(incompatible)throw new Response("Target occupied or incompatible. গন্তব্য খালি নেই অথবা তথ্যের ধরন মেলেনি।",{status:409});
 }
 const change=purge?"json_remove(metadata,?)":"json_remove(json_set(metadata,?,json_extract(metadata,?)),?)";
 // Do not include raw data in the change log. The existing metadata trigger
 // fences stale form writes and the change trigger fences stale schema edits.
 const results=await db.batch([
  db.prepare(`INSERT INTO studio_change(tenant_id,revision,actor_id,operation,item_kind,item_id)
    VALUES(?,CASE WHEN (${stamp(q)})=? THEN ? ELSE -1 END,?,?,'field',?)`)
   .bind(tenant,...q.args,current.ids,revision+1,actor,(purge?"purge":"transfer:"+target)+":"+current.count,source),
  db.prepare("UPDATE studio_item SET revision=? WHERE tenant_id=? AND kind='field' AND id IN (?,?)")
   .bind(revision+1,tenant,source,target),
  db.prepare(`UPDATE studio_metadata SET metadata=${change},version=version+1,actor_id=?,schema_revision=?
    WHERE tenant_id=? AND entity=? AND record_id IN (SELECT record_id FROM (${q.sql}))`)
   .bind(...(purge?[src]:[dst,src,src]),actor,revision+1,tenant,from.scope,...q.args),
  db.prepare(`SELECT CASE WHEN EXISTS(${q.sql}) THEN json('rollback') ELSE 1 END`).bind(...q.args)
 ]);
 return Number(results[2].meta.changes);
}

// Legacy tables live in the single-installation database resolved by
// sidebarTenant. Do not query another installation or the control-plane DB.
import type {UiConfig,UiNavItem} from "./ui-types";
function menuFlat(rows:UiNavItem[]):UiNavItem[]{
 return rows.flatMap(n=>[n,...menuFlat(n.children)]);
}
export function removedBindings(before:UiConfig,after:UiConfig){
 const checks:Query[]=[];
 const fields=(c:UiConfig)=>c.forms.flatMap(f=>f.sections.flatMap(s=>s.fields.filter(v=>v.source==="custom").map(v=>[f.entity,v.key,v.type])));
 const keys=new Set(fields(after).map(k=>JSON.stringify(k)));
 const removed=fields(before).filter(k=>!keys.has(JSON.stringify(k)));
 const columns=(c:UiConfig)=>c.tables.flatMap(t=>t.columns.filter(v=>v.source==="custom").map(v=>[t.key,v.key]));
 const next=new Set(columns(after).map(k=>JSON.stringify(k)));
 const absent=columns(before).filter(k=>!next.has(JSON.stringify(k)));
 for(const [table,key] of absent)removed.push([table==="clients"?"customer":table,key,"column"]);
 if(removed.length)checks.push({sql:`SELECT 1 FROM erp_ui_field_values f WHERE EXISTS(
  SELECT 1 FROM json_each(?) r WHERE r.value->>0=f.entity AND r.value->>1=f.field_key)`,args:[JSON.stringify(removed)]});
 const options=(c:UiConfig)=>c.forms.flatMap(f=>f.sections.flatMap(s=>s.fields.flatMap(v=>
  (v.options??[]).map(o=>[f.entity,v.key,o.key]))));
 const retained=new Set(options(after).map(k=>JSON.stringify(k)));
 const dropped=options(before).filter(k=>!retained.has(JSON.stringify(k)));
 if(dropped.length){
  const args=[JSON.stringify(dropped)];
  checks.push({sql:`SELECT 1 FROM erp_ui_record_links l WHERE l.kind='option' AND EXISTS(
   SELECT 1 FROM json_each(?) r WHERE r.value->>0=l.entity AND r.value->>1=l.field_key AND r.value->>2=l.resource_key)`,args});
  checks.push({sql:`SELECT 1 FROM erp_ui_field_values f WHERE EXISTS(
   SELECT 1 FROM json_each(?) r,json_each(f.value_json) v
    WHERE r.value->>0=f.entity AND r.value->>1=f.field_key AND r.value->>2=v.value)`,args});
 }
 const menus=menuFlat(after.navigation.items);
 const lost=menuFlat(before.navigation.items).filter(m=>!menus.some(n=>n.key===m.key&&n.routeKey===m.routeKey));
 if(lost.length)checks.push({sql:"SELECT 1 FROM erp_ui_record_links WHERE kind='menu' AND resource_key IN (SELECT value FROM json_each(?))",args:[JSON.stringify(lost.map(m=>m.key))]});
 const removedCards=before.widgets.filter(w=>!after.widgets.some(n=>w.key===n.key&&n.sourceKey===w.sourceKey));
 for(const key of new Set([...lost.map(m=>m.routeKey),...removedCards.map(w=>w.sourceKey)])){
  const sql=sourceQuery(key??"");if(sql)checks.push({sql,args:[]});
 }
 return checks;
}
export async function checkPublication(db:D1Database,checks:Query[]){
 for(const q of checks){
  const result=await db.prepare("SELECT COUNT(*) AS n FROM ("+q.sql+")").bind(...q.args).first<{n:number}>();
  if(!result)throw Error("Dependency count unavailable");
  if(result.n)throw Response.json({error:dependencyMessage(result.n),count:result.n},{status:409,headers:{"Cache-Control":"private, no-store"}});
 }
}
// CASE is lazy in SQLite. A record arriving after the preview makes the
// entire batch fail before the first write, including any draft removal.
export function transactionChecks(db:D1Database,checks:Query[]){
 return checks.map(q=>db.prepare("SELECT CASE WHEN EXISTS("+q.sql+") THEN json('dependency conflict') ELSE 1 END").bind(...q.args));
}
export function customerValues(table:"customers"|"customer_entry_values",ids:string[]):Query{
 return {sql:`SELECT c.id FROM ${table} c WHERE EXISTS(SELECT 1 FROM json_each(c.custom_form_data) v
  WHERE v.key IN (SELECT value FROM json_each(?)) AND ${present})`,args:[JSON.stringify(ids)]};
}
export async function countValues(db:D1Database,q:Query){
 const row=await db.prepare("SELECT count(*) AS n FROM ("+q.sql+")").bind(...q.args).first<{n:number}>();
 if(!row)throw Error("Dependency count unavailable");
 return row.n;
}
