import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import { randomUUID } from "node:crypto";

// Run the actual import SQL in SQLite. Only staff authentication and D1 transport are substituted.
function moduleUnderTest(name, dependencies = {}) {
  const source = readFileSync(
    new URL("../app/lib/" + name + ".ts", import.meta.url),
    "utf8",
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  });
  const exports = {};
  Function(
    "exports",
    "require",
    outputText,
  )(exports, (key) => {
    assert.ok(Object.hasOwn(dependencies, key), "Unexpected dependency " + key);
    return dependencies[key];
  });
  return exports;
}
const common = moduleUnderTest("client-import");
const license = moduleUnderTest("commercial-license-scope.server", {
  "../config/modules.registry": moduleUnderTest("../config/modules.registry"),
});
const server = moduleUnderTest("client-import.server", {
  "./client-import": common,
  // The price lock has its own checks in test-branch-pop-suite.mjs.
  "./price-lock.server": {importBelowBuyRate: async () => false, mayOverridePrice: async () => false},
  "./auth.server": {
    hasPermission: (s, key) =>
      s.permissions.includes("*") || s.permissions.includes(key),
    isSameOrigin: () => true,
    getStaffSession: async (e) => e.staff,
  },
  "./enterprise-controls.server": {
    canManageFeatures: async (e) => e.head,
    featureEnabled: async (e) => e.wizard,
  },
  "./installation-identity.server": {
    installationTenant: async (e) => e.tenant,
  },
  "./commercial-license-scope.server": license,
});
const expected = {
  "ID/IP": "username",
  UserName: "username",
  "C.Code": "client_code",
  "Client Name": "name",
  Name: "name",
  Mobile: "phone",
  Zone: "zone",
  Package: "package_name",
  Speed: "speed",
  Profile: "profile",
  "M.Bill": "monthly_bill",
  "Ex.Date": "expire_date",
  "Exp.Date": "expire_date",
  BalanceDue: "balance_due",
  "B.Status": "billing_status",
};
for (const [column, field] of Object.entries(expected))
  assert.equal(common.detectField(column), field);
assert.deepEqual(
  common.suggestMapping(["Name (optional)", "Client Name", "Custom"]),
  ["name", "", ""],
);
assert.deepEqual(
  common.csvTable('Name,Mobile\r\n"Ahmed, Ali",01700000000\r\n', 1).rows,
  [["Ahmed, Ali", "01700000000"]],
);
assert.throws(() => common.csvTable("Name\nA\nB", 1), /limit/);
assert.deepEqual(
  common.normalizeRow({
    username: "0007",
    name: "Ali (optional)",
    Mobile: "1712345678",
    "Exp.Date": "28/02/2027",
  }),
  {
    row: {
      username: "0007",
      name: "Ali",
      phone: "01712345678",
      expire_date: "2027-02-28",
    },
    issues: [],
  },
);
assert.ok(common.normalizeRow({ phone: "01700000000" }).issues.length);
assert.ok(
  common.normalizeRow({ name: "N", "Ex.Date": "31/02/2027" }).issues.length,
);

