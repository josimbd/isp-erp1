import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {syncBuiltinESMExports} from "node:module";
import os from "node:os";
import {mock} from "node:test";
import {freshQualificationIdentity,newQualificationDirectory,openQualification,qualificationConfig,projectRoot,storageKeys} from "../packages/portable-runtime/qualification.mjs";
import {loadQualificationWorker,startLocalPreview} from "../server.js";
const workspace=newQualificationDirectory(),a=freshQualificationIdentity(),b=freshQualificationIdentity();
let left,right,preview;
try{
 const config=qualificationConfig(projectRoot,a);
 for(const key of ["vars","triggers","account_id","routes"])assert.equal(Object.hasOwn(config,key),false);
 assert.ok(!JSON.stringify(config).includes("remote"));
 assert.throws(()=>qualificationConfig(projectRoot,{...a,installationId:"../unsafe"}));
 assert.throws(()=>qualificationConfig(projectRoot,{...a,tenantId:"real-tenant"}));
 left=await openQualification({directory:workspace.directory,identity:a});
 right=await openQualification({directory:workspace.directory,identity:b});
 for(const p of [left,right]){
  await p.env.DB.exec("CREATE TABLE IF NOT EXISTS qualification_probe(id INTEGER PRIMARY KEY,value TEXT UNIQUE)");
  await p.env.DB.exec("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)");
 }
 await left.env.DB.prepare("INSERT INTO qualification_probe VALUES(?,?)").bind(1,"tenant-a").run();
 await right.env.DB.prepare("INSERT INTO qualification_probe VALUES(?,?)").bind(1,"tenant-b").run();
 assert.equal(await left.env.DB.prepare("SELECT value FROM qualification_probe WHERE id=?").bind(1).first("value"),"tenant-a");
 assert.equal(await right.env.DB.prepare("SELECT value FROM qualification_probe WHERE id=?").bind(1).first("value"),"tenant-b");
 await assert.rejects(()=>left.env.DB.batch([
  left.env.DB.prepare("INSERT INTO qualification_probe VALUES(?,?)").bind(2,"first"),
  left.env.DB.prepare("INSERT INTO qualification_probe VALUES(?,?)").bind(3,"tenant-a")
 ]));
 assert.equal(await left.env.DB.prepare("SELECT count(*) AS n FROM qualification_probe WHERE id=2").first("n"),0);
 await left.env.CACHE.put("fixture","tenant-a");await right.env.CACHE.put("fixture","tenant-b");
 for(const key of storageKeys){
  await left.env[key].put("fixture","tenant-a-"+key);
  await right.env[key].put("fixture","tenant-b-"+key);
  assert.equal(await(await left.env[key].get("fixture")).text(),"tenant-a-"+key);
  assert.equal(await(await right.env[key].get("fixture")).text(),"tenant-b-"+key);
 }
 await left.dispose();left=null;
 left=await openQualification({directory:workspace.directory,identity:a});
 assert.equal(await left.env.DB.prepare("SELECT value FROM qualification_probe WHERE id=1").first("value"),"tenant-a");
 assert.equal(await left.env.CACHE.get("fixture"),"tenant-a");
 assert.equal(await(await left.env.BACKUPS.get("fixture")).text(),"tenant-a-BACKUPS");
 const worker=await loadQualificationWorker(),origin=JSON.parse(readFileSync("app/config/license-authority.json","utf8")).authority;
 const locked=await worker.fetch(new Request("https://"+a.endpoint.host+"/login"),left.env,left.ctx);
 assert.equal(locked.status,403);
 assert.equal(locked.headers.get("X-ERP-License"),"locked");
 Object.assign(left.env,{STAFF_WEBAUTHN_ORIGIN:origin,MASTER_INSTALLATION:"true"});
 const login=await worker.fetch(new Request(origin+"/login",{headers:{Accept:"text/html"}}),left.env,left.ctx);
 assert.equal(login.status,200);
 assert.match(await login.text(),/j-staff-login|Sign in|লগইন/);
 const restricted=await worker.fetch(new Request(origin+"/customers"),left.env,left.ctx);
 assert.equal(restricted.status,302);assert.equal(new URL(restricted.headers.get("Location"),origin).pathname,"/login");
 // Some sandboxed runners prohibit enumerating interfaces. Stub only OS
 // discovery here; keep the real loopback listener and HTTP checks below.
 const interfaces=mock.method(os,"networkInterfaces",()=>({
  external:[{address:"192.0.2.1",family:"IPv4",internal:false}],
  loopback:[{address:"::1",family:"IPv6",internal:true},{address:"127.0.0.1",family:"IPv4",internal:true}],
 }));
 try{
  syncBuiltinESMExports(); // Update qualification.mjs's named node:os import.
  preview=await startLocalPreview();
 }finally{
  interfaces.mock.restore();
  syncBuiltinESMExports();
 }
 assert.equal(new URL(preview.origin).hostname,"127.0.0.1");
 assert.match(await(await fetch(preview.origin)).text(),/Synthetic read-only preview/);
 assert.equal((await fetch(preview.origin+"/login")).status,200);
 assert.equal((await fetch(preview.origin+"/api/bootstrap-admin",{method:"POST"})).status,405);
 assert.equal((await fetch(preview.origin+"/customers")).status,404);
 assert.equal((await fetch(preview.origin+"/.env")).status,404);
 console.log("PASS portable qualification: local SQLite/D1 transactions, KV/R2 isolation and restart persistence, compiled ERP login, and read-only loopback HTTP boundary");
}finally{
 try{await preview?.close();}finally{try{await left?.dispose();}finally{try{await right?.dispose();}finally{workspace.dispose();}}}
}
