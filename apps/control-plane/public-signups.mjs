// Master Admin review of public website sign-up requests. Converting a request
// uses the same pending-ISP registry rows as /tenants (pending tenant,
// unverified domain, audit); it never activates, licenses or provisions.
const STATES=["new","contacted","converted","rejected"];
const PAGE=100;

export async function signupsReady(db){
 try{return !!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='site_signup_requests'").first()}catch{return false}
}

function view(rows,state,esc,suffix){
 const tabs=STATES.map(s=>'<a href="/tenants/signups?state='+s+'"'+(s===state?' aria-current="page"':"")+">"+esc(s)+"</a>").join(" · ");
 const action=(r,intent,label,extra="")=>'<form method="post" action="/tenants/signups"><input type="hidden" name="intent" value="'+intent+'"><input type="hidden" name="request_id" value="'+esc(r.request_id)+'"><input type="hidden" name="revision" value="'+esc(r.revision)+'">'+extra+"<button>"+esc(label)+"</button></form>";
 const open=r=>r.state==="new"||r.state==="contacted";
 const body=rows.map(r=>"<tr><td>"+esc(r.reference)+"<br><small>"+esc(new Date(r.created_at_ms).toISOString().slice(0,16).replace("T"," "))+" UTC</small></td><td>"+esc(r.kind)+"</td><td>"+esc(r.business_name)+"<br><small>"+esc(r.area)+"</small></td><td>"+esc(r.contact_name)+"<br>"+esc(r.phone)+"<br>"+esc(r.email)+"</td><td>"+esc(r.service_id)+(r.plan_id?" / "+esc(r.plan_id):"")+(r.client_count!=null?"<br><small>"+esc(r.client_count)+" clients</small>":"")+"</td><td>"+esc(r.note)+"</td><td>"+
  (open(r)?(r.state==="new"?action(r,"contacted","Mark contacted"):"")+
   action(r,"convert","Create pending ISP",'<label>ISP ID <input name="tenant_id" required maxlength="63" value="'+esc(r.requested_slug||"")+'"></label><label>Hostname <input name="hostname" required maxlength="253" value="'+esc(r.requested_slug&&suffix?r.requested_slug+"."+suffix:"")+'"></label><label>Display name <input name="display_name" required maxlength="120" value="'+esc(r.business_name)+'"></label>')+
   action(r,"reject","Reject")
  :esc(r.tenant_id?"ISP "+r.tenant_id:"—"))+"</td></tr>").join("");
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Website sign-ups · Master Admin</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif}body{margin:0}header{background:#153660;color:white;padding:20px}header a{color:white}main{max-width:1200px;margin:auto;padding:20px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #8791a2;padding:8px;text-align:left;vertical-align:top}form{display:grid;gap:6px;margin:4px 0}input,button{font:inherit;padding:6px}small{opacity:.75}.scroll{overflow-x:auto}</style></head><body><header><a href="/">Registry</a> · Website sign-ups</header><main><p>'+tabs+'</p><p>Converting creates a <strong>pending</strong> ISP with an unverified domain only. Configure its license and modules from the registry afterwards.</p><div class="scroll"><table><thead><tr><th>Reference</th><th>Type</th><th>Business</th><th>Contact</th><th>Product</th><th>Note</th><th>Action</th></tr></thead><tbody>'+(body||'<tr><td colspan="7">No requests.</td></tr>')+"</tbody></table></div></main></body></html>";
}

export async function publicSignups(request,env,actor,origin,{reply,readBoundedForm,esc,hostname,slug}){
 const db=env.CONTROL_DB,url=new URL(request.url);
 if(!await signupsReady(db))return reply("Website sign-ups are not installed",404);
 const suffix=typeof env.SITE_WORKSPACE_SUFFIX==="string"&&hostname(env.SITE_WORKSPACE_SUFFIX.trim().toLowerCase())?env.SITE_WORKSPACE_SUFFIX.trim().toLowerCase():"";
 if(request.method==="GET"){
  const state=STATES.includes(url.searchParams.get("state"))?url.searchParams.get("state"):"new";
  const rows=(await db.prepare("SELECT request_id,reference,kind,business_name,contact_name,phone,email,area,client_count,service_id,plan_id,requested_slug,note,state,tenant_id,revision,created_at_ms FROM site_signup_requests WHERE state=? ORDER BY created_at_ms DESC,request_id LIMIT ?").bind(state,PAGE).all()).results||[];
  return reply(view(rows,state,esc,suffix),200,{"Content-Type":"text/html; charset=utf-8"});
 }
 if(request.method!=="POST")return reply("Method not allowed",405);
 if(request.headers.get("Origin")!==origin)return reply("Forbidden",403);
 const form=await readBoundedForm(request,8192),field=k=>form.getAll(k).length===1?String(form.get(k)).trim():null;
 const intent=field("intent"),id=field("request_id"),revision=Number(field("revision"));
 if(!["contacted","reject","convert"].includes(intent)||!/^[0-9a-f-]{36}$/.test(id||"")||!Number.isSafeInteger(revision)||revision<1)return reply("Invalid request",400);
 const now=Date.now(),by="access-email:"+actor,back={Location:"/tenants/signups"};
 if(intent!=="convert"){
  const next=intent==="reject"?"rejected":"contacted",from=intent==="reject"?"('new','contacted')":"('new')";
  const r=await db.prepare("UPDATE site_signup_requests SET state=?,revision=revision+1,updated_at_ms=?,updated_by=? WHERE request_id=? AND revision=? AND state IN "+from).bind(next,now,by,id,revision).run();
  return Number(r?.meta?.changes)===1?reply("Updated",303,back):reply("Request changed or already closed; reload.",409);
 }
 const tenant=field("tenant_id"),host=(field("hostname")||"").toLowerCase(),name=field("display_name");
 if(!tenant||!slug.test(tenant)||!hostname(host)||!name||name.length>120||/[\u0000-\u001f\u007f]/.test(name))return reply("Invalid ISP ID, hostname or name",400);
 if(host===new URL(origin).hostname)return reply("Control-plane hostname reserved",409);
 const openRequest="EXISTS(SELECT 1 FROM site_signup_requests WHERE request_id=? AND revision=? AND state IN ('new','contacted'))";
 try{
  const results=await db.batch([
   db.prepare("INSERT INTO saas_tenants(tenant_id,display_name,state) SELECT ?,?,'pending' WHERE "+openRequest).bind(tenant,name,id,revision),
   db.prepare("INSERT INTO saas_domains(hostname,tenant_id,verified_at_ms) SELECT ?,?,NULL WHERE changes()=1").bind(host,tenant),
   db.prepare("UPDATE site_signup_requests SET state='converted',tenant_id=?,revision=revision+1,updated_at_ms=?,updated_by=? WHERE request_id=? AND revision=? AND state IN ('new','contacted') AND EXISTS(SELECT 1 FROM saas_domains WHERE hostname=? AND tenant_id=?)").bind(tenant,now,by,id,revision,host,tenant),
   db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) SELECT ?,?,'tenant.create_pending',? WHERE changes()=1").bind(by,tenant,crypto.randomUUID())
  ]);
  // Every statement shares the same request fence inside one transaction, so either all apply or none.
  if(Number(results[2]?.meta?.changes)!==1)return reply("Request changed or already closed; reload.",409);
  return reply("Pending ISP created",303,{Location:"/"});
 }catch{
  try{if(await db.prepare("SELECT 1 FROM saas_tenants WHERE tenant_id=? UNION ALL SELECT 1 FROM saas_domains WHERE hostname=? LIMIT 1").bind(tenant,host).first())return reply("ISP ID or hostname already registered",409)}catch{}
  return reply("Registry write unavailable; no activation performed",503);
 }
}
