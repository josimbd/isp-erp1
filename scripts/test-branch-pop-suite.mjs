/* Branch & POPs pages against the real schema and migrations, with synthetic rows.
 * No production data, provider or device calls. */
import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";

const bundle=(await build({stdin:{resolveDir:process.cwd(),contents:`
 export * as branches from "./app/routes/branches";
 export * as customers from "./app/routes/pop.customers";
 export * as transfers from "./app/routes/pop.transfers";
 export * as bandwidth from "./app/routes/pop.bandwidth";
 export * as wallets from "./app/routes/pop.wallets";
 export * as renewals from "./app/routes/pop.renewals";
 export * as sms from "./app/routes/pop.sms";
 export * as lock from "./app/lib/price-lock.server";
 export {requestConnection} from "./app/lib/customer-connection.server";
 export {runScheduledAutoOff} from "./app/lib/scheduled-auto-off.server";
 export {withPopPrefix} from "./app/lib/pop-username.server";
 export {popBrands,isPopLogo} from "./app/lib/pop-brand.server";
 export * as identity from "./app/routes/api.pop-identity.$popId.$part";
 export {savePackageAdministration as saveRate} from "./app/lib/package-tariff.server";
 export * as menu from "./app/lib/sidebar-menu";
 export {defaultMenu} from "./app/lib/ui-catalog";
`},bundle:true,write:false,platform:"node",format:"cjs",jsx:"automatic",loader:{".css":"empty"},external:["react","react/*","react-router"],
plugins:[{name:"synthetic-session",setup(b){
 b.onResolve({filter:/\/(auth|installation-identity)\.server$/},a=>({path:a.path.split("/").pop(),namespace:"synthetic"}));
 b.onLoad({filter:/.*/,namespace:"synthetic"},a=>({contents:a.path==="auth.server"?
  `export const getStaffSession=async env=>env.actor;export const hashPassword=async()=>({passwordHash:"hash",passwordSalt:"salt",iterations:1});export const isSameOrigin=request=>request.headers.get("origin")===new URL(request.url).origin;
   export const hasPermission=(actor,p)=>!!actor&&(actor.permissions.includes("*")||actor.permissions.includes(p));`:
  `export const installationTenant=async()=>"synthetic";`}));
}}]})).outputFiles[0].text;
const loaded={exports:{}};new Function("module","exports","require",bundle)(loaded,loaded.exports,createRequire(import.meta.url));
const app=loaded.exports;

const sql=new DatabaseSync(":memory:");
sql.exec(fs.readFileSync("schema.sql","utf8"));
// Columns that older installations added outside the migration files.
for(const column of ["expire_date TEXT","client_code TEXT","username TEXT","billing_status TEXT","mikrotik_router_id INTEGER","client_type TEXT","billing_start_month TEXT","protocol_type TEXT"])try{sql.exec("ALTER TABLE customers ADD COLUMN "+column);}catch{/* already in schema */}
const addArchive=()=>{try{sql.exec("ALTER TABLE pops ADD COLUMN archived_at TEXT");}catch{/* already in schema */}};
const files=fs.readdirSync("migrations").filter(f=>f.endsWith(".sql")).sort();
for(const file of files)try{sql.exec(fs.readFileSync("migrations/"+file,"utf8"));}catch(error){if(/branch-pop-suite|reseller-wallets|package-network-tariffs/.test(file))throw error;}
sql.exec(fs.readFileSync("migrations/2026-12-31-branch-pop-suite.sql","utf8")); // safe to run again
addArchive();
const count=table=>sql.prepare("SELECT COUNT(*) AS n FROM "+table).get().n;
for(const table of ["pops","pop_parents","customer_pop_transfers","pop_day_renewals","pop_sms_entries"])assert.equal(count(table),0,"No demo rows: "+table);

sql.exec(`
INSERT INTO staff(id,name,email,role) VALUES(1,'Owner','owner@example.invalid','super_admin'),(2,'Admin','admin@example.invalid','admin'),(3,'North staff','north@example.invalid','staff'),(4,'Alpha staff','alpha@example.invalid','staff'),(5,'Unassigned','none@example.invalid','staff');
INSERT INTO branches(id,branch_code,name,status) VALUES(10,'NORTH','North','active'),(20,'SOUTH','South','active');
INSERT INTO pops(id,branch_id,pop_code,name,pop_mode,status) VALUES(1,10,'AA','Alpha','mac_reseller','active'),(2,20,'BB','Beta','bw_reseller','active'),(3,10,'CC','Own POP','own','active');
INSERT INTO erp_mikrotik_routers(id,name,host,username,password_ciphertext,is_active,branch_id,pop_id) VALUES(11,'R1','h1','u','x',1,10,1),(12,'R2','h2','u','x',1,20,2),(13,'R3','h3','u','x',1,10,3);
INSERT INTO packages(id,name,speed_mbps,price,duration_days) VALUES(1,'Plan',20,500,30);
INSERT INTO package_tariff_rates(package_id,scope,buy_minor,sell_minor,monthly_minor) VALUES(1,'global',30000,50000,50000);
INSERT INTO customers(id,name,phone,package_id,status,billing_status,monthly_bill,client_code,mikrotik_router_id,expire_date,updated_at) VALUES
 (101,'Client A','0100',1,'active','active',500,'C101',11,'2020-01-01','2026-01-01 00:00:00'),(102,'Client B','0200',1,'active','active',500,'C102',12,'2020-01-01','2026-01-01 00:00:00'),(103,'Gone A','0300',1,'left','left',500,'C103',11,NULL,'2026-01-01 00:00:00');
INSERT INTO staff_branch_scopes(staff_id,branch_id,pop_id,assigned_by) VALUES(3,10,NULL,1),(4,10,1,1);
`);
const DB={
 prepare(query){let args=[];const run=()=>sql.prepare(query);
  return {bind(...values){args=values;return this;},first:async key=>{const row=run().get(...args)??null;return row&&key?row[key]:row;},all:async()=>({results:run().all(...args)}),run:async()=>({meta:run().run(...args)})};},
 async batch(items){sql.exec("BEGIN");try{const out=[];for(const item of items)out.push(await item.run());sql.exec("COMMIT");return out;}catch(error){sql.exec("ROLLBACK");throw error;}}
};
const all=["customers.view","customers.update","customers.create","customers.expiry.extend","payments.branch_ledger.view","payments.transfer.request","branches.view"];
const owner={staffId:1,role:"super_admin",permissions:["*"]},admin={staffId:2,role:"admin",permissions:["*"]},
 north={staffId:3,role:"staff",permissions:all},alpha={staffId:4,role:"staff",permissions:all},nobody={staffId:5,role:"staff",permissions:all};
const origin="https://fixture.invalid",context=actor=>({cloudflare:{env:{DB,actor}}});
const load=(page,actor,search="")=>app[page].loader({context:context(actor),params:{},request:new Request(origin+"/pop/"+page+search)});
const post=(page,actor,fields,from=origin)=>{const body=new FormData();for(const [k,v] of Object.entries(fields))body.set(k,String(v));
 return app[page].action({context:context(actor),params:{},request:new Request(origin+"/pop/"+page,{method:"POST",headers:{origin:from},body})});};
