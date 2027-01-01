const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const {DatabaseSync}=require('node:sqlite');
const root=path.join(__dirname,'..');
const instances=new Map();
const fixture={posted:false,settle:0,merchantAllowed:true,approval:null,customerAllowed:true,settleConflict:false,duplicate:false,remaining:500,invoiceState:'unpaid'};
const modules={
 'payments-suite-proxy.server':{forwardLegacy:async()=>{throw Error("Unexpected legacy routing")}},
 'payments-suite-policy.server':{suiteSettings:async()=>({routing_enabled:false}),suiteChannelAllowed:async()=>true},
 'installation-identity.server':{installationTenant:async env=>env.fixtureTenant||'owner_standalone'},
 'payment-tenant-policy.server':{merchantWithinValidity:()=>true,permitsFeature:()=>true,permitsGateway:()=>fixture.merchantAllowed,permitsMerchantPortal:async()=>fixture.merchantAllowed,readPaymentPolicy:async()=>new Set()},
 'payment-settlement.server':{getPaymentSettlementScope:async()=>({branch_id:fixture.customerAllowed?7:19,pop_id:4}),resolvePaybillCustomerCode:async(db,code)=>code==='TEST-42'?{matched:true,customerId:42}:{matched:false},resolvePaybillOutstandingInvoices:async()=>({matched:true,customerId:42,invoices:[{invoiceId:31,outstandingAmount:fixture.remaining}]})},
 'payment-unmatched-provider.server':{settleMatchedProviderPayment:async(env,input)=>{fixture.settle++;assert.match(input.internalOrderId,/^PAYBILL-V14-[a-f0-9]{64}$/);assert.equal((await input.inquiry()).amount,'500.00');if(fixture.settleConflict)throw Error('conflict');const update=env.DB.db.prepare("UPDATE payment_checkout_attempts SET status='settled' WHERE internal_order_id=? AND status='verified'").run(input.internalOrderId);if(update.changes!==1)throw Error('duplicate');fixture.posted=true;}}
};
function load(moduleName){
 if(modules[moduleName])return modules[moduleName];
 if(instances.has(moduleName))return instances.get(moduleName).exports;
 const f=path.join(root,'app/lib',moduleName+'.ts'),m={exports:{}};
 instances.set(moduleName,m);
 const js=ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('module','exports','require',js)(m,m.exports,name=>load(name.slice(2)));
 return m.exports;
}
const api=load('bkash-paybill-v14.server');
const creds={username:'fixture-merchant',password:'fixture-password',keyValue:'fixture-key-not-real'};
const fields={UserName:creds.username,Password:creds.password,keyValue:creds.keyValue,CustomerNo:'TEST-42',BillMonth:'122026'};
const pay={...fields,Amount:'500.00',TrxId:'FIXTURE-42',PayTime:'20261217181000'};
const request=(op,body,options={})=>new Request((options.origin||'https://test-erp.example')+'/api/'+op+(options.query||''),{method:options.method||'POST',...(body&&{body:body instanceof FormData?body:typeof body==='string'?body:JSON.stringify(body),headers:body instanceof FormData?{}:{'Content-Type':options.type||'application/json'}})});
const expected=(answer,code)=>answer.json().then(x=>{assert.equal(x.ErrorCode,code);return x;});
const localDB=()=>{const db=new DatabaseSync(':memory:');db.exec(fs.readFileSync(path.join(root,'migrations/2026-12-17-bkash-paybill-v14.sql'),'utf8'));
 for(const file of ['0140_payment_checkout_attempts.sql','2026-12-17-bkash-paybill-v14-review.sql','2026-12-17-bkash-paybill-v14-review.sql'])db.exec(fs.readFileSync(path.join(root,'migrations',file),'utf8'));
 // Legacy relations are exercised in the engine's own suite; the v1.4
 // component fixtures use synthetic merchant/customer read models here.
 db.exec('PRAGMA foreign_keys=OFF; CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)');
 function prep(sql,args=[]){return {bind:(...v)=>prep(sql,v),
  run:async()=>({meta:db.prepare(sql).run(...args)}),
  all:async()=>({results:sql.startsWith('SELECT a.customer_id')?fixture.posted?[{customer_id:42,client_code:'TEST-42',trx:'FIXTURE-42',amount_minor:50000,billing_period:'2026-12',approved_at:'2026-12-17 12:10:00',reference_number:55}]:[]:sql.includes('FROM invoices WHERE')?Array.from({length:fixture.noneOpen?0:fixture.duplicate?2:1},()=>({id:31,billing_period:'2026-12',due_date:'2026-12-28'})):db.prepare(sql).all(...args)}),
  first:async()=>sql.includes('FROM invoices WHERE')&&sql.includes("status IN ('unpaid'")?(fixture.noneOpen?null:{1:1}):sql.includes('FROM invoices WHERE')?(fixture.lastInvoice?{status:fixture.lastInvoice}:null):sql.includes('FROM payment_merchant_accounts')?{id:7,branch_id:7,pop_id:4,environment:'live'}:sql.includes('FROM payment_gateway_scopes')?{enabled:1}:sql.includes('FROM customers')?{name:'Fixture customer',client_code:'TEST-42'}:db.prepare(sql).get(...args)??null,
 };}return {db,prepare:prep};};
