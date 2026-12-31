import {installationTenant} from "./installation-identity.server";
import {audit,defaultWallet,inScope,minor,optional,PAGE_SIZE,reference,suitePops,type SuiteActor} from "./branch-suite.server";
import {minimumRecharge} from "./pop-setup.server";
import type {AuthEnv} from "./auth.server";

export type WalletRow={id:number;scope:string;enabled:number;mode:string;rate_bps:number;credit_limit_minor:number;credit_expires_ms:number|null;revision:number;balance:number};
/** Wallets the staff member may see, with the balance taken from the ledger. */
export async function walletRows(env:AuthEnv,s:SuiteActor){
 const tenant=await installationTenant(env);
 return optional(s.db.prepare(`SELECT w.*,COALESCE((SELECT SUM(e.delta_minor) FROM reseller_wallet_entries e WHERE e.wallet_id=w.id),0) AS balance FROM reseller_wallets w
  LEFT JOIN pops p ON w.scope='pop:'||p.id LEFT JOIN branches b ON w.scope='branch:'||b.id
  WHERE w.tenant_id=? AND ((?=1) OR (p.id IS NOT NULL AND ${inScope("p.branch_id","p.id")}) OR (b.id IS NOT NULL AND ${inScope("b.id","0")}))`)
  .bind(tenant,s.binds[0],...s.binds,...s.binds).all<WalletRow>()).then(r=>r?.results??null);
}
/** Own branches whose wallet the staff member may see. */
export async function walletBranches(s:SuiteActor){
 return (await s.db.prepare(`SELECT b.id,b.branch_code,b.name,b.status FROM branches b WHERE ${inScope("b.id","0")} ORDER BY b.name`).bind(...s.binds).all<{id:number;branch_code:string;name:string;status:string}>()).results;
}
export type MonthlyBill={scope:string;name:string;code:string;opening:number;charged:number;paid:number};
/** Postpaid bills come from the same wallet ledger. A month follows Dhaka time. */
export async function monthlyBills(env:AuthEnv,s:SuiteActor,month:string){
 const tenant=await installationTenant(env),at="substr(datetime(e.noted_at,'+6 hours'),1,7)";
 return (await optional(s.db.prepare(`SELECT w.scope,COALESCE(p.name,b.name) AS name,COALESCE(p.pop_code,b.branch_code) AS code,
   COALESCE(SUM(CASE WHEN ${at}<? THEN e.delta_minor END),0) AS opening,
   COALESCE(-SUM(CASE WHEN ${at}=? AND e.delta_minor<0 THEN e.delta_minor END),0) AS charged,
   COALESCE(SUM(CASE WHEN ${at}=? AND e.delta_minor>0 THEN e.delta_minor END),0) AS paid
  FROM reseller_wallets w LEFT JOIN reseller_wallet_entries e ON e.wallet_id=w.id LEFT JOIN pops p ON w.scope='pop:'||p.id LEFT JOIN branches b ON w.scope='branch:'||b.id
  WHERE w.tenant_id=? AND w.mode='postpaid' AND ((p.id IS NOT NULL AND ${inScope("p.branch_id","p.id")}) OR (b.id IS NOT NULL AND ${inScope("b.id","0")}))
  GROUP BY w.id ORDER BY name`).bind(month,month,month,tenant,...s.binds,...s.binds).all<MonthlyBill>()))?.results??[];
}
export type Recharge={id:number;scope:string;pop_name:string|null;ref:string;kind:string;delta_minor:number;noted_at:string;actor_name:string|null};
export async function rechargeRows(env:AuthEnv,s:SuiteActor,page:number,pop:number){
 const tenant=await installationTenant(env);
 return (await optional(s.db.prepare(`SELECT e.id,w.scope,COALESCE(p.name,b.name) AS pop_name,e.ref,e.kind,e.delta_minor,e.noted_at,staff.name AS actor_name FROM reseller_wallet_entries e
  JOIN reseller_wallets w ON w.id=e.wallet_id LEFT JOIN pops p ON w.scope='pop:'||p.id LEFT JOIN branches b ON w.scope='branch:'||b.id LEFT JOIN staff ON staff.id=e.actor_id
  WHERE w.tenant_id=? AND e.kind='funding' AND ((p.id IS NOT NULL AND ${inScope("p.branch_id","p.id")}) OR (b.id IS NOT NULL AND ${inScope("b.id","0")})) AND (?=0 OR p.id=?) ORDER BY e.id DESC LIMIT ? OFFSET ?`)
  .bind(tenant,...s.binds,...s.binds,pop,pop,PAGE_SIZE+1,(page-1)*PAGE_SIZE).all<Recharge>()))?.results??[];
}
export const popWallet=(env:AuthEnv,popId:number)=>walletOf(env,"pop:"+popId);
async function walletOf(env:AuthEnv,scope:string){
 return env.DB.prepare("SELECT * FROM reseller_wallets WHERE tenant_id=? AND scope=?").bind(await installationTenant(env),scope).first<WalletRow>();
}
/** A form names a POP, or an own branch. */
async function walletOwner(s:SuiteActor,f:FormData){
 const kind=f.has("branch_id")?"branch" as const:"pop" as const,id=Number(f.get(kind+"_id"));
 const row=(kind==="branch"?await walletBranches(s):await suitePops(s)).find(x=>x.id===id);
 if(!row)throw new Response(kind==="branch"?"Select a branch.":"Select a POP.",{status:404});
 return {kind,id,status:row.status,scope:kind+":"+id};
}
const manager=(s:SuiteActor)=>{if(!s.headOffice||!s.can("payments.settlement.settings"))throw new Response("Permission required",{status:403});};

