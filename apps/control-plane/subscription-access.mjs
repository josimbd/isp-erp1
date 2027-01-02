import {subscriptionTermEnd} from './subscription-terms.mjs';
// No-charge access uses its own immutable grant evidence, never a payment receipt.
export function accessPeriod(plan,kind,now){
 if(!Number.isSafeInteger(now)||now<=0||!['free','trial'].includes(kind))throw Error('Invalid access period');
 if(kind==='trial'){
  if(!Number.isInteger(plan.trial_days)||plan.trial_days<1||plan.trial_days>366)throw Error('Trial unavailable');
  return subscriptionTermEnd(now,'day',plan.trial_days);
 }
 if(plan.price_minor!==0||!['monthly','yearly'].includes(plan.billing_cycle))throw Error('Free plan unavailable');
 return subscriptionTermEnd(now,plan.billing_cycle==='yearly'?'year':'month',1);
}
export function effectiveClientLimit(planLimit,tenantLimit){
 for(const value of [planLimit,tenantLimit])if(value!==null&&(!Number.isSafeInteger(value)||value<0))throw Error('Invalid client limit');
 return planLimit===null?tenantLimit:tenantLimit===null?planLimit:Math.min(planLimit,tenantLimit);
}
export async function grantSubscriptionAccess(db,{tenant,email,business,issuer,service,plan,revision,kind,now=Date.now()}){
 const p=await db.prepare("SELECT p.price_minor,p.billing_cycle,p.trial_days,p.client_limit,l.max_count AS tenant_limit FROM saas_service_plans p JOIN saas_services s ON s.tenant_id=p.tenant_id AND s.service_id=p.service_id JOIN saas_tenants catalog ON catalog.tenant_id=p.tenant_id JOIN saas_tenants owner ON owner.tenant_id=? LEFT JOIN saas_limits l ON l.tenant_id=owner.tenant_id AND l.resource_key='clients' WHERE p.tenant_id=? AND p.service_id=? AND p.plan_id=? AND p.revision=? AND p.enabled=1 AND s.enabled=1 AND catalog.state='active' AND owner.state='active'").bind(tenant,issuer,service,plan,revision).first();
 if(!p)throw Error('Active tenant and current plan required');
 const end=accessPeriod(p,kind,now),limit=effectiveClientLimit(p.client_limit,p.tenant_limit??null);
 const old=await db.prepare('SELECT subscription_id,plan_id,status,valid_until_ms FROM saas_subscriptions WHERE tenant_id=? AND business_id=? AND catalog_tenant_id=? AND service_id=?').bind(tenant,business,issuer,service).first();
 if(old&&(old.plan_id!==plan||old.status==='cancelled'))throw Error('Subscription requires review');
 if(old?.status==='active'&&old.valid_until_ms>now){
  const prior=await db.prepare('SELECT grant_id FROM saas_subscription_access WHERE tenant_id=? AND subscription_id=? AND kind=? AND valid_until_ms=?').bind(tenant,old.subscription_id,kind,old.valid_until_ms).first();
  if(prior)return; // Identical retries cannot extend an active free period or trial.
  throw Error('Active subscription cannot be replaced by no-charge access');
 }
 const id=old?.subscription_id||crypto.randomUUID(),statements=[];
 if(!old)statements.push(db.prepare("INSERT INTO saas_subscriptions(tenant_id,subscription_id,business_id,catalog_tenant_id,service_id,plan_id) VALUES(?,?,?,?,?,?)").bind(tenant,id,business,issuer,service,plan));
 if(kind==='free')statements.push(db.prepare("UPDATE saas_invoices SET status='void' WHERE tenant_id=? AND subscription_id=? AND status='unpaid' AND amount_minor=0 AND NOT EXISTS(SELECT 1 FROM saas_paybill_orders o WHERE o.tenant_id=saas_invoices.tenant_id AND o.invoice_id=saas_invoices.invoice_id)").bind(tenant,id));
 statements.push(db.prepare('INSERT INTO saas_subscription_access(grant_id,tenant_id,subscription_id,catalog_tenant_id,service_id,kind,plan_revision,client_limit,issued_at_ms,previous_valid_until_ms,valid_until_ms,actor_email) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),tenant,id,issuer,service,kind,revision,limit,now,old?.valid_until_ms??null,end,email));
 await db.batch(statements);
}
