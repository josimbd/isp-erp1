const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),http=require("node:http");
const {build}=require("esbuild"),{chromium}=require("playwright");
const repo=path.resolve(__dirname,"..");
async function run(){
 const bundle=await build({stdin:{resolveDir:repo,loader:"tsx",contents:`
import React from "react";import {createRoot} from "react-dom/client";
import {UnifiedAppShell} from "./app/components/ThemeAppearanceProvider";
import {DEFAULT_APPEARANCE_CONFIG} from "./app/lib/erp-appearance";
import Events from "./app/routes/hrm-events";import Locations from "./app/routes/hrm-attendance-locations";import Reports from "./app/routes/reports";
const q=new URLSearchParams(location.search),theme=q.get("theme")==="dark"?"dark":"light",custom=q.get("custom")==="yes";
localStorage.setItem("jupiter-ui-language",q.get("lang")==="bn"?"bn":"en");
const View=({events:Events,locations:Locations,reports:Reports})[q.get("view")]||Events;
createRoot(document.getElementById("root")).render(<UnifiedAppShell appearance={DEFAULT_APPEARANCE_CONFIG} mode={theme} data-theme={theme} className="j-shell" data-workspace-surface={custom?"custom":"default"} data-jupiter-brand={custom?"tenant":"default"} studioStyle={custom?{"--bg-surface":"#e3f4ed","--color-text-main":"#173625","--surface-border":"#5d8a71"}:undefined}><section className="j-main"><main className="j-content">{q.get("view")==="protected"?<div id="protected" style={{maxWidth:640,margin:"0 auto"}}>Protected compact page</div>:<View/>}</main></section></UnifiedAppShell>);`},bundle:true,write:false,platform:"browser",define:{"process.env.NODE_ENV":'"production"'}});
 const rootCss=fs.readFileSync(path.join(repo,"app/root.tsx"),"utf8").match(/\.j-content\{padding:20px 24px;max-width:1600px;[^}]+\}/)[0];
 const css=["theme-tokens.css","jupiter-reference-ui.css","reference-workspaces.css","jupiter-brand.css","erp-responsive.css","global-layout-margins.css","workspace-theme.css"].map(f=>fs.readFileSync(path.join(repo,"app/styles",f),"utf8")).join("\n")+rootCss;
 const data={success:true,events:[],locations:[],branches:[],rows:[],canManage:true,month:"2026-12",note:"Fixture only"};
 const server=http.createServer((req,res)=>{
  if(req.url==="/bundle.js"){res.setHeader("Content-Type","application/javascript");res.end(bundle.outputFiles[0].text)}
  else if(req.url.startsWith("/api/")){assert.equal(req.method,"GET");res.setHeader("Content-Type","application/json");res.end(JSON.stringify(data))}
  else if(/^\/fonts\/appearance\/[a-z0-9-]+\.woff2$/.test(req.url)&&fs.existsSync(path.join(repo,"public",req.url))){res.setHeader("Content-Type","font/woff2");res.end(fs.readFileSync(path.join(repo,"public",req.url)))}
  else {res.setHeader("Content-Type","text/html");res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0}'+css+'</style><div id="root"></div><script src="/bundle.js"></script>')}
 });
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));const origin="http://127.0.0.1:"+server.address().port;
 let browser;const out=process.env.ERP_BROWSER_EVIDENCE_DIR;
 try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  for(const view of ["events","locations","reports"])for(const width of [390,1920])for(const [theme,lang] of [["light","en"],["dark","bn"]]){
   const page=await browser.newPage({viewport:{width,height:900}});const errors=[];page.on("pageerror",e=>errors.push(e.message));await page.route("**/*",r=>r.request().url().startsWith(origin)?r.continue():r.abort());
   await page.goto(origin+"/?view="+view+"&theme="+theme+"&lang="+lang);
   const pageRoot=page.locator(".erp-fluid-workspace");await pageRoot.waitFor();await page.waitForLoadState("networkidle");
   const values=await pageRoot.evaluate(el=>{const parent=el.closest(".j-content"),p=parent.getBoundingClientRect(),r=el.getBoundingClientRect(),s=getComputedStyle(parent),card=el.querySelector("section"),ref=document.createElement("i");ref.style.background="var(--bg-surface,var(--jos-paper))";el.append(ref);const expected=getComputedStyle(ref).backgroundColor;ref.remove();return{width:r.width,available:p.width-parseFloat(s.paddingLeft)-parseFloat(s.paddingRight),overflow:document.documentElement.scrollWidth-innerWidth,max:getComputedStyle(el).maxWidth,outerMax:s.maxWidth,card:card?getComputedStyle(card).backgroundColor:null,expected};});
   assert.ok(Math.abs(values.width-values.available)<2,JSON.stringify(values));assert.equal(values.max,"none");assert.equal(values.outerMax,"none");assert.ok(values.overflow<=1,view+" "+width+" "+theme+" overflow "+JSON.stringify(values));
   if(view!=="reports")assert.equal(values.card,values.expected,"card follows appearance surface");
   if(theme==="dark"&&view==="events"){const day=pageRoot.locator("div[style*='min-height: 77px']").filter({has:page.locator("strong")}).first();const bg=await day.evaluate(el=>getComputedStyle(el).backgroundColor);assert.notEqual(bg,"rgb(247, 250, 252)");}
   const accent=await pageRoot.locator("h1").first().evaluate(el=>getComputedStyle(el,"::before").backgroundImage);assert.match(accent,/rgb\(0, 152, 210\)/);assert.match(accent,/rgb\(140, 37, 142\)/);
   if(view==="locations"){const action=pageRoot.locator("button[style*='--workspace-action-bg']").last();const paint=await action.evaluate(el=>({color:getComputedStyle(el).color,background:getComputedStyle(el).backgroundImage}));assert.equal(paint.color,"rgb(255, 255, 255)","default primary foreground on brand action");assert.match(paint.background,/rgb\(0, 109, 151\)/);assert.match(paint.background,/rgb\(140, 37, 142\)/);}
   if(view==="reports"){const selected=pageRoot.locator("button[aria-pressed=true]");assert.equal(await selected.count(),1);assert.match(await selected.evaluate(el=>getComputedStyle(el,"::before").backgroundImage),/rgb\(140, 37, 142\)/);
    const idle=pageRoot.locator("button[data-workspace-tab][aria-pressed=false]:not(:disabled)").first();
    assert.notEqual(await selected.evaluate(el=>getComputedStyle(el).backgroundColor),await idle.evaluate(el=>getComputedStyle(el).backgroundColor),"selected brand tint differs from idle card");
    await idle.hover();assert.equal(await idle.evaluate(el=>getComputedStyle(el).borderTopColor),"rgb(0, 152, 210)");await page.mouse.move(0,0);
   }
   assert.deepEqual(errors,[]);
   if(out){fs.mkdirSync(out,{recursive:true});await pageRoot.screenshot({path:path.join(out,"staff-fluid-"+view+"-"+width+"-"+theme+".png")});}
   await page.close();console.log("PASS staff workspace "+view+" "+width+" "+theme+" "+lang);
  }
  const custom=await browser.newPage({viewport:{width:1920,height:900}});await custom.route("**/*",r=>r.request().url().startsWith(origin)?r.continue():r.abort());await custom.goto(origin+"/?view=locations&custom=yes");await custom.locator(".erp-fluid-workspace section").first().waitFor();
  assert.equal(await custom.locator(".erp-fluid-workspace section").first().evaluate(el=>getComputedStyle(el).backgroundColor),"rgb(227, 244, 237)");assert.equal(await custom.locator(".erp-fluid-workspace section").first().evaluate(el=>getComputedStyle(el).borderTopColor),"rgb(93, 138, 113)");await custom.goto(origin+"/?view=protected");await custom.locator("#protected").waitFor();assert.equal(await custom.locator("#protected").evaluate(el=>getComputedStyle(el).maxWidth),"640px");assert.notEqual(await custom.locator(".j-content").evaluate(el=>getComputedStyle(el).maxWidth),"none");await custom.close();console.log("PASS custom tenant surfaces and untouched compact page");
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
}
module.exports=run;if(require.main===module)run().catch(error=>{console.error(error);process.exitCode=1});
