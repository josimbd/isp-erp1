import type {AuthEnv,StaffSession} from './auth.server';
import {platformSettingsOwner} from './master-settings-access.server';
import {parseIndustryPreset,validIndustryCode,blankIndustryCode,type IndustryPreset} from '../../packages/industry-presets/validate.mjs';

type IndustryOption={code:string;title:string;product_count:number};
const emptyPreset=(title:string)=>({title,categories:[],units:[],features:[],warranties:[],products:[]});
const standalone=(env:AuthEnv,tenant:string)=>env.PAYMENT_POLICY_MODE==='owner_standalone'&&tenant==='owner_standalone'&&!env.PAYMENT_POLICY_TENANT_ID&&!env.PAYMENT_POLICY_DB;
const standaloneSchemaMissing=(error:unknown)=>/no such table: inv_standalone_industry_presets\b/i.test(String(error));

export async function entitledIndustryCatalog(env:AuthEnv,tenant:string,requested:string|null,actor?:StaffSession){
 if(env.PAYMENT_POLICY_MODE==='owner_standalone'){
   if(!standalone(env,tenant)||!actor||!await platformSettingsOwner(env,actor))return null;
   const db=env.DB;
   if(requested!==null&&(!validIndustryCode(requested)||requested==='ALL_ACCESS'))throw new Response(null,{status:404});
   try{
     const options=(await db.prepare("SELECT code,title,CASE WHEN json_valid(specification) THEN COALESCE(json_array_length(specification,'$.products'),0) ELSE 0 END AS product_count FROM inv_standalone_industry_presets WHERE active=1 AND code<>'ALL_ACCESS' ORDER BY title LIMIT 250").all<IndustryOption>()).results;
     if(!options.length)return null;
     if(requested===null)return {code:'ALL_ACCESS',options,preset:null,blank:false};
     const row=await db.prepare('SELECT title,specification,revision FROM inv_standalone_industry_presets WHERE code=? AND active=1').bind(requested).first<{title:string;specification:string;revision:number}>();
     if(!row)throw new Response(null,{status:404});
     const blank=requested===blankIndustryCode;
     return {code:'ALL_ACCESS',options,preset:blank?emptyPreset(row.title):{title:row.title,...parseIndustryPreset(row.specification)},blank,editRevision:blank?null:row.revision};
   }catch(error){if(standaloneSchemaMissing(error))return null;throw error;}
 }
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
   const options=code==='ALL_ACCESS'?(await db.prepare(`SELECT p.code,p.title,CASE WHEN json_valid(p.specification) THEN COALESCE(json_array_length(p.specification,'$.products'),0) ELSE 0 END AS product_count FROM inv_industry_presets p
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

export async function hasIndustryAssignment(env:AuthEnv,tenant:string,actor?:StaffSession){
 if(env.PAYMENT_POLICY_MODE==='owner_standalone')return !!await entitledIndustryCatalog(env,tenant,null,actor);
 if(env.PAYMENT_POLICY_MODE!=='central_managed'||!env.PAYMENT_POLICY_DB||env.PAYMENT_POLICY_DB===env.DB)return false;
 const now=Date.now();
 return Boolean(await env.PAYMENT_POLICY_DB.prepare(`SELECT 1 FROM inv_tenant_licenses a
   JOIN saas_tenants t ON t.tenant_id=a.tenant_id AND t.state='active'
   JOIN inv_industry_presets p ON p.code=a.assigned_industry_code AND p.active=1
   JOIN saas_licenses l ON l.tenant_id=a.tenant_id
   WHERE a.tenant_id=? AND l.starts_at_ms<=? AND (l.expires_at_ms IS NULL OR l.expires_at_ms>?)`).bind(tenant,now,now).first());
}

export async function posIndustryCodes(env:AuthEnv,tenant:string){
 // POS staff may sell products the verified owner has already imported. This
 // only returns active preset keys, not the master catalog or import rights.
 if(standalone(env,tenant)){
   try{
     const {results}=await env.DB.prepare("SELECT code FROM inv_standalone_industry_presets WHERE active=1 AND code NOT IN('ALL_ACCESS',?) ORDER BY code LIMIT 250").bind(blankIndustryCode).all<{code:string}>();
     return results.map(row=>row.code);
   }catch(error){if(standaloneSchemaMissing(error))return [];throw error;}
 }
 const catalog=await entitledIndustryCatalog(env,tenant,null);
 if(!catalog||catalog.blank)return [];
 return catalog.code==='ALL_ACCESS'?catalog.options.map(row=>row.code):[catalog.code];
}

export async function saveStandaloneIndustryPreset(env:AuthEnv,tenant:string,actor:StaffSession,code:string|null,form:FormData){
 if(!standalone(env,tenant)||!await platformSettingsOwner(env,actor))throw new Response(null,{status:403});
 if(!validIndustryCode(code)||code==='ALL_ACCESS'||code===blankIndustryCode)throw new Response(null,{status:404});
 const raw=form.get('title'),title=typeof raw==='string'?raw.trim():'',revision=Number(form.get('revision'));
 if(!title||title.length>120||/[\p{Cc}\p{Cf}]/u.test(title)||!Number.isSafeInteger(revision)||revision<1)throw new Response('Invalid title or revision',{status:400});
 let specification:string;
 try{specification=JSON.stringify(parseIndustryPreset(form.get('specification')));}catch{throw new Response('Invalid preset specification',{status:400});}
 const [updated]=await env.DB.batch([
   env.DB.prepare('UPDATE inv_standalone_industry_presets SET title=?,specification=?,revision=revision+1 WHERE code=? AND revision=? AND active=1').bind(title,specification,code,revision),
   env.DB.prepare(`INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id)
     SELECT ?,?,?,'edit','standalone_industry_preset',? WHERE changes()=1`).bind(crypto.randomUUID(),tenant,actor.staffId,code),
 ]);
 if(updated.meta.changes!==1)throw new Response('Preset changed or unavailable',{status:409});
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