import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

const read = (path) => readFileSync(path, "utf8");
const shell = read("app/root.tsx");
const logo = read("public/jupiter-logo.svg");
const theme = read("app/styles/jupiter-reference-ui.css");
const add = read("app/routes/customers.new.tsx");
const edit = read("app/routes/customers.$customerId.edit.tsx");
const nidFields = read("app/components/CustomerNidDocuments.tsx");
const dashboard = read("app/routes/_index.tsx");

// The user's existing logo remains the source of truth for brand identity.
for (const word of [">JUP</text>", ">TER</text>", "ONLINE SERVICES", "YOUR DIGITAL DREAM"]) {
  assert.ok(logo.includes(word), "Existing Jupiter logo lost its identity: " + word);
}
assert.ok(shell.includes('"/jupiter-logo.svg?v=20261122-ref"'), "ERP sidebar must show the current versioned Jupiter logo asset");
assert.ok(shell.includes('className="j-brand-mark"'), "ERP sidebar logo needs a legible cropped identity mark");
assert.ok(shell.includes('<div className="j-brand-name">{brand?.companyName||"JupiterBD ERP"}</div>'), "Use the approved readable sidebar ERP wordmark");
assert.ok(theme.includes(".j-shell .j-brand-mark .j-brand-logo"), "Reference logo icon crop must override inline legacy styling");
assert.ok(theme.includes(".j-shell .j-brand-identity .j-brand-name"), "ERP wordmark must be readable at sidebar scale");
assert.ok(read("app/lib/ui-catalog.ts").includes('"/jupiter-logo.svg?v=20261122-ref"'), "Login must not reuse an outdated cached logo");

assert.ok(shell.includes('import "./styles/jupiter-reference-ui.css";'), "Reference styles must load in the existing ERP layout");

// No replacement form, action route or separate submission endpoint is introduced.
assert.equal(add.split('<Form method="post" encType="multipart/form-data"').length - 1, 1, "New Customer must keep its one multipart form");
assert.equal((edit.match(/<Form\b[^>]*\bclassName="customer-edit-form"\s+method="post"\s+encType="multipart\/form-data"/g)||[]).length, 1, "Edit Customer must keep its one multipart form");
for (const section of ["Personal Information", "Contact Information", "Network & Product Information", "Service Information"]) {
  assert.ok(read("app/lib/customer-entry.ts").includes('"'+section+'"') && add.includes("layout.sections.map("), "New Customer section missing: " + section);
}
for (const name of ["name","phone","username","client_code","package_id","pppoe_secret","customer_photo","registration_form_photo"]) {
  assert.ok(add.includes('name="' + name + '"'), "Existing new-client field missing: " + name);
  assert.ok(edit.includes('name="' + name + '"') || edit.includes('fieldNode("' + name + '"') || edit.includes('select("' + name + '"') || edit.includes('configuredSelect("' + name + '"'), "Existing edit-client field missing: " + name);
}
const workflow = read("app/components/ClientWorkflow.tsx");
const lifecycle = workflow.slice(workflow.indexOf("export function ClientLifecycleStatus("), workflow.indexOf("export function Cycle("));
for (const form of [add, edit]) {
  assert.equal((form.match(/billing_status:<ClientLifecycleStatus\b/g)||[]).length, 1, "Each form retains one shared billing status field");
  assert.ok(!form.includes('name="billing_status"') && !form.includes("<ClientStatus "), "No duplicate legacy status field");
}
assert.equal((lifecycle.match(/name="billing_status"/g)||[]).length, 1, "Shared selector retains exactly one named billing status value");
assert.ok(lifecycle.includes('name="billing_status" value={next.billing_status}'), "Shared selector submits the original billing status field");
assert.ok(add.includes("<CustomerNidDocuments") && edit.includes("<CustomerNidDocuments"), "Both multipart forms must render the shared NID fields");
for (const name of ["nid_photo", "nid_back_photo"]) {
  assert.equal(nidFields.split('name="' + name + '"').length - 1, 1, "Each NID side must have exactly one named upload control");
}
assert.ok(add.includes("<CustomerKycOcr"), "Existing Smart KYC was removed from New Customer");
assert.ok(edit.includes("<CustomerKycOcr"), "Existing Smart KYC was removed from Edit Customer");
assert.ok(add.includes("<CustomerMapPicker"), "Existing New Customer map was removed");
assert.ok(edit.includes("<CustomerMapPicker"), "Existing Edit Customer map was removed");
assert.ok(add.includes('className="new-customer-action-bar"'), "New Customer Save footer missing");
// Owner request #826 replaces the former tabbed layout with the configured Add layout.
assert.ok(edit.includes('className="new-customer-action-bar"'), "Edit uses the Add Customer Save footer");
assert.ok(edit.includes('layout.sections.map(') && edit.includes('layout.fields.filter(f=>f.section===section&&!f.hidden)'), "Edit must follow the same published section order and field visibility");
assert.ok(edit.includes('name="entry_revision" value={layout.revision}'), "Edit must submit the current layout revision");
assert.ok(edit.includes('(hidden?current[key]:form.get(key)) ?? (parity?current[key]??"":"")'), "Omitted profile fields must retain existing values");
assert.ok(edit.includes('parity&&!visible("is_vip")?Number(current.is_vip||0)'), "Hidden VIP field must retain its saved state");
assert.ok(edit.includes('json_patch(COALESCE(customer_entry_values.custom_form_data'), "Custom fields must merge without replacing hidden data");
assert.ok(edit.includes('onSubmit={e=>{if(kycBusy)e.preventDefault();}}'), "Edit must prevent saving while KYC processing is running");
assert.ok(!edit.includes('data-edit-tab-panel="personal"'), "Edit must not use a different tabbed form");

