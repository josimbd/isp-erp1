import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {createServer} from "node:http";
import {build} from "esbuild";
const source=`
import React from "react";import {createRoot} from "react-dom/client";
import {createMemoryRouter,RouterProvider,Outlet,useLoaderData} from "react-router";
import {SystemHubWorkspace} from "./app/components/SystemHubWorkspace.tsx";
const params=new URLSearchParams(location.search),variant=params.get("variant"),enabled=variant==="enabled",locked=variant==="locked";
localStorage.setItem("jupiter-ui-language","en");
const state={enabled:true,installations:[],plans:[],events:[]};let calls=0;
const nativeFetch=window.fetch;
window.fetch=async(url,init={})=>{
 if(String(url).includes("dedicated-fleet")){
  calls++;if(init.method==="POST"){const data=JSON.parse(init.body);if(data.op==="register")state.installations=[{id:"fixture-id",company:data.company,domain:data.domain,accountId:data.accountId,zoneId:data.zoneId,consentRef:data.consentRef,expiresOn:data.expiresOn,moduleLimits:data.moduleLimits,autoUpdate:false,credential:"UNVERIFIED",license:"UNVERIFIED",version:null,state:"HOLD_NOT_PROVISIONED"}];if(data.op==="preview")state.plans=[{id:"fixture-plan",installId:data.installId,sourceSha:data.sourceSha,sourceTree:data.sourceTree,manifestSha256:data.manifestSha256,digest:"d".repeat(64),status:"PREVIEW_HOLD"}];if(data.op==="approve")state.plans[0].status="APPROVED_HOLD";}
  return new Response(JSON.stringify(state),{status:200,headers:{"Content-Type":"application/json"}});
 }
 if(String(url).includes("commercial-lifecycle"))return new Response(JSON.stringify({enabled:false,installed:false}),{status:200});
 return nativeFetch(url,init);
};
const Root=()=>React.createElement("div",{className:"j-shell appearance-shell","data-jupiter-brand":"true","data-theme":"light"},React.createElement(Outlet));
const Page=()=>React.createElement(SystemHubWorkspace,{data:useLoaderData()});
const router=createMemoryRouter([{id:"root",path:"/",loader:()=>({platformOwner:variant!=="tenant",hiddenMenuPaths:[]}),Component:Root,children:[{index:true,loader:()=>({fleetEnabled:enabled||variant==="tenant",status:{ready:true,pinConfigured:true,passkeyReady:true,unlocked:!locked,expiresAt:locked?null:Date.now()+600000},section:"overview",projection:{section:"overview",metrics:[]}}),Component:Page}]}]);
createRoot(document.getElementById("root")).render(React.createElement(RouterProvider,{router}));
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function run(){
 for(let i=0;i<20&&!document.querySelector(".system-hub");i++)await wait(30);
 await wait(250);
 const section=document.querySelector(".fleet-workspace");
 if(!enabled){if(section||calls!==0)throw Error("Fleet visible to locked/OFF/tenant");return;}
 if(!section||!section.textContent.includes("No cloud resources or deployments"))throw Error("HOLD not visible");
 const form=section.querySelector("form");
 const set=(name,value)=>{form.elements.namedItem(name).value=value;};
 set("company","Fixture");set("domain","isp.example.invalid");set("accountId","a".repeat(32));set("zoneId","b".repeat(32));set("consentRef","case");set("expiresOn","2099-01-01");set("token","synthetic-only-not-a-real-key");set("pin","31415926");form.elements.namedItem("consentConfirmed").checked=true;
 form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));await wait(500);
 if(form.elements.namedItem("token").value||form.elements.namedItem("pin").value)throw Error("Credential retained in input");
 if(!document.querySelector(".fleet-cards")?.textContent.includes("HOLD_NOT_PROVISIONED")||document.body.textContent.includes("synthetic-only-not-a-real-key"))throw Error("Registration projection unsafe");
 const preview=section.querySelector("input[name=sourceSha]").closest("form"), select=preview.querySelector("select");
 select.value="fixture-id";select.dispatchEvent(new Event("change",{bubbles:true}));await wait(30);
 for(const [name,value] of Object.entries({sourceSha:"a".repeat(40),sourceTree:"b".repeat(40),manifestSha256:"c".repeat(64),pin:"31415926"}))preview.elements.namedItem(name).value=value;
 preview.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));await wait(400);
 const approve=Array.from(section.querySelectorAll("form")).find(f=>f.elements.namedItem("confirm"));
 if(!approve||!section.textContent.includes("PREVIEW_HOLD")||!section.textContent.includes("Planned names only"))throw Error("Immutable plan preview missing");
 approve.elements.namedItem("pin").value="31415926";approve.elements.namedItem("confirm").checked=true;
 approve.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));await wait(400);
 if(!section.textContent.includes("APPROVED_HOLD"))throw Error("Approved HOLD missing");
 if(document.documentElement.scrollWidth>innerWidth+1)throw Error("Horizontal overflow");
}
run().then(()=>document.body.setAttribute("data-test","PASS")).catch(e=>document.body.setAttribute("data-test","FAIL:"+e.message));
`;
const js=(await build({stdin:{contents:source,resolveDir:process.cwd(),loader:"tsx"},bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic"})).outputFiles[0].text;
const css=["theme-tokens.css","jupiter-brand.css","workspace-theme.css","system-hub.css","commercial-lifecycle.css","dedicated-fleet.css"].map(n=>readFileSync("app/styles/"+n,"utf8")).join("\n");
const html='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'\n*{box-sizing:border-box}body{margin:0;font-size:14px}input,select,button{font:inherit}</style><div id="root"></div><script src="/fixture.js"></script>';
const server=createServer((req,res)=>{if(req.url==="/fixture.js"){res.writeHead(200,{"Content-Type":"application/javascript"});return res.end(js);}res.writeHead(200,{"Content-Type":"text/html"});res.end(html);});
await new Promise(r=>server.listen(0,"127.0.0.1",r));const origin="http://127.0.0.1:"+server.address().port;
const {chromium}=createRequire(import.meta.url)("playwright");
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH??"/tmp/chromium",args:["--no-sandbox","--disable-dev-shm-usage"]});
try{
 for(const [variant,width,height] of [["locked",390,844],["off",390,844],["tenant",390,844],["enabled",1440,900],["enabled",390,844]]){
  const page=await browser.newPage({viewport:{width,height}});
  await page.goto(origin+"/?variant="+variant);
  await page.waitForFunction(()=>document.body.hasAttribute("data-test"));
  const status=await page.locator("body").getAttribute("data-test");assert.equal(status,"PASS",variant+" "+width+" "+status);console.log("PASS "+variant+" "+width+"px");
  await page.close();
 }
}finally{await browser.close();await new Promise(r=>server.close(r));}
