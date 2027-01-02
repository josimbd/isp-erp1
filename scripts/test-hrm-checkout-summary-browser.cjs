// Actual StaffAttendancePunch + StaffSelfSummary browser integration with
// synthetic HTTP, camera and GPS boundaries; no live staff data or writes.
const assert=require('node:assert/strict');
const http=require('node:http');
const path=require('node:path');
const esbuild=require('esbuild');
const {chromium}=require('playwright');
const repo=path.resolve(__dirname,'..');
async function main(){
 const bundle=await esbuild.build({stdin:{contents:`
 import React from "react";
 import {createRoot} from "react-dom/client";
 import Attendance from "./app/components/StaffAttendancePunch.tsx";
 createRoot(document.getElementById("root")).render(<Attendance/>);
 `,loader:'jsx',resolveDir:repo},bundle:true,platform:'browser',format:'iife',write:false,loader:{'.css':'empty'},plugins:[{name:'synthetic-attendance-boundaries',setup(build){
  build.onResolve({filter:/use-ui-language$/},()=>({path:'language',namespace:'attendance-fixture'}));
  build.onResolve({filter:/StaffDocumentsPanel$/},()=>({path:'documents',namespace:'attendance-fixture'}));
  build.onLoad({filter:/.*/,namespace:'attendance-fixture'},args=>({contents:args.path==='language'?'export const useUiLanguage=()=>({language:"en",t:v=>v});':'export default function Documents(){return null;}'}));
 }}]});
 const server=http.createServer((req,res)=>{
  if(req.url==='/app.js'){res.writeHead(200,{'Content-Type':'application/javascript','Cache-Control':'no-store'});res.end(bundle.outputFiles[0].text);}
  else if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});res.end('<!doctype html><div id="root"></div><script src="/app.js"></script>');}
  else {res.writeHead(404);res.end();}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.CHROMIUM_EXECUTABLE_PATH||undefined,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--disable-dev-shm-usage']});
  const context=await browser.newContext({permissions:['camera','geolocation'],geolocation:{latitude:1,longitude:1}});
  const page=await context.newPage();page.setDefaultTimeout(15000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.clock.install({time:new Date('2026-11-29T11:15:00Z')});
  const date='2026-11-29',month=date.slice(0,7),inTime=date+'T09:00:00.000+06:00',outTime=date+'T17:15:00.000+06:00';
  let checkedOut=false,overviewReads=0,posts=0,uncertain=false;
  const row=()=>({id:1,date,status:'present',check_in:inTime,check_out:checkedOut?outTime:null,gross_hours:checkedOut?8.25:0,break_minutes:0,work_hours:checkedOut?8.25:0,overtime_hours:checkedOut?.25:0});
  const punches=()=>[{id:1,occurred_at:inTime,punch_type:'check_in',source:'Mobile GPS',processing_status:'processed'},...(checkedOut?[{id:2,occurred_at:outTime,punch_type:'check_out',source:'Mobile GPS',processing_status:'processed'}]:[])];
  await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin!==origin)return route.abort();
   if(url.pathname==='/api/hrm/attendance'){
    if(req.method()==='POST'){
     posts++;assert.match(req.headers()['content-type'],/multipart\/form-data/);assert.match(req.postData()||'',/check_out/);
     checkedOut=true;
     return route.fulfill({status:uncertain?202:200,json:{success:true,reconciled:!uncertain,requires_review:uncertain,review_queued:false,location:'Fixture',location_verification:'verified',at:outTime}});
    }
    assert.equal(url.searchParams.get('month'),month);return route.fulfill({json:{success:true,attendance:[row()],punches:punches(),sharedKiosk:false}});
   }
   if(url.pathname==='/api/hrm/my-overview'){
    overviewReads++;assert.equal(url.searchParams.get('month'),month);
    return route.fulfill({json:{success:true,month,staff_id:1,staff_name:'Fixture',can_view_documents:false,can_view_weekly_off:false,can_view_salary:false,scheduled_weekly_off_dates:[],salary:null,summary:{present_days:1,absent_days:0,needs_roster_days:0,weekly_off_days:null,leave_days:0,work_hours:row().work_hours,break_minutes:0,scheduled_working_days:null},days:[row()]}});
   }
   return route.continue();
  });
  await page.goto(origin);await page.locator('tbody tr').filter({hasText:date}).waitFor();
  const report=page.locator('tbody tr').filter({hasText:date});
  assert.match(await report.innerText(),/0\.00/);assert.equal(overviewReads,1);
  await page.locator('button[data-punch="check_out"]:not([disabled])').click();
  await page.waitForFunction(()=>document.querySelector('tbody tr')?.textContent?.includes('8.25')&&document.querySelector('tbody tr')?.textContent?.includes('17:15'));
  assert.equal(posts,1);assert.ok(overviewReads>=2);assert.match(await report.innerText(),/8\.25/);
  assert.equal(await page.locator('input[type=month]').inputValue(),month);
  assert.deepEqual(errors,[]);
  uncertain=true;checkedOut=false;await page.reload();
  await page.locator('button[data-punch="check_out"]:not([disabled])').click();
  await page.getByText("Summary not confirmed. Contact HR before retrying.",{exact:false}).waitFor();
  assert.equal(posts,2);assert.equal(await page.getByText("HR review pending",{exact:false}).count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS actual GPS checkout: persisted punch re-fetches same-month attendance summary and renders updated hours without changing month');
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
