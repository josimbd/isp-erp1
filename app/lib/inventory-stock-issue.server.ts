import {inventoryItemAllowed,inventoryProjectionPolicy,inventorySerialRequirement} from "./inventory-usage-policy.server";
import {inventoryProjectionFilter} from "./inventory-workspace-scope.server";
import type {AuthEnv} from "./auth.server";
import {assertPosProductScope} from "./inventory-products.server";
import {manualInventoryIndustryCode} from "./inventory-manual-product.server";
import {posIndustryCodes} from "./inventory-industry.server";
import {parseSerialList} from "./inventory-serial-list";
import type {InventoryWorkspaceSettings} from "./inventory-workspace-settings.server";

export type IssueTarget="client"|"location"|"staff";
type Context={env:AuthEnv;tenant:string;actor:number;policy:InventoryWorkspaceSettings};
const fail=(message:string,status=400)=>new Response(message,{status,headers:{"Cache-Control":"private, no-store"}});
const id=(value:unknown,message:string)=>{const n=Number(value);if(typeof value!=="string"||!/^[1-9]\d*$/.test(value)||!Number.isSafeInteger(n))throw fail(message);return n;};
const line=(f:FormData,key:string,max:number)=>{const v=f.get(key)??"";if(typeof v!=="string"||v.length>max||/[\p{Cc}\p{Cf}]/u.test(v))throw fail("Invalid "+key);return v.trim();};
const requestRef=(f:FormData)=>{const ref=line(f,"ref",36);if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(ref))throw fail("Invalid request reference");return ref;};
const milli=(f:FormData)=>{const raw=line(f,"quantity",16);if(!/^\d{1,7}(?:\.\d{1,3})?$/.test(raw))throw fail("Invalid quantity");const n=Math.round(Number(raw)*1000);if(n<1||n>1e9)throw fail("Invalid quantity");return n;};
const digestOf=async(value:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(value)))),b=>b.toString(16).padStart(2,"0")).join("");

export const stockIssueReady=async(db:D1Database)=>!!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='inventory_stock_return_post'").first();
export const issueStaff=async(db:D1Database)=>(await db.prepare("SELECT id,name FROM staff WHERE is_active=1 ORDER BY name,id LIMIT 500").all<{id:number;name:string}>()).results;

export async function findIssueClients(db:D1Database,query:string){
 const q=query.trim();
 if(q.length<2||q.length>80)return [];
 return (await db.prepare(`SELECT id,name,client_code FROM customers WHERE archived_at IS NULL
   AND (instr(lower(name),lower(?1))>0 OR instr(lower(COALESCE(client_code,'')),lower(?1))>0) ORDER BY name,id LIMIT 12`).bind(q).all<{id:number;name:string;client_code:string|null}>()).results;
}

async function target(db:D1Database,c:Context,kind:string,f:FormData,from:number){
 const missing="Select who receives the stock",value=id(f.get("target"),missing);
 const row=kind==="client"?await db.prepare("SELECT id,name||CASE WHEN COALESCE(client_code,'')<>'' THEN ' · '||client_code ELSE '' END AS name FROM customers WHERE id=? AND archived_at IS NULL").bind(value).first<{id:number;name:string}>()
  :kind==="staff"?await db.prepare("SELECT id,name FROM staff WHERE id=? AND is_active=1").bind(value).first<{id:number;name:string}>()
  :kind==="location"&&c.policy.flags.stockTransfer&&value!==from&&!c.policy.hiddenBranchIds.includes(value)
   ?await db.prepare("SELECT id,name FROM jos_inventory_branches WHERE id=? AND active=1").bind(value).first<{id:number;name:string}>():null;
 if(!row)throw fail(missing,404);
 return row;
}

/** Records one issue of a product: a serial/MAC list for tracked devices, a
 * quantity for cable, connectors and other bulk goods. Stock moves in triggers. */
