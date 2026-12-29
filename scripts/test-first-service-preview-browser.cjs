const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {chromium}=require("playwright");
const {build}=require("esbuild");

async function main(){
 const bundle=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
   import React,{useState} from "react";
   import {createRoot} from "react-dom/client";
   import {Cycle,ClientStatus,ClientLifecycleStatus} from "./app/components/ClientWorkflow";
   import {UnifiedAppShell} from "./app/components/ThemeAppearanceProvider";
   const params=new URLSearchParams(location.search);
   const mode=params.get("theme")==="dark"?"dark":"light";
   function Fixture(){
     const [billing,setBilling]=useState("active"),[type,setType]=useState("regular");
     const editing=params.has("edit"),lifecycle=params.has("lifecycle");
     const saved=editing?{status:"active",billing_status:"personal"}:{status:"inactive",billing_status:"pending"};
     const [pair,setPair]=useState(saved);
     const tools={day:5,individual:true,prorate:false,invoice:null,sources:[],splitters:[],trace:null,
       firstService:{today:"2026-12-20",enabled:true,history:editing?"existing":"none",editing}};
     return <UnifiedAppShell className="j-shell synthetic-first-service" data-theme={mode} data-workspace-surface="default" data-jupiter-brand="default" mode={mode} style={{background:"var(--bg-app)",color:"var(--ws-ink)",minHeight:"100vh"}}>
       <section className="new-customer-page" style={{padding:12}}><h2>Synthetic first service estimate</h2>
       <form className="registration-grid" data-form-part="service" onSubmit={e=>e.preventDefault()}>
       <label>Joining date <input type="date" name="connection_date" defaultValue="2026-11-01"/></label>
       <label>Billing month <input type="month" name="billing_start_month" defaultValue="2026-12"/></label>
       <label>Monthly rate <input id="new-client-monthly-bill" type="number" defaultValue="310"/></label>
       <label>Client type <select name="client_type" value={type} onChange={e=>setType(e.target.value)}><option value="regular">Regular</option><option value="free">Free</option></select></label>
       {lifecycle?<ClientLifecycleStatus creating={!editing} items={["pending","active","inactive","left","free","personal"].map(value=>({value,label:value}))} initial={saved} required invoice={null} onPick={setPair}/>:<ClientStatus name="billing_status" items={[{value:"active",label:"Active"},{value:"pending",label:"Pending"}]} initial={billing} required invoice={null} onPick={setBilling}/>}
       <label>Expiry <input type="date" name="expire_date" defaultValue="2027-01-05"/></label>
       <Cycle tools={tools} initial="5" required rate="310" joining="2026-11-01" status={lifecycle?pair.status:"active"} billingStatus={lifecycle?pair.billing_status:billing} clientType={type} billingMonth="2026-12"/>
       </form></section></UnifiedAppShell>
   }
   createRoot(document.getElementById("root")).render(<Fixture/>);
 `},bundle:true,write:false,platform:"browser",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'}});
 const css=["theme-tokens.css","workspace-theme.css","jupiter-brand.css","client-workflow.css","client-form-reference.css"].map(name=>fs.readFileSync(path.join("app/styles",name),"utf8")).join("\n");
 const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
 const dir="artifacts/first-service-preview";fs.mkdirSync(dir,{recursive:true});
 try{
  if(!process.argv.includes("--lifecycle-only"))for(const [width,theme,language] of [[1440,"light","en"],[1440,"dark","bn"],[390,"light","bn"],[320,"dark","en"]]){
   const page=await browser.newPage({viewport:{width,height:760}}),errors=[],outside=[];
   page.on("pageerror",error=>errors.push(error.message));
   await page.route("**/*",r=>{if(new URL(r.request().url()).origin!=="http://fixture.test"){outside.push(r.request().url());return r.abort()}
    const pathname=new URL(r.request().url()).pathname;
    if(pathname.startsWith("/fonts/appearance/")&&/^[a-z0-9-]+\.woff2$/.test(path.basename(pathname))){
      const file=path.join("public/fonts/appearance",path.basename(pathname));
      if(fs.existsSync(file))return r.fulfill({contentType:"font/woff2",path:file});
    }
    return r.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'\n*{box-sizing:border-box}body{margin:0;font:14px system-ui;background-color:var(--bg-app)!important;color:var(--color-text-main)}.appearance-shell.j-shell.synthetic-first-service[data-theme]{min-height:100vh}.registration-grid{display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr))}</style><div id="root"></div>'});
   });
   const mount=async edit=>{
    await page.goto("http://fixture.test/?theme="+theme+(edit?"&edit=1":""));
    await page.evaluate(lang=>localStorage.setItem("jupiter-ui-language",lang),language);
    await page.addScriptTag({content:bundle.outputFiles[0].text});
   };
   await mount(false);
   const quote=page.locator(".client-first-bill output");
   await quote.getByText(/160\.00/).waitFor();
   assert.match(await quote.innerText(),/20-12-2026.*04-01-2027/s);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   const background=await page.evaluate(()=>getComputedStyle(document.body).backgroundColor);
   const rgb=background.match(/\d+/g).map(Number);
   assert.notEqual(background,"rgba(0, 0, 0, 0)");assert.equal(rgb.slice(0,3).every(value=>value<100),theme==="dark","Actual shell respects selected theme: "+background);
   await page.screenshot({path:path.join(dir,width+"-"+theme+"-"+language+".png"),fullPage:true});
   await page.locator(".workflow-wide:has([name=billing_status]) .workflow-chips button").nth(1).click();
   // The native select is deliberately screen-reader accessible; using the
   // actual status button/selection must clear the current estimate.
   await page.waitForFunction(()=>!document.querySelector(".client-first-bill output")?.textContent?.includes("160.00"));
   await page.locator(".workflow-wide:has([name=billing_status]) .workflow-chips button").first().click();
   await quote.getByText(/160\.00/).waitFor();
   await page.locator('[name="client_type"]').selectOption("free");
   await page.waitForFunction(()=>!document.querySelector(".client-first-bill output")?.textContent?.includes("160.00"));
   await page.locator('[name="client_type"]').selectOption("regular");
   await quote.getByText(/160\.00/).waitFor();
   await page.locator('[name="billing_start_month"]').fill("2027-01");
   await page.waitForFunction(()=>!document.querySelector(".client-first-bill output")?.textContent?.includes("160.00"));
   await mount(true);
   await quote.getByText(language==="en"?"Invoice history exists; no new first bill":"আগের ইনভয়েস আছে; নতুন প্রথম বিল নয়").waitFor();
   assert.equal(await quote.locator("b").count(),0);
   assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);
   await page.close();
  }
  if(!process.argv.includes("--lifecycle-only"))console.log("PASS actual ClientWorkflow activation estimate, status/type/future gating, historic no-duplicate, 1440/390/320 Light/Dark BN/EN, no external requests.");
  for(const [width,theme,lang] of [[1440,"light","en"],[390,"dark","bn"],[320,"light","en"]]){
   const page=await browser.newPage({viewport:{width,height:760}}),errors=[],outside=[];
   page.on("pageerror",error=>errors.push(error.message));
   await page.route("**/*",r=>{if(new URL(r.request().url()).origin!=="http://fixture.test"){outside.push(r.request().url());return r.abort()}
    return r.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'\n*{box-sizing:border-box}body{margin:0;font:14px system-ui}.registration-grid{display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr))}</style><div id="root"></div>'});
   });
   const mount=async edit=>{await page.goto("http://fixture.test/?lifecycle=1&theme="+theme+(edit?"&edit=1":""));
    await page.evaluate(v=>localStorage.setItem("jupiter-ui-language",v),lang);await page.addScriptTag({content:bundle.outputFiles[0].text});};
   await mount(false);
   const buttons=page.locator(".client-lifecycle-options button"),quote=page.locator(".client-first-bill output");
   await buttons.first().waitFor();
   assert.deepEqual(await buttons.evaluateAll(xs=>xs.map(x=>x.dataset.lifecycle)),["pending","active","blocked","inactive","left","free"]);
   assert.equal(await buttons.first().getAttribute("aria-pressed"),"true");
   assert.equal(await page.locator("[name=client_lifecycle]").inputValue(),"pending");
   assert.equal(await page.locator("[name=billing_status]").inputValue(),"pending");
   const bounds=await buttons.evaluateAll(xs=>xs.map(x=>{const box=x.getBoundingClientRect();return [box.width,box.height,box.left,box.right]}));
   assert.ok(bounds.every(box=>Math.abs(box[0]-bounds[0][0])<=1&&Math.abs(box[1]-bounds[0][1])<=1&&box[2]>=0&&box[3]<=width+1),JSON.stringify(bounds));
   await buttons.nth(1).click();await quote.getByText(/160\.00/).waitFor();
   await buttons.nth(2).click();await page.waitForFunction(()=>!document.querySelector(".client-first-bill output")?.textContent?.includes("160.00"));
   assert.equal(await page.locator("[name=client_lifecycle]").inputValue(),"blocked");
   await buttons.nth(5).click();assert.equal(await page.locator("[name=billing_status]").inputValue(),"free");
   await page.screenshot({path:path.join(dir,"lifecycle-"+width+"-"+theme+"-"+lang+".png"),fullPage:true});
   await mount(true);await buttons.first().waitFor();
   assert.equal(await page.locator("[name=client_lifecycle]").inputValue(),"");
   assert.equal(await page.locator("[name=billing_status]").inputValue(),"personal");
   assert.equal(await page.locator(".client-lifecycle-options button[aria-pressed=true]").count(),0);
   assert.match(await page.locator(".client-lifecycle small[role=status]").innerText(),/personal/i);
   assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);
   await page.close();
  }
  console.log("PASS six lifecycle controls, Pending default, primary order/geometry, activation preview, saved Personal untouched, 1440/390/320 light/dark, no external requests.");
 }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1});