const sqlite = new DatabaseSync(":memory:");
if (process.env.CLIENT_IMPORT_TEST_SCHEMA) {
  for (const item of JSON.parse(
    readFileSync(process.env.CLIENT_IMPORT_TEST_SCHEMA, "utf8"),
  ))
    sqlite.exec(item.sql);
  sqlite.exec(
    "INSERT INTO staff(id,name,email) VALUES(7,'Scope test','staff@example.test'); INSERT INTO branches(id,branch_code,name) VALUES(1,'test','Test branch'); INSERT INTO pops(id,pop_code,name,branch_id) VALUES(2,'p2','POP 2',1),(3,'p3','POP 3',NULL)",
  );
} else {
  sqlite.exec(`
    CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT NOT NULL,phone TEXT NOT NULL,mobile_number TEXT,username TEXT,pppoe_username TEXT,client_code TEXT UNIQUE,status TEXT DEFAULT 'active',archived_at TEXT,package_id INTEGER,mikrotik_router_id INTEGER,zone TEXT,branch_id INTEGER,pop_id INTEGER,email TEXT,address TEXT,monthly_bill REAL,mikrotik_profile TEXT,billing_status TEXT,billing_day INTEGER,expire_date TEXT,connection_date TEXT,updated_at TEXT);
    CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,price REAL,is_active INTEGER,mikrotik_router_id INTEGER);
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,host TEXT,username TEXT,password_ciphertext TEXT,branch_id INTEGER,pop_id INTEGER,is_active INTEGER DEFAULT 1);
    CREATE TABLE legacy_client_codes(client_code TEXT COLLATE NOCASE PRIMARY KEY,customer_id INTEGER);
    CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
    CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER,pop_id INTEGER);
    CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER,access_level TEXT DEFAULT 'full');
  `);
}
const migration = readFileSync(
  new URL("../migrations/2026-12-05-client-bulk-import.sql", import.meta.url),
  "utf8",
);
sqlite.exec(migration);
sqlite.exec(migration);
function prepare(sql, args = []) {
  return {
    bind: (...values) => prepare(sql, values),
    async all() {
      return { results: sqlite.prepare(sql).all(...args) };
    },
    async first(key) {
      const row = sqlite.prepare(sql).get(...args);
      return key ? (row?.[key] ?? null) : (row ?? null);
    },
    async run() {
      return { meta: sqlite.prepare(sql).run(...args) };
    },
  };
}
const db = {
  prepare,
  async batch(statements) {
    sqlite.exec("BEGIN");
    try {
      const results=[];for (const s of statements) results.push(await s.run());
      sqlite.exec("COMMIT");return results;
    } catch (e) {
      sqlite.exec("ROLLBACK");
      throw e;
    }
  },
};
const env = {
  DB: db,
  tenant: "tenant-a",
  staff: { staffId: 4, permissions: ["*"] },
  head: true,
  wizard: true,
};
const request = new Request("https://example.test/customers/bulk-import");
const access = () => server.importAccess(env, request);
const head = await access();
assert.equal(head.settings.max_bulk_import_rows, 5000);
assert.equal(head.settings.pdf_enabled, 0);
await assert.rejects(
  server.importAccess({ ...env, tenant: "tenant-b" }, request),
  (e) => e.status === 403,
);
sqlite.exec(
  "INSERT INTO erp_mikrotik_routers(id,name,host,username,password_ciphertext,branch_id,pop_id) VALUES (11,'R1','test','test','test',1,2),(12,'R2','test2','test','test',NULL,3); INSERT INTO staff_branch_scopes(staff_id,branch_id,pop_id) VALUES (7,1,2)",
);
const staff = {
  ...head,
  head: false,
  staff: { staffId: 7, permissions: ["customers.create", "customers.update"] },
};
const post = (actor, rows, options = {}) =>
  server.processChunk(actor, {
    operation: "commit",
    job_id: randomUUID(),
    format: "csv",
    offset: 0,
    total: rows.length,
    rows,
    ...options,
  });
const name = { name: "Only name", zone: "North", balance_due: "150.00" };
const id = randomUUID();
const first = await post(head, [name], { job_id: id });
assert.equal(first.rows[0].decision, "create");
const imported = sqlite.prepare("SELECT phone,mobile_number FROM customers WHERE client_code=?").get("IMP-" + id + "-1");
assert.equal(imported.phone, "");
assert.equal(imported.mobile_number, null);
assert.deepEqual(await post(head, [name], { job_id: id }), first);
assert.equal((await post(head, [name])).rows[0].decision, "skip");
await assert.rejects(
  post(head, [{ name: "changed" }], { job_id: id }),
  (e) => e.status === 409,
);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM customers").get().n, 1);
assert.equal(sqlite.prepare("SELECT zone FROM customers").get().zone, "North");
assert.equal(
  sqlite.prepare("SELECT balance_due FROM client_import_metadata").get()
    .balance_due,
  "150.00",
);
await assert.rejects(post(staff, [name]), (e) => e.status === 403);
await assert.rejects(
  post(staff, [name], { router_id: 12 }),
  (e) => e.status === 403,
);
await assert.rejects(
  post({ ...head, wizard: false }, [name]),
  (e) => e.status === 403,
);
await assert.rejects(
  post(head, [name], { format: "pdf" }),
  (e) => e.status === 403,
);
await assert.rejects(
  post(head, [name], { total: 5001 }),
  (e) => e.status === 400,
);
await assert.rejects(
  post(head, Array(251).fill(name)),
  (e) => e.status === 400,
);
const orig = { username: "000013", client_code: "00007", phone: "1712345678" };
assert.equal(
  (await post(staff, [orig], { router_id: 11 })).rows[0].decision,
  "create",
);
const got = sqlite
  .prepare(
    "SELECT branch_id,pop_id,phone,name FROM customers WHERE client_code='00007'",
  )
  .get();
