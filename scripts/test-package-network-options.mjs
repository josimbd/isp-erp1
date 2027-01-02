import assert from "node:assert/strict";
import {resolvePackageNetwork,visibleNetworkField} from "../app/lib/package-network.ts";
import {hardwareAllowed} from "../app/lib/hardware-permissions.ts";
import {routerConnectionState} from "../app/lib/router-card.ts";
const pkg={id:1,router_id:7,network_protocol:"pppoe",pppoe_server:"service-a",ip_pool:"pool-a",profile_name:"residential"};
const inventory={packages:[pkg,{...pkg,id:2,router_id:8,pppoe_server:"service-b",ip_pool:"pool-b",profile_name:"business"}],routers:[{id:7,name:"A"},{id:8,name:"B"}],profiles:[{router_id:7,profile_name:"residential"},{router_id:8,profile_name:"business"}]};
const policy={mode:"package",protocols:["pppoe"],fields:["protocol_type","mikrotik_router_id","mikrotik_profile","pppoe_server","ip_pool"]};
const submitted={protocol_type:"dhcp",mikrotik_router_id:"8",ip_pool:"pool-b"};
const bound=resolvePackageNetwork(policy,inventory,1,submitted);
assert.equal(bound.protocol_type,"pppoe");assert.equal(bound.mikrotik_router_id,7);assert.equal(bound.ip_pool,"pool-a");assert.equal(visibleNetworkField(policy,"protocol_type"),false);
const selectable={...policy,mode:"selectable",protocols:["pppoe","dhcp"]};
assert.equal(resolvePackageNetwork(selectable,inventory,1,{...submitted,client_form_mode:"package"}).mikrotik_router_id,7);
const lockedInventory={...inventory,packages:[{...pkg,client_form_mode:"package"}]};
assert.equal(resolvePackageNetwork(selectable,lockedInventory,1,{...submitted,client_form_mode:"selectable"}).protocol_type,"pppoe");
assert.equal(resolvePackageNetwork(selectable,{...inventory,packages:[{...pkg,network_protocol:null}]},1,{client_form_mode:"package"}).protocol_type,"pppoe");
assert.equal(resolvePackageNetwork(selectable,inventory,1,{...submitted,mikrotik_profile:"business"}).ip_pool,"pool-b");
assert.throws(()=>resolvePackageNetwork(selectable,inventory,1,{ip_pool:"pool-b"}));
assert.throws(()=>resolvePackageNetwork(selectable,inventory,1,{mikrotik_router_id:9}));
assert.throws(()=>resolvePackageNetwork({...policy,protocols:["dhcp"]},inventory,1,{}));
assert.throws(()=>resolvePackageNetwork(selectable,inventory,9,{}));
assert.equal(resolvePackageNetwork({...selectable,fields:[]},inventory,1,submitted).mikrotik_router_id,7);
const access={head:false,grants:[{branch_id:1,pop_id:null,grants_json:'["olt.view","olt.add"]'},{branch_id:null,pop_id:7,grants_json:'["switch.edit"]'}]};
assert.equal(hardwareAllowed(access,"olt.view",1,8),true);assert.equal(hardwareAllowed(access,"olt.edit",1,8),false);assert.equal(hardwareAllowed(access,"olt.view",2,8),false);
assert.equal(hardwareAllowed(access,"switch.edit",null,7),true);assert.equal(hardwareAllowed(access,"switch.edit",null,8),false);
const now=Date.parse("2026-12-03T12:00:00Z"),connection=(observations,options={})=>routerConnectionState(observations,{now,...options});
assert.equal(connection([{at:"2026-12-03 11:59:00",verified:true}]).status,"Active");
assert.equal(connection([{at:"2026-12-03T11:59:00.000Z",verified:true},{at:"2026-12-03 11:59:00",verified:false}]).status,"Offline","Equivalent SQLite/ISO timestamps cannot allow success to win a failure tie");
assert.equal(connection([{at:"2026-12-03 11:58:00",verified:true}]).status,"Active");
assert.equal(connection([{at:"2026-12-03 11:55:00",verified:true}]).status,"Active","Direct verification remains current for five minutes");
assert.equal(connection([{at:"2026-12-03 11:54:59",verified:true}]).status,"Standby");
assert.equal(connection([{at:"2026-12-03T12:00:01Z",verified:true}]).status,"Standby");
assert.equal(connection([{at:"not-a-date",verified:true}]).status,"Standby");
assert.equal(connection([{at:"2026-12-03 11:59:00",verified:true}],{notBefore:"2026-12-03T11:59:30Z"}).status,"Standby");
assert.equal(connection([{at:"2026-12-03 11:59:00",verified:true}],{maxAge:45000}).status,"Standby","Agent eligibility retains its shorter fence");
assert.equal(connection([{at:"2026-12-03T11:59:00.700Z",verified:true}],{notBefore:"2026-12-03T11:59:00.500Z"}).status,"Active","A precise same-second recheck qualifies");
assert.equal(connection([{at:"2026-12-03T11:59:00.700Z",verified:true}],{notBefore:"2026-12-03T11:59:00.800Z"}).status,"Standby","No fuzzy same-second acceptance permits a prechange receipt");
assert.equal(connection([{at:"2026-12-03T11:59:00.900Z",startedAt:"2026-12-03T11:59:00.600Z",verified:true}],{notBefore:"2026-12-03T11:59:00.800Z"}).status,"Standby","A later response from an earlier configuration does not certify it");
assert.equal(connection([{at:"2026-12-03T11:59:00.900Z",startedAt:"2026-12-03T11:59:00.600Z",verified:true},{at:"2026-12-03T11:59:00.850Z",verified:false}]).status,"Offline","A newer failed Test defeats an earlier-started monitor even if that monitor completes later");
console.log("PASS package binding, disabled protocols/fields, selected router inventory, branch/POP hardware matrix");


