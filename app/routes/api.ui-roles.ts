import {revokeUiAccess,revokeRemovedUiGrants} from "../lib/staff-revocation.server";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {sidebarPublication,requireUi,type UiEnv} from "../lib/ui-settings.server";
import {menuNodes,type MenuAliases} from "../lib/sidebar-menu";
import {capability,defaultMenu,defaultMenuAliases} from "../lib/ui-catalog";
import type {UiConfig,UiNavItem} from "../lib/ui-types";
function resources(c:UiConfig){
 const rows:{kind:string;key:string;title:string}[]=[];function menu(items:UiNavItem[]){for(const n of items){rows.push({kind:"menu",key:n.key,title:n.label.en});menu(n.children);}}
 menu(c.navigation.items.length?c.navigation.items:defaultMenu());for(const d of c.documents)rows.push({kind:"document",key:d.kind,title:"Print "+d.kind});for(const w of c.widgets)rows.push({kind:"widget",key:w.key,title:w.label.en});for(const a of c.actions)rows.push({kind:"action",key:a.key,title:a.label.en});for(const t of c.tables)for(const col of t.columns)rows.push({kind:"column",key:t.key+"."+col.key,title:col.label.en});return rows;
}
type Right={resource_kind:string;resource_key:string;role_key:string|null};
function menuPolicyKeys(c:UiConfig,aliases:MenuAliases={}) {
 const nodes=menuNodes(c.navigation.items.length?c.navigation.items:defaultMenu());
 const active=new Map(nodes.map(n=>[n.key,n.routeKey]));
 return new Map(nodes.map(n=>[n.key, [...new Set([n.key,
   ...(n.routeKey?defaultMenuAliases[n.routeKey]||[]:[]),
   ...(n.routeKey?aliases[n.routeKey]||[]:[])])].filter(key=>!active.has(key)||active.get(key)===n.routeKey)]));
}
function canonicalRights(rights:Right[],policies:Map<string,string[]>):Right[]{
 const rows=rights.filter(r=>r.resource_kind!=="menu");
 for(const [key,keys] of policies){
   const groups=keys.map(k=>rights.filter(r=>r.resource_kind==="menu"&&r.resource_key===k)).filter(g=>g.length);
   if(!groups.length)continue;
   const allowed=groups[0].filter(r=>r.role_key&&groups.every(g=>g.some(x=>x.role_key===r.role_key)));
   for(const role of allowed.length?allowed.map(r=>r.role_key):[null])rows.push({resource_kind:"menu",resource_key:key,role_key:role});
 }
 return rows;
}
async function access(env:UiEnv,req:Request){const s=await requireUi(env,req,"ui.customize");if(!["admin","super_admin"].includes(s.role))throw new Response("Administrator required",{status:403});return s;}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as UiEnv;await access(env,request);
 const [snapshot,roles,rights]=await Promise.all([sidebarPublication(env),env.DB.prepare("SELECT role_key,role_name FROM roles WHERE role_key NOT IN ('admin','super_admin') ORDER BY role_name").all<{role_key:string;role_name:string}>(),
 env.DB.prepare("SELECT c.resource_kind,c.resource_key,r.role_key FROM erp_ui_capabilities c LEFT JOIN role_permissions rp ON rp.permission_id=c.permission_id AND rp.allowed=1 LEFT JOIN roles r ON r.id=rp.role_id WHERE c.verb IN ('view','print')").all<{resource_kind:string;resource_key:string;role_key:string|null}>()]);
 return Response.json({roles:roles.results,resources:resources(snapshot.config),rights:canonicalRights(rights.results,menuPolicyKeys(snapshot.config,snapshot.aliases))},{headers:{"Cache-Control":"no-store"}});
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as UiEnv,actor=await access(env,request),db=env.DB;
 const b=await request.json() as {op:string;key:string;name:string;kind:string;roles:string[]};
 const audit=(action:string,key:string,details:unknown)=>db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'security','ui_access',?,?)").bind(actor.staffId,action,key,JSON.stringify(details));
 if(b.op==="create"){const name=String(b.name||"").trim();if(!name||name.length>72)return new Response("Invalid role name",{status:400});const key="custom_"+crypto.randomUUID();await db.batch([db.prepare("INSERT INTO roles(role_name,role_key,is_system) VALUES(?,?,0)").bind(name,key),audit("role.create",key,name)]);return Response.json({ok:true});}
 const snapshot=await sidebarPublication(env);
 if(b.op!=="restrict"&&b.op!=="release"||!resources(snapshot.config).some(r=>r.kind===b.kind&&r.key===b.key))return new Response("Unknown published resource",{status:400});
 const verb=b.kind==="document"?"print":"view",id=capability(b.kind,b.key,verb),byId="(SELECT id FROM permissions WHERE permission_key=?)";
 const statements:D1PreparedStatement[]=[];
 if(b.op==="release")statements.push(revokeRemovedUiGrants(db,actor.staffId,[id]),db.prepare("DELETE FROM erp_ui_capabilities WHERE permission_id="+byId).bind(id),db.prepare("DELETE FROM role_permissions WHERE permission_id="+byId).bind(id));
 else{
 const known=(await db.prepare("SELECT role_key FROM roles WHERE role_key NOT IN ('admin','super_admin')").all<{role_key:string}>()).results.map(r=>r.role_key);
 if(!Array.isArray(b.roles)||b.roles.some(r=>!known.includes(r)))return new Response("Invalid role selection",{status:400});
 statements.push(revokeUiAccess(db,actor.staffId,id,b.roles));
 statements.push(db.prepare("INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES(?,'ui_resources',?,?)").bind(id,verb,b.key),db.prepare("INSERT OR IGNORE INTO erp_ui_capabilities(resource_kind,resource_key,verb,permission_id) VALUES(?,?,?,"+byId+")").bind(b.kind,b.key,verb,id),db.prepare("DELETE FROM role_permissions WHERE permission_id="+byId).bind(id));
 for(const role of new Set(b.roles))statements.push(db.prepare("INSERT INTO role_permissions(role_id,permission_id,allowed) SELECT r.id,p.id,1 FROM roles r, permissions p WHERE r.role_key=? AND p.permission_key=?").bind(role,id));}
 if(b.kind==="menu"){
   // Explicit organizer changes supersede restrictions on retired keys for this route.
   const retired=(menuPolicyKeys(snapshot.config,snapshot.aliases).get(b.key)||[]).filter(k=>k!==b.key).map(k=>capability("menu",k));
   if(retired.length){
     const ids="SELECT id FROM permissions WHERE permission_key IN (SELECT value FROM json_each(?))";
     statements.push(revokeRemovedUiGrants(db,actor.staffId,retired),db.prepare("DELETE FROM erp_ui_capabilities WHERE permission_id IN ("+ids+")").bind(JSON.stringify(retired)),
       db.prepare("DELETE FROM role_permissions WHERE permission_id IN ("+ids+")").bind(JSON.stringify(retired)));
   }
 }
 statements.push(audit("ui.access."+b.op,id,b.roles));await db.batch(statements);return Response.json({ok:true});
}
