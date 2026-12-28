// Real shared ClientQuickAdd and EmployeeChoice mounted against synthetic router actions.
// No database, device, production request or third party service is contacted.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { build } = require('esbuild');
const { chromium } = require('playwright');
const repo = path.join(__dirname,'..');
fs.mkdirSync(path.join(repo,'artifacts/client-roster'),{recursive:true});
async function verifyClientQuickAdd(){
  const result=await build({stdin:{resolveDir:repo,loader:'tsx',contents:`
import React from 'react';import {createRoot} from 'react-dom/client';
import {createMemoryRouter,RouterProvider,Form} from 'react-router';
import {ClientQuickAddProvider,ClientQuickAddButton} from './app/components/ClientQuickAdd';
import {EmployeeChoice} from './app/components/EmployeeChoice';
const records=[];window.records=records;window.parentSubmits=0;
const allowed=new URLSearchParams(location.search).get('allowed')!=='no';const identityMode=new URLSearchParams(location.search).get('identity')==='yes';
function Main(){return <div className="appearance-shell j-shell" data-theme={new URLSearchParams(location.search).get('theme')||'light'}><main className="new-customer-page"><ClientQuickAddProvider allowed={allowed} zoneId="10" subZoneId="20"><Form id="parent-form" onSubmit={e=>{e.preventDefault();window.parentSubmits++;}}><section className="new-customer-card"><div className="registration-grid"><label className="client-form-field"><span className="jos-field-caption">Zone<ClientQuickAddButton field="zone"/></span><select name="zone"><option value="original">Original Zone</option></select></label><label className="client-form-field"><span className="jos-field-caption">Package<ClientQuickAddButton field="package_id"/></span><select name="package_id"><option value="original">Original Package</option></select></label><label className="client-form-field"><span className="jos-field-caption">Client Type<ClientQuickAddButton field="client_type"/></span><select name="client_type"><option>Residential</option></select></label><label className="client-form-field"><span className="jos-field-caption">Sub Zone<ClientQuickAddButton field="sub_zone"/></span><select name="sub_zone"><option>Original</option></select></label><label className="client-form-field"><span className="jos-field-caption">Box<ClientQuickAddButton field="box_id"/></span><select name="box_id"><option>Original</option></select></label><label>Customer<input name="customer" defaultValue="Unsaved value"/></label><EmployeeChoice name="connected_by" label="Connected By" staff={['Staff One','Staff Two','Staff Three']} required={false} selectLabel="Select"/>{identityMode&&<EmployeeChoice name="assigned_to" label="Assign To" staff={[{id:11,name:'Same Staff',role:'staff',ambiguous:true},{id:12,name:'Same Staff',role:'staff',ambiguous:true}]} required={false} selectLabel="Select" initial={['Old unverified']} identity={{initialIds:[],previous:'synthetic-prior',unresolved:true}}/>}</div></section></Form></ClientQuickAddProvider></main></div>}
const make=(kind)=>({path:'/configuration/'+kind,loader:()=>({packagePolicy:null,extensionSections:[],extensionValues:{},routers:[],profiles:[],clientTypes:[{id:1,name:'Residential'}],vasServices:[]}),action:async({request})=>{const data=Object.fromEntries((await request.formData()).entries());records.push({kind,data});return data.name==='Already exists'?{error:'Already exists'}:{ok:true,packageId:3};}});
const router=createMemoryRouter([{path:'/',element:<Main/>,action:async({request})=>{const data=Object.fromEntries((await request.formData()).entries());records.push({kind:data.category,data});return {saved:true};}},...['zone','package','client-type'].map(make)],{initialEntries:['/']});createRoot(document.getElementById('root')).render(<RouterProvider router={router}/>);`},write:false,bundle:true,platform:'browser',define:{'process.env.NODE_ENV':'"production"'}});
  const css=['jupiter-reference-ui.css','workspace-theme.css','client-workflow.css','client-form-reference.css'].map(n=>fs.readFileSync(path.join(repo,'app/styles',n),'utf8')).join('\n');
  const server=http.createServer((req,res)=>{if(req.url==='/bundle.js'){res.setHeader('Content-Type','application/javascript');res.end(result.outputFiles[0].text);}else{res.setHeader('Content-Type','text/html');res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>*{box-sizing:border-box}'+css+'</style><div id="root"></div><script src="/bundle.js"></script>');}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  let browser;
  try{
    browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
    for(const [width,theme] of [[1440,'light'],[390,'dark']]){
      const page=await browser.newPage({viewport:{width,height:800}});
      await page.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
      await page.addInitScript(()=>localStorage.setItem('jupiter-ui-language','en'));
      await page.goto(origin+'/?theme='+theme);await page.locator('main').waitFor({timeout:5000});
      const zone=page.getByRole('button',{name:'Add Zone'});await zone.click();
      const dialog=page.getByRole('dialog');await dialog.waitFor();
      await page.screenshot({path:path.join(repo,'artifacts/client-roster','client-zone-dialog-'+width+'-'+theme+'.png')});
      await dialog.locator('[name=name]').fill('Already exists');await dialog.getByRole('button',{name:'Save',exact:true}).click();
      await dialog.getByRole('alert').waitFor();
      assert.equal(await dialog.getByRole('alert').textContent(),'Already exists');
      await dialog.locator('[name=name]').fill('New zone');await dialog.locator('textarea').fill('Optional details');await dialog.getByRole('button',{name:'Save',exact:true}).click();
      await dialog.waitFor({state:'detached'});
      assert.equal(await page.locator('#parent-form [name=customer]').inputValue(),'Unsaved value');
      assert.equal(await page.evaluate(()=>window.parentSubmits),0);
      for(const [title,value] of [['Add Sub Zone','New sub'],['Add Box','New box']]){await page.getByRole('button',{name:title,exact:true}).click();await dialog.waitFor();await dialog.locator('[name=location_name]').fill(value);await dialog.getByRole('button',{name:'Save',exact:true}).click();await dialog.waitFor({state:'detached'});}
      await page.getByRole('button',{name:'Add Client Type'}).click();await dialog.waitFor();
      await dialog.locator('[name=name]').fill('New type');await dialog.getByRole('button',{name:'Save',exact:true}).click();await dialog.waitFor({state:'detached'});
      await page.getByRole('button',{name:'Add Package'}).click();await dialog.waitFor();
      await dialog.locator('[name=name]').waitFor();await page.screenshot({path:path.join(repo,'artifacts/client-roster','client-package-dialog-'+width+'-'+theme+'.png')});
      await dialog.locator('[name=name]').fill('New package');await dialog.locator('[name=speed_mbps]').fill('20');await dialog.locator('[name=price]').fill('450');
      await dialog.getByRole('button',{name:'Save package',exact:true}).click();await dialog.waitFor({state:'detached'});
      assert.equal(await page.evaluate(()=>window.parentSubmits),0);
      const records=await page.evaluate(()=>window.records);
      assert.deepEqual(records.map(r=>r.kind),['zone','zone','sub-zone','box','client-type','package']);
      assert.equal(records[1].data.description,'Optional details');assert.equal(records[2].data.parent_id,'10');assert.equal(records[3].data.parent_id,'20');assert.equal(records.at(-1).data.price,'450');
      const employee=page.locator('.client-employees');await employee.locator('summary').click();
      await employee.getByText('Select All',{exact:true}).click();
      assert.deepEqual(await page.locator('#parent-form').evaluate(f=>new FormData(f).getAll('connected_by')),['Staff One','Staff Two','Staff Three']);
      await page.screenshot({path:path.join(repo,'artifacts/client-roster','client-staff-picker-'+width+'-'+theme+'.png')});
      await employee.getByRole('button',{name:'Done',exact:true}).click();
      await employee.getByRole('button',{name:'Remove Staff Two'}).click();
      assert.deepEqual(await page.locator('#parent-form').evaluate(f=>new FormData(f).getAll('connected_by')),['Staff One','Staff Three']);
      assert.equal(await employee.locator('details').evaluate(e=>e.open),false);
      await page.goto(origin+'/?identity=yes&theme='+theme);await page.locator('main').waitFor();
      const stable=page.locator('.client-employees').filter({has:page.locator('summary[aria-label="Assign To"]')});
      assert.equal(await stable.locator('[name=assigned_to_mode]').inputValue(),'preserve');
      await stable.locator('summary').click();await stable.getByRole('button',{name:'Replace assignment'}).click();
      await stable.getByText('Same Staff (#11)',{exact:true}).click();await stable.getByText('Same Staff (#12)',{exact:true}).click();
      const formData=await page.locator('#parent-form').evaluate(f=>{const d=new FormData(f);return {names:d.getAll('assigned_to'),ids:d.getAll('assigned_to_staff_id'),mode:d.get('assigned_to_mode'),previous:d.get('assigned_to_previous')}});
      assert.deepEqual(formData,{names:['Same Staff','Same Staff'],ids:['11','12'],mode:'replace',previous:'synthetic-prior'});
      await stable.getByRole('button',{name:'Done',exact:true}).click();
      await page.screenshot({path:path.join(repo,'artifacts/client-roster','client-staff-identity-'+width+'-'+theme+'.png')});
      await stable.getByRole('button',{name:'Remove Same Staff (#11)'}).click();
      assert.deepEqual(await page.locator('#parent-form').evaluate(f=>new FormData(f).getAll('assigned_to_staff_id')),['12']);
      await page.goto(origin+'/?allowed=no&theme='+theme);await page.locator('main').waitFor();
      assert.equal(await page.locator('.client-quick-add-button').count(),0);
      console.log(`PASS ${width} ${theme}: modal permission, existing-action payload, validation retry, preserved draft, staff Select All/remove`);
      await page.close();
    }
  }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
}
module.exports=verifyClientQuickAdd;
if(require.main===module)verifyClientQuickAdd().catch(error=>{console.error(error);process.exitCode=1});
