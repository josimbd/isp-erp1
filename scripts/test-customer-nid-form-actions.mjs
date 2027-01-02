// Execute the real customer form actions and document helper against isolated
// SQLite/R2 fixtures. Authentication, encryption and createCustomer are boundary
// stubs; this does not contact production or claim browser/upload integration.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

let principal = null;
let createCalls = 0;
let failCreateResponse = false;
let lastCreateInput = null;
const realCreateFixtures = new WeakSet();
const root = process.cwd();
const modules = new Map();
const context = vm.createContext({Response, Request, URL, Headers, FormData, File, Blob, crypto, Error, Date, Uint8Array, TextEncoder, TextDecoder, atob, console:{...console,error(){}}});
const mocks = {
  'react-router': {redirect: location => new Response(null,{status:302,headers:{Location:location}})},
  'installation-identity.server.ts': {installationTenant:async()=>'fixture'},
  'auth.server.ts': {
    getStaffSession: async () => principal,
    hasPermission: (actor, key) => !!actor && (actor.permissions.includes('*') || actor.permissions.includes(key)),
    isSameOrigin: request => request.headers.get('Origin') === new URL(request.url).origin,
  },
  'nid-encryption.server.ts': {encryptNid: async () => {throw new Error('Unexpected NID number write');}},
  'pppoe-secret.server.ts': {
    decryptPppoeSecret: async () => {throw new Error('Unexpected PPPoE secret read');},
    encryptPppoeSecret: async () => {throw new Error('Unexpected PPPoE secret write');},
  },
  'customer-onboarding-otp.server.ts': {
    getCustomerOtpSecret: () => {throw new Error('Unexpected OTP operation');},
    normalizeBangladeshMobile: () => {throw new Error('Unexpected OTP operation');},
    releaseReservedCustomerOtp: async () => {throw new Error('Unexpected OTP operation');},
    reserveVerifiedCustomerOtp: async () => {throw new Error('Unexpected OTP operation');},
  },
  'db.ts': {getCustomersPaginated: async () => {throw new Error('Unexpected directory read');}, createCustomer: async (db,input,_secretKey,_nidKey,override,...rest) => {
    if(realCreateFixtures.has(db)){
      const real=await load('app/lib/db.ts',{real:true});
      if(real.status!=='evaluated')await real.evaluate();
      return real.namespace.createCustomer(db,input,_secretKey,_nidKey,override,...rest);
    }
    createCalls++;
    lastCreateInput = {...input};
    const result = await db.prepare('INSERT INTO customers(name,phone,client_code,username,package_id,status,monthly_bill,nid_photo_key,customer_photo_key,registration_form_photo_key) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .bind(String(input.name),String(input.phone),String(input.client_code),String(input.username),Number(input.package_id),'active',override??1000,input.nid_photo_key??null,input.customer_photo_key??null,input.registration_form_photo_key??null).run();
    if(failCreateResponse)throw new Error('Fixture lost customer creation response');
    return result;
  }},
};

async function load(filename,{real=false,dependency=false}={}) {
  const absolute = filename === 'react-router' ? filename : path.resolve(root,filename);
  const key=real?absolute+"#real":absolute;
  if (modules.has(key)) return modules.get(key);
  const mock = !real && mocks[path.basename(absolute)];
  if (absolute.endsWith('.json')) {
    // The form imports the enterprise visibility catalog as data.
    const value = JSON.parse(fs.readFileSync(absolute,'utf8'));
    const module = new vm.SyntheticModule(['default'],function(){this.setExport('default',value);},{context,identifier:absolute});
    modules.set(key,module);
    return module;
  }
  if (mock) {
    const module = new vm.SyntheticModule(Object.keys(mock),function(){for(const [key,value] of Object.entries(mock))this.setExport(key,value);},{context,identifier:absolute});
    modules.set(key,module);return module;
  }
  let source = fs.readFileSync(absolute,'utf8');
  if (path.basename(absolute)==='customers.new.tsx' || path.basename(absolute)==='customers.$customerId.edit.tsx') {
    // Preserve the actual loader/action and their data imports; exclude JSX only.
    const isNew = path.basename(absolute)==='customers.new.tsx';
    const start = source.indexOf(isNew?'export async function loader(':'const editable =');
    const end = source.indexOf(isNew?'const inputStyle:':'const field:',start);
    assert.ok(start>=0&&end>start,'Customer server section must remain discoverable');
    const imports = source.split(/\r?\n/).filter(line=>/^import .* from "\.\.\/lib\/(?!use-ui-language)/.test(line)||/^import .* from "\.\.\/\.\.\/src\/core\//.test(line)||line==='import {action as addCustomerAction} from "./customers.new";');
    source = imports.join('\n')+'\nimport {redirect} from "react-router";\n'+source.slice(start,end);
  }else if(path.basename(absolute)==='reseller-wallets.tsx'){
    const imports=source.split(/\r?\n/).filter(line=>/^import .* from "\.\.\/lib\//.test(line));
    source=imports.join('\n')+'\n'+source.slice(source.indexOf('async function access'),source.indexOf('import {useState}'))+
      source.slice(source.indexOf('function missingWalletSchema'),source.indexOf('export default function Wallets'));
  }
  const module = new vm.SourceTextModule(stripTypeScriptTypes(source,{mode:'strip'}),{context,identifier:absolute});
  modules.set(key,module);
  if(dependency)return module;
  if(module.status==="unlinked")await module.link((specifier,owner)=>{
    if(specifier==='react-router')return load(specifier,{dependency:true});
    const base=path.resolve(path.dirname(owner.identifier),specifier);
    const target=[base,base+'.ts',base+'.tsx'].find(candidate=>mocks[path.basename(candidate)]||fs.existsSync(candidate));
    if(!target)throw new Error('Unexpected import: '+specifier);
    return load(target,{dependency:true});
  });
  return module;
}
async function route(name){const module=await load('app/routes/'+name);if(module.status!=='evaluated')await module.evaluate();return module.namespace;}

const textColumns = 'name email address client_code username status billing_status connection_date expire_date billing_start_month occupation special_note registration_form_no gender date_of_birth father_name mother_name mobile_number district upazila present_address permanent_address road_number house_number facebook_url linkedin_url twitter_url server_name protocol_type mikrotik_profile connection_type cable_requirement_m fiber_code core_number core_color device_type device_serial vendor purchase_date client_profile client_type reference_by connected_by assigned_to affiliate_id nid_number nid_number_ciphertext pppoe_secret_ciphertext customer_photo_key nid_photo_key registration_form_photo_key archived_at created_at updated_at';
const originalFront='customers/1/11111111-1111-4111-8111-111111111111-nid';
const originalBack='customers/1/22222222-2222-4222-8222-222222222222-nid-back';
const profile = {
  name:'Fixture customer',phone:'01700000000',client_code:'FIXTURE-1',username:'fixture-1',package_id:'1',status:'active',billing_status:'active',connection_date:'2026-11-01',expire_date:'2026-12-01',billing_day:'1',client_profile:'Home',client_type:'Regular',assigned_to:'Fixture staff',monthly_bill:'1000',
};
const walletAccess = permissions => [...permissions, ...(permissions.some(p=>['payments.settlement.settings','payments.branch_ledger.view'].includes(p)) ? ['payments.wallet.view','payments.wallet.mode.view','payments.wallet.credit.view','payments.wallet.commission.view','payments.wallet.history.view','payments.wallet.bills.view'] : []), ...(permissions.includes('payments.settlement.settings') ? ['payments.wallet.recharge','payments.wallet.terms','payments.wallet.return','payments.wallet.return.approve'] : [])]; const actor = (staffId=100,permissions=['customers.view','customers.update','customers.create','customers.nid.view'],role='manager') => ({staffId,permissions:walletAccess(permissions),role,name:'Fixture staff'});

function fixture({history=true}={}) {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE monthly_billing_settings(id INTEGER PRIMARY KEY,fixed_billing_day INTEGER,generation_mode TEXT);
    CREATE TABLE invoices(id INTEGER PRIMARY KEY,amount REAL,status TEXT,customer_id INTEGER,archived_at TEXT);
    CREATE TABLE payments(id INTEGER PRIMARY KEY,amount REAL,discount_amount REAL,customer_id INTEGER,invoice_id INTEGER,payment_status TEXT);
    CREATE TABLE customers(id INTEGER PRIMARY KEY,phone TEXT NOT NULL,package_id INTEGER,box_id INTEGER,mikrotik_router_id INTEGER,monthly_bill REAL DEFAULT 1000,balance REAL DEFAULT 0,billing_day INTEGER,latitude REAL,longitude REAL,is_vip INTEGER DEFAULT 0,${textColumns.split(' ').map(column=>column+' TEXT').join(',')});
    CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,price REAL,is_active INTEGER,mikrotik_router_id INTEGER,speed_mbps INTEGER,mikrotik_profile_name TEXT);
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,branch_id INTEGER,pop_id INTEGER,is_active INTEGER,connection_mode TEXT);
    CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER,role TEXT DEFAULT 'staff');
    CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
    CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
    CREATE TABLE config_options(id INTEGER PRIMARY KEY,description TEXT,category TEXT,name TEXT,code TEXT,parent_id INTEGER,status TEXT);
    CREATE TABLE customer_audit_logs(id INTEGER PRIMARY KEY,customer_id INTEGER,action TEXT,changes_json TEXT);
    CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
    INSERT INTO staff(id,name,is_active) VALUES(100,'Fixture staff',1),(200,'Other branch staff',1);
    INSERT INTO erp_mikrotik_routers VALUES(10,'Fixture router',1,100,1,'direct_api'),(20,'Other router',2,200,1,'direct_api');
    INSERT INTO packages(id,name,price,is_active,mikrotik_router_id,speed_mbps) VALUES(1,'Fixture package',1000,1,10,20),(2,'Other package',1000,1,20,20);

    INSERT INTO staff_branch_scopes VALUES(100,1,100),(200,2,200);
  `);
  sqlite.exec("CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_mode TEXT); CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY); CREATE TABLE reseller_wallet_entries(id INTEGER PRIMARY KEY)");
  sqlite.exec(fs.readFileSync("migrations/2026-12-02-package-network-tariffs.sql","utf8"));
  sqlite.exec("CREATE TABLE permissions(permission_key TEXT PRIMARY KEY,module TEXT,action TEXT,description TEXT)");
  sqlite.exec(fs.readFileSync("migrations/0145_customer_entry_fields.sql","utf8"));
  sqlite.exec(fs.readFileSync("migrations/0146_customer_entry_sections.sql","utf8"));
  sqlite.exec(fs.readFileSync('migrations/2026-12-06-unified-configuration.sql','utf8'));
  sqlite.exec("INSERT INTO config_options(id,name,category,status) VALUES(90,'Fixture zone','zone','active');");
  const columns=Object.keys(profile);
  sqlite.prepare(`INSERT INTO customers(id,${columns.join(',')},mikrotik_router_id,nid_photo_key) VALUES(1,${columns.map(()=>'?').join(',')},10,?)`).run(...Object.values(profile),originalFront);
  sqlite.prepare("INSERT INTO customers(id,name,phone,package_id,mikrotik_router_id,client_code,username,nid_photo_key) VALUES(2,'Other customer','',2,20,'FIXTURE-2','fixture-2','other-branch-private-file')").run();
  if(history){
    sqlite.exec(fs.readFileSync('migrations/0123_customer_document_history.sql','utf8'));
    sqlite.prepare("INSERT INTO customer_document_history(customer_id,document_kind,object_key,replaced_by_staff_id) VALUES(1,'nid',?,100)").run(originalBack);
  }
  const state={sqlite,puts:[],deletes:[],reads:[],writes:0,objects:new Map([[originalFront,Uint8Array.of(1)],[originalBack,Uint8Array.of(2)]])};
  function statement(sql,args=[]){return{sql,args,bind(...values){return statement(sql,values);},async first(){state.reads.push(sql);return sqlite.prepare(sql).get(...args)??null;},async all(){state.reads.push(sql);return{results:sqlite.prepare(sql).all(...args)};},async run(){if(state.beforeCustomerInsert&&/^INSERT INTO customers\s*\(/i.test(sql)){const hook=state.beforeCustomerInsert;state.beforeCustomerInsert=null;hook(sqlite);}const result=sqlite.prepare(sql).run(...args);state.writes++;return{success:true,meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}};}};}
  const db={prepare:statement,async batch(statements){if(state.beforeBatch){const hook=state.beforeBatch;state.beforeBatch=null;hook(sqlite);}sqlite.exec('BEGIN');let results;try{results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec('COMMIT');}catch(error){state.batchError=error.message;sqlite.exec('ROLLBACK');throw error;}if(state.failAfterCommit)throw new Error('Fixture lost commit response');return results;}};
  const bucket={async put(key,body,options){const bytes=new Uint8Array(await new Response(body).arrayBuffer());state.puts.push({key,bytes,options});state.objects.set(key,bytes);return{key};},async delete(key){state.deletes.push(key);state.objects.delete(key);}};
  state.env={DB:db,CUSTOMER_DOCUMENTS:bucket};
  return state;
}

const frontBytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=','base64');
const backBytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const image = (side='front') => new File([side==='front'?frontBytes:backBytes],side+'.png',{type:'image/png'});
function form(files={}){const value=new FormData();for(const [key,item] of Object.entries(profile))value.set(key,item);for(const [key,item] of Object.entries(files))value.set(key,item);return value;}
function newForm(files={}){const value=form({mobile_number:'01700000000',protocol_type:'ipoe',zone:'90',connection_type:'Fiber',billing_start_month:'2026-11',...files});value.set('client_code','FIXTURE-NEW');value.set('username','fixture-new');return value;}
function args(state,body,id=1,method='POST') {return{context:{cloudflare:{env:state.env}},params:{customerId:String(id)},request:new Request('https://erp.example.invalid/customers/'+id+'/edit',{method,headers:{Origin:'https://erp.example.invalid'},...(method==='GET'?{}:{body})})};}
async function call(fn,input){try{return await fn(input);}catch(error){if(error instanceof Response)return error;throw error;}}
function assertFailure(result,message){assert.ok(result?.error||(result instanceof Response&&result.status>=400),message+' must reject');}
function assertSaved(result,message){assert.ok(result instanceof Response&&result.status===302,message+': '+JSON.stringify(result));}
const row = (state,id=1) => {
 const customer=state.sqlite.prepare('SELECT * FROM customers WHERE id=?').get(id);
 if(!customer||!state.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name='customer_release_fields'").get())return customer;
 const ext=state.sqlite.prepare('SELECT connected_by_staff_ids,assigned_to_staff_ids,discount_type,discount_value,discount_note,vat_enabled FROM customer_release_fields WHERE customer_id=?').get(id);
 return {...customer,connected_by_staff_ids:null,assigned_to_staff_ids:null,discount_type:'fixed',discount_value:0,discount_note:'',vat_enabled:0,...ext};
};
const historyRows = state => state.sqlite.prepare('SELECT * FROM customer_document_history ORDER BY id').all();
const currentBack = (state,id=1) => state.sqlite.prepare("SELECT object_key FROM customer_document_history WHERE customer_id=? AND object_key GLOB 'customers/*-nid-back' ORDER BY id DESC LIMIT 1").get(id)?.object_key;

const create=await route('customers.new.tsx');
const edit=await route('customers.$customerId.edit.tsx');
const {rememberLicenseScope}=(await load('app/lib/commercial-license-scope.server.ts')).namespace;
function licenseClients(env,clientLimit){
  env.ERP_INSTALL_ORIGIN='https://erp.example.invalid';
  rememberLicenseScope(env.ERP_INSTALL_ORIGIN,{tenantId:'fixture',expiryDate:'2099-01-01',modules:null,clientLimit});
}
principal=actor();

// Import leaves an unknown required-storage phone as empty text and mobile_number as NULL.
{
  const state=fixture(), code='IMP-'+crypto.randomUUID()+'-1', username='001fixture';
  state.sqlite.prepare("UPDATE customers SET client_code=?,username=?,phone='',mobile_number=NULL,package_id=NULL WHERE id=1").run(code,username);
  const {entryLayout}=await edit.loader(args(state,undefined,1,'GET'));
  const save=(values={})=>call(edit.action,args(state,form({intent:'entry-parity',entry_revision:String(entryLayout.revision),client_code:code,username,phone:'',...values})));
  // The selected package is valid for the imported customer's existing router.
  const result=await save();
  assertSaved(result,'An imported customer with a blank phone can be assigned a package. '+(state.batchError??''));
  assert.equal(result.headers.get('Location'),'/customers/1?tab=logs');
  assertSaved(await save({name:'Edited imported customer'}),'A subsequent name-only edit must save');
  const saved=row(state);
  assert.deepEqual([saved.name,saved.phone,saved.mobile_number,saved.client_code,saved.username,saved.package_id,saved.mikrotik_router_id],
    ['Edited imported customer','',null,code,username,1,10]);
  const audit=()=>JSON.parse(state.sqlite.prepare("SELECT changes_json FROM customer_audit_logs WHERE customer_id=1 AND action='profile_updated' ORDER BY id DESC LIMIT 1").get().changes_json);
  assert.deepEqual(audit(),{name:{from:profile.name,to:saved.name}});
  assert.equal(saved.nid_photo_key,originalFront);assert.equal(currentBack(state),originalBack);
  assert.deepEqual([state.puts,state.deletes],[[],[]]);
  assertSaved(await save({name:saved.name,phone:'01700000001'}),'A supplied phone must still save');
  assert.equal(row(state).phone,'01700000001');assert.equal(row(state).mobile_number,null);
  assert.deepEqual(audit().phone,{from:'',to:'01700000001'});
  state.sqlite.exec("INSERT INTO config_options(category,name,code,status) VALUES('billing-status','Temporary Hold','temp-hold','active')");
  const custom=()=>save({name:saved.name,phone:'01700000001',billing_status:'temp-hold'});
  assertSaved(await custom(),'A newly configured billing status must save on an imported customer');
  assert.equal(row(state).billing_status,'temp-hold');
  assertSaved(await save({billing_status:'pending'}),'Pending is a configured choice');
  state.sqlite.exec("UPDATE config_options SET status='inactive' WHERE code='temp-hold'");
  assertFailure(await custom(),'A disabled code must not be newly assigned');
  assert.equal(row(state).billing_status,'pending');
  state.sqlite.close();
}

// BEGIN owner-freeze: customer-zone-roundtrip-test
// Zone-only onboarding already retains exact configuration IDs in its creation
// audit. Editing must recover that saved hierarchy without guessing or writing.
{
  const state=fixture();
  state.sqlite.exec("INSERT INTO config_options(id,name,category,status,parent_id) VALUES(91,'Other zone','zone','active',NULL),(92,'Saved subzone','sub-zone','active',90),(93,'Other subzone','sub-zone','active',91),(94,'Saved box','box','active',93),(95,'Retired zone','zone','inactive',NULL)");
  const audit=state.sqlite.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) VALUES(?,'customer_created',?)");
  audit.run(2,JSON.stringify({zone_id:91,sub_zone_id:93}));
  let loaded=await edit.loader(args(state,undefined,1,'GET'));
  assert.equal(loaded.selectedZoneId,'','No audit must not choose the first configured Zone or another customer’s Zone');
  const writes=state.writes;
  audit.run(1,JSON.stringify({zone_id:90,sub_zone_id:92}));
  loaded=await edit.loader(args(state,undefined,1,'GET'));
  assert.equal(loaded.selectedZoneId,90);assert.equal(loaded.selectedSubZoneId,92);
  assert.equal(state.writes,writes,'Location preselection is read-only');
  for(const saved of ['{invalid',JSON.stringify({zone_id:95}),JSON.stringify({zone_id:999}),JSON.stringify({zone_id:true}),JSON.stringify({zone_id:[90]})]){
    audit.run(1,saved);loaded=await edit.loader(args(state,undefined,1,'GET'));
    assert.equal(loaded.selectedZoneId,'','Malformed, inactive or absent exact IDs must not be guessed');
    assert.equal(loaded.selectedSubZoneId,'');
  }
  audit.run(1,JSON.stringify({zone_id:'90',sub_zone_id:93}));
  loaded=await edit.loader(args(state,undefined,1,'GET'));
  assert.equal(loaded.selectedZoneId,90);assert.equal(loaded.selectedSubZoneId,'','A different parent Zone cannot supply the Sub Zone');
  state.sqlite.prepare('UPDATE customers SET box_id=94 WHERE id=1').run();
  loaded=await edit.loader(args(state,undefined,1,'GET'));
  assert.equal(loaded.selectedZoneId,91);assert.equal(loaded.selectedSubZoneId,93,'The currently assigned box hierarchy remains authoritative over an older creation audit');
  state.sqlite.close();
}

// #826: exercise the same configured entry layout on a real existing-record update.
// Missing hidden values, a forged hidden input, documents, balance and identity must survive.
// A saved location must survive the full Edit → save → reload lifecycle,
// including explicit clearing, box removal and a failed atomic commit.
{
  const state=fixture();
  state.sqlite.exec("INSERT INTO config_options(id,name,category,status,parent_id) VALUES(91,'Other zone','zone','active',NULL),(92,'Saved subzone','sub-zone','active',90),(93,'Other subzone','sub-zone','active',91),(94,'Saved box','box','active',93)");
  state.sqlite.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) VALUES(1,'customer_created',?)").run(JSON.stringify({zone_id:90,sub_zone_id:92}));
  const initial=await edit.loader(args(state,undefined,1,'GET'));
  const parity=values=>form({intent:'entry-parity',entry_revision:String(initial.entryLayout.revision),...values});
  const locationCount=()=>state.sqlite.prepare("SELECT COUNT(*) n FROM customer_audit_logs WHERE customer_id=1 AND action='location_updated'").get().n;
  const latestLocation=()=>JSON.parse(state.sqlite.prepare("SELECT changes_json FROM customer_audit_logs WHERE customer_id=1 AND action='location_updated' ORDER BY id DESC LIMIT 1").get().changes_json);
  const editZone=parity({zone:'91',sub_zone:'',box_id:''});
  assertSaved(await call(edit.action,args(state,editZone)),'Zone-only Edit must save even when no customer columns change');
  let reopened=await edit.loader(args(state,undefined,1,'GET'));
  assert.equal(reopened.selectedZoneId,91);assert.equal(reopened.selectedSubZoneId,'');assert.equal(row(state).box_id,null);
  assert.equal(locationCount(),1);assert.equal(latestLocation().zone_id,91);
  const writes=state.writes;
  assertSaved(await call(edit.action,args(state,parity({zone:'91',sub_zone:'',box_id:''}))));
  assert.equal(state.writes,writes,'An unchanged location is still a no-op');
  assertSaved(await call(edit.action,args(state,parity({name:'Changed name only'}))));
  assert.equal(locationCount(),1,'Omitted location fields retain the latest saved selection');
  const hiddenFields=initial.entryLayout.fields.map(field=>['zone','sub_zone','box_id'].includes(field.id)?{...field,hidden:true}:field);
  state.sqlite.prepare('UPDATE customer_entry_layout SET fields=? WHERE id=1').run(JSON.stringify(hiddenFields));
  assertSaved(await call(edit.action,args(state,parity({zone:'90',sub_zone:'92',box_id:'94'}))));
  assert.equal(locationCount(),1,'Forged hidden fields cannot change the stored selection');assert.equal(row(state).box_id,null);
  state.sqlite.prepare('UPDATE customer_entry_layout SET fields=? WHERE id=1').run(JSON.stringify(initial.entryLayout.fields));
  const beforeInvalid=state.writes;
  assertFailure(await call(edit.action,args(state,parity({zone:'90',sub_zone:'93',box_id:''}))),'Mismatched Sub Zone');
  assertFailure(await call(edit.action,args(state,parity({zone:'90',sub_zone:'92',box_id:'94'}))),'Mismatched Box');
  assert.equal(state.writes,beforeInvalid,'Invalid hierarchy rejects before all writes');
  assertFailure(await call(edit.action,args(state,parity({zone:'',sub_zone:'',box_id:''}))),'A populated required Zone cannot be cleared');
  assert.equal(state.writes,beforeInvalid,'Required Zone validation is enforced on the server');
  state.sqlite.prepare('UPDATE customer_entry_layout SET fields=? WHERE id=1').run(JSON.stringify(initial.entryLayout.fields.map(field=>field.id==='zone'?{...field,rule:'optional'}:field)));
  assertSaved(await call(edit.action,args(state,parity({zone:'',sub_zone:'',box_id:''}))));
  reopened=await edit.loader(args(state,undefined,1,'GET'));
  assert.equal(reopened.selectedZoneId,'');assert.equal(reopened.selectedSubZoneId,'','Explicit null must shadow the creation audit');
  assert.equal(latestLocation().zone_id,null);assert.equal(latestLocation().sub_zone_id,null);
  assertSaved(await call(edit.action,args(state,form({box_id:'94'}))));
  reopened=await edit.loader(args(state,undefined,1,'GET'));assert.equal(reopened.selectedZoneId,91);assert.equal(reopened.selectedSubZoneId,93);
  assertSaved(await call(edit.action,args(state,form({box_id:''}))));
  reopened=await edit.loader(args(state,undefined,1,'GET'));
  assert.equal(reopened.selectedZoneId,91);assert.equal(reopened.selectedSubZoneId,93,'Box-only removal retains its actual parents, not the original creation location');
  const before=row(state),count=locationCount();
  state.sqlite.exec("CREATE TRIGGER fixture_location_abort BEFORE INSERT ON customer_audit_logs WHEN NEW.action='location_updated' BEGIN SELECT RAISE(ABORT,'Fixture failed location commit'); END");
  assertFailure(await call(edit.action,args(state,parity({name:'Must roll back',zone:'90',sub_zone:'92',box_id:''}))),'Failed location commit');
  assert.deepEqual(row(state),before,'The customer update and saved location snapshot commit atomically');assert.equal(locationCount(),count);
  state.sqlite.exec('DROP TRIGGER fixture_location_abort');
  state.sqlite.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) VALUES(1,'location_updated',?)").run('{invalid');
  reopened=await edit.loader(args(state,undefined,1,'GET'));
  assert.equal(reopened.selectedZoneId,'','An invalid latest snapshot cannot silently revive an older saved location');
  state.sqlite.close();
}
// END owner-freeze: customer-zone-roundtrip-test

// A real Client Edit -> Save must accept observed API connectivity when the
// control Agent is OFF. Exercise the route, scoped inventory and lock together.
{
  const workspace=await load('app/lib/mikrotik-workspace.ts');
  if(workspace.status!=='evaluated')await workspace.evaluate();
  const now=Date.now(),stamp=age=>new Date(now-age).toISOString();
  const connectedFixture=(mode='api')=>{
    const state=fixture();
    state.sqlite.exec(`ALTER TABLE erp_mikrotik_routers ADD COLUMN updated_at TEXT;
      CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
      INSERT INTO reseller_wallet_installation VALUES(1,'fixture-isp');
      CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
      CREATE TABLE mikrotik_router_connection_modes(router_id INTEGER,mode_key TEXT,enabled INTEGER,priority INTEGER,health_status TEXT,last_checked_at TEXT,updated_at TEXT);
      CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER,is_active INTEGER,last_seen_at TEXT);
      CREATE TABLE mikrotik_sync_policy(tenant_id TEXT,router_id INTEGER,config_json TEXT);
      CREATE TABLE mikrotik_sync_health(tenant_id TEXT,router_id INTEGER,mode TEXT,status TEXT,checked_at TEXT);
      CREATE TABLE mikrotik_sync_monitor(tenant_id TEXT,router_id INTEGER,measurement TEXT);
      CREATE TABLE mikrotik_sync_snapshots(tenant_id TEXT,router_id INTEGER,transport TEXT,collected_at TEXT);
      CREATE TABLE network_workspace_visibility(tenant_id TEXT,role TEXT,disabled_json TEXT);
      UPDATE erp_mikrotik_routers SET connection_mode='api_ssl' WHERE id=10;`);
    const policy=workspace.namespace.legacyPolicy([],false);
    policy.routes.forEach(route=>route.enabled=route.key===mode);policy.interval=1;
    state.sqlite.prepare('INSERT INTO mikrotik_sync_policy VALUES(?,?,?)').run('fixture-isp',10,JSON.stringify(policy));
    state.sqlite.prepare('INSERT INTO settings VALUES(?,?)').run('customer.package.network',JSON.stringify({requireConnected:true,mode:'package',protocols:['pppoe'],fields:[]}));
    state.policy=policy;
    return state;
  };
  const health=(state,mode='api',age=70000,status='verified',tenant='fixture-isp')=>state.sqlite.prepare('INSERT INTO mikrotik_sync_health VALUES(?,?,?,?,?)').run(tenant,10,mode,status,stamp(age));
  const monitor=(state,mode='api',age=70000)=>state.sqlite.prepare('INSERT INTO mikrotik_sync_monitor VALUES(?,?,?)').run('fixture-isp',10,JSON.stringify({mode,checkedAt:stamp(age),cpu:5}));
  const save=state=>call(edit.action,args(state,form({name:'API verified customer',net_client_form_mode:'package'})));
  principal=actor();
  for(const mode of ['api','api_ssl','direct_rest','tunnel_rest']){
    const state=connectedFixture(mode);health(state,mode);
    if(mode==='api_ssl')state.sqlite.exec("UPDATE mikrotik_sync_health SET checked_at=replace(substr(checked_at,1,19),'T',' ')");
    assertSaved(await save(state),mode+' successful Test Connection permits Edit Save with Agent OFF');
    assert.equal(row(state).name,'API verified customer');assert.equal(row(state).mikrotik_router_id,10);
  }
  for(const kind of ['monitor','sync']){
    const state=connectedFixture();health(state,'api',110000,'failed');
    if(kind==='monitor')monitor(state);
    else state.sqlite.prepare('INSERT INTO mikrotik_sync_snapshots VALUES(?,?,?,?)').run('fixture-isp',10,'api',stamp(70000));
    assertSaved(await save(state),'Newer successful API '+kind+' supersedes older failure and legacy API-SSL preference');
  }
  {
    const state=connectedFixture('direct_rest');
    state.sqlite.prepare('INSERT INTO mikrotik_router_connection_modes VALUES(?,?,?,?,?,?,?)').run(10,'direct_rest',1,1,'connected',stamp(95000),stamp(600000));
    assertSaved(await save(state),'Raw verified REST receipt at 95 seconds stays eligible through the direct verification window');
  }
  for(const scenario of ['stale','future','failed','unverified','saved-off','role-off','global-off','family-off','hidden-monitor','foreign-health','foreign-owner','endpoint-changed','policy-changed','inflight-monitor','newer-failure-after-monitor-start','missing']){
    const state=connectedFixture();
    if(scenario==='stale')health(state,'api',301000);
    else if(scenario==='future')health(state,'api',-60000);
    else if(scenario==='foreign-health')health(state,'api',70000,'verified','other-isp');
    else if(scenario!=='missing'&&scenario!=='hidden-monitor')health(state);
    if(['failed','unverified'].includes(scenario)){
      state.sqlite.exec('DELETE FROM mikrotik_sync_health');monitor(state);
      health(state,'api',10000,scenario);
    }
    if(scenario==='saved-off'){
      state.policy.routes.forEach(route=>route.enabled=false);
      state.sqlite.prepare('UPDATE mikrotik_sync_policy SET config_json=?').run(JSON.stringify(state.policy));
    }
    if(['role-off','global-off'].includes(scenario))state.sqlite.prepare('INSERT INTO network_workspace_visibility VALUES(?,?,?)').run('fixture-isp',scenario==='role-off'?'manager':'*','["mode.api"]');
    if(scenario==='family-off')state.sqlite.exec("INSERT INTO network_workspace_visibility VALUES('fixture-isp','manager','[\"family.mikrotik\"]')");
    if(scenario==='hidden-monitor'){
      monitor(state);state.sqlite.prepare('INSERT INTO settings VALUES(?,?)').run('network.mikrotik.collection.inventory.10','{"discovery":true,"monitoring":false,"ping":true,"graph":true}');
    }
    if(scenario==='foreign-owner')state.sqlite.exec("INSERT INTO mikrotik_managed_routers VALUES(10,'other-isp')");
    if(scenario==='endpoint-changed')state.sqlite.prepare('UPDATE erp_mikrotik_routers SET updated_at=? WHERE id=10').run(stamp(10000));
    if(scenario==='policy-changed')state.sqlite.prepare('INSERT INTO mikrotik_router_connection_modes VALUES(?,?,?,?,?,?,?)').run(10,'outbound_agent',0,1,'not_tested',null,stamp(10000));
    if(scenario==='inflight-monitor'){
      state.sqlite.exec('DELETE FROM mikrotik_sync_health');
      state.sqlite.prepare('INSERT INTO mikrotik_sync_monitor VALUES(?,?,?)').run('fixture-isp',10,JSON.stringify({mode:'api',startedAt:stamp(70000),checkedAt:stamp(5000)}));
      state.sqlite.prepare('UPDATE erp_mikrotik_routers SET updated_at=? WHERE id=10').run(stamp(10000));
    }
    if(scenario==='newer-failure-after-monitor-start'){
      state.sqlite.exec('DELETE FROM mikrotik_sync_health');
      state.sqlite.prepare('INSERT INTO mikrotik_sync_monitor VALUES(?,?,?)').run('fixture-isp',10,JSON.stringify({mode:'api',startedAt:stamp(70000),checkedAt:stamp(5000)}));
      health(state,'api',10000,'failed');
    }
    const before=row(state),writes=state.writes,result=await save(state);
    assertFailure(result,scenario+' cannot bypass the connected-router lock');
    if(scenario==='foreign-owner')assert.equal(result.error,'Router outside your assignment.');
    else assert.equal(result.error,'A recently verified connected router is required.',scenario);
    assert.deepEqual(row(state),before);assert.equal(state.writes,writes,scenario+' must stop before customer/audit writes');
  }
  for(const [age,accepted] of [[30000,true],[46000,false]]){
    const state=connectedFixture('outbound_agent');
    state.sqlite.prepare('INSERT INTO mikrotik_router_agent_tokens VALUES(?,?,?)').run(10,1,stamp(age));
    const result=await save(state);
    if(accepted)assertSaved(result,'The existing recent Agent heartbeat remains valid');
    else assertFailure(result,'The Agent-only Edit Save fence remains 45 seconds');
  }
  console.log('PASS actual Client Edit Save: API/API-SSL/REST/Tunnel verification and API monitor/Sync accepted with Agent OFF; stale/future/error/OFF/foreign/changed-config refused before writes; Agent 45-second fence unchanged');
}

{
  const state=fixture();
  principal=actor(100,['*'],'admin');
  const initial=(await create.loader(args(state,undefined,1,'GET'))).layout;
  const key='custom_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const other='custom_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const fields=[...initial.fields.map(f=>['special_note','phone','is_vip'].includes(f.id)?{...f,hidden:true}:f),
    {id:key,label:'Install note',kind:'text',section:'contact',hidden:false,rule:'optional',source:'',equals:''},
    {id:other,label:'Other note',kind:'text',section:'service',hidden:false,rule:'optional',source:'',equals:''}];
  const config=new FormData();
  config.set('intent','entry-layout');
  config.set('layout',JSON.stringify({revision:initial.revision,fields,sections:initial.sections}));
  const saved=await call(create.action,args(state,config));
  assert.ok((saved instanceof Response?await saved.json():saved).saved);
  const revision=(await create.loader(args(state,undefined,1,'GET'))).layout.revision;
  state.sqlite.prepare("UPDATE customers SET special_note='Private legacy note',is_vip=1,balance=432 WHERE id=1").run();
  state.sqlite.prepare("INSERT INTO customer_entry_values(id,custom_form_data) VALUES(1,?)").run(JSON.stringify({[key]:'old',[other]:'retain'}));
  const body=form({intent:'entry-parity',entry_revision:String(revision),[key]:'old'});
  body.delete('phone');
  body.delete('monthly_bill');
  body.set('special_note','must not overwrite');
  const before=row(state);
  const beforeWrites=state.writes;
  assertSaved(await call(edit.action,args(state,body)),'Configured Edit no-op');
  assert.deepEqual(row(state),before);
  assert.equal(state.writes,beforeWrites);
  body.set('name','Updated fixture customer');
  body.set(key,'updated');
  assertSaved(await call(edit.action,args(state,body)),'Configured Edit update');
  const after=row(state);
  assert.equal(after.id,before.id);
  assert.equal(after.name,'Updated fixture customer');
  for(const field of ['phone','special_note','is_vip','monthly_bill','balance','client_code','username','nid_photo_key','mikrotik_router_id'])assert.equal(after[field],before[field],field+' must remain unchanged');
  assert.equal(currentBack(state),originalBack);
  assert.equal(state.sqlite.prepare("SELECT COUNT(*) n FROM customers").get().n,2);
  assert.deepEqual(JSON.parse(state.sqlite.prepare("SELECT custom_form_data FROM customer_entry_values WHERE id=1").get().custom_form_data),{[key]:'updated',[other]:'retain'});
  body.set('entry_revision',String(revision-1));
  body.set('name','stale update');
  assertFailure(await call(edit.action,args(state,body)),'Stale form layout');
  assert.equal(row(state).name,'Updated fixture customer');
  principal=actor();
  state.sqlite.close();
}

// #826: reuse the authorized Add form configuration action and remain in Edit.
{
  const state=fixture();
  const quick=new FormData();
  quick.set('intent','quick-add-location');
  quick.set('category','sub-zone');
  quick.set('parent_id','90');
  quick.set('location_name','Fixture sub-zone');
  principal=actor();
  assertFailure(await call(edit.action,args(state,quick)),'Unauthorized quick add');
  principal=actor(100,['*'],'admin');
  const result=await call(edit.action,args(state,quick));
  assert.ok(result instanceof Response&&result.status===200);
  assert.ok((await result.json()).saved);
  assert.equal(state.sqlite.prepare("SELECT parent_id FROM config_options WHERE name='Fixture sub-zone'").get().parent_id,90);
  assert.equal(state.sqlite.prepare("SELECT COUNT(*) n FROM customers").get().n,2);
  principal=actor();
  state.sqlite.close();
}

// #826: existing published values are scoped to one customer and only changed
// visible values are written, while a stale publication is rejected.
{
  const state=fixture();
  principal=actor(100,['*'],'admin');
  state.sqlite.exec(`CREATE TABLE erp_ui_revisions(id INTEGER PRIMARY KEY,config_json TEXT);
    CREATE TABLE erp_ui_publication(singleton INTEGER PRIMARY KEY,revision_id INTEGER);
    CREATE TABLE erp_ui_field_values(id INTEGER PRIMARY KEY,entity TEXT,field_key TEXT,customer_id INTEGER,value_json TEXT,edited_by INTEGER,updated_at TEXT,UNIQUE(customer_id,field_key));
    INSERT INTO erp_ui_publication VALUES(1,1);`);
  const field=(key,visible)=>({key,source:'custom',label:{en:key,bn:key},type:'text',visible,required:false,width:1});
  const config={forms:[{entity:'customer',sections:[{key:'test',visible:true,label:{en:'Details',bn:'Details'},fields:[field('fixture_note',true),field('hidden_note',false)]}]}]};
  state.sqlite.prepare('INSERT INTO erp_ui_revisions VALUES(1,?)').run(JSON.stringify(config));
  const put=state.sqlite.prepare("INSERT INTO erp_ui_field_values(entity,field_key,customer_id,value_json,edited_by) VALUES('customer',?,?,?,100)");
  put.run('fixture_note',1,JSON.stringify('old'));
  put.run('hidden_note',1,JSON.stringify('private legacy'));
  put.run('fixture_note',2,JSON.stringify('other customer'));
  const initial=await edit.loader(args(state,undefined,1,'GET'));
  assert.equal(initial.publishedValues.fixture_note,'old');
  assert.ok(!Object.hasOwn(initial.publishedValues,'hidden_note'));
  assert.equal(initial.publishedSections[0].fields.length,1);
  const body=form({intent:'entry-parity',entry_revision:String(initial.entryLayout.revision),published_revision:initial.publishedRevision,'ui_field.fixture_note':'new'});
  assertSaved(await call(edit.action,args(state,body)),'Published edit');
  const get=state.sqlite.prepare('SELECT value_json FROM erp_ui_field_values WHERE customer_id=? AND field_key=?');
  assert.equal(JSON.parse(get.get(1,'fixture_note').value_json),'new');
  assert.equal(JSON.parse(get.get(1,'hidden_note').value_json),'private legacy');
  assert.equal(JSON.parse(get.get(2,'fixture_note').value_json),'other customer');
  body.set('ui_field.hidden_note','forged');
  assertFailure(await call(edit.action,args(state,body)),'Hidden published field');
  body.delete('ui_field.hidden_note');
  body.set('published_revision','stale');
  assertFailure(await call(edit.action,args(state,body)),'Stale publication');
  principal=actor();
  state.sqlite.close();
}

// Scoped choices, copied addresses and package metadata are resolved in the real form action.
{
  const state=fixture();
  for (const field of ['name','mobile_number','protocol_type','zone','connection_type','package_id','client_type','billing_status','connection_date','billing_start_month','expire_date']) {
    const incomplete=newForm();incomplete.set(field,'');
    assert.equal((await call(create.action,args(state,incomplete))).field,field);
  }
  const noProfile=newForm({protocol_type:'pppoe'});
  assert.equal((await call(create.action,args(state,noProfile))).field,'mikrotik_profile');
  assert.equal(state.writes,0);
  const routed=await create.loader(args(state,undefined,1,'GET'));
  assert.deepEqual([...routed.staff],['Fixture staff']);
  assert.deepEqual(Array.from(routed.packages,p=>p.id),[1]);
  const details=newForm({mobile_number:'01700000001',phone:'',connected_by:'Fixture staff',present_address:'Example road',permanent_address:'Old',same_as_present:'1',billing_start_month:'2026-11'});
  state.sqlite.exec("UPDATE packages SET mikrotik_profile_name='Demo 30M' WHERE id=1");
  assertSaved(await call(create.action,args(state,details)),'Scoped onboarding');
  assert.equal(lastCreateInput.permanent_address,'Example road');
  assert.equal(lastCreateInput.phone,'01700000001');
  assert.equal(lastCreateInput.connected_by,'Fixture staff');
  assert.equal(lastCreateInput.server_name,'Fixture router');
  assert.equal(lastCreateInput.mikrotik_profile,'Demo 30M');
  const before=state.writes;
  details.set('connected_by','Other branch staff');
  assert.equal((await call(create.action,args(state,details))).field,'connected_by');
  details.set('connected_by','Fixture staff');details.set('package_id','2');
  assert.equal((await call(create.action,args(state,details))).field,'package_id');
  assert.equal(state.writes,before);
  state.sqlite.close();
}

// Only an authorized, explicit edit changes a customer's rate.
{
  const state=fixture();
  for(const invalid of ["","NaN","-1","10000000.01","999.999","2e3"]) {
    assert.equal((await call(create.action,args(state,newForm({monthly_bill_override:invalid})))).field,"monthly_bill_override");
  }
  principal=actor(100,["customers.create"]);
  assert.equal((await create.loader(args(state,undefined,1,"GET"))).canEditMonthlyBill,false);
  assert.equal((await call(create.action,args(state,newForm({monthly_bill_override:"499"})))).field,"monthly_bill_override");
  assert.equal(state.writes,0);
  principal=actor();
  assertSaved(await call(create.action,args(state,newForm({monthly_bill_override:"499.50"}))),'Manual monthly charge');
  const saved=state.sqlite.prepare("SELECT monthly_bill FROM customers WHERE client_code='FIXTURE-NEW'").get();
  assert.equal(saved.monthly_bill,499.50);
  const audit=JSON.parse(state.sqlite.prepare("SELECT changes_json FROM customer_audit_logs ORDER BY id DESC LIMIT 1").get().changes_json);
  assert.equal(audit.monthly_bill,499.50);assert.equal(audit.package_price,1000);
  state.sqlite.close();
}

// A form manager can change onboarding rules. In-use definitions are protected in SQLite.
{
  const state=fixture(), db=state.env.DB;
  const ordinary=actor();
  const manager=actor(100,['customers.create','customers.update','customers.form.manage']);
  const defaults=(await create.loader(args(state,undefined,1,'GET'))).layout;
  assert.ok(defaults.fields.find(f=>f.id==='client_code').rule==='required');
  const key='custom_11111111-1111-4111-8111-111111111111';
  const extra={id:key,label:'Install note',kind:'text',section:'contact',hidden:false,rule:'when',source:'protocol_type',equals:'ipoe'};
  const fields=[...defaults.fields.map(f=>f.id==='client_code'?{...f,rule:'optional'}:f),extra];
  const definition=await load('app/lib/customer-entry.ts',{real:true});
  if(definition.status!=='evaluated') await definition.evaluate();
  const checkValue=definition.namespace.customValueError;
  assert.equal(checkValue({...extra,kind:'number'},'-12.5'),'');
  assert.equal(checkValue({...extra,kind:'date'},'2028-02-29'),'');
  assert.ok(checkValue({...extra,kind:'number'},'twelve'));
  assert.ok(checkValue({...extra,kind:'date'},'2026-02-29'));
  function settings(revision,fields,sections=defaults.sections){
    const body=new FormData();body.set('intent','entry-layout');body.set('layout',JSON.stringify({revision,fields,sections}));
    return call(create.action,args(state,body)).then(result=>result instanceof Response?result.json():result);
  }
  assert.match((await settings(0,fields)).error,/permission/i);
  principal=manager;
  assert.ok((await settings(0,fields)).saved);
  assert.match((await settings(0,fields)).error,/another administrator/i);
  const client=newForm();client.delete('client_code');
  assert.equal((await call(create.action,args(state,client))).field,key);
  const raw=await load('app/lib/db.ts',{real:true});if(raw.status!=='evaluated') await raw.evaluate();
  const record=await raw.namespace.createCustomer(db,{name:'Layout test',phone:'01',client_code:'LAYOUT'},undefined,undefined,undefined,{[key]:'A note'},1);
  const id=record.meta.last_row_id;
  const formJson=async()=> (await db.prepare("SELECT custom_form_data FROM customer_entry_values WHERE id=?").bind(id).first()).custom_form_data;
  assert.equal(JSON.parse(await formJson())[key],'A note');
  assert.ok((await create.loader(args(state,undefined,1,'GET'))).used.includes(key));
  assert.match((await settings(1,fields.filter(f=>f.id!==key))).error,/contains customer data/i);
  assert.match((await settings(1,fields.map(f=>f.id===key?{...f,hidden:true}:f))).error,/contains customer data/i);
  assert.match((await settings(1,fields.map(f=>f.id===key?{...f,kind:'number'}:f))).error,/contains customer data/i);
  const clear=new FormData();clear.set('intent','extra-values');clear.set(key,'');clear.set('previous',await formJson());
  principal=actor(100,['*'],'admin');
  assert.equal((await call(edit.action,args(state,clear,id))).status,404,'Scoped admin cannot edit a routerless customer outside its assignment');
  principal=actor(300,['*'],'admin');
  assert.ok((await call(edit.action,args(state,clear,id))).extraSaved);
  assert.ok((await settings(1,fields.filter(f=>f.id!==key))).saved);
  await assert.rejects(raw.namespace.createCustomer(db,{name:'Race',phone:'01',client_code:'RACE'},undefined,undefined,undefined,{[key]:'stale'}),/field_unavailable/);
  assert.equal(state.sqlite.prepare("SELECT COUNT(*) n FROM customers WHERE client_code='RACE'").get().n,0);
  await assert.rejects(raw.namespace.createCustomer(db,{name:'Stale rules',phone:'01',client_code:'RULES'},undefined,undefined,undefined,{},1),/settings changed/);
  assert.equal(state.sqlite.prepare("SELECT COUNT(*) n FROM customers WHERE client_code='RULES'").get().n,0);
  const newSection={id:'section_11111111-1111-4111-8111-111111111111',label:'Installation details'};
  const sections=[newSection,...defaults.sections];
  const requiredExtra={...extra,section:newSection.id,rule:'required',source:'',equals:''};
  const arranged=[...defaults.fields,requiredExtra];
  principal=ordinary;
  assert.match((await settings(2,arranged,sections)).error,/permission/i);
  principal=manager;
  assert.ok((await settings(2,arranged,sections)).saved);
  const updated=await create.loader(args(state,undefined,1,'GET'));
  assert.deepEqual({...updated.layout.sections[0]},newSection);
  assert.equal(updated.layout.fields.find(f=>f.id===key).section,newSection.id);
  assert.equal((await call(create.action,args(state,newForm()))).field,key);
  assert.ok((await settings(3,arranged,defaults.sections)).error);
  assert.ok((await settings(3,arranged,[newSection,...sections])).error);
  const relocated=arranged.map(f=>f.id===key?{...f,section:'service'}:f);
  assert.ok((await settings(3,relocated,defaults.sections)).saved);
  principal=ordinary;state.sqlite.close();
}

// Exercise the real persistence helper separately from the ambiguous-write failure stub.
{
  const state=fixture();
  const module=await load('app/lib/db.ts',{real:true});await module.evaluate();
  const input={name:'Sample',phone:'01700000001',package_id:'1',client_code:'TEST-NEW',monthly_bill:3,
    connection_date:'2026-11-01',billing_start_month:'2026-12',expire_date:'2026-12-18',connected_by:'First; Second'};
  const saved=await module.namespace.createCustomer(state.env.DB,input);
  const customer=row(state,saved.meta.last_row_id);
  assert.equal(customer.monthly_bill,1000);assert.equal(customer.connected_by,'First; Second');
  for(const price of [0,499.50,10000000]) {
    const overridden=await module.namespace.createCustomer(state.env.DB,{...input,client_code:'CUSTOM-'+price},undefined,undefined,price);
    assert.equal(row(state,overridden.meta.last_row_id).monthly_bill,price);
  }
  assert.equal(state.sqlite.prepare('SELECT price FROM packages WHERE id=1').get().price,1000);
  assert.equal(customer.billing_start_month,'2026-12');assert.equal(customer.billing_day,18);
  assert.equal(customer.connection_date,input.connection_date);assert.equal(customer.expire_date,input.expire_date);
  await assert.rejects(module.namespace.createCustomer(state.env.DB,input),error=>error.field==='client_code');
  await assert.rejects(module.namespace.createCustomer(state.env.DB,{...input,billing_start_month:'2026-13'}),error=>error.field==='billing_start_month');
  state.sqlite.close();
}

// New clients receive two independent private objects, not duplicated front bytes.
{
  const state=fixture();
  const result=await call(create.action,args(state,newForm({nid_photo:image(),nid_back_photo:image('back')})));
  assertSaved(result,'Create with both sides');
  const created=state.sqlite.prepare('SELECT * FROM customers ORDER BY id DESC LIMIT 1').get();
  const back=currentBack(state,created.id);
  assert.match(created.nid_photo_key,/^customers\/pending\/.+-nid$/);
  assert.match(back,/^customers\/pending\/.+-nid-back$/);
  assert.notEqual(created.nid_photo_key,back);
  assert.deepEqual(Buffer.from(state.objects.get(created.nid_photo_key)),frontBytes);
  assert.deepEqual(Buffer.from(state.objects.get(back)),backBytes);
  assert.equal(state.puts.length,2);
  for(const upload of state.puts)assert.equal(upload.options.httpMetadata.cacheControl,'private, no-store');
  assert.equal(historyRows(state).filter(item=>item.customer_id===created.id&&item.object_key===back).length,1);
  assert.equal(state.deletes.length,0);
  state.sqlite.close();
}

// A submitted storage pointer must never attach another customer's private image.
{
  const state=fixture(),body=newForm();
  body.set('nid_photo_key','customers/2/99999999-9999-4999-8999-999999999999-nid');
  assertSaved(await call(create.action,args(state,body)),'Create with a forged raw NID pointer');
  assert.equal(lastCreateInput.nid_photo_key,undefined,'Only server-generated upload keys may reach createCustomer');
  const created=state.sqlite.prepare('SELECT * FROM customers ORDER BY id DESC LIMIT 1').get();
  assert.equal(created.nid_photo_key,null,'No uploaded front means no private front reference');
  assert.equal(state.puts.length,0);
  state.sqlite.close();
}

// A simultaneous replacement archives the former front and preserves earlier backs.
{
  const state=fixture();
  assertSaved(await call(edit.action,args(state,form({nid_photo:image(),nid_back_photo:image('back')}))),'Edit both sides');
  const front=row(state).nid_photo_key,back=currentBack(state);
  assert.match(front,/^customers\/1\/.+-nid$/);
  assert.notEqual(back,originalBack);assert.notEqual(front,back);
  assert.deepEqual(Buffer.from(state.objects.get(front)),frontBytes);
  assert.deepEqual(Buffer.from(state.objects.get(back)),backBytes);
  assert.equal(state.puts.length,2);
  const retained=historyRows(state).map(item=>item.object_key);
  assert.ok(retained.includes(originalFront)&&retained.includes(originalBack)&&retained.includes(back));
  assert.equal(state.deletes.length,0);
  state.sqlite.close();
}

// A back-only edit must be treated as a change, even when every profile field matches.
{
  const state=fixture();
  assertSaved(await call(edit.action,args(state,form({nid_back_photo:image('back')}))),'Back-only edit');
  const back=currentBack(state);
  assert.match(back,/^customers\/1\/.+-nid-back$/);
  assert.notEqual(back,originalBack);
  assert.equal(row(state).nid_photo_key,originalFront);
  assert.deepEqual(Buffer.from(state.objects.get(back)),backBytes);
  assert.equal(state.puts.length,1);
  assert.equal(historyRows(state).length,2,'Prior back version remains available');
  assert.ok(state.sqlite.prepare('SELECT changes_json FROM customer_audit_logs WHERE customer_id=1').get(),'Back-only save is audited');
  assert.equal(state.deletes.length,0);
  assert.ok(state.objects.has(originalFront)&&state.objects.has(originalBack));
  state.sqlite.close();
}

// An ordinary no-file submit leaves both the legacy front and current back intact.
{
  const state=fixture();
  const empty=new File([],'',{type:'application/octet-stream'});
  assertSaved(await call(edit.action,args(state,form({nid_photo:empty,nid_back_photo:empty}))),'No-image edit');
  assert.equal(row(state).nid_photo_key,originalFront);
  assert.equal(currentBack(state),originalBack);
  assert.equal(historyRows(state).length,1);
  assert.equal(state.puts.length,0);
  assert.equal(state.deletes.length,0);
  state.sqlite.close();
}

// Validate every selected file before storing the first valid file or writing D1.
for(const invalid of [new File(['fixture'],'bad.svg',{type:'image/svg+xml'}),new File(['not an image'],'spoof.png',{type:'image/png'}),new File([new Uint8Array(5*1024*1024+1)],'large.png',{type:'image/png'})]) {
  for(const [name,action] of [['create',create.action],['edit',edit.action]]) {
    const state=fixture();const before=createCalls;
    const result=await call(action,args(state,(name==='create'?newForm:form)({nid_photo:image(),nid_back_photo:invalid})));
    assertFailure(result,name+' with invalid second image');
    assert.equal(state.puts.length,0,name+' must validate the second image before the first R2 put');
    assert.equal(state.writes,0,name+' invalid uploads cannot write D1');
    assert.equal(createCalls,before,'Invalid selection cannot create a customer');
    assert.equal(state.deletes.length,0);
    state.sqlite.close();
  }
}

// Missing optional history schema fails before either upload or customer creation.
{
  const state=fixture({history:false});const before=createCalls;
  assertFailure(await call(create.action,args(state,newForm({nid_photo:image(),nid_back_photo:image('back')}))),'Create without history table');
  assert.equal(state.puts.length,0);assert.equal(state.writes,0);assert.equal(createCalls,before);
  state.sqlite.close();
}

// BEGIN owner-freeze: customer-zone-scope-test
// Missing permissions and out-of-scope customers cannot expose or mutate images.
for(const [who,id] of [[actor(100,[]),1],[null,1],[actor(),2]]) {
  principal=who;
  for(const [name,fn,method] of [['edit action',edit.action,'POST'],['edit loader',edit.loader,'GET']]) {
    const state=fixture();
    const denied=await call(fn,args(state,form({nid_photo:image(),nid_back_photo:image('back')}),id,method));
    if(id===2)assert.ok(denied instanceof Response&&denied.status===404,name+' must conceal out-of-scope customer');
    else if(method==='GET')assert.ok(denied instanceof Response&&denied.status===403,name+' must require edit permission');
    else assert.match(denied.error,/permission required/i,name+' must reject missing edit permission');
    assert.equal(state.puts.length,0);assert.equal(state.writes,0);assert.equal(state.deletes.length,0);
    assert.ok(!state.reads.some(sql=>/FROM customer_(?:document_history|kyc_documents|kyc_extended_documents)/.test(sql)),name+' must reject before private document reads');
    assert.ok(!state.reads.some(sql=>/SELECT \* FROM customers/.test(sql)),name+' must reject before reading the full profile');
    assert.ok(!state.reads.some(sql=>/FROM customer_audit_logs/.test(sql)),name+' must reject before reading saved Zone audit data');
    state.sqlite.close();
  }
}
principal=actor();

// END owner-freeze: customer-zone-scope-test
// Fail the append after the UPDATE has run: D1 batch rollback keeps both prior sides.
{
  const state=fixture();
  state.sqlite.exec("CREATE TEMP TRIGGER fail_nid_back BEFORE INSERT ON customer_document_history WHEN NEW.object_key GLOB '*-nid-back' BEGIN SELECT RAISE(ABORT,'Fixture history write failure'); END");
  let result;
  try{result=await call(edit.action,args(state,form({nid_photo:image(),nid_back_photo:image('back')})));}
  catch(error){assert.match(String(error),/Fixture history write failure/);result={error:String(error)};}
  assertFailure(result,'Failed document batch');
  assert.equal(row(state).nid_photo_key,originalFront,'Failed batch must roll back front replacement');
  assert.equal(currentBack(state),originalBack,'Failed batch must retain original back');
  assert.equal(historyRows(state).length,1,'History insertion must be atomic with front update');
  assert.equal(state.sqlite.prepare('SELECT COUNT(*) n FROM customer_audit_logs').get().n,0,'Failed save cannot leave a success audit');
  assert.ok(state.objects.has(originalFront)&&state.objects.has(originalBack),'Existing R2 documents must remain');
  assert.ok(!state.deletes.includes(originalFront)&&!state.deletes.includes(originalBack),'Cleanup must never delete earlier committed documents');
  state.sqlite.close();
}

// A lost success response is ambiguous: committed references must still point to images.
{
  const state=fixture();state.failAfterCommit=true;
  assertFailure(await call(edit.action,args(state,form({nid_photo:image(),nid_back_photo:image('back')}))),'Lost commit response');
  const front=row(state).nid_photo_key,back=currentBack(state);
  assert.notEqual(front,originalFront);assert.notEqual(back,originalBack);
  assert.ok(state.objects.has(front)&&state.objects.has(back),'A committed image must not be deleted because its success response was lost');
  assert.equal(state.deletes.length,0);
  state.sqlite.close();
}

// A failure after createCustomer committed cannot remove its front document.
{
  const state=fixture();
  state.sqlite.exec("CREATE TEMP TRIGGER fail_created_back BEFORE INSERT ON customer_document_history WHEN NEW.object_key GLOB '*-nid-back' BEGIN SELECT RAISE(ABORT,'Fixture follow-up failure'); END");
  const result=await call(create.action,args(state,newForm({nid_photo:image(),nid_back_photo:image('back')})));
  assertFailure(result,'Create follow-up failure');
  const created=state.sqlite.prepare('SELECT * FROM customers ORDER BY id DESC LIMIT 1').get();
  assert.ok(created.id>2,'The committed customer must remain identifiable');
  assert.ok(state.objects.has(created.nid_photo_key),'Committed front image must not be deleted');
  assert.equal(state.deletes.length,0,'Do not delete uploaded objects after customer creation committed');
  state.sqlite.close();
}

// createCustomer may commit but lose its response before returning the new ID.
{
  const state=fixture();failCreateResponse=true;
  let result;
  try{result=await call(create.action,args(state,newForm({nid_photo:image(),nid_back_photo:image('back')})));}
  finally{failCreateResponse=false;}
  assertFailure(result,'Lost customer creation response');
  assert.match(result.error,/Client List/i,'An uncertain save must direct the operator to check Client List before retrying');
  const created=state.sqlite.prepare('SELECT * FROM customers ORDER BY id DESC LIMIT 1').get();
  assert.ok(created.id>2,'The fixture must commit customer creation before throwing');
  assert.ok(state.objects.has(created.nid_photo_key),'An uncertain create response must not remove the committed front');
  assert.equal(state.deletes.length,0,'Preserve uploaded objects when createCustomer may have committed');
  state.sqlite.close();
}

// BEGIN owner-freeze: customer-zone-component-test
// Run the actual edit component with retained hooks. Only transport and child
// components are stubbed; the location value/option/callback logic is unchanged.
{
  const definition=await load('app/lib/customer-entry.ts',{real:true});if(definition.status!=='evaluated')await definition.evaluate();
  const source=ts.transpileModule(fs.readFileSync('app/routes/customers.$customerId.edit.tsx','utf8'),{
    fileName:'customers.$customerId.edit.tsx',compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true
  });assert.equal(source.diagnostics?.length||0,0);
  const original={customer:{...profile,id:1,box_id:null,custom_form_data:'{}'},policy:null,inventory:null,
    entryLayout:{revision:1,sections:[{id:'address',label:'Location'}],fields:['zone','sub_zone','box_id'].map(id=>({id,label:id,kind:'standard',section:'address',rule:'optional',hidden:false}))},
    packages:[],boxes:[],zones:[],subZones:[],staff:[],configOptions:[],routerOptions:[],publishedSections:[],publishedValues:{},publishedRevision:'fixture',used:[],
    selectedZoneId:'',selectedSubZoneId:'',kycDocuments:[],onboardingConsents:[],canToggle:false,canInternet:false,canManageLocations:false,canManageFields:false};
  let data=original,cursor=0,tree,dirty=false;const slots=[],effects=[];
  const react={Fragment:Symbol('Fragment'),useState(initial){const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;
    return[slots[i],next=>{const value=typeof next==='function'?next(slots[i]):next;if(!Object.is(value,slots[i])){slots[i]=value;dirty=true;}}];},
    useRef(initial){const i=cursor++;return slots[i]??=( {current:initial} );},
    useEffect(effect,deps){const i=cursor++,previous=slots[i];if(!previous||deps.some((v,n)=>!Object.is(v,previous[n]))){slots[i]=deps;effects.push(effect);}}
  };
  const unexpected=()=>{throw Error('Unexpected edit UI transport/server call');};
  const imports=new Proxy({}, {get:()=>unexpected});const exports={};const jsx=(type,props)=>({type,props});
  vm.runInNewContext(source.outputText,{exports,console,Response,Request,URL,
    require(name){
      if(name==='react')return{...react,default:react};
      if(name==='react/jsx-runtime')return{jsx,jsxs:jsx,Fragment:react.Fragment};
      if(name==='react-router')return{Form:'form',Link:'a',useLoaderData:()=>data,useActionData:()=>undefined,useFetcher:()=>({state:'idle',submit:unexpected}),redirect:unexpected};
      if(name==='../lib/use-ui-language')return{useUiLanguage:()=>({t:value=>value})};
      if(name==='../lib/customer-entry')return definition.namespace;
      return imports;
    }
  });
  function render(next=data){data=next;for(let turn=0;turn<8;turn++){cursor=0;dirty=false;tree=exports.default();for(const effect of effects.splice(0))effect();if(!dirty)return;}throw Error('Edit UI failed to settle');}
  function find(node,name){if(!node||typeof node!=='object')return null;if(node.type==='select'&&node.props?.name===name)return node;for(const child of [node.props?.children].flat(Infinity)){const found=find(child,name);if(found)return found;}return null;}
  const selected=name=>find(tree,name)?.props.value;
  const choose=(name,value)=>{const node=find(tree,name);assert.ok(node,'The actual edit form must render '+name);node.props.onChange({target:{value}});render();};
  render();assert.equal(selected('zone'),'');
  const loaded={...original,zones:[{id:90,name:'Saved zone'},{id:91,name:'Other zone'}],subZones:[{id:92,parent_id:90,name:'Saved subzone'},{id:93,parent_id:91,name:'Other subzone'}],boxes:[{id:94,sub_zone_id:92,name:'Saved box'}],selectedZoneId:90,selectedSubZoneId:92};
  render(loaded);assert.equal(selected('zone'),'90');assert.equal(selected('sub_zone'),'92','Late loader/options must hydrate the saved selection');
  choose('box_id','94');assert.equal(selected('box_id'),'94');
  choose('zone','');assert.equal(selected('sub_zone'),'');assert.equal(selected('box_id'),'');
  assert.equal(find(tree,'sub_zone').props.disabled,true,'Clearing Zone disables its child selector');
  // A disabled select is omitted by real form submission. The visible field's
  // hidden fallback must carry the intentional empty child to the action.
  const successfulLocationControls=[];
  function collect(node){
    if(!node||typeof node!=='object')return;
    if(['input','select'].includes(node.type)&&['zone','sub_zone','box_id'].includes(node.props?.name)&&!node.props.disabled)successfulLocationControls.push([node.props.name,node.props.value]);
    for(const child of [node.props?.children].flat(Infinity))collect(child);
  }
  collect(tree);
  assert.deepEqual(successfulLocationControls,[['zone',''],['sub_zone',''],['box_id','']],'Cleared dependent values must survive disabled-select omission');
  const clearState=fixture();
  clearState.sqlite.exec("INSERT INTO config_options(id,name,category,status,parent_id) VALUES(92,'Saved subzone','sub-zone','active',90)");
  clearState.sqlite.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) VALUES(1,'customer_created',?)").run(JSON.stringify({zone_id:90,sub_zone_id:92}));
  const beforeClear=await edit.loader(args(clearState,undefined,1,'GET'));
  assert.equal(beforeClear.selectedZoneId,90);assert.equal(beforeClear.selectedSubZoneId,92);
  clearState.sqlite.prepare('UPDATE customer_entry_layout SET fields=? WHERE id=1').run(JSON.stringify(beforeClear.entryLayout.fields.map(field=>field.id==='zone'?{...field,rule:'optional'}:field)));
  const clearBody=form({intent:'entry-parity',entry_revision:String(beforeClear.entryLayout.revision)});
  for(const [name,value] of successfulLocationControls)clearBody.set(name,value);
  assertSaved(await call(edit.action,args(clearState,clearBody)),'Actual component clear payload with omitted disabled selects');
  const afterClear=await edit.loader(args(clearState,undefined,1,'GET'));
  assert.equal(afterClear.selectedZoneId,'');assert.equal(afterClear.selectedSubZoneId,'','A populated saved child must stay cleared after reload');
  clearState.sqlite.close();
  choose('zone','91');assert.equal(selected('sub_zone'),'');assert.equal(selected('box_id'),'','Changing Zone clears dependent selections');
  render({...loaded,zones:[...loaded.zones,{id:96,name:'Fresh option'}]});
  assert.equal(selected('zone'),'91','A revalidation/options update must preserve the operator’s unsaved choice');
  choose('sub_zone','93');assert.equal(selected('sub_zone'),'93');
  render({...loaded,customer:{...original.customer,id:2},selectedZoneId:90,selectedSubZoneId:92});
  assert.equal(selected('zone'),'90');assert.equal(selected('sub_zone'),'92','Another customer must not inherit this customer’s draft location');
  render(loaded);assert.equal(selected('zone'),'90','Returning after identity change must not revive an old unsaved draft');
}

// END owner-freeze: customer-zone-component-test
// Run both existing Save actions with the connected-router lock enabled.
for(const mode of ['api','api_ssl','direct_rest','outbound_agent','tunnel_rest']){
  const state=fixture(),db=state.sqlite;
  try{
    db.exec(`CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
      INSERT INTO reseller_wallet_installation VALUES(1,'fixture');
      CREATE TABLE mikrotik_sync_health(tenant_id TEXT,router_id INTEGER,mode TEXT,status TEXT,checked_at TEXT);
      CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER,is_active INTEGER,last_seen_at TEXT);
      UPDATE packages SET network_protocol='ipoe' WHERE id=1;`);
    db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('customer.package.network',JSON.stringify({requireConnected:true,mode:'package',protocols:['ipoe'],fields:[]}));
    const error='A recently verified connected router is required.',before=state.writes;
    const add=()=>call(create.action,args(state,newForm({net_client_form_mode:'package'})));
    const update=()=>call(edit.action,args(state,form({net_client_form_mode:'package',name:'Verified edit'})));
    assert.equal((await add()).error,error);assert.equal((await update()).error,error);
    assert.equal(state.writes,before,'Rejected forms made no writes');
    const at=new Date().toISOString();
    if(mode==='outbound_agent')db.prepare('INSERT INTO mikrotik_router_agent_tokens VALUES(10,1,?)').run(at);
    else if(mode==='api_ssl'){
      for(const col of ['last_test_at','last_test_status','last_test_message','routeros_version','updated_at'])db.exec('ALTER TABLE erp_mikrotik_routers ADD COLUMN '+col+' TEXT');
      db.prepare("UPDATE erp_mikrotik_routers SET last_test_status='connected',last_test_at=?,routeros_version='7.fixture',last_test_message='7.fixture',updated_at=? WHERE id=10").run(at,at);
    }else db.prepare("INSERT INTO mikrotik_sync_health VALUES('fixture',10,?,'verified',?)").run(mode,at);
    assertSaved(await add(),mode+' Client Add');assertSaved(await update(),mode+' Client Edit');
    assert.equal(db.prepare("SELECT count(*) n FROM customers WHERE client_code='FIXTURE-NEW'").get().n,1);
    assert.equal(row(state).name,'Verified edit');assert.equal(row(state).mikrotik_router_id,10);
  }finally{db.close();}
}
console.log('PASS Client Add and Edit Save actions: both reject absent verification without writes, then save for each of five verified transports');
console.log('PASS: exact authorized saved Zone preselection, active hierarchy validation, async option hydration and identity-safe draft preservation; customer form actions retain NID versions, validate before writes and preserve committed images on failure');

// Actual edit action: a stale/unavailable router cannot prevent ordinary
// profile corrections when the saved binding and service identity are unchanged.
{
  const state=fixture(),db=state.sqlite;
  try{
    principal=actor();
    db.exec(`CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
      INSERT INTO reseller_wallet_installation VALUES(1,'fixture');
      CREATE TABLE mikrotik_sync_health(tenant_id TEXT,router_id INTEGER,mode TEXT,status TEXT,checked_at TEXT);
      CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER,is_active INTEGER,last_seen_at TEXT);
      INSERT INTO packages(id,name,price,is_active,mikrotik_router_id,speed_mbps) VALUES(3,'Second assigned package',1000,1,10,20);
      UPDATE packages SET network_protocol='ipoe';
      UPDATE customers SET protocol_type='ipoe',server_name='Fixture router' WHERE id=1;`);
    db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('customer.package.network',JSON.stringify({requireConnected:true,mode:'package',protocols:['ipoe'],fields:[]}));
    const update=fields=>call(edit.action,args(state,form({net_client_form_mode:'package',...fields})));
    const error='A recently verified connected router is required.',before=state.writes;
    assert.equal((await call(create.action,args(state,newForm({net_client_form_mode:'package'})))).error,error);
    for(const fields of [{username:'changed-user'},{pppoe_secret:'changed-password'},{status:'inactive'},{package_id:'3'}]){
      assert.equal((await update(fields)).error,error,'Network/service change still requires verification');
    }
    assert.equal((await update({package_id:'2'})).error,'Select a package within your assignment.','A different branch remains out of scope');
    assert.equal(state.writes,before,'Rejected changes did not write');
    assertSaved(await update({name:'Contact corrected',phone:'01800000000',present_address:'Updated address'}),'Existing profile with unavailable router');
    const saved=row(state);
    assert.equal(saved.name,'Contact corrected');assert.equal(saved.phone,'01800000000');assert.equal(saved.present_address,'Updated address');
    assert.equal(saved.package_id,1);assert.equal(saved.mikrotik_router_id,10);assert.equal(saved.protocol_type,'ipoe');assert.equal(saved.username,'fixture-1');
  }finally{db.close();}
}
console.log('PASS existing profile edit without router evidence; new clients and changed service/network bindings still require verified connectivity');

// A standard Bangla name follows the real Add/Edit actions, existing field
// visibility and customer's own row. Only synthetic names are used.
{
  const state=fixture();
  const {sqlite,env}=state;
  try {
    // Production already has this nullable column. Recreate the same shape only in the fixture.
    sqlite.exec('ALTER TABLE customer_entry_values ADD COLUMN name_bn TEXT');
    sqlite.prepare('INSERT INTO customer_entry_values(id,name_bn) VALUES(1,?)').run('বিদ্যমান নমুনা');
    realCreateFixtures.add(env.DB);
    principal=actor();
    const layout=(await create.loader(args(state,undefined,1,'GET'))).layout;
    const key='custom_11111111-1111-4111-8111-111111111111';
    const fields=[...layout.fields,{id:key,label:'Test note',section:'identity',kind:'text',hidden:false,rule:'optional',source:'',equals:''}];
    sqlite.prepare('UPDATE customer_entry_layout SET fields=? WHERE id=1').run(JSON.stringify(fields));
    const requested=newForm({name_bn:'  নমুনা গ্রাহক  ',[key]:'Preserve this note'});
    assertSaved(await call(create.action,args(state,requested)),'Add saves Bangla name with its configured extra fields');
    const id=Number(sqlite.prepare("SELECT id FROM customers WHERE client_code='FIXTURE-NEW'").get().id);
    const values=()=>sqlite.prepare('SELECT name_bn,custom_form_data FROM customer_entry_values WHERE id=?').get(id);
    const reload=()=>edit.loader(args(state,undefined,id,'GET'));
    const update=values=>call(edit.action,args(state,form({intent:'entry-parity',entry_revision:String(layout.revision),client_code:'FIXTURE-NEW',username:'fixture-new',protocol_type:'ipoe',...values}),id));
    assert.equal((await reload()).customer.name_bn,'নমুনা গ্রাহক');
    assert.equal(JSON.parse(values().custom_form_data)[key],'Preserve this note');
    assertSaved(await update({name_bn:'সংশোধিত নাম'}),'Edit saves Bangla name');
    assert.equal((await reload()).customer.name_bn,'সংশোধিত নাম');
    assert.equal((await edit.loader(args(state,undefined,1,'GET'))).customer.name_bn,'বিদ্যমান নমুনা');
    assertSaved(await update({}),'An omitted field keeps the saved name');
    assert.equal(values().name_bn,'সংশোধিত নাম');
    assert.equal((await update({name_bn:'ক'.repeat(151)})).field,'name_bn');
    assert.equal(values().name_bn,'সংশোধিত নাম');
    principal=actor(200);
    assert.ok((await call(edit.loader,args(state,undefined,id,'GET'))) instanceof Response,'An out-of-scope editor cannot read the stored name');
    assert.ok((await update({name_bn:'অন্য শাখা'})) instanceof Response,'An out-of-scope editor cannot change the name');
    principal=actor();
    sqlite.prepare('UPDATE customer_entry_layout SET fields=? WHERE id=1').run(JSON.stringify(fields.map(f=>f.id==='name_bn'?{...f,hidden:true}:f)));
    assert.equal((await reload()).customer.name_bn,undefined,'Disabled fields do not expose a saved name');
    assert.equal((await update({name_bn:'অদৃশ্য ঘর'})).field,'name_bn');
    assert.equal(values().name_bn,'সংশোধিত নাম');
    sqlite.prepare('UPDATE customer_entry_layout SET fields=? WHERE id=1').run(JSON.stringify(fields));
    assertSaved(await update({name_bn:''}),'An explicitly cleared optional name stays empty');
    assert.equal((await reload()).customer.name_bn,'');
    assert.equal(JSON.parse(values().custom_form_data)[key],'Preserve this note');
  } finally { sqlite.close(); }
}
console.log('PASS Bangla name Add → Edit → reload, omission versus clear, field visibility, Branch/POP and custom data preservation');

// The licence's client limit on Add Client: checked before the save and again inside it.
{
  const state=fixture(), {sqlite,env}=state;
  try {
    realCreateFixtures.add(env.DB);
    principal=actor();
    const count=()=>sqlite.prepare('SELECT count(*) n FROM customers').get().n;
    const add=(code,files)=>{const body=newForm(files);body.set('client_code',code);body.set('username',code.toLowerCase());return call(create.action,args(state,body));};
    assert.equal(count(),2);
    licenseClients(env,2);
    assert.match((await add('LIMIT-1',{nid_photo:image()})).error,/allows 2 clients[\s\S]+ক্লায়েন্ট সীমা/u);
    assert.deepEqual([count(),state.puts.length],[2,0],'Refused before any upload');
    licenseClients(env,3);
    state.beforeBatch=sql=>sql.exec("INSERT INTO customers(name,phone,client_code) VALUES('Added first','','FIRST')");
    assert.match((await add('LIMIT-1',{nid_photo:image()})).error,/allows 3 clients/,'Two people adding at once');
    assert.equal(count(),3);
    assert.ok(state.puts.length>0);
    assert.deepEqual([...state.deletes].sort(),state.puts.map(item=>item.key).sort(),'A refused save keeps no document');
    assertSaved(await call(edit.action,args(state,form({name:'Edited at the limit'}))),'Existing clients stay editable');
    licenseClients(env,1);
    assertSaved(await call(edit.action,args(state,form({name:'Edited above a lowered limit'}))),'A lowered limit changes no client');
    const api=await route('api.customers.tsx'),viaApi=code=>call(api.action,{...args(state,''),request:new Request('https://erp.example.invalid/api/customers',{method:'POST',
      headers:{Origin:'https://erp.example.invalid','Content-Type':'application/json'},body:JSON.stringify({name:'API client',phone:form().get('phone'),client_code:code,package_id:1,protocol_type:'ipoe'})})});
    licenseClients(env,3);
    const refused=await viaApi('LIMIT-API');
    assert.equal(refused.status,409);
    assert.match((await refused.json()).message,/allows 3 clients/);
    assert.equal(count(),3);
    licenseClients(env,4);
    assertSaved(await add('LIMIT-1'),'A higher limit');
    licenseClients(env,null);
    assertSaved(await add('LIMIT-2'),'No limit');
    assert.equal(count(),5);
  } finally { sqlite.close(); }
}
console.log('PASS licence client limit on Add Client: pre-check, simultaneous adds, document cleanup, and edits stay possible');

// Before the additive migration, name reads are compatible and explicit
// Bangla-name saves fail atomically instead of claiming persistence.
{
  const state=fixture(), {sqlite,env}=state;
  try {
    realCreateFixtures.add(env.DB);
    principal=actor();
    const initial=await edit.loader(args(state,undefined,1,'GET'));
    assert.equal(initial.customer.name_bn,'');
    assertFailure(await call(create.action,args(state,newForm({name_bn:'নমুনা নাম'}))),'Missing name migration on Add');
    assert.equal(sqlite.prepare("SELECT count(*) n FROM customers WHERE client_code='FIXTURE-NEW'").get().n,0);
    assertFailure(await call(edit.action,args(state,form({intent:'entry-parity',entry_revision:String(initial.entryLayout.revision),name:'Must remain unchanged',name_bn:'নমুনা নাম'}))),'Missing name migration on Edit');
    assert.equal(row(state).name,profile.name,'A failed name write rolls back the rest of the edit');
  } finally { sqlite.close(); }
}
console.log('PASS Bangla-name migration compatibility and atomic no-loss failures');

// Real Add/Edit server actions against migrated D1: unauthorized forged fields
// cannot write; permission plus current installation authority allows save.
{
 const state=fixture(),{sqlite,env}=state;
 try{
   realCreateFixtures.add(env.DB);
   env.PAYMENT_POLICY_MODE="owner_standalone";
   sqlite.exec("ALTER TABLE invoices ADD COLUMN package_id INTEGER;ALTER TABLE invoices ADD COLUMN billing_period TEXT;CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);INSERT INTO reseller_wallet_installation VALUES(1,'fixture');");
   sqlite.exec(fs.readFileSync("migrations/2026-12-22-customer-staff-identity.sql","utf8"));
   sqlite.exec(fs.readFileSync("migrations/2026-12-27-permanent-monthly-discount.sql","utf8"));
   sqlite.exec("INSERT OR REPLACE INTO package_configuration_details(package_id,vat_percent) VALUES(1,5);");
   const rule={discount_type:'fixed',discount_value:'25.50',discount_note:'Fixture special rate',vat_enabled:'1'};
   principal=actor(100,['customers.create','customers.update']);
   assertFailure(await call(create.action,args(state,newForm(rule))),'Forged Add discount');
   assertFailure(await call(edit.action,args(state,form(rule))),'Forged Edit discount');
   assert.equal(row(state).discount_value,0);
   principal=actor(100,['customers.create','customers.update','customers.discount.manage']);
   const initial=await edit.loader(args(state,undefined,1,'GET'));
   assert.equal(initial.discountInitial.discount_value,0);assert.equal(initial.discountVatRates[1],5);
   sqlite.exec(`CREATE TABLE fixture_first_activation(customer_id INTEGER,discount_value REAL);
     CREATE TRIGGER fixture_require_extension_before_active_insert AFTER INSERT ON customers
     WHEN NEW.billing_status='active'
     BEGIN SELECT RAISE(ABORT,'Discount extension is not yet visible'); END;
     CREATE TRIGGER fixture_capture_activation AFTER UPDATE OF billing_status ON customers
     WHEN OLD.billing_status='pending' AND NEW.billing_status='active'
     BEGIN INSERT INTO fixture_first_activation SELECT NEW.id,discount_value FROM customer_release_fields WHERE customer_id=NEW.id AND tenant_id='fixture'; END;`);
   assertSaved(await call(create.action,args(state,newForm(rule))),'Authorized Add discount');
   const added=row(state,sqlite.prepare("SELECT id FROM customers WHERE client_code='FIXTURE-NEW'").get().id);
   assert.equal(added.discount_value,25.5);assert.equal(added.vat_enabled,1);assert.equal(added.billing_status,"active");assert.deepEqual({...sqlite.prepare("SELECT * FROM fixture_first_activation").get()},{customer_id:added.id,discount_value:25.5});
   const previous=JSON.stringify(['fixed',0,'',0]);
   const editRule={...rule,discount_previous:previous};
   assertSaved(await call(edit.action,args(state,form(editRule))),'Authorized Edit discount');
   assert.equal(row(state).discount_value,25.5);
   assertFailure(await call(edit.action,args(state,form({...editRule,discount_value:'30'}))),'Stale Edit discount');
   assert.equal(row(state).discount_value,25.5);
   assertFailure(await call(edit.action,args(state,form({...editRule,discount_type:'percent',discount_value:'101'}))),'Invalid percent discount');
   principal=actor(100,['customers.create','customers.update']);
   const denied=await edit.loader(args(state,undefined,1,'GET'));
   assert.equal(denied.discountInitial,null);assert.ok(!Object.hasOwn(denied.customer,'discount_note'));
   sqlite.exec("UPDATE reseller_wallet_installation SET tenant_id='wrong'");
   principal=actor(100,['customers.create','customers.update','customers.discount.manage']);
   assertFailure(await call(edit.action,args(state,form({...editRule,discount_previous:JSON.stringify(['fixed',25.5,'Fixture special rate',1])}))),'Wrong installation discount');
 }finally{sqlite.close();}
}
console.log('PASS actual Add/Edit discount RBAC, tenant authority, stale saves, validation and private note projection');

{
  const state=fixture(),{sqlite}=state;
  try {
    principal=actor(100,['customers.create','customers.update'],'admin');
    const before=await edit.loader(args(state,undefined,1,'GET'));
    assert.deepEqual(Array.from(before.staff,x=>x.name),['Fixture staff']);
    assertFailure(await call(edit.action,args(state,form({assigned_to:'Other branch staff'}))),'Scoped admin cannot assign outside branch');
    assertFailure(await call(create.action,args(state,newForm({assigned_to:'Other branch staff'}))),'Scoped admin cannot select another branch on Add');
    assert.equal(row(state).assigned_to,profile.assigned_to);
    sqlite.exec("INSERT INTO staff(id,name,is_active) VALUES(300,'fixture staff',1); INSERT INTO staff_branch_scopes VALUES(300,2,200);");
    const after=await edit.loader(args(state,undefined,1,'GET'));
    assert.equal(after.staff.length,0);
    assertFailure(await call(create.action,args(state,newForm({assigned_to:'Fixture staff'}))),'Ambiguous names cannot be selected as a new assignment');
    assertSaved(await call(edit.action,args(state,form({intent:'entry-parity',entry_revision:String(after.entryLayout.revision)}))),'Historical ambiguous name can be preserved unchanged');
    assert.equal(row(state).assigned_to,profile.assigned_to);
  } finally {sqlite.close();}
}
console.log('PASS scoped admin staff selection, unauthorized assignment rejection and legacy ambiguous name preservation');

{
 const state=fixture(),{sqlite,env}=state;
 try {
   realCreateFixtures.add(env.DB);
   principal=actor(100,['customers.create','customers.update'],'admin');
   assertFailure(await call(create.action,args(state,newForm({assigned_to:'Fixture staff',assigned_to_mode:'replace',assigned_to_staff_id:'100'}))),'Identity fields rejected before migration');
   sqlite.exec("CREATE TABLE IF NOT EXISTS reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);INSERT OR IGNORE INTO reseller_wallet_installation VALUES(1,'fixture');");
   sqlite.exec(fs.readFileSync("migrations/2026-12-22-customer-staff-identity.sql","utf8"));
   sqlite.exec("INSERT INTO staff(id,name,is_active) VALUES(300,'Fixture staff',1);INSERT INTO staff_branch_scopes VALUES(300,1,100)");
   const before=await edit.loader(args(state,undefined,1,'GET'));
   assert.equal(before.staffAssignmentState.assigned_to.unresolved,true);
   assert.equal(row(state).assigned_to_staff_ids,null);
   assert.ok(!Object.hasOwn(before.customer,'assigned_to_staff_ids'),'Raw identity columns are not returned');
   assert.equal(before.staffIdentities.filter(p=>p.name==='Fixture staff').length,2);
   assert.equal(before.staffIdentities.some(p=>p.id===200),false);
   assertSaved(await call(edit.action,args(state,form({intent:'entry-parity',entry_revision:String(before.entryLayout.revision),name:'Unrelated change',assigned_to_mode:'preserve'}))),'Legacy identity preserved on unrelated edit');
   assert.equal(row(state).assigned_to,profile.assigned_to);assert.equal(row(state).assigned_to_staff_ids,null);
   const replacement={intent:'entry-parity',entry_revision:String(before.entryLayout.revision),assigned_to_mode:'replace',assigned_to_previous:before.staffAssignmentState.assigned_to.previous,assigned_to:'Fixture staff',assigned_to_staff_id:'300'};
   assertFailure(await call(edit.action,args(state,form({...replacement,assigned_to_staff_id:'200'}))),'Foreign staff identity rejected');
   assertFailure(await call(edit.action,args(state,form({...replacement,assigned_to:'Forged display'}))),'Name and identity mismatch rejected');
   assertSaved(await call(edit.action,args(state,form(replacement))),'Same display name resolves explicit ID');
   assert.equal(row(state).assigned_to_staff_ids,'[300]');
   assertFailure(await call(edit.action,args(state,form({...replacement,assigned_to_staff_id:'100'}))),'Stale prior assignment rejected');
   const reloaded=await edit.loader(args(state,undefined,1,'GET'));
   assert.deepEqual(Array.from(reloaded.staffAssignmentState.assigned_to.initialIds),[300]);
   const raced={...replacement,assigned_to_previous:reloaded.staffAssignmentState.assigned_to.previous,assigned_to_staff_id:'100'};
   state.beforeBatch=sql=>sql.exec("UPDATE customer_release_fields SET assigned_to_staff_ids='[300,100]' WHERE customer_id=1");
   assertFailure(await call(edit.action,args(state,form({...raced,name:'Cannot commit stale name'}))),'Concurrent assignment CAS rolls back full edit');
   assert.equal(row(state).assigned_to_staff_ids,'[300,100]');
   assert.notEqual(row(state).name,'Cannot commit stale name');
   state.beforeCustomerInsert=sql=>sql.exec("UPDATE staff SET is_active=0 WHERE id=300");
   assertFailure(await call(create.action,args(state,newForm({assigned_to:'Fixture staff',assigned_to_mode:'replace',assigned_to_staff_id:'300'}))),'Concurrent staff deactivation rejects Add atomically');
   assert.equal(sqlite.prepare("SELECT count(*) n FROM customers WHERE client_code='FIXTURE-NEW'").get().n,0);
   assert.equal(state.beforeCustomerInsert,null);
   sqlite.exec("UPDATE staff SET is_active=1 WHERE id=300");
   const newSelection=newForm({assigned_to:'Fixture staff',assigned_to_mode:'replace',assigned_to_staff_id:'100'});
   newSelection.append('assigned_to','Fixture staff');newSelection.append('assigned_to_staff_id','300');
   assertSaved(await call(create.action,args(state,newSelection)),'Two distinct IDs sharing one display name');
   const created=sqlite.prepare("SELECT c.assigned_to,e.assigned_to_staff_ids FROM customers c JOIN customer_release_fields e ON e.customer_id=c.id WHERE c.client_code='FIXTURE-NEW'").get();
   assert.equal(created.assigned_to,'Fixture staff; Fixture staff');assert.equal(created.assigned_to_staff_ids,'[100,300]');
 }finally{sqlite.close();}
}
{
 const state=fixture(),{sqlite,env}=state;
 try{
   realCreateFixtures.add(env.DB);principal=actor();
   sqlite.exec("ALTER TABLE customers ADD COLUMN connected_by_staff_ids TEXT");
   assertFailure(await call(create.action,args(state,newForm())),'Partial identity schema fails closed rather than creating stale assignment');
   assert.equal(sqlite.prepare("SELECT count(*) n FROM customers WHERE client_code='FIXTURE-NEW'").get().n,0);
 }finally{sqlite.close();}
}
console.log('PASS migrated stable ID Add/Edit, ambiguous names, cross-scope/forged/stale rejection, atomic concurrent CAS, legacy preservation and partial schema guard');

// The unified form submits an explicit choice; legacy pairs are not silently converted.
{
  const state=fixture(), {sqlite,env}=state;
  try {
    realCreateFixtures.add(env.DB);
    principal=actor();
    assertSaved(await call(create.action,args(state,newForm({client_lifecycle:'pending',billing_status:'active',status:'active'}))),'Explicit Pending Add');
    const saved=sqlite.prepare("SELECT status,billing_status FROM customers WHERE client_code='FIXTURE-NEW'").get();
    assert.deepEqual({...saved},{status:'inactive',billing_status:'pending'},'New Pending stays non-active despite forged old fields');
    assert.equal(sqlite.prepare("SELECT count(*) n FROM invoices").get().n,0);
    const leftForm=newForm({client_lifecycle:'left',billing_status:'left',request_id:'fixture-left-lifecycle'});
    leftForm.set('client_code','FIXTURE-LEFT');leftForm.set('username','fixture-left');
    assertFailure(await call(create.action,args(state,leftForm)),'Missing Left history fails before Add');
    assert.equal(sqlite.prepare("SELECT count(*) n FROM customers WHERE client_code='FIXTURE-LEFT'").get().n,0);
    sqlite.exec(fs.readFileSync('migrations/0060_customer_left_history.sql','utf8'));
    sqlite.exec(fs.readFileSync('migrations/2026-12-22-worker-reliability.sql','utf8'));
    sqlite.exec("CREATE TRIGGER fixture_fail_left_history BEFORE INSERT ON customer_left_history BEGIN SELECT RAISE(ABORT,'fixture history failure'); END;");
    assertFailure(await call(create.action,args(state,leftForm)),'Left history failure rolls back Add and receipt');
    assert.equal(sqlite.prepare("SELECT count(*) n FROM customers WHERE client_code='FIXTURE-LEFT'").get().n,0);
    assert.equal(sqlite.prepare("SELECT count(*) n FROM erp_reliability_state WHERE kind='receipt'").get().n,0);
    sqlite.exec("DROP TRIGGER fixture_fail_left_history");
    assertSaved(await call(create.action,args(state,leftForm)),'Add Left client');
    assert.deepEqual({...sqlite.prepare("SELECT c.status,c.billing_status,h.recovery_status FROM customers c JOIN customer_left_history h ON h.customer_id=c.id WHERE c.client_code='FIXTURE-LEFT'").get()},{status:'left',billing_status:'left',recovery_status:'nonrecovered'});
    assertSaved(await call(create.action,args(state,leftForm)),'Replay exact Left Add');
    assert.equal(sqlite.prepare("SELECT count(*) n FROM customer_left_history h JOIN customers c ON c.id=h.customer_id WHERE c.client_code='FIXTURE-LEFT'").get().n,1);
    sqlite.exec("UPDATE customers SET billing_status='personal' WHERE id=1; INSERT INTO invoices(id,amount,status,customer_id) VALUES(99,300,'unpaid',1); UPDATE customers SET balance=300 WHERE id=1");
    const initial=await edit.loader(args(state,undefined,1,'GET'));
    const send=(choice,previous,extra={})=>call(edit.action,args(state,form({intent:'entry-parity',entry_revision:String(initial.entryLayout.revision),client_lifecycle:choice,client_lifecycle_previous:JSON.stringify(previous),...extra})));
    const pair=()=>[row(state).status,row(state).billing_status];
    assertSaved(await send('',pair(),{name:'Unrelated edit'}),'Preserve Personal on unrelated edit');
    assert.deepEqual(pair(),['active','personal']);
    assertFailure(await send('invalid',pair()),'Forged lifecycle choice');
    assertFailure(await send('active',['active','pending']),'Stale lifecycle snapshot');
    principal=actor(200);
    assertFailure(await send('active',pair()),'Out-of-scope transition');
    principal=actor();
    for(const [choice,expected] of [['active',['active','active']],['blocked',['blocked','active']],['inactive',['inactive','inactive']],['free',['active','free']],['left',['left','left']],['active',['active','active']],['pending',['inactive','pending']]]){
      assertSaved(await send(choice,pair()),'Lifecycle '+choice);
      assert.deepEqual(pair(),expected);
      assert.equal(row(state).balance,300);
      assert.equal(row(state).monthly_bill,1000,'Original rate is preserved, not erased for Free');
      assert.deepEqual({...sqlite.prepare("SELECT amount,status FROM invoices WHERE id=99").get()},{amount:300,status:'unpaid'});
    }
    state.beforeBatch=sql=>sql.exec("UPDATE customers SET billing_status='personal' WHERE id=1");
    assertFailure(await send('active',pair(),{name:'Concurrent overwrite'}),'Concurrent lifecycle change');
    assert.deepEqual(pair(),['inactive','personal']);
    assert.notEqual(row(state).name,'Concurrent overwrite');
  }finally{sqlite.close();}
}
console.log('PASS explicit unified lifecycle actions, legacy preservation, tenant scope, CAS and unchanged historical dues');

// Combined lifecycle and VAT writes must be visible before the first invoice;
// a failed history or lifecycle CAS must roll back every accompanying field.
{
  const state=fixture(), {sqlite,env}=state;
  try {
    realCreateFixtures.add(env.DB);
    env.PAYMENT_POLICY_MODE="owner_standalone";
    sqlite.exec("ALTER TABLE invoices ADD COLUMN package_id INTEGER; ALTER TABLE invoices ADD COLUMN billing_period TEXT; ALTER TABLE invoices ADD COLUMN billing_run_id TEXT; CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT); INSERT INTO reseller_wallet_installation VALUES(1,'fixture');");
    for(const migration of ["2026-12-22-customer-staff-identity.sql","2026-12-22-worker-reliability.sql","0060_customer_left_history.sql","2026-12-27-permanent-monthly-discount.sql","2026-12-28-activation-discount-compatibility.sql","2026-12-29-vat-preset-review.sql"])
      sqlite.exec(fs.readFileSync("migrations/"+migration,"utf8"));
    sqlite.exec(`INSERT INTO package_configuration_details(package_id,vat_percent,vat_mode) VALUES(1,5,'excluded');
      INSERT INTO invoices(id,amount,status,customer_id) VALUES(1,300,'unpaid',1);
      CREATE UNIQUE INDEX fixture_period_unique ON invoices(customer_id,billing_period);
      CREATE TRIGGER fixture_combined_active AFTER UPDATE OF billing_status ON customers
      WHEN OLD.billing_status='pending' AND NEW.billing_status='active' AND NEW.status='active'
      BEGIN INSERT OR IGNORE INTO invoices(customer_id,package_id,billing_period,billing_run_id,amount,status)
      VALUES(NEW.id,NEW.package_id,'2026-12','activation-fixture',500,'unpaid'); END;`);
    const vat={discount_type:'fixed',discount_value:'100',discount_note:'Combined fixture',vat_enabled:'1',vat_policy_present:'1',vat_rate_override:'7.5',vat_mode_override:'included'};
    principal=actor(100,['customers.create','customers.update','customers.discount.manage','billing.vat.manage']);
    const active=newForm({...vat,client_lifecycle:'active',request_id:'combined-active'});
    assertSaved(await call(create.action,args(state,active)),'Combined VAT and Active Add');
    const added=row(state,sqlite.prepare("SELECT id FROM customers WHERE client_code='FIXTURE-NEW'").get().id);
    assert.deepEqual([added.status,added.billing_status,added.discount_value,added.vat_enabled],['active','active',100,1]);
    const policy=id=>({...sqlite.prepare("SELECT vat_rate_override rate,vat_mode_override mode FROM customer_release_fields WHERE customer_id=? AND tenant_id='fixture'").get(id)});
    const issued=id=>({...sqlite.prepare("SELECT base_amount,discount_amount,net_amount,vat_amount,vat_rate,vat_mode,amount FROM invoices WHERE customer_id=? AND billing_period='2026-12'").get(id)});
    assert.deepEqual(policy(added.id),{rate:7.5,mode:'included'});
    assert.deepEqual(issued(added.id),{base_amount:500,discount_amount:100,net_amount:372.09,vat_amount:27.91,vat_rate:7.5,vat_mode:'included',amount:400});
    assertSaved(await call(create.action,args(state,active)),'Replay combined Active Add');
    assert.equal(sqlite.prepare("SELECT count(*) n FROM invoices WHERE customer_id=?").get(added.id).n,1);

    const left=newForm({...vat,client_lifecycle:'left',request_id:'combined-left',name:'Left fixture'});
    left.set('client_code','COMBINED-LEFT');left.set('username','combined-left');
    sqlite.exec("CREATE TRIGGER fixture_combined_fail_history BEFORE INSERT ON customer_left_history BEGIN SELECT RAISE(ABORT,'fixture rollback'); END;");
    const counts=()=>['customers','customer_release_fields','customer_left_history','erp_reliability_state','invoices'].map(table=>sqlite.prepare("SELECT count(*) n FROM "+table).get().n);
    const before=counts();
    assertFailure(await call(create.action,args(state,left)),'Left history failure with VAT fields');
    assert.deepEqual(counts(),before,'No partial extension, receipt or invoice after rollback');
    sqlite.exec("DROP TRIGGER fixture_combined_fail_history");
    assertSaved(await call(create.action,args(state,left)),'Combined VAT and Left Add');
    const leftId=sqlite.prepare("SELECT id FROM customers WHERE client_code='COMBINED-LEFT'").get().id;
    assert.deepEqual(policy(leftId),{rate:7.5,mode:'included'});
    assert.equal(sqlite.prepare("SELECT count(*) n FROM customer_left_history WHERE customer_id=?").get(leftId).n,1);
    assert.equal(sqlite.prepare("SELECT count(*) n FROM invoices WHERE customer_id=?").get(leftId).n,0);
    assertSaved(await call(create.action,args(state,left)),'Replay combined Left Add');
    assert.equal(sqlite.prepare("SELECT count(*) n FROM customer_left_history WHERE customer_id=?").get(leftId).n,1);

    const pending=newForm({...vat,client_lifecycle:'pending',request_id:'combined-pending'});
    pending.set('client_code','COMBINED-PENDING');pending.set('username','combined-pending');
    assertSaved(await call(create.action,args(state,pending)),'Combined VAT and Pending Add');
    const pendingId=sqlite.prepare("SELECT id FROM customers WHERE client_code='COMBINED-PENDING'").get().id;
    assert.equal(sqlite.prepare("SELECT count(*) n FROM invoices WHERE customer_id=?").get(pendingId).n,0);
    const init=await edit.loader(args(state,undefined,pendingId,'GET'));
    const editForm=()=>form({...vat,vat_mode_override:'excluded',vat_rate_override:'5',discount_previous:JSON.stringify(['fixed',100,'Combined fixture',1]),vat_previous:JSON.stringify({rate:7.5,mode:'included'}),intent:'entry-parity',entry_revision:String(init.entryLayout.revision),client_lifecycle:'active',client_lifecycle_previous:JSON.stringify(['inactive','pending']),client_code:'COMBINED-PENDING',username:'combined-pending'});
    state.beforeBatch=sql=>sql.exec("UPDATE customers SET status='blocked' WHERE id="+pendingId);
    assertFailure(await call(edit.action,args(state,editForm(),pendingId)),'Concurrent lifecycle CAS rolls back VAT edit');
    assert.deepEqual(policy(pendingId),{rate:7.5,mode:'included'});
    assert.equal(sqlite.prepare("SELECT count(*) n FROM invoices WHERE customer_id=?").get(pendingId).n,0);
    sqlite.prepare("UPDATE customers SET status='inactive' WHERE id=?").run(pendingId);
    assertSaved(await call(edit.action,args(state,editForm(),pendingId)),'Combined VAT edit and activation');
    assert.deepEqual(policy(pendingId),{rate:5,mode:'excluded'});
    assert.deepEqual(issued(pendingId),{base_amount:500,discount_amount:100,net_amount:400,vat_amount:20,vat_rate:5,vat_mode:'excluded',amount:420});
    assert.deepEqual({...sqlite.prepare("SELECT amount,status,vat_amount FROM invoices WHERE id=1").get()},{amount:300,status:'unpaid',vat_amount:null});
  } finally { sqlite.close(); }
}
console.log('PASS combined VAT and lifecycle Add/Edit, first-invoice snapshots, replay and receipt-bound rollback');

// The real staff Edit action must roll back the expiry if the configured POP
// cannot buy another package term. Synthetic SQLite only, no network commands.
{
 const state=fixture(),{sqlite}=state;
 try{
  principal=actor();
  sqlite.exec(`
    DROP TABLE reseller_wallet_entries;
    CREATE TABLE expired_portal_reseller_customers(tenant_id,customer_id,reseller_id);
    CREATE TABLE bw_resellers(id INTEGER PRIMARY KEY,status TEXT);
    CREATE TABLE mikrotik_managed_routers(router_id,tenant_id);
    CREATE TABLE wallet_service_permissions(tenant_id,scope,minus_create,minus_renew);
    CREATE TABLE IF NOT EXISTS staff_direct_pop_scopes(staff_id INTEGER,pop_id INTEGER);
    CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name TEXT,branch_id,pop_id,status);
    CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by,created_at,branch_id,pop_id);
    ALTER TABLE packages ADD COLUMN duration_days INTEGER DEFAULT 30;
    ALTER TABLE pops ADD COLUMN status TEXT DEFAULT 'active';
    ALTER TABLE pops ADD COLUMN archived_at TEXT;
    INSERT INTO pops(id,branch_id,pop_mode) VALUES(100,1,'sub_isp'),(200,2,'sub_isp');
    UPDATE customers SET expire_date=date('now','+6 hours','+5 days') WHERE id=1;
    INSERT INTO package_tariff_rates VALUES(1,'pop:100',30000,100000,100000,0);
  `);
  for(const m of ['2026-11-30-reseller-wallets.sql','2026-12-01-wallet-credit-returns.sql','2026-12-03-clawback-reversals.sql','2026-12-29-wallet-service-debits-review.sql'])
    sqlite.exec(fs.readFileSync('migrations/'+m,'utf8'));
  sqlite.exec(`
   INSERT INTO reseller_wallet_installation VALUES(1,'fixture');
   INSERT INTO reseller_wallets(id,tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled) VALUES(1,'fixture','pop:100','prepaid',0,0,1);
   INSERT INTO staff(id,name,role,is_active) VALUES(300,'Wallet administrator','admin',1);
   INSERT INTO wallet_service_debit_policy(wallet_id,tenant_id,enabled,revision,updated_by) VALUES(1,'fixture',1,1,300);
  `);
  const original=row(state).expire_date;
  const next=sqlite.prepare("SELECT date(?,'+30 days') AS expire").get(original).expire;
  const submit=()=>call(edit.action,args(state,form({expire_date:next})));
  const denied=await submit();assertFailure(denied,'Insufficient POP wallet credit must reject a staff renewal');
  assert.equal(row(state).expire_date,original,'Denied staff renewal must retain original expiry');
  sqlite.exec("INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,actor_id) VALUES(1,'operator:recharge','funding',30000,100)");
  const saved=await submit();assertSaved(saved,'Funded staff renewal: '+(state.batchError??''));
  assert.equal(row(state).expire_date,next);
  assert.deepEqual({...sqlite.prepare("SELECT delta_minor,actor_id FROM reseller_wallet_entries WHERE ref LIKE 'service-cycle:%'").get()},{delta_minor:-30000,actor_id:100});
  assertSaved(await submit(),'Retry same staff extension');
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM reseller_wallet_entries WHERE ref LIKE 'service-cycle:%'").get().n,1);
  principal=actor(200);
  assertFailure(await submit(),'Other POP may not renew this customer');
  const core=await load('app/lib/db.ts',{real:true});if(core.status!=='evaluated')await core.evaluate();
  const signup={...profile,client_code:'WALLET-ACTIVE',username:'wallet-active',protocol_type:'ipoe',expire_date:sqlite.prepare("SELECT date('now','+6 hours','+30 days') expire").get().expire};
  let refused=false;try{await core.namespace.createCustomer(state.env.DB,signup);}catch(error){refused=String(error.message).includes('Wallet balance');}
  assert.ok(refused,'Actual create helper must return a safe insufficient-wallet error');
  assert.equal(sqlite.prepare("SELECT count(*) n FROM customers WHERE client_code='WALLET-ACTIVE'").get().n,0);
  sqlite.exec("INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,actor_id) VALUES(1,'operator:second-recharge','funding',30000,100)");
  const created=await core.namespace.createCustomer(state.env.DB,signup);
  assert.ok(created.success);
  assert.equal(sqlite.prepare("SELECT count(*) n FROM reseller_wallet_entries WHERE ref LIKE 'service-cycle:%'").get().n,2);
  const walletRoute=await route('reseller-wallets.tsx');
  principal=actor(100,['payments.branch_ledger.view']);
  const staffView=await walletRoute.loader(args(state,undefined,1,'GET'));
  assert.equal(staffView.wallets.length,1);
  assert.equal(staffView.autoDebitPolicies[0].enabled,1);
  const toggle=()=>{const f=new FormData();for(const [k,v] of Object.entries({intent:'service-auto-debit',scope:'pop:100',enabled:'0',revision:'1'}))f.set(k,v);return f;};
  assertFailure(await call(walletRoute.action,args(state,toggle())),'Scoped staff cannot write the wallet policy');
  principal=actor(200,['payments.branch_ledger.view']);
  const foreign=await walletRoute.loader(args(state,undefined,1,'GET'));
  assert.equal(foreign.wallets.length,0);assert.equal(foreign.autoDebitPolicies.length,0);assert.equal(foreign.entries.length,0);
  principal=actor(300,['payments.settlement.settings'],'admin');
  assert.equal((await walletRoute.action(args(state,toggle()))).message,'Service debit setting saved');
  principal=actor(100,['payments.branch_ledger.view']);
  const off=await walletRoute.loader(args(state,undefined,1,'GET'));
  assert.equal(off.autoDebitPolicies.length,0,'OFF policy is not projected to reseller staff');
  assert.equal(off.wallets.length,1,'Original wallet remains available');
  principal=actor(300,['payments.settlement.settings'],'admin');
  const price=(value)=>{const f=new FormData();for(const [k,v] of Object.entries({intent:'service-auto-debit',scope:'pop:100',enabled:'1',revision:'2',buy_mode:'percent',buy_value:value}))f.set(k,v);return f;};
  assertFailure(await call(walletRoute.action,args(state,price('100.01'))),'Invalid percent is rejected');
  assert.equal((await walletRoute.action(args(state,price('50')))).message,'Service debit setting saved');
  principal=actor(100,['payments.branch_ledger.view']);
  const priceView=await walletRoute.loader(args(state,undefined,1,'GET'));
  assert.deepEqual({...priceView.autoDebitPolicies[0]},{wallet_id:1,enabled:1,revision:3,buy_mode:'percent',buy_value:5000});
  assert.equal(priceView.entries.find(e=>e.ref.startsWith('service-cycle:')).price_charged,30000,'Historical debit remains immutable despite changed rate');
  principal=actor(300,['payments.settlement.settings'],'admin');
  state.env.PAYMENT_POLICY_MODE='central_managed';
  const held=price('75');held.set('revision','3');
  const deniedManaged=await walletRoute.action(args(state,held));
  assert.match(deniedManaged.message,/central module grant synchronization/);
  assert.equal(sqlite.prepare("SELECT buy_value FROM wallet_service_debit_policy WHERE wallet_id=1").get().buy_value,5000);



 }finally{sqlite.close();}
}
console.log('PASS actual staff Edit renewal, insufficient credit rollback, scoped debit and retry');
