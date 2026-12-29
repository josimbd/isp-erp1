const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),http=require("node:http");
const {build}=require("esbuild"),{chromium}=require("playwright");
const repo=path.join(__dirname,".."),out=path.join(repo,"artifacts/btrc-vat");
const denied=names=>names.map(name=>"export function "+name+"(){throw Error('Server operation forbidden in browser fixture')}").join("\n");
async function main(){
 fs.mkdirSync(out,{recursive:true});
 const bundle=await build({stdin:{resolveDir:repo,loader:"tsx",contents:`
import React from "react";import {createRoot} from "react-dom/client";import {createMemoryRouter,RouterProvider} from "react-router";
import Upstream from "./app/routes/btrc-upstream-report";
import Dis from "./app/routes/btrc-dis-report";
const options=new URLSearchParams(location.search),allowed=options.get("allowed")!=="no",dis=location.pathname.startsWith("/dis");
const month="2026-11",period={month,year:"2026",period:"monthly",from:"",to:""},theme=options.get("theme")||(location.pathname.endsWith("-dark")?"dark":"light");
window.submitted=[];
const raw={id:1,operator_type:"Fixture operator",operator_name:"Fixture provider",bandwidth_allocation:125,unit_price:2.5,bw_distribution_point:"Fixture POP",activation_date:"2026-09-01",from_date:"2026-11-01",to_date:"2026-11-30",buying_price:312.5,report_month:month,created_at:"2026-11-01",updated_at:"2026-11-01",editLocked:!allowed,vatConfig:allowed?{mode:"included",rateBps:1000,selection:"auto"}:null,displayUnit:2.5,displayBuying:312.5};
const records=(request)=>{const query=new URL(request.url).searchParams,basis=query.get("vat_basis")||"recorded",missing=(options.get("missing")==="yes"||location.pathname.includes("-missing-"))&&basis!=="recorded"&&basis!=="excluding";
 if(dis){const includingVat=basis==="including";return {month,period,selectedMonths:[month],months:[{report_month:month,subscriber_count:1}],rows:[{Sl:1,"Selling Price BDT (Including VAT)":missing?"":15.75,"Selling Price BDT (Excluding VAT)":15}],headers:["Sl",includingVat?"Selling Price BDT (Including VAT)":"Selling Price BDT (Excluding VAT)"],sessionCount:2,subscriberMonths:1,generatedAt:"2026-12-01",manualMonth:month,canExport:true,includingVat,canVatView:allowed,vatMissing:missing?1:0};}
 return {month,period,history:false,rows:[{...raw,displayUnit:basis==="excluding"?2.27:basis==="including"&&missing?null:2.5,displayBuying:basis==="excluding"?284.09:basis==="including"&&missing?null:312.5}],months:[],summary:{total:1,bandwidth:125,buying:missing?null:basis==="excluding"?284.09:312.5},defaults:{operator_type:"Fixture operator",operator_name:"Fixture provider",bw_distribution_point:"Fixture POP"},vatBasis:basis,vatMissing:missing?1:0,canVatView:allowed,canVatManage:allowed,canManage:true,canExport:true};
};
function Page(){return <div className="j-shell appearance-shell" data-workspace-surface="default" data-staff-typography="default" data-jupiter-brand="default" data-appearance-active="yes" data-theme={theme}><small>Local synthetic fixture · no production connection</small><div className="j-content">{dis?<Dis/>:<Upstream/>}</div></div>}
const router=createMemoryRouter([{path:location.pathname,Component:Page,loader:({request})=>records(request),action:async({request})=>{window.submitted.push(Object.fromEntries(await request.formData()));return {ok:true,message:"Fixture only"};}}],{initialEntries:[location.pathname+"?"+options]});
createRoot(document.getElementById("root")).render(<RouterProvider router={router}/>);`},write:false,bundle:true,platform:"browser",define:{"process.env.NODE_ENV":'"production"'},plugins:[{name:"local-only",setup(b){
 b.onResolve({filter:/auth\.server$|btrc-reporting\.server$|btrc-dis-monthly$|collector-telemetry\.server$|use-ui-language$/},args=>({path:args.path,namespace:"fixture"}));
 b.onLoad({filter:/.*/,namespace:"fixture"},args=>{
  if(args.path.endsWith("use-ui-language"))return {contents:`import {bn} from "./app/locales/bn";export const useUiLanguage=()=>({t:x=>new URLSearchParams(location.search).get("lang")==="bn"?(bn[x]||x):x});`,resolveDir:repo,loader:"js"};
  const names=args.path.endsWith("auth.server")?["getAdminSession","getStaffSession","hasPermission","isSameOrigin"]:args.path.endsWith("btrc-reporting.server")?["csvReport","brandedPdfReport","requireTenantReportAccess","readUpstreamDefaults"]:args.path.endsWith("btrc-dis-monthly")?["generateMonthlyBtrcDisReport"]:["readBtrcSnapshots"];
  return {contents:denied(names)+(args.path.endsWith("btrc-reporting.server")?"\nexport const reportHeaders={};":""),loader:"js"};
 });
 }}]});
 const css=["theme-tokens.css","jupiter-reference-ui.css","jupiter-brand.css","workspace-theme.css"].map(f=>fs.readFileSync(path.join(repo,"app/styles",f),"utf8")).join("\n");
 const server=http.createServer((req,res)=>{if(req.url==="/bundle.js"){res.setHeader("Content-Type","application/javascript");res.end(bundle.outputFiles[0].text);}else if(/^\/fonts\/appearance\/[a-z0-9-]+\.woff2$/.test(req.url)&&fs.existsSync(path.join(repo,"public",req.url))){res.setHeader("Content-Type","font/woff2");res.end(fs.readFileSync(path.join(repo,"public",req.url)));}else{res.setHeader("Content-Type","text/html");res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0}'+css+'</style><div id="root"></div><script src="/bundle.js"></script>');}});
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));const origin="http://127.0.0.1:"+server.address().port;
 let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  for(const width of [320,390,1440])for(const theme of ["light","dark"]){
   const page=await browser.newPage({viewport:{width,height:900}});await page.route("**/*",r=>r.request().url().startsWith(origin)?r.continue():r.abort());
   await page.goto(origin+"/?theme="+theme);await page.locator('select[name="vat_mode"]').waitFor();
   assert.equal(await page.locator('input[name="vat_rate"]').count(),0);
   await page.locator('select[name="vat_mode"]').selectOption("included");
   await page.locator('input[name="vat_rate"]').fill("10");
   await page.locator('input[name="bandwidth_allocation"]').first().fill("1.01");
   await page.locator('input[name="unit_price"]').first().fill("0.50");
   assert.equal(await page.locator('input[name="buying_price"]').first().inputValue(),"0.51");
   await page.locator('input[name="vat_confirmed"]').check();
   await page.locator('input[name="vat_rate"]').fill("11");
   assert.equal(await page.locator('input[name="vat_confirmed"]').isChecked(),false);
   await page.locator('input[name="activation_date"]').fill("2026-09-01");await page.locator('input[name="vat_confirmed"]').check();
   await page.getByRole("button",{name:"Save Record"}).click();
   await page.waitForFunction(()=>window.submitted.length===1);
   assert.equal((await page.evaluate(()=>window.submitted[0])).vat_confirmed,"1");
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
   await page.evaluate(()=>document.fonts.ready);await page.screenshot({path:path.join(out,"upstream-"+width+"-"+theme+".png"),fullPage:true});
   await page.locator('select[name="vat_basis"]').selectOption("excluding");await page.getByRole("button",{name:"View Report"}).click();
   await page.waitForFunction(()=>document.querySelector('a[href*="vat_basis=excluding"]'));
   assert.match(await page.locator('a[href*="vat_basis=excluding"]').first().getAttribute("href"),/report=upstream/);
   await page.goto(origin+"/?theme="+theme+"&allowed=no");
   await page.getByRole("heading",{name:"Add Upstream Record"}).waitFor();
   assert.equal(await page.locator('select[name="vat_mode"],select[name="vat_basis"]').count(),0);
   await page.goto(origin+"/dis-missing-"+theme);await page.locator('select[name="vat_basis"]').waitFor();
   await page.locator('select[name="vat_basis"]').selectOption("including");await page.getByRole("button",{name:"View Report"}).click();
   await page.getByText("stored prices lack certified VAT evidence; no partial export.",{exact:false}).waitFor();
   assert.equal(await page.locator('a[href*="format=csv"]').count(),0);
   await page.goto(origin+"/dis-"+theme+"?vat_basis=including");await page.getByText("Selling Price BDT (Including VAT)",{exact:true}).waitFor();
   await page.evaluate(()=>document.fonts.ready);await page.screenshot({path:path.join(out,"dis-"+width+"-"+theme+".png"),fullPage:true});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
   await page.close();console.log("PASS BTRC VAT actual React "+width+"px "+theme+": confirmation reset, exact preview, permission OFF, alternate export and unknown DIS denial");
  }
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
