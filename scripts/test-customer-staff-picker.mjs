// Isolated SQLite execution of actual connector selection functions. No network or live data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const source=fs.readFileSync(new URL('../app/lib/customer-onboarding-options.server.ts',import.meta.url),'utf8');
// The unrelated price/package function imports the full production price service.
// Execute the unchanged body of the actual staff option/selection functions.
const code=source.slice(source.indexOf('export type CustomerConnector'),source.indexOf('export async function customerPackages'));
const {customerConnectorOptions,customerConnectors,parseCustomerStaffIds,resolveCustomerConnectorSelection}=await import('data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(code)).toString('base64'));
const sqlite=new DatabaseSync(':memory:');
sqlite.exec(`
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER,role TEXT,phone TEXT);
 CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 INSERT INTO staff VALUES(1,'Owner',1,'super_admin',NULL),(2,'Scoped Admin',1,'admin',NULL),
   (3,'Technician One',1,'technician','01000000001'),(4,'Technician Two',1,'technician','01000000002'),
   (5,'Pending Staff',0,'technician',NULL),(6,'Similar Name',1,'technician',NULL),
   (7,'similar name',1,'technician',NULL),(8,'Bad;Name',1,'technician',NULL),
   (9,'Same POP Staff',1,'support',NULL),(10,'Unassigned',1,'support',NULL),(11,'Similar Name',1,'support',NULL);
 INSERT INTO enterprise_staff_scopes VALUES(2,1,11),(3,1,11),(4,1,12),(5,1,11),(6,1,11),(7,2,22),(8,1,11),(9,1,11),(11,1,11);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,connected_by TEXT,assigned_to TEXT);
 INSERT INTO customers VALUES(1,'Similar Name','Similar Name');
`);
sqlite.exec(fs.readFileSync(new URL('../migrations/2026-12-22-customer-staff-identity.sql',import.meta.url),'utf8'));
assert.deepEqual({...sqlite.prepare('SELECT * FROM customers WHERE id=1').get()},{id:1,connected_by:'Similar Name',assigned_to:'Similar Name',connected_by_staff_ids:null,assigned_to_staff_ids:null});
const db={prepare(sql){return {bind(...args){return {async first(){return sqlite.prepare(sql).get(...args)??null;},async all(){return {results:sqlite.prepare(sql).all(...args)};}}}}}};
const staff=(staffId,role)=>({staffId,role});
const admin=await customerConnectorOptions(db,staff(2,'admin'));
assert.deepEqual(admin.map(row=>row.id).sort((a,b)=>a-b),[2,3,6,8,9,11]);
assert.equal(admin.find(row=>row.id===3).phone,'01000000001');
assert.equal(admin.find(row=>row.id===3).role,'technician');
assert.equal(admin.find(row=>row.id===6).ambiguous,true);
assert.equal(admin.find(row=>row.id===8).ambiguous,true);
assert.deepEqual(admin.filter(row=>!row.ambiguous).map(row=>row.name),['Same POP Staff','Scoped Admin','Technician One']);
// Existing name-only helper is not silently changed for other callers.
assert.ok((await customerConnectors(db,staff(2,'admin'))).includes('Technician Two'));
const ordinary=await customerConnectorOptions(db,staff(3,'technician'));
assert.deepEqual(ordinary.map(row=>row.id).sort((a,b)=>a-b),[3,6,8,9,11]);
const all=await customerConnectorOptions(db,staff(1,'super_admin'));
assert.equal(all.length,10);assert.ok(!all.some(row=>row.id===5));
assert.deepEqual(resolveCustomerConnectorSelection(['Technician One','Same POP Staff'],['3','9'],admin),{names:'Technician One; Same POP Staff',ids:[3,9]});
assert.deepEqual(resolveCustomerConnectorSelection(['Technician One'],[],admin),{names:'Technician One',ids:[3]});
assert.deepEqual(resolveCustomerConnectorSelection([],[],admin,true),{names:'',ids:[]});
const duplicate=resolveCustomerConnectorSelection(['Similar Name','Similar Name'],['6','11'],admin,true);
assert.deepEqual(duplicate,{names:'Similar Name; Similar Name',ids:[6,11]});
sqlite.prepare('UPDATE customers SET assigned_to=?,assigned_to_staff_ids=? WHERE id=1').run(duplicate.names,JSON.stringify(duplicate.ids));
sqlite.exec("UPDATE staff SET name='Changed name' WHERE id=6");
assert.deepEqual(parseCustomerStaffIds(sqlite.prepare('SELECT assigned_to_staff_ids FROM customers WHERE id=1').get().assigned_to_staff_ids),[6,11]);
for(const value of ['[6,6]','[0]','["6"]','{}','bad',null])assert.equal(parseCustomerStaffIds(value),null);
for(const [names,ids] of [
 [['Technician Two'],['4']],[['Pending Staff'],['5']],[['Similar Name'],[]],
 [['Technician One'],['9']],[[],['3']],
 [['Technician One'],['3e0']],[['Technician One'],['3','9']],[['Technician One','Same POP Staff'],['3','03']]
])assert.throws(()=>resolveCustomerConnectorSelection(names,ids,admin),/Select an active employee/);
assert.throws(()=>resolveCustomerConnectorSelection(Array.from({length:11},(_,i)=>'Name '+i),[],admin),/Select fewer employees/);
const component=fs.readFileSync(new URL('../app/components/EmployeeChoice.tsx',import.meta.url),'utf8');
const placementSource=component.slice(component.indexOf('type Rect='),component.indexOf('export function EmployeeChoice'));
const {staffPickerPlacement}=await import('data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(placementSource)).toString('base64'));
for(const view of [{left:0,top:0,width:360,height:640},{left:0,top:0,width:1440,height:900},{left:0,top:30,width:390,height:200}]){
 for(const y of [view.top+30,view.top+view.height-70,view.top+Math.floor(view.height/2)]) {
  const place=staffPickerPlacement({left:view.width-100,right:view.width,width:100,top:y,bottom:y+40},view);
  assert.ok(place.left>=view.left+8&&place.left+place.width<=view.left+view.width-8);
  assert.ok(place.top>=view.top+8&&place.top+place.height<=view.top+view.height-8);
 }
}
assert.equal(staffPickerPlacement({left:30,right:300,width:270,top:560,bottom:600},{left:0,top:0,width:360,height:640}).placement,'up');
assert.equal(staffPickerPlacement({left:30,right:300,width:270,top:30,bottom:70},{left:0,top:0,width:360,height:640}).placement,'down');
console.log('PASS: actual scoped SQLite staff selection/migration, duplicate-ID persistence, legacy safety and portal geometry arithmetic (not rendered browser).');
