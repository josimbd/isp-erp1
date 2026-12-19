import type {IndustryPreset} from '../../packages/industry-presets/validate.mjs';
import {cleanField} from './enterprise-inventory.server';

export function fixedProductField(value:FormDataEntryValue|null,places:number){
 if(typeof value!=='string'||!new RegExp(`^\\d{1,9}(?:\\.\\d{1,${places}})?$`).test(value))throw new Response('Invalid price or opening stock',{status:400});
 const [whole,decimal='']=value.split('.');
 const result=Number(whole)*10**places+Number(decimal.padEnd(places,'0'));
 if(result>1_000_000_000)throw new Response('Price or opening stock exceeds limit',{status:400});
 return result;
}

export async function importPresetProducts(db:D1Database,tenant:string,actor:number,code:string,preset:IndustryPreset,form:FormData){
 const branch=Number(form.get('branch'));
 if(!Number.isSafeInteger(branch)||branch<1||!preset.products.length)throw new Response('Select an active inventory branch',{status:400});
 const rows=preset.products.map(p=>({...p,id:crypto.randomUUID(),sku:p.key,purchase:fixedProductField(form.get(`purchase:${p.key}`),2),selling:fixedProductField(form.get(`selling:${p.key}`),2),opening:fixedProductField(form.get(`opening:${p.key}`),3)}));
 const payload=JSON.stringify(rows);
 if(new TextEncoder().encode(payload).length>80_000)throw new Response('Preset exceeds the supported import size',{status:400});
 const [created]=await db.batch([db.prepare(`INSERT INTO inv_products(id,tenant_id,industry_code,source_key,sku,name,category,unit,purchase_minor,selling_minor,opening_milli,branch_id,image_path,actor_id)
   SELECT value->>'id',?,?,value->>'key',value->>'sku',value->>'name',value->>'category',value->>'unit',value->>'purchase',value->>'selling',value->>'opening',?,value->>'image_path',?
   FROM json_each(?) WHERE 1 ON CONFLICT(tenant_id,industry_code,source_key) DO NOTHING`).bind(tenant,code,branch,actor,payload),
  db.prepare(`INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id)
    SELECT ?,?,?,'import','industry_products',? WHERE changes()>0`).bind(crypto.randomUUID(),tenant,actor,code)]);
 return {products:created.meta.changes};
}

export function parsePresetPriceSheet(raw:FormDataEntryValue|null,preset:IndustryPreset,branch:FormDataEntryValue|null){
 if(typeof raw!=='string'||raw.length>50_000)throw new Response('Invalid product import data',{status:400});
 let input:unknown;
 try{input=JSON.parse(raw);}catch{throw new Response('Invalid product import data',{status:400});}
 const keys=new Set(preset.products.map(p=>p.key));
 if(!Array.isArray(input)||!input.length||input.length>keys.size)throw new Response('Select valid preset rows',{status:400});
 const form=new FormData(),selected=new Set<string>();
 if(typeof branch==='string')form.set('branch',branch);
 for(const row of input){
  if(!Array.isArray(row)||row.length!==4||row.some(x=>typeof x!=='string')||!keys.has(row[0])||selected.has(row[0]))throw new Response('Unknown or duplicated preset key',{status:400});
  const [key,purchase,selling,opening]=row;
  selected.add(key);form.set(`purchase:${key}`,purchase);form.set(`selling:${key}`,selling);form.set(`opening:${key}`,opening);
 }
 return {preset:{...preset,products:preset.products.filter(p=>selected.has(p.key))},form};
}

export async function readPresetProducts(db:D1Database,tenant:string,code:string){
 try{
   return (await db.prepare(`SELECT p.id,p.name,p.category,p.unit,p.purchase_minor,p.selling_minor,p.image_url,p.revision,p.legacy_item_id,
      COALESCE(s.quantity,0) AS available_quantity FROM inv_products p LEFT JOIN jos_inventory_branch_stock s ON s.branch_id=p.branch_id AND s.inventory_item_id=p.legacy_item_id
      WHERE p.tenant_id=? AND p.industry_code=? ORDER BY p.name,p.id LIMIT 250`).bind(tenant,code).all<{
      id:string;name:string;category:string;unit:string;purchase_minor:number;selling_minor:number;image_url:string|null;revision:number;legacy_item_id:number;available_quantity:number;
    }>()).results;
 }catch(error){if(/no such table: inv_products\b/i.test(String(error)))return null;throw error;}
}