const status=code=>error=>error instanceof Response&&error.status===code;
const balance=pop=>sql.prepare("SELECT COALESCE(SUM(e.delta_minor),0) AS n FROM reseller_wallets w LEFT JOIN reseller_wallet_entries e ON e.wallet_id=w.id WHERE w.scope=?").get("pop:"+pop).n;
const ok=async(call,message)=>assert.deepEqual(await call,{message});
const refused=async(call,pattern)=>assert.match((await call).error,pattern);

// 1. Hierarchy: Head Office, branch or POP as the parent.
{
 const create=(actor,code,parent,mode="mac_reseller")=>post("branches",actor,{intent:"pop-create",pop_code:code,name:code,pop_mode:mode,status:"active",parent});
 assert.equal((await create(owner,"MAIN","")).status,303);
 assert.equal((await create(owner,"UNDER","branch:20")).status,303);
 assert.equal((await create(owner,"SUBA","pop:1")).status,303);
 const row=code=>sql.prepare("SELECT p.id,p.branch_id,l.parent_pop_id FROM pops p LEFT JOIN pop_parents l ON l.pop_id=p.id WHERE pop_code=?").get(code);
 assert.equal(row("MAIN").branch_id,null);assert.equal(row("UNDER").branch_id,20);
 assert.deepEqual({branch:row("SUBA").branch_id,parent:row("SUBA").parent_pop_id},{branch:10,parent:1},"A Sub-POP takes its parent's branch");
 const wallet=sql.prepare("SELECT mode,credit_limit_minor,enabled FROM reseller_wallets WHERE scope=?");
 if(count("reseller_wallet_installation"))assert.deepEqual({...wallet.get("pop:"+row("SUBA").id)},{mode:"prepaid",credit_limit_minor:0,enabled:1});
 for(const parent of ["pop:999","pop:x","branch:0","1"])assert.equal((await create(owner,"BAD","pop:999"===parent?parent:parent)).status,400,parent);
 const manager={...north,permissions:[...all,"branches.manage"]};
 assert.equal((await create(manager,"NSUB","pop:1")).status,303);
 for(const parent of ["","branch:20","pop:2"])assert.equal((await create(manager,"NBAD",parent)).status,403,"Another branch is refused: "+parent);
 assert.equal((await create({...alpha,permissions:[...all,"branches.manage"]},"ABAD","pop:1")).status,403,"POP staff cannot create POPs");
 const sub=row("SUBA").id;
 assert.equal((await post("branches",owner,{intent:"pop-parent",pop_id:1,parent:"pop:"+sub})).status,409,"No loop");
 assert.equal((await post("branches",owner,{intent:"pop-parent",pop_id:sub,parent:"pop:2"})).status,409,"No other branch");
 assert.equal((await post("branches",manager,{intent:"pop-status",pop_id:1,status:"inactive"})).status,403);
 assert.equal((await post("branches",owner,{intent:"pop-status",pop_id:3,status:"inactive"})).status,303);
 assert.equal(sql.prepare("SELECT status FROM pops WHERE id=3").get().status,"inactive");
 assert.equal((await post("branches",owner,{intent:"pop-status",pop_id:3,status:"active"})).status,303);
 const seen=await load("branches",north);
 assert.ok(seen.pops.length&&seen.pops.every(p=>p.branch_id===10));assert.deepEqual(seen.writableBranches,[],"View permission alone cannot create");
 assert.equal(seen.pops.find(p=>p.id===sub).parent_name,"Alpha");
 assert.deepEqual((await load("branches",nobody)).pops,[]);
}
const sub=sql.prepare("SELECT id FROM pops WHERE pop_code='SUBA'").get().id;

// 1b. Contact details, credit, plan rates and login are saved with the POP.
{
 const base={intent:"pop-create",name:"Full POP",pop_mode:"mac_reseller",status:"active",parent:"",profile:"1",email:"Full@example.invalid",other_phone:"0199",district:"Dhaka",upazila:"Test",minimum_recharge:"50"};
 const phrase=crypto.randomUUID(),tooShort=phrase.slice(0,5),login=value=>({password:value,confirm_password:value});
 const signIn={create_login:"on",username:"fullpop",role_key:"viewer",...login(phrase)};
 sql.exec("INSERT INTO package_tariff_rates(package_id,scope,buy_minor,sell_minor,monthly_minor) VALUES(1,'pop:2',31000,52000,52000)");
 const staffBefore=count("staff"),popsBefore=count("pops");
 for(const [fields,code] of [[login(tooShort),400],[{confirm_password:tooShort+phrase},400],[{role_key:"super_admin"},400],[{role_key:"admin"},400],[{email:""},400],[{username:"admin"},400],[{email:"north@example.invalid"},409]])
  assert.equal((await post("branches",owner,{...base,...signIn,pop_code:"FULL",...fields})).status,code,JSON.stringify(fields));
 assert.equal((await post("branches",admin,{...base,pop_code:"FULL",credit_limit:"500"})).status,403,"Only the Super Admin gives credit");
 assert.equal((await post("branches",owner,{...base,pop_code:"FULL",tariff_from:"pop:999"})).status,400);
 const manager={...north,permissions:[...all,"branches.manage"]};
 for(const extra of [signIn,{credit_limit:"5"},{tariff_from:"pop:2"},{minimum_recharge:"5"}])assert.equal((await post("branches",manager,{...base,minimum_recharge:"",parent:"branch:10",pop_code:"FULL",...extra})).status,403,JSON.stringify(extra));
 assert.deepEqual([count("staff"),count("pops")],[staffBefore,popsBefore],"A refused form saves nothing");
 assert.equal((await post("branches",owner,{...base,...signIn,pop_code:"FULL",credit_limit:"500",tariff_from:"pop:2"})).status,303);
 const id=sql.prepare("SELECT id FROM pops WHERE pop_code='FULL'").get().id,made=sql.prepare("SELECT s.id,s.role,c.login_id FROM staff s JOIN staff_auth a ON a.staff_id=s.id JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE s.email='full@example.invalid'").get();
 assert.equal(made.role,"staff");assert.equal(made.login_id,"fullpop");
 assert.deepEqual(sql.prepare("SELECT branch_id,pop_id FROM enterprise_staff_scopes WHERE staff_id=?").all(made.id).map(x=>({...x})),[{branch_id:null,pop_id:id}],"The login sees only its POP");
 assert.equal(sql.prepare("SELECT r.role_key FROM staff_role_assignments a JOIN roles r ON r.id=a.role_id WHERE a.staff_id=?").get(made.id).role_key,"viewer");
 assert.deepEqual({...sql.prepare("SELECT mode,credit_limit_minor FROM reseller_wallets WHERE scope=?").get("pop:"+id)},{mode:"postpaid",credit_limit_minor:50000});
 assert.equal(sql.prepare("SELECT buy_minor FROM package_tariff_rates WHERE scope=?").get("pop:"+id).buy_minor,31000);
 assert.ok(!JSON.stringify(sql.prepare("SELECT after_json FROM erp_audit_logs").all()).includes(phrase),"No password in the audit log");
 const seen=(await load("branches",owner)).pops.find(p=>p.id===id);
 assert.deepEqual([seen.email,seen.district,seen.minimum_recharge_minor],["full@example.invalid","Dhaka",5000]);
 assert.equal((await load("branches",north)).setup,null,"Setup choices stay with Head Office");
 const edit={intent:"pop-update-details",pop_id:id,name:"Full POP",profile:"1",email:"new@example.invalid",minimum_recharge:"60",original_revision:seen.edit_revision};
 assert.equal((await post("branches",owner,edit)).status,303);assert.equal((await post("branches",owner,{...edit,email:"stale@example.invalid"})).status,409);
 assert.equal(sql.prepare("SELECT email FROM pop_profiles WHERE pop_id=?").get(id).email,"new@example.invalid","A stale edit changes nothing");
 await refused(post("wallets",owner,{intent:"recharge",pop_id:id,amount:"59.99",reference:"MIN1"}),/minimum recharge/);
 await ok(post("wallets",owner,{intent:"recharge",pop_id:id,amount:"60",reference:"MIN2"}),"Recharge saved.");
 assert.equal((await post("branches",owner,{...base,...signIn,username:"branchpop",email:"branchpop@example.invalid",parent:"branch:20",pop_code:"FULLB"})).status,303);
 assert.equal(sql.prepare("SELECT x.branch_id FROM enterprise_staff_scopes x JOIN staff s ON s.id=x.staff_id WHERE s.email='branchpop@example.invalid'").get().branch_id,20);
}

