import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
const compile=(path,imports={})=>{
 const js=ts.transpileModule(readFileSync(new URL("../"+path,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};new Function("exports","require",js)(exports,id=>{if(!(id in imports))throw Error("Unexpected import "+id);return imports[id]});return exports;
};
const vault=compile("app/lib/payment-merchant-vault.server.ts");
const profiles=compile("app/lib/payment-global-profile.server.ts",{"./payment-merchant-vault.server":vault});
const records=new Map(),audit=[];
const env={PAYMENT_CREDENTIAL_ENCRYPTION_KEY:"a".repeat(64),CACHE:{
 async getWithMetadata(key){const r=records.get(key);return r?structuredClone(r):{value:null,metadata:null};},
 async put(key,value,{metadata}){records.set(key,{value,metadata:structuredClone(metadata)});}
},DB:{prepare(sql){assert.match(sql,/INSERT INTO erp_audit_logs/);return {bind(...args){return {async run(){audit.push(args);}};}};}}};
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
console.log("PASS global profiles: missing credentials, tenant and mode isolation, encryption, in-place explicit edits, persistent desired status and honest connection observations; no settlement writes");
