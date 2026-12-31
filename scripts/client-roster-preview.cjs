// Bundle the actual shell and list routes with synthetic loader/network boundaries.
// This is a test-only application: server functions fail if invoked; no credentials.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const esbuild = require('esbuild');
const repo = path.resolve(__dirname, '..');

// Exercise persisted settings through the real server projection at build time.
// Only authentication and D1 reads are mocked; the browser receives its actual
// result instead of a hand-written approximation of restored/denied columns.
async function savedRosterStates(fixtureSource) {
  const customId='custom_00000000-0000-4000-8000-000000000001';
  const modules=new Map();
  const permitted=(actor,key)=>!key||actor.permissions.includes('*')||actor.permissions.includes(key);
  function load(file){
    file=path.resolve(repo,file);if(modules.has(file))return modules.get(file).exports;
    const module={exports:{}};modules.set(file,module);
    const source=ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    vm.runInNewContext(source,{module,exports:module.exports,URL,atob,console,require(specifier){
      if(specifier.endsWith('/auth.server'))return {hasPermission:permitted};
      if(specifier.endsWith('/customer-entry.server'))return {readEntryLayout:async()=>({fields:[{id:customId,kind:'text',label:'Cabinet',hidden:false}]})};
      if(!specifier.startsWith('.'))throw Error('Unexpected saved-layout dependency: '+specifier);
      const base=path.resolve(path.dirname(file),specifier),resolved=[base,base+'.ts',base+'.tsx'].find(candidate=>fs.existsSync(candidate)&&fs.statSync(candidate).isFile());
      if(!resolved)throw Error('Missing saved-layout source: '+specifier);
      return load(resolved);
    }},{filename:file});
    return module.exports;
  }
  const dataStart=fixtureSource.indexOf('function createRosterRows(){'),dataEnd=fixtureSource.indexOf('// End shared fixture row seed.');
  if(dataStart<0||dataEnd<dataStart)throw Error('Shared fixture row seed is missing');
  const seed=(video=false)=>vm.runInNewContext(fixtureSource.slice(dataStart,dataEnd)+(video?'\ncreateVideoRosterRows();':'\ncreateRosterRows();'),{Date});
  const layoutModule=load('app/lib/list-layout.ts'),projection=load('app/lib/list-layout.server.ts'),tables=load('app/lib/ui-table.server.ts');
  const results={clients:{},billing:{}};
  for(const list of ['clients','billing'])for(const variant of ['legacy','legacy-disabled','legacy-published','legacy-local','video','custom-v4',...(list==='billing'?['billing-stamped']:[])]){
    results[list][variant]={};
    for(const access of ['authorized','denied']){
      const stampedBilling=variant==='billing-stamped',videoRows=variant==='video'||stampedBilling;
      const sourceIds=list==='billing'?['c17','c18']:['c18','c19','c23'];
      const financeIds=list==='billing'?['c12','c14','c19']:['c13','c15','c22'];
      const defaultVisibility=new Map(layoutModule.initialItems(list).filter(item=>item.place==='column').map(item=>[item.id,item.showByDefault!==false]));
      const items=JSON.parse(JSON.stringify(layoutModule.initialItems(list)));
      Object.assign(items.find(item=>item.id==='profile'),{place:'row-button',display:'both',symbol:'◆'});
      if(!videoRows)Object.assign(items.find(item=>item.id==='c1'),{label:'Subscriber ID',text:'#174b85',background:'#e4efff'});
      if(variant==='video')for(const item of items)if(['row','row-button'].includes(item.place)&&!['profile','edit','monitor','grace-date','receive'].includes(item.id))item.enabled=false;
      if(variant==='custom-v4'){
        for(const item of items)if(['row','row-button'].includes(item.place)){item.place='row';item.enabled=[...layoutModule.rosterActionIds,'receive'].includes(item.id)&&item.id!=='laser';}
        Object.assign(items.find(item=>item.id==='profile'),{label:'Open subscriber',text:'#ffffff',background:'#174b85'});
      }
      if(stampedBilling){
        // The second recording has a V4-stamped saved Billing layout whose
        // Package group and legacy menu survived the earlier presentation fix.
        // Exercise missing and disabled canonical actions, not a clean default.
        const oldOrder=[2,1,0,8,9,5,6,3,4,7,14,16,10,11,12,13,15,17,18,19];
        items.sort((a,b)=>{
          const position=item=>item.place==='column'?oldOrder.indexOf(Number(item.id.slice(1))):oldOrder.length;
          return position(a)-position(b);
        });
        for(const id of ['profile','message','package-scheduler','laser'])Object.assign(items.find(item=>item.id===id),{enabled:false,place:'row'});
        items.splice(items.findIndex(item=>item.id==='status-scheduler'),1);
      }
      items.push({...layoutModule.listItem(customId,'Cabinet','column'),showByDefault:false});
      if(variant==='legacy'||variant==='legacy-disabled')for(const id of sourceIds){const item=items.find(item=>item.id===id);item.enabled=false;item.showByDefault=false;}
      const capabilityIds=access==='denied'?[...sourceIds.slice(1),financeIds[0],financeIds[2],...(list==='clients'?['c20']:[])]:[];
      if(access==='denied'){
        items.find(item=>item.id===sourceIds[0]).permission='fixture.network.secret';
        items.find(item=>item.id===financeIds[1]).permission='fixture.finance.secret';
        items.find(item=>item.id==='receive').permission='fixture.finance.secret';
        if(stampedBilling){
          items.find(item=>item.id==='profile').permission='fixture.billing.profile';
          items.find(item=>item.id==='message').resourcePermission='fixture.billing.message';
          items.find(item=>item.id==='history').permission='fixture.billing.receipt';
        }
      }
      const raw={version:stampedBilling?3:2,revision:variant==='custom-v4'?8:7,items,...(variant==='custom-v4'||stampedBilling?{rosterVersion:4,rosterOrder:'custom',rosterActionsVersion:1}:{}),...(list==='billing'&&variant==='custom-v4'?{billingRosterVersion:1}:{})};
      const table={key:list,density:'compact',pageSize:videoRows?100:10,columns:items.filter(item=>item.place==='column').map(item=>({key:item.id,label:{en:item.label,bn:''},source:item.id===customId?'custom':'builtin',visible:defaultVisibility.get(item.id)===true&&(!(variant==='legacy'||variant==='legacy-published')||!sourceIds.includes(item.id))}))};
      const actor={role:access==='authorized'?'super_admin':'staff',staffId:19,permissions:access==='authorized'?['*']:['customers.view','customers.update','customers.create','network.nms.view','network.mikrotik.manage','billing.view','payments.view','payments.create','settings.list_layout.manage']};
      if(stampedBilling&&access==='denied')actor.permissions=actor.permissions.filter(permission=>permission!=='network.mikrotik.manage');
      const rows=JSON.parse(JSON.stringify(seed(videoRows)));
      if(!videoRows)Object.assign(rows[3],{due:0,received:0,list_payment_status:'no-invoice',period_amount:0,period_received:0,period_due:0,period_invoice_count:0,period_payment_status:'no-invoice',period_payment_method:null,period_last_payment:null,period_receipt_payment_id:null});
      if(stampedBilling)Object.assign(rows[0],{is_vip:1,client_profile:'VIP Client',expire_date:'2026-12-02'});
      const queries=[];
      function statement(sql,args=[]){
        if(!/^SELECT\b/i.test(sql.trim()))throw Error('Saved-state fixture attempted a write: '+sql);
        const read=()=>{
          queries.push({sql,args});
          if(sql.includes('FROM settings WHERE key='))return [{value:JSON.stringify(raw)}];
          if(sql.includes('FROM erp_ui_publication'))return [{config:JSON.stringify(table)}];
          if(sql.includes('FROM erp_ui_capabilities'))return capabilityIds.map(id=>({resource_key:list+'.'+id}));
          if(sql.includes('sqlite_master'))return [];
          if(sql.includes('custom_form_data FROM customers'))return rows.filter(row=>args.includes(row.id)).map(row=>({id:row.id,custom_form_data:JSON.stringify({[customId]:'Cabinet '+row.id,unrequested:'PRIVATE_FIXTURE_VALUE'})}));
          throw Error('Unmodeled saved-layout read: '+sql);
        };
        return {bind:(...values)=>statement(sql,values),first:async()=>read()[0]||null,all:async()=>({results:read()})};
      }
      const db={prepare:statement},saved=await projection.readListLayout(db,list),published=await tables.tableSettings(db,list),merged=await tables.mergeTable(db,list,saved,published);
      const view=await projection.listForStaff(db,actor,list,rows,merged);
      const canRead=id=>{const field=merged.items.find(item=>item.id===id);return !field||permitted(actor,field.permission)&&permitted(actor,field.resourcePermission);};
      if(stampedBilling){
        // Match the Billing loader's alias redaction after listForStaff has
        // enforced the source field grants against the synthetic rows.
        const aliases={c11:['period_amount','period_invoice_count'],c14:['period_due','period_payment_status'],c12:['period_received','period_payment_status'],c16:['period_last_payment','period_payment_method','period_receipt_payment_id']};
        for(const [id,keys] of Object.entries(aliases))if(!canRead(id))for(const row of rows)for(const key of keys)delete row[key];
      }
      results[list][variant][access]={view,rows,table,actor,canReadNetwork:sourceIds.every(canRead),canReadFinance:financeIds.every(canRead),legacyHidden:variant==='legacy'||variant==='legacy-local'?sourceIds:[],raw,queries,customId};
    }
  }
  results.monitoringActions={};
  const monitoringActors={
    full:{role:'super_admin',staffId:19,permissions:['*']},
    'read-only':{role:'staff',staffId:19,permissions:['customers.view']},
    'billing-hidden':{role:'staff',staffId:19,permissions:['customers.view','customers.update','network.mikrotik.manage','network.nms.view','network.olt.view','btrc.accounting.view','billing.view','payments.view','payments.create']},
  };
  async function defaultView(list,actor){
    function statement(sql){
      if(!/^SELECT\b/i.test(sql.trim()))throw Error('Monitoring action fixture attempted a write');
      const value=()=>sql.includes('FROM settings WHERE key=')||sql.includes('FROM erp_ui_publication')||sql.includes('FROM erp_ui_capabilities')||sql.includes('sqlite_master')?[]
        :(()=>{throw Error('Unmodeled monitoring action read: '+sql);})();
      return {bind:()=>statement(sql),first:async()=>value()[0]||null,all:async()=>({results:value()})};
    }
    const db={prepare:statement},saved=await projection.readListLayout(db,list),published=await tables.tableSettings(db,list);
    return projection.listForStaff(db,actor,list,[],await tables.mergeTable(db,list,saved,published));
  }
  for(const [key,actor] of Object.entries(monitoringActors))results.monitoringActions[key]=await defaultView('clients',actor);
  results.defaultViews={clients:results.monitoringActions.full,billing:await defaultView('billing',monitoringActors.full)};
  return results;
}

