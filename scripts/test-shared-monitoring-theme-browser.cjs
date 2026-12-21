// Isolated real React route fixture. No production sessions or network.
const {chromium}=require("playwright");
const {buildPreview}=require("./client-roster-preview.cjs");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),http=require("node:http");
const assert=require("node:assert/strict");
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"jupiter-shared-roster-"));let browser,server;
 try{
  await buildPreview(dir,{brandPages:true});
  server=http.createServer((req,res)=>{
   const target=new URL(req.url,"http://fixture.invalid").pathname==="/app.js"?"app.js":"index.html";
   res.setHeader("content-type",target==="app.js"?"application/javascript":"text/html");
   res.end(fs.readFileSync(path.join(dir,target)));
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const origin="http://127.0.0.1:"+server.address().port;
  browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  const context=await browser.newContext({viewport:{width:1320,height:850}});
  await context.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await context.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.message));
  const ids={monitoring:"monitoring-list-table",customers:"customer-list-table",billing:"billing-list-table"};
  const visit=async(view,theme="light",language="en")=>{
   await page.goto(origin+"/?page="+view+"&theme="+theme+"&language="+language);
   const table=page.locator("#"+ids[view]+"[data-flat-ledger=true]");
   await table.waitFor({state:"visible"});return table;
  };
  const tab=await visit("monitoring");
  await tab.locator("thead [data-staff-pinned]").first().waitFor();
  await page.evaluate(()=>{
   const suffix=location.host+"."+encodeURIComponent("fixture:admin");
   localStorage.setItem("jupiter.staff-grid.v1."+suffix+".billing",JSON.stringify({hidden:["ledger-name"],order:[],widths:{}}));
   localStorage.setItem("jupiter.staff-grid.v2."+suffix+".shared",JSON.stringify({hidden:["ledger-vat"],order:[],widths:{"ledger-name":168}}));
   localStorage.setItem("jupiter-list-columns:v4:clients:0",JSON.stringify(["c2"]));
   window.dispatchEvent(new Event("jupiter-shared-ledger-profile"));
  });
  for(const theme of ["light","dark"])for(const language of ["en","bn"]){
   for(const view of Object.keys(ids)){
    const table=await visit(view,theme,language);
    await table.locator("thead [data-staff-pinned]").first().waitFor();
    const geometry=await table.evaluate(async t=>{
     const scroll=t.closest(".client-roster-wrap");scroll.scrollLeft=0;
     await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
     const first=t.querySelector("thead th[data-staff-first]"),row=t.querySelector("tbody tr[data-client-id]"),cell=row?.querySelector("[data-staff-first]");
     const name=t.querySelector("thead [data-ledger-key=name]");
     const left=first.getBoundingClientRect().left;scroll.scrollLeft=240;
     await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
     const box=first.getBoundingClientRect(),body=cell?.getBoundingClientRect(),s=getComputedStyle(first);
     const visible=t.querySelector("thead [data-ledger-key=vat]");
     return {left,shift:Math.abs(box.left-left),alignment:body?Math.abs(body.left-box.left):999,width:box.width,nowrap:s.whiteSpace,paper:s.backgroundColor,ink:s.color,nameWidth:name?.getBoundingClientRect().width,vatHidden:!visible||visible.getBoundingClientRect().width===0,overflow:document.documentElement.scrollWidth-innerWidth,legacy:Object.keys(localStorage).some(k=>k.startsWith("jupiter.staff-grid.v1.")||k.startsWith("jupiter-list-columns:v4:clients:"))};
    });
    assert.ok(geometry.width>=36&&geometry.nowrap==="nowrap",view+" sticky heading width "+JSON.stringify(geometry));
    assert.ok(geometry.shift<=2&&geometry.alignment<=2,view+" pinned heading/cell alignment "+JSON.stringify(geometry));
    assert.ok(geometry.vatHidden&&Math.abs(geometry.nameWidth-168)<=2&&!geometry.legacy,view+" shared profile "+JSON.stringify(geometry));
    assert.ok(geometry.overflow<=2,view+" no page overflow "+JSON.stringify(geometry));
    assert.notEqual(geometry.paper,geometry.ink);
    assert.notEqual(geometry.paper,"rgb(30, 41, 59)","Retired dark header must not recur");
   }
  }
  await page.setViewportSize({width:390,height:844});
  for(const view of Object.keys(ids)){
   await visit(view,"light","bn");
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth<=2),view+" mobile page must not overflow");
  }
  assert.deepEqual(errors,[]);console.log("PASS shared three-list profile, stale preference retirement, sticky scrolling, light/dark BN/EN desktop and mobile fixture");
 }finally{await browser?.close();if(server)await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
