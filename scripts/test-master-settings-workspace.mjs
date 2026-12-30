import assert from "node:assert/strict";
import { createRequire } from "node:module";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, Outlet, RouterProvider, useLocation } from "react-router";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  stdin: {
    contents: `export { MasterSettingsWorkspace } from "./app/components/MasterSettingsWorkspace";
      export { StudioWorkspace,useLocalSettingsControls,studioLink,nativeToolLink } from "./app/components/StudioWorkspace";
      export { StudioShell } from "./app/components/StudioShell";
      export { PublishedMenu } from "./app/components/PublishedUi";
      export { defaultMenu } from "./app/lib/ui-catalog";
      export { paymentsSuiteMenu, smsSuiteMenu } from "./app/lib/sidebar-menu";
      export { MasterPanelLink } from "./app/components/SettingsWorkspaceNav";
      export { default as GeneralSettings } from "./app/routes/settings.master";
      export { UiLanguageContext } from "./app/lib/ui-language-context";`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  jsx: "automatic",
  loader: { ".css": "empty" },
  external: ["react", "react/*", "react-router"],
  write: false,
});
const compiled = { exports: {} };
new Function("module", "exports", "require", outputFiles[0].text)(compiled, compiled.exports, createRequire(import.meta.url));
const { MasterSettingsWorkspace, MasterPanelLink, GeneralSettings, UiLanguageContext,
  PublishedMenu, defaultMenu, paymentsSuiteMenu, smsSuiteMenu, StudioWorkspace, useLocalSettingsControls, StudioShell, studioLink, nativeToolLink } = compiled.exports;
const h = React.createElement;

function node(key, routeKey, en, bn, children = [], visible = true) {
  return { key, routeKey, label: { en, bn }, children, visible, icon: "link" };
}
const menu = [
  node("group", null, "Finance Team", "আর্থিক বিভাগ", [
    node("payments", "settings-payments", "Payment controls", "আদায় নিয়ন্ত্রণ"),
    node("menu-editor", "settings-customizer", "My menu editor", "আমার মেনু"),
  ]),
  node("hidden-parent", null, "Hidden folder", "বন্ধ", [
    node("hidden-child", "staff-permissions", "Hidden child", "বন্ধ অপশন"),
  ], false),
  node("backup", "backup-settings", "Customer backup", "গ্রাহক ব্যাকআপ"),
  node("general", "settings", "Ordinary ERP settings", "সাধারণ ইআরপি সেটিংস"),
  node("sms", "modules-sms", "Tenant SMS", "প্রতিষ্ঠানের মেসেজ"),
];
const masterName = { key: "master", en: "Our control room", bn: "আমাদের নিয়ন্ত্রণ কক্ষ" };
const rootData = {
  platformOwner:true,
  menuTokens: { "/settings/master": masterName },
  studioTools: [{ href: "/customers", preview: true }],
};

function page(path, { enabled = true, language = "en", shell = rootData, general = false } = {}) {
  const data = { enterprise: [], sections: [
    {title:"Payment Gateways",description:"Payment configuration",to:"/settings/payments",show:true},
    {title:"MFS SMS",description:"Incoming payments",to:"/settings/payments?tab=mfs",show:true},
  ] };
  const router = createMemoryRouter([{
    id: "root", path: "/", loader: () => shell,
    element: h(UiLanguageContext.Provider, { value: language },
      h(MasterSettingsWorkspace, { menu, enabled }, h(Outlet))),
    children: [{
      id: "page", path: "*", loader: () => data,
      element: general ? h(GeneralSettings) : h("article", { "data-native-page": true },
        h(MasterPanelLink, { to: "/field/tasks?view=mine#today" }, "Field work")),
    }],
  }], { initialEntries: [path], hydrationData: { loaderData: { root: shell, page:data } } });
  try {
    return renderToStaticMarkup(h(RouterProvider, { router }));
  } finally {
    router.dispose();
  }
}

