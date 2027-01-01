const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
execFileSync(process.execPath, ["scripts/test-owner-settings-menu.mjs"], { stdio: "inherit" });
const fs = require("node:fs"),
  path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const ts = require("typescript"),
  React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { MemoryRouter, matchRoutes } = require("react-router");

const modules = new Map();
function load(file) {
  if (modules.has(file)) return modules.get(file);
  const compiled = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  const exports = {};
  modules.set(file, exports);
  const resolve = (id) => {
    if(id.endsWith(".css"))return {};
    if (!id.startsWith(".")) return require(id);
    if (id.endsWith("/auth.server"))
      return {
        getStaffSession: async (env) => env.actor,
        hasPermission: (s, p) =>
          s.permissions.includes("*") || s.permissions.includes(p),
        isSameOrigin: () => true,
      };
    const base = path.resolve(path.dirname(file), id);
    for (const name of [
      base,
      base + ".ts",
      base + ".tsx",
      base + "/index.ts",
    ]) {
      if (!fs.existsSync(name) || !fs.statSync(name).isFile()) continue;
      if (name.endsWith(".json") || name.endsWith(".js")) return require(name);
      return load(name);
    }
    throw Error("Missing fixture dependency " + id);
  };
  Function("exports", "require", compiled)(exports, resolve);
  return exports;
}
const app = (file) => load(path.resolve("app", file));
const { defaultMenu, defaultUi, destinations, capability } =
  app("lib/ui-catalog.ts");
const { canonicalMenu, canonicalRoute, menuNodes,networkMenu,inventorySuiteMenu,isRetiredInventoryRoute,smsSuiteMenu,adoptMenuDestinations,addedMenuDestinations } = app("lib/sidebar-menu.ts");
const { PublishedMenu } = app("components/PublishedUi.tsx");
const { NetworkWorkspaceNav } = app("components/NetworkManagementNav.tsx");
const { UiEditor } = app("components/UiEditor.tsx");
const { sidebarPublication, editPage, persist, staffProjection } = app(
  "lib/ui-settings.server.ts",
);
const route = "settings-payments";
const item = (key, routeKey, children = [], visible = true) => ({
  key,
  routeKey,
  label: { en: key, bn: key },
  icon: "menu",
  children,
  visible,
});
const group = (children) => item("Settings", "modules-settings", children);
const suite=defaultMenu().find(n=>n.children.some(c=>c.key==='inventory.stock-serials'));
assert.ok(suite);
const oldInventory=item(suite.key,'modules-inventory',[item('saved-pos','inventory-pos',[],false),item('hidden-folder',null,[item('nested-catalog','inventory-industry')],false),item('old-purchase','modules-purchase')]);
const adopted=inventorySuiteMenu([oldInventory],defaultMenu());
const suiteNodes=menuNodes(adopted);
assert.equal(suiteNodes.filter(n=>n.routeKey==='inventory-pos').length,1);
assert.equal(suiteNodes.find(n=>n.key==='saved-pos').visible,false);
assert.equal(suiteNodes.filter(n=>n.routeKey==='modules-inventory').length,1);
assert.equal(destinations["inventory-customers"].path,"/inventory/customers");
assert.equal(destinations["settings-enterprise-control"].path,"/settings/enterprise-control");
assert.deepEqual(adopted[0].children.map(n=>n.label.en),[
 "Overview & Stock","Fast POS","Industry Catalog (25)","Stock-In & Serials","Vendors & Suppliers","Inventory Settings",
]);
const visibleInventory=renderToStaticMarkup(React.createElement(MemoryRouter,{initialEntries:["/modules/inventory?tab=vendors"]},
 React.createElement(PublishedMenu,{items:adopted,lang:"en"})));
assert.match(visibleInventory,/aria-current="page"[^>]* href="\/modules\/inventory\?tab=vendors"/);
assert.doesNotMatch(visibleInventory,/tab=pos|tab=catalog|Customers &amp; Campaigns/);
assert.ok(isRetiredInventoryRoute('modules-purchase'));
const flatInventory=inventorySuiteMenu([item('legacy-single-inventory','modules-inventory')],defaultMenu());
assert.equal(flatInventory[0].key,'legacy-single-inventory');
assert.equal(flatInventory[0].routeKey,null);
assert.deepEqual(flatInventory[0].children.map(n=>n.routeKey),suite.children.map(n=>n.routeKey));
assert.equal(menuNodes(flatInventory).filter(n=>n.routeKey==='modules-inventory').length,1);
const flatInventoryOff=inventorySuiteMenu([item('legacy-single-inventory','modules-inventory',[],false)],defaultMenu());
assert.equal(flatInventoryOff[0].children.some(n=>n.visible),false);

const one = item("one", route),
  two = item("two", route);
