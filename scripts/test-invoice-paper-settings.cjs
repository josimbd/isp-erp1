const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const tsc = require(process.env.TYPESCRIPT_PATH || 'typescript');
const React = require('react');
const {renderToStaticMarkup} = require('react-dom/server');
const repo = path.join(__dirname,'..');
function moduleOf(file, deps = {}) {
 const { outputText, diagnostics } = tsc.transpileModule(fs.readFileSync(path.join(repo,file),'utf8'), {
   fileName:file,reportDiagnostics:true,compilerOptions:{target:9,module:1,jsx:4},
 });
 assert.deepEqual(diagnostics,[]);
 const mod={exports:{}};
 new Function('require','module','exports',outputText)(key=>key in deps?deps[key]:require(key),mod,mod.exports);
 return mod.exports;
}
const readName='app/lib/invoice-paper.ts';
const paper=moduleOf(readName);
const presentation=moduleOf('app/lib/invoice-presentation.ts',{'./invoice-paper':paper});
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT); INSERT INTO settings VALUES('other','unchanged',NULL);`);
const original={showLogo:true,showAddress:true,address:'Demo address',customPresentation:false,logoAsset:'',unknownLegacyField:'retain'};
db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run(presentation.invoiceBrandKey,JSON.stringify(original));
let intervene=null;
const DB={prepare(sql) {const bind=(...values)=>{const statement=db.prepare(sql);return {
 first:()=>statement.get(...values),
 run:()=>{if(intervene){const cb=intervene;intervene=null;cb();}return {meta:statement.run(...values)};}
};};return {bind,first:()=>bind().first()};}};
const actors={owner:{staffId:1,role:'admin',permissions:['*']},delegated:{staffId:2,role:'staff',permissions:[presentation.invoiceBrandPermission]},viewer:{staffId:3,role:'admin',permissions:[]}};
const auth={getStaffSession:(_env,request)=>actors[request.headers.get('x-test-user')]||null,
 hasPermission:(staff,permission)=>staff.permissions.includes('*')||staff.permissions.includes(permission),
 isSameOrigin:request=>request.headers.get('origin')===new URL(request.url).origin};
const values=()=>JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(presentation.invoiceBrandKey).value);
let useData={};
const settings=moduleOf('app/routes/settings-invoice-brand.tsx',{
 '../lib/invoice-presentation':presentation,'../lib/invoice-paper':paper,'../lib/auth.server':auth,
 '../lib/brand-image.server':{saveBrandImage(){throw Error('paper-only save touched asset store');}},
 '../lib/use-ui-language':{useUiLanguage:()=>({language:'en',t:s=>s})},
 'react-router':{Form:'form',useLoaderData:()=>useData,useActionData:()=>null,useNavigation:()=>({state:'idle'})},
});
function request(method,user,d={},origin='https://fixture.invalid') {
 return {context:{cloudflare:{env:{DB}}},request:new Request('https://fixture.invalid/settings/invoice-brand',
 {method,headers:{origin,'x-test-user':user},...(method==='POST'?{body:new URLSearchParams(d)}:{})})};
}
function submit(user,value,rev='') {return settings.action(request('POST',user,{intent:'paper-default',revision:rev,paperMode:value}));}

(async()=>{
 assert.equal(paper.invoicePaperCss('auto'),'@media print{@page{size:auto;margin:14mm}}');
 assert.match(paper.invoicePaperCss('a4'),/size:A4/);
 assert.equal(await presentation.readInvoiceBrand(DB).then(v=>v.paperMode),'a4');
 assert.equal((await settings.loader(request('GET','owner'))).canSetPaper,true);
 assert.equal((await settings.loader(request('GET','delegated'))).canSetPaper,false);
 await assert.rejects(settings.loader(request('GET','viewer')),e=>e.status===403);
 await assert.rejects(settings.action(request('POST','owner',{intent:'paper-default',paperMode:'auto'},'https://offsite.invalid')),e=>e.status===403);
 assert.equal((await submit('delegated','auto')).status,403);
 assert.equal((await submit('owner','letter')).status,400);
 assert.deepEqual(values(),original);
 assert.equal((await submit('owner','auto')).message,'Saved');
 const revision=values().revision;
 assert.equal(typeof revision,'string');
 assert.deepEqual(values(),{...original,paperMode:'auto',revision});
 assert.equal((await presentation.printedBrand(DB)).invoicePaperMode,'auto');
 assert.equal('invoicePaperMode' in (await presentation.printedBrand(DB,'receipt')),false);
 assert.equal((await submit('owner','a4')).status,409);
 intervene=()=>db.prepare("UPDATE settings SET value=? WHERE key=?").run(JSON.stringify({...values(),address:'Parallel edit',revision:'parallel'}),presentation.invoiceBrandKey);
 assert.equal((await submit('owner','a4',revision)).status,409);
 assert.equal(values().address,'Parallel edit');
 assert.equal(values().paperMode,'auto');
 assert.equal((await settings.action(request('POST','delegated',{revision:'parallel',showLogo:'on',address:'Another demo'}))).message,'Saved');
 assert.equal(values().paperMode,'auto');
 assert.equal((await submit('owner','a4',values().revision)).message,'Saved');
 assert.equal(values().paperMode,'a4');
 assert.equal(db.prepare("SELECT value FROM settings WHERE key='other'").get().value,'unchanged');
 useData=await settings.loader(request('GET','owner'));
 const ownerSettingsHtml=renderToStaticMarkup(React.createElement(settings.default));
 assert.match(ownerSettingsHtml,/name="paperMode"/);
 if(process.env.INVOICE_PRINT_FIXTURE_DIR)fs.writeFileSync(path.join(process.env.INVOICE_PRINT_FIXTURE_DIR,'settings.html'),
   '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;background:#f7f4fb;color:#211634;font:15px system-ui}.subscription-settings{width:min(720px,calc(100% - 32px));margin:24px auto;padding:22px;background:#fff;border:1px solid #e9dff1;border-radius:16px}.subscription-settings h1{margin:0 0 20px}.subscription-settings fieldset{border:1px solid #d9c9e4;border-radius:10px;margin:0 0 14px;padding:13px}.subscription-settings legend{font-weight:700;color:#71328b}.subscription-settings label,.subscription-settings small{display:block;margin:9px 0}.subscription-settings input,.subscription-settings textarea,.subscription-settings select{margin:4px 6px;padding:6px}.subscription-settings textarea{display:block;width:100%;margin-left:0}.subscription-settings button{min-height:38px;border:0;border-radius:8px;background:#71328b;color:white;font-weight:700;padding:8px 13px}</style>'+ownerSettingsHtml);
 useData=await settings.loader(request('GET','delegated'));
 assert.doesNotMatch(renderToStaticMarkup(React.createElement(settings.default)),/name="paperMode"/);
 const css=fs.readFileSync(path.join(repo,'app/styles/invoice-sheet.css'),'utf8');
 assert.doesNotMatch(css,/@page/); // shared sheet no longer forces the staff mode
 assert.match(fs.readFileSync(path.join(repo,'app/routes/invoice-view.$token.tsx'),'utf8'),/invoicePaperCss\("a4"\)/); // public token path keeps legacy A4
 const fixture={id:1,invoice_number:'INV-SYNTHETIC-1',amount:600,status:'partial',issue_date:'2026-11-01',due_date:'2026-11-12',
  billing_period:'2026-11',customer_name:'Sample Client',client_code:'DEMO-0001',username:'sample-client',phone:'',address:'Demo Area',
  package_name:'Sample Fiber',speed_mbps:50,payments_json:'[{"payment_date":"2026-11-02","method":"cash","amount":250,"discount":0}]'};
 const view=moduleOf('app/components/InvoiceSheet.tsx',{'../lib/invoice-presentation':presentation,
  './DocumentNotes':{DocumentNotes:()=>null},'../locales':{translateText:s=>s}});
 let d={brand:{companyName:'Jupiter Online Services',showLogo:false},invoices:[fixture],canEdit:false,exactInvoice:true};
 const loader=moduleOf('app/routes/billing-invoices-print.tsx',{
  '../lib/invoice-presentation':presentation,'../lib/invoice-paper':paper,'../lib/auth.server':auth,
  '../components/InvoiceSheet':view,'../lib/pop-brand.server':{popBrands:async()=>new Map()},'../lib/ui-settings.server':{},'../lib/customer-branch-scope.server':{},
  '../styles/invoice-sheet.css?inline':{default:css,__esModule:true},
  'react-router':{Link:'a',useLoaderData:()=>d,useLocation:()=>({key:'fixture'})},'../lib/use-ui-language':{useUiLanguage:()=>({language:'en',t:s=>s})},
 });
 for(const mode of ['auto','a4']){
  d={...d,brand:{...d.brand,invoicePaperMode:mode}};
  const html=renderToStaticMarkup(React.createElement(loader.default));
  assert.match(html,new RegExp('size:'+(mode==='auto'?'auto':'A4')));
  assert.match(html,/INV-SYNTHETIC-1/);assert.match(html,/Partially paid/);
  assert.match(html,/Paper size/);assert.match(html,/Print \/ Save PDF/);assert.doesNotMatch(html,/\/settings\/invoice-brand/);
  if(process.env.INVOICE_PRINT_FIXTURE_DIR)fs.writeFileSync(path.join(process.env.INVOICE_PRINT_FIXTURE_DIR,mode+'.html'),'<!doctype html><meta charset="utf-8">'+html);
 }
 console.log('PASS: admin-only paper defaults, per-job SSR Auto/A4, legacy CAS race and brand preservation, approved print status, public link A4, receipt unchanged');
})().catch(e=>{console.error(e);process.exitCode=1;});
