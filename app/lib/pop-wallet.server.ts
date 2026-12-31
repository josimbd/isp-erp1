import {installationTenant} from "./installation-identity.server";
import {audit,defaultWallet,inScope,minor,optional,PAGE_SIZE,reference,suitePops,type SuiteActor} from "./branch-suite.server";
import {minimumRecharge} from "./pop-setup.server";
import type {AuthEnv} from "./auth.server";

export type WalletRow={id:number;scope:string;enabled:number;mode:string;rate_bps:number;credit_limit_minor:number;credit_expires_ms:number|null;revision:number;balance:number};
/** Wallets the staff member may see, with the balance taken from the ledger. */
export async function walletRows(env:AuthEnv,s:SuiteActor){
 const tenant=await installationTenant(env);
 return optional(s.db.prepare(`SELECT w.*,COALESCE((SELECT SUM(e.delta_minor) FROM reseller_wallet_entries e WHERE e.wallet_id=w.id),0) AS balance FROM reseller_wallets w
  LEFT JOIN pops p ON w.scope='pop:'||p.id WHERE w.tenant_id=? AND ((?=1) OR (p.id IS NOT NULL AND ${inScope("p.branch_id","p.id")}))`)
  .bind(tenant,s.binds[0],...s.binds).all<WalletRow>()).then(r=>r?.results??null);
}
export type Recharge={id:number;scope:string;pop_name:string|null;ref:string;kind:string;delta_minor:number;noted_at:string;actor_name:string|null};
export async function rechargeRows(env:AuthEnv,s:SuiteActor,page:number,pop:number){
 const tenant=await installationTenant(env);
 return (await optional(s.db.prepare(`SELECT e.id,w.scope,p.name AS pop_name,e.ref,e.kind,e.delta_minor,e.noted_at,staff.name AS actor_name FROM reseller_wallet_entries e
  JOIN reseller_wallets w ON w.id=e.wallet_id JOIN pops p ON w.scope='pop:'||p.id LEFT JOIN staff ON staff.id=e.actor_id
  WHERE w.tenant_id=? AND e.kind='funding' AND ${inScope("p.branch_id","p.id")} AND (?=0 OR p.id=?) ORDER BY e.id DESC LIMIT ? OFFSET ?`)
  .bind(tenant,...s.binds,pop,pop,PAGE_SIZE+1,(page-1)*PAGE_SIZE).all<Recharge>()))?.results??[];
}
export async function popWallet(env:AuthEnv,popId:number){
 return env.DB.prepare("SELECT * FROM reseller_wallets WHERE tenant_id=? AND scope=?").bind(await installationTenant(env),"pop:"+popId).first<WalletRow>();
}
async function activePop(s:SuiteActor,value:FormDataEntryValue|null){
 const id=Number(value),pop=(await suitePops(s)).find(p=>p.id===id);
 if(!pop)throw new Response("Select a POP.",{status:404});
 return pop;
}
const manager=(s:SuiteActor)=>{if(!s.headOffice||!s.can("payments.settlement.settings"))throw new Response("Permission required",{status:403});};

export async function recharge(env:AuthEnv,s:SuiteActor,f:FormData){
 manager(s);
 const pop=await activePop(s,f.get("pop_id")),amount=minor(f.get("amount")),ref="operator:"+reference(f.get("reference"));
 if(!amount)throw new Response("Enter a valid amount.",{status:400});
 if(amount<await minimumRecharge(s.db,pop.id))throw new Response("The amount is below the minimum recharge of this POP.",{status:400});
 if(pop.status!=="active")throw new Response("This POP is suspended. Activate it before a recharge.",{status:409});
 await s.db.batch(await defaultWallet(env,"pop:"+pop.id));
 const wallet=await popWallet(env,pop.id);
 if(!wallet?.enabled)throw new Response("This POP wallet is off.",{status:409});
 await s.db.batch([
  s.db.prepare("INSERT OR IGNORE INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,actor_id) SELECT id,?,'funding',?,? FROM reseller_wallets WHERE id=? AND enabled=1").bind(ref,amount,s.actor.staffId,wallet.id),
  s.db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'pop.wallet.recharge','branches','pop',?,? WHERE changes()=1").bind(s.actor.staffId,String(pop.id),JSON.stringify({reference:ref,amount_minor:amount}))
 ]);
 const saved=await s.db.prepare("SELECT delta_minor,actor_id,kind FROM reseller_wallet_entries WHERE wallet_id=? AND ref=?").bind(wallet.id,ref).first<{delta_minor:number;actor_id:number;kind:string}>();
 if(saved?.delta_minor!==amount||saved.actor_id!==s.actor.staffId||saved.kind!=="funding")throw new Response("This reference is already used.",{status:409});
 return "Recharge saved.";
}
/** Commission is a head-office setting. Credit is only for the ISP Super Admin. */
export async function saveTerms(env:AuthEnv,s:SuiteActor,f:FormData){
 manager(s);
 const pop=await activePop(s,f.get("pop_id")),rate=minor(f.get("commission")),limit=minor(f.get("limit")??"0"),enabled=f.get("enabled")==="on"?1:0,revision=Number(f.get("revision")||0);
 if(rate>10000)throw new Response("Commission must be 0 to 100%.",{status:400});
 await s.db.batch(await defaultWallet(env,"pop:"+pop.id));
 const wallet=(await popWallet(env,pop.id))!;
 const limitChanged=limit!==(wallet.mode==="postpaid"?wallet.credit_limit_minor:0);
 if(limitChanged&&!s.superAdmin)throw new Response("Only the ISP Super Admin can set a credit limit.",{status:403});
 if(revision&&revision!==wallet.revision)throw new Response("The wallet changed. Reload and try again.",{status:409});
 const [saved]=await s.db.batch([
  s.db.prepare(`UPDATE reseller_wallets SET mode=?,credit_limit_minor=?,credit_expires_ms=CASE WHEN ?=1 THEN NULL ELSE credit_expires_ms END,rate_bps=?,enabled=?,revision=revision+1 WHERE id=? AND revision=?`)
   .bind(limitChanged?(limit?"postpaid":"prepaid"):wallet.mode,limitChanged?limit:wallet.credit_limit_minor,limitChanged?1:0,rate,enabled,wallet.id,wallet.revision),
  audit(s,"pop.wallet.terms","pop",pop.id,{rate_bps:rate,credit_limit_minor:limit,enabled,previous_limit_minor:wallet.credit_limit_minor})
 ]);
 if(saved.meta.changes!==1)throw new Response("The wallet changed. Reload and try again.",{status:409});
 return "Saved.";
}
