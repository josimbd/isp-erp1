import type {PopFiles} from "./pop-identity.server";
import {hashPassword,hasPermission,type AuthEnv,type StaffSession} from "./auth.server";
import {CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL} from "./db";
import {defaultWallet,minor,optional} from "./branch-suite.server";
import {canAccessPopSection} from "./pop-authorization.server.mjs";

export type PopProfile={pop_id:number;email:string|null;other_phone:string|null;district:string|null;upazila:string|null;minimum_recharge_minor:number;username_prefix:string|null;logo_asset:string|null;has_nid_number:number;has_nid_front:number;has_nid_back:number};
const text=(f:FormData,key:string,max:number)=>String(f.get(key)??"").trim().slice(0,max);
const refuse=(message:string,status=400)=>new Response(message,{status});
const validEmail=(value:string)=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

/** Null means the database update is not applied yet. */
export async function popProfiles(db:D1Database){
 return (await optional(db.prepare(`SELECT pop_id,email,other_phone,district,upazila,minimum_recharge_minor,username_prefix,logo_asset,
  nid_number_ciphertext IS NOT NULL AS has_nid_number,nid_front_key IS NOT NULL AS has_nid_front,nid_back_key IS NOT NULL AS has_nid_back FROM pop_profiles`).all<PopProfile>()))?.results??null;
}
export async function minimumRecharge(db:D1Database,popId:number){
 return (await optional(db.prepare("SELECT minimum_recharge_minor FROM pop_profiles WHERE pop_id=?").bind(popId).first<{minimum_recharge_minor:number}>()))?.minimum_recharge_minor??0;
}
type PopLogin={pop_id:number;staff_id:number;login_id:string;login_enabled:number};
// Only a login that belongs to one POP and nothing else is managed from the POP list.
const popLoginSql=`SELECT scope.pop_id,s.id AS staff_id,COALESCE(c.login_id,s.email) AS login_id,COALESCE(c.login_enabled,1) AS login_enabled
 FROM enterprise_staff_scopes scope JOIN staff s ON s.id=scope.staff_id JOIN staff_auth a ON a.staff_id=s.id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id
 WHERE scope.pop_id IS NOT NULL AND s.is_active=1 AND s.role NOT IN ('admin','super_admin') AND (SELECT COUNT(*) FROM enterprise_staff_scopes other WHERE other.staff_id=s.id)=1`;
export const popLogin=(db:D1Database,popId:number)=>db.prepare(popLoginSql+" AND scope.pop_id=? ORDER BY login_enabled DESC,s.id LIMIT 1").bind(popId).first<PopLogin>();
/** Gives a POP its own login the first time the Super Admin opens it. Nobody knows the password until it is reset. */
export async function ensurePopLogin(db:D1Database,actor:StaffSession,popId:number){
 const saved=await popLogin(db,popId);
 if(saved)return saved;
 const pop=await db.prepare("SELECT pop_code,name,branch_id FROM pops WHERE id=?").bind(popId).first<{pop_code:string;name:string;branch_id:number|null}>();
 if(!pop)throw refuse("Select a POP.",404);
 const secret=crypto.randomUUID()+crypto.randomUUID(),f=new FormData();
 for(const [key,value] of Object.entries({email:`pop-${popId}@pop-login.invalid`,username:`pop-${popId}-login`,role_key:"pop_admin",password:secret,confirm_password:secret}))f.set(key,value);
 try{await db.batch(await loginWrites(db,actor,f,{code:pop.pop_code,name:pop.name,branch:pop.branch_id}));}
 catch(error){
  // A second click may have created it already.
  const other=await popLogin(db,popId);
  if(other)return other;
  if(error instanceof Response&&error.status===409)throw refuse("This POP's login is switched off or has other areas. Check it in Staff.",409);
  if(error instanceof Response)throw refuse("Turn on the POP Admin role first, or create a login in Edit POP.",409);
  throw error;
 }
 return popLogin(db,popId);
}
/** Extra columns of the POP list. Every part follows the permission its own page needs. */
export async function popListDetails(db:D1Database,actor:StaffSession,can:{headOffice:boolean;clients:boolean;network:boolean}){
 const allowed=can.headOffice?"1":"EXISTS(SELECT 1 FROM enterprise_staff_scopes mine WHERE mine.staff_id=? AND mine.branch_id IS pop.branch_id AND (mine.pop_id IS NULL OR mine.pop_id=pop.id))";
 const read=async<T,>(sql:string)=>{const q=db.prepare(sql);return (await optional((can.headOffice?q:q.bind(actor.staffId)).all<T>()))?.results??[];};
 const [left,servers,rates,logins,changes]=await Promise.all([
  can.clients?read<{id:number;n:number}>(`SELECT pop.id,COUNT(*) AS n FROM customers c LEFT JOIN packages p ON p.id=c.package_id
   JOIN erp_mikrotik_routers directory_router ON ${CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL}
   JOIN pops pop ON pop.id=directory_router.pop_id AND pop.branch_id IS directory_router.branch_id
   WHERE c.archived_at IS NULL AND (lower(trim(COALESCE(c.status,'')))='left' OR lower(trim(COALESCE(c.billing_status,'')))='left') AND ${allowed} GROUP BY pop.id`):[],
  can.network?read<{id:number;names:string}>(`SELECT pop.id,group_concat(r.name,', ') AS names FROM erp_mikrotik_routers r JOIN pops pop ON pop.id=r.pop_id WHERE r.is_active=1 AND ${allowed} GROUP BY pop.id`):[],
  can.headOffice?read<{id:number;n:number}>("SELECT CAST(substr(scope,5) AS INTEGER) AS id,COUNT(*) AS n FROM package_tariff_rates WHERE scope LIKE 'pop:%' AND use_global=0 GROUP BY scope"):[],
  can.headOffice?read<PopLogin>(popLoginSql+" ORDER BY login_enabled,s.id"):[],
  can.headOffice&&hasPermission(actor,"audit.view")?read<{entity_id:string;action:string;created_at:string;actor:string|null}>(`SELECT a.entity_id,a.action,a.created_at,s.name AS actor FROM erp_audit_logs a LEFT JOIN staff s ON s.id=a.actor_staff_id
   WHERE a.module='branches' AND a.entity_type='pop' ORDER BY a.created_at DESC,a.id DESC LIMIT 200`):[]
 ]);
 return {left,servers,rates,logins,changes,sections:(["payments","settlement","notice"] as const).filter(section=>canAccessPopSection(actor,section))};
}
/** What Head Office may choose while adding a POP. */
export async function popSetupChoices(db:D1Database,actor:StaffSession){
 const [roles,tariffs]=await Promise.all([
  db.prepare("SELECT role_key,role_name FROM roles WHERE is_active=1 AND role_key NOT IN ('admin','super_admin') ORDER BY role_name").all<{role_key:string;role_name:string}>(),
  optional(db.prepare(`SELECT r.scope,COALESCE(p.name,b.name) AS name,COUNT(*) AS plans FROM package_tariff_rates r
   LEFT JOIN pops p ON r.scope='pop:'||p.id LEFT JOIN branches b ON r.scope='branch:'||b.id
   WHERE r.scope<>'global' AND COALESCE(p.name,b.name) IS NOT NULL GROUP BY r.scope ORDER BY name`).all<{scope:string;name:string;plans:number}>())
 ]);
 return {roles:roles.results,tariffs:tariffs?.results??[],credit:canSetCredit(actor)};
}
const canSetCredit=(actor:StaffSession)=>actor.role==="super_admin"&&hasPermission(actor,"payments.settlement.settings");