const duplicates = [
  group([one]),
  two,
  group([item("another", "settings-customizer")]),
];
function unique(items) {
  const nodes = menuNodes(items),
    routes = nodes.map((n) => n.routeKey).filter(Boolean);
  assert.equal(routes.length, new Set(routes).size);
  assert.equal(nodes.length, new Set(nodes.map((n) => n.key)).size);
}
const defaults = defaultMenu();
const sms=defaults.find(n=>n.routeKey==="modules-sms");
assert.ok(sms,"SMS is a standalone root menu");
assert.equal(menuNodes(defaults).filter(n=>n.routeKey==="modules-sms").length,1);
const legacySms=[{key:"legacy-settings",label:{en:"Settings",bn:"সেটিংস"},icon:"",routeKey:null,visible:false,children:[{...sms,visible:true}]}];
const promoted=smsSuiteMenu(legacySms,defaults);
assert.equal(promoted.filter(n=>n.routeKey==="modules-sms").length,1);
assert.equal(promoted.find(n=>n.routeKey==="modules-sms").visible,false,"Hidden ancestor remains OFF");
assert.equal(menuNodes(promoted).filter(n=>n.routeKey==="modules-sms").length,1);
assert.equal(smsSuiteMenu([],defaults).find(n=>n.routeKey==="modules-sms").visible,false,"A saved menu cannot gain permissions");
assert.ok(sms.label.bn.includes("এসএমএস"));

unique(defaults);
const {masterSettingsNavigation} = app("lib/master-settings-menu.ts");
{
  const home = item("renamed-owner-settings", "settings-master");
  const customSettings = [group([item("first","settings-payments"),home,
    item("saved-group",null,[item("second","settings-customizer")]),
    item("disabled-folder",null,[item("unlisted","settings-invoice-brand")],false)]),
    item("operations","customers",[item("moved","settings-automatic-activity")])];
  const workspace = masterSettingsNavigation(customSettings);
  assert.deepEqual(menuNodes(workspace.sidebar).map(n=>n.key),[home.key,"operations"]);
  assert.deepEqual(menuNodes(workspace.sections).map(n=>n.key),["Settings","first","saved-group","second","moved"]);
  assert.equal(customSettings[0].children.length,4);
  // Studio adoption retains the old Settings parent even after the native
  // SMS entry moved to the sidebar. Preserve its identity and actual grants.
  const studioSms={...sms,label:{en:"SMS Service",bn:"SMS সেবা"}};
  const payment=item("payments.workspace","payments");
  const adoptedSms=masterSettingsNavigation([group([home,studioSms]),payment]);
  assert.deepEqual(adoptedSms.sidebar.map(n=>n.routeKey),["settings-master","payments","modules-sms"]);
  assert.equal(adoptedSms.sidebar.at(-1).key,sms.key);
  assert.deepEqual(adoptedSms.sidebar.at(-1).label,sms.label);
  assert.ok(!menuNodes(adoptedSms.sections).some(n=>n.routeKey==="modules-sms"));
  assert.equal(menuNodes(adoptedSms.sidebar).filter(n=>n.routeKey==="modules-sms").length,1);
  const deniedSms=masterSettingsNavigation([group([home,{...studioSms,visible:false}]),payment]);
  assert.ok(!menuNodes(deniedSms.sidebar).some(n=>n.routeKey==="modules-sms"));
  const hiddenParent=masterSettingsNavigation([group([home,{...group([studioSms]),visible:false}]),payment]);
  assert.ok(!menuNodes(hiddenParent.sidebar).some(n=>n.routeKey==="modules-sms"));
  const noSms=masterSettingsNavigation([group([home]),payment]);
  assert.ok(!menuNodes(noSms.sidebar).some(n=>n.routeKey==="modules-sms"));
  const off = masterSettingsNavigation([group([one,{...home,visible:false}])]);
  assert.equal(off.master,undefined);
  assert.deepEqual(menuNodes(off.sidebar).map(n=>n.key),["Settings","one"]);
}
const networkAliases = [
  ["modules-network", "network-olt-router-discovery"],
  ["modules-network-router-topology", "network-router-topology"],
  ["network-olt-router-discovery-router-topology", "network-router-topology"],
  ["modules-mikrotik-telemetry-live-mikrotik-operations", "modules-mikrotik-telemetry-live"],
  ["modules-mikrotik-telemetry-setup-mikrotik-agent-setup", "modules-mikrotik-telemetry-setup"],
  ["network-packet-loss-targets", "network-packet-loss"],
];
for (const [alias, target] of networkAliases) {
  assert.equal(canonicalRoute(alias), target);
  const saved = [item("moved", alias), item("original", target,[item("child","my-profile")])];
  const [merged] = canonicalMenu(saved);
  assert.equal(merged.key,"moved");
  assert.equal(merged.routeKey,target);
  assert.equal(merged.children[0].key,"child");
  assert.equal(canonicalMenu([...saved,item("off",alias,[],false)])[0].visible,false);
}
const registeredRoutes = app("routes.ts").default.filter((entry) => entry.path !== "*");
for (const { path: href } of Object.values(destinations)) {
  assert.ok(matchRoutes(registeredRoutes, href), "Unregistered menu destination: " + href);
}
console.log("Registered sidebar and customizer destinations:", Object.keys(destinations).length);
const normalized = canonicalMenu(duplicates);
unique(normalized);
assert.deepEqual(
  normalized[0].children.map((n) => n.key),
  ["one", "another"],
);
assert.deepEqual(canonicalMenu(normalized), normalized);
const disabled = canonicalMenu([
  one,
  item("removed-group", null, [two], false),
]);
assert.equal(disabled[0].visible, false);
assert.equal(
  canonicalMenu([item("temporary", null, [one], false)])[0].children[0].visible,
  true,
);
const html = renderToStaticMarkup(
  React.createElement(
    MemoryRouter,
    null,
    React.createElement(PublishedMenu, { items: defaults, lang: "en" }),
  ),
);
const hrefs = Array.from(html.matchAll(/href="([^"]+)"/g), (m) => m[1]);
assert.equal(hrefs.length, new Set(hrefs).size);
// A generic Overview is represented by the same authorized parent landing.
// Named native child destinations still render independently.
assert.doesNotMatch(html,/>Overview<\/a>/);
// Branch & POPs lists exactly these sub-menus, in this order.
const branchSuite=["/branches","/pop/tariff-config","/pop/customers","/pop/transfers","/pop/bandwidth","/pop/wallets","/pop/renewals","/pop/sms"];
assert.deepEqual(hrefs.filter(path=>path==="/branches"||path.startsWith("/pop/")||path==="/finance/reseller-wallets"),branchSuite);
for(const name of ["All Branches &amp; POPs","Commission &amp; Tariff Plans","POP / Reseller Customers","Customer Transfers","Bandwidth Usage","Wallets &amp; Recharge","Day Renew &amp; Auto Commissions","SMS Wallet &amp; Pricing"])
  assert.ok(html.includes(">"+name+"</a>"),name);
