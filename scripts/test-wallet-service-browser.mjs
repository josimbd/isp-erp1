import assert from "node:assert/strict";
import {createServer} from "node:http";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {mkdirSync,lstatSync,realpathSync,writeFileSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {build} from "esbuild";
const {chromium}=process.env.PLAYWRIGHT_MODULE_PATH?await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href):createRequire(import.meta.url)("playwright");
const evidence="artifacts/client-roster",manifestPath="artifacts/client-roster-sha256.txt";
assert.equal(process.env.ERP_BROWSER_EVIDENCE_DIR||evidence,evidence);
assert.equal(process.env.ERP_BROWSER_EVIDENCE_MANIFEST||manifestPath,manifestPath);
mkdirSync(evidence,{recursive:true});
assert.ok(!lstatSync("artifacts").isSymbolicLink()&&!lstatSync(evidence).isSymbolicLink());
assert.equal(realpathSync(evidence),join(realpathSync("."),evidence));
const metrics={captures:[],failures:[]};
const source=`
import React from "react";import {createRoot} from "react-dom/client";
import {createMemoryRouter,RouterProvider,useLoaderData} from "react-router";
import {ServiceAutoDebit} from "./app/routes/reseller-wallets.tsx";
const q=new URLSearchParams(location.search),manager=q.get("role")==="manager",enabled=q.get("on")==="1";
document.body.dataset.theme=q.get("theme")??"light";
const wallet={id:1,scope:"pop:1",enabled:1,mode:"postpaid",rate_bps:0,credit_limit_minor:20000,credit_expires_ms:null,balance:12345,available_minor:32345,revision:1};
const Page=()=>React.createElement("div",{className:"j-shell appearance-shell","data-jupiter-brand":"true","data-theme":q.get("theme")??"light","data-workspace-surface":"default"},React.createElement("main",{className:"support-workspace"},React.createElement(ServiceAutoDebit,{w:wallet,manage:manager,policy:enabled?{wallet_id:1,enabled:1,revision:1,buy_mode:"percent",buy_value:2500}:undefined})));
const router=createMemoryRouter([{path:"/",Component:Page,action:async({request})=>{window.saved=Object.fromEntries(await request.formData());return {ok:true}}}]);
createRoot(document.getElementById("root")).render(React.createElement(RouterProvider,{router}));
`;
const out=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:"tsx"},bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",loader:{".css":"empty"},external:["cloudflare:sockets","node:*"]});
const js=out.outputFiles[0].text,css=["app/styles/theme-tokens.css","app/styles/jupiter-brand.css","app/styles/workspace-theme.css","app/components/expired-portal.css"].map(p=>readFileSync(p,"utf8")).join("\n");
const html='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'\n*{box-sizing:border-box}body{margin:0;font:14px sans-serif}.j-shell{background:var(--bg-app);color:var(--color-text-main);min-height:100vh}main{padding:12px}button,input,select{font:inherit}</style><div id="root"></div><script src="/fixture.js"></script>';
const server=createServer((req,res)=>{if(req.url==="/fixture.js"){res.writeHead(200,{"Content-Type":"application/javascript"});return res.end(js);}res.writeHead(200,{"Content-Type":"text/html"});res.end(html);});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:["--no-sandbox","--disable-dev-shm-usage"]});
const canvases=new Map();
try{
 for(const width of [390,1440])for(const theme of ["light","dark"]){
  const page=await browser.newPage({viewport:{width,height:900}});
  const base="http://127.0.0.1:"+server.address().port,screenshot=`wallet-${width}-${theme}.png`;
  const errors=[];
  try{
  page.on("pageerror",error=>errors.push(error.message));
  await page.route("**/*",route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  await page.goto(base+"/?role=manager&theme="+theme);
  await page.getByLabel("Automatic service debit").waitFor();
  const canvas=await page.locator(".j-shell").evaluate(el=>getComputedStyle(el).getPropertyValue("--ws-canvas").trim());assert.ok(canvas);canvases.set(theme,canvas);
  assert.equal(await page.getByLabel("Buy price").count(),0);
  await page.getByLabel("Automatic service debit").selectOption("1");
  await page.getByLabel("Buy price").selectOption("fixed");
  await page.getByLabel("Buy amount (BDT)").fill("125.50");
  await page.getByRole("button",{name:"Save service debit"}).click();
  await page.waitForFunction(()=>window.saved?.buy_value==="125.50");
  assert.equal(await page.evaluate(()=>window.saved.buy_mode),"fixed");
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
  await page.screenshot({path:join(evidence,screenshot)});
  await page.goto(base+"/?role=staff&on=1&theme="+theme);
  await page.getByText("25.00% of package sell",{exact:false}).waitFor();
  assert.equal(await page.getByRole("button",{name:"Save service debit"}).count(),0);
  await page.goto(base+"/?role=staff&theme="+theme);
  await page.locator("main").waitFor();
  assert.equal((await page.locator("main").innerText()).trim(),"");
  assert.deepEqual(errors,[]);
  metrics.captures.push({width,theme,screenshot,status:"pass",fixedRateSaved:true,scopedReadOnly:true,offHidden:true});
  console.log("PASS rendered native buy price settings and scoped OFF projection "+width+"px "+theme);
  }catch(error){metrics.failures.push({width,theme,message:String(error.message).slice(0,200)});await page.screenshot({path:join(evidence,`wallet-${width}-${theme}-failed.png`)}).catch(()=>{});throw error;}
  finally{await page.close();}
 }
 assert.notEqual(canvases.get("light"),canvases.get("dark"));
}finally{await browser.close();await new Promise(r=>server.close(r));writeFileSync(join(evidence,"wallet-metrics.json"),JSON.stringify(metrics,null,2)+"\n");}
