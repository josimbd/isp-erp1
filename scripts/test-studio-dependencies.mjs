import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
// Exercise the real mutation and SQL. The catalog and appearance imports are
// not needed by the archive operation. No runtime or external account involved.
const source=readFileSync("app/services/zeroCodeEngine.server.ts","utf8");
const guard=await import("../app/lib/studio-dependencies.server.ts");
const run=stripTypeScriptTypes(source.slice(source.indexOf("export type Kind")),{mode:"transform"}).replace(/export /g,"");
const {mutateStudio}=Function("dependencies","assertEmpty","archiveGuard",run+"\nreturn {mutateStudio}")(guard.dependencies,guard.assertEmpty,guard.archiveGuard);
const sql=new DatabaseSync(":memory:");
sql.exec(readFileSync("migrations/0102_zero_code_master_studio.sql","utf8"));
sql.exec(`INSERT INTO studio_tenant(tenant_id) VALUES('a'),('b');
CREATE TABLE payments(id INTEGER PRIMARY KEY);
CREATE TABLE erp_ui_record_links(id INTEGER PRIMARY KEY,kind,resource_key,entity,field_key);
INSERT INTO payments VALUES(42);
INSERT INTO erp_ui_record_links VALUES(17,'menu','linked',NULL,NULL)`);
let between;
function prepare(q,args=[]){
 const stmt=sql.prepare(q);
 return {bind:(...v)=>prepare(q,v),first:()=>stmt.get(...args),all:()=>({results:stmt.all(...args)}),
 execute:()=>stmt.columns().length?{results:stmt.all(...args)}:{meta:stmt.run(...args)}};
}
const db={prepare,batch:async items=>{
 if(between){const fn=between;between=null;fn();}
 sql.exec("BEGIN");
 try{const result=items.map(i=>i.execute());sql.exec("COMMIT");return result;}
 catch(error){sql.exec("ROLLBACK");throw error;}
}};
const store={tenant:"a",db};
const item=(id,kind="field",scope="customer",spec={type:"number"},tenant="a")=>
 sql.prepare("INSERT INTO studio_item(tenant_id,kind,id,scope,en,bn,spec) VALUES(?,?,?,?,?,?,?)")
 .run(tenant,kind,id,scope,id,id,JSON.stringify(spec));
