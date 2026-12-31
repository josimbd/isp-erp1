import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import {createRequire} from "node:module";
import {build} from "vite";
import ts from "typescript";

const require=createRequire(import.meta.url);
const {chromium}=require("playwright"),repo=process.cwd();
const actualRoute="app/routes/inventory-pos.tsx",adapter="app/components/InventoryLabelScanner.tsx";
const moduleEntry="src/modules/inventory-pos/InventoryLabelCapture.tsx";
const input=ts.createSourceFile(actualRoute,fs.readFileSync(actualRoute,"utf8"),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const native=new Set(["../components/InventoryLabelScanner","../lib/device-barcode","../components/expired-portal.css"]);
const stubs=new Map();
for(const node of input.statements){
 if(!ts.isImportDeclaration(node)||!ts.isStringLiteral(node.moduleSpecifier))continue;
 const spec=node.moduleSpecifier.text,clause=node.importClause;
 if(!spec.startsWith("../")||native.has(spec)||!clause||clause.isTypeOnly)continue;
 const names=clause.namedBindings&&ts.isNamedImports(clause.namedBindings)?clause.namedBindings.elements.filter(n=>!n.isTypeOnly).map(n=>(n.propertyName??n.name).text):[];
 stubs.set(spec,names);
}
// The current native POS mutation has a dynamic server-only commercial gate.
 // The browser fixture must not invoke it or pretend an entitlement succeeds.
stubs.set("../lib/joslink-commercial-provisioning.server",["requireJoslinkProvisioning"]);
const fixtureStubs={
 name:"isolated-native-pos-view-fixture",enforce:"pre",
 resolveId(source,importer){
  if(importer?.endsWith("/"+actualRoute)&&stubs.has(source))return "\0pos-fixture:"+source;
  if(importer?.endsWith("/"+adapter)&&source==="../lib/use-ui-language")return "\0language-fixture";
 },
 load(id){
  if(id==="\0language-fixture")return 'export const useUiLanguage=()=>({language:"en"});';
  if(id.startsWith("\0pos-fixture:"))return stubs.get(id.slice("\0pos-fixture:".length)).map(n=>'export function '+n+'(){throw Error("Server dependency is not permitted in the POS browser fixture")}').join("\n");
 }
};

const entry=`
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import {createMemoryRouter,RouterProvider} from "react-router";
import {InventoryPosView} from "./app/routes/inventory-pos";
const d={items:[{id:1,name:"Fixture router",sku:"FIXTURE",category:"Router",unit:"piece"}],visualItems:[{id:1,selling_minor:1000}],lines:[],docs:[],branches:[{id:1,name:"Fixture branch"}],warranties:[],submitRef:"fixture",ready:false,selected:null,initialClient:null,businessName:"Fixture POS"};
function Page(){
 const [enabled,setEnabled]=useState(false),[sibling,setSibling]=useState(0);
 const policy={flags:{inventory:true,pos:true,walkIn:true,cameraScan:enabled,photoAutofill:enabled,serialTracking:true},categories:[]};
 return <><button onClick={()=>setEnabled(v=>!v)}>Fixture scanner setting</button><button onClick={()=>setSibling(n=>n+1)}>Sibling navigation {sibling}</button><InventoryPosView d={d} workspacePolicy={policy}/></>;
}
const router=createMemoryRouter([{path:"/inventory/pos",Component:Page}],{initialEntries:["/inventory/pos"]});
createRoot(document.getElementById("root")).render(<RouterProvider router={router}/>);
`;
function copy(root,file){
 const target=path.join(root,file);fs.mkdirSync(path.dirname(target),{recursive:true});
 fs.copyFileSync(path.join(repo,file),target);
}
const roots=[];
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.CHROMIUM_EXECUTABLE_PATH||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
try{
 for(const mode of ["present","absent","fault"]){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"inventory-module-isolation-"));roots.push(root);
  for(const file of [actualRoute,adapter,"app/lib/inventory-label-contract.ts","app/lib/device-barcode.ts","app/components/expired-portal.css"])copy(root,file);
  fs.symlinkSync(path.join(repo,"node_modules"),path.join(root,"node_modules"),"dir");
  if(mode==="present"){
   copy(root,moduleEntry);copy(root,"src/modules/inventory-pos/label-decoder.client.ts");
  }else if(mode==="fault"){
   const target=path.join(root,moduleEntry);fs.mkdirSync(path.dirname(target),{recursive:true});
   fs.writeFileSync(target,'export default function Capture(){throw Error("Synthetic isolated render failure")}');
  }
  fs.writeFileSync(path.join(root,"index.html"),'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/entry.tsx"></script>');
  fs.writeFileSync(path.join(root,"entry.tsx"),entry);
  await build({root,configFile:false,logLevel:"error",esbuild:{jsx:"automatic"},plugins:[fixtureStubs],build:{manifest:true,minify:false,rollupOptions:{external:["@zxing/library","tesseract.js"]}}});
  const manifest=JSON.parse(fs.readFileSync(path.join(root,"dist/.vite/manifest.json"),"utf8"));
  const chunks=Object.entries(manifest).filter(([key])=>key.includes("InventoryLabelCapture"));
  assert.equal(chunks.length,mode==="absent"?0:1,mode+" optional module compile");
  const dist=path.join(root,"dist"),files=[];
  const server=http.createServer((req,res)=>{
   const url=new URL(req.url,"http://fixture.invalid");
   const name=url.pathname==="/inventory/pos"||url.pathname==="/"?"/index.html":url.pathname;
   const resolved=path.resolve(dist,"."+name);if(!resolved.startsWith(dist+"/")||!fs.existsSync(resolved)){res.writeHead(404).end();return;}
   const ext=path.extname(resolved);files.push(url.pathname);
   res.setHeader("Content-Type",ext===".js"?"application/javascript":ext===".css"?"text/css":"text/html");
   res.end(fs.readFileSync(resolved));
  });
  await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
  const origin="http://127.0.0.1:"+server.address().port,page=await browser.newPage({viewport:{width:390,height:850}});
  try{
   page.on("pageerror",error=>console.error("POS fixture error",error.message));
   await page.route("**/*",r=>{assert.equal(new URL(r.request().url()).origin,origin,"No provider requests");return r.continue()});
   await page.addInitScript(()=>{
    window.fixtureCameraRequests=0;
    Object.defineProperty(navigator,"mediaDevices",{value:{getUserMedia:async()=>{window.fixtureCameraRequests++;throw new DOMException("Synthetic permission denied","NotAllowedError")}}});
    Object.defineProperty(window,"BarcodeDetector",{value:class{async detect(){return []}}});
   });
   await page.goto(origin+"/inventory/pos");
   const search=page.getByRole("searchbox",{name:"Find product"});
   await search.waitFor();await search.fill("Fixture");
   const qty=page.locator('input[name="qty"]').first();await qty.fill("2");
   assert.equal(await page.getByRole("button",{name:"Scan QR / Barcode"}).count(),0,"OFF hides scanner DOM");
   assert.equal(files.some(f=>f.includes("InventoryLabelCapture")),false,"OFF fetches no optional module");
   await page.getByRole("button",{name:"Fixture scanner setting"}).click();
   const open=page.getByRole("button",{name:"Scan QR / Barcode"}).first();
   await open.waitFor();assert.equal(files.some(f=>f.includes("InventoryLabelCapture")),false,"Enabling alone does not fetch optional module");
   await open.click();
   if(mode==="present"){
    const start=page.getByRole("button",{name:"Start scan"});
    await start.waitFor();assert.equal(await page.evaluate(()=>window.fixtureCameraRequests),0,"Open does not request camera");
    await start.click();await page.getByText("Could not start the camera.",{exact:false}).waitFor();
    assert.equal(await page.evaluate(()=>window.fixtureCameraRequests),1,"Only mocked explicit user action");
    assert.ok(files.some(f=>f.includes("InventoryLabelCapture")),"Present module is genuinely loaded only on open");
   }else{
    await page.getByText("Scanner temporarily unavailable. Enter the code manually.").waitFor();
    assert.equal(await page.evaluate(()=>window.fixtureCameraRequests),0,"Unavailable module never requests camera");
   }
   assert.equal(await search.inputValue(),"Fixture");assert.equal(await qty.inputValue(),"2");
   await page.getByRole("button",{name:"Sibling navigation 0"}).click();
   assert.ok(await page.getByRole("button",{name:"Sibling navigation 1"}).isVisible(),"Sibling remains usable");
   await page.getByRole("button",{name:"Close scanner"}).click();
   await page.getByRole("button",{name:"Fixture scanner setting"}).click();
   assert.equal(await open.count(),0,"OFF removes scanner after use");
   assert.equal(await search.inputValue(),"Fixture");assert.equal(await qty.inputValue(),"2");
   console.log("PASS actual native POS view with "+mode+" scanner module: bounded lazy load, OFF, manual draft, sibling and failure isolation");
  }finally{await page.close();await new Promise(ok=>server.close(ok));}
 }
}finally{await browser.close();for(const root of roots)fs.rmSync(root,{recursive:true,force:true});}
