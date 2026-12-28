// Separate control-plane registry; caller must supply verified Master Access
// identity. This registry does not create ERP nodes or start a cache service.
const tenantPattern=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const nodePattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const modes=["erp_addon","standalone"];
const hex=bytes=>Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,"0")).join("");
export async function cacheStageDigest(secret){return hex(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(secret)));}
const key=()=> "cache_"+hex(crypto.getRandomValues(new Uint8Array(32)));
const iso=ms=>new Date(ms).toISOString();
function parseExpiry(value,now){
 if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value))return null;
 const ms=Date.parse(value);
 if(!Number.isSafeInteger(ms)||ms<=now||ms>253402300799999)return null;
 if(iso(ms)!==(value.length===20?value.slice(0,-1)+".000Z":value))return null;
 return ms;
}
const exact=(form,fields)=>[...form.keys()].length===fields.length&&fields.every(name=>form.getAll(name).length===1);
function revision(value){if(typeof value!=="string"||!/^(0|[1-9]\d{0,15})$/.test(value))return null;const n=Number(value);return Number.isSafeInteger(n)?n:null;}
const html=(body,reply,status=200)=>reply('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cache licenses</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif}main{max-width:1000px;margin:auto;padding:16px}section,article{border:1px solid GrayText;border-radius:12px;padding:16px;margin:12px 0}form{display:flex;gap:12px;align-items:end;flex-wrap:wrap}label{display:grid;gap:6px}input,select,button{font:inherit;max-width:100%;padding:8px;color:CanvasText;background:Canvas;border:1px solid GrayText;border-radius:6px}pre{overflow-wrap:anywhere;white-space:pre-wrap}small{display:block}</style><main>'+body+'</main></html>',status,{"Content-Type":"text/html; charset=utf-8"});
const modeOptions=(selected="")=>modes.map(mode=>'<option value="'+mode+'"'+(mode===selected?" selected":"")+'>'+mode+'</option>').join("");
const statusLabel=(row,now)=>row.state==="suspended"?"Suspended":row.expires_at_ms<=now?"Expired":"Active (registry only)";
const fields=(id,node,rev,esc)=>'<input type="hidden" name="tenant_id" value="'+esc(id)+'"><input type="hidden" name="node_id" value="'+esc(node)+'"><input type="hidden" name="revision" value="'+rev+'">';
async function entitled(db,id,node,mode,now){
 return Boolean(await db.prepare(`SELECT 1 FROM saas_tenants t JOIN saas_resource_assignments r
 ON r.tenant_id=t.tenant_id AND r.kind='credential_scope' AND r.resource_id=?
 JOIN saas_enterprise_controls c ON c.tenant_id=t.tenant_id AND c.control_key='feature.cache_server_module' AND c.policy='allow'
 WHERE t.tenant_id=? AND t.state='active'
 AND (?='standalone' OR (
 EXISTS(SELECT 1 FROM saas_module_grants g WHERE g.tenant_id=t.tenant_id AND g.module_key='mikrotik' AND g.enabled=1)
 AND EXISTS(SELECT 1 FROM saas_licenses l WHERE l.tenant_id=t.tenant_id AND l.starts_at_ms<=?
 AND (l.term='lifetime' OR l.expires_at_ms>?))))`).bind("cache-node."+node,id,mode,now,now).first());
}
export async function cacheLicensing(request,db,actor,origin,reply,readBoundedForm,esc){
 if(typeof actor!=="string"||!actor||new URL(request.url).origin!==origin)return reply("Forbidden",403);
 if(!["GET","POST"].includes(request.method))return reply("Method not allowed",405);
 if(request.method==="POST"&&request.headers.get("Origin")!==origin)return reply("Forbidden",403);
 const url=new URL(request.url),id=url.searchParams.get("tenant_id");
 if(!tenantPattern.test(id||"")||url.searchParams.getAll("tenant_id").length!==1||[...url.searchParams.keys()].length!==1)return reply("Invalid tenant",400);
 const tenant=await db.prepare("SELECT tenant_id,display_name,state FROM saas_tenants WHERE tenant_id=?").bind(id).first();
 if(!tenant)return reply("ISP unavailable",404);
 const back='/tenants/cache-licenses?tenant_id='+encodeURIComponent(id),now=Date.now();
 if(request.method==="GET"){
  // No key hashes or other tenant details are ever returned.
  const candidates=await db.prepare("SELECT resource_id FROM saas_resource_assignments WHERE tenant_id=? AND kind='credential_scope' AND resource_id LIKE 'cache-node.%' ORDER BY resource_id LIMIT 101").bind(id).all();
  const licenses=await db.prepare("SELECT node_id,key_id,license_mode,state,issued_at_ms,expires_at_ms,revision,updated_at_ms FROM saas_cache_licenses WHERE tenant_id=? ORDER BY node_id LIMIT 101").bind(id).all();
  const nodes=candidates.results.slice(0,100).map(x=>x.resource_id.slice("cache-node.".length)).filter(x=>nodePattern.test(x));
  const rows=licenses.results.slice(0,100);
  const grant=await db.prepare("SELECT policy FROM saas_enterprise_controls WHERE tenant_id=? AND control_key='feature.cache_server_module'").bind(id).first();
  const issueNodes=nodes.filter(node=>!rows.some(row=>row.node_id===node));
  const complete=candidates.results.length<=100&&licenses.results.length<=100;
  const ready=tenant.state==="active"&&grant?.policy==="allow";
  const dateField=(value="")=>'<label>Expiry (UTC ISO, e.g. YYYY-MM-DDTHH:mm:ssZ)<input required name="expires_at" value="'+esc(value)+'" type="text" maxlength="24"></label>';
  const issue=ready&&complete&&issueNodes.length?'<section><h2>Issue stage license</h2><form method="post">'+
   '<input type="hidden" name="tenant_id" value="'+esc(id)+'"><input type="hidden" name="revision" value="0"><label>Registered node<select required name="node_id">'+issueNodes.map(node=>'<option>'+esc(node)+'</option>').join("")+'</select></label><label>Mode<select required name="license_mode">'+modeOptions()+'</select></label>'+dateField()+'<button name="intent" value="issue">Issue stage key (shown once)</button></form></section>':'<p>New issuance requires an active ISP, explicit Cache Server allow grant, an exact registered node assignment, and a complete bounded registry listing.</p>';
  const entries=rows.map(row=>{
    const bound=nodes.includes(row.node_id);
    const canActivate=ready&&bound;
    const form=fields(id,row.node_id,row.revision,esc);
    return '<article><h3>'+esc(row.node_id)+'</h3><p>'+esc(row.license_mode)+' · '+esc(statusLabel(row,now))+' · '+(bound?'Assigned':'Assignment not present in bounded registry')+'</p><small>Key ID '+esc(row.key_id)+' · Expires '+esc(iso(row.expires_at_ms))+' · Revision '+row.revision+'</small>'+
    (row.state==="active"?'<form method="post">'+form+'<button name="intent" value="suspend">Suspend</button></form>':"")+
    (canActivate?'<form method="post">'+form+dateField(row.expires_at_ms>now?iso(row.expires_at_ms):"")+'<button name="intent" value="'+(row.state==="suspended"?"reactivate":"extend")+'">'+(row.state==="suspended"?"Reactivate":"Change expiry")+'</button></form><form method="post">'+form+'<label>Mode<select name="license_mode">'+modeOptions(row.license_mode)+'</select></label>'+dateField(row.expires_at_ms>now?iso(row.expires_at_ms):"")+'<button name="intent" value="rotate">Rotate key and activate (old key invalid)</button></form>':"")+'</article>';
  }).join("");
  return html('<a href="/">Back to ISP registry</a><h1>Cache licenses · '+esc(tenant.display_name)+'</h1><p>Tenant ID '+esc(id)+' · '+esc(tenant.state)+'</p><p>Central registry only. Activating a license does not enable traffic interception, acceleration, a standalone service, or create an ERP node. ERP add-on additionally requires an active ERP license and MikroTik entitlement. Exact resource assignment must already be separately verified and provisioned; this page does not assign resources.</p>'+(!complete?'<p>Listing truncated; issue operation is not shown.</p>':"")+issue+'<section><h2>Recorded licenses</h2>'+(entries||"<p>No licenses.</p>")+'</section>',reply);
 }
 let form;try{form=await readBoundedForm(request,4096);}catch{return reply("Invalid license form",400);}
 const intent=form.get("intent"),node=form.get("node_id"),rev=revision(form.get("revision"));
 const extra=["issue","rotate"].includes(intent)?["expires_at","license_mode"]:["extend","reactivate"].includes(intent)?["expires_at"]:intent==="suspend"?[]:null;
 if(extra===null||!exact(form,["tenant_id","node_id","revision","intent",...extra])||form.get("tenant_id")!==id||!nodePattern.test(node||"")||rev===null)return reply("Invalid license form",400);
 const row=await db.prepare("SELECT node_id,key_id,license_mode,state,issued_at_ms,expires_at_ms,revision FROM saas_cache_licenses WHERE tenant_id=? AND node_id=?").bind(id,node).first();
 if(intent==="issue"?(rev!==0||row):(rev===0||!row||row.revision!==rev))return reply("License changed or unavailable. Reload.",409);
 const mode=["issue","rotate"].includes(intent)?form.get("license_mode"):row?.license_mode;
 const expiry=intent==="suspend"?row?.expires_at_ms:parseExpiry(form.get("expires_at"),now);
 if(!modes.includes(mode)||expiry===null||expiry===undefined)return reply("Future explicit UTC expiry and valid mode required",400);
 if(intent==="suspend"&&row.state!=="active"||intent==="reactivate"&&row.state!=="suspended"||intent==="extend"&&row.state!=="active")return reply("License state changed. Reload.",409);
 if(intent!=="suspend"&&!await entitled(db,id,node,mode,now))return reply("Registered active and entitled ISP node required",403);
 const change=crypto.randomUUID();
 let raw=null,keyId=row?.key_id,write;
 if(intent==="issue"||intent==="rotate"){
  raw=key();keyId=crypto.randomUUID();
  const digest=await cacheStageDigest(raw);
  write=intent==="issue"?db.prepare("INSERT INTO saas_cache_licenses(tenant_id,node_id,key_id,stage_key_hash,license_mode,state,issued_at_ms,expires_at_ms,revision,updated_at_ms,updated_by,change_id) VALUES(?,?,?,?,?,'active',?,?,1,?,?,?)").bind(id,node,keyId,digest,mode,now,expiry,now,actor,change):
   db.prepare("UPDATE saas_cache_licenses SET key_id=?,stage_key_hash=?,license_mode=?,state='active',issued_at_ms=?,expires_at_ms=?,revision=revision+1,updated_at_ms=?,updated_by=?,change_id=? WHERE tenant_id=? AND node_id=? AND revision=?").bind(keyId,digest,mode,now,expiry,now,actor,change,id,node,rev);
 }else{
  const state=intent==="suspend"?"suspended":"active";
  write=db.prepare("UPDATE saas_cache_licenses SET state=?,expires_at_ms=?,revision=revision+1,updated_at_ms=?,updated_by=?,change_id=? WHERE tenant_id=? AND node_id=? AND revision=?").bind(state,expiry,now,actor,change,id,node,rev);
 }
 let result;try{result=await write.run();}catch{return reply("License admission changed or audit unavailable",409);}
 if(Number(result?.meta?.changes)!==1)return reply("License changed. Reload.",409);
 if(raw){
  // Never return the stored digest. Strict no-store inherited from reply.
  return html('<h1>New stage key (one-time display)</h1><p>Copy immediately to the authorized cache node. Reloading cannot retrieve it. Create a new key if it is lost; rotation invalidates the previous key.</p><p>Tenant '+esc(id)+' · Node '+esc(node)+' · '+esc(mode)+' · Expires '+esc(iso(expiry))+'</p><pre>'+esc(raw)+'</pre><small>Key ID '+esc(keyId)+'</small><a href="'+back+'">Return to licenses</a>',reply,201);
 }
 return reply("Saved",303,{Location:back});
}
