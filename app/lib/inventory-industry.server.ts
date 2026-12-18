import type {AuthEnv} from './auth.server';
import {parseIndustryPreset,validIndustryCode,blankIndustryCode,type IndustryPreset} from '../../packages/industry-presets/validate.mjs';

export async function entitledIndustryCatalog(env:AuthEnv,tenant:string,requested:string|null){
 if(env.PAYMENT_POLICY_MODE!=='central_managed'||!env.PAYMENT_POLICY_DB||env.PAYMENT_POLICY_DB===env.DB)return null;
 const db=env.PAYMENT_POLICY_DB,now=Date.now();
 try{
   const assignment=await db.prepare(`SELECT a.assigned_industry_code FROM inv_tenant_licenses a
     JOIN saas_tenants t ON t.tenant_id=a.tenant_id AND t.state='active'
     JOIN saas_licenses l ON l.tenant_id=a.tenant_id
     JOIN inv_industry_presets p ON p.code=a.assigned_industry_code AND p.active=1
     WHERE a.tenant_id=? AND l.starts_at_ms<=? AND (l.expires_at_ms IS NULL OR l.expires_at_ms>?)`).bind(tenant,now,now).first<{assigned_industry_code:string}>();
   if(!assignment)return null;
   const code=assignment.assigned_industry_code;
   if(requested!==null&&(!validIndustryCode(requested)||(code!=='ALL_ACCESS'&&code!==requested)))throw new Response(null,{status:404});
   const selected=requested??(code==='ALL_ACCESS'?null:code);
   const options=code==='ALL_ACCESS'?(await db.prepare(`SELECT p.code,p.title FROM inv_industry_presets p
     JOIN inv_tenant_licenses a ON a.tenant_id=? AND a.assigned_industry_code='ALL_ACCESS'
     JOIN inv_industry_presets entitlement ON entitlement.code=a.assigned_industry_code AND entitlement.active=1
     JOIN saas_tenants t ON t.tenant_id=a.tenant_id AND t.state='active'
     JOIN saas_licenses l ON l.tenant_id=a.tenant_id
     WHERE p.active=1 AND p.code NOT IN('ALL_ACCESS',?) AND l.starts_at_ms<=? AND (l.expires_at_ms IS NULL OR l.expires_at_ms>?)
     ORDER BY p.title LIMIT 250`).bind(tenant,blankIndustryCode,now,now).all<{code:string;title:string}>()).results:[];
   if(!selected)return {code,options,preset:null,blank:false};
   // Re-check assignment in the same query as the data projection. A stale
   // selection (including one made before reassignment) grants no access.
   const row=await db.prepare(`SELECT p.title,p.specification FROM inv_industry_presets p
     JOIN inv_tenant_licenses a ON a.tenant_id=? AND (a.assigned_industry_code=p.code OR a.assigned_industry_code='ALL_ACCESS')
     JOIN inv_industry_presets entitlement ON entitlement.code=a.assigned_industry_code AND entitlement.active=1
     JOIN saas_tenants t ON t.tenant_id=a.tenant_id AND t.state='active'
     JOIN saas_licenses l ON l.tenant_id=a.tenant_id
     WHERE p.code=? AND p.active=1 AND p.code<>'ALL_ACCESS' AND l.starts_at_ms<=? AND (l.expires_at_ms IS NULL OR l.expires_at_ms>?)`).bind(tenant,selected,now,now).first<{title:string;specification:string}>();
   if(!row)throw new Response(null,{status:404});
   const blank=selected===blankIndustryCode;
   return {code,options,preset:blank?{title:row.title,categories:[],units:[],features:[],warranties:[],products:[]}:{title:row.title,...parseIndustryPreset(row.specification)},blank};
 }catch(error){
   if(/no such table: inv_(?:industry_presets|tenant_licenses)\b/i.test(String(error)))return null;
   throw error;
 }
}

export async function hasIndustryAssignment(env:AuthEnv,tenant:string){
 if(env.PAYMENT_POLICY_MODE!=='central_managed'||!env.PAYMENT_POLICY_DB||env.PAYMENT_POLICY_DB===env.DB)return false;
 const now=Date.now();
 return Boolean(await env.PAYMENT_POLICY_DB.prepare(`SELECT 1 FROM inv_tenant_licenses a
   JOIN saas_tenants t ON t.tenant_id=a.tenant_id AND t.state='active'
   JOIN inv_industry_presets p ON p.code=a.assigned_industry_code AND p.active=1
   JOIN saas_licenses l ON l.tenant_id=a.tenant_id
   WHERE a.tenant_id=? AND l.starts_at_ms<=? AND (l.expires_at_ms IS NULL OR l.expires_at_ms>?)`).bind(tenant,now,now).first());
}

export async function posIndustryCodes(env:AuthEnv,tenant:string){
 const catalog=await entitledIndustryCatalog(env,tenant,null);
 if(!catalog||catalog.blank)return [];
 return catalog.code==='ALL_ACCESS'?catalog.options.map(row=>row.code):[catalog.code];
}

export async function importIndustryDefaults(db:D1Database,tenant:string,actor:number,code:string,preset:IndustryPreset){
 // Three set-based writes keep larger edited presets within D1 batch limits.
 // Conflict targets are tenant/name keys: do not replace user edits or revive disabled rows.
 const named=(rows:string[])=>JSON.stringify(rows.map(name=>({id:crypto.randomUUID(),name})));
 const [categories,units,warranties]=await db.batch([
  db.prepare(`INSERT INTO inv_categories(id,tenant_id,name,is_serialized,status)
    SELECT value->>'id',?,value->>'name',0,1 FROM json_each(?) WHERE 1 ON CONFLICT(tenant_id,name) DO NOTHING`)
    .bind(tenant,named(preset.categories)),
  db.prepare(`INSERT INTO inv_master_lists(id,tenant_id,list_type,label,status)
    SELECT value->>'id',?,'UNIT',value->>'name',1 FROM json_each(?) WHERE 1 ON CONFLICT(tenant_id,list_type,label) DO NOTHING`)
    .bind(tenant,named(preset.units)),
  db.prepare(`INSERT INTO inv_warranty_policies(id,tenant_id,name,duration_days,terms,status)
    SELECT value->>'id',?,value->>'name',value->>'days','',1 FROM json_each(?) WHERE 1 ON CONFLICT(tenant_id,name) DO NOTHING`)
    .bind(tenant,JSON.stringify(preset.warranties.map(row=>({...row,id:crypto.randomUUID()})))),
  db.prepare(`INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id) VALUES(?,?,?,'import','industry_defaults',?)`)
    .bind(crypto.randomUUID(),tenant,actor,code),
 ]);
 return {categories:categories.meta.changes,units:units.meta.changes,warranties:warranties.meta.changes};
}