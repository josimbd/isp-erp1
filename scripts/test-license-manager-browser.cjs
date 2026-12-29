// Synthetic identities and license records. Real routes, sidebar and manager component.
const fs=require("node:fs"),assert=require("node:assert/strict"),{build}=require("esbuild"),{chromium}=require("playwright");

const fixture=`
import {createRoot} from "react-dom/client";
import {createBrowserRouter,RouterProvider,Outlet,useLocation} from "react-router";
import {defaultMenu} from "./app/lib/ui-catalog";
import {networkMenu} from "./app/lib/sidebar-menu";
import {masterSettingsNavigation} from "./app/lib/master-settings-menu";
import {MasterSettingsWorkspace} from "./app/components/MasterSettingsWorkspace";
import {PublishedMenu} from "./app/components/PublishedUi";
import {SystemHubWorkspace} from "./app/components/SystemHubWorkspace";
import {appearanceTokens,DEFAULT_APPEARANCE_CONFIG} from "./app/lib/erp-appearance";
import {UiLanguageContext} from "./app/lib/ui-language-context";
import Settings from "./app/routes/settings.master";
import Subscription,{loader} from "./app/routes/settings-software-subscription";
const initial=defaultMenu();
const old=structuredClone(initial);
const folder=old.find(n=>n.routeKey==="modules-settings");
folder.children=folder.children.filter(n=>n.routeKey!=="settings-master");
const items=networkMenu(old,initial);
const workspace=masterSettingsNavigation(items);
const page=()=>({loginLocationRequired:true,sections:[{title:"General setup",description:"Fixture",to:"/modules/settings",show:true}],enterprise:[],canManageLicenses:window.fixture.owner&&window.fixture.role==="super_admin"});
function HubFixture(){
 const section=new URLSearchParams(useLocation().search).get("section")||"licenses";
 return <SystemHubWorkspace data={{status:{ready:true,pinConfigured:true,passkeyReady:true,unlocked:window.fixture.unlocked,expiresAt:Date.now()+600000},section,projection:section==="release-tracker"?{section,metrics:[],externalTrackerUrl:"https://fixture.chatgpt.site/"}:{section,metrics:[]},legacyLicenseAvailable:true,moduleHealthAvailable:true,releaseTrackerAvailable:window.fixture.trackerConfigured}}/>;
}
const router=createBrowserRouter([{id:"root",loader:()=>({licenseManager:window.fixture.owner&&window.fixture.role==="super_admin",platformOwner:window.fixture.owner&&window.fixture.role==="super_admin"}),HydrateFallback:()=>null,Component:()=><UiLanguageContext.Provider value={window.fixture.lang}><div className={window.fixture.trackerTest?"j-shell appearance-shell":"j-shell"} data-theme={window.fixture.mode} style={window.fixture.trackerTest?{...appearanceTokens(DEFAULT_APPEARANCE_CONFIG,window.fixture.mode),background:"var(--bg-app)",minHeight:"100vh"}:undefined}><nav className="j-nav"><PublishedMenu items={workspace.sidebar} lang={window.fixture.lang}/></nav><main className="j-content"><MasterSettingsWorkspace menu={workspace.sections} enabled={!!workspace.master}><Outlet/></MasterSettingsWorkspace></main></div></UiLanguageContext.Provider>,children:[
 {path:"/settings",Component:Settings,loader:page},
 {path:"/settings/master",Component:Settings,loader:page},
 {path:"/system-hub",Component:HubFixture},
 {path:"/settings/software-subscription",Component:Subscription,loader:({request})=>loader({request,context:{cloudflare:{env:{DB:{prepare:()=>({bind:()=>({first:async()=>null})})}}}}})}
]}]);
window.openSubscriptionBookmark=()=>router.navigate("/settings/software-subscription");
window.openHub=()=>router.navigate("/system-hub?section=licenses");
window.openTracker=()=>router.navigate("/system-hub?section=release-tracker");
createRoot(document.getElementById("app")).render(<RouterProvider router={router}/>);
`;