export async function recharge(env:AuthEnv,s:SuiteActor,f:FormData){
 manager(s);
 const owner=await walletOwner(s,f),amount=minor(f.get("amount")),ref="operator:"+reference(f.get("reference"));
 if(!amount)throw new Response("Enter a valid amount.",{status:400});
 if(owner.kind==="pop"&&amount<await minimumRecharge(s.db,owner.id))throw new Response("The amount is below the minimum recharge of this POP.",{status:400});
 if(owner.status!=="active")throw new Response(owner.kind==="branch"?"This branch is off. Activate it before a recharge.":"This POP is suspended. Activate it before a recharge.",{status:409});
 // A branch gets a wallet only when the Super Admin chooses its billing mode.
 if(owner.kind==="pop")await s.db.batch(await defaultWallet(env,owner.scope));
 const wallet=await walletOf(env,owner.scope);
 if(!wallet&&owner.kind==="branch")throw new Response("Choose Prepaid or Postpaid for this branch first.",{status:409});
 if(!wallet?.enabled)throw new Response("This POP wallet is off.",{status:409});
 await s.db.batch([
  s.db.prepare("INSERT OR IGNORE INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,actor_id) SELECT id,?,'funding',?,? FROM reseller_wallets WHERE id=? AND enabled=1").bind(ref,amount,s.actor.staffId,wallet.id),
  s.db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'pop.wallet.recharge','branches',?,?,? WHERE changes()=1").bind(s.actor.staffId,owner.kind,String(owner.id),JSON.stringify({reference:ref,amount_minor:amount}))
 ]);
 const saved=await s.db.prepare("SELECT delta_minor,actor_id,kind FROM reseller_wallet_entries WHERE wallet_id=? AND ref=?").bind(wallet.id,ref).first<{delta_minor:number;actor_id:number;kind:string}>();
 if(saved?.delta_minor!==amount||saved.actor_id!==s.actor.staffId||saved.kind!=="funding")throw new Response("This reference is already used.",{status:409});
 return "Recharge saved.";
}
/** Commission is a head-office setting. The billing mode and credit are only for the ISP Super Admin. */
export async function saveTerms(env:AuthEnv,s:SuiteActor,f:FormData){
 manager(s);
 const owner=await walletOwner(s,f),rate=minor(f.get("commission")),asked=String(f.get("mode")??""),limit=asked==="prepaid"?0:minor(f.get("limit")??"0"),
  enabled=owner.kind==="branch"||f.get("enabled")==="on"?1:0,revision=Number(f.get("revision")||0);
 if(rate>10000)throw new Response("Commission must be 0 to 100%.",{status:400});
 if(asked&&!["prepaid","postpaid"].includes(asked))throw new Response("Choose Prepaid or Postpaid.",{status:400});
 const existing=await walletOf(env,owner.scope),current=existing??{mode:"prepaid",credit_limit_minor:0,revision:0};
 const limitChanged=limit!==(current.mode==="postpaid"?current.credit_limit_minor:0),mode=asked||(limitChanged?(limit?"postpaid":"prepaid"):current.mode);
 const changed=limitChanged||mode!==current.mode;
 if((changed||(owner.kind==="branch"&&!existing))&&!s.superAdmin)throw new Response("Only the ISP Super Admin can set the billing mode or a credit limit.",{status:403});
 if(changed&&mode==="postpaid"&&!limit)throw new Response("Postpaid needs a credit limit.",{status:400});
 await s.db.batch(await defaultWallet(env,owner.scope));
 const wallet=(await walletOf(env,owner.scope))!;
 if(revision&&revision!==wallet.revision)throw new Response("The wallet changed. Reload and try again.",{status:409});
 const [saved]=await s.db.batch([
  s.db.prepare(`UPDATE reseller_wallets SET mode=?,credit_limit_minor=?,credit_expires_ms=CASE WHEN ?=1 THEN NULL ELSE credit_expires_ms END,rate_bps=?,enabled=?,revision=revision+1 WHERE id=? AND revision=?`)
   .bind(mode,changed?limit:wallet.credit_limit_minor,changed?1:0,rate,enabled,wallet.id,wallet.revision),
  audit(s,"pop.wallet.terms",owner.kind,owner.id,{mode,previous_mode:existing?.mode??null,rate_bps:rate,credit_limit_minor:limit,enabled,previous_limit_minor:wallet.credit_limit_minor})
 ]);
 if(saved.meta.changes!==1)throw new Response("The wallet changed. Reload and try again.",{status:409});
 return "Saved.";
}