// 2. Wallets: prepaid by default, credit only from the Super Admin.
await ok(post("wallets",owner,{intent:"recharge",pop_id:1,amount:"100",reference:"R1"}),"Recharge saved.");
await ok(post("wallets",owner,{intent:"recharge",pop_id:1,amount:"100",reference:"R1"}),"Recharge saved.");
assert.equal(balance(1),10000,"A repeated recharge is saved once");
await refused(post("wallets",owner,{intent:"recharge",pop_id:1,amount:"200",reference:"R1"}),/already used/);
for(const actor of [north,alpha])await refused(post("wallets",actor,{intent:"recharge",pop_id:1,amount:"5",reference:"N1"}),/Permission/);
await assert.rejects(post("wallets",owner,{intent:"recharge"},"https://other.invalid"),status(403));
const revision=pop=>sql.prepare("SELECT revision FROM reseller_wallets WHERE scope=?").get("pop:"+pop).revision;
const terms=(actor,limit)=>post("wallets",actor,{intent:"terms",pop_id:1,commission:"5",limit,enabled:"on",revision:revision(1)});
await refused(terms(admin,"50"),/Super Admin/);
await ok(terms(admin,"0"),"Saved.");
await ok(terms(owner,"50"),"Saved.");
assert.deepEqual((await load("wallets",alpha)).wallets.map(w=>w.scope),["pop:1"],"POP staff see only their own wallet");
assert.deepEqual((await load("wallets",nobody)).wallets,[]);
assert.ok((await load("wallets",alpha,"?tab=history")).history.every(h=>h.scope==="pop:1"));
assert.equal((await load("wallets",alpha)).canManage,false);

// 3. Day renew: charge by days, credit limit, parent commission.
sql.prepare("INSERT INTO package_tariff_rates(package_id,scope,buy_minor,sell_minor,monthly_minor) VALUES(1,?,36000,50000,50000)").run("pop:"+sub);
sql.prepare("INSERT INTO erp_mikrotik_routers(id,name,host,username,password_ciphertext,is_active,branch_id,pop_id) VALUES(14,'R4','h4','u','x',1,10,?)").run(sub);
sql.exec("INSERT INTO customers(id,name,phone,package_id,status,billing_status,monthly_bill,client_code,mikrotik_router_id,expire_date,updated_at) VALUES(104,'Sub client','0400',1,'active','active',500,'C104',14,NULL,'2026-01-01 00:00:00')");
const renew=(actor,client,days,charge,reference)=>post("renewals",actor,{client,days,charge,reference});
await ok(renew(alpha,"C101",10,10000,"D1"),"Client renewed.");
assert.equal(balance(1),0,"10 of 30 days of a 300 taka rate is 100 taka");
await ok(renew(alpha,"C101",10,10000,"D1"),"Client renewed.");assert.equal(balance(1),0,"Repeat is charged once");
 // An idempotency reference is bound to the original customer, POP, actor, days and charge.
 const expiryReplay=sql.prepare("SELECT expire_date FROM customers WHERE id=101").get().expire_date;
 const receiptsBefore=count("pop_day_renewals"), ledgerBefore=count("reseller_wallet_entries");
 await refused(renew(alpha,"C102",10,10000,"D1"),/not found/);
 await refused(renew(alpha,"C101",10,9999,"D1"),/reference is already used/);
 await refused(renew(owner,"C101",10,10000,"D1"),/reference is already used/);
 sql.exec("INSERT INTO customers(id,name,phone,package_id,status,billing_status,monthly_bill,client_code,mikrotik_router_id,expire_date,updated_at) VALUES(105,'Same POP replay target','0500',1,'active','active',500,'C105',11,'2020-01-01','2026-01-01 00:00:00')");
 await refused(renew(alpha,"C105",10,10000,"D1"),/reference is already used/);
 assert.deepEqual([count("pop_day_renewals"),count("reseller_wallet_entries"),balance(1)],[receiptsBefore,ledgerBefore,0]);
 assert.equal(sql.prepare("SELECT expire_date FROM customers WHERE id=101").get().expire_date,expiryReplay);
 assert.equal(sql.prepare("SELECT expire_date FROM customers WHERE id=105").get().expire_date,"2020-01-01");
 sql.exec("DELETE FROM customers WHERE id=105");

await ok(renew(alpha,"C101",5,5000,"D2"),"Client renewed.");assert.equal(balance(1),-5000,"Credit limit is used");
const before=sql.prepare("SELECT expire_date FROM customers WHERE id=101").get().expire_date;
await refused(renew(alpha,"C101",1,1000,"D3"),/do not cover/);
assert.equal(sql.prepare("SELECT expire_date FROM customers WHERE id=101").get().expire_date,before,"A refused charge does not extend the client");
await refused(renew(alpha,"C102",1,1000,"D4"),/not found/);
await refused(renew(alpha,"C104",1,1200,"D5"),/not found/);
await refused(renew(owner,"C101",1,999,"D6"),/rate changed/);
await ok(post("wallets",owner,{intent:"recharge",pop_id:1,amount:"80",reference:"R2"}),"Recharge saved.");
assert.equal(balance(1),3000,"The next recharge settles the used credit first");
await ok(post("wallets",owner,{intent:"recharge",pop_id:sub,amount:"20",reference:"R1"}),"Recharge saved.");
await ok(renew(owner,"C104",10,12000,"D7").then(async first=>first.error?(await post("wallets",owner,{intent:"recharge",pop_id:sub,amount:"100",reference:"R3"}),renew(owner,"C104",10,12000,"D7")):first),"Client renewed.");
assert.equal(balance(sub),0);assert.equal(balance(1),5000,"The parent POP earns the 60 taka monthly difference for 10 days");
assert.ok((await load("renewals",alpha)).pops.every(p=>p.id===1));

