// Rehearse the proposed stock triggers only in a private in-memory database.
// No operational migration, ERP route or sync task reads these fixtures.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
const db=new DatabaseSync(":memory:");
try {
 db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE inv_settings(tenant_id TEXT PRIMARY KEY);
 CREATE TABLE staff(id INTEGER PRIMARY KEY);
 CREATE TABLE inv_products(legacy_item_id,tenant_id,category);
 CREATE TABLE inv_categories(tenant_id,is_serialized,name);
 CREATE TABLE jos_inventory_branches(id INTEGER PRIMARY KEY,active);
 CREATE TABLE jos_inventory_serial_units(inventory_item_id);
 CREATE TABLE jos_inventory_transfers(id INTEGER PRIMARY KEY,from_branch_id,to_branch_id,status,requested_by,approved_by,approved_at,received_by,received_at);
 CREATE TABLE jos_inventory_transfer_lines(transfer_id,inventory_item_id,quantity,serial_unit_id);
 CREATE TABLE jos_inventory_branch_stock(branch_id,inventory_item_id,quantity,reserved_quantity DEFAULT 0,updated_at,PRIMARY KEY(branch_id,inventory_item_id));
 CREATE TABLE jos_inventory_stock_ledger(inventory_item_id,movement_type,quantity_delta,branch_id,reference_type,reference_id,idempotency_key UNIQUE,actor_id);
 INSERT INTO inv_settings VALUES ('a'),('b');
 INSERT INTO staff VALUES (1),(2),(3);
 INSERT INTO inv_products VALUES (7,'a','cable');
 INSERT INTO jos_inventory_branches VALUES (10,1),(11,1);
 INSERT INTO jos_inventory_branch_stock(branch_id,inventory_item_id,quantity) VALUES (10,7,8);
 INSERT INTO jos_inventory_transfers(id,from_branch_id,to_branch_id,status,requested_by)
 VALUES (1,10,11,'requested',1),(2,10,11,'requested',1),(3,10,11,'requested',1);
 INSERT INTO jos_inventory_transfer_lines VALUES (1,7,3,NULL),(2,7,6,NULL),(3,7,1,82);`);
 const sql=readFileSync(new URL("./fixtures/inventory/transfer-transit.sql",import.meta.url),"utf8");
 db.exec(sql);
 db.exec(sql);
 const write=db.prepare("INSERT INTO inv_transfer_transit_events(tenant_id,transfer_id,step,actor_id,request_ref) VALUES(?,?,?,?,?)");
 const move=(id,step,actor,tenant="a")=>write.run(tenant,id,step,actor,randomUUID());
 const stock=()=>db.prepare("SELECT branch_id,quantity,reserved_quantity FROM jos_inventory_branch_stock ORDER BY branch_id").all().map(Object.values);
 assert.throws(()=>move(1,"request",1,"b"),/invalid transfer scope/);
 assert.throws(()=>move(3,"request",1),/invalid transfer scope/);
 move(1,"request",1);
 assert.deepEqual(stock(),[[10,8,3]]);
 assert.throws(()=>move(2,"request",1),/insufficient/);
 assert.throws(()=>db.exec("UPDATE jos_inventory_transfer_lines SET quantity=1 WHERE transfer_id=1"),/immutable/);
 move(1,"approve",2);
 move(1,"dispatch",2);
 assert.deepEqual(stock(),[[10,5,0]]);
 for(const actor of [1,2])assert.throws(()=>move(1,"receive",actor),/invalid transfer scope/);
 move(1,"receive",3);
 assert.throws(()=>move(1,"receive",3),/immutable transit event/);
 assert.deepEqual(stock(),[[10,5,0],[11,3,0]]);
 db.exec("UPDATE jos_inventory_transfer_lines SET quantity=4 WHERE transfer_id=2");
 move(2,"request",1);
 move(2,"cancel",2);
 assert.deepEqual(stock(),[[10,5,0],[11,3,0]]);
 assert.deepEqual(Object.values(db.prepare("SELECT count(*),sum(quantity_delta) FROM jos_inventory_stock_ledger").get()),[2,0]);
 console.log("PASS inventory transit fixture, tenant and serial fences, reservation, separate receiver, single receipt and balanced movements");
} finally {db.close();}
