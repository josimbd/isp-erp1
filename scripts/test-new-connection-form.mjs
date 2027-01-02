// Public connection form and coverage check against the real schema in memory.
// Synthetic places and people only; no network.
import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";

const text=(await build({stdin:{resolveDir:process.cwd(),contents:`export * as form from "./app/routes/new-connection";export * as check from "./app/routes/api.coverage-check";export * as lib from "./app/lib/service-coverage.server";`},
 bundle:true,write:false,platform:"node",format:"cjs",jsx:"automatic",loader:{".css":"empty"},external:["react","react/*","react-router"]})).outputFiles[0].text;
const loaded={exports:{}};new Function("module","exports","require",text)(loaded,loaded.exports,createRequire(import.meta.url));
const app=loaded.exports,sql=new DatabaseSync(":memory:");sql.exec(fs.readFileSync("schema.sql","utf8"));
for(const c of ["client_code TEXT","username TEXT","billing_status TEXT","mikrotik_router_id INTEGER","latitude REAL","longitude REAL","district TEXT","upazila TEXT","mobile_number TEXT","box_id INTEGER","archived_at TEXT","expire_date TEXT","client_type TEXT","protocol_type TEXT","billing_start_month TEXT"])try{sql.exec("ALTER TABLE customers ADD COLUMN "+c);}catch{/* present */}
for(const f of fs.readdirSync("migrations").filter(f=>f.endsWith(".sql")).sort())try{try{sql.exec("ALTER TABLE pops ADD COLUMN archived_at TEXT");}catch{/* live installations already have it */}sql.exec(fs.readFileSync("migrations/"+f,"utf8"));}catch(e){if(/request-coverage/.test(f))throw e;}
sql.exec(fs.readFileSync("migrations/2027-01-02-request-coverage.sql","utf8"));
const DB={prepare(q){let args=[];const o={bind(...v){args=v;return o;},first:async()=>sql.prepare(q).get(...args)??null,all:async()=>({results:sql.prepare(q).all(...args)}),run:async()=>({success:true,meta:{changes:Number(sql.prepare(q).run(...args).changes)}})};return o;},
 async batch(items){sql.exec("BEGIN");try{const out=[];for(const i of items)out.push(await i.run());sql.exec("COMMIT");return out;}catch(e){sql.exec("ROLLBACK");throw e;}}};
const kv=new Map(),env={DB,PAYMENT_POLICY_MODE:"owner_standalone",CACHE:{get:async k=>kv.get(k)??null,put:async(k,v)=>void kv.set(k,v)}};
const origin="https://erp.example.invalid",mobile=t=>["017","33000",t].join("");
const check=async(lat,lng,extra={},ip="192.0.2.1")=>{const r=await app.check.action({context:{cloudflare:{env}},params:{},request:new Request(origin+"/api/coverage-check",{method:"POST",headers:{Origin:origin,"Content-Type":"application/json","CF-Connecting-IP":ip},body:JSON.stringify({latitude:lat,longitude:lng,accuracy:20,...extra})})});return {status:r.status,body:await r.json()};};
const post=(fields,ip="192.0.2.50",from=origin)=>app.form.action({context:{cloudflare:{env}},params:{},request:new Request(origin+"/new-connection",{method:"POST",headers:{Origin:from,"Content-Type":"application/x-www-form-urlencoded","CF-Connecting-IP":ip},body:new URLSearchParams(fields).toString()})});

// 1. With no map data the answer is "unknown", never a guess.
assert.equal((await check(10,10)).body.coverage,"unknown");
// 2. Distance to an active client, drawn area and poor GPS.
sql.exec(`INSERT INTO config_options(id,category,name,status) VALUES(9001,'zone','North Zone','active');INSERT INTO config_options(id,category,name,status,parent_id) VALUES(9002,'sub-zone','North Sub','active',9001);
 INSERT INTO config_options(id,category,name,status,parent_id) VALUES(9003,'box','Box 1','active',9002);
 INSERT INTO branches(id,branch_code,name) VALUES(70,'N70','North');INSERT INTO pops(id,pop_code,name,branch_id) VALUES(71,'P71','North POP',70);`);
