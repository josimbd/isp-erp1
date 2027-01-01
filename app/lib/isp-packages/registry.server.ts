/** JOSLink side. Every call is signed by the Master System Hub and verified
 * before the central database is touched. Without its settings it is a 404. */
import {normalizeLicenseDomain} from "../commercial-license-config.server";
import {nodeKey} from "../isp-nodes/link.server";
import {controlPath,signatureHeader,verifyControl} from "./link.server";
import {addMonths,freeEnd,freeUnits,ispStatus,slabFor,type FreeUnit,type IspStatus} from "./price";

export type RegistryEnv={DB?:unknown;SAAS_COMMERCE_DB?:D1Database;SAAS_CATALOG_TENANT_ID?:string;JOSLINK_CONTROL_MODE?:string;JOSLINK_CONTROL_PUBLIC_KEY?:string;SMS_VAULT_ROOT_KEY?:string};
type Data=Record<string,unknown>;
export type Call={db:D1Database;issuer:string;actor:string;now:number;vault?:string};
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers});
export class Refused extends Error{constructor(readonly status:number,message:string){super(message);}}
const refuse=(status:number,message:string):never=>{throw new Refused(status,message);};

const int=(v:unknown,min:number,max:number)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max?v:refuse(400,"invalid_number");
const optionalInt=(v:unknown,min:number,max:number)=>v===null||v===undefined?null:int(v,min,max);
const text=(v:unknown,max=120)=>typeof v==="string"&&v.trim().length>0&&v.trim().length<=max?v.trim():refuse(400,"invalid_text");
const slug=(v:unknown)=>typeof v==="string"&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v)?v:refuse(400,"invalid_id");
async function moduleList(call:Call,v:unknown){
 if(!Array.isArray(v)||v.length>64||v.some(x=>typeof x!=="string"))return refuse(400,"invalid_modules");
 const known=new Set((await call.db.prepare("SELECT module_key FROM saas_module_catalog").all<{module_key:string}>()).results.map(r=>r.module_key));
 if(v.some(x=>!known.has(x as string)))return refuse(400,"invalid_modules");
 return JSON.stringify([...new Set(["dashboard",...v as string[]])]);
}

/** The first statement applies the guarded change. The audit row is written only
 * if it changed one row, and every later statement depends on that audit row. */
async function commit(call:Call,target:string,action:string,change:D1PreparedStatement,before:unknown,after:unknown,then:(done:string,id:string)=>D1PreparedStatement[]=()=>[]){
 const id=crypto.randomUUID(),done="EXISTS(SELECT 1 FROM saas_control_audit WHERE request_id=?)";
 const results=await call.db.batch([
  change,
  call.db.prepare("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) SELECT ?,?,?,? WHERE changes()=1").bind(call.actor,target,action,id),
  call.db.prepare("INSERT INTO saas_control_audit_details(request_id,before_json,after_json) SELECT ?,?,? WHERE "+done).bind(id,JSON.stringify(before),JSON.stringify(after),id),
  ...then(done,id)
 ]);
 if(results[1].meta.changes!==1)refuse(409,"changed_elsewhere");
}
const grants=(call:Call,id:string,done:string,where:string,modules:string,...args:(string|number)[])=>call.db.prepare(
 "INSERT INTO saas_module_grants(tenant_id,module_key,enabled) SELECT t.tenant_id,c.module_key,CASE WHEN c.module_key='dashboard' OR c.module_key IN (SELECT value FROM json_each(?)) THEN 1 ELSE 0 END FROM saas_tenants t CROSS JOIN saas_module_catalog c WHERE "+where+" AND "+done+" ON CONFLICT(tenant_id,module_key) DO UPDATE SET enabled=excluded.enabled"
).bind(modules,...args,id);