async function run(){
 const bundle=(await build({stdin:{contents:fixture,loader:"tsx",resolveDir:process.cwd()},write:false,bundle:true,
  jsx:"automatic",platform:"browser",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'},
  plugins:[{name:"local-fixtures",setup(b){
    b.onResolve({filter:/\.server$/},args=>({path:args.path,namespace:"stub",sideEffects:false}));
    b.onLoad({filter:/.*/,namespace:"stub"},()=>({contents:`
     module.exports={getStaffSession:async()=>({role:window.fixture.role}),hasPermission:()=>true,
       canManageLicenses:async()=>window.fixture.owner,supportConsentAvailable:async()=>false,platformSettingsOwner:async()=>window.fixture.owner&&window.fixture.role==="super_admin",requireHubEntry:async()=>{if(!window.fixture.unlocked)throw new Response("locked",{status:403})}};
    `}));
  }}]})).outputFiles[0].text;
 const css=["theme-tokens","jupiter-brand","settings-workspace","master-settings-workspace","unified-search","system-hub"].map(x=>fs.readFileSync("app/styles/"+x+".css","utf8")).join("\n");
 const browser=await chromium.launch({executablePath:process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined,headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
 try{
  const views=[[360,"bn","dark",true,"super_admin"],[1440,"en","light",true,"super_admin"],[390,"en","dark",true,"admin"],[412,"bn","light",false,"super_admin"]];
  for(const trackOnly of process.env.HUB_TRACKER_ONLY==="1"?[true]:[false,true])
  for(const [width,lang,mode,owner,role,locked=false,off=false] of trackOnly?[...views,[390,"bn","light",true,"super_admin",true],[412,"en","dark",true,"super_admin",false,true]]:views){
   const p=await browser.newPage({viewport:{width,height:820}});
   const errors=[],posts=[],bn=lang==="bn",allowed=owner&&role==="super_admin";
   const row={domain:"demo.example.test",customerName:"Demo",expiryDate:"2099-12-31",status:"active",revision:"x1"};
   let loads=0,stale=false,identityReads=0,malformed=false,externalRequests=0;
   p.on("pageerror",e=>errors.push(e.message));
   p.setDefaultTimeout(7000);
   await p.route("**/*",async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!=="https://fixture.invalid"){externalRequests++;return route.abort();}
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
    if(url.pathname==="/api/system-hub"&&url.searchParams.get("section")==="release-tracker"){
      identityReads++;return route.fulfill({json:{ok:true},headers:{"X-Jupiter-Release-SHA":malformed?"wrong":"a".repeat(40)}});
    }
    if(url.pathname==="/api/system-hub/commercial-lifecycle")return route.fulfill({json:{ok:true,installed:false,enabled:false,settings:{enabled:0,revision:0,expiringWithinDays:null},summary:null,tenants:[],next:null,links:{centralCatalog:null,nativeLicenseManager:"/system-hub?section=licenses"}}});
    if(request.resourceType()==="document")return route.fulfill({contentType:"text/html",body:'<meta name="viewport" content="width=device-width"><div id="app"></div>'});
    return route.abort();
   });
   try {
    await p.goto("https://fixture.invalid/settings#login-location");
    await p.evaluate(f=>{window.fixture=f;localStorage.setItem("jupiter-ui-language",f.lang);},{lang,mode,role,owner,unlocked:allowed&&!locked,trackerConfigured:!off,trackerTest:trackOnly});
    await p.addStyleTag({content:"*{box-sizing:border-box}body{margin:0;font:15px system-ui,sans-serif}.j-content{padding:12px}.j-nav{display:none}"+css});
    await p.addScriptTag({content:bundle});
    if(trackOnly){
      await p.locator("#login-location").waitFor();
      await p.evaluate(()=>window.openTracker());
      const tracker=p.locator(".system-hub"),link=tracker.locator('a[href="https://fixture.chatgpt.site/"]');
      await tracker.waitFor();await p.waitForFunction(()=>location.search.includes("release-tracker"));
      if(allowed&&!locked&&!off){
        await link.waitFor();assert.equal(await link.getAttribute("target"),"_blank");
        assert.equal(await link.getAttribute("rel"),"noopener noreferrer");
        assert.equal(await link.getAttribute("referrerpolicy"),"no-referrer");
        assert.equal(identityReads,0);assert.equal(externalRequests,0);
        await tracker.getByRole("button",{name:bn?"Worker পরিচয় যাচাই করুন":"Read Worker identity",exact:true}).click();
        await tracker.getByText("a".repeat(40),{exact:true}).waitFor();
        if(process.env.HUB_TRACKER_SCREENSHOTS)await p.screenshot({path:process.env.HUB_TRACKER_SCREENSHOTS+"/tracker-"+width+"-"+lang+"-"+mode+".png",fullPage:true});
        assert.equal(identityReads,1);malformed=true;
        await tracker.getByRole("button",{name:bn?"Worker পরিচয় যাচাই করুন":"Read Worker identity",exact:true}).click();
        await tracker.getByText(bn?"Worker পরিচয় পাওয়া যায়নি":"Worker identity unavailable",{exact:true}).waitFor();
        assert.equal(identityReads,2);assert.equal(await tracker.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
      }else{assert.equal(await link.count(),0);assert.equal(await tracker.locator('a[href="/system-hub?section=release-tracker"]').count(),0);assert.equal(identityReads,0);}
      assert.equal(externalRequests,0);assert.deepEqual(errors,[]);continue;
    }
    const master=p.locator('.j-nav a[href="/settings/master"]');
    await p.locator("#login-location").waitFor();
    assert.equal(new URL(p.url()).pathname,"/settings/master");
    assert.equal(await master.count(),1);
    assert.ok((await master.textContent()).includes(bn?"আইএসপি সেটিংস":"ISP Settings"));
    assert.equal(await p.locator('.j-nav a[href="/settings"]').count(),0);
    const directory=p.locator("#master-settings-menu");
    const panel=p.locator("[data-master-settings-workspace]");
    await directory.locator('a[href="/settings"]').click();
    await p.locator("#login-location").waitFor({state:"detached"});
    await panel.locator('[data-master-section="/settings"]').waitFor();
    await panel.locator('.master-workspace-home').click();
    await p.locator("#login-location").waitFor();
    assert.equal(await panel.locator('a[href$="#license-manager"]').count(),0);
    assert.equal(await directory.locator('a[href="/settings/software-subscription"]').count(),0);
    await p.evaluate(()=>window.openSubscriptionBookmark());
    await p.locator(".subscription-settings").waitFor();
    assert.equal(await p.locator(".license-manager").count(),0);
    assert.equal(loads,0);
    await p.evaluate(()=>window.openHub());
    if(!allowed){
      await p.locator(".system-hub").waitFor();
      assert.equal(await p.locator(".license-manager").count(),0);
      assert.equal(loads,0);assert.deepEqual(errors,[]);continue;
    }
    const dialog=p.locator("#license-manager dialog[open]");
    const manager=p.locator("#license-manager");
    await manager.locator("#license-lock-policy").waitFor();
    const fits=async()=>assert.equal(await manager.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&[...el.querySelectorAll('dialog[open]')].every(d=>d.scrollWidth<=d.clientWidth+1&&d.getBoundingClientRect().right<=innerWidth)),true);
    await manager.locator(".license-list li").waitFor();await fits();
    await manager.locator("header button").click();await dialog.waitFor();await fits();
    await dialog.locator('[name="domain"]').fill("NEW.EXAMPLE.TEST");
    await dialog.locator('[name="customerName"]').fill("নতুন ISP");
    await dialog.locator('[name="expiryDate"]').fill("2099-07-01");
    await dialog.locator('[name="pin"]').fill("31415926");await dialog.locator('button[type="submit"]').click();
    const key=dialog.locator(".license-receipt input");
    await key.waitFor();assert.equal(await key.inputValue(),"fixture-key-1");
    assert.equal(await key.getAttribute("type"),"password");
    assert.deepEqual(posts[0],{action:"create",domain:"new.example.test",customerName:"নতুন ISP",expiryDate:"2099-07-01",status:"active",pin:"31415926"});
    await dialog.locator("button").first().click();assert.equal(await key.getAttribute("type"),"text");
    await fits();await p.keyboard.press("Escape");await dialog.waitFor({state:"hidden"});
    assert.ok(!await p.evaluate(()=>JSON.stringify([document.body.innerHTML,location.href,localStorage,sessionStorage]).includes("fixture-key")));
    const search=manager.getByRole("searchbox");
    await search.fill("নতুন ISP");assert.equal(await manager.locator("li").count(),1);
    await manager.locator("li button").first().click();
    assert.equal(await dialog.locator('[name="domain"]').isEditable(),false);
    await dialog.locator("select").selectOption("suspended");
    await dialog.locator('[name="pin"]').fill("31415926");await dialog.locator('button[type="submit"]').click();
    await manager.locator('[data-state="suspended"]').waitFor();
    assert.equal(posts[1].status,"suspended");assert.equal(posts[1].revision,"rev1");
    await search.fill("new.example.test");
    await manager.locator("li button").last().click();
    assert.equal(posts.length,2);
    await dialog.locator('[name="pin"]').fill("31415926");await dialog.locator('button[type="submit"]').click();await key.waitFor();
    assert.deepEqual(posts[2],{action:"rotate",domain:"new.example.test",revision:"rev2",pin:"31415926"});
    assert.equal(await key.inputValue(),"fixture-key-3");
    await dialog.locator("button").last().click();stale=true;
    await manager.locator("li button").first().click();
    const refreshed=p.waitForResponse(res=>res.request().method()==="GET"&&res.url().endsWith("/api/license/manage"));
    await dialog.locator('[name="pin"]').fill("31415926");await dialog.locator('button[type="submit"]').click();
    await Promise.all([dialog.getByRole("alert").waitFor(),refreshed]);assert.ok(loads>=2);
    assert.deepEqual(errors,[]);
   } finally {await p.close();}
  }
  console.log(process.env.HUB_TRACKER_ONLY==="1"?"PASS owner PIN release tracker, no foreign requests or credential transfer, exact response SHA, invalid SHA fallback, mobile/desktop BN/EN":"PASS master/general navigation and legacy bookmarks, owner-only native license and release tracker UI, security, stale conflict across mobile/desktop and Bangla/English.");
 }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