sql.exec("PRAGMA foreign_keys=OFF");
const routerCols=sql.prepare("SELECT name,type,\"notnull\" n,dflt_value d FROM pragma_table_info('erp_mikrotik_routers')").all().filter(c=>c.n&&c.d===null&&!["id","is_active","branch_id","pop_id"].includes(c.name));
sql.prepare(`INSERT INTO erp_mikrotik_routers(id,is_active,branch_id,pop_id${routerCols.map(c=>","+c.name).join("")}) VALUES(60,1,70,71${routerCols.map(()=>",?").join("")})`).run(...routerCols.map(c=>/INT|REAL/i.test(c.type)?1:"fixture"));
sql.prepare("INSERT INTO customers(id,name,phone,client_code,status,latitude,longitude,box_id,mikrotik_router_id,district,upazila) VALUES(500,'Private Person',?,'CL-500','active',10.0,10.0,9003,60,'Fixture District','Fixture Upazila')").run(mobile("500"));
const near=(await check(10.001,10)).body;
assert.deepEqual(near,{coverage:"covered",area:"North Zone",zone_id:9001,district:"Fixture District",upazila:"Fixture Upazila"},"Status and area names only: no distance, client or office");
assert.equal((await check(10.008,10)).body.coverage,"nearby");assert.equal((await check(10.1,10)).body.coverage,"outside");
assert.equal((await check(10,10,{accuracy:5000})).body.coverage,"unknown");
sql.exec("INSERT INTO coverage_areas(name,polygon_coordinates,status) VALUES('Drawn Area','[[20,20],[20,20.1],[20.1,20.1],[20.1,20]]','active'),('Round Area','[]','active')");sql.exec("UPDATE coverage_areas SET center_lat=30,center_lng=30,radius_m=2000 WHERE name='Round Area'");
assert.deepEqual([(await check(20.05,20.05)).body.area,(await check(30.01,30)).body.area,(await check(20.05,20.2)).body.coverage],["Drawn Area","Round Area","outside"]);
// 3. A request reaches the ERP follow-up list with its office, zone and coverage.
const base={name:"New Person",phone:"+88"+mobile("001"),address:"House 1, Road 2",latitude:"10.001",longitude:"10",accuracy:"15",package:"20 Mbps"};
const ok=await post(base);assert.equal(ok.ok,true);assert.equal(ok.coverage,"covered");
const row=sql.prepare("SELECT r.*,w.tenant_id,w.branch_id,w.pop_id,w.district,c.coverage,c.distance_m FROM customer_requests r JOIN customer_request_workflow w ON w.request_id=r.id JOIN customer_request_coverage c ON c.request_id=r.id WHERE r.request_number=?").get(ok.number);
assert.deepEqual([row.phone,row.status,row.setup_status,row.zone_id,row.subzone_id,row.tenant_id,row.branch_id,row.pop_id,row.district,row.coverage],[mobile("001"),"pending","pending",9001,9002,"owner_standalone",70,71,"Fixture District","covered"]);
assert.match(row.notes,/20 Mbps/);assert.ok(row.distance_m>100&&row.distance_m<120);
// 4. Places without service, and people who share no location, are still kept.
assert.equal((await post({...base,phone:mobile("002"),latitude:"10.1"})).coverage,"outside");
const plain=await post({...base,phone:mobile("003"),latitude:"",longitude:""});assert.equal(plain.ok,true);assert.equal(plain.coverage,"unknown");
// 5. Existing clients: staff see whether the mobile matches the code; the public page does not say.
const yes=await post({...base,phone:mobile("500"),request_type:"relocation",client_code:"cl-500"},"192.0.2.51"),no=await post({...base,phone:mobile("004"),request_type:"relocation",client_code:"CL-500"},"192.0.2.51");
const note=n=>sql.prepare("SELECT notes FROM customer_requests WHERE request_number=?").get(n).notes;
assert.match(note(yes.number),/mobile matches/);assert.match(note(no.number),/does NOT match/);assert.deepEqual(Object.keys(yes),Object.keys(no));
assert.equal((await post({...base,request_type:"relocation"})).error,"invalid","An existing client gives a code");
// 6. Bad input, bots, other origins and floods.
for(const bad of [{name:"x"},{phone:"123"},{address:"abc"},{request_type:"delete"},{email:"bad"}])assert.equal((await post({...base,...bad})).error,"invalid");
const before=sql.prepare("SELECT count(*) n FROM customer_requests").get().n;
assert.equal((await post({...base,website:"spam"})).ok,true);assert.equal(sql.prepare("SELECT count(*) n FROM customer_requests").get().n,before,"Bot posts are dropped");
await assert.rejects(post(base,"192.0.2.60","https://evil.invalid"),e=>e.status===403);
let last;for(let i=10;i<17;i++)last=await post({...base,phone:mobile("0"+i)},"192.0.2.70");assert.equal(last.error,"limited");
for(let i=0;i<4;i++)last=await post({...base,phone:mobile("777")},"192.0.2."+(80+i));assert.equal(last.error,"limited");
for(let i=0;i<21;i++)last=await check(10,10,{},"192.0.2.99");assert.equal(last.status,429);
assert.equal(sql.prepare("SELECT count(*) n FROM customer_requests r LEFT JOIN customer_request_coverage c ON c.request_id=r.id LEFT JOIN customer_request_workflow w ON w.request_id=r.id WHERE c.request_id IS NULL OR w.request_id IS NULL").get().n,0,"No half-saved requests");
console.log("PASS new connection form: coverage, area fill, office routing, existing clients, limits and privacy");