type ServiceRow={service_id:string;name_en:string;name_bn:string;feature_keys_json:string;enabled:number;revision:number;branch_limit:number|null};
type SlabRow={service_id:string;client_limit:number;price_minor:number};
type FreeRow={free_count:number;free_unit:FreeUnit;revision:number};
export async function catalog(call:Call){
 const [services,slabs,discounts,free,modules,nodes,portal,texts]=await Promise.all([
  call.db.prepare("SELECT s.service_id,s.name_en,s.name_bn,s.feature_keys_json,s.enabled,s.revision,t.branch_limit FROM saas_services s JOIN saas_package_terms t ON t.tenant_id=s.tenant_id AND t.service_id=s.service_id WHERE s.tenant_id=? ORDER BY t.sort_order,s.service_id LIMIT 24").bind(call.issuer).all<ServiceRow>(),
  call.db.prepare("SELECT service_id,client_limit,price_minor FROM saas_service_plans WHERE tenant_id=? AND enabled=1 AND billing_cycle='monthly' AND plan_id LIKE 'slab-%' AND client_limit IS NOT NULL ORDER BY service_id,client_limit LIMIT 576").bind(call.issuer).all<SlabRow>(),
  call.db.prepare("SELECT months,discount_bp,enabled FROM saas_term_discounts WHERE tenant_id=? ORDER BY months LIMIT 120").bind(call.issuer).all<{months:number;discount_bp:number;enabled:number}>(),
  call.db.prepare("SELECT free_count,free_unit,revision FROM saas_catalog_settings WHERE tenant_id=?").bind(call.issuer).first<FreeRow>(),
  call.db.prepare("SELECT module_key FROM saas_module_catalog ORDER BY rowid").all<{module_key:string}>(),
  call.db.prepare("SELECT x.node_id,x.name,x.origin,x.enabled,x.is_default,x.revision,count(n.tenant_id) isps FROM saas_nodes x LEFT JOIN saas_tenant_nodes n ON n.node_id=x.node_id GROUP BY x.node_id ORDER BY x.name LIMIT 100").all<{node_id:string;name:string;origin:string;enabled:number;is_default:number;revision:number;isps:number}>(),
  call.db.prepare("SELECT enabled FROM saas_portal_access WHERE tenant_id=?").bind(call.issuer).first<{enabled:number}>(),
  call.db.prepare("SELECT text_key,text_bn,text_en FROM saas_portal_texts").all<{text_key:string;text_bn:string;text_en:string}>()
 ]);
 return {
  packages:services.results.map(s=>({serviceId:s.service_id,nameEn:s.name_en,nameBn:s.name_bn,modules:JSON.parse(s.feature_keys_json) as string[],enabled:s.enabled===1,revision:s.revision,branchLimit:s.branch_limit,
   slabs:slabs.results.filter(p=>p.service_id===s.service_id).map(p=>({limit:p.client_limit,priceMinor:p.price_minor}))})),
  discounts:discounts.results.map(d=>({months:d.months,discountBp:d.discount_bp,enabled:d.enabled===1})),
  free:free?{count:free.free_count,unit:free.free_unit,revision:free.revision}:{count:0,unit:"day" as FreeUnit,revision:0},
  modules:modules.results.map(m=>m.module_key),
  portalOn:portal?.enabled!==0,
  texts:Object.fromEntries(texts.results.map(x=>[x.text_key,{bn:x.text_bn,en:x.text_en}])),
  nodes:nodes.results.map(n=>({nodeId:n.node_id,name:n.name,origin:n.origin,enabled:n.enabled===1,isDefault:n.is_default===1,revision:n.revision,isps:n.isps}))
 };
}