// 4. SMS wallet.
await ok(post("sms",owner,{intent:"rate",scope:"global",rate:"0.50"}),"Saved.");
await ok(post("sms",owner,{intent:"purchase",pop_id:1,units:40,reference:"S1"}),"Saved.");
assert.equal(balance(1),3000,"40 SMS at 0.50 taka cost 20 taka");
await refused(post("sms",owner,{intent:"usage",pop_id:1,units:41,reference:"S2",note:"Used"}),/too low/);
await assert.rejects(post("sms",alpha,{intent:"grant",pop_id:1,units:5,reference:"S3"}),status(403));
assert.deepEqual((await load("sms",north)).entries.map(e=>e.pop_name),["Alpha"]);

// 4b. One switch for every client of a POP. It restores only what it turned off.
{
 const pop=80;
 sql.exec(`INSERT INTO pops(id,branch_id,pop_code,name,pop_mode,status) VALUES(80,10,'SW','Switch POP','mac_reseller','active');
  INSERT INTO erp_mikrotik_routers(id,name,host,username,password_ciphertext,is_active,branch_id,pop_id) VALUES(80,'R80','h80','u','x',1,10,80);`);
 for(const [id,state,billing] of [[801,"active","active"],[802,"active","active"],[803,"active","active"],[804,"left","left"],[805,"active","active"]])
  sql.prepare("INSERT INTO customers(id,name,phone,package_id,status,billing_status,monthly_bill,client_code,mikrotik_router_id,username,protocol_type) VALUES(?,?,?,1,?,?,500,?,80,?,'pppoe')").run(id,"Line "+id,"0"+id,state,billing,"C"+id,"line"+id);
 // Requests are marked by the database, so billing still reads them correctly.
 const marks=id=>sql.prepare("SELECT desired_state||':'||COALESCE(detail,'by hand') AS x FROM customer_connection_control_audit WHERE customer_id=? AND action='requested' ORDER BY version").all(id).map(r=>r.x);
 const change=(id,to,version,actor=1)=>app.requestConnection(DB,id,to,actor,version);
 const flip=async(actor,state)=>{const answer=await post("branches",actor,{intent:"pop-clients",pop_id:pop,state});return {status:answer.status,...await answer.json()};};
 const ids=answer=>answer.clients.map(c=>c.id),counts=async()=>(await load("branches",owner)).switches.find(x=>x.scope==="pop:"+pop);
 assert.equal((await change(803,"off",0,null)).status,200,"Billing had already turned this client off");
 assert.deepEqual({...await counts()},{scope:"pop:"+pop,running:3,stopped:0});
 for(const actor of [north,alpha,{...north,permissions:["*"]},{...admin,permissions:["branches.manage","customers.update"]}])assert.equal((await flip(actor,"off")).status,403);
 assert.equal((await load("branches",north)).switches,null,"Only Head Office sees the switch");
 assert.equal((await flip(owner,"maybe")).status,400);
 const off=await flip(owner,"off");
 assert.deepEqual(ids(off),[801,802,805],"Left and already stopped clients are not touched");
 assert.equal(count("customer_connection_control"),1,"The action itself changes no line");
 for(const c of off.clients)assert.equal((await change(c.id,"off",c.version)).status,200);
 assert.deepEqual({...await counts()},{scope:"pop:"+pop,running:0,stopped:3});
 // Staff turned one client on and off again by hand, so the switch leaves that client off.
 await change(802,"on",1);await change(802,"off",2);
 // The router refused one request. It can be tried again and is still restored.
 sql.exec("UPDATE customer_connection_control SET sync_state='failed',requested_pppoe_username=NULL WHERE customer_id=805");
 const again=await flip(owner,"off");assert.deepEqual(ids(again),[805]);
 assert.equal((await change(805,"off",again.clients[0].version)).status,200);
 const on=await flip(owner,"on");assert.deepEqual(ids(on),[801,805]);
 for(const c of on.clients)assert.equal((await change(c.id,"on",c.version)).status,200);
 assert.deepEqual({...await counts()},{scope:"pop:"+pop,running:2,stopped:0});
 assert.deepEqual(marks(801),["off:branch switch by staff 1","on:branch switch by staff 1"]);
 assert.deepEqual(marks(802),["off:branch switch by staff 1","on:by hand","off:by hand"]);
 assert.deepEqual(sql.prepare("SELECT action FROM erp_audit_logs WHERE action LIKE 'pop.clients.%' ORDER BY id").all().map(x=>x.action),["pop.clients.off","pop.clients.off","pop.clients.on"]);
 // Automatic OFF for unpaid clients keeps working after the switch. A client staff set ON by hand is still skipped.
 for(const id of [810,811,812])sql.prepare("INSERT INTO customers(id,name,phone,package_id,status,billing_status,monthly_bill,client_code,mikrotik_router_id,username,protocol_type,expire_date) VALUES(?,?,?,1,'active','active',500,?,80,?,'pppoe','2026-01-05')").run(id,"Due "+id,"0"+id,"C"+id,"due"+id);
 for(const id of [810,811,812])sql.prepare("INSERT INTO invoices(id,customer_id,invoice_number,amount,status,billing_period,issue_date,due_date) VALUES(?,?,?,500,'unpaid','2026-01','2026-01-01','2026-01-05')").run(id,id,"INV-"+id);
 for(const column of ["erp_mikrotik_routers ADD COLUMN connection_mode TEXT","customers ADD COLUMN is_vip INTEGER DEFAULT 0"])try{sql.exec("ALTER TABLE "+column);}catch{/* already there */}
 sql.exec("UPDATE erp_mikrotik_routers SET connection_mode='router_agent' WHERE id=80");
 sql.exec("CREATE TABLE IF NOT EXISTS mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,token_hash TEXT,is_active INTEGER)");
 sql.exec("INSERT INTO mikrotik_router_agent_tokens(router_id,token_hash,is_active) VALUES(80,'"+"a".repeat(64)+"',1)");
 sql.exec("INSERT INTO settings(key,value) VALUES('auto_off_enabled','true'),('auto_off_time_dhaka','00:05'),('auto_off_grace_days','0') ON CONFLICT(key) DO UPDATE SET value=excluded.value");
 await change(811,"on",0,2); // set ON by hand before the switch
 const down=await flip(owner,"off");for(const c of down.clients)await change(c.id,"off",c.version);
 const autoOff=async()=>{const queued=[];await app.runScheduledAutoOff(DB,new Date("2026-02-01T18:05:00Z"),async(_db,_router,id)=>{queued.push(id);});return queued.sort();};
 sql.exec("UPDATE customers SET archived_at='2026-01-01' WHERE id IN (801,805)");
 assert.deepEqual(await autoOff(),[],"Clients the switch turned off are left to the switch");
 const up=await flip(owner,"on");for(const c of up.clients)await change(c.id,"on",c.version);
 assert.deepEqual(marks(811),["on:by hand","off:branch switch by staff 1","on:by hand"]);
 assert.deepEqual(await autoOff(),[810,812],"Unpaid clients go off again after the switch restored them");
 assert.deepEqual({...sql.prepare("SELECT desired_state,requested_by_staff_id FROM customer_connection_control WHERE customer_id=810").get()},{desired_state:"off",requested_by_staff_id:null});
 assert.deepEqual(await autoOff(),[],"Once only");
 // Paid: billing turns the line on. Next month's due still turns it off.
 assert.equal((await change(810,"on",3,null)).status,200);assert.deepEqual(await autoOff(),[810]);
 assert.equal((await flip(owner,"on")).clients.length,0,"The switch never brings back a client that billing turned off");
 // Automatic ON after a payment is refused for a client with a manual OFF. A switch OFF does not count as one.
 const manualOff=/NOT EXISTS\((SELECT 1 FROM customer_connection_control_audit a\s+WHERE a\.customer_id=)customer_connection_control\.customer_id( AND a\.action='requested'\s+AND a\.actor_staff_id IS NOT NULL AND a\.desired_state='off')\)/.exec(fs.readFileSync("app/lib/payment-settlement.server.ts","utf8"));
 const refusesPayment=id=>!!sql.prepare(manualOff[1]+"?"+manualOff[2]).get(id);
 assert.deepEqual([refusesPayment(810),refusesPayment(802)],[false,true]);
 sql.exec("UPDATE customers SET archived_at='2026-01-01' WHERE id BETWEEN 801 AND 812");
 // Own branch: only clients directly under it. Its POPs have their own switch.
 sql.exec(`INSERT INTO branches(id,branch_code,name,status) VALUES(30,'OWN','Own branch','active');
  INSERT INTO pops(id,branch_id,pop_code,name,pop_mode,status) VALUES(81,30,'OB','Branch POP','own','active');
  INSERT INTO erp_mikrotik_routers(id,name,host,username,password_ciphertext,is_active,branch_id,pop_id) VALUES(81,'R81','h81','u','x',1,30,NULL),(82,'R82','h82','u','x',1,30,81);`);
 for(const [id,router] of [[821,81],[822,82]])sql.prepare("INSERT INTO customers(id,name,phone,package_id,status,billing_status,monthly_bill,client_code,mikrotik_router_id,username,protocol_type) VALUES(?,?,?,1,'active','active',500,?,?,?,'pppoe')").run(id,"Own "+id,"0"+id,"C"+id,router,"own"+id);
 const branch=async(actor,state)=>{const answer=await post("branches",actor,{intent:"pop-clients",branch_id:30,state});return {status:answer.status,...await answer.json()};};
 assert.equal((await branch(north,"off")).status,403);
 const branchOff=await branch(owner,"off");assert.deepEqual(ids(branchOff),[821]);
 await change(821,"off",0);assert.deepEqual(ids(await branch(owner,"on")),[821]);
 sql.exec("UPDATE customers SET archived_at='2026-01-01' WHERE id IN (821,822)");
}