// Main-only hotfix: exercise the exact canonical inventory against isolated
// SQLite with only the unrelated entry-layout and package-query boundaries stubbed.
{
  const {DatabaseSync}=await import("node:sqlite");
  const {readFileSync}=await import("node:fs");
  const {resolve,dirname,basename}=await import("node:path");
  const vm=await import("node:vm");
  const {stripTypeScriptTypes}=await import("node:module");
  const context=vm.createContext({console,Date,Response});
  const modules=new Map();
  const load=file=>{
    const absolute=resolve(file);
    if(modules.has(absolute))return modules.get(absolute);
    let module;
    if(["customer-entry.server.ts","customer-onboarding-options.server.ts"].includes(basename(absolute))){
      const entry=basename(absolute)==="customer-entry.server.ts";
      const key=entry?"readEntryLayout":"customerPackages";
      module=new vm.SyntheticModule([key],function(){
        this.setExport(key,async()=>entry?{fields:[]}:{results:inventory.packages.filter(pkg=>pkg.router_id===7)});
      },{context,identifier:absolute});
    }else{
      module=new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(absolute,"utf8"),{mode:"strip"}),{context,identifier:absolute});
    }
    modules.set(absolute,module);
    return module;
  };
  const root=load("app/lib/package-network.server.ts");
  await root.link((specifier,owner)=>{
    assert.ok(specifier.startsWith("."),"No external fixture dependency");
    return load(resolve(dirname(owner.identifier),specifier+".ts"));
  });
  await root.evaluate();
  const workspace=modules.get(resolve("app/lib/mikrotik-workspace.ts")).namespace;
  const readInventory=root.namespace.networkInventory;
  const actor={role:"manager",staffId:1};
  const locked={...policy,requireConnected:true};
  const stamp=age=>new Date(Date.now()-age).toISOString();
  let count=0;
  async function check(label,mode,kind,accepted,options={}){
    const db=new DatabaseSync(":memory:");
    try{
      db.exec(
        "CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);"+
        "CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);"+
        "INSERT INTO enterprise_staff_scopes VALUES(1,1,NULL);"+
        "CREATE TABLE erp_mikrotik_routers(id INTEGER,name TEXT,is_active INTEGER,branch_id INTEGER,pop_id INTEGER,updated_at TEXT);"+
        "INSERT INTO erp_mikrotik_routers VALUES(7,'A',1,1,7,NULL),(8,'B',1,2,8,NULL);"+
        "CREATE TABLE reseller_wallet_installation(singleton INTEGER,tenant_id TEXT);"+
        "INSERT INTO reseller_wallet_installation VALUES(1,'fixture-isp');"+
        "CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);"+
        "CREATE TABLE mikrotik_router_connection_modes(router_id INTEGER,mode_key TEXT,enabled INTEGER,priority INTEGER,health_status TEXT,last_checked_at TEXT,updated_at TEXT);"+
        "CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER,is_active INTEGER,last_seen_at TEXT);"+
        "CREATE TABLE mikrotik_sync_policy(router_id INTEGER,tenant_id TEXT,config_json TEXT);"+
        "CREATE TABLE mikrotik_sync_health(router_id INTEGER,tenant_id TEXT,mode TEXT,status TEXT,checked_at TEXT);"+
        "CREATE TABLE mikrotik_sync_monitor(router_id INTEGER,tenant_id TEXT,measurement TEXT);"+
        "CREATE TABLE mikrotik_sync_snapshots(router_id INTEGER,tenant_id TEXT,transport TEXT,collected_at TEXT);"+
        "CREATE TABLE network_workspace_visibility(tenant_id TEXT,role TEXT,disabled_json TEXT);"+
        "CREATE TABLE network_ingest_routers(id INTEGER,mikrotik_router_id INTEGER);"+
        "CREATE TABLE mikrotik_ppp_profiles(router_id INTEGER,profile_name TEXT);"+
        "INSERT INTO mikrotik_ppp_profiles VALUES(7,'residential'),(8,'business');"
      );
      const saved=workspace.legacyPolicy([],false);
      saved.routes.forEach(route=>route.enabled=(route.key===mode&&!options.off)||Boolean(options.otherFailure&&route.key==="api_ssl"));
      db.prepare("INSERT INTO mikrotik_sync_policy VALUES(7,'fixture-isp',?)").run(JSON.stringify(saved));
      const age=options.age??70000,tenant=options.foreign?"other-isp":"fixture-isp";
      if(options.clock){
        for(const col of ["host","port","username","password_ciphertext","connection_mode","timeout_seconds"])db.exec("ALTER TABLE erp_mikrotik_routers ADD COLUMN "+col+" TEXT");
        db.prepare("UPDATE erp_mikrotik_routers SET updated_at=?").run(stamp(240000));
        db.exec(readFileSync("migrations/2026-12-10-router-verification-clock.sql","utf8"));
        if(options.reconfigure){
          const {routerConfigStamp}=modules.get(resolve("app/lib/router-connection-evidence.server.ts")).namespace;
          const clock=await routerConfigStamp({prepare:q=>({first:()=>db.prepare(q).get()})});
          db.exec("UPDATE erp_mikrotik_routers SET host='changed.invalid',updated_at=datetime('now')"+clock.update+" WHERE id=7");
        }
        // The frozen poll writes the router row even when its separate Agent
        // route cannot qualify. It must neither certify nor invalidate API.
        db.exec("UPDATE erp_mikrotik_routers SET updated_at=datetime('now') WHERE id=7");
      }
      if(kind==="legacy-ssl"||kind==="poll-status"){
        for(const col of ["last_test_at","last_test_status","last_test_message","routeros_version"])db.exec("ALTER TABLE erp_mikrotik_routers ADD COLUMN "+col+" TEXT");
        const at=stamp(age);
        db.prepare("UPDATE erp_mikrotik_routers SET routeros_version='7.fixture',last_test_message=?,last_test_status=?,last_test_at=?,updated_at=? WHERE id=7")
          .run(kind==="legacy-ssl"?"7.fixture":"RouterOS outbound agent connected",options.status??"connected",at,at);
      }
      if(kind==="health")db.prepare("INSERT INTO mikrotik_sync_health VALUES(7,?,?,?,?)").run(tenant,mode,options.status??"verified",stamp(age));
      if(kind==="monitor")db.prepare("INSERT INTO mikrotik_sync_monitor VALUES(7,?,?)").run(tenant,JSON.stringify({mode,checkedAt:stamp(age),...(options.startedAt?{startedAt:stamp(options.startedAt)}:{})}));
      if(kind==="snapshot")db.prepare("INSERT INTO mikrotik_sync_snapshots VALUES(7,?,?,?)").run(tenant,mode,stamp(age));
      if(kind==="agent")db.prepare("INSERT INTO mikrotik_router_agent_tokens VALUES(7,1,?)").run(stamp(age));
      if(options.changed)db.prepare("UPDATE erp_mikrotik_routers SET updated_at=? WHERE id=7").run(stamp(10000));
      if(options.roleOff)db.prepare("INSERT INTO network_workspace_visibility VALUES('fixture-isp','manager',?)").run(JSON.stringify(["mode."+mode]));
      if(options.foreignOwner)db.exec("INSERT INTO mikrotik_managed_routers VALUES(7,'other-isp')");
      if(options.noTenant)db.exec("DROP TABLE reseller_wallet_installation");
      if(options.otherFailure)db.prepare("INSERT INTO mikrotik_sync_health VALUES(7,'fixture-isp','api_ssl','failed',?)").run(stamp(2000));
      if(options.revoked)db.exec("UPDATE mikrotik_router_agent_tokens SET is_active=0 WHERE router_id=7");
      if(options.newerFailure)db.prepare("INSERT INTO mikrotik_sync_health VALUES(7,'fixture-isp',?,'failed',?)").run(mode,stamp(10000));
      if(options.monitorOff)db.prepare("INSERT INTO settings VALUES('network.mikrotik.collection.inventory.7',?)").run(JSON.stringify({discovery:true,ping:true,graph:true,monitoring:false}));
      const d1={prepare(sql){
        assert.match(sql.trim(),/^(SELECT|PRAGMA)\b/i,"Inventory is read-only");
        const statement=db.prepare(sql);
        const wrapped=(args=[])=>({bind(...next){return wrapped(next)},async first(){return statement.get(...args)??null},async all(){return {results:statement.all(...args)}}});
        return wrapped();
      }};
      const result=await readInventory(d1,actor);
      assert.ok(Array.isArray(result.packages),label+" D1 package results contract");
      assert.equal(result.packages.length,1,label+" scoped package fixture");
      assert.equal(result.packages[0].id,1,label+" permitted package");
      assert.ok(result.routers.every(r=>r.id===7),label+" branch scope");
      if(accepted)assert.equal(resolvePackageNetwork(locked,result,1,{}).mikrotik_router_id,7,label+" connected package binding");
      else assert.throws(()=>resolvePackageNetwork(locked,result,1,{}),/recently verified connected router/,label+" fail closed");
      assert.equal(Boolean(result.routers.find(r=>r.id===7)?.online),accepted,label+" observed state");
      count++;
    }finally{db.close()}
  }
  for(const mode of ["api","api_ssl","direct_rest","tunnel_rest"])await check(mode+" verified",mode,"health",true);
  await check("API monitor, agent OFF","api","monitor",true);
  await check("API snapshot, agent OFF","api","snapshot",true);
  await check("Agent recent","outbound_agent","agent",true,{age:10000});
  await check("Agent stale","outbound_agent","agent",false,{age:46000});
  await check("Stale API","api","health",false,{age:301000});
  await check("Future API","api","health",false,{age:-10000});
  await check("Failed API","api","health",false,{status:"failed"});
  await check("Mode OFF","api","health",false,{off:true});
  await check("Role mode OFF","api","health",false,{roleOff:true});
  await check("Foreign evidence","api","health",false,{foreign:true});
  await check("Foreign owner","api","health",false,{foreignOwner:true});
  await check("Changed endpoint","api","health",false,{changed:true});
  await check("Newer failure","api","monitor",false,{newerFailure:true});
  await check("Monitoring OFF","api","monitor",false,{monitorOff:true});
  await check("No verified evidence","api","none",false);
  await check("API-SSL Test & Save, no Agent","api_ssl","legacy-ssl",true);
  await check("Agent status is not API-SSL verification","api_ssl","poll-status",false);
  await check("API-SSL test cannot qualify plain API","api","legacy-ssl",false);
  await check("Later failed connection test","api_ssl","legacy-ssl",false,{newerFailure:true});
  await check("Expired API-SSL Test & Save","api_ssl","legacy-ssl",false,{age:301000});
  await check("Disabled API-SSL Test & Save","api_ssl","legacy-ssl",false,{off:true});
  await check("Foreign API-SSL owner","api_ssl","legacy-ssl",false,{foreignOwner:true});
  await check("SNMP-only monitoring is not a client connection","snmp","health",false);
  await check("Newer Agent poll preserves verified API","api","health",true,{clock:true});
  await check("Endpoint change followed by Agent poll still invalidates API","api","health",false,{clock:true,reconfigure:true});
  await check("Stale API is still stale after an Agent poll","api","health",false,{clock:true,age:305000});
  await check("Slow monitor started before endpoint changed","api","monitor",false,{age:2000,startedAt:70000,changed:true});
  await check("Independent verified REST survives a failed API-SSL test","direct_rest","health",true,{otherFailure:true});
  await check("Revoked Agent credential","outbound_agent","agent",false,{age:2000,revoked:true});
  await check("Unidentified installation cannot borrow an Agent poll","outbound_agent","agent",false,{age:2000,noTenant:true});
  console.log("PASS scoped package inventory: "+count+" synthetic SQLite connectivity and binding cases; no production writes");
}