assert.ok(menuNodes(defaults).some(n=>n.routeKey==="finance-reseller-wallets"),"Earlier pages keep their role grants");
for(const path of ["/modules/hr-payroll","/support","/modules/accounting"]){
  const parent=Array.from(html.matchAll(/<a[^>]*class="[^"]*j-nav-parent-landing[^"]*"[^>]*>/g),m=>m[0]);
  assert.ok(parent.some(a=>a.includes('href="'+path+'"')),"Generic parent remains a real landing: "+path);
}

assert.match(html,/href="\/customers"[^>]*>Client List<\/a><a[^>]*href="\/network\/online-clients"[^>]*>Client Monitoring List<\/a>/);
for(const path of ["/network/traffic-graphs","/network/packet-loss","/network/olt-dashboard","/network/ftth-gis","/network/devices","/support/noc","/network/collector"])
  assert.equal(hrefs.filter(h=>h===path).length,1,path);
for(const path of ["/network/collector/ubuntu","/settings/ai-constitution","/settings/security-audit-monitor","/storage-governance","/settings/disaster-recovery","/settings/cache-licenses","/settings/cache-enrollment","/system-hub"])assert.ok(!hrefs.includes(path),"Platform shortcut belongs to PIN Hub: "+path);
assert.equal((html.match(/data-network-section=/g)||[]).length,5,"Only five Network sidebar entries");
for(const section of ["Graphs","Ping","Monitoring","FTTH GIS Map","All Devices"])assert.ok(html.includes(section+"</a>"));
for(const route of ["/modules/mikrotik","/modules/switches","/modules/olts","/network/olt-router-discovery"])
  assert.equal(hrefs.includes(route),false,"Device tools are workspace tabs: "+route);
const retiredPaths=["/modules/mikrotik/telemetry/live","/modules/mikrotik/telemetry/setup"];
for(const path of retiredPaths)assert.equal(hrefs.includes(path),false);
for(const path of ["/network/ip-management","/settings/upstream-failover"]){
  assert.equal(hrefs.includes(path),false,"Collector contextual destinations do not add Settings sidebar entries");
  assert.ok(menuNodes(defaults).some(n=>destinations[n.routeKey]?.path===path),"Contextual visibility and policy metadata survives");
}
const savedShortcuts=[
  item("only-hidden",null,[item("setup","modules-mikrotik-telemetry-setup")]),
  item("old-live","modules-mikrotik-telemetry-live-mikrotik-operations",[item("allowed-child","network-packet-loss")])
];
const oldMarkup=renderToStaticMarkup(React.createElement(MemoryRouter,null,React.createElement(PublishedMenu,{items:canonicalMenu(savedShortcuts),lang:"en"})));
assert.doesNotMatch(oldMarkup,/only-hidden|href="[^"]*(?:telemetry|network\/devices)/);
assert.match(oldMarkup,/href="\/network\/packet-loss"/);
assert.equal(hrefs.includes("/modules/network"),false);
for(const [bookmark,target] of [
  ["/modules/network?router_id=7","/network/devices"],
  ["/modules/network?router_id=7#router-topology","/network/ftth-gis"],
  ["/network/packet-loss/targets","/network/packet-loss"],
  ["/network#olt-topology-details","/network/ftth-gis"],
  ["/network/ftth-gis","/network/ftth-gis"]
]){
  const markup=renderToStaticMarkup(React.createElement(MemoryRouter,{initialEntries:[bookmark]},React.createElement(PublishedMenu,{items:defaults,lang:"en"})));
  const activeLinks=Array.from(markup.matchAll(/<a\b[^>]*aria-current="page"[^>]*>/g),m=>m[0]);
  assert.equal(activeLinks.length,1,bookmark);
  assert.ok(activeLinks[0].includes('href="'+target+'"'),bookmark);
}
const deviceTabs=["/network/devices","/modules/mikrotik","/modules/switches","/modules/olts",
  "/network/olt-switch","/network/olt-router-discovery","/network/vpn-nodes"];