// 4c. Billing mode for a POP and an own branch. Only the Super Admin chooses it.
{
 const mode=(actor,fields)=>post("wallets",actor,{intent:"terms",commission:"0",enabled:"on",...fields});
 const saved=scope=>({...sql.prepare("SELECT mode,credit_limit_minor FROM reseller_wallets WHERE scope=?").get(scope)});
 assert.ok(!(await load("wallets",owner)).wallets.some(w=>w.scope==="branch:20"),"A branch has no wallet until a mode is chosen");
 await refused(post("wallets",owner,{intent:"recharge",branch_id:20,amount:"5",reference:"B0"}),/Prepaid or Postpaid/);
 for(const actor of [admin,north])await refused(mode(actor,{branch_id:20,mode:"prepaid"}),/Super Admin|Permission/);
 await refused(mode(owner,{branch_id:20,mode:"postpaid",limit:"0"}),/credit limit/);
 await refused(mode(owner,{branch_id:20,mode:"other"}),/Prepaid or Postpaid/);
 await ok(mode(owner,{branch_id:20,mode:"postpaid",limit:"1000"}),"Saved.");assert.deepEqual(saved("branch:20"),{mode:"postpaid",credit_limit_minor:100000});
 await ok(post("wallets",owner,{intent:"recharge",branch_id:20,amount:"5",reference:"B1"}),"Recharge saved.");
 const south={staffId:600,role:"staff",permissions:all};
 sql.exec("INSERT INTO staff(id,name,email,role) VALUES(600,'South','south@example.invalid','staff');INSERT INTO staff_branch_scopes(staff_id,branch_id,assigned_by) VALUES(600,20,1)");
 assert.ok((await load("wallets",south)).wallets.some(w=>w.scope==="branch:20"));
 for(const actor of [north,alpha])assert.ok(!(await load("wallets",actor)).wallets.some(w=>w.scope==="branch:20"),"Another branch stays hidden");
 // The monthly bill comes from the same ledger.
 const wallet=sql.prepare("SELECT id FROM reseller_wallets WHERE scope='branch:20'").get().id;
 sql.prepare("INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,noted_at) VALUES(?,'x1','charge',-20000,'2025-03-31 17:59:00'),(?,'x2','charge',-30000,'2025-03-31 18:00:00'),(?,'x3','funding',10000,'2025-04-10 00:00:00')").run(wallet,wallet,wallet);
 assert.deepEqual({...(await load("wallets",south,"?tab=bills&month=2025-04")).bills[0]},{scope:"branch:20",name:"South",code:"SOUTH",opening:-20000,charged:30000,paid:10000});
 await ok(mode(owner,{branch_id:20,mode:"prepaid"}),"Saved.");assert.deepEqual(saved("branch:20"),{mode:"prepaid",credit_limit_minor:0});
 await ok(mode(owner,{pop_id:sub,mode:"postpaid",limit:"20"}),"Saved.");await ok(mode(owner,{pop_id:sub,mode:"prepaid"}),"Saved.");
 assert.deepEqual(saved("pop:"+sub),{mode:"prepaid",credit_limit_minor:0});
}

