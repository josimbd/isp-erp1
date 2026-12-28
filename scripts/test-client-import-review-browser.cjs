const assert = require("node:assert/strict");
const {build} = require("esbuild");
const {chromium} = require("playwright");
const fs = require("node:fs");
const path = require("node:path");

async function run(){
  const bundle=await build({
    stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
      import {createRoot} from "react-dom/client";
      import {createMemoryRouter,RouterProvider} from "react-router";
      import ImportPage from "./app/routes/customers.bulk-import";
      const router=createMemoryRouter([{path:"/customers/bulk-import",Component:ImportPage,loader:()=>({
        settings:{pdf_enabled:0,max_bulk_import_rows:5000,duplicate_mode:"update",revision:1},admin:true,wizard:true,canCommit:true,routers:[]
      })}],{initialEntries:["/customers/bulk-import"]});
      createRoot(document.getElementById("root")).render(<RouterProvider router={router}/>);
    `},
    bundle:true,write:false,outdir:"fixture",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
    plugins:[{name:"local-import-review",setup(b){
      b.onResolve({filter:/\.server$/},a=>({path:a.path,namespace:"server-fixture"}));
      b.onLoad({filter:/.*/,namespace:"server-fixture"},()=>({contents:"module.exports={}"}));
      b.onResolve({filter:/client-import-files\.client$/},a=>({path:a.path,namespace:"csv-fixture"}));
      b.onLoad({filter:/.*/,namespace:"csv-fixture"},()=>({
        contents:`import {csvTable} from "./app/lib/client-import"; export async function readImportFile(file,limit){if(!file.name.endsWith(".csv"))throw Error("CSV fixture only");return csvTable(await file.text(),limit)}`,
        resolveDir:process.cwd()
      }));
    }}]
  });
  const js=bundle.outputFiles.find(f=>f.path.endsWith(".js")).text;
  const css=bundle.outputFiles.find(f=>f.path.endsWith(".css")).text;
  const csv=["PPPoE ID,Client Name,Customer Code,Old Customer ID",",Existing fixture,,00007190",...Array.from({length:249},(_,i)=>"new-fixture-"+i+",New fixture "+i+",,"),",Duplicate target,KNOWN-LATEST,",",Unknown legacy,,UNLINKED"].join("\n");
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  try{
    for(const width of [320,390,1440]){
      const page=await browser.newPage({viewport:{width,height:900}});
      const previews=[],commits=[],errors=[];
      page.on("pageerror",e=>errors.push(e.message));
      await page.route("**/*",async route=>{
        const req=route.request(),url=new URL(req.url());
        if(url.origin!=="https://fixture.test"){await route.abort();return;}
        if(url.pathname==="/api/customers-bulk-preview"){
          const body=req.postDataJSON();
          if(body.operation==="preview"){
            previews.push(body);
            return route.fulfill({json:{rows:body.rows.map(row=>row.legacy_client_code==="UNLINKED"?{decision:"review",issues:["Identifier unavailable"]}:row.legacy_client_code==="00007190"||row.client_code==="KNOWN-LATEST"?{decision:"update",issues:[],match_ref:17}:{decision:"create",issues:[]})}});
          }
          assert.equal(body.operation,"commit");
          commits.push(body);
          return route.fulfill({json:{rows:body.rows.map(row=>({decision:row.expected_decision,issues:[]}))}});
        }
        return route.fulfill({contentType:"text/html",body:'<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'});
      });
      await page.goto("https://fixture.test");
      await page.addStyleTag({content:"*{box-sizing:border-box}body{margin:0;font-family:system-ui}"+css});
      await page.addScriptTag({content:js});
      const template=await page.getByRole("link",{name:"Download CSV template"}).getAttribute("href");
      assert.ok(decodeURIComponent(template).includes(",Legacy Client Code,"));
      await page.getByLabel("Source file",{exact:true}).setInputFiles({name:"synthetic-import.csv",mimeType:"text/csv",buffer:Buffer.from(csv)});
      assert.equal(await page.getByLabel("Map Old Customer ID",{exact:true}).inputValue(),"legacy_client_code");
      await page.getByRole("button",{name:"Check duplicates and preview",exact:true}).click();
      try{await page.getByText("250 ready · 1 skipped · 1 need review",{exact:true}).waitFor();}
      catch(error){console.error({width,previewRequests:previews.length,status:await page.getByRole("status").allTextContents(),alerts:await page.getByRole("alert").allTextContents(),errors});throw error}
      assert.equal(previews.length,2);
      assert.equal(previews[0].rows[0].legacy_client_code,"00007190");
      assert.equal(previews[1].rows[0].client_code,"KNOWN-LATEST");
      await page.getByText("Edit a source row",{exact:true}).click();
      assert.equal(await page.getByLabel("Legacy Client Code",{exact:true}).inputValue(),"00007190");
      const head=page.getByRole("columnheader",{name:"Legacy Client Code",exact:true});
      await head.scrollIntoViewIfNeeded();
      assert.equal(await head.evaluate(el=>getComputedStyle(el).whiteSpace),"nowrap");
      const bounds=await page.locator(".bulk-client").evaluate(el=>({
        right:el.getBoundingClientRect().right,scroll:document.documentElement.scrollWidth,viewport:innerWidth,
        tables:[...el.querySelectorAll(".bulk-scroll")].map(table=>({right:table.getBoundingClientRect().right,left:table.getBoundingClientRect().left})),
        overflow:[...el.querySelectorAll("input,select,button,fieldset,label")].filter(item=>!item.closest(".bulk-scroll")&&item.getClientRects().length&&(item.getBoundingClientRect().right>innerWidth+1||item.getBoundingClientRect().left< -1)).map(item=>({tag:item.tagName,type:item.type,label:item.getAttribute("aria-label"),right:item.getBoundingClientRect().right,left:item.getBoundingClientRect().left}))
      }));
      assert.ok(bounds.right<=width+1&&bounds.scroll<=width+1&&bounds.tables.every(t=>t.right<=width+1&&t.left>=-1),JSON.stringify({width,bounds}));
      if(process.env.IMPORT_SCREENSHOT_DIR){
        fs.mkdirSync(process.env.IMPORT_SCREENSHOT_DIR,{recursive:true});
        await page.screenshot({path:path.join(process.env.IMPORT_SCREENSHOT_DIR,"import-review-"+width+".png"),fullPage:true});
      }
      await page.getByRole("button",{name:"Import ready rows",exact:true}).click();
      await page.getByText("Import complete.",{exact:true}).waitFor();
      assert.equal(commits.length,1);
      assert.equal(commits[0].rows.length,250);
      assert.deepEqual(commits[0].rows[0],{legacy_client_code:"00007190",name:"Existing fixture",expected_decision:"update",expected_match_ref:17});
      assert.ok(commits[0].rows.slice(1).every(row=>row.expected_decision==="create"&&row.expected_match_ref===undefined));
      assert.ok(commits[0].rows.every(row=>row.client_code!=="KNOWN-LATEST"&&row.legacy_client_code!=="UNLINKED"));
      assert.deepEqual(errors,[]);
      await page.close();
    }
  }finally{await browser.close()}
  console.log("PASS actual import UI at 320/390/1440: exact old-code text, two-chunk duplicate preview, scoped review target in inert commit, contained tables; no external traffic.");
}
run().catch(error=>{console.error(error);process.exitCode=1});