// Screenshot composition, with real DB metrics rather than screenshot sample numbers.
for (const key of ["jbd-command-bar", "jbd-executive-grid", "jbd-command-mini", "jbd-reference-row", "jbd-operations-panels"]) {
  assert.ok(dashboard.includes(key), "Command Center section not retained: " + key);
}
assert.match(dashboard, /getDashboardStats\(db,\s*scopedSession,\s*\{customers:readCustomers,invoices:readBilling,payments:readBilling,support:readSupport,network:readNetwork,staff:readPayroll\}\)/, "Live dashboard metrics must retain authenticated Branch/POP scope and module read gates");
assert.match(dashboard, /const session = await getStaffSession\(env as AuthEnv,\s*request,\s*false,\s*\{throwOnError:true\}\)/, "Live dashboard principal must come from explicit server authentication (without treating KV/D1 outages as logout)");
assert.match(dashboard, /if\s*\(!session\)\s*throw new Response\(/, "Anonymous requests must stop before live dashboard reads");
assert.ok(theme.includes(".jbd-dashboard:not([data-theme=\"dark\"])"), "Dashboard must preserve dark-mode design");
assert.ok(theme.includes("@media(max-width:750px)"), "Client forms and dashboard must remain responsive");
assert.ok(theme.includes(".j-shell:not([data-theme=\"dark\"]) .j-sidebar"), "Branding must preserve dark theme overrides");
console.log("PASS: reference logo, live V3 dashboard, preserved create/edit forms, KYC, map, shared layout and responsive UI");

// Exercise actual published rules with both table density choices. Repeated
// data-list-col markers on grouped fields/avatar/traffic must not gain padding.
const publishedExports = {};
const require = createRequire(import.meta.url);
// Reference appearance fixture resolves the real locale catalog in isolation.
// Native Node ESM cannot resolve the Vite directory import ../locales.
function loadThemeFixture(path, deps = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(read(path), {
    fileName: path, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require(name) {
    if (!Object.hasOwn(deps, name)) throw new Error("Unexpected theme fixture dependency: " + name);
    return deps[name];
  }}, { filename: path });
  return exports;
}
const messages = loadThemeFixture("app/locales/index.ts", {
  "./en": loadThemeFixture("app/locales/en.ts"), "./bn": loadThemeFixture("app/locales/bn.ts"),
});
const sidebar = loadThemeFixture("app/lib/sidebar-menu.ts", {"../locales": messages});
vm.runInNewContext(ts.transpileModule(read("app/components/PublishedUi.tsx"), {
  fileName: "PublishedUi.tsx",
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText, {
  exports: publishedExports,
  require(name) {
    if (name === "react/jsx-runtime") return require(name);
    if (name === "react-router") return {};
    if (name === "./ReferenceDesign") return loadThemeFixture("app/components/ReferenceDesign.tsx", {react:require("react"),"react/jsx-runtime":require("react/jsx-runtime")});
    if (name === "./InventoryMenuIcon") return {}; // PublishedRules does not render menu icons.
    if (name === "./ModuleHealth") return loadThemeFixture("app/components/ModuleHealth.tsx", {react:require("react"),"react/jsx-runtime":require("react/jsx-runtime")});
    if (name === "../../src/config/sidebarMenuConfig") return loadThemeFixture("src/config/sidebarMenuConfig.ts", {"../../app/lib/sidebar-menu":sidebar});
    if (name === "../lib/sidebar-menu") return sidebar;
    if (name === "../lib/ui-navigation") return require("../app/lib/ui-navigation.ts");
    if (name === "../lib/inventory-navigation") return require("../app/lib/inventory-navigation.ts");
    if (name.endsWith("/ui-catalog")) return { routeKey: path => path.replace(/^\//, "").replace(/[^a-zA-Z0-9_.:-]/g, "-") };
    throw new Error("Unexpected published-rules dependency: " + name);
  },
});
function publishedDensity(path, clientDensity, billingDensity) {
  return publishedExports.PublishedRules({path, ui: {
    tables: [{key: "clients", density: clientDensity}, {key: "billing", density: billingDensity}],
    widgets: [], helpLocations: [], appearanceOverrides: [],
  }}).props.children;
}
for (const [clientDensity, billingDensity] of [["compact", "comfortable"], ["comfortable", "compact"]]) {
  for (const [path, density] of [["/customers", clientDensity], ["/billing/list", billingDensity]]) {
    const css = publishedDensity(path, clientDensity, billingDensity);
    const rule = css.match(/^([^{}]+)\{padding-block:(\d+)px!important\}$/);
    assert.ok(rule, "The selected route receives exactly one density rule");
    assert.equal(Number(rule[2]), density === "compact" ? 3 : 9, "Saved compact/comfortable density is preserved");
    const selectors = rule[1].split(",").map(selector => selector.trim());
    assert.ok(selectors.every(selector => /(?:^|\s)(th|td)\[data-(list-col|roster-group)\]$/.test(selector)), "Density targets cells only, never inner div/span/i visibility markers");
    assert.ok(selectors.includes("th[data-list-col]") && selectors.includes("td[data-list-col]"), "Original list cells retain density");
    assert.ok(selectors.some(selector => /^\.client-roster-table\s+td\[data-roster-group\]$/.test(selector)), "Grouped body cells receive density once");
  }
}
assert.equal(publishedDensity("/reports", "compact", "comfortable"), "", "An unrelated route does not inherit list density");
console.log("PASS: actual published density rules preserve compact/comfortable cell padding without padding grouped field or visibility wrappers");


