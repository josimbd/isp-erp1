import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import vm from "node:vm";
import {configCheck} from "./preflight-contracts.mjs";
const cfg=ts.parseConfigFileTextToJson("wrangler.jsonc",fs.readFileSync("wrangler.jsonc","utf8")).config;
const expected=JSON.parse(fs.readFileSync("scripts/preflight-reviewed.json")).vars;
configCheck(cfg,expected);
// One repository serves two Cloudflare accounts. They share code and binding names, never data.
const commercial=ts.parseConfigFileTextToJson("wrangler.joslink.jsonc",fs.readFileSync("wrangler.joslink.jsonc","utf8")).config;
const stores=c=>[...c.d1_databases.map(x=>x.database_id),...c.kv_namespaces.map(x=>x.id),...c.r2_buckets.map(x=>x.bucket_name)];
const bindings=c=>[...c.d1_databases,...c.kv_namespaces,...c.r2_buckets].map(x=>x.binding);
assert.notEqual(commercial.name,cfg.name);
// JOSLink alone also has the register of ISPs, in its own database.
assert.deepEqual(bindings(commercial).filter(x=>x!=="SAAS_COMMERCE_DB"),bindings(cfg));
assert.equal(new Set(commercial.d1_databases.map(x=>x.database_id)).size,commercial.d1_databases.length,"the register is never the ERP database");
assert.deepEqual(stores(commercial).filter(x=>[...stores(cfg),...stores(cfg.previews)].includes(x)),[]);
assert.ok(!JSON.stringify(commercial).includes("jupiterbd"));
// The JOSLink entry is app.ts plus the per-ISP database class and address routing.
assert.equal(cfg.main,"./workers/app.ts");assert.equal(commercial.main,"./workers/joslink.ts");
for(const key of ["assets","triggers","compatibility_date","compatibility_flags"])assert.deepEqual(commercial[key],cfg[key],key);
for(const c of [cfg,commercial])assert.equal(c.account_id,undefined,"Each account deploys with its own token");
assert.equal(commercial.workers_dev,false,"The commercial ERP opens only through its own domain");
for(const mutate of [
 c=>{delete c.vars.PAYMENT_POLICY_MODE},
 c=>{c.kv_namespaces=[]},
 c=>{c.previews.d1_databases[0].database_id=c.d1_databases[0].database_id},
 c=>{c.vars.SMS_VAULT_LIVE_ENABLED="yes"},
 c=>{c.vars.SMS_VAULT_ROOT_KEY="fixture"},
 c=>{c.previews.vars.SMS_VAULT_LIVE_ENABLED="1"},
 c=>{c.r2_buckets[0].binding="DB"}
]){
 const x=structuredClone(cfg);mutate(x);assert.throws(()=>configCheck(x,expected));
}
const exec=async(globals,source)=>{
 const context=vm.createContext(globals);
 const consumer=new vm.SourceTextModule("import {form} from './gateway.ts'; export const result=form()",{context});
 const provider=new vm.SourceTextModule(source,{context});
 await consumer.link(id=>{assert.equal(id,"./gateway.ts");return provider});
 await consumer.evaluate();return consumer.namespace.result;
};
const source="export function form(){return new URLSearchParams({mode:'test'}).get('mode')}";
await assert.rejects(exec({URLSearchParams},"export const stale=true"),/export named 'form'/);
await assert.rejects(exec({},source),/URLSearchParams/);
assert.equal(await exec({URLSearchParams},source),"test");
const unit=ts.transpileModule("class Sample{constructor(public value:string){}}; export const ok=new Sample('yes').value",{
 compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});
assert.deepEqual(unit.diagnostics,[]);
const out={};vm.runInNewContext(unit.outputText,{exports:out});assert.equal(out.ok,"yes");
console.log("PASS invalid deployment config, stale export, missing VM global and TypeScript parameter property");
