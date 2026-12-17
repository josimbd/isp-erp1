import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';
const compile=file=>ts.transpileModule(readFileSync(file,'utf8'),{
 fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}
}).outputText;
const storage={};
vm.runInNewContext(compile('app/lib/storage-governance.server.ts'),{exports:storage});
const sandbox={exports:{},Response,Request,Date,require(name){
 if(name==='../lib/storage-governance.server')return storage;
 if(name==='../lib/auth.server')return {safeSecretEqual:(a,b)=>a===b};
 throw Error('Unexpected collector dependency: '+name);
}};
vm.runInNewContext(compile('app/routes/api.olt-collector.tsx'),sandbox);
let batch,measuredBytes=398_999_999;
const DB={
 prepare(sql){
  if(sql==='SELECT 1')return {all:async()=>({success:true,meta:{size_after:measuredBytes}})};
  return {bind(...params){return {sql,params,first:async()=>({id:1,vendor:'test',host:'olt.test'})}}};
 },
 async batch(rows){batch=rows}
};
const token='t'.repeat(40);
function ingest(reading){
 const data={source_timestamp:new Date().toISOString(),snmp_version:'v3',device_id:1,readings:[{type:'onu',key:'1',pon_key:'2',status:'online',rx_power_dbm:-21,...reading}]};
 return sandbox.exports.action({request:new Request('https://fixture.invalid/api/olt/collector',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(data)}),context:{cloudflare:{env:{DB,OLT_COLLECTOR_TOKEN:token}}}});
}
for(const n of [0,1725,200000,null]){
 assert.equal((await ingest({distance_m:n})).status,200);
 assert.equal(JSON.parse(batch.at(-1).params[7]).distance_m,n);
}
for(const x of [-5,200001,"12",1.5])assert.equal((await ingest({distance_m:x})).status,422);
assert.equal((await ingest({type:'pon',status:'up',distance_m:100})).status,422);
measuredBytes=399_000_000;
batch=undefined;
const guarded=await ingest({distance_m:1725});
assert.equal(guarded.status,503);
assert.equal((await guarded.json()).error,'D1 telemetry storage guard active');
assert.equal(batch,undefined,'At the D1 reserve boundary neither metadata nor samples may be written');
console.log('ONU measured distances, unknown values and receiver bounds passed');
