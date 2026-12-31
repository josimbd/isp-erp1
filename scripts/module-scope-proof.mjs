import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {imports} from "./module-boundaries.mjs";

export const coreSmoke=Object.freeze([
  "test-mobile-unified-login-runtime.mjs",
  "test-bkash-paybill-v14-settlement.cjs",
  "test-bkash-v2-live-bridge.mjs",
  "test-payment-profile-webhook-review.mjs",
  "test-pppoe-agent-webhook.mjs",
  "test-mikrotik-api-profiles.cjs",
  "test-d1-schema-compatibility.py"
]);

// No release scope is approved yet. This proposal is not connected to CI or the publisher.
export const approvedModules=Object.freeze({});
const full=reason=>({qualification:"REVIEW_ONLY",scope:"full",reason,coreSmoke,tests:[]});
const sha=/^[a-f0-9]{40}$/;
const sourcePath=/^src\/modules\/[a-z][a-z0-9-]*\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.[tj]sx?$/;
const dangerous=/(?:auth|login|session|security|rbac|permission|tenant|schema|credential|billing|payment|webhook|router|pppoe|license|settings|api|endpoint)/i;
const testPath=/^scripts\/test-[a-z0-9-]+\.(?:mjs|cjs|py)$/;
const isDoc=p=>/^(?:README\.md|docs\/(?:[^/]+\/)*[^/]+\.(?:md|rst|txt))$/i.test(p)&&!/(?:AGENTS|AI_RULES)\.md$/i.test(p);
const git=(...args)=>execFileSync("git",args,{encoding:"utf8",maxBuffer:32*1024*1024});

export function readChanges(base,run=git){
  try{
    if(!sha.test(base)||/^0{40}$/.test(base))return null;
    run("merge-base","--is-ancestor",base,"HEAD");
    const head=run("rev-parse","HEAD").trim(),tree=run("rev-parse","HEAD^{tree}").trim();
    if(!sha.test(head)||!sha.test(tree)||run("status","--porcelain","--untracked-files=normal").trim())return null;
    const raw=run("diff","--raw","--no-renames","-z",base,head,"--").split("\0");
    if(raw.pop()!==""||raw.length%2)return null;
    const rows=[];
    for(let i=0;i<raw.length;i+=2){
      const match=raw[i].match(/^:([0-7]{6}) ([0-7]{6}) ([a-f0-9]+) ([a-f0-9]+) ([A-Z][0-9]*)$/);
      if(!match||!raw[i+1]||rows.some(r=>r.path===raw[i+1]))return null;
      rows.push({path:raw[i+1],oldMode:match[1],newMode:match[2],status:match[5]});
    }
    return {base,head,tree,rows};
  }catch{return null}
}

export function evaluate(change,before,after,contracts=approvedModules){
  if(!change||!sha.test(change.base)||!sha.test(change.head)||!sha.test(change.tree)||!Array.isArray(change.rows)||!change.rows.length)return full("unverified-identity");
  const rows=change.rows.filter(r=>!isDoc(r.path));
  if(!rows.length)return {...full("docs-policy-separate"),scope:"docs"};
  if(rows.some(r=>r.status!=="M"||r.oldMode!=="100644"||r.newMode!=="100644"||!sourcePath.test(r.path)||dangerous.test(r.path)))return full("shared-core-schema-endpoint-or-nonleaf");
  const names=new Set(rows.map(r=>r.path.split("/")[2]));
  if(names.size!==1)return full("multiple-modules");
  const name=[...names][0],contract=contracts[name];
  if(!contract||!Array.isArray(contract.files)||!Array.isArray(contract.tests)||!contract.tests.length||
    !contract.tests.every(t=>testPath.test(t))||!contract.files.every(f=>sourcePath.test(f)&&f.split("/")[2]===name))return full("module-contract-unapproved");
  // A future trusted graph producer must prove complete base and candidate graphs,
  // identical checked endpoint ABI and exact transitive test inventory separately.
  for(const [graph,identity] of [[before,change.base],[after,change.head]]){
    if(!graph||graph.commit!==identity||graph.complete!==true||graph.abiVerified!==true||graph.testInventoryVerified!==true||
      !(graph.links instanceof Map)||!Array.isArray(graph.syntax)||graph.syntax.length)return full("unverified-graph-contract");
    const pending=rows.map(r=>r.path),seen=new Set();
    while(pending.length){
      const file=pending.pop();
      if(seen.has(file))continue;
      seen.add(file);
      if(!contract.files.includes(file)||!graph.links.has(file))return full("unmapped-transitive-consumer");
      for(const [consumer,refs] of graph.links){
        if(!(refs instanceof Set))return full("unverified-graph-contract");
        if(refs.has(file))pending.push(consumer);
      }
      for(const target of graph.links.get(file)){
        if(target.startsWith("src/modules/")&&!contract.files.includes(target))return full("cross-module-import");
      }
    }
  }
  return {qualification:"REVIEW_ONLY",scope:"candidate",module:name,reason:"hypothetical-reviewed-contract",coreSmoke,tests:[...new Set(contract.tests)],identity:{base:change.base,head:change.head,tree:change.tree}};
}

export function runCoreSmoke(execute=execFileSync){
  if(process.env.GITHUB_ACTIONS==="true")throw Error("Review-only smoke; no CI activation");
  const home=mkdtempSync(join(tmpdir(),"erp-core-smoke-"));
  const env={PATH:process.env.PATH,HOME:home,CI:"true",LANG:"C.UTF-8",TZ:"UTC",WRANGLER_SEND_METRICS:"false",PYTHONDONTWRITEBYTECODE:"1"};
  try{
    for(const name of coreSmoke){
      const python=name.endsWith(".py");
      console.log("CORE CHECK",name);
      execute(python?"python3":process.execPath,[...(python?["-I","-B"]:["--experimental-vm-modules"]),"scripts/"+name],{stdio:"inherit",env,timeout:240000});
    }
  }finally{rmSync(home,{recursive:true,force:true})}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv[2]==="--run-core-smoke"){runCoreSmoke();process.exit(0)}
  if(process.argv[2]!=="--audit")throw Error("Expected --audit <ancestor SHA> or --run-core-smoke");
  const change=readChanges(process.argv[3]);
  const graph=imports();
  // Current static graph does not establish ABI, dynamic imports or complete test coverage.
  // It is useful for inventory, never qualification.
  const plan=evaluate(change,null,{...graph,commit:change?.head,complete:false});
  console.log(JSON.stringify({...plan,graphFiles:graph.links.size,reviewedEdges:graph.edges.length},null,2));
}
