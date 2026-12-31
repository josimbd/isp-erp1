import assert from "node:assert/strict";
import {generateKeyPairSync,sign,randomUUID} from "node:crypto";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,writeFileSync,symlinkSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {runInNewContext} from "node:vm";
import ts from "typescript";
import {observeCodeRollback,releaseRecord,recordDigest,publicKeyId,verifyReleaseCatalog,previewRequest,createShadowJournal} from "./module-code-rollback-preview.mjs";
if(process.env.GITHUB_ACTIONS==="true")throw Error("Local-only synthetic rollback review; no CI activation");
const root=process.cwd(),dir=mkdtempSync(join(tmpdir(),"erp-shadow-rollback-"));
const leaf="src/modules/btrc-traffic/traffic-format.ts";
const git=(...args)=>execFileSync("git",args,{encoding:"utf8",maxBuffer:32*1024*1024});
const commit=message=>{git("add","-A");git("-c","user.name=Local fixture","-c","user.email=fixture@example.invalid","commit","-qm",message);return git("rev-parse","HEAD").trim()};
let checks=0;
function rejected(fn,pattern){assert.throws(fn,pattern);checks++;}
function eq(a,b){assert.equal(a,b);checks++;}
try{
 // Exact tracked source only; no real DB, credentials, runtime data, or connection.
 const exactTree=git("rev-parse","HEAD^{tree}").trim(),tracked=git("ls-files","-z").split("\0").filter(Boolean);
 const archive=execFileSync("git",["archive","HEAD"],{maxBuffer:128*1024*1024});
 const unpack=spawnSync("tar",["-x","-C",dir],{input:archive});eq(unpack.status,0);
 symlinkSync(resolve(root,"node_modules"),join(dir,"node_modules"),"dir");
 process.chdir(dir);
 git("init","-q");
 for(let i=0;i<tracked.length;i+=100)git("add","-f","--",...tracked.slice(i,i+100));
 eq(git("write-tree").trim(),exactTree);
 const original=readFileSync(leaf,"utf8");
 const base=commit("Synthetic prior version");
 const updated=original.replace("toFixed(2);","toFixed(3);");
 assert.notEqual(updated,original);writeFileSync(leaf,updated);
 const head=commit("Synthetic module formatter update"),observation=observeCodeRollback(base);
 eq(observation.oldPrecision,2);eq(observation.newPrecision,3);eq(observation.older.nonLeaf,observation.newer.nonLeaf);
 eq(observation.older.schema,observation.newer.schema);eq(observation.older.abi,observation.newer.abi);
 eq(observation.older.dependencies,observation.newer.dependencies);eq(observation.qaScope,"full");
 const fixtureKeys=generateKeyPairSync("ed25519"),otherKeys=generateKeyPairSync("ed25519");
 const trust={key:fixtureKeys.publicKey,keyId:publicKeyId(fixtureKeys.publicKey)};
 const envelope=(payload,key=fixtureKeys.privateKey)=>({payload,signature:sign(null,Buffer.from(JSON.stringify(payload)),key).toString("base64url")});
 const prior=releaseRecord(observation,"older",1),active=releaseRecord(observation,"newer",2,recordDigest(prior));
 const oldSigned=envelope(prior),newSigned=envelope(active);
 const catalog=verifyReleaseCatalog(observation,oldSigned,newSigned,trust);
 rejected(()=>verifyReleaseCatalog(observation,{...oldSigned,signature:"x"},newSigned,trust),/signed-envelope/);
 rejected(()=>verifyReleaseCatalog(observation,oldSigned,envelope(active,otherKeys.privateKey),trust),/signature/);
 rejected(()=>verifyReleaseCatalog(observation,oldSigned,newSigned,{key:otherKeys.publicKey,keyId:trust.keyId}),/untrusted-key/);
 rejected(()=>verifyReleaseCatalog(observation,oldSigned,newSigned,{key:fixtureKeys.privateKey,keyId:trust.keyId}),/untrusted-key/);
 for(const [field,value] of [["tree","a".repeat(40)],["commit","b".repeat(40)],["abi","1".repeat(64)],["schema","2".repeat(64)],["dependencies","3".repeat(64)],["nonLeaf","4".repeat(64)],["inventory","5".repeat(64)],["leaf","6".repeat(64)],["module","inventory-pos"],["generation",3],["previous","7".repeat(64)]]){
  rejected(()=>verifyReleaseCatalog(observation,oldSigned,envelope({...active,[field]:value}),trust),/catalog-identity/);
 }
 rejected(()=>verifyReleaseCatalog(observation,oldSigned,envelope({...active,extra:true}),trust),/signed-envelope/);
 rejected(()=>createShadowJournal(observation,{...catalog},trust),/invalid-shadow-state/);
 rejected(()=>createShadowJournal({...observation},catalog,trust),/invalid-shadow-state/);
 const journal=createShadowJournal(observation,catalog,trust),now=Date.now(),revision=journal.snapshot().revision;
 const request=previewRequest(catalog,revision,randomUUID(),now,now+60000);
 const signed=envelope(request);
 for(const payload of [{...request,expiresAt:now},{...request,issuedAt:now+1},{...request,expiresAt:now+120001},{...request,revision:randomUUID()},{...request,generation:1},{...request,previous:"8".repeat(64)},{...request,module:"ai-storage"},{...request,nonce:"forge"}]){
  rejected(()=>journal.preview(envelope(payload),now),/stale-or-replayed-preview/);
 }
 rejected(()=>journal.preview({...signed,signature:"x"},now),/signed-envelope/);
 const result=journal.preview(signed,now);
 eq(result.codeRollbackAvailable,false);eq(result.applied,false);eq(result.readiness,"HOLD_SHARED_WORKER");eq(result.qaScope,"full");
 eq(result.shadowTree,observation.older.tree);eq(result.currentTree,observation.newer.tree);
 eq(journal.snapshot().generation,2);eq(journal.snapshot().current,catalog.currentDigest);eq(journal.history().length,1);
 rejected(()=>journal.preview(signed,now),/stale-or-replayed-preview/);
 const stale=envelope(previewRequest(catalog,revision,randomUUID(),now,now+60000));
 rejected(()=>journal.preview(stale,now),/stale-or-replayed-preview/);
 const repeated=envelope(previewRequest(catalog,journal.snapshot().revision,request.nonce,now,now+60000));
 rejected(()=>journal.preview(repeated,now),/stale-or-replayed-preview/);
 eq(journal.history().length,1);
 const next=journal.preview(envelope(previewRequest(catalog,journal.snapshot().revision,randomUUID(),now,now+60000)),now);
 eq(next.receipt.previousReceipt,result.receipt.digest);eq(journal.history().length,2);
 rejected(()=>{journal.history()[0].result="applied"},/read only|Cannot assign/);
 // Execute fixed, locally constructed fixture bytes only. No arbitrary catalog
 // source is loaded or executed by the production-independent validator.
 const fixtureRate=text=>{const exports={};const code=ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  runInNewContext(code,{exports},{timeout:500,contextCodeGeneration:{strings:false,wasm:false}});
  return exports.rate(1234567)};
 const projected=git("show",base+":"+leaf);
 eq(fixtureRate(original),"1.23");eq(fixtureRate(updated),"1.235");eq(fixtureRate(projected),"1.23");
 eq(git("rev-parse","HEAD").trim(),head);eq(readFileSync(leaf,"utf8"),updated);eq(git("status","--porcelain").trim(),"");
 // Invalid candidate paths, schema mutation, prior code changes, dirty source and
 // non-ancestor inputs cannot be accepted as a one-leaf shadow proof.
 writeFileSync("schema.sql",readFileSync("schema.sql","utf8")+"\n-- fixture schema change\n");commit("Synthetic schema change");
 rejected(()=>observeCodeRollback(base),/single-leaf-diff-required/);
 rejected(()=>journal.preview(envelope(previewRequest(catalog,journal.snapshot().revision,randomUUID(),now,now+60000)),now),/stale-observed-checkout/);
 git("reset","--hard",head);
 writeFileSync("src/modules/ai-storage/StorageWorkspace.tsx",readFileSync("src/modules/ai-storage/StorageWorkspace.tsx","utf8")+"\n// fixture sibling\n");commit("Synthetic cross-module change");
 rejected(()=>observeCodeRollback(base),/single-leaf-diff-required/);
 git("reset","--hard",head);
 writeFileSync(leaf,updated+"\nexport const incompatible=1;\n");commit("Synthetic invalid ABI");
 rejected(()=>observeCodeRollback(base),/unapproved-leaf-shape|change-outside-format-precision/);
 git("reset","--hard",head);
 writeFileSync(leaf,updated+"\n");rejected(()=>observeCodeRollback(base),/exact-clean-single-leaf/);
 rejected(()=>verifyReleaseCatalog(observation,oldSigned,newSigned,trust),/stale-observed-checkout/);
 git("reset","--hard",head);
 rejected(()=>observeCodeRollback("0".repeat(40)),/exact-clean-single-leaf/);
 const oldCI=process.env.GITHUB_ACTIONS;process.env.GITHUB_ACTIONS="true";
 try{rejected(()=>observeCodeRollback(base),/local-review-only/)}finally{if(oldCI===undefined)delete process.env.GITHUB_ACTIONS;else process.env.GITHUB_ACTIONS=oldCI}
 console.log(`PASS ${checks} signed shadow rollback assertions; exact prior/update/projection format 1.23 -> 1.235 -> 1.23; all non-leaf/schema/ABI/dependencies unchanged, no live code action`);
}finally{process.chdir(root);rmSync(dir,{recursive:true,force:true})}
