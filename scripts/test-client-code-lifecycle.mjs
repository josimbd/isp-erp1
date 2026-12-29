import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import ts from "typescript";

const source = name => readFileSync(new URL("../app/lib/"+name+".ts",import.meta.url),"utf8");
async function load(sourceText) {
  const {outputText}=ts.transpileModule(sourceText,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}});
  return import("data:text/javascript;base64,"+Buffer.from(outputText).toString("base64"));
}
const {clientLifecycleOptions,displayedLifecycle,lifecycleTransition,clientLifecycle}=await load(source("client-lifecycle"));
const choices=["pending","active","blocked","inactive","left","free"];
assert.deepEqual(clientLifecycleOptions.map(o=>o.value),choices);
for(const choice of choices) assert.equal(displayedLifecycle(lifecycleTransition(choice)),choice);
assert.equal(clientLifecycle("personal"),null);
assert.equal(lifecycleTransition("blocked",lifecycleTransition("free")).billing_status,"free");
assert.deepEqual(lifecycleTransition("pending"),{status:"inactive",billing_status:"pending"});

// Run the real suggestion query against isolated SQLite without production bindings.
const server=source("onboarding-settings.server");
const start=server.indexOf("export async function entryPresets(");
const end=server.indexOf("export async function fixedPassword(",start);
assert.ok(start>=0 && end>start);
const {entryPresets}=await load("const readPresets=env=>env.settings;\n"+server.slice(start,end));
for(const [prefix,codes,expected] of [
  ["",["100","JOS500"],"101"],
  ["JOS",["JOS0010","JOS0099","OTHER1000","JOS9x"],"JOS0100"],
  ["JOS",["JOS0999"],"JOS1000"],
  ["JBD-",["JBD-100"],"JBD-101"],
  ["ISP",["ISP999"],"ISP1000"],
  ["NEW",[],"NEW1"]
]){
  const DB={prepare:sql=>({bind:value=>({first:()=>JSON.parse(execFileSync("python3",["-c",`
import sqlite3,json,sys
sql,prefix,codes=json.load(sys.stdin)
db=sqlite3.connect(":memory:")
db.execute("create table customers(client_code text)")
db.executemany("insert into customers values(?)",[(c,) for c in codes])
db.row_factory=sqlite3.Row
row=db.execute(sql,(prefix,)).fetchone()
print(json.dumps(dict(row) if row else None))
`],{input:JSON.stringify([sql,value,codes]),encoding:"utf8"}))})})};
  const result=await entryPresets({DB,settings:{revision:1,enabled:{code:true},prefix,sequence:1}});
  assert.equal(result.next,expected);
}
console.log("PASS lifecycle mapping and client code suggestions");
