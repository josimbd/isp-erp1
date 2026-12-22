// Run on an isolated synthetic SQLite installation. No network, customer data,
// credentials, payment calls, or device writes.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {DatabaseSync} from "node:sqlite";
const source=(relative)=>readFileSync(new URL("../"+relative,import.meta.url),"utf8");
const encode=(code)=>"data:text/javascript;base64,"+Buffer.from(stripTypeScriptTypes(code)).toString("base64");
const pureUrl=encode(source("app/lib/customer-form-presets.ts"));
const {defaultClientFormPresets,validateClientFormPresets,effectiveClientFormPresets,clientPresetSuggestions,createRandomPppoePassword}=await import(pureUrl);
const serverUrl=encode(source("app/lib/customer-form-presets.server.ts").replace('"./configuration-options"',JSON.stringify(encode(source("app/lib/configuration-options.ts")))).replace('"./customer-form-presets"',JSON.stringify(pureUrl)));
const {readClientFormPresets,saveClientFormPresets}=await import(serverUrl);
function fixture(){
 const db=new DatabaseSync(":memory:");
 db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE config_options(id INTEGER PRIMARY KEY,category TEXT,name TEXT,code TEXT,status TEXT);
 CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 INSERT INTO config_options VALUES(1,'district','Synthetic District',NULL,'active'),(2,'upazila','Synthetic Thana',NULL,'active'),(3,'zone','Synthetic Zone',NULL,'active'),(4,'billing-status','Pending','pending','active'),(5,'billing-status','Active','active','active'),(6,'client-type','Residential',NULL,'active'),(7,'district','Retired District',NULL,'inactive');`);
 const adapter={
  prepare(sql){
   const statement={args:[],bind(...args){return {...statement,args}},async first(){return db.prepare(sql).get(...this.args)??null},async all(){return {results:db.prepare(sql).all(...this.args)}},async run(){return {meta:db.prepare(sql).run(...this.args)}}};
   return statement;
  },
  async batch(items){db.exec("BEGIN");try{const out=[];for(const item of items)out.push(await item.run());db.exec("COMMIT");return out;}catch(err){db.exec("ROLLBACK");throw err;}}
 };
 return {db,adapter};
}
const a=fixture(),b=fixture();
const initial=await readClientFormPresets(a.adapter);
assert.equal(initial.billingStatus,"pending");
const saved={...initial,district:"Synthetic District",upazila:"Synthetic Thana",zone:"3",clientType:"Residential",autoPassword:true,clientCodePrefix:"FIXTURE",usernamePrefix:"login",activationDate:"2026-12-22",billingMonth:"2026-12"};
assert.deepEqual(await saveClientFormPresets(a.adapter,12,JSON.stringify(saved)),{saved:true,revision:1});
const read=await readClientFormPresets(a.adapter);
assert.deepEqual(read,{...saved,revision:1});assert.equal((await readClientFormPresets(b.adapter)).revision,0);
assert.equal(a.db.prepare("SELECT actor_staff_id FROM erp_audit_logs").get().actor_staff_id,12);
assert.deepEqual(JSON.parse(a.db.prepare("SELECT after_json FROM erp_audit_logs").get().after_json),{revision:1});
assert.match((await saveClientFormPresets(a.adapter,12,JSON.stringify(saved))).error,/changed/i);
assert.match((await saveClientFormPresets(a.adapter,12,JSON.stringify({...read,district:"Retired District"}))).error,/Unavailable/);
assert.match((await saveClientFormPresets(a.adapter,12,JSON.stringify({...read,zone:"999"}))).error,/Unavailable/);
assert.equal((await readClientFormPresets(a.adapter)).revision,1);
assert.throws(()=>validateClientFormPresets({...read,activationDate:"2026-02-30"}));
assert.throws(()=>validateClientFormPresets({...read,usernamePrefix:"bad\nvalue"}));
assert.throws(()=>validateClientFormPresets({...read,zone:"2.2"}));
const available={district:[],upazila:[],zone:[],clientType:[],billingStatus:["active"]};
const effective=effectiveClientFormPresets(read,available);
assert.equal(effective.billingStatus,"");assert.equal(effective.zone,"");assert.notEqual(effective.billingStatus,"active");
const suggestion=clientPresetSuggestions({...defaultClientFormPresets,clientCodePrefix:"pppoe-u"},"2026-12-22","abcdef123456");
assert.equal(suggestion.joiningDate,"2026-12-22");assert.equal(suggestion.billingMonth,"2026-12");
assert.notEqual(suggestion.suggestedCode.toLowerCase(),suggestion.suggestedUsername);
assert.match(createRandomPppoePassword(),/^[a-f0-9]{36}$/);
assert.notEqual(createRandomPppoePassword(),createRandomPppoePassword());
const route=source("app/routes/customers.new.tsx"),panel=source("app/components/ClientFormPresetSettings.tsx"),config=source("app/routes/configuration.$type.tsx");
assert.match(route,/intent==="entry-presets"[\s\S]*?isSameOrigin\(request\)[\s\S]*?headquarters\(locationEnv.DB,actor\)/);
assert.match(route,/billing_status\|\|"pending"\)\.trim\(\)\.toLowerCase\(\)!=="pending"/);
assert.match(panel,/action:"\/configuration\/package"/);assert.match(panel,/action:"\/configuration\/client-type"/);
assert.match(config,/quick_customer_create[\s\S]*?hasPermission\(quickActor,"customers.create"\)[\s\S]*?headquarters\(db,quickActor\)/);
assert.match(config,/quickCreate[\s\S]*?package.created/);assert.match(config,/client_type.created/);
console.log("PASS actual preset validation, installation isolation, SQLite save/audit, stale and inactive rejection, safe suggestions, plus source wiring checks. Browser/route runtime QA remains required.");

