import assert from "node:assert/strict";
import {buildSync} from "esbuild";
import {DatabaseSync} from "node:sqlite";
const {outputFiles}=buildSync({entryPoints:["app/lib/master-settings-access.server.ts","app/lib/master-settings-groups.ts"],outdir:"/tmp/master-roles-build",bundle:true,write:false,platform:"node",format:"cjs"});
const compiled=outputFiles.map(x=>{const m={exports:{}};new Function("module","exports",x.text)(m,m.exports);return m.exports;});
const [gate,menu]=compiled;
const sql=new DatabaseSync(":memory:");
sql.exec(`
CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER);
CREATE TABLE hrm_staff_account_controls(staff_id INTEGER,login_enabled INTEGER);
CREATE TABLE staff_branch_scopes(staff_id INTEGER);
CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER);
CREATE VIEW enterprise_staff_scopes AS SELECT staff_id FROM staff_branch_scopes UNION ALL SELECT staff_id FROM staff_direct_pop_scopes;
CREATE TABLE settings(key TEXT,value TEXT);
INSERT INTO staff VALUES(1,'super_admin',1),(2,'admin',1),(3,'super_admin',1),(4,'super_admin',0),(5,'super_admin',1),(6,'super_admin',1);
INSERT INTO hrm_staff_account_controls VALUES(5,0);
INSERT INTO staff_branch_scopes VALUES(3);
INSERT INTO staff_direct_pop_scopes VALUES(6);
`);
const DB={prepare:(q)=>({bind:(...values)=>({first:async()=>sql.prepare(q).get(...values)??null})})};
const owner={DB,PAYMENT_POLICY_MODE:"owner_standalone"};
const central={DB,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"tenant-a",PAYMENT_POLICY_DB:{}};
const actor=(id,role="super_admin")=>({staffId:id,role,permissions:["*"]});
assert.equal(await gate.platformSettingsOwner(owner,actor(1)),true);
for(const [env,staff] of [[central,actor(1)],[owner,actor(2,"admin")],[owner,actor(3)],[owner,actor(4)],[owner,actor(5)],[owner,actor(6)],[owner,actor(99)]])
 assert.equal(await gate.platformSettingsOwner(env,staff),false);
const grant={"feature.tenant_ui_studio":"default_on"};
for(const area of ["subscription","collector","storage","recovery"])assert.equal(await gate.settingsAreaAccess(central,actor(1),area,grant),false);
for(const setting of [{},{ "feature.tenant_ui_studio":"allow"},{ "feature.tenant_ui_studio":"default_off"},null])
 assert.equal(await gate.settingsAreaAccess(central,actor(1),"ui_studio",setting),false);
assert.equal(await gate.settingsAreaAccess(central,actor(1),"ui_studio",grant),true);
assert.equal(await gate.settingsAreaAccess(central,actor(3),"ui_studio",grant),false);
sql.exec("INSERT INTO settings VALUES('enterprise.tenant-a.tenant_ui_studio','off')");
assert.equal(await gate.settingsAreaAccess(central,actor(1),"ui_studio",grant),false);
await assert.rejects(gate.guardPlatformSettings(central,actor(1),"/network/collector/ubuntu.data"),e=>e.status===403);
for(const kind of ["menu","card","field","column","theme","text"])assert.equal(gate.tenantStudioKindAllowed(kind,"save"),["theme","text"].includes(kind));
assert.equal(gate.tenantStudioKindAllowed("text","reset"),false);
assert.equal(gate.tenantStudioKindAllowed("theme","archive"),false);
for(const path of ["/mobile-app/","/mobile-app/android.apk","/download/erp.apk","/settings/mobile-presentation?next=1"])assert.equal(menu.isMobileSettingsLink(path),true);
const shuffled=[
 "/staff-permissions","/settings/list-layout/clients","/settings","/configuration/zone","/settings/payments/bkash-paybill-v14",
 "/network/collector","/network/collector/ubuntu","/settings/payments","/settings/payments","/settings/mobile-presentation","/mobile-app/"
].map(href=>({href}));
const groups=menu.groupMasterRows(shuffled);
assert.deepEqual(groups.map(g=>g.id),["company","billing","server","network","notifications","staff"]);
assert.deepEqual(groups[1].rows.map(r=>r.href),["/settings/payments","/settings/payments/bkash-paybill-v14"]);
assert.deepEqual(groups[3].rows.map(r=>r.href),["/network/collector","/configuration/zone"]);
console.log("PASS 6 ordered groups, no mobile links, platform ownership, explicit licensed tenant UI grant/OFF, and tenant-safe studio mutations.");
for(const [path,method,q,expected] of [
 ["/settings/disaster-recovery.data","POST","",true],
 ["/network/collector/ubuntu/","HEAD","",true],
 ["/settings/software-subscription","GET","",true],
 ["/storage-governance","POST","credentialTest=1",true],
 ["/network/collector","GET","",false],
 ["/api/collector/hosts","GET","telemetry=btrc",false],
 ["/api/collector/hosts","GET","telemetry=btrc&origins=receiver",true],
 ["/api/collector/hosts","POST","telemetry=btrc",true],
 ["/api/collector/profiles","GET","driver=OLT",false],
 ["/api/collector/profiles","POST","",true],
 ["/api/collector/node","POST","",false],
 ["/api/recovery-agent","POST","",false],
 ["/api/bkash-paybill-v14/settings","POST","",false],
 ["/settings/nocode-studio","GET","tab=text",false],
])assert.equal(menu.protectedPlatformRequest(path,method,new URLSearchParams(q)),expected,path);
console.log("PASS document/data/API owner fences keep legitimate machine callbacks and tenant telemetry intact.");
