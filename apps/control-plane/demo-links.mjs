// The demo reads only CONTROL_DB metadata. It has no ERP binding or staff session.
const views=['clients','billing','network','attendance'];
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),v=>v.toString(16).padStart(2,'0')).join('');
const randomToken=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');
const idPattern=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const style=':root{font:16px system-ui,sans-serif;color-scheme:light dark}body{margin:0}main{max-width:1100px;margin:auto;padding:24px}nav{display:flex;gap:16px;flex-wrap:wrap}section,article{border:1px solid #8491a2;border-radius:12px;padding:20px;margin:18px 0}label{display:grid;gap:5px;margin:12px 0}input,select,button{font:inherit;padding:10px;max-width:100%;box-sizing:border-box}button{cursor:pointer}table{border-collapse:collapse;width:100%}th,td{padding:12px;border-bottom:1px solid #8491a2;text-align:left}.scroll{overflow:auto}.badge{display:inline-block;border:1px solid currentColor;border-radius:20px;padding:6px 12px}code{overflow-wrap:anywhere}a{color:inherit}';
const html=(title,body)=>'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(title)+'</title><style>'+style+'</style></head><body><main>'+body+'</main></body></html>';
function demoData(view,count){
 const records=Array.from({length:Math.min(3,count)},(_,i)=>i+1);
 if(view==='clients')return {title:'Client workspace',headers:['Subscriber','Branch / POP','Connection','Status'],rows:records.map(i=>['Demo subscriber '+i,'Demo branch / POP '+i,'Sample plan '+i,i===3?'Follow-up':'Active'])};
 if(view==='billing')return {title:'Billing preview',headers:['Sample invoice','Subscriber','State','Action'],rows:records.map(i=>['DEMO-'+String(i).padStart(3,'0'),'Demo subscriber '+i,i===2?'Due':'Paid','Preview only'])};
 if(view==='network')return {title:'Network overview',headers:['Device','Scope','Signal','Status'],rows:[['Demo OLT','Demo branch','Sample telemetry','Online'],['Demo ONU','Demo POP','−23.5 dBm (sample)','Online']]};
 return {title:'Shared attendance',headers:['Staff','Kiosk','Shift','State'],rows:[['Demo employee','Demo kiosk','09:00–17:00','Checked in'],['Demo technician','Demo kiosk','14:00–22:00','Scheduled']]};
}
export async function publicDemo(request,env,reply){
 const url=new URL(request.url),match=/^\/demo\/([a-f0-9]{64})$/.exec(url.pathname);
 if(request.method!=='GET')return reply('Method not allowed',405);
 if(!match||url.searchParams.getAll('view').length>1)return reply('Demo unavailable',404);
 const requested=url.searchParams.get('view');if(requested&&!views.includes(requested))return reply('Demo unavailable',404);
 const now=Date.now();let row;
 try{row=await env.CONTROL_DB.prepare("SELECT c.display_name,c.enabled,c.views_json,c.revision,t.state,l.expires_at_ms,lim.max_count FROM saas_demo_links l JOIN saas_demo_settings c ON c.tenant_id=l.tenant_id JOIN saas_tenants t ON t.tenant_id=l.tenant_id LEFT JOIN saas_limits lim ON lim.tenant_id=t.tenant_id AND lim.resource_key='clients' WHERE l.token_hash=? AND l.revoked_at_ms IS NULL AND l.expires_at_ms>? AND c.enabled=1 AND t.state IN('pending','active')").bind(await digest(match[1]),now).first();}catch{return reply('Demo unavailable',503)}
 if(!row)return reply('Demo unavailable',404);
 let allowed;try{allowed=JSON.parse(row.views_json)}catch{return reply('Demo unavailable',503)}
 if(!Array.isArray(allowed)||!allowed.length||allowed.some(v=>!views.includes(v)))return reply('Demo unavailable',404);
 const view=requested||allowed[0];if(!allowed.includes(view))return reply('Demo unavailable',404);
 const data=demoData(view,row.max_count??3),nav=allowed.map(v=>'<a href="?view='+v+'"'+(v===view?' aria-current="page"':'')+'>'+esc(v[0].toUpperCase()+v.slice(1))+'</a>').join('');
 return reply(html(row.display_name+' · Demo','<p class="badge">DEMO · SYNTHETIC DATA · READ ONLY</p><h1>'+esc(row.display_name)+'</h1><p>Explore the sample workspace. These records are generated for this demo; no real subscribers, bills, staff accounts or device controls are connected.</p><nav>'+nav+'</nav><section><h2>'+esc(data.title)+'</h2><div class="scroll"><table><thead><tr>'+data.headers.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+data.rows.map(r=>'<tr>'+r.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'+(data.rows.length?'':'<p>This tenant has a zero-client limit.</p>')+'</section><p>Demo expires '+esc(new Date(row.expires_at_ms).toISOString())+'.</p>'),200,{'Content-Type':'text/html; charset=utf-8','X-Robots-Tag':'noindex, nofollow, noarchive'});
}
export async function manageDemoLinks(request,env,actor,origin,demoOrigin,reply,readForm){
 const db=env.CONTROL_DB,url=new URL(request.url);
 if(!['GET','POST'].includes(request.method))return reply('Method not allowed',405);
 if(request.method==='POST'&&request.headers.get('Origin')!==origin)return reply('Forbidden',403);
 const form=request.method==='POST'?await readForm(request,8192):null;
 const tenant=form?.get('tenant_id')||url.searchParams.get('tenant_id');
 if(typeof tenant!=='string'||!idPattern.test(tenant)||form&&form.getAll('tenant_id').length!==1)return reply('Invalid tenant',400);
 const owner=await db.prepare("SELECT display_name,state FROM saas_tenants WHERE tenant_id=? AND state IN('pending','active')").bind(tenant).first();
 if(!owner)return reply('Tenant unavailable',404);
 const back='/tenants/demo-links?tenant_id='+encodeURIComponent(tenant);
 const audit=(action,id)=>db.prepare('INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) SELECT ?,?,?,? WHERE changes()=1').bind('access-email:'+actor,tenant,action,action+':'+id);
 if(form){
  const op=form.get('op'),now=Date.now();
  if(op==='configure'){
   const enabled=form.get('enabled')==='1'?1:0,revision=Number(form.get('revision')),hours=Number(form.get('max_hours')),name=String(form.get('display_name')||'').trim(),selected=form.getAll('view');
   if(!Number.isSafeInteger(revision)||revision<0||!Number.isInteger(hours)||hours<1||hours>168||!name||name.length>120||/[\u0000-\u001f\u007f<>]/.test(name)||!selected.length||selected.some(v=>!views.includes(v))||new Set(selected).size!==selected.length)return reply('Invalid demo configuration',400);
   const write=revision?db.prepare('UPDATE saas_demo_settings SET enabled=?,display_name=?,views_json=?,max_hours=?,revision=revision+1 WHERE tenant_id=? AND revision=?').bind(enabled,name,JSON.stringify(selected),hours,tenant,revision):db.prepare('INSERT OR IGNORE INTO saas_demo_settings(tenant_id,enabled,display_name,views_json,max_hours) VALUES(?,?,?,?,?)').bind(tenant,enabled,name,JSON.stringify(selected),hours);
   const auditId=crypto.randomUUID();
   const ops=[write,audit('tenant.demo.configure',auditId)];
   // Turning demo access off permanently retires previously shared links.
   // Gate revocation on this exact audit row in the same atomic batch so a
   // stale revision cannot revoke links from a concurrent accepted change.
   if(!enabled)ops.push(db.prepare("UPDATE saas_demo_links SET revoked_at_ms=MAX(?,created_at_ms) WHERE tenant_id=? AND revoked_at_ms IS NULL AND EXISTS (SELECT 1 FROM saas_control_audit WHERE tenant_id=? AND request_id=?)").bind(now,tenant,tenant,'tenant.demo.configure:'+auditId));
   const result=await db.batch(ops);
   if(result[0].meta.changes!==1)return reply('Configuration changed; reload',409);
  }else if(op==='revoke'){
   const id=String(form.get('link_id')||'');if(!/^[a-f0-9-]{36}$/.test(id))return reply('Invalid link',400);
   await db.batch([db.prepare('UPDATE saas_demo_links SET revoked_at_ms=? WHERE tenant_id=? AND link_id=? AND revoked_at_ms IS NULL').bind(now,tenant,id),audit('tenant.demo.revoke',id)]);
  }else if(op==='create'){
   if(!demoOrigin)return reply('Configure a separate HTTPS demo origin first',409);
   const hours=Number(form.get('hours')),label=String(form.get('label')||'').trim();
   if(!Number.isInteger(hours)||hours<1||hours>168||!label||label.length>100||/[\u0000-\u001f\u007f<>]/.test(label))return reply('Invalid link settings',400);
   const token=randomToken(),id=crypto.randomUUID(),end=now+hours*3600000;
   const result=await db.batch([db.prepare("INSERT INTO saas_demo_links(link_id,tenant_id,token_hash,label,created_by,created_at_ms,expires_at_ms) SELECT ?,?,?,?,?,?,? FROM saas_demo_settings c JOIN saas_tenants t ON t.tenant_id=c.tenant_id WHERE c.tenant_id=? AND c.enabled=1 AND c.max_hours>=? AND t.state IN('pending','active') AND (SELECT count(*) FROM saas_demo_links old WHERE old.tenant_id=c.tenant_id AND old.revoked_at_ms IS NULL AND old.expires_at_ms>?)<10").bind(id,tenant,await digest(token),label,actor,now,end,tenant,hours,now),audit('tenant.demo.create',id)]);
   if(result[0].meta.changes!==1)return reply('Demo disabled, expiry exceeds policy, or ten active links already exist',409);
   const link=demoOrigin+'/demo/'+token;
   return reply(html('Demo link ready','<h1>Demo link ready</h1><p>Copy this link now. Only its hash is stored; this is the only time the full link is displayed.</p><p><a rel="noreferrer" href="'+esc(link)+'">'+esc(link)+'</a></p><p>Expires '+esc(new Date(end).toISOString())+'.</p><a href="'+back+'">Manage links</a>'),200,{'Content-Type':'text/html; charset=utf-8'});
  }else return reply('Invalid action',400);
  return reply('Saved',303,{Location:back});
 }
 const config=await db.prepare('SELECT * FROM saas_demo_settings WHERE tenant_id=?').bind(tenant).first();
 const links=(await db.prepare('SELECT link_id,label,created_at_ms,expires_at_ms,revoked_at_ms FROM saas_demo_links WHERE tenant_id=? ORDER BY created_at_ms DESC LIMIT 50').bind(tenant).all()).results;
 const selected=config?JSON.parse(config.views_json):views,hidden='<input type="hidden" name="tenant_id" value="'+esc(tenant)+'">';
 const formHtml='<section><h2>Demo settings</h2><form method="post">'+hidden+'<input type="hidden" name="op" value="configure"><input type="hidden" name="revision" value="'+(config?.revision||0)+'"><label><span><input type="checkbox" name="enabled" value="1" '+(config?.enabled?'checked':'')+'> Enable synthetic read-only demos</span></label><label>Display name<input name="display_name" maxlength="120" required value="'+esc(config?.display_name||owner.display_name)+'"></label><label>Maximum link lifetime (hours)<input name="max_hours" type="number" min="1" max="168" required value="'+(config?.max_hours||24)+'"></label>'+views.map(v=>'<label><span><input type="checkbox" name="view" value="'+v+'" '+(selected.includes(v)?'checked':'')+'> '+esc(v)+'</span></label>').join('')+'<button>Save settings</button></form></section>';
 const create='<section><h2>Create demo link</h2><p>At most ten active links per tenant. Disabling demos permanently revokes every existing link for this tenant.</p><form method="post">'+hidden+'<input type="hidden" name="op" value="create"><label>Recipient label<input name="label" maxlength="100" required></label><label>Lifetime (hours)<input name="hours" type="number" min="1" max="'+(config?.max_hours||24)+'" value="1" required></label><button '+(!config?.enabled||!demoOrigin?'disabled':'')+'>Create link</button></form></section>';
 const items=links.map(l=>'<article><strong>'+esc(l.label)+'</strong><p>Expires '+esc(new Date(l.expires_at_ms).toISOString())+' · '+(l.revoked_at_ms?'Revoked':l.expires_at_ms<=Date.now()?'Expired':'Active')+'</p>'+(!l.revoked_at_ms&&l.expires_at_ms>Date.now()?'<form method="post">'+hidden+'<input type="hidden" name="op" value="revoke"><input type="hidden" name="link_id" value="'+esc(l.link_id)+'"><button>Revoke link</button></form>':'')+'</article>').join('');
 return reply(html(owner.display_name+' · Demo links','<a href="/">ISP registry</a><h1>'+esc(owner.display_name)+' · Demo links</h1><p>Tenant '+esc(tenant)+' · '+(demoOrigin?esc(demoOrigin):'Separate demo origin is not configured')+'</p>'+formHtml+create+'<section><h2>Recent links</h2>'+items+'</section>'),200,{'Content-Type':'text/html; charset=utf-8'});
}
