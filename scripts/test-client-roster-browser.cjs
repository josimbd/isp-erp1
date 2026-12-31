// Run in a supported browser environment (CI installs pinned Playwright/Chromium).
// Uses synthetic fixtures, serves repository assets locally and blocks all external requests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const { buildPreview } = require('./client-roster-preview.cjs');
const repo = path.resolve(__dirname, '..');
const output = path.join(repo, 'artifacts/client-roster');
const referenceActions=['profile','extend-date','message','package-scheduler','status-scheduler','history','laser','edit'];

// Oracle's qualification audit receives only bounded, predetermined checkpoint
// IDs. Never send assertion text, browser output, page contents or request data.
const browserCheckIds=new Set(['suite','build','launch','connection-status','network-reference','sidebar-resize','client-form-parity','roster','billing-stamped','saved-layout','daily-collection','receive-entry-parity','receive-method-month','invoice-paper-owner-settings','invoice-print','custom-v4','video-roster','published-palette','monitoring-permissions','customer-workflows','customer-update-channels','scheduler']);
for(const width of [1536,390,980])for(const theme of ['light','dark'])browserCheckIds.add(`network-reference-${width}-${theme}`);
for(const name of ['customers','billing','monitoring'])for(const width of [1536,1440,390,360])for(const theme of ['light','dark'])browserCheckIds.add(`${name}-${width}-${theme}`);
for(const width of [1912,390])for(const theme of ['light','dark'])for(const suffix of ['','-denied'])browserCheckIds.add(`billing-${width}-${theme}-stamped${suffix}`);
for(const name of ['customers','billing']){
  for(const width of [1910,390])for(const theme of ['light','dark'])for(const suffix of ['','-denied'])browserCheckIds.add(`${name}-${width}-${theme}-legacy${suffix}`);
  for(const layout of ['legacy-disabled','legacy-published','legacy-local'])browserCheckIds.add(`${name}-1910-light-${layout}`);
  browserCheckIds.add(`${name}-1910-custom-v4`);
}
for(const width of [390,1440])browserCheckIds.add(`daily-${width}`);
for(const width of [390,980,1280])for(const theme of ['light','dark'])browserCheckIds.add(`bill-receive-entry-parity-${width}-${theme}`);
for(const theme of ['light','dark'])browserCheckIds.add(`bill-receive-method-month-bn-${theme}`);
for(const status of ['paid','due'])browserCheckIds.add(`invoice-print-${status}`);
for(const name of ['customers','billing','monitoring'])for(const theme of ['light','dark'])browserCheckIds.add(`${name}-1402-video-bn-${theme}`);
for(const published of ['default','custom'])browserCheckIds.add(`customers-1440-published-${published}`);
for(const permission of ['read-only','billing-hidden'])for(const width of [1440,390])browserCheckIds.add(`monitoring-${width}-${permission}`);
for(const width of [1440,390])for(const theme of ['light','dark'])browserCheckIds.add(`customer-workflows-${width}-${theme}`);
for(const kind of ['package','status'])for(const width of [1440,390])browserCheckIds.add(`scheduler-${kind}-${width}-light`);
let browserCheckFailureCount=0,browserCheckWarningShown=false;
const browserChecksSent=new Set();
function reportBrowserCheck(outcome,detail){
  const directory=process.env.STATE_DIRECTORY,sha=process.env.VITE_JUPITERBD_RELEASE_SHA;
  if(directory!=='/var/lib/jupiter-oracle-qa'||!/^[a-f0-9]{40}$/.test(sha||''))return;
  if(!['started','passed','failed'].includes(outcome)||!browserCheckIds.has(detail)||detail.length>120||!/^[A-Za-z0-9_./-]+$/.test(detail))return;
  const key=outcome+':'+detail;
  if(browserChecksSent.has(key)||browserChecksSent.size>=96||outcome==='failed'&&browserCheckFailureCount>=8)return;
  browserChecksSent.add(key);if(outcome==='failed')browserCheckFailureCount++;
  try{
    execFileSync('/usr/bin/python3',['-I','/usr/local/lib/jupiter-oracle-deploy/events.py',directory,sha,'browser-check',outcome,detail],{timeout:2500,stdio:'ignore'});
  }catch{
    if(!browserCheckWarningShown){browserCheckWarningShown=true;console.warn('Oracle browser checkpoint unavailable.');}
  }
}

async function serve() {
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const base = ['/app.js', '/index.html', '/'].includes(pathname) ? output : path.join(repo, 'public');
    const file = path.resolve(base, pathname === '/' ? 'index.html' : pathname.slice(1));
    if (!file.startsWith(base + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { response.writeHead(404); response.end('Fixture asset unavailable'); return; }
    const type = { '.html': 'text/html', '.js': 'application/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream';
    response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); fs.createReadStream(file).pipe(response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: 'http://127.0.0.1:' + server.address().port };
}
async function metrics(page) {
  return page.evaluate(() => {
    const visible = element => Boolean(element.offsetWidth || element.offsetHeight || element.getClientRects().length) && getComputedStyle(element).visibility !== 'hidden';
    const table = document.querySelector('table.client-roster-table');
    const rows = [...table.querySelectorAll('tbody > tr')];
    const tallestRow=rows.reduce((tallest,row)=>!tallest||row.getBoundingClientRect().height>tallest.getBoundingClientRect().height?row:tallest,null);
    const mobileGroups = [...table.querySelectorAll('tbody [data-roster-group]')].filter(visible);
    const controls = [...table.querySelectorAll('button[role="switch"],.billing-status-button')].filter(visible);
    const wrap=table.closest('.client-roster-wrap'),wrapBox=wrap?.getBoundingClientRect();
    const scrollableLedger=wrap && table.dataset.flatLedger==='true' && matchMedia('(min-width:1000px)').matches
      && ['auto','scroll'].includes(getComputedStyle(wrap).overflowX) && wrap.scrollWidth>wrap.clientWidth+1
      && wrapBox.left>=-1 && wrapBox.right<=innerWidth+1;
    const controlBounds = controls.map(element => {
      const box = element.getBoundingClientRect(), cell = element.closest('td').getBoundingClientRect();
      const outsideCell=box.left<cell.left-1||box.right>cell.right+1;
      const outsideViewport=box.left < -1 || box.right > innerWidth + 1;
      const clippedLabel=element.scrollWidth > element.clientWidth + 1;
      return { kind: element.getAttribute('role') === 'switch' ? 'connection' : 'billing', label: element.textContent.trim(),
        left: Math.round(box.left), right: Math.round(box.right), width: Math.round(box.width),
        cellLeft: Math.round(cell.left), cellRight: Math.round(cell.right), outsideCell, outsideViewport, clippedLabel,
        overflow: outsideCell || clippedLabel || (outsideViewport && !scrollableLedger) };
    });
    const wrappedSwitchLabels = [...table.querySelectorAll('button[role="switch"] > span')].filter(visible).filter(element => {
      const range = document.createRange(); range.selectNodeContents(element);
      return range.getClientRects().length > 1;
    }).map(element => element.textContent);
    const paymentInk=[...table.querySelectorAll('.billing-status-button.paid,.billing-status-button.unpaid')].filter(visible).map(element=>({status:element.classList.contains('paid')?'paid':'unpaid',colors:[element,...element.querySelectorAll('span')].filter(visible).map(node=>getComputedStyle(node).color)}));
    const monitoringLinkProblems=[...table.querySelectorAll('.ocm-monitor-link')].filter(element=>visible(element)&&!element.closest('details:not([open])')).flatMap(element=>{
      const text=[...element.childNodes].find(node=>node.nodeType===Node.TEXT_NODE&&node.textContent.trim()),range=document.createRange();
      if(text)range.selectNodeContents(text);
      const box=element.getBoundingClientRect(),panel=(element.closest('.ocm-details')?.querySelector(':scope>div')||element.closest('td')).getBoundingClientRect(),lines=text?range.getClientRects().length:0;
      return lines!==1||box.left<panel.left-1||box.right>panel.right+1||box.left<0||box.right>innerWidth+1||element.scrollWidth>element.clientWidth+1?[{text:element.textContent.trim(),lines,left:box.left,right:box.right,panelLeft:panel.left,panelRight:panel.right}]:[];
    });
    return {
      viewport: innerWidth, documentWidth: document.documentElement.scrollWidth, bodyWidth: document.body.scrollWidth,
      directorySearches: [...document.querySelectorAll('.j-content input[type="search"],.j-content input[name="q"]')].filter(visible).length,
      headerSearches: [...document.querySelectorAll('.j-topbar input[data-global-search]')].filter(visible).length,
      tableCount: document.querySelectorAll('table.client-roster-table').length,
      rowCount: rows.length, controlCount: table.querySelectorAll('button[role="switch"]').length,
      rowHeights: rows.map(row => Math.round(row.getBoundingClientRect().height)),
      tallestRowCells:tallestRow?[...tallestRow.children].map(cell=>({group:cell.dataset.rosterGroup||'select',width:Math.round(cell.getBoundingClientRect().width),contentHeight:Math.round(cell.firstElementChild?.getBoundingClientRect().height||0)})):[],
      rowWidths: rows.map(row => Math.round(row.getBoundingClientRect().width)),
      groupOverflows: mobileGroups.filter(element => element.getBoundingClientRect().right > innerWidth + 1).map(element => element.dataset.rosterGroup),
      controlBounds, controlOverflows: controlBounds.filter(control => control.overflow), wrappedSwitchLabels,paymentInk,monitoringLinkProblems,
      billingStatusCount: table.querySelectorAll('.billing-status-button').length,
      rowActionIds: rows[0]?[...rows[0].querySelectorAll('[data-roster-action]')].map(element=>element.dataset.rosterAction):[],
      legacyReceiveCount: table.querySelectorAll('.bill-receive-button').length,
      mobileHeader: (()=>{const header=document.querySelector('.j-topbar'),brand=document.querySelector('.j-topbar .j-brand');const box=header.getBoundingClientRect();
        const shape=selector=>{const r=header.querySelector(selector).getBoundingClientRect();return {top:r.top,bottom:r.bottom,height:r.height};};
        return{height:Math.round(box.height),action:shape('.j-top-actions'),toggle:shape('.j-menu-toggle'),search:shape('[data-global-search]'),button:shape('.erp-search-button'),brand:brand?.textContent,brandWidth:brand?.clientWidth,brandScrollWidth:brand?.scrollWidth,brandVisible:brand?visible(brand):false};})(),
      duplicateMobileLists: document.querySelectorAll('.customer-mobile-list,.bl-mobile-list').length,
      theme: document.querySelector('.j-shell')?.dataset.theme,
    };
  });
}
async function settleLayout(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
async function assertMenuBounds(page, panel, label) {
  await panel.waitFor({state:'visible'});await settleLayout(page);
  const bounds=await panel.evaluate(element=>{const box=element.getBoundingClientRect();return{left:box.left,right:box.right,top:box.top,bottom:box.bottom,width:innerWidth,height:innerHeight,scrollWidth:element.scrollWidth,clientWidth:element.clientWidth};});
  assert.ok(bounds.left>=0&&bounds.right<=bounds.width+1&&bounds.top>=0&&bounds.bottom<=bounds.height+1,`${label} remains inside viewport: ${JSON.stringify(bounds)}`);
  assert.ok(bounds.scrollWidth<=bounds.clientWidth+1,`${label} content is not clipped horizontally`);
}
async function checkMenus(page, name, label) {
  const table=page.locator('table.client-roster-table');
  const rowCount=await table.locator('tbody>tr').count();
  for(const index of [0,rowCount-1]){
    const row=table.locator('tbody>tr').nth(index);
      const menu=row.locator('.list-row-actions');
      // Scrolling an off-screen customer into view legitimately hydrates its
      // lazy ON/OFF state. Settle that read before measuring the menu itself.
      await menu.locator('summary').scrollIntoViewIfNeeded();
      await row.locator('button[role="switch"]:not([disabled])').waitFor({state:'visible'});
      await settleLayout(page);
      const before=await row.evaluate(element=>element.getBoundingClientRect().height);
      await menu.locator('summary').click();
      await assertMenuBounds(page,menu.locator(':scope > .roster-menu-panel'),'Action menu');
      assert.deepEqual(await menu.locator('[data-roster-action]').evaluateAll(items=>items.map(item=>item.dataset.rosterAction)),referenceActions,'All three pages expose the same eight canonical actions in the reference order');
      const more=menu.locator('.roster-more-actions');
      assert.deepEqual(await menu.locator('[data-roster-action]:visible').evaluateAll(items=>items.map(item=>item.dataset.rosterAction)),['profile','edit'],'Only primary commands start visible');
      assert.ok(await menu.locator('.roster-details-item').isVisible());
      assert.equal(await more.getAttribute('aria-expanded'),'false');
      await more.click();await assertMenuBounds(page,menu.locator(':scope > .roster-menu-panel'),'Expanded Action menu');
      assert.equal(await more.getAttribute('aria-expanded'),'true');
      for(const action of referenceActions)assert.equal(await menu.locator(`[data-roster-action="${action}"]`).isVisible(),true,action+' is visible in the open shared Action menu');
      assert.equal(await menu.locator('[data-roster-action="extend-date"]').getAttribute('aria-haspopup'),'dialog','Expiry now opens the scoped billing settings dialog');
      for(const [action,pathname] of [['edit',`/customers/${index+1}/edit`]]){
        const href=await menu.locator(`[data-roster-action="${action}"]`).getAttribute('href');
        assert.ok(href,action+' retains its existing customer-scoped route');assert.equal(new URL(href,page.url()).pathname,pathname);
      }
      for(const [action,kind] of [['package-scheduler','package'],['status-scheduler','status']]){
        const href=await menu.locator(`[data-roster-action="${action}"]`).getAttribute('href'),target=new URL(href,page.url());
        assert.equal(target.pathname,'/customers/scheduler');assert.equal(target.searchParams.get('customer_id'),String(index+1));assert.equal(target.searchParams.get('kind'),kind,'The scheduler opens the intended customer and schedule type');
      }
      const after=await row.evaluate(element=>element.getBoundingClientRect().height);
      assert.ok(Math.abs(after-before)<2,`Opening an Action menu does not change row height: ${before.toFixed(2)}px to ${after.toFixed(2)}px`);
      if(index===rowCount-1)await page.screenshot({path:path.join(output,label+'-action-menu.png'),fullPage:false});
      await page.keyboard.press('Escape');
      assert.equal(await menu.getAttribute('open'),null,'Escape closes the native Action disclosure');
  }
  const paidMenus=table.locator('.billing-status-menu'),paidCount=await paidMenus.count();
  for(const index of [...new Set([0,paidCount-1])].filter(index=>index>=0&&paidCount>0)){
    const paid=paidMenus.nth(index);
    await paid.locator('summary').click();
    await paid.locator('a[href*="payment-receipt"]').waitFor();
    await assertMenuBounds(page,paid.locator(':scope > .roster-menu-panel'),'Paid receipt menu');
    if(index===paidCount-1)await page.screenshot({path:path.join(output,label+'-paid-menu.png'),fullPage:false});
    await page.keyboard.press('Escape');
    assert.equal(await paid.getAttribute('open'),null,'Escape closes Paid and restores its trigger focus');
  }
  if(name!=='billing'&&paidCount>0)assert.ok(await page.evaluate(()=>window.__fixtureRequests.some(request=>request.url.includes('view=approved-receipt'))),'An aggregate payment status resolves its approved receipt when opened');
}
async function checkSavedSwitch(browser,origin){
  const page=await browser.newPage();
  page.setDefaultTimeout(12_000);
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  try{
    for(const name of ['customers','billing','monitoring'])for(const [size,width,theme] of [['small',360,'dark'],['large',360,'light'],['standard',390,'light'],['standard',390,'dark'],['large',1440,'dark']]){
      const label=[name,width,theme,size].join(' ');
      await page.setViewportSize({width,height:900});
      await page.goto(origin+'/?page='+name+'&theme='+theme+'&scenario=pending-entries&list_switch='+size);
      await page.locator('table.client-roster-table tr[data-client-id="2"] .connection-pill').first().scrollIntoViewIfNeeded();
      const track=page.locator('table.client-roster-table .connection-pill[data-connection-state="off"]').first();
      await track.waitFor();await track.scrollIntoViewIfNeeded();await settleLayout(page);
      await track.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished.catch(()=>{}))));
      const result=await track.evaluate(el=>{
        const box=el.getBoundingClientRect(),thumb=el.querySelector('.connection-pill-knob').getBoundingClientRect();
        const label=el.querySelector('.connection-pill-label'),text=document.createRange();
        text.selectNodeContents(label);
        const ink=text.getBoundingClientRect(),cell=el.closest('td').getBoundingClientRect();
        return [box.width,box.height,thumb.width,parseFloat(getComputedStyle(label).fontSize),
          getComputedStyle(el).backgroundColor,getComputedStyle(label).color,text.getClientRects().length,
          ink.left>thumb.right&&ink.right<box.right&&ink.top>=box.top&&ink.bottom<=box.bottom,
          box.left>=cell.left-1&&box.right<=cell.right+1,document.documentElement.scrollWidth<=innerWidth+1];
      });
      assert.deepEqual(result,[...(size==='small'?[44,20,14,9]:size==='large'?[96,40,34,14]:[56,26,20,11]),...(size==='standard'?['rgb(181, 61, 76)','rgb(255, 255, 255)']:['rgb(142, 40, 77)','rgb(255, 223, 238)']),1,true,true,true],label);
      if(width<500){
        const alignment=await track.evaluate(el=>{
          const row=el.closest('tr'),portrait=row.querySelector('.roster-avatar'),status=row.querySelector('.connection-status-line'),select=row.querySelector('.roster-select input');
          const box=node=>node?.getBoundingClientRect(),center=r=>(r.left+r.right)/2;
          const a=box(portrait),b=box(el),c=box(status),d=box(select);
          return {portrait:[a.width,a.height],portraitAboveTrack:a.bottom<=b.top+1,switchOffset:Math.abs(center(a)-center(b)),statusOffset:c?.width?Math.abs(center(a)-center(c)):0,checkboxClear:!d?.width||d.left>=a.right-1};
        });
        assert.deepEqual(alignment.portrait,[60,60],label+' matches the Client List portrait');
        assert.ok(alignment.portraitAboveTrack,label+' photo does not overlap the saved switch');
        assert.ok(alignment.switchOffset<=1&&alignment.statusOffset<=1&&alignment.checkboxClear,label+' portrait, saved switch and status alignment: '+JSON.stringify(alignment));
      }
    }
    console.log('PASS saved custom switch design and unbroken OFF label in all three lists');
  }finally{await page.close()}
}

