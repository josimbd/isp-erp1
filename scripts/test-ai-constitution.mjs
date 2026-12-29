import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {createHash} from "node:crypto";
import {runInNewContext} from "node:vm";
import ts from "typescript";
const sha=s=>createHash("sha256").update(s).digest("hex");
const original=fs.readFileSync("AI_RULES.md","utf8").replaceAll("\r\n","\n");
const fixture="Synthetic private baseline\nNo real customer information.\n",sourceHash=sha(original),fixtureHash=sha(fixture);
const migration=fs.readFileSync("migrations/2026-12-24-ai-constitution.sql","utf8");
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"constitution-synthetic-"));
try{
 const file=path.join(dir,"test.sqlite");
 let db=new DatabaseSync(file);
 db.exec(`CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER);CREATE TABLE staff_auth(staff_id INTEGER,password_hash TEXT,password_salt TEXT,iterations INTEGER);
 CREATE TABLE hrm_staff_account_controls(staff_id INTEGER, login_enabled INTEGER);CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);CREATE TABLE staff_branch_scopes(staff_id INTEGER);CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER);
 CREATE TABLE system_logs(level TEXT,category TEXT,message TEXT,staff_id INTEGER,created_at TEXT DEFAULT(datetime('now')));
 INSERT INTO staff VALUES(1,'super_admin',1),(2,'admin',1),(3,'super_admin',1),(4,'super_admin',0);
 INSERT INTO staff_auth VALUES(1,'fixture-hash','fixture-salt',1),(2,'fixture-hash','fixture-salt',1),(3,'fixture-hash','fixture-salt',1),(4,'fixture-hash','fixture-salt',1);
 INSERT INTO staff_branch_scopes VALUES(3);`);
 db.exec(migration);db.exec(migration);
 const d1={prepare(sql){return {bind(...args){return {
 first:async()=>db.prepare(sql).get(...args)??null,
 all:async()=>({results:db.prepare(sql).all(...args)}),
 run:async()=>({meta:{changes:Number(db.prepare(sql).run(...args).changes)}})
 };}};}};
 const actor={staffId:1,role:"super_admin",name:"Synthetic Owner",email:"fixture@example.invalid",permissions:[]};
 const auth={getStaffSession:async(_e,r)=>{const id=Number(r.headers.get("X-Fixture-Actor"));return id?{...actor,staffId:id,role:id===2?"admin":"super_admin"}:null;},isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin,verifyPassword:async(p,h)=>p==="fixture-password"&&h==="fixture-hash"};
 const tenant={paymentPortalTenant:e=>e.PAYMENT_POLICY_MODE==="owner_standalone"?"owner_standalone":"synthetic-other"};
 function module(file,imports,mutate=s=>s){
  const s=mutate(fs.readFileSync(file,"utf8")),out=ts.transpileModule(s,{fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const exports={};runInNewContext(out,{exports,require:n=>{assert.ok(Object.hasOwn(imports,n),"Unexpected import");return imports[n];},TextEncoder,TextDecoder,URL,URLSearchParams,Response,Request,Date,crypto,atob,btoa,console},{filename:file,timeout:5000});return exports;
 }
 const access=module("app/lib/master-settings-access.server.ts",{"./payment-tenant-policy.server":tenant,"./enterprise-controls.server":{},"./master-settings-groups":{}});
 const service=module("app/lib/ai-constitution.server.ts",{"./auth.server":auth,"./master-settings-access.server":access,"./payment-tenant-policy.server":tenant},s=>{
  assert.equal(s.split(sourceHash).length,2,"Approved source digest must stay exact");
  // Only the synthetic fixture digest is substituted in this isolated test.
  return s.replace(sourceHash,fixtureHash);
 });
 const key=crypto.getRandomValues(new Uint8Array(32));
 const token=Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
 const env={DB:d1,PAYMENT_POLICY_MODE:"owner_standalone",AI_CONSTITUTION_ENCRYPTION_KEY:Buffer.from(key).toString("hex"),MASTER_RULES_TOKEN_SHA256:sha(token),MASTER_RULES_TOKEN_EXPIRES_AT:new Date(Date.now()+3600000).toISOString()};
 function req(fields={},id=1,origin="https://fixture.example.invalid"){
  return new Request("https://fixture.example.invalid/settings/ai-constitution",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded",Origin:origin,"X-Fixture-Actor":String(id)},body:new URLSearchParams({password:"fixture-password",...fields})});
 }
 const get=(id=1,q="")=>new Request("https://fixture.example.invalid/settings/ai-constitution"+q,{headers:{"X-Fixture-Actor":String(id)}});
 const api=(value=token,method="GET")=>new Request("https://fixture.example.invalid/api/ai-constitution",{method,headers:{Authorization:"Bearer "+value}});
 const fail=(f,status)=>assert.rejects(f,(e)=>e instanceof Response&&e.status===status);
 for(const id of [0,2,3,4])await fail(()=>service.viewConstitution(env,get(id)),403);
 await fail(()=>service.modifyConstitution(env,req({intent:"import",expected:"0",source:fixture},1,"https://other.example.invalid")),403);
 await fail(()=>service.modifyConstitution(env,req({intent:"import",expected:"0",source:"incorrect"})),400);
 await fail(()=>service.activeRules(env,api()),503);
 const imported=await service.modifyConstitution(env,req({intent:"import",expected:"0",source:fixture}));
 assert.equal(imported.importVerified,true);assert.equal(imported.revision,1);
 const stored=db.prepare("SELECT ciphertext,iv FROM ai_constitution_revisions").get();
 assert.ok(!stored.ciphertext.includes(fixture));
 assert.equal((await service.viewConstitution(env,get())).current.rules[0].body,fixture);
 await fail(()=>service.modifyConstitution(env,req({intent:"import",expected:"1",source:fixture})),409);
 const added=await service.modifyConstitution(env,req({intent:"add",expected:"1",title:"Fixture optional",body:"Synthetic optional rule"}));assert.equal(added.revision,2);
 const id=(await service.viewConstitution(env,get())).current.rules[1].id;
 await fail(()=>service.modifyConstitution(env,req({intent:"toggle",expected:"2",id:"approved-baseline",enabled:"off"})),403);
 await fail(()=>service.modifyConstitution(env,req({intent:"edit",expected:"2",id:"approved-baseline",title:"X",body:"X"})),403);
 await fail(()=>service.modifyConstitution(env,req({intent:"edit",expected:"1",id,title:"X",body:"X"})),409);
 assert.equal((await service.modifyConstitution(env,req({intent:"edit",expected:"2",id,title:"Edited",body:"Updated optional fixture"}))).revision,3);
 assert.equal((await service.modifyConstitution(env,req({intent:"toggle",expected:"3",id,enabled:"off"}))).revision,4);
 assert.equal((await service.activeRules(env,api())).rules.length,1);
 await fail(()=>service.activeRules(env,api("x".repeat(43))),401);
 await fail(()=>service.activeRules(env,api(token,"POST")),405);
 await fail(()=>service.activeRules({...env,PAYMENT_POLICY_MODE:"central_managed"},api()),403);
 await fail(()=>service.activeRules({...env,MASTER_RULES_TOKEN_EXPIRES_AT:"2000-01-01"},api()),503);
 await fail(()=>service.activeRules({...env,AI_CONSTITUTION_ENCRYPTION_KEY:"0".repeat(64)},api()),503);
 await fail(()=>service.modifyConstitution(env,req({intent:"restore",expected:"4"})),400);
 assert.equal((await service.modifyConstitution(env,req({intent:"restore",expected:"4",confirm:"yes"}))).revision,5);
 const view=await service.viewConstitution(env,get(1,"?revision=3"));
 assert.equal(view.history.length,5);assert.equal(view.selected.rules[1].title,"Edited");
 assert.equal(view.current.rules.length,1);assert.equal(view.current.rules[0].body,fixture);
 assert.throws(()=>db.exec("DELETE FROM ai_constitution_revisions"),/append-only/);
 assert.throws(()=>db.exec("UPDATE ai_constitution_revisions SET iv='000000000000000000000000'"),/append-only/);
 db.close();
 const backup=path.join(dir,"restore.sqlite");fs.copyFileSync(file,backup);db=new DatabaseSync(backup);
 assert.equal((await service.activeRules(env,api())).rules[0].body,fixture);
 assert.equal(db.prepare("SELECT count(*) n FROM ai_constitution_revisions").get().n,5);
 assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
 const apiRoute=module("app/routes/api.ai-constitution.ts",{"../lib/ai-constitution.server":service});
 const context={cloudflare:{env}};
 const reply=await apiRoute.loader({context,request:api()});
 assert.equal(reply.status,200);assert.match(reply.headers.get("Cache-Control"),/no-store/);assert.equal((await reply.json()).revision,5);
 const uiRoute=module("app/routes/settings.ai-constitution.tsx",{"../lib/ai-constitution.server":service,"../lib/use-ui-language":{},"../styles/ai-constitution.css":{},"react/jsx-runtime":{},"react-router":{data:(data,init)=>({data,init})}});
 const ui=await uiRoute.loader({context,request:get()});
 assert.equal(ui.data.current.revision,5);assert.match(ui.init.headers["Cache-Control"],/no-store/);
 await fail(()=>uiRoute.loader({context,request:get(2)}),403);
 const csrf=await uiRoute.action({context,request:req({intent:"add",expected:"5",title:"x",body:"x"},1,"https://other.example.invalid")});assert.equal(csrf.init.status,403);
 db.close();
 const denied=await apiRoute.loader({context:{cloudflare:{env:{...env,MASTER_RULES_TOKEN_SHA256:undefined}}},request:api()});
 assert.equal(denied.status,503);assert.match(denied.headers.get("Cache-Control"),/no-store/);
 assert.equal(apiRoute.action({}).status,405);
 console.log("PASS private constitution: exact normalized source digest, synthetic isolated encrypted import/readback/reopen, RBAC, CSRF, password, immutable revision CAS, optional toggle/edit, baseline restore, tenant and expiring token denial, no-store API");
}finally{fs.rmSync(dir,{recursive:true,force:true});}
