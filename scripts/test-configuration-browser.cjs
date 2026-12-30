// Render the actual route through React Router on a loopback fixture. Server actions are tested separately against SQLite.
const {chromium}=require("playwright"),assert=require("node:assert/strict"),http=require("node:http"),fs=require("node:fs"),path=require("node:path");
const {build}=require("esbuild");
(async()=>{
 const entry=`import React from "react";import {createRoot} from "react-dom/client";import {RouterProvider,createMemoryRouter} from "react-router";
 import Page from "./app/routes/configuration.$type";
 const type=location.pathname.slice(1),title=type.split("-").map(x=>x[0].toUpperCase()+x.slice(1)).join(" ");
 const items=Array.from({length:14},(_,i)=>({id:i+1,operational_id:i+1,name:"Fixture "+(i+1),description:"Details "+i,status:"active",code:"code-"+i,zone_id:1,parent_id:1,zone_name:"Zone",parent_name:"Sub",price:25,speed_mbps:10,vas_services:[],display_on_profile:1}));
 const router=createMemoryRouter([{path:"/",Component:Page,loader:()=>({type,category:{title},items,parents:[{id:1,name:"Sub",zone_id:1,zone_name:"Zone"}],routers:[],profiles:[],clientTypes:[],vasServices:[],administration:null,packagePolicy:null,extensionSections:[],extensionValues:{}}),action:async({request})=>{window.saved=Object.fromEntries(await request.formData());return {ok:true,message:"Saved"};}}],{initialEntries:["/"+location.search]});
 createRoot(document.querySelector("#app")).render(<RouterProvider router={router}/>);`;
 const output=await build({stdin:{contents:entry,resolveDir:process.cwd(),loader:"tsx"},write:false,bundle:true,platform:"browser",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},plugins:[{name:"client-route",setup(b){
  b.onLoad({filter:/configuration\.\$type\.tsx$/},a=>{let src=fs.readFileSync(a.path,"utf8");const start=src.indexOf("function packageSaveFailure"),end=src.indexOf("type BoxItem=");assert.ok(start>0&&end>start);return {contents:src.slice(0,start)+src.slice(end),loader:"tsx",resolveDir:path.dirname(a.path)}});
 }}]});
 const server=http.createServer((q,r)=>{if(q.url==="/bundle.js"){r.setHeader("Content-Type","text/javascript");r.end(output.outputFiles[0].contents)}else r.end('<html><div id="app"></div><script src="/bundle.js"></script></html>')});
 await new Promise(ok=>server.listen(0,"127.0.0.1",ok));let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.BROWSER_BIN||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  const page=await browser.newPage();await page.addInitScript(()=>localStorage.setItem("jupiter-ui-language","en"));page.setDefaultTimeout(7000);const origin="http://127.0.0.1:"+server.address().port;
  await page.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  for(const type of ["zone","sub-zone","box","connection-type","client-type","protocol-type","billing-status","package","district","upazila"]){
   await page.goto(origin+"/"+type);await page.locator("tbody tr").first().waitFor();assert.equal(await page.locator("tbody tr").count(),10);
   await page.getByRole("combobox",{name:"Rows per page"}).selectOption("25");assert.equal(await page.locator("tbody tr").count(),14);
   const edit=page.locator("tbody tr").first().getByRole("button",{name:/Edit/}).first();await edit.click();const dialog=page.getByRole("dialog");await dialog.waitFor();
   if(type==="package"){for(const name of ["client_type_id","name","price","bandwidth_allocation_mb","vat_percent","assignment_mode","description","display_on_profile"])assert.ok(await dialog.locator('[name="'+name+'"]').count(),name);
    await dialog.locator('[name=vat_percent]').fill("4");await dialog.getByRole("button",{name:/Update|Save changes/}).click();await dialog.waitFor({state:"hidden"});assert.equal(await page.evaluate(()=>window.saved.vat_percent),"4");}
   else{await dialog.getByRole("button",{name:"Close",exact:true}).first().click();}
   let prompt="";page.once("dialog",async d=>{prompt=d.message();await d.dismiss()});await page.locator("tbody tr").first().getByRole("button",{name:/Delete/}).click();assert.equal(prompt,"Do you really want to delete?");
   if(type==="protocol-type"||type==="connection-type"){page.once("dialog",async d=>{prompt=d.message();await d.dismiss()});await page.getByRole("button",{name:"Deactivate"}).first().click();assert.equal(prompt,"Change status?")}
  }
  for(const type of ["zone","sub-zone","box"]){
   await page.goto(origin+"/"+type+"?action=add");
   const dialog=page.getByRole("dialog");
   await dialog.waitFor();
   assert.equal(await page.evaluate(()=>window.saved),undefined);
   await dialog.getByRole("button",{name:"Close",exact:true}).first().click();
   await dialog.waitFor({state:"hidden"});
  }
  assert.deepEqual(errors,[]);console.log("PASS ten configuration tables, page size, edit dialogs, delete/toggle confirmation, package metadata and successful auto-close.");
 }finally{await browser?.close();await new Promise(ok=>server.close(ok))}
})().catch(e=>{console.error(e);process.exitCode=1});