const insert=(tenant,id,values)=>sql.prepare("INSERT INTO studio_metadata(tenant_id,entity,record_id,metadata,schema_revision,version,actor_id) VALUES(?,'customer',?,?,0,1,3)").run(tenant,id,JSON.stringify(values));
const form=o=>{const f=new FormData();for(const [k,v] of Object.entries(o))f.set(k,String(v));return f;};
const archive=(id,kind="field",revision=0)=>mutateStudio(store,3,form({op:"archive",kind,id,revision}));
const denied=async(fn,n)=>{
 let snapshot;
 await assert.rejects(fn,e=>{snapshot=e.snapshot;return e instanceof guard.DependencyConflict&&e.count===n&&e.message.includes(n+"টি");});
 return snapshot;
};
for(const id of ["old","new","busy","race","erase"])item(id);
item("old","field","customer",{type:"number"},"b");
item("other","field","billing");item("wrong","field","customer",{type:"date"});
item("linked","menu","",{});item("parent","menu","",{});item("child","menu","parent",{});
item("metric","card","",{source:"collections",type:"kpi"});
insert("a",1,{old:0,busy:2,extra:"keep",erase:false});
insert("a",2,{old:12.5});insert("a",3,{old:" "});insert("b",1,{old:900});
await denied(()=>archive("linked","menu"),1);
await denied(()=>archive("parent","menu"),1);
await denied(()=>archive("metric","card"),1);
const saveItem=values=>mutateStudio(store,3,form({op:"save",revision:0,en:"Example",bn:"নমুনা",order:0,...values}));
await denied(()=>saveItem({kind:"card",id:"metric",width:"one",type:"kpi",source:"active"}),1);
item("area","field","customer",{type:"dropdown",options:["north","south"]});
insert("a",10,{area:"north"});insert("a",11,{area:"south"});
await denied(()=>saveItem({kind:"field",id:"area",options:"south"}),1);
const concurrent={kind:"field",id:"area",options:"north\nsouth"};
sql.exec("UPDATE studio_item SET spec=json_insert(spec,'$.options[#]','east') WHERE id='area'");
between=()=>insert("a",12,{area:"east"});
await denied(()=>saveItem(concurrent),1);
assert.equal(sql.prepare("SELECT revision FROM studio_tenant WHERE tenant_id='a'").get().revision,0);
between=()=>insert("a",4,{race:7});
await denied(()=>archive("race"),1);
let snapshot=await denied(()=>archive("old"),2);
const move=(target,token=snapshot)=>guard.relocate(store,3,form({op:"transfer",kind:"field",id:"old",confirm:"old",revision:0,target,snapshot:token}));
for(const id of ["other","wrong","old","busy","absent"])await assert.rejects(()=>move(id),e=>e.status===409);
between=()=>sql.exec("UPDATE studio_metadata SET version=version+1 WHERE tenant_id='a' AND record_id=1");
await assert.rejects(()=>move("new"),/studio_conflict/);
await assert.rejects(()=>move("new"),e=>e.status===409);
snapshot=await denied(()=>archive("old"),2);
assert.equal(await move("new"),2);
const row=(tenant,id)=>JSON.parse(sql.prepare("SELECT metadata FROM studio_metadata WHERE tenant_id=? AND record_id=?").get(tenant,id).metadata);
assert.deepEqual(row("a",1),{new:0,busy:2,extra:"keep",erase:false});
assert.equal(row("a",2).new,12.5);assert.equal(row("b",1).old,900);
await archive("old","field",1);
const purge={kind:"field",id:"erase",op:"purge",revision:2,confirm:"erase",snapshot:await denied(()=>archive("erase","field",2),1)};
await assert.rejects(()=>guard.relocate(store,3,form(purge)),e=>e.status===409);
assert.equal(await guard.relocate(store,3,form({...purge,erase:"DELETE"})),1);
assert.deepEqual(row("a",1),{new:0,busy:2,extra:"keep"});
await archive("erase","field",3);
assert.equal(sql.prepare("SELECT count(*) AS n FROM studio_change WHERE tenant_id='a' AND actor_id=3").get().n,4);
assert.equal(sql.prepare("SELECT count(*) AS n FROM payments").get().n,1);
console.log("PASS guarded archive, zero and false, submenu, card, collision, scope, race rollback, transfer, explicit clearing and audit");
const reset=(kind,revision,scope="")=>mutateStudio(store,3,form({op:"reset",kind,scope,revision}));
await reset("field",4,"customer");
assert.equal(row("a",1).new,0);
assert.equal(sql.prepare("SELECT enabled FROM studio_item WHERE tenant_id='a' AND id='new'").get().enabled,0);
assert.equal(sql.prepare("SELECT enabled FROM studio_item WHERE tenant_id='b' AND id='old'").get().enabled,1);
assert.equal(sql.prepare("SELECT enabled FROM studio_item WHERE tenant_id='a' AND id='other'").get().enabled,1);
await reset("card",5);
assert.equal(sql.prepare("SELECT count(*) AS n FROM payments").get().n,1);
await denied(()=>archive("metric","card",6),1);
sql.exec(`CREATE TABLE customer_entry_values(id INTEGER PRIMARY KEY,custom_form_data);
 INSERT INTO customer_entry_values VALUES(1,'{"custom_test":0}'),(2,'{"custom_test":""}'),(3,'{}');
 CREATE TABLE erp_ui_field_values(entity,field_key,value_json);
 INSERT INTO erp_ui_field_values VALUES('customer','custom_test','["retired"]');`);