export async function issueStock(db:D1Database,c:Context,f:FormData){
 if(!c.policy.flags.inventory)throw fail("Stock issue disabled",404);
 const from=id(f.get("from"),"Select the stock location"),item=id(f.get("item"),"Select a product");
 const kind=line(f,"target_kind",10),ref=requestRef(f),note=line(f,"note",200);
 if(c.policy.hiddenBranchIds.includes(from)||!await db.prepare("SELECT 1 FROM jos_inventory_branches WHERE id=? AND active=1").bind(from).first())throw fail("Inventory location unavailable",404);
 const to=await target(db,c,kind,f,from);
 const product=await db.prepare(`SELECT i.id,i.category,i.unit,p.industry_code FROM inventory_items i
  LEFT JOIN inv_products p ON p.legacy_item_id=i.id WHERE i.id=? AND (p.legacy_item_id IS NULL OR p.tenant_id=?)`).bind(item,c.tenant).first<{id:number;category:string;unit:string;industry_code:string|null}>();
 if(!product||!inventoryItemAllowed(c.policy,product))throw fail("Inventory item unavailable",404);
 await assertPosProductScope(db,c.tenant,[item],[manualInventoryIndustryCode,...await posIndustryCodes(c.env,c.tenant).catch(()=>[])]);
 const raw=f.get("serials")??"";
 if(typeof raw!=="string"||raw.length>30_000)throw fail("Invalid serial list");
 const list=parseSerialList(raw);
 if(list.error)throw fail(list.error);
 const tracked=inventorySerialRequirement(c.policy,product.category)||!!await db.prepare("SELECT 1 FROM jos_inventory_serial_units WHERE inventory_item_id=? LIMIT 1").bind(item).first();
 if(tracked&&!list.units.length)throw fail("Enter the serial number of each device");
 if(!tracked&&list.units.length)throw fail("This product is counted by quantity, not by serial");
 if(tracked&&(!c.policy.flags.serialTracking||kind==="client"&&!c.policy.flags.subscriberDeviceLink))throw fail("Serial tracking is disabled",409);
 const wanted=list.units.map(u=>u.serial);
 const units=tracked?(await db.prepare(`SELECT id,serial_number,mac_address FROM jos_inventory_serial_units WHERE inventory_item_id=? AND branch_id=?
   AND serial_number IN (SELECT value FROM json_each(?))`).bind(item,from,JSON.stringify(wanted)).all<{id:number;serial_number:string;mac_address:string|null}>()).results:[];
 const lines=tracked?list.units.map(u=>{
  const unit=units.find(row=>row.serial_number===u.serial);
  if(!unit||u.mac&&unit.mac_address!==u.mac)throw fail("Serial not found in this location: "+u.serial,404);
  return {unit:unit.id,qty:1000};
 }):[{unit:null,qty:milli(f)}];
 const digest=await digestOf([from,item,kind,to.id,note,lines]);
 const saved=()=>db.prepare("SELECT digest FROM inventory_stock_issues WHERE tenant_id=? AND ref=?").bind(c.tenant,ref).first<string>("digest");
 const earlier=await saved();
 if(earlier){if(earlier===digest)return false;throw fail("Issue reference already used",409);}
 try{
  await db.batch([
   db.prepare("INSERT INTO inventory_stock_issues(tenant_id,ref,branch_id,target_kind,target_id,target_name,note,digest,actor_id) VALUES(?,?,?,?,?,?,?,?,?)").bind(c.tenant,ref,from,kind,to.id,to.name,note,digest,c.actor),
   ...lines.map((l,i)=>db.prepare("INSERT INTO inventory_stock_issue_lines(issue_id,line_no,item_id,serial_unit_id,quantity_milli) VALUES((SELECT id FROM inventory_stock_issues WHERE tenant_id=? AND ref=?),?,?,?,?)").bind(c.tenant,ref,i+1,item,l.unit,l.qty)),
   db.prepare("INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id) VALUES(?,?,?,'issue','inventory_stock',?)").bind(crypto.randomUUID(),c.tenant,c.actor,ref),
  ]);
 }catch(error){
  if(await saved()===digest)return false;
  if(/insufficient|serial|constraint/i.test(String(error)))throw fail("Not enough available stock, or a serial is already in use. Nothing was issued.",409);
  throw error;
 }
 return true;
}

