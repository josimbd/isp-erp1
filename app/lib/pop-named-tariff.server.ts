import {installationTenant} from "./installation-identity.server";
import {monthDays,parseTariffDraft,tariffRechargeDuration,type NamedTariff,type TariffDraft,type TariffPackage,type TariffPop,type TariffType} from "./pop-named-tariff";

// Route authentication remains authoritative. The module accepts only the
// installation identity contract and the already-authenticated actor fields it needs.
type TariffEnv=Parameters<typeof installationTenant>[0];
type TariffActor={staffId:number;role:string};
type CatalogPackage={id:number;name:string;price:number;duration_days:number;router_id:number|null;protocol:string|null;profile:string|null};
type Router={id:number;name:string;branch_id:number|null;pop_id:number|null};
type Profile={router_id:number;profile_name:string};
type Rate=[number,number,number,number];
type ExpectedRate={packageId:number;scope:string;rate:Rate|null};
type RevisionRow={tariff_id:string;revision:number;name:string;tariff_type:TariffType;apply_minimum:number;pops_json:string;packages_json:string;changed_at_ms:number;actor_name:string|null;created_at_ms:number;creator_name:string|null;effective_to_ms?:number|null};
type Catalog={pops:TariffPop[];packages:CatalogPackage[];routers:Router[];profiles:Profile[]};
export type NamedTariffPreview={draft:TariffDraft;token:string;assignments:{pop:string;package:string;source:string;before:Rate|null;after:Rate}[]};
export type NamedTariffQuote={tariff:string;pop:string;package:string;minimum:number;validity:number;days:number;fullTerm:boolean;fullTermRates:Rate|null};
export type NamedTariffWorkspace={ready:boolean;groups:NamedTariff[];catalog:Catalog|null;edit:NamedTariff|null;creating:boolean;history:NamedTariff[];historyId:string|null;page:number;more:boolean;historyPage:number;historyMore:boolean;q:string;server:number|null;packageId:number|null;currentMonthDays:number};
const error=(message:string,status=400)=>new Response(message,{status,headers:{"Cache-Control":"private, no-store"}});
const missing=(e:unknown)=>/no such table: (?:main\.)?pop_named_tariff_revisions\b/i.test(String(e));
const owner=async(db:D1Database,actor:TariffActor)=>["admin","super_admin"].includes(actor.role)&&!!await db.prepare(`SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id
 WHERE s.id=? AND s.role=? AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1
 AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=s.id)
 AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=s.id)`).bind(actor.staffId,actor.role).first();
