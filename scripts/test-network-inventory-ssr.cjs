// Actual route/component server rendering regression. Only route context and
// dependencies unused during SSR are stubbed; no D1, HTTP or device writes occur.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

let routeParams;
let routeData;
let loaderSession = null;
let language;
let useRealLanguage = false;
const localModules = new Map();
function loadLocalTypescript(filename) {
  const absolute = path.resolve(filename);
  if (localModules.has(absolute)) return localModules.get(absolute);
  const values = {};
  localModules.set(absolute, values);
  // Expose the real enrollment child only in this isolated test module.
  // Its production export surface and implementation stay unchanged.
  const fixtureExports = absolute === path.resolve('app/components/MikrotikWorkspace.tsx')
    ? '\nexport { RouterEnrollment as FixtureRouterEnrollment };\n' : '';
  const javascript = ts.transpileModule(fs.readFileSync(absolute, 'utf8') + fixtureExports, {
    fileName: absolute,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(javascript, {
    exports: values, Response, structuredClone, URL, crypto:require('node:crypto').webcrypto,
    require(specifier) {
      if (specifier.endsWith('.css')) return {};
      if (specifier === 'react' || specifier === 'react/jsx-runtime') return require(specifier);
      if (specifier === 'react-router') return {...require('react-router'),useLoaderData:()=>routeData};
      // Downloads never run during SSR; fail if the real setup card tries one.
      if (specifier === '../lib/oracle-host-installer') return {default:unexpected};
      if (!specifier.startsWith('.')) throw new Error('Unexpected language import: ' + specifier);
      const base = path.resolve(path.dirname(absolute), specifier);
      if (base.endsWith('.json')) return {default:JSON.parse(fs.readFileSync(base,'utf8'))};
      const target = (base.endsWith('.ts') || base.endsWith('.tsx') ? [base] : [base + '.ts', base + '.tsx', path.join(base, 'index.ts')]).find(file => fs.existsSync(file));
      assert.ok(target, 'Local language module must exist');
      return loadLocalTypescript(target);
    },
  }, { filename: absolute });
  return values;
}
function renderInLanguage(element, locale) {
  const {UiLanguageContext} = loadLocalTypescript('app/lib/ui-language-context.ts');
  return renderToStaticMarkup(React.createElement(UiLanguageContext.Provider, {value:locale}, element));
}
const translations = {
  'Registered Devices': 'নিবন্ধিত ডিভাইস',
  'JupiterBD ERP / Network': 'জুপিটারবিডি ইআরপি / নেটওয়ার্ক',
};
let translationsUsed = 0;
const unexpected = () => { throw new Error('SSR must not call a server/device API'); };
// SMS is unrelated to network inventory rendering. Deny all side effects in
// this isolated fixture; the dedicated SMS tests exercise the real module.
const smsFixture = Object.freeze({
  SMS_MODULE_SETTING: 'sms_module_enabled',
  SMS_GATEWAY_PRESETS: Object.freeze({
    khudebarta_v2:'relay', ssl_wireless:'relay', bulksmsbd:'relay', greenweb:'relay', elitbuzz:'relay', robi_mreach:'relay', grameenphone:'relay', banglalink:'relay',
    mimsms:'relay', alpha_sms:'relay', adn_digital:'relay', sms_bangladesh:'relay', bulk24_sms_bd:'relay', custom_bd_http:'relay',
    khudebarta_v1:'relay', sys_sms:'relay', automass_sms:'relay', anbernet_sms:'relay', lsms_bd:'relay',
    blastsms:'relay', chithi_sms:'relay', bartabohok_v2:'relay', digitalsquare_bulk_sms:'relay',
    smsnet_24:'relay', boomcast:'relay', smart_lab_bulk_sms:'relay', sys_solution_bulk_sms:'relay', icombd:'relay',
    twilio:'twilio', vonage:'vonage', infobip:'infobip', meta_whatsapp_cloud:'meta',
    whatsapp_qr_api:'relay', telegram_bot:'telegram', viber:'viber', android_sim_gateway:'relay'
  }),
  SMS_BD_RELAY_LABELS: Object.freeze({}),
  SMS_PENDING_NATIVE_CONTRACT: Object.freeze({}),
  SMS_PROVIDER_HINTS: Object.freeze({}),
  SMS_SERVICE_LABELS: Object.freeze({}),
  SMS_VARIABLE_CHIPS: Object.freeze([]),
  readSmsGatewayCatalog: unexpected,
  smsCatalogRelay: unexpected,
  smsMessagingProvider: unexpected,
  readSmsTemplateLibrary: unexpected,
  smsReportPackagePresent: unexpected,
  smsVaultLiveAllowed: unexpected,
  smsVaultLiveLocked: unexpected,
  previewSmsBody: unexpected,
  countSmsMessage: unexpected,
  SMS_EVENT_TEMPLATES: Object.freeze(['new_connection','monthly_bill','due_reminder','payment_confirmation','auto_expire','ticket_update']),
  readSmsEventTemplate: unexpected,
  isSmsModuleEnabled: async () => false,
  smsGatewayConfigured: async () => false,
  smsGatewayEnabled: async () => false,
  setSmsGatewayEnabled: unexpected,
  updateSmsGatewayCredentials: unexpected,
  revealSmsGatewayCredentials: unexpected,
  saveSmsGatewayCredentials: unexpected,
  renderSmsTemplate: unexpected,
  sendSms: unexpected,
  sendSmsViaVault: unexpected,
  getSmsConfig: unexpected,
});
const source = fs.readFileSync(path.resolve('app/routes/module-placeholder.tsx'), 'utf8');
// This legacy CommonJS network-only fixture has no SMS report package; the
// dedicated native Vite fixture executes the real present/absent report path.
const withoutSmsReportGlob=code=>code.replace(/import\.meta\.glob\(["']\.\.\/\.\.\/src\/modules\/SMS_Gateway\/delivery-report\/(?:report\.server\.ts|SmsDeliveryReport\.tsx)["']\)/g,'({})');

// Guard the client-side navigation regression that server-only SSR cannot observe:
// category changes must remount the form; data revalidation must replace cached rows.
assert.match(source, /<NetworkDeviceInventory key=\{module\}/,
  'Changing OLT/Switch menu cards must remount the inventory state');
assert.match(source, /inventoryRows\.source===devices\?inventoryRows\.rows:devices/,
  'A new server loader snapshot must synchronously take precedence over cached rows');
assert.match(source, /setInventoryRows\(\{source:devices,rows:\(j\.data\|\|\[\]\)\.filter/,
  'API refreshes must bind their rows to the loader snapshot that initiated them');
assert.doesNotMatch(source, /useEffect\(\(\)=>\{setRows\(devices\);\},\[devices\]\)/,
  'Post-paint effects must not briefly expose old scoped inventory rows');

assert.match(source, /const savedRouters=routerAccessDenied\?\[\]:routerRows\.source===routers\?routerRows\.rows:routers;/,
  'A new MikroTik loader snapshot must synchronously supersede cached API inventory');
assert.match(source, /setRouterRows\(\{source:routers,rows:Array\.isArray\(payload\.data\)\?payload\.data:\[\]\}\)/,
  'Router refresh must be scoped to the loader snapshot that initiated it');
assert.match(source, /\},\[routers\]\);\s*const saveMetadata=/,
  'Periodic router refresh must attach to the current loader snapshot');
assert.match(source, /const stagedAgentToken=canManage&&!routerLoadError&&savedRouters\.some\(/,
  'Staged Router Agent keys must be hidden as soon as manage/scope validity is lost');
assert.match(source, /\{stagedAgentToken\?<div role="group"/,
  'The one-time installer must never display with revoked management permission');
assert.doesNotMatch(source, /\{agentTokenResult\?<div role="group"/,
  'Do not render stale staged credentials after a loader revalidation');

// A live 401/403 is not a transient database failure: discard privileged
// cached rows and staged installer before the next loader revalidation.
assert.match(source, /const canManage=serverCanManage&&!routerAccessDenied;/,
  'Router writes must be disabled after a denied list request');
assert.match(source, /if\(response\.status===401\|\|response\.status===403\)\{[\s\S]*?setRouterAccessDenied\(true\);setRouterRows\(\{source:routers,rows:\[\]\}\);setAgentTokenResult\(null\);/,
  'Denied router list reads must hide both cached rows and a staged agent token');
assert.match(source, /const rows=readAccessDenied\?\[\]:inventoryRows\.source===devices\?inventoryRows\.rows:devices;/,
  'Denied device list reads must hide cached device rows');
assert.match(source, /if\(r\.status===401\|\|r\.status===403\)\{[\s\S]*?setReadAccessDenied\(true\);setInventoryRows\(\{source:devices,rows:\[\]\}\);/,
  'Denied device API requests must drop stale client data');
assert.match(source, /if\(readAccessDenied\)return <main role="alert"/,
  'Denied device access must hide edit/delete controls and show a notice');


const output = withoutSmsReportGlob(ts.transpileModule(source, {
  fileName: 'module-placeholder.tsx',
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText);
const exported = {};
let routeRequire;
vm.runInNewContext(output, {
  exports: exported,
  require: routeRequire = function(specifier) {
    if (specifier === 'react' || specifier === 'react/jsx-runtime') return require(specifier);
    // This route's stylesheet is a side-effect-only import; SSR checks markup here.
    if (specifier === '../styles/settings-workspace.css') return {};
    // The code-channel form loads its state in the browser and renders nothing on the server.
    if (specifier === '../components/OtpChannels') return { OtpChannels: () => null };
    if (specifier === 'react-router') return { useParams: () => routeParams, useLoaderData: () => routeData, Form: unexpected, redirect: unexpected, useRevalidator: unexpected };
    if (specifier === '../lib/sms' || specifier === '~/lib/sms' || specifier === '../lib/sms-vault.server') return smsFixture;
    if (specifier === '../lib/use-ui-language') return {
      useUiLanguage: () => useRealLanguage ? loadLocalTypescript('app/lib/use-ui-language.ts').useUiLanguage()
        : ({ t: text => { translationsUsed++; return language === 'bn' ? translations[text] || text : text; } }),
    };
    if (specifier.startsWith("../lib/hardware-permissions")) return loadLocalTypescript("app/lib/"+specifier.split("/").at(-1)+".ts");
    if (specifier === '../lib/mikrotik-workspace.server') return {tenantForWorkspace:async()=>"test-installation"};
    if (specifier === '../components/use-staff-list-refresh') return loadLocalTypescript('app/components/use-staff-list-refresh.ts');
    if (specifier === '../components/PayrollDrafts') return loadLocalTypescript('app/components/PayrollDrafts.tsx');
    if (specifier === '../components/RestoreSectionDefaults') return loadLocalTypescript('app/components/RestoreSectionDefaults.tsx');
    if (specifier === '../components/StudioWorkspace') return loadLocalTypescript('app/components/StudioWorkspace.tsx');
    if (specifier === '../components/DeviceForm') return loadLocalTypescript('app/components/DeviceForm.tsx');
    if (specifier === '../components/MikrotikOneLineInstaller') return loadLocalTypescript('app/components/MikrotikOneLineInstaller.tsx');
    if (specifier === '../components/MikrotikWorkspace') return loadLocalTypescript('app/components/MikrotikWorkspace.tsx');
    if (specifier === '../components/RouterCollectionSettings') return loadLocalTypescript('app/components/RouterCollectionSettings.tsx');
    if (specifier === '../components/OracleSetupCard') return loadLocalTypescript('app/components/OracleSetupCard.tsx');
    if (specifier === '../components/NetworkLocationFields') return loadLocalTypescript('app/components/NetworkLocationFields.tsx');
    if (specifier === '../components/RouterFailoverSettings') return {RouterFailoverSettings:()=>null};
    if (specifier === '../components/OutageNoticePanel') return {OutageNoticePanel:()=>null};
    if (specifier === '../components/MikrotikPppoeAgentSetup') return { default: () => null };
    if (specifier === '../lib/mikrotik-router-agent-installer') return { buildMikrotikRouterAgentInstaller: unexpected };
    if (specifier === '../lib/master-settings-access.server') return {tenantSettingsAdmin:unexpected};
    if (specifier === '../lib/auth.server') return {
      getStaffSession: async () => loaderSession,
      isSameOrigin: unexpected,
      hasPermission: (session, permission) => session.permissions.includes('*') || session.permissions.includes(permission),
    };
    throw new Error('Unexpected import: ' + specifier);
  },
  console,
  URL,
  Date,
  Response,
  fetch: unexpected,
}, { filename: 'module-placeholder.ssr.cjs' });

const failures = [];
let rendered = 0;
for (const moduleName of ['olts', 'switches']) {
  const deviceType = moduleName === 'olts' ? 'olt' : 'switch';
  for (language of ['en', 'bn']) {
    for (const populated of [false, true]) {
      for (const manage of [false, true]) {
        const label = `${moduleName}/${language}/${populated ? 'populated' : 'empty'}/${manage ? 'manage' : 'read-only'}`;
        routeParams = { module: moduleName };
        routeData = {
          canAdd:manage,canOptical:manage,devices: populated ? [{ can_edit:manage,id: 77, device_type: deviceType, name: 'Fixture Device', vendor: 'Fixture Vendor', model: null,
            management_host: '192.0.2.10', management_port: 161, serial_number: null, branch_id: 1, pop_id: 10,
            branch_name: 'Fixture Branch', pop_name: 'Fixture POP', status: 'offline', notes: null }] : [],
          branches: [{ id: 1, name: 'Fixture Branch', branch_code: 'FIX' }],
          pops: [{ id: 10, name: 'Fixture POP', branch_id: 1 }],
          allowedTypes: [deviceType], manageTypes: manage ? [deviceType] : [],
        };
        translationsUsed = 0;
        try {
          const html = renderToStaticMarkup(React.createElement(exported.default));
          assert.match(html, new RegExp(deviceType === 'olt' ? 'OLT Management' : 'Switch Management'));
          assert.ok(html.includes(language === 'bn' ? translations['Registered Devices'] : 'Registered Devices'));
          assert.ok(translationsUsed > 0, 'Inventory must use its language hook');
          if (populated) {
            assert.ok(html.includes('Fixture Device') && html.includes('Fixture Branch') && html.includes('Fixture POP'));
            if (deviceType === 'switch') assert.ok(html.includes('href="/network/switch/77"'));
            assert.equal(html.includes('Delete (Archive)'), manage, 'Mutation controls must follow supplied authorization');
            if (!manage) assert.ok(html.includes('View only'));
          } else assert.ok(html.includes(`No ${deviceType === 'switch' ? 'Switch' : 'OLT'} registered yet.`));
          rendered++;
        } catch (error) { failures.push(`${label}: ${error.message}`); }
      }
    }
  }
}
assert.equal(failures.length, 0, failures.join('\n'));
assert.equal(rendered, 16);
// Use the actual hook and locale files as well: its default server language
// must render without accessing localStorage, window or document during SSR.
useRealLanguage = true;
for (const moduleName of ['olts', 'switches']) {
  routeParams = { module: moduleName };
  routeData = { devices: [], branches: [], pops: [], allowedTypes: [moduleName === 'olts' ? 'olt' : 'switch'], manageTypes: [] };
  const html = renderToStaticMarkup(React.createElement(exported.default));
  assert.ok(html.includes(moduleName === 'olts' ? 'OLT ব্যবস্থাপনা' : 'সুইচ ব্যবস্থাপনা'));
  const enHtml = renderInLanguage(React.createElement(exported.default), 'en');
  assert.ok(enHtml.includes(moduleName === 'olts' ? 'OLT Management' : 'Switch Management'));
  assert.ok(enHtml.includes('Registered Devices'));
  assert.ok(html.includes('নিবন্ধিত ডিভাইস'));
}
console.log('PASS actual network inventory SSR: 16 OLT/Switch, English/Bangla, empty/populated and read-only/manage scenarios plus four real-language-hook renders; no browser globals, HTTP, D1 or device calls.');

const oracleSetup = loadLocalTypescript('app/components/OracleSetupCard.tsx').default;
const oracleSetupHtml = renderToStaticMarkup(React.createElement(oracleSetup));
assert.match(oracleSetupHtml, /id="mikrotik-oracle-setup"/);
assert.match(oracleSetupHtml, /name="oracle-setup-download"/);
assert.match(oracleSetupHtml, /name="oracle-setup-status"/);
console.log('PASS actual Oracle setup SSR: renders the central setup card without browser globals, HTTP or installer execution.');

// Exercise the actual enrollment subtree, including the shared one-line UI.
// Server rendering must neither reveal a prepared credential nor run setup.
const {FixtureRouterEnrollment} = loadLocalTypescript('app/components/MikrotikWorkspace.tsx');
const oneLineInstaller = loadLocalTypescript('app/components/MikrotikOneLineInstaller.tsx').default;
const fixturePair = {id:7,telemetryId:23,agent:'josmt_'+'a'.repeat(64),monitor:'b'.repeat(64)};
const enrollmentHtml = renderToStaticMarkup(React.createElement(FixtureRouterEnrollment,{pair:fixturePair}));
const assertOneInstaller = html => {
  assert.equal((html.match(/aria-label="One-line MikroTik terminal command"/g)||[]).length,1,
    'The enrollment dialog offers one terminal command');
  assert.equal((html.match(/>Copy one-line installer<\/button>/g)||[]).length,1,
    'The enrollment dialog offers one installer copy action');
  assert.doesNotMatch(html, /<select\b|PPPoE only|Monitoring only|Advanced: individual|Advanced: full source|PPPoE Management installer|NMS monitoring installer|jos_monitor\.rsc|jos_pppoe\.rsc|Copy full installer source|Copy Terminal Installer/,
    'Individual and duplicate full-source installers must not appear beside the combined path');
  assert.match(html, /<button\b[^>]*disabled=""[^>]*>Copy one-line installer<\/button>/,
    'SSR cannot offer a command before the browser origin and saved SNMP state are available');
  assert.ok(!html.includes(fixturePair.agent)&&!html.includes(fixturePair.monitor),
    'SSR must not render either prepared device credential');
};
assertOneInstaller(enrollmentHtml);
assert.match(enrollmentHtml, /PPPoE \+ Monitoring/);
assert.match(enrollmentHtml, /data-section-key="router-snmp-install"/,
  'The combined installer retains the real saved-profile/source settings child');
const legacyInstallerHtml = renderToStaticMarkup(React.createElement(oneLineInstaller,{routerId:23,token:fixturePair.monitor,legacy:true}));
assertOneInstaller(legacyInstallerHtml);
assert.match(legacyInstallerHtml,/Legacy PPPoE ON\/OFF installer/);
assert.doesNotMatch(legacyInstallerHtml,/data-section-key="router-snmp-install"/,
  'Compatibility mode does not advertise full-agent SNMP provisioning');
assert.doesNotMatch(source,/Advanced: full source and individual downloads|One-time two-script MikroTik installer|jos_monitor\.rsc|jos_pppoe\.rsc|Copy full installer source/,
  'The separate staged-key dialog must use the same combined installer');
assert.match(source,/<MikrotikOneLineInstaller routerId=\{stagedAgentToken\.routerId\} token=\{stagedAgentToken\.token\}/);
assert.match(source,/Hide installer/,'Operators can still clear a staged one-time credential');
console.log('PASS actual unified installer SSR: one enrollment command/copy path, saved SNMP child, explicit legacy compatibility and no duplicate script downloads.');
if (process.env.DEVICE_PREVIEW_DIR) {
  const {themeVariables} = loadLocalTypescript('app/components/PublishedUi.tsx');
  const {defaultUi} = loadLocalTypescript('app/lib/ui-catalog.ts');
  const theme = defaultUi().theme;
  const sections = ['light','dark'].map(mode => renderToStaticMarkup(React.createElement('section',{
    className:'mk-workspace preview-case','data-theme':mode,style:themeVariables(theme,mode),
  },React.createElement('h2',null,mode==='light'?'Normal appearance':'Dark appearance'),
  React.createElement('div',{className:'mk-w-modal'},React.createElement('fieldset',{disabled:true,inert:true},
    React.createElement(FixtureRouterEnrollment,{pair:fixturePair})))))).join('\n').replace(/ href="[^"]*"/g,'');
  const css = ['app/styles/theme-tokens.css','app/components/mikrotik-workspace.css']
    .map(file=>fs.readFileSync(file,'utf8')).join('\n');
  const preview = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; form-action \'none\'; base-uri \'none\'">'+
    '<title>Unified MikroTik installer — synthetic UI preview</title><style>'+css+
    '\nbody{margin:0;padding:24px;font:15px/1.5 system-ui,sans-serif;background:#e9eef5;color:#203348}header{max-width:1100px;margin:0 auto 20px}.preview-grid{max-width:1100px;margin:auto;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}.preview-case{padding:16px;border-radius:12px;background:var(--erp-background,#f4f8fb)}.preview-case>h2{margin-bottom:14px}.preview-case fieldset{border:0;padding:0;margin:0;min-width:0}@media(max-width:850px){.preview-grid{grid-template-columns:1fr}body{padding:14px}}</style>'+
    '<header><h1>One combined MikroTik installer</h1><p>Synthetic static preview of the actual enrollment component. Each panel shows the same setup path in a different appearance.</p>'+
    '<p>The saved SNMP profile is not fetched here, so its initial loading state and disabled copy button are expected. All controls are disabled. No scripts, active endpoints or device operations are included.</p></header>'+
    '<main class="preview-grid">'+sections+'</main></html>';
  assert.ok(!preview.includes(fixturePair.agent)&&!preview.includes(fixturePair.monitor));
  fs.mkdirSync(process.env.DEVICE_PREVIEW_DIR,{recursive:true});
  const outputPath=path.join(process.env.DEVICE_PREVIEW_DIR,'one-line-installer.html');
  fs.writeFileSync(outputPath,preview);
  console.log('Wrote actual unified installer SSR preview: '+outputPath);
}

// Exercise real component callbacks and rerenders with deferred, synthetic
// transports. Hook state is retained; no access decision is reimplemented here.
const lifecyclePrograms = new Map();
function installerLifecycleFixture(file,exportName,initialProps,options={}) {
  let props=initialProps,cursor=0,tree,dirty=true,inComponent=false;
  const slots=[],effects=[],pending=[],requests=[],fallbacks=[],copies=[],intervals=new Map(),timeouts=new Map();let timeoutId=0;
  const changed=(old,deps)=>!old||!deps||deps.some((v,i)=>!Object.is(v,old.deps?.[i]));
  const react={...React,
    useState(initial) {
      if(!inComponent)return React.useState(initial);
      const i=cursor++;if(!slots[i])slots[i]={value:typeof initial==='function'?initial():initial};
      return [slots[i].value,value=>{const next=typeof value==='function'?value(slots[i].value):value;if(!Object.is(next,slots[i].value)){slots[i].value=next;dirty=true;}}];
    },
    useRef(initial) {
      if(!inComponent)return React.useRef(initial);
      const i=cursor++;if(!slots[i])slots[i]={ref:{current:initial}};return slots[i].ref;
    },
    useMemo(compute,deps) {
      if(!inComponent)return React.useMemo(compute,deps);
      const i=cursor++;if(changed(slots[i],deps))slots[i]={deps,value:compute()};return slots[i].value;
    },
    useCallback(fn,deps) {return react.useMemo(()=>fn,deps);},
    useId() {
      if(!inComponent)return React.useId();
      const i=cursor++;if(!slots[i])slots[i]={value:'fixture-field-'+i};return slots[i].value;
    },
    useEffect(fn,deps) {
      if(!inComponent)return React.useEffect(fn,deps);
      const i=cursor++,old=slots[i];if(changed(old,deps)){slots[i]={deps};effects.push(()=>{old?.cleanup?.();slots[i].cleanup=fn();});}
    },
  };
  const enqueue=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});const result={promise,resolve,reject};pending.push(result);return result;};
  const take=(url,init)=>{requests.push({url,method:init?.method||'GET',signal:init?.signal});assert.ok(pending.length,'A component request must have an explicit synthetic reply');return pending.shift().promise;};
  const snapshot=options.snapshot??{policy:{routes:[{key:'outbound_agent',enabled:true}],tabs:['routers'],metrics:[],push:false,pull:false},rights:{edit:true},collection:{ping:false,graph:false,monitoring:false,discovery:false},rows:[],health:[],legacy:[],packages:[],monitor:null,telemetry:null,collector:null,activeCount:null};
  const mockFetch=async(url,init)=>{
    if(url==='/api/mikrotik/routers'&&!init?.method)return Response.json({success:true,data:props.routers});
    if(String(url).startsWith('/api/mikrotik/workspace?'))return file.endsWith('/RouterCardReadings.tsx')||options.pagedWorkspace&&new URL(url,'https://fixture.invalid').searchParams.get('tab')!=='routers'?take(url,init):Response.json(snapshot);
    if(url==='/api/mikrotik/agent/admin'&&init?.method==='POST')return take(url,init);
    if(/^\/api\/mikrotik\/routers\/\d+\/snmp-install$/.test(String(url))&&(!init?.method||['GET','POST'].includes(init.method)))return take(url,init);
    throw Error('Unexpected lifecycle request: '+url);
  };
  const loaded={};
  if(!lifecyclePrograms.has(file)){
    const suffix=exportName==='FixtureMikroTikPage'?'\nexport { MikroTikPage as FixtureMikroTikPage };\n':
      exportName==='FixtureSnmpInstallSettings'?'\nexport { SnmpInstallSettings as FixtureSnmpInstallSettings };\n':'';
    lifecyclePrograms.set(file,withoutSmsReportGlob(ts.transpileModule(fs.readFileSync(file,'utf8')+suffix,{
      fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
    }).outputText));
  }
  vm.runInNewContext(lifecyclePrograms.get(file),{
    exports:loaded,Response,Request,FormData,URL,URLSearchParams,AbortController,structuredClone,console,Error,
    fetch:mockFetch,
    setTimeout(fn,delay){const id=++timeoutId;timeouts.set(id,{fn,delay});return id;},clearTimeout:id=>timeouts.delete(id),
    navigator:{clipboard:{async writeText(value){copies.push(value);}}},
    window:{location:{origin:'https://fixture.invalid',search:'',hash:'',pathname:'/modules/mikrotik'},
      confirm(){throw Error('Installer staging must not open a native confirmation popup');},addEventListener(){},removeEventListener(){},
      setInterval(fn){const id=intervals.size+1;intervals.set(id,fn);return id;},clearInterval:id=>intervals.delete(id)},
    require(specifier){
      if(specifier==='react')return react;
      if(specifier==='react/jsx-runtime')return require(specifier);
      // This hook simulator runs outside React's context dispatcher.
      if(specifier==='./GlobalLoadingProvider')return {useBeginUiAction:()=>()=>()=>{}};
      if(specifier==='../components/StudioWorkspace')return {useLocalSettingsControls:()=>false};
      if(specifier==='react-router'&&file==='app/routes/network-devices.tsx')return {useRevalidator:()=>({state:'idle',revalidate:async()=>{}})};
      if(specifier==='../lib/use-ui-language')return {useUiLanguage:()=>({language:'en',t:value=>value})};
      if(file==='app/routes/module-placeholder.tsx')return routeRequire(specifier);
      if(specifier.endsWith('.css'))return {};
      if(specifier.endsWith('.server')||specifier.endsWith('/mikrotik-frozen-ingest'))return {};
      if(specifier.endsWith('/MikrotikRouterForm'))return {...loadLocalTypescript('app/components/MikrotikRouterForm.tsx'),routerJson:take};
      const base=path.resolve(path.dirname(file),specifier);
      const target=[base+'.ts',base+'.tsx'].find(fs.existsSync);
      assert.ok(target,'Lifecycle fixture dependency must exist: '+specifier);return loadLocalTypescript(target);
    },
  },{filename:file+'.lifecycle'});
  const Component=loaded[exportName];
  function render(){cursor=0;dirty=false;inComponent=true;try{tree=Component(props);}finally{inComponent=false;}return tree;}
  function nodes(value,result=[]){if(Array.isArray(value)){for(const item of value)nodes(item,result);}else if(value&&typeof value==='object'&&value.props){result.push(value);nodes(value.props.children,result);}return result;}
  const text=value=>Array.isArray(value)?value.map(text).join(''):value?.props?text(value.props.children):typeof value==='string'||typeof value==='number'?String(value):'';
  const settle=async()=>{for(let i=0;i<30;i++){if(dirty)render();while(effects.length)effects.shift()();await Promise.resolve();}if(dirty)render();};
  const button=label=>{const found=nodes(tree).find(n=>n.type==='button'&&text(n.props.children).startsWith(label));assert.ok(found,'Missing lifecycle button: '+label);return found;};
  render();
  return {enqueue,settle,button,requests,fallbacks,copies,nodes:()=>nodes(tree),text:()=>text(tree),setProps(next){props={...props,...next};return render();},
    timerDelays:()=>[...timeouts.values()].map(value=>value.delay),
    fireTimer(){const [id,timer]=timeouts.entries().next().value??[];assert.ok(timer,'Expected a scheduled refresh');timeouts.delete(id);void timer.fn();return timer.delay;},
    dialog:()=>nodes(tree).find(n=>n.props.title==='1-Line MikroTik Installer'),
    hasCredential:()=>nodes(tree).some(n=>n.props.pair?.agent===fixturePair.agent||n.props.token===fixturePair.agent),
    close(){const dialog=this.dialog();assert.ok(dialog,'Expected an open installer dialog');dialog.props.close();},
    dispose(){for(const slot of slots)slot?.cleanup?.();},
  };
}

async function verifyInstallerCredentialLifecycle() {
  const router={id:7,name:'Synthetic router',is_active:1,can_edit:true,telemetry_router_id:23,host:'fixture.invalid',port:0,username:'router-agent',branch_id:null,pop_id:null,telemetry_online:0};
  const base={routers:[router],branches:[],pops:[],canAdd:true,canManage:true,canEditTelemetry:true,routerLoadError:false,recordForm:null,setRecordForm(){},onAdd(){},onEdit(){},onRecord(){},onRadius(){},onRefresh:async()=>{},filter:null};
  const variants=[{canManage:false},{routers:[{...router,can_edit:false}]},{routers:[{...router,is_active:0}]},{routers:[]}];
  for(const kind of ['canonical','staged']){
    const make=()=>{let f;f=installerLifecycleFixture(kind==='canonical'?'app/components/MikrotikWorkspace.tsx':'app/routes/module-placeholder.tsx',
      kind==='canonical'?'MikrotikWorkspace':'FixtureMikroTikPage',{...base,onScripts:id=>f.fallbacks.push(id)});return f;};
    const open=async f=>{
      if(kind==='canonical')f.button('1-Line Installer').props.onClick();
      else{
        const workspace=f.nodes().find(n=>typeof n.props.onScripts==='function');assert.ok(workspace);
        workspace.props.onScripts(router.id);await f.settle();
        f.button('Generate 1-Line Installer').props.onClick();
      }
      await f.settle();
    };
    const reply=()=>kind==='canonical'?{agent:fixturePair.agent,monitor:fixturePair.monitor,telemetryId:23}:Response.json({success:true,router_id:7,token:fixturePair.agent});
    for(const denied of variants){
      const f=make();await f.settle();const request=f.enqueue();await open(f);request.resolve(reply());await f.settle();
      assert.ok(f.hasCredential(),kind+' authorized installer must receive its own credential');
      if(kind==='staged'){
        assert.equal(f.nodes().filter(n=>n.type==='button'&&n.props['data-menu-key']==='mikrotik-generate-installer').length,0,
          'A prepared installer replaces the generate action instead of offering a second key');
        assert.equal(f.nodes().filter(n=>n.type==='input'&&n.props.value===fixturePair.agent).length,0,
          'The one-line installer must not expose a separate raw-token input');
      }
      f.setProps(denied);assert.equal(f.hasCredential(),false,kind+' hides cached credentials in the same render as access loss');
      if(kind==='canonical')assert.equal(f.nodes().some(n=>n.props['data-menu-key']==='mikrotik-discovery-settings'),false,
        'The direct Discovery & Monitoring action follows current router edit/active scope');
      await f.settle();f.setProps(base);await f.settle();
      assert.equal(f.hasCredential(),false,kind+' must not revive an old credential when access returns');f.dispose();
    }
    const late=make();await late.settle();const pending=late.enqueue();await open(late);
    assert.equal(late.requests.length,1,kind+' late-response case must actually start the installer request');
    late.setProps({canManage:false});await late.settle();late.setProps(base);await late.settle();
    pending.resolve(reply());await late.settle();
    assert.equal(late.hasCredential(),false,kind+' late success after revoke/restore must be discarded');late.dispose();

    const closed=make();await closed.settle();const first=closed.enqueue();await open(closed);first.resolve(reply());await closed.settle();
    const close=closed.dialog().props.close,second=closed.enqueue();await open(closed);close();await closed.settle();
    assert.equal(closed.requests.length,2,kind+' close case must have a second installer request in flight');
    second.resolve(reply());await closed.settle();
    assert.equal(closed.hasCredential(),false,kind+' late result cannot reopen an explicitly closed installer');closed.dispose();

    if(kind==='staged'){
      const hidden=make();await hidden.settle();const request=hidden.enqueue();await open(hidden);request.resolve(reply());await hidden.settle();
      hidden.button('Hide installer').props.onClick();await hidden.settle();
      assert.equal(hidden.hasCredential(),false,'Hide installer clears the staged one-time command');
      assert.ok(hidden.button('Generate 1-Line Installer'),'The same page can generate again after the command is hidden');
      hidden.dispose();
    }
    if(kind==='canonical'){
      const settings=make();await settings.settle();settings.button('Discovery & Monitoring').props.onClick();await settings.settle();
      assert.ok(settings.nodes().some(n=>n.props.title==='Discovery & Monitoring'));
      assert.ok(settings.nodes().some(n=>n.props.kind==='inventory'&&n.props.id===7&&n.props.canManage===true),
        'The shortcut opens existing collection settings for this exact inventory router');
      settings.setProps({canManage:false});
      assert.equal(settings.nodes().some(n=>n.props.title==='Discovery & Monitoring'),false,
        'A collection settings dialog disappears immediately when management access is revoked');settings.dispose();
      const allowed=make();await allowed.settle();const legacy=allowed.enqueue();await open(allowed);
      legacy.reject(Error('This router uses its existing installer credentials.'));await allowed.settle();
      assert.deepEqual(allowed.fallbacks,[7],'The legitimate existing-credential fallback remains available');allowed.dispose();
      const old=make();await old.settle();const pending=old.enqueue();await open(old);
      old.setProps({canManage:false});await old.settle();old.setProps(base);await old.settle();
      pending.reject(Error('This router uses its existing installer credentials.'));await old.settle();
      assert.equal(old.fallbacks.length,0,'A late compatibility fallback cannot reopen setup after revoke/restore');old.dispose();

      const created=make();created.setProps({recordForm:'add'});await created.settle();
      const form=created.nodes().find(n=>n.props.id===null&&typeof n.props.saved==='function');
      assert.ok(form,'The real new-router form exposes its saved callback');
      const enrollment=created.enqueue();form.props.saved(8,true);await created.settle();
      assert.equal(created.requests.length,0,'A new installer waits for the scoped router list to contain the saved router');
      created.setProps({recordForm:null,routers:[router,{...router,id:8,name:'New synthetic router',telemetry_router_id:24}]});await created.settle();
      assert.equal(created.requests.length,1);assert.equal(created.requests[0].url,'/api/mikrotik/routers/8/installer');
      enrollment.resolve({agent:fixturePair.agent,monitor:fixturePair.monitor,telemetryId:24});await created.settle();
      assert.ok(created.nodes().some(n=>n.props.pair?.id===8&&n.props.pair.telemetryId===24),
        'New enrollment still opens for the correct newly committed scoped row');created.dispose();
    }
  }
  console.log('PASS actual installer lifecycle: immediate cached-key hiding, active/editable/router scope, revoke/restore, deferred success/fallback, close invalidation and new-row enrollment.');
}

async function verifyInstallerSnmpChoiceLifecycle() {
  const installer=installerLifecycleFixture('app/components/MikrotikOneLineInstaller.tsx','default',{routerId:7,token:fixturePair.agent});
  const command=()=>installer.nodes().find(n=>n.type==='textarea'&&n.props['aria-label']==='One-line MikroTik terminal command').props.value;
  const blocked=()=>{
    assert.equal(command(),'','A combined SNMP installer requires the current router profile to be ready');
    assert.equal(installer.button('Copy one-line installer').props.disabled,true);
  };
  const snmpProps=()=>installer.nodes().find(n=>typeof n.props.onAvailabilityChange==='function').props;
  const missing={configured:false,reason:'Read-only SNMP profile missing.',expected_version:null,collector_sources:[],linked_device_id:null,
    settings_href:'/modules/mikrotik?router_id=7',profile:null};
  const ready={...missing,configured:true,reason:'SNMP ready.',expected_version:'fixture-version',collector_sources:['192.0.2.20/32'],
    profile:{source:'router',name:'Synthetic SNMP router',device_id:null,host:'192.0.2.7',port:161,version:'v3',access:'dst_nat',revision:'fixture-profile'}};
  const mount=async state=>{
    const props=snmpProps();
    const keyed=loadLocalTypescript('app/components/RouterSnmpInstallSettings.tsx').default(props);
    assert.equal(keyed.key,String(props.routerId),'Changing routers remounts the saved SNMP settings');
    const child=installerLifecycleFixture('app/components/RouterSnmpInstallSettings.tsx','FixtureSnmpInstallSettings',props);
    const reply=child.enqueue();await child.settle();reply.resolve(Response.json(state));await child.settle();await installer.settle();return child;
  };
  await installer.settle();blocked();
  const missingChild=await mount(missing);blocked();
  assert.match(missingChild.text(),/Read-only SNMP profile missing\./);
  assert.ok(missingChild.nodes().some(n=>n.type==='a'&&n.props.href===missing.settings_href));
  missingChild.button('Continue with PPPoE + Monitoring').props.onClick();await installer.settle();
  assert.match(command(),/\/api\/mikrotik\/install\/7\?part=both&snmp=0/);
  assert.doesNotMatch(command(),/[\r\n]/,'The explicit opt-out still produces one terminal line');
  assert.match(installer.text(),/SNMP is not included in this command\./);
  assert.equal(installer.button('Copy one-line installer').props.disabled,false);
  await installer.button('Copy one-line installer').props.onClick();
  assert.deepEqual(installer.copies,[command()],'Copy uses the displayed combined PPPoE and monitoring command');
  assert.equal(missingChild.requests.length,1);
  assert.equal(missingChild.requests[0].method,'GET','Opting out only changes this command; it does not disable the saved SNMP profile');
  missingChild.dispose();
  installer.button('Include SNMP').props.onClick();await installer.settle();blocked();

  const readyChild=await mount(ready);
  assert.match(command(),/\?part=both&snmp=1/);
  assert.match(readyChild.text(),/SNMPv3 authPriv.*Public DST-NAT.*1 collector source\(s\) saved/);
  assert.ok(readyChild.nodes().some(n=>n.type==='details'&&!n.props.open),'Advanced SNMP details start collapsed');
  const reload=readyChild.enqueue();readyChild.button('Reload settings').props.onClick();
  await readyChild.settle();await installer.settle();blocked();
  reload.resolve(Response.json(ready));await readyChild.settle();await installer.settle();
  assert.equal(installer.button('Copy one-line installer').props.disabled,false);

  const save=readyChild.enqueue();readyChild.nodes().find(n=>n.type==='form').props.onSubmit({preventDefault(){}});
  await readyChild.settle();await installer.settle();blocked();
  save.resolve(Response.json({error:'SNMP settings changed. Reload settings.'},{status:409}));
  await readyChild.settle();await installer.settle();blocked();
  assert.match(readyChild.text(),/SNMP settings changed\. Reload settings\./,
    'A failed save reports its actual error and cannot revive a previously ready command');
  const invalid=readyChild.enqueue();readyChild.button('Reload settings').props.onClick();await readyChild.settle();
  invalid.resolve(Response.json({...ready,profile:null}));await readyChild.settle();await installer.settle();blocked();

  const restored=readyChild.enqueue();readyChild.button('Reload settings').props.onClick();await readyChild.settle();
  restored.resolve(Response.json(ready));await readyChild.settle();await installer.settle();
  assert.equal(installer.button('Copy one-line installer').props.disabled,false);
  const previousRouter=snmpProps();installer.setProps({routerId:8});blocked();
  previousRouter.onAvailabilityChange(true);previousRouter.onSkipSnmp();await installer.settle();blocked();
  readyChild.dispose();
  const nextChild=await mount({...ready,settings_href:'/modules/mikrotik?router_id=8'});
  assert.match(command(),/\/api\/mikrotik\/install\/8\?part=both&snmp=1/);
  const previousToken=snmpProps();previousToken.onSkipSnmp();await installer.settle();
  assert.match(command(),/\/api\/mikrotik\/install\/8\?part=both&snmp=0/);
  installer.setProps({token:'josmt_'+'c'.repeat(64)});blocked();
  previousToken.onAvailabilityChange(true);previousToken.onSkipSnmp();await installer.settle();blocked();
  nextChild.dispose();installer.dispose();
  console.log('PASS actual SNMP installer lifecycle: explicit local opt-out/Copy, current profile readiness, reload/save failure blocking and stale router/token callback isolation.');
}

async function verifyRouterCardRefresh() {
  const card=(total,online)=>({counts:{total,online,offline:total-online,disabled:100},countsBasis:'accounts',states:{outbound_agent:'Active'},metrics:{'CPU %':7},online:true,seen:null});
  const seed=card(5000,3100),f=installerLifecycleFixture('app/components/RouterCardReadings.tsx','RouterCardReadings',{data:seed,routerId:7,interval:30,modes:[]});
  const values=()=>f.nodes().filter(node=>node.type==='dd').map(node=>node.props.children).slice(0,4);
  await f.settle();assert.deepEqual(f.timerDelays(),[30000]);assert.equal(f.requests.length,0,'Use the configured interval; do not add a fast global poll');
  assert.deepEqual(values(),['5,000','3,100','1,900','100']);
  const old=f.enqueue();f.fireTimer();await f.settle();assert.equal(f.requests.length,1);assert.match(f.requests[0].url,/card=1&router_id=7/);
  assert.deepEqual(f.timerDelays(),[],'A slow refresh cannot create overlapping requests');
  f.setProps({routerId:8,data:card(6000,3200)});
  assert.deepEqual(values(),['6,000','3,200','2,800','100'],'A changed router uses its own seed before effects run');
  await f.settle();assert.equal(f.requests[0].signal.aborted,true);
  old.resolve(Response.json(card(1,1)));await f.settle();assert.equal(values()[0],'6,000','Late old-router replies cannot replace the current card');
  const latest=f.enqueue();f.fireTimer();latest.resolve(Response.json(card(6000,3500)));await f.settle();assert.deepEqual(values(),['6,000','3,500','2,500','100']);
  const failed=f.enqueue();f.fireTimer();failed.resolve(Response.json({error:'unavailable'},{status:503}));await f.settle();assert.deepEqual(values(),['—','—','—','—'],'A failed refresh cannot keep calling cached counts live');
  const revoked=f.enqueue();f.fireTimer();revoked.resolve(Response.json({...card(0,0),counts:null}));await f.settle();
  assert.ok(!f.nodes().some(node=>node.props.className==='subscriber-summary'),'Current permission/metric policy can remove the account summary');
  f.setProps({interval:null});await f.settle();assert.deepEqual(f.timerDelays(),[30000],'An unconfigured legacy collection interval retains the existing thirty-second display refresh');
  f.setProps({routerId:undefined});await f.settle();assert.deepEqual(f.timerDelays(),[],'A card without a scoped router cannot poll');f.dispose();
  const Component=loadLocalTypescript('app/components/RouterCardReadings.tsx').RouterCardReadings;
  const sessions=React.createElement(Component,{data:{...seed,counts:{total:null,online:5001,offline:null,disabled:null},countsBasis:'sessions'},modes:[]});
  const legacy=renderInLanguage(sessions,'en');
  const bengali=renderInLanguage(sessions,'bn');
  assert.match(bengali,/>সক্রিয় সেশন</);
  assert.doesNotMatch(bengali,/>সক্রিয় \/ অনলাইন</);
  assert.equal((bengali.match(/<dd>/g)||[]).length,5);
  assert.match(legacy,/>Active sessions</);assert.doesNotMatch(legacy,/>Active \/ Online</);
  assert.equal((legacy.match(/<dd>/g)||[]).length,5,'Keep the same four count positions plus the fixture CPU metric');
  if(process.env.ROUTER_COUNTS_PREVIEW_DIR){
    const {themeVariables}=loadLocalTypescript('app/components/PublishedUi.tsx'),theme=loadLocalTypescript('app/lib/ui-catalog.ts').defaultUi().theme;
    const css=['app/styles/theme-tokens.css','app/components/mikrotik-workspace.css'].map(file=>fs.readFileSync(file,'utf8')).join('\n');
    fs.mkdirSync(process.env.ROUTER_COUNTS_PREVIEW_DIR,{recursive:true});
    for(const mode of ['light','dark'])for(const viewport of ['desktop','mobile']){
      const readings={...seed,counts:{total:5000,online:3100,offline:1900,disabled:400},metrics:{'CPU %':7,'RAM used / total':'256 / 1024 MiB','Last Poll':'2026-12-02T12:00:00Z'}};
      const cards=[['Complete account summary',readings],['Legacy session observation',{...readings,counts:{total:null,online:5001,offline:null,disabled:null},countsBasis:'sessions'}]];
      const markup=renderToStaticMarkup(React.createElement('div',{className:'mk-workspace',style:themeVariables(theme,mode),'data-theme':mode},
        React.createElement('main',null,React.createElement('div',{className:'mk-w-grid'},cards.map(([title,data])=>React.createElement('article',{key:title},
          React.createElement('header',null,React.createElement('h3',null,title)),React.createElement(Component,{data,modes:[{key:'outbound_agent',label:'Router Agent'}],interval:30})))))));
      const inner='<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'\nbody{margin:0;padding:12px;font:15px/1.5 system-ui,sans-serif}*{box-sizing:border-box}</style><body>'+markup+'</body></html>';
      const frame=renderToStaticMarkup(React.createElement('iframe',{title:'Actual '+mode+' '+viewport+' router cards',srcDoc:inner,sandbox:'',style:{width:viewport==='mobile'?390:1280,maxWidth:'100%',height:viewport==='mobile'?850:500,border:0}}));
      const output='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; frame-src about: \'self\'; form-action \'none\'; base-uri \'none\'"><title>Router account counts — '+mode+' '+viewport+'</title><style>body{margin:0;padding:16px;background:'+(mode==='dark'?'#141e2c;color:#e8edf4':'#eef3f7;color:#203348')+';font:15px/1.5 system-ui,sans-serif}iframe{display:block;margin:auto}header{max-width:1280px;margin:0 auto 16px}</style><header><h1>Router account counts</h1><p>Synthetic, inert rendering of the actual component and production theme. The first card shows 5,000 local accounts; the second labels a legacy raw-session observation separately.</p></header>'+frame+'</html>';
      const outputPath=path.join(process.env.ROUTER_COUNTS_PREVIEW_DIR,'router-counts-'+(mode==='light'?'normal':'dark')+'-'+viewport+'.html');fs.writeFileSync(outputPath,output);console.log('Wrote actual router count preview: '+outputPath);
    }
  }
  console.log('PASS actual router-card lifecycle: configured interval, bounded requests, summary refresh, stale router isolation, failed-read clearing and honest legacy session labels.');
}

async function verifyRouterWorkspaceHeaderRefresh() {
  const stale={counts:null,states:{outbound_agent:'Offline'},metrics:{'Last Poll':'2026-01-01T00:00:00Z'},online:false,seen:'2026-01-01T00:00:00Z'};
  // Deliberately distinct values prove that a numeric location/telemetry ID
  // cannot masquerade as this inventory router's identity.
  const router={id:7,name:'Synthetic identity router',is_active:1,can_edit:false,host:'fixture.invalid',branch_id:2,pop_id:null,branch_name:'2',telemetry_router_id:3,telemetry_online:0};
  const snapshot={card:stale,policy:{routes:[{key:'outbound_agent',enabled:true}],tabs:['routers'],metrics:['poll'],push:false,pull:true,interval:30},
    rights:{edit:false},collection:{ping:false,graph:false,monitoring:true,discovery:true},rows:[],health:[],legacy:[],packages:[],monitor:null,telemetry:null,collector:null,activeCount:null};
  for(const kind of ['router','devices']){
    const props=kind==='router'?{routers:[router],branches:[],pops:[],canAdd:false,canManage:false,recordForm:null,setRecordForm(){},onAdd(){},onEdit(){},onRecord(){},onRadius(){},onRefresh:async()=>{},filter:null}:
      {data:{inventoryView:'active',devices:[{id:router.id,family:'mikrotik',name:router.name,vendor:'MikroTik',vendorKey:'mikrotik',role:'Router',branch_id:2,pop_id:null,location:'2',modes:[{key:'outbound_agent',enabled:true}],interval:30,retries:0,direction:'pull',revision:0,seen:stale.seen,online:false,card:stale,canEdit:false,metrics:stale.metrics}],vendors:[],disabled:[],canAdmin:false,canClients:false,canUpdateClients:false,canAdd:[],roles:[],branches:[],pops:[],canManageProfiles:false,canBackup:false}};
    const parent=installerLifecycleFixture(kind==='router'?'app/components/MikrotikWorkspace.tsx':'app/routes/network-devices.tsx',kind==='router'?'MikrotikWorkspace':'DeviceWorkspace',props,{snapshot});
    await parent.settle();
    const readings=parent.nodes().find(node=>node.props.routerId===router.id&&node.props.data?.seen===stale.seen&&typeof node.props.renderHeader==='function');
    assert.ok(readings,kind+' must delegate its header to the actual refreshing card');
    assert.deepEqual(parent.timerDelays(),[],'The parent must not add a second card poll');
    const child=installerLifecycleFixture('app/components/RouterCardReadings.tsx','RouterCardReadings',readings.props);
    if(kind==='devices')child.setProps({interval:null});
    const header=()=>child.nodes().find(node=>node.type==='header');
    const headerHtml=()=>renderToStaticMarkup(header());
    const headerStatus=()=>child.nodes().find(node=>node.type==='strong'&&['device-pill','mk-w-pill'].includes(node.props.className))?.props.children;
    await child.settle();
    assert.equal(headerStatus(),'Offline');assert.match(headerHtml(),/Router ID: #7/);assert.match(headerHtml(),/Location: 2/);
    assert.doesNotMatch(headerHtml(),/Router · 2|Router ID: #3/);
    assert.equal((headerHtml().match(/<header>/g)||[]).length,1,'One header remains in the article');
    const active={...stale,online:true,states:{outbound_agent:'Active'},seen:'2026-01-01T00:01:00Z',metrics:{'Last Poll':'2026-01-01T00:01:00Z'}};
    const next=child.enqueue();child.fireTimer();next.resolve(Response.json(active));await child.settle();
    assert.equal(headerStatus(),'Online','The same response refreshes the parent header instead of leaving its initial Offline state');
    assert.ok(child.nodes().some(node=>node.type==='time'&&node.props.dateTime===active.seen));
    assert.ok(child.nodes().some(node=>node.props.className==='device-pill'&&node.props['data-status']==='Active'));
    assert.equal(child.requests.length,1);assert.deepEqual(child.timerDelays(),[30000]);
    const telemetryOnly=child.enqueue();child.fireTimer();telemetryOnly.resolve(Response.json({...active,states:{outbound_agent:'Offline'}}));await child.settle();
    assert.equal(headerStatus(),'Online');
    assert.ok(child.nodes().some(node=>node.type==='span'&&node.props.className==='device-pill'&&node.props['data-status']==='Offline'),'Overall telemetry presence does not claim an active control transport');
    const failed=child.enqueue();child.fireTimer();failed.resolve(Response.json({error:'unavailable'},{status:503}));await child.settle();
    assert.equal(headerStatus(),'Unverified','An unavailable read cannot keep a stale live header');
    const malformed=child.enqueue();child.fireTimer();malformed.resolve(Response.json({...active,online:'true'}));await child.settle();
    assert.equal(headerStatus(),'Unverified','Only a typed boolean can certify router presence');
    child.dispose();parent.dispose();
  }
  console.log('PASS actual router workspace headers: one shared refresh, coherent status/Last Poll, explicit inventory ID/location, monitoring/control distinction and failed-read unknown state.');
}

async function verifyInventoryGenerationNavigation() {
  const router={id:7,name:'Synthetic router',is_active:1,can_edit:true,host:'fixture.invalid',branch_id:null,pop_id:null,telemetry_online:0};
  const snapshot={policy:{routes:[{key:'outbound_agent',enabled:true}],tabs:['routers','unmapped'],metrics:[],push:true,pull:true,interval:30},
    rights:{edit:true,profiles:true,clients:true,create:true,update:true},collection:{ping:false,graph:false,monitoring:true,discovery:true},
    rows:[],hasMore:false,health:[],legacy:[],packages:[],monitor:null,telemetry:null,collector:null,activeCount:null};
  for(const kind of ['router','devices']){
    const props=kind==='router'?{routers:[router],branches:[],pops:[],canAdd:false,canManage:true,recordForm:null,setRecordForm(){},onAdd(){},onEdit(){},onRecord(){},onRadius(){},onRefresh:async()=>{},filter:null}:
      {data:{inventoryView:'active',devices:[{id:7,family:'mikrotik',name:router.name,vendor:'MikroTik',vendorKey:'mikrotik',role:'Router',branch_id:null,pop_id:null,location:'',modes:[],interval:30,retries:0,direction:'both',revision:0,seen:null,online:null,canEdit:true,metrics:{}}],vendors:[],disabled:[],canAdmin:true,canClients:true,canUpdateClients:true,canAdd:[],roles:[],branches:[],pops:[],canManageProfiles:false,canBackup:false}};
    const f=installerLifecycleFixture(kind==='router'?'app/components/MikrotikWorkspace.tsx':'app/routes/network-devices.tsx',kind==='router'?'MikrotikWorkspace':'DeviceWorkspace',props,{snapshot,pagedWorkspace:true});
    const reply=value=>kind==='router'?Response.json(value):value;
    const page=(generation,name,more)=>({...snapshot,inventoryGeneration:generation,inventoryChanged:false,rows:[{kind:'pppoe',name,disabled:0}],hasMore:more});
    await f.settle();const first=f.enqueue();f.button('Unmapped Clients').props.onClick();await f.settle();first.resolve(reply(page('generation-one','old-account',true)));await f.settle();
    const selected=f.nodes().find(node=>node.type==='input'&&node.props.type==='checkbox');assert.ok(selected);selected.props.onChange({target:{checked:true}});await f.settle();
    const next=f.enqueue();f.button('Next').props.onClick();f.setProps({});assert.ok(!f.text().includes('old-account'),'Old page rows must disappear before effects run');await f.settle();
    assert.match(f.requests.at(-1).url,/page=1&generation=generation-one/);
    const reset=f.enqueue();next.resolve(reply({...snapshot,inventoryGeneration:'generation-two',inventoryChanged:true,rows:[],hasMore:false}));await f.settle();
    assert.match(f.requests.at(-1).url,/page=0(?:$|&)/);assert.doesNotMatch(f.requests.at(-1).url,/generation=gener/);
    assert.ok(!f.text().includes('old-account'));reset.resolve(reply(page('generation-two','new-account',false)));await f.settle();
    assert.ok(f.text().includes('new-account'));assert.ok(!f.text().includes('old-account'));
    assert.equal(f.button('Add selected to ERP').props.disabled,true,'Old-generation selection cannot act on the new inventory');
    assert.match(f.text(),/Inventory refreshed\. Showing the first page\./);
    f.dispose();assert.ok(f.requests.every(request=>request.method==='GET'),'Paging and card reads cannot submit device commands');
  }
  console.log('PASS actual inventory navigation: both workspaces pin generation, hide old page rows immediately, restart after promotion and clear stale selections without commands.');
}

function verifyAllDevicesInventoryViews() {
  let data, navigation={state:'idle'}, params=new URLSearchParams('inventory_view=active&view=devices&scope=first&scope=second'), navigated;
  const values={};
  const program=ts.transpileModule(fs.readFileSync('app/routes/network-devices.tsx','utf8'),{
    fileName:'network-devices.tsx',compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
  }).outputText;
  vm.runInNewContext(program,{
    exports:values,URL,URLSearchParams,Response,AbortController,fetch:unexpected,
    require(specifier){
      if(specifier==='react'||specifier==='react/jsx-runtime')return require(specifier);
      if(specifier==='react-router')return {
        useLoaderData:()=>data,useNavigation:()=>navigation,
        useRevalidator:()=>({state:'idle',revalidate:unexpected}),
        useSearchParams:()=>[params,next=>{navigated=new URLSearchParams(typeof next==='function'?next(params):next);}],
      };
      if(specifier.endsWith('.css'))return {};
      if(specifier.endsWith('.server')||specifier.endsWith('/mikrotik-frozen-ingest'))return {};
      if(specifier==='../components/MikrotikRouterForm')return {routerJson:unexpected};
      const base=path.resolve('app/routes',specifier),target=[base+'.ts',base+'.tsx'].find(fs.existsSync);
      assert.ok(target,'All Devices SSR dependency must exist: '+specifier);
      return loadLocalTypescript(target);
    },
  },{filename:'network-devices.ssr.cjs'});
  const fixtureDevice={id:7,family:'mikrotik',name:'Synthetic inventory router',vendor:'MikroTik',vendorKey:'mikrotik',role:'Gateway',
    branch_id:1,pop_id:10,location:'Fixture POP',modes:[{key:'outbound_agent',enabled:true}],interval:30,retries:1,direction:'both',revision:1,
    seen:'2026-12-02 02:03:00',online:true,canEdit:true,metrics:{'OS version':'fixture'}};
  const base={devices:[fixtureDevice],vendors:[{key:'mikrotik',label:'MikroTik',family:'mikrotik',modes:['outbound_agent']},
    {key:'fixture_switch',label:'Fixture switch',family:'switch',modes:['snmp2']}],disabled:[],canAdmin:true,canClients:true,canUpdateClients:true,
    canAdd:['mikrotik'],roles:[],branches:[],pops:[],canManageProfiles:true,canBackup:true,canRouterBackup:true};
  const render=(element,locale='en')=>renderInLanguage(element,locale);
  const noActions=html=>{
    assert.doesNotMatch(html,/>\+ Add (?:Device|Vendor Profile)<|>Sync All Now<|>Test Connection<|>Auto-Discovery<|>Edit<|>Sync Now<|data-menu-key="backup\.network\.quick"|data-menu-key="network-mikrotik-discovery-settings"|installer=1|>1-Line Installer</,
      'Archived or pending inventory must not expose operational device actions');
  };
  for(const inventoryView of ['active','hidden','archived'])for(const locale of ['en','bn']){
    data={...base,inventoryView,devices:[inventoryView==='archived'?{...fixtureDevice,canEdit:false,online:null}:fixtureDevice]};
    params=new URLSearchParams('inventory_view='+inventoryView+'&view=devices&scope=first&scope=second');
    const element=values.default(),html=render(element,locale),aside=html.match(/<aside\b[\s\S]*?<\/aside>/)?.[0];
    assert.equal(element.key,inventoryView,'Changing inventory views remounts stale dialogs, selections and results');
    assert.ok(aside,'All Devices has its actual sidebar');
    assert.ok(aside.indexOf('data-menu-key="network.inventory.filter"')>aside.lastIndexOf('</nav>'),
      'The inventory filter is after every workspace tab');
    assert.match(aside,new RegExp('<option\\b(?=[^>]*value="'+inventoryView+'")(?=[^>]*selected="")[^>]*>'),
      'The server-selected inventory view is visible in the filter');
    assert.equal((aside.match(/<option\b/g)||[]).length,3);
    assert.ok(html.includes(fixtureDevice.name),'The scoped inventory record renders');
    if(inventoryView==='archived'){
      noActions(html);
      assert.doesNotMatch(html,/>অনলাইন<|>১-লাইনের ইনস্টলার<|>এখনই সিঙ্ক করুন<|>সংযোগ পরীক্ষা করুন<|>স্বয়ংক্রিয় শনাক্তকরণ</);
      assert.doesNotMatch(html,/data-status="Active"|>Online</,'Archived records cannot claim a live online state');
      const navLabel=locale==='bn'?'ডিভাইসের ওয়ার্কস্পেস':'Device workspace';
      const tabs=aside.match(new RegExp('<nav\\b[^>]*aria-label="'+navLabel+'"[\\s\\S]*?</nav>'))?.[0]||'';
      const buttons=tabs.match(/<button\b[^>]*>/g)||[];
      assert.equal(buttons.filter(button=>/disabled=""/.test(button)).length,4,'Archived operational tabs remain visibly disabled');
    }else{
      assert.match(html,/href="\/modules\/mikrotik\?router_id=7&amp;installer=1"/);
      assert.match(html,/data-menu-key="network-mikrotik-discovery-settings"/,
        'Editable active and hidden routers retain the direct Discovery & Monitoring action');
      assert.ok(html.includes(locale==='bn'?'১-লাইনের ইনস্টলার':'1-Line Installer'));
      assert.doesNotMatch(html,/2-Script Installer/);
    }
  }
  data={...base,inventoryView:'active',canAdmin:false,canManageProfiles:false,canAdd:[],canBackup:false,canRouterBackup:false,
    devices:[{...fixtureDevice,canEdit:false}]};
  const readOnly=render(values.default());
  assert.doesNotMatch(readOnly,/>\+ Add Device<|>Edit<|>Sync Now<|installer=1|data-menu-key="backup\.network\.quick"|data-menu-key="network-mikrotik-discovery-settings"/);
  const callback=values.default().props.onInventoryViewChange;
  assert.equal(typeof callback,'function');
  const before=params.toString();callback('hidden');
  assert.equal(params.toString(),before,'Navigation must not mutate the current search params');
  assert.equal(navigated.get('inventory_view'),'hidden');
  assert.equal(navigated.get('view'),'devices');
  assert.deepEqual(navigated.getAll('scope'),['first','second'],'Unrelated repeated query parameters survive filter navigation');
  const staleArchived=render(React.createElement(values.DeviceWorkspace,{
    data:{...base,inventoryView:'archived',devices:[{...fixtureDevice,card:{counts:{total:5,online:5},states:{outbound_agent:'Active'},metrics:{'STALE LIVE CARD':'must not render'}}}]},
    onInventoryViewChange:unexpected,inventoryPending:false,
  }));
  noActions(staleArchived);
  assert.doesNotMatch(staleArchived,/STALE LIVE CARD|data-status="Active"|>Online</,
    'Archive mode suppresses stale live cards and editable flags even before their data is replaced');
  data={...base,inventoryView:'active'};
  navigation={state:'loading',location:{pathname:'/network/devices',search:'?inventory_view=archived'}};
  const pendingElement=values.default(),pendingHtml=render(pendingElement);
  assert.equal(pendingElement.props.inventoryPending,true);
  assert.ok(!pendingHtml.includes(fixtureDevice.name),'A pending inventory navigation hides the old scoped device cards');
  noActions(pendingHtml);
  const archivedWithoutSetup=render(React.createElement(values.DeviceWorkspace,{
    data:{...base,inventoryView:'archived',disabled:['tab.setup']},onInventoryViewChange:unexpected,inventoryPending:false,
  }));
  assert.ok(!archivedWithoutSetup.includes(fixtureDevice.name),'An archived view cannot restore a disabled setup section');
  noActions(archivedWithoutSetup);
  const embedded=render(React.createElement(values.DeviceWorkspace,{data:base,oracle:true}));
  assert.doesNotMatch(embedded,/data-menu-key="network\.inventory\.filter"/,
    'The shared Collector embedding does not gain an unconnected inventory control');
  console.log('PASS actual All Devices SSR: Active/Hidden/Archived, English/Bangla, bottom filter, read-only/archive controls, pending navigation, query preservation and unchanged Collector embedding.');
}

// Render the actual Traffic Graph child as well. Its parent having a language
// hook cannot provide a lexical `t` binding to this separate component. Export
// it only in the isolated test module; production routes/exports stay unchanged.
const graphOutput = ts.transpileModule(
  fs.readFileSync(path.resolve('app/routes/network-traffic-graphs.tsx'), 'utf8') + '\nexport { Graph as TrafficGraphForTest };', {
    fileName: 'network-traffic-graphs.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
const graphExports = {};
vm.runInNewContext(graphOutput, {
  exports: graphExports,
  require(specifier) {
    if (specifier.endsWith('.css')) return {};
    if (specifier === 'react' || specifier === 'react/jsx-runtime') return require(specifier);
    if (specifier === '../lib/use-ui-language') return loadLocalTypescript('app/lib/use-ui-language.ts');
    if (specifier === '../lib/traffic-graph') return loadLocalTypescript('app/lib/traffic-graph.ts');
    if (specifier === 'react-router') return { redirect: unexpected, useLoaderData: unexpected };
    if (specifier === '../lib/auth.server') return {
      getStaffSession: async () => loaderSession,
      hasPermission: (session, permission) => session.permissions.includes('*') || session.permissions.includes(permission),
    };
    if(specifier.endsWith("/UnifiedSearchBar"))return require("./unified-search-fixture.cjs");
      throw new Error('Unexpected traffic graph import: ' + specifier);
  },
  console, URL, Date, Response, fetch: unexpected,
}, { filename: 'network-traffic-graphs.ssr.cjs' });
const { UiLanguageContext } = loadLocalTypescript('app/lib/ui-language-context.ts');
const graphPoints = [
  { id: 1, rx_bps: 1_000_000, tx_bps: 2_000_000, source_timestamp: '2026-11-23T12:00:00Z' },
  { id: 2, rx_bps: 2_000_000, tx_bps: 3_000_000, source_timestamp: '2026-11-23T12:00:30Z' },
];
const trafficFailures = [];
for (const graphLanguage of ['en', 'bn']) {
  for (const populated of [false, true]) {
    try {
      const html = renderToStaticMarkup(React.createElement(UiLanguageContext.Provider, { value: graphLanguage },
        React.createElement(graphExports.TrafficGraphForTest, { points: populated ? graphPoints : [], unit: 'Auto', mode: 'raw' })));
      if (populated) {
        const title = graphLanguage === 'bn' ? 'রেকর্ড করা RX ও TX গ্রাফ' : 'Recorded RX and TX graph';
        assert.ok(html.includes(`aria-label="${title}"`), 'Graph accessible label must use its real language context');
        assert.ok(html.includes(graphLanguage === 'bn' ? '● গ্রহণ (RX)' : '● RX'));
        assert.ok(html.includes(graphLanguage === 'bn' ? '● প্রেরণ (TX)' : '● TX'));
        assert.equal((html.match(/<path /g) || []).length, 2, 'Measured RX and TX must still render both series');
        assert.ok(html.includes('2 actual samples · 2 points'));
        assert.ok(html.includes('Observed Peak RX 2.00 Mbps') && html.includes('Observed Peak TX 3.00 Mbps'));
      } else {
        assert.ok(html.includes(graphLanguage === 'bn'
          ? 'এই ইন্টারফেসের RX/TX ট্রাফিকের মাপা তথ্য এখনো নেই। কোনো ডেমো মান দেখানো হচ্ছে না।'
          : 'No measured RX/TX traffic for this interface yet. No demo values are plotted.'));
        assert.ok(!html.includes('<svg'), 'Empty traffic must not produce a fabricated series');
      }
    } catch (error) { trafficFailures.push(`${graphLanguage}/${populated ? 'populated' : 'empty'}: ${error.message}`); }
  }
}
assert.equal(trafficFailures.length, 0, trafficFailures.join('\n'));
console.log('PASS actual Traffic Graph SSR: empty and measured RX/TX in English/Bangla using the real language hook; no browser, HTTP, D1 or router calls.');

 
// Exercise the actual route loader with a simulated read-only D1 boundary.
// An inventory/scope database failure must not become the generic 500 error
// from clicking a Dashboard card, and it must never expose mutation controls.
async function verifyNetworkInventoryLoaderFailures() {
  const branches = [{ id: 1, name: 'Fixture Branch', branch_code: 'FIX' }];
  const pops = [{ id: 10, name: 'Fixture POP', branch_id: 1 }];
  const devices = ['olt', 'switch'].map((device_type, index) => ({
    id: index + 1, device_type, name: 'Fixture ' + device_type, status: 'online',
    branch_id: 1, pop_id: 10, vendor: null, model: null, management_host: null,
    management_port: null, serial_number: null, branch_name: 'Fixture Branch',
    pop_name: 'Fixture POP', notes: null,
  }));
  const db = failures => ({
    prepare(sql) {
      if(sql.includes('FROM enterprise_staff_scopes sc')&&sql.includes('grants_json'))return {bind:()=>({all:async()=>({results:loaderSession.role==='admin'?[]:[{branch_id:1,pop_id:10,grants_json:null}]})})};
      if (sql.includes('FROM network_ingest_routers r')) {
        assert.equal(loaderSession.role, 'admin', 'Standalone registration lookup is administrator-only');
        assert.ok(sql.includes('WHERE r.mikrotik_router_id IS NULL'));
        return {all: async () => ({results:[{id:4,name:'JOS_GW',is_active:1,mikrotik_router_id:null,telemetry_online:0,last_seen_at:null}]})};
      }
      const table = sql.includes('FROM branches b') ? 'branches'
        : sql.includes('FROM pops p') ? 'pops'
        : sql.includes('FROM network_devices d') ? 'devices'
        : sql.includes('FROM erp_mikrotik_routers r') ? 'routers' : null;
      assert.ok(table, 'Only the four existing read-only inventory queries are allowed');
      if (failures.includes(table + '-prepare')) throw Error('Fixture prepare failure');
      return {
        bind(...args) {
          if (table === 'devices') assert.equal(args.length, 2);
          if (table === 'routers') assert.deepEqual(args,['test-installation',1,7]);
          return {
            async all() {
              if (failures.includes(table)) throw Error('Fixture read failure');
              return { results: { branches, pops, devices, routers: [] }[table] };
            },
          };
        },
      };
    },
  });
  const load = (module, failures = []) => exported.loader({
    context: { cloudflare: { env: { DB: db(failures) } } },
    request: { url: 'https://erp.example.invalid/modules/' + module },
    params: { module },
  });
  loaderSession = { staffId: 7, role: 'admin', permissions: ['*'] };
  routeParams = {module:'mikrotik'};
  useRealLanguage=false; language='en';
  routeData = await load('mikrotik');
  const existingInventory={id:4,name:'Existing physical router',host:'router.invalid',port:0,username:'router-agent',
    branch_id:1,pop_id:10,is_active:1,telemetry_router_id:2,telemetry_online:0};
  routeData.routers=[existingInventory];
  const initialHtml = renderInLanguage(React.createElement(exported.default),'en');
  const settingsDialog=initialHtml.match(/<dialog[^>]*class="nm-router-dialog"[\s\S]*?<\/dialog>/)?.[0];
  assert.ok(settingsDialog,'The real settings modal is rendered');
  assert.ok(settingsDialog.indexOf('Server &amp; Location')<settingsDialog.indexOf('Primary Connection &amp; Protocol'));
  assert.ok(settingsDialog.indexOf('Primary Connection &amp; Protocol')<settingsDialog.indexOf('Primary &amp; failover connections'));
  assert.ok(settingsDialog.indexOf('Primary &amp; failover connections')<settingsDialog.indexOf('Auto-discovery &amp; connected devices'));
  const portInput=settingsDialog.match(/<input\b(?=[^>]*\bname="port")[^>]*>/)?.[0];
  assert.ok(portInput,'Actual custom port input is rendered');
  assert.match(portInput,/\btype="number"/);
  assert.match(portInput,/\bmin="1"/);
  assert.match(portInput,/\bmax="65535"/);
  assert.match(portInput,/\bvalue=""/,"New registrations require an operator-supplied port");
  assert.match(settingsDialog,/class="nm-dialog-footer"/);
  assert.match(settingsDialog,/form="nm-direct-router-form"/);
  assert.doesNotMatch(settingsDialog,/Generate Router Script|#https-router-setup|Router Telemetry Setup|Webhook|Link Exact Router/);
  assert.doesNotMatch(settingsDialog,/OLT detected: [0-9]+|ONU count: [0-9]+/,'No synthetic device counts');
  assert.ok(initialHtml.includes('Existing physical router') && initialHtml.includes('No heartbeat'));
  assert.doesNotMatch(initialHtml,/data-registration-type="standalone-https"|Edit registration/);
  for(const key of ["ping","graph","monitoring","discovery"])assert.ok(initialHtml.includes('name="collect_'+key+'"'));
  const {RouterCollectionSettings}=loadLocalTypescript('app/components/RouterCollectionSettings.tsx');
  for(const kind of ['inventory','telemetry']){
    const html=renderToStaticMarkup(React.createElement(RouterCollectionSettings,{id:2,kind,name:'Router',canManage:true}));
    assert.doesNotMatch(html,/href="[^"]*telemetry/);
  }
  const {navGroups,networkSections,networkEngineSettings,mikrotikDestinations}=loadLocalTypescript('app/lib/ui-navigation.ts');
  const network=navGroups[0].items.find(item=>item.to==='/network');
  assert.equal(network.label,'Network');
  assert.deepEqual(Array.from(networkSections,section=>section.label),['Graphs','Ping','Monitoring','FTTH GIS Map','All Devices']);
  // The new Optical Distribution catalog entry is feature-gated by the root loader.
  // Preserve all legacy destinations and require exactly one new GIS child.
  assert.deepEqual(Array.from(networkSections,section=>section.items.length),[3,1,3,4,7]);
  assert.equal(network.children.length,18);
  assert.equal(new Set(network.children.map(item=>item.to)).size,18);
  const opticalLinks=networkSections[3].items.filter(item=>item.to==='/network/optical-distribution');
  assert.equal(opticalLinks.length,1,'GIS must expose exactly one feature-gated Optical Distribution destination');
  assert.equal(opticalLinks[0].key,'nav0.4.optical-distribution');
  const vpnNodeLinks=networkSections[4].items.filter(item=>item.key==='network.vpn-nodes'||item.to==='/network/vpn-nodes');
  assert.equal(vpnNodeLinks.length,1,'All Devices must expose exactly one VPN Nodes destination');
  assert.equal(vpnNodeLinks[0].key,'network.vpn-nodes');
  assert.equal(vpnNodeLinks[0].to,'/network/vpn-nodes');
  assert.deepEqual(Array.from(networkEngineSettings,item=>item.label),['Collector','Vendor MIB']);
  assert.ok(networkEngineSettings.every(engine=>navGroups[0].items.find(item=>item.label==='Settings').children.some(item=>item.to===engine.to)));
  assert.ok(!navGroups.some(group=>group.items.some(item=>item.label==='Monitoring')),'Customer Monitoring must not create a global sidebar group');
  assert.ok(!network.children.some(item=>item.to==='/network/accounting'),'Do not inject customer Usage & Sessions into the global Network menu');
  assert.ok(!network.children.some(item=>item.to==='/network/packet-loss/targets'));
  assert.equal(mikrotikDestinations.length,4);
  assert.ok(!JSON.stringify(network).includes('/modules/mikrotik/telemetry/setup'));
  const shell=fs.readFileSync('app/root.tsx','utf8');
  assert.ok(!shell.includes('mikrotik-workspace-tabs'));
  assert.match(shell,/\n    \[aiCommandVisible,opticalVisible,opticalSettingsAvailable,btrcTrafficVisible,oltMonitorVisible\],[\s\S]*?\n  \]=await Promise\.all\(\[/,'Keep the independent Optical decision in the parallel authorization group');
  assert.match(shell,/import\("\.\/lib\/optical\/optical-identity\.server"\)\.then\(m=>m\.opticalMenuVisible\(env,session\)\)\.catch\(\(\)=>false\),/,'Optical authorization failure is still a deny');
  assert.match(shell,/if\(!opticalVisible\)hiddenEnterpriseRoutes\.add\("\/network\/optical-distribution"\)/,'Optical menu fails closed when disabled or authorization cannot be established');
  assert.ok(!shell.includes('<details className="j-monitor-menu"'),'Network destinations live in the vertical sidebar');
  assert.match(shell,/data-menu-key=\{item\.label\}/,'The original Network appearance identity remains stable');
  assert.ok(shell.includes('<StaffAccountMenu')&&shell.includes('className="j-language-tabs"'));
  // The compact header keeps both links, adding the ticket count (or its
  // localized unavailable state) to the accessible name of the support pill.
  assert.match(shell,/data-header-shortcut="support"\s+aria-label=\{t\("Open tickets"\)\+" "\+\(stats\?\.openTickets==null\?t\("Unavailable"\):headerBadgeText\(stats.openTickets\)\)\}/);
  assert.match(shell,/item.id==="tickets"\?showSupportShortcut:/);
  assert.match(shell,/item.id!=="tickets"\|\|showSupportShortcut/);
  assert.match(shell,/menuVisible\("\/billing\/list"\) && <NavLink[^\n]*to="\/billing\/list\?payment_status=due" aria-label=\{t\("Unpaid invoices"\)\}/);
  const labelsEn=loadLocalTypescript("app/locales/en.ts").en;
  const labelsBn=loadLocalTypescript("app/locales/bn.ts").bn;
  for(const [key,text] of [["Open tickets","খোলা সাপোর্ট টিকিট"],["Unpaid invoices","অপরিশোধিত ইনভয়েস"]]){
    assert.equal(labelsEn[key],key);
    assert.equal(labelsBn[key],text);
  }
  // The owner moved dashboard actions into a four-action receipt. Keep the
  // Network destination in the permission-filtered mobile dock, and ensure
  // Router Online uses its existing MikroTik route rather than a duplicate
  // customer-monitoring shortcut. The real browser suite checks visibility,
  // action order and targets across permissions, themes and screen widths.
  const {defaultTopMenu,topMenuItems}=loadLocalTypescript('app/lib/dashboard-layout.ts');
  assert.deepEqual(Array.from(defaultTopMenu),['routers','newClient','receive','tickets']);
  assert.equal(topMenuItems.find(item=>item.id==='routers').to,'/modules/mikrotik');
  assert.match(shell,/\{path:"\/network",name:"Network",icon:[^,]+,permission:"network\.view"\}/,'Network remains a mobile destination');
  assert.match(shell,/staffDock\.filter\(\(\{path,permission\}\)=>hardwareVisible\(path\)/,'Network uses the projected hardware permissions');
  assert.match(shell,/item\.to!==clientMonitoringLink\.to&&hardwareVisible\(item\.to\)/,'Dashboard quick actions exclude the monitoring shortcut and retain route permissions');
  assert.match(shell,/data-header-shortcut=\{item\.id\}/);
  const telemetry=loadLocalTypescript('app/routes/modules-mikrotik-telemetry.tsx');
  for(const section of ['setup','live']){
    routeData=telemetry.loader({params:{section}});
    const html=renderToStaticMarkup(React.createElement(telemetry.default));
    assert.equal(html.includes('id="mikrotik-agent-setup"'),section==='setup');
    assert.equal(html.includes('id="mikrotik-operations"'),section==='live');
    assert.ok(!html.includes('id="olt-topology-details"'));
    assert.ok(!html.includes('Registered OLT Topology'));
  }
  assert.throws(()=>telemetry.loader({params:{section:'unknown'}}),error=>error.status===404);
  const normal = await load('olts');
  assert.equal(normal.loadError, false);
  assert.equal(normal.devices.length, 1);
  assert.equal(normal.devices[0].device_type, 'olt');
  assert.equal(normal.manageTypes.length, 1);
  const missingDevice = await load('olts', ['devices']);
  assert.equal(missingDevice.loadError, true);
  assert.equal(missingDevice.devices.length, 0);
  assert.equal(missingDevice.manageTypes.length, 0);
  const thrownPrepare = await load('olts', ['devices-prepare']);
  assert.equal(thrownPrepare.loadError, true);
  assert.equal(thrownPrepare.manageTypes.length, 0);
  const missingBranch = await load('olts', ['branches']);
  assert.equal(missingBranch.loadError, true);
  assert.equal(missingBranch.devices.length, 1, 'Authorized rows remain visible if the device read succeeded');
  assert.equal(missingBranch.manageTypes.length, 0, 'Branch scope failure must block writes');
  const missingPop = await load('switches', ['pops-prepare']);
  assert.equal(missingPop.loadError, true);
  assert.equal(missingPop.devices.length, 1);
  assert.equal(missingPop.devices[0].device_type, 'switch');
  assert.equal(missingPop.manageTypes.length, 0);
  const mikrotik = await load('mikrotik', ['branches']);
  assert.equal(mikrotik.routerLoadError, true);
  assert.equal(mikrotik.canManage, false);
  const missingRouter = await load('mikrotik', ['routers-prepare']);
  assert.equal(missingRouter.routerLoadError, true);
  assert.equal(missingRouter.canManage, false);
  routeParams = { module: 'mikrotik' };
  routeData = missingRouter;
  useRealLanguage = false; language = 'en';
  const routerHtml = renderToStaticMarkup(React.createElement(exported.default));
  assert.match(routerHtml, /Router inventory unavailable/,
    'A failed router read must not report that zero routers are registered');
  assert.doesNotMatch(routerHtml, /Active Routers \(0\)|No routers registered|Total PPPoE/,
    'A failed router read must not show a fabricated zero count');
  assert.doesNotMatch(routerHtml, /Add \/ Update Router · Test & Save/,
    'A failed router read must disable router creation');


  loaderSession = { staffId: 19, role: 'staff', permissions: ['network.switch.view'] };
  const scoped = await load('switches');
  assert.equal(scoped.loadError, false);
  assert.equal(scoped.devices.length, 1);
  assert.equal(scoped.devices[0].device_type, 'switch');
  assert.equal(scoped.allowedTypes.length, 1);
  assert.equal(scoped.manageTypes.length, 0);
  await assert.rejects(load('olts'),error=>error instanceof Response&&error.status===403,'Denied OLT access must fail closed before inventory is loaded');

  loaderSession = null;
  await assert.rejects(load('olts'), error => error instanceof Response && error.status === 401,
    'Unauthenticated visitors must never receive a device inventory fallback');
  routeParams = { module: 'olts' };
  routeData = { ...missingDevice, allowedTypes: ['olt'] };
  useRealLanguage = false; language = 'en';
  const html = renderToStaticMarkup(React.createElement(exported.default));
  assert.match(html, /role="alert"/);
  assert.match(html, /temporarily unavailable/);
  assert.match(html, /\(unavailable\)/);
  assert.doesNotMatch(html, /Save Device/);
  assert.doesNotMatch(html, /Delete \(Archive\)/);
}
async function verifySwitchDetailsSession() {
  const switchExports={};let actor=null,outage=false,authCalls=[],queries=[];
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/routes/network-switch-details.tsx','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}
  }).outputText,{
    exports:switchExports,Response,Date,require(specifier){
      if(specifier==='../lib/olt-network-health.server')return {readHardwareHealth:async(_env,session)=>({devices:session.staffId===19?[{kind:'switch',legacyId:77,polling:true}]:[]})};
      if(['../lib/use-network-label','../lib/use-ui-language'].includes(specifier))return {};
      if(specifier==='react/jsx-runtime'||specifier==='react-router'||specifier==='../components/UiText')return {};
      if(specifier==='../lib/auth.server')return {getStaffSession:async(_env,_request,touch,options)=>{
        authCalls.push([touch,options?.throwOnError]);
        if(outage){if(options?.throwOnError)throw Error('private fixture failure');return null;}
        return actor;
      },hasPermission:(session,permission)=>session.permissions.includes(permission)};
      throw Error('Unexpected switch detail import: '+specifier);
    }
  });
  const DB={prepare(sql){queries.push(sql);return {bind(...args){return {first:async()=>{
    assert.match(sql,/network_devices/);assert.deepEqual(args,[77,77]);return actor.staffId===19?{id:77}:null;
  },all:async()=>{assert.match(sql,/switch_snmp_ports_latest/);assert.deepEqual(args,[77]);return {results:[]};}};}};}};
  const request=new Request('https://erp.test/network/switch/77');
  const load=(switchId='77')=>switchExports.loader({context:{cloudflare:{env:{DB}}},params:{switchId},request});
  const status=n=>error=>error instanceof Response&&error.status===n;
  outage=true;actor={role:'staff',staffId:19,permissions:['network.switch.view']};
  await assert.rejects(load(),error=>status(503)(error)&&error.headers.get('Cache-Control')==='private, no-store'&&!error.headers.has('Location'));
  assert.deepEqual(authCalls,[[false,true]]);assert.equal(queries.length,0);
  outage=false;actor=null;await assert.rejects(load(),status(401));
  actor={role:'staff',staffId:19,permissions:[]};await assert.rejects(load(),status(403));
  actor.permissions=['network.switch.view'];await assert.rejects(load('invalid'),status(400));assert.equal(queries.length,0);
  actor.staffId=20;await assert.rejects(load(),status(404));assert.equal(queries.length,0);
  actor.staffId=19;const data=await load();assert.equal(data.device.id,77);assert.equal(data.ports.length,0);assert.equal(queries.length,2);
  actor={role:'admin',staffId:19,permissions:[]};assert.equal((await load()).device.id,77);assert.equal(queries.length,4);
  console.log('PASS switch detail session outage: retryable 503, real expiry 401, RBAC 403, invalid ID 400, out-of-scope 404, authorized reads.');
}


async function verifyGlobalNetworkNavigation() {
  const catalog=loadLocalTypescript('app/lib/ui-catalog.ts');
  const {defaultMenu,defaultUi,routeKey,label,capability}=catalog;
  const flatten=items=>Array.from(items).flatMap(item=>[item,...flatten(item.children)]);
  const allNodes=flatten(defaultMenu());
  const node=key=>allNodes.find(item=>item.key===key);
  const network=node('nav0.4');
  assert.equal(network.routeKey,null);
  assert.ok(network.children.every(section=>section.routeKey===null && section.children.every(link=>link.routeKey && !link.children.length)));
  const routes=allNodes.map(item=>item.routeKey).filter(Boolean);
  assert.equal(new Set(routes).size,routes.length,'Each default sidebar destination appears once');
  // Owner-requested regrouping preserves published names, identities and access.
  const prior=(suffix,name,children=[])=>({...node('nav0.4.'+suffix),label:label(name),children});
  const builtIn={...network,routeKey:'network',children:[
    prior('0','Network Diagram'),prior('1','Network Traffic Analytics',[prior('1.0','Traffic Graph')]),
    prior('2','IP Management'),prior('3','Online Clients Monitoring'),
    prior('4','MikroTik',[{...prior('4.2','Live Telemetry & Ping'),key:'nav0.4.4.1',routeKey:routeKey('/modules/mikrotik/telemetry/live')},prior('4.2','Packet Loss History')]),
    prior('5','OLT Management',[prior('5.0','Enterprise NMS & FTTH'),prior('5.1','OLT Dashboard'),
      prior('5.2','OLT Optical Monitoring'),prior('5.3','OLT Router Auto Discovery',[prior('5.3.0','Router Topology')]),
      prior('5.5','PON / Splitter / ONU Topology'),prior('5.7','OLT & Switch')]),
    prior('6','Switch Management')
  ]};
  assert.equal(builtIn.key,'nav0.4');
  assert.equal(allNodes.find(item=>item.routeKey==='branches').key,'nav0.5','Other main-menu identities must not move');
  const stableRoutes={
    'nav0.4.0':'/network','nav0.4.1':'/network/traffic-analytics','nav0.4.2':'/network/ip-management',
    'nav0.4.3':'/network/online-clients','nav0.4.4':'/modules/mikrotik','nav0.4.5':'/modules/olts','nav0.4.6':'/modules/switches',
    'nav0.4.4.0':'/modules/mikrotik','nav0.4.4.1':'/modules/mikrotik/telemetry/live','nav0.4.4.2':'/network/packet-loss',
    'nav0.4.1.0':'/network/traffic-graphs','nav0.4.5.0':'/network/nms','nav0.4.5.1':'/network/olt-dashboard',
    'nav0.4.5.2':'/network/olt-snmp-monitoring','nav0.4.5.3':'/network/olt-router-discovery',
    'nav0.4.5.4':'/modules/olts','nav0.4.5.5':'/network#olt-topology-details','nav0.4.5.6':'/modules/network',
    'nav0.4.6.0':'/modules/switches','nav0.4.6.1':'/modules/network',
  };
  for(const [key,to] of Object.entries(stableRoutes)){
    // Phase 2 places GIS/topology in its dedicated workspace while retaining
    // the old bookmark in the catalog and its original permission identity.
    const canonical=to==='/modules/network'?routeKey('/network/olt-router-discovery'):to==='/network#olt-topology-details'?routeKey('/network/ftth-gis'):routeKey(to);
    assert.ok(catalog.destinations[routeKey(to)],to+' remains a recognized bookmark');
    assert.ok(catalog.destinations[canonical],to+' remains reachable');
    assert.equal(routes.includes(canonical),to!=='/modules/mikrotik/telemetry/live',to+' default Network placement');
    assert.ok(catalog.defaultMenuAliases[canonical].includes(key),key+' retains its destination permission');
  }
  assert.ok(catalog.destinations[routeKey('/modules/mikrotik/telemetry/setup#mikrotik-agent-setup')],'Existing setup bookmarks remain in the catalog');

  const settings={};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/lib/ui-settings.server.ts','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText,{
    exports:settings,
    require(specifier){
      if(specifier==='./studio-dependencies.server')return loadLocalTypescript('app/lib/studio-dependencies.server.ts');
      if(specifier==='./customer-entry-storage')return loadLocalTypescript('app/lib/customer-entry-storage.ts');
      if(specifier==='./sidebar-menu')return loadLocalTypescript('app/lib/sidebar-menu.ts');
       if(specifier==='./owner-settings-menu')return loadLocalTypescript('app/lib/owner-settings-menu.ts');
      if(specifier==='./sidebar-store.server')return new Proxy({},{get:()=>unexpected});
      if(specifier==='./ui-catalog')return catalog;
      if(specifier==='./ui-navigation')return loadLocalTypescript('app/lib/ui-navigation.ts');
      if(specifier==='./inventory-navigation')return loadLocalTypescript('app/lib/inventory-navigation.ts');
      if(specifier==='./auth.server')return {hasPermission:(session,permission)=>session.permissions.includes('*')||session.permissions.includes(permission)};
      if(specifier==='./ui-contract')return {validateUi:unexpected};
      if(specifier==='./bill-receive-design')return loadLocalTypescript('app/lib/bill-receive-design.ts');
      // This fixture tests Network navigation. Model a hidden Client Status field
      // at the list-policy boundary; test-sidebar-menu covers the real SQL/grant path.
      if(specifier==='./list-layout.server')return {
        readListLayout:async(_db,list)=>{assert.equal(list,'clients');return {items:[{id:'c22',enabled:false}]};},
        listActionGranted:unexpected,
      };
      if(specifier==='./ui-table.server')return {
        tableSettings:async(_db,list)=>{assert.equal(list,'clients');return null;},
        mergeTable:async(_db,list,layout,table)=>{assert.equal(list,'clients');assert.equal(table,null);return layout;},
      };
      throw new Error('Unexpected UI projection import: '+specifier);
    },
  });
  // Use the real Worker permission resolver, including graph-category delegation.
  const workerSource=fs.readFileSync('workers/app.ts','utf8');
  const permissionStart=workerSource.indexOf('function requiredPermission(');
  const permissionEnd=workerSource.indexOf('\ntype InvoiceNoticeRow',permissionStart);
  assert.ok(permissionStart>=0&&permissionEnd>permissionStart);
  const workerPermissions={};
  vm.runInNewContext(ts.transpileModule(workerSource.slice(permissionStart,permissionEnd)+'\nexport {requiredPermission};',{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText,{exports:workerPermissions});
  const configFor=items=>({...defaultUi(),navigation:{...defaultUi().navigation,items}});
  const staff=permissions=>({staffId:19,role:'staff',permissions});
  const project=async(config,actor={staffId:1,role:'admin',permissions:['*']},managed=[],controls={})=>{
    const before=JSON.stringify(config);
    const db={prepare(sql){assert.match(sql,/^SELECT p\.permission_key FROM erp_ui_capabilities /);return {all:async()=>({results:managed.map(permission_key=>({permission_key}))})};}};
    const result=await settings.staffProjection(db,actor,{revision:1,config},workerPermissions.requiredPermission,controls);
    assert.equal(JSON.stringify(config),before,'Projection must never mutate the saved layout');
    return result.navigation.items;
  };
  const legacyLabels=['Network Diagram','Network Traffic Analytics','IP Management','Online Clients Monitoring','MikroTik','OLT Management','Switch Management'];
  const legacy=(order=[0,2,4,5,6,1,3])=>({
    ...structuredClone(builtIn),label:label('Network'),children:order.map(index=>({
      ...structuredClone(builtIn.children.find(item=>item.key==='nav0.4.'+index)),label:label(legacyLabels[index]),
    })),
  });
  const childKeys=group=>Array.from(group.children,item=>item.key);
  const uniqueChildren=group=>group.children.filter(child=>child.routeKey!==group.routeKey);
  const expectedKeys=group=>Array.from(uniqueChildren(group),child=>child.key);
  const graphKey='nav0.4.1.0';
  const hasRoute=(items,route)=>flatten(items).some(item=>item.routeKey===routeKey(route));
  const item=(key,to,visible=true)=>({key,routeKey:routeKey(to),visible,label:label('Saved shortcut'),icon:'link',children:[]});
  for(const config of [configFor([]),configFor(defaultMenu())]){
    const fiberLocked=await project(config,undefined,[],{'menu.nav0.4.5':'locked'});
    assert.ok(!hasRoute(fiberLocked,'/network/olt-router-discovery')&&!hasRoute(fiberLocked,'/network/router-topology'));
    assert.ok(hasRoute(fiberLocked,'/modules/switches'));
    const pingLocked=await project(config,undefined,[],{'menu.nav0.4.4.3':'locked'});
    assert.ok(!hasRoute(pingLocked,'/network/packet-loss')&&hasRoute(pingLocked,'/modules/mikrotik'));
  }
  for(const order of [[0,2,4,5,6,1,3],[0,1,2,3,4,5,6]]){
    const original=legacy(order),shownTree=await project(configFor([original])),[shown]=shownTree;
    assert.equal(shown.label.en,'Network');
    assert.equal(shown.label.bn,label('Network').bn);
    assert.deepEqual(childKeys(shown),Array.from(network.children,section=>section.key),'Exactly five operating workspaces');
    for(const saved of uniqueChildren(original))assert.equal(JSON.stringify(flatten(shownTree).find(child=>child.key===saved.key).label),JSON.stringify(saved.label));
    assert.ok(!hasRoute([shown],'/network/accounting'),'Published layouts do not gain a Usage & Sessions link');
  }
  const withExtra=legacy();
  withExtra.children.splice(2,0,item('saved-extra','/my-profile'));
  const [withExtraShown]=await project(configFor([withExtra]));
  assert.ok(flatten([withExtraShown]).some(n=>n.key==='saved-extra'&&n.routeKey==='my-profile'),'Custom children remain available inside the workspace');
  for(const customize of [
    group=>{group.label=label('Our operations');},
    group=>{group.children.reverse();},
    group=>{group.children[0].label=label('Our topology');},
  ]){
    const original=legacy();customize(original);
    const [shown]=await project(configFor([original]));
    assert.deepEqual(childKeys(shown),Array.from(network.children,section=>section.key),'The requested workspace structure applies to customized menu order');
    assert.equal(JSON.stringify(shown.label),JSON.stringify(original.label));
  }
  const unfamiliar=legacy();unfamiliar.key='saved-network';
  const [unfamiliarShown]=await project(configFor([unfamiliar]));
  assert.equal(unfamiliarShown.label.en,'Network');
  assert.equal(unfamiliarShown.key,'saved-network','A customized root retains its identity');
  assert.deepEqual(childKeys(unfamiliarShown),Array.from(network.children,section=>section.key));

  assert.equal((await project(configFor([legacy()]),staff(['network.view']),[capability('menu','nav0.4')])).length,0);
  const hiddenGroup=legacy();hiddenGroup.visible=false;
  const hiddenProjection=await project(configFor([hiddenGroup]));assert.equal(hiddenProjection.length,0,JSON.stringify(hiddenProjection));

  for(const permissions of [[],['network.view'],['network.olt.manage'],['customers.view'],['network.mikrotik.view'],['network.olt.view'],['network.switch.view'],['*']]){
    loaderSession=staff(permissions);
    let routeAllowed=false;
    try{await graphExports.loader({context:{cloudflare:{env:{}}},request:new Request('https://erp.test/network/traffic-graphs')});routeAllowed=true;}
    catch(error){assert.equal(error.status,403);}
    const menu=await project(configFor(defaultMenu()),loaderSession);
    assert.equal(hasRoute(menu,'/network/traffic-graphs'),routeAllowed,'Published graph visibility must match the actual loader: '+permissions.join(','));
  }
  const hiddenGraph=structuredClone(builtIn);
  flatten([hiddenGraph]).find(node=>node.key===graphKey).visible=false;
  assert.ok(!hasRoute(await project(configFor([hiddenGraph]),staff(['network.olt.view'])),'/network/traffic-graphs'));
  assert.ok(!hasRoute(await project(configFor([builtIn]),staff(['network.olt.view']),[capability('menu',graphKey)]),'/network/traffic-graphs'));
  const PublishedMenu=loadLocalTypescript('app/components/PublishedUi.tsx').PublishedMenu;
  const html=renderToStaticMarkup(React.createElement(require('react-router').MemoryRouter,null,
    React.createElement(PublishedMenu,{items:await project(configFor([legacy()])),lang:'en'})));
  assert.ok(html.includes('data-menu-key="nav0.4"')&&html.includes('Network'));
  assert.ok(!html.includes('href="/network/accounting"'));
  assert.ok(!html.includes('href="/modules/mikrotik/telemetry/setup"'));
  console.log('PASS global Network navigation: five workspaces, preserved destination identities and labels, custom entries, hidden entries, graph permissions, immutable published config and actual published-menu SSR.');
}

verifyNetworkInventoryLoaderFailures().then(async () => {
  console.log('PASS OLT/Switch loader: normal, missing devices, synchronous prepare failure, Branch/POP failures, MikroTik read-only fallback, RBAC, 401 and unavailable SSR.');
  await verifySwitchDetailsSession();
  await verifyGlobalNetworkNavigation();
  await verifyInstallerCredentialLifecycle();
  await verifyInstallerSnmpChoiceLifecycle();
  await verifyRouterCardRefresh();
  await verifyRouterWorkspaceHeaderRefresh();
  await verifyInventoryGenerationNavigation();
  verifyAllDevicesInventoryViews();
}).catch(error => { console.error(error); process.exitCode = 1; });

 // The exact-ID API edit is separate from the old metadata / add registration path.
 assert.match(source,/name="op" value=\{dialogRouter\?"edit-api-ssl":"save-test"\}/);
 assert.match(source,/name="password" type="password" autoComplete="new-password"/);
 assert.match(source,/<InventoryDeviceForm key=.*?family=\{deviceType\} id=\{selected\?\.id\?\?null\}/);
 const workerSource=fs.readFileSync('workers/app.ts','utf8');
 const routerEdit=workerSource.slice(workerSource.indexOf('if(op==="edit-api-ssl")'),workerSource.indexOf('if(op==="archive"||op==="restore"||op==="deactivate"||op==="activate")'));
 assert.match(routerEdit,/networkIsAdmin\(session\)/);
 assert.match(routerEdit,/networkBranchPopAllowed/);
 assert.match(routerEdit,/original\.serial!==verified\.serial/);
 assert.match(routerEdit,/password_ciphertext IS \?/);
 assert.doesNotMatch(routerEdit,/INSERT INTO erp_mikrotik_routers|UPDATE mikrotik_router_agent_tokens|UPDATE customers|UPDATE invoices/);
 console.log('PASS: exact-ID API-SSL edit, matching hardware identity gate and connection settings links');
