import {test} from "node:test"
import assert from "node:assert/strict"
import {DatabaseSync} from "node:sqlite"
import fs from "node:fs"
import {buildSync} from "esbuild"

// Execute the actual Worker helpers with in-memory D1/KV, no sockets or credentials.
const bundle=buildSync({stdin:{resolveDir:process.cwd(),contents:
  ["circuitBreaker","cacheLayer","idempotency","retryQueue","opticalEvents.server"]
    .map(name=>'export * from "./src/core/'+name+'"').join("\n")},
  write:false,bundle:true,platform:"node",format:"cjs"})
const module={exports:{}}
new Function("module",bundle.outputFiles[0].text)(module)
const core=module.exports,tenant="owner_standalone"
const migration=fs.readFileSync("migrations/2026-12-22-worker-reliability.sql","utf8")
const payment={paymentId:1,invoiceId:12,customerId:42}
function setup(t){
  const sql=new DatabaseSync(":memory:")
  t.after(()=>sql.close())
  sql.exec(migration)
  sql.exec(migration)
  sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE system_logs(level TEXT,category TEXT,message TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);
    CREATE TABLE staff_branch_scopes(staff_id INTEGER);
    CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER);
    CREATE TABLE customer_connection_control(customer_id INTEGER PRIMARY KEY,version INTEGER,desired_state TEXT,sync_state TEXT)`)
  const db={prepare(query){
    const stmt=sql.prepare(query)
    let args=[]
    return {bind(...a){args=a;return this},first:async()=>stmt.get(...args)??null,
      run:()=>({meta:stmt.run(...args)}),all:async()=>({results:stmt.all(...args)})}
  },async batch(items){
    sql.exec("BEGIN")
    try{const r=items.map(s=>s.run());sql.exec("COMMIT");return r}
    catch(e){sql.exec("ROLLBACK");throw e}
  }}
  const rows=new Map()
  const env={DB:db,PAYMENT_POLICY_MODE:tenant,CACHE:{
    get:async k=>rows.get(k),put:async(k,v,opts)=>{assert.equal(opts.expirationTtl,60);rows.set(k,JSON.parse(v))}
  }}
  return {db,sql,env,rows}
}
test("three consecutive router failures, isolation, 60s, one half-open probe and recovery",async t=>{
  const {db}=setup(t)
  const base=Date.now()
  for(const ok of [false,false,true,false,false])await core.recordPoll(db,tenant,"router",8,ok,"",base)
  assert.equal(await core.enterPoll(db,tenant,"router",8,base),"")
  await core.recordPoll(db,tenant,"router",8,false,"",base)
  await assert.rejects(core.enterPoll(db,tenant,"router",8,base+59999),/CIRCUIT_OPEN/)
  assert.equal(await core.enterPoll(db,"other","router",8,base),"")
  assert.equal(await core.enterPoll(db,tenant,"olt",8,base),"")
  assert.equal(await core.enterPoll(db,tenant,"router",9,base),"")
  assert.equal((await core.openCircuits(db,tenant))[0].tag,"[CIRCUIT_OPEN]")
  let called=false
  await assert.rejects(core.guardedPoll(db,tenant,8,async()=>{called=true}),/CIRCUIT_OPEN/)
  assert.equal(called,false)
  const probes=await Promise.allSettled([0,1].map(()=>core.enterPoll(db,tenant,"router",8,base+60000)))
  assert.equal(probes.filter(r=>r.status==="fulfilled").length,1)
  await core.recordPoll(db,tenant,"router",8,true,"stale")
  assert.equal((await core.openCircuits(db,tenant)).length,1)
  await core.recordPoll(db,tenant,"router",8,true,probes.find(r=>r.status==="fulfilled").value)
  assert.equal((await core.openCircuits(db,tenant)).length,0)
  await assert.rejects(core.guardedPoll(db,tenant,9,()=>new Promise(()=>{}),undefined,false,5),/timed out/)
})
test("router abort is observed before adapter work and never records a cancelled preview or stale configuration",async t=>{
  const {db,sql}=setup(t)
  const parent=new AbortController()
  let listeners=0,calls=0
  const add=parent.signal.addEventListener.bind(parent.signal),remove=parent.signal.removeEventListener.bind(parent.signal)
  parent.signal.addEventListener=(...args)=>{listeners++;return add(...args)}
  parent.signal.removeEventListener=(...args)=>{listeners--;return remove(...args)}
  const task=core.guardedPoll(db,tenant,19,signal=>{calls++;parent.abort();assert.equal(signal.aborted,true);return Promise.resolve(1)},parent.signal)
  await assert.rejects(task)
  assert.equal(calls,1);assert.equal(listeners,0)
  assert.equal(sql.prepare("SELECT count(*) n FROM erp_reliability_state WHERE event_key='19'").get().n,0)
  await assert.rejects(core.guardedPoll(db,tenant,19,()=>assert.fail("Pre-cancelled adapter"),parent.signal))
  let lateResolve
  await assert.rejects(core.guardedPoll(db,tenant,20,()=>new Promise(resolve=>lateResolve=resolve),undefined,false,5),/timed out/)
  lateResolve(1);await Promise.resolve()
  assert.equal(sql.prepare("SELECT failures FROM erp_reliability_state WHERE event_key='20'").get().failures,1)
  await assert.rejects(core.guardedPoll(db,tenant,21,async()=>1,undefined,false,12000,{sql:"0",args:[],isCurrent:async()=>false}),/configuration changed/)
  assert.equal(sql.prepare("SELECT count(*) n FROM erp_reliability_state WHERE event_key='21'").get().n,0)
  // A write-time fence also denies a config race after the pre-write read.
  await core.recordPoll(db,tenant,"router",22,false,"",Date.now(),{sql:"0",args:[]})
  assert.equal(sql.prepare("SELECT count(*) n FROM erp_reliability_state WHERE event_key='22'").get().n,0)
})
test("payment receipt and write commit once under race, replay signature and rollback",async t=>{
  const {db,sql,env}=setup(t)
  sql.exec("CREATE TABLE ledger(id INTEGER)")
  const make=(staff,amount)=>core.paymentReceipt(env,staff,5,"tx-01",{amount,method:"cash"})
  const a=await make(4,50),b=await make(4,50)
  assert.equal(await a.replay(),null)
  const receipt={success:true,message:"submitted",receipt_id:"receipt-1"}
  const commit=g=>db.batch([db.prepare("INSERT INTO ledger VALUES (1)"),g.stamp(receipt)])
  const result=await Promise.allSettled([commit(a),commit(b)])
  assert.equal(result.filter(r=>r.status==="fulfilled").length,1)
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM ledger").get().n,1)
  assert.deepEqual(await (await b.replay()).json(),receipt)
  for(const g of [await make(3,50),await make(4,51)])assert.equal((await g.replay()).status,409)
  const other=await core.paymentReceipt(env,4,5,"tx-02",{amount:12})
  await assert.rejects(db.batch([other.stamp(receipt),a.stamp(receipt)]))
  assert.equal(await other.replay(),null)
})
test("wallet deduplication requires the original actor, tenant, operation and delta",async t=>{
  const {db,sql}=setup(t)
  sql.exec(`CREATE TABLE reseller_wallets(id,tenant_id,enabled);
    CREATE TABLE reseller_wallet_entries(wallet_id,ref,delta_minor,kind,actor_id);
    INSERT INTO reseller_wallets VALUES(7,'a',1);
    INSERT INTO reseller_wallet_entries VALUES(7,'operator:tx1',-200,'debit',15);`)
  const replay=(t="a",s=15,n=-200)=>core.walletReplay(db,t,7,"tx1",s,"debit",n)
  assert.equal(await replay(),true)
  assert.equal(await replay("a",16),false)
  assert.equal(await replay("a",15,-100),false)
  assert.equal(await replay("b"),null)
})
test("cache only approved aggregates, enforce 45s TTL, fresh tenant generation and scoped bypass",async t=>{
  const {env,db,rows}=setup(t)
  const actor={staffId:1,role:"admin"}
  const query=async()=>({total:100,active:20})
  const read=async(admin=true)=> (await core.dashboardCounters(env,admin,actor))("packageMetadata",query)
  await read()
  assert.equal(rows.size,1)
  const entry=[...rows.values()][0]
  entry.value.active=2
  assert.equal((await read()).active,2)
  assert.equal((await read(false)).active,20)
  entry.stored-=45000
  assert.equal((await read()).active,20)
  await core.committedSummaryChange(env,"PACKAGE_UPDATED")
  await read()
  assert.equal(rows.size,2)
  const aggregate=await core.dashboardCounters(env,true,actor)
  await aggregate("optical",async()=>({sampled:4,weak:0,wallet:123}))
  for(const key of ["monthly","verification","wallet","disconnect","enable","status"])assert.equal(core.countersOnly(key,{id:1}),false)
  assert.equal(rows.size,2)
  await core.invalidateSummary(db,"another")
  await read()
  assert.equal(rows.size,2)
  db.prepare("INSERT INTO staff_direct_pop_scopes VALUES(1)").run()
  assert.equal(await core.unrestrictedDashboardScope(db,actor),false)
  assert.equal((await read()).active,20)
  assert.equal(rows.size,2)
})
function seed(db){
  return db.batch([db.prepare("INSERT INTO erp_reliability_state(tenant_id,kind,event_key,revision) VALUES('a','summary','test','1')"),
    core.receiptJobs(db,tenant,payment)])
}
test("one attempt + three delayed retries, one-click retry is tenant and ticket fenced",async t=>{
  const {db}=setup(t)
  await seed(db)
  let now=Date.now(),sent=0
  const attempt=()=>core.runJob(db,tenant,"receipt_sms",payment,async()=>{
    sent++
    throw new core.DeliveryIssue(core.smsFailure("Gateway HTTP 429"))
  },now)
  for(const delay of [5,10,20,0]){
    const results=await Promise.allSettled([attempt(),attempt()])
    assert.equal(results.filter(r=>r.status==="rejected").length,1)
    if(delay){now+=delay*60000-1;await attempt();now++}
  }
  assert.equal(sent,4)
  const [job]=await core.listJobs(db,tenant)
  assert.equal(job.status,"failed")
  assert.equal(job.attempts,4)
  const retry=ten=>core.retryOnce(db,ten,8,job.id,job.ticket)
  assert.equal(await retry("other"),false)
  assert.deepEqual(await Promise.all([retry(tenant),retry(tenant)]),[true,false])
  await core.runJob(db,tenant,"receipt_sms",payment,async()=>{sent++},now+1)
  await core.runJob(db,tenant,"receipt_sms",payment,async()=>{sent++},now+1)
  assert.equal(sent,5)
})
test("ambiguous sends and interrupted claims require review, never auto-replay",async t=>{
  const {db,sql}=setup(t)
  await seed(db)
  for(const msg of ["Gateway acceptance unconfirmed","SMS gateway request failed","HTTP 408","HTTP 500"])assert.equal(core.smsFailure(msg),"review")
  await assert.rejects(core.runJob(db,tenant,"receipt_sms",payment,async()=>{throw Error("private")}))
  const [job]=await core.listJobs(db,tenant)
  assert.equal(job.status,"review")
  assert.equal(await core.retryOnce(db,tenant,1,job.id,job.ticket),false)
  assert.ok(!JSON.stringify(job).includes("private"))
  sql.exec("UPDATE failed_jobs SET status='running',due_ms=0 WHERE kind='receipt_sms'")
  await core.dueReceipts(db,tenant)
  assert.equal((await core.listJobs(db,tenant))[0].reason,"lease_expired")
})
test("monthly SMS operator retry atomically resets only the matching original queue row",async t=>{
  const {db,sql}=setup(t)
  sql.exec(`CREATE TABLE invoice_notification_queue(id INTEGER,invoice_id INTEGER,channel,status,attempts,updated_at,next_attempt_at,last_error);
    INSERT INTO invoice_notification_queue VALUES(7,12,'sms','failed',4,NULL,NULL,NULL),(8,12,'email','failed',4,NULL,NULL,NULL);`)
  const row={id:7,invoice_id:12}
  core.invoiceOutcome(db,tenant,row,4,"temporary").run()
  const [job]=await core.listJobs(db,tenant)
  const retry=()=>core.retryOnce(db,tenant,2,job.id,job.ticket)
  assert.equal(await retry(),true)
  assert.equal(await retry(),false)
  assert.deepEqual(sql.prepare("SELECT attempts FROM invoice_notification_queue ORDER BY id").all().map(x=>x.attempts),[0,4])
  core.invoiceOutcome(db,tenant,row,1,null).run()
  assert.equal(sql.prepare("SELECT status FROM failed_jobs").get().status,"done")
})

test("SMS gates use settings CAS, tenant/profile isolation, stale replies and one half-open probe",async t=>{
  const {db,sql}=setup(t),rev="a".repeat(64),other="b".repeat(64),now=Date.now()
  const permits=await Promise.all(Array.from({length:3},()=>core.enterSmsCircuit(db,tenant,rev,now)))
  await Promise.all(permits.map(p=>core.recordSmsCircuit(db,tenant,p,false,now)))
  await assert.rejects(core.enterSmsCircuit(db,tenant,rev,now+1),/CIRCUIT_OPEN/)
  assert.deepEqual(await core.openCircuits(db,tenant),[],"SMS is only historical alert, not stale active diagnostic")
  await core.recordSmsCircuit(db,tenant,permits[0],true,now+2)
  await assert.rejects(core.enterSmsCircuit(db,tenant,rev,now+3),/CIRCUIT_OPEN/)
  assert.ok(await core.enterSmsCircuit(db,"other",rev,now+3))
  assert.ok(await core.enterSmsCircuit(db,tenant,other,now+3))
  const probes=await Promise.allSettled(Array.from({length:2},()=>core.enterSmsCircuit(db,tenant,rev,now+60000)))
  const winner=probes.filter(p=>p.status==="fulfilled")
  assert.equal(winner.length,1)
  await core.recordSmsCircuit(db,tenant,winner[0].value,true,now+60001)
  assert.ok(await core.enterSmsCircuit(db,tenant,rev,now+60002))
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM system_logs").get().n,1)
  assert.ok(sql.prepare("SELECT value FROM settings").all().every(r=>Object.keys(JSON.parse(r.value)).sort().join(",")==="epoch,failures,until"))
})
test("customer receipt transaction and actor mismatch prevent repeated writes",async t=>{
  const {db,sql,env}=setup(t)
  sql.exec("CREATE TABLE clients(id INTEGER PRIMARY KEY AUTOINCREMENT)")
  const make=(staff,input)=>core.customerCreationReceipt(env,staff,"create-abc",input)
  const a=await make(4,{name:"synthetic"}),b=await make(4,{name:"synthetic"})
  assert.equal(await a.replay(),null)
  const commit=g=>db.batch([db.prepare("INSERT INTO clients DEFAULT VALUES"),g.stamp()])
  const result=await Promise.allSettled([commit(a),commit(b)])
  assert.equal(result.filter(r=>r.status==="fulfilled").length,1)
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM clients").get().n,1)
  assert.deepEqual(await b.replay(),{customerId:1,completed:false})
  await a.complete(1)
  assert.deepEqual(await b.replay(),{customerId:1,completed:true})
  const conflict=await make(5,{name:"synthetic"})
  await assert.rejects(conflict.replay(),e=>e.status===409)
  assert.ok(!sql.prepare("SELECT data FROM erp_reliability_state WHERE kind='receipt'").get().data.includes("synthetic"))
})
test("connection action replays confirmed status and blocks ambiguous transport",async t=>{
  const {db,sql}=setup(t)
  let sent=0
  const execute=(key,version=0,actor=1)=>core.connectionActionReceipt(db,tenant,actor,12,"on",version,key,async()=>{
    sent++
    sql.prepare("INSERT OR REPLACE INTO customer_connection_control VALUES(12,1,'on','synced')").run()
    return Response.json({success:true,version:1})
  })
  const responses=await Promise.all([execute("click-1"),execute("click-1")])
  assert.equal(sent,1)
  assert.ok(responses.some(r=>r.ok))
  const replay=await execute("click-1")
  assert.equal((await replay.json()).replayed,true)
  assert.equal((await execute("click-1",0,2)).status,409)
  await assert.rejects(core.connectionActionReceipt(db,tenant,1,12,"on",1,"unknown",async()=>{throw Error("timeout")}))
  assert.equal((await execute("unknown",1)).status,409)
  assert.equal(sent,1)
})

 test("frozen legacy connection UI deduplicates by exact actor/desired/version identity",async t=>{
   const {db,sql}=setup(t);let writes=0
   const send=()=>core.connectionActionReceipt(db,tenant,1,20,"off",0,null,async()=>{
     writes++
     sql.prepare("INSERT INTO customer_connection_control VALUES(20,1,'off','pending')").run()
     return Response.json({success:true,version:1,sync_state:"pending"})
   })
   await send()
   assert.equal((await (await send()).json()).replayed,true)
   assert.equal(writes,1)
 })

// Isolated existing GET adapters: no production API, payment or message calls.
const directReadDefs=[
  {
    "path": "app/routes/hrm-staff.tsx",
    "start": " async function load(quiet=false){",
    "end": " useEffect(()=>{void load();},[]);",
    "name": "load"
  },
  {
    "path": "app/routes/hrm-attendance-history.tsx",
    "start": " async function load(quiet=false){",
    "end": " useEffect(()=>{void load();},[month,scope,source]);",
    "name": "load"
  },
  {
    "path": "app/routes/hrm-attendance-report.tsx",
    "start": " async function load(quiet=false){",
    "end": " useEffect(()=>{setSelected(null);",
    "name": "load"
  },
  {
    "path": "app/routes/module-placeholder.tsx",
    "start": " const loadLogs=async(filtered=false,quiet=false)=>{",
    "end": " useEffect(()=>{if(reportAvailable&&masterEnabled)",
    "name": "loadLogs"
  }
];
function compileDirectRead(index,ctx){
 const {path,start,end,name}=directReadDefs[index],source=fs.readFileSync(path,"utf8");
 const i=source.indexOf(start),j=source.indexOf(end,i);
 assert.ok(i>=0&&j>i,"exact adapter function must exist");
 const keys=Object.keys(ctx);
 const compiled=buildSync({stdin:{contents:"export function make(ctx:any){const {"+keys.join(",")+"}=ctx;\n"+source.slice(i,j)+"\nreturn "+name+"}",loader:"ts"},write:false,format:"cjs",platform:"node"});
 const module={exports:{}};
 new Function("module",compiled.outputFiles[0].text)(module);
 return module.exports.make(ctx);
}
const ref=value=>({current:value});
const setter=(state,key)=>value=>{state[key]=value;};
const ok=data=>new Response(JSON.stringify(data),{status:200,headers:{"content-type":"application/json"}});
const failed=()=>new Response("unavailable",{status:503});
const denied=()=>new Response("denied",{status:403});
const scopeFor=keys=>{const state={},scope={};for(const key of keys)scope[key]=setter(state,key);return {state,scope};};
const mock=()=>{
 const calls=[],responses=[];let concurrent=0,peak=0;
 const fetch=async(url,options)=>{calls.push({url,options});assert.equal(options.method,undefined);assert.equal(options.credentials,"same-origin");assert.equal(options.cache,"no-store");concurrent++;peak=Math.max(peak,concurrent);try{assert.ok(responses.length,"unexpected external read");const reply=responses.shift();return await (typeof reply==="function"?reply():reply);}finally{concurrent--;}};
 return {calls,responses,fetch,peak:()=>peak};
};
test("direct staff list reads reuse scoped GET, serialize and fail closed without disturbing draft",async()=>{
 const {state,scope}=scopeFor(["setData","setError"]),m=mock(),pendingRead=ref(null);
 const load=compileDirectRead(0,{...scope,pendingRead,fetch:m.fetch});
 let release; m.responses.push(()=>new Promise(resolve=>{release=resolve;}),ok({success:true,staff:[{id:2}]}));
 const first=load(true);const second=load(true);const manual=load(false);
 assert.equal(m.calls.length,1);release(ok({success:true,staff:[{id:1}]}));
 await Promise.all([first,second,manual]);assert.equal(m.peak(),1);assert.equal(m.calls.length,2);
 assert.deepEqual(state.setData.staff,[{id:2}]);assert.ok(m.calls.every(c=>c.url==="/api/hrm/staff"));
 m.responses.push(failed());await assert.rejects(load(true));assert.deepEqual(state.setData.staff,[{id:2}]);
 m.responses.push(denied());await assert.rejects(load(true));assert.equal(state.setData,null);
});
test("attendance history refresh is scoped to current filter, ordinary JSON only, not CSV",async()=>{
 const {state,scope}=scopeFor(["setData","setError","setLoading"]),m=mock(),pending=ref(null),latestFilter=ref("month=2026-12&scope=self&source=all"),mounted=ref(true);
 const load=compileDirectRead(1,{...scope,pending,latestFilter,mounted,filterKey:latestFilter.current,fetch:m.fetch});
 const data={success:true,records:[{id:1}],summary:{}};
 m.responses.push(ok(data));await load(true);assert.deepEqual(state.setData,data);
 assert.equal(state.setLoading,undefined);assert.equal(m.calls[0].url,"/api/hrm/events?month=2026-12&scope=self&source=all");
 m.responses.push(failed());await assert.rejects(load(true));assert.deepEqual(state.setData,data);
 m.responses.push(denied());await assert.rejects(load(true));assert.equal(state.setData,null);
});
test("attendance summary refresh never reloads payroll rule or tolerance draft",async()=>{
 const keys=["setRows","setSummary","setCanExport","setCanTrack","setError","setRule","setCanManage","setCanManageMixedSource","setTolerance"],{state,scope}=scopeFor(keys),m=mock();
 state.setTolerance="unsaved";state.setRule={rule_name:"Draft"};
 const load=compileDirectRead(2,{...scope,pendingReport:ref(null),latestMonth:ref("2026-12"),month:"2026-12",fetch:m.fetch});
 m.responses.push(ok({success:true,records:[{id:7}],summary:{staff:1},canExport:true}));await load(true);
 assert.equal(m.calls.length,1);assert.equal(m.calls[0].url,"/api/hrm/attendance-report?month=2026-12");assert.equal(state.setTolerance,"unsaved");assert.equal(state.setRule.rule_name,"Draft");
 m.responses.push(failed());await assert.rejects(load(true));assert.deepEqual(state.setRows,[{id:7}]);
 m.responses.push(denied());await assert.rejects(load(true));assert.deepEqual(state.setRows,[]);
});
test("SMS log refresh uses applied GET filters, never refreshes provider or balance draft",async()=>{
 const {state,scope}=scopeFor(["setLogs","setKpi","setBalances","setLogCoverage","setNotice"]),m=mock(),appliedLogFilters=ref(""),pendingLogs=ref(null);
 const reportAllowed=ref(true);let reportFailed=false;const load=compileDirectRead(3,{...scope,reportAllowed,setReportFailed:v=>{reportFailed=v},pendingLogs,appliedLogFilters,logQuery:"gateway",logStatus:"delivered",logSource:"",from:"2026-12-01",to:"2026-12-29",fetch:m.fetch});
 m.responses.push(ok({data:[{id:1}],kpi:{sent:1},balances:{existing:9},coverage:{complete:true}}));await load(true);
 const url=m.calls[0].url;assert.match(url,/^\/api\/sms-logs\?q=gateway&status=delivered/);assert.equal(state.setBalances.existing,9);
 m.responses.push(ok({data:[{id:2}],kpi:{sent:2},balances:{existing:99},coverage:{complete:true}}));await load(false,true);
 assert.equal(m.calls[1].url,url);assert.equal(state.setBalances.existing,9);assert.deepEqual(state.setLogs,[{id:2}]);
 m.responses.push(new Response("temporary",{status:500}));await assert.rejects(load(false,true));assert.deepEqual(state.setLogs,[{id:2}]);
 m.responses.push(failed());await assert.rejects(load(false,true));assert.equal(state.setLogs,null);assert.equal(reportAllowed.current,false);assert.equal(reportFailed,true);
 const count=m.calls.length;await load(false,true);assert.equal(m.calls.length,count,"Unavailable report never polls");
 m.responses.push(ok({balances:{existing:10}}));await load();assert.match(m.calls.at(-1).url,/scope=balances/);assert.equal(state.setBalances.existing,10);
 reportAllowed.current=true;m.responses.push(denied());await assert.rejects(load(false,true));assert.equal(state.setLogs,null);
 assert.ok(m.calls.every(c=>c.url.startsWith("/api/sms-logs?")));
});