async function checkPendingEntries(browser,origin){
  const page=await browser.newPage(),errors=[];
  page.setDefaultTimeout(10_000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  try{
    for(const [width,theme,language] of [[1440,'light','en'],[360,'dark','bn']])for(const name of ['customers','billing','monitoring']){
      const label=`${name}-${width}-${theme}-pending-entries`;
      const url=`${origin}/?page=${name}&theme=${theme}&language=${language}&scenario=pending-entries`;
      await page.setViewportSize({width,height:width===360?844:960});
      await page.goto(url);
      const table=page.locator('table.client-roster-table'),links=table.locator('a[data-menu-key="pending-bill-entries"]');
      await table.locator('tbody>tr').first().waitFor();
      await page.evaluate(()=>document.fonts.ready);
      assert.equal(await links.count(),2,label+' only submitted entries get a pending link');
      for(const [id,count,status] of [[2,2,'unpaid'],[3,1,'partial']]){
        const row=table.locator(`tbody>tr[data-client-id="${id}"]`),link=row.locator('a.billing-entry-pending');
        await link.evaluate(el=>el.scrollIntoView({block:'center',inline:'center',behavior:'instant'}));
        await settleLayout(page);
        assert.equal(await link.locator('.pending-count').innerText(),String(count),label);
        assert.equal(await link.locator('span').innerText(),language==='bn'?'পেন্ডিং':'Pending',label);
        assert.match(await link.getAttribute('aria-label'),language==='bn'?/বিল এন্ট্রি হয়েছে/:/Bill entered/,label);
        assert.equal(await link.getAttribute('href'),`/billing/collections?period=custom&status=pending&filter_customer_id=${id}`+(name==='billing'?'&month=2026-11':''),label+' links to this customer and the same billing period');
        assert.equal(await row.locator('.billing-status-button.'+status).count(),1,label+' a submission does not settle the bill');
        const fits=await link.evaluate(el=>{
          const cell=el.closest('td'),bounds=cell.getBoundingClientRect(),clock=el.querySelector('svg').getBoundingClientRect();
          const button=cell.querySelector('.billing-status-button'),box=el.getBoundingClientRect();
          const inside=node=>{
            const b=node.getBoundingClientRect();
            return b.left>=bounds.left-1&&b.right<=bounds.right+1&&b.top>=bounds.top-1&&b.bottom<=bounds.bottom+1&&
              node.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2));
          };
          return clock.width>=12&&inside(el.querySelector('.pending-count'))&&inside(el.querySelector('span'))&&el.scrollWidth<=el.clientWidth+1&&box.bottom<=button.getBoundingClientRect().top+1&&
            inside(el)&&inside(button)&&document.documentElement.scrollWidth<=innerWidth+1;
        });
        assert.ok(fits,label+' the clock link and payment button remain clickable inside their own cell');
      }
      await page.screenshot({path:path.join(output,label+'.png')});
      const sync=page.locator('[data-selected-sync]'),requests=()=>page.evaluate(()=>window.__fixtureRequests.filter(r=>r.url==='/api/mikrotik/sync-selected-clients'));
      assert.equal(await sync.count(),0,label+' no toolbar changes when unselected');
      for(const id of [2,3]){
        const row=table.locator('tbody>tr[data-client-id="'+id+'"]'),box=row.locator('td.roster-select input');
        if(!await box.isVisible()){
          await row.locator('.list-row-tools summary').first().click();
          await page.locator('.roster-details-item:visible').click();
        }
        await box.check();
      }
      await sync.waitFor();
      assert.equal(await page.locator('.staff-list-tools [data-selected-sync]').count(),1,label+' one sync control in the top toolbar');
      assert.equal(await page.locator('.list-menu [data-menu-key$="-sync"]').count(),0,label+' sync is not duplicated inside menus');
      assert.match(await sync.innerText(),/\(2\)/);
      assert.ok(await sync.evaluate(button=>{
        const rect=button.getBoundingClientRect();
        return rect.left>=0&&rect.right<=innerWidth+1&&rect.bottom<=document.querySelector('table.client-roster-table').getBoundingClientRect().top+1;
      }),label+' selected sync fits above the table');
      const dialogs=[],respond=d=>{dialogs.push(d.type());return d.dismiss();};
      page.on('dialog',respond);
      if(name==='customers'){
        // Exercise the actual React button with both HTML gateway errors and
        // malformed JSON, rather than the usual successful mock response.
        await page.evaluate(()=>{
          const original=window.fetch;
          window.fetch=async(url,options)=>{
            if(String(url)==='/api/mikrotik/sync-selected-clients'&&window.__syncErrorBody){
              const type=window.__syncErrorBody;window.__syncErrorBody=null;
              return new Response(type==='html'?'<!DOCTYPE html><html>Fixture gateway error</html>':'{invalid', {status:503,headers:{'Content-Type':type==='html'?'text/html':'application/json'}});
            }
            return original(url,options);
          };
        });
        for(const type of ['html','json']){
          await page.evaluate(type=>window.__syncErrorBody=type,type);
          await sync.click();
          const feedback=page.locator('[data-selected-sync-feedback="failed"]');
          await feedback.waitFor();
          const message=await feedback.innerText();
          assert.match(message,language==='bn'?/আবার চেষ্টা করার আগে তালিকা রিফ্রেশ করুন/:/Refresh the list before retrying/);
          assert.doesNotMatch(message,/Unexpected token|DOCTYPE|Fixture gateway/);
          assert.deepEqual(await requests(),[],label+' no automatic retry after an uncertain failure');
        }
      }
      await sync.click();
      await page.locator('[data-selected-sync-feedback="success"]').waitFor();
      page.off('dialog',respond);
      assert.deepEqual(dialogs,[],label+' read-only status sync never uses native dialogs');
      assert.deepEqual(await requests(),[{url:'/api/mikrotik/sync-selected-clients',method:'POST',body:{ids:[2,3]}}],label+' sends only the selected ids');
      await page.goto(url+'&permissions=payments-denied');
      await table.locator('tbody>tr[data-client-id="2"]').waitFor();
      assert.equal(await links.count(),0,label+' a stale entry count is hidden without payments.view');
      assert.deepEqual(errors,[],label);
      console.log('PASS '+label);
    }
  }finally{await page.close();}
}
async function checkMonitoringDetails(page) {
  const table=page.locator('table.client-roster-table');
  assert.equal(await table.locator('a[data-menu-key="client-monitoring-profile"]').count(),5);
  assert.equal(await table.locator('[data-roster-group="control"] .connection-status-line[data-connection-status="online"]').count(),3);
  assert.equal(await table.locator('[data-roster-group="control"] .connection-status-line[data-connection-status="offline"]').count(),1);
  assert.equal(await table.locator('[data-roster-group="control"] .connection-status-line[data-connection-status="unknown"]').count(),1);
  assert.equal(await table.locator('[data-roster-group="status"] .connection-status-badge').count(),0,'Payment status does not repeat the connection observation');
  const row=table.locator('tbody>tr').first();
  await openRowDetails(row);
  assert.equal(await row.locator('a[data-menu-key="client-monitoring-profile"]').getAttribute('href'),'/customers/1?tab=monitoring#customer-profile-monitoring');
  const details=row.locator('.ocm-details');
  await details.locator('summary').click();
  await details.getByText('Last Checked',{exact:true}).waitFor();
  assert.equal(await details.getByText('Online duration',{exact:true}).count(),0,'Connection information has one display below the switch');
  assert.equal(await details.getByText('Last Seen',{exact:true}).count(),0);
  // The desktop panel deliberately overlays a wider area than its summary.
  // Measure the displayed panel and its fields, not the summary's scroll area.
  const panel=details.locator(':scope>div');
  const bounds=await panel.evaluate(element=>{const box=element.getBoundingClientRect();return{left:box.left,right:box.right,viewport:innerWidth,scrollWidth:element.scrollWidth,clientWidth:element.clientWidth,clippedFields:[...element.querySelectorAll('dt,dd,small,a')].filter(field=>{const rect=field.getBoundingClientRect();return rect.width<=0||rect.height<=0||rect.left<box.left-1||rect.right>box.right+1||field.scrollWidth>field.clientWidth+1;}).map(field=>field.textContent)};});
  assert.ok(bounds.left>=0&&bounds.right<=bounds.viewport+1&&bounds.scrollWidth<=bounds.clientWidth+1,'Monitoring details retain the diagnostic fields without horizontal clipping');
  assert.deepEqual(bounds.clippedFields,[],'All Monitoring diagnostic labels, values and links remain visibly inside the panel');
  assert.deepEqual((await metrics(page)).monitoringLinkProblems,[],'The open Monitoring link stays on one line inside its diagnostic panel and viewport');
  if(page.viewportSize().width>1200){
    const control=await row.locator('[data-roster-group="control"]').boundingBox();
    assert.ok(control&&bounds.right<=control.x+1,'The diagnostic panel opens away from Internet ON/OFF controls');
  }
  await details.locator('summary').click();
  assert.equal(await details.getAttribute('open'),null);
}
async function checkActionDialogs(page,name,label,readOnly=false){
  const row=page.locator('table.client-roster-table tbody>tr').first(),menu=row.locator('.list-row-actions');
  const start=await page.evaluate(()=>window.__fixtureRequests.length);
  for(const action of readOnly?['profile','message']:['profile','message','history','laser']){
    if(await menu.getAttribute('open')===null)await menu.locator('summary').click();
    if(readOnly)assert.deepEqual(await menu.locator('[data-roster-action]').evaluateAll(items=>items.map(item=>item.dataset.rosterAction)),['profile','message'],'Read-only staff can only read the profile and compose a message for the scoped phone');
    const more=menu.locator('.roster-more-actions[aria-expanded=false]');
    if(await more.count()&&!await menu.locator(`[data-roster-action="${action}"]`).isVisible())await more.click();
    await menu.locator(`[data-roster-action="${action}"]`).click();
    const dialog=page.locator(`dialog[data-roster-dialog="${action}"]`);await dialog.waitFor({state:'visible'});
    if(action==='profile'){
      await dialog.locator('.roster-profile-fields').waitFor();assert.match(await dialog.innerText(),/Rafiqul Islam/);
      assert.equal(await dialog.locator('iframe').count(),0,'Profile content uses the bounded customer read instead of a frame blocked by production headers');
      if(readOnly){assert.doesNotMatch(await dialog.innerText(),/Monthly Bill|৳/,'The read-only profile response does not invent financial access');assert.equal(await dialog.locator('[data-menu-key="profile-generated-bills-tab"]').count(),0,'Generated Bills requires its independent financial permission');}
    }else if(action==='message'){
      await dialog.locator('textarea').waitFor();await dialog.locator('textarea').fill('Fixture message — do not send');
      const whatsapp=dialog.locator('[data-menu-key="client-message-whatsapp"]'),target=new URL(await whatsapp.getAttribute('href'));
      assert.equal(target.origin,'https://wa.me');assert.equal(target.pathname,'/8801712345670');assert.equal(target.searchParams.get('text'),'Fixture message — do not send');
      assert.equal(await whatsapp.getAttribute('rel'),'noopener noreferrer');
      assert.equal(await dialog.locator('[data-menu-key="client-message-send"]').count(),readOnly?0:1,'SMS gateway submission requires its independent permission');
    }else if(action==='history'){
      await dialog.locator('a[href*="payment-receipt"]').waitFor();
      assert.equal(await dialog.locator('a[href*="payment-receipt"]').getAttribute('href'),'/billing/payment-receipt?payment_id=1');
    }else{
      await dialog.getByText('Fixture OLT',{exact:true}).waitFor();assert.match(await dialog.innerText(),/-18\.4 dBm/);
      const before=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.url.startsWith('/api/nms')).length);
      await dialog.locator('[data-menu-key="refresh-laser"]').click();
      await dialog.getByText('Fixture OLT',{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.url.startsWith('/api/nms')).length),before+1,'Refresh Laser repeats only the scoped read');
    }
    await assertMenuBounds(page,dialog,action+' dialog');
    if(await page.locator('.j-shell').getAttribute('data-theme')==='dark')assert.notEqual(await dialog.evaluate(element=>getComputedStyle(element).backgroundColor),'rgb(255, 255, 255)','Portal dialogs inherit the dark shell palette');
    await page.screenshot({path:path.join(output,label+'-'+action+'-dialog.png'),fullPage:false});
    await dialog.locator('header button').first().click();await dialog.waitFor({state:'hidden'});await settleLayout(page);
    assert.equal(await menu.locator('summary').evaluate(element=>element===document.activeElement),true,'Closing a portal dialog returns focus to the visible Action trigger');
    await page.keyboard.press('Escape');
  }
  const requests=await page.evaluate(index=>window.__fixtureRequests.slice(index),start);
  assert.deepEqual(requests.filter(request=>!['GET','HEAD','LOADER'].includes(request.method)&&!['/api/hrm/erp-page-view','/api/session-heartbeat'].includes(new URL(request.url, 'https://fixture.invalid').pathname)),[],'Opening the four customer dialogs performs no send, payment, scheduler or router mutation');
  assert.ok(requests.some(request=>request.url==='/api/customers?view=profile&customer_id=1'));
  assert.ok(requests.some(request=>request.url==='/api/sms-send?customer_id=1'));
}
async function openRowDetails(row){
  const button=row.locator('button.roster-details-item[aria-expanded="false"]');
  if(await button.count()){if(!await button.isVisible())await row.locator('.list-row-actions>summary').click();await button.click();}
}
async function openRosterDetails(page) {
  // Diagnostic and column preferences concern the full row. Reach them through the same disclosure as staff.
  for(const row of await page.locator('table.client-roster-table tbody>tr').all())await openRowDetails(row);
  const columns=page.locator('.list-columns>summary'),filters=page.locator('button:is(.ref-client-filter,.ref-mobile-filter)[aria-expanded="false"]:visible');
  if(await columns.count() && !await columns.isVisible() && await filters.count())await filters.first().click();
  await settleLayout(page);
}
async function checkVisibility(page, name) {
  await openRosterDetails(page);
  const columns=page.locator('.list-columns');
  await columns.locator('summary').click();
  const server=columns.getByLabel('Server',{exact:true});
  await server.uncheck();await settleLayout(page);
  const groups=page.locator('table.client-roster-table [data-roster-group="network"]');
  assert.equal(await groups.count(),6,'The same permitted header and five field groups remain mounted');
  assert.equal(await page.locator('table.client-roster-table [data-roster-group="network"]:visible').count(),0,'Hiding the last visible field hides its entire group and heading');
  const desktopLedger=page.locator('table.client-roster-table[data-flat-ledger="true"]');
  const ledgerHeader=(page.viewportSize().width>1200 && await desktopLedger.count())
    ? desktopLedger.locator('thead th[data-ledger-key="server"]') : null;
  if(ledgerHeader)assert.equal(await ledgerHeader.isVisible(),false,'The desktop Server header follows the hidden source field');
  assert.equal(await page.locator('button[data-menu-key="client-optical-details"]:visible').count(),0,'Nested optical source markers honor Server visibility');
  assert.equal(await page.locator('.client-traffic-sparkline:visible').count(),0,'Nested traffic source markers honor Server visibility');
  assert.equal(await page.locator('a[data-menu-key="client-remote-ip"]:visible').count(),0,'Hiding the network source also hides derived remote-IP links');
  assert.equal(await page.locator('.client-remote-fallback:visible').first().innerText(),'rafiq1081','The PPPoE username remains readable when its network source is hidden');
  await page.reload();await page.locator('table.client-roster-table tbody>tr').first().waitFor();await openRosterDetails(page);
  assert.equal(await page.locator('table.client-roster-table [data-roster-group="network"]:visible').count(),0,'Saved visibility survives a reload');
  await page.locator('.list-columns>summary').click();await page.locator('.list-columns').getByLabel('Server',{exact:true}).check();
  await page.locator('.list-columns>summary').click();await settleLayout(page);
  assert.equal(await page.locator('table.client-roster-table tbody [data-roster-group="network"]:visible').count(),5,'Restoring a source field restores every group');
  assert.equal(await page.locator('button[data-menu-key="client-optical-details"]:visible').count(),5);
  assert.equal(await page.locator('[data-roster-group="identity"] a[data-menu-key="client-remote-ip"]:visible').count(),3,'Only three fresh session IPs regain username links');
  assert.equal(await page.locator('[data-roster-group="network"] a[data-menu-key="client-remote-ip"]:visible').count(),name==='customers'?3:0,'Client List also restores its separate verified Network IP field');
  assert.equal(await page.locator('a[data-menu-key="client-remote-ip"]:visible').count(),name==='customers'?6:3);
  if(ledgerHeader)assert.equal(await ledgerHeader.isVisible(),true,'Restoring Server restores its desktop ledger header');
  else if(page.viewportSize().width>1200)assert.equal(await page.locator('table.client-roster-table thead [data-roster-group="network"]:visible').count(),1,'Grouped tables restore their Network header');
}
async function checkRemoteIpLinks(page, name) {
  await openRosterDetails(page);
  const rows=page.locator('table.client-roster-table tbody>tr');
  for(const [index,text,ip,href] of [[0,'rafiq1081','100.64.1.11','http://100.64.1.11/'],[2,'fatema3001','2001:db8::13','http://[2001:db8::13]/']]){
    if(name==='monitoring')await openRowDetails(rows.nth(index));
    const link=rows.nth(index).locator('[data-roster-group="identity"] a[data-menu-key="client-remote-ip"]:visible');
    assert.equal(await link.count(),1,'The username has exactly one verified remote-IP link');
    assert.equal(await link.innerText(),text,'The username itself is the live-IP link');
    assert.equal(await link.getAttribute('href'),href);
    assert.equal(await link.getAttribute('target'),'_blank');
    assert.equal(await link.getAttribute('rel'),'noopener noreferrer');
    const networkLink=rows.nth(index).locator('[data-roster-group="network"] a[data-menu-key="client-remote-ip"]:visible');
    assert.equal(await networkLink.count(),name==='customers'?1:0);
    if(name==='customers'){
      assert.equal(await networkLink.innerText(),ip,'The separate Network field displays the verified current-session IP');
      assert.equal(await networkLink.getAttribute('href'),href,'Both fields open the same verified session address');
      assert.equal(await networkLink.getAttribute('data-ip-state'),'live');
      assert.equal(await networkLink.getAttribute('target'),'_blank');
      assert.equal(await networkLink.getAttribute('rel'),'noopener noreferrer');
    }
  }
  for(const index of [1,4])assert.equal(await rows.nth(index).locator('a[data-menu-key="client-remote-ip"]').count(),0,'Offline or stale observations never create a remote link');
  // Monitoring opens one customer's Details at a time. Count each row in its
  // own expanded state so the desktop ledger and the mobile cards use the same check.
  let identities=0,networkLinks=0,totalLinks=0;
  for(const row of await rows.all()){
    if(name==='monitoring')await openRowDetails(row);
    identities+=await row.locator('[data-roster-group="identity"] a[data-menu-key="client-remote-ip"]:visible').count();
    networkLinks+=await row.locator('[data-roster-group="network"] a[data-menu-key="client-remote-ip"]:visible').count();
    totalLinks+=await row.locator('a[data-menu-key="client-remote-ip"]:visible').count();
  }
  assert.equal(identities,3);assert.equal(networkLinks,name==='customers'?3:0);assert.equal(totalLinks,name==='customers'?6:3);
  assert.equal(await rows.locator('svg[data-brand="whatsapp"]').count(),5,'Each permitted phone uses the real local WhatsApp icon');
}
async function assertConnectionFill(page,indicator,expected,message){
  // The list pill animates its track color. Await the final computed color,
  // rather than treating an intermediate animation frame as a wrong state.
  await page.waitForFunction(({element,color})=>getComputedStyle(element).backgroundColor===color,
    {element:await indicator.elementHandle(),color:expected},{timeout:3000});
  assert.equal(await indicator.evaluate(element=>getComputedStyle(element).backgroundColor),expected,message);
}
async function assertPillGeometry(button,desired,size='standard'){
  await button.evaluate(async element=>{await Promise.all(element.getAnimations({subtree:true}).filter(animation=>animation.effect?.getTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{})));});
  const shape=await button.evaluate(element=>{
    const knob=element.querySelector('.connection-pill-knob'),label=element.querySelector('.connection-pill-label');
    const box=element.getBoundingClientRect(),k=knob.getBoundingClientRect(),l=label.getBoundingClientRect();
    const spinner=knob.querySelector('.connection-pill-progress'),progress=spinner?.getBoundingClientRect();
    return {monitoring:!!element.closest(".ocm-page"),direction:getComputedStyle(element).direction,text:label.textContent,checked:element.getAttribute('aria-checked'),
      width:box.width,height:box.height,knobWidth:k.width,knobHeight:k.height,knobLeft:k.left-box.left,knobRight:k.right-box.left,knobTop:k.top-box.top,knobBottom:k.bottom-box.top,
      labelLeft:l.left-box.left,labelRight:l.right-box.left,knobColor:getComputedStyle(knob).backgroundColor,
      state:element.dataset.connectionState,busy:element.getAttribute('aria-busy'),scrollWidth:element.scrollWidth,clientWidth:element.clientWidth,
      progress:progress?{left:progress.left-box.left,right:progress.right-box.left,top:progress.top-box.top,bottom:progress.bottom-box.top,animation:getComputedStyle(spinner).animationName}:null,
      pendingNodes:element.closest('.connection-list-control').querySelectorAll('.connection-list-pending').length,
      renderedText:element.closest('.connection-list-control').textContent,
      reducedMotion:matchMedia('(prefers-reduced-motion:reduce)').matches,mobile:matchMedia('(max-width:760px)').matches};
  });
  assert.equal(shape.direction,'ltr','The pill retains physical LTR direction even in an RTL container');
  assert.equal(shape.text,desired.toUpperCase());assert.equal(shape.checked,String(desired==='on'));
  assert.equal(shape.knobColor,'rgb(255, 255, 255)','The state knob stays white in both themes and pending state');
  assert.equal(shape.knobWidth,shape.knobHeight,'The knob remains circular');
  const [width,height,knob]=({compact:[44,20,14],standard:[56,26,20],large:[70,32,26]})[size];
  assert.equal(shape.width,width);assert.equal(shape.height,height);
  assert.equal(shape.knobWidth,knob);assert.equal(shape.knobHeight,knob);
  assert.ok(shape.knobTop>=2&&shape.height-shape.knobBottom>=2,"The thumb keeps its vertical inset in every size");
  assert.ok(shape.knobLeft>0&&shape.knobRight<shape.width,'The knob remains inside its track');
  assert.ok(shape.scrollWidth<=shape.clientWidth+1,'The pill and its pending cue do not enlarge scrollable control width');
  assert.equal(shape.pendingNodes,0,'The routine pending-text node is removed rather than CSS-hidden');
  assert.doesNotMatch(shape.renderedText,/Requested (?:ON|OFF)|Pending Sync|not router-verified|Saving…/,'Routine pending text never appears below the list pill');
  if(shape.state==='pending'){
    assert.equal(shape.busy,'true');assert.ok(shape.progress,'Pending remains visibly indicated');
    assert.ok(shape.progress.left>=shape.knobLeft&&shape.progress.right<=shape.knobRight&&shape.progress.top>=shape.knobTop&&shape.progress.bottom<=shape.knobBottom,'The spinner stays inside the knob and cannot overlap the ON/OFF label');
    assert.equal(shape.progress.animation,shape.reducedMotion?'none':'connection-pill-spin','Reduced motion stops the spin while keeping the indicator');
  }else{
    assert.equal(shape.progress,null,'Acknowledged list states render no pending spinner');
  }
  if(desired==='on')assert.ok(shape.labelRight<shape.knobLeft,'ON text stays on the physical left and white knob on the right');
  else assert.ok(shape.knobRight<shape.labelLeft,'OFF white knob stays on the physical left and text on the right');
}
async function checkConnectionAppearance(page,rowsSelector){
  const rows=page.locator(rowsSelector), shell=page.locator('.j-shell');
  const tokens={
    '--connection-switch-width':'44px','--connection-switch-height':'20px','--connection-switch-knob':'14px','--connection-switch-font':'9px',
    '--connection-switch-radius':'4px','--connection-switch-shadow':'none','--connection-switch-on':'#FFFF00','--connection-switch-off':'#112233',
    '--connection-switch-on-ink':'#000000','--connection-switch-off-ink':'#FFFFFF',
  };
  const prior=await shell.evaluate((el,keys)=>Object.fromEntries(keys.map(k=>[k,[el.style.getPropertyValue(k),el.style.getPropertyPriority(k)]])),Object.keys(tokens));
  const status=rows.first().locator('.connection-status-line');
  const readStatus=()=>status.evaluate(el=>{const s=getComputedStyle(el);return [s.fontSize,s.fontWeight,s.color,el.getBoundingClientRect().width]});
  const initialStatus=await readStatus();
  try{
    await shell.evaluate((el,vars)=>{for(const [k,v] of Object.entries(vars))el.style.setProperty(k,v)},tokens);
    for(const [index,desired,fill,ink] of [[0,'on','rgb(255, 255, 0)','rgb(0, 0, 0)'],[1,'off','rgb(17, 34, 51)','rgb(255, 255, 255)'],[2,'on','rgb(100, 116, 139)','rgb(255, 255, 255)']]){
      const pill=rows.nth(index).locator('button.connection-pill');
      await assertConnectionFill(page,pill,fill,'Custom colors never change the neutral pending state');
      await assertPillGeometry(pill,desired,'compact');
      assert.deepEqual(await pill.evaluate(el=>{const s=getComputedStyle(el);return [s.borderRadius,s.color,s.fontSize]}),['4px',ink,'9px']);
    }
    await shell.evaluate(el=>{for(const [k,v] of Object.entries({'--connection-switch-width':'70px','--connection-switch-height':'32px','--connection-switch-knob':'26px','--connection-switch-font':'12px','--connection-switch-radius':'999px','--connection-switch-shadow':'0 2px 3px #0004'}))el.style.setProperty(k,v)});
    for(const [index,desired] of [[0,'on'],[1,'off'],[2,'on']])await assertPillGeometry(rows.nth(index).locator('button.connection-pill'),desired,'large');
    assert.deepEqual(await readStatus(),initialStatus,'Switch customization leaves the observed timer appearance unchanged');
  }finally{
    await shell.evaluate((el,vars)=>{for(const [k,[v,p]] of Object.entries(vars)){if(v)el.style.setProperty(k,v,p);else el.style.removeProperty(k)}},prior);
    await settleLayout(page);
  }
  await assertConnectionFill(page,rows.first().locator('button.connection-pill'),'rgb(4, 120, 87)','Default ON restored after customization');
  await assertPillGeometry(rows.first().locator('button.connection-pill'),'on');
}
async function assertConnectionBadges(rows){
  const badges=await rows.locator('.connection-status-badge').evaluateAll(nodes=>nodes.filter(node=>node.getBoundingClientRect().width>0).map(node=>{
    const style=getComputedStyle(node);return {status:node.dataset.connectionStatus,text:node.textContent.trim().replace(/\s+/g,' '),role:node.getAttribute('role'),label:node.getAttribute('aria-label'),
      font:style.fontSize,weight:style.fontWeight,display:style.display,whiteSpace:style.whiteSpace,color:style.color,plain:node.classList.contains('connection-status-line'),
      labelFont:node.lastElementChild&&getComputedStyle(node.lastElementChild).fontSize,labelTransform:node.lastElementChild&&getComputedStyle(node.lastElementChild).transform,
      width:node.clientWidth,scrollWidth:node.scrollWidth,mobile:matchMedia('(max-width:760px)').matches,dark:node.closest('.j-shell').dataset.theme==='dark'};
  }));
  assert.ok(badges.length>=3,'The actual route renders the shared observed-state lines');
  for(const badge of badges){
    const text={online:'Online',never:'Never',unknown:'Unknown'}[badge.status];
    const normalized=badge.text.replace(/^([●○])\s*/,'$1 ');
    if(badge.status==='offline'||badge.status==='online'&&normalized!=='● Online'){
      assert.match(normalized,/^● (?:00\.|[1-9]\d*d )\d{2}\.\d{2}\.\d{2}$/);
      assert.match(badge.label,badge.status==='online'?/^Online uptime: \d{2,}\.\d{2}\.\d{2}\.\d{2} \(DD\.HH\.MM\.SS\)$/:/^Offline duration: \d{2,}\.\d{2}\.\d{2}\.\d{2} \(DD\.HH\.MM\.SS\)$/);
    }else{
      assert.ok(text);assert.equal(normalized,(badge.status==='online'?'● ':'○ ')+text);
      assert.equal(badge.label,{online:'Online',never:'Never connected',unknown:'Connection history or current status unavailable'}[badge.status]);
    }
    assert.equal(badge.role,'status');
    assert.equal(badge.font,badge.mobile?'11px':'10px','Shared badge font must survive the actual route CSS cascade');assert.equal(badge.weight,badge.plain?'750':'650');assert.equal(badge.whiteSpace,'nowrap');
    if(badge.plain){
      assert.equal(badge.labelFont,badge.font,'Actual digits retain the readable font size');
      if(badge.status!=='unknown'&&!/\(DD\.HH\.MM\.SS\)$/.test(badge.label))assert.equal(badge.labelTransform,'none','Connection state words are not compressed');
      else if(badge.labelTransform!=='none')assert.ok(Number(badge.labelTransform.match(/^matrix\(([^,]+)/)?.[1])>.45,'Only wide observed text gets a limited fit adjustment');
    }
    assert.ok(['inline-flex','flex'].includes(badge.display),'A standalone or flex-item badge retains its shared flex layout');
    assert.ok(badge.scrollWidth<=badge.width+1,'Observed-state text stays inside its badge');
    const palette=badge.dark?{online:'rgb(134, 239, 172)',offline:'rgb(252, 165, 165)',never:'rgb(203, 213, 225)',unknown:'rgb(203, 213, 225)'}:{online:'rgb(22, 101, 52)',offline:'rgb(180, 35, 44)',never:badge.plain?'rgb(71, 85, 105)':'rgb(100, 116, 139)',unknown:badge.plain?'rgb(71, 85, 105)':'rgb(100, 116, 139)'};
    assert.equal(badge.color,palette[badge.status],'The same readable status palette applies in all three route wrappers');
  }
}
async function checkConnectionPills(page,rowsSelector='table.client-roster-table tbody>tr'){
  const rows=page.locator(rowsSelector),container=page.locator('.j-content');
  await assertConnectionBadges(rows);
  const previousDirection=await container.getAttribute('dir');
  const scroll=await page.evaluate(()=>({x:scrollX,y:scrollY}));
  const reducedMotion=await page.evaluate(()=>matchMedia('(prefers-reduced-motion:reduce)').matches);
  try{
    for(const direction of ['ltr','rtl']){
      await container.evaluate((element,value)=>element.setAttribute('dir',value),direction);
      for(const [index,desired,state,fill] of [[0,'on','on','rgb(4, 120, 87)'],[1,'off','off','rgb(181, 61, 76)'],[2,'on','pending','rgb(100, 116, 139)']]){
        const button=rows.nth(index).locator('button.connection-pill');
        await button.scrollIntoViewIfNeeded();await rows.nth(index).locator(`button[data-connection-state="${state}"]`).waitFor();
        await assertConnectionFill(page,button,fill,'Acknowledged ON/OFF uses green/red while a pending request remains neutral');
        await assertPillGeometry(button,desired);
      }
    }
    await page.emulateMedia({reducedMotion:'reduce'});
    await assertPillGeometry(rows.nth(2).locator('button.connection-pill'),'on');
  }finally{
    await page.emulateMedia({reducedMotion:reducedMotion?'reduce':'no-preference'});
    await container.evaluate((element,value)=>value===null?element.removeAttribute('dir'):element.setAttribute('dir',value),previousDirection);
    await page.evaluate(position=>scrollTo(position.x,position.y),scroll);await settleLayout(page);
  }
}
async function checkDirectConnectionToggle(page,label){
  const row=page.locator('table.client-roster-table tbody>tr').first(),button=row.locator('button[role="switch"]');
  await button.scrollIntoViewIfNeeded();await row.locator('button[data-connection-state="on"]').waitFor();
  const confirmations=[],listener=dialog=>{confirmations.push(dialog.type());void dialog.dismiss();};page.on('dialog',listener);
  await button.click();await row.locator('button[data-connection-state="pending"]').waitFor();await settleLayout(page);
  const requests=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&new URL(request.url,location.origin).pathname==='/api/customer-connection-control'));
  assert.deepEqual(confirmations,[],'A single Internet ON/OFF click never opens a native confirmation');
  assert.equal(await page.locator('dialog[open]').count(),0,'A single Internet ON/OFF click never opens an application confirmation');
  assert.equal(requests.length,1,'One click submits one guarded router request');
  assert.deepEqual(requests[0].body,{customer_id:1,desired_state:'off',expected_version:7});
  assert.equal(await button.locator('.connection-pill-knob').count(),1,'All three list entry points use the shared white-knob pill');
  await assertConnectionFill(page,button,'rgb(100, 116, 139)','A queued OFF request stays gray until the router acknowledges it');
  await assertPillGeometry(button,'off');assert.equal(await button.getAttribute('aria-busy'),'true','A queued list request remains accessible as pending');
  assert.equal(await row.locator('.connection-sync-toast').count(),0,'Queue acceptance never claims MikroTik Sync Completed');
  await page.screenshot({path:path.join(output,label+'-connection-pending.png'),fullPage:false});page.off('dialog',listener);
}
async function assertReceiveBrand(dialog,label){
  const palette=await dialog.evaluate(element=>{
    const style=node=>getComputedStyle(node);
    const theme=element.closest('.j-shell').dataset.theme;
    const title=element.querySelector('h2');
    const primary=element.querySelector('.quick-collect-sticky button[type="submit"]');
    const panel=element.querySelector('.quick-collect-customer');
    const entry=element.querySelector('input[type=month]');
    return {theme,heading:style(title).color,headingBg:style(title.closest("header")).backgroundColor,background:style(element).backgroundColor,body:style(element).color,
      accent:style(panel).borderInlineStartColor,cta:style(primary).backgroundColor,ctaInk:style(primary).color,
      ctaHovered:primary.matches(':hover'),entryLine:style(entry).borderTopColor,entryBg:style(entry).backgroundColor};
  });
  const expected=palette.theme==='dark'
    ? {heading:'rgb(255, 255, 255)',background:'rgb(25, 23, 41)',accent:'rgb(83, 204, 248)',hover:'rgb(152, 47, 153)'}
    : {heading:'rgb(255, 255, 255)',background:'rgb(255, 255, 255)',accent:'rgb(0, 152, 210)',hover:'rgb(112, 32, 113)'};
  for(const key of ['heading','background','accent'])assert.equal(palette[key],expected[key],label+' '+key+' matches logo palette');
  assert.equal(palette.cta,palette.ctaHovered?expected.hover:'rgb(140, 37, 142)');
  const lum=color=>color.match(/\d+/g).map(x=>Number(x)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((v,x,i)=>v+x*[.2126,.7152,.0722][i],0);
  const contrast=(a,b)=>{const levels=[lum(a),lum(b)].sort((x,y)=>y-x);return(levels[0]+.05)/(levels[1]+.05);};
  for(const [fg,bg] of [[palette.heading,palette.headingBg],[palette.body,palette.background],[palette.ctaInk,palette.cta]])assert.ok(contrast(fg,bg)>=4.5,label+' text meets 4.5:1 contrast');
  assert.ok(contrast(palette.entryLine,palette.entryBg)>=3,label+' input outline meets 3:1 contrast');
}
async function checkSavedCollection(page,name,label){
  const rows=page.locator('table.client-roster-table tbody>tr'),paid=rows.first().locator('.billing-status-menu');
  await paid.locator('summary').click();await paid.locator('[data-menu-key="collect-payment-advance"]').click();
  let dialog=page.locator('dialog.quick-collect-dialog');await dialog.locator('[data-collection-invoice]').waitFor({state:'attached'});
  assert.equal(await dialog.locator('[data-collection-invoice]').inputValue(),'101','A paid customer keeps an exact existing invoice for advance allocation');
  assert.equal(await dialog.locator('[data-collection-print-invoice]').getAttribute('href'),'/billing/invoices/print?invoice_id=101&customer_id=1');
  assert.equal(await dialog.locator('[data-collection-invoice-month]').inputValue(),'2026-11','Paid starts with the true invoice month');
  assert.equal(await dialog.locator('[data-collection-amount]').inputValue(),'','A paid invoice does not prefill a fabricated amount');
  await dialog.locator('[data-collection-amount]').fill('125');
  assert.equal(await dialog.locator('[data-allocation="applied"]').innerText(),'৳ 0');
  assert.equal(await dialog.locator('[data-allocation="advance"]').innerText(),'৳ 125');
  await assertReceiveBrand(dialog,label);
  const note=dialog.locator('.quick-collect-note textarea');
  assert.equal(await note.getAttribute('required'),'','Paid Advance requires a reason');
  await dialog.locator('button[type="submit"]').click();
  assert.ok(await note.evaluate(element=>element===document.activeElement&&!element.validity.valid),'Blank Advance reason is blocked and focused');
  await note.fill('Advance requested by fixture customer');
  assert.equal(await dialog.locator('[data-collection-method]').inputValue(),'cash','Cash is the initial Advance method');
  for(const method of ['cash','bkash','nagad']){
    await dialog.locator('[data-collection-method]').selectOption(method);
    const picked=dialog.locator('[data-collection-method] option:checked');
    assert.equal(await picked.getAttribute('value'),method);
    assert.equal(await picked.textContent(),{cash:'Cash',bkash:'bKash',nagad:'Nagad'}[method]);
    assert.equal(await dialog.locator(`svg[data-brand="${method}"]`).count(),0,'No second visible label for the selected method');
  }
  const advanced=dialog.locator('.quick-collect-extra');
  assert.equal(await advanced.isVisible(),true);
  assert.match(await advanced.innerText(),/Received By/i);
  const receiver=advanced.locator('[data-collection-receiver]');
  assert.equal(await receiver.inputValue(),'19','Received By defaults to the authenticated staff');
  await receiver.selectOption('20');
  assert.equal(await receiver.inputValue(),'20','Already scoped staff can be selected');
  assert.equal(await dialog.locator('input[aria-label="Discount"]').count(),0,'Advance-only cannot apply discount');
  assert.match(await dialog.innerText(),/VAT is not tracked/);
  assert.equal(await advanced.isVisible(),true);
  const method=dialog.locator('[data-collection-method]');
  assert.equal(await method.inputValue(),'nagad','Unrelated receiver changes preserve the selected method');
  await method.selectOption('cash');
  assert.equal(await method.inputValue(),'cash');
  assert.equal(await method.locator('option').first().getAttribute('value'),'cash');
  assert.ok((await method.boundingBox()).height>=44);
  await page.screenshot({path:path.join(output,label+'-paid-advance.png'),fullPage:false});
  await dialog.locator('.quick-collect-close').click();await page.keyboard.press('Escape');
  const noInvoice=rows.nth(3).locator('.billing-status-button.no-invoice');
  assert.equal(await noInvoice.isEnabled(),true,'No invoice can open the authorized customer collection workflow');
  await noInvoice.click();dialog=page.locator('dialog.quick-collect-dialog');
  await dialog.locator('[data-menu-key="create-customer-bill"]').waitFor();
  assert.equal(await dialog.locator('form').count(),0,'A customer without any invoice cannot submit a fabricated invoice payment');
  assert.equal(await dialog.locator('[data-menu-key="create-customer-bill"]').getAttribute('href'),'/billing?customer_id=4');
  await page.screenshot({path:path.join(output,label+'-no-invoice.png'),fullPage:false});await dialog.locator('.quick-collect-close').click();
  assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&request.url==='/api/payments').length),0,'Opening Paid and No invoice workflows does not submit a payment');
  if(name==='billing'){
    const url=new URL(page.url());url.searchParams.set('entry','other-month');await page.goto(url.href);
    await page.locator('table.client-roster-table tbody>tr').nth(3).locator('.billing-status-button.no-invoice').click();
    dialog=page.locator('dialog.quick-collect-dialog');
    await dialog.getByText('No eligible invoice for the selected month. Choose another month.',{exact:true}).waitFor();
    assert.equal(await dialog.locator('[data-collection-invoice-month]').inputValue(),'2026-11');
    assert.equal(await dialog.locator('form').count(),0,'No invoice from another month leaks into the selected month');
    const requestsBefore=await page.evaluate(()=>window.__fixtureRequests.length),collectionPageUrl=page.url();
    await dialog.locator('[data-collection-invoice-month]').fill('2026-10');
    await page.waitForFunction(()=>document.querySelector('dialog[open] [data-collection-invoice]')?.value==='204');
    const requestReview=await page.evaluate(start=>{
      const boundary=new Set(['/billing/collections','/api/payments','/api/pay','/api/invoices','/billing/invoices/print']);
      const scopedIds=new Set((window.__fixtureSavedState?.rows||[]).map(row=>Number(row.id)));
      const interval=window.__fixtureRequests.slice(start);
      return {
        collection:interval.filter(request=>boundary.has(new URL(request.url,location.origin).pathname)).map(({url,method})=>({url,method})),
        unexpected:interval.filter(request=>{
          const target=new URL(request.url,location.origin);
          if(boundary.has(target.pathname))return false;
          if(request.method==='POST'&&['/api/session-heartbeat','/api/hrm/erp-page-view'].includes(target.pathname))return false;
          // Scrolling to this customer can hydrate another visible row's
          // authorized switch. It must remain a scoped, read-only request.
          if(request.method==='GET'&&target.pathname==='/api/customer-connection-control'&&window.__fixtureSavedState?.canReadNetwork&&scopedIds.has(Number(target.searchParams.get('customer_id'))))return false;
          return true;
        }).map(({url,method})=>({url,method}))
      };
    },requestsBefore);
    assert.deepEqual(requestReview.collection,[
      {url:'/billing/collections?customer_id=4&billing_period=2026-10&collection_request=1',method:'LOADER'}
    ],'Changing the month reads exactly the selected customer and period without submitting a payment');
    assert.deepEqual(requestReview.unexpected,[],'Month selection triggers no unexpected write or unscoped/denied read');
    assert.equal(page.url(),collectionPageUrl,'Changing the collection month stays on the current roster page');
    assert.equal(await dialog.locator('[data-collection-amount]').inputValue(),'400.00');
    assert.equal(await dialog.locator('[data-allocation="due"]').innerText(),'৳ 0');
    assert.equal(await dialog.locator('select[data-collection-invoice]').count(),0);await dialog.locator('.quick-collect-close').click();
  }
}
async function paletteMetrics(page) {
  return page.evaluate(()=>{const shell=document.querySelector('.j-shell'),active=document.querySelector('.j-sidebar a[aria-current="page"]');return{reference:shell.dataset.listReference||null,header:getComputedStyle(document.querySelector('.j-topbar')).backgroundColor,headerImage:getComputedStyle(document.querySelector('.j-topbar')).backgroundImage,canvas:getComputedStyle(document.querySelector('.j-content')).backgroundColor,action:getComputedStyle(shell).getPropertyValue('--jos-action').trim(),active:active?{text:active.textContent,color:getComputedStyle(active).color,background:getComputedStyle(active).backgroundImage==='none'?getComputedStyle(active).backgroundColor:getComputedStyle(active).backgroundImage}:null};});
}
// Check the brand colors independently from the page CSS.
async function expectedDefaultPalette(page,theme){
 return page.evaluate(theme=>{
  const probe=document.createElement("span");document.body.append(probe);
  const blue=theme==="light"?"#006d97":"#66c1e4",plum=theme==="light"?"#8c258e":"#cc9fcd";
  probe.style.backgroundImage=`linear-gradient(110deg,color-mix(in srgb,${blue} 12%,transparent),color-mix(in srgb,${plum} 13%,transparent))`;
  const active=getComputedStyle(probe).backgroundImage;
  probe.remove();
  return {rail:theme==="light"?"rgb(239, 244, 250)":"rgb(18, 24, 39)",active,ink:theme==="light"?"rgb(140, 37, 142)":"rgb(204, 159, 205)"};
 },theme);
}
// Compare rendered surfaces against the approved layout, including a published tenant sidebar.
async function assertMatchingHeader(page,palette,expected){
  const sidebar=await page.locator('.j-sidebar').evaluate(el=>{
    const style=getComputedStyle(el);
    const pinned=matchMedia('(min-width:1101px) and (min-device-width:761px)').matches&&el.closest('.j-shell').dataset.navPlacement!=='topbar';
    return {color:style.backgroundColor,image:style.backgroundImage,pinned};
  });
  assert.equal(sidebar.color,expected,'Sidebar uses the selected theme shade');
  assert.equal(sidebar.image,"none","Frosted sidebar uses a solid glass surface");
  assert.equal(palette.header,expected,"Header matches the navigation color");
  assert.equal(palette.headerImage,"none","Header retains a single glass fill");
}
const updateCounts=page=>page.evaluate(()=>({updates:window.__fixtureUpdates.length,revalidations:window.__revalidations,invoiceReads:window.__fixtureRequests.filter(request=>request.method==='GET'&&request.url==='/api/invoices?view=profile&customer_id=1').length}));
async function settleUpdates(page){await page.waitForFunction(()=>window.__fixtureRevalidationState==='idle');await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,120)));}
async function assertSingleUpdate(page,before,change){
  await page.waitForFunction(start=>window.__fixtureUpdates.length>start,before.updates);
  await page.waitForFunction(n=>window.__revalidations>n,before.revalidations,{timeout:5000});
  await settleUpdates(page);
  const after=await updateCounts(page);assert.equal(after.updates,before.updates+1,'One successful save publishes one deduplicated customer event');
  assert.equal(after.revalidations,before.revalidations+1,'The real shell performs one loader refresh without a loading/idle loop');
  const event=await page.evaluate(()=>window.__fixtureUpdates.at(-1));assert.equal(event.customerId,1);assert.equal(event.change,change);
  return after;
}
async function openProfileBills(page){
  const menu=page.locator('table.client-roster-table tbody>tr').first().locator('.list-row-actions');
  if(await menu.getAttribute('open')===null)await menu.locator('summary').click();
  await menu.locator('[data-roster-action="profile"]').click();
  const profile=page.locator('dialog[data-roster-dialog="profile"]');
  await profile.locator('[data-menu-key="profile-generated-bills-tab"]').click();
  const panel=profile.locator('[data-menu-key="customer-generated-bills"]');await panel.locator('tr[data-invoice-id="101"]').waitFor();
  return {profile,panel};
}
async function checkBillingSettingsWorkflow(page,label){
  const menu=page.locator('table.client-roster-table tbody>tr').first().locator('.list-row-actions');
  await menu.locator('summary').click();await menu.locator('.roster-more-actions').click();await menu.locator('[data-roster-action="extend-date"]').click();
  const dialog=page.locator('dialog.cbs-dialog');await dialog.locator('[data-billing-setting="expiry"]').waitFor();
  assert.equal(await dialog.locator('input[aria-label="Client code"]').inputValue(),'JBD-1001');
  assert.equal(await dialog.locator('input[aria-label="PPPoE username"]').inputValue(),'rafiq1081');
  assert.equal(await dialog.locator('[data-billing-setting="expiry"]').inputValue(),'2026-11-28');
  assert.equal(await dialog.locator('[data-billing-setting="vip"]').isChecked(),false);
  await dialog.locator('[data-billing-setting="remarks"]').fill('Fixture requested extension and VIP protection.');
  await dialog.locator('[data-billing-setting="expiry"]').fill('2026-12-05');
  await dialog.locator('[data-billing-setting="grace"]').fill('2026-12-07');
  await dialog.locator('[data-billing-setting="vip"]').check();
  assert.match(await dialog.innerText(),/Bills, dues and collections continue/);
  await assertMenuBounds(page,dialog,'Expiry/Grace/VIP editor');
  if(label.endsWith('dark'))assert.notEqual(await dialog.evaluate(element=>getComputedStyle(element).backgroundColor),'rgb(255, 255, 255)');
  await page.screenshot({path:path.join(output,label+'-settings.png'),fullPage:false});
  const successfulPostsBefore=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&request.url.includes('/billing-date/settings')).length);
  let before=await updateCounts(page);await dialog.locator('[data-menu-key="save-billing-settings"]').click();
  await dialog.waitFor({state:'hidden'});await assertSingleUpdate(page,before,'billing-settings');
  assert.equal(await page.locator('dialog[open].cbs-dialog').count(),0,'A verified expiry/grace/VIP save closes its form automatically');
  assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&request.url.includes('/billing-date/settings')).length),successfulPostsBefore+1,'Successful settings save performs exactly one POST');
  // Closing the native modal must restore focus to the now-closed Action summary.
  await page.waitForFunction(element=>{
    const target=element.querySelector('summary');
    return !element.open&&!!target&&target===document.activeElement&&target.getBoundingClientRect().width>0&&target.getBoundingClientRect().height>0;
  },await menu.elementHandle(),{timeout:3000}).catch(error=>{
    throw new Error('Automatic close did not restore focus to the closed Action summary',{cause:error});
  });
  const saved=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&request.url.includes('/billing-date/settings')).at(-1));
  assert.deepEqual(saved.body,{customer_id:1,version:'1'.padStart(64,'0'),changes:{expiry:'2026-12-05',graceUntil:'2026-12-07',isVip:true,remarks:'Fixture requested extension and VIP protection.'}});
  if(await menu.getAttribute('open')===null)await menu.locator('summary').click();
  await menu.locator('.roster-more-actions').click();await menu.locator('[data-roster-action="extend-date"]').click();await dialog.locator('[data-billing-setting="expiry"]').waitFor();
  assert.equal(await dialog.locator('[data-billing-setting="expiry"]').inputValue(),'2026-12-05');
  assert.equal(await dialog.locator('[data-billing-setting="grace"]').inputValue(),'2026-12-07');
  assert.equal(await dialog.locator('[data-billing-setting="vip"]').isChecked(),true);
  assert.equal(await dialog.locator('[data-billing-setting="remarks"]').inputValue(),'Fixture requested extension and VIP protection.');
  assert.equal(await dialog.locator('[data-menu-key="save-billing-settings"]').isDisabled(),true,'Reopening persisted, unchanged settings cannot post them twice');
  for(const outcome of ['conflict','unknown','missing']){
    await dialog.locator('[data-billing-setting="remarks"]').fill('Fixture '+outcome+' outcome');
    await page.evaluate(value=>window.__fixtureSettingsOutcome=value,outcome);before=await updateCounts(page);
    const count=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&request.url.includes('/billing-date/settings')).length);
    await dialog.locator('[data-menu-key="save-billing-settings"]').click();await dialog.locator('[data-menu-key="reload-billing-settings"]').waitFor();
    assert.equal(await dialog.isVisible(),true,'A '+outcome+' outcome keeps the settings form open for review');
    await assertMenuBounds(page,dialog,'Billing settings validation error');
    assert.equal(await dialog.locator('[data-menu-key="save-billing-settings"]').isDisabled(),true,'A '+outcome+' outcome requires an explicit reload');
    await settleUpdates(page);
    assert.equal((await updateCounts(page)).updates,before.updates,'Unverified settings do not publish a success');
    assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&request.url.includes('/billing-date/settings')).length),count+1,'No automatic settings retry');
    await dialog.locator('[data-menu-key="reload-billing-settings"]').click();await dialog.locator('[data-billing-setting="expiry"]').waitFor();
  }
  await dialog.locator('[data-menu-key="close-billing-settings"]').click();await dialog.waitFor({state:'hidden'});
  await page.waitForFunction(element=>!element.open&&element.querySelector('summary')===document.activeElement,await menu.elementHandle(),{timeout:3000});
  await page.keyboard.press('Escape');
}
async function checkGeneratedBillsWorkflow(page,label){
  const {profile,panel}=await openProfileBills(page);
  await panel.locator('[data-menu-key="profile-generate-bill"]').click();
  let editor=page.locator('dialog[data-roster-dialog="bill-editor"]');await editor.waitFor({state:'visible'});
  await editor.locator('[data-menu-key="profile-bill-month"]').fill('2027-01');
  await editor.locator('[data-menu-key="profile-bill-due-date"]').fill('2027-01-28');
  await editor.locator('[data-menu-key="profile-bill-package"]').selectOption('2');
  await editor.locator('[data-menu-key="profile-bill-amount"]').fill('650');
  await editor.locator('[data-menu-key="profile-bill-remarks"]').fill('Fixture January bill.');
  assert.equal(await editor.locator('[data-menu-key="profile-bill-update-service"]').count(),0,'Generating one invoice does not change the current package');
  await assertMenuBounds(page,editor,'Generated bill editor');await page.screenshot({path:path.join(output,label+'-generate-bill.png'),fullPage:false});
  let before=await updateCounts(page);await editor.locator('button[type="submit"]').click();
  const row=panel.locator('tr[data-invoice-id="1001"]');await row.waitFor();let after=await assertSingleUpdate(page,before,'invoice');
  assert.equal(after.invoiceReads,before.invoiceReads+1,'The matching invoice panel reloads once after generation');
  const created=await page.evaluate(()=>window.__fixtureRequests.find(request=>request.method==='POST'&&request.url==='/api/invoices'));
  assert.deepEqual(created.body,{customer_id:1,package_id:2,amount:650,notes:'Fixture January bill.',billing_period:'2027-01',due_date:'2027-01-28',notify:false});
  assert.match(await row.innerText(),/2027-01/);assert.match(await row.innerText(),/Premium 50 Mbps/);assert.match(await row.innerText(),/650/);
  assert.match(await page.locator('table.client-roster-table tbody>tr').first().locator('.billing-status-button.partial').textContent(),/650/,'The authorized customer roster projection refreshes its new outstanding balance');
  await row.locator('[data-menu-key="profile-edit-generated-bill"]').click();editor=page.locator('dialog[data-roster-dialog="bill-editor"]');
  assert.equal(await editor.locator('[data-menu-key="profile-bill-month"]').isDisabled(),true,'An issued invoice keeps its original billing month');
  const current=editor.locator('[data-menu-key="profile-bill-update-service"]');assert.equal(await current.isChecked(),false,'Changing an invoice never silently changes current service');
  await editor.locator('[data-menu-key="profile-bill-amount"]').fill('725');await editor.locator('[data-menu-key="profile-bill-remarks"]').fill('Fixture approved invoice revision.');
  await assertMenuBounds(page,editor,'Issued bill editor');await page.screenshot({path:path.join(output,label+'-edit-bill.png'),fullPage:false});
  before=await updateCounts(page);await editor.locator('button[type="submit"]').click();await editor.waitFor({state:'hidden'});await assertSingleUpdate(page,before,'invoice');
  let patch=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='PATCH'&&request.url==='/api/invoices').at(-1));
  assert.deepEqual(patch.body,{customer_id:1,invoice_id:1001,package_id:2,amount:725,notes:'Fixture approved invoice revision.',expected_snapshot:'fixture-invoice-1001-1',update_current_package:false,expected_customer_snapshot:'fixture-customer-1-1'});
  assert.match(await row.innerText(),/725/);assert.match(await row.innerText(),/Fixture approved invoice revision/);
  await row.locator('[data-menu-key="profile-edit-generated-bill"]').click();editor=page.locator('dialog[data-roster-dialog="bill-editor"]');
  await editor.locator('[data-menu-key="profile-bill-update-service"]').check();await editor.locator('[data-menu-key="profile-bill-amount"]').fill('775');
  await editor.locator('[data-menu-key="profile-bill-remarks"]').fill('Fixture explicitly changes future service.');
  assert.match(await editor.innerText(),/Future monthly charge: ৳ 900/);assert.match(await editor.innerText(),/Router synchronization runs separately/);
  before=await updateCounts(page);await editor.locator('button[type="submit"]').click();await editor.waitFor({state:'hidden'});await assertSingleUpdate(page,before,'package');
  patch=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='PATCH'&&request.url==='/api/invoices').at(-1));
  assert.equal(patch.body.update_current_package,true);assert.equal(patch.body.expected_snapshot,'fixture-invoice-1001-1-next');assert.equal(patch.body.expected_customer_snapshot,'fixture-customer-1-1');
  assert.match(await panel.innerText(),/Current package updated; check the router sync state/);assert.doesNotMatch(await panel.innerText(),/MikroTik Sync Completed/);
  assert.match(await page.locator('table.client-roster-table tbody>tr').first().locator('[data-roster-group="package"]').innerText(),/Premium 50 Mbps/,'The same-tab roster refreshes the explicitly changed current package');
  for(const outcome of ['conflict','unknown']){
    await row.locator('[data-menu-key="profile-edit-generated-bill"]').click();editor=page.locator('dialog[data-roster-dialog="bill-editor"]');
    await editor.locator('[data-menu-key="profile-bill-amount"]').fill(outcome==='conflict'?'800':'825');
    await editor.locator('[data-menu-key="profile-bill-remarks"]').fill('Fixture '+outcome+' invoice response');
    await page.evaluate(value=>window.__fixtureInvoiceOutcome=value,outcome);before=await updateCounts(page);
    const count=await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='PATCH'&&request.url==='/api/invoices').length);
    await editor.locator('button[type="submit"]').click();await editor.locator('[role="alert"]').waitFor();
    await assertMenuBounds(page,editor,'Invoice conflict or unknown outcome');
    assert.equal(await editor.locator('button[type="submit"]').isDisabled(),true,'A '+outcome+' invoice outcome requires a fresh read');
    await settleUpdates(page);assert.equal((await updateCounts(page)).updates,before.updates,'An unverified invoice write never publishes success');
    assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='PATCH'&&request.url==='/api/invoices').length),count+1,'No automatic invoice retry');
    await editor.locator('header button').click();await editor.waitFor({state:'hidden'});
    await panel.getByRole('button',{name:'Refresh List',exact:true}).click();
    await page.waitForFunction(start=>window.__fixtureRequests.filter(request=>request.method==='GET'&&request.url==='/api/invoices?view=profile&customer_id=1').length>start,before.invoiceReads);
    // The fixture records a request before the async response has been rendered.
    // Await the actual invoice row, not merely the start of the GET or an animation frame.
    if(outcome==='unknown')await row.filter({hasText:/825/}).waitFor({state:'visible',timeout:5000});
    await settleLayout(page);
    assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='PATCH'&&request.url==='/api/invoices').length),count+1,'Refreshing the invoice must not repeat the write');
  }
  assert.match(await row.innerText(),/825/,'An explicit read resolves an unknown save without repeating the write');
  await assertMenuBounds(page,profile,'Profile with generated bills');await page.screenshot({path:path.join(output,label+'-generated-bills.png'),fullPage:false});
  await profile.locator('header button').first().click();await profile.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.method==='POST'&&['/api/payments','/api/customer-connection-control','/api/sms-send'].includes(new URL(request.url,location.origin).pathname)).length),0,'Bill/settings edits do not create a payment, send a message or claim router completion');
}
async function checkUpdateChannels(page,peer){
  await Promise.all([page.waitForFunction(()=>window.__fixtureCustomerUpdates&&document.querySelector('table.client-roster-table')),peer.waitForFunction(()=>window.__fixtureCustomerUpdates&&document.querySelector('table.client-roster-table'))]);
  await Promise.all([settleLayout(page),settleLayout(peer)]);
  const before=await updateCounts(page),peerBefore=await updateCounts(peer);
  await page.evaluate(()=>window.__fixtureCustomerUpdates.publishCustomerUpdate(1,'invoice'));
  await page.waitForFunction(start=>window.__fixtureUpdates.length>start,before.updates);await peer.waitForFunction(start=>window.__fixtureUpdates.length>start,peerBefore.updates);
  await page.bringToFront();await page.waitForFunction(n=>window.__revalidations>n,before.revalidations);await peer.bringToFront();await peer.waitForFunction(n=>window.__revalidations>n,peerBefore.revalidations);await Promise.all([settleUpdates(page),settleUpdates(peer)]);
  const local=await updateCounts(page),remote=await updateCounts(peer);
  assert.equal(local.updates,before.updates+1);assert.equal(remote.updates,peerBefore.updates+1,'BroadcastChannel and storage deliver one deduplicated cross-tab update');
  assert.equal(local.revalidations,before.revalidations+1);assert.equal(remote.revalidations,peerBefore.revalidations+1,'A cross-tab update refreshes the other route once');
  await page.evaluate(()=>{
    const update=window.__fixtureUpdates.at(-1),channel=new BroadcastChannel('jupiter-customer-updates');
    window.dispatchEvent(new CustomEvent('jupiter:customer-updated',{detail:update}));channel.postMessage(update);channel.close();
    localStorage.setItem('jupiter-customer-updates',JSON.stringify(update));localStorage.removeItem('jupiter-customer-updates');
    for(const invalid of [{...update,nonce:'stale',at:0},{...update,nonce:'wrong-customer',customerId:-1},{...update,nonce:'wrong-kind',change:'secret'}])window.dispatchEvent(new CustomEvent('jupiter:customer-updated',{detail:invalid}));
  });
  await Promise.all([settleUpdates(page),settleUpdates(peer)]);
  assert.deepEqual(await updateCounts(page),local,'Duplicate and invalid events do not cause a same-tab revalidation loop');
  assert.deepEqual(await updateCounts(peer),remote,'The duplicate cross-tab delivery does not refresh again');
  await page.bringToFront();
  const tools=page.locator('[data-menu-key="clients-tools"]'),panel=page.locator('[data-auto-sync-panel]');
  await tools.waitFor();assert.equal(await panel.isVisible(),false,'Auto Sync controls are hidden until the list Tools menu opens');
  await tools.click();await panel.waitFor();
  const global=panel.getByRole('checkbox').first(),module=panel.getByRole('checkbox').nth(1);
  await global.uncheck();
  await tools.click();
  const beforeOff=await updateCounts(page);
  await page.evaluate(()=>window.__fixtureCustomerUpdates.publishCustomerUpdate(1,'payment'));
  await settleUpdates(page);
  assert.equal((await updateCounts(page)).revalidations,beforeOff.revalidations,'Global OFF suppresses background event refresh');
  await tools.click();
  await panel.getByRole('button',{name:'Refresh',exact:true}).click();
  assert.equal(await panel.isVisible(),false,'Manual refresh closes the list Tools menu');
  await page.waitForFunction(n=>window.__revalidations>n,beforeOff.revalidations);
  assert.equal((await updateCounts(page)).revalidations,beforeOff.revalidations+1,'Manual read remains available with Global OFF');
  await tools.click();
  await global.check();await module.uncheck();
  await tools.click();
  const beforeModule=await updateCounts(page);
  await page.evaluate(()=>window.__fixtureCustomerUpdates.publishCustomerUpdate(1,'invoice'));
  await settleUpdates(page);
  assert.equal((await updateCounts(page)).revalidations,beforeModule.revalidations,'Module OFF suppresses event refresh');
  await tools.click();await module.check();await tools.click();

}