export async function returnStock(db:D1Database,c:Context,f:FormData){
 if(!c.policy.flags.inventory)throw fail("Stock issue disabled",404);
 const issue=id(f.get("issue"),"Issue unavailable"),row=id(f.get("line"),"Issue unavailable"),ref=requestRef(f),qty=milli(f);
 const source=await db.prepare("SELECT branch_id FROM inventory_stock_issues WHERE id=? AND tenant_id=? AND target_kind<>'location'").bind(issue,c.tenant).first<{branch_id:number}>();
 if(!source||c.policy.hiddenBranchIds.includes(source.branch_id))throw fail("Issue unavailable",404);
 const saved=()=>db.prepare("SELECT issue_id,line_no,quantity_milli FROM inventory_stock_returns WHERE tenant_id=? AND ref=?").bind(c.tenant,ref).first<{issue_id:number;line_no:number;quantity_milli:number}>();
 const replay=async()=>{const r=await saved();return !!r&&r.issue_id===issue&&r.line_no===row&&r.quantity_milli===qty;};
 if(await saved()){if(await replay())return false;throw fail("Return reference already used",409);}
 try{
  await db.batch([
   db.prepare("INSERT INTO inventory_stock_returns(tenant_id,ref,issue_id,line_no,quantity_milli,actor_id) VALUES(?,?,?,?,?,?)").bind(c.tenant,ref,issue,row,qty,c.actor),
   db.prepare("INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id) VALUES(?,?,?,'return','inventory_stock',?)").bind(crypto.randomUUID(),c.tenant,c.actor,ref),
  ]);
 }catch(error){
  if(await replay())return false;
  if(/return exceeds|serial|constraint/i.test(String(error)))throw fail("This stock was already returned or moved. Refresh the list.",409);
  throw error;
 }
 return true;
}

export type OpenIssue={issue_id:number;line_no:number;target_kind:IssueTarget;target_name:string;branch:string;item:string;unit:string;serial:string|null;mac:string|null;open_milli:number;issued_at:string};
/** Stock still held by a client or staff member. */
export async function openIssues(env:AuthEnv,c:Pick<Context,"tenant"|"policy">){
 const filter=await inventoryProjectionFilter(env,"i"),visible=inventoryProjectionPolicy(c.policy,c.tenant,!!filter.sql);
 return (await env.DB.prepare(`SELECT s.id AS issue_id,l.line_no,s.target_kind,s.target_name,b.name AS branch,i.name AS item,i.unit,u.serial_number AS serial,u.mac_address AS mac,
   l.quantity_milli-COALESCE((SELECT sum(r.quantity_milli) FROM inventory_stock_returns r WHERE r.issue_id=l.issue_id AND r.line_no=l.line_no),0) AS open_milli,s.issued_at
  FROM inventory_stock_issue_lines l JOIN inventory_stock_issues s ON s.id=l.issue_id JOIN inventory_items i ON i.id=l.item_id
  JOIN jos_inventory_branches b ON b.id=s.branch_id LEFT JOIN jos_inventory_serial_units u ON u.id=l.serial_unit_id
  WHERE s.tenant_id=? AND s.target_kind<>'location' AND s.branch_id NOT IN (SELECT value FROM json_each(?)) AND open_milli>0${filter.sql}${visible.sql}
  ORDER BY s.id DESC,l.line_no LIMIT 200`).bind(c.tenant,JSON.stringify(c.policy.hiddenBranchIds),...filter.bindings,...visible.bindings).all<OpenIssue>()).results;
}
