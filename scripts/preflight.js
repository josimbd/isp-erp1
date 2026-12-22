#!/usr/bin/env node
// Node 22. No publication, migration, Git write, or real provider configuration.
import fs from "node:fs";
import {advisory, workerSignal} from "./preflight-policy.mjs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

const root=fileURLToPath(new URL("../",import.meta.url));
process.chdir(root);
const args=process.argv.slice(2);
assert.ok(args.length<=1&&args.every(a=>a==="--offline"||a==="--bail"),"Usage: node scripts/preflight.js [--offline | --bail]");
const fast=args.includes("--bail")||process.env.npm_lifecycle_event==="prebuild";
assert.equal(process.platform,"linux","Use an isolated Linux workspace");
const [major,minor]=process.versions.node.split(".").map(Number);
assert.ok(major===22&&minor>=18,"Require Node 22.18+ in the canonical Node 22 line");
const read=p=>fs.readFileSync(p,"utf8");
const json=p=>JSON.parse(read(p));
const run=(cmd,argv,opts={})=>spawnSync(cmd,argv,{encoding:"utf8",timeout:600000,maxBuffer:32*1024*1024,...opts});
const git=(...argv)=>{
 const r=run("git",argv);
 assert.ok(r.status===0,"git "+argv[0]+" unavailable");
 return r.stdout;
};
const ci=process.env.GITHUB_ACTIONS==="true";
const schemaPython=process.env.ORACLE_SCHEMA_PYTHON||"python3";
const tracked=fs.existsSync(".git");
if(ci){
 assert.ok(tracked&&/^[0-9a-f]{40}$/.test(process.env.GITHUB_SHA||""),"Missing checkout identity");
 assert.equal(git("rev-parse","HEAD").trim(),process.env.GITHUB_SHA);
 // npm prebuild may follow legitimate local type generation in the same CI job.
 if(process.env.npm_lifecycle_event!=="prebuild")assert.equal(git("status","--porcelain","--untracked-files=normal"),"","Dirty CI checkout");
}
const sha=tracked?git("rev-parse","HEAD").trim():null;
// The short path checks the current checkout. The original isolated matrix still runs
// via npm run preflight, --offline and the main/core workflow.
async function architecture() {
 const {imports,checkBoundaries}=await import("./module-boundaries.mjs");
 const graph=imports();
 checkBoundaries(graph);
 const {checkOrphans}=await import("./dead-code.mjs");
 checkOrphans(graph);
 console.log("PASS import resolution and reviewed module boundaries",graph.links.size);
}
if(fast){
 const pkg=json("package.json");
 assert.equal(pkg.scripts.prebuild,"node scripts/preflight.js && node scripts/copy-ocr-assets.mjs && npm run test:payment-logo");
 if(process.env.npm_lifecycle_event==="prebuild"){
  assert.equal(run("npm",["ls","--all","--offline"]).status,0,"Invalid installed build tree");
  const lock=json("package-lock.json");
  for(const name of [...Object.keys(pkg.dependencies),...Object.keys(pkg.devDependencies)]){
   assert.equal(json(path.join(root,"node_modules",name,"package.json")).version,lock.packages["node_modules/"+name].version,"Dependency drift: "+name);
  }
 }
 const fixture=run(process.execPath,["--experimental-vm-modules","scripts/qa-fixture-preflight.mjs",...(ci?["--ci-build"]:[])]);
 if(fixture.status!==0){
  console.error((fixture.stdout+fixture.stderr).slice(-3000).replaceAll("::","∶∶"));
  throw Error("Fixture preflight failed");
 }
 await architecture();
 const {check}=await import("./preflight-contracts.mjs");
 check();
 console.log("PASS fast preflight. Full matrix and build are separate gates.");
}else{
const work=fs.mkdtempSync(path.join(os.tmpdir(),"erp-pf-"));
const temp=path.join(work,"tree"),home=path.join(work,"home");
const env={PATH:process.env.PATH,HOME:home,CI:"true",LANG:"C.UTF-8",TZ:"UTC",
 WRANGLER_SEND_METRICS:"false",PYTHONDONTWRITEBYTECODE:"1",npm_config_update_notifier:"false",
 npm_config_audit:"false",npm_config_fund:"false",npm_config_userconfig:"/dev/null"};
if(sha)env.VITE_JUPITERBD_RELEASE_SHA=sha;
const mode=read("scripts/oracle-deploy/release-mode").trim();
assert.ok(["BUILD_ONLY","FULL_QA"].includes(mode),"Unknown QA policy");
const allowWarnings=advisory(mode,process.env.ERP_STRICT_QA);
if(!allowWarnings)env.ERP_STRICT_QA="1";
const fail=[],warnings=[];
const typeLabel="canonical TypeScript and local type generation";
function step(label,cmd,argv,required=false,extra={}){
 console.log("CHECK",label);
 const r=run(cmd,argv,{cwd:temp,env:{...env,...extra}});
 if(label===typeLabel && r.stderr?.split(/\r?\n/).includes(workerSignal)){
  warnings.push("Cloudflare connectivity");
  console.warn("::warning title=Cloudflare connectivity::Live API connection failed. Local Worker types, route generation and tsc remain blocking.");
 }
 if(r.status!==0){
  fail.push(label);
  console.error("FAIL",label,r.error?.code||r.signal||r.status);
  // No application credentials are passed in. Never interpret test output as workflow commands.
  const tail=(r.stdout+"\n"+r.stderr).slice(-3200);
  for(const line of tail.split("\n"))console.error("| "+line.replaceAll("::","∶∶").replaceAll("##[","## ["));
  if(required)throw Error(label+" prerequisite failed");
 }else console.log("PASS",label);
}
try{
 fs.mkdirSync(home,{mode:0o700});fs.mkdirSync(temp);
 const ignored=/^(?:\.git|\.wrangler|node_modules|build|dist|artifacts|\.react-router|public\/ocr)(?:\/|$)/;
 const copy=(p)=>{
  if(!p||ignored.test(p)||p.split("/").some(n=>["node_modules","__pycache__",".git"].includes(n)))return;
  assert.ok(!path.isAbsolute(p)&&!p.split("/").includes(".."),"Unsafe source path");
  const st=fs.lstatSync(p);
  assert.ok(!st.isSymbolicLink(),"Unexpected symlink "+p);
  if(st.isDirectory()){for(const n of fs.readdirSync(p))copy(p+"/"+n);return}
  if(!st.isFile())throw Error("Unexpected source entry");
  assert.ok(!/(^|\/)(?:\.npmrc|\.dev\.vars.*|\.env(?!\.example$).*|.*\.(?:pem|key|sqlite|db))$/i.test(p),"Use a clean source tree without local credentials or databases");
  const dest=path.join(temp,p);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.copyFileSync(p,dest);
 };
 if(tracked){
  const list=git("ls-files","-z","--cached","--others","--exclude-standard").split("\0");
  for(const p of list)copy(p);
 }else for(const p of fs.readdirSync("."))copy(p);
 const pkg=json(path.join(temp,"package.json"));
 assert.ok(pkg.scripts.prebuild.startsWith("node scripts/preflight.js && ")&&pkg.scripts.prebuild.endsWith("node scripts/copy-ocr-assets.mjs && npm run test:payment-logo"),"Missing ERP prebuild chain");
 assert.equal(pkg.scripts.deploy,"npm run build && wrangler deploy","Review deployment chain");
 assert.equal(pkg.scripts.typecheck,"npm run typegen && react-router typegen && tsc --noEmit");
 assert.equal(pkg.scripts.typegen,"node scripts/preflight-worker-types.mjs");
 console.log("SOURCE",sha||"unversioned local snapshot","MODE",mode);
 const offline=args.includes("--offline")||process.env.npm_config_offline==="true";
 if(process.env.npm_lifecycle_event==="prebuild"){
  // The isolated lock install must not conceal an incomplete actual build tree.
  const check=run("npm",["ls","--all","--offline"],{cwd:root,env});
  assert.equal(check.status,0,"Invalid installed build tree");
  for(const name of [...Object.keys(pkg.dependencies),...Object.keys(pkg.devDependencies)]){
   const actual=json(path.join(root,"node_modules",name,"package.json"));
   assert.equal(actual.version,json(path.join(temp,"package-lock.json")).packages["node_modules/"+name].version,"Dependency drift: "+name);
  }
 }
 const install=["ci","--ignore-scripts","--include=dev","--include=optional","--no-audit","--no-fund"];
 if(offline)install.push("--offline","--cache",process.env.npm_config_cache||path.join(os.homedir(),".npm"));
 step("locked web dependencies","npm",install,true);
 step("installed tree","npm",["ls","--all","--offline"],true);
 step("Python and SQLite",schemaPython,["-I","-B","-c","import sqlite3,sys,jsonschema,referencing; assert sys.version_info>=(3,10) and sqlite3.sqlite_version_info>=(3,37); assert sqlite3.connect(':memory:').execute(\"SELECT json_valid('{}')\").fetchone()==(1,)"],true);
 step("VM and compiler",process.execPath,["--experimental-vm-modules","--input-type=module","-e",`
  import assert from 'node:assert/strict';import vm from 'node:vm';import ts from 'typescript';import fs from 'node:fs';
  import 'node:sqlite';import 'react';import 'react-dom/server';
  for(const name of ['URL','URLSearchParams','Headers','Request','Response','FormData','AbortSignal','TextEncoder','TextDecoder','crypto'])assert.ok(globalThis[name],name);
  assert.equal(typeof vm.SourceTextModule,'function');assert.equal(typeof vm.SyntheticModule,'function');
  assert.equal(ts.version,JSON.parse(fs.readFileSync('package-lock.json')).packages['node_modules/typescript'].version);
 `],true);
 step("module isolation",process.execPath,["--input-type=module","-e","await ("+architecture.toString()+")()"],true);
 step("schema, bindings and imports",process.execPath,["--input-type=module","-e","import {check} from './scripts/preflight-contracts.mjs';check()"],true);
 const matrix=json(path.join(temp,"scripts/preflight-tests.json"));
 const tests=Object.values(matrix).flat();
 assert.equal(new Set(tests).size,tests.length);
 for(const f of tests){
  assert.match(f,/^test-[a-z0-9-]+\.(?:mjs|cjs|py)$/);
  const p="scripts/"+f;
  assert.ok(fs.existsSync(path.join(temp,p)),p+" missing");
  if(f.endsWith(".py"))step(f,f==="test-white-label-schema.py"?schemaPython:"python3",["-I","-B",p]);
  else step(f,process.execPath,["--experimental-vm-modules",p]);
 }
 step("advisory gate regressions",process.execPath,["scripts/test-preflight-policy.mjs"]);
 step(typeLabel,"npm",["run","typecheck"]);
 console.log("Warnings:",warnings.length,...warnings);
 console.log("Targeted entrypoints:",tests.length,"Failures:",fail.length);
 if(mode==="FULL_QA"){
  // The root-owned QA manager remains authoritative. Never substitute a branch script for that runner.
  console.log("Full QA still required via the independent canonical manager, including post-build checks.");
 }else console.log("BUILD_ONLY: lengthy QA suites and post-build tests not run by this gate.");
 if(fail.length)throw Error("Preflight blocked: "+fail.join(", "));
 console.log(warnings.length?"Preflight completed with warnings. No release performed.":"PASS targeted preflight only. No build, production parity check, or release performed.");
}finally{
 fs.rmSync(work,{recursive:true,force:true});
}
}