function previewCss(file) {
 return fs.readFileSync(file,'utf8').replace(/url\(\/fonts\/appearance\/([a-z0-9-]+\.woff2)\)/g,(_,name)=>'url(data:font/woff2;base64,'+fs.readFileSync(path.join(repo,'public/fonts/appearance',name)).toString('base64')+')');
}
async function buildPreview(outputDirectory = path.join(repo, 'artifacts/client-roster'), {brandPages=false}={}) {
  fs.mkdirSync(outputDirectory, { recursive: true });
  const fixtureSource=fs.readFileSync(path.join(__dirname,'fixtures/client-roster-preview.js'),'utf8');
  const savedStates=await savedRosterStates(fixtureSource);
  const modules = new Map(), styles = [];
  const serverOnly = /(?:\.server\.(?:ts|tsx|mjs)$|\/lib\/(?:db|sms|email|ui-contract|software-subscription)\.(?:ts|tsx)$)/;
  function resolveFile(specifier, parent) {
    const base = path.resolve(path.dirname(parent), specifier);
    for (const suffix of ['', '.tsx', '.ts', '.json', '/index.ts', '/index.tsx']) {
      if (fs.existsSync(base + suffix) && fs.statSync(base + suffix).isFile()) return base + suffix;
    }
    throw new Error('Missing fixture source dependency: ' + specifier + ' from ' + path.relative(repo, parent));
  }
  function gather(file) {
    const id = path.relative(repo, file).split(path.sep).join('/');
    if (modules.has(id)) return id;
    if (serverOnly.test(file.split(path.sep).join('/'))) { modules.set(id, 'module.exports=serverBoundary;'); return id; }
    if (file.endsWith('.css')) { styles.push({ id, css: previewCss(file) }); modules.set(id, 'module.exports={};'); return id; }
    if (file.endsWith('.json')) { modules.set(id, 'module.exports=' + fs.readFileSync(file, 'utf8') + ';'); return id; }
    modules.set(id, '');
    const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
      reportDiagnostics: true,
    });
    if (compiled.diagnostics?.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(compiled.diagnostics, {
      getCanonicalFileName: value => value, getCurrentDirectory: () => repo, getNewLine: () => '\n',
    }));
    // The roster/router visual fixture does not ship the optional SMS report.
    // Vite's actual module presence is exercised in its own native fixture.
    const fixtureOutput=id==='app/routes/module-placeholder.tsx'?compiled.outputText.replace(/import\.meta\.glob\(["']\.\.\/\.\.\/src\/modules\/SMS_Gateway\/delivery-report\/(?:report\.server\.ts|SmsDeliveryReport\.tsx)["']\)/g,'({})'):compiled.outputText;
    const code = fixtureOutput.replace(/require\("([^"\n]+)"\)/g, (_all, specifier) => {
      if(specifier.startsWith('.')&&specifier.endsWith('?raw')){
        const raw=fs.realpathSync(resolveFile(specifier.slice(0,-4),file));
        const relative=path.relative(fs.realpathSync(repo),raw);
        if(!relative||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw Error('Raw fixture dependency outside repo');
        const target=relative.split(path.sep).join('/')+'?raw';
        modules.set(target,'module.exports='+JSON.stringify(fs.readFileSync(raw,'utf8'))+';');
        return `__r(${JSON.stringify(target)})`;
      }
      if(specifier.startsWith('.')&&specifier.endsWith('?inline')){
        const css=resolveFile(specifier.slice(0,-7),file);
        const target=path.relative(repo,css).split(path.sep).join('/')+'?inline';
        modules.set(target,'module.exports='+JSON.stringify(previewCss(css))+';');
        return `__r(${JSON.stringify(target)})`;
      }
      const target = specifier.startsWith('.') ? gather(resolveFile(specifier, file)) : specifier;
      return `__r(${JSON.stringify(target)})`;
    });
    modules.set(id, code); return id;
  }
  const extra=brandPages?{
    master:gather(path.join(repo,'app/routes/settings.master.tsx')),dashboard:gather(path.join(repo,'app/routes/_index.tsx')),network:gather(path.join(repo,'app/routes/network-devices.tsx')),collector:gather(path.join(repo,'app/components/CollectorHosts.tsx')),config:gather(path.join(repo,'app/routes/configuration.$type.tsx')),analyzer:gather(path.join(repo,'app/components/CentralOverview.tsx')),
    vpn:gather(path.join(repo,'app/components/VpnNodeWorkspace.tsx')),vpnData:require('./fixtures/vpn-node-ui.cjs').board(),
    dashboardStyles:fs.readFileSync(path.join(repo,'app/routes/_index.tsx'),'utf8').match(/<style>\{\x60(.*?)\x60\}<\/style>/s)[1]
  }:null;
  const rootId = gather(path.join(repo, 'app/root.tsx'));
  const customerId = gather(path.join(repo, 'app/routes/customers._index.tsx'));
  const leftId = gather(path.join(repo, 'app/routes/customers-left.tsx'));
  const billingId = gather(path.join(repo, 'app/routes/billing-list.tsx'));
  const printId = gather(path.join(repo, 'app/routes/billing-invoices-print.tsx'));
  const dailyId = gather(path.join(repo, 'app/routes/daily-collection.tsx'));
  const monitoringId = gather(path.join(repo, 'app/routes/network-online-clients.tsx'));
  const schedulerId = gather(path.join(repo, 'app/routes/customer-scheduler.tsx'));
  const routerSettingsId = gather(path.join(repo, 'app/routes/module-placeholder.tsx'));
  const logo = 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(repo, 'public/jupiter-logo.svg')).toString('base64');
  const entry = `import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as ReactDOMClient from 'react-dom/client';
import * as baseJsx from 'react/jsx-runtime';
const remap=(type,props)=>type==='img'&&props?.src?.startsWith('/jupiter-logo.svg')?{...props,src:${JSON.stringify(logo)}}:props;
const jsxRuntime={...baseJsx,jsx:(type,props,key)=>baseJsx.jsx(type,remap(type,props),key),jsxs:(type,props,key)=>baseJsx.jsxs(type,remap(type,props),key)};
const styleText=${JSON.stringify(styles.map(item => item.css).join('\n'))};
const serverBoundary=new Proxy({},{get:(_target,key)=>key==='__esModule'?false:()=>{throw Error('Server boundary invoked in visual fixture: '+String(key))}});
const modules={${[...modules].map(([id, code]) => JSON.stringify(id) + ':(module,exports)=>{' + code + '}').join(',\n')}};
const cache={};
function __r(id){if(id==='react')return React;if(id==='react-dom')return ReactDOM;if(id==='react-dom/client')return ReactDOMClient;if(id==='react/jsx-runtime')return jsxRuntime;if(id==='react-router')return Router;if(cache[id])return cache[id].exports;const module=cache[id]={exports:{}};if(!modules[id])throw Error('Unmapped fixture module '+id);modules[id](module,module.exports);return module.exports;}
const brandPagesFixture=${JSON.stringify(extra)};
const __savedRosterStates=${JSON.stringify(savedStates)};
${fixtureSource}
const Root=__r(${JSON.stringify(rootId)});
const Route=brandPagesFixture&&page==="master"?__r(brandPagesFixture.master).default:brandPagesFixture&&page==="dashboard"?__r(brandPagesFixture.dashboard).default:brandPagesFixture&&page==="network"?()=>React.createElement(__r(brandPagesFixture.network).DeviceWorkspace,{data:devicePreview}):brandPagesFixture&&page==="collector"?()=>React.createElement(__r(brandPagesFixture.collector).default,{setup:null,backups:null,endpoint:"/api/collector/hosts"}):brandPagesFixture&&page==="configuration"?__r(brandPagesFixture.config).default:brandPagesFixture&&page==="analyzer"?()=>React.createElement("main",{className:"jbd-dashboard"},React.createElement("style",null,brandPagesFixture.dashboardStyles),React.createElement(__r(brandPagesFixture.analyzer).CentralOverview,{initial:analyzerPreview,bn:false,presence:{available:true,online:4,offline:2},billed:3900,traffic:trafficPreview})):brandPagesFixture&&page==="vpn"?()=>React.createElement(__r(brandPagesFixture.vpn).VpnNodeWorkspace,{initial:brandPagesFixture.vpnData}):__r(page==='router-settings'?${JSON.stringify(routerSettingsId)}:page==='scheduler'?${JSON.stringify(schedulerId)}:page==='billing'?${JSON.stringify(billingId)}:page==='left'?${JSON.stringify(leftId)}:page==='monitoring'?${JSON.stringify(monitoringId)}:page==='daily'?${JSON.stringify(dailyId)}:page==='print'?${JSON.stringify(printId)}:${JSON.stringify(customerId)}).default;
const fixtureRoot=ReactDOMClient.createRoot(document);
window.__fixtureUnmount=()=>fixtureRoot.unmount();
fixtureRoot.render(React.createElement(Root.Layout,null,React.createElement(DataContext.Provider,{value:rootData},React.createElement(Root.default))));
`;
  const entryPath = path.join(outputDirectory, 'entry.jsx');
  fs.writeFileSync(entryPath, entry);
  esbuild.buildSync({ entryPoints: [entryPath], bundle: true, outfile: path.join(outputDirectory, 'app.js'), platform: 'browser', format: 'iife',
    target: 'chrome120', nodePaths: [path.join(repo, 'node_modules')], define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'error' });
  fs.writeFileSync(path.join(outputDirectory, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script src="./app.js"></script></body></html>');
  const inlineScript = fs.readFileSync(path.join(outputDirectory, 'app.js'), 'utf8').replace(/<\/script/gi, '<\\/script');
  for (const page of ['customers', 'billing', 'monitoring','left','scheduler','router-settings','network-control']) fs.writeFileSync(path.join(outputDirectory, `jupiter-${page}-preview.html`),
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>JupiterBD ${page} — actual UI, fixture data</title></head><body><script>window.__previewPage=${JSON.stringify(page)};\n${inlineScript}</script></body></html>`);
  return { directory: outputDirectory, modules: modules.size, styles: styles.map(item => item.id) };
}
module.exports = { buildPreview, savedRosterStates };
if (require.main === module) buildPreview(process.argv[2] ? path.resolve(process.argv[2]) : undefined).then(result=>console.log(JSON.stringify(result))).catch(error=>{console.error(error);process.exitCode=1;});
