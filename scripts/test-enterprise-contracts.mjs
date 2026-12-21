import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';

const sqlite = new DatabaseSync(':memory:');
const makeDb = () => ({
  prepare(sql) {
    return {bind(...values) {
      return {
        first: async () => sqlite.prepare(sql).get(...values) ?? null,
        all: async () => ({results:sqlite.prepare(sql).all(...values)}),
        run: async () => ({meta:{changes:sqlite.prepare(sql).run(...values).changes}}),
        execute() {
          const statement = sqlite.prepare(sql);
          return /^\s*SELECT/i.test(sql)
            ? {results: statement.all(...values)}
            : {meta: {changes: statement.run(...values).changes}};
        },
      };
    }};
  },
  async batch(statements) {
    sqlite.exec('BEGIN');
    try {
      const result = statements.map(statement => statement.execute());
      sqlite.exec('COMMIT');
      return result;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  },
});
const exports = {};
runInNewContext(ts.transpileModule(readFileSync('app/lib/enterprise-inventory.server.ts', 'utf8'), {
  compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
}).outputText, {exports, crypto, Response, require(name) {
  if (name === './enterprise-controls.server') return {centralControls: async env => env.controls};
  if (name === './installation-identity.server') return {installationTenant: async env => env.tenant};
  throw new Error(name);
}});
const {inventorySetupAccess, publishInventorySetup, parseInventorySetup, writeInventoryCatalog, readInventorySetup, readInventoryCatalog} = exports;
const db = makeDb();
const form = entries => {const out = new FormData(); for (const [key, value] of Object.entries(entries)) out.append(key, value); return out;};
const setup = (overrides = {}) => form({business_name: 'Test shop', currency_symbol: 'units', timezone: 'UTC', revision: '0', enable_pos_profile: 'off', ...overrides});

assert.equal(await readInventorySetup(db, 'first'), undefined);
sqlite.exec(readFileSync('migrations/enterprise/0001_inv_setup.sql', 'utf8'));
assert.equal(await readInventorySetup(db, 'first'), null);
assert.throws(() => parseInventorySetup(setup({timezone: 'invalid'})), {status: 400});
assert.throws(() => parseInventorySetup(setup({currency_symbol: 'a\nb'})), {status: 400});
await assert.rejects(inventorySetupAccess({tenant: 'first', PAYMENT_POLICY_MODE: 'central_managed', controls: {}}), {status: 404});
assert.equal(await inventorySetupAccess({tenant: 'first', PAYMENT_POLICY_MODE: 'central_managed', controls: {'feature.inventory_setup': 'allow'}}), 'first');

await publishInventorySetup(db, 'first', 1, parseInventorySetup(setup()));
await publishInventorySetup(db, 'second', 2, parseInventorySetup(setup()));
await publishInventorySetup(db, 'first', 1, parseInventorySetup(setup({revision: '1', enable_pos_profile: 'on'})));
await assert.rejects(publishInventorySetup(db, 'first', 1, parseInventorySetup(setup({revision: '1'}))), {status: 409});
assert.equal((await readInventorySetup(db, 'first')).enable_pos_profile, 1);
assert.equal((await readInventorySetup(db, 'second')).revision, 1);
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM inv_audit_logs').get().n, 3);

const policy = form({kind: 'warranty', op: 'create', name: 'Policy', days: '45', terms: 'First line\nSecond line'});
await writeInventoryCatalog(db, 'first', 1, policy);
await assert.rejects(writeInventoryCatalog(db, 'first', 1, policy), {status: 409});
const {id} = (await readInventoryCatalog(db, 'first')).warranty[0];
assert.equal((await readInventoryCatalog(db, 'second')).warranty.length, 0);
await assert.rejects(writeInventoryCatalog(db, 'second', 2, form({kind: 'category', op: 'create', name: 'Camera', policy: id})), {status: 409});
await assert.rejects(writeInventoryCatalog(db, 'second', 2, form({kind: 'warranty', op: 'status', id, status: '0'})), {status: 409});
await writeInventoryCatalog(db, 'first', 1, form({kind: 'category', op: 'create', name: 'Camera', policy: id}));
await writeInventoryCatalog(db, 'first', 1, form({kind: 'warranty', op: 'status', id, status: '0'}));
assert.equal((await readInventoryCatalog(db, 'first')).category.length, 1);
assert.equal((await readInventoryCatalog(db, 'first')).warranty[0].status, 0);
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM inv_audit_logs').get().n, 6);
console.log('Enterprise setup: validation, central entitlement, revision, tenant isolation and audit passed');

const publicApi = {};
runInNewContext(ts.transpileModule(readFileSync('app/lib/enterprise-public-invoice.server.ts', 'utf8'), {
  compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
}).outputText, {exports:publicApi, crypto, Response, TextEncoder, Uint8Array, require(name) {
  if (name === './enterprise-controls.server') return {featureEnabled: async env => env.enabled};
  if (name === './enterprise-inventory.server') return exports;
  throw new Error(name);
}});
sqlite.exec(`CREATE TABLE inventory_pos_documents(id INTEGER PRIMARY KEY, tenant_id TEXT, kind TEXT, branch_id INTEGER, issued_at TEXT, counterparty TEXT);
  CREATE TABLE inventory_pos_lines(document_id INTEGER, line_no INTEGER);
  INSERT INTO inventory_pos_documents VALUES(7,'first','sale',4,'2026-01-01','private buyer'),(8,'first','purchase',4,'2026-01-01','private vendor');
  INSERT INTO inventory_pos_lines VALUES(7,1);`);
const publicSql=readFileSync('migrations/enterprise/0002_inv_public_tokens.sql','utf8');
sqlite.exec(publicSql);
sqlite.exec(publicSql);
const {publicInvoiceTenant,managePublicToken,publicTokenActive,verifyPublicInvoice}=publicApi;
assert.equal(await publicInvoiceTenant({db,DB:db,tenant:'first',enabled:false}),null);
assert.equal(await publicInvoiceTenant({DB:db,tenant:'first',enabled:true}),'first');
await assert.rejects(managePublicToken(db,'first',7,[5],1,'issue'),{status:404});
await assert.rejects(managePublicToken(db,'second',7,[4],1,'issue'),{status:404});
await assert.rejects(managePublicToken(db,'first',8,[4],1,'issue'),{status:404});
const first=await managePublicToken(db,'first',7,[4],1,'issue');
assert.match(first,/^[a-f0-9]{64}$/);
assert.notEqual(sqlite.prepare('SELECT token_hash FROM inv_public_tokens').get().token_hash,first);
assert.equal(await verifyPublicInvoice(db,'second',first),null);
assert.deepEqual(Object.keys(await verifyPublicInvoice(db,'first',first)).sort(),['business_name','issued_at','line_count','public_ref']);
const replacement=await managePublicToken(db,'first',7,[4],1,'issue');
assert.equal(await verifyPublicInvoice(db,'first',first),null);
assert.equal(await publicTokenActive(db,'first',7),true);
assert.ok(await verifyPublicInvoice(db,'first',replacement));
const publicRoute = {};
runInNewContext(ts.transpileModule(readFileSync('app/routes/verify.$token.tsx','utf8'), {
  compilerOptions: {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.ReactJSX},
}).outputText, {exports:publicRoute, Response, require(name) {
  if (name === '../lib/enterprise-public-invoice.server') return publicApi;
  if (name === 'react-router') return {data:(body,init)=>Response.json(body,init)};
  if (name === 'react/jsx-runtime'||name.endsWith('.css')) return {};
  throw new Error(name);
}});
const requestVerification=(enabled,token)=>publicRoute.loader({params:{token},context:{cloudflare:{env:{DB:db,tenant:'first',enabled}}}});
const verified=await requestVerification(true,replacement);
assert.equal(verified.headers.get('Referrer-Policy'),'no-referrer');
assert.equal(verified.headers.get('Cache-Control'),'private, no-store');
assert.equal((await verified.json()).line_count,1);
await assert.rejects(requestVerification(false,replacement),{status:404});
await assert.rejects(requestVerification(true,'invalid'),{status:404});
await managePublicToken(db,'first',7,[4],1,'revoke');
assert.equal(await publicTokenActive(db,'first',7),false);
assert.equal(await verifyPublicInvoice(db,'first',replacement),null);
await assert.rejects(requestVerification(true,replacement),{status:404});
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM inv_audit_logs WHERE entity_type='public_invoice'").get().n,3);
console.log('Public invoice: feature gate, scope, minimized response, hashed storage, replacement and revocation passed');

sqlite.exec(`CREATE UNIQUE INDEX fixture_line_pk ON inventory_pos_lines(document_id,line_no);
 ALTER TABLE inventory_pos_lines ADD COLUMN item_id INTEGER;
 UPDATE inventory_pos_lines SET item_id=42;
 INSERT INTO inventory_pos_documents VALUES(9,'second','sale',4,'2026-01-01','other tenant');`);
const crmSql=readFileSync('migrations/enterprise/0003_inv_crm.sql','utf8');
sqlite.exec(crmSql);
sqlite.exec(crmSql);
sqlite.exec(`INSERT INTO inv_customers(id,tenant_id,name,phone,customer_type,sms_consent,whatsapp_consent)
 VALUES('aaaa0000-0000-0000-0000-000000000000','first','Test customer','+14155550100','Retail',1,0),
 ('bbbb0000-0000-0000-0000-000000000000','second','Other customer','+14155550100','Retail',1,1);
 INSERT INTO inv_customer_sales VALUES('first','aaaa0000-0000-0000-0000-000000000000',7,500,200);
 INSERT INTO inv_customer_sale_line_details VALUES('first',7,1,1,'Test warranty','2026-02-01');`);
assert.throws(()=>sqlite.exec("INSERT INTO inv_customer_sales VALUES('first','aaaa0000-0000-0000-0000-000000000000',9,500,200)"),/invalid CRM sale/);
assert.throws(()=>sqlite.exec("INSERT INTO inv_customer_sales VALUES('first','bbbb0000-0000-0000-0000-000000000000',7,500,600)"));
const totals=sqlite.prepare("SELECT total_purchased,total_paid,total_due FROM inv_customers WHERE tenant_id='first'").get();
assert.deepEqual(Object.values(totals),[500,200,300]);
const campaignApi={}; let sends=0;
runInNewContext(ts.transpileModule(readFileSync('app/lib/inventory-campaign.server.ts','utf8'), {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText,{exports:campaignApi,crypto,TextEncoder,Response,Uint8Array,require(name){
  if(name==='./enterprise-inventory.server')return exports;
  if(name==='./sms')return {isSmsModuleEnabled:async()=>true};
  if(name==='./sms-vault.server')return {smsGatewayConfigured:async()=>true,smsGatewayEnabled:async()=>true,setSmsGatewayEnabled:async()=>{throw Error('Unexpected gateway state change')},updateSmsGatewayCredentials:async()=>{throw Error('Unexpected gateway credential update')},sendSmsViaVault:async(_ctx,provider,phone)=>{assert.equal(provider,'custom_bd_http');assert.equal(phone,'+14155550100');sends++;return {success:true};}};
  throw new Error(name);
}});
const f={channel:'sms',audience:'product',product:'42',provider:'custom_bd_http',message:'Fixture offer',campaign:crypto.randomUUID()};
const {campaignPreview,sendCampaign}=campaignApi;
for(const audience of ['all','product','due'])assert.equal((await campaignPreview(db,'first',form({...f,audience}))).targets.length,1);
assert.equal((await campaignPreview(db,'first',form({...f,channel:'whatsapp',provider:'whatsapp_qr_api'}))).targets.length,0);
const {snapshot}=await campaignPreview(db,'first',form(f));
const env={DB:db,PAYMENT_POLICY_MODE:'owner_standalone',SMS_VAULT_LIVE_ENABLED:'1',SMS_VAULT_ROOT_KEY:'fixture',SMS_APPROVED_ENDPOINTS_JSON:'{"custom_bd_http":"https://fixture.invalid"}'};
await assert.rejects(sendCampaign(env,'first',1,form({...f,confirm:'on',snapshot:'bad'})),{status:409});
assert.equal((await sendCampaign(env,'first',1,form({...f,confirm:'on',snapshot}))).accepted,1);
assert.equal((await sendCampaign(env,'first',1,form({...f,confirm:'on',snapshot}))).skipped,1);
sqlite.exec("UPDATE inv_customers SET sms_consent=0 WHERE tenant_id='first'");
await assert.rejects(sendCampaign(env,'first',1,form({...f,confirm:'on',snapshot})),{status:409});
assert.equal(sends,1);
const brandApi={};
runInNewContext(ts.transpileModule(readFileSync('app/lib/inventory-receipt-brand.server.ts','utf8'), {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText,{exports:brandApi,crypto,Response,File,require(name){
  if(name==='./enterprise-inventory.server')return exports;
  if(name==='./brand-image.server')return {saveBrandImage:async()=> 'a00000000-0000-0000-0000-000000000000'};
  throw new Error(name);
}});
const {readReceiptBranding,saveReceiptBranding}=brandApi;
const brand={brand_revision:'',primary_color:'#225588',header_text:'Receipt header',footer_text:'Thank you\nVisit again',logo:new File(['fixture'],'logo.png',{type:'image/png'})};
await assert.rejects(saveReceiptBranding({DB:db},'first',1,form({...brand,primary_color:'red'})),{status:400});
await saveReceiptBranding({DB:db},'first',1,form(brand));
const stored=await readReceiptBranding(db,'first');
assert.equal(stored.footer_text,brand.footer_text);
assert.match(stored.logo_asset,/^a[a-f0-9-]{36}$/);
assert.equal(await readReceiptBranding(db,'second'),null);
await assert.rejects(saveReceiptBranding({DB:db},'first',1,form(brand)),{status:409});

sqlite.exec('CREATE TABLE permissions(permission_key TEXT PRIMARY KEY,module TEXT,action TEXT,description TEXT); CREATE TABLE role_permissions(id INTEGER PRIMARY KEY);');
const permissionSql=readFileSync('migrations/enterprise/0004_inv_campaign_permission.sql','utf8');
sqlite.exec(permissionSql);
sqlite.exec(permissionSql);
assert.equal(sqlite.prepare('SELECT permission_key FROM permissions').get().permission_key,'inventory.campaign.manage');
assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM role_permissions').get().n,0);

let scoped=false, campaignOps=0, consentOps=0, crmCreates=0, brandReads=0, brandWrites=0;
const actor={staffId:1,role:'admin',permissions:['inventory.pos.manage','roles.manage','billing.create_invoice']};
const hasPermission=(staff,key)=>staff.permissions.includes('*')||staff.permissions.includes(key);
const assertAdmin=async()=>!scoped&&['admin','super_admin'].includes(actor.role);
function loadRbacRoute(file,modules){
 const route={};
 runInNewContext(ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,
   {exports:route,Response,URL,crypto,require(name){
     if(name==='react-router')return {data:(body,init)=>({body,...init}),redirect:(path,init)=>({path,...init})};
     if(name==='react'||name==='react/jsx-runtime'||name.endsWith('.css'))return {};
     if(Object.hasOwn(modules,name))return modules[name];
     throw new Error(name);
   }});
 return route;
}
const auth={'../lib/auth.server':{hasPermission,isSameOrigin:()=>true,getStaffSession:async()=>actor}};
// Keep the actual route policy and its deny response in the RBAC VM; only
// installation identity and persisted settings are supplied by the fixture.
let inventoryEnabled=true;
const inventoryPolicyApi=loadRbacRoute('app/lib/inventory-usage-policy.server.ts',{
 './installation-identity.server':{installationTenant:async()=> 'first'},
 './inventory-workspace-scope.server':{},
 './inventory-workspace-settings.server':{readInventoryWorkspaceSettings:async(_db,tenant)=>{
   assert.equal(tenant,'first');
   return {flags:{inventory:inventoryEnabled,industryCatalog:false}};
 }},
});
const inventoryNavigationApi=loadRbacRoute('app/lib/inventory-navigation.ts',{});

const profileId='aaaa0000-0000-0000-0000-000000000000';
const crmRoute=loadRbacRoute('app/routes/inventory-customers.tsx',{...auth,
 '../lib/inventory-usage-policy.server':inventoryPolicyApi,
 '../lib/inventory-crm.server':{crmHeaders:{},crmAccess:async()=>{if(!await assertAdmin())throw new Response(null,{status:403});return {tenant:'first',actor};},
   crmCustomer:async()=>({id:profileId,sms_consent:1,whatsapp_consent:1}),crmHistory:async()=>[],createCrmCustomer:async()=>{crmCreates++;return profileId;},updateCrmConsent:async()=>{consentOps++;}},
 '../lib/inventory-campaign.server':{campaignPreview:async()=>{campaignOps++;return {targets:[]};},sendCampaign:async()=>{campaignOps++;return {accepted:0};}},
});
const args=(path,body)=>({request:new Request('https://fixture.invalid'+path,body?{method:'POST',body:form(body)}:undefined),context:{cloudflare:{env:{DB:db}}}});
const crmPath='/inventory/customers';
assert.equal((await crmRoute.loader(args(crmPath))).body.allowed,false);
assert.equal((await crmRoute.loader(args(crmPath+'?customer='+profileId))).body.profile.consent,null);
await assert.rejects(crmRoute.loader(args(crmPath+'?tab=promotional')),{status:403});
for(const body of [{intent:'preview'},{intent:'send'},{intent:'consent',id:profileId},{intent:'create',sms_consent:'on'}])
 assert.equal((await crmRoute.action(args(crmPath,body))).status,403);
assert.deepEqual([campaignOps,consentOps,crmCreates],[0,0,0]);
await crmRoute.action(args(crmPath,{intent:'create'}));
assert.equal(crmCreates,1);
actor.permissions.push('inventory.campaign.manage');
assert.equal((await crmRoute.loader(args(crmPath))).body.allowed,true);
await crmRoute.action(args(crmPath,{intent:'preview'}));
assert.equal(campaignOps,1);
inventoryEnabled=false;
await assert.rejects(crmRoute.loader(args(crmPath)),{status:404});
await assert.rejects(crmRoute.action(args(crmPath,{intent:'send'})),{status:404});
assert.equal(campaignOps,1);
inventoryEnabled=true;


const setupRoute=loadRbacRoute('app/routes/settings.enterprise-control.tsx',{...auth,
 '../lib/inventory-usage-policy.server':inventoryPolicyApi,
 '../lib/inventory-navigation':inventoryNavigationApi,
 '../lib/inventory-industry.server':{hasIndustryAssignment:async()=>false},
 '../lib/use-ui-language':{},
 '../lib/master-settings-access.server':{tenantSettingsAdmin:assertAdmin},
 '../lib/invoice-presentation':{invoiceBrandPermission:'settings.invoice_brand.manage'},
 '../lib/enterprise-inventory.server':{inventorySetupAccess:async()=>'first',readInventorySetup:async()=>({revision:1}),readInventoryCatalog:async()=>({}),listTypes:[]},
 '../lib/inventory-receipt-brand.server':{readReceiptBranding:async()=>{brandReads++;return null;},saveReceiptBranding:async()=>{brandWrites++;}},
});
const setupPath='/settings/enterprise-control';
assert.equal((await setupRoute.loader(args(setupPath))).body.branding,undefined);
assert.equal((await setupRoute.action(args(setupPath,{intent:'receipt-brand'}))).status,403);
assert.deepEqual([brandReads,brandWrites],[0,0]);
actor.permissions.push('settings.invoice_brand.manage');
assert.equal((await setupRoute.loader(args(setupPath))).body.branding,null);
assert.equal((await setupRoute.action(args(setupPath,{intent:'receipt-brand'}))).body.saved,true);
assert.deepEqual([brandReads,brandWrites],[1,1]);
scoped=true;
await assert.rejects(setupRoute.action(args(setupPath,{intent:'receipt-brand'})),{status:403});
await assert.rejects(crmRoute.action(args(crmPath,{intent:'send'})),{status:403});
assert.deepEqual([campaignOps,brandWrites],[1,1]);
sqlite.close();
console.log('CRM, campaigns and receipt branding: additive schema, tenant isolation, totals, targeting, consent, deduplication and branding revisions passed');
console.log('Campaign and branding RBAC: no automatic grants, hidden loader data, direct POST denied, authorized access and scope denial passed');