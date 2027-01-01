// Synthetic SQLite, calendar and in-memory transport. No live credentials or network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
const load = async (path) => {
  const b = await build({
    entryPoints: [path],
    write: false,
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["cloudflare:*"],
  });
  return import(
    "data:text/javascript;base64," +
      Buffer.from(b.outputFiles[0].contents).toString("base64")
  );
};
const {clientLifecycleOptions,displayedLifecycle,lifecycleTransition,lifecycleSnapshot}=await load("app/lib/client-lifecycle.ts");
assert.deepEqual(clientLifecycleOptions.map(x=>x.value),["pending","active","blocked","inactive","left","free"]);
for(const item of clientLifecycleOptions){
  const expected=lifecycleTransition(item.value);
  assert.equal(displayedLifecycle(expected),item.value);
}
assert.equal(displayedLifecycle({status:"active",billing_status:"personal"}),null,"Legacy Personal is not Pending");
assert.equal(displayedLifecycle({status:"active",billing_status:"custom-rate"}),null);
assert.deepEqual(lifecycleTransition("blocked",{status:"active",billing_status:"personal"}),{status:"blocked",billing_status:"personal"});
assert.equal(lifecycleSnapshot({status:"active",billing_status:"personal"}),'["active","personal"]');
console.log("PASS ordered six lifecycle choices and independent account/billing mapping");
const { firstBill, readTrace, renderComment } = await load(
  "app/lib/client-workflow.ts",
);
assert.deepEqual(firstBill("2026-11-20", 15, "600", true), {
  days: 25,
  end: "2026-12-15",
  amount: 500,
});
assert.equal(firstBill("2026-11-20", 15, "600", false).amount, 600);
assert.deepEqual(firstBill("2028-02-29", 31, "1000", true), {
  days: 31,
  end: "2028-03-31",
  amount: 1000,
});
assert.equal(firstBill("2026-02-29", 15, "600", false), null);
assert.equal(firstBill("2026-12-31", 1, "310", true).amount, 10);
assert.equal(
  renderComment("{client_code} {name} {zone}", {
    client_code: "7",
    name: "A\nB",
  }),
  "7 A B",
);
const sql = new DatabaseSync(":memory:");
sql.exec(
  "PRAGMA foreign_keys=on; CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code TEXT); INSERT INTO customers VALUES(99,'ABC-99');",
);
const migration = readFileSync(
  "migrations/2026-12-25-customer-fiber-traces.sql",
  "utf8",
);
sql.exec(migration);
sql.exec(migration);
const db = {
  prepare(query) {
    let args = [];
    const q = sql.prepare(query);
    return {
      bind(...values) {
        args = values;
        return this;
      },
      first() {
        return q.get(...args);
      },
      run() {
        return q.run(...args);
      },
    };
  },
};
const env = { DB: db, PAYMENT_POLICY_MODE: "owner_standalone" };
const { traceWrite, latestInvoiceLabel } = await load(
  "app/lib/onboarding-data.server.ts",
);
sql.exec(`CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,archived_at TEXT);
CREATE TABLE payments(customer_id INTEGER,invoice_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT);`);
assert.equal(await latestInvoiceLabel(db, 99), "Pending");
sql.exec(`INSERT INTO invoices VALUES(1,99,600,'unpaid',NULL),(2,98,0,'paid',NULL),(3,99,0,'paid','archived');
INSERT INTO payments VALUES(98,1,600,0,'completed'),(99,1,600,0,'pending');`);
assert.equal(await latestInvoiceLabel(db, 99), "Due");
assert.equal(await latestInvoiceLabel(db, 98), "Free");
sql.exec("INSERT INTO payments VALUES(99,1,200,0,'completed')");
assert.equal(await latestInvoiceLabel(db, 99), "Partial");
sql.exec("INSERT INTO payments VALUES(99,1,350,50,'completed')");
assert.equal(await latestInvoiceLabel(db, 99), "Paid");
const layout = { fields: [{ id: "fiber_code", hidden: false }] };
const form = new FormData();
for (const [k, v] of Object.entries({
  trace_revision: "0",
  upstream_cores: "12",
  splitter_name: "West cabinet",
  splitter_ratio: "4",
  splitter_port: "5",
}))
  form.set(k, v);
