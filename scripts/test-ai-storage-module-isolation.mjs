import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import {pathToFileURL} from "node:url";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import {build} from "vite";
const {chromium}=createRequire(import.meta.url)("playwright");
const repo=process.cwd(),nativeRoute="app/routes/settings.ai-command-center.tsx";
const uiEntry="src/modules/ai-storage/StorageWorkspace.tsx",serverEntry="src/modules/ai-storage/storage.server.ts";
const files=[nativeRoute,"app/routes/api.ai-command.storage.ts","app/routes/api.ai-command.settings.ts",
 "app/lib/ai-storage-module.server.ts","app/lib/ai-storage-contract.ts","app/lib/ai-command/identity.server.ts",
 "app/lib/ai-command/builtin-guides.ts","app/lib/payment-merchant-vault.server.ts","app/lib/storage-governance.server.ts",
 "app/components/OptionalModuleBoundary.tsx","app/components/ai-command/AiStorageAdapter.tsx","app/components/ai-command/SmartFieldGuide.tsx","app/components/ai-command/workspace.css",
 "app/lib/use-ui-language.ts","app/lib/language-preference.ts","app/lib/ui-language-context.ts",
 "app/styles/theme-tokens.css","app/styles/jupiter-brand.css"];
const stubs={
 "auth.server":`export const getStaffSession=async env=>env.actor;
 export const hasPermission=(actor,p)=>actor.permissions.includes(p);
 export const isSameOrigin=request=>request.headers.get("Origin")===new URL(request.url).origin;
 export const digestHex=async value=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)))).map(n=>n.toString(16).padStart(2,"0")).join("");`,
 "installation-identity.server":'export const installationTenant=async env=>env.tenant;',
 "enterprise-controls.server":'export const centralControls=async env=>env.policy;',
 "module-access.server":'export const moduleAccess=async env=>({has:name=>name==="ai_support"&&env.entitled});',
 "cascade.server":'export const cascade=async env=>({pathLevel:()=>env.level,permission:p=>!env.denied.includes(p)});',
 "master-settings-access.server":'export const tenantSettingsAdmin=async(env)=>env.owner;',
};
const browserStubs={
 name:"storage-browser-server-only-fixture",enforce:"pre",
 resolveId(id,importer){if(!importer?.endsWith("/"+nativeRoute))return;
  if(id==="../lib/ai-command/identity.server")return "\0ai-owner-fixture";
  if(id==="../lib/ai-storage-module.server")return "\0ai-storage-server-fixture";
 },
 load(id){if(id==="\0ai-owner-fixture")return 'export function aiCommandScope(){throw Error("Server scope called from browser")}';
  if(id==="\0ai-storage-server-fixture")return 'export function aiStorageAvailable(){throw Error("Server discovery called from browser")}';}
};
const roots=[];
function copy(root,file){const target=path.join(root,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(path.join(repo,file),target)}
function write(root,file,body){const target=path.join(root,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,body)}
const client=`
import React from "react";
import {createRoot} from "react-dom/client";
import {createMemoryRouter,RouterProvider} from "react-router";
import Route from "./app/routes/settings.ai-command-center";
import "./app/styles/theme-tokens.css";
import "./app/styles/jupiter-brand.css";
const router=createMemoryRouter([{path:"/settings/ai-command-center",loader:async()=>await (await fetch("/fixture/native-loader")).json(),Component:Route}],{initialEntries:["/settings/ai-command-center"]});
createRoot(document.getElementById("root")).render(<RouterProvider router={router}/>);
`;
const entryServer=`export * as storage from "./app/routes/api.ai-command.storage";
export * as settings from "./app/routes/api.ai-command.settings";
export {loader as workspaceLoader} from "./app/routes/settings.ai-command-center";`;
function dbFixture(){
 const sql=new DatabaseSync(":memory:");
 for(const name of ["2026-12-27-ai-command-center.sql","2026-12-27-ai-command-storage.sql"])sql.exec(fs.readFileSync(path.join(repo,"migrations",name),"utf8"));
 sql.exec("INSERT INTO ai_command_settings(tenant_id,enabled) VALUES('fixture-a',0),('fixture-b',1)");
 const queries=[];
 const db={prepare(query){queries.push(query);const bind=(...args)=>({async all(){return {results:sql.prepare(query).all(...args),meta:{size_after:102400},success:true}},async first(){return sql.prepare(query).get(...args)??null},async run(){return {success:true,meta:{changes:Number(sql.prepare(query).run(...args).changes)}}}});return {...bind(),bind}},
 async batch(statements){sql.exec("BEGIN");try{const result=[];for(const s of statements)result.push(await s.run());sql.exec("COMMIT");return result}catch(e){sql.exec("ROLLBACK");throw e}}};
 const env={DB:db,tenant:"fixture-a",actor:{staffId:1,permissions:["ai.command.view","ai.command.configure","ai.command.operate"]},
 entitled:true,owner:true,level:3,denied:[],PAYMENT_POLICY_MODE:"central_managed",policy:{"feature.ai_command_center":"allow"}};
 return {sql,queries,env};
}
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.CHROMIUM_EXECUTABLE_PATH||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
try{
 for(const mode of ["present","absent","fault","missing-ui","missing-server"]){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"ai-storage-isolation-"));roots.push(root);
  for(const file of files)copy(root,file);
  fs.cpSync(path.join(repo,"app/locales"),path.join(root,"app/locales"),{recursive:true});
  fs.symlinkSync(path.join(repo,"node_modules"),path.join(root,"node_modules"),"dir");
  write(root,"package.json",'{"type":"module"}');
  for(const [name,source] of Object.entries(stubs))write(root,"app/lib/"+name+".ts",source);
  if(mode==="present"||mode==="missing-server")copy(root,uiEntry);
  if(mode==="present"||mode==="missing-ui")copy(root,serverEntry);
  if(mode==="fault"){
   write(root,uiEntry,'export default function StorageWorkspace(){throw Error("FIXTURE_PRIVATE_UI_FAULT")}');
   write(root,serverEntry,'export function createAiStorageModule(){throw Error("FIXTURE_PRIVATE_API_FAULT")}');
  }
  write(root,"index.html",'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div class="j-shell" data-theme="light"><div id="root"></div></div><script type="module" src="/entry.tsx"></script>');
  write(root,"entry.tsx",client);write(root,"server.ts",entryServer);
  await build({root,configFile:false,logLevel:"error",esbuild:{jsx:"automatic"},build:{ssr:"server.ts",outDir:"server-dist",minify:false,manifest:true,rollupOptions:{output:{entryFileNames:"server.mjs",chunkFileNames:"chunks/[name]-[hash].mjs"}}}});
  const runtime=await import(pathToFileURL(path.join(root,"server-dist/server.mjs")).href);
  const {sql,queries,env}=dbFixture();
  const present=mode==="present",complete=present||mode==="fault";
  async function get(which=env){return runtime.storage.loader({context:{cloudflare:{env:which}},request:new Request("https://fixture.invalid/api/ai-command/storage")})}
  async function action(body,which=env,origin="https://fixture.invalid"){return runtime.storage.action({context:{cloudflare:{env:which}},request:new Request("https://fixture.invalid/api/ai-command/storage",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},body:JSON.stringify(body)})})}
  const rowCount=()=>sql.prepare("SELECT count(*) n FROM ai_storage_profiles").get().n;
  const cfg={operation:"create_profile",display_name:"Local fixture archive",adapter_kind:"D1_COMPACT",enabled:0};
  try{
   const parent=await runtime.workspaceLoader({context:{cloudflare:{env}},request:new Request("https://fixture.invalid/settings/ai-command-center")});
   assert.equal(parent.data.storageAvailable,complete);
   for(const [denied,status] of [[{...env,actor:null},401],[{...env,owner:false},403],[{...env,entitled:false},403],[{...env,level:1},403],[{...env,policy:{"feature.ai_command_center":"locked"}},403],[{...env,denied:["ai.command.configure"]},403]]){
    const before=queries.length;assert.equal((await get(denied)).status,status);assert.equal((await action(cfg,denied)).status,status);
    assert.ok(!queries.slice(before).some(q=>/ai_storage_|ai_execution_logs/.test(q)),"No optional data read after denied permission");
   }
   assert.equal((await action(cfg,env,"https://other.invalid")).status,403);
   const before=queries.length,r=await get();assert.equal(r.status,present?200:mode==="fault"?503:404);
   assert.equal(r.headers.get("Cache-Control"),"private, no-store");
   assert.ok(!(await r.text()).includes("FIXTURE_PRIVATE_API_FAULT"));
   assert.equal((await action(cfg)).status,present?200:mode==="fault"?503:404);
   assert.equal(rowCount(),present?1:0);
   if(!present)assert.ok(!queries.slice(before).some(q=>/ai_storage_|ai_execution_logs/.test(q)),"Absent/fault API cannot touch optional data");
   if(present){
    const current=await (await get()).json();assert.equal(current.profiles[0].display_name,cfg.display_name);
    const other=await (await get({...env,tenant:"fixture-b"})).json();assert.deepEqual(other.profiles,[]);
    assert.equal((await action({operation:"update_profile",profile_id:current.profiles[0].profile_id,revision:current.profiles[0].revision,display_name:"Cross tenant",enabled:0},{...env,tenant:"fixture-b"})).status,409);
    assert.equal((await action({operation:"refresh_preview"})).status,403,"AI and own policy both required");
    assert.equal((await action({operation:"save_settings",revision:current.settings.revision,enabled:1,retention_days:30,max_summary_rows:100,max_summary_mb:1,archive_profile_id:null})).status,200);
    assert.equal((await action({operation:"refresh_preview"})).status,403,"Main AI OFF remains execution deny");
    assert.equal((await action({operation:"save_settings",revision:current.settings.revision,enabled:0,retention_days:30,max_summary_rows:100,max_summary_mb:1,archive_profile_id:null})).status,409,"Stale revision rejected");
   }
   if(mode==="missing-ui"||mode==="missing-server"){console.log("PASS partial physical absence "+mode+": native loader hides, direct GET/POST denied after existing guards, zero storage reads");continue;}
   await build({root,configFile:false,logLevel:"error",esbuild:{jsx:"automatic"},plugins:[browserStubs],build:{manifest:true,minify:false}});
   const dist=path.join(root,"dist"),manifest=JSON.parse(fs.readFileSync(path.join(dist,".vite/manifest.json"),"utf8"));
   const chunks=Object.entries(manifest).filter(([key])=>key.includes("StorageWorkspace"));
   assert.equal(chunks.length,complete?1:0);assert.ok(!Object.keys(manifest).some(key=>key.includes("storage.server")),"No server implementation in client build");
   const requests=[],uiFiles=[];let browserEnv=env;
   const server=http.createServer(async(req,res)=>{
    try{
     const url=new URL(req.url,"http://fixture.invalid"),pathname=url.pathname;
     if(pathname.startsWith("/api/")||pathname==="/fixture/native-loader"){
      requests.push(pathname);let response;
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const request=new Request("https://fixture.invalid"+pathname,{method:req.method,headers:{...req.headers,Origin:"https://fixture.invalid"},...(req.method==="POST"?{body:Buffer.concat(chunks)}:{})});
      const args={context:{cloudflare:{env:browserEnv}},request};
      if(pathname==="/fixture/native-loader")response=Response.json((await runtime.workspaceLoader(args)).data);
      else if(pathname==="/api/ai-command/storage")response=await (req.method==="POST"?runtime.storage.action(args):runtime.storage.loader(args));
      else if(pathname==="/api/ai-command/settings")response=await (req.method==="POST"?runtime.settings.action(args):runtime.settings.loader(args));
      else if(pathname==="/api/ai-command/providers")response=Response.json({success:true,providers:[{provider_id:"fixture-provider",display_name:"Fixture local provider",tier:1,adapter_kind:"LOCAL_RULES",priority:1,enabled:1,billing_mode:"LOCAL_ZERO_EXTERNAL_COST",verification_state:"VERIFIED",revision:1}]});
      else if(pathname==="/api/ai-command/memory")response=Response.json({success:true,solutions:[]});
      else if(pathname==="/api/ai-command/history")response=Response.json({success:true,events:[]});
      else response=new Response("Blocked",{status:404});
      res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));return;
     }
     if(pathname.startsWith("/fonts/appearance/")&&pathname.endsWith(".woff2")){
      const file=path.resolve(repo,"public"+pathname);if(file.startsWith(path.join(repo,"public/fonts/appearance/"))&&fs.existsSync(file)){res.writeHead(200,{"Content-Type":"font/woff2"});res.end(fs.readFileSync(file));return;}
     }
     const file=path.resolve(dist,"."+(pathname==="/settings/ai-command-center"?"/index.html":pathname));
     if(!file.startsWith(dist+"/")||!fs.existsSync(file)){res.writeHead(404).end();return;}
     uiFiles.push(pathname);const ext=path.extname(file);
     res.writeHead(200,{"Content-Type":ext===".js"?"application/javascript":ext===".css"?"text/css":"text/html"});res.end(fs.readFileSync(file));
    }catch(error){const response=error instanceof Response?error:new Response("Fixture error",{status:500});res.writeHead(response.status);res.end();}
   });
   await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
   const origin="http://127.0.0.1:"+server.address().port,route=origin+"/settings/ai-command-center",page=await browser.newPage({viewport:{width:390,height:850}});
   try{
    await page.addInitScript(()=>localStorage.setItem("jupiter-ui-language","en"));
    await page.route("**/*",r=>{assert.equal(new URL(r.request().url()).origin,origin,"No external provider");return r.continue();});
    await page.goto(route);
    await page.getByText("Fixture local provider").waitFor();
    const tab=page.getByRole("button",{name:"AI Storage"});
    assert.equal(await tab.count(),complete?1:0);assert.ok(!requests.includes("/api/ai-command/storage"));assert.ok(!uiFiles.some(f=>f.includes("StorageWorkspace")));
    if(complete){
     await tab.click();
     if(present){await page.getByText("Local fixture archive",{exact:true}).waitFor();assert.equal(await page.getByRole("button",{name:"Test connection"}).isDisabled(),true);assert.equal(await page.getByRole("button",{name:"Archive now"}).isDisabled(),true);assert.equal(await page.getByRole("button",{name:/Refresh compact preview/}).isDisabled(),true);assert.ok(requests.includes("/api/ai-command/storage"));}
     else{await page.getByText("Storage is temporarily unavailable. Other AI tabs remain available.").waitFor();assert.ok(!requests.includes("/api/ai-command/storage"));assert.ok(!(await page.locator("body").innerText()).includes("FIXTURE_PRIVATE_UI_FAULT"));}
     assert.ok(uiFiles.some(f=>f.includes("StorageWorkspace")));
    }
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.getByRole("button",{name:"Priority & Quota"}).click();await page.getByText("Fixture local provider").waitFor();
    if(present){
     await tab.click();await page.getByText("Local fixture archive",{exact:true}).waitFor();
     browserEnv={...env,owner:false};
     const before=queries.length;await page.getByRole("button",{name:/Save retention policy/}).click();
     await tab.waitFor({state:"detached"});await page.getByText("Fixture local provider").waitFor();
     assert.ok(!queries.slice(before).some(q=>/ai_storage_|ai_execution_logs/.test(q)),"Revoked editor direct API denial before data reads");
    }
    // Ordinary read-only actor sees existing core AI tabs when enabled, never storage.
    sql.prepare("UPDATE ai_command_settings SET enabled=1 WHERE tenant_id=?").run(env.tenant);
    browserEnv={...env,owner:false};await page.goto(route);await page.getByRole("button",{name:"Live Copilot Chat"}).waitFor();
    assert.equal(await tab.count(),0);assert.equal(await page.getByText("Local fixture archive",{exact:true}).count(),0);
    console.log("PASS "+mode+": actual native AI workspace browser + server route, lazy/absence/fault, OFF execution, authority/tenant/CAS, no external call");
   }finally{await page.close();await new Promise(ok=>server.close(ok));}
  }finally{sql.close();}
 }
}finally{await browser.close();for(const root of roots)fs.rmSync(root,{recursive:true,force:true});}
