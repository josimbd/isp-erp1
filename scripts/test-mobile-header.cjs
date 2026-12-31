// Run from the patched ERP checkout. Uses the real React routes with synthetic loaders.
// Only the two local preview files are served. No production session, API or D1 access.
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), http = require("node:http");
const {chromium} = require("playwright");
const {buildPreview} = require("./client-roster-preview.cjs");
const header = ".j-topbar > .j-header-shortcuts";
const pending = '[data-dash-card="status"]:has([data-dash-card="pending-clients"])';
const shortcuts = [["routers","/modules/mikrotik"],["newClient","/customers/new"],
  ["receive","/billing/collections"],["support","/support"]];
const count = "a[data-status=pending] b";
const failures = [];
let passed = 0;

async function check(name,fn){
  try { await fn(); console.log("PASS",name); passed++; }
  catch(e){ console.error("FAIL",name,e.message); failures.push(name); }
}
async function checkDots(trigger,theme){
  const dock=await trigger.evaluate(el=>!!el.closest(".j-staff-dock"));
  const dot=trigger.locator(dock?"svg":".j-more-dots");
  await dot.waitFor();
  if(dock){
    assert.equal(await dot.locator("circle").count(),3);
    if(theme==="dark")return;
  }else{
    const result=await dot.evaluate(el=>{
      const mark=getComputedStyle(el,"::before"),box=el.getBoundingClientRect();
      return {size:parseFloat(mark.width),fill:mark.backgroundColor,shadow:mark.boxShadow,
        css:getComputedStyle(el).color,visible:box.width>=16&&box.height>=16,content:mark.content};
    });
    if(theme==="dark"){ assert.equal(result.content,"none"); return; }
    assert.ok(result.visible&&result.size>=4);
    assert.equal(result.fill,result.css);
    assert.match(result.shadow,/-6px 0px.* 6px 0px/);
  }
  // Measure all three painted dots on the actual button, including inherited CSS.
  const image=await trigger.screenshot({scale:"css",animations:"disabled"});
  const ratios=await dot.evaluate(async(el,png)=>{
    const img=new Image(); img.src="data:image/png;base64,"+png; await img.decode();
    const canvas=document.createElement("canvas");canvas.width=img.width;canvas.height=img.height;
    const ctx=canvas.getContext("2d");ctx.drawImage(img,0,0);
    const rect=el.getBoundingClientRect(),parent=el.closest("button,summary").getBoundingClientRect();
    const x=Math.floor(rect.x-parent.x+rect.width/2),y=Math.floor(rect.y-parent.y+rect.height/2);
    function lum(i,j){
      const rgb=Array.from(ctx.getImageData(i,j,1,1).data).slice(0,3).map(v=>v/255)
        .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
      return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2]+.05;
    }
    const spacing=el.tagName.toLowerCase()==="svg"?rect.width/3:6;
    return [-spacing,0,spacing].map(dx=>{
      const bg=lum(Math.round(x+dx),y+5),fg=lum(Math.round(x+dx),y);
      return Math.max(bg,fg)/Math.min(bg,fg);
    });
  },image.toString("base64"));
  assert.ok(ratios.every(n=>n>=3),"Contrast ratios "+ratios.join(", "));
  return Math.min(...ratios);
}
async function run(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"erp-mobile-"));
  let browser,server;
  try{
    await buildPreview(dir,{brandPages:true});
    // Serve only the generated fixture from loopback. Avoid repeatedly copying
    // the multi-megabyte bundle through the browser's interception/CDP pipe.
    // External URLs remain blocked; no production APIs or sessions are used.
    const files=new Map([
      ["/",{body:fs.readFileSync(path.join(dir,"index.html")),type:"text/html; charset=utf-8"}],
      ["/app.js",{body:fs.readFileSync(path.join(dir,"app.js")),type:"application/javascript; charset=utf-8"}]
    ]);
    server=http.createServer((req,res)=>{
      const u=new URL(req.url,"http://127.0.0.1");
      const file=req.method==="GET"?files.get(u.pathname):undefined;
      if(!file){res.writeHead(404);res.end();return;}
      res.writeHead(200,{"Content-Type":file.type,"Content-Length":file.body.length,"Cache-Control":"no-store"});
      res.end(file.body);
    });
    await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
    const origin="http://127.0.0.1:"+server.address().port;
    const launch=()=>chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.BROWSER_BIN||undefined});
    const errors=[];
    async function createPage(activeBrowser=browser,mobile=true){
      const target=await activeBrowser.newPage({isMobile:mobile,hasTouch:mobile,deviceScaleFactor:mobile?2:1,serviceWorkers:"block"});
      target.on("pageerror",err=>errors.push(err.message));
      target.setDefaultTimeout(5000);
      await target.route("**/*",route=>{
        const u=new URL(route.request().url());
        if(u.origin!==origin||!["/","/app.js"].includes(u.pathname))return route.abort();
        return route.continue();
      });
      return target;
    }
    async function load(width,query,target=page){
      await target.setViewportSize({width,height:820});
      // Verify application readiness directly: a nonessential load-event resource
      // must not block the UI fixture. Keep bounded navigation, actual React mount,
      // font readiness, page error and all interaction/geometry assertions.
      const response=await target.goto(origin+"/?page="+query,{waitUntil:"domcontentloaded",timeout:20000});
      assert.ok(response?.ok(),"Fixture document did not load successfully");
      await target.locator(".j-shell[data-jupiter-brand]").waitFor({timeout:20000});
      await target.waitForFunction(async()=>{await document.fonts.ready;return document.fonts.status==="loaded";},null,{timeout:20000});
      assert.equal(await target.locator('[data-header-shortcut="pending"],[data-header-shortcut="monitoring"],.j-header-shortcuts a[href^="/network/online-clients"]').count(),0);
    }
    await check("staff full screen control, theme and role scope",async()=>{
      const isolated=await launch();
      try{
        for(const [width,theme,lang,mobile,denied] of [[1440,"light","en",false,false],[1440,"dark","bn",false,true],[390,"light","bn",true,false],[390,"dark","en",true,true]]){
          const target=await createPage(isolated,mobile);
          try{
            await load(width,"customers&theme="+theme+"&language="+lang+(denied?"&header_badges=denied":""),target);
            const bar=target.locator(".j-topbar"),account=bar.locator(".j-account-menu");
            const label=lang==="bn"?"পূর্ণ স্ক্রিন":"Full screen";
            const exit=lang==="bn"?"পূর্ণ স্ক্রিন থেকে বের হন":"Exit full screen";
            assert.equal(await target.evaluate(()=>document.fullscreenEnabled),true);
            await account.locator("summary").waitFor();
            if(mobile)await account.locator("summary").click();
            const button=bar.getByRole("button",{name:label,exact:true});
            await button.waitFor();
            assert.equal(await button.count(),1);
            assert.equal(await button.getAttribute("aria-pressed"),"false");
            assert.equal(await button.evaluate(el=>!!el.closest(".j-account-dropdown")),mobile);
            assert.ok(await bar.evaluate(el=>el.scrollWidth<=el.clientWidth+1),"Header overflow");
            if(denied)assert.equal(await bar.locator('a[href="/support"],a[href="/billing/list?payment_status=due"],a[href="/team-access"]').count(),0);
            await button.click();
            await target.waitForFunction(()=>document.fullscreenElement===document.documentElement);
            const exitButton=bar.getByRole("button",{name:exit,exact:true});
            if(mobile&&!await exitButton.isVisible())await account.locator("summary").click();
            await exitButton.waitFor();
            assert.equal(await exitButton.getAttribute("aria-pressed"),"true");
            await exitButton.click();
            await target.waitForFunction(()=>!document.fullscreenElement);
            console.log("Full screen actual API",width,theme,lang,denied?"scoped staff":"admin");
          }finally{await target.close();}
        }
        const unsupported=await createPage(isolated,false);
        try{
          await unsupported.addInitScript(()=>Object.defineProperty(document,"fullscreenEnabled",{value:false}));
          await load(1440,"customers&theme=light",unsupported);
          await unsupported.locator(".j-account-menu summary").click();
          assert.equal(await unsupported.locator("[data-menu-key=header-fullscreen]").count(),0);
        }finally{await unsupported.close();}
      }finally{await isolated.close();}
    });
    if(process.argv.includes("--fullscreen-only")){
      assert.deepEqual(errors,[]);assert.deepEqual(failures,[]);return;
    }
    // The Bengali badge regression repeatedly timed out late in the shared browser.
    // Give each repeatable fixture state its own page, before the long-lived suite.
    await check("header badge accessible links bn",async()=>{
      const isolated=await launch();
      try{
        for(const [state,width] of [["known",1440],["unknown",360],["denied",360]]){
          const target=await createPage(isolated);
          try{
            await target.context().addCookies([{name:"jupiter-ui-language",value:"bn",url:origin}]);
            await target.setViewportSize({width,height:820});
            const query="customers&theme=light&language=bn"+(state==="known"?"":"&header_badges="+state);
            const response=await target.goto(origin+"/?page="+query,{waitUntil:"commit",timeout:20000});
            assert.ok(response?.ok(),"Fixture document did not load successfully: "+state);
            await target.locator('html[lang="bn"] .j-shell[data-jupiter-brand] .j-topbar').waitFor({timeout:20000});
            await target.waitForFunction(async()=>{await document.fonts.ready;return document.fonts.status==="loaded";},null,{timeout:20000});
            assert.equal(await target.locator('[data-header-shortcut="pending"],[data-header-shortcut="monitoring"],.j-header-shortcuts a[href^="/network/online-clients"]').count(),0);
            const top=target.locator(".j-topbar");
            if(state==="known"){
              const support=top.getByRole("link",{name:"খোলা সাপোর্ট টিকিট 3",exact:true});
              assert.equal(await support.getAttribute("href"),"/support");
              const unpaid=top.getByRole("link",{name:"অপরিশোধিত ইনভয়েস",exact:true});
              const badge=await unpaid.evaluate(link=>({href:link.getAttribute("href"),count:link.querySelector("small")?.innerText}));
              assert.deepEqual(badge,{href:"/billing/list?payment_status=due",count:"2"});
            }else if(state==="unknown"){
              const unavailable=top.getByRole("link",{name:"খোলা সাপোর্ট টিকিট পাওয়া যাচ্ছে না",exact:true});
              assert.equal(await unavailable.getAttribute("href"),"/support");
              assert.equal(await unavailable.locator("b").innerText(),"—");
              assert.equal(await top.locator('a[href="/billing/list?payment_status=due"]').locator("small").innerText(),"—");
            }else assert.equal(await top.locator('a[href="/support"],a[href="/billing/list?payment_status=due"]').count(),0);
            console.log("Bengali header fixture ready:",state,width);
          }catch(err){throw new Error("Bengali header "+state+" ("+width+"px): "+err.message,{cause:err});}
          finally{await target.close();}
        }
      }finally{await isolated.close();}
    });
    browser=await launch();
    console.log("Chromium",browser.version());
    const page=await createPage();
    const card=page.locator(pending),bar=page.locator(header);
    const readActions=()=>bar.locator("a").evaluateAll(list=>list.map(a=>[a.dataset.headerShortcut,a.getAttribute("href")]));
    const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"Page overflow");
    const minimum=[];
    for(const [width,theme] of [[320,"light"],[390,"dark"]]){
      await check("Accessible dashboard role and enlarged More "+width+" "+theme,async()=>{
        await load(width,"dashboard&attendance_title=ready&theme="+theme);
        const heading=page.getByRole("heading",{name:"Admin Dashboard",level:1});
        assert.equal(await heading.count(),1);
        assert.ok(await heading.evaluate(el=>{const b=el.getBoundingClientRect(),s=getComputedStyle(el);return b.width<=1&&b.height<=1&&s.position==="absolute"&&s.clipPath!=="none"}));
        const more=page.locator(".j-staff-dock>button");
        assert.ok(await more.evaluate(el=>{const r=el.getBoundingClientRect(),svg=el.querySelector("svg").getBoundingClientRect();return r.width>=44&&r.height>=44&&svg.width>=29&&svg.height>=24&&r.right<=innerWidth+1}));
        await checkDots(more,theme);
        await more.tap();
        await page.locator("#staff-sidebar.j-sidebar-open").waitFor();
        await page.keyboard.press("Escape");
        await page.locator("#staff-sidebar.j-sidebar-open").waitFor({state:"detached"});
        await fits();
      });
    }

    const punchSelector=".jbd-compact-title .jbd-attendance-strip [data-punch]";
    const attendanceReads=()=>page.evaluate(()=>window.__fixtureRequests.filter(r=>r.url.startsWith("/api/hrm/attendance")));
    for(const [width,theme,lang] of [[320,"light","en"],[390,"dark","bn"],[768,"light","en"],[1440,"light","en"],[1920,"dark","en"]]){
      await check("title attendance "+[width,theme,lang].join(" "),async()=>{
        await load(width,"dashboard&attendance_title=ready&theme="+theme+"&language="+lang);
        await page.locator(punchSelector+'[data-punch=check_in][data-state=done]').waitFor();
        assert.equal(await page.locator(".jbd-punch-controls").count(),1);
        assert.equal(await page.locator(".j-topbar [data-punch], .jbd-dashboard > .jbd-attendance-row").count(),0);
        assert.equal(await page.locator(".jbd-compact-title .jbd-attendance-history").getAttribute("href"),"/modules/hrm-my-attendance");
        const history=page.locator(".jbd-compact-title .jbd-attendance-history");
        assert.equal(await history.getAttribute("aria-label"),lang==="bn"?"হাজিরা / আমার ইতিহাস":"Attendance / My History");
        assert.ok(await history.evaluate((el)=>{
          const r=el.getBoundingClientRect(),button=el.closest(".jbd-compact-title").querySelector("[data-punch=check_in]").getBoundingClientRect(),label=el.querySelector(".jbd-attendance-history-label");
          const css=getComputedStyle(el);
          const visibleLabel=getComputedStyle(label).display==="grid"&&label.querySelector("strong").innerText.length>0&&label.querySelector("small").innerText.length>0&&label.scrollWidth<=label.clientWidth+1;
          // The approved compact dashboard keeps the My Attendance/My History
          // label visible on phones, with the four punches wrapped underneath.
          // A constrained toolbar wraps the punch group under the history
          // link; a wide toolbar aligns their first row. Both keep the same
          // touch minima and the native rounded theme surface.
          const wrapped=button.top>=r.bottom-1&&Math.abs(button.left-r.left)<=2;
          const inline=button.left>=r.right-1&&Math.abs(button.top-r.top)<=2&&Math.abs(r.height-button.height)<=2;
          return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))&&r.height>=38&&r.width>=44&&css.borderRadius==="7px"&&visibleLabel&&
            (innerWidth<=540?wrapped:(r.width>=124&&(wrapped||inline)));
        }),"History tile is accessible and fits alongside punches");

        assert.deepEqual(await page.locator(punchSelector).evaluateAll(items=>items.map(el=>[el.dataset.punch,el.dataset.state])),[["check_in","done"],["check_out","ready"],["break_start","ready"],["break_end","locked"]]);
        assert.ok(await page.locator(punchSelector).evaluateAll(items=>items.every(el=>{
          const b=el.getBoundingClientRect(),header=el.closest(".jbd-compact-title").getBoundingClientRect(),title=el.closest(".jbd-compact-title").querySelector("h1").getBoundingClientRect();
          return b.left>=header.left-1&&b.right<=header.right+1&&b.top>=header.top-1&&b.bottom<=header.bottom+1&&b.height>=36&&title.width<=1&&title.height<=1&&el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
        })),"Each punch control fits on the first content row while the title is visually hidden");
        assert.equal((await attendanceReads()).length,1);
        await fits();
      });
    }
    for(const variant of ["denied","widget-off","studio-off"]){
      await check("No attendance request or controls when "+variant,async()=>{
        await load(1440,"dashboard&attendance_title="+variant);
        await page.locator(".jbd-compact-title h1").waitFor();
        assert.equal(await page.locator(".jbd-punch-controls").count(),0);
        assert.equal((await attendanceReads()).length,0);
      });
    }
    await check("Awaiting review remains non-actionable",async()=>{
      await load(390,"dashboard&attendance_title=review");
      await page.locator(punchSelector+'[data-state=pending]').first().waitFor();
      assert.ok(await page.locator(punchSelector).evaluateAll(items=>items.some(el=>el.disabled)));
      assert.equal((await attendanceReads()).length,1);
    });
    await check("No attendance UI or request on other routes",async()=>{
      await load(1440,"customers&attendance_title=ready");
      assert.equal(await page.locator(".jbd-punch-controls").count(),0);
      assert.equal((await attendanceReads()).length,0);
    });

    for(const theme of ["light","dark"]){
      await check("Semantic dashboard colors and owner override "+theme,async()=>{
        await load(1440,"dashboard&theme="+theme+"&color_preview=1");
        assert.equal(await page.locator('[data-dash-card="sms"],[data-dash-card="tickets"]').count(),0,"Empty SMS balance and the ticket count repeated from the header stay hidden");
        await page.evaluate(()=>localStorage.setItem("jupiter-dashboard-layout:1",JSON.stringify({sms:{visible:true}})));
        await page.reload();await page.locator('[data-dash-card="sms"]').waitFor();
        const cards=page.locator(".jbd-dashboard [data-dash-card]");
        await cards.first().waitFor();
        const expected={due:"#d08c1b",clients:"#25935a",weak:theme==="dark"?"#cc9fcd":"#5b1b6b",history:"#5b1b6b",latency:"#0088cc",status:"#25935a",expiry:"#d08c1b",expenses:"#5b1b6b",sms:"#138c91",zones:"#0088cc"};
        const colors=await cards.evaluateAll((items,expected)=>Object.fromEntries(items.filter(el=>Object.hasOwn(expected,el.dataset.dashCard)).map(el=>{
          const s=getComputedStyle(el);
          const probe=document.createElement("span");el.append(probe);
          const resolveColor=token=>{probe.style.color=token;return getComputedStyle(probe).color};
          const paper=resolveColor("var(--jos-paper)"),line=resolveColor("var(--jos-line)"),ink=resolveColor("var(--jos-ink)");
          const actual={accent:s.getPropertyValue("--dash-card-accent").trim(),image:s.backgroundImage,border:s.borderTopColor,background:s.backgroundColor,color:s.color,paper,line,ink};
          probe.remove();return [el.dataset.dashCard,actual];
        })),expected);
        assert.deepEqual(Object.keys(colors).sort(),Object.keys(expected).sort(),"All semantic card identities");
        const calmPanels=new Set(["history","latency","zones"]);
        for(const [id,color] of Object.entries(expected)){
          const v=colors[id];
          assert.equal(v.accent,color,id+" semantic accent");
          assert.equal(v.color,v.ink,id+" theme-readable text");
          if(calmPanels.has(id)){
            // Owner-approved chart panels use a calm native paper surface,
            // with the actual chart's cyan/plum semantic accent preserved.
            assert.equal(v.image,"none",id+" calm chart surface");
            assert.equal(v.background,v.paper,id+" own theme paper");
            assert.equal(v.border,v.line,id+" own theme border");
          }else{
            assert.ok(v.image.startsWith("linear-gradient"),id+" gradient");
            assert.ok(v.border!=="rgba(0, 0, 0, 0)",id+" accent");
          }
        }
        assert.ok(new Set(Object.entries(colors).filter(([id])=>!calmPanels.has(id)).map(([,v])=>v.border)).size>=4,"Distinct semantic KPI accents");
        // Read the canonical vector, not a screenshot approximation or old preset.
        const logo=fs.readFileSync(path.join(__dirname,"../public/jupiter-logo.svg"),"utf8").toLowerCase();
        const anchors=await page.locator(".j-shell").evaluate(el=>{
          const st=getComputedStyle(el);return ["--jos-logo-cyan","--jos-logo-plum","--jos-connector"].map(k=>st.getPropertyValue(k).trim().toLowerCase());
        });
        assert.deepEqual(anchors,["#0098d2","#8c258e","#0499d4"]);
        for(const anchor of anchors)assert.ok(logo.includes(anchor),"Brand anchor originates in artwork: "+anchor);
        const row=await page.locator(".jbd-command-mini").first().evaluate(el=>{
          const nodes=[...el.children].filter(e=>e.getBoundingClientRect().width>0),rects=nodes.map(e=>e.getBoundingClientRect());
          return {count:nodes.length,y:rects.map(r=>r.y),tones:nodes.map(e=>getComputedStyle(e).borderTopColor)};
        });
        if(row.count===5){assert.ok(row.y.every(y=>Math.abs(y-row.y[0])<1),"Five existing visible indicators share a row");assert.equal(new Set(row.tones).size,5,"All five operational cards have distinct accents");}

        await page.evaluate(()=>localStorage.setItem("jupiter-dashboard-layout:1",JSON.stringify({due:{color:"green"}})));
        await page.reload();
        const due=page.locator('[data-dash-card="due"][data-card-color="green"]');
        await due.waitFor();
        assert.equal(await due.evaluate(el=>getComputedStyle(el).getPropertyValue("--dash-card-accent").trim()),"");
        await page.evaluate(()=>localStorage.removeItem("jupiter-dashboard-layout:1"));
        await fits();
        await load(1440,"dashboard&theme="+theme+"&color_preview=1&dashboard_scope=scoped");
        assert.equal(await page.locator('[data-dash-card="expiry"]').count(),0,"Scoped staff cannot receive an unscoped expiry deep-link");
      });
    }
    for(const [width,theme,lang] of [[320,"light","en"],[360,"light","bn"],[390,"light","en"],[412,"dark","bn"],[430,"dark","en"],[768,"light","en"],[1440,"light","en"]]){
      await check("dashboard "+[width,theme,lang].join(" "),async()=>{
        await load(width,"dashboard&pending_case=full&theme="+theme+"&language="+lang);
        await bar.locator("[data-header-shortcut=routers]").waitFor();
        const heading=page.locator(".jbd-compact-title h1");
        assert.equal(await heading.innerText(),lang==="bn"?"অ্যাডমিন ড্যাশবোর্ড":"Admin Dashboard");
        assert.deepEqual(await heading.evaluate(el=>{
          const style=getComputedStyle(el);
          return [style.fontSize,style.fontWeight];
        }),["15px","700"]);
        assert.ok(await page.locator(".central-overview .ref-client-grid").evaluate(grid=>{
          const style=getComputedStyle(grid);
          return parseFloat(style.rowGap)<=6&&parseFloat(style.columnGap)<=6&&
            [...grid.querySelectorAll("small")].every(label=>Number(getComputedStyle(label).fontWeight)>=700);
        }),"Compact spacing and bold client labels");
        assert.equal(await page.locator(".central-overview#overview-heading[aria-label]").count(),1);
        assert.equal(await page.locator(".central-overview > .jbd-panel-head").count(),0);
        assert.doesNotMatch(await page.locator(".jbd-dashboard").innerText(),/analy[sz]er|অ্যানালাইজার/i);
        assert.ok(await page.locator(".j-content").evaluate(el=>{
          const style=getComputedStyle(el);
          return parseFloat(style.paddingLeft)<=(innerWidth<=767?8:14)&&
            style.paddingLeft===style.paddingRight&&Number(style.fontWeight)>=500;
        }));
        const font=lang==="bn"?"Noto Sans Bengali":"Plus Jakarta Sans";
        assert.ok(await heading.evaluate(async(el,font)=>{
          await document.fonts.ready;
          return getComputedStyle(el).fontFamily.includes(font)&&
            [...document.fonts].some(face=>face.family.includes(font)&&face.status==="loaded");
        },font),font+" is available in the dashboard");
        if(width<=850)assert.ok(await page.locator(".j-staff-dock small").evaluateAll(labels=>
          labels.length>0&&labels.every(el=>el.scrollWidth<=el.clientWidth+1)),"Dashboard navigation labels fit");
        assert.deepEqual(await readActions(),shortcuts);
        if(lang==="en")assert.deepEqual(await bar.locator("a>span").allTextContents(),
          ["— Router Online","New Client","Quick Receive","Open Ticket"]);
        else assert.match(await bar.textContent(),/নতুন ক্লায়েন্ট/);
        assert.equal(await bar.locator('[data-header-shortcut="support"] b').innerText(),"3");
        const support=bar.getByRole("link",{name:lang==="bn"?"খোলা সাপোর্ট টিকিট 3":"Open tickets 3",exact:true});
        assert.equal(await support.getAttribute("href"),"/support");
        assert.equal(await page.locator('.j-header-shortcuts').count(),1);
        assert.ok(await bar.evaluate(nav=>{
          const header=nav.parentElement.getBoundingClientRect(),rect=nav.getBoundingClientRect();
          if(rect.left<header.left-1||rect.right>header.right+1)return false;
          if(rect.top<header.top-1||rect.bottom>header.bottom+1)return false;
          return [...nav.children].every(a=>{
            const b=a.getBoundingClientRect();
            return b.width>0&&b.height>=26&&b.left>=rect.left-1&&b.right<=rect.right+1&&b.top>=rect.top-1&&b.bottom<=rect.bottom+1&&
              a.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2));
          });
        }),"All header actions are reachable");
        const surface=await page.locator(".j-topbar").evaluate(el=>{
          const css=getComputedStyle(el);
          return {color:css.backgroundColor,image:css.backgroundImage,side:getComputedStyle(document.querySelector("#staff-sidebar")).backgroundColor};
        });
        assert.equal(surface.side,theme==="light"?"rgb(255, 255, 255)":"rgb(18, 24, 39)");
        assert.equal(surface.image,"none");
        assert.equal(surface.color,surface.side);
        assert.equal(await page.locator('[data-dash-card="pending-clients"]').count(),1);
        assert.equal(await card.locator("a[data-status=pending]").getAttribute("href"),"/customers/inactive-pending?billing_status=pending");
        assert.equal(await card.locator(count).textContent(),lang==="bn"?"৪":"4");
        await card.locator("summary").tap();
        await card.locator('a[href="/customers/71/edit?billing_status=active"]').waitFor();
        assert.equal(await card.locator("tbody tr").count(),1);
        await fits();
        if(width<=600){
          const more=page.locator(".j-staff-dock button");
          const ratio=await checkDots(more,theme);if(ratio)minimum.push(ratio);
          await more.tap();
          await page.locator("#staff-sidebar.j-sidebar-open").waitFor();
          const monitoring=page.locator('#staff-sidebar a[href="/network/online-clients"]').first();
          await monitoring.evaluate(el=>{for(let p=el.parentElement;p;p=p.parentElement)if(p.tagName==="DETAILS")p.open=true});
          await monitoring.waitFor();
          await page.keyboard.press("Escape");
          await page.locator("#staff-sidebar.j-sidebar-open").waitFor({state:"detached"});
        }
      });
    }
    for(const theme of ["light","dark"]){
      await check("fixed header, sidebar and page gutters "+theme,async()=>{
        for(const view of ["customers","dashboard","billing","monitoring"]){
          await load(390,view+"&theme="+theme);
          if(view==="dashboard")await bar.locator("[data-header-shortcut=routers]").waitFor();
          for(const width of [390,1024,1440]){
            await page.setViewportSize({width,height:400});
            const metrics=await page.locator(".j-topbar").evaluate(async header=>{
              const settle=()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
              const logo=header.querySelector(".j-brand"),content=document.querySelector(".j-content");
              function measure(){
                const box=header.getBoundingClientRect(),brand=logo.getBoundingClientRect();
                const button=header.querySelector(":scope > .erp-theme-tools button");
                const b=button.getBoundingClientRect(),css=getComputedStyle(header);
                const quick=header.querySelector(":scope>.j-header-shortcuts"),language=header.querySelector(".j-language-tabs"),search=header.querySelector(":scope>.j-top-search-wrap");
                const q=quick?.getBoundingClientRect(),l=language?.getBoundingClientRect(),sr=search?.getBoundingClientRect();
                const center=r=>(r.top+r.bottom)/2;
                const rightOrder=(!sr||!sr.width||sr.right<=b.left+1)&&(!q||!q.width||(b.right<=q.left+1&&(!l||!l.width||q.right<=l.left+1)&&Math.abs(center(b)-center(q))<=2&&(!l||!l.width||Math.abs(center(q)-center(l))<=2)&&(!l||!l.width||l.left-q.right<=12)));
                return {
                  y:box.y,height:box.height,rightOrder,
                  reachable:b.top>=box.top&&b.bottom<=box.bottom&&button.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)),
                  aligned:css.position==="fixed"&&brand.top>=box.top&&brand.bottom<=box.bottom&&
                    Math.abs(document.querySelector("#staff-sidebar").getBoundingClientRect().top-box.bottom)<1&&
                    (innerWidth<=1100||Math.abs(brand.right-content.getBoundingClientRect().left)<1)
                };
              }
              scrollTo(0,0);await settle();
              const before=measure();
              scrollTo(0,240);await settle();
              return {before,after:measure(),scrolled:scrollY};
            });
            const label=[theme,view,width,JSON.stringify(metrics)].join(" ");
            assert.ok(metrics.scrolled>0,label);
            assert.deepEqual(metrics.before,{y:0,height:width<768?46:64,rightOrder:true,reachable:true,aligned:true},label);
            assert.deepEqual(metrics.after,metrics.before,label);
          }
        }
      });
    }
    await check("direct light and dark switch, persistence and language controls",async()=>{
      await load(390,"dashboard&theme=light");
      const toggle=page.locator(".j-topbar > .erp-theme-tools button");
      assert.equal(await page.locator(".j-topbar .erp-theme-tools button").count(),1);
      assert.equal(await toggle.getAttribute("aria-label"),"Switch to Dark mode");
      await toggle.tap();
      await page.locator('.j-shell[data-theme="dark"] .jbd-dashboard[data-theme="dark"]').waitFor();
      assert.equal(await page.evaluate(()=>localStorage.getItem("jupiter-dashboard-theme")),"dark");
      await load(320,"customers&persistTheme=1&language=bn");
      await page.reload();
      await page.locator('.j-shell[data-theme="dark"]').waitFor();
      assert.equal(await toggle.getAttribute("aria-label"),"নরমাল মোড চালু করুন");
      await toggle.tap();
      await page.locator('.j-shell[data-theme="light"]').waitFor();
      assert.equal(await toggle.getAttribute("aria-label"),"ডার্ক মোড চালু করুন");
      const tabs=page.locator(".j-topbar .j-language-tabs");
      await tabs.waitFor();
      assert.equal(await tabs.locator("button").count(),2);
      assert.ok(await tabs.locator('button[aria-pressed=false]').isVisible());
      await fits();
    });
    await check("published typography overrides staff defaults",async()=>{
      await load(390,"dashboard&published=type");
      assert.equal(await page.locator(".j-shell[data-staff-typography]").count(),0);
      assert.equal(await page.locator(".j-shell").evaluate(el=>getComputedStyle(el).fontFamily.split(",")[0]),"serif");
    });
    await check("compact Billing Dashboard title on mobile and desktop",async()=>{
      await load(390,"dashboard&dashboard_role=billing");
      const title=page.locator(".jbd-compact-title h1");
      assert.equal(await title.innerText(),"Billing Dashboard");
      for(const width of [390,1440]){
        await page.setViewportSize({width,height:820});
        assert.equal(await title.evaluate(el=>getComputedStyle(el).fontSize),"15px");
      }
    });
    for(const view of ["customers","billing","monitoring"])for(const theme of ["light","dark"]){
      await check(view+" menus "+theme,async()=>{
        await load(360,view+"&theme="+theme);
        const top=page.locator(".j-topbar");
        assert.ok((await top.boundingBox()).height<=56);
        assert.ok(await top.locator(".erp-theme-tools button").evaluate(el=>{
          const box=el.getBoundingClientRect();
          return box.width>=32&&box.height>=36&&el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
        }),"Theme toggle is visible and reachable");
        if(theme==="light")assert.equal(await top.locator(".j-menu-toggle").evaluate(e=>getComputedStyle(e).color),await top.evaluate(e=>getComputedStyle(e).color));
        if(view==="monitoring"){
          const actions=page.locator(".ocm-heading .billing-reference-actions");
          assert.ok(await actions.evaluate(box=>box.scrollWidth<=box.clientWidth+1 &&
            [...box.children].every(el=>el.getBoundingClientRect().left>=-1 && el.getBoundingClientRect().right<=innerWidth+1)));
        }
        for(const parent of [".roster-page-more",".list-row-actions"]){
          const menu=page.locator(parent).first(),trigger=menu.locator(":scope>summary");
          await trigger.evaluate(el=>el.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"}));
          const ratio=await checkDots(trigger,theme);if(ratio)minimum.push(ratio);
          await trigger.tap();
          await menu.locator("[data-anchor-ready=true]").waitFor();
          await page.keyboard.press("Escape");
          assert.equal(await menu.getAttribute("open"),null);
        }
        await fits();
      });
    }
    for(const [view,href,label] of [["router-settings","/modules/mikrotik","MikroTik"],["collector","/network/collector/ubuntu","Ubuntu"],["vpn","/network/vpn-nodes","VPN"]]){
      await check(view+" selected tab and staff visibility",async()=>{
        const dock=page.locator(".j-staff-dock"),target=dock.locator('a[href="'+href+'"]');
        for(const mode of ["light","dark"]){
          await load(390,view+"&theme="+mode);
          assert.equal(await dock.locator("a[aria-current=page]").count(),1);
          assert.equal(await target.getAttribute("aria-current"),"page");
          assert.equal(await target.innerText(),label);
          if(view==="router-settings"){
            assert.ok(await page.locator(".mk-w-toolbar").first().evaluate(el=>el.scrollWidth<=el.clientWidth+1));
            for(const group of ["Support & Ticketing","Bandwidth Management"]){
              const icon=page.locator('#staff-sidebar summary[data-menu-key="'+group+'"] .j-nav-icon');
              assert.equal(await icon.locator("svg path").count(),1);
              assert.equal(await icon.textContent(),"");
            }
          }
          assert.ok(await dock.evaluate(nav=>[...nav.children].every(el=>{
            const b=el.getBoundingClientRect();return b.width>=44&&b.height>=44&&b.left>=0&&b.right<=innerWidth+1;
          })));
          if(mode==="light")assert.match(await target.evaluate(el=>getComputedStyle(el).backgroundImage),/^linear-gradient/);
          await fits();
        }
        for(const mask of ["hidden","denied"]){
          await load(390,view+"&theme=light&dock="+mask);
          assert.equal(await target.count(),0,"Hidden tools leave no shortcut");
        }
      });
    }
    await check("compact phone labels and accessible names",async()=>{
      for(const view of ["network","router-settings"]){
        await load(320,view+"&theme=light");
        const dock=page.locator(".j-staff-dock");
        for(const [name,text] of [["Dashboard","Home"],["Monitoring","Monitor"]]){
          assert.equal(await dock.getByRole("link",{name,exact:true}).innerText(),text);
        }
        assert.ok(await dock.locator("small").evaluateAll(labels=>labels.every(el=>el.scrollWidth<=el.clientWidth+1)));
      }
    });
    await check("narrow dark header labels and compact account",async()=>{
      for(const view of ["customers","configuration","router-settings"]){
        await load(320,view+"&theme=dark");
        const title=page.locator(".j-topbar .ref-mobile-title");
        await page.locator('.j-shell[data-theme="dark"]').waitFor();
        assert.ok(await title.evaluate(el=>el.scrollWidth<=el.clientWidth+1),view+" full mobile title fits");
        await page.locator(".j-topbar .j-account-button").tap();
        await page.locator(".j-topbar .j-account-menu[open]").waitFor();
        await page.keyboard.press("Escape");
      }
    });
    await check("mobile device categories",async()=>{
      for(const width of [320,390]){
        await load(width,"network&theme=light");
        const categories=page.locator('[data-menu-key="network.device-categories"]');
        await categories.waitFor();
        assert.ok(await categories.evaluate(nav=>nav.scrollWidth<=nav.clientWidth+1));
        assert.equal(await categories.locator("button[aria-current=page]").count(),1);
        const next=categories.locator("button").nth(1);
        await next.tap();
        assert.equal(await next.getAttribute("aria-current"),"page");
        await fits();
      }
    });
    await check("desktop actions fit without lateral scroll",async()=>{
      for(const view of ["customers","billing","monitoring"]){
        await load(1440,view+"&theme=light");
        const table=page.locator("table[data-personal-grid=true]");
        await table.waitFor();
        assert.ok(await table.evaluate(t=>{
          const wrap=t.closest(".client-roster-wrap");
          const action=t.querySelector('th[data-staff-col="actions"]');
          return action && wrap && action.getBoundingClientRect().right<=wrap.getBoundingClientRect().right+1
            && wrap.scrollWidth<=wrap.clientWidth+1;
        }),view+" actions fit the default ledger");
      }
    });
    await check("Billing monitoring link and mobile breakpoint",async()=>{
      await load(360,"billing&theme=light");
      const monitoring=page.locator('.j-staff-dock a[href="/network/online-clients"]');
      assert.ok(await monitoring.isVisible());
      const banner=()=>page.locator(".j-topbar").evaluate(el=>getComputedStyle(el).backgroundImage);
      const phoneBanner=await banner();
      assert.equal(phoneBanner,"none");
      for(const width of [850,851,960,961,1100,1101,1440]){
        await page.setViewportSize({width,height:820});
        assert.equal(await monitoring.isVisible(),width<=850);
        assert.equal(await banner(),phoneBanner,"Same frosted header at "+width+"px");
        const sidebar=await page.locator("#staff-sidebar").evaluate(el=>getComputedStyle(el).backgroundImage);
        assert.equal(sidebar,width>1100?phoneBanner:"none","Desktop sidebar matches phone header at "+width+"px");
      }
    });
    await check("Advance within monthly collections",async()=>{
      await load(390,"dashboard&theme=light");
      const bills=page.locator(".central-overview .ref-bills");
      assert.equal(await bills.locator("dt").count(),4);
      assert.equal(await bills.locator('[data-erp-style="dashboard.advance"] dd').textContent(),"৳ 250");
      assert.equal(await bills.locator("dd").nth(1).textContent(),"৳ 2,900");
    });
    await check("Scoped collector receipts",async()=>{
      await load(390,"collector&theme=light&view=sync&isp=all");
      const sync=page.locator('.ref-collector-tabs [aria-current="page"]');
      assert.equal(await sync.textContent(),"Sync Logs");
      assert.equal(new URL(await sync.getAttribute("href"),origin).searchParams.get("isp"),"all");
      const rows=page.locator('[data-section-key="collector-sync-log"] tbody tr');
      await rows.first().waitFor();
      assert.deepEqual(await rows.locator("td:first-child").allTextContents(),["Fixture B","Fixture A"]);
      assert.equal(await rows.locator("time").count(),1);
      assert.equal(await page.locator('a[data-menu-key="collector-view-alerts"]').count(),1);
    });
    await check("header badge accessible links en",async()=>{
      await load(1440,"customers&theme=light&language=en");
      const top=page.locator(".j-topbar"),support=top.getByRole("link",{name:"Open tickets 3",exact:true});
      const unpaid=top.getByRole("link",{name:"Unpaid invoices",exact:true});
      assert.equal(await support.getAttribute("href"),"/support");
      assert.equal(await unpaid.getAttribute("href"),"/billing/list?payment_status=due");
      assert.equal(await unpaid.locator("small").innerText(),"2");
      await load(360,"customers&theme=light&language=en&header_badges=unknown");
      const unavailable=top.getByRole("link",{name:"Open tickets Unavailable",exact:true});
      assert.equal(await unavailable.getAttribute("href"),"/support");
      assert.equal(await unavailable.locator("b").innerText(),"—");
      assert.equal(await top.locator('a[href="/billing/list?payment_status=due"]').locator("small").innerText(),"—");
      await load(360,"customers&theme=light&language=en&header_badges=denied");
      assert.equal(await top.locator('a[href="/support"],a[href="/billing/list?payment_status=due"]').count(),0);
    });
    await check("wide header notification ticker: scoped links, motion, pause and compact layout",async()=>{
      await load(1920,"dashboard&pending_case=full&theme=light&language=en");
      const ticker=page.locator(".j-topbar > .j-notification-ticker");
      await ticker.waitFor();
      assert.equal(await ticker.locator('[data-ticker-notice="pending"]').getAttribute("href"),"/customers/inactive-pending?billing_status=pending");
      assert.equal(await ticker.locator('[data-ticker-notice="tickets"]').getAttribute("href"),"/support");
      assert.equal(await ticker.locator('[data-ticker-notice="billing"]').getAttribute("href"),"/billing/list?payment_status=due");
      assert.equal(await ticker.locator(".j-ticker-track").evaluate(el=>getComputedStyle(el).animationName),"jupiter-notification-scroll");
      const pause=ticker.getByRole("button",{name:"Pause notifications"});
      await pause.click();
      assert.equal(await pause.getAttribute("aria-pressed"),"true");
      assert.equal(await ticker.locator(".j-ticker-track").evaluate(el=>getComputedStyle(el).animationName),"none");
      await pause.click();
      assert.equal(await pause.getAttribute("aria-pressed"),"false");
      await fits();
      await page.emulateMedia({reducedMotion:"reduce"});
      assert.equal(await ticker.locator(".j-ticker-track").evaluate(el=>getComputedStyle(el).animationName),"none");
      await page.emulateMedia({reducedMotion:"no-preference"});
      await load(390,"dashboard&pending_case=full&theme=dark");
      assert.equal(await ticker.isVisible(),false);
      await fits();
      await load(1920,"customers&theme=light&header_badges=unknown");
      assert.equal(await ticker.locator('[data-ticker-notice="tickets"],[data-ticker-notice="billing"]').count(),0);
      await load(1920,"customers&theme=light&header_badges=denied");
      assert.equal(await ticker.locator('[data-ticker-notice="tickets"],[data-ticker-notice="billing"]').count(),0);
    });
    await check("saved order excludes monitoring",async()=>{
      await load(360,"dashboard&theme=light&header_shortcuts=saved");
      await bar.locator("[data-header-shortcut=receive]").waitFor();
      assert.deepEqual(await readActions(),[shortcuts[3],shortcuts[2]]);
    });
    await check("custom light palette",async()=>{
      await load(390,"dashboard&theme=light&published=custom");
      await bar.locator("[data-header-shortcut=routers]").waitFor();
      const colors=await page.locator(".j-topbar").evaluate(el=>[getComputedStyle(el).backgroundColor,getComputedStyle(el.querySelector(".j-menu-toggle")).color]);
      assert.deepEqual(colors,["rgb(226, 238, 229)","rgb(22, 57, 37)"]);
      await fits();
    });
    for(const variant of ["zero","unknown","view","count","hidden","disabled","billing"]){
      await check("scope "+variant,async()=>{
        await load(390,"dashboard&theme=light&"+(variant==="billing"?"dashboard_role=billing":"pending_case="+variant));
        if(variant==="count"){
          await card.waitFor();
          assert.equal(await bar.count(),0);
        }else await bar.locator("[data-header-shortcut=receive]").waitFor();
        if(["billing","hidden"].includes(variant))assert.deepEqual(await readActions(),[shortcuts[2]]);
        if(["billing","hidden","disabled"].includes(variant)){
          assert.equal(await card.count(),0);
          assert.equal(await page.getByText("Fixture Client").count(),0);return;
        }
        assert.equal(await card.locator(count).textContent(),variant==="zero"?"0":variant==="unknown"?"—":"4");
        if(variant==="count"){assert.equal(await card.locator("details,tbody").count(),0);return;}
        await card.locator("summary").tap();
        if(variant==="view"){
          assert.equal(await card.locator('a[href="/customers/71"]').count(),1);
          assert.equal(await card.locator('a[href*="/edit"]').count(),0);
        }else assert.match(await card.innerText(),variant==="zero"?/No pending clients found/:/unavailable/i);
      });
    }
    if(minimum.length)console.log("Lowest measured dot contrast",Math.min(...minimum).toFixed(2));
    assert.deepEqual(errors,[]);
    console.log(passed+" passed, "+failures.length+" failed");
    assert.deepEqual(failures,[],"All mobile header checks must pass");
  }finally{try{await browser?.close();}finally{if(server?.listening)await new Promise(resolve=>server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});}}
}
module.exports=run;
if(require.main===module)run().catch(e=>{console.error(e);process.exitCode=1});