// Parent Branch / POP on the client form follows the router and the staff scope.
{
  const {stripTypeScriptTypes}=await import("node:module"),{readFileSync}=await import("node:fs"),{DatabaseSync}=await import("node:sqlite");
  const source=stripTypeScriptTypes(readFileSync("app/lib/customer-onboarding-options.server.ts","utf8"),{mode:"strip"});
  const start=source.indexOf("export async function routerPlaces(");
  assert.ok(start>0);
  const routerPlaces=new Function(source.slice(start).replace("export ","")+"\nreturn routerPlaces")();
  const db=new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
    CREATE TABLE branches(id INTEGER,name TEXT);CREATE TABLE pops(id INTEGER,name TEXT);
    CREATE TABLE erp_mikrotik_routers(id INTEGER,name TEXT,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
    INSERT INTO branches VALUES(1,'North'),(2,'South');INSERT INTO pops VALUES(7,'POP A'),(8,'POP B');
    INSERT INTO erp_mikrotik_routers VALUES(1,'a',1,1,7),(2,'b',1,2,8),(3,'c',1,1,NULL),(4,'d',0,1,7),(5,'e',1,NULL,NULL);
    INSERT INTO enterprise_staff_scopes VALUES(5,1,NULL),(6,1,7),(9,2,NULL);`);
  const d1={prepare:sql=>{const q=db.prepare(sql);let args=[];const s={bind:(...v)=>(args=v,s),first:async()=>q.get(...args)??null,all:async()=>({results:q.all(...args)})};return s;}};
  const read=(staffId,role)=>routerPlaces(d1,{staffId,role});
  assert.deepEqual(await read(1,"super_admin"),{1:"North / POP A",2:"South / POP B",3:"North"},"Active mapped routers only");
  assert.deepEqual(await read(5,"manager"),{1:"North / POP A",3:"North"},"Branch staff see their branch");
  assert.deepEqual(await read(6,"manager"),{1:"North / POP A"},"POP staff see their POP");
  assert.deepEqual(await read(9,"admin"),{2:"South / POP B"},"A scoped admin stays scoped");
  assert.deepEqual(await read(4,"manager"),{},"Unassigned staff see none");
  console.log("PASS client form Parent Branch / POP scope");
}

// Actual named POP tariff route and additive synthetic SQLite migration.
await import("./test-pop-named-tariffs.mjs");
