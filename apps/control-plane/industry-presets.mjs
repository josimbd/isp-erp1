import starterCatalog from '../../packages/industry-presets/starter-catalog.json' with {type:'json'};
import {marketPresets,starterPresets} from '../../packages/industry-presets/starter.mjs';
import {blankIndustryCode,parseIndustryPreset,validIndustryCode} from '../../packages/industry-presets/validate.mjs';

export async function industryPresets(request,db,actor,origin,reply,readForm,escape){
 const url=new URL(request.url);
 if(request.method==='POST'){
   if(request.headers.get('Origin')!==origin)return reply('Forbidden',403);
   const form=await readForm(request,131072),intent=form.get('intent'),code=form.get('code');
   if(intent==='install'){
     const old=new Map(starterPresets(starterCatalog).map(p=>[p.code,p]));
     const next=marketPresets(starterCatalog);
     await db.batch(next.map(p=>{
       const prior=old.get(p.code);
       return prior?db.prepare(`INSERT INTO inv_industry_presets(code,title,specification) VALUES(?,?,?)
         ON CONFLICT(code) DO UPDATE SET specification=excluded.specification
         WHERE inv_industry_presets.title=? AND inv_industry_presets.specification=? AND inv_industry_presets.active=1`)
         .bind(p.code,p.title,p.specification,prior.title,prior.specification)
       :db.prepare('INSERT OR IGNORE INTO inv_industry_presets(code,title,specification) VALUES(?,?,?)').bind(p.code,p.title,p.specification);
     }));
   }else if(intent==='save'){
     const title=String(form.get('title')??'').trim();
     if(!validIndustryCode(code)||code===blankIndustryCode||code==='ALL_ACCESS'||!title||title.length>120)return reply('Invalid preset',400);
     const specification=JSON.stringify(parseIndustryPreset(form.get('specification')));
     await db.prepare(`INSERT INTO inv_industry_presets(code,title,specification,active) VALUES(?,?,?,?)
       ON CONFLICT(code) DO UPDATE SET title=excluded.title,specification=excluded.specification,active=excluded.active`)
       .bind(code,title,specification,form.get('active')==='on'?1:0).run();
   }else if(intent==='assign'){
     const tenant=form.get('tenant');
     if(!validIndustryCode(code)||typeof tenant!=='string'||!/^[-a-z0-9]{1,63}$/.test(tenant))return reply('Invalid tenant or preset',400);
     const r=await db.prepare(`INSERT INTO inv_tenant_licenses(tenant_id,assigned_industry_code,updated_by)
      SELECT t.tenant_id,p.code,? FROM saas_tenants t CROSS JOIN inv_industry_presets p WHERE t.tenant_id=? AND p.code=? AND p.active=1
      ON CONFLICT(tenant_id) DO UPDATE SET assigned_industry_code=excluded.assigned_industry_code,updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP`).bind(actor,tenant,code).run();
     if(r.meta.changes!==1)return reply('Tenant or active industry not found',404);
   }else return reply('Invalid action',400);
   return reply('Saved',303,{Location:'/tenants/industry-presets'});
 }
 if(request.method!=='GET')return reply('Method not allowed',405);
 const {results}=await db.prepare('SELECT code,title,active FROM inv_industry_presets ORDER BY code LIMIT 250').all();
 const code=url.searchParams.get('code'),p=validIndustryCode(code)?await db.prepare('SELECT * FROM inv_industry_presets WHERE code=?').bind(code).first():null;
 const options=results.filter(r=>r.active).map(r=>`<option value="${escape(r.code)}">${escape(r.title)}</option>`).join('');
 const links=results.map(r=>`<li><a href="?code=${escape(r.code)}">${escape(r.title)}</a></li>`).join('');
 return reply(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Industry presets</title><main>
 <a href="/">Tenant registry</a><h1>Industry presets</h1><form method="post"><button name="intent" value="install">Load or upgrade unedited starter presets</button></form>
 <ul>${links}</ul><form method="post"><h2>Edit preset</h2><label>Code <input name="code" value="${escape(p?.code??'')}" required></label>
 <label>Title <input name="title" value="${escape(p?.title??'')}" required></label><label>Active <input name="active" type="checkbox" ${p?.active?'checked':''}></label>
 <label>Specification <textarea name="specification" rows="16" cols="70" required>${escape(p?.specification??'')}</textarea></label><button name="intent" value="save">Save</button></form>
 <form method="post"><h2>Assign industry to tenant</h2><label>Tenant ID <input name="tenant" required></label><label>Industry <select name="code" required>${options}</select></label>
 <button name="intent" value="assign">Assign</button></form></main></html>`,200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
}