const gisTabs=["/network/ftth-gis","/network/optical-distribution","/network","/network/router-topology"];
for(const [bookmark,active,expected] of [
  ["/network/traffic-analytics","/network/traffic-analytics",3],
  ["/network/online-clients?q=abc","/network/online-clients",0],
  ["/modules/network?router_id=7","/network/olt-router-discovery",deviceTabs],
  ["/network/olt-snmp-monitoring","/network/olt-snmp-monitoring",3],
  ["/network#olt-topology-details","/network/ftth-gis",gisTabs],
  ["/network/ftth-gis","/network/ftth-gis",gisTabs],
  ["/network/optical-distribution","/network/optical-distribution",gisTabs],
  ["/modules/mikrotik/telemetry/setup","/modules/mikrotik",deviceTabs],
  ["/network/vpn-nodes","/network/vpn-nodes",deviceTabs],
]){
  for(const lang of ["en","bn"]){
    const tabs=renderToStaticMarkup(React.createElement(MemoryRouter,{initialEntries:[bookmark]},React.createElement(NetworkWorkspaceNav,{items:defaults,allowed:()=>true,role:"super_admin",permissions:["*"],lang})));
    const paths=Array.from(tabs.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g),m=>m[1]);
    if(Array.isArray(expected))assert.deepEqual(paths,expected,bookmark);
    else assert.equal(paths.length,expected,bookmark);
    const selected=Array.from(tabs.matchAll(/<a\b[^>]*aria-current="page"[^>]*>/g),m=>m[0]);
    if(expected===0){assert.equal(tabs,"",bookmark);continue;}
    assert.equal(selected.length,1,bookmark);
    assert.ok(selected[0].includes('href="'+active+'"'),bookmark);
    assert.match(tabs,/data-erp-style="network.workspace"/);
  }
}
// OFF must remove only the optical subtab; legacy GIS navigation and current link remain.
for(const lang of ["en","bn"]){
  const tabs=renderToStaticMarkup(React.createElement(MemoryRouter,{initialEntries:["/network/ftth-gis"]},React.createElement(NetworkWorkspaceNav,{items:defaults,allowed:path=>path!=="/network/optical-distribution",role:"super_admin",permissions:["*"],lang})));
  assert.deepEqual(Array.from(tabs.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g),m=>m[1]),gisTabs.filter(path=>path!=="/network/optical-distribution"));
  const selected=Array.from(tabs.matchAll(/<a\b[^>]*aria-current="page"[^>]*>/g),m=>m[0]);
  assert.equal(selected.length,1);assert.ok(selected[0].includes('href="/network/ftth-gis"'));
}
assert.match(html,/<a\b[^>]*href="\/customers"[^>]*>Client List<\/a>/);
assert.match(html,/<a\b[^>]*href="\/billing\/list"[^>]*>Billing List<\/a>/);
for(const target of ["/settings/list-layout/clients","/settings/list-layout/billing"]){
  assert.equal(hrefs.filter(h=>h===target).length,1);
}
assert.equal(hrefs.filter((h) => h === destinations.payments.path).length, 1);
assert.equal(hrefs.filter((h) => h === destinations[route].path).length, 0);
assert.equal(html.split('data-menu-key="nav0.11"').length-1,1);
assert.equal(html.includes('data-menu-key="nav0.4.settings"'),false,"Network has no Settings subgroup");
const settings=defaults.find(n=>n.routeKey==="modules-settings");
assert.deepEqual(settings.children.filter(n=>["network-collector","network-collector-ubuntu"].includes(n.routeKey)).map(n=>n.label.en),["Collector","Vendor MIB"]);
assert.equal(hrefs.filter((href) => href === "/reports/btrc-dis").length, 1);
const settingsPage = renderToStaticMarkup(
  React.createElement(MemoryRouter, { initialEntries: ["/payments"] },
    React.createElement(PublishedMenu, { items: defaults, lang: "en" })),
);
assert.match(settingsPage, /<a[^>]*aria-current="page"[^>]*href="\/payments"/);
assert.doesNotMatch(settingsPage, /<summary[^>]*>(?:(?!<\/summary>)[\s\S])*?<a\b/);
for (const [path,groupName] of [["/staff-permissions","Settings"],["/modules/reports","Report"]]) {
  const markup=renderToStaticMarkup(React.createElement(MemoryRouter,{initialEntries:[path]},React.createElement(PublishedMenu,{items:defaults,lang:"en"})));
  if(groupName==="Report"){
    const landing=Array.from(markup.matchAll(/<a[^>]*href="\/modules\/reports"[^>]*>/g),m=>m[0]);assert.equal(landing.length,1);assert.match(landing[0],/j-nav-parent-landing/);assert.match(landing[0],/aria-current="page"/);
    assert.match(markup,/<details[^>]* open=""[^>]*><summary aria-label="Report submenu">/);
  }else{
    assert.ok(markup.includes(groupName+"</span></summary>"));
    assert.match(markup,new RegExp('<details[^>]* open=""[^>]*><summary[^>]*>(?:(?!</summary>)[\\s\\S])*?<span class="j-nav-name"[^>]*>'+groupName+'</span></summary>'));
  }
}
const settingsAtGeneral = renderToStaticMarkup(
  React.createElement(MemoryRouter, { initialEntries: ["/settings"] },
    React.createElement(PublishedMenu, { items: defaults, lang: "en" }))
);
assert.ok(!/<summary\b[^>]*>(?:(?!<\/summary>)[\s\S])*?<a\b/.test(settingsAtGeneral), "The disclosure label and arrow must have one click target");
assert.match(settingsAtGeneral, /<details[^>]*open=""[^>]*><summary[^>]*>(?:(?!<\/summary>)[\s\S])*?>Settings</);
assert.equal((settingsAtGeneral.match(/href="\/settings"/g) || []).length, 1);
assert.equal((settingsAtGeneral.match(/href="\/modules\/settings"/g) || []).length, 1);
const config = defaultUi();
config.navigation.items = duplicates;
const organizer = renderToStaticMarkup(
  React.createElement(UiEditor, {
    section: "navigation",
    config,
    bn: false,
    canUpload: false,
    onChange() {},
  }),
);
assert.equal(
  (organizer.match(/<option[^>]*value="settings-payments"[^>]*selected/g) || [])
    .length,
  1,
);
assert.match(
  organizer,
  /<option[^>]*disabled[^>]*value="settings-payments"|<option[^>]*value="settings-payments"[^>]*disabled/,
);
for(const [alias] of networkAliases)assert.ok(!organizer.includes('value="'+alias+'"'));

