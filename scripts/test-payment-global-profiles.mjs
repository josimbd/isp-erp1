import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
import {DatabaseSync} from "node:sqlite";
const compile=(path,imports={})=>{
 const js=ts.transpileModule(readFileSync(new URL("../"+path,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};new Function("exports","require",js)(exports,id=>{if(!(id in imports))throw Error("Unexpected import "+id);return imports[id]});return exports;
};
const vault=compile("app/lib/payment-merchant-vault.server.ts");
const profiles=compile("app/lib/payment-global-profile.server.ts",{"./payment-validity.ts":compile("app/lib/payment-validity.ts"),"./payment-merchant-vault.server":vault,"./nagad-checkout-provider.server":{}});
const db=new DatabaseSync(":memory:"),legacy=new Map();
db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT); CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT)");
const records={get size(){return db.prepare("SELECT COUNT(*) n FROM settings WHERE key LIKE 'payments:global-vault:%'").get().n;},*[Symbol.iterator](){yield*db.prepare("SELECT key,value FROM settings ORDER BY key").all();}};
const audit={toJSON(){return db.prepare("SELECT * FROM erp_audit_logs").all();}};
const env={PAYMENT_CREDENTIAL_ENCRYPTION_KEY:"a".repeat(64),CACHE:{
 async getWithMetadata(key){const r=legacy.get(key);return r?structuredClone(r):{value:null,metadata:null};},
 async list(){return {keys:[...legacy].map(([name,r])=>({name,metadata:r.metadata}))};}
},DB:{prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null;},async all(){return {results:db.prepare(sql).all(...args)};},async run(){return {meta:db.prepare(sql).run(...args)};}};}}},
 async batch(stmts){db.exec("BEGIN");try{const results=[];for(const s of stmts)results.push(await s.run());db.exec("COMMIT");return results;}catch(e){db.exec("ROLLBACK");throw e;}}
}};
const config={id:"",provider:"UPAY_CHECKOUT",environment:"sandbox",accountName:"Fixture",desiredEnabled:true,values:{merchantId:"synthetic-id",apiKey:"synthetic-key",apiSecret:"synthetic-secret"}};
await assert.rejects(profiles.saveGlobalProfile(env,"tenant-a",{...config,values:{}},1),/CREDENTIALS_REQUIRED/);
assert.equal(records.size,0);
const saved=await profiles.saveGlobalProfile(env,"tenant-a",config,1);
assert.equal(saved.desiredEnabled,true);
assert.equal(records.size,1);
assert.equal(JSON.stringify([...records]).includes("synthetic-secret"),false);
assert.equal(JSON.stringify(audit).includes("synthetic-secret"),false);
await assert.rejects(profiles.loadGlobalProfile(env,"tenant-b",saved.id,config.provider,"sandbox"),/unavailable/);
await assert.rejects(profiles.loadGlobalProfile(env,"tenant-a",saved.id,config.provider,"live"),/unavailable/);
const live=await profiles.saveGlobalProfile(env,"tenant-a",{...config,environment:"live",values:{...config.values,apiSecret:"different-secret"}},1);
assert.notEqual(live.id,saved.id);
const old=await profiles.loadGlobalProfile(env,"tenant-a",saved.id,config.provider,"sandbox");
assert.equal(old.values.apiSecret,"synthetic-secret");
const updated=await profiles.saveGlobalProfile(env,"tenant-a",{...config,id:saved.id,desiredEnabled:false,values:{apiSecret:"",apiKey:"rotated-key"}},1);
assert.equal(updated.id,saved.id);
assert.equal(updated.desiredEnabled,false);
assert.equal(records.size,2);
const newProfile=await profiles.loadGlobalProfile(env,"tenant-a",saved.id,config.provider,"sandbox");
assert.equal(newProfile.values.apiSecret,"synthetic-secret");
assert.equal(newProfile.values.apiKey,"rotated-key");
const before=JSON.stringify([...records]);
const check=await profiles.checkGlobalProfile(env,"tenant-a",saved.id,config.provider,"sandbox",1);
assert.equal(check.connection.status,"not_connected");
assert.match(check.connection.detail,/provider connection pending/);
assert.ok(check.connection.checkedAt);
assert.equal(JSON.stringify([...records]),before);
assert.equal(await profiles.globalMode(env,"tenant-a",config.provider),null);
await profiles.useGlobalMode(env,"tenant-a",live.id,config.provider,"live",1);
assert.equal((await profiles.globalMode(env,"tenant-a",config.provider)).environment,"live");
assert.equal(await profiles.globalMode(env,"tenant-b",config.provider),null);
assert.equal((await profiles.listGlobalProfiles(env,"tenant-a")).length,2);
const oldMeta={id:crypto.randomUUID(),provider:config.provider,environment:"sandbox",accountName:"Legacy fixture",createdAt:"2026-01-01"};
const oldBox=await vault.encryptMerchant(config.values,env.PAYMENT_CREDENTIAL_ENCRYPTION_KEY,["global-draft","tenant-b",oldMeta.id,oldMeta.provider,oldMeta.environment,oldMeta.accountName]);
legacy.set(profiles.globalPrefix("tenant-b")+oldMeta.id,{metadata:oldMeta,value:JSON.stringify(oldBox)});
assert.equal((await profiles.loadGlobalProfile(env,"tenant-b",oldMeta.id,oldMeta.provider,"sandbox")).values.apiSecret,config.values.apiSecret);
await profiles.saveGlobalProfile(env,"tenant-b",{...config,id:oldMeta.id,accountName:oldMeta.accountName,values:{apiKey:"new-key"}},1);
assert.equal((await profiles.loadGlobalProfile(env,"tenant-b",oldMeta.id,oldMeta.provider,"sandbox")).values.apiKey,"new-key");
assert.equal(legacy.size,1);
console.log("PASS global profiles: missing credentials, tenant and mode isolation, encryption, in-place explicit edits, persistent desired status and honest connection observations; no settlement writes");
