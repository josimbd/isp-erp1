import assert from "node:assert/strict";
import fs from "node:fs";
import { build } from "esbuild";
import { chromium } from "playwright";

const {outputFiles}=await build({stdin:{loader:"tsx",resolveDir:process.cwd(),contents:`
 import React from "react";
 import {createRoot} from "react-dom/client";
 import {createMemoryRouter,RouterProvider} from "react-router";
 import CollectorHosts from "./app/components/CollectorHosts";
 import {MasterSettingsWorkspace} from "./app/components/MasterSettingsWorkspace";
 import {UiLanguageContext} from "./app/lib/ui-language-context";
 const query=new URLSearchParams(location.search),owner=query.has("owner"),hide=query.has("hide-console");
 const lang=query.has("bn")?"bn":"en";
 localStorage.setItem("jupiter-ui-language",lang);
 const base="/network/collector/ubuntu",section=base+"?view="+(query.get("view")||"vms");
 const chromeMenu=[{key:"collector",routeKey:"network-collector-ubuntu",label:{en:"Collector & Nodes",bn:"কালেক্টর"},visible:true,children:[],icon:"link"}];
 const hidden=hide?["/settings/server-console"]:[];
 const shell={platformOwner:owner,hiddenMenuPaths:hidden};
 const node=(id,online,targets,metrics)=>({id,name:id,online,enabled:1,enrolled:1,pop_id:1,capabilities:JSON.stringify(online?["instance-start","instance-stop","instance-create","instance-remove"]:[]),targets:JSON.stringify(targets),metrics:JSON.stringify(metrics),last_seen_at:"2026-12-18 12:00:00"});
 const board={nodes:[node("Online fixture",1,["chr","radius"],{service_health:{chr:"active"},workload_inventory:{chr:{runtime:"qemu",architecture:"x86_64"}},selected_storage:{observed_at_ms:Date.now(),used_bytes:90,total_bytes:100,cleanup:{receipt:"a".repeat(64),removed_files:2}}}),node("Offline fixture",0,["chr","syslog"],{service_health:{chr:"active"},workload_inventory:{chr:{runtime:"qemu",architecture:"aarch64"}}}),node("Legacy fixture",1,["chr"],{})],actions:[],pops:[],devices:[],vaultDownloads:false,scope:{selected:"fixture",options:[{id:"fixture",label:"Fixture ISP"}],multiTenant:false}};
 window.observedRequests=[];
 window.fetch=async(input,opts)=>{
   const {pathname,searchParams}=new URL(String(input),location.origin);
   window.observedRequests.push({pathname,method:opts?.method||"GET",...(opts?.body?{body:JSON.parse(opts.body)}:{})});
   if(pathname==="/api/collector/hosts"&&!searchParams.has("with")&&!opts?.method)return Response.json(board);
   return Response.json({error:"Not available in isolated fixture"},{status:404});
 };
 const router=createMemoryRouter([{id:"root",path:"*",loader:()=>shell,element:<UiLanguageContext.Provider value={lang}><MasterSettingsWorkspace menu={chromeMenu} enabled><CollectorHosts canViewWorkloads={owner} hiddenMenuPaths={hidden}/></MasterSettingsWorkspace></UiLanguageContext.Provider>}],{initialEntries:[section]});
 createRoot(document.querySelector("#app")).render(<RouterProvider router={router}/>);
`},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'}});

const css=fs.readFileSync("app/components/collector-workspace.css","utf8")+fs.readFileSync("app/styles/master-settings-workspace.css","utf8");
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BINARY||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
async function fixture(flags,width=1440) {
 const page=await browser.newPage({viewport:{width,height:820}});
 const errors=[];
 page.setDefaultTimeout(10000);
 page.on("pageerror",error=>errors.push(error.message));
 await page.route("**/*",r=>new URL(r.request().url()).hostname==="erp.example.net"
   ?r.fulfill({contentType:"text/html",body:'<!doctype html><meta name="viewport" content="width=device-width"><div id="app"></div>'})
   :r.abort());
 await page.goto("https://erp.example.net/?"+flags);
 await page.addStyleTag({content:css});
 await page.addScriptTag({content:outputFiles[0].text});
 return {page,errors};
}

try{
 const {page:vm,errors:vmErrors}=await fixture("owner&view=vms");
 const vmPane=vm.locator('[data-section-key="collector-workload-vms"]');
 const vmHost=vmPane.locator('[data-field-key="collector-selected-node"] select');
 await vmHost.locator('option[value="Online fixture"]').waitFor({state:"attached"});
 await vm.getByRole("button",{name:/^Settings/}).click();
 const nav=vm.locator("#master-settings-menu");
 assert.equal(await nav.locator('a[aria-current="page"]').count(),1);
 assert.equal(await nav.locator('a[aria-current="page"]').getAttribute("href"),"/network/collector/ubuntu?view=vms");
 assert.equal(await nav.locator('a[href="/network/collector/ubuntu?view=docker"]').count(),1);
 await vm.getByRole("button",{name:/^Settings/}).click();
 await vmHost.selectOption("Online fixture");
 assert.equal(await vmPane.locator('[data-field-key="collector-vm-service-state"]').textContent(),"Active");
 await vmPane.getByText("QEMU host process observed",{exact:false}).waitFor();
 assert.equal(await vmPane.locator('[data-field-key="collector-vm-process"] code').textContent(),"x86_64");
 await vmPane.getByText(/does not verify guest login/).waitFor();
 assert.equal(await vmPane.getByRole("button").count(),0);
 assert.equal(await vmPane.getByRole("link",{name:"Open Server Web Console settings"}).getAttribute("href"),"/settings/server-console");
 await vmHost.selectOption("Offline fixture");
 assert.equal(await vmPane.locator('[data-field-key="collector-vm-service-state"]').count(),0);
 await vmPane.getByText("Current CHR service status is unavailable for this host.").waitFor();
 await vmPane.getByText("No current QEMU process evidence.").waitFor();
 await vmHost.selectOption("Legacy fixture");
 assert.equal(await vmPane.locator('[data-field-key="collector-vm-service-state"]').textContent(),"Not reported");
 assert.deepEqual(await vm.evaluate(()=>window.observedRequests),[{pathname:"/api/collector/hosts",method:"GET"}]);
 assert.deepEqual(vmErrors,[]);await vm.close();

 const {page:docker,errors:dockerErrors}=await fixture("owner&view=docker&hide-console",390);
 const dockerPane=docker.locator('[data-section-key="collector-workload-docker"]');
 const dockerHost=dockerPane.locator('[data-field-key="collector-selected-node"] select');
 await dockerHost.locator('option[value="Online fixture"]').waitFor({state:"attached"});
 await dockerHost.selectOption("Online fixture");
 await dockerPane.getByRole("listitem").filter({hasText:"radius"}).waitFor();
 await dockerPane.getByText(/does not prove a container exists or is running/).waitFor();
 assert.deepEqual(await docker.evaluate(()=>window.observedRequests),[{pathname:"/api/collector/hosts",method:"GET"}]);
 const maintenance=dockerPane.locator('[data-section-key="collector-maintenance"]');
 const operation=maintenance.getByLabel("Operation");
 assert.deepEqual(await operation.locator("option").evaluateAll(options=>options.map(option=>option.value)),["","instance-start","instance-stop"]);
 await operation.selectOption("instance-start");
 assert.equal(await maintenance.getByLabel("Target").inputValue(),"radius");
 await maintenance.getByRole("button",{name:"Verify passkey and run"}).click();
 await docker.getByText("Not available in isolated fixture").waitFor();
 await dockerHost.selectOption("Offline fixture");
 assert.equal(await dockerPane.getByRole("listitem").count(),0);
 await dockerPane.getByText("No approved Docker template was reported by this host.").waitFor();
 assert.equal(await dockerPane.getByRole("link").count(),0);
 assert.equal(await dockerPane.getByRole("button").count(),0);
 assert.equal(await docker.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 assert.deepEqual(await docker.evaluate(()=>window.observedRequests),[{pathname:"/api/collector/hosts",method:"GET"},{pathname:"/api/collector/hosts",method:"POST",body:{op:"instance-start",node:"Online fixture",target:"radius",pop:0,phase:"challenge"}}]);
 assert.deepEqual(dockerErrors,[]);await docker.close();

 const {page:disk,errors:diskErrors}=await fixture("owner&view=nodes");
 const diskSelect=disk.locator('[data-field-key="collector-selected-node"] select');
 await diskSelect.locator('option[value="Online fixture"]').waitFor({state:"attached"});
 await diskSelect.selectOption("Online fixture");
 const diskEvidence=disk.locator('[data-field-key="collector-selected-storage"]');
 await diskEvidence.getByText(/90% cap reached/).waitFor();
 assert.match(await diskEvidence.textContent(),/Recent cleanup reported: 2/);
 await diskSelect.selectOption("Offline fixture");
 assert.match(await diskEvidence.textContent(),/Not reported/);
 assert.deepEqual(diskErrors,[]);await disk.close();

 const {page:tenant,errors:tenantErrors}=await fixture("view=vms");
 await tenant.getByRole("heading",{name:"Collector Management"}).waitFor();
 assert.equal(await tenant.locator('[data-section-key="collector-workload-vms"]').count(),0);
 assert.equal(await tenant.locator('a[href*="view=vms"],a[href*="view=docker"]').count(),0);
 assert.deepEqual(tenantErrors,[]);await tenant.close();
 console.log("PASS Chromium: owner-only workload views, fresh vs stale and missing evidence, authorized console link, fresh Docker slot operations through one mock passkey challenge, no host action or confirm.");
}finally{await browser.close();}