const cacheMap = new Map();
const CACHE = {
  get: async (k) => (cacheMap.has(k) ? JSON.parse(cacheMap.get(k)) : null),
  put: async (k, v) => cacheMap.set(k, v),
};
function installation(tenant) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE tenant_installation_state(tenant_id TEXT);
    CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT);
    CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
    CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json);
    CREATE TABLE customers(id INTEGER PRIMARY KEY);
    CREATE TABLE invoices(id INTEGER PRIMARY KEY);
    CREATE TABLE payments(id INTEGER PRIMARY KEY);
    INSERT INTO staff VALUES(1,'Menu owner');`);
  sql.exec(fs.readFileSync("migrations/0153_erp_ui_customizer.sql", "utf8"));
  sql.prepare("INSERT INTO tenant_installation_state VALUES(?)").run(tenant);
  function prepare(statement, args = []) {
    const query = () => sql.prepare(statement);
    return {
      bind: (...v) => prepare(statement, v),
      async first(key) {
        const r = query().get(...args);
        return key ? (r?.[key] ?? null) : (r ?? null);
      },
      async all() {
        return { results: query().all(...args) };
      },
      async run() {
        const q = query();
        if (q.columns().length)
          return {
            results: q.all(...args),
            meta: { changes: sql.prepare("SELECT changes() n").get().n },
          };
        const r = q.run(...args);
        return { results: [], meta: r };
      },
    };
  }
  const DB = {
    prepare,
    async batch(stmts) {
      sql.exec("BEGIN");
      try {
        const results = [];
        for (const stmt of stmts) results.push(await stmt.run());
        sql.exec("COMMIT");
        return results;
      } catch (e) {
        sql.exec("ROLLBACK");
        throw e;
      }
    },
  };
  return {
    sql,
    DB,
    CACHE,
    PAYMENT_POLICY_MODE: "central_managed",
    PAYMENT_POLICY_DB: {},
    PAYMENT_POLICY_TENANT_ID: tenant,
    actor: { staffId: 1, role: "admin", permissions: ["*"] },
  };
}
const request = (env, op, config, base = null, version = 0, extra = {}) =>
  persist(
    env,
    new Request("https://example.test/api/ui-settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        op,
        config,
        base,
        version,
        requestId: crypto.randomUUID(),
        ...extra,
      }),
    }),
  );
async function main() {
  const a = installation("isp-a"),
    b = installation("isp-b");
  const ownerConfig=defaultUi();
  ownerConfig.navigation.items=[group([item("saved-general","settings"),item("saved-master","settings-master"),item("saved-audit","settings-security-audit-monitor",[],false)])];
  const ownerRoutes=async(owner,hidden=new Set())=>menuNodes((await staffProjection(a.DB,{role:"super_admin",permissions:["*"]},{revision:1,config:ownerConfig},()=>null,{},hidden,undefined,owner)).navigation.items).map(n=>n.routeKey);
  const ownerVisible=await ownerRoutes(true);
  assert.ok(ownerVisible.includes("settings-ai-constitution"));
  assert.ok(ownerVisible.includes("settings-ai-command-center"));
  assert.ok(!ownerVisible.includes("settings-security-audit-monitor"),"Explicit OFF remains hidden");
  assert.ok(!(await ownerRoutes(false)).includes("settings-ai-constitution"),"A tenant-scoped super admin does not adopt owner tools");
  assert.ok(!(await ownerRoutes(true,new Set(["/settings/ai-command-center"]))).includes("settings-ai-command-center"),"Existing feature and route deny remains authoritative");
  const removeNew=nodes=>nodes.filter(n=>!addedMenuDestinations.includes(n.routeKey)).map(n=>({...n,children:removeNew(n.children)}));
  const prior=removeNew(defaultMenu());
  const before=structuredClone(prior);
  const restored=adoptMenuDestinations(prior,defaultMenu());
  assert.deepEqual(prior,before,"Adoption must not mutate saved layout");
  for(const routeKey of addedMenuDestinations)assert.equal(menuNodes(restored).filter(n=>n.routeKey===routeKey).length,1,routeKey);
  assert.deepEqual(adoptMenuDestinations(restored,defaultMenu()),restored);
  const {groupSidebar}=app("../src/config/sidebarMenuConfig.ts");
  const grouped=groupSidebar(restored,[],destinations);
  assert.ok(menuNodes(grouped.find(n=>n.id==="billing").items).some(n=>n.routeKey==="finance-controls"),"Finance controls belongs to Billing & Accounts");
  assert.ok(menuNodes(grouped.find(n=>n.id==="network").items).some(n=>n.routeKey==="settings-cache-server"),"Cache setup belongs to Network settings");

  const deleted=adoptMenuDestinations(prior,defaultMenu(),{"settings-cache-server":["old-cache-settings"]});
  assert.ok(!menuNodes(deleted).some(n=>n.routeKey==="settings-cache-server"),"Previously removed link remains removed");
  const hiddenNetwork=structuredClone(prior);
  const networkIndex=hiddenNetwork.findIndex(n=>n.key==="nav0.4");
  const network=hiddenNetwork.splice(networkIndex,1)[0];
  hiddenNetwork.push(item("hidden-network-parent",null,[network],false));
  const hiddenAdoption=adoptMenuDestinations(hiddenNetwork,defaultMenu());
  assert.equal(menuNodes(hiddenAdoption).find(n=>n.routeKey==="network-cache-server").visible,false,"Relocated root cannot escape a hidden ancestor");
  const disabled=structuredClone(restored);
  menuNodes(disabled).find(n=>n.routeKey==="network-optical-distribution").visible=false;
  assert.equal(menuNodes(adoptMenuDestinations(disabled,defaultMenu())).find(n=>n.routeKey==="network-optical-distribution").visible,false);
  const previousConfig=defaultUi();previousConfig.navigation.items=prior;
  const projectNew=async(owner,hidden=new Set(),controls={})=>menuNodes((await staffProjection(a.DB,{role:"admin",permissions:["*"]},{revision:13,config:previousConfig},()=>null,controls,hidden,undefined,owner)).navigation.items).map(n=>n.routeKey);
  const hidden=new Set(["/network/cache-server","/network/optical-distribution"]);
  const projected=await projectNew(true,hidden);
  for(const key of ["settings-cache-server","settings-cache-licenses","settings-cache-enrollment","payments-transfers","finance-controls"])assert.ok(projected.includes(key),key);
  for(const key of ["network-cache-server","network-optical-distribution"])assert.ok(!projected.includes(key),key+" OFF");
  const tenant=await projectNew(false,hidden,{"menu.settings.cache-server":"default_off"});
  for(const key of ["settings-cache-server","settings-cache-licenses","settings-cache-enrollment"])assert.ok(!tenant.includes(key),key+" denied");
  const transferOff=structuredClone(previousConfig);transferOff.navigation.items=restored;
  menuNodes(transferOff.navigation.items).find(n=>n.routeKey==="payments-transfers").visible=false;
  assert.ok(!menuNodes((await staffProjection(a.DB,{role:"admin",permissions:["*"]},{revision:13,config:transferOff},()=>null)).navigation.items).some(n=>n.routeKey==="payments-transfers"));
  const noFinance=await staffProjection(a.DB,{role:"staff",permissions:["dashboard.view"]},{revision:13,config:previousConfig},()=>null,{},hidden);
  assert.ok(!menuNodes(noFinance.navigation.items).some(n=>["finance-controls","payments-transfers"].includes(n.routeKey)));
  const sql=new DatabaseSync(":memory:");
  sql.exec("CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT); CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER); INSERT INTO permissions VALUES(42,'cache.server.view','cache','view','Existing'); INSERT INTO role_permissions VALUES(2,42,0)");
  const migration=fs.readFileSync("migrations/2026-12-30-cache-permission-registry.sql","utf8");
  sql.exec(migration);sql.exec(migration);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM permissions").get().n,4);
  assert.equal(sql.prepare("SELECT id FROM permissions WHERE permission_key='cache.server.view'").get().id,42);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM role_permissions WHERE allowed=0").get().n,1);
  const {moduleAccess}=app("lib/module-access.server.ts");
  const access=await moduleAccess({PAYMENT_POLICY_MODE:"owner_standalone"});
  assert.equal(access.permissionAllowed("platform","cache.server.license"),false);
  assert.equal(access.permissionAllowed("","cache.server.license"),true);
  assert.equal(access.permissionAllowed("cache","cache.server.view"),true);
  console.log("PASS published menu adoption, route registration, OFF and role/owner guards, additive permission registry");
  const cfg = defaultUi();
  const monitor="/network/online-clients";
  const monitorSidebar=async(items,permissions,controls={})=>{
    const config=defaultUi();
    config.navigation.items=items;
    const staff=await staffProjection(a.DB,{role:"staff",permissions},{revision:1,config},
      path=>path.startsWith("/network")?"network.view":"customers.view",controls);
    return renderToStaticMarkup(React.createElement(MemoryRouter,{initialEntries:[monitor+"?q=test"]},
      React.createElement(PublishedMenu,{items:staff.navigation.items,lang:"en"})));
  };
  const grants=["network.view","customers.view"];
  for(const items of [[],structuredClone(defaults)]){
    const visible=await monitorSidebar(items,grants);
    assert.equal((visible.match(/href="\/network\/online-clients"/g)||[]).length,1);
    assert.equal((visible.match(/aria-current="page"/g)||[]).length,1);
    assert.match(visible,/<details[^>]*open=""[^>]*><summary data-menu-key="nav0\.1">/);
    for(const permissions of [["network.view"],["customers.view"],[]])
      assert.ok(!(await monitorSidebar(items,permissions)).includes(monitor));
    for(const key of ["nav0.4","nav0.4.graphs","nav0.4.3"])
      assert.ok(!(await monitorSidebar(items,grants,{["menu."+key]:"locked"})).includes(monitor));
  }
  const savedMonitor=structuredClone(defaults);
  const monitorNode=menuNodes(savedMonitor).find(n=>n.key==="nav0.4.3");
  monitorNode.label.en="Custom monitor";
  assert.ok((await monitorSidebar(savedMonitor,grants)).includes("Custom monitor"));
  monitorNode.visible=false;
  assert.ok(!(await monitorSidebar(savedMonitor,grants)).includes(monitor));
  const inactivePending="customers-inactive-pending", clientsDestination="/customers/inactive-pending";
  const legacyClientMenu=[item("nav0.1","customers",[item("saved-left","customers-left")])];
  const latestClientMenu=networkMenu(legacyClientMenu,defaults);
  assert.deepEqual(menuNodes(latestClientMenu).map(n=>n.routeKey),["customers","customers-left",inactivePending],"One new child; legacy route order and identities survive");
  assert.deepEqual(networkMenu(latestClientMenu,defaults),latestClientMenu,"The additive Clients menu is idempotent");
  const inactiveProjection=async (items,grants,controls={})=>{
    const config=defaultUi();config.navigation.items=items;
    const result=await staffProjection(a.DB,{role:"manager",permissions:grants},{revision:1,config},path=>path.startsWith("/customers")?"customers.view":null,controls);
    return menuNodes(result.navigation.items).some(n=>n.routeKey===inactivePending);
  };
  assert.equal(destinations[inactivePending].path,clientsDestination);
  assert.equal(await inactiveProjection(legacyClientMenu,["customers.view"]),true);
  assert.equal(await inactiveProjection(legacyClientMenu,[]),false);
  assert.equal(await inactiveProjection(legacyClientMenu,["customers.view"],{"menu.nav0.1.inactive-pending":"locked"}),false);
  const hiddenClients=structuredClone(latestClientMenu);hiddenClients[0].visible=false;
  assert.equal(await inactiveProjection(hiddenClients,["customers.view"]),false);
  const hiddenInactive=structuredClone(latestClientMenu);menuNodes(hiddenInactive).find(n=>n.routeKey===inactivePending).visible=false;
  assert.equal(await inactiveProjection(hiddenInactive,["customers.view"]),false,"An explicitly hidden destination is not appended a second time");
  const {initialItems}=app("lib/list-layout.ts");
  const denyStatus={version:2,revision:1,items:initialItems("clients").map(option=>option.id==="c22"?{...option,permission:"settings.private"}:option)};
  a.sql.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run("staff_list_layout_v1:clients",JSON.stringify(denyStatus));
  assert.equal(await inactiveProjection(legacyClientMenu,["customers.view"]),false,"A hidden source status grant hides the sidebar destination too");
  a.sql.prepare("DELETE FROM settings WHERE key=?").run("staff_list_layout_v1:clients");
  const legacyNetwork=[item("nav0.4","network",[
    item("nav0.4.monitoring",null,[item("saved-graph","network-traffic-graphs"),item("saved-optical","network-olt-snmp-monitoring")]),
    item("nav0.4.devices",null,[item("saved-router","modules-mikrotik")]),
    item("nav0.4.settings",null,[item("saved-collector","network-collector-ubuntu")],false),
    item("saved-extra","my-profile")
  ]),group([item("unchanged-general","settings")])];
  const reshaped=networkMenu(legacyNetwork,defaults);
  unique(reshaped);
  assert.deepEqual(networkMenu(reshaped,defaults),reshaped,"Network migration is idempotent");
  assert.equal(reshaped.find(n=>n.key==="nav0.4").children.length,5);
  assert.ok(menuNodes(reshaped).some(n=>n.key==="saved-graph"&&n.routeKey==="network-traffic-graphs"));
  assert.ok(menuNodes(reshaped).some(n=>n.key==="saved-extra"&&n.routeKey==="my-profile"));
  assert.equal(menuNodes(reshaped).find(n=>n.key==="saved-collector").visible,false);
  assert.equal(menuNodes(reshaped).find(n=>n.routeKey==="network-collector").visible,false,"New vendor entry respects the old hidden engine folder");
  assert.ok(menuNodes(reshaped).some(n=>n.key==="unchanged-general"));
  assert.equal(menuNodes(reshaped).filter(n=>n.routeKey==="network").length,1,"Legacy Network route becomes its original diagram tab");
  const legacyConfig=defaultUi();legacyConfig.navigation.items=legacyNetwork;
  const guarded=await staffProjection(a.DB,{role:"super_admin",permissions:["*"]},{revision:1,config:legacyConfig},()=>null,{"menu.nav0.4.monitoring":"locked"});
  assert.ok(!menuNodes(guarded.navigation.items).some(n=>["network-traffic-graphs","network-olt-snmp-monitoring"].includes(n.routeKey)),"Moving tabs cannot bypass an old folder policy");
  const readOnly=await staffProjection(a.DB,{role:"staff",permissions:["network.olt.view"]},{revision:0,config:defaultUi()},path=>path.includes("olt")?"network.olt.view":"settings.manage");
  assert.ok(!menuNodes(readOnly.navigation.items).some(n=>["network-collector","network-collector-ubuntu"].includes(n.routeKey)),"ISP staff cannot acquire engine controls from regrouping");
  const liveKey="modules-mikrotik-telemetry-live", oldKey=networkAliases[3][0];
  const savedUi=defaultUi();
  savedUi.navigation.items=[item("custom-live",liveKey),item("old-live",oldKey)];
  const snapshot={revision:1,config:savedUi};
  const deny=await staffProjection(a.DB,a.actor,snapshot,()=>null,{"menu.old-live":"locked"});
  assert.ok(!menuNodes(deny.navigation.items).some(n=>n.routeKey===liveKey));
  const {readMenu,revisionNavigation}=app("lib/sidebar-store.server.ts");
  const oldState={navigation:savedUi.navigation,aliases:{[oldKey]:["retired-live"]}};
  a.sql.prepare("INSERT INTO settings(key,value) VALUES(?,?)")
    .run("ui.sidebar.isp-a.revision.42",JSON.stringify(oldState));
  const upgraded=await readMenu(a.DB,"isp-a","revision.42",savedUi.navigation);
  assert.deepEqual(upgraded.navigation.items.map(n=>n.key),["custom-live"]);
  assert.deepEqual(new Set(upgraded.aliases[liveKey]),new Set(["custom-live","old-live","retired-live"]));
  const revision=revisionNavigation(upgraded.navigation,savedUi.navigation);
  assert.deepEqual(revision.items.map(n=>n.key),["custom-live","old-live"]);
  cfg.navigation.items = duplicates;
  const other = defaultUi();
  other.navigation.items = [item("only-b", "settings", [], false)];
  await request(a, "draft", cfg);
  await request(b, "draft", other);
  const edit = await editPage(a, a.actor);
  unique(edit.config.navigation.items);
  assert.equal(edit.version, 1);
  // A stale draft must not overwrite the winning organizer settings.
  await assert.rejects(request(a, "draft", other), (e) => e.status === 409);
  assert.deepEqual(
    (await editPage(a, a.actor)).config.navigation,
    edit.config.navigation,
  );
  await request(a, "publish", edit.config, null, 1);
  await request(b, "publish", other, null, 1);
  const oneA = await sidebarPublication(a),
    oneB = await sidebarPublication(b);
  assert.ok(oneA.aliases[route].includes("two"));
  assert.equal(oneA.revision, 1);
  assert.equal(oneB.revision, 1);
  assert.deepEqual(
    (await sidebarPublication(a)).config.navigation.items,
    normalized,
  );
  assert.equal(oneB.config.navigation.items[0].key, "only-b");
  assert.deepEqual([...cacheMap.keys()], [], "Published custom data and role visibility must not enter shared KV");
  await assert.rejects(
    sidebarPublication({ ...a, PAYMENT_POLICY_TENANT_ID: "isp-b" }),
    (e) => e.status === 403,
  );
  await assert.rejects(
    sidebarPublication({
      ...a,
      PAYMENT_POLICY_MODE: "owner_standalone",
      PAYMENT_POLICY_TENANT_ID: undefined,
      PAYMENT_POLICY_DB: undefined,
    }),
    (e) => e.status === 403,
  );
  const layout = structuredClone(edit.config);
  layout.navigation.items = [item("moved", null, [{ ...one, visible: false }])];
  await request(a, "publish", layout, 1);
  for (const role of ["admin", "branch", "pop", "staff"]) {
    const actor = {
      role,
      permissions: role === "admin" ? ["*"] : ["payments.settlement.view"],
    };
    const project = (s, controls = {}) =>
      staffProjection(
        a.DB,
        actor,
        s,
        (p) =>
          p === destinations.payments.path
            ? "payments.settlement.view"
            : "settings.manage",
        controls,
      );
    const off = await project(await sidebarPublication(a));
    assert.ok(
      !menuNodes(off.navigation.items).some((n) => n.routeKey === "payments"),
    );
    const on = await project(oneA);
    assert.equal(
      menuNodes(on.navigation.items).filter((n) => n.routeKey === "payments").length,
      1,
    );
    const locked = await project(oneA, { "menu.nav0.11.14": "locked" });
    assert.ok(
      !menuNodes(locked.navigation.items).some((n) => n.routeKey === "payments"),
    );
  }
  await request(a, "restore", layout, 2, 0, { restore: 1 });
  assert.deepEqual(
    (await sidebarPublication(a)).config.navigation.items,
    normalized,
  );
  const restricted = capability("menu", "nav0.11.14");
  a.sql
    .prepare("INSERT INTO permissions(id,permission_key) VALUES(710,?)")
    .run(restricted);
  a.sql.exec(
    "INSERT INTO erp_ui_capabilities VALUES('menu','nav0.11.14','view',710)",
  );
  const blocked = await staffProjection(
    a.DB,
    { role: "staff", permissions: ["payments.settlement.view"] },
    oneA,
    () => "payments.settlement.view",
  );
  assert.ok(
    !menuNodes(blocked.navigation.items).some((n) => n.routeKey === "payments"),
  );
  console.log(
    "PASS sidebar seed, rendered links, organizer choices, subgroup merge, OFF/ON and retired-key RBAC across four roles, isolated drafts, publication, cache and restore.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
