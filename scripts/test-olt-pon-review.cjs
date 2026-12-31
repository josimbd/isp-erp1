const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript'),{DatabaseSync}=require('node:sqlite');
const sql=new DatabaseSync(':memory:');
sql.exec(`
 CREATE TABLE branches(id INTEGER PRIMARY KEY,name TEXT);
 CREATE TABLE pops(id INTEGER PRIMARY KEY,name TEXT);
 CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name TEXT,vendor TEXT,brand TEXT,model TEXT,status TEXT,device_type TEXT,type TEXT,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE olt_pon_ports(id INTEGER PRIMARY KEY,device_id INTEGER,pon_number INTEGER,pon_name TEXT);
 CREATE TABLE pon_port_customers(id INTEGER PRIMARY KEY,pon_port_id INTEGER,customer_id INTEGER,ont_name TEXT,ont_serial TEXT,ont_status TEXT,ont_rx_power_dbm REAL,ont_tx_power_dbm REAL,ont_distance_m REAL);
 CREATE TABLE olt_connector_configs(device_id INTEGER,connection_status TEXT,last_success_at TEXT,last_attempt_at TEXT);
 CREATE TABLE olt_connector_samples(id INTEGER PRIMARY KEY,device_id INTEGER,sample_type TEXT,item_key TEXT,status TEXT,source_timestamp TEXT);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,client_code TEXT,username TEXT,archived_at TEXT,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE customer_connection_state(customer_id INTEGER,connection_status TEXT,last_checked_at TEXT,offline_since TEXT);
 INSERT INTO branches VALUES(1,'North'),(2,'Foreign');
 INSERT INTO pops VALUES(1,'North POP'),(2,'Foreign POP');
 INSERT INTO network_devices VALUES(1,'Scoped OLT',NULL,NULL,NULL,'active','olt','olt',1,1),(2,'Second OLT',NULL,NULL,NULL,'active','olt','olt',1,1),(3,'Foreign OLT',NULL,NULL,NULL,'active','olt','olt',2,2);
 INSERT INTO olt_pon_ports VALUES(11,1,1,'PON A'),(12,1,2,'PON B'),(21,2,1,'PON A'),(31,3,1,'Foreign PON');
 INSERT INTO customers VALUES(1,'One','C1','one',NULL,1,1),(2,'Two','C2','two',NULL,1,1),(3,'Three','C3','three',NULL,1,1),(4,'Foreign','C4','foreign',NULL,2,2);
 INSERT INTO pon_port_customers VALUES(1,11,1,'ONU1','S1','online',-20,2,100),(2,12,2,'ONU2','S2','los',-30,2,200),(3,21,3,'ONU3','S3','offline',NULL,NULL,300),(4,31,4,'ONU4','S4','online',-20,2,400);
 INSERT INTO olt_connector_configs VALUES(1,'online',datetime('now','-1 minute'),datetime('now','-1 minute')),(2,'online',datetime('now','+2 minutes'),datetime('now','+2 minutes')),(3,'online',datetime('now'),datetime('now'));
 INSERT INTO olt_connector_samples VALUES
 (1,1,'onu','valid','online',datetime('now','-1 minute')),(2,1,'onu','future','online',datetime('now','+2 minutes')),
 (3,1,'onu','older','online',datetime('now','-1 minute')),(4,1,'onu','older','offline',datetime('now','-9 minutes')),
 (5,1,'onu','valid','offline',datetime('now','+2 minutes')),(6,2,'onu','second','online',datetime('now','-1 minute')),(7,3,'onu','foreign','online',datetime('now','-1 minute'));
 INSERT INTO customer_connection_state VALUES(1,'online',datetime('now','-1 minute'),NULL),(2,'online',datetime('now','+2 minutes'),NULL),(3,'offline',datetime('now','-10 minutes'),NULL),(4,'online',datetime('now'),NULL);
`);
const queries=[];const db={prepare(statement){queries.push(statement);const q=sql.prepare(statement);let binds=[];return{bind(...x){binds=x;return this},async all(){return {results:q.all(...binds)}},async first(){return q.get(...binds)??null}}}};
const actor={role:'staff',staffId:4,permissions:['network.olt.view','customers.view']};
const health={view:{olt:true,optical:true},devices:[{id:'inventory:1',legacyId:1,kind:'olt',polling:true,optical:true},{id:'inventory:2',legacyId:2,kind:'olt',polling:true,optical:true}]};
const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
let renderedData,hiddenMenuPaths=[];
const language={useUiLanguage:()=>({t:text=>text})};
function compile(path,dependencies){
 const m={exports:{}};
 new Function('require','module','exports',ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText)(key=>dependencies[key]??(key==='react'||key==='react/jsx-runtime'?require(key):{}),m,m.exports);
 return m;
}
const search=compile('app/components/UnifiedSearchBar.tsx',{'../lib/use-ui-language':language});
const m=compile('app/routes/network-olt-dashboard.tsx',{
 '../lib/auth.server':{getStaffSession:async()=>actor,hasPermission:(s,p)=>s.permissions.includes(p)},
 '../lib/olt-network-health.server':{readHardwareHealth:async()=>health},
 '../lib/use-ui-language':language,'../components/UnifiedSearchBar':search.exports,
 '../components/UiText':{UiText:({value})=>value},
 'react-router':{useLoaderData:()=>renderedData,useRouteLoaderData:()=>({hiddenMenuPaths}),useRevalidator:()=>({state:'idle'}),Form:({children,...props})=>React.createElement('form',props,children),Link:({children,to,...props})=>React.createElement('a',{...props,href:to},children)}
});
const load=(query='')=>m.exports.loader({request:new Request('https://erp.example.invalid/network/olt-dashboard'+query),context:{cloudflare:{env:{DB:db}}}});
(async()=>{
 const all=await load('?filter=all');
 assert.equal(all.totals.liveOnline,2,'Only newest nonfuture fresh samples from a verified connector count as online');
 assert.equal(all.totals.liveTotal,2);
 assert.equal(all.olts.find(o=>o.id===2).live_online,null,'Future connector heartbeat cannot authorize fresh readings');
 assert.equal(all.totals.pppoeOnline,1);assert.equal(all.totals.pppoeChecked,1);
 assert.equal(all.customers.find(o=>o.id===2).client_live_status,'unknown');
 assert.deepEqual(all.pons.map(p=>p.id),[11,12,21]);
 const one=await load('?filter=all&pon_id=12');assert.equal(one.selectedPonId,12);assert.deepEqual(one.customers.map(c=>c.id),[2]);
 renderedData=one;
 const markup=renderToStaticMarkup(React.createElement(m.exports.default));
 assert.match(markup,/<select[^>]*name="pon_id"[^>]*aria-label="PON port"/);
 assert.match(markup,/<option value="12" selected="">Scoped OLT · PON B<\/option>/);
 assert.equal((markup.match(/type="submit"/g)||[]).length,1,'Existing unified Search is the only submit button');
 assert.ok(markup.includes('?filter=down&amp;pon_id=12'));
 assert.ok(!markup.includes('Foreign PON'));
 assert.ok(markup.includes('/network/olt-snmp-monitoring'));
 hiddenMenuPaths=['/network/olt-snmp-monitoring'];
 assert.ok(!renderToStaticMarkup(React.createElement(m.exports.default)).includes('/network/olt-snmp-monitoring'),'Unavailable optical leaf link hidden in actual sibling Dashboard');
 const discoveryData={olts:[],routers:[],observations:[],topologyObservations:[],assigned:[],candidates:[],inferred:[],newCandidates:[],deviceLinks:[],canManageOlt:false,canManageSwitch:false,registered:[{id:1,name:'Scoped OLT',device_type:'olt',status:'active',branch_name:'North',pop_name:'North POP'},{id:2,name:'Scoped switch',device_type:'switch',status:'active'}]};
 const discovery=compile('app/routes/network-olt-router-discovery.tsx',{
  '../lib/use-network-label':{useNetworkLabel:()=>x=>x},'../lib/use-ui-language':language,'../components/UnifiedSearchBar':search.exports,'../components/UiText':{UiText:({value})=>value},
  'react-router':{useLoaderData:()=>discoveryData,useRouteLoaderData:()=>({hiddenMenuPaths}),useLocation:()=>({hash:'',search:''}),useRevalidator:()=>({state:'idle'}),Link:({children,to,...props})=>React.createElement('a',{...props,href:to},children)}
 });
 const off=renderToStaticMarkup(React.createElement(discovery.exports.default));assert.ok(!off.includes('/network/olt-snmp-monitoring'));assert.ok(off.includes('Scoped OLT')&&off.includes('/network/switch/2'));
 hiddenMenuPaths=[];
 const on=renderToStaticMarkup(React.createElement(discovery.exports.default));assert.ok(on.includes('/network/olt-snmp-monitoring?q=Scoped%20OLT'));assert.ok(on.includes('/network/switch/2'));
 console.log('PASS actual Dashboard/discovery sibling native shortcut visibility OFF/ON and unaffected switch link');


 const down=await load('?filter=down&pon_id=11');assert.deepEqual(down.customers,[]);
 for(const id of ['31','999','x','1.2','-1'])await assert.rejects(load('?filter=all&pon_id='+id),e=>e instanceof Response&&e.status===404);
 assert.ok(!JSON.stringify(all).includes('Foreign'));
 console.log('PASS actual OLT Dashboard PON scope and connector/customer observation freshness, future and out-of-order exclusions');
 sql.close();
})().catch(e=>{console.error(e);process.exitCode=1});
