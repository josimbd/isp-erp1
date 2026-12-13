const assert = require('node:assert/strict');

module.exports = async function checkSettingsSidebar(browser, origin) {
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(10_000);
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const toggle = page.locator('.j-menu-toggle');
  const sidebar = page.locator('.j-sidebar');
  const backdrop = page.locator('.j-sidebar-backdrop');
  const master = sidebar.locator('a[href="/settings/master"]');
  const width = value => page.setViewportSize({width:value,height:800});
  try {
    await page.goto(origin+'/?page=billing&layout=billing-stamped');
    await toggle.click();
    assert.equal(await master.count(),1,'The sidebar has one Master Settings entry');
    assert.equal(await sidebar.locator('a[href="/settings"]').count(),0,'General Settings is inside the master workspace');
    await master.waitFor({state:'visible'});
    await width(1100);
    await sidebar.waitFor({state:'hidden'});
    assert.equal(await toggle.getAttribute('aria-expanded'),'false','A desktop sidebar must not open a tablet drawer on resize');
    await backdrop.waitFor({state:'hidden'});
    await toggle.click();
    await master.waitFor({state:'visible'});
    await width(390);
    await master.scrollIntoViewIfNeeded();
    assert.equal(await toggle.getAttribute('aria-expanded'),'true','Resizing inside the drawer range keeps Master Settings reachable');
    await width(1101);
    await master.waitFor({state:'visible'});
    await backdrop.waitFor({state:'hidden'});
    await width(390);
    await sidebar.waitFor({state:'hidden'});
    await toggle.click();
    await master.focus();
    await page.keyboard.press('Escape');
    await sidebar.waitFor({state:'hidden'});
    assert.equal(await toggle.evaluate(el=>el===document.activeElement),true,'Escape returns focus to the drawer trigger');
    await width(1440);
    await master.waitFor({state:'visible'});
    await toggle.click();
    await sidebar.waitFor({state:'hidden'});
    await width(980);
    await toggle.click();
    await master.waitFor({state:'visible'});
    await width(1440);
    await sidebar.waitFor({state:'hidden'});
    assert.equal(await toggle.getAttribute('aria-expanded'),'false','Opening a tablet drawer must not overwrite the collapsed desktop preference');
    await page.goto(origin+'/?page=customers&theme=dark');
    await sidebar.waitFor({state:'visible'});
    assert.equal(await master.count(),1,'The sidebar has one Master Settings entry');
    assert.equal(await sidebar.locator('a[href="/settings"]').count(),0,'General Settings is inside the master workspace');
    await master.waitFor({state:'visible'});
    await width(390);
    await sidebar.waitFor({state:'hidden'});
    await toggle.click();
    await master.scrollIntoViewIfNeeded();
    const hit=await sidebar.evaluate(el=>{const box=el.getBoundingClientRect();const x=box.left+Math.min(20,box.width/2),y=box.top+Math.min(30,box.height/2);return box.width>0&&box.right>0&&el.contains(document.elementFromPoint(x,y));});
    assert.ok(hit,'An opened mobile drawer must be visible above its backdrop and receive pointer input');
    await backdrop.click({position:{x:380,y:100}});
    await sidebar.waitFor({state:'hidden'});
    await width(1440);
    await master.waitFor({state:'visible'});
    assert.equal(await backdrop.isVisible(),false,'The fixed desktop sidebar has no backdrop after returning from a phone width');
    // Exercise the real PublishedMenu separately from the fallback navigation.
    // The fixture's defaultUi() starts with empty navigation and customNav=false.
    // Opt in to the existing canonical menu; retain all fallback drawer checks above.
    for(const viewport of [360,390])for(const theme of ['light','dark']){
      await width(viewport);
      await page.goto(origin+'/?page=customers&theme='+theme+'&menu=published');
      await toggle.waitFor({state:'visible'});
      await sidebar.waitFor({state:'hidden'});
      await toggle.click();
      const publishedGroup=sidebar.locator('details.j-nav-parent:has(> summary[data-menu-key="nav0.1"]) > .j-subnav');
      const landing=publishedGroup.locator(':scope > a[href="/customers"]');
      const sibling=publishedGroup.locator(':scope > a[href="/customers/new"]');
      await landing.waitFor({state:'visible'});
      await sibling.waitFor({state:'visible'});
      assert.equal(await landing.locator(':scope > .j-nav-icon').count(),0,'Published Client List landing link has no icon');
      assert.equal(await sibling.locator(':scope > .j-nav-icon').count(),1,'Published Add New Client sibling has an icon');
      // Compare the actual label text positions, not the outer link boxes.
      // A landing link has no DOM icon; its sibling has a real icon.
      const offsets=await sidebar.locator('.j-subnav').evaluateAll(groups=>groups.flatMap(group=>{
        const links=Array.from(group.children).filter(el=>el.tagName==='A'&&el.getBoundingClientRect().width>0);
        const landing=links.find(link=>!link.querySelector(':scope > .j-nav-icon'));
        const sibling=links.find(link=>link.querySelector(':scope > .j-nav-icon'));
        if(!landing||!sibling)return [];
        const labelX=link=>{
          const node=Array.from(link.childNodes).find(n=>n.nodeType===Node.TEXT_NODE&&n.textContent.trim());
          if(!node)return null;
          const range=document.createRange();range.selectNodeContents(node);
          return range.getBoundingClientRect().left-link.getBoundingClientRect().left;
        };
        const a=labelX(landing),b=labelX(sibling);
        return a===null||b===null?[]:[{a,b}];
      }));
      assert.ok(offsets.length>0,'A rendered submenu has both landing and icon-bearing sibling links');
      for(const {a,b} of offsets)assert.ok(Math.abs(a-b)<=1,'Sibling submenu label alignment: '+a+' vs '+b);
    }
    console.log('PASS Master Settings entry, independent desktop and mobile navigation, resize boundaries and keyboard dismissal.');
  } finally {
    await page.close();
  }
};
