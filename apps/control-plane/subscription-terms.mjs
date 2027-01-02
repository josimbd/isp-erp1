// Shared arithmetic for the existing commercial subscription authority.
// This module performs no database write, entitlement grant, provider call,
// payment verification, dispatch, activation or lock.
const DATE_MAX=8640000000000000;
const DAY_MS=86400000;
const MAX_SAFE=BigInt(Number.MAX_SAFE_INTEGER);
const boundedTime=v=>Number.isSafeInteger(v)&&v>0&&v<=DATE_MAX;
const positiveInt=v=>Number.isSafeInteger(v)&&v>0;
const nonnegativeInt=v=>Number.isSafeInteger(v)&&v>=0;
const identifier=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
const units=new Set(['day','week','month','year']);
const require=(condition,message)=>{if(!condition)throw Error(message);};
function safeMinor(v){require(v>=0n&&v<=MAX_SAFE,'Commercial amount exceeds safe minor-unit range');return Number(v);}
function quantityMonths(unit,quantity){
 require(['month','year'].includes(unit)&&positiveInt(quantity),'Invalid paid renewal duration');
 const n=BigInt(quantity)*(unit==='year'?12n:1n);
 require(n<=MAX_SAFE,'Renewal duration exceeds supported calendar range');return Number(n);
}
/** Preserve UTC instant and clamp the day once against the target month.
 * Month/year arithmetic never approximates a month as 30 fixed days. */
export function subscriptionTermEnd(startMs,unit,quantity){
 require(boundedTime(startMs)&&units.has(unit)&&positiveInt(quantity),'Invalid subscription duration');
 if(unit==='day'||unit==='week'){
  const end=BigInt(startMs)+BigInt(quantity)*(unit==='week'?7n:1n)*BigInt(DAY_MS);
  require(end<=BigInt(DATE_MAX),'Subscription duration exceeds calendar range');return Number(end);
 }
 const months=quantityMonths(unit,quantity),date=new Date(startMs),originalDay=date.getUTCDate();
 // Date cannot represent an arbitrarily distant month. Check the result
 // before constructing the final month-end, including near Date.max.
 date.setUTCDate(1);date.setUTCMonth(date.getUTCMonth()+months);
 require(Number.isFinite(date.getTime()),'Subscription duration exceeds calendar range');
 const y=date.getUTCFullYear(),m=date.getUTCMonth(),leap=y%4===0&&(y%100!==0||y%400===0);
 const last=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31][m];
 date.setUTCDate(Math.min(originalDay,last));
 const end=date.getTime();require(boundedTime(end)&&end>startMs,'Subscription duration exceeds calendar range');
 return end;
}
export function renewalTermEnd(nowMs,currentExpiryMs,unit,quantity){
 require(boundedTime(nowMs)&&(currentExpiryMs===null||boundedTime(currentExpiryMs)),'Invalid current subscription expiry');
 require(unit==='month'||unit==='year','Invalid paid renewal duration');
 return subscriptionTermEnd(Math.max(nowMs,currentExpiryMs??0),unit,quantity);
}
/** Registration-specific FREE grant duration policy; not a payment receipt.
 * Its persisted one-use authority is deliberately outside this arithmetic. */
export function freeRegistrationEnd(issuedAtMs,policy){
 require(policy&&policy.enabled===true&&positiveInt(policy.revision)&&units.has(policy.unit)&&positiveInt(policy.quantity),'Free registration policy unavailable');
 return subscriptionTermEnd(issuedAtMs,policy.unit,policy.quantity);
}
const scopeKeys=['tenant_id','issuer_tenant_id','service_id','plan_id','plan_revision'];
function checkedScope(scope){
 require(scope&&scopeKeys.slice(0,4).every(k=>identifier(scope[k]))&&positiveInt(scope.plan_revision),'Invalid commercial subscription scope');
 return Object.fromEntries(scopeKeys.map(k=>[k,scope[k]]));
}
function sameScope(a,b){return scopeKeys.every(k=>a[k]===b[k]);}
function calculateDiscount(base,rule){
 if(rule.kind==='fixed_minor')return BigInt(rule.value_minor)>base?base:BigInt(rule.value_minor);
 return base*BigInt(rule.basis_points)/10000n; // rounded down to exact integer minor units
}
function validatedRules(rules){
 require(Array.isArray(rules)&&rules.length<=100,'Invalid discount rules');
 const ids=new Set();
 return rules.map(r=>{
  require(r&&identifier(r.rule_id)&&!ids.has(r.rule_id)&&positiveInt(r.minimum_months)&&['fixed_minor','basis_points'].includes(r.kind),'Invalid discount rule');
  ids.add(r.rule_id);
  if(r.kind==='fixed_minor'){require(nonnegativeInt(r.value_minor)&&r.basis_points===undefined,'Invalid fixed discount');return {rule_id:r.rule_id,minimum_months:r.minimum_months,kind:r.kind,value_minor:r.value_minor};}
  require(nonnegativeInt(r.basis_points)&&r.basis_points<=10000&&r.value_minor===undefined,'Invalid percentage discount');return {rule_id:r.rule_id,minimum_months:r.minimum_months,kind:r.kind,basis_points:r.basis_points};
 });
}
/** Build a server-side quote from already-authorized, revisioned policy.
 * The caller MUST load policy and scope from the existing authority rather
 * than accepting amount, discounts, tenant IDs or revision from a browser. */
