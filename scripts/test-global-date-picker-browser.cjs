// Actual shared React picker with synthetic forms. No credentials or network API access.
const assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {chromium}=require("playwright"),esbuild=require("esbuild");
const root=path.resolve(__dirname,"..");
const shell=fs.readFileSync(path.join(root,"app/root.tsx"),"utf8");
assert.equal((shell.match(/<GlobalDatePicker\s*\/>/g)||[]).length,1,"Single global root enhancer");
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"jupiter-calendar-"));
 let browser;
 try{
  await esbuild.build({
   stdin:{contents:`
    import React,{useState} from "react";
    import {createRoot} from "react-dom/client";
    import {MemoryRouter,Link} from "react-router";
    import {GlobalDatePicker} from "./app/components/GlobalDatePicker";
    import {selectLanguage} from "./app/lib/use-ui-language";
    localStorage.setItem("jupiter-ui-language","en");
    function Fixture(){
      const [date,setDate]=useState("2026-12-20"),[events,setEvents]=useState(0),[dynamic,setDynamic]=useState(false),[dark,setDark]=useState(false),[drawer,setDrawer]=useState(false);
      return <div id="shell" data-theme={dark?"dark":"light"} style={{"--ws-card":dark?"#182234":"#ffffff","--ws-ink":dark?"#f1f5f9":"#152235","--ws-sky":"#006d97","--ws-violet":"#8c258e",padding:12,minHeight:1200,fontFamily:"sans-serif"}}>
       <button id="switch" onClick={()=>setDark(v=>!v)}>Theme</button><button id="bn" onClick={()=>selectLanguage("bn")}>Bangla</button>
       <button id="insert" onClick={()=>setDynamic(true)}>New date field</button><Link to="/other">Other route</Link>
       <form id="fixture" onSubmit={e=>e.preventDefault()}>
         <label>Controlled <input id="controlled" type="date" name="date" value={date} min="2026-12-15" max="2027-02-28" onChange={e=>{setDate(e.target.value);setEvents(v=>v+1)}} required/></label>
         <output id="controlled-value">{date}</output><output id="change-count">{events}</output>
         <label>Birthday <input id="birthday" type="date" name="birthday" defaultValue="1990-01-31" max="2026-12-31"/></label>
         <label>Datetime <input id="datetime" type="datetime-local" name="meeting" defaultValue="2026-12-20T14:35" min="2026-12-20T10:00" max="2027-02-01T18:00"/></label>
         <label>Step <input id="step" name="step" type="date" min="2026-12-01" max="2026-12-31" step="7" defaultValue="2026-12-08"/></label>
         <input id="readonly" type="date" readOnly defaultValue="2026-12-20"/>
         <fieldset disabled><input id="disabled" type="datetime-local" defaultValue="2026-12-20T12:00"/></fieldset>
         {dynamic&&<input id="dynamic" name="dynamic" type="date"/>}
         <button id="reset" type="reset">Reset</button>
       </form>
       <button id="modal-open" onClick={()=>document.querySelector("dialog").showModal()}>Modal</button>
       <dialog><div style={{height:100,overflow:"hidden"}}><label>Modal date <input id="modal-date" type="date" form="fixture" name="modal" defaultValue="2026-02-28"/></label></div><button type="button" onClick={()=>document.querySelector("dialog").close()}>Close modal</button></dialog>
       <button id="drawer-open" onClick={()=>setDrawer(true)}>Drawer</button>
       {drawer&&<div role="dialog" style={{position:"fixed",inset:0,zIndex:10000,background:"rgba(0,0,0,.4)",display:"grid",placeItems:"center"}}><section style={{background:"white",padding:10,overflow:"hidden"}}><input id="drawer-date" type="date" defaultValue="2026-12-20"/><button type="button" onClick={()=>setDrawer(false)}>Close drawer</button></section></div>}
       <GlobalDatePicker/>
      </div>
    }
    createRoot(document.getElementById("root")).render(<MemoryRouter><Fixture/></MemoryRouter>);
   `,resolveDir:root,loader:"tsx",sourcefile:"date-picker-fixture.tsx"},
   bundle:true,outfile:path.join(dir,"fixture.js"),platform:"browser",format:"iife",logLevel:"silent"
  });
  fs.writeFileSync(path.join(dir,"index.html"),'<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fixture.css"><style>body{margin:0}label{display:block;margin:9px 0}input,button{font:inherit}input{min-height:38px;max-width:100%}dialog{max-width:calc(100% - 26px)}#shell{background:var(--ws-card);color:var(--ws-ink)}</style><div id="root"></div><script src="/fixture.js"></script></html>');
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.BROWSER_BIN||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  const fixtureRoute=route=>{
   const url=new URL(route.request().url());
   if(url.origin!=="https://calendar-fixture.invalid")return route.abort();
   const f=url.pathname==="/fixture.js"?"fixture.js":url.pathname==="/fixture.css"?"fixture.css":"index.html";
   return route.fulfill({body:fs.readFileSync(path.join(dir,f)),contentType:f.endsWith(".js")?"application/javascript":f.endsWith(".css")?"text/css":"text/html"});
  };
  await page.route("**/*",fixtureRoute);
  await page.goto("https://calendar-fixture.invalid/");
  const pop=page.locator(".erp-calendar-picker");
  const open=async id=>{await page.locator(id).click();await pop.waitFor({state:"visible"});};
  const day=async key=>pop.locator(`button[data-day="${key}"]`);
  const hidden=async()=>pop.waitFor({state:"hidden"});
  const value=async selector=>page.locator(selector).inputValue();
  await open("#controlled");
  assert.equal(await page.locator("#controlled").getAttribute("aria-expanded"),"true");
  assert.equal(await (await day("2026-12-14")).isDisabled(),true);
  await (await day("2026-12-21")).click();await hidden();
  assert.equal(await value("#controlled"),"2026-12-21");assert.equal(await page.locator("#controlled-value").innerText(),"2026-12-21");
  assert.equal(await page.locator("#change-count").innerText(),"1");
  assert.equal(await page.locator("#controlled").evaluate(e=>document.activeElement===e),true);
  await open("#controlled");
  await pop.getByRole("button",{name:"Clear",exact:true}).click();await hidden();
  assert.equal(await value("#controlled"),"");assert.equal(await page.locator("#controlled").evaluate(e=>e.validity.valueMissing),true);
  await open("#controlled");assert.equal(await pop.getByRole("combobox",{name:"Month",exact:true}).count(),1);
  await pop.getByRole("combobox",{name:"Year",exact:true}).selectOption("2027");
  await pop.getByRole("combobox",{name:"Month",exact:true}).selectOption("2");
  await (await day("2027-02-28")).click();await hidden();
  assert.equal(await value("#controlled"),"2027-02-28");
  await open("#birthday");await pop.getByRole("combobox",{name:"Year",exact:true}).selectOption("1992");await pop.getByRole("combobox",{name:"Month",exact:true}).selectOption("2");await (await day("1992-02-29")).click();await hidden();assert.equal(await value("#birthday"),"1992-02-29");
  await open("#datetime");await (await day("2026-12-22")).click();assert.equal(await value("#datetime"),"2026-12-20T14:35");await pop.getByRole("button",{name:"Apply",exact:true}).click();await hidden();assert.equal(await value("#datetime"),"2026-12-22T14:35");
  await open("#step");assert.equal(await (await day("2026-12-09")).isDisabled(),true);assert.equal(await (await day("2026-12-15")).isEnabled(),true);await (await day("2026-12-15")).click();await hidden();assert.equal(await value("#step"),"2026-12-15");
  assert.equal(await page.locator("#fixture").evaluate(f=>new FormData(f).get("meeting")),"2026-12-22T14:35");
  await open("#datetime");await (await day("2026-12-20")).click();
  await pop.locator('input[type="time"]').fill("09:00");
  assert.equal(await pop.getByRole("button",{name:"Apply",exact:true}).isDisabled(),true);
  assert.equal(await value("#datetime"),"2026-12-22T14:35");
  await pop.locator('input[type="time"]').fill("10:05");
  await pop.getByRole("button",{name:"Apply",exact:true}).click();await hidden();
  assert.equal(await value("#datetime"),"2026-12-20T10:05");

  await page.locator("#readonly").click();assert.equal(await pop.count(),0);
  assert.equal(await page.locator("#disabled").isDisabled(),true);
  await page.locator("#insert").click();await open("#dynamic");await pop.getByRole("button",{name:"Today",exact:true}).click();await hidden();const today=await page.evaluate(()=>{let n=new Date();return [n.getFullYear(),String(n.getMonth()+1).padStart(2,"0"),String(n.getDate()).padStart(2,"0")].join("-")});assert.equal(await value("#dynamic"),today);
  await open("#dynamic");await pop.getByRole("button",{name:"+30 Days",exact:true}).click();await hidden();const plus=await page.evaluate(()=>{let n=new Date();n.setDate(n.getDate()+30);return [n.getFullYear(),String(n.getMonth()+1).padStart(2,"0"),String(n.getDate()).padStart(2,"0")].join("-")});assert.equal(await value("#dynamic"),plus);
  await open("#dynamic");await page.locator("#dynamic").evaluate(input=>{input.value="2027-01-10";input.dispatchEvent(new Event("input",{bubbles:true}));});await hidden();assert.equal(await value("#dynamic"),"2027-01-10");
  await open("#dynamic");await page.locator("#dynamic").evaluate(input=>input.readOnly=true);await hidden();await page.locator("#dynamic").evaluate(input=>input.readOnly=false);
  await page.locator("#dynamic").focus();await page.keyboard.press("Alt+ArrowDown");await pop.waitFor({state:"visible"});await page.keyboard.press("Escape");await hidden();
  await open("#dynamic");await page.locator("#switch").click();await hidden();
  await page.setViewportSize({width:320,height:650});
  await open("#dynamic");assert.equal(await pop.getAttribute("data-theme"),"dark");
  assert.equal(await pop.evaluate(el=>getComputedStyle(el).getPropertyValue("--calendar-primary").trim()),"#006d97");
  const bounds=await pop.boundingBox();assert.ok(bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=320&&bounds.y+bounds.height<=650);
  await page.keyboard.press("Escape");await hidden();
  await page.locator("#bn").click();await open("#dynamic");assert.equal(await pop.getByRole("button",{name:"আজ",exact:true}).count(),1);assert.equal(await pop.getByRole("button",{name:"+৩০ দিন",exact:true}).count(),1);await page.keyboard.press("Escape");await hidden();
  await page.locator("#modal-open").click();await open("#modal-date");const modalBounds=await pop.boundingBox();assert.ok(modalBounds.x>=0&&modalBounds.x+modalBounds.width<=320&&modalBounds.y>=0&&modalBounds.y+modalBounds.height<=650);await (await day("2026-02-27")).click();await hidden();assert.equal(await page.locator("#fixture").evaluate(f=>new FormData(f).get("modal")),"2026-02-27");
  const touch=await browser.newPage({viewport:{width:320,height:650},isMobile:true,hasTouch:true,deviceScaleFactor:1});
  await touch.route("**/*",fixtureRoute);await touch.goto("https://calendar-fixture.invalid/");
  await touch.locator("#controlled").tap();
  const touchPop=touch.locator(".erp-calendar-picker");await touchPop.waitFor({state:"visible"});
  await touchPop.locator('button[data-day="2026-12-22"]').tap();await touchPop.waitFor({state:"hidden"});
  assert.equal(await touch.locator("#controlled").inputValue(),"2026-12-22");
  await touch.close();
  const fallback=await browser.newPage({viewport:{width:360,height:640}});
  await fallback.addInitScript(()=>{Object.defineProperty(HTMLElement.prototype,"showPopover",{configurable:true,value:undefined});Object.defineProperty(HTMLElement.prototype,"hidePopover",{configurable:true,value:undefined});});
  await fallback.route("**/*",fixtureRoute);await fallback.goto("https://calendar-fixture.invalid/");
  await fallback.locator("#drawer-open").click();await fallback.locator("#drawer-date").click();
  const fallbackPop=fallback.locator(".erp-calendar-picker");await fallbackPop.waitFor({state:"visible"});
  assert.ok(Number(await fallbackPop.evaluate(el=>getComputedStyle(el).zIndex))>10000);
  await fallbackPop.locator('button[data-day="2026-12-21"]').click();await fallbackPop.waitFor({state:"hidden"});
  assert.equal(await fallback.locator("#drawer-date").inputValue(),"2026-12-21");await fallback.close();
  console.log("PASS calendar native form values, single controlled change, min/max/step, leap year, datetime, quick actions, dynamic fields, disabled/read-only, keyboard, BN/EN, mobile touch and modal.");
 }finally{await browser?.close();fs.rmSync(dir,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1});
