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
const files=fs.readdirSync("migrations").filter(f=>f.endsWith(".sql")).sort();
for(const file of files)try{sql.exec(fs.readFileSync("migrations/"+file,"utf8"));}catch(error){if(/branch-pop-suite|reseller-wallets|package-network-tariffs/.test(file))throw error;}
sql.exec(fs.readFileSync("migrations/2026-12-31-branch-pop-suite.sql","utf8")); // safe to run again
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
 const change=(id,to,version,actor=1)=>app.requestConnection(DB,id,to,actor,version);
 const flip=async(actor,state)=>{const answer=await post("branches",actor,{intent:"pop-clients",pop_id:pop,state});return {status:answer.status,...await answer.json()};};
 const ids=answer=>answer.clients.map(c=>c.id),counts=async()=>(await load("branches",owner)).switches.find(x=>x.id===pop);
 assert.equal((await change(803,"off",0,null)).status,200,"Billing had already turned this client off");
 assert.deepEqual({...await counts()},{id:pop,running:3,stopped:0});
 for(const actor of [north,alpha,{...north,permissions:["*"]},{...admin,permissions:["branches.manage","customers.update"]}])assert.equal((await flip(actor,"off")).status,403);
 assert.equal((await load("branches",north)).switches,null,"Only Head Office sees the switch");
 assert.equal((await flip(owner,"maybe")).status,400);
 const off=await flip(owner,"off");
 assert.deepEqual(ids(off),[801,802,805],"Left and already stopped clients are not touched");
 assert.equal(count("customer_connection_control"),1,"The action itself changes no line");
 for(const c of off.clients)assert.equal((await change(c.id,"off",c.version)).status,200);
 assert.deepEqual({...await counts()},{id:pop,running:0,stopped:3});
 // Staff turned one client on and off again by hand, so the switch leaves that client off.
 await change(802,"on",1);await change(802,"off",2);
 // The router refused one request. It can be tried again and is still restored.
 sql.exec("UPDATE customer_connection_control SET sync_state='failed',requested_pppoe_username=NULL WHERE customer_id=805");
 const again=await flip(owner,"off");assert.deepEqual(ids(again),[805]);
 assert.equal((await change(805,"off",again.clients[0].version)).status,200);
 const on=await flip(owner,"on");assert.deepEqual(ids(on),[801,805]);
 for(const c of on.clients)assert.equal((await change(c.id,"on",c.version)).status,200);
 assert.deepEqual({...await counts()},{id:pop,running:2,stopped:0});
 assert.deepEqual(sql.prepare("SELECT action FROM erp_audit_logs WHERE action LIKE 'pop.clients.%' ORDER BY id").all().map(x=>x.action),["pop.clients.off","pop.clients.off","pop.clients.on"]);
 sql.exec("UPDATE customers SET archived_at='2026-01-01' WHERE id BETWEEN 801 AND 805");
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
sql.close();
console.log("PASS: Branch & POPs hierarchy, prepaid wallet and credit, day renew and commission, SMS, transfers, price lock, branch cash handover, staff scope and menu");
