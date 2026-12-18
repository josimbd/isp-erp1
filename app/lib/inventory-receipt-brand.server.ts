import {saveBrandImage} from "./brand-image.server";
import {cleanField} from "./enterprise-inventory.server";
import type {UiEnv} from "./ui-settings.server";

export type ReceiptBrand={primary_color:string;header_text:string;footer_text:string;logo_asset:string;revision:string};
export async function readReceiptBranding(db:D1Database,tenant:string){
 try{return await db.prepare("SELECT primary_color,header_text,footer_text,logo_asset,revision FROM inv_receipt_branding WHERE tenant_id=?").bind(tenant).first<ReceiptBrand>();}
 catch(error){if(/no such table: inv_receipt_branding\b/i.test(String(error)))return undefined;throw error;}
}

export async function saveReceiptBranding(env:UiEnv,tenant:string,actor:number,form:FormData){
 const current=await readReceiptBranding(env.DB,tenant),expected=form.get("brand_revision");
 if(current===undefined)throw new Response("Receipt branding schema unavailable",{status:503});
 if(expected!==(current?.revision??""))throw new Response("Branding changed. Reload before publishing.",{status:409});
 const color=cleanField(form,"primary_color",7,false),header=cleanField(form,"header_text",400,false,true),footer=cleanField(form,"footer_text",600,false,true);
 if(color&&!/^#[a-f0-9]{6}$/i.test(color))throw new Response("Use a six-digit hex color",{status:400});
 const file=form.get("logo"),remove=form.has("remove_logo");
 if(remove&&file instanceof File&&file.size)throw new Response("Choose either remove or replace",{status:400});
 let logo=remove?"":current?.logo_asset??"";
 if(file instanceof File&&file.size)logo=await saveBrandImage(env,file,"logo",actor);
 const revision=crypto.randomUUID();
 const write=current?env.DB.prepare("UPDATE inv_receipt_branding SET primary_color=?,header_text=?,footer_text=?,logo_asset=?,revision=? WHERE tenant_id=? AND revision=?")
   .bind(color,header,footer,logo,revision,tenant,expected)
   :env.DB.prepare("INSERT INTO inv_receipt_branding(tenant_id,primary_color,header_text,footer_text,logo_asset,revision) VALUES(?,?,?,?,?,?) ON CONFLICT(tenant_id) DO NOTHING")
   .bind(tenant,color,header,footer,logo,revision);
 const [saved]=await env.DB.batch([write,env.DB.prepare(`INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id)
    SELECT ?,?,?,'publish','receipt_brand',? WHERE changes()=1`).bind(crypto.randomUUID(),tenant,actor,tenant)]);
 if(saved.meta.changes!==1)throw new Response("Branding changed. Reload before publishing.",{status:409});
}