const q=guard.customerValues("customer_entry_values",["custom_test"]);
assert.equal(await guard.countValues(db,q),1);
const unchanged={navigation:{items:[]},widgets:[],forms:[],tables:[]};
const next={...unchanged,tables:[{key:"clients",columns:[{source:"custom",key:"custom_test"}]}]};
const choice=options=>({...unchanged,forms:[{entity:"customer",sections:[{fields:[{key:"custom_test",type:"multiChoice",source:"custom",options}]}]}]});
const lostOption=guard.removedBindings(choice([{key:"retired"}]),choice([]));
await assert.rejects(()=>guard.checkPublication(db,lostOption),asyncConflict);
const checks=guard.removedBindings(next,unchanged);
await assert.rejects(()=>guard.checkPublication(db,checks),asyncConflict);
function asyncConflict(e){return e.status===409;}
assert.equal(guard.removedBindings(next,next).length,0);
await assert.rejects(()=>db.batch([db.prepare("INSERT INTO payments VALUES(99)"),...guard.transactionChecks(db,checks)]));
assert.equal(sql.prepare("SELECT count(*) AS n FROM payments").get().n,1);
console.log("PASS section reset isolation, existing value preservation, legacy column checks and atomic rollback");
// Call the actual POST handler. Only the session, entitlement and database
// bindings come from the synthetic installation above.
const routeSource=readFileSync("app/routes/settings.nocode-studio.tsx","utf8");
const routeCode=routeSource.slice(routeSource.indexOf("const privacyHeaders"),routeSource.indexOf("async function adminData"))+
 routeSource.slice(routeSource.indexOf("export async function action"),routeSource.indexOf("type Data ="));
let privileged=true,wide=true;
const bindings={requireUi:async()=>({staffId:3,role:"admin"}),hasPermission:(_a,k)=>k==="ui.publish"||privileged,
 settingsAreaAccess:async()=>wide,tenantSettingsAdmin:async()=>true,tenantStudioKindAllowed:()=>false,
 platformSettingsOwner:async()=>privileged,openStudio:async()=>store,mutateStudio,
 DependencyConflict:guard.DependencyConflict,relocate:guard.relocate,StudioError:class extends Error{}};
const action=Function(...Object.keys(bindings),stripTypeScriptTypes(routeCode).replace("export ","")+"\nreturn action;")(...Object.values(bindings));
const post=values=>action({context:{cloudflare:{env:{DB:db}}},request:new Request("https://fixture.invalid/settings/nocode-studio",
 {method:"POST",body:form({kind:"field",op:"archive",id:"new",revision:6,...values})})});
const reply=await post({});
assert.equal(reply.status,409);assert.match(reply.headers.get("cache-control"),/no-store/);
const info=await reply.json();
assert.equal(info.count,2);assert.equal(info.error,guard.dependencyMessage(2));assert.ok(!JSON.stringify(info).includes("12.5"));
assert.equal((await post({op:"check"})).status,409);
item("clearable");
const empty=await post({op:"check",id:"clearable"});
assert.equal(empty.status,200);
assert.equal((await empty.json()).count,0);
assert.equal(sql.prepare("SELECT archived FROM studio_item WHERE tenant_id='a' AND id='clearable'").get().archived,0);
assert.equal(sql.prepare("SELECT revision FROM studio_tenant WHERE tenant_id='a'").get().revision,6);
privileged=false;
await assert.rejects(()=>post({op:"purge",snapshot:info.snapshot,confirm:"new",erase:"DELETE"}),e=>e.status===403);
await assert.rejects(()=>post({op:"transfer",snapshot:info.snapshot,confirm:"new",target:"race"}),e=>e.status===403);
wide=false;
await assert.rejects(()=>post({}),e=>e.status===403);
assert.equal(row("a",1).new,0);
console.log("PASS Studio POST 409 with exact BN/EN count, no values, blocked unauthorized purge, move and archive");
