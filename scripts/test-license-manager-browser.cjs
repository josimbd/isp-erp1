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
import Hub,{loader as loadHub} from "./app/routes/system-hub";
import {useRouteError,isRouteErrorResponse} from "react-router";
function HubError(){const error=useRouteError();return <p role="alert" data-hub-error={isRouteErrorResponse(error)?error.status:500}>Hub access unavailable</p>;}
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
 {path:"/system-hub",Component:Hub,ErrorBoundary:HubError,loader:({request})=>loadHub({request,context:{cloudflare:{env:{}}}})}
]}]);
window.openSubscriptionBookmark=(hash="")=>router.navigate("/settings/software-subscription"+hash);
window.openHub=(section="overview")=>router.navigate("/system-hub?section="+section);
window.fixtureHealthReads=0;
window.fixtureTrackerReads=0;
window.fixtureReleaseReads=0;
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
    b.onLoad({filter:/.*/,namespace:"stub"},args=>{
      if(args.path.endsWith("system-hub-access.server"))return {contents:`
        exports.hubHeaders={ "Cache-Control":"no-store" };
        exports.hubStatus=async()=>({
          c:{actor:{staffId:1},tenant:"owner_standalone"},
          status:{ready:true,pinConfigured:true,unlocked:window.fixture.unlocked===true,passkeyReady:true,expiresAt:Date.now()+600000}
        });`};
      if(args.path.endsWith("system-hub-tracker.server"))return {contents:`
        exports.readReleaseTracker=async()=>{
          if(!window.fixture.unlocked)throw new Error("Locked tracker read");
          window.fixtureTrackerReads++;
          return {enabled:window.fixture.trackerEnabled===true,revision:"fixture-tracker"};
        };`};
      if(args.path.endsWith("module-health-review.server"))return {contents:`
        exports.moduleHealthAllowed=()=>window.fixture.owner&&window.fixture.role==="super_admin"&&window.fixture.healthPermission===true;
      `};
      if(args.path.endsWith("system-hub-projections.server"))return {contents:`
        exports.hubSection=value=>["module-health","release-tracker"].includes(value)?value:"overview";
        exports.hubProjection=async(c,section)=>{
          if(section==="release-tracker"){if(!window.fixture.unlocked||!window.fixture.trackerEnabled)throw Error("Unauthorized release read");window.fixtureReleaseReads++;return {section,metrics:[],releaseReview:{releaseSha:"a".repeat(40),workerVersion:null,checkedAt:new Date().toISOString(),repository:null,github:"not_configured",prs:{state:"not_configured",rows:[]},runs:{state:"not_configured",rows:[]},notes:{state:"not_configured",rows:[]}}};}
          if(section!=="module-health")return {section,metrics:[]};
          if(!window.fixture.unlocked||!window.fixture.owner||window.fixture.role!=="super_admin"||!window.fixture.healthPermission)throw new Error("Unauthorized fixture health read");
          window.fixtureHealthReads++;
          return {section,metrics:[],moduleHealth:{releaseSha:null,checkedAt:new Date().toISOString(),modules:[{id:"billing",configuration:"core",health:"readable",probe:"BILLING",lastErrorAt:null,recentErrorMinimum:null}],features:[],rollback:"HOLD",mutations:false,overviewControl:null}};
        };
      `};
      return {contents:`
     module.exports={getStaffSession:async()=>({role:window.fixture.role}),hasPermission:()=>true,
       canManageLicenses:async()=>window.fixture.owner,supportConsentAvailable:async()=>false,isLicenseAuthority:()=>false};
    `};});
  }}]})).outputFiles[0].text;
 const css=["theme-tokens","jupiter-brand","settings-workspace","master-settings-workspace","unified-search","system-hub"].filter(x=>fs.existsSync("app/styles/"+x+".css")).map(x=>fs.readFileSync("app/styles/"+x+".css","utf8")).join("\n");
 const browser=await chromium.launch({executablePath:process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined,headless:true});
 try{
  for(const [width,lang,mode,owner,role,healthPermission] of [[360,"bn","dark",true,"super_admin",true],[1440,"en","light",true,"super_admin",true],[390,"en","dark",true,"admin",true],[412,"bn","light",false,"super_admin",true],[390,"en","light",true,"super_admin",false]]){
   const p=await browser.newPage({viewport:{width,height:820}});
   const errors=[],posts=[],bn=lang==="bn",allowed=owner&&role==="super_admin";
   const row={domain:"demo.example.test",customerName:"Demo",expiryDate:"2099-12-31",status:"active",revision:"x1"};
   let loads=0,legacyHealthReads=0,stale=false,limitsReady=false;
   const healthReads=()=>p.evaluate(()=>window.fixtureHealthReads);
   const healthLink=p.locator('.hub-rail a[href="/system-hub?section=module-health"]');
   const health=p.locator(".module-health-review");
   const tracker=p.locator('.hub-rail a[data-menu-key="system-hub.release-tracker"]');
   const trackerSettings=p.locator('[data-menu-key="system-hub.release-tracker.settings"]');
   const noHealth=async(message)=>{assert.equal(await healthLink.count(),0,message);assert.equal(await health.count(),0,message);assert.equal(await healthReads(),0,message);assert.equal(legacyHealthReads,0,message);};
   p.on("pageerror",e=>errors.push(e.message));
   p.setDefaultTimeout(7000);
   await p.route("**/*",async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!=="https://fixture.invalid")return route.abort();
    if(url.pathname==="/api/system-hub/commercial-lifecycle")return route.fulfill({json:{ok:true,installed:false,enabled:false,settings:{enabled:0,revision:0,expiringWithinDays:null},summary:null,tenants:[],events:[],next:null,links:{nativeLicenseManager:"/system-hub?section=overview#license-manager",centralCatalog:null}}});
    if(url.pathname==="/api/system/module-health"){
      legacyHealthReads++;
      return route.fulfill({status:403,json:{error:"Unexpected legacy health endpoint"}});
    }
    if(url.pathname==="/api/license/manage"){
      if(request.method()==="GET"){
        loads++;
        return route.fulfill({json:{success:true,licenses:[row],...(limitsReady?{limitsReady}:{})}});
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
    await noHealth("Ordinary settings never load owner Health");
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
    assert.equal(await p.evaluate(()=>window.fixtureTrackerReads),0,"ordinary settings must not read tracker");
    await p.evaluate(()=>window.openSubscriptionBookmark("#license-manager"));
    if(!allowed){
      assert.equal(await p.locator("#license-manager").count(),0);assert.equal(loads,0);
      await p.evaluate(()=>window.openHub());await p.locator(".hub-lock").waitFor();
      await p.evaluate(()=>window.verifyFixturePin());await p.locator(".hub-layout").waitFor();
      await noHealth("Even synthetic unlocked status cannot grant Health to a buyer or ordinary admin");
      await p.evaluate(()=>window.openHub("module-health"));await p.locator('[data-hub-error="403"]').waitFor();
      await noHealth("Direct unauthorized section is denied by native loader");
      assert.equal(await tracker.count(),0);assert.equal(await trackerSettings.count(),0);
    assert.deepEqual(errors,[]);continue;
    }
    await p.locator(".hub-lock").waitFor();
    assert.equal(new URL(p.url()).pathname,"/system-hub");
    assert.equal(await p.locator("#license-manager").count(),0,"PIN-locked owner cannot load license UI");
    assert.equal(loads,0,"PIN-locked owner cannot request license records");
    await noHealth("PIN-locked owner cannot request Health");
    await p.evaluate(()=>window.openHub("module-health"));await p.locator(".hub-lock").waitFor();await noHealth("Direct locked section cannot request Health");
    await p.evaluate(()=>window.openHub());await p.locator(".hub-lock").waitFor();
    // Fixture status models the genuine server-returned PIN unlock. Existing
    // backend system-hub tests verify actual PIN/session access independently.
    await p.evaluate(()=>window.verifyFixturePin());
    const dialog=p.locator("#license-manager dialog[open]");
    const manager=p.locator("#license-manager");
    await manager.locator("#license-lock-policy").waitFor();
    assert.equal(await tracker.count(),0,"OFF omits shortcut");
    assert.equal(await trackerSettings.count(),1,"owner can configure tracker");
    await p.evaluate(()=>{window.fixture.trackerEnabled=true;window.verifyFixturePin()});
    await tracker.waitFor();
    assert.equal(await tracker.getAttribute("href"),"/system-hub?section=release-tracker");
    assert.equal(await tracker.getAttribute("target"),null);
    assert.equal(await p.evaluate(()=>window.fixtureReleaseReads),0);
    await tracker.click();await p.locator("[data-hub-release-tracker]").waitFor();
    assert.equal(await p.evaluate(()=>window.fixtureReleaseReads),1);
    await p.evaluate(()=>window.openHub());await tracker.waitFor();
    await p.evaluate(()=>{window.fixture.trackerEnabled=false;window.verifyFixturePin()});
    await tracker.waitFor({state:"detached"});
    if(healthPermission){
      await healthLink.waitFor();
      assert.equal(await health.count(),0);
      assert.equal(await healthReads(),0,"Unlocking Overview does not load health metadata");
      await healthLink.click();
      await health.locator('[data-module-health="billing"]').waitFor();
      assert.equal(await healthReads(),1,"Explicit native section performs one read");
      assert.equal(await health.locator('[data-module-health="billing"] [data-state="readable"]').count(),1);
      await health.getByRole("button",{name:bn?"অবস্থা দেখুন":"Refresh health",exact:true}).click();
      await p.waitForFunction(()=>window.fixtureHealthReads===2);
      await health.getByRole("button",{name:bn?"অবস্থা দেখুন":"Refresh health",exact:true}).waitFor();
      assert.equal(legacyHealthReads,0,"Native section revalidates loader, not old endpoint");
      assert.equal(await p.locator(".j-nav .module-health-review").count(),0);
      await p.evaluate(()=>window.openHub());
      await manager.locator("#license-lock-policy").waitFor();
      assert.equal(await health.count(),0,"Leaving section unmounts Health");
      assert.equal(await healthReads(),2,"Leaving section does not read Health");
    }else{
      await noHealth("Owner without roles.manage cannot see Health");
      await p.evaluate(()=>window.openHub("module-health"));await p.locator('[data-hub-error="403"]').waitFor();
      await noHealth("Direct denied owner section cannot fetch Health");
      await p.evaluate(()=>window.openHub());await manager.locator("#license-lock-policy").waitFor();
    }
    // Returning from the health section remounts the manager; original license
    // create/edit/rotate and stale-response checks still run on its native UI.
    let keyLoads=loads;

    const fits=async()=>assert.equal(await manager.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&[...el.querySelectorAll('dialog[open]')].every(d=>d.scrollWidth<=d.clientWidth+1&&d.getBoundingClientRect().right<=innerWidth)),true);
    await manager.locator(".license-list li").waitFor();await fits();
    await manager.locator("header button").click();await dialog.waitFor();await fits();
    assert.equal(await dialog.locator('[name="tenantId"],[name="clientLimit"],fieldset').count(),0,"No limit fields before the database update");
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
    await dialog.locator("button").last().click();
    // After the database update the same form binds a tenant, modules and a client limit.
    limitsReady=true;
    const field=name=>dialog.locator(`[name="${name}"]`),limits=manager.locator(".license-limits");
    await manager.locator(".license-tools > button").click();await limits.waitFor();
    assert.match(await limits.innerText(),/^(No tenant ID set|Tenant ID .+)$/);
    await manager.locator("header button").click();await dialog.waitFor();
    await field("customerName").fill("Fiber Net");await field("domain").fill("Fiber.Example.Test");await field("expiryDate").fill("2099-07-01");
    assert.equal(await field("tenantId").inputValue(),"fiber-example-test","suggests a tenant ID from the domain");
    await field("clientLimit").fill("600");
    assert.equal(await field("module").count(),0);
    await field("moduleMode").last().check();await fits();
    const all=await field("module").evaluateAll(list=>list.map(el=>el.value));
    assert.ok(all.length>20&&all[0]==="dashboard");
    assert.equal(await field("module").first().isDisabled(),true,"The dashboard cannot be switched off");
    for(const off of ["vas","fiber"])await dialog.locator(`[name="module"][value="${off}"]`).uncheck();
    await dialog.locator('button[type="submit"]').click();await key.waitFor();
    const chosen=all.filter(name=>name!=="vas"&&name!=="fiber");
    assert.deepEqual(posts[3],{action:"create",domain:"fiber.example.test",customerName:"Fiber Net",expiryDate:"2099-07-01",status:"active",tenantId:"fiber-example-test",modules:chosen,clientLimit:600});
    await dialog.locator("button").last().click();
    const text=await limits.first().innerText();
    for(const part of ["fiber-example-test",String(chosen.length),"600"])assert.ok(text.includes(part),text);
    await fits();await manager.locator("li button").first().click();
    assert.equal(await field("tenantId").isEditable(),false,"A saved tenant is fixed");
    assert.equal(await dialog.locator('[name="module"][value="vas"]').isChecked(),false);
    await field("moduleMode").first().check();await field("clientLimit").fill("");
    await dialog.locator('button[type="submit"]').click();await dialog.waitFor({state:"hidden"});
    assert.deepEqual([posts[4].action,posts[4].tenantId,posts[4].modules,posts[4].clientLimit,posts[4].revision],["update","fiber-example-test",null,null,"rev4"]);
    keyLoads=loads;stale=true;
    await manager.locator("li button").first().click();
    const refreshed=p.waitForResponse(res=>res.request().method()==="GET"&&res.url().endsWith("/api/license/manage"));
    await dialog.locator('button[type="submit"]').click();
    await Promise.all([dialog.getByRole("alert").waitFor(),refreshed]);assert.ok(loads>keyLoads);
    await p.evaluate(()=>window.lockFixturePin());await p.locator(".hub-lock").waitFor();
    assert.equal(await healthLink.count(),0);assert.equal(await health.count(),0);assert.equal(await healthReads(),healthPermission?2:0);assert.equal(legacyHealthReads,0);
    assert.equal(await tracker.count(),0);assert.equal(await trackerSettings.count(),0);
    assert.deepEqual(errors,[]);
   } finally {await p.close();}
  }
  console.log("PASS master and general navigation, old bookmarks, subscription access, owner-only license UI, create/edit/rotate and stale conflict across mobile/desktop and Bangla/English; explicit PIN-unlocked owner Health section, one manual refresh, roles.manage/direct URL denial, buyer/admin denial, no overview requests.");
 }finally{await browser.close();}
}
// The activation page is the other half of the licence UI and needs the same browser.
run().then(()=>require("./test-license-activation.cjs"),error=>{console.error(error);process.exitCode=1;});
