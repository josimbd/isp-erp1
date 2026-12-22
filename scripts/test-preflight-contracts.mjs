import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import vm from "node:vm";
import {configCheck} from "./preflight-contracts.mjs";
const cfg=ts.parseConfigFileTextToJson("wrangler.jsonc",fs.readFileSync("wrangler.jsonc","utf8")).config;
const expected=JSON.parse(fs.readFileSync("scripts/preflight-reviewed.json")).vars;
configCheck(cfg,expected);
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
