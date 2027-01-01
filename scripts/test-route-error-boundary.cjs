// Render the actual shared ErrorBoundary. Route context is isolated and no
// loader, session, database or network operation is called by this UI test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

let routeError;
let routeLanguage="en";
const errorTranslations=require("../app/locales/bn.ts").bn;
let apiCalls = 0;
const unexpected = () => { apiCalls++; throw new Error('Error presentation must not invoke a server API'); };
// Only the root/shell fixtures may resolve SMS. These tests must never
// expose credentials or send a message. Keep unrelated import guards strict.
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
  isSmsModuleEnabled: async () => false,
  smsGatewayConfigured: async () => false,
  smsGatewayEnabled: async () => false,
  setSmsGatewayEnabled: unexpected,
  updateSmsGatewayCredentials: unexpected,
  revealSmsGatewayCredentials: unexpected,
  saveSmsGatewayCredentials: unexpected,
  renderSmsTemplate: unexpected,
  sendSmsViaVault: unexpected,
  sendSms: unexpected,
  getSmsConfig: unexpected,
});
// These root fixtures cover installations before the Studio migration.
const studioImports = {
  // These fixtures render without a RouterProvider. The loading lifecycle has its own route tests.
  './components/GlobalLoadingProvider': { GlobalLoadingProvider: ({children})=>children, GlobalRouteSkeleton: ()=>null },
  './components/GlobalDatePicker': { GlobalDatePicker: () => null }, // Closed picker has no server markup.
  './lib/ui-fields.server': require('../app/lib/ui-fields.server.ts'),
  './lib/presentation-cache.server':{readShellAppearanceSnapshot:unexpected},
  './services/zeroCodeEngine.server': new Proxy({}, { get: () => unexpected }),
  './components/StudioTable': { StudioGridContext: React.createContext(null) },
  './components/StudioWorkspace': { StudioWorkspace: unexpected },
  './components/MasterSettingsWorkspace': { MasterSettingsWorkspace: unexpected, isMasterSettingsLocation: unexpected },
  './components/SettingsWorkspaceNav': { settingsPath: unexpected },
  './lib/master-settings-menu': { masterSettingsNavigation: unexpected },
  './lib/master-settings-groups': require('../app/lib/master-settings-groups.ts'),
  './lib/inventory-public-path': require('../app/lib/inventory-public-path.ts'),
  './lib/inventory-navigation': require('../app/lib/inventory-navigation.ts'),
  './lib/access-levels': require('./fixtures/cascade-route-fixture.cjs').accessLevels,
  './lib/module-access.server': require('./fixtures/cascade-route-fixture.cjs').moduleAccess,
  './lib/cascade.server': {cascade:require('./fixtures/cascade-route-fixture.cjs').fixtureCascade},
};
const isSmsFixtureImport = name => ['./lib/sms','../lib/sms','~/lib/sms'].includes(name);
const output = ts.transpileModule(fs.readFileSync(path.resolve('app/root.tsx'), 'utf8'), {
  fileName: 'root.tsx',
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const appearanceLibrary = {}, appearanceShell = {};
const transpileFixture = file => ts.transpileModule(fs.readFileSync(file,'utf8'), {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
}).outputText;
const studioNavigation={};
vm.runInNewContext(transpileFixture("app/components/StudioWorkspace.tsx"), {
  exports:studioNavigation, URLSearchParams,
  require(name){if(name==="react"||name==="react/jsx-runtime")return require(name);if(name==="react-router")return {useLocation:unexpected};throw Error("Unexpected Studio navigation dependency "+name);}
});
studioImports["./components/StudioWorkspace"]={...studioNavigation,StudioWorkspace:unexpected};
// Use the genuine static icon paths for the new sidebar component, while
// retaining strict dependency and API-call guards in all three root contexts.
// Render the genuine license component and activation discriminator in every
// root fixture. The closed overlay has no server markup, and any accidental
// request during SSR must still fail the existing no-network guard.
const licenseClient={};
vm.runInNewContext(transpileFixture('app/lib/joslink-license-client.ts'),{exports:licenseClient});
const licenseModal={};
vm.runInNewContext(transpileFixture('app/components/JoslinkLicenseModal.tsx'),{
  exports:licenseModal,fetch:unexpected,
  require(name){
    if(name==='react'||name==='react/jsx-runtime')return require(name);
    if(name==='react-router')return {useFetchers:()=>[]};
    if(name==='../lib/joslink-license-client')return licenseClient;
    if(name==='../lib/use-ui-language')return {useUiLanguage:()=>({language:routeLanguage})};
    throw Error('Unexpected license modal dependency: '+name);
  },
});
studioImports['./components/JoslinkLicenseModal']=licenseModal;
studioImports['./lib/joslink-license-client']=licenseClient;
const referenceDesign = {};
vm.runInNewContext(transpileFixture('app/components/ReferenceDesign.tsx'), {
  exports:referenceDesign,
  require(name) {
    if(name==='react'||name==='react/jsx-runtime')return require(name);
    throw Error('Unexpected reference design dependency: '+name);
  },
});
assert.equal(typeof referenceDesign.referencePaths.network,'string');
studioImports['./components/ReferenceDesign']=referenceDesign;
vm.runInNewContext(transpileFixture('app/lib/erp-appearance.ts'), {exports:appearanceLibrary});
vm.runInNewContext(transpileFixture('app/components/ThemeAppearanceProvider.tsx'), {
  exports:appearanceShell,
  require(name) {
    if(name==='../lib/erp-appearance')return appearanceLibrary;
    if(name==='react'||name==='react/jsx-runtime')return require(name);
    throw Error('Unexpected appearance dependency: '+name);
  },
});
const featureProjection={},featureProvider={};
vm.runInNewContext(transpileFixture('app/lib/feature-config.ts'),{exports:featureProjection});
vm.runInNewContext(transpileFixture('app/components/FeatureFlagProvider.tsx'),{exports:featureProvider,require(name){if(name==='react'||name==='react/jsx-runtime')return require(name);if(name==='../lib/feature-config')return featureProjection;throw Error('Unexpected feature provider dependency: '+name);}});
const exported = {};
// Exercise the real update hook during shell SSR without a browser or network.
// Effects stay deferred until hydration; error presentation must never call it.
const customerUpdates = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/lib/customer-updates.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports: customerUpdates,
  require(name) {
    if (name === 'react') return React;
    if (name === 'react-router') return {
      useNavigation: () => ({ state: 'idle' }),
      useRevalidator: () => ({ state: 'idle', revalidate: unexpected }),
    };
    throw new Error('Unexpected update-hook dependency: ' + name);
  },
});
const autoSyncPolicy = require('../app/lib/staff-auto-sync.ts');
const autoSyncHook = {};
vm.runInNewContext(transpileFixture('app/components/use-staff-list-refresh.ts'), {
  exports: autoSyncHook, console,
  require(name) {
    if(name==='react')return React;
    if(name==='../lib/staff-auto-sync')return autoSyncPolicy;
    if(name==='../lib/customer-updates')return customerUpdates;
    if(name==='../../src/core/eventBus')return require('../src/core/eventBus.ts');
    throw Error('Unexpected sync hook dependency: '+name);
  },
});
const autoSyncShell = {};
vm.runInNewContext(transpileFixture('app/components/GlobalAutoSync.tsx'), {
  exports: autoSyncShell, console, URLSearchParams,
  require(name) {
    if(name==='react'||name==='react/jsx-runtime')return require(name);
    if(name==='react-router')return {
      useLocation:require('react-router').useLocation,
      useFetchers:()=>[],
      useNavigation:()=>({state:'idle'}),
      useRevalidator:()=>({state:'idle',revalidate:unexpected}),
    };
    if(name==='../lib/staff-auto-sync')return autoSyncPolicy;
    if(name==='./use-staff-list-refresh')return autoSyncHook;
    if(name==='../lib/use-ui-language')return {useUiLanguage:()=>({language:routeLanguage})};
    if(name==='../styles/staff-auto-sync.css')return {};
    throw Error('Unexpected auto sync dependency: '+name);
  },
});
studioImports['./components/GlobalAutoSync']=autoSyncShell;
vm.runInNewContext(output, {
  exports: exported,
  require(specifier) {
    if(specifier==='./lib/dashboard-layout')return require('../app/lib/dashboard-layout.ts');
    if(specifier==='../src/config/sidebarMenuConfig')return {btrcReportItems:[]};
    if(specifier==='./lib/module-access.server')return {moduleAccess:unexpected};
    if(specifier==='./lib/hardware-permissions')return require('../app/lib/hardware-permissions.ts');
    if (Object.hasOwn(studioImports,specifier)) return studioImports[specifier];
    if (isSmsFixtureImport(specifier)) return smsFixture;
    if(specifier==='./lib/use-ui-language')return {useUiLanguage:()=>({language:routeLanguage,t:(value)=>routeLanguage==='bn'?(errorTranslations[value]??value):value})};
    if (specifier === 'react' || specifier === 'react/jsx-runtime') return require(specifier);
    if (specifier === 'react-router') return {
      useRouteError: () => routeError,
      isRouteErrorResponse: value => value != null && typeof value.status === 'number' && typeof value.statusText === 'string' && typeof value.internal === 'boolean' && 'data' in value,
    };
    if (['./lib/enterprise-controls.server','./lib/language-preference','./lib/use-ui-language','./lib/ui-settings.server','./lib/ui-contract','./lib/ui-catalog','./lib/sidebar-menu','./components/PublishedUi','./lib/ui-navigation','./components/ErpAppearance','./lib/erp-appearance','./components/StaffAccountMenu','./components/PageHelp','./components/SupportLauncher','./components/CustomerSearch','./components/SidebarSearch','./components/NetworkManagementNav','./lib/hrm-staff-document-access.server','./lib/software-subscription'].includes(specifier)) return new Proxy({}, {get:()=>unexpected});
    if (specifier === './components/FeatureFlagProvider') return featureProvider;
    if (specifier === './components/ThemeAppearanceProvider') return appearanceShell;
    if (specifier === './components/NavigationIntentWarmup') return { NavigationIntentWarmup: unexpected };
    if (specifier === './lib/db') return { getDashboardStats: unexpected };
    if (specifier === './lib/pending-clients.server') return {readPendingClientCount:unexpected};
    if (specifier === './lib/customer-updates') return customerUpdates;
    if (specifier === './lib/auth.server') return { getStaffSession: unexpected, hasPermission: unexpected, sessionVerifyReason: unexpected };
    if (specifier === './lib/customer-branch-scope.server') return { STAFF_CUSTOMER_SCOPE_SQL: 'fixture-scope' };
    // Loader-only imports are resolved by the transpiled root, but the
    // ErrorBoundary must never call them when rendering a route error.
    if (['./lib/master-settings-access.server','./lib/payment-settings-access.server','./lib/payment-tenant-policy.server','./lib/commercial-license-registry.server'].includes(specifier)) return new Proxy({}, {get:()=>unexpected});
    if (specifier === './locales') return { translateText: text => text };
    if (specifier === './lib/ui-language-context') return { UiLanguageContext: React.createContext('bn') };
    if (specifier === './components/SessionLocationGuard' || specifier === './components/StaffErpPageAudit') return { default: unexpected };
    if (specifier.endsWith('.css')) return {};
    throw new Error('Unexpected import: ' + specifier);
  },
  console,
  URL,
  Date,
  Error,
  Response,
  fetch: unexpected,
}, { filename: 'root.error-boundary.cjs' });

