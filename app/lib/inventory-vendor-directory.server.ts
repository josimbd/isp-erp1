import {cleanField} from "./enterprise-inventory.server";

export type InventoryVendor={id:string;name:string;phone:string;email:string;status:number;created_at:string};
export const vendorIdPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const columns="id,name,phone,email,status,created_at";
export type VendorStatusFilter="all"|"active"|"inactive";
export async function inventoryVendors(db:D1Database,tenant:string,search="",activeOnly=false,statusFilter:VendorStatusFilter="all"){
 const query=search.trim().slice(0,140);
 const pattern="%"+query.replace(/[\\%_]/g,c=>"\\"+c)+"%";
 const rows=await db.prepare(`SELECT ${columns} FROM inv_vendors WHERE tenant_id=?
   AND (?=0 OR status=1) AND (?='all' OR status=CASE ? WHEN 'active' THEN 1 ELSE 0 END)
   AND (name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\')
   ORDER BY name COLLATE NOCASE,id LIMIT 250`).bind(tenant,Number(activeOnly),statusFilter,statusFilter,pattern,pattern,pattern).all<InventoryVendor>();
 return rows.results;
}

export async function inventoryVendor(db:D1Database,tenant:string,id:string,activeOnly=false){
 if(!vendorIdPattern.test(id))return null;
 return db.prepare(`SELECT ${columns} FROM inv_vendors WHERE tenant_id=? AND id=? AND (?=0 OR status=1)`)
   .bind(tenant,id,Number(activeOnly)).first<InventoryVendor>();
}

export async function saveInventoryVendor(db:D1Database,tenant:string,actor:number,form:FormData){
 const op=form.get("intent");
 if(op==="vendor-create"){
   const name=cleanField(form,"name",140),phone=cleanField(form,"phone",40,false),email=cleanField(form,"email",254,false),status=form.get("status");
   if(!["0","1"].includes(String(status))||(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))
     throw new Response("Invalid vendor details",{status:400});
   const id=crypto.randomUUID();
   try{
     const [created]=await db.batch([
       db.prepare("INSERT INTO inv_vendors(id,tenant_id,name,phone,email,status) VALUES(?,?,?,?,?,?)")
         .bind(id,tenant,name,phone,email,Number(status)),
       db.prepare(`INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id)
         SELECT ?,?,?,'create','vendor',? WHERE changes()=1`).bind(crypto.randomUUID(),tenant,actor,id),
     ]);
     if(created.meta.changes!==1)throw new Response("Vendor could not be created",{status:409});
   }catch(error){
     if(/UNIQUE constraint failed: inv_vendors\./i.test(String(error)))throw new Response("This vendor name already exists",{status:409});
     throw error;
   }
   return "Vendor added.";
 }
 if(op!=="vendor-edit")throw new Response("Invalid vendor operation",{status:400});
 const id=cleanField(form,"vendor_id",36),name=cleanField(form,"name",140);
 const phone=cleanField(form,"phone",40,false),email=cleanField(form,"email",254,false),status=form.get("status");
 if(!vendorIdPattern.test(id)||!["0","1"].includes(String(status))||(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))
   throw new Response("Invalid vendor details",{status:400});
 const formerStatus=form.get("former_status");
 if(!["0","1"].includes(String(formerStatus)))throw new Response("Invalid vendor version",{status:400});
 try{
   const [changed]=await db.batch([
     db.prepare(`UPDATE inv_vendors SET name=?,phone=?,email=?,status=? WHERE tenant_id=? AND id=?
       AND name=? AND phone=? AND email=? AND status=?`)
       .bind(name,phone,email,Number(status),tenant,id,cleanField(form,"former_name",140),
        cleanField(form,"former_phone",40,false),cleanField(form,"former_email",254,false),Number(formerStatus)),
     db.prepare(`INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id)
       SELECT ?,?,?,'edit','vendor',? WHERE changes()=1`).bind(crypto.randomUUID(),tenant,actor,id),
   ]);
   if(changed.meta.changes!==1)throw new Response("Vendor changed or is unavailable. Refresh and try again.",{status:409});
 }catch(error){
   if(/UNIQUE constraint failed: inv_vendors\./i.test(String(error)))throw new Response("This vendor name already exists",{status:409});
   throw error;
 }
 return "Vendor updated.";
}