assert.deepEqual(
  { ...got },
  { branch_id: 1, pop_id: 2, phone: "01712345678", name: "000013" },
);
assert.equal((await post(head, [orig])).rows[0].decision, "skip");
await assert.rejects(server.saveOptions(staff, {}), (e) => e.status === 403);
await server.saveOptions(head, {
  revision: 1,
  duplicate_mode: "update",
  pdf_enabled: true,
  max_bulk_import_rows: 5000,
});
const unrestricted = await access(),
  scoped = { ...staff, settings: unrestricted.settings };
assert.equal((await post(unrestricted, [name])).rows[0].decision, "review");
assert.equal(
  (
    await post(scoped, [{ ...orig, name: "Updated" }], {
      format: "pdf",
      router_id: 11,
    })
  ).rows[0].decision,
  "update",
);
assert.equal(
  sqlite.prepare("SELECT name FROM customers WHERE client_code='00007'").get()
    .name,
  "Updated",
);
assert.equal(
  (
    await post(
      {
        ...scoped,
        staff: { ...staff.staff, permissions: ["customers.create"] },
      },
      [orig],
      { router_id: 11 },
    )
  ).rows[0].decision,
  "review",
);
await post(unrestricted, [{ username: "outside" }], { router_id: 12 });
const foreign = await post(
  scoped,
  [{ username: "outside", name: "Cannot overwrite" }],
  { router_id: 11 },
);
assert.equal(foreign.rows[0].decision, "review");
assert.equal(
  sqlite.prepare("SELECT name FROM customers WHERE username='outside'").get()
    .name,
  "outside",
);
sqlite.exec(
  "UPDATE staff_branch_scopes SET access_level='read' WHERE staff_id=7",
);
await assert.rejects(
  post(scoped, [{ name: "Read only" }], { router_id: 11 }),
  (e) => e.status === 403,
);
sqlite.exec(
  "INSERT INTO staff_direct_pop_scopes(staff_id,pop_id) VALUES (7,3)",
);
assert.equal(
  (await post(scoped, [{ name: "Direct POP" }], { router_id: 12 })).rows[0]
    .decision,
  "create",
);
const batch = Array.from({ length: 250 }, (_, i) => ({
  username: "batch-" + i,
}));
const batchId = randomUUID(),
  opts = { job_id: batchId, total: 252 };
assert.equal((await post(unrestricted, batch, opts)).ready, 250);
const tail = await post(unrestricted, [batch[0], { username: "final" }], {
  ...opts,
  offset: 250,
});
assert.deepEqual(
  tail.rows.map((r) => r.decision),
  ["skip", "create"],
);
assert.equal(
  sqlite
    .prepare(
      "SELECT count(*) AS n FROM client_import_results WHERE payload!='{}'",
    )
    .get().n,
  0,
);
// A licence limit refuses the whole chunk, keeps existing clients and still allows updates.
const clients = () => sqlite.prepare("SELECT count(*) AS n FROM customers").get().n;
const saved = () => sqlite.prepare("SELECT count(*) AS n FROM client_import_results").get().n;
const installation = "https://isp.example.test";
const total = clients(), results = saved();
const limited = async (clientLimit, rows) => {
  license.rememberLicenseScope(installation, { tenantId: "tenant-a", expiryDate: "2099-01-01", modules: null, clientLimit });
  const { limit } = await server.importAccess({ ...env, ERP_INSTALL_ORIGIN: installation }, request);
  return post({ ...unrestricted, limit }, rows);
};
const refused = async (clientLimit, rows) => {
  const error = await limited(clientLimit, rows).then(() => null, (e) => e);
  assert.equal(error?.status, 409);
  assert.ok((await error.text()).includes(String(clientLimit)), "a clear client limit message");
};
await refused(total + 1, [{ username: "limit-1" }, { username: "limit-2" }]);
assert.deepEqual([clients(), saved()], [total, results]);
assert.equal((await limited(total + 1, [{ username: "limit-1" }])).rows[0].decision, "create");
await refused(total + 1, [{ username: "limit-2" }]);
for (const clientLimit of [total + 1, 1])
  assert.equal((await limited(clientLimit, [{ username: "final", name: "Limit " + clientLimit }])).rows[0].decision, "update");
