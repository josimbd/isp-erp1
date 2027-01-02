import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import path from "node:path";
import ts from "typescript";

let actor=null,advancesOn=false;
const auth={getStaffSession:async()=>actor,hasPermission:(a,p)=>a.permissions.includes(p),isSameOrigin:r=>new URL(r.url).origin===r.headers.get("Origin")};
const calendars={loadAbsenceCalendars:async(_db,_month,_day,staff)=>new Map(staff.map(s=>[s.id,{unconfiguredDates:[],absentDates:[]}]))};
const modules=new Map();
function load(file){
 if(modules.has(file))return modules.get(file);
 const output=ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const exports={};modules.set(file,exports);
 new Function("require","exports",output)(name=>{
  if(name.endsWith("/auth.server"))return auth;
  if(name.endsWith("/hrm-absence-calendar.server"))return calendars;
  if(name.endsWith("/enterprise-controls.server"))return {featureEnabled:async()=>advancesOn};
  if(name.endsWith("/installation-identity.server"))return {installationTenant:async()=>"owner_standalone"};
  if(name.endsWith(".css"))return {};
  if(name==="react-router"||name==="react/jsx-runtime"||name.endsWith("/use-ui-language")||name.endsWith("/display-format"))return {};
  assert.ok(name.startsWith("."),name);
  return load(path.resolve(path.dirname(file),name)+".ts");
 },exports);
 return exports;
}
const route=n=>load(path.resolve("app/routes",n+".tsx"));
const payroll=route("api.hrm.payroll"),approve=route("api.hrm.payroll.approve"),payments=route("api.hrm.payroll-payments"),settlements=route("api.hrm.final-settlements"),payslip=route("hrm-payslip");
function fixture(){
 const sql=new DatabaseSync(":memory:");
 sql.exec(`
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,department TEXT,email TEXT,role TEXT,is_active INTEGER,salary REAL,hire_date TEXT);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE staff_direct_pop_scopes(id INTEGER PRIMARY KEY,staff_id INTEGER,pop_id INTEGER);
 CREATE VIEW enterprise_staff_scopes AS SELECT rowid id,staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT -id,staff_id,NULL,pop_id FROM staff_direct_pop_scopes;
 CREATE TABLE payroll(id INTEGER PRIMARY KEY,staff_id INTEGER,month TEXT,basic_salary REAL,overtime_pay REAL,deductions REAL,bonus REAL,net_salary REAL,status TEXT,period_start TEXT,period_end TEXT,present_days INTEGER,absent_days INTEGER,overtime_hours REAL,generated_at TEXT,generated_by INTEGER,approved_by INTEGER,approved_at TEXT,paid_date TEXT,UNIQUE(staff_id,month));
 CREATE TABLE hrm_attendance_events(staff_id,occurred_at,source,processing_status);
 CREATE TABLE employee_attendance(staff_id,date,status,overtime_hours);
 CREATE TABLE hrm_weekly_off_roster(staff_id,weekday,effective_from);
 CREATE TABLE hrm_payroll_rules(monthly_working_days,standard_work_hours,overtime_multiplier,absent_deduction_enabled,is_default,is_active);
 CREATE TABLE hrm_payroll_disbursements(id INTEGER PRIMARY KEY,payroll_id INTEGER UNIQUE,staff_id,amount,payment_method,payment_reference,payment_date,note,recorded_by,recorded_at,UNIQUE(payment_method,payment_reference));
 CREATE TABLE hrm_staff_lifecycle_events(id INTEGER PRIMARY KEY,staff_id,action,effective_date,reason);
 CREATE TABLE hrm_final_settlements(id INTEGER PRIMARY KEY,exit_event_id INTEGER UNIQUE,staff_id,leave_encashment,severance_pay,other_additions,deductions,net_amount,notes,status DEFAULT 'draft',prepared_by,prepared_at,approved_by,approved_at,payment_method,payment_reference,payment_date,paid_by,paid_at,UNIQUE(payment_method,payment_reference));
 CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id,action,module,entity_type,entity_id,before_json,after_json);
 INSERT INTO staff VALUES(1,'Global owner','Ops','owner@example.test','admin',1,1500,'2020-01-01'),(2,'Scoped admin','Ops','scoped@example.test','admin',1,1000,'2020-01-01'),(3,'Local employee','Ops','local@example.test','staff',1,1000,'2020-01-01'),(4,'Foreign employee','Ops','foreign@example.test','staff',1,7000,'2020-01-01'),(5,'Direct POP actor','Ops','pop@example.test','staff',1,1000,'2020-01-01'),(6,'Direct POP member','Ops','member@example.test','staff',1,1200,'2020-01-01'),(7,'Unrelated recorder','Ops','recorder@example.test','staff',1,1000,'2020-01-01');
 INSERT INTO staff_branch_scopes VALUES(2,10,100),(3,10,100),(4,20,200),(7,10,100);
 INSERT INTO staff_direct_pop_scopes VALUES(1,5,901),(2,6,901);
 INSERT INTO payroll(id,staff_id,month,basic_salary,overtime_pay,deductions,bonus,net_salary,status,generated_by,approved_by,approved_at) VALUES
 (11,3,'2026-11',1000,0,0,0,1000,'pending',1,NULL,NULL),
 (12,4,'2026-11',7000,0,0,0,7000,'approved',1,7,'2026-11-30'),
 (13,6,'2026-11',1200,0,0,0,1200,'approved',1,7,'2026-11-30'),
 (14,2,'2026-11',1000,0,0,0,1000,'pending',1,NULL,NULL);
 INSERT INTO hrm_staff_lifecycle_events VALUES(21,3,'resign','2026-11-01','fixture'),(22,4,'terminate','2026-11-01','fixture'),(23,6,'resign','2026-11-01','fixture');
 INSERT INTO hrm_final_settlements(id,exit_event_id,staff_id,leave_encashment,severance_pay,other_additions,deductions,net_amount,notes,status,prepared_by,approved_by) VALUES(31,21,3,100,0,0,0,100,'local','draft',1,NULL),(32,22,4,100,0,0,0,100,'foreign','approved',1,7);
 `);
 const state={sql,beforeBatch:null};
 const statement=(query,args=[])=>({query,args,bind(...a){return statement(query,a)},first:async()=>sql.prepare(query).get(...args)??null,all:async()=>({results:sql.prepare(query).all(...args)}),run:async()=>({meta:{changes:Number(sql.prepare(query).run(...args).changes)}})});
 const db={prepare:statement,batch:async batch=>{if(state.beforeBatch){const hook=state.beforeBatch;state.beforeBatch=null;hook(sql)}sql.exec("BEGIN");try{const rows=[];for(const stmt of batch)rows.push(await stmt.run());sql.exec("COMMIT");return rows}catch(e){sql.exec("ROLLBACK");throw e}}};
 state.env={DB:db};state.snap=()=>JSON.stringify(["payroll","hrm_payroll_disbursements","hrm_final_settlements","erp_audit_logs"].map(t=>sql.prepare("SELECT * FROM "+t+" ORDER BY id").all()));
 return state;
}
const permissions=["hrm.payroll.view","hrm.payroll.generate","hrm.payroll.approve","hrm.payroll.payment.view","hrm.payroll.payment.record","hrm.payroll.payslip.self","hrm.settlement.view","hrm.settlement.prepare","hrm.settlement.approve","hrm.settlement.record"];
const as=(staffId,role="staff",grant=permissions)=>actor={staffId,role,permissions:grant};
const call=async(state,fn,{payload,params={},query="?month=2026-11",origin="https://erp.example.test"}={})=>{
 const request=new Request("https://erp.example.test/hrm"+query,{method:payload?"POST":"GET",headers:{Origin:origin,"Content-Type":"application/json"},...(payload?{body:JSON.stringify(payload)}:{})});
 try{return await fn({request,context:{cloudflare:{env:state.env}},params})}catch(e){if(e instanceof Response)return e;throw e}
};
const ids=(rows)=>rows.map(x=>x.staff_id).sort((a,b)=>a-b);
const a=fixture(),b=fixture(),unchanged=b.snap();
as(2,"admin");
assert.deepEqual(ids((await (await call(a,payroll.loader)).json()).payroll),[2,3]);
assert.deepEqual(ids((await (await call(a,payments.loader)).json()).approved),[]);
assert.deepEqual(ids((await (await call(a,settlements.loader)).json()).exits),[3]);
assert.equal((await call(a,payslip.loader,{params:{payrollId:"12"}})).status,403);
assert.equal((await call(a,approve.action,{payload:{payroll_id:12}})).status,404);
assert.equal((await call(a,approve.action,{payload:{payroll_id:14}})).status,403);
assert.equal((await call(a,payments.action,{payload:{operation:"record",payroll_id:12,amount:7000,payment_method:"cash",payment_reference:"fixture-denied",payment_date:"2026-12-01"}})).status,404);
assert.equal((await call(a,settlements.action,{payload:{operation:"paid",id:32}})).status,404);
assert.equal((await call(a,payroll.action,{payload:{month:"2026-12"}})).status,200);
assert.deepEqual(ids(a.sql.prepare("SELECT staff_id FROM payroll WHERE month='2026-12'").all()),[2,3,7]);
as(5);assert.deepEqual(ids((await (await call(a,payroll.loader)).json()).payroll),[6]);
assert.deepEqual(ids((await (await call(a,payments.loader)).json()).approved),[6]);
assert.equal((await call(a,payslip.loader,{params:{payrollId:"13"}})).status,200);
assert.deepEqual(ids((await (await call(a,settlements.loader)).json()).exits),[6]);
as(1,"admin");assert.deepEqual(ids((await (await call(a,payroll.loader)).json()).payroll),[2,3,4,6]);
as(7,"staff",[]);assert.equal((await call(a,payments.loader)).status,403);assert.equal((await call(a,settlements.loader)).status,403);
as(7);const prior=a.snap();a.beforeBatch=sql=>sql.exec("DELETE FROM staff_branch_scopes WHERE staff_id=7");
assert.equal((await call(a,approve.action,{payload:{payroll_id:11}})).status,409);assert.equal(a.snap(),prior);
a.sql.exec("INSERT INTO staff_branch_scopes VALUES(7,10,100)");
assert.equal((await call(a,approve.action,{payload:{payroll_id:11}})).status,200);
as(2,"admin");const record={operation:"record",payroll_id:11,amount:1000,payment_method:"cash",payment_reference:"fixture-salary",payment_date:"2026-12-01"};
const beforeRecord=a.snap();a.beforeBatch=sql=>sql.exec("UPDATE staff_branch_scopes SET branch_id=20,pop_id=200 WHERE staff_id=2");
assert.equal((await call(a,payments.action,{payload:record})).status,409);assert.equal(a.snap(),beforeRecord);
a.sql.exec("UPDATE staff_branch_scopes SET branch_id=10,pop_id=100 WHERE staff_id=2");
assert.equal((await call(a,payments.action,{payload:record})).status,200);
assert.equal(a.sql.prepare("SELECT status FROM payroll WHERE id=11").get().status,"paid");
assert.equal(a.sql.prepare("SELECT count(*) n FROM hrm_payroll_disbursements").get().n,1);
const afterRecord=a.snap();assert.equal((await call(a,payments.action,{payload:record})).status,409);assert.equal(a.snap(),afterRecord);
as(7);const beforeSettle=a.snap();a.beforeBatch=sql=>sql.exec("DELETE FROM staff_branch_scopes WHERE staff_id=7");
assert.equal((await call(a,settlements.action,{payload:{operation:"approve",id:31}})).status,409);assert.equal(a.snap(),beforeSettle);
a.sql.exec("INSERT INTO staff_branch_scopes VALUES(7,10,100)");
assert.equal((await call(a,settlements.action,{payload:{operation:"approve",id:31}})).status,200);
as(2,"admin");assert.equal((await call(a,settlements.action,{payload:{operation:"paid",id:31,payment_method:"cash",payment_reference:"fixture-exit",payment_date:"2026-12-01"}})).status,200);
assert.equal(a.sql.prepare("SELECT status FROM hrm_final_settlements WHERE id=31").get().status,"paid");
as(5);const newSettlement={operation:"save",exit_event_id:23,leave_encashment:100,severance_pay:0,other_additions:0,deductions:0,notes:"Synthetic exit review"};
assert.equal((await call(a,settlements.action,{payload:newSettlement})).status,200);
const created=a.sql.prepare("SELECT id,net_amount FROM hrm_final_settlements WHERE exit_event_id=23").get();assert.equal(created.net_amount,100);
assert.equal((await call(a,settlements.action,{payload:{...newSettlement,id:created.id,leave_encashment:150}})).status,200);
assert.equal(a.sql.prepare("SELECT net_amount FROM hrm_final_settlements WHERE exit_event_id=23").get().net_amount,150);
assert.equal(b.snap(),unchanged);assert.equal((await call(a,payroll.action,{payload:{month:"2026-12"},origin:"https://other.example.test"})).status,403);
a.sql.close();b.sql.close();
console.log("PASS actual payroll generation, approval, disbursement, payslip, settlement: scoped admin, direct POP, global owner, self approval, stale grants, atomic audit, replay, independent tenant and CSRF.");
