const assert=require("node:assert/strict");
const {buildSync}=require("esbuild"),{chromium}=require("playwright");
const js=buildSync({stdin:{contents:`
import React from "react";import {createRoot} from "react-dom/client";
import {createMemoryRouter,RouterProvider,useLoaderData} from "react-router";
import FieldTicketView from "./app/components/FieldTicketView";
let rows=[
 {id:1,ticket_number:"FIX-1",subject:"Connection issue",description:"Check connection",status:"pending",priority:"medium",updated_at:"fixture",customer_name:"Fixture Customer",phone:"+12025550101",address:"Synthetic address",callHref:"tel:+12025550101",mapsHref:"https://www.google.com/maps/dir/?api=1&destination=23%2C90",onu:{mac:"AA:BB:CC:DD:EE:FF",pon:"1/1"},visit_blocked:0},
 {id:2,ticket_number:"FIX-2",subject:"Existing visit",description:"Needs confirmation",status:"in_progress",priority:"high",updated_at:"fixture",customer_name:"Fixture Two",phone:null,address:null,callHref:null,mapsHref:null,onu:null,visit_blocked:1}
];
let history=[{id:"00000000-0000-4000-8000-000000000000",ticket_id:3,ticket_number:"FIX-3",customer_name:"Fixture Customer",staff_name:"Fixture Staff",note:"Fixed",created_at:"Today",has_photo:1}];
const router=createMemoryRouter([{path:"/field/tasks",
 loader:({request})=>new URL(request.url).searchParams.get("view")==="ticket-history"?{view:"ticket-history",canManage:true,rows:history}:{view:"tickets",canManage:true,canResolve:true,photoAvailable:true,rows},
 action:async({request})=>{const form=await request.formData();window.lastSubmission={id:form.get("ticket_id"),note:form.get("note"),status:form.get("expected_status")};rows=rows.filter(x=>String(x.id)!==form.get("ticket_id"));return {message:"Ticket resolved"}},
 Component:()=> <FieldTicketView board={useLoaderData()}/>
}],{initialEntries:[location.pathname+location.search]});
createRoot(document.getElementById("app")).render(<RouterProvider router={router}/>);
`,resolveDir:process.cwd(),loader:"tsx"},bundle:true,write:false,jsx:"automatic",platform:"browser",define:{"process.env.NODE_ENV":'"production"'}}).outputFiles[0].text;
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.CHROMIUM_EXECUTABLE_PATH||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
 try{
  for(const width of [360,1440]){
   const page=await browser.newPage({viewport:{width,height:850},colorScheme:width===360?"dark":"light"});
   const errors=[];page.on("pageerror",e=>errors.push(e.message));
   await page.addInitScript(()=>localStorage.setItem("jupiter-ui-language","en"));
   await page.route("**/*",r=>{const u=new URL(r.request().url());assert.equal(u.origin,"https://erp.test","no external call or map navigation during QA");
    if(u.pathname==="/fixture.js")return r.fulfill({contentType:"application/javascript",body:js});
    return r.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><style>*{box-sizing:border-box}body{font-family:system-ui;margin:0;padding:12px;--surface:#fff;--text:#222;--color-primary:#8c258e;--border:#ddd}a{color:inherit}</style><div id="app"></div><script src="/fixture.js"></script>'})});
   await page.goto("https://erp.test/field/tasks?view=tickets");
   const first=page.locator("article").filter({hasText:"FIX-1"}),blocked=page.locator("article").filter({hasText:"FIX-2"});
   await first.waitFor();assert.equal(await first.getByRole("link",{name:"Call customer"}).getAttribute("href"),"tel:+12025550101");
   assert.match(await first.getByRole("link",{name:"Navigate in Maps"}).getAttribute("href"),/google\.com\/maps\/dir/);
   assert.ok(await first.getByText("AA:BB:CC:DD:EE:FF").isVisible());
   assert.equal(await blocked.getByRole("link").count(),0);
   assert.equal(await blocked.getByRole("button",{name:"Mark resolved"}).count(),0);
   assert.ok(await first.locator("input[type=file]").isVisible());
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await first.getByRole("textbox",{name:"Resolution note"}).fill("Fixture resolution");
   await first.getByRole("button",{name:"Mark resolved"}).click();
   await first.waitFor({state:"detached"});
   assert.deepEqual(await page.evaluate(()=>window.lastSubmission),{id:"1",note:"Fixture resolution",status:"pending"});
   await page.goto("https://erp.test/field/tasks?view=ticket-history");
   const link=page.getByRole("link",{name:"View private photo"});await link.waitFor();
   assert.match(await link.getAttribute("href"),/^\/api\/field-tasks\?ticket_photo=/);
   assert.deepEqual(errors,[]);await page.close();
  }
  console.log("PASS actual FieldTicketView at 360/1440: card layout, links only, blocked visit, resolution form and private photo history");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
