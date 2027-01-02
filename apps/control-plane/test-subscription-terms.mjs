import test from 'node:test';
import assert from 'node:assert/strict';
import {subscriptionTermEnd,renewalTermEnd,freeRegistrationEnd,quoteSubscriptionRenewal,verifiedRenewalTarget} from './subscription-terms.mjs';
import {accessPeriod} from './subscription-access.mjs';
const ms=s=>Date.parse(s),iso=n=>new Date(n).toISOString();
const scope={tenant_id:'fixture-isp',issuer_tenant_id:'fixture-issuer',service_id:'erp',plan_id:'monthly-existing',plan_revision:2};
const policy={...scope,enabled:true,policy_revision:7,currency:'BDT',monthly_price_minor:100000,discount_rules:[
 {rule_id:'months-3',minimum_months:3,kind:'basis_points',basis_points:1000},
 {rule_id:'months-12',minimum_months:12,kind:'fixed_minor',value_minor:180000}
]};
const quoteAt=ms('2026-01-31T10:00:00Z'),quoteExpiry=ms('2026-03-01T10:00:00Z');
const quote=(unit='month',quantity=3,override={})=>quoteSubscriptionRenewal({scope,policy,unit,quantity,quoted_at_ms:quoteAt,quote_expires_at_ms:quoteExpiry,...override});