async function setup(){
 Object.assign(fixture,{noneOpen:false,lastInvoice:null,posted:false,settle:0,merchantAllowed:true,approval:null,customerAllowed:true,settleConflict:false,duplicate:false,remaining:500});
 const DB=localDB(),env={DB,BKASH_V14_VAULT_KEY:'19'.repeat(32),BKASH_V14_INGRESS:'explicit-v1',BKASH_V14_ORIGINS:'["https://test-erp.example","https://test-root.example"]',BKASH_V14_ENVIRONMENT:'live',BKASH_V14_MERCHANT_ACCOUNT_ID:'7'};
 await api.saveBkashV14Profile(env,'owner_standalone',5,creds);
 return env;
}
test('form and JSON preserve exact case, reject missing body, duplicate fields, extra fields and oversized input',async()=>{
 const f=new FormData();for(const [k,v] of Object.entries(fields))f.append(k,v);
 assert.equal((await api.parseV14Body(request('queryBill',f),'queryBill')).BillMonth,'122026');
 assert.equal((await api.parseV14Body(request('queryBill',fields),'queryBill')).CustomerNo,'TEST-42');
 for(const body of ['{"UserName":"one","UserName":"two"}','{"CustomerNo":"TEST-42", }','{"Amount":500}','[]','{"extra":"value"}',JSON.stringify({UserName:'x'.repeat(17_000)})])
  await assert.rejects(api.parseV14Body(request('queryBill',body),'queryBill'));
 f.append('CustomerNo','TEST-43');await assert.rejects(api.parseV14Body(request('queryBill',f),'queryBill'));
});
test('additive idempotent SQL and sealed credentials isolated by tenant',async()=>{
 const db=localDB().db;
 db.exec("CREATE TABLE prior_merchant(name TEXT); INSERT INTO prior_merchant VALUES('unchanged');");
 const ddl=fs.readFileSync(path.join(root,'migrations/2026-12-17-bkash-paybill-v14.sql'),'utf8');db.exec(ddl);
 assert.equal(db.prepare('SELECT name FROM prior_merchant').get().name,'unchanged');
 const env=await setup();
 const row=env.DB.db.prepare('SELECT * FROM bkash_paybill_v14_profiles').get();
 assert.ok(!row.encrypted_credentials.includes(creds.password));
 assert.equal(row.tenant_id,'owner_standalone');
 env.fixtureTenant='different';
 assert.equal((await api.handleBkashPaybillV14(env,request('queryBill',fields))).status,503);
});
test('both configured hosts return identical supported response, wrong origin/method/auth/scope do not disclose data',async()=>{
 const env=await setup();
 for(const origin of ['https://test-erp.example','https://test-root.example']){
  const v=await expected(await api.handleBkashPaybillV14(env,request('queryBill',fields,{origin})),'200');
  assert.equal(v.BillAmount,'500.00');assert.equal(v.BillMonth,'122026');assert.match(v.QueryTime,/^\d{14}$/);assert.equal(v.BillDueDate,'20261228');
 }
 assert.equal((await api.handleBkashPaybillV14(env,request('queryBill',fields,{origin:'https://unknown.example'}))).status,503);
 assert.equal((await api.handleBkashPaybillV14(env,request('queryBill',undefined,{method:'GET'}))).status,405);
 assert.equal((await api.handleBkashPaybillV14(env,request('queryBill',{...fields,Password:'wrong-password'}))).status,403);
 fixture.customerAllowed=false;
 const denied=await expected(await api.handleBkashPaybillV14(env,request('queryBill',fields)),'404');
 assert.equal(denied.ConsumerName,undefined);
});
test('bill reference may be AccNo, MeterNo, CustomerNo, BillNo or RefID; exactly one',async()=>{
 const {CustomerNo,...rest}=fields;
 for(const name of ['AccNo','MeterNo','BillNo','RefID']){
  const f=new FormData();for(const [k,v] of Object.entries({...rest,[name]:' '+CustomerNo}))f.append(k,v);
  assert.equal((await api.parseV14Body(request('queryBill',f),'queryBill')).CustomerNo,CustomerNo);
 }
 await assert.rejects(api.parseV14Body(request('queryBill',{...fields,AccNo:'TEST-42'}),'queryBill'));
 const env=await setup();
 const x=await expected(await api.handleBkashPaybillV14(env,request('queryBill',{...rest,AccNo:CustomerNo})),'200');
 assert.equal(x.BillAmount,'500.00');
});
test('already paid bill answers 436; no bill at all stays 404',async()=>{
 const env=await setup();fixture.noneOpen=true;fixture.lastInvoice='paid';
 await expected(await api.handleBkashPaybillV14(env,request('queryBill',fields)),'436');
 fixture.lastInvoice=null;
 await expected(await api.handleBkashPaybillV14(env,request('queryBill',fields)),'404');
 fixture.lastInvoice='cancelled';
 await expected(await api.handleBkashPaybillV14(env,request('queryBill',fields)),'404');
 assert.equal(fixture.settle,0);
});
test('requires one unambiguous invoice and exact amount; no implicit partial payment',async()=>{
 const env=await setup();fixture.duplicate=true;
 await expected(await api.handleBkashPaybillV14(env,request('queryBill',fields)),'404');
 fixture.duplicate=false;
 await expected(await api.handleBkashPaybillV14(env,request('payBill',{...pay,Amount:'400'})),'439');
 assert.equal(fixture.settle,0);
});
test('guide v1.4 model: authenticated payBill from a listed bKash address is the proof; other addresses are refused',async()=>{
 assert.equal(api.paybillSourceEntry(' 103.11.0.0/24 '),'103.11.0.0/24');assert.equal(api.paybillSourceEntry('300.1.1.1'),null);assert.equal(api.paybillSourceEntry('10.0.0.0/4'),null);
 assert.equal(api.paybillSourceAllowed(['103.11.0.0/24'],'103.11.0.77'),true);assert.equal(api.paybillSourceAllowed(['103.11.0.0/24'],'103.11.1.77'),false);
 assert.equal(api.paybillSourceAllowed(['2001:db8::1'],'2001:DB8::1'),true);assert.equal(api.paybillSourceAllowed([],'103.11.0.77'),false);
 const env=await setup();delete env.BKASH_V14_VERIFIER;
 env.DB.db.exec('CREATE TABLE IF NOT EXISTS erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT)');
 const from=(op,body,ip)=>new Request('https://test-erp.example/api/'+op,{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json',...(ip?{'CF-Connecting-IP':ip}:{})}});
 // No list yet: nothing is trusted, the payment waits for review.
 assert.equal((await api.handleBkashPaybillV14(env,from('payBill',pay,'198.51.100.7'))).status,503);assert.equal(fixture.settle,0);
 env.DB.db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run(api.paybillSourceKey('owner_standalone'),JSON.stringify(['198.51.100.0/28']));
 // A caller outside the list is refused for every operation, even with the right credentials.
 for(const op of ['queryBill','payBill','searchTransaction']){const r=await api.handleBkashPaybillV14(env,from(op,op==='queryBill'?fields:pay,'203.0.113.9'));assert.equal(r.status,403);assert.equal((await r.json()).ErrorCode,'403');}
 await expected(await api.handleBkashPaybillV14(env,from('payBill',{...pay,Password:pay.Password+'-x'},'198.51.100.7')),'403');
 assert.equal(fixture.settle,0);
 // From bKash's listed address with matching credentials: settled once, replay gives the same receipt.
 const v=await expected(await api.handleBkashPaybillV14(env,from('payBill',pay,'198.51.100.7')),'200');
 assert.equal(v.TrxId,'FIXTURE-42');assert.equal(v.TotalAmount,'500.00');const settled=fixture.settle;assert.ok(settled>=1);
 await expected(await api.handleBkashPaybillV14(env,from('payBill',pay,'198.51.100.7')),'200');assert.equal(fixture.settle,settled);
 await expected(await api.handleBkashPaybillV14(env,from('payBill',{...pay,Amount:'400.00'},'198.51.100.7')),'435');
 assert.ok(env.DB.db.prepare("SELECT 1 FROM erp_audit_logs WHERE action='payments.paybill_v14.guide_proof'").get());
});
test('no success from mere callback; precise service proof, canonical post, status search and identical replay',async()=>{
 const env=await setup();
 assert.equal((await api.handleBkashPaybillV14(env,request('payBill',pay))).status,503);assert.equal(fixture.settle,0);
 const installVerifier=(match)=>env.BKASH_V14_VERIFIER={fetch:async req=>{
  const v=await req.json();assert.equal(v.invoiceId,31);assert.equal(v.amountMinor,50000);assert.equal(v.tenantId,'owner_standalone');assert.equal(v.transactionId,'FIXTURE-42');assert.equal(Object.hasOwn(v,'Password'),false);
  return Response.json({...v,amountMinor:match?v.amountMinor:100,verified:true,transactionStatus:'Completed',creditShortCode:'FIXTURE'});
 }};
 installVerifier(false);assert.equal((await api.handleBkashPaybillV14(env,request('payBill',pay))).status,503);assert.equal(fixture.settle,0);
 installVerifier(true);fixture.settleConflict=true;
 assert.equal((await api.handleBkashPaybillV14(env,request('payBill',pay))).status,503);
 assert.equal(fixture.posted,false);
 fixture.settleConflict=false;
 const v=await expected(await api.handleBkashPaybillV14(env,request('payBill',pay)),'200');
 assert.equal(v.TrxId,'FIXTURE-42');assert.equal(v.TotalAmount,'500.00');assert.equal(v.MiddlewarePayTime,'20261217181000');
 const settled=fixture.settle;
 await expected(await api.handleBkashPaybillV14(env,request('payBill',pay)),'200');
 await expected(await api.handleBkashPaybillV14(env,request('payBill',{...pay,Amount:'400.00'})),'435');
 const {CustomerNo,BillMonth,Amount,PayTime,...search}=pay;
 await expected(await api.handleBkashPaybillV14(env,request('searchTransaction',search)),'200');
 assert.equal(fixture.settle,settled);
});
test('even a correctly authenticated sandbox payment cannot write a ledger',async()=>{
 const env=await setup();env.BKASH_V14_ENVIRONMENT='sandbox';env.BKASH_V14_ISOLATED_SANDBOX='yes';
 env.BKASH_V14_VERIFIER={fetch:async()=>{assert.fail("sandbox did not use verifier or settlement");}};
 assert.equal((await api.handleBkashPaybillV14(env,request('payBill',pay))).status,503);assert.equal(fixture.settle,0);
});

test('first-time setup is writable when its isolated vault is ready, without a saved profile or activation',async()=>{
 const env={DB:localDB(),BKASH_V14_VAULT_KEY:'11'.repeat(32)};
 assert.deepEqual(await api.bkashV14SettingsStatus(env,'owner_standalone'),{configured:false,ready:true});
 assert.equal((await api.handleBkashPaybillV14(env,request('payBill',pay))).status,503);
});
test('apex form payment with a lost response: ERP JSON search and retry never settle twice',async()=>{
 const env=await setup();
 env.BKASH_V14_VERIFIER={fetch:async req=>Response.json({...await req.json(),verified:true,transactionStatus:'Completed',creditShortCode:'FIXTURE'})};
 const form=new FormData();for(const [k,v] of Object.entries(pay))form.append(k,v);
 const deliberatelyUnread=await api.handleBkashPaybillV14(env,request('payBill',form,{origin:'https://test-root.example'}));
 await deliberatelyUnread.body.cancel();
 assert.equal(fixture.settle,1);
 const search={UserName:creds.username,Password:creds.password,keyValue:creds.keyValue,TrxId:pay.TrxId};
 const recovered=await expected(await api.handleBkashPaybillV14(env,request('searchTransaction',search,{origin:'https://test-erp.example'})),'200');
 const retry=await expected(await api.handleBkashPaybillV14(env,request('payBill',pay,{origin:'https://test-erp.example'})),'200');
 assert.equal(recovered.RefNumber,retry.RefNumber);assert.equal(recovered.TrxId,retry.TrxId);
 await expected(await api.handleBkashPaybillV14(env,request('payBill',{...pay,BillMonth:'112026'},{origin:'https://test-root.example'})),'435');
 assert.equal(fixture.settle,1);
});

test('failed verification queues once across hosts; no order is created, no paid receipt, tenant isolated',async()=>{
 const env=await setup();
 env.BKASH_V14_VERIFIER={fetch:async()=>{throw new Error('unavailable');}};
 const results=await Promise.all([
  api.handleBkashPaybillV14(env,request('payBill',pay,{origin:'https://test-root.example'})),
  api.handleBkashPaybillV14(env,request('payBill',pay)),
 ]);
 assert.deepEqual(results.map(r=>r.status),[503,503]);
 assert.equal(env.DB.db.prepare('SELECT count(*) n FROM payment_checkout_attempts').get().n,0);
 assert.equal(fixture.settle,0);
 assert.equal((await api.bkashV14ReviewQueue(env,'owner_standalone')).length,1);
 assert.equal((await api.bkashV14ReviewQueue(env,'another_tenant')).length,0);
 await expected(await api.handleBkashPaybillV14(env,request('searchTransaction',{UserName:creds.username,Password:creds.password,keyValue:creds.keyValue,TrxId:pay.TrxId})),'404');
 env.BKASH_V14_VERIFIER={fetch:async req=>Response.json({...await req.json(),verified:true,transactionStatus:'Completed',creditShortCode:'FIXTURE'})};
 await expected(await api.handleBkashPaybillV14(env,request('payBill',pay)),'200');
 assert.equal((await api.bkashV14ReviewQueue(env,'owner_standalone')).length,0);
 assert.equal(env.DB.db.prepare('SELECT count(*) n FROM bkash_paybill_v14_review').get().n,1);
});
test('concurrent verified callbacks create just one immutable bookkeeping order',async()=>{
 const env=await setup();env.BKASH_V14_VERIFIER={fetch:async req=>Response.json({...await req.json(),verified:true,transactionStatus:'Completed',creditShortCode:'FIXTURE'})};
 const responses=await Promise.all([api.handleBkashPaybillV14(env,request('payBill',pay)),api.handleBkashPaybillV14(env,request('payBill',pay,{origin:'https://test-root.example'}))]);
 for(const r of responses)await expected(r,'200');
 assert.equal(env.DB.db.prepare("SELECT count(*) n FROM payment_checkout_attempts WHERE status='settled'").get().n,1);
});

test('tenant PayBill OFF rejects new queries and charges without settlement',async()=>{
 const env=await setup();
 env.DB.db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run(api.paybillSwitchKey("owner_standalone"),"0");
 assert.equal(await api.acceptingPaybill(env,"owner_standalone"),false);
 assert.equal(await api.acceptingPaybill(env,"other"),true);
 for(const [op,body] of [["queryBill",fields],["payBill",pay]]){
  const response=await api.handleBkashPaybillV14(env,request(op,body));
  assert.equal(response.status,503);
 }
 assert.equal(fixture.settle,0);
});
test('ERP makes each ISP its own PayBill login for bKash; a new one works and the old one stops',async()=>{
 const a=api.generatePaybillCredential(),b=api.generatePaybillCredential();
 assert.match(a.username,/^bkpb[a-z2-9]{8}$/);assert.match(a.password,/^[A-Za-z2-9]{24}$/);assert.match(a.keyValue,/^[A-Za-z2-9]{32}$/);
 assert.notEqual(a.password,b.password);assert.notEqual(a.keyValue,b.keyValue);
 const urls=api.paybillEndpoints({BKASH_V14_ORIGINS:'["https://isp-one.example"]'},'https://ignored.example');
 assert.deepEqual(urls,{origin:'https://isp-one.example',configured:true,queryBill:'https://isp-one.example/api/queryBill',payBill:'https://isp-one.example/api/payBill',searchTransaction:'https://isp-one.example/api/searchTransaction'});
 assert.equal(api.paybillEndpoints({},'https://here.example').configured,false);
 const env=await setup();
 await api.saveBkashV14Profile(env,'owner_standalone',5,a);
 const login={UserName:a.username,Password:a.password,keyValue:a.keyValue};
 await expected(await api.handleBkashPaybillV14(env,request('queryBill',{...fields,...login})),'200');
 await expected(await api.handleBkashPaybillV14(env,request('queryBill',fields)),'403');
 // Another ISP (tenant) with its own login cannot use this one.
 env.fixtureTenant='isp_two';await api.saveBkashV14Profile(env,'isp_two',5,b);
 await expected(await api.handleBkashPaybillV14(env,request('queryBill',{...fields,...login})),'403');
 await expected(await api.handleBkashPaybillV14(env,request('queryBill',{...fields,UserName:b.username,Password:b.password,keyValue:b.keyValue})),'200');
});