type IspRow={portal_enabled?:number|null;node_id?:string|null;owner_name?:string|null;mobile?:string|null;email?:string|null;tenant_id:string;display_name:string;state:string;hostname:string|null;term:string|null;expires_at_ms:number|null;service_id:string|null;custom_price_minor:number|null;active_clients:number|null;modules_json:string|null;revision:number|null};
const ispSelect="SELECT t.tenant_id,t.display_name,t.state,(SELECT hostname FROM saas_domains d WHERE d.tenant_id=t.tenant_id ORDER BY hostname LIMIT 1) AS hostname,l.term,l.expires_at_ms,p.service_id,p.custom_price_minor,p.active_clients,p.modules_json,p.revision,k.owner_name,k.mobile,k.email,(SELECT enabled FROM saas_portal_access WHERE tenant_id=t.tenant_id) AS portal_enabled,(SELECT node_id FROM saas_tenant_nodes n WHERE n.tenant_id=t.tenant_id) AS node_id FROM saas_tenants t LEFT JOIN saas_isp_contacts k ON k.tenant_id=t.tenant_id LEFT JOIN saas_licenses l ON l.tenant_id=t.tenant_id LEFT JOIN saas_isp_plans p ON p.tenant_id=t.tenant_id";
const statusSql:Record<IspStatus,string>={
 pending:"t.state='pending'",suspended:"t.state='suspended'",
 expired:"t.state='active' AND COALESCE(l.term,'')<>'lifetime' AND COALESCE(l.expires_at_ms,0)<=?",
 free:"t.state='active' AND l.term='trial' AND l.expires_at_ms>?",
 active:"t.state='active' AND (l.term='lifetime' OR (l.term<>'trial' AND l.expires_at_ms>?))"
};
function ispView(row:IspRow,now:number,slabs:(id:string)=>{limit:number;priceMinor:number}[]){
 const slab=row.service_id&&row.active_clients!==null?slabFor(slabs(row.service_id),row.active_clients):null;
 return {tenantId:row.tenant_id,name:row.display_name,domain:row.hostname,status:ispStatus(row.state,row.term,row.expires_at_ms,now),on:row.state==="active",portalOn:row.portal_enabled!==0,
  term:row.term,expiresAt:row.expires_at_ms,nodeId:row.node_id??null,databasePlaced:!!row.term||row.state!=="pending",serviceId:row.service_id,customPriceMinor:row.custom_price_minor,activeClients:row.active_clients,
  monthlyMinor:row.custom_price_minor??slab?.priceMinor??null,contact:row.mobile?{name:row.owner_name!,mobile:row.mobile,email:row.email??null}:null,modules:row.modules_json?JSON.parse(row.modules_json) as string[]:null,revision:row.revision??0};
}
export type Catalog=Awaited<ReturnType<typeof catalog>>;
export type Isp=ReturnType<typeof ispView>;
async function isps(call:Call,data:Data){
 const where=["t.tenant_id<>?"],args:(string|number)[]=[call.issuer];
 if(data.after){where.push("t.tenant_id>?");args.push(slug(data.after));}
 if(data.status){
  const status=String(data.status) as IspStatus;
  if(!Object.hasOwn(statusSql,status))refuse(400,"invalid_filter");
  where.push("("+statusSql[status]+")");
  if(statusSql[status].includes("?"))args.push(call.now);
 }
 if(data.serviceId){where.push("p.service_id=?");args.push(slug(data.serviceId));}
 if(data.search){
  const like="%"+text(data.search,80).replace(/[\\%_]/g,"\\$&")+"%";
  where.push("(t.tenant_id LIKE ? ESCAPE '\\' OR t.display_name LIKE ? ESCAPE '\\' OR EXISTS(SELECT 1 FROM saas_domains d WHERE d.tenant_id=t.tenant_id AND d.hostname LIKE ? ESCAPE '\\'))");
  args.push(like,like,like);
 }
 const [rows,current]=await Promise.all([
  call.db.prepare(ispSelect+" WHERE "+where.join(" AND ")+" ORDER BY t.tenant_id LIMIT 51").bind(...args).all<IspRow>(),
  catalog(call)
 ]);
 const slabs=(id:string)=>current.packages.find(p=>p.serviceId===id)?.slabs??[];
 const page=rows.results.slice(0,50).map(row=>ispView(row,call.now,slabs));
 return {isps:page,next:rows.results.length>50?page[page.length-1].tenantId:null};
}
async function audit(call:Call,data:Data){
 const before=optionalInt(data.before,1,Number.MAX_SAFE_INTEGER)??Number.MAX_SAFE_INTEGER;
 const rows=await call.db.prepare("SELECT a.audit_id,a.actor_subject,a.tenant_id,a.action,a.created_at,d.before_json,d.after_json FROM saas_control_audit a LEFT JOIN saas_control_audit_details d ON d.request_id=a.request_id WHERE a.audit_id<? ORDER BY a.audit_id DESC LIMIT 31").bind(before).all<{audit_id:number;actor_subject:string;tenant_id:string;action:string;created_at:string;before_json:string|null;after_json:string|null}>();
 const page=rows.results.slice(0,30);
 return {audit:page.map(r=>({id:r.audit_id,actor:r.actor_subject,tenantId:r.tenant_id,action:r.action,at:r.created_at,before:r.before_json,after:r.after_json})),next:rows.results.length>30?page[page.length-1].audit_id:null};
}

