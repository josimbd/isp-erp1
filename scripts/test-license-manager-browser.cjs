// Synthetic identities and license records. Real routes, sidebar and manager component.
const fs=require("node:fs"),assert=require("node:assert/strict"),{build}=require("esbuild"),{chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");

const fixture=`
import {createRoot} from "react-dom/client";
import {createBrowserRouter,RouterProvider,Outlet} from "react-router";
import {defaultMenu} from "./app/lib/ui-catalog";
import {networkMenu} from "./app/lib/sidebar-menu";
import {masterSettingsNavigation} from "./app/lib/master-settings-menu";
import {MasterSettingsWorkspace} from "./app/components/MasterSettingsWorkspace";
import {PublishedMenu} from "./app/components/PublishedUi";
import Settings from "./app/routes/settings.master";
import StaffPermissions from "./app/routes/staff-permissions";
import Subscription,{loader} from "./app/routes/settings-software-subscription";
import {SystemHubWorkspace} from "./app/components/SystemHubWorkspace";
import {useLoaderData} from "react-router";
function Hub(){return <SystemHubWorkspace data={useLoaderData()}/>;}
const initial=defaultMenu();
const old=structuredClone(initial);
const folder=old.find(n=>n.routeKey==="modules-settings");
folder.children=folder.children.filter(n=>n.routeKey!=="settings-master");
const items=networkMenu(old,initial);
const workspace=masterSettingsNavigation(items);
const page=()=>({loginLocationRequired:true,sections:[{title:"General setup",description:"Fixture",to:"/modules/settings",show:true}],enterprise:[],canManageLicenses:window.fixture.owner&&window.fixture.role==="super_admin"});
const router=createBrowserRouter([{id:"root",loader:()=>({licenseManager:window.fixture.owner&&window.fixture.role==="super_admin",platformOwner:window.fixture.owner&&window.fixture.role==="super_admin",sessionPermissions:window.fixture.healthPermission?["roles.manage"]:[]}),HydrateFallback:()=>null,Component:()=><div className="j-shell" data-theme={window.fixture.mode}><nav className="j-nav"><PublishedMenu items={workspace.sidebar} lang={window.fixture.lang}/></nav><main className="j-content"><MasterSettingsWorkspace menu={workspace.sections} enabled={!!workspace.master}><Outlet/></MasterSettingsWorkspace></main></div>,children:[
 {path:"/settings",Component:Settings,loader:page},
 {path:"/settings/master",Component:Settings,loader:page},
 {path:"/staff-permissions",Component:StaffPermissions,loader:()=>({roles:[],staff:[],permissions:[],branches:true,canOnboard:true,canPortal:true})},
 {path:"/settings/software-subscription",Component:Subscription,loader:({request})=>loader({request,context:{cloudflare:{env:{DB:{prepare:()=>({bind:()=>({first:async()=>null})})}}}}})},
 {path:"/system-hub",Component:Hub,loader:()=>({status:{ready:true,pinConfigured:true,unlocked:window.fixture.unlocked===true,passkeyReady:true,expiresAt:Date.now()+600000},section:"overview",projection:{section:"overview",metrics:[]}})}
]}]);
window.openSubscriptionBookmark=(hash="")=>router.navigate("/settings/software-subscription"+hash);
window.openHub=()=>router.navigate("/system-hub?section=overview");
window.openStaff=()=>router.navigate("/staff-permissions?workspace=master");
window.verifyFixturePin=()=>{window.fixture.unlocked=true;router.revalidate()};
window.lockFixturePin=()=>{window.fixture.unlocked=false;router.revalidate()};
createRoot(document.getElementById("app")).render(<RouterProvider router={router}/>);
`;

async function run(){
 const bundle=(await build({stdin:{contents:fixture,loader:"tsx",resolveDir:process.cwd()},write:false,bundle:true,
  jsx:"automatic",platform:"browser",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'},
  plugins:[{name:"local-fixtures",setup(b){
    b.onResolve({filter:/\.server$/},args=>({path:args.path,namespace:"stub",sideEffects:false}));
    b.onLoad({filter:/.*/,namespace:"stub"},()=>({contents:`
     module.exports={getStaffSession:async()=>({role:window.fixture.role}),hasPermission:()=>true,
       canManageLicenses:async()=>window.fixture.owner,supportConsentAvailable:async()=>false};
    `}));
  }}]})).outputFiles[0].text;
 const css=["theme-tokens","jupiter-brand","settings-workspace","master-settings-workspace","unified-search","system-hub"].filter(x=>fs.existsSync("app/styles/"+x+".css")).map(x=>fs.readFileSync("app/styles/"+x+".css","utf8")).join("\n");
 const browser=await chromium.launch({executablePath:process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined,headless:true});
 try{
  for(const [width,lang,mode,owner,role,healthPermission] of [[360,"bn","dark",true,"super_admin",true],[1440,"en","light",true,"super_admin",true],[390,"en","dark",true,"admin",true],[412,"bn","light",false,"super_admin",true],[390,"en","light",true,"super_admin",false]]){
   const p=await browser.newPage({viewport:{width,height:820}});
   const errors=[],posts=[],bn=lang==="bn",allowed=owner&&role==="super_admin";
   const row={domain:"demo.example.test",customerName:"Demo",expiryDate:"2099-12-31",status:"active",revision:"x1"};
   let loads=0,healthReads=0,stale=false;
   p.on("pageerror",e=>errors.push(e.message));
   p.setDefaultTimeout(7000);
   await p.route("**/*",async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!=="https://fixture.invalid")return route.abort();
    if(url.pathname==="/api/system-hub/commercial-lifecycle")return route.fulfill({json:{ok:true,installed:false,enabled:false,settings:{enabled:0,revision:0,expiringWithinDays:null},summary:null,tenants:[],events:[],next:null,links:{nativeLicenseManager:"/system-hub?section=overview#license-manager",centralCatalog:null}}});
    if(url.pathname==="/api/system/module-health"){
      assert.equal(request.method(),"GET","Only requested read-only health in this browser QA");healthReads++;
      assert.ok(allowed&&healthPermission,"A denied fixture never invokes the health endpoint");
      return route.fulfill({json:{modules:[{module:"billing",tag:"Fixture Billing",status:"readable",timestamp:null}],circuits:[],failed_jobs:[]}});
    }
    if(url.pathname==="/api/license/manage"){
      if(request.method()==="GET"){
        loads++;
        return route.fulfill({json:{success:true,licenses:[row]}});
      }
      const data=request.postDataJSON();posts.push(data);
      if(stale)return route.fulfill({status:409,json:{success:false}});
      const license=data.action==="rotate"?{...row,status:"suspended"}:{...data};
      return route.fulfill({json:{success:true,license:{...license,revision:"rev"+posts.length},licenseKey:data.action==="update"?undefined:"fixture-key-"+posts.length}});
    }
    if(request.resourceType()==="document")return route.fulfill({contentType:"text/html",body:'<meta name="viewport" content="width=device-width"><div id="app"></div>'});
    return route.abort();
   });
   try {
    await p.goto("https://fixture.invalid/settings#login-location");
    await p.evaluate(f=>{window.fixture=f;localStorage.setItem("jupiter-ui-language",f.lang);},{lang,mode,role,owner,healthPermission});
    await p.addStyleTag({content:"*{box-sizing:border-box}body{margin:0;font:15px system-ui,sans-serif}.j-content{padding:12px}.j-nav{display:none}"+css});
    await p.addScriptTag({content:bundle});
    const master=p.locator('.j-nav a[href="/settings/master"]');
    await p.locator("#login-location").waitFor();
    assert.equal(new URL(p.url()).pathname,"/settings");
    assert.equal(await master.count(),1);
    assert.ok((await master.textContent()).includes(bn?"আইএসপি সেটিংস":"ISP Settings"));
    assert.equal(await p.locator('.j-nav a[href="/settings"]').count(),0);
    const panel=p.locator("[data-master-settings-workspace]");
    assert.equal(await p.locator(".settings-workspace-tabs").count(),0);
    assert.equal(await panel.locator('a[href$="#license-manager"]').count(),0);
    assert.equal(await p.locator("[data-hub-module-health],.module-health").count(),0);assert.equal(healthReads,0);
    await p.evaluate(()=>window.openStaff());
    await p.locator('button[aria-pressed]').first().waitFor();
    assert.equal(await panel.count(),0);
    assert.equal(await p.locator(".settings-workspace-tabs").count(),0);
    assert.equal(await p.locator('nav[aria-label]').filter({has:p.locator("button[aria-pressed]")}).count(),1,"App Users retains its own management sections");
    assert.ok(await p.locator('button[aria-pressed]').count()>=3);

    await p.evaluate(()=>window.openSubscriptionBookmark());
    await p.locator(".subscription-settings").waitFor();
    assert.equal(await panel.count(),0,"Subscription is always a standalone native route");
    assert.equal(await p.locator("#license-manager").count(),0);
    assert.equal(loads,0);
    await p.evaluate(()=>window.openSubscriptionBookmark("#license-manager"));
    if(!allowed){assert.equal(await p.locator("#license-manager").count(),0);assert.equal(loads,0);await p.evaluate(()=>window.openHub());await p.locator(".hub-lock").waitFor();await p.evaluate(()=>window.verifyFixturePin());await p.locator(".hub-layout").waitFor();assert.equal(await p.locator("[data-hub-module-health],.module-health").count(),0,"Even synthetic unlocked status cannot grant Health to a buyer or ordinary admin");assert.equal(healthReads,0);assert.deepEqual(errors,[]);continue;}
    await p.locator(".hub-lock").waitFor();
    assert.equal(new URL(p.url()).pathname,"/system-hub");
    assert.equal(await p.locator("#license-manager").count(),0,"PIN-locked owner cannot load license UI");
    assert.equal(loads,0,"PIN-locked owner cannot request license records");
    assert.equal(await p.locator("[data-hub-module-health],.module-health").count(),0);assert.equal(healthReads,0,"PIN-locked owner cannot request Health");
    // Fixture status models the genuine server-returned PIN unlock. Existing
    // backend system-hub tests verify actual PIN/session access independently.
    await p.evaluate(()=>window.verifyFixturePin());
    const dialog=p.locator("#license-manager dialog[open]");
    const manager=p.locator("#license-manager");
    await manager.locator("#license-lock-policy").waitFor();
    const health=p.locator("[data-hub-module-health]");
    if(healthPermission){
      await health.getByRole("button",{name:bn?"সিস্টেমের অবস্থা দেখুন":"1-Click System Health"}).waitFor();
      assert.equal(healthReads,0,"Lazy-mounted unlocked Health does not auto-fetch");
      await health.getByRole("button",{name:bn?"সিস্টেমের অবস্থা দেখুন":"1-Click System Health"}).click();
      await health.getByText("Fixture Billing").waitFor();assert.equal(healthReads,1);
      assert.equal(await p.locator(".j-nav .module-health").count(),0);
    }else{assert.equal(await health.count(),0,"Owner without roles.manage cannot see Health");assert.equal(healthReads,0);}

    const fits=async()=>assert.equal(await manager.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&[...el.querySelectorAll('dialog[open]')].every(d=>d.scrollWidth<=d.clientWidth+1&&d.getBoundingClientRect().right<=innerWidth)),true);
    await manager.locator(".license-list li").waitFor();await fits();
    await manager.locator("header button").click();await dialog.waitFor();await fits();
    await dialog.locator('[name="domain"]').fill("NEW.EXAMPLE.TEST");
    await dialog.locator('[name="customerName"]').fill("নতুন ISP");
    await dialog.locator('[name="expiryDate"]').fill("2099-07-01");
    await dialog.locator('button[type="submit"]').click();
    const key=dialog.locator(".license-receipt input");
    await key.waitFor();assert.equal(await key.inputValue(),"fixture-key-1");
    assert.equal(await key.getAttribute("type"),"password");
    assert.deepEqual(posts[0],{action:"create",domain:"new.example.test",customerName:"নতুন ISP",expiryDate:"2099-07-01",status:"active"});
    await dialog.locator("button").first().click();assert.equal(await key.getAttribute("type"),"text");
    await fits();await p.keyboard.press("Escape");await dialog.waitFor({state:"hidden"});
    assert.ok(!await p.evaluate(()=>JSON.stringify([document.body.innerHTML,location.href,localStorage,sessionStorage]).includes("fixture-key")));
    const search=manager.getByRole("searchbox");
    await search.fill("নতুন ISP");assert.equal(await manager.locator("li").count(),1);
    await manager.locator("li button").first().click();
    assert.equal(await dialog.locator('[name="domain"]').isEditable(),false);
    await dialog.locator("select").selectOption("suspended");
    await dialog.locator('button[type="submit"]').click();
    await manager.locator('[data-state="suspended"]').waitFor();
    assert.equal(posts[1].status,"suspended");assert.equal(posts[1].revision,"rev1");
    await search.fill("new.example.test");
    await manager.locator("li button").last().click();
    assert.equal(posts.length,2);
    await dialog.locator('button[type="submit"]').click();await key.waitFor();
    assert.deepEqual(posts[2],{action:"rotate",domain:"new.example.test",revision:"rev2"});
    assert.equal(await key.inputValue(),"fixture-key-3");
    await dialog.locator("button").last().click();stale=true;
    await manager.locator("li button").first().click();
    const refreshed=p.waitForResponse(res=>res.request().method()==="GET"&&res.url().endsWith("/api/license/manage"));
    await dialog.locator('button[type="submit"]').click();
    await Promise.all([dialog.getByRole("alert").waitFor(),refreshed]);assert.ok(loads>=2);
    await p.evaluate(()=>window.lockFixturePin());await p.locator(".hub-lock").waitFor();
    assert.equal(await p.locator("[data-hub-module-health],.module-health").count(),0);assert.equal(healthReads,healthPermission?1:0);
    assert.deepEqual(errors,[]);
   } finally {await p.close();}
  }
  console.log("PASS master and general navigation, old bookmarks, subscription access, owner-only license UI, create/edit/rotate and stale conflict across mobile/desktop and Bangla/English; lazy manual PIN-unlocked owner Health, roles.manage denial, buyer/admin denial, no automatic requests.");
 }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
