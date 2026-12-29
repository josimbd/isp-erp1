// Exercise the production loading components against a real React Router data-router.
// All loaders/actions are synthetic and local, with no network or tenant records.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const {buildSync}=require("esbuild");
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||"playwright");
const bundle=buildSync({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
  import React,{useState,useRef} from "react";
  import {createRoot} from "react-dom/client";
  import {createMemoryRouter,RouterProvider,Outlet,Link,useFetcher,useNavigation,Form,useLocation,useRevalidator} from "react-router";
  import {GlobalLoadingProvider,GlobalRouteSkeleton,useBeginUiAction} from "./app/components/GlobalLoadingProvider";
  import {LoadingSubmitButton,useSubmissionGuard} from "./app/components/LoadingSubmitButton";
  import {matchesSubmission} from "./app/lib/ui-loading";
  import {UiLanguageContext} from "./app/lib/ui-language-context";
  const hold=new Map(), requests=[];
  function pending(key, signal) {return new Promise((resolve,reject)=>{
    const finish=()=>{hold.delete(key);signal?.removeEventListener("abort",abort);resolve({ok:true});};
    const abort=()=>{hold.delete(key);reject(new Error("aborted"));};
    hold.set(key,finish);signal?.addEventListener("abort",abort,{once:true});
  })}
  window.finish=key=>hold.get(key)?.();
  window.requests=requests;
  const waitLoader=key=>({request})=>pending(key,request.signal);
  const save=async({request})=>{const body=await request.formData();requests.push(Object.fromEntries(body));return pending("submit",request.signal);};
  function ForegroundActions() {
    const begin=useBeginUiAction(), lock=useRef(new Set()), [active,setActive]=useState([]);
    async function run(key){
      if(lock.current.has(key))return;
      lock.current.add(key);setActive([...lock.current]);const end=begin();
      try{await pending(key)}finally{end();lock.current.delete(key);setActive([...lock.current]);}
    }
    return <>{["one","two"].map(key=><LoadingSubmitButton key={key} type="button" id={key} pending={active.includes(key)} onClick={()=>run(key)}>{key}</LoadingSubmitButton>)}</>
  }
  function Home(){
    const fetcher=useFetcher(), background=useFetcher(), navigation=useNavigation(), location=useLocation(), guard=useSubmissionGuard();
    const pendingForm=matchesSubmission(navigation,location.pathname,["intent","normal"]);
    const poll=()=>background.load("/poll");
    return <section id="home"><input id="draft" defaultValue="unsaved"/><button id="poll" onClick={poll}>Poll</button>
      <Form method="post" onSubmit={e=>guard(e,pendingForm)}><input name="intent" type="hidden" value="normal"/>
        <LoadingSubmitButton id="normal" pending={pendingForm} name="commit" value="normal-save" type="submit">Save</LoadingSubmitButton></Form>
      <fetcher.Form action="/fetch-submit" method="post" onSubmit={e=>guard(e,fetcher.state!=="idle")}><input name="intent" type="hidden" value="fetch"/>
        <LoadingSubmitButton id="fetch-submit" pending={fetcher.state!=="idle"} name="commit" value="fetch-save" type="submit">Fetch save</LoadingSubmitButton></fetcher.Form>
      <ForegroundActions/>
    </section>
  }
  function Shell(){const [scope,setScope]=useState("staff-a");return <UiLanguageContext.Provider value="en"><GlobalLoadingProvider scope={scope}>
    <nav><Link id="home-link" to="/">Home</Link> <Link id="customers-link" to="/customers">Clients</Link> <Link id="dashboard-link" to="/dashboard">Dashboard</Link>
      <button id="new-scope" onClick={()=>setScope("staff-b")}>New scope</button></nav>
    <main className="j-content"><Outlet/><GlobalRouteSkeleton/></main></GlobalLoadingProvider></UiLanguageContext.Provider>;}
  const router=createMemoryRouter([{path:"/",element:<Shell/>,children:[
    {index:true,element:<Home/>,action:save},
    {path:"customers",loader:waitLoader("customers"),element:<section id="clients">actual clients placeholder fixture</section>},
    {path:"dashboard",loader:waitLoader("dashboard"),element:<section id="dashboard">actual dashboard fixture</section>},
    {path:"poll",loader:waitLoader("poll"),shouldRevalidate:()=>false,element:null},{path:"fetch-submit",action:save,element:null}
  ]}],{initialEntries:["/"]});
  createRoot(document.getElementById("app")).render(<RouterProvider router={router}/>);
`},bundle:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'}}).outputFiles[0].text;
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_BIN||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
 try{
   for(const theme of ["light","dark"])for(const width of [360,390,412,980,1024,1280,1440,1536]){
     const page=await browser.newPage({viewport:{width,height:850}});
     const errs=[];page.on("pageerror",err=>errs.push(err.message));
     await page.route("**/*",r=>r.fulfill({contentType:"text/html",body:'<!doctype html><html data-theme="'+theme+'"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div></body></html>'}));
     await page.goto("https://fixture.invalid/loading");await page.evaluate(()=>localStorage.setItem("jupiter-ui-language","en"));
     await page.addStyleTag({content:fs.readFileSync("app/styles/theme-tokens.css","utf8")+fs.readFileSync("app/styles/loading-state.css","utf8")+
       "\nbody{margin:0;--color-primary:rgb(22,100,170);--color-text-main:"+(theme==="dark"?"#edf2f9":"#172033")+";--bg-surface:"+(theme==="dark"?"#17243a":"#fff")+"} .j-content{padding:8px;min-width:0} nav{display:flex;flex-wrap:wrap;gap:6px;}"});
     await page.addScriptTag({content:bundle});await page.locator("#home").waitFor();
     await page.locator("#draft").fill("preserve");
     await page.locator("#customers-link").click();
     const progress=page.locator(".erp-loading-progress"),skeleton=page.locator(".erp-loading-skeleton-overlay");
     await progress.waitFor();await skeleton.waitFor();
     assert.equal(await progress.getAttribute("aria-valuenow"),null,"indeterminate only");
     assert.equal(await progress.locator("span").evaluate(el=>getComputedStyle(el).backgroundColor),"rgb(22, 100, 170)");
     assert.equal(await skeleton.getAttribute("data-loading-kind"),"list");
     assert.equal(await page.locator("#draft").isVisible(),false,"outgoing form hidden but remains mounted");
     assert.equal(await page.locator("#draft").inputValue(),"preserve");
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"no horizontal overflow");
     await page.locator("#home-link").click();await progress.waitFor({state:"hidden"});await skeleton.waitFor({state:"hidden"});
     assert.equal(await page.locator("#draft").inputValue(),"preserve","aborted navigation retains form");
     await page.locator("#dashboard-link").click();await skeleton.waitFor();assert.equal(await skeleton.getAttribute("data-loading-kind"),"dashboard");
     await page.evaluate(()=>window.finish("dashboard"));await page.locator("#dashboard").waitFor();await progress.waitFor({state:"hidden"});
     assert.equal(await skeleton.count(),0);
     assert.deepEqual(errs,[]);await page.close();
   }
   const page=await browser.newPage({viewport:{width:390,height:850},reducedMotion:"reduce"});
   const errors=[];page.on("pageerror",err=>errors.push(err.message));
   await page.route("**/*",r=>r.fulfill({contentType:"text/html",body:"<!doctype html><html><body><div id='app'></div></body></html>"}));
   await page.goto("https://fixture.invalid/loading");await page.evaluate(()=>localStorage.setItem("jupiter-ui-language","en"));
   await page.addStyleTag({content:fs.readFileSync("app/styles/loading-state.css","utf8")});await page.addScriptTag({content:bundle});await page.locator("#home").waitFor();
   const progress=page.locator(".erp-loading-progress");
   await page.locator("#poll").click();await page.waitForTimeout(250);assert.equal(await progress.count(),0);assert.equal(await page.locator(".erp-loading-skeleton").count(),0);await page.evaluate(()=>window.finish("poll"));
   // Real form route: exact submitter serialization, double-click blocked, no unrelated lock.
   await page.locator("#normal").click();await progress.waitFor();assert.equal(await page.locator("#normal").isDisabled(),true);assert.equal(await page.locator("#fetch-submit").isEnabled(),true);
   await page.locator("#normal").evaluate(el=>{el.click();});assert.deepEqual(await page.evaluate(()=>window.requests),[{intent:"normal",commit:"normal-save"}]);
   await page.evaluate(()=>window.finish("submit"));await progress.waitFor({state:"hidden"});assert.equal(await page.locator("#normal").isEnabled(),true);
   await page.locator("#fetch-submit").click();await progress.waitFor();assert.equal(await page.locator("#fetch-submit").isDisabled(),true);assert.equal(await page.locator("#normal").isEnabled(),true);
   assert.deepEqual(await page.evaluate(()=>window.requests),[{intent:"normal",commit:"normal-save"},{intent:"fetch",commit:"fetch-save"}]);
   await page.evaluate(()=>window.finish("submit"));await progress.waitFor({state:"hidden"});
   // Concurrent user actions remain independently locked and ref-counted.
   await page.locator("#one").click();await page.locator("#two").click();await progress.waitFor();
   assert.equal(await progress.locator("span").evaluate(el=>getComputedStyle(el).animationName),"none");
   await page.evaluate(()=>window.finish("one"));await page.locator("#one").waitFor();assert.equal(await page.locator("#two").isDisabled(),true);assert.equal(await progress.isVisible(),true);
   await page.evaluate(()=>window.finish("two"));await progress.waitFor({state:"hidden"});
   await page.locator("#one").click();await progress.waitFor();await page.locator("#new-scope").click();await progress.waitFor({state:"hidden"});
   await page.evaluate(()=>window.finish("one"));assert.deepEqual(errors,[]); await page.close();
   console.log("PASS actual Event Bus loading UI: 16 viewport/theme cases, scoped navigation cancellation, silent GET polling, exact form submitter, independent locks, reduced motion and scope reset.");
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
