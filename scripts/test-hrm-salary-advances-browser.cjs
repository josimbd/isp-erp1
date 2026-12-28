const assert=require("node:assert/strict");
const http=require("node:http");
const fs=require("node:fs");
const path=require("node:path");
const {chromium}=require("playwright");
const {build}=require("esbuild");
const {randomUUID}=require("node:crypto");
const repo=path.resolve(__dirname,".."),id=randomUUID();
async function main(){
 const bundle=await build({stdin:{contents:`
  import React from "react";import{createRoot} from "react-dom/client";
  import{StaffSalaryAdvancePanel} from "./app/components/StaffSalaryAdvancePanel";
  import{UnifiedAppShell} from "./app/components/ThemeAppearanceProvider";
  const mode=new URLSearchParams(location.search).get("theme")==="dark"?"dark":"light";
  createRoot(document.getElementById("root")).render(<UnifiedAppShell className="salary-advance-preview" data-theme={mode} data-workspace-surface="default" data-jupiter-brand="default" mode={mode}><StaffSalaryAdvancePanel/></UnifiedAppShell>);
 `,resolveDir:repo,loader:"tsx"},bundle:true,platform:"browser",write:false,outdir:"out",plugins:[{name:"synthetic-language",setup(plugin){plugin.onResolve({filter:/use-ui-language$/},()=>({path:"locale",namespace:"fixture"}));plugin.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:'export const useUiLanguage=()=>({language:"en",t:v=>v});'}));}}]});
 const css=["theme-tokens.css","workspace-theme.css","jupiter-brand.css"].map(f=>fs.readFileSync(path.join(repo,"app/styles",f),"utf8")).join("\n");
 const panelCss=bundle.outputFiles.find(f=>f.path.endsWith(".css"))?.text||"";
 const script=bundle.outputFiles.find(f=>f.path.endsWith(".js"));
 const server=http.createServer((req,res)=>{if(req.url==="/app.js"){res.setHeader("Content-Type","application/javascript");res.end(script.text)}else{res.setHeader("Content-Type","text/html");res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>'+css+panelCss+'\n*{box-sizing:border-box}body{margin:0;padding:8px;font:14px system-ui;background:var(--bg-app)}</style><div id="root"></div><script src="/app.js"></script>');}});
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const origin="http://127.0.0.1:"+server.address().port;let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  for(const [width,theme] of [[1440,"light"],[320,"dark"]]){
   const page=await browser.newPage({viewport:{width,height:860}}),errors=[];page.on("pageerror",e=>errors.push(e.message));
   let enabled=false,reviewer=false,created=false,disbursed=false,repaid=0;const sent=[];
   const row=()=>({id,staff_id:5,staff_name:"Fixture Employee",amount_minor:100000,state:reviewer||disbursed?"approved":"pending",reason:"Fixture reason",created_by:2,created_at:"2026-12-28 08:00:00",reviewed_by:reviewer||disbursed?3:null,reviewed_at:null,review_note:null,disbursed:disbursed?1:0,repaid_minor:repaid});
   await page.route("**/*",async route=>{
    const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort();
    if(url.pathname!=="/api/hrm/payroll-advances")return route.continue();
    if(!enabled)return route.fulfill({status:404,json:{success:false,error:"Feature unavailable."}});
    if(req.method()==="POST"){
     const body=req.postDataJSON();sent.push(body);
     if(body.operation==="create"){assert.match(body.id,/^[a-f0-9-]{36}$/);assert.equal(body.amount_minor,100000);assert.equal(body.staff_id,5);created=true;}
     if(body.operation==="approve")reviewer=true;
     if(body.operation==="disbursement"){assert.match(body.receipt_id,/^[a-f0-9-]{36}$/);assert.equal(body.amount_minor,100000);disbursed=true;}
     if(body.operation==="repayment"){assert.equal(body.amount_minor,25000);repaid=25000;}
     return route.fulfill({json:{success:true}});
    }
    const data={success:true,actor_id:reviewer?4:2,staff:[{id:5,name:"Fixture Employee"}],advances:created?[row()]:[],receipts:disbursed?[{id:randomUUID(),advance_id:id,kind:"disbursement",amount_minor:100000,payment_method:"cash",payment_reference:"fixture-ref",payment_date:"2026-12-28",recorded_by:4}]:[],canCreate:true,canApprove:true,canRecord:true};
    return route.fulfill({json:data});
   });
   await Promise.all([page.waitForResponse(r=>r.url().includes("/api/hrm/payroll-advances")),page.goto(origin+"/?theme="+theme)]);
   assert.equal(await page.locator('[aria-label="Salary advance ledger"]').count(),0,"OFF hides every field and heading");
   enabled=true;await page.reload();await page.getByRole("heading",{name:"Salary advance ledger"}).waitFor();
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,"panel must fit viewport");
   await page.getByLabel("Employee",{exact:true}).selectOption("5");await page.getByLabel("Advance amount",{exact:true}).fill("1000.00");await page.getByLabel("Reason",{exact:true}).fill("Fixture reason");
   await page.getByRole("button",{name:"Request advance"}).click();await page.getByText("Record saved.").waitFor();await page.getByText("Fixture Employee",{exact:true}).last().waitFor();
   assert.equal(await page.getByRole("button",{name:"Approve",exact:true}).count(),0,"own request cannot be approved");
   reviewer=true;await page.reload();await page.getByRole("button",{name:"Record disbursement"}).click();
   await page.getByLabel("Payment Reference").fill("fixture-ref");page.once("dialog",dialog=>dialog.accept());await page.getByRole("button",{name:"Save",exact:true}).click();await page.getByRole("button",{name:"Record repayment"}).waitFor();
   await page.getByRole("button",{name:"Record repayment"}).click();await page.getByLabel("Repayment amount").fill("250.00");await page.getByLabel("Payment Reference").fill("fixture-repay");page.once("dialog",d=>d.accept());await page.getByRole("button",{name:"Save",exact:true}).click();await page.getByText("৳ 750.00",{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,"table scroll stays inside page");
   const cardColor=await page.locator(".hrm-advance-ledger").evaluate(el=>getComputedStyle(el).backgroundColor);
   if(theme==="dark")assert.ok(cardColor!=="rgb(255, 255, 255)"&&cardColor!=="rgba(0, 0, 0, 0)","dark card uses actual ERP tokens");
   if(width===320)assert.equal(await page.locator(".hrm-advance-table tbody tr").evaluate(el=>getComputedStyle(el).display),"grid");
   assert.deepEqual(sent.map(s=>s.operation),["create","disbursement","repayment"]);assert.deepEqual(errors,[]);
   fs.mkdirSync(path.join(repo,"artifacts/salary-advance"),{recursive:true});
   await page.screenshot({path:path.join(repo,"artifacts/salary-advance",width+"-"+theme+".png"),fullPage:true});
   await page.close();
  }
  console.log("PASS actual SalaryAdvancePanel browser, hidden OFF and authorized evidence forms, no self approval, repayment display and responsive 1440 light/320 dark (synthetic HTTP only).");
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1});