assert.throws(() => readTrace(form));
form.set("splitter_port", "3");
await assert.rejects(traceWrite(env, { fields: [] }, form));
const insert = await traceWrite(env, layout, form);
sql.exec("INSERT INTO customers VALUES(100,'ABC-100')");
insert.run();
assert.equal(sql.prepare("SELECT last_insert_rowid() id").get().id, 100);
assert.equal(
  sql.prepare("SELECT customer_id FROM customer_fiber_traces").get()
    .customer_id,
  100,
);
assert.equal(
  sql
    .prepare(
      "SELECT count(*) n FROM customer_fiber_traces WHERE tenant_id='different'",
    )
    .get().n,
  0,
);
assert.equal(
  sql.prepare("SELECT client_code FROM customers WHERE id=99").get()
    .client_code,
  "ABC-99",
);
form.set("trace_revision", "1");
form.set("source_label", "OLT 1");
const stale = await traceWrite(env, layout, form, 100);
(await traceWrite(env, layout, form, 100)).run();
assert.throws(() => stale.run(), /CHECK/);
await assert.rejects(traceWrite(env, layout, form, 100), /changed/);
assert.equal(
  sql.prepare("SELECT revision FROM customer_fiber_traces").get().revision,
  2,
);
assert.deepEqual(sql.prepare("pragma foreign_key_check").all(), []);
const presetLib=await load("app/lib/client-workflow.ts");
const {presetOptions,readPresets,savePresets,entryPresets}=await load("app/lib/onboarding-settings.server.ts");
sql.exec(`
 CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id,pop_id);
 CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER,pop_id);
 CREATE VIEW enterprise_staff_scopes AS SELECT staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT staff_id,NULL,pop_id FROM staff_direct_pop_scopes;
 CREATE TABLE packages(id INTEGER PRIMARY KEY,name,speed_mbps,price,mikrotik_router_id,client_form_mode,network_protocol,pppoe_server,ip_pool,mikrotik_profile_name,is_active);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name,is_active,branch_id,pop_id);
 CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id,pop_mode);
 CREATE TABLE package_tariff_rates(package_id,scope,use_global,sell_minor,monthly_minor);
 CREATE TABLE config_options(id INTEGER PRIMARY KEY,category,name,code,status,description);
 CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,after_json);
 INSERT INTO staff VALUES(7,'admin',1),(8,'staff',1);
 INSERT INTO packages VALUES(1,'Synthetic',20,500,NULL,NULL,NULL,NULL,NULL,NULL,1);
 INSERT INTO config_options VALUES(1,'district','Fixture district',NULL,'active',NULL),(2,'upazila','Fixture thana',NULL,'active',NULL),(3,'client-type','Fixture type',NULL,'active',NULL),(4,'connection-type','Fixture connection',NULL,'active',NULL),(5,'district','Archived district',NULL,'inactive',NULL),(6,'billing-status','Pending','pending','active',NULL);
`);
let revokePreset=false;
const presetDb={
 prepare(query){let args=[];const stmt=sql.prepare(query);return {bind(...values){args=values;return this},first:async()=>stmt.get(...args)??null,all:async()=>({results:stmt.all(...args)}),run:async()=>({meta:stmt.run(...args)})}},
 async batch(items){if(revokePreset)sql.exec("INSERT INTO staff_direct_pop_scopes VALUES(7,9)");sql.exec("BEGIN");try{const results=[];for(const item of items)results.push(await item.run());sql.exec("COMMIT");return results;}catch(error){sql.exec("ROLLBACK");throw error;}}
};
const presetEnv={...env,DB:presetDb},admin={role:"admin",staffId:7,permissions:["*"]};
sql.prepare("INSERT INTO client_form_presets VALUES(?,1,?,?,7)").run("owner_standalone",JSON.stringify({enabled:{status:true},status:"pending"}),"fixture-retained-cipher");
sql.prepare("INSERT INTO client_form_presets VALUES(?,1,?,NULL,7)").run("foreign",JSON.stringify({district:"FOREIGN ONLY"}));
assert.equal((await readPresets(presetEnv)).district,"");
const options=await presetOptions(presetEnv,admin);
assert.deepEqual(options.choices.district,[{value:"Fixture district",label:"Fixture district"}]);
assert.equal(await presetOptions(presetEnv,{role:"staff",staffId:8,permissions:["*"]}),null);
function presetForm(revision,extended=true){
 const f=new FormData();
 for(const [key,value] of Object.entries({revision,sequence:1,prefix:"",pattern:"prefix",loginPrefix:"",rule:"random",email:"",status:"pending",package:"",zone:"",on_status:"1",district:"Fixture district",upazila:"Fixture thana",clientType:"Fixture type",connectionType:"Fixture connection",activationDate:"2028-02-29",billingMonth:"2028-03"}))f.set(key,String(value));
 if(extended){f.set("extended_presets","1");for(const key of presetLib.extendedPresets)f.set("on_"+key,"1");f.set("on_connectedBy","1");}
 return f;
}
const invalid=presetForm(1);invalid.set("activationDate","2026-02-29");assert.match((await savePresets(presetEnv,admin,invalid)).error,/valid/);
invalid.set("activationDate","2028-02-29");invalid.set("district","Archived district");assert.match((await savePresets(presetEnv,admin,invalid)).error,/valid/);
assert.equal((await savePresets(presetEnv,admin,presetForm(1))).error,"");
assert.equal(sql.prepare("SELECT secret_ciphertext FROM client_form_presets WHERE tenant_id='owner_standalone'").get().secret_ciphertext,"fixture-retained-cipher");
const saved=await entryPresets(presetEnv);
assert.equal(saved.revision,2);assert.equal(saved.clientType,"Fixture type");assert.equal(saved.activationDate,"2028-02-29");
assert.equal(saved.enabled.connectedBy,true);assert.equal(saved.enabled.assignedTo,false);
assert.equal(presetLib.presetLifecycle(saved),"pending");
assert.equal(presetLib.presetLifecycle({...saved,status:"active"}),"active");
assert.equal(presetLib.presetLifecycle({...saved,status:"free"}),"free");
for(const unsafe of ["left","blocked","due",""])assert.equal(presetLib.presetLifecycle({...saved,status:unsafe}),null,"A new client never starts as "+unsafe);
assert.equal(presetLib.presetLifecycle({...saved,clean:true,status:"active"}),null);
assert.equal(presetLib.presetLifecycle({...saved,enabled:{...saved.enabled,status:false},status:"active"}),null);
const plans=[{id:1,name:"ISP 100 Mbps",speed_mbps:100,price:1500},{id:2,name:"Basic 5Mbps",speed_mbps:5,price:400},{id:3,name:"ISP 10 Mbps",speed_mbps:10,price:500},{id:4,name:"Test",speed_mbps:null,price:0},{id:5,name:"Home 10",speed_mbps:10,price:450}];
assert.deepEqual(presetLib.packageSpeedOrder(plans).map(p=>p.id),[2,5,3,1,4],"Packages sort by speed, then price; unknown speed last");
assert.deepEqual(plans.filter(p=>presetLib.packageMatches(p,"10 mbps")).map(p=>p.id),[3,5]);
assert.deepEqual(plans.filter(p=>presetLib.packageMatches(p,"isp 100")).map(p=>p.id),[1]);
assert.deepEqual(plans.filter(p=>presetLib.packageMatches(p,"1500")).map(p=>p.id),[1]);
assert.equal(plans.filter(p=>presetLib.packageMatches(p,"")).length,plans.length);
assert.deepEqual(presetLib.presetSuggestion(saved,"district","",options.choices.district),{initial:"Fixture district",suggestion:null});
assert.deepEqual(presetLib.presetSuggestion({...saved,clean:true},"district","",options.choices.district),{initial:"",suggestion:{value:"Fixture district",label:"Fixture district"}});
assert.equal(presetLib.presetSuggestion(saved,"district","",[]).initial,"");
assert.equal(presetLib.presetSuggestion(saved,"activationDate","2026-12-28").initial,"2028-02-29");
assert.equal(presetLib.presetSuggestion(saved,"billingMonth","2026-12").initial,"2028-03");
assert.equal(presetLib.presetSuggestion({...saved,enabled:{...saved.enabled,activationDate:false}},"activationDate","2026-12-28").initial,"2026-12-28");
assert.equal(presetLib.presetSuggestion({...saved,activationDate:"today"},"activationDate","2026-12-28").initial,"2026-12-28");
assert.match((await savePresets(presetEnv,admin,presetForm(1))).error,/changed/);
assert.equal((await savePresets(presetEnv,admin,presetForm(2,false))).error,"");
assert.equal((await entryPresets(presetEnv)).activationDate,"2028-02-29");
assert.equal((await entryPresets(presetEnv)).enabled.connectedBy,true,"A form without the new rows keeps the staff preset");
revokePreset=true;assert.match((await savePresets(presetEnv,admin,presetForm(3))).error,/changed/);revokePreset=false;
assert.equal((await readPresets(presetEnv)).revision,3);
assert.equal(await presetOptions(presetEnv,admin),null);await assert.rejects(()=>savePresets(presetEnv,admin,presetForm(3)),e=>e.status===403);
assert.equal(sql.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='client.presets.updated'").get().n,2);
assert.equal(sql.prepare("SELECT config_json FROM client_form_presets WHERE tenant_id='foreign'").get().config_json,JSON.stringify({district:"FOREIGN ONLY"}));
console.log("PASS extended client form presets: current schema, active choices, clean chips, fixed/current dates, legacy form preservation, atomic revision and scope race, no secret or cross-tenant change");
sql.close();
const { ownedComment, customerMarker, writeComment, managedPatch } = await load(
  "app/lib/managed-pppoe-comment.server.ts",
);
const fixture = {
  PPPOE_ENCRYPTION_KEY: Buffer.from(
    crypto.getRandomValues(new Uint8Array(32)),
  ).toString("base64"),
};
const acct = {
  tenant: "example",
  routerId: 10,
  customerId: 4,
  username: "local",
};
let row = {
    ".id": "*1",
    name: "local",
    service: "pppoe",
    comment: customerMarker(4),
  },
  writes = 0,
  checks = 0;
const call = async (path, method, body) => {
  if (!method) return [{ ...row }];
  assert.equal(path, "/ppp/secret/*1");
  assert.equal(method, "PATCH");
  assert.deepEqual(Object.keys(body), ["comment"]);
  assert.ok(managedPatch(body));
  assert.ok(!managedPatch({ ...body }));
  writes++;
  row = { ...row, ...body };
};
const apply = () =>
  writeComment(call, fixture, acct, "Example", async () => {
    checks++;
  });
assert.equal(await apply(), "updated");
assert.equal(await apply(), "unchanged");
for (const change of [
  { tenant: "other" },
  { routerId: 1 },
  { customerId: 1 },
  { username: "other" },
])
  assert.equal(
    await ownedComment(fixture, { ...acct, ...change }, row.comment),
    false,
  );
row.comment = row.comment.replace("Example", "Altered");
await assert.rejects(apply());
row.comment = "Operator memo";
await assert.rejects(apply());
row.comment = customerMarker(4);
await assert.rejects(
  writeComment(call, fixture, acct, "Example", async () => {
    throw Error("permission changed");
  }),
);
await assert.rejects(
  writeComment(
    async () => [row, row],
    fixture,
    acct,
    "Example",
    async () => {},
  ),
);
assert.equal(writes, 1);
assert.equal(checks, 1);
console.log(
  "PASS calendar, trace migration, tenant scope, revision conflicts, comment ownership, authorization and readback",
);

// Current permanent billing writer and reviewed form estimate must agree.
const {firstServiceQuote}=await load("app/lib/client-workflow.ts");
const {firstServicePolicy}=await load("app/lib/onboarding-data.server.ts");
const activationMigration=readFileSync("migrations/2026-12-28-activation-billing.sql","utf8");
const checkDate=(today,day,price,individual)=>{
  const fixture=new DatabaseSync(":memory:");
  fixture.exec(`CREATE TABLE customers(id INTEGER PRIMARY KEY,status,billing_status,client_type,monthly_bill,package_id,billing_day,billing_start_month,connection_date,archived_at,phone,email);
    CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,invoice_number,package_id,amount,status,issue_date,due_date,notes,billing_period,billing_run_id);
    CREATE TABLE monthly_billing_settings(id INTEGER PRIMARY KEY,enabled,generation_mode,fixed_billing_day,invoice_due_day,notify_sms,notify_email);
    CREATE TABLE invoice_generation_runs(run_id,billing_period,due_date,initiated_by_name,initiated_by_email,source,invoice_count,total_amount,sms_requested,email_requested);
    CREATE TABLE invoice_notification_queue(invoice_id,channel);
    CREATE TABLE settings(key,value);
    INSERT INTO monthly_billing_settings VALUES(1,1,'${individual?"client_billing_date":"monthly_fixed_date"}',${day},5,0,0);`);
  fixture.exec(activationMigration.replaceAll("'now'","'"+today+" 00:00:00'"));
  const p={today,enabled:true,history:"none",editing:false};
  const input={status:"active",billingStatus:"active",clientType:"regular",joining:"2024-01-01",
    billingMonth:today.slice(0,7),day,rate:String(price)};
  const add=(id,options={})=>{
    const v={...input,...options};
    fixture.prepare("INSERT INTO customers VALUES(?,?,?,?,?,1,?,?,?,NULL,NULL,NULL)").run(id,v.status,v.billingStatus,v.clientType,Number(v.rate),individual?v.day:1,v.billingMonth,v.joining);
    return {quote:firstServiceQuote(p,v),bill:fixture.prepare("SELECT amount,issue_date,notes FROM invoices WHERE customer_id=?").get(id)};
  };
  const {quote,bill}=add(1);
  assert.equal(quote.state,"estimate");
  assert.equal(quote.amount,bill.amount);
  assert.equal(quote.start,bill.issue_date);
  assert.equal(bill.notes,`First service period ${quote.start} to ${quote.last}`);
  for (const [index,over,state] of [
    [2,{billingStatus:"pending"},"deferred"],
    [3,{status:"inactive"},"deferred"],
    [4,{clientType:" Free "},"exempt"],
    [5,{clientType:"PERSONAL"},"exempt"],
    [6,{joining:"2099-01-01"},"deferred"],
    [7,{billingMonth:"2099-01"},"deferred"],
    [8,{rate:"0"},"exempt"]
  ]) {
    const blocked=add(index,over);
    assert.equal(blocked.quote.state,state);
    assert.equal(blocked.bill,undefined);
  }
  assert.equal(firstServiceQuote({...p,history:"existing"},input).state,"existing");
  assert.equal(firstServiceQuote({...p,history:"unavailable"},input).state,"unavailable");
  assert.equal(firstServiceQuote({...p,enabled:false},input).state,"paused");
  assert.equal(firstServiceQuote(p,{...input,joining:"2026-02-30"}).state,"unavailable");
  const database={prepare(query){const q=fixture.prepare(query);return {bind(...a){return {first:async()=>q.get(...a)}},first:async()=>q.get()}}};
  return {database,fixture};
};
for(const [day,anchor,price,individual] of [
  ["2026-12-20",5,310,true],["2026-12-20",25,300,false],
  ["2028-02-29",31,1000,true],["2027-02-28",31,500,false],
  ["2026-12-31",1,310,true],["2027-01-01",1,1000.01,false]
]){
  const {database,fixture}=checkDate(day,anchor,price,individual);
  const existing=await firstServicePolicy(database,true,1);
  assert.equal(existing.history,"existing");
  assert.equal(existing.editing,true);
  assert.equal((await firstServicePolicy(database,false,1)).history,"unavailable");
  assert.equal((await firstServicePolicy(database,true,2)).history,"none");
  assert.equal((await firstServicePolicy(database,true)).editing,false);
  fixture.exec("DROP TRIGGER bill_on_first_activation");
  assert.equal((await firstServicePolicy(database,true)).history,"unavailable");
  fixture.close();
}
const legacy=new DatabaseSync(":memory:");
assert.equal(await firstServicePolicy({prepare(q){return {first:async()=>legacy.prepare(q).get()}}},true),undefined);
legacy.close();
console.log("PASS first-service estimate matches actual permanent SQL writer: activation calendar, fixed/client day, short/leap month, inclusive coverage, pending/free/future, historic and permission-protected no-duplicate state");