const home = page("/settings/master", { language: "bn" });
assert.match(home, /<h1>আমাদের নিয়ন্ত্রণ কক্ষ<\/h1>/);
assert.match(home, /aria-expanded="true"/);
assert.match(home,/class="settings-rail-layout" data-mobile-expanded="true"/);
assert.match(home,/id="master-settings-menu" class="settings-rail-nav"/);
assert.match(home,/class="master-workspace-panel settings-rail-panel"/);
assert.match(home, /আর্থিক বিভাগ/);
// Standalone suites must carry the original published labels, outside Master.
assert.doesNotMatch(home,/আদায় নিয়ন্ত্রণ|href="\/(?:settings\/)?payments/);
assert.match(home, /href="\/settings\/customizer\?tab=menu&amp;workspace=master"/);
assert.match(home, /href="\/backup-settings\?workspace=master"/);
assert.doesNotMatch(home, /hidden-child|বন্ধ অপশন|Hidden child/);
assert.match(home, /<article data-native-page="true">/);
assert.match(home, /href="\/field\/tasks\?view=mine&amp;workspace=master#today"/);

for (const url of [
  "/settings/payments?tab=mfs&workspace=master",
  "/configuration/package?workspace=master",
  "/backup-settings?workspace=master",
  "/field/tasks?view=mine&workspace=master#today",
  "/customers?surface=%2Fcustomers&studio=configure",
]) {
  const section = page(url);
  assert.match(section, /data-master-settings-workspace/, url);
  assert.match(section, /aria-expanded="false"/, url);
  // Desktop uses the same authorized navigation even on a selected native path;
  // the disclosure state only controls narrow/mobile presentation.
  assert.match(section,/class="settings-rail-layout" data-mobile-expanded="false"/,url);
  assert.match(section,/id="master-settings-menu" class="settings-rail-nav"/,url);
  assert.match(section, /href="\/settings\/master"/, url);
  assert.match(section, /data-native-page="true"/, url);
}
for (const html of [page("/configuration/package"),page("/configuration/zone"),page("/settings/customizer?tab=menu"),page("/backup-settings"),page("/staff-permissions"),page("/field/tasks"), page("/customers?surface=%2Fcustomers"),
  page("/settings/payments?workspace=master", { enabled: false })]) {
  assert.doesNotMatch(html, /data-master-settings-workspace/);
  assert.match(html, /href="\/field\/tasks\?view=mine#today"/);
}
console.log("PASS Master directory uses the visible tenant menu, keeps native tools inside the workspace, and preserves standalone operational and delegated access");

const smsTool = { href:"/modules/sms", preview:true, en:"SMS service & providers", bn:"এসএমএস সেবা ও প্রোভাইডার" };
const owner = {...rootData, canManageSms:true, smsModuleEnabled:true, studioTools:[smsTool], menuTokens:{
  ...rootData.menuTokens, "/modules/sms":menu[4].label, "/settings/payments":menu[0].children[0].label,
}};
const general = shell => page("/settings", {shell, general:true, language:"bn"});
function standalone(shell) {
  const defaults=defaultMenu();
  const adopted=smsSuiteMenu(paymentsSuiteMenu(menu,defaults),defaults);
  const items=adopted.filter(n=>n.routeKey==="payments"?
     !shell.hiddenMenuPaths?.includes("/settings/payments")&&!shell.hiddenMenuPaths?.includes("/payments"):
     n.routeKey==="modules-sms"&&shell.canManageSms&&shell.smsModuleEnabled&&!shell.hiddenMenuPaths?.includes("/modules/sms"));
  const router=createMemoryRouter([{path:"/",element:h(PublishedMenu,{items,lang:"bn",directory:{
    sections:[],analyzer:false,health:false,licenses:false,payments:true}})}]);
  try{return renderToStaticMarkup(h(RouterProvider,{router}))}finally{router.dispose()}
}
const ownerOverview = general(owner);
assert.match(ownerOverview, /আদায় নিয়ন্ত্রণ/);
assert.match(ownerOverview, /href="\/settings\/payments\?tab=mfs"/);
const providers=/href="\/modules\/sms"/;
const adopted=standalone(owner);
assert.match(adopted,providers);
assert.match(adopted,/প্রতিষ্ঠানের মেসেজ/);
// The standalone sidebar keeps the authorized gateway under Billing & Payment
// Settings; the legacy Payments label/link remains in the catalog/workspace
// above, not as a duplicate navigation item.
function assertGatewayOnly(html) {
  assert.doesNotMatch(html,/আদায় নিয়ন্ত্রণ|href="\/payments"/);
  assert.equal((html.match(/href="\/payments\?tab=gateways"/g) ?? []).length,1,"Exactly one authorized Payment Gateways link");
  assert.match(html,/data-sidebar-section="system"[\s\S]*?data-menu-key="section\.system\.settings"[\s\S]*?data-menu-key="section\.billing\.settings"[\s\S]*?href="\/payments\?tab=gateways"/);
}
assertGatewayOnly(adopted);
assert.equal(adopted.match(/href="\/modules\/sms"/g).length,1);
assert.doesNotMatch(ownerOverview,providers);
assert.doesNotMatch(page("/settings/master",{shell:owner}),providers);
const disabled={...owner,smsModuleEnabled:false,showSmsVisibilityControl:true,hiddenMenuPaths:["/modules/sms"]};
const switchOnly=page("/settings/master",{shell:disabled});
assert.match(switchOnly,/action="\/modules\/sms" method="post"/);
assert.match(switchOnly,/name="intent" value="update_sms_switch"/);
assert.match(switchOnly,/name="sms_module_enabled" value="1"/);
assert.doesNotMatch(switchOnly,providers);
assert.doesNotMatch(standalone(disabled),providers);
const restricted={...owner,canManageSms:false,hiddenMenuPaths:["/modules/sms"]};
assert.doesNotMatch(page("/settings/master",{shell:restricted}),/update_sms_switch|href="\/modules\/sms/);
assert.doesNotMatch(standalone(restricted),providers);
const hidden={...owner,hiddenMenuPaths:["/modules/sms","/modules/settings","/settings/payments"]};
assert.doesNotMatch(general(hidden),/href="\/(?:modules\/(?:sms|settings)|settings\/payments)/);
assert.doesNotMatch(standalone(hidden),/href="\/(?:modules\/sms|payments)/);
assert.doesNotMatch(standalone({...owner,hiddenMenuPaths:["/payments"]}),/href="\/payments(?:\?|")/);
assert.doesNotMatch(general({...owner,studioTools:[]}),providers);
assert.match(standalone({...owner,studioTools:undefined}),providers);
const grouped=page("/settings/master",{shell:{...owner,groupedSidebar:true}});
assert.doesNotMatch(grouped,/href="\/(?:backup-settings|payments|modules\/sms)/);
assert.match(grouped,/settings\/customizer\?tab=menu/);
const networkSettings=page("/backup-settings?workspace=master",{shell:{...owner,groupedSidebar:true}});
const backupRailLink=networkSettings.match(/<a[^>]*href="\/backup-settings\?workspace=master"[^>]*>/)?.[0];
assert.ok(backupRailLink,"Authorized backup rail link");
assert.match(backupRailLink,/aria-current="page"/);
assert.doesNotMatch(networkSettings,/href="\/settings\/customizer|href="\/payments|href="\/modules\/sms/);
console.log("PASS standalone SMS and Payments, legacy labels and bookmarks, owner-only visibility controls and ancestor deny");

const tenant = {...owner,platformOwner:false,delegatedStudio:false,tenantStudioTools:true,sessionPermissions:["*"],paymentTabs:{payments:true,mfs:true,settlements:true}};
const tenantHome=page("/settings/master",{shell:tenant});
assert.doesNotMatch(tenantHome,/settings\/customizer\?tab=menu/);
assert.doesNotMatch(tenantHome,/Open Mobile App|Download Android APK|Mobile app settings/);
assert.doesNotMatch(tenantHome,/href="\/(?:settings\/)?payments/);
assertGatewayOnly(standalone(tenant));
assert.match(page("/settings/payments/bkash-paybill-v14",{shell:tenant}),/data-native-page="true"/);
assert.match(tenantHome,/settings\/nocode-studio\?tab=text/);
assert.match(tenantHome,/settings\/nocode-studio\?tab=theme/);
assert.doesNotMatch(tenantHome,/settings\/nocode-studio\?tab=(?:inspect|menu|card|field)/);
console.log("PASS tenant wildcard cannot see platform menu; PayBill retains its native route and scoped Theme/Dictionary stay in Master.");

// The root wraps native pages whenever a permitted tool exists. Exercise the
// real wrapper with populated owner catalog as well as tenant/staff grants.
const nativePaths=["/configuration/package","/configuration/zone","/configuration/box","/customers","/billing/list","/network/devices","/modules/mikrotik","/settings","/settings/master"];
function nativeChild(){const configured=useLocalSettingsControls(),{pathname}=useLocation();return h("article",{"data-native-path":pathname,"data-configuring":String(configured)},h("input",{defaultValue:"unsaved fixture value"}));}
function studioFrame(path,role,language){
 const shell={platformOwner:role==="owner",delegatedStudio:false,sessionRole:role==="owner"?"super_admin":role==="tenant"?"admin":"staff",
  sessionPermissions:role==="owner"?["*"]:role==="tenant"?["roles.manage","settings.appearance.manage"]:["customers.view","billing.view","network.view"],
  studioPages:role==="owner"?Array.from({length:120},(_,i)=>({id:"/fixture-catalog/"+i,en:"Fixture route "+i,bn:"পরীক্ষা পাতা "+i})):[],
  studioTools:nativePaths.map((href,i)=>({id:"native-"+i,href,en:"Native tool",bn:"স্থানীয় টুল",preview:!href.startsWith("/configuration/")&&!href.startsWith("/settings"),groups:[href],permission:null}))};
 const router=createMemoryRouter([{id:"root",path:"/",element:h(UiLanguageContext.Provider,{value:language},
   h(StudioWorkspace,{tools:shell.studioTools,canAppearance:role!=="staff"},h(Outlet))),
   children:[{path:"settings/nocode-studio",element:role==="owner"?h(StudioShell,{active:"field"},h("section",{"data-explicit-studio":true},h("select",{"aria-label":"Select a page"},h("option",{value:"/customers"},"Clients")))):h("p",{"data-studio-denied":true},"Not authorized")},
    {path:"*",element:h(nativeChild)}]}],{initialEntries:[path],hydrationData:{loaderData:{root:shell}}});
 try{return renderToStaticMarkup(h(RouterProvider,{router}))}finally{router.dispose()}
}
for(const role of ["owner","tenant","staff"])for(const lang of ["en","bn"]){
 for(const path of nativePaths){
  if(role==="staff"&&(path.startsWith("/configuration")||path.startsWith("/settings")))continue;
  const html=studioFrame(path,role,lang);
  assert.match(html,/data-native-path=/);
  assert.match(html,/value="unsaved fixture value"/);
  assert.match(html,new RegExp('data-configuring="'+String(path==="/settings/master")+'"'));
  assert.doesNotMatch(html,/studio-native-nav|data-studio-workspace|studio-page-settings|fixture-catalog|href="\/settings\/nocode-studio\?tab=inspect&amp;surface=/,role+" "+lang+" "+path);
 }
 const native=studioFrame("/billing/list?studio=configure&surface=%2Fbilling%2Flist",role,lang);
 assert.match(native,/data-configuring="true"/);assert.doesNotMatch(native,/studio-native-nav|fixture-catalog/);
 const explicit=studioFrame("/settings/nocode-studio",role,lang);
 if(role==="owner"){assert.match(explicit,/studio-shell/);assert.match(explicit,/data-explicit-studio/);assert.match(explicit,/aria-label="Select a page"/);}
 else {assert.match(explicit,/data-studio-denied/);assert.doesNotMatch(explicit,/studio-shell|<select/);}
}
assert.equal(studioLink("/billing/list"),"/settings/nocode-studio?tab=inspect&surface=%2Fbilling%2Flist");
assert.equal(nativeToolLink({href:"/billing/list",preview:true},"/billing/list"),"/billing/list?surface=%2Fbilling%2Flist&studio=configure");
console.log("PASS real StudioWorkspace native route DOM/controls, owner catalog suppressed, explicit Studio/booking links kept, tenant/staff projection.");
