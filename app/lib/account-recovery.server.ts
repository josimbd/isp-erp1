import {digestHex,hashPassword,type AuthEnv} from "./auth.server";
import {setClientPassword} from "./client-auth.server";
import {recoveryWays,sendRecoveryCodeResult,type RecoveryDelivery,type RecoveryEnv as DeliveryEnv} from "./recovery-code.server";
import {telegramChat} from "./telegram-link.server";

// Delivery belongs to recovery-code.server: this ISP's own channels and the SMS
// gateway it has switched on come first, then the platform's default.
export type RecoveryEnv=AuthEnv&DeliveryEnv;
type Account={kind:"staff"|"client";id:number;login:string;phone:string|null;email:string|null};

const CODE_MINUTES=10,MAX_TRIES=5,CODES_PER_HOUR=5;
const first=(s:string|null|undefined)=>s?.trim()||null;
export function localMobile(value:string):string|null{
 return /^(?:00)?(?:88)?(01[3-9]\d{8})$/.exec(value.replace(/[\s+()-]/g,""))?.[1]??null;
}
const isEmail=(s:string)=>/^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(s);

async function ispName(db:D1Database){
 try{const {published}=await import("./ui-settings.server");return (await published(db))?.config?.branding?.companyName?.trim().slice(0,40)||"ISP ERP";}
 catch{return "ISP ERP";}
}
export const recoveryChannels=(env:RecoveryEnv)=>recoveryWays(env).catch(()=>({sms:false,email:false,telegram:false}));

const STAFF=`SELECT s.id,COALESCE(c.login_id,s.email) login,s.phone,s.email FROM staff s JOIN staff_auth a ON a.staff_id=s.id
 LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE s.is_active=1 AND COALESCE(c.login_enabled,1)=1 AND `;
const CLIENT=`SELECT c.id,c.client_code login,c.phone,c.email FROM customers c JOIN customer_portal_auth a ON a.customer_id=c.id
 WHERE c.status='active' AND a.is_enabled=1 AND c.client_code IS NOT NULL AND `;
/** Accounts that can sign in and match what was typed. At most 6 of each kind. */
async function findAccounts(db:D1Database,identity:string):Promise<Account[]>{
 const mobile=localMobile(identity),email=isEmail(identity),low=identity.toLowerCase();
 const [staffSql,clientSql,args]=mobile?["replace(replace(replace(s.phone,'+',''),' ',''),'-','') IN (?1,?2)","(c.phone IN (?1,?2,'+'||?2) OR upper(c.client_code)=?1)",[mobile,"88"+mobile]]
  :email?["(lower(trim(s.email))=?1 OR lower(c.login_id)=?1)","lower(trim(c.email))=?1",[low]]
  :["lower(COALESCE(c.login_id,s.email))=?1","(lower(c.client_code)=?1 OR lower(trim(c.username))=?1)",[low]];
 type Row=Omit<Account,"kind">;
 const [staff,clients]=await Promise.all([db.prepare(STAFF+staffSql+" ORDER BY s.id LIMIT 6").bind(...args).all<Row>(),db.prepare(CLIENT+clientSql+" ORDER BY c.id LIMIT 6").bind(...args).all<Row>()]);
 return [...staff.results.map(r=>({...r,kind:"staff" as const})),...clients.results.map(r=>({...r,kind:"client" as const}))];
}

/** Counted in one write each, so parallel requests cannot pass the limit. */
export async function allowAttempt(db:D1Database,identity:string,ip:string){
 const limit=async(value:string,max:number)=>{
  const hash=await digestHex("recovery|"+value);
  const r=await db.prepare(`INSERT INTO staff_password_reset_attempts(identity_hash) SELECT ?1
   WHERE (SELECT count(*) FROM staff_password_reset_attempts WHERE identity_hash=?1 AND created_at>datetime('now','-15 minutes'))<?2`).bind(hash,max).run();
  return r.meta.changes===1;
 };
 return await limit("ip|"+ip,20)&&await limit("id|"+(localMobile(identity)??identity.toLowerCase()),5);
}

const newCode=()=>{
 const n=new Uint32Array(1);do crypto.getRandomValues(n);while(n[0]>=4_294_000_000);
 return String(n[0]%1_000_000).padStart(6,"0");
};
const codeHash=(requestId:string,code:string)=>digestHex("recovery-code|"+requestId+"|"+code);