async function service(call:Call,id:string){
 return await call.db.prepare("SELECT s.service_id,s.name_en,s.name_bn,s.feature_keys_json,s.enabled,s.revision,t.branch_limit FROM saas_services s JOIN saas_package_terms t ON t.tenant_id=s.tenant_id AND t.service_id=s.service_id WHERE s.tenant_id=? AND s.service_id=?").bind(call.issuer,id).first<ServiceRow>()??refuse(404,"no_package");
}
const touchService=(call:Call,id:string,revision:number)=>call.db.prepare("UPDATE saas_services SET revision=revision+1 WHERE tenant_id=? AND service_id=? AND revision=?").bind(call.issuer,id,revision);
async function savePackage(call:Call,data:Data){
 const id=slug(data.serviceId),old=await service(call,id),revision=int(data.revision,1,Number.MAX_SAFE_INTEGER);
 const nameEn=text(data.nameEn),nameBn=text(data.nameBn),branchLimit=optionalInt(data.branchLimit,1,10000),enabled=data.enabled===true?1:0,modules=await moduleList(call,data.modules);
 await commit(call,call.issuer,"package.save",
  call.db.prepare("UPDATE saas_services SET name_en=?,name_bn=?,feature_keys_json=?,enabled=?,revision=revision+1 WHERE tenant_id=? AND service_id=? AND revision=?").bind(nameEn,nameBn,modules,enabled,call.issuer,id,revision),
  old,{serviceId:id,nameEn,nameBn,branchLimit,enabled,modules:JSON.parse(modules)},
  (done,rid)=>[
   call.db.prepare("UPDATE saas_package_terms SET branch_limit=? WHERE tenant_id=? AND service_id=? AND "+done).bind(branchLimit,call.issuer,id,rid),
   grants(call,rid,done,"t.tenant_id IN (SELECT tenant_id FROM saas_isp_plans WHERE catalog_tenant_id=? AND service_id=? AND modules_json IS NULL)",modules,call.issuer,id)
  ]);
}
async function savePrices(call:Call,data:Data){
 const id=slug(data.serviceId);await service(call,id);
 const revision=int(data.revision,1,Number.MAX_SAFE_INTEGER);
 if(!Array.isArray(data.slabs)||data.slabs.length<1||data.slabs.length>24)return refuse(400,"invalid_slabs");
 let last=0;
 const slabs=data.slabs.map(raw=>{
  const value=raw as Data,limit=int(value?.limit,1,10_000_000),priceMinor=int(value?.priceMinor,0,100_000_000_000);
  if(limit<=last)return refuse(400,"slab_order");
  last=limit;return {limit,priceMinor};
 });
 const before=(await call.db.prepare("SELECT client_limit AS 'limit',price_minor AS priceMinor FROM saas_service_plans WHERE tenant_id=? AND service_id=? AND enabled=1 AND plan_id LIKE 'slab-%' ORDER BY client_limit").bind(call.issuer,id).all()).results;
 await commit(call,call.issuer,"prices.save",touchService(call,id,revision),{serviceId:id,slabs:before},{serviceId:id,slabs},(done,rid)=>[
  call.db.prepare("UPDATE saas_service_plans SET enabled=0,revision=revision+1 WHERE tenant_id=? AND service_id=? AND plan_id LIKE 'slab-%' AND "+done).bind(call.issuer,id,rid),
  ...slabs.map((slab,i)=>call.db.prepare("INSERT INTO saas_service_plans(tenant_id,service_id,plan_id,name_en,name_bn,billing_cycle,currency,price_minor,client_limit,enabled) SELECT ?,?,?,?,?,'monthly','BDT',?,?,1 WHERE "+done+" ON CONFLICT(tenant_id,service_id,plan_id) DO UPDATE SET name_en=excluded.name_en,name_bn=excluded.name_bn,price_minor=excluded.price_minor,client_limit=excluded.client_limit,enabled=1")
   .bind(call.issuer,id,"slab-"+(i+1),"Up to "+slab.limit+" clients",slab.limit+" গ্রাহক পর্যন্ত",slab.priceMinor,slab.limit,rid))
 ]);
}
async function saveTerms(call:Call,data:Data){
 const count=int(data.freeCount,0,3650),unit=data.freeUnit as FreeUnit,revision=int(data.revision,0,Number.MAX_SAFE_INTEGER);
 if(!freeUnits.includes(unit))return refuse(400,"invalid_unit");
 if(!Array.isArray(data.discounts)||data.discounts.length>36)return refuse(400,"invalid_discounts");
 const discounts=data.discounts.map(raw=>{const v=raw as Data;return {months:int(v?.months,1,120),discountBp:int(v?.discountBp,0,10000),enabled:v?.enabled===true};});
 if(new Set(discounts.map(d=>d.months)).size!==discounts.length)return refuse(400,"invalid_discounts");
 const {free,discounts:before}=await catalog(call);
 const change=revision===0
  ?call.db.prepare("INSERT OR IGNORE INTO saas_catalog_settings(tenant_id,free_count,free_unit,updated_by,updated_at_ms) VALUES(?,?,?,?,?)").bind(call.issuer,count,unit,call.actor,call.now)
  :call.db.prepare("UPDATE saas_catalog_settings SET free_count=?,free_unit=?,revision=revision+1,updated_by=?,updated_at_ms=? WHERE tenant_id=? AND revision=?").bind(count,unit,call.actor,call.now,call.issuer,revision);
 await commit(call,call.issuer,"terms.save",change,{free,discounts:before},{free:{count,unit},discounts},(done,rid)=>[
  call.db.prepare("UPDATE saas_term_discounts SET enabled=0 WHERE tenant_id=? AND "+done).bind(call.issuer,rid),
  ...discounts.map(d=>call.db.prepare("INSERT INTO saas_term_discounts(tenant_id,months,discount_bp,enabled) SELECT ?,?,?,? WHERE "+done+" ON CONFLICT(tenant_id,months) DO UPDATE SET discount_bp=excluded.discount_bp,enabled=excluded.enabled").bind(call.issuer,d.months,d.discountBp,d.enabled?1:0,rid))
 ]);
}

