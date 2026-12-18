import {getStaffSession,hasPermission,type AuthEnv} from "./auth.server";
import {tenantSettingsAdmin} from "./master-settings-access.server";
import {cleanField,inventorySetupAccess,readInventorySetup} from "./enterprise-inventory.server";

export const crmHeaders={"Cache-Control":"private, no-store"};
export async function crmAvailable(env:AuthEnv,tenant:string){
 try{
   if(await inventorySetupAccess(env)!==tenant||!await readInventorySetup(env.DB,tenant))return false;
   await env.DB.prepare("SELECT id FROM inv_customers WHERE tenant_id=? LIMIT 1").bind(tenant).first();
   return true;
 }catch{return false;}
}

export async function crmAccess(env:AuthEnv,request:Request){
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor||!hasPermission(actor,"inventory.pos.manage")||!await tenantSettingsAdmin(env,actor))throw new Response(null,{status:actor?403:401,headers:crmHeaders});
 const tenant=await inventorySetupAccess(env);
 if(!await crmAvailable(env,tenant))throw new Response("CRM setup unavailable",{status:404,headers:crmHeaders});
 return {actor,tenant};
}

export async function lookupCrm(db:D1Database,tenant:string,query:string){
 const term=query.trim().slice(0,140);
 if(term.length<2)return [];
 const escaped="%"+term.replace(/[\\%_]/g,c=>"\\"+c)+"%";
 return (await db.prepare("SELECT id,name,phone FROM inv_customers WHERE tenant_id=? AND (name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\') ORDER BY name,id LIMIT 20")
   .bind(tenant,escaped,escaped).all<{id:string;name:string;phone:string}>()).results;
}

export async function createCrmCustomer(db:D1Database,tenant:string,actor:number,form:FormData){
 const id=crypto.randomUUID(),name=cleanField(form,"name",140),phone=cleanField(form,"phone",20),address=cleanField(form,"address",400,false),type=cleanField(form,"customer_type",60);
 if(!/^\+[1-9]\d{7,14}$/.test(phone))throw new Response("Use an international phone number, beginning with +.",{status:400});
 const consent=form.get("consent_recorded")==="on",sms=form.get("sms_consent")==="on",whatsapp=form.get("whatsapp_consent")==="on";
 if((sms||whatsapp)&&!consent)throw new Response("Customer permission must be confirmed.",{status:400});
 try{await db.batch([db.prepare(`INSERT INTO inv_customers(id,tenant_id,name,phone,address,customer_type,sms_consent,whatsapp_consent)
    VALUES(?,?,?,?,?,?,?,?)`).bind(id,tenant,name,phone,address,type,Number(sms),Number(whatsapp)),
   db.prepare("INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id) VALUES(?,?,?,'create','crm_customer',?)").bind(crypto.randomUUID(),tenant,actor,id)]);}
 catch(error){if(/UNIQUE constraint failed: inv_customers/i.test(String(error)))throw new Response("This phone number already exists.",{status:409});throw error;}
 return id;
}

export type CrmProfile={id:string;name:string;phone:string;address:string;customer_type:string;total_purchased:number;total_paid:number|null;total_due:number|null;sms_consent:number;whatsapp_consent:number};
export const crmCustomer=(db:D1Database,tenant:string,id:string)=>db.prepare(`SELECT id,name,phone,address,customer_type,total_purchased,total_paid,total_due,sms_consent,whatsapp_consent FROM inv_customers WHERE tenant_id=? AND id=?`).bind(tenant,id).first<CrmProfile>();
export async function crmHistory(db:D1Database,tenant:string,id:string,before:number){
 return (await db.prepare(`SELECT d.id AS document_id,d.issued_at,l.line_no,l.item_name,l.serial,l.mac,l.quantity_milli,l.line_minor,m.is_gift,m.warranty_name,m.warranty_expires_on
   FROM (SELECT document_id FROM inv_customer_sales WHERE tenant_id=? AND customer_id=? AND document_id<? ORDER BY document_id DESC LIMIT 20) x
   JOIN inventory_pos_documents d ON d.id=x.document_id AND d.tenant_id=? AND d.kind='sale'
   JOIN inventory_pos_lines l ON l.document_id=d.id LEFT JOIN inv_customer_sale_line_details m ON m.tenant_id=d.tenant_id AND m.document_id=d.id AND m.line_no=l.line_no
   ORDER BY d.id DESC,l.line_no`).bind(tenant,id,before,tenant)
   .all<{document_id:number;issued_at:string;line_no:number;item_name:string;serial:string|null;mac:string|null;quantity_milli:number;line_minor:number;is_gift:number|null;warranty_name:string|null;warranty_expires_on:string|null}>()).results;
}

export async function updateCrmConsent(db:D1Database,tenant:string,actor:number,id:string,sms:number,whatsapp:number){
 const [updated]=await db.batch([db.prepare("UPDATE inv_customers SET sms_consent=?,whatsapp_consent=? WHERE tenant_id=? AND id=?").bind(sms,whatsapp,tenant,id),
  db.prepare("INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id) SELECT ?,?,?,'consent','crm_customer',? WHERE changes()=1").bind(crypto.randomUUID(),tenant,actor,id)]);
 if(updated.meta.changes!==1)throw new Response(null,{status:404});
}