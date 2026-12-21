import {inventoryItemAllowed,inventorySerialRequirement,inventoryProjectionPolicy} from "./inventory-usage-policy.server";
import {inventoryGlobalAccess,inventoryProjectionFilter} from "./inventory-workspace-scope.server";
import {inventoryPolicy} from "./inventory-usage-policy.server";
import {hasPermission,type AuthEnv,type StaffSession} from "./auth.server";
import {assertPosProductScope} from "./inventory-products.server";
import {manualInventoryIndustryCode} from "./inventory-manual-product.server";
import {posIndustryCodes} from "./inventory-industry.server";
import type {InventoryWorkspaceSettings} from "./inventory-workspace-settings.server";

const invalid=(message:string,status=400)=>new Response(message,{status,headers:{"Cache-Control":"private, no-store"}});
const id=(value:unknown)=>{const n=Number(value);if(typeof value!=="string"||!/^\d+$/.test(value)||!Number.isSafeInteger(n)||n<1)throw invalid("Select a valid inventory location or product");return n;};
const text=(f:FormData,key:string,max:number)=>{const value=f.get(key);if(typeof value!=="string"||value.length>max||/[\p{Cc}\p{Cf}]/u.test(value))throw invalid("Invalid "+key);return value.trim();};
const reference=(f:FormData)=>{const ref=text(f,"ref",36);if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(ref))throw invalid("Invalid request reference");return ref;};
const quantity=(f:FormData)=>{const raw=text(f,"quantity",16);if(!/^\d{1,7}(?:\.\d{1,3})?$/.test(raw))throw invalid("Invalid quantity");const n=Math.round(Number(raw)*1000)/1000;if(n<=0||n>1_000_000)throw invalid("Invalid quantity");return n;};

/** Only reserved ERP-derived locations are reconciled. Existing legacy
 * location IDs, stock, staff grants and historical receipts are not rewritten. */
export async function syncInventoryLocations(db:D1Database,tenant:string,actor:number){
 if(!tenant||!Number.isSafeInteger(actor)||actor<1)throw invalid("Inventory administrator required",403);
 const writes=[
  db.prepare(`INSERT INTO jos_inventory_branches(name,code,parent_id,active)
    SELECT name,'erp:branch:'||id,NULL,1 FROM branches WHERE status='active' AND archived_at IS NULL
    ON CONFLICT(code) DO UPDATE SET name=excluded.name,parent_id=NULL,active=1
    WHERE jos_inventory_branches.name<>excluded.name OR jos_inventory_branches.parent_id IS NOT NULL OR jos_inventory_branches.active<>1`),
  db.prepare(`INSERT INTO jos_inventory_branches(name,code,parent_id,active)
    SELECT p.name||' · '||CASE p.pop_mode WHEN 'mac_reseller' THEN 'MAC Reseller' WHEN 'bw_reseller' THEN 'Bandwidth Reseller' WHEN 'sub_isp' THEN 'Sub ISP' ELSE 'POP' END,
     'erp:pop:'||p.id,b.id,1 FROM pops p JOIN branches r ON r.id=p.branch_id AND r.status='active' AND r.archived_at IS NULL
     JOIN jos_inventory_branches b ON b.code='erp:branch:'||r.id AND b.active=1 WHERE p.status='active' AND p.archived_at IS NULL
    ON CONFLICT(code) DO UPDATE SET name=excluded.name,parent_id=excluded.parent_id,active=1
    WHERE jos_inventory_branches.name<>excluded.name OR jos_inventory_branches.parent_id IS NOT excluded.parent_id OR jos_inventory_branches.active<>1`),
  db.prepare(`UPDATE jos_inventory_branches SET active=0 WHERE active=1 AND code LIKE 'erp:branch:%'
    AND NOT EXISTS(SELECT 1 FROM branches b WHERE 'erp:branch:'||b.id=jos_inventory_branches.code AND b.status='active' AND b.archived_at IS NULL)`),
  db.prepare(`UPDATE jos_inventory_branches SET active=0 WHERE active=1 AND code LIKE 'erp:pop:%'
    AND NOT EXISTS(SELECT 1 FROM pops p JOIN branches b ON b.id=p.branch_id AND b.status='active' AND b.archived_at IS NULL
      WHERE 'erp:pop:'||p.id=jos_inventory_branches.code AND p.status='active' AND p.archived_at IS NULL)`),
  db.prepare("INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id) VALUES(?,?,?,'sync','inventory_locations',?)").bind(crypto.randomUUID(),tenant,actor,tenant),
 ];
 const results=await db.batch(writes);
 if(results.some(r=>!r.success))throw invalid("Inventory location sync was not confirmed",503);
 return results.slice(0,4).reduce((n,r)=>n+(r.meta.changes??0),0);
}