export async function createIsp(call:Call,data:Data,extra:(done:string,id:string)=>D1PreparedStatement[]=()=>[]){
 const id=slug(data.tenantId),name=text(data.name),pack=await service(call,slug(data.serviceId));
 const domain=data.domain?normalizeLicenseDomain(data.domain)??refuse(400,"invalid_domain"):null;
 if(id===call.issuer)return refuse(409,"id_taken");
 // Whose Super Admin the ISP's ERP is given. Registration stores its own.
 const person=data.contact as Data|null|undefined;
 const contact=person?{owner:text(person.owner),mobile:text(person.mobile,11),email:text(person.email,254).toLowerCase()}:null;
 if(contact&&!/^01[3-9]\d{8}$/.test(contact.mobile))return refuse(400,"invalid_mobile");
 if(contact&&!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(contact.email))return refuse(400,"invalid_email");
 if(contact&&await call.db.prepare("SELECT 1 FROM saas_isp_contacts WHERE mobile=? OR email=?").bind(contact.mobile,contact.email).first())return refuse(409,"contact_taken");
 // Not said: the account chosen for new ISPs. An empty value: the JOSLink account itself.
 const node=data.nodeId===undefined
  ?(await call.db.prepare("SELECT node_id FROM saas_nodes WHERE is_default=1 AND enabled=1").first<{node_id:string}>())?.node_id??null
  :data.nodeId?await usableNode(call,data.nodeId):null;
 if(domain&&await call.db.prepare("SELECT 1 FROM saas_domains WHERE hostname=?").bind(domain).first())return refuse(409,"domain_taken");
 if(await call.db.prepare("SELECT 1 FROM saas_tenants WHERE tenant_id=?").bind(id).first())return refuse(409,"id_taken");
 await commit(call,id,"isp.create",
  call.db.prepare("INSERT OR IGNORE INTO saas_tenants(tenant_id,display_name,state) VALUES(?,?,'pending')").bind(id,name),
  null,{name,domain,serviceId:pack.service_id,nodeId:node},
  (done,rid)=>[
   ...domain?[call.db.prepare("INSERT INTO saas_domains(hostname,tenant_id) SELECT ?,? WHERE "+done).bind(domain,id,rid)]:[],
   call.db.prepare("INSERT INTO saas_isp_plans(tenant_id,catalog_tenant_id,service_id,updated_by,updated_at_ms) SELECT ?,?,?,?,? WHERE "+done).bind(id,call.issuer,pack.service_id,call.actor,call.now,rid),
   // The price follows the client count; adding a client is never refused.
   call.db.prepare("INSERT OR IGNORE INTO saas_limits(tenant_id,resource_key,max_count) SELECT ?,'clients',NULL WHERE "+done).bind(id,rid),
   grants(call,rid,done,"t.tenant_id=?",pack.feature_keys_json,id),
   ...node?[call.db.prepare("INSERT INTO saas_tenant_nodes(tenant_id,node_id) SELECT ?,? WHERE "+done).bind(id,node,rid)]:[],
   ...contact?[call.db.prepare("INSERT INTO saas_isp_contacts(tenant_id,owner_name,mobile,email,created_at_ms) SELECT ?,?,?,?,? WHERE "+done).bind(id,contact.owner,contact.mobile,contact.email,call.now,rid)]:[],
   ...extra(done,rid)
  ]);
}
async function isp(call:Call,data:Data){
 const id=slug(data.tenantId);
 if(id===call.issuer)return refuse(404,"no_isp");
 const row=await call.db.prepare(ispSelect+" WHERE t.tenant_id=?").bind(id).first<IspRow>()??refuse(404,"no_isp");
 const revision=int(data.revision,0,Number.MAX_SAFE_INTEGER);
 if(revision!==(row.revision??0))return refuse(409,"changed_elsewhere");
 return {id,row,revision};
}
const touchIsp=(call:Call,id:string,revision:number)=>call.db.prepare("UPDATE saas_isp_plans SET revision=revision+1,updated_by=?,updated_at_ms=? WHERE tenant_id=? AND revision=?").bind(call.actor,call.now,id,revision);
const needsPlan=(row:IspRow)=>{if(!row.service_id)refuse(409,"choose_package_first");};
async function setPlan(call:Call,data:Data){
 const {id,row,revision}=await isp(call,data),pack=await service(call,slug(data.serviceId)),price=optionalInt(data.customPriceMinor,0,100_000_000_000);
 const change=revision===0
  ?call.db.prepare("INSERT OR IGNORE INTO saas_isp_plans(tenant_id,catalog_tenant_id,service_id,custom_price_minor,updated_by,updated_at_ms) VALUES(?,?,?,?,?,?)").bind(id,call.issuer,pack.service_id,price,call.actor,call.now)
  :call.db.prepare("UPDATE saas_isp_plans SET catalog_tenant_id=?,service_id=?,custom_price_minor=?,revision=revision+1,updated_by=?,updated_at_ms=? WHERE tenant_id=? AND revision=?").bind(call.issuer,pack.service_id,price,call.actor,call.now,id,revision);
 await commit(call,id,"isp.plan",change,{serviceId:row.service_id,customPriceMinor:row.custom_price_minor},{serviceId:pack.service_id,customPriceMinor:price},
  (done,rid)=>row.modules_json?[]:[grants(call,rid,done,"t.tenant_id=?",pack.feature_keys_json,id)]);
}
async function setModules(call:Call,data:Data){
 const {id,row,revision}=await isp(call,data);needsPlan(row);
 const modules=data.modules===null?null:await moduleList(call,data.modules);
 const effective=modules??(await service(call,row.service_id!)).feature_keys_json;
 await commit(call,id,"isp.modules",
  call.db.prepare("UPDATE saas_isp_plans SET modules_json=?,revision=revision+1,updated_by=?,updated_at_ms=? WHERE tenant_id=? AND revision=?").bind(modules,call.actor,call.now,id,revision),
  {modules:row.modules_json&&JSON.parse(row.modules_json)},{modules:modules&&JSON.parse(modules)},
  (done,rid)=>[grants(call,rid,done,"t.tenant_id=?",effective,id)]);
}
const writeLicense=(call:Call,id:string,term:string,starts:number,expires:number|null,done:string,rid:string)=>call.db.prepare(
 "INSERT INTO saas_licenses(tenant_id,term,starts_at_ms,expires_at_ms) SELECT ?,?,?,? WHERE "+done+" ON CONFLICT(tenant_id) DO UPDATE SET term=excluded.term,expires_at_ms=excluded.expires_at_ms"
).bind(id,term,starts,expires,rid);
export async function setLicense(call:Call,data:Data){
 const {id,row,revision}=await isp(call,data);needsPlan(row);
 const on=data.on===true,free=(await catalog(call)).free;
 // The first ON starts the free period once. Later ON/OFF keeps the dates.
 const first=on&&!row.term,expires=first?Math.max(call.now+1,freeEnd(call.now,free.count,free.unit)):row.expires_at_ms;
 await commit(call,id,on?"isp.on":"isp.off",touchIsp(call,id,revision),{state:row.state,expiresAt:row.expires_at_ms},{state:on?"active":"suspended",expiresAt:expires},(done,rid)=>[
  call.db.prepare("UPDATE saas_tenants SET state=? WHERE tenant_id=? AND "+done).bind(on?"active":"suspended",id,rid),
  ...first?[writeLicense(call,id,"trial",call.now,expires,done,rid)]:[]
 ]);
}
async function extendFree(call:Call,data:Data){
 const {id,row,revision}=await isp(call,data);needsPlan(row);
 const count=int(data.count,1,3650),unit=data.unit as FreeUnit,note=text(data.note,200);
 if(!freeUnits.includes(unit))return refuse(400,"invalid_unit");
 if(row.term!=="trial"||row.expires_at_ms===null)return refuse(409,"not_in_free_period");
 const expires=freeEnd(Math.max(call.now,row.expires_at_ms),count,unit);
 await commit(call,id,"isp.free.extend",touchIsp(call,id,revision),{expiresAt:row.expires_at_ms},{expiresAt:expires,count,unit,note},
  (done,rid)=>[writeLicense(call,id,"trial",call.now,expires,done,rid)]);
}
/** Any length, in days, weeks, months or years. An old months-only request still works. */
async function renew(call:Call,data:Data){
 const {id,row,revision}=await isp(call,data);needsPlan(row);
 const unit=data.unit===undefined?"month":String(data.unit);
 if(!["day","week","month","year"].includes(unit))return refuse(400,"invalid_unit");
 const count=int(data.count??data.months,1,unit==="day"?3650:unit==="week"?520:unit==="month"?120:10),note=text(data.note,200);
 if(row.term==="lifetime")return refuse(409,"lifetime_licence");
 const expires=freeEnd(Math.max(call.now,row.expires_at_ms??0),count,unit as FreeUnit);
 const months=unit==="month"?count:unit==="year"?count*12:0,term=months===1?"monthly":months===12?"yearly":"custom";
 await commit(call,id,"isp.renew",touchIsp(call,id,revision),{term:row.term,expiresAt:row.expires_at_ms},{term,expiresAt:expires,unit,count,note},
  (done,rid)=>[writeLicense(call,id,term,call.now,expires,done,rid)]);
}

