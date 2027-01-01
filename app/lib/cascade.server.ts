import {revokePolicyAccess} from "./staff-revocation.server";
import {resources,allowedLevel,resourceOf,forbidden,actionLevel,actionAreas} from "./access-levels";
import actions from "../config/access-actions.json";
import catalog from "../config/access-capabilities.json";
import type {AuthEnv,StaffSession} from "./auth.server";
import {defaultRoleLevel,defaultRoleLevels} from "./default-role-access";
import {installationTenant} from "./installation-identity.server";
import {moduleAccess} from "./module-access.server";

type Scope={branch_id:number|null;pop_id:number|null};
type Identity={id:number;role:string;name:string};
type Subject=Identity&{scopes:Scope[]};
type Choice={level?:number;on:boolean;by:number;at:string;delegated:boolean;assignment:string};
type Policy=Record<string,Record<string,Choice>>;
export type Capability=keyof typeof catalog;
const keys=Object.keys(catalog) as Capability[];
const denied=():never=>{throw forbidden()};
const admin=(s:Identity)=>["admin","super_admin"].includes(s.role);
const signature=(s:Subject)=>JSON.stringify(s.scopes);
const scopeKey=(s:Scope)=>s.pop_id!==null?"pop:"+s.pop_id:"branch:"+s.branch_id;
const valid=(s:Scope)=>[s.branch_id,s.pop_id].some(n=>Number.isSafeInteger(n)&&Number(n)>0);
export function containsScope(parent:Scope[],child:Scope[]){
 return child.length>0&&child.every(c=>valid(c)&&parent.some(p=>valid(p)&&
  (p.pop_id!==null?p.pop_id===c.pop_id&&p.branch_id===c.branch_id:p.branch_id!==null&&p.branch_id===c.branch_id)));
}
const member=(id:number)=>"staff:"+id;
const roleKey=(id:number)=>"role:"+id;
const get=(policy:Policy,id:string,key:Capability)=>policy[id]?.[key];
const scopeQuery="SELECT branch_id,pop_id FROM enterprise_staff_scopes WHERE staff_id=? ORDER BY branch_id,pop_id";
async function subject(db:D1Database,id:number):Promise<Subject|null>{
 const user=await db.prepare("SELECT id,name,role FROM staff WHERE id=? AND is_active=1").bind(id).first<Identity>();
 if(!user)return null;
 const scopes=(await db.prepare(scopeQuery).bind(id).all<Scope>()).results;
 return {...user,scopes};
}
export async function cascade(env:AuthEnv,actor:StaffSession){
 const db=env.DB,tenant=await installationTenant(env),store="access.cascade.v1."+tenant;
 const [candidate,access,record]=await Promise.all([subject(db,actor.staffId),moduleAccess(env),
   db.prepare("SELECT value FROM settings WHERE key=?").bind(store).first<{value:string}>()]);
 if(!candidate)return denied();
 const me:Subject=candidate;
 const raw=record?.value??null;
 const policy:Policy=JSON.parse(raw??"{}");
 const owner=admin(me)&&!me.scopes.length&&actor.role===me.role;
 const available=keys.filter(k=>access.capabilityAllowed(k));
 const builtIn=new Map<string,string>();
 const roles=async(id:number)=>(await db.prepare("SELECT r.* FROM staff_role_assignments a JOIN roles r ON r.id=a.role_id WHERE a.staff_id=? AND r.is_active=1").bind(id).all<{id:number;role_key?:string;is_system?:number}>()).results.map(r=>{
   if(r.is_system===1&&r.role_key)builtIn.set(roleKey(r.id),r.role_key);
   return roleKey(r.id);
 });
 const capped=(person:Subject,key:Capability)=>person.scopes.every(s=>valid(s)&&get(policy,scopeKey(s),key)?.on===true&&
    (s.pop_id===null||s.branch_id===null||get(policy,"branch:"+s.branch_id,key)?.on===true));
 const direct=(person:Subject,key:Capability,assigned:string[])=>{
   if(!available.includes(key)||!capped(person,key))return false;
   const choice=get(policy,member(person.id),key);
   if(choice)return !choice.delegated&&choice.on===true&&choice.assignment===signature(person);
   return key!=="branches.delegate"&&assigned.some(r=>get(policy,r,key)?.on===true);
 };
 const assigned=owner?[]:await roles(me.id);
 const allowed=new Set<Capability>();
 const parents=new Map<number,{person:Subject;roles:string[]}>();
 for(const key of available){
   if(owner||direct(me,key,assigned)){allowed.add(key);continue;}
   const child=get(policy,member(me.id),key);
   if(!child?.on||!child.delegated||child.assignment!==signature(me)||key==="branches.delegate"||!capped(me,key))continue;
   if(!parents.has(child.by)){
     const parent=await subject(db,child.by);
     if(!parent)continue;
     parents.set(child.by,{person:parent,roles:await roles(parent.id)});
   }
   const parent=parents.get(child.by)!;
   if(containsScope(parent.person.scopes,me.scopes)&&direct(parent.person,"branches.delegate",parent.roles)&&direct(parent.person,key,parent.roles))allowed.add(key);
 }
 // Presets are ceilings on existing operational grants. They cannot create
 // entitlement to a different branch, a secret or an independent export.
 const inherited=(person:Subject,roleIds:string[],k:string)=>{
   const cap=person.scopes.map(s=>Math.min(policy[scopeKey(s)]?.[k]?.level??3,
     s.branch_id===null?3:policy["branch:"+s.branch_id]?.[k]?.level??3));
   const individual=policy[member(person.id)]?.[k];
   const direct=individual&&individual.assignment===signature(person)&&!individual.delegated?individual.level:undefined;
   return Math.min(access.level(k),direct??3,...cap,...roleIds.map(id=>policy[id]?.[k]?.level??defaultRoleLevel(builtIn.get(id)??"",k)));
 };
 for(const entry of Object.values(policy[member(me.id)]??{})){
   if(!entry.delegated||entry.level===undefined||parents.has(entry.by))continue;
   const parent=await subject(db,entry.by);
   if(parent)parents.set(parent.id,{person:parent,roles:await roles(parent.id)});
 }
 function limit(k:string):number{
  if(owner)return access.level(k);
  const max=inherited(me,assigned,k),local=policy[member(me.id)]?.[k];
  if(!local?.delegated||local.level===undefined)return max;
  const parent=parents.get(local.by);
  if(!parent||!containsScope(parent.person.scopes,me.scopes)||local.assignment!==signature(me)||
    !direct(parent.person,"branches.delegate",parent.roles))return 0;
  return Math.min(max,local.level,inherited(parent.person,parent.roles,k));
 }
 const level=(id:string)=>allowedLevel(limit,id);
 const pathLevel=(path:string)=>access.pathAllowed(path)?level(resourceOf(path)):0;
 const permission=(key:string)=>{
   if(key==="*")return true;
   if(!access.permissionAllowed("",key))return false;
   const area=key.split(".")[0];
   return limit("action."+key)>0&&(!Object.hasOwn(actionAreas,area)||pathLevel(actionAreas[area])>=actionLevel(key));
 };
 // Resolve the wildcard before serializing a managed ISP session. Otherwise
 // UI and route-level hasPermission checks could revive a revoked action.
 async function interactivePermissions(granted:string[]){
   if(!granted.includes("*"))return granted.filter(permission);
   if(env.PAYMENT_POLICY_MODE!=="central_managed")return granted;
   const records=await db.prepare("SELECT permission_key FROM permissions").all<{permission_key:string}>();
   const known=new Set([...actions,...records.results.map(p=>p.permission_key)]);
   return [...known].filter(k=>k!=="*"&&permission(k));
 }
 const cards=(id:string)=>access.has("dashboard")&&level(id)>0;
 const exportPaths:Partial<Record<Capability,string>>={"clients.export":"/customers","clients.import":"/customers/bulk-import","billing.export":"/billing/list","payments.export":"/billing/collections","payments.print":"/billing/payment-receipt","billing.print":"/billing/invoices/print","clients.bulk":"/customers","notifications.export":"/modules/sms","btrc_logs.export":"/reports/btrc-ip-log","payments.secrets":"/settings/payments"};
 for(const [k,path] of Object.entries(exportPaths))if(pathLevel(path)<3)allowed.delete(k as Capability);
 const canManage=owner||me.scopes.length>0&&allowed.has("branches.delegate");
 const tier=owner?"ISP":canManage?"Branch/POP":"Staff";
 const visible=owner?available:available.filter(k=>k!=="branches.delegate"&&allowed.has(k));
 async function editor(){
   if(!canManage)return denied();
   const targets:{id:string;label:string;levels:Record<string,number>;options:Capability[];on:Capability[]}[]=[];
   function add(id:string,label:string,options:Capability[],defaults:Record<string,number>={}){
    targets.push({id,label,levels:{...defaults,...Object.fromEntries(Object.entries(policy[id]??{}).flatMap(([k,v])=>v.level===undefined?[]:[[k,v.level]]))},options,on:options.filter(k=>get(policy,id,k)?.on)});
   }
   if(owner){
    const [branches,pops,groups]=await Promise.all([
     db.prepare("SELECT id,name FROM branches ORDER BY name").all<{id:number;name:string}>(),
     db.prepare("SELECT id,name,branch_id FROM pops WHERE status='active' ORDER BY name").all<{id:number;name:string;branch_id:number|null}>(),
     db.prepare("SELECT * FROM roles WHERE is_active=1 AND role_key NOT IN ('admin','super_admin') ORDER BY role_name").all<{id:number;role_name:string;role_key?:string;is_system?:number}>()]);
    if(access.has("branches")){
     for(const b of branches.results)add("branch:"+b.id,"Branch · "+b.name,visible);
     for(const p of pops.results)add("pop:"+p.id,"POP · "+p.name,visible.filter(k=>p.branch_id===null||get(policy,"branch:"+p.branch_id,k)?.on));
    }
    for(const r of groups.results)add(roleKey(r.id),"Role · "+r.role_name,visible.filter(k=>k!=="branches.delegate"),r.is_system===1&&r.role_key?defaultRoleLevels(r.role_key):{});
   }
   const staff=(await db.prepare("SELECT id,name,role FROM staff WHERE is_active=1 ORDER BY name").all<Identity>()).results;
   const scopes=(await db.prepare("SELECT staff_id,branch_id,pop_id FROM enterprise_staff_scopes ORDER BY branch_id,pop_id").all<Scope&{staff_id:number}>()).results;
   for(const user of staff){
    const person={...user,scopes:scopes.filter(r=>r.staff_id===user.id).map(({branch_id,pop_id})=>({branch_id,pop_id}))};
    if(user.id===me.id||admin(user)&&!person.scopes.length)continue;
    if(!owner&&(admin(user)||!containsScope(me.scopes,person.scopes)||get(policy,member(user.id),"branches.delegate")?.on))continue;
    const options=visible.filter(k=>(k!=="branches.delegate"||person.scopes.length>0)&&capped(person,k));
    add(member(user.id),user.name+" · "+user.role,options);
   }
   const pages=Object.entries(resources).flatMap(([key,r])=>{
    const max=level(key);
    if(!max||(r.path?!access.pathAllowed(r.path):!access.has("dashboard")))return [];
    return [{key,label:r.label,path:r.path,parent:r.parent,max}];
   });
   const records=await db.prepare("SELECT permission_key,module,action FROM permissions ORDER BY module,action").all<{permission_key:string;module:string;action:string}>();
   const actions=records.results.filter(p=>access.permissionAllowed(p.module,p.permission_key)&&
    (owner||actor.permissions.includes(p.permission_key)&&permission(p.permission_key))).map(p=>({key:"action."+p.permission_key,label:p.action,module:p.module}));
   return {actions,pages,targets,labels:Object.fromEntries(visible.map(k=>[k,catalog[k]])),tier};
 }
 async function save(id:string,key:Capability|string,on:boolean,levelValue?:number){
   const isLevel=levelValue!==undefined;
   if(isLevel){
    if(!Number.isInteger(levelValue)||levelValue<0||!canManage)return denied();
    const data=await editor();
    if(!data.targets.some(t=>t.id===id))return denied();
    if(key.startsWith("action.")){
      if(![0,3].includes(levelValue)||!data.actions.some(p=>p.key===key))return denied();
    }else if(!data.pages.some(p=>p.key===key&&p.max>=levelValue))return denied();
   }else{
   if(typeof on!=="boolean"||!canManage||!visible.includes(key as Capability))return denied();
   if(!(await editor()).targets.some(t=>t.id===id&&t.options.includes(key as Capability)))return denied();
   }
   const person=id.startsWith("staff:")?await subject(db,Number(id.slice(6))):null;
   if(id.startsWith("staff:")&&(!person||person.id===me.id||!owner&&(!containsScope(me.scopes,person.scopes)||admin(person))))return denied();
   const prior=policy[id]?.[key];
   if(!owner&&prior&&!prior.delegated&&(!prior.on&&on||levelValue!==undefined&&levelValue>(prior.level??3)))return denied();
   const choice={on,level:levelValue,by:me.id,at:new Date().toISOString(),delegated:!owner,assignment:person?signature(person):""};
   policy[id]={...policy[id],[key]:choice};
   await persistPolicy(id,{key,on,level:levelValue});
 }
 /** Save one role's menus and transfer rights together, so a half-applied role never goes live. */
 async function saveRole(role:number,levels:Record<string,number>,rights:Record<string,boolean>){
   if(!owner)return denied();
   const id=roleKey(role),data=await editor(),target=data.targets.find(t=>t.id===id);
   if(!target)return denied();
   const limits=new Map<string,number>([...data.pages.map(p=>[p.key,p.max] as const),...data.actions.map(a=>[a.key,3] as const)]);
   for(const [key,value] of Object.entries(levels))
    if(!Number.isInteger(value)||value<0||value>(limits.get(key)??-1)||key.startsWith("action.")&&value!==0&&value!==3)return denied();
   for(const [key,on] of Object.entries(rights))
    if(typeof on!=="boolean"||!target.options.includes(key as Capability))return denied();
   const stamp={by:me.id,at:new Date().toISOString(),delegated:false,assignment:""};
   policy[id]={...policy[id],
    ...Object.fromEntries(Object.entries(levels).map(([key,level])=>[key,{...stamp,on:level>0,level}])),
    ...Object.fromEntries(Object.entries(rights).map(([key,on])=>[key,{...stamp,on}]))};
   const reduced=Object.values(rights).includes(false)||Object.values(levels).some(level=>level<3);
   await persistPolicy(id,{operation:"role-access",...(reduced?{on:false}:{}),levels,rights});
 }
 async function restoreAccess(id:string){
   if(!canManage||id===member(me.id))return denied();
   const target=(await editor()).targets.find(t=>t.id===id);
   if(!target)return denied();
   const next={...policy[id]};
   for(const [key,prior] of Object.entries(next)){
    if(!prior.on||(!owner&&(!prior.delegated||prior.by!==me.id)))continue;
    // Removing an override could revive a broader inherited grant. Keep
    // restrictions in place and reset only explicit grants on this subject.
    next[key]={...prior,on:false,level:prior.level===undefined?undefined:0,by:me.id,at:new Date().toISOString()};
   }
   policy[id]=next;
   await persistPolicy(id,{operation:"restore-access"});
 }
 async function persistPolicy(id:string,details:Record<string,unknown>){
   const [write]=await db.batch([
    db.prepare(`INSERT INTO settings(key,value) SELECT ?,? WHERE (SELECT value FROM settings WHERE key=?) IS ?
       ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')`).bind(store,JSON.stringify(policy),store,raw),
    db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'access.change','security','permission',?,? WHERE changes()=1")
      .bind(me.id,id,JSON.stringify({tenant,tier,role:me.role,...details})),
    ...(details.on===false||details.operation==="restore-access"||typeof details.level==="number"&&details.level<3
      ?[revokePolicyAccess(db,me.id,id)]:[])
   ]);
   if(write.meta.changes!==1)throw new Response("Permissions changed. Refresh.",{status:409});
 }
 async function auditAction(key:string,fileType?:string){
   const result=await db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
    .bind(me.id,key,key.split(".")[0],fileType?"transfer":"action",tenant,JSON.stringify({tenant,actor:me.id,role:me.role,tier,scopes:me.scopes,at:new Date().toISOString(),fileType,event:"authorized"})).run();
   if(result.meta.changes!==1)throw new Response("Audit unavailable",{status:503});
 }
 async function audit(key:Capability,fileType:string){
   if(!allowed.has(key))return denied();
   await auditAction(key,fileType);
 }
 return {interactivePermissions,allowed,canManage,editor,save,saveRole,restoreAccess,audit,auditAction,owner,level,pathLevel,cards,permission};
}