export async function managedPosItemIds(db:D1Database){
 try{return (await db.prepare('SELECT legacy_item_id FROM inv_products WHERE legacy_item_id IS NOT NULL').all<{
   legacy_item_id:number;
 }>()).results;}catch(error){if(/no such table: inv_products\b/i.test(String(error)))return [];throw error;}
}

export async function visiblePosProductMetadata(db:D1Database,tenant:string,codes:string[]){
 if(!codes.length)return [];
 try{return (await db.prepare(`SELECT legacy_item_id,sku,image_path,image_url,selling_minor,industry_code FROM inv_products
   WHERE tenant_id=? AND industry_code IN (SELECT value FROM json_each(?)) AND legacy_item_id IS NOT NULL`).bind(tenant,JSON.stringify(codes)).all<{
   legacy_item_id:number;sku:string|null;image_path:string|null;image_url:string|null;selling_minor:number;industry_code:string;
 }>()).results;}catch(error){if(/no such table: inv_products\b/i.test(String(error)))return [];throw error;}
}

export async function assertPosProductScope(db:D1Database,tenant:string,itemIds:number[],codes:string[]){
 try{
   const denied=await db.prepare(`SELECT 1 FROM inv_products WHERE legacy_item_id IN (SELECT value FROM json_each(?))
     AND (tenant_id<>? OR industry_code NOT IN (SELECT value FROM json_each(?))) LIMIT 1`)
     .bind(JSON.stringify(itemIds),tenant,JSON.stringify(codes)).first();
   if(denied)throw new Response('Inventory item unavailable',{status:404});
 }catch(error){if(!/no such table: inv_products\b/i.test(String(error)))throw error;}
}

async function readProductImage(file:FormDataEntryValue|null){
 if(!(file instanceof File)||file.size===0)return null;
 if(file.size>40_000)throw new Response('Use a PNG, JPEG or WebP image no larger than 40 KB',{status:413});
 const b=new Uint8Array(await file.arrayBuffer()),prefix=(bytes:number[])=>bytes.every((v,i)=>v===b[i]);
 const mime=prefix([137,80,78,71,13,10,26,10])?'image/png':prefix([255,216,255])?'image/jpeg':prefix([82,73,70,70])&&String.fromCharCode(...b.slice(8,12))==='WEBP'?'image/webp':null;
 if(!mime)throw new Response('Unsupported product image',{status:415});
 return `data:${mime};base64,${btoa(String.fromCharCode(...b))}`;
}

export async function editPresetProduct(db:D1Database,tenant:string,actor:number,code:string,form:FormData){
 const id=cleanField(form,'product',36),revision=Number(form.get('revision'));
 if(!/^[a-f0-9-]{36}$/.test(id)||!Number.isSafeInteger(revision)||revision<1)throw new Response('Invalid product or version',{status:400});
 const name=cleanField(form,'name',140),category=cleanField(form,'category',140),unit=cleanField(form,'unit',80);
 const purchase=fixedProductField(form.get('purchase'),2),selling=fixedProductField(form.get('selling'),2),image=await readProductImage(form.get('image'));
 if(image&&form.has('remove_image'))throw new Response('Choose either remove or replace image',{status:400});
 const [changed]=await db.batch([db.prepare(`UPDATE inv_products SET name=?,category=?,unit=?,purchase_minor=?,selling_minor=?,
   image_url=CASE WHEN ?=1 THEN NULL ELSE COALESCE(?,image_url) END,revision=revision+1
   WHERE tenant_id=? AND industry_code=? AND id=? AND revision=?`).bind(name,category,unit,purchase,selling,form.has('remove_image')?1:0,image,tenant,code,id,revision),
  db.prepare(`INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id)
    SELECT ?,?,?,'edit','industry_product',? WHERE changes()=1`).bind(crypto.randomUUID(),tenant,actor,id)]);
 if(changed.meta.changes!==1)throw new Response('Product changed or is unavailable',{status:409});
}