test('calendar duration clamps month end once, leap years and UTC time preserved',()=>{
 assert.equal(iso(subscriptionTermEnd(quoteAt,'month',1)),'2026-02-28T10:00:00.000Z');
 assert.equal(iso(subscriptionTermEnd(quoteAt,'month',2)),'2026-03-31T10:00:00.000Z');
 assert.equal(iso(subscriptionTermEnd(ms('2024-02-29T13:00:00Z'),'year',1)),'2025-02-28T13:00:00.000Z');
 assert.equal(iso(subscriptionTermEnd(quoteAt,'day',2)),'2026-02-02T10:00:00.000Z');
 assert.equal(iso(subscriptionTermEnd(quoteAt,'week',2)),'2026-02-14T10:00:00.000Z');
 assert.throws(()=>subscriptionTermEnd(quoteAt,'month',0));assert.throws(()=>subscriptionTermEnd(quoteAt,'week',Number.MAX_SAFE_INTEGER));assert.throws(()=>subscriptionTermEnd(quoteAt,'year',Number.MAX_SAFE_INTEGER));
});
test('existing legacy no-charge access retains monthly/yearly and 1–366 trial behavior',()=>{
 assert.equal(accessPeriod({price_minor:0,billing_cycle:'monthly'},'free',quoteAt),subscriptionTermEnd(quoteAt,'month',1));
 assert.equal(accessPeriod({price_minor:0,billing_cycle:'yearly'},'free',quoteAt),subscriptionTermEnd(quoteAt,'year',1));
 assert.equal(accessPeriod({trial_days:366},'trial',quoteAt),subscriptionTermEnd(quoteAt,'day',366));
 assert.throws(()=>accessPeriod({trial_days:367},'trial',quoteAt));assert.throws(()=>accessPeriod({price_minor:1,billing_cycle:'monthly'},'free',quoteAt));
});
test('new free registration policy explicit revision/configurable day/week/month/year; no receipt',()=>{
 for(const unit of ['day','week','month','year'])assert.equal(freeRegistrationEnd(quoteAt,{enabled:true,revision:1,unit,quantity:2}),subscriptionTermEnd(quoteAt,unit,2));
 assert.throws(()=>freeRegistrationEnd(quoteAt,{enabled:false,revision:1,unit:'year',quantity:2}));
 assert.equal(freeRegistrationEnd(quoteAt,{enabled:true,revision:1,unit:'year',quantity:3}),subscriptionTermEnd(quoteAt,'year',3));
});
test('dynamic multi-month/year pricing and strongest nonstacked discount snapshot',()=>{
 const three=quote();assert.equal(three.base_minor,300000);assert.equal(three.discount_minor,30000);assert.equal(three.amount_minor,270000);assert.equal(three.discount_rule.rule_id,'months-3');assert.equal(three.plan_id,scope.plan_id);
 const yearly=quote('year',1);assert.equal(yearly.total_months,12);assert.equal(yearly.discount_rule.rule_id,'months-12');assert.equal(yearly.amount_minor,1020000);
 const long=quote('year',5);assert.equal(long.total_months,60);assert.equal(long.discount_rule.rule_id,'months-3');assert.equal(long.amount_minor,5400000);
 const rounded=quote('month',1,{policy:{...policy,monthly_price_minor:101,discount_rules:[{rule_id:'r',minimum_months:1,kind:'basis_points',basis_points:3333}]}});assert.equal(rounded.discount_minor,33);assert.equal(rounded.amount_minor,68);
});
test('tenant binding/plan revision, invalid currency, duplicate rules and overflow fail closed',()=>{
 assert.throws(()=>quote('month',1,{scope:{...scope,tenant_id:'other-isp'}}));assert.throws(()=>quote('month',1,{scope:{...scope,plan_revision:3}}));
 assert.throws(()=>quote('month',1,{policy:{...policy,currency:'bdt'}}));assert.throws(()=>quote('month',1,{policy:{...policy,enabled:false}}));
 assert.throws(()=>quote('month',1,{policy:{...policy,discount_rules:[policy.discount_rules[0],policy.discount_rules[0]]}}));
 assert.throws(()=>quote('month',2,{policy:{...policy,monthly_price_minor:Number.MAX_SAFE_INTEGER}}));assert.throws(()=>quote('week',1));
});
test('renewal from max paid timestamp/current expiry and immutable quoted amount despite policy update',()=>{
 const snapshot=quote('month',2),current=ms('2026-06-30T07:00:00Z'),paid=ms('2026-02-01T10:00:00Z');
 const args={scope,snapshot,paid_at_ms:paid,current_expiry_ms:current,verified_amount_minor:snapshot.amount_minor,verified_currency:'BDT'};
 assert.equal(verifiedRenewalTarget(args),renewalTermEnd(paid,current,'month',2));assert.equal(iso(verifiedRenewalTarget(args)),'2026-08-30T07:00:00.000Z');
 assert.equal(verifiedRenewalTarget({...args,current_expiry_ms:ms('2026-01-01T00:00:00Z')}),renewalTermEnd(paid,null,'month',2));
 assert.equal(verifiedRenewalTarget(args),verifiedRenewalTarget(args)); // pure duplicate evaluation, never another grant
 assert.throws(()=>verifiedRenewalTarget({...args,verified_amount_minor:1}));assert.throws(()=>verifiedRenewalTarget({...args,verified_currency:'USD'}));
 assert.throws(()=>verifiedRenewalTarget({...args,scope:{...scope,tenant_id:'other'}}));assert.throws(()=>verifiedRenewalTarget({...args,snapshot:{...snapshot,amount_minor:1}}));
 assert.throws(()=>verifiedRenewalTarget({...args,paid_at_ms:quoteExpiry+1}));
});
test('zero price or full discount quarantines to no-charge review without fake receipt',()=>{
 const free=quote('month',1,{policy:{...policy,monthly_price_minor:0}});assert.equal(free.amount_minor,0);assert.equal(free.settlement_path,'NO_CHARGE_REVIEW_REQUIRED');
 const discounted=quote('month',1,{policy:{...policy,discount_rules:[{rule_id:'full',minimum_months:1,kind:'basis_points',basis_points:10000}]}});assert.equal(discounted.amount_minor,0);
 assert.throws(()=>verifiedRenewalTarget({scope,snapshot:free,paid_at_ms:quoteAt,current_expiry_ms:null,verified_amount_minor:0,verified_currency:'BDT'}));
});