/** Extra Add/Edit POP fields. Forms without them keep working and change nothing here. */
export async function profileWrites(db:D1Database,actor:StaffSession,f:FormData,popCode:string,headOffice:boolean,files:PopFiles){
 if(!f.has("profile"))return [];
 if(!await popProfiles(db))throw refuse("Setup is pending. Apply the Branch & POPs database update first.",503);
 const email=text(f,"email",254).toLowerCase(),minimum=f.get("minimum_recharge")?minor(f.get("minimum_recharge")):0;
 if(email&&!validEmail(email))throw refuse("Enter a valid email address.");
 if(minimum&&!headOffice)throw refuse("Only Head Office can set the minimum recharge.",403);
 const prefix=text(f,"username_prefix",16);
 if(prefix&&!headOffice)throw refuse("Only Head Office can set the MikroTik username prefix.",403);
 if(prefix&&!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(prefix))throw refuse("The prefix can have letters, numbers, dots, dashes and underscores, such as jtr_.");
 if(prefix&&await db.prepare("SELECT 1 FROM pop_profiles f JOIN pops p ON p.id=f.pop_id WHERE lower(f.username_prefix)=lower(?) AND p.pop_code<>?").bind(prefix,popCode).first())throw refuse("Another POP already uses this prefix.",409);
 // The previous statement must have saved. A stale edit then writes nothing here either.
 return [db.prepare(`INSERT INTO pop_profiles(pop_id,email,other_phone,district,upazila,minimum_recharge_minor,username_prefix,logo_asset,nid_number_ciphertext,nid_front_key,nid_back_key,updated_by)
  SELECT id,?,?,?,?,?,?,?,?,?,?,? FROM pops WHERE pop_code=? AND changes()=1
  ON CONFLICT(pop_id) DO UPDATE SET email=excluded.email,other_phone=excluded.other_phone,district=excluded.district,upazila=excluded.upazila,
   minimum_recharge_minor=excluded.minimum_recharge_minor,username_prefix=excluded.username_prefix,
   logo_asset=CASE WHEN ?=1 THEN NULL ELSE COALESCE(excluded.logo_asset,logo_asset) END,nid_number_ciphertext=COALESCE(excluded.nid_number_ciphertext,nid_number_ciphertext),
   nid_front_key=COALESCE(excluded.nid_front_key,nid_front_key),nid_back_key=COALESCE(excluded.nid_back_key,nid_back_key),updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP`)
  .bind(email||null,text(f,"other_phone",30)||null,text(f,"district",100)||null,text(f,"upazila",100)||null,minimum,prefix||null,files.logo,files.nidNumber,files.front,files.back,actor.staffId,popCode,f.get("remove_logo")==="on"&&!files.logo?1:0)];
}