// 4d. Prefix, logo, National ID and a later login.
{
 const files=new Map(),bucket={put:async(k,v)=>{files.set(k,v);},delete:async k=>{files.delete(k);},get:async k=>files.has(k)?{body:files.get(k),httpMetadata:{contentType:"image/png"}}:null};
 const extra={CUSTOMER_DOCUMENTS:bucket,BRAND_ASSETS:bucket,NID_ENCRYPTION_KEY:"ab".repeat(32)};
 const png=new Blob([new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,...Array(20).fill(0)])],{type:"image/png"});
 const save=async(actor,fields)=>{const body=new FormData(),row=(await load("branches",owner)).pops.find(p=>p.id===2);
  for(const [k,v] of Object.entries({intent:"pop-update-details",pop_id:2,name:"Beta",address:"Beta road",phone:"0177",profile:"1",original_revision:row.edit_revision,...fields}))v instanceof Blob?body.set(k,v,"x.png"):body.set(k,String(v));
  return app.branches.action({context:{cloudflare:{env:{DB,actor,...extra}}},params:{},request:new Request(origin+"/branches",{method:"POST",headers:{origin},body})});};
 const number="1".repeat(10);
 for(const [fields,code] of [[{username_prefix:"_x"},400],[{username_prefix:"a b"},400],[{nid_number:"123"},400],[{nid_front:new Blob(["not an image at all"])},415]])assert.equal((await save(owner,fields)).status,code,JSON.stringify(fields));
 assert.equal(files.size,0);
 assert.equal((await save(owner,{username_prefix:"bt_",logo:png,nid_number:number,nid_front:png,original_revision:"0".repeat(64)})).status,409);assert.equal(files.size,0,"A refused edit keeps no file");
 assert.equal((await save(owner,{username_prefix:"bt_",logo:png,nid_number:number,nid_front:png})).status,303);
 const stored=sql.prepare("SELECT * FROM pop_profiles WHERE pop_id=2").get();
 assert.ok(stored.logo_asset&&stored.nid_front_key.startsWith("pop-private/")&&!stored.nid_number_ciphertext.includes(number));
 const seen=(await load("branches",owner)).pops.find(p=>p.id===2);
 assert.deepEqual([seen.username_prefix,seen.has_nid_number,seen.has_nid_front,seen.has_nid_back],["bt_",1,1,0]);assert.ok(!JSON.stringify(seen).includes("pop-private"));
 const southSees=(await load("branches",{staffId:600,role:"staff",permissions:all})).pops.find(p=>p.id===2);assert.equal(southSees.has_nid_number,undefined);
 const view=(actor,part)=>app.identity.loader({context:{cloudflare:{env:{DB,actor,...extra}}},params:{popId:"2",part},request:new Request(origin)});
 assert.equal((await (await view(owner,"number")).json()).number,number);assert.equal((await view(owner,"front")).status,200);
 await assert.rejects(view(owner,"back"),status(404));for(const actor of [north,{...north,permissions:["*"]}])await assert.rejects(view(actor,"number"),status(403));
 assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM erp_audit_logs WHERE action='pop.identity.view'").get().n,2);
 // Saving again without files keeps them. The logo can be removed.
 assert.equal((await save(owner,{username_prefix:"bt_"})).status,303);assert.equal(sql.prepare("SELECT logo_asset FROM pop_profiles WHERE pop_id=2").get().logo_asset,stored.logo_asset);
 const brand={showLogo:false,logo:"/company.svg",companyName:"Company",address:"HQ",document:{kind:"receipt"}},own=await app.popBrands(DB,brand,"customer",[101,102]);
 assert.deepEqual(own,{102:{showLogo:true,logo:"/ui-assets/"+stored.logo_asset,companyName:"Beta",address:"Beta road\n0177",document:null}},"Only that POP's clients get its heading");
 assert.equal(await app.isPopLogo(DB,stored.logo_asset),true);assert.equal(await app.isPopLogo(DB,"a"+crypto.randomUUID()),false);
 assert.equal((await save(owner,{username_prefix:"bt_",remove_logo:"on"})).status,303);assert.equal(await app.isPopLogo(DB,stored.logo_asset),false);
 // The prefix is added once, by the client's own router or by the package.
 assert.equal(await app.withPopPrefix(DB,"karim",1,12),"bt_karim");assert.equal(await app.withPopPrefix(DB,"BT_karim",1,12),"BT_karim");
 assert.equal(await app.withPopPrefix(DB,"karim",1,11),"karim");assert.equal(await app.withPopPrefix(DB,"karim",1,null),"karim");
 sql.exec("UPDATE packages SET mikrotik_router_id=12 WHERE id=1");assert.equal(await app.withPopPrefix(DB,"karim",1,null),"bt_karim");sql.exec("UPDATE packages SET mikrotik_router_id=NULL WHERE id=1");
 const taken=await post("branches",owner,{intent:"pop-create",name:"T",pop_code:"TAKEN",pop_mode:"mac_reseller",status:"active",parent:"",profile:"1",username_prefix:"BT_"});assert.equal(taken.status,409);
 const phrase=crypto.randomUUID(),login={create_login:"on",username:"betapop",email:"betapop@example.invalid",role_key:"viewer",password:phrase,confirm_password:phrase};
 assert.equal((await save(owner,{username_prefix:"bt_",...login})).status,303);
 assert.equal(sql.prepare("SELECT x.pop_id FROM enterprise_staff_scopes x JOIN staff s ON s.id=x.staff_id WHERE s.email='betapop@example.invalid'").get().pop_id,2);
 assert.equal((await save(owner,{username_prefix:"bt_",...login,username:"betapop2",email:"b2@example.invalid"})).status,409,"One login per POP");
}

// 5. Customers stay inside each staff member's Branch/POP.
const ids=async(actor,search="")=>(await load("customers",actor,search)).rows.map(r=>r.id).sort();
assert.deepEqual(await ids(owner),[101,102,104]);assert.deepEqual(await ids(owner,"?tab=left"),[103]);
assert.deepEqual(await ids(north),[101,104]);assert.deepEqual(await ids(alpha),[101]);
assert.deepEqual(await ids(alpha,"?pop=2"),[]);assert.deepEqual(await ids(nobody),[]);
await assert.rejects(load("customers",null),status(401));
await assert.rejects(load("customers",{...alpha,permissions:[]}),status(403));
await load("bandwidth",alpha);

// 6. Transfer, history and the price lock.
await refused(post("transfers",owner,{client:"C101",router_id:14,reason:"Move",reference:"T0"}).then(r=>r.message?{error:r.message}:r),/transferred/);
await assert.rejects(post("transfers",north,{client:"C101",router_id:12,reason:"Move",reference:"T1"}),status(403));
await ok(post("transfers",owner,{client:"C101",router_id:12,reason:"Move",reference:"T1"}),"Client transferred.");
assert.deepEqual(await ids(alpha),[]);
assert.equal((await load("transfers",north)).history.length,2,"The old branch keeps the history");
assert.equal((await load("transfers",nobody)).history.length,0);
sql.exec("UPDATE customers SET monthly_bill=200 WHERE id=102");
await refused(post("transfers",admin,{client:"C102",router_id:11,reason:"Low",reference:"T2",price_override:"1"}),/Only the ISP Super Admin/);
await refused(post("transfers",owner,{client:"C102",router_id:11,reason:"Low",reference:"T2"}),/override/);
await ok(post("transfers",owner,{client:"C102",router_id:11,reason:"Low",reference:"T2",price_override:"1"}),"Client transferred.");
const lock=(actor,amount,router,override=false)=>app.lock.priceLockError(DB,actor,{packageId:1,routerId:router,amount},override);
assert.equal(await lock(admin,300,11),null,"Equal to the buy rate is allowed");
assert.match(await lock(admin,299.99,11,true),/300\.00/);
assert.match(await lock(alpha,299.99,11,true),/Only the ISP Super Admin/);
assert.equal(await lock(owner,100,11,true),null);
assert.equal(await lock(admin,100,13),null,"An own POP without its own rate has no buy rate");
assert.equal(await lock({...owner,staffId:3},100,11,true)===null,false,"An assigned Super Admin is not Head Office");