async function usableNode(call:Call,value:unknown){
 const id=slug(value);
 if(!await call.db.prepare("SELECT 1 FROM saas_nodes WHERE node_id=? AND enabled=1").bind(id).first())return refuse(404,"no_node");
 return id;
}
const nodeOrigin=(value:unknown)=>{
 try{const url=new URL(text(value,200));if(url.protocol==="https:"&&url.origin===url.href.replace(/\/$/,""))return url.origin;}catch{}
 return refuse(400,"invalid_origin");
};
async function saveNode(call:Call,data:Data){
 const id=slug(data.nodeId),name=text(data.name),origin=nodeOrigin(data.origin),enabled=data.enabled===false?0:1,isDefault=enabled&&data.isDefault===true?1:0,revision=int(data.revision,0,Number.MAX_SAFE_INTEGER);
 if(id.length>40)return refuse(400,"invalid_id");
 if(await call.db.prepare("SELECT 1 FROM saas_nodes WHERE origin=? AND node_id<>?").bind(origin,id).first())return refuse(409,"origin_taken");
 const before=await call.db.prepare("SELECT name,origin,enabled,is_default FROM saas_nodes WHERE node_id=?").bind(id).first();
 const change=revision===0
  ?call.db.prepare("INSERT OR IGNORE INTO saas_nodes(node_id,name,origin,enabled,is_default,updated_by,updated_at_ms) VALUES(?,?,?,?,?,?,?)").bind(id,name,origin,enabled,isDefault,call.actor,call.now)
  :call.db.prepare("UPDATE saas_nodes SET name=?,origin=?,enabled=?,is_default=?,revision=revision+1,updated_by=?,updated_at_ms=? WHERE node_id=? AND revision=?").bind(name,origin,enabled,isDefault,call.actor,call.now,id,revision);
 await commit(call,call.issuer,"node.save",change,before,{nodeId:id,name,origin,enabled,isDefault},(done,rid)=>isDefault?[call.db.prepare("UPDATE saas_nodes SET is_default=0 WHERE node_id<>? AND "+done).bind(id,rid)]:[]);
}
/** Shown so the owner can set it on that account. Each showing is recorded. */
async function showNodeKey(call:Call,data:Data){
 const id=slug(data.nodeId),key=await nodeKey(call.vault,id);
 if(!key)return refuse(409,"no_vault_key");
 await commit(call,call.issuer,"node.key",call.db.prepare("UPDATE saas_nodes SET node_id=node_id WHERE node_id=?").bind(id),null,{nodeId:id});
 return {nodeId:id,key};
}
/** Only before the ISP is first switched on: its database is created where it
 * first runs, and is not moved afterwards. */