/** Credit, plan rates and the first login. Everything is saved with the POP, or nothing is. */
export async function newPopWrites(env:AuthEnv,actor:StaffSession,f:FormData,pop:{code:string;name:string;branch:number|null},headOffice:boolean){
 const db=env.DB,writes:D1PreparedStatement[]=[],limit=f.get("credit_limit")?minor(f.get("credit_limit")):0,tariff=text(f,"tariff_from",40),login=f.get("create_login")==="on";
 if((limit||tariff||login)&&!headOffice)throw refuse("Head-office administrator required.",403);
 if(limit){
  if(!canSetCredit(actor))throw refuse("Only the ISP Super Admin can set a credit limit.",403);
  const [installation]=await defaultWallet(env,"");
  writes.push(installation,db.prepare(`INSERT INTO reseller_wallets(tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled)
   SELECT i.tenant_id,'pop:'||p.id,'postpaid',0,?,1 FROM reseller_wallet_installation i JOIN pops p ON p.pop_code=? WHERE i.singleton=1`).bind(limit,pop.code));
 }
 if(tariff){
  if(!await optional(db.prepare("SELECT 1 FROM package_tariff_rates WHERE scope=? AND scope<>'global' LIMIT 1").bind(tariff).first()))throw refuse("Select plan rates that are saved.");
  writes.push(db.prepare(`INSERT INTO package_tariff_rates(package_id,scope,buy_minor,sell_minor,monthly_minor,use_global)
   SELECT r.package_id,'pop:'||p.id,r.buy_minor,r.sell_minor,r.monthly_minor,r.use_global FROM package_tariff_rates r JOIN pops p ON p.pop_code=? WHERE r.scope=?`).bind(pop.code,tariff));
 }
 if(login)writes.push(...await loginWrites(db,actor,f,pop));
 return writes;
}
export async function loginWrites(db:D1Database,actor:StaffSession,f:FormData,pop:{code:string;name:string;branch:number|null}){
 const email=text(f,"email",254).toLowerCase(),username=text(f,"username",32).toLowerCase(),password=String(f.get("password")??""),role=text(f,"role_key",80);
 if(!validEmail(email))throw refuse("Enter an email address for the login.");
 if(!/^[a-z][a-z0-9._-]{3,31}$/.test(username)||["admin","root","system","support","superadmin"].includes(username))throw refuse("The username must start with a letter and have 4 to 32 letters, numbers, dots, dashes or underscores.");
 if(password.length<10||password.length>256)throw refuse("The password must have at least 10 characters.");
 if(password!==f.get("confirm_password"))throw refuse("The two passwords do not match.");
 if(["admin","super_admin"].includes(role)||!await db.prepare("SELECT 1 FROM roles WHERE role_key=? AND is_active=1").bind(role).first())throw refuse("Select a role for the login.");
 const taken=await db.prepare(`SELECT EXISTS(SELECT 1 FROM staff WHERE lower(email) IN (?,?)) OR EXISTS(SELECT 1 FROM hrm_staff_account_controls WHERE lower(login_id)=?)
  OR EXISTS(SELECT 1 FROM customers WHERE lower(trim(portal_username))=?) AS used`).bind(email,username,username,username).first<{used:number}>();
 if(taken?.used)throw refuse("This email or username is already used.",409);
 const hashed=await hashPassword(password),name=text(f,"contact_person",120)||pop.name,member="(SELECT id FROM staff WHERE lower(email)=?)";
 return [
  db.prepare("INSERT INTO staff(name,email,phone,role,is_active) VALUES(?,?,?,'staff',1)").bind(name,email,text(f,"phone",30)||null),
  db.prepare(`INSERT INTO staff_auth(staff_id,password_hash,password_salt,iterations) VALUES(${member},?,?,?)`).bind(email,hashed.passwordHash,hashed.passwordSalt,hashed.iterations),
  db.prepare(`INSERT INTO hrm_staff_account_controls(staff_id,login_id,password_created_at,changed_by) VALUES(${member},?,datetime('now'),?)`).bind(email,username,actor.staffId),
  db.prepare(`INSERT INTO staff_role_assignments(staff_id,role_id,assigned_by) SELECT ${member},id,? FROM roles WHERE role_key=?`).bind(email,actor.staffId,role),
  // This login sees only its own POP.
  pop.branch?db.prepare(`INSERT INTO staff_branch_scopes(staff_id,branch_id,pop_id,assigned_by) SELECT ${member},branch_id,id,? FROM pops WHERE pop_code=?`).bind(email,actor.staffId,pop.code)
   :db.prepare(`INSERT INTO staff_direct_pop_scopes(staff_id,pop_id,assigned_by) SELECT ${member},id,? FROM pops WHERE pop_code=?`).bind(email,actor.staffId,pop.code),
  db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'pop.login.create','security','staff',CAST(${member} AS TEXT),?)`).bind(actor.staffId,email,JSON.stringify({pop_code:pop.code,role_key:role}))
 ];
}