/* #826: render both real form components with synthetic loader data. Only
 * server operations, router hooks and translations are mocked. Browser checks
 * use the production form CSS; no customer or network request is submitted. */
async function verifyClientFormParity(browser) {
  const vm=require('node:vm'),ts=require('typescript'),React=require('react');
  const {renderToStaticMarkup}=require('react-dom/server');
  let loaderData;
  const modules=new Map();
  const importedStyles=new Map();
  const router={
    useLoaderData:()=>loaderData,useActionData:()=>undefined,
    useLocation:()=>({pathname:'/customers/new',search:'',hash:'',key:'client-form-parity'}),
    useFetcher:()=>({state:'idle',data:undefined,submit(){throw Error('Unexpected submission');}}),
    useNavigation:()=>({state:'idle',formData:undefined,location:undefined}),
    useRevalidator:()=>({state:'idle',revalidate(){throw Error('Unexpected revalidation');}}),
    Link:({to,children,...props})=>React.createElement('a',{href:to,...props},children),
    Form:({children,...props})=>React.createElement('form',props,children),
  };
  function load(relative){
    const absolute=path.resolve(repo,relative);
    if(modules.has(absolute))return modules.get(absolute);
    const exports={};modules.set(absolute,exports);
    if(absolute.endsWith('.css')){
      importedStyles.set(absolute,fs.readFileSync(absolute,'utf8'));
      return exports;
    }
    const code=ts.transpileModule(fs.readFileSync(absolute,'utf8'),{
      fileName:absolute,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}
    }).outputText;
    vm.runInNewContext(code,{exports,console,Date,URL,Response,crypto:globalThis.crypto,require(specifier){
      if(specifier==='react'||specifier==='react/jsx-runtime'||specifier==='react-dom')return require(specifier);
      if(specifier==='react-router')return router;
      if(specifier.endsWith('/use-ui-language'))return {useUiLanguage:()=>({language:'en',t:value=>value})};
      // Server-only imports are unused in this render. A submit is impossible.
      if(specifier.includes('.server')||specifier.endsWith('/db')||specifier.endsWith('/customer-entry-storage')||specifier.endsWith('/customers.new'))return {};
      if(!specifier.startsWith('.'))throw Error('Unexpected form render import: '+specifier);
      const base=path.resolve(path.dirname(absolute),specifier);
      const file=[base,base+'.ts',base+'.tsx'].find(candidate=>fs.existsSync(candidate)&&fs.statSync(candidate).isFile());
      if(!file)throw Error('Missing form render dependency: '+specifier);
      return load(file);
    }},{filename:absolute});
    return exports;
  }
  const entry=load('app/lib/customer-entry.ts');
  const add=load('app/routes/customers.new.tsx').default;
  const edit=load('app/routes/customers.$customerId.edit.tsx').default;
  const custom={id:'custom_11111111-1111-4111-8111-111111111111',label:'Fixture installation note',section:'identity',kind:'text',hidden:false,rule:'optional',source:'',equals:''};
  const layout={revision:4,sections:entry.initialSections,fields:[...entry.initialFields.map(f=>f.id==='special_note'?{...f,hidden:true}:f),custom]};
  const packages=[{id:1,name:'Fixture 20 Mbps',speed_mbps:20,price:1000,profile_name:'fixture',server_name:'Fixture router'}];
  const zones=[{id:10,name:'Fixture zone'}],subZones=[{id:20,parent_id:10,name:'Fixture sub-zone'}],boxes=[{id:30,parent_id:20,sub_zone_id:20,zone_id:10,name:'Fixture box'}];
  const publishedSections=[{key:'fixture',label:{en:'Fixture details',bn:'Fixture details'},visible:true,fields:[{key:'fixture_note',label:{en:'Fixture note',bn:'Fixture note'},source:'custom',type:'text',visible:true,required:false,width:1}]}];
  const tools={day:15,individual:true,prorate:true,invoice:"Pending",sources:["OLT / 1"],splitters:["Cabinet 1"],trace:{revision:0,source_label:"",splitter_name:""}};
  const shared={tools,layout,used:[],canManageFields:true,canManageLocations:true,canQuickConfigure:true,packages,zones,subZones,boxes,configOptions:[],publishedSections};
  loaderData={...shared,billingMonth:'2026-11',joiningDate:'2026-11-20',suggestedCode:'JBD-12345678',suggestedUsername:'pppoe-12345678',canEditMonthlyBill:true,staff:['Fixture employee']};
  const addFixture=loaderData;
  const addHtml=renderToStaticMarkup(React.createElement(add));
  const {defaults:clientDefaults}=load('app/lib/client-workflow.ts');
  const presetValues={...clientDefaults,revision:2,district:'Fixture district',upazila:'Fixture thana',clientType:'Fixture residential',connectionType:'Fixture fiber',activationDate:'2028-02-29',billingMonth:'2028-03',enabled:{district:true,upazila:true,clientType:true,connectionType:true,activationDate:true,billingMonth:true}};
  const presetConfig=[['district','Fixture district'],['upazila','Fixture thana'],['client-type','Fixture residential'],['connection-type','Fixture fiber']].map(([category,name])=>({category,name,status:'active'}));
  loaderData={...addFixture,configOptions:presetConfig,presets:{...presetValues,next:''}};
  const prefilledHtml=renderToStaticMarkup(React.createElement(add));
  loaderData={...loaderData,presets:{...loaderData.presets,clean:true}};
  const cleanPresetHtml=renderToStaticMarkup(React.createElement(add));
  loaderData={...loaderData,presets:{...loaderData.presets,clean:false,district:'Unavailable district',enabled:{...loaderData.presets.enabled,activationDate:false}}};
  const unavailablePresetHtml=renderToStaticMarkup(React.createElement(add));
  loaderData={...shared,entryLayout:layout,publishedValues:{fixture_note:'Existing note'},publishedRevision:'fixture',
    customer:{id:1,name:'Fixture Customer',phone:'01700000000',mobile_number:'01700000001',client_code:'FIXTURE-1',username:'fixture-1',protocol_type:'pppoe',package_id:1,monthly_bill:850,box_id:30,billing_status:'active',client_type:'Regular',status:'active',client_profile:'Home',connection_date:'2026-11-01',expire_date:'2026-12-01',billing_start_month:'2026-11',billing_day:1,assigned_to:'Fixture employee',latitude:23.81,longitude:90.41,custom_form_data:JSON.stringify({[custom.id]:'Existing cabinet'})},
    selectedZoneId:10,selectedSubZoneId:20,staff:[{id:1,name:'Fixture employee'}],routerOptions:[],hasPppoeSecret:true,canViewSensitiveDocuments:false,canViewKyc:false,kycDocuments:[],onboardingConsents:[],nidBackAvailable:false,nidBackUnavailable:false,canToggle:false,canInternet:false};
  const editFixture=loaderData;
  const editHtml=renderToStaticMarkup(React.createElement(edit));
  const noteLayout={...layout,fields:layout.fields.map(f=>f.id==='special_note'?{...f,hidden:false}:f)};
  loaderData={...addFixture,layout:noteLayout};
  const addNoteHtml=renderToStaticMarkup(React.createElement(add));
  loaderData={...editFixture,entryLayout:noteLayout,customer:{...editFixture.customer,special_note:'Saved note'}};
  const editNoteHtml=renderToStaticMarkup(React.createElement(edit));
  const css=[...['theme-tokens.css','ui-customizer.css','jupiter-reference-ui.css','jupiter-brand.css','erp-responsive.css','client-list-shell.css','workspace-theme.css','client-workflow.css','client-form-reference.css'].map(name=>fs.readFileSync(path.join(repo,'app/styles',name),'utf8')),...importedStyles.values()].join('\n');
  const presetExpected={district:'Fixture district',upazila:'Fixture thana',client_type:'Fixture residential',connection_type:'Fixture fiber',connection_date:'2028-02-29',billing_start_month:'2028-03'};
  for(const [mode,html,width,theme] of [['prefilled',prefilledHtml,1440,'light'],['clean',cleanPresetHtml,390,'dark'],['unavailable',unavailablePresetHtml,390,'light']]){
    const page=await browser.newPage({viewport:{width,height:960}});
    try{
      await page.route('**/*',route=>route.abort());
      await page.setContent('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;max-width:100%;box-sizing:border-box}*,*:before,*:after{box-sizing:border-box}'+css+'</style><div class="j-shell appearance-shell" data-jupiter-brand="default" data-workspace-surface="default" data-theme="'+theme+'">'+html+'</div>');
      for(const [name,value] of Object.entries(presetExpected)){
        const field=page.locator('[name="'+name+'"]');
        assert.equal(await field.count(),1);
        const expected=mode==='clean'?'':mode==='unavailable'&&name==='district'?'':mode==='unavailable'&&name==='connection_date'?'2026-11-20':value;
        assert.equal(await field.inputValue(),expected,'Preset '+name+' '+mode);
        if(mode==='clean')assert.equal(await page.getByRole('button',{name:value,exact:true}).count(),1,'Suggestion chip '+name);
      }
      assert.ok((await page.evaluate(()=>document.documentElement.scrollWidth))<=width+1);
      await page.screenshot({path:path.join(output,'client-presets-'+mode+'-'+width+'-'+theme+'.png'),fullPage:true});
    }finally{await page.close();}
  }
  console.log('PASS actual rendered client presets: active prefill, clean chips, stale choice and disabled field fallback');
  // The existing standard note is rendered once on the reference staff row
  // only if visible; the hidden-note fixture below still proves OFF is hidden.
  for(const [mode,html] of [['add',addNoteHtml],['edit',editNoteHtml]]){
    const page=await browser.newPage({viewport:{width:1440,height:960}});
    try{
      await page.route('**/*',route=>route.abort());
      await page.setContent('<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;max-width:100%;box-sizing:border-box}*,*:before,*:after{box-sizing:border-box}'+css+'</style></head><body><div class="j-shell appearance-shell" data-jupiter-brand="default" data-workspace-surface="default" data-theme="light">'+html+'</div></body></html>');
      const note=page.locator('[name=special_note]');
      assert.equal(await note.count(),1,'Visible note is not duplicated');
      assert.equal(await note.evaluate(el=>el.closest('[data-form-part]').dataset.formPart),'service');
      const row=await page.locator('.client-service-staff-row:has([name=special_note])').evaluate(grid=>['reference_by','connected_by','assigned_to','affiliate_id','special_note'].map(name=>Math.round([...grid.children].find(child=>child.querySelector('[name="'+name+'"]')).getBoundingClientRect().top)));
      assert.ok(Math.max(...row)-Math.min(...row)<=3,'Five small staff/note fields share one row: '+JSON.stringify(row));
      if(mode==='edit')assert.equal(await note.inputValue(),'Saved note');
    }finally{await page.close();}
  }
  for(const width of [1440,412,390,360])for(const theme of ['light','dark']){
    const snapshots={};
    for(const [mode,html] of [['add',addHtml],['edit',editHtml]]){
      const page=await browser.newPage({viewport:{width,height:width>1000?960:844},deviceScaleFactor:1});
      try{
        await page.route('**/*',route=>route.abort());
        await page.setContent('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;max-width:100%;box-sizing:border-box}*,*:before,*:after{box-sizing:border-box}'+css+'</style></head><body><div class="j-shell appearance-shell" data-jupiter-brand="default" data-workspace-surface="default" data-theme="'+theme+'">'+html+'</div></body></html>');
        await settleLayout(page);
        const headings=page.locator('.new-customer-card>.client-section-heading');
        assert.equal(await page.getByRole('button',{name:'Download safe JSON summary'}).count(),0,'No JSON export action in compact client entry');
        if(mode==='add')assert.equal(await page.getByRole('button',{name:'Print / Save Summary as PDF'}).count(),1,'PDF summary stays available');
        assert.equal(await headings.count(),2,'Exactly two numbered standard sections');
        const addresses=page.locator('.client-address-row');
        assert.equal(await addresses.locator('textarea[name=present_address]').count(),1);
        assert.equal(await addresses.locator('textarea[name=permanent_address]').count(),1);
        assert.equal(await addresses.locator('input[name=same_as_present]').count(),1,'Both addresses and Same as Present stay in one group');
        if(width===1440){const alignment=await addresses.evaluate(el=>[...el.querySelectorAll('textarea')].map(n=>Math.round(n.getBoundingClientRect().top)));assert.equal(new Set(alignment).size,1,'Two address inputs on one PC row');}
        const vip=await page.locator('.client-form-flags .client-flag:has(input[name=is_vip])').evaluate(el=>{const probe=document.createElement('span');probe.style.backgroundColor='var(--brand-warning-bg)';el.append(probe);const expected=getComputedStyle(probe).backgroundColor;probe.remove();return {actual:getComputedStyle(el).backgroundColor,expected};});
        assert.equal(vip.actual,vip.expected,'Highlighted VIP checkbox uses the central warning token');
        assert.notEqual(vip.actual,'rgba(0, 0, 0, 0)');
        const service=page.locator('[data-form-part=service]');
        assert.equal(await service.locator('[name=protocol_type]').count(),1,'Protocol is in Service, not network product information');
        assert.equal(await page.locator('[data-form-part=network] [name=protocol_type]').count(),0);
        const serviceFields=await service.evaluate(grid=>[...grid.children].slice(0,4).map(child=>child.querySelector('[name]')?.name??child.textContent.trim()));
        assert.deepEqual(serviceFields.slice(1),['protocol_type','package_id','mikrotik_profile'],'Server / Protocol / Package / Profile share Service line');
        assert.deepEqual(await headings.locator('h2').allTextContents(),['Personal & Contact Information','Network, Product & Service Information']);
        assert.ok(await page.locator('.jos-field-caption .client-field-icon').count()>10,'Reference field icons visible');
        const red=await page.locator('.jos-field-caption .client-required').first().evaluate(el=>{const probe=document.createElement('span');probe.style.color='var(--cf-red)';el.parentElement.append(probe);const expected=getComputedStyle(probe).color;probe.remove();const style=getComputedStyle(el);return {color:style.color,expected,background:style.backgroundColor,border:style.borderTopWidth};});
        assert.equal(red.color,red.expected,'Required mark uses the central semantic error color');
        assert.equal(red.background,'rgba(0, 0, 0, 0)','Plain red star has no box');
        assert.equal(red.border,'0px');
        if(width===1440){
          const group=await page.locator('.registration-grid:has(> .client-social-fields + .client-identity-check + .client-location-map)').evaluate(el=>[...el.querySelectorAll(':scope > :is(.client-social-fields,.client-identity-check,.client-location-map)')].map(n=>Math.round(n.getBoundingClientRect().top)));
          assert.equal(new Set(group.slice(1)).size,1,'KYC and location align in a compact right-hand panel');
          assert.equal(await page.locator('.client-reference-contact').evaluate(el=>getComputedStyle(el).display),'grid');
          const contact=await page.locator('.client-reference-contact').evaluate(grid=>{const address=grid.querySelector('[name=permanent_address]').getBoundingClientRect(),kyc=grid.querySelector('.client-identity-check').getBoundingClientRect(),map=grid.querySelector('.client-location-map').getBoundingClientRect(),social=grid.querySelector('.client-social-fields').getBoundingClientRect();return {addressRight:address.right,kycLeft:kyc.left,kycRight:kyc.right,mapLeft:map.left,socialRight:social.right,socialTop:social.top,kycTop:kyc.top,kycBottom:kyc.bottom,mapBottom:map.bottom,mapTop:map.top}});
          assert.ok(contact.addressRight<=contact.kycLeft&&contact.kycRight<=contact.mapLeft&&contact.socialRight<=contact.kycLeft&&contact.socialTop>=contact.kycTop&&contact.socialTop<Math.max(contact.kycBottom,contact.mapBottom)&&Math.abs(contact.kycTop-contact.mapTop)<3,'Left address/social and right KYC/map share the reference panel: '+JSON.stringify(contact));
          assert.equal(await page.locator('.client-map-surface').evaluate(el=>Math.round(el.getBoundingClientRect().height)),110);
          const aligned=await page.evaluate(()=>{
            const network=document.querySelector('[data-form-part=network]');
            const service=document.querySelector('[data-form-part=service]');
            const measure=(grid,selectors)=>selectors.map(selector=>{
              const node=grid.querySelector(selector);
              const cell=[...grid.children].find(el=>el.contains(node));
              const {top,left,width}=cell.getBoundingClientRect();
              return {top,left,width};
            });
            const rows=[
              ...[["zone","sub_zone","box_id","connection_type"],["cable_requirement_m","fiber_code","core_number","core_color"],["device_type","device_serial","vendor","purchase_date"]]
                .map(ids=>measure(network,ids.map(id=>'[name="'+id+'"]'))),
              measure(service,['[name=client_code]','[id$="-client-monthly-bill"]','[name=client_type]','[name=billing_status]']),
              measure(service,['[name=username]','[name=pppoe_secret]','[name=connection_date]','[name=billing_start_month]'])
            ];
            const trace=network.querySelector('[data-field=fiber-trace]').getBoundingClientRect();
            const expiry=['[name=expire_date]','[name=billing_day]','.client-cycle','.client-first-bill'].map(selector=>service.querySelector(selector).getBoundingClientRect().left);
            return {rows,traceTop:trace.top,expiry};
          });
          for(const row of aligned.rows) row.forEach((cell,i)=>{
            assert.ok(Math.abs(cell.top-row[0].top)<2 && Math.abs(cell.left-aligned.rows[0][i].left)<2 && Math.abs(cell.width-row[0].width)<2, 'Four aligned desktop columns '+JSON.stringify(row));
          });
          assert.ok(aligned.traceTop>aligned.rows[2][0].top,'Trace follows the device row');
          assert.ok(aligned.expiry.every((left,i)=>Math.abs(left-aligned.rows[0][i].left)<4),'Expiry, day, cycle and estimate align with the same tracks');
          const rows=await page.locator('.registration-grid:not(.client-reference-contact)').evaluateAll(grids=>grids.map(grid=>{
            const box=grid.getBoundingClientRect(),cs=getComputedStyle(grid),left=box.left+parseFloat(cs.paddingLeft),right=box.right-parseFloat(cs.paddingRight),rows=[];
            for(const child of grid.children){const r=child.getBoundingClientRect();if(!r.width||!r.height)continue;let row=rows.find(x=>Math.abs(x.top-r.top)<2);if(!row){row={top:r.top,left:r.left,right:r.right};rows.push(row)}else{row.left=Math.min(row.left,r.left);row.right=Math.max(row.right,r.right)}}
            return rows.map(row=>({start:Math.round(Math.abs(row.left-left)),end:Math.round(Math.abs(right-row.right))}));
          }).flat());
          assert.ok(rows.every(row=>row.start<=2&&row.end<=2),'All PC rows occupy the available width without trailing empty cells: '+JSON.stringify(rows));
          assert.equal(await page.locator('.jos-field-caption').first().evaluate(el=>getComputedStyle(el).fontSize),'14px','Clearer desktop labels');
          assert.equal(await page.locator('input[name=name]').evaluate(el=>getComputedStyle(el).fontSize),'14px','Clearer desktop control text');
          const narrow=await page.locator('[data-form-part=service]:has([name=affiliate_id])').evaluate(grid=>{
            const fields=['billing_day','expire_date','reference_by','connected_by','assigned_to','affiliate_id'];
            return fields.map(name=>{const parent=['billing_day','expire_date'].includes(name)?grid:grid.querySelector('.client-service-staff-row');const item=[...parent.children].find(child=>child.querySelector('[name="'+name+'"]'));const measured=name==='billing_day'?item?.querySelector('[name=billing_day]'):item;return {name,width:measured?.getBoundingClientRect().width,top:item?.getBoundingClientRect().top}});
          });
          assert.ok(narrow.every(f=>f.width>0&&f.width<370),'Short service fields stay one-quarter width '+JSON.stringify(narrow));
          const noteWidth=await page.locator('input[name^="custom_"]').first().evaluate(el=>el.getBoundingClientRect().width);
          assert.ok(noteWidth>0&&noteWidth<380,'Custom note remains compact');
          const publishedNoteWidth=await page.locator('input[name="ui_field.fixture_note"]').evaluate(el=>el.getBoundingClientRect().width);
          assert.ok(publishedNoteWidth<=341,'Single published note never stretches full width');
          if(mode==='add')await page.locator('[data-form-part=contact]').screenshot({path:path.join(output,'client-contact-compact-'+theme+'.png')});
        }
        assert.equal(await page.locator('.new-customer-action-bar').evaluate(el=>getComputedStyle(el).position),'static','Save footer never overlays fields');
        assert.equal(await page.locator('.client-upload-row input[name=registration_form_no]').count(),1,'Registration number shares its document row');
        if(width===1440){
          assert.equal(await page.locator('.client-upload-row').first().evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),5,'Five document/registration columns fill the PC row');
          assert.equal(await page.locator('.client-upload-row input[type=file]').first().evaluate(el=>Math.round(el.getBoundingClientRect().height)),32,'Compact PC upload height');
          if(mode==='add')await page.locator('.client-upload-row').first().screenshot({path:path.join(output,'client-registration-uploads-'+theme+'.png')});
        }
        const metric=await page.evaluate(()=>{
          const form=document.querySelector('main.new-customer-page form');
          const cards=[...form.querySelectorAll(':scope>.new-customer-card')];
          const controls=['name','phone','client_code','username','package_id','billing_day'].map(name=>{
            const element=form.querySelector('[name="'+name+'"]'),style=getComputedStyle(element);
            return {name,border:style.borderRadius,font:style.fontSize,background:style.backgroundColor,height:style.minHeight};
          });
          const selectMetrics=[...form.querySelectorAll('.registration-grid select:not([multiple])')].filter(el=>el.getBoundingClientRect().height>0).map(el=>{
            const style=getComputedStyle(el),px=key=>parseFloat(style[key])||0;
            const content=el.getBoundingClientRect().height-px('paddingTop')-px('paddingBottom')-px('borderTopWidth')-px('borderBottomWidth');
            const line=px('lineHeight')||px('fontSize')*1.2;
            return {name:el.name,content,line};
          });
          return {selectMetrics,sections:cards.map(card=>({tone:card.dataset.tone,title:card.querySelector('header h2').textContent,parts:[...card.querySelectorAll(':scope > [data-form-part]')].map(el=>({id:el.dataset.formPart,columns:getComputedStyle(el).gridTemplateColumns.split(' ').length}))})),
            controls,documentWidth:document.documentElement.scrollWidth,bodyWidth:document.body.scrollWidth,
            save:form.querySelector('button[type="submit"]').textContent.trim(),forms:document.querySelectorAll('main.new-customer-page form').length,
            name:form.querySelector('[name="name"]').value,packageId:form.querySelector('[name="package_id"]').value,
            secret:form.querySelector('[name="pppoe_secret"]').value,hiddenNote:!!form.querySelector('[name="special_note"]'),
            custom:form.querySelector('[name="custom_11111111-1111-4111-8111-111111111111"]').value,
            published:form.querySelector('[name="ui_field.fixture_note"]').value};
        });
        if(mode==='add'){
          const form=page.locator('main.new-customer-page form');
          for(const [name,value] of Object.entries({client_code:'JBD-12345678',username:'pppoe-12345678',zone:'10',sub_zone:'20',package_id:'1',connection_date:'2026-11-20',billing_start_month:'2026-11'})){
            assert.equal(await form.locator('[name="'+name+'"]').inputValue(),value,name+' prefilled on Add');
          }
          await form.locator('[name="username"]').fill('staff-edited-login');
          assert.equal(await form.locator('[name="username"]').inputValue(),'staff-edited-login');
        }
        assert.equal(await page.locator('main.new-customer-page form details:not(.client-employees details,.client-form-stack>details)').count(),0);
        assert.equal(await page.locator('.client-quick-add-button').count(),5,'Zone, Sub Zone, Box, Package and Client Type have quick add dialogs');
        assert.equal(await page.locator('.client-form-stack input[placeholder="New Zone name"]:visible').count(),0,'Inline Zone editor is replaced by the existing configuration dialog');
        assert.equal(await page.locator('.client-form-stack input[placeholder="New Sub Zone"],.client-form-stack input[placeholder="New Box name"]').count(),2,'Sub Zone and Box legacy controls remain mounted');
        assert.equal(await page.locator('[name=source_label]').count(),1);
        assert.equal(await page.locator('main.new-customer-page .client-form-intro h1').evaluate(e=>getComputedStyle(e).color),'rgb(255, 255, 255)');
        snapshots[mode]=metric;
        await page.screenshot({path:path.join(output,'client-form-'+mode+'-'+width+'-'+theme+'.png'),fullPage:true});
        if(mode==='add'&&[1440,390].includes(width)) {const section=page.locator('[data-form-part=service]');await section.screenshot({path:path.join(output,'client-service-'+width+'-'+theme+'.png')});}
        assert.equal(metric.forms,1,'One multipart form per route');
        assert.equal(metric.hiddenNote,false,'Both forms honor hidden fields');
        assert.equal(metric.secret,'','Existing secret must never be prefilled in plaintext');
        assert.equal(metric.save,'Save & Exit');
        if(width<=412){
          for(const field of ['zone','sub_zone','box_id','package_id']){
            const dropdown=metric.selectMetrics.find(item=>item.name===field);
            assert.ok(dropdown,mode+' mobile fixture includes '+field);
          }
          const lifecycle=page.locator('.client-lifecycle');
          assert.equal(await lifecycle.count(),1,mode+' single Client Status selector');
          assert.equal(await page.locator('[name=billing_status]').count(),1);
          assert.equal(await lifecycle.locator('input[type=hidden][name=billing_status]').inputValue(),mode==='add'?'pending':'active');
          const choices=await lifecycle.locator('.client-lifecycle-options button').evaluateAll(buttons=>buttons.map(button=>{
            const box=button.getBoundingClientRect();
            return {value:button.dataset.lifecycle,selected:button.getAttribute('aria-pressed'),left:box.left,right:box.right,width:box.width,height:box.height};
          }));
          assert.deepEqual(choices.map(choice=>choice.value),['pending','active','blocked','inactive','left','free']);
          assert.deepEqual(choices.filter(choice=>choice.selected==='true').map(choice=>choice.value),[mode==='add'?'pending':'active']);
          assert.ok(choices.every(choice=>choice.left>=0&&choice.right<=width+1&&choice.height>=40&&Math.abs(choice.width-choices[0].width)<=1&&Math.abs(choice.height-choices[0].height)<=1),mode+' equal, visible lifecycle choices: '+JSON.stringify(choices));
          for(const dropdown of metric.selectMetrics)assert.ok(dropdown.content>=dropdown.line+2,
            mode+' mobile native select needs room for descenders at '+width+' '+theme+': '+JSON.stringify(dropdown));
        }
        assert.ok(metric.documentWidth<=width+1&&metric.bodyWidth<=width+1,mode+' form must fit viewport at '+width+' '+theme);
      }finally{await page.close();}
    }
    assert.deepEqual(snapshots.edit.sections,snapshots.add.sections,'Configured section order and responsive columns match');
    assert.deepEqual(snapshots.edit.controls,snapshots.add.controls,'Common form controls have the same visual CSS');
    assert.equal(snapshots.edit.name,'Fixture Customer');
    assert.equal(snapshots.edit.packageId,'1');
    assert.equal(snapshots.edit.custom,'Existing cabinet');
    assert.equal(snapshots.edit.published,'Existing note');
    console.log('PASS actual Add/Edit form parity '+width+' '+theme);
  }
}

