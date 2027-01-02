import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {build} from "esbuild";
import {createRequire} from "node:module";
const root=process.cwd(),dir=fs.mkdtempSync(path.join(os.tmpdir(),"fixture-country-onboarding-"));
fs.symlinkSync(path.join(root,"node_modules"),path.join(dir,"node_modules"),"dir");
const fixtureInstall={name:"installer-readiness-fixture",setup(b){b.onResolve({filter:/tenant-installation\.server$/},()=>({path:"fixture",namespace:"readiness"}));b.onLoad({filter:/.*/,namespace:"readiness"},()=>({contents:"export const installationReady=async env=>env.fixtureReady===true;"}));}};
const native=path.join(dir,"native.cjs");
const stubLanguage={name:"language-fixture",setup(b){b.onResolve({filter:/use-ui-language$/},()=>({path:"fixture",namespace:"language"}));b.onLoad({filter:/.*/,namespace:"language"},()=>({contents:"export const useUiLanguage=()=>({language:globalThis.fixtureLanguage||'en'});"}));}};
try{
 await build({stdin:{contents:'export * from "./app/lib/country-profile-draft";export {loader} from "./app/routes/install";',resolveDir:root},outfile:native,bundle:true,platform:"node",format:"cjs",packages:"external",plugins:[fixtureInstall,stubLanguage]});
 const require=createRequire(import.meta.url),C=require(native);
 assert.equal(C.countryCodes.length,249);assert.equal(new Set(C.countryCodes).size,249);
 for(const country of C.countryCodes){
  const ref=C.countryReference(country),draft=C.suggestCountryDraft(country);
  assert.equal(draft.country_code,country);assert.equal(draft.timezone,ref.timezones.length===1?ref.timezones[0]:"");assert.equal(draft.currency_code,ref.currencies.length===1?ref.currencies[0]:"");assert.equal(draft.phone_dial_code,ref.dialCodes.length===1?ref.dialCodes[0]:"");
 }
 const bd=C.suggestCountryDraft("BD");
 assert.equal(bd.phone_dial_code,"+880");assert.equal(bd.currency_code,"BDT");assert.equal(bd.timezone,"Asia/Dhaka");
 const uk=C.suggestCountryDraft("GB");assert.equal(uk.phone_dial_code,"+44");assert.equal(uk.currency_code,"GBP");assert.equal(uk.timezone,"Europe/London");
 const us=C.suggestCountryDraft("US");assert.equal(us.phone_dial_code,"+1");assert.equal(us.currency_code,"USD");assert.equal(us.timezone,"");
 assert.ok(C.countryReference("US").timezones.length>1);assert.equal(C.suggestCountryDraft("AQ").phone_dial_code,"");
 assert.equal(C.suggestCountryDraft("KW").currency_decimals,"");
 const request=new Request("https://fixture.example.invalid/install",{headers:{"CF-IPCountry":"GB","X-Country":"GB"}});
 assert.equal(C.connectionCountry(request),null);
 const original=new Request(request);Object.defineProperty(original,"cf",{value:{country:"BD",city:"Fixture city",latitude:"0",longitude:"0"}});
 const context={cloudflare:{env:{fixtureReady:true}},verificationRequest:original};
 const result=await C.loader({request,context});assert.deepEqual(result,{countryHint:"BD"});
 assert.deepEqual(await C.loader({request,context:{cloudflare:{env:{fixtureReady:true}}}}),{countryHint:null});
 await assert.rejects(C.loader({request,context:{...context,cloudflare:{env:{fixtureReady:false}}}}),e=>e.status===404);
 for(const country of ["XX","T1","ZZ","A","bd",null]){
  const x=new Request(request);Object.defineProperty(x,"cf",{value:{country}});
  assert.equal(C.connectionCountry(x),null);
 }
 console.log("PASS offline 249-region catalog, all candidate ambiguity gates, existing BD and supported GB/US, unsupported precision, trusted platform hint only, native installer readiness gate");
 if(process.env.COUNTRY_BROWSER_MODULE){
  const browserFile=path.join(dir,"browser.js");
  await build({stdin:{contents:`
import React from "react";import {createRoot} from "react-dom/client";import {createMemoryRouter,RouterProvider} from "react-router";
import Install from "./app/routes/install";import {TenantLocalizationEditor} from "./app/components/TenantLocalizationEditor";
import {suggestTenantLocalization} from "./app/lib/tenant-localization";
const Settings=()=> <TenantLocalizationEditor state={{schemaReady:true,revision:4,profile:{...suggestTenantLocalization("BD"),currency_symbol:"BDT",timezone:"Asia/Dhaka"}}}/>;
window.fixtureMount=(view,lang)=>{globalThis.fixtureLanguage=lang;const router=createMemoryRouter([{path:"/",Component:view==="install"?Install:Settings,loader:()=>({countryHint:"BD"})}]);createRoot(document.getElementById("root")).render(<RouterProvider router={router}/>);};
`,resolveDir:root,loader:"tsx"},outfile:browserFile,bundle:true,jsx:"automatic",platform:"browser",format:"iife",define:{"process.env.NODE_ENV":'"production"'},plugins:[fixtureInstall,stubLanguage]});
  const {chromium}=require(process.env.COUNTRY_BROWSER_MODULE);const browser=await chromium.launch({headless:true,executablePath:process.env.COUNTRY_BROWSER_BIN,args:["--no-sandbox","--disable-dev-shm-usage"]});
  try{
   for(const {width,lang,view,dark} of [{width:360,lang:"en",view:"install",dark:false},{width:1440,lang:"en",view:"install",dark:true},{width:360,lang:"bn",view:"settings",dark:true},{width:1440,lang:"en",view:"settings",dark:false}]){
    const page=await browser.newPage({viewport:{width,height:960}});page.on("pageerror",e=>console.error("Fixture browser error",e.message));await page.route("**/*",r=>r.abort());
    await page.setContent('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font:15px system-ui;padding:12px;background:'+(dark?'#13294b':'#f3f6fa')+';color:'+(dark?'#fff':'#173047')+'}label{display:grid;gap:4}input,textarea,select{box-sizing:border-box;max-width:100%;min-height:40px;font:inherit;min-width:0}button{min-height:40px}#root{max-width:100%;}</style></head><body><div id="root"></div></body></html>');
    await page.addScriptTag({path:browserFile});await page.evaluate(([view,lang])=>window.fixtureMount(view,lang),[view,lang]);
    const country=page.getByLabel(lang==="bn"?"দেশ / অঞ্চল":"Country / territory",{exact:true});await country.waitFor({timeout:5000});
    assert.equal(await country.inputValue(),"BD");assert.equal(await country.locator("option").count(),250);
    const dial=page.getByLabel(view==="install"?"Dial code":"International dial code",{exact:true}),zone=page.getByLabel(view==="install"?"IANA time zone":"Time zone (IANA)",{exact:true});
    assert.equal(await dial.inputValue(),"+880");assert.equal(await zone.inputValue(),"Asia/Dhaka");
    if(view==="settings")assert.equal(await page.getByLabel("Currency symbol",{exact:true}).inputValue(),"BDT");
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    if(process.env.COUNTRY_PROOF_DIR)await page.screenshot({path:path.join(process.env.COUNTRY_PROOF_DIR,view+"-"+width+"-"+lang+"-"+(dark?"dark":"light")+".png"),fullPage:true});
    await country.selectOption("US");assert.equal(await dial.inputValue(),"+1");assert.equal(await zone.inputValue(),"");
    await zone.fill("America/New_York");assert.equal(await zone.inputValue(),"America/New_York");
    await country.selectOption("GB");assert.equal(await dial.inputValue(),"+44");assert.equal(await zone.inputValue(),"Europe/London");
    await dial.fill("+45");assert.equal(await dial.inputValue(),"+45"); // explicit override remains editable
    await country.selectOption("AQ");assert.equal(await dial.inputValue(),"");
    await page.close();
   }
   console.log("PASS real Chromium native installer/settings country changes, original saved profile, editable fallback, 360/1440 EN/BN light/dark synthetic fixture");
  }finally{await browser.close();}
 }
}finally{fs.rmSync(dir,{recursive:true,force:true});}