type StockContext={env:AuthEnv;tenant:string;actor:number;policy:InventoryWorkspaceSettings};
async function selectedStock(db:D1Database,c:StockContext,f:FormData){
 const from=id(f.get("from")),item=id(f.get("item")),serial=text(f,"serial",100);
 if(c.policy.hiddenBranchIds.includes(from))throw invalid("Inventory location unavailable",404);
 const product=await db.prepare(`SELECT i.id,i.category,i.unit,p.industry_code FROM inventory_items i
  LEFT JOIN inv_products p ON p.legacy_item_id=i.id WHERE i.id=? AND (p.legacy_item_id IS NULL OR p.tenant_id=?)`).bind(item,c.tenant).first<{id:number;category:string;unit:string;industry_code:string|null}>();
 if(!product||!inventoryItemAllowed(c.policy,product))throw invalid("Inventory item unavailable",404);
 await assertPosProductScope(db,c.tenant,[item],[manualInventoryIndustryCode,...await posIndustryCodes(c.env,c.tenant).catch(()=>[])]);
 const tracked=inventorySerialRequirement(c.policy,product.category)||!!await db.prepare("SELECT 1 FROM jos_inventory_serial_units WHERE inventory_item_id=? LIMIT 1").bind(item).first();
 if((serial||tracked)&&!c.policy.flags.serialTracking)throw invalid("Serial tracking is disabled",409);
 if(tracked&&!serial)throw invalid("Select the individual serial number for this equipment");
 const unit=serial?await db.prepare("SELECT id FROM jos_inventory_serial_units WHERE inventory_item_id=? AND serial_number=?").bind(item,serial).first<{id:number}>():null;
 if(serial&&!unit)throw invalid("Serial unavailable",404);
 return {from,item,unit:unit?.id??null};
}
const sourceGuard=`EXISTS(SELECT 1 FROM jos_inventory_branches WHERE id=? AND active=1)
 AND EXISTS(SELECT 1 FROM jos_inventory_branch_stock WHERE branch_id=? AND inventory_item_id=? AND round(quantity-reserved_quantity,3)>=?)
 AND (? IS NULL OR EXISTS(SELECT 1 FROM jos_inventory_serial_units WHERE id=? AND branch_id=? AND inventory_item_id=? AND status='in_stock' AND client_id IS NULL))
 AND (? IS NOT NULL OR NOT EXISTS(SELECT 1 FROM jos_inventory_serial_units WHERE inventory_item_id=?))`;
const guardBindings=(from:number,item:number,qty:number,unit:number|null)=>[from,from,item,qty,unit,unit,from,item,unit,item];
const sourceStock=(db:D1Database,from:number,item:number,qty:number)=>db.prepare("UPDATE jos_inventory_branch_stock SET quantity=round(quantity-?,3),updated_at=CURRENT_TIMESTAMP WHERE branch_id=? AND inventory_item_id=?").bind(qty,from,item);
type Movement={reference_id:string;inventory_item_id:number;serial_unit_id:number|null;quantity_delta:number;branch_id:number};
const movement=(db:D1Database,key:string)=>db.prepare("SELECT reference_id,inventory_item_id,serial_unit_id,quantity_delta,branch_id FROM jos_inventory_stock_ledger WHERE idempotency_key=?").bind(key).first<Movement>();
function matching(m:Movement,from:number,item:number,qty:number,unit:number|null){return m.branch_id===from&&m.inventory_item_id===item&&m.quantity_delta===-qty&&m.serial_unit_id===unit;}
const same=(a:Movement|null,b:Movement|null,from:number,to:number,item:number,qty:number,unit:number|null)=>!!a&&!!b&&matching(a,from,item,qty,unit)&&b.reference_id===a.reference_id&&b.branch_id===to&&b.quantity_delta===qty&&b.inventory_item_id===item&&b.serial_unit_id===unit;