const secret = 'private_database_table_or_internal_trace';
const responseError = status => ({ status, statusText: secret, internal: false, data: secret });
for (const [error, title, detail, signIn] of [
  [responseError(401), 'Sign in required', 'Please sign in to continue.', true],
  [responseError(402), 'Commercial license activation required', 'New provisioning was not started.', false],
  [responseError(403), 'Access denied (403)', 'Contact your administrator if you need access.', false],
  [responseError(404), 'Page not found (404)', 'The requested page was not found.', false],
  [responseError(503), 'Service temporarily unavailable (503)', 'temporary outage does not mean your session expired', false],
  [responseError(500), 'Unexpected server error', 'Please try again or contact support.', false],
  [new Error(secret), 'Unexpected server error', 'Please try again or contact support.', false],
  [{ status: 401, message: secret }, 'Unexpected server error', 'Please try again or contact support.', false],
]) {
  routeError = error;
  const html = renderToStaticMarkup(React.createElement(exported.ErrorBoundary));
  assert.ok(html.includes(`<h1>${title}</h1>`), `Wrong title for ${error.status ?? 'Error'}: ${html}`);
  assert.ok(html.includes(detail));
  assert.ok(html.includes('role="alert"'));
  assert.ok(html.includes('href="/"'), 'Every error keeps a safe dashboard destination');
  assert.equal(html.includes('href="/login"'), signIn, 'Only an actual 401 offers sign in');
  assert.equal(html.includes('Retry this page</button>'), error.status === 503,
    'Only a retryable 503 offers manual recovery; no implicit sign out or reload');
  assert.ok(!html.includes(secret), 'Internal error/status text must not appear in the page');
  assert.doesNotMatch(html,/<dialog\b/,'An ordinary error, including unrelated 402, must not render the activation modal');
  assert.equal(apiCalls, 0);
}
// A recognized server 402 marker renders the real activation modal while
// leaving untrusted details and unauthorised payment inputs out of SSR.
routeError={...responseError(402),data:{activation_path:'/joslink-license/activate',internal:secret}};
const activation=renderToStaticMarkup(React.createElement(exported.ErrorBoundary));
assert.match(activation,/<dialog\b[^>]*open/);
assert.match(activation,/JOSLink license activation/);
assert.match(activation,/Activation access requires an authorized ISP administrator/);
assert.doesNotMatch(activation,/name="license_key"|Payment proof|Transaction ID|href="\/login"/);
assert.ok(!activation.includes(secret));
assert.equal(apiCalls,0);
routeLanguage='bn';routeError=responseError(403);
const bnError=renderToStaticMarkup(React.createElement(exported.ErrorBoundary));
assert.match(bnError,/প্রবেশের অনুমতি নেই/);assert.ok(!bnError.includes(secret));assert.equal(apiCalls,0);routeLanguage='en';
console.log('PASS actual shared ErrorBoundary:401 sign-in,403 access denied,404 not found,503 manual retry,500/unknown safe fallback; no internal detail, automatic redirects or server calls.');

// Render the real shell and CustomerSearch. The outlet represents a page-owned
// GET form. The shared staff header and the local filter have distinct scopes.
const link = ({to, children, end, ...props}) => React.createElement('a', {...props, href:to}, children);
const sharedSearch = require("./unified-search-fixture.cjs");
const searchModule = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/components/CustomerSearch.tsx','utf8'), {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
}).outputText, {exports:searchModule,require:name=>name==='react-router'?{Link:link,useNavigate:()=>unexpected}:name==='./UnifiedSearchBar'?sharedSearch:require(name)});
const networkFixtureModule = {exports:{}};
const networkFixture=require("esbuild").buildSync({
  entryPoints:["app/components/NetworkManagementNav.tsx"],bundle:true,platform:"node",format:"cjs",
  packages:"external",jsx:"automatic",loader:{".css":"empty"},write:false
}).outputFiles[0].text;
Function("module","exports","require",networkFixture)(networkFixtureModule,networkFixtureModule.exports,require);
const networkNavModule=networkFixtureModule.exports;
const renderNetwork=(role,permissions,url="/",allowed=()=>true)=>renderToStaticMarkup(
  React.createElement(require("react-router").MemoryRouter,{initialEntries:[url]},
    React.createElement(networkNavModule.NetworkManagementNav,{role,permissions,allowed,lang:"en"})));