async function setNode(call:Call,data:Data){
 const {id,row,revision}=await isp(call,data);needsPlan(row);
 if(row.term||row.state!=="pending")return refuse(409,"database_already_placed");
 const node=data.nodeId?await usableNode(call,data.nodeId):null;
 await commit(call,id,"isp.node",touchIsp(call,id,revision),{nodeId:row.node_id},{nodeId:node},(done,rid)=>[
  node
   ?call.db.prepare("INSERT INTO saas_tenant_nodes(tenant_id,node_id) SELECT ?,? WHERE "+done+" ON CONFLICT(tenant_id) DO UPDATE SET node_id=excluded.node_id").bind(id,node,rid)
   :call.db.prepare("DELETE FROM saas_tenant_nodes WHERE tenant_id=? AND "+done).bind(id,rid)
 ]);
}

/** A payment bKash has confirmed: extends the licence once and switches the ISP on. */
export async function payLicense(call:Call,tenant:string,order:string,months:number){
 const row=await call.db.prepare(ispSelect+" WHERE t.tenant_id=?").bind(tenant).first<IspRow>()??refuse(404,"no_isp");
 const paid=await call.db.prepare("SELECT status FROM saas_software_payments WHERE order_id=? AND tenant_id=?").bind(order,tenant).first<{status:string}>();
 if(paid?.status==="settled")return;
 if(paid?.status!=="paid"||row.term==="lifetime"||row.revision===null)return refuse(409,"not_payable");
 const expires=addMonths(Math.max(call.now,row.expires_at_ms??0),months),term=months===1?"monthly":months===12?"yearly":"custom";
 await commit(call,tenant,"isp.paid",
  call.db.prepare("UPDATE saas_software_payments SET status='settled',updated_at_ms=? WHERE order_id=? AND status='paid' AND EXISTS(SELECT 1 FROM saas_isp_plans WHERE tenant_id=? AND revision=?)").bind(call.now,order,tenant,row.revision),
  {state:row.state,term:row.term,expiresAt:row.expires_at_ms},{term,expiresAt:expires,months,order},
  (done,rid)=>[
   touchIsp(call,tenant,row.revision!),
   call.db.prepare("UPDATE saas_tenants SET state='active' WHERE tenant_id=? AND "+done).bind(tenant,rid),
   writeLicense(call,tenant,term,call.now,expires,done,rid)
  ]);
}