/** Immediate, explicitly confirmed transfer by a global inventory admin.
 * The initial NOT NULL guard and unique ledger keys make the D1 batch atomic
 * on insufficient/reserved stock, unavailable serial or duplicate replay. */
export async function transferInventoryStock(db:D1Database,c:StockContext,f:FormData){
 if(!c.policy.flags.inventory||!c.policy.flags.stockTransfer)throw invalid("Stock transfer disabled",404);
 if(f.get("confirm")!=="1")throw invalid("Confirm the stock transfer");
 const {from,item,unit}=await selectedStock(db,c,f),to=id(f.get("to")),qty=quantity(f),ref=reference(f);
 if(from===to||c.policy.hiddenBranchIds.includes(to)||unit!==null&&qty!==1)throw invalid("Choose different locations and one unit per serial");
 const out="inventory:transfer:"+c.tenant+":"+ref+":out",incoming="inventory:transfer:"+c.tenant+":"+ref+":in";
 const replay=async()=>same(await movement(db,out),await movement(db,incoming),from,to,item,qty,unit);
 if(await movement(db,out)){if(await replay())return false;throw invalid("Transfer reference conflict",409);}
 try{
  const result=await db.batch([
   db.prepare(`INSERT INTO jos_inventory_transfers(from_branch_id,to_branch_id,status,requested_by,approved_by,received_by,approved_at,received_at)
     VALUES(CASE WHEN ${sourceGuard} AND EXISTS(SELECT 1 FROM jos_inventory_branches WHERE id=? AND active=1) THEN ? ELSE NULL END,?,'received',?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`).bind(...guardBindings(from,item,qty,unit),to,from,to,c.actor,c.actor,c.actor),
   db.prepare("INSERT INTO jos_inventory_transfer_lines(transfer_id,inventory_item_id,serial_unit_id,quantity) VALUES(last_insert_rowid(),?,?,?)").bind(item,unit,qty),
   db.prepare(`INSERT INTO jos_inventory_stock_ledger(inventory_item_id,serial_unit_id,movement_type,quantity_delta,branch_id,reference_type,reference_id,idempotency_key,actor_id)
     VALUES(?,?,'transfer_out',-?,?,'inventory_transfer',(SELECT CAST(t.id AS TEXT) FROM jos_inventory_transfer_lines l JOIN jos_inventory_transfers t ON t.id=l.transfer_id WHERE l.id=last_insert_rowid() AND l.inventory_item_id=? AND l.serial_unit_id IS ? AND l.quantity=? AND t.from_branch_id=? AND t.to_branch_id=? AND t.requested_by=?),?,?)`).bind(item,unit,qty,from,item,unit,qty,from,to,c.actor,out,c.actor),
   db.prepare(`INSERT INTO jos_inventory_stock_ledger(inventory_item_id,serial_unit_id,movement_type,quantity_delta,branch_id,reference_type,reference_id,idempotency_key,actor_id)
     VALUES(?,?,'transfer_in',?,?,'inventory_transfer',(SELECT reference_id FROM jos_inventory_stock_ledger WHERE idempotency_key=?),?,?)`).bind(item,unit,qty,to,out,incoming,c.actor),
   sourceStock(db,from,item,qty),
   db.prepare(`INSERT INTO jos_inventory_branch_stock(branch_id,inventory_item_id,quantity) VALUES(?,?,?) ON CONFLICT(branch_id,inventory_item_id)
       DO UPDATE SET quantity=round(quantity+excluded.quantity,3),updated_at=CURRENT_TIMESTAMP`).bind(to,item,qty),
   ...(unit===null?[]:[db.prepare("UPDATE jos_inventory_serial_units SET branch_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(to,unit)]),
   db.prepare("INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id) VALUES(?,?,?,'transfer','inventory_stock',?)").bind(crypto.randomUUID(),c.tenant,c.actor,ref),
  ]);
  if(result.some(r=>!r.success)||!await replay())throw invalid("Transfer not confirmed; review inventory history before retrying",409);
  return true;
 }catch(error){if(await replay())return false;if(error instanceof Response)throw error;throw invalid("Transfer rejected. Check available stock, reserved quantity, serial and locations.",409);}
}

export async function assignInventoryDevice(db:D1Database,c:StockContext,f:FormData){
 if(!c.policy.flags.inventory||!c.policy.flags.serialTracking||!c.policy.flags.subscriberDeviceLink)throw invalid("Inventory device assignment disabled",404);
 if(f.get("confirm")!=="1")throw invalid("Confirm the device assignment");
 const {from,item,unit}=await selectedStock(db,c,f),code=text(f,"customer_code",100),ref=reference(f);
 if(!unit||!code)throw invalid("Serial number and exact Customer Code required");
 const customers=(await db.prepare("SELECT id FROM customers WHERE lower(trim(client_code))=lower(?) AND archived_at IS NULL LIMIT 2").bind(code).all<{id:number}>()).results;
 if(customers.length!==1)throw invalid("Customer code is missing or ambiguous",404);
 const customer=customers[0].id,key="inventory:assign:"+c.tenant+":"+ref;
 const replay=async()=>{const m=await movement(db,key);return !!m&&matching(m,from,item,1,unit)&&m.reference_id===String(customer);};
 if(await movement(db,key)){if(await replay())return false;throw invalid("Assignment reference conflict",409);}
 try{
  const result=await db.batch([
   db.prepare(`INSERT INTO jos_inventory_stock_ledger(inventory_item_id,serial_unit_id,movement_type,quantity_delta,branch_id,reference_type,reference_id,idempotency_key,actor_id)
     VALUES(CASE WHEN ${sourceGuard} AND EXISTS(SELECT 1 FROM customers WHERE id=? AND archived_at IS NULL) THEN ? ELSE NULL END,?,'assignment',-1,?,'inventory_client_assignment',?,?,?)`).bind(...guardBindings(from,item,1,unit),customer,item,unit,from,String(customer),key,c.actor),
   sourceStock(db,from,item,1),
   db.prepare("UPDATE jos_inventory_serial_units SET status='assigned',client_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(customer,unit),
   db.prepare("INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id) VALUES(?,?,?,'assign','inventory_device',?)").bind(crypto.randomUUID(),c.tenant,c.actor,ref),
  ]);
  if(result.some(r=>!r.success)||!await replay())throw invalid("Assignment not confirmed; review inventory history before retrying",409);
  return true;
 }catch(error){if(await replay())return false;if(error instanceof Response)throw error;throw invalid("Assignment rejected. Check available stock and serial.",409);}
}

/** Read-only client profile section, distinct from live connected network
 * devices. Never modifies customer network identities or RouterOS. */
export async function customerInventoryDevices(env:AuthEnv,staff:StaffSession,customer:number){
 if(!hasPermission(staff,"inventory.view"))return null;
 const {tenant,settings}=await inventoryPolicy(env);
 if(!settings.flags.inventory||!settings.flags.serialTracking||!settings.flags.subscriberDeviceLink)return null;
 const global=await inventoryGlobalAccess(env,staff),filter=await inventoryProjectionFilter(env,"i"),visible=inventoryProjectionPolicy(settings,tenant,!!filter.sql);
 return (await env.DB.prepare(`SELECT u.id,i.name AS product,u.serial_number,u.mac_address,u.status,u.warranty_expires_at,b.name AS location
  FROM jos_inventory_serial_units u JOIN inventory_items i ON i.id=u.inventory_item_id JOIN jos_inventory_branches b ON b.id=u.branch_id
  WHERE u.client_id=? AND u.status IN ('assigned','sold','faulty','rma','retired') AND b.id NOT IN(SELECT value FROM json_each(?))
  AND (?=1 OR EXISTS(SELECT 1 FROM jos_inventory_staff_branches sb WHERE sb.staff_id=? AND sb.branch_id=b.id))${filter.sql}${visible.sql}
  ORDER BY u.id DESC LIMIT 100`).bind(customer,JSON.stringify(settings.hiddenBranchIds),global?1:0,staff.staffId,...filter.bindings,...visible.bindings).all<{id:number;product:string;serial_number:string;mac_address:string|null;status:string;warranty_expires_at:string|null;location:string}>()).results;
}
