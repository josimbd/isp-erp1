import assert from "node:assert/strict";
import {evaluate,readChanges,approvedModules,coreSmoke,runCoreSmoke} from "./module-scope-proof.mjs";

const base="1".repeat(40),head="2".repeat(40),tree="3".repeat(40);
const file="src/modules/inventory-pos/stock-view.ts",consumer="src/modules/inventory-pos/list-view.ts";
const row=path=>({path,oldMode:"100644",newMode:"100644",status:"M"});
const change={base,head,tree,rows:[row(file)]};
const graph=commit=>({commit,complete:true,abiVerified:true,testInventoryVerified:true,syntax:[],
  links:new Map([[file,new Set(["src/core/utils/format.ts"])],[consumer,new Set([file])]])});
const contracts={"inventory-pos":{files:[file,consumer],tests:["scripts/test-inventory-workspace.mjs","scripts/test-inventory-pos.py"]}};
const a=graph(base),b=graph(head),plan=(c=change,x=a,y=b,k=contracts)=>evaluate(c,x,y,k);
assert.equal(Object.keys(approvedModules).length,0);
assert.equal(evaluate(change,a,b).scope,"full");
assert.equal(plan().scope,"candidate");
assert.equal(plan().qualification,"REVIEW_ONLY");
assert.deepEqual(plan().coreSmoke,coreSmoke);
for(const path of ["app/routes/api.inventory.tsx","app/routes/inventory-pos.tsx","src/core/eventBus.ts","src/modules/inventory-pos/payment-webhook.ts","src/modules/notifications/message.ts","migrations/001.sql","package.json",".github/workflows/smart-test.yml","AI_RULES.md","AGENTS.md","app/lib/unknown.ts"]){
  assert.equal(plan({...change,rows:[row(path)]}).scope,"full",path);
}
for(const status of ["A","D","R100","T"])assert.equal(plan({...change,rows:[{...row(file),status}]}).scope,"full");
assert.equal(plan({...change,rows:[{...row(file),newMode:"100755"}]}).scope,"full");
for(const key of ["complete","abiVerified","testInventoryVerified"])assert.equal(plan(change,{...a,[key]:false},b).scope,"full");
assert.equal(plan(change,a,{...b,commit:base}).scope,"full");
assert.equal(plan(change,a,{...b,syntax:["unresolved"]}).scope,"full");
for(const graphWith of [a,b]){
  graphWith.links.set("src/core/dispatch.server.ts",new Set([consumer]));
  assert.equal(plan().scope,"full");
  graphWith.links.delete("src/core/dispatch.server.ts");
}
b.links.get(file).add("src/modules/notifications/send.ts");
assert.equal(plan().scope,"full");
b.links.get(file).delete("src/modules/notifications/send.ts");
assert.equal(plan(change,a,b,{"inventory-pos":{files:[file],tests:["scripts/test-inventory-pos.py"]}}).scope,"full");
assert.equal(plan({...change,rows:[row("docs/readme.md")]}).scope,"docs");
const fake=(...args)=>{
  switch(args[0]){
    case "merge-base":return "";
    case "rev-parse":return args[1]==="HEAD"?head:tree;
    case "status":return "";
    case "diff":return ":100644 100644 1111111 2222222 M\0"+file+"\0";
    default:throw Error("unexpected");
  }
};
assert.deepEqual(readChanges(base,fake),change);
assert.equal(readChanges("--help",fake),null);
assert.equal(readChanges(base,(...args)=>args[0]==="status"?"dirty":fake(...args)),null);
assert.equal(readChanges(base,(...args)=>args[0]==="diff"?"bad":fake(...args)),null);
assert.equal(readChanges(base,(...args)=>{if(args[0]==="merge-base")throw Error("not ancestor");return fake(...args)}),null);
const invoked=[];
runCoreSmoke((bin,args,options)=>{
  assert.ok(options.env.HOME&&options.env.CI==="true"&&options.env.WRANGLER_SEND_METRICS==="false");
  assert.deepEqual(Object.keys(options.env).sort(),["CI","HOME","LANG","PATH","PYTHONDONTWRITEBYTECODE","TZ","WRANGLER_SEND_METRICS"]);
  invoked.push(args.at(-1));
});
assert.deepEqual(invoked,coreSmoke.map(name=>"scripts/"+name));
const priorCI=process.env.GITHUB_ACTIONS;
try{process.env.GITHUB_ACTIONS="true";assert.throws(()=>runCoreSmoke(()=>assert.fail()),/no CI activation/);}
finally{if(priorCI===undefined)delete process.env.GITHUB_ACTIONS;else process.env.GITHUB_ACTIONS=priorCI;}
console.log("PASS review-only module proof: exact diff, scope, transitive base/head consumers, ABI/inventory, core smoke, fail-closed default.");
