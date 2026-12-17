import assert from "node:assert/strict";
import { createRequire } from "node:module";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  stdin: {
    contents: `export { MasterSettingsWorkspace } from "./app/components/MasterSettingsWorkspace";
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
const { MasterSettingsWorkspace, MasterPanelLink, GeneralSettings, UiLanguageContext } = compiled.exports;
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
assert.match(home, /আর্থিক বিভাগ/);
assert.match(home, /আদায় নিয়ন্ত্রণ/);
assert.match(home, /href="\/settings\/customizer\?tab=menu"/);
assert.match(home, /href="\/backup-settings"/);
assert.doesNotMatch(home, /hidden-child|বন্ধ অপশন|Hidden child/);
assert.match(home, /<article data-native-page="true">/);
assert.match(home, /href="\/field\/tasks\?view=mine&amp;workspace=master#today"/);

for (const url of [
  "/settings/payments?tab=mfs",
  "/configuration/package",
  "/backup-settings",
  "/field/tasks?view=mine&workspace=master#today",
  "/customers?surface=%2Fcustomers&studio=configure",
]) {
  const section = page(url);
  assert.match(section, /data-master-settings-workspace/, url);
  assert.match(section, /aria-expanded="false"/, url);
  assert.match(section, /href="\/settings\/master"/, url);
  assert.match(section, /data-native-page="true"/, url);
}
for (const html of [page("/field/tasks"), page("/customers?surface=%2Fcustomers"),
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
const providers = /href="\/modules\/sms\?surface=%2Fmodules%2Fsms&amp;studio=configure(?:&amp;workspace=master)?"/;
const smsSwitch = /href="\/modules\/settings(?:\?workspace=master)?#master-sms"/;
const ownerOverview = general(owner);
assert.match(ownerOverview, providers);
assert.match(ownerOverview, smsSwitch);
assert.match(ownerOverview, /প্রতিষ্ঠানের মেসেজ/);
assert.match(ownerOverview, /আদায় নিয়ন্ত্রণ/);
assert.match(ownerOverview, /href="\/settings\/payments\?tab=mfs"/);
assert.match(page("/settings/master", {shell:owner}), providers);
const disabled = {...owner,smsModuleEnabled:false,hiddenMenuPaths:["/modules/sms"]};
assert.match(general(disabled), smsSwitch);
assert.match(general(disabled), /OFF/);
assert.doesNotMatch(general(disabled), providers);
assert.doesNotMatch(page("/settings/master", {shell:disabled}), providers);
const restricted = {...owner,canManageSms:false,hiddenMenuPaths:["/modules/sms"]};
assert.doesNotMatch(general(restricted), smsSwitch);
assert.doesNotMatch(general(restricted), providers);
const hidden = {...owner,hiddenMenuPaths:["/modules/sms","/modules/settings","/settings/payments"]};
assert.doesNotMatch(general(hidden), /href="\/(?:modules\/(?:sms|settings)|settings\/payments)/);
assert.doesNotMatch(general({...owner,studioTools:[]}), providers);
assert.match(general({...owner,studioTools:undefined}), /href="\/modules\/sms"/);
console.log("PASS General Settings retains payment/MFS navigation, SMS switch access, scoped provider configuration, published labels and legacy menus");

const tenant = {...owner,platformOwner:false,delegatedStudio:false,tenantStudioTools:true,sessionPermissions:["*"],paymentTabs:{payments:true,mfs:true,settlements:true}};
const tenantHome=page("/settings/master",{shell:tenant});
assert.doesNotMatch(tenantHome,/settings\/customizer\?tab=menu/);
assert.doesNotMatch(tenantHome,/Open Mobile App|Download Android APK|Mobile app settings/);
assert.match(tenantHome,/settings\/payments\/bkash-paybill-v14/);
assert.match(tenantHome,/settings\/nocode-studio\?tab=text/);
assert.match(tenantHome,/settings\/nocode-studio\?tab=theme/);
assert.doesNotMatch(tenantHome,/settings\/nocode-studio\?tab=(?:inspect|menu|card|field)/);
console.log("PASS tenant wildcard cannot see platform menu; PayBill setup and narrow Theme/Dictionary remain accessible from Master.");
