import actions from "../../app/config/access-actions.json" with {type:"json"};
import resources from "../../app/config/access-resources.json" with {type:"json"};
import access from "../../app/config/access-capabilities.json" with {type:"json"};
import features from "../../app/config/enterprise-features.json" with {type:"json"};
const modes=["allow","default_off","default_on","locked"];
export async function enterpriseMatrix(request,db,actor,origin,reply,parse,escape){
 const id=new URL(request.url).searchParams.get("tenant_id");
 if(!id||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(id))return reply("Invalid ISP",400);
 const tenant=await db.prepare("SELECT display_name FROM saas_tenants WHERE tenant_id=?").bind(id).first();
 if(!tenant)return reply("ISP unavailable",404);
 const keys=Object.keys(features).map(k=>"feature."+k);
 const capKeys=[...Object.keys(access).map(k=>"access."+k),...actions.map(k=>"action."+k)];
 const levels=Object.keys(resources).map(k=>"level."+k);
 const valid=k=>levels.includes(k)||keys.includes(k)||capKeys.includes(k)||/^menu\.[A-Za-z0-9_.:-]{1,96}$/.test(k);
 if(request.method==="POST"){
  if(request.headers.get("Origin")!==origin)return reply("Forbidden",403);
  const f=await parse(request),key=f.get("key"),policy=f.get("policy"),rev=Number(f.get("revision"));
  if(f.get("intent")==="module"){
   const value=f.get("enabled");
   if(!key||!["0","1"].includes(value)||f.getAll("key").length!==1||f.getAll("enabled").length!==1)return reply("Invalid module choice",400);
   const write=db.prepare(`INSERT INTO saas_module_grants(tenant_id,module_key,enabled)
    SELECT t.tenant_id,c.module_key,? FROM saas_tenants t CROSS JOIN saas_module_catalog c
    WHERE t.tenant_id=? AND t.state='active' AND c.module_key=?
    ON CONFLICT(tenant_id,module_key) DO UPDATE SET enabled=excluded.enabled
    WHERE enabled<>excluded.enabled`).bind(Number(value),id,key);
   const audit=db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) SELECT ?,?,?,? WHERE changes()=1")
    .bind(actor,id,"module."+key+"."+value,crypto.randomUUID());
   const [result]=await db.batch([write,audit]);
   return result.meta.changes?new Response(null,{status:303,headers:{Location:request.url,"Cache-Control":"no-store"}}):reply("Module unavailable or already changed. Reload.",409);
  }
  if(f.get("intent")==="installation"){
   const raw=f.get("public_key"),blocked=f.get("blocked")==="on"?1:0;
   if(typeof raw!=="string"||raw.length>43||(raw&&!/^[A-Za-z0-9_-]{43}$/.test(raw))||!Number.isSafeInteger(rev)||rev<0)return reply("Invalid installation policy",400);
   if(raw){
    try{
     const bytes=Uint8Array.from(atob(raw.replaceAll("-","+").replaceAll("_","/")),v=>v.charCodeAt(0));
     await crypto.subtle.importKey("raw",bytes,"Ed25519",false,["verify"]);
    }catch{return reply("Invalid Ed25519 installation key",400);}
   }
   const write=rev===0?db.prepare("INSERT INTO saas_installation_guard(tenant_id,public_key,blocked) VALUES(?,?,?) ON CONFLICT DO NOTHING").bind(id,raw||null,blocked):
    db.prepare("UPDATE saas_installation_guard SET last_signed_ms=CASE WHEN public_key IS ? THEN last_signed_ms ELSE 0 END,public_key=?,blocked=?,revision=revision+1 WHERE tenant_id=? AND revision=?").bind(raw||null,raw||null,blocked,id,rev);
   const [r]=await db.batch([write,db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) SELECT ?,?,?,? WHERE changes()=1").bind(actor,id,blocked?"installation.suspend":"installation.guard.update",crypto.randomUUID())]);
   return r.meta.changes?new Response(null,{status:303,headers:{Location:request.url,"Cache-Control":"no-store"}}):reply("Installation policy changed. Reload.",409);
  }
  if(capKeys.includes(key)&&!["allow","locked"].includes(policy))return reply("Invalid capability",400);
  if(!valid(key)||!modes.includes(policy)||!Number.isSafeInteger(rev)||rev<0)return reply("Invalid setting",400);
  const write=rev===0?db.prepare("INSERT INTO saas_enterprise_controls(tenant_id,control_key,policy,updated_by) VALUES(?,?,?,?) ON CONFLICT DO NOTHING").bind(id,key,policy,actor):
   db.prepare("UPDATE saas_enterprise_controls SET policy=?,revision=revision+1,updated_by=? WHERE tenant_id=? AND control_key=? AND revision=?").bind(policy,actor,id,key,rev);
  const [r]=await db.batch([write,db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) SELECT ?,?,?,? WHERE changes()=1").bind(actor,id,"enterprise."+key+"."+policy,crypto.randomUUID())]);
  return r.meta.changes?new Response(null,{status:303,headers:{Location:request.url,"Cache-Control":"no-store"}}):reply("Setting changed. Reload the matrix.",409);
 }
 if(request.method!=="GET")return reply("Method not allowed",405);
 const modules=await db.prepare(`SELECT c.module_key,g.enabled FROM saas_module_catalog c
  JOIN saas_tenants t ON t.tenant_id=? AND t.state='active'
  LEFT JOIN saas_module_grants g ON g.tenant_id=t.tenant_id AND g.module_key=c.module_key ORDER BY c.module_key`).bind(id).all();
 const licenses=modules.results.length?'<h2>Licensed modules</h2>'+modules.results.map(({module_key:k,enabled})=>
  '<form method="post"><input type="hidden" name="intent" value="module"><input type="hidden" name="key" value="'+escape(k)+'"><button name="enabled" value="'+(enabled?'0':'1')+'">'+(enabled?'OFF / Hide':'ON / Show')+'</button> '+escape(k.replaceAll('_',' '))+' · '+(enabled?'Shown':'Hidden')+'</form>').join(''):'';
 const guard=await db.prepare("SELECT public_key,blocked,last_signed_ms,revision FROM saas_installation_guard WHERE tenant_id=?").bind(id).first();
 const guardForm='<h2>Installation protection</h2><form method="post"><input type="hidden" name="intent" value="installation"><input type="hidden" name="revision" value="'+(guard?.revision||0)+'"><label>Installation Ed25519 public key <input name="public_key" maxlength="43" value="'+escape(guard?.public_key||"")+'"></label><p>Pin the public key after provisioning its private counterpart on the installation. Access requires a verified domain and a signed heartbeat every 36 hours. Clearing the key disables heartbeat enforcement.</p><p>Last signed heartbeat: '+(guard?.last_signed_ms?new Date(guard.last_signed_ms).toISOString():"None")+'</p><label><input type="checkbox" name="blocked" '+(guard?.blocked?"checked":"")+'> Suspend this ISP and its scheduled work</label> <button>Save installation protection</button></form>';
 const records=await db.prepare("SELECT control_key,policy,revision FROM saas_enterprise_controls WHERE tenant_id=? ORDER BY control_key").bind(id).all();
 const byKey=new Map(records.results.map(r=>[r.control_key,r]));
 const select=policy=>'<select name="policy">'+modes.map(m=>'<option value="'+m+'"'+(m===policy?' selected':'')+'>'+m.replaceAll('_',' ')+'</option>').join('')+'</select>';
 const permissions=capKeys.map(k=>{
  const r=byKey.get(k),shown=k.startsWith("action.")?r?.policy!=="locked":r?.policy==="allow"||r?.policy==="default_on";
  return '<form method="post"><input type="hidden" name="key" value="'+escape(k)+'"><input type="hidden" name="revision" value="'+(r?.revision||0)+'"><button name="policy" value="'+(shown?'locked':'allow')+'">'+(shown?'OFF / Hide':'ON / Show')+'</button> '+escape(k.startsWith("action.")?k.slice(7).replaceAll("."," · ").replaceAll("_"," "):access[k.slice(7)])+' · '+(shown?'Shown':'Hidden')+'</form>';
 }).join('');
 const choices=[["locked","None (Hide)"],["default_off","Read"],["default_on","Write"],["allow","Full Access"]];
 const resourcesForm=levels.map(k=>{
  const r=byKey.get(k);
  return '<form method="post"><input type="hidden" name="key" value="'+escape(k)+'"><input type="hidden" name="revision" value="'+(r?.revision||0)+'"><strong>'+escape(resources[k.slice(6)].label)+'</strong> '+choices.map(([v,label])=>'<button name="policy" value="'+v+'" aria-pressed="'+((r?.policy??"allow")===v)+'">'+label+"</button>").join(" ")+"</form>";
 }).join("");
 const rows=[...new Set([...keys,...byKey.keys()])].filter(k=>!levels.includes(k)&&!capKeys.includes(k)).map(k=>{
  const r=byKey.get(k);return '<form method="post"><input type="hidden" name="key" value="'+escape(k)+'"><input type="hidden" name="revision" value="'+(r?.revision||0)+'"><label>'+escape(features[k.slice(8)]||k)+' '+select(r?.policy||"allow")+'</label> <button>Save</button></form>';
 }).join('');
 return reply('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>ISP feature matrix</title><style>body{font:16px system-ui;max-width:65ch;margin:2rem auto;padding:1rem}form{margin:1rem 0}select,button,input{padding:.4rem}</style><a href="/">ISP registry</a><h1>'+escape(tenant.display_name)+'</h1>'+licenses+'<h2>Data access and delegation</h2>'+permissions+'<details><summary>Menu, card and widget limits</summary>'+resourcesForm+'</details>'+guardForm+'<h2>Feature and menu policy</h2><p>Hard lock hides a control. Default settings apply until the ISP chooses a local override.</p>'+rows+'<form method="post"><label>Menu resource key from the ERP organizer <input required name="key" placeholder="menu.group.network"></label><input type="hidden" name="revision" value="0">'+select("allow")+' <button>Add menu policy</button></form>',200,{"Content-Type":"text/html; charset=utf-8"});
}
