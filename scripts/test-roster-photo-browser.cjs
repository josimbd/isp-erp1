const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),http=require("node:http");
const {build}=require("esbuild"),{chromium}=require("playwright");
const repo=path.join(__dirname,".."),out=path.join(repo,"artifacts/roster-photo");
async function verifyScope(){
 const {DatabaseSync}=require("node:sqlite"),db=new DatabaseSync(":memory:");
 const auth={staffId:7,role:"scoped_admin",permissions:["customers.view"]};globalThis.photoFixture=auth;
 try{
  db.exec("CREATE TABLE customers(id INTEGER PRIMARY KEY,customer_photo_key TEXT,nid_photo_key TEXT,registration_form_photo_key TEXT,mikrotik_router_id INTEGER,package_id INTEGER,archived_at TEXT);CREATE TABLE packages(id INTEGER,mikrotik_router_id INTEGER);CREATE TABLE erp_mikrotik_routers(id INTEGER,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);INSERT INTO erp_mikrotik_routers VALUES(1,1,1,1),(2,2,2,1);INSERT INTO enterprise_staff_scopes VALUES(7,1,1);INSERT INTO customers VALUES(42,'customers/fixture-photo',NULL,NULL,1,NULL,NULL),(43,'customers/other-fixture-photo',NULL,NULL,2,NULL,NULL);");
  const compiled=await build({entryPoints:[path.join(repo,"app/routes/api.customer-documents.$customerId.$kind.ts")],bundle:true,platform:"node",format:"cjs",write:false,plugins:[{name:"fixture-auth",setup(b){
   b.onResolve({filter:/auth\.server$|customer-documents\.server$/},a=>({path:a.path,namespace:"fixture"}));
   b.onLoad({filter:/.*/,namespace:"fixture"},a=>({loader:"js",contents:a.path.endsWith("auth.server")?"export const getStaffSession=async()=>globalThis.photoFixture;export const hasPermission=(a,p)=>a.permissions.includes(p);":"export function getLatestNidBackDocument(){throw Error('Sensitive document access not permitted in fixture')}"}));
  }}]});
  const mod={exports:{}};new Function("module","exports","require",compiled.outputFiles[0].text)(mod,mod.exports,require);
  const accesses=[],env={DB:{prepare(sql){return {bind(...args){return {first:async()=>db.prepare(sql).get(...args)||null};}};}},CUSTOMER_DOCUMENTS:{async get(key){accesses.push(key);return {httpMetadata:{contentType:"image/png"},body:"fixture bytes"};}}};
  const get=(id,kind,method="GET")=>mod.exports.loader({context:{cloudflare:{env}},params:{customerId:String(id),kind},request:new Request("https://fixture.example.invalid/",{method})});
  const ok=await get(42,"photo");assert.equal(ok.headers.get("Cache-Control"),"private, no-store");assert.equal(await ok.text(),"fixture bytes");
  await assert.rejects(get(43,"photo"),e=>e.status===404);await assert.rejects(get(42,"nid"),e=>e.status===403);
  await assert.rejects(get(0,"photo"),e=>e.status===404);await assert.rejects(get(42,"photo","POST"),e=>e.status===405);
  assert.deepEqual(accesses,["customers/fixture-photo"]);
  assert.equal((await get(42,"photo","HEAD")).body,null);
  db.exec("DELETE FROM enterprise_staff_scopes WHERE staff_id=7");
  await assert.rejects(get(42,"photo"),e=>e.status===404);
  globalThis.photoFixture=null;await assert.rejects(get(42,"photo"),e=>e.status===401);
  assert.deepEqual(accesses,["customers/fixture-photo","customers/fixture-photo"]);
  console.log("PASS actual document loader SQL: direct scoped role, foreign POP/NID denial before storage, HEAD, missing session and revoked scope");
 }finally{delete globalThis.photoFixture;db.close();}
}
async function main(){
 fs.mkdirSync(out,{recursive:true});
 const result=await build({stdin:{resolveDir:repo,loader:"tsx",contents:`
import React from "react";import {createRoot} from "react-dom/client";import {RosterPhoto} from "./app/components/StaffLedgerCells";
const theme=new URLSearchParams(location.search).get("theme")||"light";
createRoot(document.getElementById("root")).render(<div className="j-shell appearance-shell" data-workspace-surface="default" data-staff-typography="default" data-jupiter-brand="default" data-appearance-active="yes" data-theme={theme}><main className="j-content"><div className="staff-ledger-person"><RosterPhoto id={42} name="Fixture Person" photo className="ledger-portrait"/><RosterPhoto id={43} name="No Photo" photo={false} className="ledger-portrait"/><RosterPhoto id={44} name="Unavailable" photo className="ledger-portrait"/></div></main></div>);`},bundle:true,write:false,platform:"browser",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'},plugins:[{name:"synthetic-language",setup(b){b.onResolve({filter:/use-ui-language$/},()=>({path:"language",namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},()=>({loader:"js",contents:"export const useUiLanguage=()=>({t:x=>x,language:'en'});"}));}}]});
 const css=["theme-tokens.css","jupiter-reference-ui.css","jupiter-brand.css","workspace-theme.css","client-roster.css"].map(f=>fs.readFileSync(path.join(repo,"app/styles",f),"utf8")).join("\n");
 const server=http.createServer((req,res)=>{if(req.url==="/bundle.js"){res.setHeader("Content-Type","application/javascript");res.end(result.outputFiles[0].text);}else if(/^\/fonts\/appearance\/[a-z0-9-]+\.woff2$/.test(req.url)&&fs.existsSync(path.join(repo,"public",req.url))){res.setHeader("Content-Type","font/woff2");res.end(fs.readFileSync(path.join(repo,"public",req.url)));}else{res.setHeader("Content-Type","text/html");res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0}'+css+'</style><div id="root"></div><script src="/bundle.js"></script>');}});
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));const origin="http://127.0.0.1:"+server.address().port;
 let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  for(const width of [390,1440])for(const theme of ["light","dark"]){
   const page=await browser.newPage({viewport:{width,height:900},hasTouch:width===390});const paths=[];
   await page.route("**/*",r=>{const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();if(u.pathname.startsWith("/api/")){paths.push(u.pathname);return u.pathname==="/api/customer-documents/42/photo"?r.fulfill({contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg" width="220" height="140"><rect width="220" height="140" fill="teal"/><circle cx="110" cy="60" r="35" fill="white"/><path d="M70 140 Q110 65 150 140" fill="white"/></svg>'}):r.fulfill({status:404,body:"Unavailable"});}return r.continue();});
   await page.goto(origin+"/?theme="+theme);const thumb=page.getByRole("button",{name:"View customer photo · Fixture Person"});await thumb.waitFor();
   await page.getByRole("button",{name:"View customer photo · Unavailable"}).waitFor({state:"detached"});
   assert.equal(await page.getByRole("button",{name:"View customer photo · No Photo"}).count(),0);
   await thumb.click();const dialog=page.getByRole("dialog"),stage=page.locator(".roster-photo-stage"),full=page.locator(".roster-photo-full");await dialog.waitFor();
   assert.equal(await full.evaluate(e=>e.style.width),"100%");
   if(width===390){
    await stage.evaluate(el=>{const event=(type,x)=>new TouchEvent(type,{bubbles:true,cancelable:true,touches:[new Touch({identifier:1,target:el,clientX:10,clientY:10}),new Touch({identifier:2,target:el,clientX:x,clientY:10})]});el.dispatchEvent(event("touchstart",30));el.dispatchEvent(event("touchmove",50));});
    await page.waitForFunction(()=>document.querySelector(".roster-photo-full").style.width==="200%");
   }else{
    await stage.hover();await page.mouse.wheel(0,-120);await page.waitForFunction(()=>document.querySelector(".roster-photo-full").style.width==="125%");
   }
   await dialog.getByRole("button",{name:"Reset zoom"}).click();assert.equal(await full.evaluate(e=>e.style.width),"100%");
   for(let i=0;i<12;i++)await dialog.getByRole("button",{name:"Zoom in"}).click();
   assert.equal(await full.evaluate(e=>e.style.width),"400%");
   assert.equal(await dialog.getByRole("button",{name:"Zoom in"}).isDisabled(),true);
   await stage.focus();await stage.press("-");assert.equal(await full.evaluate(e=>e.style.width),"375%");
   await stage.press("0");assert.equal(await full.evaluate(e=>e.style.width),"100%");
   await dialog.getByRole("button",{name:"Zoom in"}).click();
   await page.evaluate(()=>document.fonts.ready);await page.screenshot({path:path.join(out,"photo-"+width+"-"+theme+".png")});
   await dialog.getByRole("button",{name:"Close",exact:true}).click();await dialog.waitFor({state:"detached"});
   assert.equal(await thumb.evaluate(e=>document.activeElement===e),true);
   await thumb.click();await dialog.waitFor();assert.equal(await full.evaluate(e=>e.style.width),"100%");
   assert.equal(page.url(),origin+"/?theme="+theme);
   assert.ok(paths.length>=2&&paths.every(p=>p==="/api/customer-documents/42/photo"||p==="/api/customer-documents/44/photo"));
   console.log("PASS roster photo "+width+" "+theme+": existing private route, missing/denied fallback, bounds, wheel/pinch, keyboard, focus and no navigation");await page.close();
  }
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
}
verifyScope().then(main).catch(e=>{console.error(e);process.exitCode=1;});