// Focused actual-route acceptance for the owner's single-place status display.
// Reuses the canonical fixture/HTTP boundary and never talks to a live ERP.
async function connectionStatusOnly(){
  const built=await buildPreview(output),{server,origin}=await serve();
  const captures=[],failures=[];
  let browser;
  const capture=async(name,width,theme,permission='')=>{
    const label=`connection-status-${name}-${width}-${theme}${permission?'-'+permission:''}`;
    const page=await browser.newPage({viewport:{width,height:width>1000?960:844},deviceScaleFactor:1});
    const errors=[],blockedExternal=[],executedExternal=[];
    page.setDefaultTimeout(10000);
    page.on('pageerror',error=>errors.push(error.message));
    page.on('response',response=>{if(new URL(response.url()).origin!==origin)executedExternal.push(response.url());});
    await page.route('**/*',route=>{
      if(new URL(route.request().url()).origin===origin)return route.continue();
      blockedExternal.push(route.request().url());return route.abort();
    });
    const started=Date.now(),readonly=permission==='read-only',compact=name==='network-control';
    const rowSelector=compact?'.ocm-compact-scroll tbody>tr':'table.client-roster-table tbody>tr';
    try{
      await page.goto(`${origin}/?page=${name}&theme=${theme}&scenario=connection-status${permission?'&permissions='+permission:''}`);
      const rows=page.locator(rowSelector);
      await rows.first().waitFor();await page.locator(`.j-shell[data-theme="${theme}"]`).waitFor();await settleLayout(page);
      if(!compact)await openRosterDetails(page);
      assert.equal(await rows.count(),6,'All six independent evidence cases render');
      assert.equal(await rows.locator('.connection-status-line').count(),6,'Exactly one compact status per customer');
      assert.equal(await rows.locator('.connection-status-badge').count(),6,'There is no second status badge');
      assert.equal(await rows.locator('.roster-presence-dot').count(),0,'Avatar status copies are removed');
      assert.equal(await rows.locator('button.connection-pill').count(),readonly?0:6,'Read-only monitoring does not create a router control');
      if(!readonly){await checkConnectionPills(page,rowSelector);if(['customers','billing','monitoring'].includes(name)&&[390,1440].includes(width))await checkConnectionAppearance(page,rowSelector);}
      else await assertConnectionBadges(rows);
      const measured=[];
      for(let index=0;index<6;index++){
        const row=rows.nth(index),line=row.locator('.connection-status-line');
        await line.scrollIntoViewIfNeeded();await settleLayout(page);
        const detail=await row.evaluate(element=>{
          const line=element.querySelector('.connection-status-line'),pill=element.querySelector('.connection-pill'),box=line.getBoundingClientRect(),p=pill?.getBoundingClientRect(),style=getComputedStyle(line);
          const glyphs=[...line.children].flatMap(span=>{const range=document.createRange();range.selectNodeContents(span);return [...range.getClientRects()].map(rect=>({left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom}));});
          const action=element.querySelector('.billing-status-action'),trigger=action?.querySelector('.billing-status-button');
          return {status:line.dataset.connectionStatus,text:line.textContent.trim().replace(/^([●○])\s*/,'$1 '),font:style.fontSize,color:style.color,
            line:{left:box.left,right:box.right,top:box.top,bottom:box.bottom,width:box.width,client:line.clientWidth,scroll:line.scrollWidth},
            control:line.closest('.connection-list-control')?.getBoundingClientRect().toJSON(),
            pill:p?{left:p.left,right:p.right,top:p.top,bottom:p.bottom,width:p.width}:null,glyphs,
            otherText:element.innerText.replace(line.innerText,''),statusParent:line.closest('[data-roster-group]')?.dataset.rosterGroup,
            payment:action?{text:action.innerText.trim(),trigger:trigger?.innerText.trim(),dateNodes:action.querySelectorAll('time,.bl-payment-meta,.roster-expiry,.bl-expiry,.ocm-expiry').length}:null,
            expiryCount:element.querySelectorAll('[data-roster-group="payment"] .roster-expiry,[data-roster-group="payment"] .bl-expiry,[data-roster-group="payment"] .ocm-expiry').length};
        });
        measured.push(detail);
        const expected=readonly?([0,5].includes(index)?'online':'unknown'):['online','offline','never','unknown','offline','online'][index];
        assert.equal(detail.status,expected,`Row ${index+1} uses verified evidence`);
        assert.equal(detail.statusParent,'control','The single observation belongs to the control column');
        if(expected==='offline'||expected==='online'&&index===5&&!readonly){
          const match=/^● (?:(00)\.|([1-9]\d*)d )(\d{2})\.(\d{2})\.(\d{2})$/.exec(detail.text);
          assert.ok(match,'Known online/offline starts retain seconds and show a literal day suffix from one day');
          const seconds=Number(match[2]??match[1])*86400+Number(match[3])*3600+Number(match[4])*60+Number(match[5]);
          const base=11050+(index===4?125*86400:0);
          assert.ok(seconds>=base&&seconds<=base+Math.ceil((Date.now()-started)/1000)+2,'The counter uses the current-session start or real disconnection, including 125-day history');
        }else assert.equal(detail.text,{online:'● Online',never:'○ Never',unknown:'○ Unknown'}[expected]);
        assert.equal(detail.font,width<=760?'11px':'10px','Status font scales without compressing the timer');
        assert.ok(detail.line.scroll<=detail.line.client+1,'The status never overflows its own width');
        assert.doesNotMatch(detail.otherText,/\bOffline\b|Last Seen|Never connected/,'No Offline/Last Seen copy appears elsewhere in the row');
        if(detail.pill){
          assert.ok(detail.line.top>=detail.pill.bottom,'Status appears below the pill');
          assert.ok(detail.line.width<=detail.pill.width+.5 && Math.abs(detail.line.bottom-detail.line.top-15)<=1 && detail.line.bottom-detail.line.top<detail.pill.bottom-detail.pill.top,'The clock keeps its compact slot and stays within the default switch width');
          assert.ok(detail.control&&detail.line.left>=detail.control.left-1&&detail.line.right<=detail.control.right+1,'Status bounds stay inside its own control container');
          assert.ok(Math.abs((detail.line.left+detail.line.right-detail.pill.left-detail.pill.right)/2)<=2,'The independent timer stays centered under the switch');
          assert.ok(detail.glyphs.every(glyph=>glyph.left>=detail.line.left-1&&glyph.right<=detail.line.right+1),'Every status glyph stays inside its badge');
        }
        if(detail.payment){
          assert.equal(detail.payment.text,detail.payment.trigger,'The payment action has only its visible button text');
          assert.equal(detail.payment.dateNodes,0,'Receipt/expiry dates are not nested below Due/Pay');
        }
        if(!compact&&!readonly)assert.equal(detail.expiryCount,1,'The designated expiry column remains intact');
      }
      let uptimeTick=null;
      if(!readonly){
        const currentLine=rows.nth(5).locator('.connection-status-line');
        await currentLine.scrollIntoViewIfNeeded();await settleLayout(page);
        const before=await currentLine.textContent();
        await page.waitForFunction(({selector,before})=>document.querySelectorAll(selector)[5]?.textContent!==before,{selector:rowSelector+' .connection-status-line',before},{timeout:3500});
        const after=await currentLine.textContent();
        const elapsed=text=>{const match=/(?:(00)\.|([1-9]\d*)d )(\d{2})\.(\d{2})\.(\d{2})/.exec(text);assert.ok(match);return Number(match[2]??match[1])*86400+Number(match[3])*3600+Number(match[4])*60+Number(match[5]);};
        const advancedSeconds=elapsed(after)-elapsed(before);
        assert.ok(advancedSeconds>=1&&advancedSeconds<=3,'A visible online current-session clock ticks without a loader refresh');
        uptimeTick={before,after,advancedSeconds};
      }
      if(!compact&&!readonly){
        assert.equal(await rows.locator('.billing-status-button').count(),6,'All payment actions remain available');
        const dateField=name==='customers'?'[data-list-col="c17"]':name==='billing'?'.bl-payment-meta':'.ocm-payment-date';
        assert.ok(await rows.first().locator(`[data-roster-group="payment"] ${dateField}`).count()>0,'The designated payment-date field remains available');
      }
      await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
      if(!compact&&!readonly){
        const fits=await rows.nth(4).evaluate(row=>{
          const line=row.querySelector('.connection-status-line'),pill=row.querySelector('.connection-pill');
          const range=document.createRange();
          range.selectNodeContents(line.lastElementChild);
          const before=row.getAttribute('style');
          try{
            return [44,48,52,56,96].every(width=>{
              row.style.setProperty('--connection-switch-width',width+'px');
              const box=line.getBoundingClientRect(),button=pill.getBoundingClientRect(),ink=range.getBoundingClientRect();
              return button.width===width && box.width>0 && box.width<=button.width+.5 &&
                Math.abs(box.left+box.right-button.left-button.right)<=2 && range.getClientRects().length===1 &&
                ink.left>=box.left-1 && ink.right<=box.right+1 && line.scrollWidth<=line.clientWidth+1;
            });
          }finally{if(before===null)row.removeAttribute('style');else row.setAttribute('style',before)}
        });
        assert.ok(fits,'The 125-day timer fits under compact, standard and large switches');
      }
      // Saved field visibility continues to control the relocated status.
      if(!permission&&width===1440&&theme==='light'&&['customers','billing'].includes(name)){
        const columns=page.locator('.list-columns');
        await columns.locator('summary').click();await columns.getByLabel('M.Status / Last Seen',{exact:true}).uncheck();await settleLayout(page);
        assert.equal(await rows.locator('.connection-status-line:visible').count(),0,'Hiding the original status field hides the relocated line');
        await page.reload();await page.locator(rowSelector).first().waitFor();await openRosterDetails(page);await settleLayout(page);
        assert.equal(await page.locator(rowSelector+' .connection-status-line:visible').count(),0,'Saved status visibility survives a reload');
        await page.locator('.list-columns>summary').click();await page.locator('.list-columns').getByLabel('M.Status / Last Seen',{exact:true}).check();await settleLayout(page);
        assert.equal(await page.locator(rowSelector+' .connection-status-line:visible').count(),6);
        if(name==='customers'){
          for(const field of ['C.Status','Internet ON/OFF']){
            await page.locator('.list-columns').getByLabel(field,{exact:true}).uncheck();await settleLayout(page);
            assert.equal(await page.locator(rowSelector+' .connection-status-line:visible').count(),0,field+' keeps its visibility contract');
            await page.locator('.list-columns').getByLabel(field,{exact:true}).check();await settleLayout(page);
          }
        }
      }
      const requests=await page.evaluate(()=>window.__fixtureRequests);
      const forbidden=requests.filter(request=>{
        const url=new URL(request.url,origin),method=request.method.toUpperCase();
        const shellWrite=method==='POST'&&['/api/hrm/erp-page-view','/api/session-heartbeat'].includes(url.pathname);
        return !['GET','HEAD','LOADER'].includes(method)&&!shellWrite||['/api/payments','/api/pay','/billing/collections'].includes(url.pathname)||readonly&&url.pathname==='/api/customer-connection-control';
      });
      assert.deepEqual(forbidden,[],'Visual checks issue no payment/router writes or unauthorized control reads');
      assert.deepEqual(errors,[],'The real routes render without page errors');
      assert.deepEqual(executedExternal,[],'Every external request is blocked before execution');
      captures.push({name,width,theme,permission,rows:measured,uptimeTick,errors,blockedExternal,executedExternal,requestCount:requests.length,screenshot:label+'.png'});
      console.log('PASS '+label);
    }catch(error){
      failures.push({label,error:error.message,errors});
      await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});
      console.error('FAIL '+label+': '+error.message);
    }finally{await page.close();}
  };
  try{
    browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
    for(const name of ['customers','billing','monitoring','network-control'])for(const width of [360,390,412,980,1024,1280,1440,1536])for(const theme of ['light','dark'])await capture(name,width,theme);
    for(const width of [1440,390])for(const theme of ['light','dark'])await capture('monitoring',width,theme,'read-only');
  }catch(error){
    failures.push({label:browser?'focused-suite':'browser-launch',error:error.message});
    throw error;
  }finally{
    fs.writeFileSync(path.join(output,'connection-status-results.json'),JSON.stringify({status:!browser?'blocked':failures.length?'failed':'passed',environment:{node:process.version,platform:process.platform,arch:process.arch,browserExecutable:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||'playwright-managed'},built,captures,failures},null,2));
    await browser?.close();await new Promise(resolve=>server.close(resolve));
  }
  assert.deepEqual(failures,[],'Focused connection-status regressions; inspect artifacts/client-roster/connection-status-results.json');
  console.log(`PASS connection-status-only: ${captures.length} route/viewport/theme cases`);
}