// 7. Own Branch cash-in-hand and Head Office handover.
sql.exec("INSERT INTO finance_accounts(id,account_name,account_type,created_by) VALUES(900,'Head Office Cash','cash',1)");
await ok(post("wallets",owner,{intent:"cash-account",branch_id:10,opening:"500"}),"Saved.");
const cash=sql.prepare("SELECT id FROM finance_accounts WHERE branch_id=10").get().id;
const held=id=>sql.prepare("SELECT COALESCE(SUM(CASE direction WHEN 'in' THEN amount ELSE -amount END),0) AS n FROM finance_ledger_entries WHERE account_id=?").get(id).n;
await refused(post("wallets",north,{intent:"handover",from:cash,to:900,amount:"501",reference:"H0"}),/enough cash/);
await ok(post("wallets",north,{intent:"handover",from:cash,to:900,amount:"300",reference:"H1"}),"Handover sent to Head Office.");
await refused(post("wallets",north,{intent:"handover",from:cash,to:900,amount:"300",reference:"H2"}),/enough cash/);
const handover=sql.prepare("SELECT id FROM payment_transfer_requests WHERE request_number='H1'").get().id;
await refused(post("wallets",{...north,permissions:["*"]},{intent:"decide",id:handover,decision:"approved"}),/Permission/);
assert.equal(held(cash),500,"Cash moves only after Head Office receives it");
await ok(post("wallets",owner,{intent:"decide",id:handover,decision:"approved"}),"Handover received.");
assert.equal(held(cash),200);assert.equal(held(900),300);
assert.equal((await load("wallets",nobody,"?tab=cash")).cash.accounts.length,0);