export function quoteSubscriptionRenewal({scope,policy,unit,quantity,quoted_at_ms,quote_expires_at_ms}){
 const identity=checkedScope(scope),policyScope=checkedScope(policy);
 require(sameScope(identity,policyScope)&&policy.enabled===true&&positiveInt(policy.policy_revision),'Unqualified commercial pricing policy');
 require(typeof policy.currency==='string'&&/^[A-Z]{3}$/.test(policy.currency)&&nonnegativeInt(policy.monthly_price_minor),'Invalid monthly price or currency');
 require(boundedTime(quoted_at_ms)&&boundedTime(quote_expires_at_ms)&&quote_expires_at_ms>quoted_at_ms,'Invalid quote lifetime');
 const months=quantityMonths(unit,quantity);
 // Validate calendar representability even when a plan has zero pricing.
 subscriptionTermEnd(quoted_at_ms,unit,quantity);
 const base=BigInt(policy.monthly_price_minor)*BigInt(months);
 const base_minor=safeMinor(base);
 const matches=validatedRules(policy.discount_rules).filter(r=>r.minimum_months<=months).map(r=>({rule:r,amount:calculateDiscount(base,r)}));
 // Only the strongest applicable discount, never additive/stacked. Stable
 // tie-breaker favours the more specific threshold, then opaque rule ID.
 matches.sort((a,b)=>a.amount===b.amount?(b.rule.minimum_months-a.rule.minimum_months||a.rule.rule_id.localeCompare(b.rule.rule_id)):(a.amount>b.amount?-1:1));
 const selected=matches[0],discount_minor=safeMinor(selected?.amount??0n),amount_minor=base_minor-discount_minor;
 return {schema_version:1,...identity,policy_revision:policy.policy_revision,currency:policy.currency,monthly_price_minor:policy.monthly_price_minor,
  term_unit:unit,term_quantity:quantity,total_months:months,base_minor,discount_rule:selected?.rule??null,discount_minor,amount_minor,
  quoted_at_ms,quote_expires_at_ms,settlement_path:amount_minor>0?'VERIFIED_PAYMENT_REQUIRED':'NO_CHARGE_REVIEW_REQUIRED'};
}
/** Calculate the target term only after the EXISTING verified receipt/outbox
 * has authenticated the provider and scoped order. Not a receipt verifier.
 * A stale/mismatched receipt is held for reconciliation, not marked Paid. */
export function verifiedRenewalTarget({scope,snapshot,paid_at_ms,current_expiry_ms,verified_amount_minor,verified_currency}){
 const identity=checkedScope(scope);
 require(snapshot?.schema_version===1&&sameScope(identity,checkedScope(snapshot))&&positiveInt(snapshot.policy_revision),'Quote scope mismatch');
 require(boundedTime(paid_at_ms)&&boundedTime(snapshot.quoted_at_ms)&&boundedTime(snapshot.quote_expires_at_ms)&&snapshot.quote_expires_at_ms>snapshot.quoted_at_ms&&paid_at_ms>=snapshot.quoted_at_ms&&paid_at_ms<=snapshot.quote_expires_at_ms,'Receipt requires quote-timing reconciliation');
 const months=quantityMonths(snapshot.term_unit,snapshot.term_quantity);
 require(months===snapshot.total_months&&nonnegativeInt(snapshot.monthly_price_minor)&&typeof snapshot.currency==='string'&&/^[A-Z]{3}$/.test(snapshot.currency),'Invalid quote duration or price');
 const base=BigInt(snapshot.monthly_price_minor)*BigInt(months),rule=snapshot.discount_rule===null?null:validatedRules([snapshot.discount_rule])[0];
 require(!rule||rule.minimum_months<=months,'Quote discount threshold mismatch');
 const discount=rule?calculateDiscount(base,rule):0n,amount=safeMinor(base-discount);
 require(safeMinor(base)===snapshot.base_minor&&safeMinor(discount)===snapshot.discount_minor&&amount===snapshot.amount_minor&&amount>0&&snapshot.settlement_path==='VERIFIED_PAYMENT_REQUIRED','Quote amount requires reconciliation');
 require(verified_amount_minor===amount&&verified_currency===snapshot.currency,'Verified receipt amount or currency mismatch');
 return renewalTermEnd(paid_at_ms,current_expiry_ms,snapshot.term_unit,snapshot.term_quantity);
}
