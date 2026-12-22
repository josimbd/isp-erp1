// Render the actual EmployeeChoice and portal CSS; all staff data is synthetic.
// This supplements (does not replace) full add/edit route browser QA.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const {build}=require('esbuild');
const repo=path.resolve(__dirname,'..');
const css=fs.readFileSync(path.join(repo,'app/styles/jupiter-reference-ui.css'),'utf8');
(async()=>{
 const entry=await build({absWorkingDir:repo,stdin:{resolveDir:repo,loader:'tsx',contents:`
  import React from 'react'; import {createRoot} from 'react-dom/client';
  import {EmployeeChoice} from './app/components/EmployeeChoice';
  const staff=[{id:101,name:'Same Name',role:'Technician',phone:'01700000001',ambiguous:true},{id:102,name:'Same Name',role:'Support',phone:'01700000002',ambiguous:true},...Array.from({length:20},(_,i)=>({id:200+i,name:'Fixture Staff '+i,role:'Staff',phone:null,ambiguous:false}))];
  createRoot(document.getElementById('fixture')).render(<form id='test-form'><div className='clip top'><EmployeeChoice name='connected_by' label='Connected By' staff={staff} selectLabel='Select Staff' required={false}/></div><div className='clip bottom'><EmployeeChoice name='assigned_to' label='Assigned To' staff={staff} selectLabel='Select Staff' required={false}/></div><button id='outside' type='button'>Outside</button></form>);`},bundle:true,write:false,jsx:'automatic',platform:'browser',plugins:[{name:'fixture-context',setup(b){
    b.onResolve({filter:/use-ui-language$/},()=>({path:'language',namespace:'fixture'}));
    b.onResolve({filter:/CustomerFieldIssues$/},()=>({path:'issues',namespace:'fixture'}));
    b.onLoad({filter:/./,namespace:'fixture'},args=>({contents:args.path==='language'?'export function useUiLanguage(){return {t:x=>x}}':'export function CustomerFieldMessage(){return null}',loader:'js'}));
  }}]});
 const executablePath=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||process.env.BROWSER_BIN||undefined;
 const browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
  for(const width of [360,390,412,1280,1440,1536])for(const theme of ['light','dark']){
   const page=await browser.newPage({viewport:{width,height:720}});
   await page.route('**/*',route=>route.abort());
   const dark=theme==='dark';
   await page.setContent(`<style>${css}</style><style>
    body{font-family:Arial,sans-serif;margin:0;--jos-paper:${dark?'#17243a':'#fff'};--jos-ink:${dark?'#f8fafc':'#17243a'};--jos-line:#64748b;--jos-action:#0088cc;--jos-wash:#e0f2fe;color:var(--jos-ink);background:var(--jos-paper)}
    .clip{position:fixed;overflow:hidden;width:min(320px,calc(100vw - 24px));height:88px;left:12px;contain:paint;transform:translateZ(0)}.top{top:8px}.bottom{bottom:8px}#outside{position:fixed;top:76%;right:8px}
   </style><div class='j-shell' data-theme='${theme}'><div class='new-customer-page'><div id='fixture'></div></div></div>`);
   await page.addScriptTag({content:entry.outputFiles[0].text});
   const panel=page.locator('.client-employee-portal'),inside=panel.getByRole('searchbox',{name:'Search staff'});
   const select=async(field,direction,id)=>{
    const button=page.getByRole('button',{name:field,exact:true});
    await button.click();await panel.waitFor();await inside.waitFor();
    const box=await panel.evaluate(el=>{const r=el.getBoundingClientRect(),search=el.querySelector('input[type=search]').getBoundingClientRect();return {placement:el.dataset.placement,top:r.top,bottom:r.bottom,left:r.left,right:r.right,body:el.parentElement===document.body,overflow:document.documentElement.scrollWidth-innerWidth,searchClickable:el.contains(document.elementFromPoint(search.left+5,search.top+5)),visible:el.querySelector('.client-employee-options').scrollHeight>el.querySelector('.client-employee-options').clientHeight}});
    assert.equal(box.placement,direction,`${width}/${theme}/${field}: flip`);
    assert.ok(box.body&&box.searchClickable&&box.visible&&box.overflow<=1&&box.top>=7&&box.left>=7&&box.right<=width-7&&box.bottom<=713,JSON.stringify(box));
    await inside.fill(String(id));
    const selection=panel.locator('.client-employee-option').filter({hasText:`ID ${id}`});
    await selection.getByRole('checkbox').check();
    await panel.getByRole('button',{name:'Done'}).click();await panel.waitFor({state:'hidden'});
    assert.equal(await button.evaluate(el=>el===document.activeElement),true,'Done restores trigger focus');
   };
   await select('Connected By','down',101);await select('Assigned To','up',102);
   const values=await page.locator('#test-form').evaluate(form=>Array.from(new FormData(form).entries()));
   assert.deepEqual(Object.fromEntries(values),{connected_by_selection_mode:'ids',connected_by:'Same Name',connected_by_staff_id:'101',assigned_to_selection_mode:'ids',assigned_to:'Same Name',assigned_to_staff_id:'102'});
   await page.getByRole('button',{name:'Assigned To',exact:true}).click();await inside.waitFor();await inside.press('Escape');await panel.waitFor({state:'hidden'});
   assert.equal(await page.getByRole('button',{name:'Assigned To',exact:true}).evaluate(el=>el===document.activeElement),true,'Escape restores trigger focus');
   await page.getByRole('button',{name:'Connected By',exact:true}).click();await inside.waitFor();await page.locator('#outside').click();await panel.waitFor({state:'hidden'});
   await page.close();
  }
 }finally{await browser.close();}
 console.log('PASS: actual Staff Picker portal geometry, same-name stable-ID form payload, focus and dismissal at six widths in both themes (synthetic fixture).');
})().catch(error=>{console.error(error);process.exitCode=1;});