const sectionLinks=(role,permissions)=>[...renderNetwork(role,permissions).matchAll(/href="([^"]+)"/g)].map(match=>match[1]);
assert.equal(sectionLinks(null,[]).length,0);
assert.equal(sectionLinks('staff',['billing.view']).length,0);
assert.ok(sectionLinks('staff',['customers.view']).includes('/network/online-clients'));
assert.ok(!sectionLinks('staff',['customers.view']).includes('/network/online-clients?view=network'));
assert.ok(!sectionLinks('staff',['billing.view']).includes('/network/online-clients?view=network'));
const renderNetworkView=search=>renderNetwork("staff",["customers.view"],"/network/online-clients"+search);
const compactNav=renderNetworkView('?view=network&q=sample');
assert.match(compactNav,/href="\/network\/online-clients"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/network\/online-clients"/);
assert.equal((compactNav.match(/aria-current="page"/g)||[]).length,1);
const standardNav=renderNetworkView('?q=sample');
assert.match(standardNav,/href="\/network\/online-clients"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/network\/online-clients"/);
assert.equal((standardNav.match(/aria-current="page"/g)||[]).length,1);

assert.ok(!sectionLinks('staff',['customers.view']).includes('/modules/mikrotik'));
assert.ok(!sectionLinks('staff',['customers.view']).includes('/network/nms'));
const oltSectionLinks=sectionLinks('staff',['network.olt.view']);
assert.ok(oltSectionLinks.includes('/network/olt-dashboard'));
assert.ok(!oltSectionLinks.includes('/network#olt-topology-details'),'The old bookmark remains supported without being a duplicate default menu');
assert.ok(!oltSectionLinks.includes('/network/ftth-gis'),'OLT-only permission cannot link into the NMS-backed GIS API');
assert.ok(sectionLinks('staff',['network.nms.view']).includes('/network/ftth-gis'));
const opticalWorkspace=renderToStaticMarkup(React.createElement(require('react-router').MemoryRouter,{initialEntries:['/network/olt-dashboard']},
  React.createElement(networkNavModule.NetworkWorkspaceNav,{role:'staff',permissions:['network.olt.view'],allowed:()=>true,lang:'en'})));
assert.match(opticalWorkspace,/href="\/network\/olt-dashboard"/);
assert.match(opticalWorkspace,/href="\/network\/olt-snmp-monitoring"/);
assert.doesNotMatch(opticalWorkspace,/href="\/network\/(?:ftth-gis|nms)"/);
const catalogModule={exports:{}};
const fixtureImports = `export * from "./app/lib/ui-catalog";
  export { menuNodes } from "./app/lib/sidebar-menu";
  export { masterSettingsNavigation } from "./app/lib/master-settings-menu";
  export { MasterSettingsWorkspace, isMasterSettingsLocation } from "./app/components/MasterSettingsWorkspace";
  export { settingsPath } from "./app/components/SettingsWorkspaceNav";`;
const shellBundle = require('esbuild').buildSync({stdin:{contents:fixtureImports,resolveDir:process.cwd()},bundle:true,platform:'node',format:'cjs',jsx:'automatic',loader:{'.css':'empty'},packages:'external',write:false}).outputFiles[0].text;
Function('module','exports','require',shellBundle)(catalogModule,catalogModule.exports,name=>name==='react-router'
  ? {...require(name), useRouteLoaderData:()=>shellData} : require(name));
const networkCatalog=catalogModule.exports;
assert.equal(networkCatalog.destinations[networkCatalog.routeKey('/network#olt-topology-details')].path,'/network#olt-topology-details','Existing bookmarked fragment stays in the route catalog');
assert.ok(sectionLinks('admin',['*']).includes('/network/devices'));
assert.equal(sectionLinks('admin',['*']).length,5);
const workspaceMarkup=renderToStaticMarkup(React.createElement(require("react-router").MemoryRouter,{initialEntries:['/network/router-topology']},
  React.createElement(networkNavModule.NetworkWorkspaceNav,{role:'staff',permissions:['network.olt.view'],allowed:()=>true,lang:'en'})));
assert.match(workspaceMarkup,/href="\/network\/router-topology"/);
assert.doesNotMatch(workspaceMarkup,/href="\/modules\/mikrotik"/);
assert.ok(networkNavModule.isNetworkManagementPath('/network/switch/42'));
assert.ok(!networkNavModule.isNetworkManagementPath('/billing/list'));
let shellPath = '/billing/list', shellData;
const localSearch = React.createElement('form', {method:'get',action:'/billing/list','aria-label':'Local billing search'},
  React.createElement('input',{name:'q',defaultValue:'local query'}),React.createElement('button',{type:'submit'},'Search billing'));
const shell = {};
const navigation={};
vm.runInNewContext(transpileFixture('app/lib/ui-navigation.ts'),{
  exports:navigation,
  require(name){
    if(name==='./inventory-navigation.ts')return studioImports['./lib/inventory-navigation'];
    throw new Error('Unexpected UI navigation dependency: '+name);
  },
});
const shellNavigation={...navigation,navGroups:[]};
vm.runInNewContext(output, {exports:shell,console,URL,Date,Response,Request,fetch:unexpected,
  require(name) {
    if(name==='./components/SidebarSearch')return {SidebarSearch:()=>null};
    if(name==='./components/NavigationIntentWarmup')return {NavigationIntentWarmup:()=>null};
    if(name==='./lib/dashboard-layout')return require('../app/lib/dashboard-layout.ts');
    if(name==='../src/config/sidebarMenuConfig')return {btrcReportItems:[]};
    if(name==='./lib/hardware-permissions')return require('../app/lib/hardware-permissions.ts');
    if(['./lib/ui-catalog','./lib/sidebar-menu','./lib/master-settings-menu','./components/MasterSettingsWorkspace','./components/SettingsWorkspaceNav'].includes(name))return networkCatalog;
    if (Object.hasOwn(studioImports,name)) return studioImports[name];
    if (isSmsFixtureImport(name)) return smsFixture;
    if(name==='react'||name==='react/jsx-runtime')return require(name);
    if(name==='react-router')return {useLoaderData:()=>shellData,useLocation:()=>({pathname:shellPath,hash:''}),NavLink:link,Outlet:()=>localSearch};
    if(name==='./components/SupportLauncher')return {SupportLauncher:()=>null};
    if(name==='./components/CustomerSearch')return searchModule;
    if(name==='./components/NetworkManagementNav')return networkNavModule;
    if(name==='./lib/customer-updates')return customerUpdates;
    if(name==='./lib/use-ui-language')return {useUiLanguage:()=>({language:'en',t:value=>value,select:()=>{}})};
    if(name==='./lib/ui-navigation')return shellNavigation;
    if(name==='./components/PublishedUi')return {StaffMenuIcon:()=>null,PublishedRules:()=>null,PageWidgets:()=>null,themeVariables:()=>({})};
    if(name==='./lib/ui-language-context')return {UiLanguageContext:React.createContext('en')};
    if(name==='./components/StaffAccountMenu')return {StaffAccountMenu:()=>null};
    if(name==='./components/ErpAppearance')return {ErpAppearance:()=>null,AppearanceModeToggle:()=>null};
    if(name==='./components/FeatureFlagProvider')return featureProvider;
    if(name==='./components/ThemeAppearanceProvider')return appearanceShell;
    // The staff App reads the actual imported default colors even when no Studio is installed.
    if(name==='./lib/erp-appearance')return appearanceLibrary;
    if(name==='./components/SessionLocationGuard'||name==='./components/StaffErpPageAudit')return {default:()=>null};
    if(name.endsWith('.css')||name.startsWith('./lib/')||name==='./components/PublishedUi'||name==='./locales')return {};
    throw Error('Unexpected shell dependency: '+name);
  },
});
const renderShell=()=>renderToStaticMarkup(React.createElement(require('react-router').MemoryRouter,{initialEntries:[shellPath]},React.createElement(shell.default)));
for(const [role,permissions] of [['admin',[],true],['super_admin',[],true],['staff',['customers.view'],true],['staff',['*'],true],['staff',['billing.view'],false],['staff',['customers.list'],false],[null,[],false]]) {
  shellData={ui:null,brand:null,appearance:null,stats:null,subscription:null,sessionRole:role,sessionPermissions:permissions,assignedRoleNames:[],staffPhotoId:null,staffName:'Fixture'};
  for(const pathname of ['/billing/list','/billing/collections','/customers','/customers/','/network/online-clients','/customers/42','/support','/','/login']) {
    shellPath=pathname;
    const html=renderShell();
    assert.doesNotMatch(html,/--dashboard-custom-(?:cyan|plum):/, "Missing optional publication/appearance keeps the logo default for every staff and public route");
    if(role && pathname !== '/login') {
      const sidebar=html.match(/<nav class="j-nav"[^>]*>[\s\S]*?<\/nav>/)?.[0];
      assert.ok(sidebar,'Expected the staff sidebar on '+pathname);
      assert.doesNotMatch(sidebar,/Jos AI|href="\/jos-ai(?:-logs)?"/i,'JOS AI shortcuts must stay out of the sidebar for '+role);
    }
    const customerForms=Array.from(html.matchAll(/<form\b[^>]*action="\/search"[^>]*>[\s\S]*?<\/form>/g),match=>match[0]);
    assert.equal(customerForms.length,role && pathname!=="/login" ? 1 : 0,"All staff pages expose one global search");
    for(const form of customerForms) {
      assert.match(form,/method="get"/);
      assert.equal((form.match(/name="q"/g)||[]).length,1);
      assert.equal((form.match(/<button[^>]*type="submit"/g)||[]).length,1,'Header retains native GET search/Enter fallback');
    }
    assert.doesNotMatch(html,/data-page-help|data-help-location|href="\/modules\/tutorials"/);
    assert.ok(html.includes(renderToStaticMarkup(localSearch)),'The page-owned local search stays intact');
    assert.doesNotMatch(html,/page-global-launch|page-global-dialog/);
    assert.doesNotMatch(html,/id="joslink-title"/,'Closed license overlay must not interrupt ordinary staff/public navigation');
  }
}
shellPath='/billing/list';
shellNavigation.navGroups=navigation.navGroups;
for(const [permissions,hidden,expected] of [
  [['network.view','customers.view'],false,true],[['network.view','customers.list'],false,true],
  [['network.view'],false,false],[['customers.view'],false,false],[['*'],true,false],
]){
  shellData={...shellData,sessionRole:'staff',sessionPermissions:permissions,hiddenMenuPaths:hidden?['/network/online-clients']:[]};
  const html=renderShell();
  const sidebar=html.match(/<nav class="j-nav"[^>]*>[\s\S]*?<\/nav>/)[0];
  assert.equal((sidebar.match(/href="\/network\/online-clients"/g)||[]).length,Number(expected));
}
shellNavigation.navGroups=[];
// Ubuntu is allowed as a contextual Mobile navigation tab only while the
// approved Collector workspace is active. It must not become a duplicate
// global standalone shortcut or appear for a hidden/unauthorized route.
for(const [role,allowed,hidden,expected] of [
  ['super_admin',true,false,true],
  ['super_admin',true,true,false],
  ['super_admin',false,false,false],
  ['admin',false,false,false],
  ['admin',true,false,false],
]){
  shellData={...shellData,sessionRole:role,sessionPermissions:['*'],collectorOperator:allowed,collectorManager:allowed,showCollectorShortcut:allowed,
    hiddenMenuPaths:hidden?['/network/collector/ubuntu']:[]};
  for(const pathname of ['/network/collector/ubuntu','/billing/list']){
    shellPath=pathname;
    const html=renderShell();
    const dock=html.match(/<nav class="jbd-bottom-nav j-staff-dock"[^>]*>[\s\S]*?<\/nav>/)?.[0];
    assert.ok(dock,'Mobile navigation remains present for signed-in staff');
    const count=(dock.match(/href="\/network\/collector\/ubuntu"/g)||[]).length;
    assert.equal(count,Number(expected&&pathname==='/network/collector/ubuntu'),'Exactly one contextual Ubuntu tab only for an authorized visible Collector workspace');
    if(count)assert.match(dock,/<small>Ubuntu<\/small>/);
    assert.equal((html.replace(dock,'').match(/href="\/network\/collector\/ubuntu"/g)||[]).length,0,"No duplicate standalone shortcut outside contextual dock");
    assert.equal(sectionLinks(role,["*"]).filter(path=>path==="/network/collector/ubuntu").length,0);
    assert.equal((html.match(/href="\/network\/collector"/g)||[]).length,0,"Engine links are rendered only in the permission-filtered Settings menu");
    assert.doesNotMatch(html,/<summary data-menu-key="collector">/);
  }
}
assert.equal(apiCalls,0);
console.log('PASS actual App/CustomerSearch: one shared GET search on every staff page; public shell excluded; local page search preserved.');

// A published menu with untouched colours still receives the V4 defaults.
// Explicitly edited palettes and pages outside the list retain their theme.
const defaultConfig=JSON.parse(fs.readFileSync('docs/white-label/jupiter-defaults.json','utf8'));
shellData={ui:{...defaultConfig,revision:1,customNav:false},brand:null,appearance:null,stats:null,subscription:null,sessionRole:'admin',sessionPermissions:['*'],assignedRoleNames:[],staffPhotoId:null,staffName:'Fixture'};
shellPath='/customers';
assert.match(renderShell(),/data-list-reference="true"/,'Publishing menu/layout settings must not restore the legacy palette');
const noDashboardOverrides=html=>assert.doesNotMatch(html,/--dashboard-custom-(?:cyan|plum):/,'Unchanged brand channels inherit the real logo tokens');
noDashboardOverrides(renderShell());
const publishedLight=shellData.ui.theme.presets[0].light, originalBackground=publishedLight.background, originalAccent=publishedLight.accent, originalSecondary=publishedLight.secondary;
publishedLight.background='#EDF5EF';
noDashboardOverrides(renderShell());
publishedLight.background=originalBackground;
shellData.ui.theme.presets[0].light.primary='#9844CC';
assert.doesNotMatch(renderShell(),/data-list-reference="true"/,'An explicit custom palette retains priority');
assert.match(renderShell(),/--dashboard-custom-cyan:#9844CC(?:;|")/,'An explicitly edited primary is the fallback dashboard cyan channel');
assert.doesNotMatch(renderShell(),/--dashboard-custom-plum:/,'Primary-only customization must not replace the logo plum');
shellData.ui.theme.presets[0].light.primary='#195d7a';
assert.match(renderShell(),/data-list-reference="true"/,'Colour case alone does not indicate customization');
noDashboardOverrides(renderShell());
publishedLight.accent='#AE6C18';
publishedLight.secondary='#9E3571';
const explicitPalette=renderShell();
assert.match(explicitPalette,/--dashboard-custom-cyan:#AE6C18(?:;|")/);
assert.match(explicitPalette,/--dashboard-custom-plum:#9E3571(?:;|")/);
publishedLight.accent=originalAccent;publishedLight.secondary=originalSecondary;
// Default Studio, including unrelated presentation edits, does not select different channels.
shellData.appearance={studio:{...appearanceLibrary.DEFAULT_APPEARANCE_CONFIG,fontScale:110}};
noDashboardOverrides(renderShell());
shellData.appearance={studio:{...appearanceLibrary.DEFAULT_APPEARANCE_CONFIG,primary:'#276749',accent:'#9E3571'}};
const explicitStudio=renderShell();
assert.match(explicitStudio,/--dashboard-custom-cyan:#276749(?:;|")/);
assert.match(explicitStudio,/--dashboard-custom-plum:#9E3571(?:;|")/);
shellData.appearance=null;
shellPath='/support';
assert.doesNotMatch(renderShell(),/data-list-reference="true"/,'The list palette does not affect other pages');
assert.equal(apiCalls,0,'Appearance SSR must not make any server or network call');
console.log('PASS actual shell palette selection: published default receives V4 theme; custom palette and non-list pages remain unchanged.');




// Exercise the actual root loader as well: a missing/malformed optional UI
// publication or capability-table outage must not turn every Dashboard menu
// navigation into an Unexpected Server Error. Staff authorization is still
// checked independently; no production DB, KV, or external network is used.
void (async () => {
  let fault = 'publication', ownerFixture=false, opticalPolicy='off', opticalReads=0, studioInstalled=false, catalogReads=0, gridReads=0, studioReads=0, featureReads=0, adminReads=0;
  const staff = { staffId: 9, name: 'Scoped staff fixture', email: 'staff@example.invalid', role: 'staff', permissions: [] };
  const fixtureUi = { revision: 4, config: {
    branding: { companyName: 'Fixture', tagline: { en: 'Fixture', bn: 'Fixture' } },
    theme: { mode: 'light', activePreset: 'default', presets: [{ key: 'default', light: {}, dark: {} }], typography: {fontFamily: 'Inter'} },
    navigation: { items: [] }, actions: [], widgets: [], tables: []
  } };
  const scopedUi = { revision: 4, navigation: { items: [] }, actions: [] };
  async function readPublication() {
    if (fault === 'publication') throw new Error('D1 publication read failed');
    if (fault === 'malformed') return { revision: 4, config: { branding: null, theme: null } };
    if (fault === 'missing-tagline') return { revision: 4, config: { ...fixtureUi.config, branding: { companyName: 'Incomplete' } } };
    if (fault === 'empty-presets') return { revision: 4, config: { ...fixtureUi.config, theme: { ...fixtureUi.config.theme, presets: [] } } };
    if (fault === 'missing-typography') return { revision: 4, config: { ...fixtureUi.config, theme: { ...fixtureUi.config.theme, typography: null } } };
    return fixtureUi;
  }
  let sessionChecks = 0, projectionChecks = 0, authFault = 'none';
  const rootExports = {};
  vm.runInNewContext(output, {
    exports: rootExports,
    require(name) {
      if(name==="./services/zeroCodeEngine.server")return {
        openStudio:async()=>({fixture:true}),
        studioState:async(_store,includeArchived,view,appearance)=>{assert.equal(includeArchived,true);assert.equal(view,"presentation");assert.equal(appearance,null,"Reuse the actual validated request appearance state");studioReads++;return {items:[{kind:"theme",id:"fixture-theme",spec:{primary:"#0088cc"}},{kind:"card",id:"fixture-card"},{kind:"text",id:"fixture-word"}]}},
        pageGrids:async()=>{gridReads++;return {"/billing/list":{columns:["fixture-column"],hidden:[]}}},
        dictionary:()=>({"fixture-word":"Fixture dictionary"}),
        nativeTools:async(_db,href)=>{catalogReads++;assert.ok(href===undefined||href==="/billing/list");return [{id:"fixture-billing",href:"/billing/list",preview:true,permission:null}]}
      };
      if(name==='./lib/presentation-cache.server')return {readShellAppearanceSnapshot:async()=>null};
      if (Object.hasOwn(studioImports,name)) return studioImports[name];
      if (isSmsFixtureImport(name)) return smsFixture;
      if (name === 'react' || name === 'react/jsx-runtime') return require(name);
      if (name === 'react-router') return {};
      if (name === './lib/language-preference') return { requestLanguage: () => 'bn' };
      if (name === './lib/ui-catalog') return {defaultMenu:()=>[],destinations:{}};
      if (name === './lib/sidebar-menu') return {menuNodes:items=>items.flatMap(n=>[n,...n.children])};
      if (name === './lib/ui-settings.server') return {
        sidebarPublication: readPublication,
        published: readPublication,
        async staffProjection() {
          projectionChecks++;
          if (fault === 'projection') throw new Error('Optional capabilities query failed');
          return scopedUi;
        },
      };
      if (name === './lib/ui-contract') return {
        validateUi(config) {
          // Mirror the contract's theme invariant at this isolated loader boundary.
          // A top-level array check alone misses an empty preset list, which
          // would throw in themeVariables() during shared menu rendering.
          if (!config?.branding?.companyName || !config.branding.tagline?.en || !config.branding.tagline?.bn
            || !Array.isArray(config.theme?.presets)
            || !config.theme.presets.some(p => p?.key === config.theme.activePreset)
            || !config.theme.typography?.fontFamily
            || !Array.isArray(config.navigation?.items) || !Array.isArray(config.actions)
            || !Array.isArray(config.widgets) || !Array.isArray(config.tables)) {
            throw new Error('Invalid published UI contract');
          }
        },
      };
      if (name === './lib/auth.server') return {
        sessionVerifyReason: () => 'VERIFY_UNAVAILABLE',
        getStaffSession: async (_env, _request, _touch, options) => {
          sessionChecks++;
          assert.equal(options?.throwOnError, true, 'Auth lookup must distinguish store failure from missing session');
          if (authFault === 'store') throw new Error('Transient staff session store outage');
          return authFault === 'expired' ? null : ownerFixture ? {...staff,role:'super_admin',permissions:['*']} : staff;
        },
        hasPermission: (_actor,key) => ownerFixture&&['ui.customize','ui.publish'].includes(key),
      };
      if(name==='./components/SidebarSearch')return {SidebarSearch:()=>null};
    if(name==='./lib/dashboard-layout')return require('../app/lib/dashboard-layout.ts');
    if(name==='../src/config/sidebarMenuConfig')return {btrcReportItems:[]};
    if(name==='./lib/hardware-permissions')return require('../app/lib/hardware-permissions.ts');
      if (name === './lib/hrm-staff-document-access.server') return { permittedStaffDocumentAction: () => false };
      if (name === './lib/customer-updates') return customerUpdates;
      if (name === './components/FeatureFlagProvider') return featureProvider;
      if (name === './components/ThemeAppearanceProvider') return appearanceShell;
      if (name === './components/NavigationIntentWarmup') return {NavigationIntentWarmup:unexpected};
      if (name === './lib/erp-appearance') return { appearanceKey: 'erp.appearance', validAppearance: () => false };
      if (name.endsWith('.css')) return {};
      if ([
        './lib/use-ui-language', './lib/ui-catalog', './components/PublishedUi',
        './lib/ui-navigation', './components/NetworkManagementNav', './components/ErpAppearance', './components/StaffAccountMenu',
        './components/PageHelp', './components/SupportLauncher', './components/CustomerSearch','./components/SidebarSearch',
        './lib/software-subscription', './locales', './lib/ui-language-context',
        './components/SessionLocationGuard', './components/StaffErpPageAudit',
      ].includes(name)) return {};
      if (name === './lib/db') return { getDashboardStats: async()=>null };
      if (name === './lib/pending-clients.server') return {readPendingClientCount:unexpected};
      if (name === './lib/enterprise-controls.server') return {centralControls:async()=>({}),featureEnabled:async()=>false,enterpriseFeatures:async()=>{featureReads++;return []},canManageFeatures:async()=>false};
      if (name === './lib/master-settings-access.server') return {platformSettingsOwner:async()=>ownerFixture,settingsAreaAccess:async()=>false,tenantSettingsAdmin:async()=>{adminReads++;return false}};
      if (name === './lib/payment-settings-access.server') return {settingsTabAccess:async()=>({payments:false,mfs:false,roles:false,settlements:false})};
      if (name === './lib/payment-tenant-policy.server') return {readPaymentPolicy:async()=>new Set(),permitsGateway:()=>false};
      if (name === './lib/commercial-license-registry.server') return {canManageLicenses:async()=>false};
      if (name === './lib/collector-profiles.server') return {canManageCollector:async()=>true,canOperateCollector:async()=>true};
      if(name==='./lib/optical/optical-identity.server')return {
        opticalMenuVisible:async(_env,actor)=>{opticalReads++;assert.equal(actor.staffId,staff.staffId);if(opticalPolicy==='outage')throw Error('Synthetic authorization store unavailable');return opticalPolicy==='allowed'&&actor.role==='super_admin';},
        opticalScopeForActor:unexpected
      };
      throw new Error('Unexpected root loader import: ' + name);
    },
    console, URL, Date, Response, Request, Error, fetch: unexpected,
  }, { filename: 'root.optional-ui-fallback.cjs' });
  const env = {
    CACHE: {},
    DB: { prepare(sql) {
      if (sql === "SELECT 1 AS ready FROM sqlite_master WHERE type='table' AND name=?") {
        if(fault==='studio')throw Error("Synthetic Studio unavailable");
        return { bind(name) {
          assert.equal(name, 'studio_tenant');
          return { first: async () => studioInstalled ? {ready:1} : null };
        } };
      }
      if(ownerFixture&&(/SELECT 1 WHERE NOT EXISTS/.test(sql)||sql.includes("FROM enterprise_staff_scopes")))return {bind:()=>({first:async()=>null})};
      assert.ok(sql.includes('FROM settings'), 'Only the optional appearance read is needed for the scoped fixture');
      return { bind: () => ({ first: async () => null }) };
    } },
  };
  const context = { cloudflare: { env } };
  const load = path => rootExports.loader({ context, request: new Request('https://erp.jupiterbd.net' + path) });

  const publicPage = await load('/login');
  assert.equal(publicPage.ui, null);
  assert.equal(publicPage.brand, null);
  assert.equal(publicPage.sessionRole, null);
  assert.equal(sessionChecks, 0, 'Public route must not require authenticated staff');
  const failedPublication = await load('/dashboard');
  assert.equal(failedPublication.ui, null);
  assert.equal(failedPublication.brand, null);
  assert.equal(failedPublication.sessionRole, 'staff', 'UI outage never changes a valid staff identity');
  assert.deepEqual(Array.from(failedPublication.sessionPermissions), [], 'Do not add permissions as a fallback');
  assert.equal(projectionChecks, 0, 'No projection should run for an absent publication');

  // Previous root fallback caught thrown reads, but not a *returned* corrupt
  // cached JSON snapshot (brand.tagline/theme access could still throw).
  for (const bad of ['malformed', 'missing-tagline', 'empty-presets', 'missing-typography']) {
    fault = bad;
    const publicFallback = await load('/login');
    assert.equal(publicFallback.brand, null, 'Public login must survive invalid cached branding');
    const staffFallback = await load('/dashboard');
    assert.equal(staffFallback.brand, null);
    assert.equal(staffFallback.ui, null, 'Never publish partial, unscoped UI settings');
    assert.equal(staffFallback.sessionRole, 'staff', 'Invalid UI config must not revoke staff session');
    assert.deepEqual(Array.from(staffFallback.sessionPermissions), [], 'No privilege escalation during fallback');
    assert.equal(projectionChecks, 0, 'Invalid UI snapshot must not run projection');
  }

  fault = 'projection';
  const failedProjection = await load('/dashboard');
  assert.equal(failedProjection.ui, null, 'Failed permission-scoped customization must not be exposed');
  assert.equal(failedProjection.sessionRole, 'staff');
  assert.ok(failedProjection.brand, 'Branding can remain available when only projection fails');
  fault = 'none';
  const healthy = await load('/dashboard');
  assert.deepEqual(JSON.parse(JSON.stringify(healthy.ui)), scopedUi, 'Healthy scoped customization must retain its projected contents');
  assert.equal(healthy.sessionRole, 'staff');
  assert.equal(projectionChecks, 2);
  fault='studio';
  const studioFallback=await load('/dashboard');
  assert.equal(studioFallback.sessionRole,'staff');
  assert.equal(studioFallback.studioUnavailable,true);
  assert.deepEqual(Array.from(studioFallback.contextualMenu),[]);
  assert.equal(studioFallback.ui,null);
  assert.equal(projectionChecks,2,'Failed Studio cannot revive old menu flags');
  fault='none';
  assert.equal(sessionChecks, 8);
  // A staff D1/KV outage must not silently downgrade an authenticated ERP
  // navigation to anonymous or a 401 sign-in message. Invalid sessions remain
  // anonymous, and public login never depends on the staff session store.
  authFault = 'store';
  await assert.rejects(load('/dashboard'), error =>
    error instanceof Response && error.status === 503 && error.status !== 401 && error.headers.get('X-Verify-Reason') === 'VERIFY_UNAVAILABLE' && error.headers.get('Retry-After') === '10',
    'Transient authenticated session read failure is retryable, not logout');
  const callsBeforePublic = sessionChecks;
  const loginDuringOutage = await load('/login');
  assert.equal(loginDuringOutage.sessionRole, null);
  assert.equal(sessionChecks, callsBeforePublic, 'Public login cannot depend on staff DB availability');
  authFault = 'expired';
  const revoked = await load('/dashboard');
  assert.equal(revoked.sessionRole, null, 'Actual absent/revoked session remains anonymous');
  assert.deepEqual(Array.from(revoked.sessionPermissions), [], 'A missing session never grants permissions');
  assert.equal(sessionChecks, 10);
  authFault="none"; studioInstalled=true;
  for(const path of ["/configuration/package","/configuration/zone","/customers","/billing/list","/network/devices","/modules/mikrotik","/settings/master","/billing/list?workspace=master","/billing/list?surface=%2Fbilling%2Flist&studio=configure","/settings/nocode-studio"]){
    const result=await load(path);
    assert.equal(result.studioAvailable,true);
    assert.equal(result.studioTools.length,0,path+" must not disclose unauthorized tooling");
    assert.equal("studioPages" in result,false);
    assert.equal(result.studioTheme.id,"fixture-theme");
    assert.equal(result.studioWords["fixture-word"],"Fixture dictionary");
    assert.equal(result.studioCards[0].id,"fixture-card");
    assert.deepEqual(Object.keys(result.grids),["/billing/list"],"The shell carries every registered grid, independent of the entry page");
  }
  assert.equal(catalogReads,0); assert.equal(gridReads,10); assert.equal(studioReads,10);
  ownerFixture=true;
  const ownerFeaturesBefore=featureReads,ownerAdminBefore=adminReads;
  for(const path of ["/configuration/package","/customers","/billing/list","/network/devices","/settings/nocode-studio"]){
    const result=await load(path);
    assert.equal(result.platformOwner,true);assert.equal(result.sessionRole,"super_admin");
    assert.equal(result.studioTools.length,0,path);
  }
  assert.equal(catalogReads,0,"Owner ordinary/explicit Studio root does not duplicate editor catalog");
  assert.equal(featureReads-ownerFeaturesBefore,5,"One direct feature read per owner request");assert.equal(adminReads-ownerAdminBefore,5,"One request-local admin scope read each");
  const ownerPreview=await load("/billing/list?studio=configure&surface=%2Fbilling%2Flist");
  assert.equal(catalogReads,1);assert.equal(ownerPreview.studioTools.length,1);
  assert.equal(ownerPreview.studioTools[0].href,"/billing/list");
  const ownerMaster=await load("/settings/master");
  assert.equal(catalogReads,2);assert.equal(ownerMaster.studioTools.length,1);
  const normalAfter=await load("/configuration/package");
  assert.equal(catalogReads,2);assert.equal(normalAfter.studioTools.length,0);
  console.log("PASS actual root loader synthetic authenticated owner: five normal/Studio-root routes zero catalog reads, explicit native preview and Master one each, exit zero additional.");
  // Execute the actual root's parallel Optical visibility decision. The
  // isolated upstream authorization fixture returns a deny or throws, and
  // an allowed owner is the only case that may retain the menu destination.
  const opticalBefore=opticalReads;
  for(const [isOwner,policy,hidden] of [[true,'allowed',false],[true,'off',true],[true,'outage',true],[false,'allowed',true]]){
    ownerFixture=isOwner;opticalPolicy=policy;
    const root=await load('/network/devices');
    assert.equal(root.hiddenMenuPaths.includes('/network/optical-distribution'),hidden,`${isOwner}/${policy}`);
  }
  assert.equal(opticalReads-opticalBefore,4,'Each request rechecks Optical authorization');
  console.log('PASS actual root menu: Optical allowed owner, OFF, authorization outage and denied staff; fail closed after parallel read.');
  ownerFixture=false;opticalPolicy='off';

  const normal=new URL("https://fixture.invalid/customers"),master=new URL("https://fixture.invalid/settings/master"),studio=new URL("https://fixture.invalid/settings/nocode-studio"),billing=new URL("https://fixture.invalid/billing/list"),preview=new URL("https://fixture.invalid/billing/list?surface=%2Fbilling%2Flist&studio=configure");
  for(const [currentUrl,nextUrl] of [[normal,master],[master,billing],[billing,studio],[studio,preview],[preview,billing]])
    assert.equal(rootExports.shouldRevalidate({currentUrl,nextUrl,defaultShouldRevalidate:false}),true);
  assert.equal(rootExports.shouldRevalidate({currentUrl:normal,nextUrl:billing,defaultShouldRevalidate:false}),false);
  // The installed router passes true for every ordinary navigation, so honouring
  // that default re-read the whole shell on each menu click.
  assert.equal(rootExports.shouldRevalidate({currentUrl:normal,nextUrl:billing,defaultShouldRevalidate:true}),false);
  assert.equal(rootExports.shouldRevalidate({currentUrl:normal,nextUrl:billing,formMethod:"POST",defaultShouldRevalidate:true}),true,"Action redirect");
  console.log("PASS actual root loader scoped staff fixture: 10 routes, zero editor catalog queries; preserved theme, grid, cards, dictionary; explicit soft-entry and exit revalidation.");


  assert.equal(apiCalls, 0, 'Optional UI tests must never access a real service');
  console.log('PASS actual root loader: public/staff navigation survives optional publication or scoped UI projection failures without broadening permissions.');
})().catch(error => { console.error(error); process.exitCode = 1; });


// BTRC menu and CSV resource must fail closed on session-store errors without
// misreporting them as expiry. Run the actual read-only route implementations.
(async () => {
  for (const [filename, name] of [
    ['app/routes/btrc-client-detail.tsx', 'loader'],
    ['app/lib/btrc-client-detail-csv.server.ts', 'downloadBtrcClientCsv'],
  ]) {
    const isPage = name === 'loader';
    let fault = 'store', reportReads = 0, exportAudits = 0;
    const fixture = {staffId:7,role:'staff',name:'Synthetic Reader',permissions: ['btrc.dis.view', 'btrc.dis.export'] };
    const exported = {};
    const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    vm.runInNewContext(js, {
      exports: exported, URL, Response, Request,
      require(specifier) {
        if (specifier.endsWith('/auth.server')) return {
          async getStaffSession(_env, _request, touch, options) {
            assert.equal(touch, false);
            assert.equal(options?.throwOnError, true);
            if (fault === 'store') throw new Error('Private session store failure');
            if (fault === 'expired') return null;
            return fixture;
          },
          hasPermission: (session, permission) => session.permissions.includes(permission),
        };
        if(specifier==='../lib/cascade.server')return {cascade: (env,actor)=>require('./fixtures/cascade-route-fixture.cjs').fixtureCascade(env,actor,[],actor.permissions.includes('btrc.dis.export')?['btrc_logs.export']:[])};
        if(specifier==='../lib/transfer-access')return {authorizedExport:unexpected};
        if (specifier.endsWith('/UnifiedSearchBar')) return sharedSearch;
        if (specifier.endsWith('/btrc-reporting.server')) return {
          async customerReportScope(){assert.equal(fault,'healthy');return {sql:'1=1',values:[]};},
          csvReport:()=>new Response('fixture',{headers:{'Content-Type':'text/csv'}}),
          reportHeaders:{'Cache-Control':'private, no-store'}
        };
        if (specifier === '../lib/permanent-discount.server' || specifier === './permanent-discount.server') return {
          async btrcCurrentSubscriberSelect() {
            assert.equal(fault, 'healthy');
            assert.ok(fixture.permissions.includes('btrc.dis.view'));
            assert.ok(fixture.permissions.includes('btrc.dis.export'));
            return 'SELECT fixture';
          },
        };
        if (specifier.endsWith('/btrc-client-report-data')) return {
          readFilters: () => { reportReads++; return {}; },
          validDate: () => true, validMonth: () => true,
          headers: ['fixture'], csvCell: value => value,toRow: row=>[row],
          whereFor: () => ({sql: '', values: []}), selectSql: 'SELECT fixture', baseSql: ' FROM fixture',
        };
        if (specifier === 'react-router' || specifier.endsWith('/use-ui-language')) return {};
        if (specifier === 'react/jsx-runtime') return require(specifier);
        throw new Error('Unexpected BTRC route import: ' + specifier);
      },
    });
    const env = {DB: {prepare(sql) {
      assert.equal(fault, 'healthy', 'Never query report data before authorization');
      if(sql.startsWith('INSERT INTO erp_audit_logs'))return {bind:()=>({run:async()=>{exportAudits++;return {success:true};}})};
      return {bind: () => ({all: async () => ({results: []})})};
    }}};
    const request = new Request('https://erp.jupiterbd.net/reports/btrc-client-detail' + (isPage ? '?format=csv' : '.csv'));
    const load = () => exported[name]({request, context: {cloudflare: {env}}});
    await assert.rejects(load(), asyncError => asyncError instanceof Response &&
      asyncError.status === 503 && asyncError.headers.get('Cache-Control') === 'no-store');
    fault = 'expired';
    await assert.rejects(load(), error => error instanceof Response && error.status === 401);
    fault = 'healthy';
    fixture.permissions = [];
    await assert.rejects(load(), error => error instanceof Response && error.status === 403);
    assert.equal(reportReads, 0, 'No report reads for unavailable, expired or denied session');
    fixture.permissions = ['btrc.dis.view'];
    await assert.rejects(load(), error => error instanceof Response && error.status === 403);
    fixture.permissions.push('btrc.dis.export');
    const result = await load();
    assert.equal(result.status, isPage ? 302 : 200);
    if (isPage) assert.match(result.headers.get('Location'), /btrc-client-detail\.csv/);
    else assert.match(result.headers.get('Content-Type'), /text\/csv/);
    assert.equal(exportAudits,isPage?0:1);
  }
  console.log('PASS BTRC detail and CSV: retryable auth-store outage, real expiry and permission denial remain distinct.');
})().catch(error => { console.error(error); process.exitCode = 1; });


// Monthly DIS and upstream report loaders use strict session lookup, without
// changing the existing manual snapshot or upstream import action paths.
(async () => {
  for (const [filename, permission, route] of [
    ['app/routes/btrc-dis-report.tsx', 'btrc.dis', 'btrc-dis'],
    ['app/routes/btrc-upstream-report.tsx', 'btrc.upstream', 'btrc-upstream'],
  ]) {
    let fault = 'store', reads = 0;
    const fixture = {permissions: []};
    const exported = {};
    const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX},
    }).outputText;
    vm.runInNewContext(js, {
      exports: exported, URL, Response, Request,
      require(specifier) {
        if (specifier.endsWith('/auth.server')) return {
          async getStaffSession(_env, _request, touch, options) {
            assert.equal(touch, false);
            assert.equal(options?.throwOnError, true);
            if (fault === 'store') throw new Error('Private session store failure');
            if (fault === 'expired') return null;
            return fixture;
          },
          getAdminSession() { throw new Error('Read loader must use strict session lookup'); },
          hasPermission: (session, p) => session.permissions.includes(p),
        };
        if (specifier.endsWith('/btrc-reporting.server')) return {
          async requireTenantReportAccess(){assert.equal(fault,'healthy');return 'fixture';},
          async readUpstreamDefaults(){return {operator_type:'',operator_name:'',bw_distribution_point:''};},
          csvReport:()=>new Response('fixture',{headers:{'Content-Type':'text/csv'}}),
          reportHeaders:{'Cache-Control':'private, no-store'}
        };
        if (specifier.endsWith('/btrc-upstream-vat')) return {
          upstreamVatView: 'btrc.upstream.vat.view',upstreamVatManage: 'btrc.upstream.vat.manage',disVatView: 'btrc.dis.vat.view',
          upstreamVatReady: unexpected,readUpstreamVat: unexpected
        };
        if (specifier.endsWith('/btrc-report-period')) return {
          readReportPeriod:()=>({period:'monthly',month:'2026-10',year:'2026',from:'',to:''}),
          currentMonth:()=> '2026-10',periodContainsMonth:()=>true,reportName:()=> '2026-10',
          strictDate:()=>true,strictMonth:()=>true
        };
        if (specifier==='react') return {};
        if (specifier.endsWith('/btrc-dis-monthly')) return {
          generateMonthlyBtrcDisReport() { throw new Error('Read loader must not generate a snapshot'); },
        };
        if (specifier === 'react-router' || specifier.endsWith('/use-ui-language')) return {};
        if (specifier === 'react/jsx-runtime') return require(specifier);
        throw new Error('Unexpected monthly report import: ' + specifier);
      },
    });
    const result = {results: route==='btrc-dis'?[{report_month:'2026-10',subscriber_count:0,session_count:0,generated_at:'2026-11-01',status:'generated'}]:[]};
    const statement = {bind: () => statement, all: async () => result,
      first: async () => ({report_json: '{"rows":[]}', generated_at:'2026-11-01',session_count:0,total: 0, bandwidth: 0, buying: 0})};
    const env = {DB: {prepare(sql) {
      assert.equal(fault, 'healthy');
      assert.ok(fixture.permissions.includes(permission + '.view'));
      assert.match(sql, /^SELECT /);
      reads++;
      return statement;
    }}};
    const load = (csv = false) => exported.loader({
      request: new Request('https://erp.jupiterbd.net/reports/' + route + '?month=2026-10' + (csv ? '&format=csv' : '')),
      context: {cloudflare: {env}},
    });
    for (const csv of [false, true]) {
      fault = 'store';
      await assert.rejects(load(csv), e => e instanceof Response && e.status === 503 && e.headers.get('Cache-Control') === 'no-store');
      fault = 'expired';
      await assert.rejects(load(csv), e => e instanceof Response && e.status === 401);
      fault = 'healthy';
      fixture.permissions = [];
      await assert.rejects(load(csv), e => e instanceof Response && e.status === 403);
    }
    assert.equal(reads, 0, 'No report queries without a valid view permission');
    fixture.permissions = [permission + '.view'];
    const page = await load();
    assert.equal(page.canExport, false);
    await assert.rejects(load(true), e => e instanceof Response && e.status === 403);
    fixture.permissions.push(permission + '.export');
    const csv = await load(true);
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('Content-Type'), /text\/csv/);
  }
  console.log('PASS monthly DIS and upstream report loaders: temporary session outage, expiry and permission checks remain distinct.');
})().catch(error => { console.error(error); process.exitCode = 1; });


// Security & Login Activity is a read-only API: no data is queried when the
// session store is unavailable, expired, or the existing permission is denied.
void (async () => {
  let fault = 'store', reads = 0;
  const session = {staffId:1,role:'staff',permissions:[]};
  const exported = {};
  const js = ts.transpileModule(fs.readFileSync('app/routes/api.security-activity.tsx','utf8'), {
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText;
  vm.runInNewContext(js,{
    exports:exported, Response,
    require(name) {
      if (name==='../lib/customer-branch-scope.server')return require('../app/lib/customer-branch-scope.server.ts');
      if (!name.endsWith('/auth.server')) throw new Error('Unexpected import: '+name);
      return {
        async getStaffSession(_env,_request,touch,options) {
          assert.equal(touch,false);
          assert.equal(options?.throwOnError,true);
          if(fault==='store') throw new Error('Private auth dependency failure');
          if(fault==='expired') return null;
          return session;
        },
        hasPermission:(s,p)=>s.permissions.includes(p),
      };
    },
  });
  const env={DB:{prepare(sql){
    assert.match(sql,/^SELECT /);
    reads++;
    if(sql.includes('FROM enterprise_staff_scopes')&&!sql.includes('FROM staff_login_activity'))return {bind(){return this},first:async()=>null};
    if(session.role==='staff')assert.match(sql,/viewer.staff_id/);else assert.doesNotMatch(sql,/viewer.staff_id/);
    return {bind(){return this},all:async()=>({results:[]})};
  }}};
  const load=()=>exported.loader({request:new Request('https://erp.jupiterbd.net/api/security-activity'),context:{cloudflare:{env}}});
  for(const [state,status] of [['store',503],['expired',401],['healthy',403]]) {
    fault=state;
    const response=await load();
    assert.equal(response.status,status);
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    const body=await response.json();
    assert.equal(body.success,false);
    assert.equal(body.retryable===true,status===503);
    assert.ok(!JSON.stringify(body).includes('Private auth dependency failure'));
  }
  assert.equal(reads,0);
  for(const [role,permissions] of [['staff',['security.activity.view']],['admin',[]],['super_admin',[]]]) {
    session.role=role;session.permissions=permissions;
    const response=await load();
    assert.equal(response.status,200);
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    assert.deepEqual(await response.json(),{success:true,events:[]});
  }
  assert.equal(reads,5);
  console.log('PASS Security Activity API: temporary auth outage is retryable; expired, forbidden and authorized reads remain distinct.');
})().catch(error=>{console.error(error);process.exitCode=1;});


// Geofence reporting and policy saves must fail closed on a dependency outage.
// Unlike a genuinely expired session, an outage must not be described as 401.
void (async () => {
  let fault='store', calls=0, reads=0, writes=0;
  const session={staffId:7,role:'staff',permissions:[]};
  const exported={};
  const js=ts.transpileModule(fs.readFileSync('app/routes/api.security-geofence.tsx','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText;
  vm.runInNewContext(js,{
    exports:exported,Response,URL,
    require(name){
      if(name.endsWith('/staff-network-guard.server'))return {canSetGuard:async()=>false,saveGuard:unexpected,readGuard:unexpected};
      if(!name.endsWith('/auth.server'))throw Error('Unexpected import: '+name);
      return {
        async getStaffSession(_env,_request,touch,options){
          calls++;
          assert.equal(touch,false);
          assert.equal(options?.throwOnError,true);
          if(fault==='store')throw Error('Private session-store failure');
          return fault==='expired'?null:session;
        },
        hasPermission:(s,p)=>s.permissions.includes(p),
        isSameOrigin:r=>r.headers.get('Origin')==='https://erp.jupiterbd.net',
      };
    },
  });
  const env={DB:{prepare(sql){
    if(sql.startsWith('SELECT '))reads++;else writes++;
    return {bind(){return this;},all:async()=>({results:[]}),run:async()=>({success:true})};
  }}};
  const args=(method='GET',origin='https://erp.jupiterbd.net',body={staff_id:8,mode:'alert'},suffix='')=>({
    request:new Request('https://erp.jupiterbd.net/api/security-geofence'+suffix,{
      method,headers:{Origin:origin,'Content-Type':'application/json'},
      ...(method==='POST'?{body:JSON.stringify(body)}:{}),
    }),context:{cloudflare:{env}},
  });
  const deny=await exported.action(args('POST','https://other.example'));
  assert.equal(deny.status,403);assert.equal(calls,0);
  for(const [state,status] of [['store',503],['expired',401],['healthy',403]]){
    fault=state;
    for(const [handler,method] of [[exported.loader,'GET'],[exported.action,'POST']]){
      const response=await handler(args(method));
      assert.equal(response.status,status);
      assert.equal(response.headers.get('Cache-Control'),'private, no-store');
      const data=await response.json();
      assert.equal(data.success,false);
      assert.equal(data.retryable===true,status===503);
      assert.ok(!JSON.stringify(data).includes('Private session-store failure'));
    }
  }
  assert.equal(reads,0);assert.equal(writes,0);
  session.permissions=['security.geofence.view','security.geofence.manage'];
  assert.equal((await exported.loader(args('GET',undefined,undefined,'?from=invalid'))).status,400);
  assert.equal((await exported.action(args('POST',undefined,{staff_id:8,mode:'invalid'}))).status,400);
  assert.equal(reads,0);assert.equal(writes,0);
  const ok=await exported.loader(args());
  assert.equal(ok.status,200);assert.equal((await ok.json()).success,true);
  assert.equal(reads,3);assert.equal(writes,1); // existing report-view audit only
  console.log('PASS geofence route: strict auth outage, origin, expiry, permission and validation; healthy report still audited.');
})().catch(error=>{console.error(error);process.exitCode=1;});


// The shared UI customizer guard must not confuse a session-store outage with
// expiry, and must never grant permission or write configuration on failure.
void (async () => {
  let state='store', calls=0, dbCalls=0;
  const session={staffId:7,role:'staff',permissions:[]};
  const guard={};
  const compile=file=>ts.transpileModule(fs.readFileSync(file,'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText;
  vm.runInNewContext(compile('app/lib/ui-settings.server.ts'),{
    exports:guard,Response,
    require(name){
      if(name==='./auth.server')return {
        async getStaffSession(_env,_request,touch,options){
          calls++;
          assert.equal(touch,false);
          assert.equal(options?.throwOnError,true);
          if(state==='store')throw Error('Private session-store failure');
          return state==='expired'?null:session;
        },
        hasPermission:(s,p)=>s.permissions.includes(p),
        isSameOrigin:r=>r.headers.get('Origin')==='https://erp.jupiterbd.net',
      };
      if(name==='./inventory-navigation')return studioImports['./lib/inventory-navigation'];
       if(name==='./owner-settings-menu')return require('../app/lib/owner-settings-menu.ts');
      if(name==='./studio-dependencies.server'||name==='./customer-entry-storage')return new Proxy({},{get:()=>unexpected});
      if(['./sidebar-menu','./sidebar-store.server','./ui-navigation','./ui-catalog','./bill-receive-design','./ui-contract'].includes(name))return {};
      if(name==='./list-layout.server'||name==='./ui-table.server')return new Proxy({},{get:()=>unexpected});
      throw Error('Unexpected import: '+name);
    },
  });
  const api={};
  vm.runInNewContext(compile('app/routes/api.ui-settings.ts'),{
    exports:api,Response,
    require(name){
      if(name==='../lib/sidebar-store.server')return {sidebarTenant:unexpected};
      if(name==='../lib/master-settings-access.server')return {settingsAreaAccess:unexpected};
      assert.equal(name,'../lib/ui-settings.server');
      return guard;
    },
  });
  const env={DB:{prepare(){dbCalls++;throw Error('Unexpected configuration read/write');}}};
  const args=(method='GET',origin='https://erp.jupiterbd.net')=>({
    request:new Request('https://erp.jupiterbd.net/api/ui-settings',{
      method,headers:{Origin:origin,'Content-Type':'application/json'},
      ...(method==='POST'?{body:'{}'}:{}),
    }),context:{cloudflare:{env}},
  });
  for(const [fault,status] of [['store',503],['expired',401],['healthy',403]]){
    state=fault;
    await assert.rejects(api.loader(args()),asyncError=>asyncError instanceof Response&&asyncError.status===status);
    const response=await api.action(args('POST'));
    assert.equal(response.status,status);
    if(status===503){
      assert.equal(response.headers.get('Cache-Control'),'private, no-store');
      assert.match(await response.text(),/temporarily unavailable; retry shortly/);
    }
  }
  assert.equal(dbCalls,0);
  session.permissions=['ui.customize','ui.settings.export'];
  assert.equal(await guard.requireUi(env,args().request,'ui.settings.export'),session);
  assert.equal(await guard.requireUi(env,args('POST').request,'ui.customize'),session);
  assert.equal((await api.action(args('POST','https://other.example'))).status,403);
  assert.equal(dbCalls,0);
  assert.equal(calls,9);
  console.log('PASS UI customizer session guard: retryable outage, expiry, RBAC and same-origin protection; no configuration access on denial.');
})().catch(error=>{console.error(error);process.exitCode=1;});


// The Backup & Recovery menu must not redirect a valid user on a transient
// session-store outage. No backup or settings data is read before authorization.
void (async () => {
  let state='store', reads=0;
  let recoveryLinked=false, branchScoped=false;
  const session={staffId:7,role:'staff',permissions:[]};
  const route={};
  const js=ts.transpileModule(fs.readFileSync('app/routes/backup-settings.tsx','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
  }).outputText;
  vm.runInNewContext(js,{
    exports:route,Response,URL,
    require(name){
      if(name==='react'||name==='react/jsx-runtime')return require(name);
      if(name==='react-router'||name==='../lib/use-ui-language')return {};
      if(name==='../lib/disaster-recovery.server')return {linked:()=>recoveryLinked};
      if(name==='../lib/master-settings-access.server')return {platformSettingsOwner:async(_env,actor)=>actor.role==='super_admin'&&!branchScoped};
      if(name==='../lib/network-config-backup.server')return {networkBackupBoard:async()=>({available:false,message:'Feature off'})};
      if(name==='../components/NetworkConfigBackups')return {default:()=>null};
      if(name==='../components/RestoreSectionDefaults')return {RestoreSectionDefaults:unexpected};
      if(name==='../lib/auth.server')return {
        async getStaffSession(_env,_request,touch,options){
          assert.equal(touch,false);
          assert.equal(options?.throwOnError,true);
          if(state==='store')throw Error('Private session-store failure');
          return state==='expired'?null:session;
        },
        hasPermission:(s,p)=>s.permissions.includes(p),
      };
      if(name.endsWith('/UnifiedSearchBar'))return sharedSearch;
      throw Error('Unexpected import: '+name);
    },
  });
  const env={DB:{prepare(sql){
    assert.match(sql,/^SELECT /);
    reads++;
    if(sql.includes('FROM enterprise_staff_scopes'))return {bind(staffId){
      assert.equal(staffId,session.staffId);
      return {first:async()=>branchScoped?{scope:1}:null};
    }};
    return {first:async()=>({daily_enabled:0}),all:async()=>({results:[]})};
  }}};
  const load=()=>route.loader({request:new Request('https://erp.jupiterbd.net/backup-settings'),context:{cloudflare:{env}}});
  let unavailable;
  try { await load(); } catch(error) { unavailable=error; }
  assert.ok(unavailable instanceof Response);
  assert.equal(unavailable.status,503);
  assert.equal(unavailable.headers.get('Cache-Control'),'private, no-store');
  assert.match(await unavailable.text(),/temporarily unavailable; retry shortly/);
  state='expired';
  const redirect=await load();
  assert.equal(redirect.status,302);
  assert.equal(redirect.headers.get('Location'),'https://erp.jupiterbd.net/login');
  state='healthy';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===403);
  assert.equal(reads,0);
  for(const [role,permissions,canManage] of [
    ['staff',['backup.view'],false],
    ['staff',['backup.view','backup.manage'],true],
    ['admin',[],true],
    ['super_admin',[],true],
  ]){
    session.role=role;session.permissions=permissions;
    const result=await load();
    assert.equal(result.canManage,canManage);
    assert.equal(result.canRecover,false);
    assert.equal(result.settings.daily_enabled,0);
    assert.equal(result.history.length,0);
  }
  assert.equal(reads,8);
  recoveryLinked=true;
  session.role='staff';session.permissions=['backup.view'];
  assert.equal((await load()).canRecover,false,'Tenant backup access must not expose platform disaster recovery');
  session.role='super_admin';
  assert.equal((await load()).canRecover,true);
  branchScoped=true;
  assert.equal((await load()).canRecover,false);
  console.log('PASS Backup & Recovery loader: retryable auth outage, genuine login redirect, permission denial and existing read/manage access.');
})().catch(error=>{console.error(error);process.exitCode=1;});


// Storage Governance uses the same read-only auth semantics as Backup & Recovery.
void (async () => {
  let state='store', reads=0;
  const session={staffId:7,role:'staff',permissions:[]};
  const route={}, report={status:'unknown'}, accountUsage={observed_at:'2026-12-11T12:00:00Z',values:{}};
  let accountReads=0, sizeReads=0, routingReads=0, dynamicReads=0;
  const js=ts.transpileModule(fs.readFileSync('app/routes/storage-governance.tsx','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
  }).outputText;
  const db={};
  vm.runInNewContext(js,{
    exports:route,Response,
    require(name){
      if(name==='react'||name==='react/jsx-runtime')return require(name);
      if(name==='react-router')return {redirect:location=>new Response(null,{status:302,headers:{Location:location}})};
      if(name==='../lib/use-ui-language')return {};
      if(name==='../lib/auth.server')return {
        async getStaffSession(_env,_request,touch,options){
          assert.equal(touch,false);
          assert.equal(options?.throwOnError,true);
          if(state==='store')throw Error('Private session-store failure');
          return state==='expired'?null:session;
        },
        hasPermission:(s,p)=>s.permissions.includes(p),
      };
      if(name==='../lib/storage-governance.server')return {
        D1_STORAGE_GUARD_BYTES:400_000_000,
        async readStorageGovernance(value){assert.equal(value,db);reads++;return report;},
        async readAccountStorageUsage(value){assert.equal(value,db);accountReads++;return accountUsage;},
        async readD1BindingBytes(value){assert.equal(value,db);sizeReads++;return 123456;},
      };
      if(name==='../lib/storage-routing-draft.server')return {
        async loadStorageRoutingDraft(){routingReads++;throw Error('Read-only viewer must not load provider configuration');},
      };
      if(name==='../lib/storage-provider-vault.server')return {
        async testAndSaveProviderCredentials(){throw Error('Read-only loader must not test or save credentials');},
      };
      if(name==='../components/StorageRoutingDraftPanel')return {};
      if(name==='../components/StorageProviderRoutingPanel')return {default:()=>null};
      if(name==='../lib/storage-dynamic.server')return {
        async loadDynamicStorage(){dynamicReads++;throw Error('Read-only viewer must not load dynamic provider configuration');},
        async dynamicStorageAction(){throw Error('Read-only loader must not dispatch dynamic provider actions');},
      };
      if(name.endsWith('/UnifiedSearchBar'))return sharedSearch;
      throw Error('Unexpected import: '+name);
    },
  });
  const env={DB:db,CACHE:{},BACKUPS:{}};
  const load=()=>route.loader({request:new Request('https://erp.jupiterbd.net/storage-governance'),context:{cloudflare:{env}}});
  let unavailable;
  try {await load();} catch(error){unavailable=error;}
  assert.ok(unavailable instanceof Response);
  assert.equal(unavailable.status,503);
  assert.equal(unavailable.headers.get('Cache-Control'),'private, no-store');
  assert.equal(await unavailable.text(),'Session verification temporarily unavailable; retry shortly');
  state='expired';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===302&&error.headers.get('Location')==='/login');
  state='healthy';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===403);
  assert.equal(reads,0);
  assert.deepEqual([accountReads,sizeReads],[0,0]);
  for(const [role,permissions] of [['staff',['backup.view']],['admin',[]],['super_admin',[]]]){
    session.role=role;session.permissions=permissions;
    const result=await load();
    assert.equal(result.report,report);
    assert.equal(result.accountUsage,accountUsage);
    assert.equal(result.d1GuardBytes,400_000_000);
    assert.equal(result.databases.length,1);
    assert.equal(result.databases[0].name,'DB');
    assert.equal(result.databases[0].bytes,123456);
    assert.equal(result.bindings.d1,true);
    assert.equal(result.bindings.kv,true);
    assert.equal(result.bindings.r2_documents,false);
    assert.equal(result.bindings.r2_backups,true);
    assert.equal(result.canManage,false);
    assert.equal(result.routing,null);
    assert.equal(result.dynamic,null);
  }
  assert.equal(reads,3);
  assert.deepEqual([accountReads,sizeReads],[3,3]);
  assert.deepEqual([routingReads,dynamicReads],[0,0]);
  console.log('PASS Storage Governance loader: retryable auth outage, genuine expiry, RBAC and read-only report.');
})().catch(error=>{console.error(error);process.exitCode=1;});


// The network inventory now authorizes each family and Branch/POP before
// returning IDs. The real grants and scoped SQL run in test-dashboard-scope.
// Check that the loaders use exactly these IDs and exclude ineligible rows.
function scopedOltFixture(session, allowOptical=true) {
  return {async readHardwareHealth(env,actor,allow){
    assert.equal(actor,session);
    assert.equal(actor.staffId,7);
    assert.ok(actor.role==='admin'||actor.role==='super_admin'||allow('network.olt.view'));
    return {view:{olt:true,optical:allowOptical},devices:[
      {kind:'olt',legacyId:41,optical:true,polling:true},
      {kind:'switch',legacyId:42,optical:true,polling:true},
      {kind:'olt',legacyId:null,optical:true,polling:false},
      {kind:'olt',legacyId:43,optical:false,polling:false},
    ]};
  },readWeakOptics(){throw Error('Weak report was not requested')}};
}
function scopedOltQuery(sql,ids){
  assert.match(sql,/d\.id IN \(SELECT value FROM json_each\(\?\)\)/);
  return {bind(value,...extra){
    assert.deepEqual(extra,[]);
    assert.deepEqual(JSON.parse(value),ids);
    return {all:async()=>({results:[]})};
  }};
}

// OLT Dashboard reads only after strict session verification. A storage outage
// must not masquerade as expiry or bypass existing Branch/POP permission checks.
void (async () => {
  let state='store', reads=0;
  const session={staffId:7,role:'staff',permissions:[]};
  const route={};
  const js=ts.transpileModule(fs.readFileSync('app/routes/network-olt-dashboard.tsx','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
  }).outputText;
  vm.runInNewContext(js,{
    exports:route,Response,URL,
    require(name){
      if(name==='../components/OptionalModuleBoundary')return {OptionalModuleBoundary:unexpected};
      if(name==='./network-olt-switch.css')return {};
      if(name==='../lib/olt-network-health.server')return scopedOltFixture(session);
      if(name==='react/jsx-runtime')return require(name);
      if(name==='react-router')return {redirect:location=>new Response(null,{status:302,headers:{Location:location}})};
      if(name.endsWith("/UnifiedSearchBar"))return require("./unified-search-fixture.cjs");
      if(name==='../components/UiText'||name==='../components/network-management-nav.css'||name==='../lib/use-ui-language')return {};
      if(name==='../lib/auth.server')return {
        async getStaffSession(_env,_request,touch,options){
          assert.equal(touch,false);
          assert.equal(options?.throwOnError,true);
          if(state==='store')throw Error('Private session-store failure');
          return state==='expired'?null:session;
        },
        hasPermission:(s,p)=>s.permissions.includes(p),
      };
      if(name.endsWith('/UnifiedSearchBar'))return sharedSearch;
      throw Error('Unexpected import: '+name);
    },
  });
  const env={DB:{prepare(sql){
    assert.match(sql,/^SELECT /);
    reads++;
    return scopedOltQuery(sql,[41,43]);
  }}};
  const load=()=>route.loader({request:new Request('https://erp.jupiterbd.net/network/olt-dashboard'),context:{cloudflare:{env}}});
  let unavailable;
  try {await load();} catch(error){unavailable=error;}
  assert.ok(unavailable instanceof Response);
  assert.equal(unavailable.status,503);
  assert.equal(unavailable.headers.get('Cache-Control'),'private, no-store');
  assert.equal(await unavailable.text(),'Session verification temporarily unavailable; retry shortly');
  state='expired';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===302&&error.headers.get('Location')==='/login');
  state='healthy';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===403);
  assert.equal(reads,0);
  for(const [role,permissions,manage,customer] of [
    ['staff',['network.olt.view'],false,false],
    ['staff',['network.olt.view','network.olt.manage','customers.view'],true,true],
    ['admin',[],true,false],
    ['admin',['customers.view'],true,true],
    ['super_admin',['customers.list'],true,true],
  ]){
    session.role=role;session.permissions=permissions;
    const result=await load();
    assert.equal(result.olts.length,0);
    assert.equal(result.canManage,manage);
    assert.equal(result.canCustomerDetails,customer);
  }
  assert.equal(reads,5);
  console.log('PASS OLT Dashboard: temporary session outage, actual expiry, permission denial and scoped authorized reads.');
})().catch(error=>{console.error(error);process.exitCode=1;});


// Traffic Graphs menu: an auth-store outage must not masquerade as expiry.
// Keep the existing category permission order and do not refresh idle TTL.
void (async () => {
  let state='store';
  const session={staffId:7,role:'staff',permissions:[]};
  const route={};
  const js=ts.transpileModule(fs.readFileSync('app/routes/network-traffic-graphs.tsx','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
  }).outputText;
  vm.runInNewContext(js,{
    exports:route,Response,URL,
    require(name){
      if(name==='react'||name==='react/jsx-runtime')return require(name);
      if(name==='react-router')return {redirect:location=>new Response(null,{status:302,headers:{Location:location}})};
      if(name==='../lib/use-ui-language'||name==='../lib/traffic-graph'||name==='../components/network-management-nav.css')return {};
      if(name==='../lib/auth.server')return {
        async getStaffSession(_env,_request,touch,options){
          assert.equal(touch,false);
          assert.equal(options?.throwOnError,true);
          if(state==='store')throw Error('Private session-store failure');
          return state==='expired'?null:session;
        },
        hasPermission:(s,p)=>s.permissions.includes('*')||s.permissions.includes(p),
      };
      if(name.endsWith('/UnifiedSearchBar'))return sharedSearch;
      throw Error('Unexpected import: '+name);
    },
  });
  const load=()=>route.loader({request:new Request('https://erp.jupiterbd.net/network/traffic-graphs'),context:{cloudflare:{env:{}}}});
  let unavailable;
  try {await load();} catch(error){unavailable=error;}
  assert.ok(unavailable instanceof Response);
  assert.equal(unavailable.status,503);
  assert.equal(unavailable.headers.get('Cache-Control'),'private, no-store');
  assert.equal(await unavailable.text(),'Session verification temporarily unavailable; retry shortly');
  state='expired';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===302&&error.headers.get('Location')==='/login');
  state='healthy';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===403);
  for(const [permissions,expected] of [
    [['network.switch.view'],'switch'],
    [['network.olt.view','network.switch.view'],'olt'],
    [['network.mikrotik.view','network.olt.view'],'mikrotik'],
    [['*'],'mikrotik'],
  ]){
    session.permissions=permissions;
    assert.equal((await load()).defaultType,expected);
  }
  console.log('PASS Traffic Graphs loader: retryable session outage, actual expiry, RBAC and category order.');
})().catch(error=>{console.error(error);process.exitCode=1;});

// OLT discovery and SNMP monitoring preserve sessions during auth-store failures.
// Exercise real loaders; ensure failed authorization cannot reach inventory queries.
void (async () => {
  for (const [path,allowed] of [
    ['network-olt-router-discovery','network.switch.view'],
    ['network-olt-snmp-monitoring','network.olt.view'],
  ]) {
    let state='store', reads=0, allowOptical=false;
    const session={staffId:7,role:'staff',permissions:[]};
    const route={};
    const js=ts.transpileModule(fs.readFileSync('app/routes/'+path+'.tsx','utf8'),{
      compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
    }).outputText.replace(/import\.meta\.glob\([^)]*\)/g,'({})');
    vm.runInNewContext(js,{
      exports:route,Response,URL,
      require(name){
        if(name==='../components/OptionalModuleBoundary')return {OptionalModuleBoundary:unexpected};
        if(name==='./network-olt-switch.css'&&path==='network-olt-snmp-monitoring')return {};
        if(name==='../components/use-staff-list-refresh'&&path==='network-olt-snmp-monitoring')return autoSyncHook;
        if(name==='../lib/module-access.server'&&path==='network-olt-snmp-monitoring')return {moduleGate:async()=>null};
        if(name==='../lib/olt-optical-monitor-module.server'&&path==='network-olt-snmp-monitoring'){
          const api={},fresh={};
          const read=file=>ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
          vm.runInNewContext(read('src/modules/olt-optical-monitor/freshness.ts'),{exports:fresh});
          vm.runInNewContext(read('src/modules/olt-optical-monitor/reader.server.ts'),{exports:api,Response,URL,require:n=>{assert.equal(n,'./freshness');return fresh;}});
          return {oltOpticalMonitorReader:async allow=>api.createOpticalMonitorReader({...scopedOltFixture(session,allowOptical),allow})};
        }
        if(name==='../lib/olt-network-health.server'&&path==='network-olt-snmp-monitoring')return {
          readHardwareHealth:(...args)=>scopedOltFixture(session,allowOptical).readHardwareHealth(...args),
          readWeakOptics:()=>{throw Error('Unexpected weak optics read')}
        };
        if(name==='react'||name==='react/jsx-runtime')return require(name);
        if(name==='react-router')return {redirect:location=>new Response(null,{status:302,headers:{Location:location}})};
        if(name==='../../src/core/eventBus'&&path==='network-olt-snmp-monitoring'){
          const source=fs.readFileSync('src/core/eventBus.ts','utf8');
          const api={};
          vm.runInNewContext(ts.transpileModule(source,{
            compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
          }).outputText,{exports:api});
          assert.equal(typeof api.liveState,'function');
          return api;
        }
        if(['../components/UiText','../components/RouterTopologyPanel','../lib/network-vendor','../lib/use-ui-language','../lib/use-network-label','../lib/ecom-olt-policy'].includes(name))return {};
        if(name==='../lib/auth.server')return {
          async getStaffSession(_env,_request,touch,options){
            assert.equal(touch,false);
            assert.equal(options?.throwOnError,true);
            if(state==='store')throw Error('Private session-store failure');
            return state==='expired'?null:session;
          },
          hasPermission:(s,p)=>s.permissions.includes(p),
        };
        if(name.endsWith('/UnifiedSearchBar'))return sharedSearch;
      throw Error('Unexpected import: '+name);
      },
    });
    const stop=new Error('Authorized discovery inventory query reached');
    const env={DB:{prepare(sql){
      reads++;
      if(path==='network-olt-snmp-monitoring')return scopedOltQuery(sql,[41]);
      assert.match(sql,/staff_branch_scopes/);
      assert.match(sql,/pop_id IS NULL OR (s|sc)\.pop_id=d\.pop_id/);
      if(path==='network-olt-router-discovery')throw stop;
      return {bind(admin,id){
        assert.equal(admin,0);assert.equal(id,7);
        return {all:async()=>({results:[]})};
      }};
    }}};
    const load=()=>route.loader({request:new Request('https://erp.jupiterbd.net/'+path),context:{cloudflare:{env}}});
    let unavailable;
    try {await load();} catch(error){unavailable=error;}
    assert.ok(unavailable instanceof Response);
    assert.equal(unavailable.status,503);
    assert.equal(unavailable.headers.get('Cache-Control'),'private, no-store');
    assert.equal(await unavailable.text(),'Session verification temporarily unavailable; retry shortly');
    state='expired';
    await assert.rejects(load(),error=>error instanceof Response&&error.status===302&&error.headers.get('Location')==='/login');
    state='healthy';
    await assert.rejects(load(),error=>error instanceof Response&&error.status===403);
    assert.equal(reads,0);
    session.permissions=[allowed];
    if(path==='network-olt-router-discovery')await assert.rejects(load(),error=>error===stop);
    else {await assert.rejects(load(),error=>error instanceof Response&&error.status===403);assert.equal(reads,0);allowOptical=true;const data=await load();assert.equal(data.olts.length,0);assert.equal(data.viewer,session.staffId);}
    assert.equal(reads,1);
  }
  console.log('PASS OLT discovery and SNMP monitoring: retryable session outage, real expiry, RBAC and scoped inventory entry.');
})().catch(error=>{console.error(error);process.exitCode=1;});

// Cloud IP Log report and exports share logContext. A storage outage must not
// masquerade as expiry, and a read-only report must not refresh the idle TTL.
void (async () => {
  const route={},calls=[];
  let state='store',parsed=0;
  const session={staffId:7,role:'staff',permissions:[]};
  const js=ts.transpileModule(fs.readFileSync('app/lib/cloud-ip-log.server.ts','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText;
  vm.runInNewContext(js,{
    exports:route,Response,URL,
    require(name){
      if(name==='./auth.server')return {
        async getStaffSession(_env,_request,touch,options){
          calls.push([touch,options?.throwOnError]);
          if(state==='store'){
            if(options?.throwOnError)throw Error('Private session-store failure');
            return null;
          }
          return state==='expired'?null:session;
        },
        hasPermission:(s,p)=>s.permissions.includes(p),
      };
      if(name==="./btrc-reporting.server")return {requireBtrcTenant:async()=>{}};
      if(name==='./cloud-ip-log-query')return {parseLogFilters(params){parsed++;return {source:params.get('source')};}};
      throw Error('Unexpected import: '+name);
    },
  });
  const env={DB:{prepare(){throw Error('Unexpected report query');}}};
  const load=(exporting=false)=>route.logContext({request:new Request('https://erp.jupiterbd.net/cloud-ip-log-report?source=flows'),context:{cloudflare:{env}}},exporting);
  for(const exporting of [false,true]){
    state='store';
    await assert.rejects(()=>load(exporting),asyncError=>asyncError instanceof Response&&asyncError.status===503&&asyncError.headers.get('Cache-Control')==='private, no-store');
    state='expired';
    await assert.rejects(()=>load(exporting),error=>error instanceof Response&&error.status===401);
  }
  state='healthy';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===403);
  session.permissions=['btrc.accounting.view'];
  await assert.rejects(()=>load(true),error=>error instanceof Response&&error.status===403);
  assert.equal(parsed,0);
  const view=await load();
  assert.equal(view.admin,false);assert.equal(view.canExport,false);assert.equal(view.filters.source,'flows');
  session.permissions.push('btrc.accounting.export');
  assert.equal((await load(true)).canExport,true);
  assert.equal(parsed,2);
  for(const call of calls)assert.deepEqual(call,[false,true]);
  console.log('PASS Cloud IP Log context: retryable outage, genuine expiry, view/export permissions and no idle TTL refresh.');
})().catch(error=>{console.error(error);process.exitCode=1;});

require("node:child_process").execFileSync(process.execPath,["scripts/test-olt-pon-review.cjs"],{stdio:"inherit"});
