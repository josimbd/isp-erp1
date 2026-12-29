import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {parseLogFilters,logQuery,rowCells,logCsv,LOG_HEADERS} from "../app/lib/cloud-ip-log-query.ts";
const f=parseLogFilters(new URLSearchParams({from:"2026-11-01T04:36:28",to:"2026-11-01T04:36:33",source:"flows"}));
assert.equal(f.start,"2026-10-31T22:36:28.000Z");
assert.throws(()=>parseLogFilters(new URLSearchParams({from:"2026-02-30T00:00",to:"2026-03-01T00:00"})));
assert.throws(()=>parseLogFilters(new URLSearchParams({from:"2026-11-01T00:00",to:"2026-11-03T00:00"})));
assert.throws(()=>parseLogFilters(new URLSearchParams({nat_port:"65536"})));
assert.throws(()=>logQuery(parseLogFilters(new URLSearchParams()),true,1,50,0));
const db=new DatabaseSync(":memory:");
db.exec("CREATE TABLE network_ingest_routers(id INTEGER,name TEXT,mikrotik_router_id INTEGER);CREATE TABLE erp_mikrotik_routers(id INTEGER,branch_id INTEGER,pop_id INTEGER);CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);CREATE VIEW enterprise_staff_scopes AS SELECT * FROM staff_branch_scopes;CREATE TABLE network_pppoe_sessions(router_id INTEGER,session_id TEXT,pppoe_username TEXT,remote_ip TEXT,nas_ip TEXT,caller_id TEXT,started_at TEXT,last_seen_at TEXT,ended_at TEXT,UNIQUE(router_id,session_id));CREATE TABLE network_flow_records(id INTEGER,router_id INTEGER,session_id TEXT,pppoe_username TEXT,source_ip TEXT,source_port INTEGER,destination_ip TEXT,destination_port INTEGER,protocol TEXT,first_seen_at TEXT,translated_source_ip TEXT,translated_source_port INTEGER);CREATE TABLE network_nat_mappings(id INTEGER,router_id INTEGER,session_id TEXT,pppoe_username TEXT,private_ip TEXT,private_port INTEGER,destination_ip TEXT,destination_port INTEGER,protocol TEXT,mapping_started_at TEXT,public_ip TEXT,public_port INTEGER);INSERT INTO network_ingest_routers VALUES(1,'one',1),(2,'two',2);INSERT INTO erp_mikrotik_routers VALUES(1,1,1),(2,2,2);INSERT INTO staff_branch_scopes VALUES(7,1,1);");
const t="2026-10-31T22:36:30.000Z";
const start="2026-10-31T22:30:00.000Z",end="2026-10-31T23:00:00.000Z";
db.prepare("INSERT INTO network_pppoe_sessions VALUES(1,'s','demo','10.0.0.1','192.0.2.1','AA:BB:CC:DD:EE:FF',?,?,NULL)").run(start,end);
const add=db.prepare("INSERT INTO network_flow_records VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
for(const [id,router,sess,ip] of [[1,1,"s","10.0.0.1"],[2,2,"s","10.0.0.1"],[3,1,"s","10.0.0.2"],[4,1,"s","10.0.0.1"]])add.run(id,router,sess,"demo",ip,0,"198.51.100.1",443,"tcp",t,"203.0.113.1",60000);
db.prepare("INSERT INTO network_nat_mappings VALUES(1,1,'s','demo','10.0.0.1',0,'198.51.100.1',443,'tcp',?,'203.0.113.1',60000)").run(t);
function run(filters=f,admin=false){const q=logQuery(filters,admin,7,51,0);return db.prepare(q.sql).all(...q.values);}
const rows=run();assert.equal(rows.length,3);assert.equal(rows[0].id,4);assert.equal(rows[1].mac,null);assert.equal(rows[0].mac,"AA:BB:CC:DD:EE:FF");assert.equal(run(f,true).length,4);
assert.equal(run({...f,mac:"aa:bb:cc:dd:ee:ff"}).length,2);assert.equal(run({...f,nat_port:"60000"}).length,3);assert.equal(run({...f,router_id:"2"}).length,0);assert.equal(run({...f,user:"' OR 1=1 --"}).length,0);
const nat=run({...f,source:"nat"});assert.equal(nat.length,1);assert.equal(rowCells(nat[0])[10],60000);assert.equal(rowCells(nat[0])[6],0);assert.equal(rowCells(nat[0])[0],"2026-11-01 04:36:30");
assert.equal(LOG_HEADERS.length,11);assert.match(logCsv([{...rows[0],username:"=1+1"}]),/"'=1\+1"/);assert.equal(logCsv(rows).split("\r\n").length,4);
db.close();console.log("PASS Cloud IP log projection: 11 columns, Dhaka bounds, scoped routers, verified session evidence, distinct records, port 0 and safe CSV.");

await import("./test-btrc-report-suite.mjs");