async function checkCollectionStaff(page,origin) {
  await page.goto(origin+'/?page=daily&collection-staff=1&received_by=320');
  const form=page.locator('form.filters');
  const picker=key=>form.locator('details[data-staff-filter="'+key+'"]');
  const receiver=picker('received_by'),approver=picker('approved_by'),entry=picker('entry_by');
  const values=(container,key)=>container.evaluate((el,k)=>new FormData(el).getAll(k).sort(),key);
  const receivedIds=['20','21','320'];
  const tabs=[['Webhook Payments','webhook'],['Paybill Payments','paybill'],['Collected Bills','collected']];
  assert.deepEqual(await values(form,'received_by'),['320'],'Legacy single-ID bookmark');
  await receiver.locator('summary').focus();
  await page.keyboard.press('Enter');
  await receiver.getByRole('searchbox').fill('Sam');
  for(const id of [20,21])await receiver.getByRole('checkbox',{name:'Sam · #'+id,exact:true}).check();
  assert.deepEqual(await values(form,'received_by'),receivedIds,'Search retains already-selected Bengali employee');
  await page.keyboard.press('Escape');
  assert.equal(await receiver.evaluate(el=>el.open),false);
  for(const [control,name] of [[approver,'Sam · #21'],[entry,'রহিম · #320']]){
    await control.locator('summary').click();
    await control.getByRole('checkbox',{name,exact:true}).check();
    await control.getByRole('button',{name:'Done',exact:true}).click();
  }
  for(const [label,tab] of tabs){
    await page.locator('.collection .tabs').getByRole('link',{name:label,exact:true}).click();
    await page.waitForURL(url=>url.searchParams.get('tab')===tab);
    assert.deepEqual(await values(form,'received_by'),receivedIds,'Switching tabs retains all three receivers, including unapplied edits');
    assert.deepEqual(await values(form,'approved_by'),['21']);
    assert.deepEqual(await values(form,'entry_by'),['320']);
    await form.getByRole('button',{name:'Apply Filters'}).click();
    await page.waitForURL(url=>url.searchParams.get('tab')===tab);
    const query=new URL(page.url()).searchParams;
    assert.deepEqual(query.getAll('received_by').sort(),receivedIds);
    assert.equal(query.get('from'),'2026-11-01');assert.equal(query.get('to'),'2026-11-30');
    await page.reload();
    assert.deepEqual(await values(form,'received_by'),receivedIds,'Copied GET URL restores every staff ID');
  }
  await page.locator('.collection .tabs').getByRole('link',{name:'Collected Bills',exact:true}).click();
  const search=page.locator('.list-search');
  const pageSize=page.locator('form').filter({has:page.locator('select[name="limit"]')});
  for(const otherForm of [search,pageSize]){
    assert.deepEqual(await values(otherForm,'received_by'),receivedIds);
    assert.deepEqual(await values(otherForm,'approved_by'),['21']);
    assert.deepEqual(await values(otherForm,'entry_by'),['320']);
  }
  const next=new URL(await page.locator('.pages a').last().getAttribute('href'),origin);
  assert.equal(next.searchParams.get('page'),'2');
  assert.deepEqual(next.searchParams.getAll('received_by').sort(),receivedIds);
  assert.deepEqual(next.searchParams.getAll('approved_by'),['21']);
  assert.deepEqual(next.searchParams.getAll('entry_by'),['320']);
  await receiver.locator('summary').click();
  await receiver.getByRole('button',{name:'Clear',exact:true}).click();
  assert.deepEqual(await values(form,'received_by'),[]);
  assert.deepEqual(await values(form,'approved_by'),['21'],'Clearing receivers leaves the other role filters intact');
  await form.getByRole('button',{name:'Apply Filters'}).click();
  await page.waitForURL(url=>url.searchParams.get('tab')==='collected'&&!url.searchParams.has('received_by'));
  const edit=page.locator('td.entry-notes details');
  await edit.locator('summary').click();
  assert.equal(await edit.locator('input[list]').inputValue(),'Previous receiver · #9');
  const remarks=edit.getByRole('textbox',{name:'Remark'});
  await remarks.evaluate(input=>{
    input.value='Fixture note only';
    input.dispatchEvent(new Event('input',{bubbles:true}));
  });
  assert.equal(await remarks.inputValue(),'Fixture note only','Remarks field retains the text before save');
  await edit.getByRole('button',{name:'Save'}).click();
  const payload=await page.evaluate(()=>window.__fixtureRequests.findLast(r=>r.url==='/api/payments'&&r.method==='POST'&&r.body?.intent==='update')?.body);
  assert.equal(payload.notes,'Fixture note only');
  assert.equal(Object.hasOwn(payload,'received_by'),false,'Remarks must preserve the historical receiver');
}

async function checkDailyReviewDialogs(page,origin,theme) {
  await page.goto(origin+'/?page=daily&collection-review=1&theme='+theme);
  const dialog=page.locator('dialog.entry-review');
  await page.getByRole('button',{name:'Approve payment 90',exact:true}).click();
  await dialog.waitFor();
  assert.match(await dialog.locator('#review-summary').innerText(),/1 ·/);
  await assertMenuBounds(page,dialog,'Approve payment');
  assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(r=>r.url==='/api/payments/approvals'&&r.method==='POST').length),0,'Opening a review never approves a payment');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'Reject payment 90',exact:true}).click();
  const reason=dialog.locator('#payment-reject-reason');
  const confirm=dialog.locator('button[data-decision=reject]');
  await reason.waitFor();
  assert.equal(await reason.evaluate(el=>el===document.activeElement),true);
  assert.equal(await confirm.isEnabled(),false);
  await reason.fill('Fixture rejection reason');
  assert.equal(await confirm.isEnabled(),true);
  await assertMenuBounds(page,dialog,'Reject payment');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
}

async function checkProviderHistory(page,origin,width,theme) {
  await page.setViewportSize({width,height:900});
  const history=origin+'/?page=daily&provider-history=1&theme='+theme;
  for(const [rights,csv,print] of [['none',0,0],['csv',1,0],['print',0,1]]){
    await page.goto(history+'&history-rights='+rights);
    await page.locator('.collection .tabs').getByRole('link',{name:'Paybill Payments',exact:true}).click();
    await page.getByRole('table',{name:'Paybill Payment History'}).waitFor();
    assert.equal(await page.getByRole('link',{name:'Export CSV'}).count(),csv,rights+' export entitlement');
    assert.equal(await page.getByRole('link',{name:'Print / PDF'}).count(),print,rights+' print entitlement');
  }
  await page.goto(history+'&history-rights=both');
  await page.locator('.collection .tabs').getByRole('link',{name:'Paybill Payments',exact:true}).click();
  const table=page.getByRole('table',{name:'Paybill Payment History'});
  assert.match(await page.locator('.provider-panel > p.muted').first().innerText(),/Paybill history matching the current filters/);
  assert.equal(await table.locator('tbody tr').count(),2);
  for(const label of ['TrxID','From Wallet','Payment Status','TrxStatus'])
    assert.equal(await table.getByRole('columnheader',{name:label,exact:true}).count(),1);
  assert.match(await table.locator('tbody tr').first().innerText(),/••••5678.*Automatically Settled/s);
  assert.match(await table.locator('tbody tr').last().innerText(),/Payment Unsettled/);
  await table.getByRole('button',{name:'Transfer payment',exact:true}).click();
  const transfer=page.getByRole('dialog',{name:'Payment Settlement',exact:true});
  assert.match(await transfer.innerText(),/FIXTURE-UNMATCHED/);
  const query=transfer.getByRole('searchbox',{name:'Client ID / Name / Mobile'});
  await query.fill('ab');
  await transfer.getByText('Enter at least 3 characters',{exact:true}).waitFor();
  assert.equal(await transfer.getByRole('button',{name:'Submit for approval',exact:true}).isEnabled(),false);
  await query.fill('abc');
  await page.waitForFunction(()=>window.__fixtureRequests.some(r=>r.url.includes('view=collection-customers')&&r.url.includes('q=abc')));
  assert.equal(await page.evaluate(()=>window.__fixtureRequests.some(r=>r.url.includes('view=collection-customers')&&new URL(r.url,location.origin).searchParams.get('q')==='ab')),false);
  await transfer.getByRole('button',{name:'Close',exact:true}).last().click();
  await transfer.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.__fixtureRequests.some(r=>r.method==='POST'&&(r.url.includes('/api/unmatched-payments')||r.url.includes('view=webhook-transfer')))),false);

  for(const name of ['Reseller','Assigned Staff','POP','Payment Status','PAYMENT METHOD','Show entries'])
    assert.equal(await page.getByRole('combobox',{name,exact:true}).count(),1);
  assert.match(await page.getByRole('link',{name:'Export CSV'}).getAttribute('href'),/provider_export=csv/);
  assert.match(await page.getByRole('link',{name:'Print / PDF'}).getAttribute('href'),/provider_export=print/);
  const layout=await table.evaluate(table=>{
    const region=table.parentElement;
    return {
      documentWidth:document.documentElement.scrollWidth,
      regionWidth:region.clientWidth,
      tableWidth:table.getBoundingClientRect().width,
      regionScrollWidth:region.scrollWidth,
      borders:[...table.querySelectorAll('th,td')].every(cell=>{
        const style=getComputedStyle(cell);
        return style.borderRightWidth==='1px'&&style.borderBottomWidth==='1px';
      })
    };
  });
  assert.equal(layout.borders,true,'Every provider history cell has a visible grid border');
  assert.ok(layout.documentWidth<=width+1,'Only the table region may scroll horizontally');
  if(width>=1000)assert.ok(Math.abs(layout.tableWidth-layout.regionWidth)<=1,'History table fills even an ultrawide card');
  else assert.ok(layout.regionScrollWidth>layout.regionWidth,'All provider history columns are reachable on a phone');
  await table.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(output,'provider-history-'+width+'-'+theme+'.png')});
  await table.getByRole('button',{name:'Transaction Details'}).first().click();
  const dialog=page.getByRole('dialog',{name:'Transaction Details'});
  assert.match(await dialog.innerText(),/FIXTURE-PAYBILL-001/);
  await dialog.getByRole('button',{name:'Close'}).click();
  await page.locator('.collection .tabs').getByRole('link',{name:'Webhook Payments',exact:true}).click();
  assert.equal(await page.locator('.provider-panel [role=status]').innerText(),'No collection records found.');
  const empty=await page.locator('.history-empty').boundingBox();
  assert.ok(empty && empty.x>=0 && empty.x+empty.width<=width+1,'Empty state stays inside the page');
  if(width>=1000){
    const bottomGap=await page.locator('.provider-panel').evaluate(panel=>
      document.querySelector('.j-content').getBoundingClientRect().bottom-panel.getBoundingClientRect().bottom);
    assert.ok(bottomGap<=32,'An empty panel fills the available page height');
  }
  await page.goto(origin+'/?page=daily&theme='+theme+'&language=bn&history-dictionary=1');
  await page.locator('.collection .tabs a[href*="tab=paybill"]').click();
  assert.equal(await page.locator('.provider-panel > p.muted').first().innerText(),'পরীক্ষার পেমেন্ট বিবরণ','Keep the stored description override');
  assert.equal(await page.locator('.history-empty').innerText(),'কোনো আদায়ের রেকর্ড পাওয়া যায়নি।');
}