await refused(1, [{ username: "limit-2" }]);
assert.equal(clients(), total + 1);
console.log(
  "PASS — headers, CSV, identifiers, validation, tenant binding, Branch/POP, PDF toggle, skip/update, retries, 250+2 atomic chunks and the licence client limit.",
);

// Router discovery imports use the observed service, mapping and package ID,
// rather than treating a Hotspot username as a legacy PPPoE username.
sqlite.exec(readFileSync("migrations/2026-12-05-mikrotik-sync-workspace.sql","utf8"));
for(const [table,column] of [["customers","protocol_type"],["packages","network_protocol"],["packages","mikrotik_profile_name"]]){
 if(!sqlite.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name=?").get(table,column))sqlite.exec("ALTER TABLE "+table+" ADD COLUMN "+column+" TEXT");
}
sqlite.exec(`INSERT INTO packages(id,name,price,is_active,mikrotik_router_id,network_protocol) VALUES
 (901,'PPP demo',100,1,11,'pppoe'),(902,'Hotspot demo',50,1,11,'hotspot'),(903,'Remote Hotspot',50,1,12,'hotspot');
 INSERT INTO mikrotik_sync_snapshots VALUES('tenant-a',11,'test-service-gen',datetime('now'),'fixture');
 INSERT INTO mikrotik_sync_objects VALUES
 ('tenant-a',11,'pppoe','service-ppp','shared',0,'test-service-gen'),
 ('tenant-a',11,'hotspot','service-hotspot','shared',0,'test-service-gen'),
 ('tenant-a',11,'hotspot','unmapped-hotspot','no-map',0,'test-service-gen'),
 ('tenant-a',11,'hotspot','stale-hotspot','changed',0,'test-service-gen');
 INSERT INTO mikrotik_sync_mappings VALUES
 ('tenant-a',11,'profile','shared',901),('tenant-a',11,'hotspot_profile','shared',902),
 ('tenant-a',11,'hotspot_profile','changed',902);`);
const discovery=(service,username,profile,package_id,operation='preview',job_id=randomUUID())=>
 server.processChunk(unrestricted,{operation,format:'rsc',job_id,router_id:11,offset:0,total:1,rows:[{username,name:username,profile,package_id}]},service);
const beforeDiscovery=sqlite.prepare('SELECT count(*) n FROM customers').get().n;
assert.equal((await discovery('hotspot','service-hotspot','shared',901)).review,1,'Same name PPP package cannot map Hotspot');
assert.equal((await discovery('hotspot','service-hotspot','shared',903)).review,1,'Other router package fails');
assert.equal((await discovery('hotspot','unmapped-hotspot','no-map',902)).review,1,'Missing observed service map fails');
assert.equal((await discovery('hotspot','service-hotspot','other-profile',902)).review,1,'Changed profile fails');
const hotspotJob=randomUUID();
assert.equal((await discovery('hotspot','service-hotspot','shared',902,'preview',hotspotJob)).ready,1);
assert.equal(sqlite.prepare('SELECT count(*) n FROM customers').get().n,beforeDiscovery);
assert.equal((await discovery('hotspot','service-hotspot','shared',902,'commit',hotspotJob)).ready,1);
const hs=sqlite.prepare("SELECT protocol_type,pppoe_username,package_id FROM customers WHERE username='service-hotspot'").get();
assert.equal(hs.protocol_type,'hotspot');assert.equal(hs.pppoe_username,null);assert.equal(hs.package_id,902);
assert.equal((await discovery('hotspot','service-hotspot','shared',902,'commit',hotspotJob)).ready,1);
assert.equal(sqlite.prepare("SELECT count(*) n FROM customers WHERE username='service-hotspot'").get().n,1);
assert.equal((await discovery('pppoe','service-ppp','shared',901,'commit')).ready,1);
const pp=sqlite.prepare("SELECT protocol_type,pppoe_username,package_id FROM customers WHERE username='service-ppp'").get();
assert.equal(pp.protocol_type,'pppoe');assert.equal(pp.pppoe_username,'service-ppp');assert.equal(pp.package_id,901);
const staleJob=randomUUID();
assert.equal((await discovery('hotspot','stale-hotspot','changed',902,'preview',staleJob)).ready,1);
sqlite.exec("UPDATE mikrotik_sync_mappings SET package_id=901 WHERE kind='hotspot_profile' AND name='changed'");
await assert.rejects(discovery('hotspot','stale-hotspot','changed',902,'commit',staleJob),e=>e.status===409);
assert.equal(sqlite.prepare("SELECT count(*) n FROM customers WHERE username='stale-hotspot'").get().n,0);
sqlite.exec("INSERT INTO mikrotik_sync_objects VALUES('tenant-a',11,'hotspot','mixed-good','shared',0,'test-service-gen')");
const mixedJob=randomUUID(),mixedRows=[{username:"mixed-good",profile:"shared",package_id:902},{username:"unmapped-hotspot",profile:"no-map",package_id:902}];
await assert.rejects(server.processChunk(unrestricted,{operation:"commit",format:"rsc",job_id:mixedJob,router_id:11,offset:0,total:2,rows:mixedRows},"hotspot"),e=>e.status===409);
assert.equal(sqlite.prepare("SELECT count(*) n FROM customers WHERE username IN ('mixed-good','unmapped-hotspot')").get().n,0,"No partial discovery import if one reviewed row changes");
console.log("PASS discovery service identity, exact current mapping, scope, read-only preview, stale mapping and idempotent typed imports");

// Exercise the real workspace route with local SQLite and a stubbed hardware
// authorization boundary. No transport, router, collector or external I/O.
sqlite.exec(`CREATE TABLE IF NOT EXISTS erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
 INSERT INTO mikrotik_sync_objects VALUES('tenant-a',11,'hotspot','route-guest','route-profile',0,'test-service-gen');`);
const routeExport={};
const routeCode=ts.transpileModule(readFileSync("app/routes/api.mikrotik.workspace.ts","utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const deny=(status,error)=>{throw Response.json({error},{status});};
const routeDeps={
 "../lib/auth.server":{getStaffSession:async()=>env.staff,hasPermission:()=>true,isSameOrigin:()=>true},
 "../lib/hardware-permissions":{hardwareAllowed:()=>true},
 "../lib/client-import.server":server,
 "../lib/mikrotik-workspace.server":{
  unavailable:deny,currentObjects:"mikrotik_sync_objects o JOIN mikrotik_sync_snapshots s USING(tenant_id,router_id,generation)",
  routerAccess:async(_env,_staff,id)=>{if(id!==11)deny(403,"Outside fixture scope");return {tenant:"tenant-a",router:{id,branch_id:1,pop_id:2},access:{head:true}};},
  workspacePolicy:async()=>({policy:{pull:true,push:false,tabs:["discovery","unmapped"]}}),requireTab:()=>{},
 },
 "../lib/device-visibility.server":{deviceOverrides:async()=>[],effectiveRouterPolicy:p=>p},
 "../lib/mikrotik-collection.server":{routerCollection:async()=>({discovery:true})},
 "../lib/router-maintenance.server":{routerMaintenance:async()=>({paused:false})},
};
Function("exports","require",routeCode)(routeExport,key=>routeDeps[key]??new Proxy({}, {get(){throw Error("Unrelated router operation must not execute: "+key);}}));
const workspaceAction=async(op,data={})=>routeExport.action({request:new Request("https://fixture.invalid/api/mikrotik/workspace",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({op,router_id:11,...data})}),context:{cloudflare:{env}}});
assert.equal((await workspaceAction("map",{kind:"hotspot_profile",name:"route-profile",package_id:901})).status,409);
assert.equal((await workspaceAction("map",{kind:"hotspot_profile",name:"route-profile",package_id:902})).status,200);
assert.equal(sqlite.prepare("SELECT package_id FROM mikrotik_sync_mappings WHERE kind='hotspot_profile' AND name='route-profile'").get().package_id,902);
const routeJob=randomUUID(),input={kind:"hotspot",names:["route-guest"],job_id:routeJob};
const previewResponse=await workspaceAction("import-preview",input);
assert.equal(previewResponse.status,200,await previewResponse.clone().text());
const previewData=await previewResponse.json();
assert.equal(previewData.outcome.ready,1);
assert.equal(sqlite.prepare("SELECT count(*) n FROM customers WHERE username='route-guest'").get().n,0);
assert.equal(sqlite.prepare("SELECT count(*) n FROM mikrotik_sync_imports WHERE job_id=?").get(routeJob).n,0);
assert.equal((await workspaceAction("import",input)).status,409);
assert.equal((await workspaceAction("import",{...input,review_id:"wrong"})).status,409);
assert.equal((await workspaceAction("import-preview",{...input,router_id:12})).status,403);
sqlite.exec("UPDATE mikrotik_sync_mappings SET package_id=901 WHERE kind='hotspot_profile' AND name='route-profile'");
assert.equal((await workspaceAction("import",{...input,review_id:previewData.review_id})).status,409);
sqlite.exec("UPDATE mikrotik_sync_mappings SET package_id=902 WHERE kind='hotspot_profile' AND name='route-profile'");
const confirmed=await workspaceAction("import",{...input,review_id:previewData.review_id});
assert.equal(confirmed.status,200,await confirmed.clone().text());
assert.equal(sqlite.prepare("SELECT protocol_type FROM customers WHERE username='route-guest'").get().protocol_type,"hotspot");
console.log("PASS actual router workspace explicit Hotspot mapping, no-write preview, review token mismatch/stale mapping, scoped import and no router operation");

// Existing customer must be updated at most once per import job, even when
// distinct source identifiers resolve to the same customer.
const sameCustomer = [
  {client_code:"00007", name:"First customer row"},
  {username:"000013", name:"Second customer row"},
];
const sameJob = randomUUID();
const samePreview = await post(unrestricted, sameCustomer, {job_id:sameJob, operation:"preview"});
assert.deepEqual(samePreview.rows.map(r=>r.decision),["update","skip"]);
const sameCommit = await post(unrestricted, sameCustomer, {job_id:sameJob});
assert.deepEqual(sameCommit.rows.map(r=>r.decision),["update","skip"]);
assert.equal(sqlite.prepare("SELECT name FROM customers WHERE client_code='00007'").get().name,"First customer row");
const crossJob = randomUUID();
assert.equal((await post(unrestricted,[sameCustomer[0]],{job_id:crossJob,total:2})).rows[0].decision,"update");
assert.equal((await post(unrestricted,[sameCustomer[1]],{job_id:crossJob,total:2,offset:1})).rows[0].decision,"skip");
assert.equal(sqlite.prepare("SELECT name FROM customers WHERE client_code='00007'").get().name,"First customer row");

assert.equal(common.detectField("Old Customer ID"),"legacy_client_code");
assert.equal(common.normalizeRow({name:"Legacy fixture","Old Customer ID":"00007190"}).row.legacy_client_code,"00007190");
assert.ok(common.normalizeRow({name:"Legacy fixture",legacy_client_code:7190}).issues.length);
assert.ok(common.normalizeRow({name:"Legacy fixture",legacy_client_code:"invoice for old code"}).issues.length);
// Reuse the existing legacy identifier guard/recording trigger. No import writes its mappings.
sqlite.exec(readFileSync(new URL("../migrations/2026-11-28-paybill-legacy-client-codes.sql",import.meta.url),"utf8"));
assert.equal((await post(unrestricted,[{username:"legacy-fixture",client_code:"00007190",name:"Legacy fixture"}],{router_id:11})).rows[0].decision,"create");
sqlite.exec("UPDATE customers SET client_code='LATEST-7190' WHERE username='legacy-fixture'");
const legacyOwner=sqlite.prepare("SELECT id FROM customers WHERE username='legacy-fixture'").get().id;
const legacyRow={legacy_client_code:"00007190",name:"Reviewed legacy"};
const legacyCount=sqlite.prepare("SELECT count(*) n FROM legacy_client_codes").get().n;
const legacyJob=randomUUID();
const preview=await post(unrestricted,[legacyRow],{job_id:legacyJob,operation:"preview"});
assert.equal(preview.rows[0].decision,"update");
assert.equal(preview.rows[0].match_ref,legacyOwner);
assert.equal(sqlite.prepare("SELECT name FROM customers WHERE id=?").get(legacyOwner).name,"Legacy fixture");
const legacyCommit={...legacyRow,expected_decision:"update",expected_match_ref:preview.rows[0].match_ref};
assert.equal((await post(unrestricted,[legacyCommit],{job_id:legacyJob})).rows[0].decision,"update");
assert.equal(sqlite.prepare("SELECT name FROM customers WHERE id=?").get(legacyOwner).name,"Reviewed legacy");
assert.equal((await post(unrestricted,[legacyCommit],{job_id:legacyJob})).rows[0].decision,"update");
assert.equal((await post(unrestricted,[{...legacyRow,name:"Missing review"}])).rows[0].decision,"review");
let unknown=await post(unrestricted,[{legacy_client_code:"00000000",name:"Do not create"}],{operation:"preview"});
assert.equal(unknown.rows[0].decision,"review");assert.equal(unknown.rows[0].match_ref,undefined);
const unknownCommit=await post(unrestricted,[{legacy_client_code:"00000000",name:"Do not create",expected_decision:"create"}]);
assert.equal(unknownCommit.rows[0].decision,"review");
assert.equal(sqlite.prepare("SELECT count(*) n FROM customers WHERE name='Do not create'").get().n,0);
const conflicting=await post(unrestricted,[{...legacyRow,username:"outside"}],{operation:"preview"});
assert.equal(conflicting.rows[0].decision,"review");assert.equal(conflicting.rows[0].match_ref,undefined);
const hidden=await post(scoped,[legacyRow],{operation:"preview",router_id:12});
assert.equal(hidden.rows[0].decision,"review");assert.equal(hidden.rows[0].match_ref,undefined);
assert.deepEqual(hidden.rows[0].issues,unknown.rows[0].issues);
const validAfterInvalid=await post(unrestricted,[{client_code:"LATEST-7190",legacy_client_code:"unknown-code",name:"Invalid first"},{...legacyRow}],{operation:"preview"});
assert.deepEqual(validAfterInvalid.rows.map(r=>r.decision),["review","update"]);
const foreignId=sqlite.prepare("SELECT id FROM customers WHERE username='outside'").get().id;
const stale=await post(unrestricted,[{...legacyCommit,expected_match_ref:foreignId,name:"Wrong reviewed owner"}]);
assert.equal(stale.rows[0].decision,"review");
assert.equal(sqlite.prepare("SELECT name FROM customers WHERE id=?").get(legacyOwner).name,"Reviewed legacy");
const newRow={username:"new-after-preview",name:"Review candidate"};
const newJob=randomUUID();
assert.equal((await post(unrestricted,[newRow],{operation:"preview",job_id:newJob})).rows[0].decision,"create");
assert.equal((await post(unrestricted,[{...newRow,name:"Winner from another import"}])).rows[0].decision,"create");
assert.equal((await post(unrestricted,[{...newRow,expected_decision:"create"}],{job_id:newJob})).rows[0].decision,"review");
assert.equal(sqlite.prepare("SELECT name FROM customers WHERE username='new-after-preview'").get().name,"Winner from another import");
assert.equal(sqlite.prepare("SELECT count(*) n FROM legacy_client_codes").get().n,legacyCount);
assert.equal(sqlite.prepare("SELECT count(*) n FROM client_import_results WHERE payload!='{}'").get().n,0);
console.log("PASS: canonical duplicate targets across identifiers/chunks, exact previously reserved legacy lookup, match-bound review, stale create/owner denial, scoped response privacy, unchanged alias table.");
