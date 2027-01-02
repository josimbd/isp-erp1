import {installationTenant} from "./installation-identity.server";
import {readTemplate,seedTemplate,validScope} from "./expired-portal-scope.server";
import {parseTemplate} from "./expired-portal";
import type {BillingPortalEnv} from "./billing-portal.server";
export const reject=(message:string,status=400):never=>{throw new Response(message,{status})};
export async function editorData(env:BillingPortalEnv,request:Request){
  const tenant=await installationTenant(env),main=await readTemplate(env.DB,tenant,"tenant");
  const scope=new URL(request.url).searchParams.get("scope")||"tenant",global=!!main?.template.overrides;
  if(scope!=="tenant"&&(!global||!await validScope(env.DB,scope)))return reject("Override unavailable",404);
  const saved=scope==="tenant"?main:await readTemplate(env.DB,tenant,scope);
  const choices:{key:string;name:string}[]=[];
  if(global){
    const [pops,resellers]=await env.DB.batch<{key:string;name:string}>([
      env.DB.prepare("SELECT 'pop:'||id AS key,name FROM pops WHERE status='active' AND archived_at IS NULL ORDER BY name"),
      env.DB.prepare("SELECT 'reseller:'||id AS key,name FROM bw_resellers WHERE status='active' ORDER BY name")
    ]);choices.push(...pops.results,...resellers.results);
  }
  const requests=await env.DB.prepare("SELECT r.id,r.kind,r.reference,r.state,c.client_code FROM expired_portal_requests r JOIN customers c ON c.id=r.customer_id WHERE r.tenant_id=? AND r.scope=? AND r.kind IN ('trx','package') AND r.state='pending' ORDER BY r.id LIMIT 100").bind(tenant,scope).all<{id:number;kind:string;reference:string;state:string;client_code:string}>();
  const network=await env.DB.prepare("SELECT guide_json FROM expired_portal_network WHERE tenant_id=?").bind(tenant).first<{guide_json:string}>();
  return {scope,global,choices,requests:requests.results,network:network?JSON.parse(network.guide_json) as Record<string,string>:null,revision:saved?.revision??0,template:saved?.template??await seedTemplate(env.DB)};
}
export async function editorWrite(env:BillingPortalEnv,request:Request,form:FormData,actor:number){
  const tenant=await installationTenant(env),scope=String(form.get("scope")||"tenant"),op=form.get("op");
  if(!await validScope(env.DB,scope))reject("Unknown scope");
  const main=await readTemplate(env.DB,tenant,"tenant");
  if(scope!=="tenant"&&!main?.template.overrides)reject("Overrides are disabled",409);
  const db=env.DB;
  let statement:D1PreparedStatement;
  if(op==="template"){
    const raw=String(form.get("template")??"");if(raw.length>70000)reject("Template too large",413);
    let payload;try{payload=JSON.parse(raw)}catch{return reject("Invalid template")}
    const t=parseTemplate(payload),revision=Number(form.get("revision"));
    if(!Number.isSafeInteger(revision)||revision<0)reject("Invalid revision");
    if(t.identity.domain&&t.identity.domain!==new URL(request.url).hostname)reject("Open Settings on the provisioned domain to publish that domain");
    for(const k of ["logo","favicon"] as const){
      const url=t.identity[k];if(url.startsWith("/ui-assets/")&&!await db.prepare("SELECT 1 FROM erp_ui_assets WHERE asset_id=? AND purpose=?").bind(url.slice("/ui-assets/".length),k).first())reject("Invalid installation asset");
    }
    const fields=[Number(t.enabled),Number(t.branding),Number(t.overrides&&scope==="tenant"),JSON.stringify({...t.identity,design:t.design}),JSON.stringify(t.blocks),JSON.stringify(t.links),actor];
    const guard="(?='tenant' OR EXISTS(SELECT 1 FROM expired_portal_templates WHERE tenant_id=? AND scope='tenant' AND overrides_enabled=1))";
    statement=revision?db.prepare("UPDATE expired_portal_templates SET enabled=?,branding_enabled=?,overrides_enabled=?,identity_json=?,expired_portal_blocks=?,portal_custom_links=?,published_by=?,revision=revision+1 WHERE tenant_id=? AND scope=? AND revision=? AND "+guard).bind(...fields,tenant,scope,revision,scope,tenant):
      db.prepare("INSERT OR IGNORE INTO expired_portal_templates(enabled,branding_enabled,overrides_enabled,identity_json,expired_portal_blocks,portal_custom_links,published_by,tenant_id,scope,revision) SELECT ?,?,?,?,?,?,?,?,?,1 WHERE "+guard).bind(...fields,tenant,scope,scope,tenant);
  }else if(op==="assign"){
    if(!main?.template.overrides||!scope.startsWith("reseller:"))reject("Select an active reseller",403);
    const code=String(form.get("client")||"").trim();
    const rows=await db.prepare("SELECT id FROM customers WHERE upper(client_code)=upper(?) AND archived_at IS NULL LIMIT 2").bind(code).all<{id:number}>();
    if(rows.results.length!==1)reject("No unique customer found",404);
    const id=rows.results[0].id,reseller=Number(scope.slice(9));
    statement=form.get("unlink")==="yes"?db.prepare("DELETE FROM expired_portal_reseller_customers WHERE tenant_id=? AND customer_id=? AND reseller_id=?").bind(tenant,id,reseller):db.prepare("INSERT INTO expired_portal_reseller_customers(tenant_id,customer_id,reseller_id) VALUES(?,?,?) ON CONFLICT(tenant_id,customer_id) DO UPDATE SET reseller_id=excluded.reseller_id").bind(tenant,id,reseller);
  }else if(op==="review"){
    statement=db.prepare("UPDATE expired_portal_requests SET state='reviewed' WHERE tenant_id=? AND scope=? AND id=? AND state='pending' AND kind IN ('package','trx')").bind(tenant,scope,Number(form.get("id")));
  }else if(op==="network"){
    const values=Object.fromEntries(["list","probe","listener","incoming","port"].map(k=>[k,String(form.get(k)||"")]));
    const ipv4=(s:string)=>s.split(".").length===4&&s.split(".").every(p=>/^(0|[1-9]\d{0,2})$/.test(p)&&Number(p)<=255);
    if(!/^[\w-]{1,64}$/.test(values.list)||!ipv4(values.probe)||!ipv4(values.listener)||[values.port,values.incoming].some(s=>!/^\d{1,5}$/.test(s)||Number(s)<1||Number(s)>65535||Number(s)===443))reject("Enter valid HTTP listener values");
    statement=db.prepare("INSERT INTO expired_portal_network VALUES(?,?) ON CONFLICT(tenant_id) DO UPDATE SET guide_json=excluded.guide_json").bind(tenant,JSON.stringify(values));
  }else return reject("Invalid operation");
  const [write]=await db.batch([statement,db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'expired.portal.update','billing',?,?,? WHERE changes()=1").bind(actor,String(op),scope,JSON.stringify({tenant}))]);
  if(write.meta.changes!==1)reject("Settings changed. Reload the current revision.",409);
  return {saved:true};
}