async function main() {
  reportBrowserCheck('started','build');
  const built = await buildPreview(output);
  reportBrowserCheck('passed','build');
  const { server, origin } = await serve();
  const all = [], failures = [];
  let browser,activePhase=null,phaseFailures=0;
  const finishPhase=()=>{if(activePhase)reportBrowserCheck(failures.length===phaseFailures?'passed':'failed',activePhase);};
  const startPhase=phase=>{finishPhase();activePhase=phase;phaseFailures=failures.length;reportBrowserCheck('started',phase);};
  try {
    startPhase('launch');
    browser = await chromium.launch({ headless: true, executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    startPhase('network-reference');
    // The actual new router settings and compact control-panel routes, using
    // the same isolated fixture renderer. Never connect to a production router.
    for(const width of [1536,390,980])for(const theme of ['light','dark']){
      // 980px portrait touch viewport also covers a phone requesting desktop layout.
      const page=await browser.newPage({viewport:{width,height:width===980?1440:width>1000?900:844},hasTouch:width!==1536,deviceScaleFactor:1});
      const label='network-reference-'+width+'-'+theme,errors=[],external=[];
      page.setDefaultTimeout(10000);
      page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>{
        if(new URL(route.request().url()).origin===origin)return route.continue();
        // Existing ERP typography requests a static Google Fonts stylesheet.
        // Keep it blocked in the offline fixture, just like every external
        // request; only this exact stylesheet is an expected attempt.
        const request=route.request();
        if(!(request.method()==='GET'&&request.resourceType()==='stylesheet'&&request.url()==='https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Hind+Siliguri:wght@400;500;600;700&display=swap'))external.push(request.url());
        return route.abort();
      });
      try{
        await page.goto(origin+'/?page=router-settings&theme='+theme);
        if(width===980){
          const sidebar=page.locator('.j-sidebar');
          const toggle=page.locator('.j-menu-toggle');
          await sidebar.waitFor({state:'hidden'});
          assert.equal(await toggle.getAttribute('aria-expanded'),'false','Closed tablet drawer must not cover page controls');
          await toggle.click();
          await sidebar.waitFor({state:'visible'});
          assert.equal(await toggle.getAttribute('aria-expanded'),'true');
          await page.locator('.j-sidebar-backdrop').click({position:{x:width-20,y:100}});
          await sidebar.waitFor({state:'hidden'});
          assert.equal(await toggle.getAttribute('aria-expanded'),'false');
        }
        const grid=page.locator('.mk-w-grid');
        const card=grid.locator('article').filter({hasText:'DEMO Core-PPPoE'});
        const summary=card.locator('.subscriber-summary');
        await summary.waitFor();
        assert.deepEqual(await summary.locator('dd').allTextContents(),['24','17','7','3']);
        assert.equal(await card.locator('.device-mode-list .device-pill').count(),6);
        assert.equal(await card.locator('.device-mode-list [data-status="Active"]').count(),2);
        assert.equal(await card.locator('.device-mode-list [data-status="Standby"]').count(),3);
        assert.equal(await card.locator('.device-mode-list [data-status="Offline"]').count(),1);
        assert.equal(await card.locator('footer button.mk-w-primary').textContent(),'Sync Now');
        const layout=await grid.evaluate(el=>({cols:getComputedStyle(el).gridTemplateColumns.split(' ').length,
          fits:el.scrollWidth<=el.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth+1,
          buttons:[...el.querySelectorAll('article footer button')].map(b=>b.getBoundingClientRect().height)}));
        assert.equal(layout.cols,1,'Every device occupies one full-width horizontal row at each viewport');
        assert.ok(layout.fits,'Card grid stays inside the viewport');
        if(width!==1536)assert.ok(layout.buttons.length>0&&layout.buttons.every(h=>h>=44),'Touch-friendly card actions');
        await page.screenshot({path:path.join(output,label+'-router-inventory.png')});
        const add=page.getByRole('button',{name:'+ Add Router',exact:true});
        const form=page.locator('dialog.mk-w-modal[open]');
        await add.click();
        await form.getByLabel('Router name',{exact:true}).waitFor();
        const defaultModes=['API','API-SSL','HTTPS / REST','Router Agent','SNMP (read-only)','VPN / Tunnel'];
        for(const mode of defaultModes)assert.equal(await form.getByRole('checkbox',{name:mode,exact:true}).isChecked(),true,mode+' starts enabled and selectable');
        const ping=form.getByRole('checkbox',{name:'Ping & packet loss',exact:true});
        assert.equal(await ping.isChecked(),true,'New router collection starts enabled');
        const discovery=form.getByRole('checkbox',{name:'Auto discovery',exact:true});
        assert.equal(await discovery.isChecked(),true);
        await discovery.uncheck();
        assert.equal(await ping.isChecked(),true,'Changing discovery preserves the independent ping setting');
        const newPort=form.getByLabel('API-SSL port',{exact:true});
        assert.equal(await newPort.inputValue(),'');
        assert.equal(await newPort.getAttribute('min'),'1');
        assert.equal(await newPort.getAttribute('max'),'65535');
        await newPort.fill('2207');
        await page.screenshot({path:path.join(output,label+'-add-router.png')});
        await form.getByRole('button',{name:'Cancel',exact:true}).click();
        await form.waitFor({state:'hidden'});
        await add.click();
        await form.getByLabel('Router name',{exact:true}).waitFor();
        assert.equal(await form.getByLabel('API-SSL port',{exact:true}).inputValue(),'','Cancel discards the unsaved endpoint port');
        assert.equal(await form.getByRole('checkbox',{name:'Auto discovery',exact:true}).isChecked(),true,'Cancel restores the initial independent monitoring preference');
        for(const mode of defaultModes)assert.equal(await form.getByRole('checkbox',{name:mode,exact:true}).isChecked(),true,mode+' remains enabled by default when a fresh draft opens');
        await form.getByRole('button',{name:'Cancel',exact:true}).click();
        await card.getByRole('button',{name:'Edit router',exact:true}).click();
        assert.equal(await form.getByLabel('API-SSL port',{exact:true}).inputValue(),'2207');
        await form.getByRole('button',{name:'Advanced connection settings',exact:true}).click();
        const dialog=page.locator('dialog.nm-router-dialog');
        await dialog.waitFor({state:'visible'});
        assert.equal(await dialog.locator('a[href*="telemetry"],a[href*="https-router-setup"],a[href="/network/devices"]').count(),0);
        const box=await dialog.boundingBox(),footer=await dialog.locator('.nm-dialog-footer').boundingBox();
        assert.ok(box&&footer&&box.x>=-1&&box.x+box.width<=width+1&&footer.y+footer.height<=page.viewportSize().height+1,'Editor and footer stay inside viewport');
        await dialog.locator('[data-section-key="mikrotik-connection-settings"] fieldset').first().waitFor();
        await dialog.locator('.router-collection-grid input[role="switch"]').first().waitFor({state:'attached'});
        const settingsFonts=await dialog.evaluate(el=>{
          const measure=selector=>{const node=el.querySelector(selector);return node?parseFloat(getComputedStyle(node).fontSize):0;};
          const mobile=matchMedia('(max-width:760px), (hover:none) and (pointer:coarse) and (orientation:portrait)').matches;
          return {mobile,heading:measure('.nm-dialog-header h2'),mode:measure('.nm-failover-settings fieldset legend'),credentials:measure('.nm-failover-settings fieldset details summary'),collection:measure('.router-collection-grid label strong'),description:measure('.router-collection-grid label small'),save:measure('.router-collection-panel button')};
        });
        assert.ok(settingsFonts.heading>=23,'Connection settings heading is readable');
        assert.ok(settingsFonts.mode>=(settingsFonts.mobile?18:16),'Mode section heading is readable');
        assert.ok(settingsFonts.credentials>=14,'Credential disclosure has readable text');
        assert.ok(settingsFonts.collection>=(settingsFonts.mobile?16:15),'Collection switches have readable labels');
        assert.ok(settingsFonts.description>=(settingsFonts.mobile?14:13),'Collection descriptions have readable text');
        assert.ok(settingsFonts.save>=(settingsFonts.mobile?15:14),'Settings action text is readable');
        const settingsWeights=await dialog.evaluate(el=>{
          const weight=selector=>{const node=el.querySelector(selector);return node?Number(getComputedStyle(node).fontWeight):0;};
          return {heading:weight('.nm-dialog-header h2'),mode:weight('.nm-failover-settings fieldset legend'),collection:weight('.router-collection-grid label strong'),description:weight('.router-collection-grid label small'),button:weight('.router-collection-panel button')};
        });
        assert.ok(settingsWeights.heading===700&&settingsWeights.mode>=700,'Strong heading hierarchy');
        assert.ok(settingsWeights.collection>=700&&settingsWeights.description>=500&&settingsWeights.button>=700,'Clear bold monitoring labels and actions');


        assert.equal(await dialog.locator('input[name="port"]').inputValue(),'2207','Edit retains the saved custom port');
        await settleLayout(page);
        await page.screenshot({path:path.join(output,label+'-edit-router.png')});
        await dialog.locator('[data-section-key="mikrotik-saved-router-settings"]').scrollIntoViewIfNeeded();
        await page.screenshot({path:path.join(output,label+'-failover.png')});
        await dialog.locator('[data-section-key="mikrotik-discovery-settings"]').scrollIntoViewIfNeeded();
        await page.screenshot({path:path.join(output,label+'-discovery.png')});
        const writes=await page.evaluate(()=>window.__fixtureRequests.filter(r=>!['GET','HEAD'].includes(r.method)&&/\/api\/(?:mikrotik\/|network-ingest\/|nms(?:\?|$))/.test(r.url)));
        assert.deepEqual(writes,[],'Opening the Add/Edit settings performs no router writes or connection tests');
        await dialog.getByLabel('Endpoint to configure').selectOption('https-agent');
        await dialog.getByRole('button',{name:'Router connection settings',exact:true}).click();
        await form.getByLabel('Router name',{exact:true}).waitFor();
        assert.equal(await form.getByLabel('Router name',{exact:true}).inputValue(),'DEMO Core-PPPoE');
        assert.equal(await form.getByRole('checkbox',{name:'Router Agent',exact:true}).count(),1);
        await form.getByRole('button',{name:'Cancel',exact:true}).click();
        if(width===1536&&theme==='light'){
          await page.goto(origin+'/?page=router-settings#https-router-setup');
          const legacy=page.getByRole('dialog',{name:'HTTPS registration'});
          await legacy.waitFor();
          await legacy.getByRole('button',{name:'Close',exact:true}).click();
          assert.equal(new URL(page.url()).hash,'');
          await legacy.waitFor({state:'hidden'});
        }
        await page.goto(origin+'/?page=network-control&theme='+theme);
        await page.locator('.ocm-compact-scroll tbody tr').first().waitFor();
        assert.equal(await page.locator('.ocm-compact-scroll tbody tr').count(),5);
        // BEGIN owner-freeze: monitoring-compact-control-browser-check
        await checkConnectionPills(page,'.ocm-compact-scroll tbody tr');
        // END owner-freeze: monitoring-compact-control-browser-check
        assert.equal(await page.locator('.ocm-reference-panel input[name="q"]').count(),1);
        await page.locator('.ocm-reference-panel .ocm-column-menu summary').click();
        const menu=page.locator('.ocm-reference-panel .ocm-column-menu');
        await menu.getByLabel('Switch Port',{exact:true}).uncheck();
        assert.equal(await page.locator('.ocm-compact-scroll th').filter({hasText:'Switch Port'}).count(),0);
        await menu.getByLabel('Switch Port',{exact:true}).check();
        assert.equal(await page.locator('.ocm-compact-scroll th').filter({hasText:'Switch Port'}).count(),1);
        await settleLayout(page);
        await page.screenshot({path:path.join(output,label+'-client-columns.png')});
        await menu.locator('summary').click();
        await page.screenshot({path:path.join(output,label+'-client-panel.png')});
        const diagnostics=page.locator('.ocm-compact-scroll button[data-menu-key="client-network-diagnostics"]');
        assert.equal(await diagnostics.count(),5,'One combined scoped network diagnostic per client');
        assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(r=>r.url.startsWith('/api/nms')).length),0,'Closed diagnostics do not poll individual customers');
        await diagnostics.first().click();
        const diagnosticDialog=page.locator('dialog[data-roster-dialog="network-diagnostics"]');
        await diagnosticDialog.waitFor({state:'visible'});
        await diagnosticDialog.getByText('Fixture OLT',{exact:true}).waitFor();
        assert.match(await diagnosticDialog.innerText(),/Measured subscriber bandwidth/);
        assert.match(await diagnosticDialog.innerText(),/Optical & Hardware Health/);
        assert.match(await diagnosticDialog.innerText(),/-18\.4 dBm/);
        const diagRequests=await page.evaluate(()=>window.__fixtureRequests.filter(r=>r.url.startsWith('/api/nms')));
        assert.ok(diagRequests.length===1&&diagRequests[0].method==='GET','Combined dialog uses one existing read-only subscriber request');
        await page.screenshot({path:path.join(output,label+'-client-diagnostics.png')});
        await diagnosticDialog.getByRole('button',{name:'Close',exact:true}).last().click();
        await diagnosticDialog.waitFor({state:'hidden'});

        assert.deepEqual(errors,[],'Reference UI renders without application errors');
        assert.deepEqual(external,[],'No unexpected external requests in network preview; all external requests remain blocked');
        console.log('PASS '+label);
      }catch(error){
        reportBrowserCheck('failed',label);failures.push(label+': '+error.message+' '+errors.join('; '));
        await page.screenshot({path:path.join(output,label+'-failure.png')}).catch(()=>{});
        console.error('FAIL '+failures.at(-1));
      }finally{await page.close();}
    }
    startPhase('sidebar-resize');
    await require('./test-settings-sidebar-resize.cjs')(browser,origin);
    startPhase('client-form-parity');
    await verifyClientFormParity(browser);
    await require('./test-client-quick-add-browser.cjs')();
    startPhase('roster');
    for (const name of ['customers', 'billing', 'monitoring']) for (const width of [1536, 1440, 390, 360]) for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width, height: width > 1000 ? 960 : 844 }, deviceScaleFactor: 1 });
      page.setDefaultTimeout(10_000);
      const errors = [], externalRequests = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route => {
        const request = route.request();
        if (new URL(request.url()).origin === origin) return route.continue();
        externalRequests.push(request.url()); return route.abort();
      });
      const label = `${name}-${width}-${theme}`;
      try {
        await page.goto(`${origin}/?page=${name}&theme=${theme}`);
        await page.locator('table.client-roster-table tbody > tr').first().waitFor();
        await page.locator('.j-shell[data-theme="' + theme + '"]').waitFor();
        await page.waitForTimeout(250);
        const measured = await metrics(page);
        assert.equal(await page.locator('table.client-roster-table .billing-entry-pending').count(),0,'Ordinary rows do not show a pending entry');
        all.push({ name, width, theme, ...measured, errors, externalRequests });
        await page.screenshot({ path: path.join(output, label + '.png'), fullPage: true });
        assert.deepEqual(errors, [], 'Actual application render must not throw');
        assert.equal(measured.theme, theme);
        assert.equal(measured.directorySearches, 1, 'Exactly one visible directory search');
        assert.equal(measured.headerSearches, 1, 'The staff header owns one global search');
        await page.keyboard.press('Control+k');
        assert.equal(await page.locator('[data-global-search]').evaluate(input=>input===document.activeElement),true);
        await page.keyboard.press('Tab');
        assert.equal(measured.tableCount, 1, 'One responsive roster');
        assert.equal(measured.rowCount, 5);
        assert.equal(measured.controlCount, 5, 'Exactly one connection control per customer');
        assert.equal(measured.billingStatusCount,5,'Five payment statuses, each serving as the existing collection/receipt action');
        assert.equal(measured.legacyReceiveCount,0,'No duplicate legacy Receive Bill buttons');
        assert.equal(measured.duplicateMobileLists, 0, 'No second hidden mobile control tree');
        assert.ok(measured.documentWidth <= width + 1, `Page overflows: ${measured.documentWidth}px at ${width}px`);
        assert.ok(measured.bodyWidth <= width + 1, `Body overflows: ${measured.bodyWidth}px at ${width}px`);
        assert.deepEqual(measured.controlOverflows, [], 'Connection and payment buttons fit their own cells without clipped labels');
        assert.deepEqual(measured.wrappedSwitchLabels, [], 'ON and OFF labels remain on one line');
        assert.deepEqual(measured.monitoringLinkProblems,[],'Visible Monitoring labels stay on one line inside their diagnostic panel and viewport');
        for(const button of measured.paymentInk)for(const color of button.colors)assert.equal(color,'rgb(255, 255, 255)',`${button.status} keeps readable white default text in both themes`);
        if (width < 500) {
          assert.deepEqual(measured.groupOverflows, [], 'Card fields and controls remain inside mobile viewport');
          if(name==='customers')assert.ok(Math.max(...measured.rowHeights)<=300,'Mobile Client cards must not create narrow implicit tracks or full-screen rows');
          if(name==='customers'||name==='monitoring'){
            const cards=await page.locator('table.client-roster-table tbody>tr[data-client-id][data-ref-expanded=false]').evaluateAll(rows=>rows.map(row=>{
              const box=row.getBoundingClientRect(),rect=selector=>row.querySelector(selector)?.getBoundingClientRect(),center=r=>(r.left+r.right)/2;
              const avatar=rect('.roster-avatar'),track=rect('.connection-pill'),status=rect('.connection-status-line'),select=rect('.roster-select input');
              return {height:box.height,margin:getComputedStyle(row).marginBottom,avatar:avatar&&{width:avatar.width,height:avatar.height},
                switchOffset:avatar?.width&&track?.width?Math.abs(center(avatar)-center(track)):0,statusOffset:avatar?.width&&status?.width?Math.abs(center(avatar)-center(status)):0,checkboxClear:!(avatar?.width&&select?.width)||select.left>=avatar.right-1};
            }));
            assert.ok(cards.length>0,'Phone uses one ordinary customer-card row per record');
            for(const card of cards){assert.ok(card.height>=82&&card.height<=300,'Billing-reference mobile density: '+JSON.stringify(card));assert.equal(card.margin,'5px');if(card.avatar&&card.avatar.width>0){const [portraitWidth,portraitHeight]=width<=600?[60,60]:[46,40];assert.ok(Math.abs(card.avatar.width-portraitWidth)<=1&&Math.abs(card.avatar.height-portraitHeight)<=1,'Billing-reference portrait geometry: '+JSON.stringify(card.avatar));if(name==='customers'&&width<=600)assert.ok(card.switchOffset<=1&&card.statusOffset<=1&&card.checkboxClear,'Client portrait, switch, status and checkbox alignment: '+JSON.stringify(card));}}
          }
          if (name === 'billing' && width <= 400) {
            assert.ok(Math.max(...measured.rowHeights) <= 420,
              `Collapsed phone billing cards should fit half the 844px fixture viewport: ${measured.rowHeights}`);
            const row = page.locator('#billing-list-table tbody > tr').first();
            const cardDetails=row.locator('.ref-mobile-card-toggle[aria-expanded="false"]');if(await cardDetails.count()){await row.locator('.list-row-actions>summary').click();await cardDetails.click();}
            const extra = row.locator('[data-roster-group="payment"] .roster-extra');
            await extra.locator('summary').focus();
            await page.keyboard.press('Enter');
            assert.ok(await extra.locator(':scope > div').isVisible(), 'Payment details remain keyboard accessible');
            const fits = await extra.locator(':scope > div').evaluate(panel => {
              const box = panel.getBoundingClientRect(), card = panel.closest('tr').getBoundingClientRect();
              return box.left >= card.left && box.right <= card.right + 1 && box.bottom <= card.bottom + 1
                && panel.scrollWidth <= panel.clientWidth + 1;
            });
            assert.ok(fits, 'Expanded payment details fit the card without clipping');
            await page.keyboard.press('Enter');
            assert.equal(await extra.getAttribute('open'), null);
          }
          const {height,action,toggle,search,button}=measured.mobileHeader;
          assert.equal(height,46,"Phone header is one compact row");
          assert.ok(Math.abs((action.top+action.bottom)-(toggle.top+toggle.bottom))<=6,"Account and menu controls align");
          assert.ok(search.top<action.bottom&&search.bottom>action.top&&search.height>=28,"Header search stays reachable in the same row");
          assert.ok(measured.mobileHeader.brandVisible&&await page.locator(".j-topbar .j-brand-logo").isVisible(),"The brand remains visible in the phone header");
          assert.ok(measured.mobileHeader.brandScrollWidth<=measured.mobileHeader.brandWidth+1,"Visible section name fits");
        }
        if (width > 1000) assert.ok(Math.max(...measured.rowHeights) <= 95, 'Default desktop rows remain compact at95px or less');
        const palette=await paletteMetrics(page);
        const approved=await expectedDefaultPalette(page,theme);
        await assertMatchingHeader(page,palette,approved.rail);
        if(theme==='light'){
          assert.equal(palette.reference,'true');assert.equal(palette.canvas,'rgba(0, 0, 0, 0)');
          assert.ok(palette.active,'Fixture NavLink must mark the actual current sidebar destination');
          assert.equal(palette.active.color,approved.ink);assert.equal(palette.active.background,approved.active);
        }
        // Geometry and observed status are checked in the full row, after checking collapsed controls above.
        await openRosterDetails(page);
        // BEGIN owner-freeze: list-control-browser-check
        await checkConnectionPills(page);
        // END owner-freeze: list-control-browser-check
        if(width===1440||width===390){
          await checkRemoteIpLinks(page,name);
          await checkMenus(page,name,label);
          if(name==='monitoring')await checkMonitoringDetails(page);
          else await checkVisibility(page,name);
        }
        if ((name === 'billing'||name==='monitoring') && width === 1440 && theme === 'light') {
          assert.equal(await page.evaluate(() => window.__fixtureRequests.filter(request => request.url.startsWith('/api/nms')).length), 0,
            'Closed optical/traffic disclosures make no row requests');
          await page.locator('button[data-menu-key="client-optical-details"]').first().click();
          const network = page.locator('.client-network-popover');
          await network.getByText('Fixture OLT', { exact: true }).waitFor();
          assert.match(await network.innerText(), /-18\.4 dBm/);
          await page.screenshot({ path: path.join(output, label + '-optical.png'), fullPage: false });
          await network.getByRole('button', { name: 'Close', exact: true }).click();
        }
        // BEGIN owner-freeze: list-control-direct-click-browser-check
        if(width===1440&&theme==='light')await checkDirectConnectionToggle(page,label);
        // END owner-freeze: list-control-direct-click-browser-check
        if(width===1440)await checkActionDialogs(page,name,label);
        if (width === 390 || width === 360) {
          await page.locator('.billing-status-button.unpaid').first().click();
          const dialog = page.locator('dialog.quick-collect-dialog'); await dialog.waitFor({ state: 'visible' });
          await dialog.locator('form').waitFor();
          assert.match(await dialog.locator('.quick-collect-options').innerText(), /Set Next Billing Date.*Preview only.*does not save or change a billing date.*Send SMS.*Preview only.*No SMS will be queued or sent/s);
          const options=dialog.locator('.quick-collect-options input[type="checkbox"]');
          assert.equal(await options.count(),2);
          for(const checkbox of await options.all()){
            assert.equal(await checkbox.isEnabled(),true);
            assert.equal(await checkbox.isChecked(),false);
            assert.equal(await checkbox.getAttribute('name'),null);
          }
          assert.match(await dialog.locator('[data-collection-client-code]').innerText(),/^JBD-1002$/);
          const note=dialog.locator('.quick-collect-note textarea');
          assert.equal(await note.isVisible(),true,'Remarks is visible without expanding Collection details');
          assert.equal(await dialog.locator('[data-collection-method]').inputValue(),'cash','Cash starts visibly selected');
          assert.equal(await dialog.locator('input[aria-label="Discount"]').isVisible(),true,'Authorized discount is visible');
          assert.equal(await note.getAttribute('required'),null,'Remarks remains optional');
          await note.focus();await page.keyboard.type('Fixture keyboard note');
          assert.equal(await note.inputValue(),'Fixture keyboard note');
          await page.keyboard.press('Tab');
          assert.ok(await dialog.evaluate(element=>element.contains(document.activeElement)),'Keyboard focus stays in the modal after Remarks');
          const action=await dialog.locator('button[type="submit"]').boundingBox();
          assert.ok(action&&action.height>=43&&action.y>=0&&action.y+action.height<=page.viewportSize().height,'Sticky submission remains reachable at '+width+'px');
          await page.screenshot({ path: path.join(output, label + '-quick-collect.png'), fullPage: false });
          await dialog.locator('button[type="submit"]').click();
          await dialog.getByRole('status').waitFor();
          assert.match(await dialog.innerText(), /Submitted for approval/);
          assert.equal(await dialog.locator('form').count(), 0);
          const postCount = await page.evaluate(() => window.__fixtureRequests.filter(request => request.url === '/api/payments' && request.method === 'POST').length);
          assert.equal(postCount, 1);
          assert.equal(await page.evaluate(()=>window.__fixtureRequests.find(request=>request.url==='/api/payments'&&request.method==='POST')?.body?.notes),'Fixture keyboard note');
          await page.screenshot({ path: path.join(output, label + '-pending.png'), fullPage: false });
        }
        assert.deepEqual(errors, [], 'Application interactions must not throw');
        console.log('PASS ' + label + ' ' + JSON.stringify(measured));
      } catch (error) {
        reportBrowserCheck('failed',label);failures.push(label + ': ' + error.message);
        await page.screenshot({ path: path.join(output, label + '-failure.png'), fullPage: true }).catch(() => {});
        console.error('FAIL ' + failures.at(-1));
      } finally { await page.close(); }
    }
    await checkPendingEntries(browser,origin);
    await checkSavedSwitch(browser,origin);
    startPhase('billing-stamped');
    const savedCases=[];
    // Billing's second recording used an already-stamped V4/custom payload.
    // It must not pass only because the older, marker-free fixtures migrate.
    for(const test of [
      {width:1912,theme:'light',denied:false},
      {width:1912,theme:'dark',denied:false},
      {width:390,theme:'light',denied:false},
      {width:1912,theme:'light',denied:true},
    ]){
      const {width,theme,denied}=test,label=`billing-${width}-${theme}-stamped${denied?'-denied':''}`;
      const page=await browser.newPage({viewport:{width,height:width>1000?910:844}}),errors=[];
      page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=billing&theme=${theme}&layout=billing-stamped${denied?'&permissions=fields-denied':''}`);
        const table=page.locator('table.client-roster-table'),first=table.locator('tbody>tr').first();
        await first.waitFor();await settleLayout(page);
        const measured=await metrics(page),state=await page.evaluate(()=>{
          const state=window.__fixtureSavedState;
          return {raw:state.raw,view:state.view,network:state.canReadNetwork,finance:state.canReadFinance,queries:state.queries.map(query=>query.sql),language:document.documentElement.lang,nav:document.querySelector('.j-shell').dataset.navMode,sidebarRight:document.querySelector('.j-sidebar').getBoundingClientRect().right};
        });
        if(width>1000){
          const ledger=await first.evaluate(row=>['username','code'].map(key=>{
            const cell=row.querySelector('[data-ledger-key="'+key+'"]'),range=document.createRange();
            // The ID line has its own text node. Measure that exact line
            // separately from the permission-gated IP refresh below it.
            range.selectNodeContents(cell.firstChild);const r=range.getBoundingClientRect();
            const refresh=cell.querySelector('button.ledger-ip-refresh');
            return {value:range.toString(),full:cell.textContent,refresh:refresh?.textContent??null,top:r.top,bottom:r.bottom,width:r.width};
          }));
          assert.deepEqual(ledger.map(f=>f.value),['demo1001','DEMO-1001']);
          assert.deepEqual(ledger.map(f=>f.full),[denied?'demo1001':'demo1001IP ↻','DEMO-1001']);
          assert.deepEqual(ledger.map(f=>f.refresh),[denied?null:'IP ↻',null]);
          assert.ok(ledger.every(f=>f.width>0)&&Math.min(...ledger.map(f=>f.bottom))>Math.max(...ledger.map(f=>f.top)),'Visible Billing ID and customer code share a ledger line');
        }
        await openRowDetails(first);await settleLayout(page);
        const composition=await first.evaluate(row=>{
          const box=element=>{const value=element.getBoundingClientRect();return {top:value.top,bottom:value.bottom,height:value.height};};
          const identity=row.querySelector('[data-roster-group="identity"]'),payment=row.querySelector('[data-roster-group="payment"]');
          return {identityOrder:[...identity.querySelectorAll(':scope>.roster-group-content>.roster-field')].map(field=>field.dataset.listCol),ppp:box(identity.querySelector('.roster-field[data-list-col="c1"]')),code:box(identity.querySelector('.roster-field[data-list-col="c0"]')),paymentHeight:payment?box(payment.querySelector(':scope>.roster-group-content')).height:null};
        });
        all.push({name:'billing',layout:'billing-stamped',...test,...measured,state,composition,errors});
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
        assert.deepEqual(errors,[]);assert.equal(state.language,'en');assert.equal(state.nav,'collapsible');assert.ok(state.sidebarRight<=1,'The second video uses the collapsed published desktop sidebar');
        assert.equal(state.raw.rosterVersion,4);assert.equal(state.raw.rosterOrder,'custom');assert.equal(state.raw.rosterActionsVersion,1);assert.equal(state.raw.billingRosterVersion,undefined,'The fixture represents a pre-repair stamped Billing payload');
        const rawFields=state.raw.items.filter(item=>item.place==='column').map(item=>item.id);
        assert.ok(rawFields.indexOf('c8')<rawFields.indexOf('c3'),'The raw saved Billing layout really places Package before Contact');
        assert.equal(state.raw.items.find(item=>item.id==='profile').enabled,false);assert.equal(state.raw.items.find(item=>item.id==='status-scheduler'),undefined);
        for(const id of ['kyc','monitor','devices','usage','invoices','billing','status','grace-date','changelog','statuslog'])assert.equal(state.raw.items.find(item=>item.id===id).enabled,true,'The raw payload includes the legacy '+id+' action');
        assert.equal(state.view.revision,7);assert.equal(state.view.billingRosterVersion,1);assert.equal(state.view.rosterOrder,'reference');assert.equal(state.view.rosterActionsVersion,1);
        assert.ok(state.queries.some(sql=>sql.includes('FROM settings WHERE key='))&&state.queries.some(sql=>sql.includes('erp_ui_publication'))&&state.queries.some(sql=>sql.includes('erp_ui_capabilities')),'The fixture uses the real saved-layout/publication/staff projection');
        assert.equal(measured.rowCount,13);assert.equal(measured.directorySearches,1);assert.equal(measured.headerSearches,1);assert.equal(measured.legacyReceiveCount,0);assert.deepEqual(composition.identityOrder,['c2','c1','c0']);
        assert.ok(measured.documentWidth<=width+1&&measured.bodyWidth<=width+1,'Stamped Billing settings do not overflow the page');
        assert.deepEqual(measured.controlOverflows,[]);assert.deepEqual(measured.wrappedSwitchLabels,[]);
        if(width<500)assert.deepEqual(measured.groupOverflows,[]);
        if(width>1000){
          assert.ok(Math.max(...measured.rowHeights)<=95,'Repaired Billing rows retain the compact desktop density');
          assert.ok(Math.min(composition.ppp.bottom,composition.code.bottom)>Math.max(composition.ppp.top,composition.code.top),'PPPoE and Code share the compact identity metadata line');
          assert.ok(composition.paymentHeight<=72,'Payment and expiry use a compact composition rather than four stacked fields');
        }
        const groups=await table.locator('thead [data-roster-group]:not([data-roster-group="custom"])').evaluateAll(cells=>cells.map(cell=>cell.dataset.rosterGroup));
        assert.deepEqual(groups,denied?['identity','contact','package','payment','actions']:['identity','contact','package','payment','network','control','status','actions'],'Billing Contact precedes Package in the restored header');
        assert.match(await first.locator('[data-roster-group="identity"]').innerText(),/PPP:.*demo1001[\s\S]*Code:.*DEMO-1001/);
        const menu=first.locator('.list-row-actions');
        if(denied){
          assert.equal(state.network,false);assert.equal(state.finance,false);assert.equal(measured.controlCount,0);assert.equal(measured.billingStatusCount,0);
          assert.equal(await table.locator('[data-menu-key="client-optical-details"],a[data-menu-key="client-remote-ip"]').count(),0);
          assert.equal(state.view.items.find(item=>item.id==='profile'),undefined,'Saved explicit profile permission survives presentation repair');
          assert.equal(state.view.items.find(item=>item.id==='message'),undefined,'Saved message resource permission survives presentation repair');
          await menu.locator('summary').click();
          assert.deepEqual(await menu.locator('[data-roster-action]').evaluateAll(items=>items.map(item=>item.dataset.rosterAction)),['edit'],'Restoring the menu does not restore denied actions');
          await assertMenuBounds(page,menu.locator(':scope>.roster-menu-panel'),'Restricted Billing Action menu');
          await page.screenshot({path:path.join(output,label+'-action-menu.png'),fullPage:false});await page.keyboard.press('Escape');
        }else{
          assert.equal(measured.controlCount,13);assert.equal(measured.billingStatusCount,13);assert.deepEqual(measured.rowActionIds,referenceActions);
          assert.equal(await table.locator('.billing-status-button.paid').count(),0);assert.equal(await table.locator('.billing-status-button.unpaid').count(),1);assert.equal(await table.locator('.billing-status-button.no-invoice').count(),12,'Missing monthly invoices remain truthful after layout repair');
          assert.match(await first.locator('[data-roster-group="payment"]').innerText(),/No Invoice[\s\S]*Package:\s*৳ 300/);
          assert.match(await first.locator('[data-roster-group="package"]').innerText(),/no fresh sample/);
          await checkMenus(page,'billing',label);
        }
        const forbidden=await page.evaluate(restricted=>window.__fixtureRequests.filter(request=>{
          const target=new URL(request.url,location.origin),shellWrite=request.method==='POST'&&['/api/hrm/erp-page-view','/api/session-heartbeat'].includes(target.pathname);
          return !['GET','HEAD','LOADER'].includes(request.method)&&!shellWrite||['/api/nms','/api/payments','/api/pay','/billing/collections'].includes(target.pathname)||target.searchParams.get('view')==='approved-receipt'||restricted&&target.pathname==='/api/customer-connection-control';
        }),denied);
        assert.deepEqual(forbidden,[],'Billing layout and menu review never performs a payment, receipt, network-details read or unauthorized write');
        assert.deepEqual(errors,[]);console.log('PASS '+label+' '+JSON.stringify(measured));
      }catch(error){reportBrowserCheck('failed',label);failures.push(label+': '+error.message+(errors.length?'\nApplication errors: '+errors.join(' | '):''));await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    startPhase('saved-layout');
    for(const name of ['customers','billing']){
      for(const width of [1910,390])for(const theme of ['light','dark'])savedCases.push({name,width,theme,layout:'legacy',denied:false});
      for(const layout of ['legacy-disabled','legacy-published','legacy-local'])savedCases.push({name,width:1910,theme:'light',layout,denied:false});
      for(const width of [1910,390])savedCases.push({name,width,theme:'light',layout:'legacy',denied:true});
    }
    for(const test of savedCases){
      const {name,width,theme,layout,denied}=test,label=`${name}-${width}-${theme}-${layout}${denied?'-denied':''}`;
      const page=await browser.newPage({viewport:{width,height:width>1000?960:844}}),errors=[];page.setDefaultTimeout(10_000);
      page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=${name}&theme=${theme}&layout=${layout}${denied?'&permissions=fields-denied':''}`);
        await page.locator('table.client-roster-table tbody>tr').first().waitFor();await settleLayout(page);
        const measured=await metrics(page),projected=await page.evaluate(()=>{
          const state=window.__fixtureSavedState,list=state.table.key;
          return {revision:state.view.revision,version:state.view.rosterVersion,order:state.view.rosterOrder,raw:state.raw,columns:state.view.items.filter(item=>item.place==='column'),queries:state.queries.map(query=>query.sql),oldHidden:JSON.parse(localStorage.getItem(state.legacyKey)),expectedOldHidden:state.legacyHidden,newHidden:localStorage.getItem(`jupiter-list-columns:v4:${list}:7`),network:state.canReadNetwork,finance:state.canReadFinance};
        });
        all.push({...test,...measured,projected,errors});await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
        assert.deepEqual(errors,[]);assert.equal(projected.revision,7,'An old saved revision is preserved');
        assert.equal(projected.version,4);assert.equal(projected.order,'reference','Restored source order reaches the actual route');
        assert.ok(projected.queries.some(sql=>sql.includes('FROM settings WHERE key='))&&projected.queries.some(sql=>sql.includes('erp_ui_publication'))&&projected.queries.some(sql=>sql.includes('erp_ui_capabilities')),'Fixtures use the real saved-layout, publication and capability projection');
        assert.deepEqual(projected.oldHidden,projected.expectedOldHidden,'Legacy local visibility remains intact instead of being destructively rewritten');
        assert.equal(projected.newHidden,null,'V4 presentation starts independently of the old hidden list');
        assert.deepEqual(projected.columns.slice(0,3).map(item=>item.id),['c2','c1','c0']);
        assert.equal(projected.columns.find(item=>item.id==='c1').label,'Subscriber ID','Custom saved labels survive the upgrade');
        assert.equal(projected.columns.find(item=>item.id==='c1').text,'#174b85');
        assert.equal(projected.columns.find(item=>item.id==='c1').background,'#e4efff');
        assert.equal(measured.rowCount,5);assert.equal(measured.directorySearches,1);assert.equal(measured.headerSearches,1);assert.equal(measured.legacyReceiveCount,0);
        assert.ok(measured.documentWidth<=width+1&&measured.bodyWidth<=width+1,'Saved settings do not overflow the page');
        assert.deepEqual(measured.controlOverflows,[]);assert.deepEqual(measured.wrappedSwitchLabels,[]);
        if(width<500){
          assert.deepEqual(measured.groupOverflows,[]);
          const safeArea=await page.evaluate(()=>{
            const content=document.querySelector('.j-shell>.j-main>.j-content');
            const dock=document.querySelector('.j-shell>.j-staff-dock');
            return {reserved:parseFloat(getComputedStyle(content).paddingBlockEnd),scrollPadding:parseFloat(getComputedStyle(document.documentElement).scrollPaddingBlockEnd),dock:dock.getBoundingClientRect().height};
          });
          assert.ok(safeArea.dock>0&&safeArea.reserved>=safeArea.dock&&safeArea.scrollPadding>=safeArea.dock,'Mobile scroll and content reserve the full fixed dock height so the final row action stays tappable');
        }
        const table=page.locator('table.client-roster-table'),list=name==='customers'?'clients':'billing';
        assert.deepEqual(await table.locator('tbody>tr').first().locator('[data-roster-group="identity"] .roster-group-content > .roster-field').evaluateAll(fields=>fields.map(field=>field.dataset.listCol)),['c2','c1','c0'],'A saved Code-first layout is rendered name-first');
        assert.equal(await page.locator(`[data-menu-key="${list}-profile"]:visible`).count(),0,'Legacy standalone profile buttons are consolidated in Action');
        const refresh=page.locator(`[data-menu-key="${list}-refresh"]`);
        assert.equal(await refresh.count(),1,'Exactly one configured Refresh command remains available');
        if(name==='billing'){
          assert.equal(await page.locator('.ref-bill-refresh [data-menu-key="billing-refresh"]:visible').count(),1,'Billing keeps Refresh on its toolbar');
        }else{
          assert.equal(await refresh.isVisible(),false,'Client Refresh stays in the closed toolbar menu');
          const toolsMenu=page.locator('.roster-page-more');
          await toolsMenu.locator(':scope>summary').click();
          await assertMenuBounds(page,toolsMenu.locator(':scope>.roster-menu-panel'),'Client Tools');
          assert.equal(await toolsMenu.locator('[data-menu-key="clients-refresh"]').isVisible(),true,'Client Refresh is reachable from Tools');
          await page.keyboard.press('Escape');
        }
        const exportButton=page.locator(`[data-menu-key="${list}-export"]`);
        assert.equal(await exportButton.count(),1,'Saved revisions retain the configured Export control');
        assert.equal(await exportButton.isVisible(),name!=='billing'||width>800,'The phone Billing header reserves its space for Add and Refresh');
        if(denied){
          assert.equal(projected.network,false);assert.equal(projected.finance,false);
          assert.equal(measured.controlCount,0,'Restoration does not restore denied source controls');
          assert.equal(measured.billingStatusCount,0,'Restoration does not bypass denied billing fields');
          assert.equal(await table.locator('[data-roster-group="network"]').count(),0);
          assert.equal(await table.locator('a[data-menu-key="client-remote-ip"]').count(),0);
          assert.equal(await table.locator('[data-menu-key="client-optical-details"]').count(),0);
          assert.doesNotMatch(await table.innerText(),/JOS-R5|100\.64\.1\.|2001:db8/);
          const requests=await page.evaluate(()=>window.__fixtureRequests.filter(request=>/\/api\/(?:nms|customer-connection-control|payments)(?:\?|$)|\/billing\/collections/.test(request.url)));
          assert.deepEqual(requests,[],'Denied saved fields make no network, payment or receipt request');
        }else{
          assert.equal(projected.network,true);assert.equal(projected.finance,true);
          assert.equal(measured.controlCount,5,'All five permitted controls are restored despite legacy hiding');
          assert.equal(measured.billingStatusCount,5);
          assert.equal(await table.locator('tbody [data-roster-group="network"]').count(),5,'Five permitted diagnostic groups are retained in the saved layout');
          await openRosterDetails(page);
          assert.equal(await table.locator('tbody [data-roster-group="network"]:visible').count(),5,'Opening Details exposes all five saved diagnostic groups');
          await checkRemoteIpLinks(page,name);
          if(layout==='legacy'){
            await checkMenus(page,name,label);
            const first=table.locator('tbody>tr').first().locator('.list-row-actions');await first.locator('summary').click();
            await assertMenuBounds(page,first.locator(':scope>.roster-menu-panel'),'Restored customer actions');
            await first.locator('.roster-more-actions').click();
            for(const title of ['View Profile','Extend Expire Date','Money Receipt','Edit Client'])assert.equal(await first.getByText(title,{exact:true}).isVisible(),true);
            await page.keyboard.press('Escape');
            if(width===390){await checkSavedCollection(page,name,label);await checkVisibility(page,name);}
          }
        }
        assert.deepEqual(errors,[]);console.log('PASS '+label+' '+JSON.stringify(measured));
      }catch(error){reportBrowserCheck('failed',label);failures.push(label+': '+error.message+(errors.length?'\nApplication errors: '+errors.join(' | '):''));await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    startPhase('daily-collection');
    for(const width of [390,1440]){
      const page=await browser.newPage({viewport:{width,height:900}}),label='daily-'+width;
      const fixtureErrors=[];page.on('pageerror',error=>fixtureErrors.push(error.message));
      page.setDefaultTimeout(10_000);
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(origin+'/?page=daily&theme=light');
        const ledger=page.locator('.collection'),trigger=ledger.locator('[data-collection-row-receive]');
        await trigger.waitFor();
        assert.match(await ledger.innerText(),/To invoice:.*500.*Advance:.*100/);
        const current=page.url();
        await page.screenshot({path:path.join(output,label+'-ledger.png'),fullPage:false});
        await trigger.click();
        const modal=page.locator('dialog[open].quick-collect-dialog');
        await page.waitForFunction(()=>document.querySelector('dialog[open] [data-collection-invoice]')?.value==='101');
        assert.equal(await modal.locator('select[data-collection-invoice]').count(),0);
        assert.equal(await modal.locator('[data-collection-method]').inputValue(),'cash');
        assert.equal(await modal.locator('.quick-collect-extra').isVisible(),true);
        await modal.locator('[data-collection-amount]').fill('125');
        assert.equal(await modal.locator('[data-allocation="advance"]').innerText(),'৳ 125');
        await page.screenshot({path:path.join(output,label+'-receive.png'),fullPage:false});
        await modal.locator('.quick-collect-close').click();
        assert.equal(page.url(),current);
        await ledger.locator('.receive-cta').click();
        await ledger.locator('.customer-modal input').fill('Mamun');
        await ledger.locator('[data-collection-customer-result]').first().click();
        await page.waitForFunction(()=>document.querySelector('dialog[open] [data-collection-invoice]')?.value==='102');
        assert.equal(page.url(),current);
        await modal.locator('.quick-collect-close').click();
        assert.equal(await page.evaluate(()=>window.__fixtureRequests.some(r=>r.method==='POST'&&r.url==='/api/payments')),false);
        await checkDailyReviewDialogs(page,origin,'light');
        await checkCollectionStaff(page,origin);
        await checkProviderHistory(page,origin,width===390?360:2536,width===390?'dark':'light');
        all.push({name:'daily',width,theme:'light',errors:fixtureErrors,requests:await page.evaluate(()=>window.__fixtureRequests)});
        console.log('PASS '+label+' exact same-page shared receive modal from ledger row and standalone picker');
      }catch(error){reportBrowserCheck('failed',label);failures.push(label+': '+error.message+' '+fixtureErrors.join('; '));console.error('FAIL '+failures.at(-1));await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:false}).catch(()=>{});}
      finally{await page.close();}
    }
    startPhase('receive-entry-parity');
    for(const {width,mobile} of [{width:390,mobile:true},{width:980,mobile:false},{width:1280,mobile:false}])for(const theme of ['light','dark']){
      const pair={}, label='bill-receive-entry-parity-'+width+'-'+theme;
      try{
        for(const entry of (width===390?['billing','daily','customers','monitoring']:['billing','daily'])){
          const page=await browser.newPage({viewport:{width,height:900},isMobile:mobile,hasTouch:true,deviceScaleFactor:1});
          try{
            await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
            await page.goto(origin+'/?page='+entry+'&theme='+theme+'&references=enabled&collection-parity=1');
            const trigger=entry==='daily'
              ? page.locator('.collection .tablewrap .bill-receive-button').first()
              : page.locator('table.client-roster-table tbody>tr').nth(1).locator('.billing-status-button');
            const insideUrl=page.url();
            await trigger.click();
            const dialog=page.locator('dialog[open].quick-collect-dialog');
            await page.waitForFunction(()=>document.querySelector('dialog[open] [data-collection-invoice]')?.value==="102");
            const picker=dialog.locator('.quick-collect-fact').filter({has:page.locator('[data-collection-receiver]')});
            assert.equal(await picker.locator('input,select').count(),1,'Each entry point opens the same one-step Received By picker');
            const receiver=picker.getByRole('combobox');
            const payer=dialog.locator('[data-collection-payer]');
            const payerBefore=await payer.inputValue();
            await receiver.selectOption('20');
            assert.equal(await receiver.inputValue(),'20');
            assert.equal(await payer.inputValue(),payerBefore,'Choosing a receiver preserves Receive From');
            assert.equal(await dialog.evaluate(node=>node.parentElement.matches('.j-shell')),true,'Native modal stays in the themed shell, outside all route and parent-table styles');
            const measure=await dialog.evaluate(el=>{
              const v=el.ownerDocument.defaultView, style=n=>v.getComputedStyle(n);
              const props=(n,keys)=>Object.fromEntries(keys.map(p=>[p,style(n)[p]]));
              const method=el.querySelector('[data-collection-method]'), table=el.querySelector('.quick-collect-amount-table table');
              const head=table.querySelector('th'), td=table.querySelector('td'), submit=el.querySelector('button[type=submit]');
              const width=n=>Math.round(n.getBoundingClientRect().width);
              return { viewport:v.innerWidth,invoice:el.querySelector('[data-collection-invoice]').value,
                amount:el.querySelector('[data-collection-amount]').value,dialogWidth:width(el),
                dialogFont:props(el.querySelector('header h2'),['fontSize','fontWeight','margin','color']),
                methodWidth:width(method), method:props(method,['fontSize','borderColor','padding','backgroundColor','minHeight']),
                tableWidth:width(table),table:props(table,['minWidth','fontSize','tableLayout']),
                head:props(head,['color','backgroundColor','padding','fontSize','whiteSpace']),
                cell:props(td,['padding','fontSize','whiteSpace']),
                submitWidth:width(submit),submit:props(submit,['minHeight','marginTop','backgroundColor','borderRadius','fontSize']),
                fits:table.scrollWidth<=width(el), submitDisabled:submit.disabled };
            });
            assert.equal(measure.fits,true,'amount table cannot overrun the modal');
            assert.ok(measure.methodWidth>150);
            if(entry==='daily'){
              assert.ok(await page.locator('.collection .tablewrap > table').first().evaluate(el=>el.scrollWidth>=1400),'ledger horizontal scroll stays intact');
            }
            pair[entry]=measure;
            await dialog.screenshot({path:path.join(output,label+'-'+entry+'.png')});
            const options=dialog.locator('.quick-collect-options input[type="checkbox"]');
            assert.equal(await options.count(),2);
            for(const item of await options.all()){
              assert.equal(await item.isEnabled(),true);assert.equal(await item.isChecked(),false);assert.equal(await item.getAttribute('name'),null);
              await item.check();assert.equal(await item.isChecked(),true);
              await item.uncheck();assert.equal(await item.isChecked(),false);
              await item.check();
            }
            const date=dialog.locator('[data-collection-preview-date]');
            assert.equal(await date.isVisible(),true);
            assert.equal(await date.getAttribute('name'),null);
            assert.equal(await date.evaluate(node=>node.form),null,'Preview date does not participate in payment validation');
            await date.fill('2026-12-15');
            assert.equal(await date.inputValue(),'2026-12-15');
            assert.equal(await dialog.locator('button[type="submit"]').isDisabled(),measure.submitDisabled);
            if(width===390&&(entry==='daily'||entry==='billing'))await dialog.locator('.quick-collect-options').screenshot({path:path.join(output,label+'-'+entry+'-options.png')});
            await page.keyboard.press('Escape');
            await dialog.waitFor({state:'hidden'});
            assert.equal(await trigger.evaluate(el=>el===document.activeElement),true,'Escape restores exact original trigger focus');
            await trigger.click();
            await options.first().waitFor();
            for(const item of await options.all())assert.equal(await item.isChecked(),false,'Preview selections do not persist across form opens');
            assert.equal(await date.count(),0);
            await page.keyboard.press('Escape');
            await dialog.waitFor({state:'hidden'});
            assert.equal(page.url(),insideUrl);
            assert.equal(await page.evaluate(()=>window.__fixtureRequests.some(r=>r.method==='POST'&&r.url==='/api/payments')),false);
          }finally{await page.close();}
        }
        for(const [entry,metrics] of Object.entries(pair))assert.deepEqual(metrics,pair.billing,entry+': same role, theme, amount and exact invoice render identically across entry paths');
        fs.writeFileSync(path.join(output,label+'.json'),JSON.stringify(pair,null,2));
      }catch(error){reportBrowserCheck('failed',label);failures.push(label+': '+error.message);console.error('FAIL '+failures.at(-1));}
    }
    startPhase('receive-method-month');
    for(const theme of ['light','dark']){
      const label='bill-receive-method-month-bn-'+theme,page=await browser.newPage({viewport:{width:390,height:900}});
      try {
        await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
        await page.goto(origin+'/?page=billing&theme='+theme+'&language=bn&references=enabled');
        await page.locator('table.client-roster-table tbody>tr').nth(1).locator('.billing-status-button').click();
        const dialog=page.locator('dialog[open].quick-collect-dialog');
        const method=dialog.locator('[data-collection-method]');
        const invoice=dialog.locator('[data-collection-invoice]'), cash=dialog.locator('[data-collection-amount]');
        await method.waitFor();
        assert.deepEqual(await method.locator('option').evaluateAll(elements=>elements.filter(x=>['cash','nagad'].includes(x.value)).map(x=>[x.value,x.text])),[['cash','ক্যাশ (Cash)'],['nagad','নগদ (Nagad)']]);
        assert.equal(await method.inputValue(),'cash');
        assert.ok((await method.boundingBox()).height>=44);
        await page.screenshot({path:path.join(output,label+'-method.png'),fullPage:false});
        await method.selectOption('nagad');
        await page.screenshot({path:path.join(output,label+'-nagad.png'),fullPage:false});
        assert.equal(await dialog.locator('[data-collection-reference]').count(),1);
        await method.selectOption('cash');
        assert.equal(await dialog.locator('[data-collection-reference]').count(),0);
        const invoiceBefore=await invoice.inputValue(), cashBefore=await cash.inputValue();
        const requestsBefore=await page.evaluate(()=>window.__fixtureRequests.filter(r=>r.method==='LOADER').length);
        assert.equal(await dialog.locator('[data-collection-invoice-month]').isVisible(),false);
        await dialog.locator('.quick-collect-reference-picker summary').click();
        await dialog.locator('[data-collection-reference-month="2026-08"]').check();
        await dialog.locator('[data-collection-reference-month="2026-11"]').check();
        assert.equal(await dialog.locator('.quick-collect-month-references ul li').count(),2);
        assert.equal(await invoice.inputValue(),invoiceBefore);
        assert.equal(await cash.inputValue(),cashBefore);
        assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(r=>r.method==='LOADER').length),requestsBefore);
        await page.screenshot({path:path.join(output,label+'-checkbox-list.png'),fullPage:false});
        const picker=dialog.locator('.quick-collect-reference-picker'), trigger=picker.locator('summary');
        await dialog.locator("header h2").click();
        assert.equal(await picker.getAttribute('open'),null,'Outside click closes month choices');
        await trigger.click();
        await trigger.press('Escape');
        assert.equal(await picker.getAttribute('open'),null,'Escape closes month choices without closing the receive dialog');
        assert.equal(await dialog.isVisible(),true);
        await trigger.click();
        await picker.locator('.quick-collect-reference-panel > button').click();
        assert.equal(await picker.getAttribute('open'),null,'Done closes month choices');
        assert.equal(await dialog.locator('.quick-collect-month-references ul li').count(),2);
        await page.screenshot({path:path.join(output,label+'-chips.png'),fullPage:false});
        await dialog.locator('.quick-collect-month-references ul li button').first().click();
        assert.equal(await dialog.locator('.quick-collect-month-references ul li').count(),1);
        assert.equal(await page.evaluate(()=>window.__fixtureRequests.some(r=>r.method==='POST'&&r.url==='/api/payments')),false);
      }catch(error){reportBrowserCheck('failed',label);failures.push(label+': '+error.message);console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    startPhase('invoice-paper-owner-settings');
    {
      const label='invoice-paper-owner-settings',page=await browser.newPage({viewport:{width:1024,height:768}});
      try{
        execFileSync(process.execPath,[path.join(repo,'scripts/test-invoice-paper-settings.cjs')],{
          cwd:repo,env:{...process.env,INVOICE_PRINT_FIXTURE_DIR:output},stdio:'inherit'
        });
        await page.route('**/*',route=>route.abort());
        await page.setContent(fs.readFileSync(path.join(output,'settings.html'),'utf8'));
        const paper=page.locator('select[name="paperMode"]');
        assert.deepEqual(await paper.locator('option').evaluateAll(options=>options.map(option=>option.value)),['auto','a4']);
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
      }catch(error){reportBrowserCheck('failed',label);failures.push(label+': '+error.message);console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    startPhase('invoice-print');
    for(const [id,state] of [[101,'Paid'],[102,'Due']]){
      const label='invoice-print-'+state.toLowerCase(),page=await browser.newPage({viewport:{width:1280,height:960}});
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(origin+'/?page=print&invoice_id='+id);
        const sheet=page.locator('.jos-invoice'), paper=page.locator('.invoice-print-head select');
        await sheet.waitFor();
        assert.equal(await sheet.count(),1);
        assert.equal(await sheet.locator('.ji-number h2').innerText(),'JBD-2026-'+(id-100));
        assert.equal(await sheet.locator('.ji-status').innerText(),state);
        assert.equal(await paper.inputValue(),'a4','Old settings without a stored default retain A4');
        await page.locator('.invoice-print-head').screenshot({path:path.join(output,label+'-controls.png')});
        for(const [mode,width,height] of [['auto',612,792],['a4',595,842]]){
          await paper.selectOption(mode);
          await page.waitForFunction(mode=>Array.from(document.querySelectorAll('.invoice-print > style')).some(node=>node.textContent.includes(mode==='a4'?'size:A4':'size:auto')),mode);
          await page.emulateMedia({media:'print'});
          const pdf=await page.pdf({format:'Letter',preferCSSPageSize:true,printBackground:true,path:path.join(output,label+'-'+mode+'.pdf')});
          const box=/\/MediaBox\s*\[0 0 ([0-9.]+) ([0-9.]+)\]/.exec(pdf.toString('latin1'));
          assert.ok(box&&Math.abs(Number(box[1])-width)<3&&Math.abs(Number(box[2])-height)<3,mode+' actual PDF size: '+JSON.stringify(box?.slice(1)));
          assert.equal(await page.locator('.j-topbar').isVisible(),false);
          assert.equal(await page.locator('.j-sidebar').isVisible(),false);
          assert.equal(await paper.isVisible(),false);
          await sheet.screenshot({path:path.join(output,label+'-'+mode+'-paper.png')});
          await page.emulateMedia({media:'screen'});
        }
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
        all.push({name:'invoice-print',width:1280,theme:'light',invoiceId:id,status:state});
        console.log('PASS '+label);
      }catch(error){reportBrowserCheck('failed',label);failures.push(label+': '+error.message);console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    startPhase('custom-v4');
    for(const name of ['customers','billing']){
      const label=name+'-1910-custom-v4',page=await browser.newPage({viewport:{width:1910,height:960}}),errors=[];page.setDefaultTimeout(10_000);
      page.on('pageerror',error=>errors.push(error.message));await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=${name}&theme=light&layout=custom-v4`);await page.locator('table.client-roster-table tbody>tr').first().waitFor();await settleLayout(page);
        const measured=await metrics(page),view=await page.evaluate(()=>window.__fixtureSavedState.view);all.push({name,width:1910,theme:'light',layout:'custom-v4',...measured,errors});
        assert.equal(view.revision,8);assert.equal(view.rosterOrder,'custom');assert.equal(view.rosterActionsVersion,1);if(name==='billing')assert.equal(view.billingRosterVersion,1,'Only a post-repair Billing customization opts out of legacy repair');
        assert.deepEqual(await page.locator('table.client-roster-table tbody>tr').first().locator('[data-roster-group="identity"] .roster-group-content > .roster-field').evaluateAll(fields=>fields.map(field=>field.dataset.listCol)),['c0','c1','c2'],'An explicit V4 custom order is preserved');
        const menu=page.locator('table.client-roster-table tbody>tr').first().locator('.list-row-actions');await menu.locator('summary').click();
        // Native details opens before the toggle handler anchors and reveals the panel.
        await assertMenuBounds(page,menu.locator(':scope>.roster-menu-panel'),'Custom Action menu');
        await menu.locator('[data-roster-action="profile"]').waitFor({state:'visible'});
        assert.deepEqual(await menu.locator('[data-roster-action]').evaluateAll(items=>items.map(item=>item.dataset.rosterAction)),referenceActions.filter(id=>id!=='laser'),'An explicit V4 hidden action is not restored as a legacy default');
        assert.equal(await menu.locator('[data-roster-action="profile"]').innerText(),'Open subscriber');
        assert.equal(await menu.locator('[data-roster-action="profile"]').evaluate(element=>getComputedStyle(element).backgroundColor),'rgb(23, 75, 133)');
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:false});
        assert.deepEqual(errors,[]);assert.ok(measured.documentWidth<=1911);console.log('PASS '+label);
      }catch(error){reportBrowserCheck('failed',label);failures.push(label+': '+error.message+(errors.length?'\nApplication errors: '+errors.join(' | '):''));await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    // The user's recording is Bengali, with a collapsed published sidebar,
    // 100 entries selected and 13 rows whose older invoices are outside the
    // selected billing month. Keep this distinct from the five-row reference.
    startPhase('video-roster');
    for(const name of ['customers','billing','monitoring'])for(const theme of ['light','dark']){
      const width=1402,label=`${name}-${width}-video-bn-${theme}`,page=await browser.newPage({viewport:{width,height:912}}),errors=[];
      page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=${name}&theme=${theme}&scenario=video`);
        await page.locator('table.client-roster-table tbody>tr').first().waitFor();
        await page.evaluate(() => document.fonts.ready);
        await settleLayout(page);
        const bengaliFontLoaded = await page.evaluate(() =>
          [...document.fonts].some(face => face.family.replace(/['"]/g, '') === 'Noto Sans Bengali' && face.status === 'loaded'));
        assert.ok(bengaliFontLoaded, 'The Bengali roster renders with the bundled Bengali font');
        const measured=await metrics(page),table=page.locator('table.client-roster-table');
        const state=await page.evaluate(()=>({language:document.documentElement.lang,nav:document.querySelector('.j-shell').dataset.navMode,sidebarRight:document.querySelector('.j-sidebar').getBoundingClientRect().right,revision:window.__fixtureSavedState.view.revision,oldActions:window.__fixtureSavedState.raw.items.filter(item=>item.enabled&&['row','row-button'].includes(item.place)&&item.id!=='receive').map(item=>item.id)}));
        all.push({name,width,theme,scenario:'video',...measured,...state,errors});
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
        assert.deepEqual(errors,[]);assert.equal(state.language,'bn');assert.equal(state.nav,'collapsible');assert.ok(state.sidebarRight<=1,'The video fixture uses the actual closed desktop sidebar');
        assert.equal(state.revision,7);assert.deepEqual(state.oldActions.sort(),['edit','grace-date','monitor','profile']);
        assert.equal(measured.rowCount,13);assert.equal(measured.controlCount,13);assert.equal(measured.billingStatusCount,13);assert.equal(measured.directorySearches,1);assert.equal(measured.headerSearches,1);assert.equal(measured.legacyReceiveCount,0);
        assert.ok(measured.documentWidth<=width+1&&measured.bodyWidth<=width+1);
        assert.deepEqual(measured.controlOverflows,[]);assert.deepEqual(measured.wrappedSwitchLabels,[]);
        const tallest = Math.max(...measured.rowHeights);
        assert.ok(tallest <= 95, `Bengali saved-layout rows must fit 95px with stale/missing observations. Measured ${tallest}px. Cells: ${JSON.stringify(measured.tallestRowCells)}`);
        assert.equal(await table.locator('details[open]').count(),0,'Row diagnostics are closed initially, matching the video');
        assert.equal(await table.locator('tbody input[type="checkbox"]').count(),13,'All three list pages retain one selection control per customer');
        assert.deepEqual(await table.locator('thead [data-roster-group]').evaluateAll(cells=>cells.map(cell=>cell.dataset.rosterGroup)),['identity','contact','package','payment','network','control','status','actions'],'The same eight groups appear on all three pages');
        assert.equal(await table.locator('.billing-status-button.paid').count(),name==='billing'?0:4,'Billing selected-month status stays separate from older approved aggregate payments');
        assert.equal(await table.locator('.billing-status-button.unpaid').count(),1);
        assert.equal(await table.locator('.billing-status-button.no-invoice').count(),name==='billing'?12:8);
        assert.equal(await page.evaluate(()=>window.__fixtureRequests.filter(request=>request.url.startsWith('/api/nms')).length),0,'Stale rows do not start per-row optical or traffic reads while closed');
        await checkMenus(page,name,label);
        assert.deepEqual(errors,[]);console.log('PASS '+label+' '+JSON.stringify(measured));
      }catch(error){reportBrowserCheck('failed',label);failures.push(label+': '+error.message+(errors.length?'\nApplication errors: '+errors.join(' | '):''));await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    startPhase('published-palette');
    for(const published of ['default','custom']){
      const page=await browser.newPage({viewport:{width:1440,height:960}}),label='customers-1440-published-'+published;
      const errors=[];page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=customers&theme=light&published=${published}`);
        await page.locator('table.client-roster-table tbody>tr').first().waitFor();
        await page.locator('.j-menu-toggle').click();await page.locator('.j-sidebar.j-sidebar-open').waitFor();await settleLayout(page);
        const palette=await paletteMetrics(page);all.push({name:'customers',width:1440,theme:'light',published,palette,errors});
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
        assert.deepEqual(errors,[]);
        const approved=await expectedDefaultPalette(page,'light');
        await assertMatchingHeader(page,palette,published==='default'?approved.rail:'rgb(226, 238, 229)');
        if(published==='default'){assert.equal(palette.reference,'true');assert.equal(palette.canvas,'rgba(0, 0, 0, 0)');assert.equal(palette.active.background,approved.active);assert.equal(palette.active.color,approved.ink);}
        else{assert.equal(palette.reference,null);assert.equal(palette.canvas,'rgb(237, 245, 239)');assert.equal(palette.action,'#276749');assert.match(palette.active.background,/linear-gradient.*(?:39, 103, 73|0\.152941 0\.403922 0\.286275)/);}
      }catch(error){reportBrowserCheck('failed',label);failures.push(label+': '+error.message+(errors.length?'\nApplication errors: '+errors.join(' | '):''));all.push({name:'customers',width:1440,theme:'light',published,errors});await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});}
      finally{await page.close();}
    }
    startPhase('monitoring-permissions');
    for(const permission of ['read-only','billing-hidden'])for(const width of [1440,390]){
      const page=await browser.newPage({viewport:{width,height:width>1000?960:844}}),label=`monitoring-${width}-${permission}`;
      const errors=[];page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=monitoring&theme=light&permissions=${permission}`);
        await page.locator('table.client-roster-table tbody>tr').first().waitFor();
        await settleLayout(page);
        const measured=await metrics(page);
        const requests=await page.evaluate(()=>window.__fixtureRequests);
        all.push({name:'monitoring',width,theme:'light',permission,...measured,requests,errors});
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
        assert.deepEqual(errors,[]);
        assert.equal(measured.rowCount,5,'Read-only monitoring retains the scoped customer roster');
        assert.equal(measured.controlCount,permission==='read-only'?0:5,'Router controls follow their independent write permission');
        assert.equal(measured.billingStatusCount,0,'Hidden billing permission removes every collection and receipt control');
        assert.equal(measured.legacyReceiveCount,0);
        assert.equal(await page.locator('.client-roster-table [data-roster-group="control"] .connection-status-line').count(),5,'Connection observations remain independent of payment access');
        assert.equal(await page.locator('.client-roster-table [data-roster-group="status"] .connection-status-badge').count(),0,'The payment column never repeats connection status');
        assert.doesNotMatch(await page.locator('table.client-roster-table').innerText(),/\b(?:Paid|Due|Partial)\b|৳/,'The rendered roster does not disclose hidden financial fields');
        for(const key of ["monthly","received","vat","due","advance","paymentDate","expire"])
          assert.equal(await page.locator('table.client-roster-table [data-ledger-key="'+key+'"]').count(),0,key+" must not be mounted without billing access");
        assert.equal(await page.locator('button[data-menu-key="client-optical-details"]').count(),permission==='read-only'?0:5);
        assert.equal(await page.locator('button[data-menu-key="client-bandwidth-details"]').count(),permission==='read-only'?0:5);
        assert.ok(measured.documentWidth<=width+1&&measured.bodyWidth<=width+1,'Permission changes do not overflow the layout');
        assert.deepEqual(measured.controlOverflows,[]);
        // The actual authenticated shell audits page views and renews its
        // session. Those two known POSTs are distinct from row operations.
        const forbidden=requests.filter(request=>{
          const url=new URL(request.url,origin),method=request.method.toUpperCase();
          const allowedShellWrite=method==='POST'&&['/api/hrm/erp-page-view','/api/session-heartbeat'].includes(url.pathname);
          const unexpectedWrite=!['GET','HEAD','LOADER'].includes(method)&&!allowedShellWrite;
          return unexpectedWrite||['/api/nms','/api/payments','/api/pay','/billing/collections'].includes(url.pathname)||url.searchParams.get('view')==='approved-receipt'||permission==='read-only'&&url.pathname==='/api/customer-connection-control';
        });
        assert.deepEqual(forbidden,[],'Opening a restricted monitoring page triggers no payment/receipt lookup, network-details read or unauthorized row write');
        if(permission==='read-only'&&width===390)await checkActionDialogs(page,'monitoring',label,true);
        console.log('PASS '+label+' '+JSON.stringify(measured));
      }catch(error){reportBrowserCheck('failed',label);failures.push(label+': '+error.message);await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    startPhase('customer-workflows');
    for(const width of [1440,390])for(const theme of ['light','dark']){
      const label=`customer-workflows-${width}-${theme}`,page=await browser.newPage({viewport:{width,height:width>1000?960:844}}),errors=[];
      page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=customers&theme=${theme}`);await page.locator('table.client-roster-table tbody>tr').first().waitFor();await settleLayout(page);
        await checkBillingSettingsWorkflow(page,label);await checkGeneratedBillsWorkflow(page,label);assert.deepEqual(errors,[]);
        all.push({name:'customer-workflows',width,theme,errors,updates:await page.evaluate(()=>window.__fixtureUpdates),revalidations:await page.evaluate(()=>window.__revalidations),requests:await page.evaluate(()=>window.__fixtureRequests)});
        console.log('PASS '+label);
      }catch(error){reportBrowserCheck('failed',label);failures.push(label+': '+error.message+(errors.length?'\nApplication errors: '+errors.join(' | '):''));await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    startPhase('customer-update-channels');
    {
      const context=await browser.newContext({viewport:{width:1440,height:960}}),page=await context.newPage(),peer=await context.newPage(),errors=[];
      for(const tab of [page,peer]){tab.setDefaultTimeout(10_000);tab.on('pageerror',error=>errors.push(error.message));await tab.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());}
      try{
        await Promise.all([page.goto(`${origin}/?page=customers&theme=light`),peer.goto(`${origin}/?page=billing&theme=light`)]);
        await checkUpdateChannels(page,peer);assert.deepEqual(errors,[]);
        all.push({name:'customer-update-channels',width:1440,theme:'light',local:await updateCounts(page),crossTab:await updateCounts(peer),errors});console.log('PASS customer-update-channels');
      }catch(error){reportBrowserCheck('failed','customer-update-channels');failures.push('customer-update-channels: '+error.message);console.error('FAIL '+failures.at(-1));}
      finally{await context.close();}
    }
    startPhase('scheduler');
    for(const kind of ['package','status'])for(const width of [1440,390]){
      const from=kind==='package'?'billing':'monitoring',label=`scheduler-${kind}-${width}-light`,page=await browser.newPage({viewport:{width,height:width>1000?960:844}}),errors=[];
      page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      try{
        await page.goto(`${origin}/?page=scheduler&kind=${kind}&from=${from}&theme=light`);
        const scheduler=page.locator('.customer-scheduler');await scheduler.locator('.scheduler-form').waitFor();
        assert.match(await scheduler.locator('.customer-scheduler-identity').innerText(),/Rafiqul Islam/);
        assert.equal(await scheduler.locator(':scope>a').first().getAttribute('href'),from==='billing'?'/billing/list':'/network/online-clients');
        assert.equal(await scheduler.locator('input[name="customer_id"]').first().inputValue(),'1');
        assert.equal(await scheduler.locator('input[name="kind"]').first().inputValue(),kind);
        assert.match(await scheduler.innerText(),/Time zone: Bangladesh \(Asia\/Dhaka\)/);
        if(kind==='package'){
          await scheduler.locator('[data-menu-key="schedule-target-package"]').selectOption('2');
          assert.match(await scheduler.locator('.scheduler-preview').innerText(),/Premium 50 Mbps.*900\.00/);
          assert.match(await scheduler.locator('.scheduler-preview').innerText(),/Internet remains ON/);
        }else{
          // Playwright's isDisabled() follows the enclosing label to its select;
          // inspect each native option so this gate checks the no-op option itself.
          assert.equal(await scheduler.locator('[data-menu-key="schedule-internet-state"] option[value="on"]').evaluate(option=>option.disabled),true,'The current ON setting cannot be scheduled as a no-op');
          assert.equal(await scheduler.locator('[data-menu-key="schedule-internet-state"] option[value="off"]').evaluate(option=>option.disabled),false,'The different OFF setting remains selectable');
          await scheduler.locator('[data-menu-key="schedule-internet-state"]').selectOption('off');
          assert.match(await scheduler.locator('.scheduler-preview').innerText(),/Scheduled setting: OFF/);
        }
        await scheduler.locator('[data-menu-key="schedule-date-time"]').fill(new Date(Date.now()+7*3_600_000).toISOString().slice(0,16));
        await scheduler.locator('[data-menu-key="schedule-notes"]').fill('Visual preview only; no schedule is submitted.');
        assert.equal(await scheduler.locator('[data-menu-key="schedule-confirm"]').isChecked(),false,'The preview never confirms a scheduled mutation');
        await settleLayout(page);
        const measured=await page.evaluate(()=>({documentWidth:document.documentElement.scrollWidth,bodyWidth:document.body.scrollWidth,controlOverflows:[...document.querySelectorAll('.scheduler-form select,.scheduler-form input:not([type="hidden"]),.scheduler-form textarea,.scheduler-form button')].filter(element=>{const box=element.getBoundingClientRect();return box.left<0||box.right>innerWidth+1||element.scrollWidth>element.clientWidth+1}).map(element=>element.getAttribute('data-menu-key')||element.tagName)}));
        const requests=await page.evaluate(()=>window.__fixtureRequests);
        all.push({name:'scheduler',kind,width,theme:'light',...measured,errors,requests});
        await page.screenshot({path:path.join(output,label+'.png'),fullPage:true});
        assert.deepEqual(errors,[]);assert.ok(measured.documentWidth<=width+1&&measured.bodyWidth<=width+1,'The actual scheduler form remains inside the page');assert.deepEqual(measured.controlOverflows,[],'Scheduler inputs and review controls are not clipped');
        assert.deepEqual(requests.filter(request=>!['GET','HEAD','LOADER'].includes(request.method)&&!['/api/hrm/erp-page-view','/api/session-heartbeat'].includes(new URL(request.url,origin).pathname)),[],'Selecting a target/date never submits a schedule or another mutation');
        console.log('PASS '+label+' '+JSON.stringify(measured));
      }catch(error){reportBrowserCheck('failed',label);failures.push(label+': '+error.message+(errors.length?'\nApplication errors: '+errors.join(' | '):''));await page.screenshot({path:path.join(output,label+'-failure.png'),fullPage:true}).catch(()=>{});console.error('FAIL '+failures.at(-1));}
      finally{await page.close();}
    }
    finishPhase();activePhase=null;
  } catch(error) {
    reportBrowserCheck('failed',activePhase||'suite');
    throw error;
  } finally {
    fs.writeFileSync(path.join(output, 'metrics.json'), JSON.stringify({ built, captures: all, failures }, null, 2));
    await browser?.close(); await new Promise(resolve => server.close(resolve));
  }
  assert.deepEqual(failures, [], 'Browser visual regressions; inspect artifacts/client-roster');
  reportBrowserCheck('passed','suite');
}
async function providerCollectionOnly(staffOnly=false){
  await buildPreview(output);
  const {server,origin}=await serve();
  let browser;
  try {
    browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
    for(const [width,theme] of (staffOnly?[[390,'light'],[1440,'light']]:[[360,'dark'],[2536,'light']])){
      const page=await browser.newPage();
      const errors=[];page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      await page.setViewportSize({width,height:920});
      if(staffOnly)await checkCollectionStaff(page,origin);
      else await checkProviderHistory(page,origin,width,theme);
      assert.deepEqual(errors,[]);
      await page.close();
      console.log('PASS '+(staffOnly?'collection staff':'provider collection')+' '+width+' '+theme);
    }
  }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
}
async function run(){
  if(process.argv.includes('--customer-workflows-only')){
    await buildPreview(output);
    const {server,origin}=await serve();
    let browser;
    try{
      browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
      for(const width of [1440,390])for(const theme of ['light','dark']){
        const label=`customer-workflows-${width}-${theme}`;if(process.env.JUPITER_WORKFLOW_VIEW&&process.env.JUPITER_WORKFLOW_VIEW!==label)continue;const page=await browser.newPage({viewport:{width,height:width>1000?960:844}}),errors=[];
        page.setDefaultTimeout(30_000);page.on('pageerror',error=>errors.push(error.message));
        await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
        try{
          await page.goto(`${origin}/?page=customers&theme=${theme}`,{waitUntil:"domcontentloaded",timeout:30000});await page.locator('table.client-roster-table tbody>tr').first().waitFor();await settleLayout(page);
          await checkBillingSettingsWorkflow(page,label);await checkGeneratedBillsWorkflow(page,label);assert.deepEqual(errors,[]);
          console.log('PASS '+label);
        }finally{await page.close();}
      }
    }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
    return;
  }
  if(process.argv.includes('--sync-menu-only')){
    await buildPreview(output);
    const {server,origin}=await serve();
    let browser;
    try{
      browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
      const context=await browser.newContext({viewport:{width:1440,height:960}}),page=await context.newPage(),peer=await context.newPage(),errors=[];
      for(const tab of [page,peer]){tab.setDefaultTimeout(20_000);tab.on('pageerror',error=>errors.push(error.message));await tab.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());}
      try{await Promise.all([page.goto(origin+'/?page=customers&theme=light'),peer.goto(origin+'/?page=billing&theme=light')]);await checkUpdateChannels(page,peer);assert.deepEqual(errors,[]);console.log('PASS list Tools sync and cross-tab refresh');}
      finally{await context.close();}
    }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
    return;
  }
  if(process.argv.includes('--saved-switch-only')){
    await buildPreview(output);
    const {server,origin}=await serve();
    let browser;
    try{
      browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
      return await checkSavedSwitch(browser,origin);
    }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
  }
  if(process.argv.includes('--client-form-reference-only')){
    const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
    try{return await verifyClientFormParity(browser);}finally{await browser.close();}
  }
  if(process.argv.includes('--selected-sync-only')){
    await buildPreview(output);
    const {server,origin}=await serve();
    let browser;
    try{
      browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
      return await checkPendingEntries(browser,origin);
    }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
  }
  if(process.argv.includes('--provider-collection-only'))return providerCollectionOnly();
  if(process.argv.includes('--collection-staff-only'))return providerCollectionOnly(true);
  reportBrowserCheck('started','connection-status');
  try{await connectionStatusOnly();reportBrowserCheck('passed','connection-status');}
  catch(error){reportBrowserCheck('failed','connection-status');throw error;}
  if(!process.argv.includes('--connection-status-only')){
    await main();
    execFileSync(process.execPath,[path.join(repo,'scripts/test-hrm-checkout-summary-browser.cjs')],{cwd:repo,stdio:'inherit',env:process.env});
    execFileSync(process.execPath,[path.join(repo,'scripts/test-hrm-salary-advances-browser.cjs')],{cwd:repo,stdio:'inherit',env:process.env});
    execFileSync(process.execPath,[path.join(repo,'scripts/test-field-tickets-browser.cjs')],{cwd:repo,stdio:'inherit',env:process.env});
    for(const script of ['test-cache-management-browser.cjs','test-cache-bypass-browser.cjs','test-cache-enrollment-browser.cjs'])execFileSync(process.execPath,[path.join(repo,'scripts',script)],{cwd:repo,stdio:'inherit',env:{...process.env,CHROMIUM_EXECUTABLE_PATH:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.CHROMIUM_EXECUTABLE_PATH,CACHE_SCREENSHOT_DIR:path.join(output,'cache-management')}});
    execFileSync(process.execPath,[path.join(repo,'scripts/test-ai-command-browser.cjs')],{cwd:repo,stdio:'inherit',env:{...process.env,AI_SCREENSHOT_DIR:path.join(output,'ai-command')}});
    execFileSync(process.execPath,[path.join(repo,'scripts/test-ai-storage-module-isolation.mjs')],{cwd:repo,stdio:'inherit'});
    execFileSync(process.execPath,[path.join(repo,'scripts/test-btrc-traffic-module-isolation.mjs')],{cwd:repo,stdio:'inherit'});
    execFileSync(process.execPath,[path.join(repo,'scripts/test-hrm-tracking-module-isolation.mjs')],{cwd:repo,stdio:'inherit'});
    execFileSync(process.execPath,[path.join(repo,'scripts/test-olt-optical-module-isolation.mjs')],{cwd:repo,stdio:'inherit'});
    execFileSync(process.execPath,[path.join(repo,'scripts/test-sms-report-module-isolation.mjs')],{cwd:repo,stdio:'inherit'});
    // New additive optical fixture coverage in the existing isolated browser lane.
    execFileSync(process.execPath,[path.join(repo,'scripts/test-optical-distribution-browser.cjs')],{cwd:repo,stdio:'inherit'});
    execFileSync(process.execPath,[path.join(repo,'scripts/test-optical-settings-browser.cjs')],{cwd:repo,stdio:'inherit'});
    execFileSync(process.execPath,[path.join(repo,'scripts/test-inventory-module-isolation-browser.mjs')],{cwd:repo,stdio:'inherit'});
  }
}
run().catch(error => { reportBrowserCheck('failed','suite');console.error(error); process.exitCode = 1; });
