import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {prepareReviewQuote,reviewReceiptTarget} from './subscription-authority.mjs';
const db=new DatabaseSync(':memory:');
db.exec(readFileSync(new URL('../schema.sql',import.meta.url),'utf8'));
const before=db.prepare("SELECT name,sql FROM sqlite_master WHERE sql NOT NULL ORDER BY name").all();
const ddl=readFileSync(new URL('./subscription-terms-proposed.sql',import.meta.url),'utf8');
db.exec(ddl);db.exec(ddl);
for(const row of before)assert.equal(db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(row.name).sql,row.sql);
const stmt=(sql,...args)=>db.prepare(sql).run(...args);
const now=Date.UTC(2026,0,31);
const env={SAAS_DYNAMIC_TERMS_MODE:'isolated-review-v1',CONTROL_DB:{prepare:sql=>({bind:(...args)=>({first:async()=>db.prepare(sql).get(...args)??null})})}};
for(const t of ['issuer','isp-a','isp-b'])stmt("INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES(?,?,'active')",t,t);
stmt("INSERT INTO saas_services(tenant_id,service_id,name_en,name_bn,enabled) VALUES('issuer','erp','ERP','ERP',1)");
stmt("INSERT INTO saas_service_plans(tenant_id,service_id,plan_id,name_en,name_bn,billing_cycle,currency,price_minor,enabled) VALUES('issuer','erp','standard','Standard','Standard','monthly','BDT',50000,1)");
for(const t of ['isp-a','isp-b']){
 stmt("INSERT INTO saas_client_businesses(tenant_id,business_id,display_name,slug) VALUES(?,'biz',?,?)",t,t,t);
 stmt("INSERT INTO saas_subscriptions(tenant_id,subscription_id,business_id,catalog_tenant_id,service_id,plan_id) VALUES(?,'sub','biz','issuer','erp','standard')",t);
}
function policy(subject,revision,enabled,price=50000){stmt("INSERT INTO saas_subscription_terms_versions(issuer_tenant_id,service_id,plan_id,subject_tenant_id,revision,plan_revision,enabled,currency,monthly_price_minor,free_enabled,free_unit,free_quantity,discount_rules_json,actor_subject,created_at_ms) VALUES('issuer','erp','standard',?,?,1,?,'BDT',?,0,'day',7,?,'owner',?)",subject,revision,enabled,price,JSON.stringify([{rule_id:'annual',kind:'basis_points',basis_points:1000,minimum_months:12}]),now);}
policy('issuer',1,1);
const input={principalTenant:'isp-a',issuer:'issuer',subscriptionId:'sub',unit:'year',quantity:2,now,expires:now+60000};
let q;
test('default OFF, scoped quote, arbitrary duration and immutable price',async()=>{
 await assert.rejects(()=>prepareReviewQuote({...env,SAAS_DYNAMIC_TERMS_MODE:undefined},input),/OFF/);
 await assert.rejects(()=>prepareReviewQuote(env,{...input,principalTenant:'foreign'}),/unavailable/);
 q=await prepareReviewQuote(env,input); const s=JSON.parse(q.snapshot_json);
 assert.equal(s.amount_minor,1080000);assert.equal(s.total_months,24);assert.equal(q.payment_available,false);
 stmt("INSERT INTO saas_invoices(tenant_id,invoice_id,subscription_id,amount_minor,currency,billing_cycle,period_start_ms,period_end_ms,due_at_ms) VALUES('isp-a','invoice','sub',?,'BDT','yearly',?,?,?)",s.amount_minor,now,Date.UTC(2028,0,31),now);
 stmt("INSERT INTO saas_subscription_renewal_quotes VALUES('isp-a','invoice','quote','issuer','erp','standard','issuer',1,?,?,?,?,?,?)",now,now+60000,s.amount_minor,'BDT',q.snapshot_json,q.snapshot_sha256);
 assert.throws(()=>stmt("UPDATE saas_subscription_renewal_quotes SET amount_minor=1"),/immutable/);
 assert.throws(()=>stmt("UPDATE saas_subscription_terms_versions SET enabled=0"),/immutable/);
 assert.throws(()=>policy('issuer',3,1),/revision/);
 policy('issuer',2,1,60000);
 assert.equal(JSON.parse((await prepareReviewQuote(env,input)).snapshot_json).amount_minor,1296000);
 assert.equal(db.prepare('SELECT amount_minor FROM saas_subscription_renewal_quotes').get().amount_minor,1080000);
});
test('tenant disabled override never falls back; cross-tenant receipt denied',async()=>{
 policy('isp-b',1,0);
 await assert.rejects(()=>prepareReviewQuote(env,{...input,principalTenant:'isp-b'}),/unavailable/);
 const receipt={tenant_id:'isp-a',issuer_tenant_id:'issuer',invoice_id:'invoice',evidence_kind:'live_verified',amount_minor:1080000,currency:'BDT',paid_at_ms:now};
 const r=await reviewReceiptTarget(env,{principalTenant:'isp-a',issuer:'issuer',invoiceId:'invoice',receipt,previousExpiry:Date.UTC(2026,2,31)});
 assert.equal(r.valid_until_ms,Date.UTC(2028,2,31));
 await assert.rejects(()=>reviewReceiptTarget(env,{principalTenant:'isp-b',issuer:'issuer',invoiceId:'invoice',receipt,previousExpiry:null}),/scope/);
 for(const change of [{currency:'USD'},{amount_minor:1},{paid_at_ms:now+60001}])await assert.rejects(()=>reviewReceiptTarget(env,{principalTenant:'isp-a',issuer:'issuer',invoiceId:'invoice',receipt:{...receipt,...change},previousExpiry:null}));
});
test('dynamic provider and registration HOLD, legacy order unaffected',()=>{
 const code='SAAS-'+'A'.repeat(32);
 assert.throws(()=>stmt("INSERT INTO saas_paybill_orders VALUES(?,'isp-a','invoice','issuer','bkash',1,'Biller',1080000,'BDT',?)",code,now),/not qualified/);
 stmt("INSERT INTO saas_invoices(tenant_id,invoice_id,subscription_id,amount_minor,currency,billing_cycle,period_start_ms,period_end_ms,due_at_ms) VALUES('isp-b','legacy','sub',50000,'BDT','monthly',?,?,?)",now,now+86400000,now);
 stmt("INSERT INTO saas_paybill_orders VALUES(?,'isp-b','legacy','issuer','bkash',1,'Biller',50000,'BDT',?)",code,now);
 assert.throws(()=>stmt("INSERT INTO saas_registration_grants VALUES('isp-a','sub','issuer','erp','standard','issuer',1,'reg','grant',?,?,?)",'a'.repeat(64),now,now+86400000),/not qualified/);
 assert.equal(db.prepare("SELECT count(*) n FROM saas_payment_receipts").get().n,0);
 stmt("INSERT INTO saas_payment_receipts VALUES(?,'isp-b','legacy',?,'issuer','bkash',1,'REF-1234','ref-1234',50000,'BDT','live_verified',?,NULL,?,'Beta','ERP')",crypto.randomUUID(),code,now,Date.UTC(2026,1,28));
 assert.equal(db.prepare("SELECT status FROM saas_invoices WHERE tenant_id='isp-b' AND invoice_id='legacy'").get().status,'paid');
 assert.equal(db.prepare("SELECT valid_until_ms FROM saas_subscriptions WHERE tenant_id='isp-b'").get().valid_until_ms,Date.UTC(2026,1,28));
 assert.throws(()=>stmt("UPDATE saas_payment_receipts SET amount_minor=1"),/immutable/);
 assert.equal(db.prepare("SELECT status FROM saas_subscriptions WHERE tenant_id='isp-a'").get().status,'pending');
});