// 8. Saved sidebar layouts keep the owner's choices.
{
 const seed=app.defaultMenu(),copy=()=>JSON.parse(JSON.stringify(seed)),{branchSuiteMenu,menuNodes,isRetiredSidebarRoute}=app.menu;
 const branch=items=>menuNodes(items).find(n=>n.routeKey==="branches"&&n.children.length);
 const routes=items=>branch(items).children.filter(n=>!isRetiredSidebarRoute(n.routeKey)).map(n=>n.routeKey);
 // The parent itself opens All Branches & POPs, so it is not stored twice.
 const wanted=["pop-tariff-config","pop-customers","pop-transfers","pop-bandwidth","pop-wallets","pop-renewals","pop-sms"];
 assert.deepEqual(routes(branchSuiteMenu(copy(),seed)),wanted);
 const old=copy(),root=branch(old);
 root.children=root.children.filter(n=>!wanted.slice(1).includes(n.routeKey));
 root.children.find(n=>n.routeKey==="pop-tariff-config").label={en:"My tariffs",bn:"আমার ট্যারিফ"};
 menuNodes(old).find(n=>n.routeKey==="finance-reseller-wallets").visible=false;
 const upgraded=branchSuiteMenu(old,seed);
 assert.deepEqual(routes(upgraded),wanted);
 assert.equal(branch(upgraded).children.find(n=>n.routeKey==="pop-tariff-config").label.en,"My tariffs");
 assert.equal(branch(upgraded).children.find(n=>n.routeKey==="pop-wallets").visible,false,"A hidden wallet page stays hidden");
 const keys=menuNodes(upgraded).map(n=>n.key);assert.equal(keys.length,new Set(keys).size);
 assert.deepEqual(branchSuiteMenu(upgraded,seed),upgraded,"Applying it again changes nothing");
}
// 9. The Worker asks for the same permission before a page or its data request opens.
{
 const worker=fs.readFileSync("workers/app.ts","utf8"),start=worker.indexOf("  // Each page also limits rows"),rules=worker.slice(start,worker.indexOf("\n",worker.indexOf('  if (staffPage.startsWith("/pop/"))',start)));
 const permission=new Function("staffPage","method",rules+"\nreturn null;");
 for(const [path,method,wanted] of [["/branches","GET","branches.view"],["/branches","POST","branches.manage"],["/pop/customers","GET","customers.view"],["/pop/bandwidth","GET","customers.view"],
  ["/pop/transfers","GET","customers.view"],["/pop/transfers","POST","customers.update"],["/pop/wallets","GET","payments.branch_ledger.view"],["/pop/sms","POST","payments.branch_ledger.view"],
  ["/pop/renewals","GET","customers.expiry.extend"],["/pop/tariff-config","GET","branches.manage"],["/pop/notice","GET","branches.manage"]])assert.equal(permission(path,method),wanted,method+" "+path);
}
// 10. Login As POP, with the real session service.
{
 const code=(await build({stdin:{resolveDir:process.cwd(),contents:`export * from "./app/lib/pop-view.server";export {action} from "./app/routes/api.pop-view";export {action as logout} from "./app/routes/api.logout";export {createAdminSession,getStaffSession} from "./app/lib/auth.server";`},
  bundle:true,write:false,platform:"node",format:"cjs",external:["react","react/*","react-router"]})).outputFiles[0].text;
 const box={exports:{}};new Function("module","exports","require",code)(box,box.exports,createRequire(import.meta.url));const pop=box.exports;
 const env={DB,CACHE:{get:async()=>null,put:async()=>{},delete:async()=>{}},STAFF_SESSION_D1_MODE:"authoritative",PAYMENT_POLICY_MODE:"owner_standalone"};
 const cookie=(...parts)=>parts.join("; "),session=token=>"jupiter_session="+token;
 const call=(action,cookies,fields={},from=origin)=>{const body=new FormData();for(const [k,v] of Object.entries(fields))body.set(k,String(v));
  return pop[action]({context:{cloudflare:{env}},params:{},request:new Request(origin+(action==="logout"?"/api/logout":"/api/pop-view"),{method:"POST",headers:{origin:from,Cookie:cookies},body})});};
 const set=(response,name)=>response.headers.getSetCookie().map(x=>new RegExp("^"+name+"=([^;]*)").exec(x)?.[1]).find(x=>x!==undefined);
 const who=async token=>(await pop.getStaffSession(env,new Request(origin,{headers:{Cookie:session(token)}})))?.staffId;
 const notice=response=>new URL(response.headers.get("location")).searchParams.get("notice");
 const login=sql.prepare("SELECT id FROM staff WHERE email='betapop@example.invalid'").get().id;
 const boss=await pop.createAdminSession(env,1);assert.equal(await who(boss),1);
 for(const id of [2,login]){const token=await pop.createAdminSession(env,id);const answer=await call("action",session(token),{pop_id:2});assert.equal(set(answer,"jupiter_session"),undefined,"Only the Super Admin");assert.match(notice(answer),/Super Admin|Permission/);}
 assert.equal((await call("action",session(boss),{pop_id:2},"https://other.invalid")).status,403);
 // The first click makes a login that sees only that POP. The next one uses it again.
 const people=()=>sql.prepare("SELECT COUNT(*) AS n FROM staff").get().n,start=people();
 assert.match(notice(await call("action",session(boss),{pop_id:80})),/POP Admin role/);assert.equal(people(),start);
 sql.exec("INSERT INTO roles(role_key,role_name,is_active) SELECT 'pop_admin','POP Admin',1 WHERE NOT EXISTS(SELECT 1 FROM roles WHERE role_key='pop_admin');INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed) SELECT r.id,p.id,1 FROM roles r JOIN permissions p ON p.permission_key='payments.view' WHERE r.role_key='pop_admin'");
 for(const id of [2,login]){const token=await pop.createAdminSession(env,id);await call("action",session(token),{pop_id:80});assert.equal(people(),start,"Only the Super Admin makes a login");}
 for(let i=0;i<2;i++){
  const made=await call("action",session(boss),{pop_id:80}),token=set(made,"jupiter_session");assert.ok(token,notice(made));assert.equal(people(),start+1);
  const id=await who(token);assert.deepEqual(sql.prepare("SELECT branch_id,pop_id FROM enterprise_staff_scopes WHERE staff_id=?").all(id).map(x=>({...x})),[{branch_id:10,pop_id:80}]);
  assert.equal(sql.prepare("SELECT role FROM staff WHERE id=?").get(id).role,"staff");
 }
 assert.match(notice(await call("action",session(boss),{pop_id:9999})),/Select a POP/);
 const open=await call("action",session(boss),{pop_id:2}),view=set(open,"jupiter_session"),back=set(open,"jupiter_pop_return");
 assert.equal(await who(view),login);assert.equal(back,boss);assert.ok(open.headers.getSetCookie().every(x=>/HttpOnly; Secure; SameSite=Strict/.test(x)));
 const seen=token=>pop.popView(env,new Request(origin,{headers:{Cookie:session(token)}}));
 assert.deepEqual(await seen(view),{popId:2,name:"Beta",adminId:1,valid:true});assert.equal(await seen(boss),null);
 assert.equal(await pop.popViewWrite(env,await seen(view),"POST","/api/my-profile"),false);assert.equal(await pop.popViewWrite(env,await seen(view),"POST","/customers/new"),true);
 assert.equal(sql.prepare("SELECT actor_staff_id FROM erp_audit_logs WHERE action='pop.view.write'").get().actor_staff_id,1,"The real person is recorded");
 sql.exec("UPDATE staff SET is_active=0 WHERE id=1");assert.equal((await seen(view)).valid,false);sql.exec("UPDATE staff SET is_active=1 WHERE id=1");
 const started=sql.prepare("SELECT started_at_ms AS n FROM pop_view_sessions").get().n;
 sql.prepare("UPDATE pop_view_sessions SET started_at_ms=?").run(started-9*3600_000);assert.equal((await seen(view)).valid,false,"A view ends after 8 hours");sql.prepare("UPDATE pop_view_sessions SET started_at_ms=?").run(started);
 const exit=await call("action",cookie(session(view),"jupiter_pop_return="+back),{intent:"exit"});
 assert.equal(set(exit,"jupiter_session"),boss);assert.equal(set(exit,"jupiter_pop_return"),"");assert.equal(await who(view),undefined);assert.equal(await who(boss),1);
 assert.match(notice(await call("action",session(boss),{intent:"exit"})),/No POP view/);
 // Another staff member's session never comes back through Exit, and Sign out ends both.
 const second=await call("action",session(boss),{pop_id:2}),other=await pop.createAdminSession(env,2);
 const wrong=await call("action",cookie(session(set(second,"jupiter_session")),"jupiter_pop_return="+other),{intent:"exit"});assert.equal(new URL(wrong.headers.get("location")).pathname,"/login");assert.equal(set(wrong,"jupiter_session"),"");
 const third=await call("action",session(boss),{pop_id:2}),last=set(third,"jupiter_session");
 await call("logout",cookie(session(last),"jupiter_pop_return="+boss));assert.equal(await who(last),undefined);assert.equal(await who(boss),undefined);
}
// 11. Delete a POP. It is hidden and its login closes; history stays.
{
 const remove=(actor,id)=>post("branches",actor,{intent:"pop-delete",pop_id:id}),why=async(id,pattern)=>{const r=await remove(owner,id);assert.equal(r.status,409);assert.match((await r.json()).error,pattern);};
 assert.equal((await remove({...north,permissions:[...all,"branches.manage"]},80)).status,403);
 await why(1,/routers/);
 sql.exec("INSERT INTO pops(id,branch_id,pop_code,name,pop_mode,status) VALUES(90,10,'0090','Top','own','active'),(91,10,'0091','Below','own','active');INSERT INTO pop_parents(pop_id,parent_pop_id,assigned_by) VALUES(91,90,1)");
 await why(90,/Sub-POP/);
 sql.exec("INSERT OR IGNORE INTO reseller_wallet_installation VALUES(1,'synthetic');INSERT INTO reseller_wallets(id,tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled) VALUES(900,(SELECT tenant_id FROM reseller_wallet_installation),'pop:91','prepaid',0,0,1);INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,gross_minor) VALUES(900,'t1','funding',500,500)");
 await why(91,/wallet balance/);
 sql.exec("UPDATE pops SET archived_at='2026-01-01' WHERE id=91");assert.equal((await remove(owner,91)).status,404);sql.exec("UPDATE pops SET archived_at=NULL WHERE id=91");
 sql.exec("INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,gross_minor) VALUES(900,'t2','charge',-500,500)");
 await why(80,/routers/);sql.exec("UPDATE erp_mikrotik_routers SET pop_id=3 WHERE pop_id=80");
 for(const id of [91,90,80]){const r=await remove(owner,id);assert.equal(r.status,303,id+" "+(r.status===303?"":(await r.json()).error));}
 const row=sql.prepare("SELECT p.status,p.archived_at,c.login_enabled FROM pops p JOIN enterprise_staff_scopes e ON e.pop_id=p.id JOIN hrm_staff_account_controls c ON c.staff_id=e.staff_id WHERE p.id=80").get();
 assert.ok(row.archived_at);assert.equal(row.status,"inactive");assert.equal(row.login_enabled,0);
 const seen=await load("branches",owner);assert.ok(![80,90,91].some(id=>seen.pops.some(p=>p.id===id)));assert.ok(seen.usedCodes.includes("0091"),"Codes are not suggested again");
 assert.equal(seen.branches.find(b=>b.id===10).pop_count,seen.pops.filter(p=>p.branch_id===10).length);
 assert.equal((await post("branches",owner,{intent:"pop-status",pop_id:80,status:"active"})).status,404);
 assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM erp_audit_logs WHERE action='pop.delete'").get().n,3);
}
// 12. Delete a saved rate. The default stays while another rate follows it.
{
 const rate=(intent,scope,more={})=>{const f=new FormData();for(const [k,v] of Object.entries({intent,scope,package_id:1,...more}))f.set(k,String(v));return app.saveRate(DB,owner,f);};
 const has=scope=>!!sql.prepare("SELECT 1 FROM package_tariff_rates WHERE package_id=1 AND scope=?").get(scope);
 sql.exec("DELETE FROM package_tariff_rates WHERE scope<>'global'");
 await rate("tariff-save","pop:1",{monthly:500,buy:300,sell:450});assert.ok(has("pop:1"));
 await rate("tariff-reset","pop:1");await assert.rejects(()=>rate("tariff-delete","global"),/follows this default/);assert.ok(has("global"));
 await rate("tariff-delete","pop:1");assert.ok(!has("pop:1"));await assert.rejects(()=>rate("tariff-delete","pop:1"),/already deleted/);
 await rate("tariff-delete","global");assert.ok(!has("global"));
 assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM erp_audit_logs WHERE action='tariff-delete'").get().n,2);
}
sql.close();
console.log("PASS: Branch & POPs hierarchy, prepaid wallet and credit, day renew and commission, SMS, transfers, price lock, branch cash handover, staff scope, menu, billing mode, automatic OFF after the switch, prefix, logo, National ID and POP view");
