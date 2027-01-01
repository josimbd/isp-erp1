import {getStaffSession,hasPermission,type AuthEnv} from "./auth.server";
import {CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL} from "./db";
import {headquarters} from "./package-network.server";
import {installationTenant} from "./installation-identity.server";

export const PAGE_SIZE=50;
/** Every Branch & POPs page starts here. Unassigned staff see no rows. */
export async function suiteActor(env:AuthEnv,request:Request,permission:string){
 const actor=await getStaffSession(env,request);
 if(!actor)throw new Response("Staff sign-in required",{status:401});
 if(!hasPermission(actor,permission))throw new Response("Permission required",{status:403});
 const headOffice=await headquarters(env.DB,actor);
 return {db:env.DB,actor,headOffice,superAdmin:headOffice&&actor.role==="super_admin",
  can:(key:string)=>hasPermission(actor,key),binds:[headOffice?1:0,actor.staffId] as [number,number]};
}
export type SuiteActor=Awaited<ReturnType<typeof suiteActor>>;
/** Bind actor.binds once for each use. */
export const inScope=(branch:string,pop:string)=>`(?=1 OR EXISTS(SELECT 1 FROM enterprise_staff_scopes mine WHERE mine.staff_id=?
 AND mine.branch_id IS ${branch} AND (mine.pop_id IS NULL OR mine.pop_id=${pop})))`;
export const customerFrom=`customers c LEFT JOIN packages p ON p.id=c.package_id
 JOIN erp_mikrotik_routers directory_router ON ${CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL}
 LEFT JOIN pops pop ON pop.id=directory_router.pop_id LEFT JOIN branches branch ON branch.id=directory_router.branch_id`;
export const customerScope=inScope("directory_router.branch_id","directory_router.pop_id");

export async function optional<T>(read:Promise<T>):Promise<T|null>{
 try{return await read;}catch(error){if(/no such (table|column)/i.test(String(error)))return null;throw error;}
}
export type SuitePop={id:number;name:string;pop_code:string;pop_mode:string|null;status:string;branch_id:number|null;branch_name:string|null;parent_pop_id:number|null;parent_name:string|null};
export async function suitePops(s:SuiteActor):Promise<SuitePop[]>{
 const [saved,parents,archived]=await Promise.all([
  s.db.prepare(`SELECT p.id,p.name,p.pop_code,p.pop_mode,p.status,p.branch_id,b.name AS branch_name FROM pops p
   LEFT JOIN branches b ON b.id=p.branch_id WHERE ${inScope("p.branch_id","p.id")} ORDER BY p.name`).bind(...s.binds).all<Omit<SuitePop,"parent_pop_id"|"parent_name">>(),
  optional(s.db.prepare("SELECT pop_id,parent_pop_id FROM pop_parents").all<{pop_id:number;parent_pop_id:number}>()),
  optional(s.db.prepare("SELECT id FROM pops WHERE archived_at IS NOT NULL").all<{id:number}>())
 ]);
 const gone=new Set(archived?.results.map(p=>p.id)),pops={results:saved.results.filter(p=>!gone.has(p.id))};
 const names=new Map(pops.results.map(p=>[p.id,p.name])),above=new Map(parents?.results.map(p=>[p.pop_id,p.parent_pop_id]));
 return pops.results.map(p=>{const parent=above.get(p.id)??null;return {...p,parent_pop_id:parent,parent_name:parent?names.get(parent)??null:null};});
}
export function suiteFilter(request:Request){
 const url=new URL(request.url),page=Number(url.searchParams.get("page")||1),pop=Number(url.searchParams.get("pop")||0);
 return {url,q:(url.searchParams.get("q")||"").trim().slice(0,80),
  page:Number.isSafeInteger(page)&&page>0&&page<100000?page:1,pop:Number.isSafeInteger(pop)&&pop>0?pop:0};
}
export const customerSearch="(?='' OR instr(lower(COALESCE(c.name,'')||' '||COALESCE(c.phone,'')||' '||COALESCE(c.username,'')||' '||COALESCE(c.client_code,'')),lower(?))>0)";

export function minor(value:FormDataEntryValue|null){
 const raw=String(value??"").trim();
 if(!/^\d{1,9}(?:\.\d{1,2})?$/.test(raw))throw new Response("Enter a valid amount.",{status:400});
 return Math.round(Number(raw)*100);
}
export function wholeNumber(value:FormDataEntryValue|null,max=Number.MAX_SAFE_INTEGER){
 const n=Number(value);
 if(!/^[1-9]\d*$/.test(String(value??"").trim())||!Number.isSafeInteger(n)||n>max)throw new Response("Enter a valid number.",{status:400});
 return n;
}
export function reference(value:FormDataEntryValue|null){
 const ref=String(value??"").trim();
 if(!/^[\w./-]{1,72}$/.test(ref))throw new Response("Enter a reference using letters, numbers, dot, slash or dash.",{status:400});
 return ref;
}
export const audit=(s:SuiteActor,action:string,type:string,id:string|number,after:unknown)=>
 s.db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'branches',?,?,?)")
  .bind(s.actor.staffId,action,type,String(id),JSON.stringify(after));

/** Known database refusals become a clear answer. Anything else stays an error. */
export const refusals:[RegExp,string][]=[
 [/wallet credit limit|expired wallet credit|credit (?:has )?expired/i,"The wallet balance and credit limit do not cover this amount."],
 [/POP wallet unavailable/i,"This POP wallet is off."],
 [/client expiry changed/i,"The client changed. Reload and try again."],
 [/SMS balance is too low/i,"The SMS balance is too low."],
 [/Insufficient finance account balance/i,"The account does not have enough cash."],
 [/UNIQUE constraint failed/i,"This reference is already used."],
 [/no such table/i,"Setup is pending. Apply the Branch & POPs database update first."],
];
export async function answer(work:()=>Promise<string>):Promise<{message?:string;error?:string}>{
 try{return {message:await work()};}
 catch(error){
  if(error instanceof Response){if(error.status===401)throw error;return {error:await error.text()};}
  const known=refusals.find(([test])=>test.test(String(error)));
  if(known)return {error:known[1]};
  throw error;
 }
}
/** New POP wallets are prepaid with no credit. An existing wallet is never changed. */
export async function defaultWallet(env:AuthEnv,scope:string){
 const tenant=await installationTenant(env);
 return [env.DB.prepare("INSERT OR IGNORE INTO reseller_wallet_installation(singleton,tenant_id) VALUES(1,?)").bind(tenant),
  env.DB.prepare("INSERT OR IGNORE INTO reseller_wallets(tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled) SELECT tenant_id,?,'prepaid',0,0,1 FROM reseller_wallet_installation WHERE tenant_id=?").bind(scope,tenant)];
}