async function access(env:TariffEnv,actor:TariffActor){
 if(!await owner(env.DB,actor))throw error("Head-office tariff administrator required.",403);
 return installationTenant(env);
}
const pageNumber=(value:string|null)=>/^[1-9]\d{0,5}$/.test(value??"")?Number(value):1;
const numberFilter=(value:string|null)=>/^[1-9]\d{0,14}$/.test(value??"")&&Number.isSafeInteger(Number(value))?Number(value):null;
const uuid=(value:string|null)=>value!==null&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)?value:null;
const empty=(params:URLSearchParams):NamedTariffWorkspace=>({ready:false,groups:[],catalog:null,edit:null,creating:false,history:[],historyId:null,page:1,more:false,historyPage:1,historyMore:false,q:String(params.get("q")??"").slice(0,120),server:null,packageId:null,currentMonthDays:monthDays()});
const project=(r:RevisionRow):NamedTariff=>({id:r.tariff_id,revision:r.revision,name:r.name,type:r.tariff_type,applyMinimum:r.apply_minimum===1,pops:JSON.parse(r.pops_json),packages:JSON.parse(r.packages_json),createdAt:r.created_at_ms,createdBy:r.creator_name??"—",changedAt:r.changed_at_ms,changedBy:r.actor_name??"—",effectiveTo:r.effective_to_ms??null});
const rowsSql=`SELECT r.*,r.changed_by_name actor_name,initial.changed_at_ms created_at_ms,initial.changed_by_name creator_name
 FROM pop_named_tariff_revisions r JOIN pop_named_tariff_revisions initial ON initial.tenant_id=r.tenant_id AND initial.tariff_id=r.tariff_id AND initial.revision=1
`;
const latest=`r.revision=(SELECT MAX(x.revision) FROM pop_named_tariff_revisions x WHERE x.tenant_id=r.tenant_id AND x.tariff_id=r.tariff_id)`;
async function current(db:D1Database,tenant:string,id:string){
 const row=await db.prepare(rowsSql+" WHERE r.tenant_id=? AND r.tariff_id=? AND "+latest).bind(tenant,id).first<RevisionRow>();
 return row?project(row):null;
}
async function catalog(db:D1Database,tenant:string):Promise<Catalog>{
 const [pops,packages,routers,profiles]=await Promise.all([
  db.prepare("SELECT id,name,branch_id,pop_mode FROM pops WHERE status='active' AND archived_at IS NULL ORDER BY name,id LIMIT 501").all<TariffPop>(),
  db.prepare("SELECT id,name,price,duration_days,mikrotik_router_id router_id,network_protocol protocol,mikrotik_profile_name profile FROM packages WHERE is_active=1 ORDER BY name,id LIMIT 501").all<CatalogPackage>(),
  db.prepare(`SELECT r.id,r.name,r.branch_id,r.pop_id FROM erp_mikrotik_routers r WHERE r.is_active=1
   AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id IS NOT ?)
   ORDER BY r.name,r.id LIMIT 201`).bind(tenant).all<Router>(),
  db.prepare(`SELECT p.router_id,p.profile_name FROM mikrotik_ppp_profiles p JOIN erp_mikrotik_routers r ON r.id=p.router_id AND r.is_active=1
   WHERE NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id IS NOT ?)
   ORDER BY p.router_id,p.profile_name LIMIT 1001`).bind(tenant).all<Profile>()
 ]);
 if(pops.results.length>500||packages.results.length>500||routers.results.length>200||profiles.results.length>1000)throw error("Catalog is too large for this editor; use a reviewed paginated catalog selection.",503);
 return {pops:pops.results,packages:packages.results,routers:routers.results,profiles:profiles.results};
}
export async function namedTariffWorkspace(env:TariffEnv,actor:TariffActor,params:URLSearchParams):Promise<NamedTariffWorkspace|null>{
 if(!await owner(env.DB,actor))return null;
 const tenant=await installationTenant(env),db=env.DB,result=empty(params);
 try{
  const page=pageNumber(params.get("page")),editId=uuid(params.get("edit")),historyId=uuid(params.get("history")),historyPage=pageNumber(params.get("history_page"));
  const creating=params.get("create")==="1",server=numberFilter(params.get("server")),packageId=numberFilter(params.get("package"));
  const q=result.q.trim();
  const groups=await db.prepare(rowsSql+" WHERE r.tenant_id=? AND "+latest+
   " AND (?='' OR instr(lower(r.name),lower(?))>0 OR EXISTS(SELECT 1 FROM json_each(r.pops_json) p WHERE instr(lower(json_extract(p.value,'$.name')),lower(?))>0)) ORDER BY r.changed_at_ms DESC,r.tariff_id LIMIT 51 OFFSET ?")
   .bind(tenant,q,q,q,(page-1)*50).all<RevisionRow>();
  const [editor,edit,history]=await Promise.all([
   creating||editId||historyId?catalog(db,tenant):null,
   editId?current(db,tenant,editId):null,
   historyId?db.prepare(`WITH revisions AS (
    SELECT r.*,LEAD(r.changed_at_ms) OVER(PARTITION BY r.tenant_id,r.tariff_id ORDER BY r.revision) effective_to_ms
    FROM pop_named_tariff_revisions r WHERE r.tenant_id=? AND r.tariff_id=?)
    SELECT r.*,r.changed_by_name actor_name,initial.changed_at_ms created_at_ms,initial.changed_by_name creator_name
    FROM revisions r JOIN pop_named_tariff_revisions initial ON initial.tenant_id=r.tenant_id AND initial.tariff_id=r.tariff_id AND initial.revision=1
    WHERE EXISTS(SELECT 1 FROM json_each(r.packages_json) p WHERE (? IS NULL OR json_extract(p.value,'$.serverId')=?) AND (? IS NULL OR json_extract(p.value,'$.packageId')=?))
    ORDER BY r.revision DESC LIMIT 21 OFFSET ?`).bind(tenant,historyId,server,server,packageId,packageId,(historyPage-1)*20).all<RevisionRow>():null
  ]);
  if(editId&&!edit)throw error("Tariff not found.",404);
  return {...result,ready:true,groups:groups.results.slice(0,50).map(project),catalog:editor,edit,creating,historyId,history:history?.results.slice(0,20).map(project)??[],page,more:groups.results.length>50,historyPage,historyMore:(history?.results.length??0)>20,server,packageId};
 }catch(e){if(missing(e))return result;throw e;}
}
function safeDraft(f:FormData,now:Date){
 const raw=f.get("draft");
 if(typeof raw!=="string"||raw.length>16000)throw Error("Invalid tariff submission.");
 let parsed:unknown;try{parsed=JSON.parse(raw);}catch{throw Error("Invalid tariff submission.");}
 return parseTariffDraft(parsed,now);
}
function pairKey(packageId:number,scope:string){return packageId+"|"+scope;}
async function canonicalRates(db:D1Database,pairs:{packageId:number;scope:string}[]):Promise<ExpectedRate[]>{
 if(!pairs.length)return [];
 const {results}=await db.prepare(`SELECT json_extract(j.value,'$.packageId') packageId,json_extract(j.value,'$.scope') scope,
   CASE WHEN t.package_id IS NULL THEN NULL ELSE json_array(t.monthly_minor,t.buy_minor,t.sell_minor,t.use_global) END rate
   FROM json_each(?) j LEFT JOIN package_tariff_rates t ON t.package_id=json_extract(j.value,'$.packageId') AND t.scope=json_extract(j.value,'$.scope')
   ORDER BY packageId,scope`).bind(JSON.stringify(pairs)).all<{packageId:number;scope:string;rate:string|null}>();
 return results.map(r=>({...r,rate:r.rate===null?null:JSON.parse(r.rate) as Rate}));
}
function effectiveRate(rates:Map<string,Rate|null>,packageId:number,pop:TariffPop){
 const candidates=[["pop:"+pop.id,rates.get(pairKey(packageId,"pop:"+pop.id))],["branch:"+pop.branch_id,rates.get(pairKey(packageId,"branch:"+pop.branch_id))],["global",rates.get(pairKey(packageId,"global"))]] as const;
 for(const [scope,rate] of candidates)if(rate)return rate[3]===1?{source:"global",rate:rates.get(pairKey(packageId,"global"))??null}:{source:scope,rate};
 return {source:"none",rate:null};
}
async function hash(value:unknown){
 const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(value)));
 return [...new Uint8Array(bytes)].map(n=>n.toString(16).padStart(2,"0")).join("");
}
async function evaluate(env:TariffEnv,actor:TariffActor,tenant:string,draft:TariffDraft){
 const db=env.DB;
 const existing=draft.id?await current(db,tenant,draft.id):null;
 if(draft.id&&(!existing||existing.revision!==draft.revision))throw error("Tariff changed. Reload before editing.",409);
 const selection=await catalog(db,tenant);
 const pops=draft.popIds.map(id=>selection.pops.find(p=>p.id===id));
 if(pops.some(p=>!p))throw Error("Selected POP is unavailable.");
 const selected=pops as TariffPop[];
 const packages:TariffPackage[]=draft.packages.map(row=>{
  const pkg=selection.packages.find(p=>p.id===row.packageId),router=selection.routers.find(r=>r.id===row.serverId);
  if(!pkg||!router||selected.some(p=>(router.pop_id!==null&&router.pop_id!==p.id)||(router.branch_id!==null&&router.branch_id!==p.branch_id)))throw Error("Selected package or server is outside the assigned POP location.");
  if(row.protocol==="pppoe"&&!selection.profiles.some(p=>p.router_id===router.id&&p.profile_name===row.profile))throw Error("Select a profile from the saved server catalog. No router request was sent.");
  return {...row,packageName:pkg.name,serverName:router.name};
 });
 const conflict=await db.prepare(`SELECT 1 FROM pop_named_tariff_revisions r WHERE r.tenant_id=? AND r.tariff_id IS NOT ? AND ${latest}
  AND (lower(r.name)=lower(?) OR (EXISTS(SELECT 1 FROM json_each(r.pops_json) p JOIN json_each(?) x ON json_extract(p.value,'$.id')=x.value)
   AND EXISTS(SELECT 1 FROM json_each(r.packages_json) p JOIN json_each(?) x ON json_extract(p.value,'$.packageId')=x.value))) LIMIT 1`)
  .bind(tenant,draft.id,draft.name,JSON.stringify(draft.popIds),JSON.stringify(packages.map(p=>p.packageId))).first();
 if(conflict)throw error("Another named tariff already uses this name or POP/package pair.",409);
 const pairs=new Map<string,{packageId:number;scope:string}>();
 for(const p of selected)for(const k of packages)for(const scope of ["global",...(p.branch_id!==null?["branch:"+p.branch_id]:[]),"pop:"+p.id])pairs.set(pairKey(k.packageId,scope),{packageId:k.packageId,scope});
 const expected=await canonicalRates(db,[...pairs.values()]);
 const rates=new Map(expected.map(r=>[pairKey(r.packageId,r.scope),r.rate]));
 const assignments=selected.flatMap(pop=>packages.map(pkg=>{
  const prior=effectiveRate(rates,pkg.packageId,pop);
  return {pop:pop.name,package:pkg.packageName,source:prior.source,before:prior.rate,after:[pkg.monthlyMinor,pkg.buyMinor,pkg.sellMinor,0] as Rate};
 }));
 const token=await hash({tenant,actor:actor.staffId,draft,pops:selected,packages,expected});
 return {preview:{draft,token,assignments} as NamedTariffPreview,pops:selected,packages,expected,existing};
}
async function quote(env:TariffEnv,tenant:string,f:FormData,now:Date):Promise<NamedTariffQuote>{
 const id=uuid(String(f.get("tariff_id")??"")),popId=numberFilter(String(f.get("pop_id")??"")),packageId=numberFilter(String(f.get("package_id")??""));
 if(!id||!popId||!packageId)throw Error("Select a tariff, assigned POP and package.");
 const group=await current(env.DB,tenant,id);
 const policy=group?.packages.find(p=>p.packageId===packageId);
 if(!group||!policy||!group.pops.some(p=>p.id===popId))throw error("Tariff assignment not found.",404);
 const pop=await env.DB.prepare("SELECT id,name,branch_id,pop_mode FROM pops WHERE id=? AND status='active' AND archived_at IS NULL").bind(popId).first<TariffPop>();
 if(!pop)throw error("POP unavailable.",409);
 const available=await catalog(env.DB,tenant);
 const router=available.routers.find(r=>r.id===policy.serverId);
 if(!router||!available.packages.some(p=>p.id===packageId)||(router.pop_id!==null&&router.pop_id!==pop.id)||(router.branch_id!==null&&router.branch_id!==pop.branch_id)||policy.protocol==="pppoe"&&!available.profiles.some(p=>p.router_id===router.id&&p.profile_name===policy.profile))throw error("Tariff binding needs review.",409);
 const days=f.get("days");
 if(typeof days!=="string"||!/^\d{1,4}$/.test(days))throw Error("Enter whole service days.");
 const duration=tariffRechargeDuration(group.type,policy,group.applyMinimum,pop.pop_mode,Number(days),now);
 const rows=await canonicalRates(env.DB,["global",...(pop.branch_id!==null?["branch:"+pop.branch_id]:[]),"pop:"+pop.id].map(scope=>({packageId,scope})));
 return {tariff:group.name,pop:pop.name,package:policy.packageName,...duration,fullTermRates:effectiveRate(new Map(rows.map(r=>[pairKey(r.packageId,r.scope),r.rate])),packageId,pop).rate};
}
export async function namedTariffAction(env:TariffEnv,actor:TariffActor,f:FormData,now=new Date()){
 const tenant=await access(env,actor);
 try{
  const intent=String(f.get("intent"));
  if(intent==="pop-tariff-quote")return {quote:await quote(env,tenant,f,now)};
  const draft=safeDraft(f,now);
  const data=await evaluate(env,actor,tenant,draft);
  if(intent==="pop-tariff-preview")return {preview:data.preview};
  if(intent!=="pop-tariff-save")throw error("Unknown tariff action.",400);
  if(f.get("confirm_rates")!=="on"||f.get("preview_token")!==data.preview.token)throw error("Review the current rates and confirm again before saving.",409);
  const prior=data.existing;
  if(prior&&prior.name===draft.name&&prior.type===draft.type&&prior.applyMinimum===draft.applyMinimum
    &&JSON.stringify(prior.pops)===JSON.stringify(data.pops)&&JSON.stringify(prior.packages)===JSON.stringify(data.packages)
    &&data.preview.assignments.every(a=>a.source.startsWith("pop:")&&JSON.stringify(a.before)===JSON.stringify(a.after)))
   return {message:"No tariff or rate changes to save."};
  const tariffId=draft.id??crypto.randomUUID(),revision=draft.revision+1,at=Math.max(now.getTime(),(data.existing?.changedAt??0)+1);
  // One write is guarded by SQLite and atomically updates selected canonical
  // POP-specific rates + the audit receipt. Existing other rates never reset.
  const staff=await env.DB.prepare("SELECT name FROM staff WHERE id=?").bind(actor.staffId).first<{name:string}>();
  if(!staff?.name)throw error("Staff identity unavailable.",403);
  await env.DB.prepare(`INSERT INTO pop_named_tariff_revisions(tenant_id,tariff_id,revision,name,tariff_type,apply_minimum,changed_by,changed_by_name,changed_at_ms,pops_json,packages_json,expected_rates_json)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).bind(tenant,tariffId,revision,draft.name,draft.type,Number(draft.applyMinimum),actor.staffId,staff.name,at,JSON.stringify(data.pops),JSON.stringify(data.packages),JSON.stringify(data.expected)).run();
  return {message:"POP tariff saved. Only selected current POP/package rates changed; old settlements and unassigned rates are retained."};
 }catch(e){
  if(missing(e))throw error("Named tariff setup is pending; the existing tariff matrix remains available.",503);
  if(e instanceof Response)throw e;
  if(/named tariff (administrator|revision|name|catalog|rates)/i.test(String(e)))throw error("Tariff assignment, rate, scope or revision changed. Review and retry.",409);
  return {error:e instanceof Error?e.message:"Unable to process tariff."};
 }
}