/** The wording of the billing portal. An empty text keeps the built-in one. */
async function setTexts(call:Call,data:Data){
 const key=String(data.key);
 if(!["login","expired","pay"].includes(key))return refuse(400,"invalid_text");
 const clean=(v:unknown)=>{if(typeof v!=="string"||v.length>400)return refuse(400,"invalid_text");return v.trim();};
 const bn=clean(data.bn),en=clean(data.en);
 await commit(call,call.issuer,"portal.texts",
  call.db.prepare("INSERT INTO saas_portal_texts(text_key,text_bn,text_en,updated_at_ms) VALUES(?,?,?,?) ON CONFLICT(text_key) DO UPDATE SET text_bn=excluded.text_bn,text_en=excluded.text_en,updated_at_ms=excluded.updated_at_ms").bind(key,bn,en,call.now),
  null,{key});
}
/** The billing portal at crm.<base domain>: for everyone, or for one ISP. */
async function setPortal(call:Call,data:Data){
 const tenant=data.tenantId===null?call.issuer:slug(data.tenantId),on=data.on===true?1:0;
 if(tenant!==call.issuer&&!await call.db.prepare("SELECT 1 FROM saas_tenants WHERE tenant_id=?").bind(tenant).first())return refuse(404,"no_isp");
 await commit(call,tenant,"portal.set",call.db.prepare("INSERT INTO saas_portal_access(tenant_id,enabled) VALUES(?,?) ON CONFLICT(tenant_id) DO UPDATE SET enabled=excluded.enabled WHERE enabled<>excluded.enabled").bind(tenant,on),null,{on:on===1});
}

const reads:Record<string,(call:Call,data:Data)=>Promise<object>>={state:catalog,isps,audit};
const writes:Record<string,(call:Call,data:Data)=>Promise<unknown>>={
 "package.save":savePackage,"prices.save":savePrices,"terms.save":saveTerms,"isp.create":createIsp,"isp.plan":setPlan,
 "isp.modules":setModules,"node.save":saveNode,"node.key":showNodeKey,"isp.node":setNode,"isp.license":setLicense,"isp.free":extendFree,"isp.renew":renew,"portal.set":setPortal,"portal.texts":setTexts
};
export const readOps=Object.keys(reads),writeOps=Object.keys(writes);
const skewMs=60_000,maxBody=16_384;
async function boundedText(request:Request){
 const reader=request.body?.getReader();
 if(!reader)return null;
 const decoder=new TextDecoder("utf-8",{fatal:true});
 let size=0,text="";
 try{
  for(;;){
   const part=await reader.read();
   if(part.done)return text+decoder.decode();
   size+=part.value.byteLength;
   if(size>maxBody)return null;
   text+=decoder.decode(part.value,{stream:true});
  }
 }finally{await reader.cancel().catch(()=>{});}
}

export async function handleControl(request:Request,env:RegistryEnv,now=Date.now()){
 const db=env.SAAS_COMMERCE_DB,issuer=env.SAAS_CATALOG_TENANT_ID,publicKey=env.JOSLINK_CONTROL_PUBLIC_KEY;
 if(env.JOSLINK_CONTROL_MODE!=="signed-v1"||!db||db===env.DB||!issuer||!publicKey||new URL(request.url).pathname!==controlPath)return reply({ok:false},404);
 if(request.method!=="POST"||request.headers.has("Origin"))return reply({ok:false},405);
 try{
  const raw=await boundedText(request);
  if(raw===null||!await verifyControl(publicKey,request.headers.get(signatureHeader)??"",raw))return reply({ok:false},403);
  const body=JSON.parse(raw) as Data,at=body.at,nonce=body.nonce;
  if(body.v!==1||body.aud!==new URL(request.url).origin||typeof at!=="number"||Math.abs(now-at)>skewMs||
   typeof nonce!=="string"||!/^[\w-]{22,64}$/.test(nonce)||typeof body.actor!=="string"||!/^staff:\d{1,12}$/.test(body.actor))return reply({ok:false},403);
  const [,used]=await db.batch([
   db.prepare("DELETE FROM saas_control_requests WHERE nonce IN (SELECT nonce FROM saas_control_requests WHERE expires_at_ms<? LIMIT 64)").bind(now),
   db.prepare("INSERT OR IGNORE INTO saas_control_requests(nonce,expires_at_ms) VALUES(?,?)").bind(nonce,now+3*skewMs)
  ]);
  if(used.meta.changes!==1)return reply({ok:false,nonce,error:"replayed"},409);
  const call:Call={db,issuer,actor:body.actor,now,vault:env.SMS_VAULT_ROOT_KEY},op=String(body.op),data=(body.data&&typeof body.data==="object"?body.data:{}) as Data;
  try{
   if(Object.hasOwn(reads,op))return reply({ok:true,nonce,data:await reads[op](call,data)});
   if(!Object.hasOwn(writes,op))return reply({ok:false,nonce,error:"unknown_operation"},400);
   const made=await writes[op](call,data);
   return reply({ok:true,nonce,data:made??null});
  }catch(error){
   if(error instanceof Refused)return reply({ok:false,nonce,error:error.message},error.status);
   return reply({ok:false,nonce,error:"unavailable"},503);
  }
 }catch{return reply({ok:false},503);}
}