/** Runs after the response, so timing and wording never reveal whether an account exists. */
export async function deliverRecovery(env:RecoveryEnv,purpose:"password"|"login_id",identity:string,requestId:string){
 const db=env.DB,accounts=await findAccounts(db,identity);
 if(!accounts.length)return;
 const contact=!!localMobile(identity)||isEmail(identity),name=await ispName(db);
 const report=async(result:RecoveryDelivery)=>{
  if(result!=="accepted")await db.prepare("INSERT INTO system_logs(level,category,message) VALUES('warning','system',?)").bind(result==="unknown"?"Account recovery message acceptance is unconfirmed":"Account recovery message was not accepted by the gateway").run();
 };
 if(purpose==="login_id"||contact&&accounts.length>1){
  // Only the owner of that exact mobile or email receives the list.
  if(!contact)return;
  const typed=localMobile(identity);
  // A login ID that looks like an email or mobile is not proof of ownership
  // of that address. Include only accounts whose recorded contact matches.
  const matching=accounts.filter(a=>typed?!!a.phone&&localMobile(a.phone)===typed:first(a.email)?.toLowerCase()===identity.toLowerCase());
  if(!matching.length)return;
  const ids=matching.slice(0,6).map(a=>a.login).join(", ");
  // WhatsApp code templates cannot carry a list, so it goes as SMS or email text.
  await report(await sendRecoveryCodeResult(env,typed?{mobile:typed}:{email:matching[0].email},ids,name+(purpose==="password"?": several accounts use this contact. Reset with your own login ID:":": your login ID is"),fetch,["sms","email"]).catch(()=>"rejected" as const));
  return;
 }
 if(accounts.length!==1)return;
 const account=accounts[0],phone=account.phone?localMobile(account.phone):null,mail=first(account.email);
 // The code goes only to contacts already on file, free channels before paid ones.
 const to={telegram:account.kind==="staff"?await telegramChat(env,account.id):null,email:mail&&isEmail(mail)?mail:null,mobile:phone};
 if(!to.telegram&&!to.email&&!to.mobile)return;
 const code=newCode(),requestHash=await digestHex(requestId);
 const saved=await db.prepare(`INSERT INTO account_recovery_codes(request_hash,account_kind,account_id,channel,code_hash,expires_at)
  SELECT ?1,?2,?3,?4,?5,datetime('now','+${CODE_MINUTES} minutes')
  WHERE (SELECT count(*) FROM account_recovery_codes WHERE account_kind=?2 AND account_id=?3 AND created_at>datetime('now','-1 hour'))<${CODES_PER_HOUR}`)
  .bind(requestHash,account.kind,account.id,to.mobile?"sms":"email",await codeHash(requestId,code)).run();
 if(saved.meta.changes!==1)return;
 // Only the newest code works.
 await db.prepare("UPDATE account_recovery_codes SET used_at=datetime('now') WHERE account_kind=? AND account_id=? AND used_at IS NULL AND request_hash<>?").bind(account.kind,account.id,requestHash).run();
 const result=await sendRecoveryCodeResult(env,to,code,`${name}: your password reset code (${CODE_MINUTES} minutes) is`).catch(()=>"rejected" as const);
 if(result==="rejected")await db.prepare("UPDATE account_recovery_codes SET used_at=datetime('now') WHERE request_hash=?").bind(requestHash).run();
 await report(result);
}

export async function completeRecovery(env:RecoveryEnv,requestId:string,code:string,password:string,meta:{ip:string;ua:string}):Promise<boolean>{
 const db=env.DB,requestHash=await digestHex(requestId);
 // Each try is counted before the code is compared.
 const row=await db.prepare(`UPDATE account_recovery_codes SET attempts=attempts+1 WHERE request_hash=? AND used_at IS NULL AND attempts<${MAX_TRIES} AND expires_at>datetime('now')
  RETURNING account_kind,account_id,code_hash`).bind(requestHash).first<{account_kind:"staff"|"client";account_id:number;code_hash:string}>();
 if(!row||row.code_hash!==await codeHash(requestId,code))return false;
 const id=Number(row.account_id),staff=row.account_kind==="staff";
 // The account may have been locked or closed after the code was sent.
 if(!await db.prepare((staff?STAFF+"s.id=?":CLIENT+"c.id=?")+" LIMIT 1").bind(id).first())return false;
 const claimed=await db.prepare("UPDATE account_recovery_codes SET used_at=datetime('now') WHERE request_hash=? AND used_at IS NULL").bind(requestHash).run();
 if(claimed.meta.changes!==1)return false;
 if(!staff){
  await setClientPassword(env,id,password);
  await db.prepare("INSERT INTO customer_audit_logs(customer_id,actor_staff_id,action,changes_json) VALUES(?,NULL,'portal_password_recovered',?)").bind(id,JSON.stringify({password:"updated",by:"client"})).run();
  return true;
 }
 const h=await hashPassword(password);
 // Moving the revocation fence signs the account out everywhere.
 await db.batch([
  db.prepare("UPDATE staff_auth SET password_hash=?,password_salt=?,iterations=? WHERE staff_id=?").bind(h.passwordHash,h.passwordSalt,h.iterations,id),
  db.prepare("INSERT INTO hrm_staff_account_controls(staff_id,revoked_after_ms,password_created_at) VALUES(?,?,datetime('now')) ON CONFLICT(staff_id) DO UPDATE SET revoked_after_ms=max(coalesce(revoked_after_ms,0),excluded.revoked_after_ms),password_created_at=excluded.password_created_at,changed_at=datetime('now')").bind(id,Date.now()),
  db.prepare("INSERT INTO staff_login_activity(staff_id,event_type,ip_address,user_agent) VALUES(?,'password_reset',?,?)").bind(id,meta.ip,meta.ua)
 ]);
 return true;
}
