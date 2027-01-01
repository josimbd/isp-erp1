import type {StaffSession} from "./auth.server";
import {headquarters,networkPolicy,parseNetworkPolicy} from "./package-network.server";

export async function packageAdministration(db:D1Database,actor:StaffSession){
 if(!await headquarters(db,actor))return null;
 try{
 const [branches,pops,rates,merchants,policy]=await Promise.all([
  db.prepare("SELECT id,name FROM branches WHERE status='active' ORDER BY name").all<{id:number;name:string}>(),
  db.prepare("SELECT id,name,branch_id FROM pops WHERE status='active' ORDER BY name").all<{id:number;name:string;branch_id:number|null}>(),
  db.prepare("SELECT * FROM package_tariff_rates ORDER BY package_id,scope").all<{package_id:number;scope:string;monthly_minor:number;buy_minor:number;sell_minor:number;use_global:number}>(),
  db.prepare("SELECT m.id,m.provider,m.branch_id,m.pop_id,o.owner,(SELECT group_concat(pop_id) FROM tariff_direct_pop_merchants g WHERE g.merchant_id=m.id) direct_pops FROM payment_merchant_accounts m LEFT JOIN tariff_merchant_owners o ON o.merchant_id=m.id WHERE m.provider IN ('BKASH_PAYBILL','NAGAD_PAYBILL') ORDER BY m.provider,m.id").all<{id:number;provider:string;branch_id:number|null;pop_id:number|null;owner:string|null;direct_pops:string|null}>(),
  networkPolicy(db)
 ]);
 return {tariffsReady:true,policy,branches:branches.results,pops:pops.results,rates:rates.results,merchants:merchants.results};
 }catch(error){
  if(!/no such table: (?:package_tariff_rates|tariff_direct_pop_merchants|tariff_merchant_owners)\b/i.test(String(error)))throw error;
  return {tariffsReady:false,policy:await networkPolicy(db),branches:[],pops:[],rates:[],merchants:[]};
 }
}
function currency(value:FormDataEntryValue|null){
 const raw=String(value??"").trim();
 if(!/^\d{1,9}(?:\.\d{1,2})?$/.test(raw)||Number(raw)>100000000)throw Error("Enter a valid BDT amount with up to two decimal places.");
 return Math.round(Number(raw)*100);
}
export async function savePackageAdministration(db:D1Database,actor:StaffSession,f:FormData){
 if(!await headquarters(db,actor))throw new Response("Head-office administrator required",{status:403});
 const intent=String(f.get("intent"));
 let writes:D1PreparedStatement[]=[];
 let details:Record<string,unknown>={};
 if(intent==="network-policy"){
  const policy=parseNetworkPolicy({requireConnected:f.get("require_connected")==="on",mode:f.get("mode"),protocols:f.getAll("protocols"),fields:f.getAll("fields")});
  writes=[db.prepare("INSERT INTO settings(key,value) VALUES('customer.package.network',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(policy))];details=policy;
 }else if(intent==="tariff-merchant"){
  const id=Number(f.get("merchant")),owner=String(f.get("owner"));
  if(!await db.prepare("SELECT id FROM payment_merchant_accounts WHERE id=? AND provider IN ('BKASH_PAYBILL','NAGAD_PAYBILL')").bind(id).first()||!["main","local","legacy"].includes(owner))throw Error("Select a registered merchant and settlement flow.");
  writes=[owner==="legacy"?db.prepare("DELETE FROM tariff_merchant_owners WHERE merchant_id=?").bind(id):db.prepare("INSERT INTO tariff_merchant_owners(merchant_id,owner) VALUES(?,?) ON CONFLICT(merchant_id) DO UPDATE SET owner=excluded.owner").bind(id,owner)];details={id,owner};
  const direct=[...new Set(f.getAll("direct_pop").map(Number))];
  if(direct.length>100||(owner==="local"&&direct.length>1)||(owner==="legacy"&&direct.length))throw Error("Local merchant accounts may serve one direct POP. Legacy flow has no direct grants.");
  for(const pop of direct){
   if(!Number.isSafeInteger(pop)||!await db.prepare("SELECT 1 FROM pops p JOIN payment_merchant_accounts m ON m.id=? WHERE p.id=? AND p.branch_id IS NULL AND p.archived_at IS NULL AND p.status='active' AND m.pop_id IS NULL").bind(id,pop).first())throw Error("Select an active direct POP and a merchant with no assigned POP.");
  }
  writes.push(db.prepare("DELETE FROM tariff_direct_pop_merchants WHERE merchant_id=?").bind(id),...direct.map(pop=>db.prepare("INSERT INTO tariff_direct_pop_merchants(merchant_id,pop_id) VALUES(?,?)").bind(id,pop)));
  details={...details,direct};
 }else{
  const id=Number(f.get("package_id")),scope=String(f.get("scope"));
  if(!Number.isSafeInteger(id)||!await db.prepare("SELECT id FROM packages WHERE id=?").bind(id).first())throw Error("Select an existing package.");
  if(scope!=="global"){
   const match=/^(branch|pop):([1-9]\d*)$/.exec(scope);
   if(!match||!await db.prepare(match[1]==="pop"?"SELECT id FROM pops WHERE id=?":"SELECT id FROM branches WHERE id=?").bind(Number(match[2])).first())throw Error("Select a valid branch or POP.");
  }
  details={id,scope};
  if(intent==="tariff-save"){
   const monthly=currency(f.get("monthly")),buy=currency(f.get("buy")),sell=currency(f.get("sell"));
   if(sell<buy||!sell)throw Error("Sell price must be positive and cover the buy rate.");
   writes=[db.prepare("INSERT INTO package_tariff_rates(package_id,scope,monthly_minor,buy_minor,sell_minor) VALUES(?,?,?,?,?) ON CONFLICT(package_id,scope) DO UPDATE SET monthly_minor=excluded.monthly_minor,buy_minor=excluded.buy_minor,sell_minor=excluded.sell_minor,use_global=0").bind(id,scope,monthly,buy,sell)];
   if(scope==="global")writes.push(db.prepare("UPDATE packages SET price=? WHERE id=?").bind(monthly/100,id));
   details={...details,monthly,buy,sell};
  }else if(intent==="tariff-delete"){
   if(scope==="global")throw Error("The global default rate cannot be deleted. Change it instead.");
   const seen=String(f.get("seen_rate")??"");
   const match=/^(\d+)\/(\d+)\/(\d+)\/([01])$/.exec(seen);
   if(!match)throw Error("Refresh the page and try again.");
   const [monthly,buy,sell,useGlobal]=match.slice(1).map(Number);
   // Delete only the rate the admin reviewed. The audit row is written in the same batch, only when the row went.
   const [removed]=await db.batch([
    db.prepare("DELETE FROM package_tariff_rates WHERE package_id=? AND scope=? AND monthly_minor=? AND buy_minor=? AND sell_minor=? AND use_global=?").bind(id,scope,monthly,buy,sell,useGlobal),
    db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json) SELECT ?,?,'packages','configuration',?,? WHERE changes()=1").bind(actor.staffId,intent,String(id),JSON.stringify({id,scope,monthly,buy,sell,use_global:useGlobal}))
   ]);
   if(Number(removed.meta.changes)!==1){
    const still=await db.prepare("SELECT 1 FROM package_tariff_rates WHERE package_id=? AND scope=?").bind(id,scope).first();
    throw Error(still?"This rate was changed just now. Refresh and review it before deleting.":"This rate is already deleted.");
   }
   return;
  }else if(intent==="tariff-reset"&&scope!=="global"&&await db.prepare("SELECT 1 FROM package_tariff_rates WHERE package_id=? AND scope='global'").bind(id).first())writes=[db.prepare("INSERT INTO package_tariff_rates(package_id,scope,monthly_minor,buy_minor,sell_minor,use_global) SELECT package_id,?,monthly_minor,buy_minor,sell_minor,1 FROM package_tariff_rates WHERE package_id=? AND scope='global' ON CONFLICT(package_id,scope) DO UPDATE SET use_global=1").bind(scope,id)];
  else if(intent==="tariff-default-all"&&scope==="global"&&f.get("confirm_default_all")==="on"){
   const count=Number(f.get("preview_count")),saved=String(f.get("saved_rates")??"");
   if(!Number.isSafeInteger(count)||count<1||!/^\d+\/\d+\/\d+$/.test(saved))throw Error("Review the saved default and affected custom rates first.");
   // Use the existing inheritance flag. Keep historical amounts and scope rows.
   // Compare the displayed impact and the saved default in the same D1 write.
   const outcome=await db.batch([
    db.prepare(`UPDATE package_tariff_rates SET use_global=1 WHERE package_id=? AND scope<>'global' AND use_global=0
     AND (SELECT count(*) FROM package_tariff_rates WHERE package_id=? AND scope<>'global' AND use_global=0)=?
     AND EXISTS(SELECT 1 FROM package_tariff_rates WHERE package_id=? AND scope='global' AND monthly_minor||'/'||buy_minor||'/'||sell_minor=?)`).bind(id,id,count,id,saved),
    db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,?,'packages','configuration',?,? WHERE changes()>0").bind(actor.staffId,intent,String(id),JSON.stringify({id,scope,count,saved}))
   ]);
   if(Number(outcome[0].meta.changes)!==count)throw Error("The saved default or override count changed. Refresh and review again.");
   return;
  }
  else throw Error("Save a global tariff or select a custom scope first.");
 }
 await db.batch([...writes,db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'packages','configuration',?,?)").bind(actor.staffId,intent,String(details.id??intent),JSON.stringify(details))]);
}
