import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readNmsIngestBody } from "../app/lib/nms-ingest-body.server.mjs";

const LIMIT = 1_048_576;
const encoder = new TextEncoder();
const streamRequest = (chunks, headers = {}) => ({
  body: new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  }),
  headers: new Headers(headers),
});

const good = await readNmsIngestBody(streamRequest([encoder.encode('{"event_id":"e1"}') ]));
assert.deepEqual(good, { ok: true, body: { event_id: "e1" } }, "accepts valid JSON without Content-Length");

const multibyte = await readNmsIngestBody(streamRequest([encoder.encode('{"name":"বাংলা"}') ]));
assert.equal(multibyte.ok, true, "decodes valid multibyte UTF-8 by byte count");
assert.equal(multibyte.body.name, "বাংলা");

const exactBody = `"${"a".repeat(LIMIT - 2)}"`;
assert.equal(encoder.encode(exactBody).byteLength, LIMIT);
const exact = await readNmsIngestBody(streamRequest([encoder.encode(exactBody)]));
assert.equal(exact.ok, true, "accepts exactly 1 MiB");

let cancelled = false;
const overflow = await readNmsIngestBody({
  body: new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(LIMIT));
      controller.enqueue(new Uint8Array([0]));
    },
    cancel() { cancelled = true; },
  }),
  headers: new Headers({ "Content-Length": "1" }),
});
assert.deepEqual(overflow, { ok: false, reason: "too_large" }, "rejects actual bytes above limit despite understated Content-Length");
assert.equal(cancelled, true, "cancels oversized request stream");

const malformedUtf8 = await readNmsIngestBody(streamRequest([new Uint8Array([0x22, 0xff, 0x22])]));
assert.deepEqual(malformedUtf8, { ok: false, reason: "malformed" }, "rejects malformed UTF-8");

const malformedJson = await readNmsIngestBody(streamRequest([encoder.encode("{broken")]));
assert.deepEqual(malformedJson, { ok: false, reason: "malformed" }, "rejects malformed JSON");

const missing = await readNmsIngestBody({ body: null });
assert.deepEqual(missing, { ok: false, reason: "malformed" }, "rejects missing body");


// A forged/missing Content-Length must not bypass the actual stream limit.
const noHeaderOverflow = await readNmsIngestBody(streamRequest([
  new Uint8Array(LIMIT - 1), new Uint8Array([0, 1]),
]));
assert.deepEqual(noHeaderOverflow, { ok: false, reason: "too_large" }, "rejects overflow without Content-Length");

// UTF-8 sequences may span stream chunks without becoming malformed.
const splitUnicode = encoder.encode('{"name":"বাংলা"}');
const split = await readNmsIngestBody(streamRequest([
  splitUnicode.subarray(0, 11), splitUnicode.subarray(11, 13), splitUnicode.subarray(13),
]));
assert.deepEqual(split, { ok: true, body: { name: "বাংলা" } }, "decodes UTF-8 across chunk boundaries");

const ingestRoute = readFileSync("app/routes/api.nms.ingest.tsx", "utf8");
const bearerValidation = ingestRoute.indexOf('if(!/^[0-9a-f]{64}$/i.test(token))');
const tokenLookup = ingestRoute.indexOf('if(!agent||Number(agent.is_active)!==1');
const bodyRead = ingestRoute.indexOf("readNmsIngestBody(request)");
assert.ok(bearerValidation >= 0 && tokenLookup > bearerValidation, "requires bearer authentication and an active registered agent");
assert.ok(bodyRead > tokenLookup, "rejects unauthorized tokens before consuming the request body");

console.log("PASS: NMS ingest body limit, UTF-8/JSON validation and auth-before-body contract");

const { stripTypeScriptTypes } = await import("node:module");
const { createHash } = await import("node:crypto");
const source = stripTypeScriptTypes(ingestRoute)
  .replace(/^import .*$/gm, "")
  .replace("export async function action", "return async function action");
const alertCalls = [];
const {canWriteD1Telemetry}=new Function(stripTypeScriptTypes(readFileSync("app/lib/storage-governance.server.ts","utf8")).replace(/^export /gm,"")+"\nreturn {canWriteD1Telemetry};")();
let storageBytes=399_000_000;
const measurement=()=>({all:async()=>({results:[],meta:{size_after:storageBytes}})});
const {collectionPermitted}=new Function(stripTypeScriptTypes(readFileSync("app/lib/collector-policy.server.ts","utf8")).replace(/^export /gm,"")+"\nreturn {collectionPermitted};")();
let collectionEnabled=true;
const action = new Function("digestHex", "safeSecretEqual", "readNmsIngestBody", "evaluateNmsAlerts", "collectionPermitted", "canWriteD1Telemetry", source)(
  value => createHash("sha256").update(value).digest("hex"),
  (a, b) => a === b,
  readNmsIngestBody,
  async (_db, _deviceId, metrics, onus) => { alertCalls.push({metrics, onus}); },
  collectionPermitted, canWriteD1Telemetry,
);
let savedEvent;
let failBatch = true;
let loseCommitResponse = false;
let batchCalls = 0;
const DB = {
  prepare(sql) {
    if(sql==="SELECT 1")return measurement();
    return {
      bind(...params) {
        return {
          sql, params,
          async first() {
            if (sql.endsWith(" AS enabled")) return {enabled:collectionEnabled?1:0};
            if (sql.includes("token_hash=?")) return { id: 1, token_hash: params[0], is_active: 1 };
            if (sql.includes("nms_agent_device_map")) return { active: 1 };
            if (sql.includes("FROM nms_ingest_events")) return savedEvent;
            throw new Error("Unexpected query");
          },
          async all() { assert.match(sql, /nms_alert_rules/); return {results:[]}; },
          async run() {
            assert.match(sql, /^UPDATE nms_agent_registrations/);
          },
        };
      },
    };
  },
  async batch([receipt, observation]) {
    batchCalls++;
    assert.match(receipt.sql, /^INSERT INTO nms_ingest_events/);
    assert.match(observation.sql, /^INSERT INTO nms_metric_samples/);
    if (failBatch) throw new Error("Simulated rolled back batch");
    savedEvent = { agent_id: receipt.params[1], payload_hash: receipt.params[4] };
    if (loseCommitResponse) throw new Error("Simulated committed batch with lost response");
  },
};
const submit = (value = 5) => action({
  context: { cloudflare: { env: { DB } } },
  request: new Request("https://example.test/api/nms/ingest", {
    method: "POST",
    headers: { Authorization: "Bearer " + "a".repeat(64), "Content-Type": "application/json" },
    body: JSON.stringify({
      event_id: "test-event", event_type: "metric", device_id: 1, timestamp: "2026-11-22T00:00:00Z",
      metrics: [{ entity_kind: "device", entity_key: "router", metric_key: "load", value }],
    }),
  }),
});
const localWrites = [];
const localAction = new Function("digestHex", "safeSecretEqual", "readNmsIngestBody", "evaluateNmsAlerts",
  "collectionPermitted", "canWriteD1Telemetry", "receiver", source.replace('await import("../lib/collector-telemetry.server")', "receiver"))(
  value => createHash("sha256").update(value).digest("hex"), (a,b) => a === b, readNmsIngestBody,
  () => assert.fail("Legacy alert processing requires D1 observations"), collectionPermitted, canWriteD1Telemetry, {
    async storeCollectorSample(_env,family,device,id,payload) {
      localWrites.push({family,device,id,payload});
      return {meta:{changes:1}};
    },
  });
const localResponse = await localAction({
  request:new Request("https://example.test/api/nms/ingest", {
    method:"POST", headers:{Authorization:"Bearer "+"a".repeat(64),"Content-Type":"application/json"},
    body:JSON.stringify({event_id:"local-1",event_type:"metric",device_id:1,timestamp:"2026-11-22T00:00:00Z",metrics:[{value:5}]}),
  }),
  context:{cloudflare:{env:{DB,COLLECTOR_TELEMETRY_MODE:"receiver-v1"}}},
});
assert.equal(localResponse.status,200);
assert.equal((await localResponse.json()).receipt.event_id,"local-1");
assert.equal(localWrites.length,1);
assert.equal(localWrites[0].family,"nms");
assert.equal(localWrites[0].device,"agent:1:device:1");
assert.equal(localWrites[0].payload.metrics[0].value,5);
assert.equal(batchCalls,0,"Receiver mode must not commit a D1 sample batch");

const aboveLimit=await submit();
assert.equal(aboveLimit.status,503);
assert.equal((await aboveLimit.json()).error,"D1 telemetry storage guard active");
assert.equal(batchCalls,0,"Above the guard, no metric or receipt batch may be attempted");
assert.equal(savedEvent,undefined);
assert.equal(alertCalls.length,0);
storageBytes=undefined;
const unmeasured=await submit();
assert.equal(unmeasured.status,503);
assert.equal(batchCalls,0,"Unknown storage must not allow a sample batch");
storageBytes=398_999_999;
const rejected = await submit();
assert.equal(rejected.status,503);
assert.equal((await rejected.json()).receipt,undefined);
assert.equal(savedEvent, undefined);
failBatch = false;
const expectedHash = createHash("sha256").update(JSON.stringify({
  event_id:"test-event",event_type:"metric",device_id:1,timestamp:"2026-11-22T00:00:00Z",
  metrics:[{entity_kind:"device",entity_key:"router",metric_key:"load",value:5}],
})).digest("hex");
const expectedReceipt={version:1,scope:"event_commit",event_id:"test-event",device_id:1,payload_hash:expectedHash};
assert.deepEqual(await (await submit()).json(), { success: true, accepted_metrics: 1, receipt:expectedReceipt });
assert.deepEqual(await (await submit()).json(), { success: true, duplicate: true, receipt:expectedReceipt });
const conflict=await submit(6);
assert.equal(conflict.status,409);
assert.equal((await conflict.json()).receipt,undefined);
assert.equal(batchCalls, 2);
// If the batch committed but the storage response was lost, the same
// authenticated event lookup must produce the same receipt, not a new write.
savedEvent=undefined;
loseCommitResponse=true;
assert.deepEqual(await (await submit()).json(),{success:true,duplicate:true,receipt:expectedReceipt});
assert.deepEqual(await (await submit()).json(),{success:true,duplicate:true,receipt:expectedReceipt});
assert.equal(batchCalls,3);
loseCommitResponse=false;
console.log("PASS: NMS ingest retries failed storage and rejects conflicting event replays");


// #524: execute the existing ingest action against real SQLite, including replay
// from two collectors and equal timestamps represented with different offsets.
const { DatabaseSync } = await import("node:sqlite");
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE staff(id INTEGER PRIMARY KEY);
 CREATE TABLE branches(id INTEGER PRIMARY KEY);
 CREATE TABLE pops(id INTEGER PRIMARY KEY);
 CREATE TABLE network_devices(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,device_type TEXT,type TEXT,status TEXT,mikrotik_router_id INTEGER);
 CREATE TABLE customers(id INTEGER PRIMARY KEY);
 CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
 CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER,PRIMARY KEY(role_id,permission_id));
 INSERT INTO branches VALUES(1); INSERT INTO pops VALUES(1);
 INSERT INTO network_devices(id,branch_id,pop_id,device_type,status) VALUES(1,1,1,'olt','online'); INSERT INTO customers VALUES(1),(2);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);
 CREATE TABLE network_device_router_links(device_id INTEGER,router_id INTEGER,removed_at TEXT);
 CREATE TABLE network_ingest_device_map(device_id INTEGER,router_id INTEGER);
 CREATE TABLE network_pppoe_sessions(router_id INTEGER,status TEXT,customer_id INTEGER,pppoe_username TEXT,caller_id TEXT,last_seen_at TEXT);
 INSERT INTO erp_mikrotik_routers VALUES(11,1,1,1);
 INSERT INTO network_ingest_routers VALUES(21,11,1);
 INSERT INTO network_device_router_links VALUES(1,11,NULL);
 INSERT INTO network_pppoe_sessions VALUES(21,'active',1,'first','00:11:22:33:44:55','2026-11-22T00:00:00Z'),(21,'active',2,'second','00:11:22:33:44:66','2026-11-22T00:00:00Z');
`);
sqlite.exec(readFileSync("migrations/0144_nms_runtime_schema.sql","utf8"));
// The later existing migration adds these optional mapping details.
sqlite.exec("ALTER TABLE nms_onu_pppoe_mappings ADD COLUMN router_bridge_interface TEXT; ALTER TABLE nms_onu_pppoe_mappings ADD COLUMN router_vlan_id INTEGER;");
const tokenA="a".repeat(64),tokenB="b".repeat(64);
const hash = v => createHash("sha256").update(v).digest("hex");
for(const [id,token] of [[1,tokenA],[2,tokenB]]){
 sqlite.prepare("INSERT INTO nms_agent_registrations(id,router_device_id,agent_name,token_hash) VALUES(?,1,?,?)").run(id,"fixture-"+id,hash(token));
 sqlite.prepare("INSERT INTO nms_agent_device_map(agent_id,device_id) VALUES(?,1)").run(id);
}
const actual = {
 prepare(sql){if(sql==="SELECT 1")return measurement();return {bind(...params){const stmt=sqlite.prepare(sql);return {
  first:async()=>stmt.get(...params),all:async()=>({results:stmt.all(...params)}),
  execute:()=>({meta:{changes:Number(stmt.run(...params).changes)}}),
  run:async()=>({meta:{changes:Number(stmt.run(...params).changes)}}),
 };}};},
 async batch(stmts){sqlite.exec("BEGIN");try{const result=stmts.map(s=>s.execute());sqlite.exec("COMMIT");return result;}catch(e){sqlite.exec("ROLLBACK");throw e;}}
};
const snapshot = (id,timestamp,counter,oper,status,mac,token=tokenA) => action({
 context:{cloudflare:{env:{DB:actual}}},
 request:new Request("https://example.test/api/nms/ingest",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({event_id:id,event_type:"onu_snapshot",device_id:1,timestamp,
  interfaces:[{if_index:1,if_name:"wan1",rx_octets:counter,tx_octets:counter,oper_status:oper}],
  onus:[{pon_port_key:"pon1",onu_key:"onu1",status,learned_mac:mac,rx_power_dbm:status==="online"?-20:-35}],
 })})
});
const macA="00:11:22:33:44:55",macB="00:11:22:33:44:66";
const t1="2026-11-22T00:00:00Z",t2="2026-11-22T00:01:00Z",t3="2026-11-22T00:02:00Z",t4="2026-11-22T00:03:00Z";
const state=()=>({iface:{...sqlite.prepare("SELECT last_in_octets,last_sample_at,oper_status FROM nms_discovered_interfaces").get()},onu:{...sqlite.prepare("SELECT last_seen_at,status,learned_mac,rx_power_dbm FROM nms_olt_onus").get()},previous:{...sqlite.prepare("SELECT snapshot_at,snapshot_json FROM nms_olt_onu_previous_snapshots").get()},mapping:{...sqlite.prepare("SELECT customer_id,confidence FROM nms_onu_pppoe_mappings").get()}});
assert.equal((await snapshot("s1",t1,100,2,"offline",macA)).status,200);
assert.equal((await snapshot("s3",t3,300,1,"online",macB,tokenB)).status,200);
const latest=state();
assert.equal(latest.iface.last_in_octets,300);
assert.equal(latest.onu.status,"online");
assert.equal(latest.mapping.customer_id,2);
assert.equal(JSON.parse(latest.previous.snapshot_json).status,"offline");
assert.equal(JSON.parse(latest.previous.snapshot_json).synced_at,new Date(t1).toISOString());
assert.equal(alertCalls.at(-1).metrics[0].metric_value,1);
assert.equal(alertCalls.at(-1).onus[0].status,"online");
assert.equal((await snapshot("s2",t2,200,2,"los",macA)).status,200);
assert.deepEqual(state(),latest,"late event may be acknowledged but cannot replace latest snapshots or mapping");
assert.deepEqual(alertCalls.at(-1),{metrics:[],onus:[]},"late snapshot cannot drive derived alerts");
assert.equal((await snapshot("same-time","2026-11-22T06:02:00+06:00",999,2,"offline",macA)).status,200);
assert.deepEqual(state(),latest,"equal instant cannot overwrite current state even if text offset differs");
assert.deepEqual(alertCalls.at(-1),{metrics:[],onus:[]});
assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM nms_ingest_events").get().n,4);
assert.equal(sqlite.prepare("SELECT metric_value FROM nms_metric_samples WHERE metric_key='oper_status' AND source_timestamp=?").get(t2).metric_value,2,"historical port sample retained");
assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM nms_metric_samples WHERE metric_key='rx_bps' AND source_timestamp=?").get(t2).n,0,"no backwards rate computed");
sqlite.exec("UPDATE nms_onu_pppoe_mappings SET confidence='manual'");
assert.equal((await snapshot("s4",t4,400,1,"online",macA)).status,200);
const newest=state();
sqlite.exec("UPDATE network_devices SET status='inactive' WHERE id=1");
assert.equal((await snapshot("paused-status",t4,777,2,"los",macA)).status,503);
assert.deepEqual(state(),newest,"inactive OLT does not accept new observations");
assert.equal((await snapshot("s4",t4,400,1,"online",macA)).status,200,"existing receipt acknowledged while inactive");
sqlite.exec("UPDATE network_devices SET status='online',mikrotik_router_id=11 WHERE id=1; UPDATE erp_mikrotik_routers SET is_active=0 WHERE id=11");
assert.equal((await snapshot("paused-router",t4,777,2,"los",macA)).status,503);
assert.deepEqual(state(),newest,"inactive linked router pauses new NMS observations");
sqlite.exec("UPDATE erp_mikrotik_routers SET is_active=1 WHERE id=11; UPDATE network_devices SET mikrotik_router_id=NULL WHERE id=1");

assert.equal(newest.iface.last_in_octets,400);
assert.equal(JSON.parse(newest.previous.snapshot_json).learned_mac,macB);
assert.deepEqual(newest.mapping,{customer_id:2,confidence:"manual"});
assert.ok(Math.abs(sqlite.prepare("SELECT metric_value FROM nms_metric_samples WHERE metric_key='rx_bps' AND source_timestamp=?").get(t4).metric_value-100*8/60)<1e-6,"next rate uses latest baseline");
const replay=await (await snapshot("s4",t4,400,1,"online",macA)).json();
assert.deepEqual(replay,{success:true,duplicate:true,receipt:{version:1,scope:"event_commit",event_id:"s4",device_id:1,payload_hash:sqlite.prepare("SELECT payload_hash FROM nms_ingest_events WHERE event_id='s4'").get().payload_hash}});
const wrongAgent=await snapshot("s4",t4,400,1,"online",macA,tokenB);
assert.equal(wrongAgent.status,409);
assert.equal((await wrongAgent.json()).receipt,undefined);
assert.deepEqual(state(),newest);
console.log("PASS: late/equal NMS snapshot ACK preserves latest state, previous snapshot, rate baseline, alert inputs and manual mapping");

// Exercise batching against the same real SQLite schema. Each independently
// committed receipt is required before a sender can remove an event from its spool.
const event=(id,device=1)=>({event_id:id,event_type:"metric",device_id:device,timestamp:t4,
 metrics:[{entity_kind:"device",entity_key:"fixture",metric_key:"load",value:12}]});
const sendBatch=(events,token=tokenA,db=actual)=>action({
 context:{cloudflare:{env:{DB:db}}},
 request:new Request("https://example.test/api/nms/ingest",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({events})})
});
const countEvents=()=>sqlite.prepare("SELECT count(*) AS n FROM nms_ingest_events").get().n;
let count=countEvents();
for(const invalid of [[],Array.from({length:17},(_,i)=>event("oversize-"+i)),[{events:[event("nested")]}],[null]]){
 assert.equal((await sendBatch(invalid)).status,400);
 assert.equal(countEvents(),count,"invalid batch envelope creates no event receipts");
}
for(const [field,limit] of [["metrics",120],["interfaces",256],["onus",512]]){
 const oversized=[{...event("budget-a-"+field),[field]:Array.from({length:limit/2},()=>({}))},
  {...event("budget-b-"+field),[field]:Array.from({length:limit/2+1},()=>({}))}];
 const rejected=await sendBatch(oversized);
 assert.equal(rejected.status,413);
 assert.match((await rejected.json()).error,new RegExp(field));
 assert.equal(countEvents(),count,"aggregate work budget rejects before committing any event");
}
assert.equal((await sendBatch([event("no-auth")],"c".repeat(64))).status,401);
assert.equal(countEvents(),count);
const firstEvents=[event("batch-1"),event("batch-2")];
const firstResponse=await sendBatch(firstEvents);assert.equal(firstResponse.status,200);
const firstBatch=await firstResponse.json();
assert.equal(firstBatch.accepted_events,2);assert.equal(firstBatch.results.length,2);
for(const [i,row] of firstBatch.results.entries()){
 assert.equal(row.index,i);assert.equal(row.status,200);
 assert.deepEqual(row.result.receipt,{version:1,scope:"event_commit",event_id:firstEvents[i].event_id,device_id:1,payload_hash:hash(JSON.stringify(firstEvents[i]))});
}
assert.equal(countEvents(),count+2);count+=2;
const repeated=await (await sendBatch(firstEvents)).json();
assert.ok(repeated.results.every(row=>row.result.duplicate===true));assert.equal(countEvents(),count);
const mixed=await sendBatch([event("batch-3"),event("wrong-device",999),{...event("batch-1"),metrics:[]}]);
assert.equal(mixed.status,207);
const partial=await mixed.json();assert.equal(partial.success,false);assert.equal(partial.accepted_events,1);
assert.deepEqual(partial.results.map(row=>row.status),[200,403,409]);
assert.ok(partial.results[0].result.receipt);
assert.equal(partial.results[1].result.receipt,undefined);assert.equal(partial.results[2].result.receipt,undefined);
assert.equal(countEvents(),++count);
const faultDb={...actual,batch:async statements=>{
 // Fault the exact receipt write before the database transaction starts.
 if(statements[0].fixtureEventId==="batch-storage-fail")throw Error("Fixture storage unavailable");
 return actual.batch(statements);
},prepare(sql){if(sql==="SELECT 1")return measurement();const prepared=actual.prepare(sql);return {bind(...params){const stmt=prepared.bind(...params);return {...stmt,fixtureEventId:sql.startsWith("INSERT INTO nms_ingest_events")?params[0]:undefined};}};}};
const interrupted=await sendBatch([event("batch-4"),event("batch-storage-fail")],tokenA,faultDb);
assert.equal(interrupted.status,207);
const failure=await interrupted.json();assert.deepEqual(failure.results.map(row=>row.status),[200,503]);
assert.equal(failure.results[1].result.receipt,undefined);assert.equal(countEvents(),++count);
const retry=await (await sendBatch([event("batch-4"),event("batch-storage-fail")])).json();
assert.equal(retry.accepted_events,2);assert.equal(retry.results[0].result.duplicate,true);assert.equal(countEvents(),++count);
// A paused device keeps new records unacknowledged, while existing receipts
// remain retrievable, so reconnect/replay does not lose already stored data.
sqlite.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run("network.collector.device.device.1","0");
const paused=await sendBatch([event("batch-paused"),event("batch-1")]);assert.equal(paused.status,207);
const pauseResult=await paused.json();assert.deepEqual(pauseResult.results.map(row=>row.status),[503,200]);
assert.equal(pauseResult.results[0].result.receipt,undefined);assert.equal(pauseResult.results[0].result.paused,true);
assert.equal(pauseResult.results[1].result.duplicate,true);assert.equal(countEvents(),count);
sqlite.prepare("UPDATE settings SET value='1' WHERE key=?").run("network.collector.device.device.1");
assert.equal((await sendBatch([event("batch-paused")])).status,200);assert.equal(countEvents(),++count);
assert.equal((await sendBatch([event("batch-1")],tokenB)).status,207,"another collector cannot claim this collector's existing receipt");
sqlite.close();
console.log("PASS: bounded telemetry batches, per-event receipts, scope checks, retry after partial storage failure and collection pause");

// Execute the real RouterOS snapshot handler too. A canonical monitor's line 49
// posts this event after its heartbeat; JSON-escaped display metadata must not
// be rejected merely because the router identity contains punctuation/Unicode.
const workerSource=readFileSync("workers/app.ts","utf8");
const hashStart=workerSource.indexOf("function ingestHex("),hashEnd=workerSource.indexOf("async function handleNetworkIngestCredentials(",hashStart);
const ingestStart=workerSource.indexOf("async function handleNetworkIngest("),ingestEnd=workerSource.indexOf("function acctText(",ingestStart);
assert.ok(hashStart>=0&&hashEnd>hashStart&&ingestStart>=0&&ingestEnd>ingestStart,"Load the existing Worker handler and credential helpers");
const snapshotDb=new DatabaseSync(":memory:");
snapshotDb.exec(`
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER,last_seen_at TEXT);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER);
 INSERT INTO erp_mikrotik_routers VALUES(17,1),(18,1);
 CREATE TABLE network_ingest_credentials(router_id INTEGER PRIMARY KEY,token_hash TEXT,last_seen_at TEXT,updated_at TEXT);
 CREATE TABLE network_ingest_rate_limits(router_id INTEGER PRIMARY KEY,window_started_at INTEGER,request_count INTEGER);
 CREATE TABLE network_ingest_events(router_id INTEGER,event_id TEXT,event_type TEXT,device_id INTEGER,status TEXT,latency_ms REAL,packet_loss REAL,source_timestamp TEXT,UNIQUE(router_id,event_id));
 CREATE TABLE network_router_telemetry(router_id INTEGER PRIMARY KEY,event_id TEXT,identity TEXT,board_name TEXT,routeros_version TEXT,uptime TEXT,cpu_load REAL,free_memory INTEGER,total_memory INTEGER,source_timestamp TEXT,received_at TEXT);
 CREATE TABLE network_traffic_samples(router_id INTEGER,event_id TEXT,interface_name TEXT,rx_bps REAL,tx_bps REAL,source_timestamp TEXT,UNIQUE(router_id,event_id));
 INSERT INTO network_ingest_routers VALUES(7,17,1,NULL),(8,18,1,NULL);
`);
const telemetryToken="c".repeat(64),agentToken="josmt_"+"d".repeat(64);
snapshotDb.prepare("INSERT INTO network_ingest_credentials(router_id,token_hash) VALUES(7,?)").run(hash(telemetryToken));
let snapshotsEnabled=true;
const snapshotWarnings=[],snapshotWrites=[];
const snapshotStorage={prepare(sql){if(sql==="SELECT 1")return measurement();return {bind(...params){return {
 async first(){return snapshotDb.prepare(sql).get(...params)??null;},
 async run(){snapshotWrites.push(sql);return {meta:{changes:Number(snapshotDb.prepare(sql).run(...params).changes)}};}
};}};}};
const handleSnapshot=new Function("authenticateMikrotikAgentRequest","routerCollection","frozenIngressEnabled","console","canWriteD1Telemetry","recordIpam",
 stripTypeScriptTypes(workerSource.slice(hashStart,hashEnd)+workerSource.slice(ingestStart,ingestEnd))+"\nreturn handleNetworkIngest;"
)(
 async request=>request.headers.get("Authorization")==="Bearer "+agentToken?{routerId:17}:null,
 async()=>({monitoring:snapshotsEnabled,discovery:true,graph:true,ping:true}),
 ()=>false,
 {warn:(message,details)=>snapshotWarnings.push({message,details})},canWriteD1Telemetry,
 async()=>{throw Error("Guarded request must not reach IPAM persistence");},
);
const snapshotBase={event_id:"meta-fixture-2026-12-02",event_type:"router_snapshot",timestamp:new Date().toISOString(),
 identity:"Oracle-CHR",board_name:"CHR",routeros_version:"7.20.4 (stable)",uptime:"2w3d04:05:06",cpu_load:2,free_memory:800000000,total_memory:1024000000};
const snapshotState=()=>({
 telemetry:snapshotDb.prepare("SELECT * FROM network_router_telemetry ORDER BY router_id").all(),
 traffic:snapshotDb.prepare("SELECT * FROM network_traffic_samples ORDER BY router_id,event_id").all(),
 credentials:snapshotDb.prepare("SELECT last_seen_at,updated_at FROM network_ingest_credentials").all(),
 routers:snapshotDb.prepare("SELECT id,last_seen_at FROM network_ingest_routers ORDER BY id").all(),
});
async function sendSnapshot(changes={},options={}){
 const {method="POST",token=telemetryToken,id=7,headers={},raw,ipamOnly=false}=options;
 const request=new Request("https://fixture.invalid/api/network-ingest/"+id,{method,
  headers:{...(token?{Authorization:"Bearer "+token}:{}),"Content-Type":"application/json",...headers},
  ...(method==="POST"?{body:raw===undefined?JSON.stringify({...snapshotBase,...changes}):raw}:{}),
  ...(raw instanceof ReadableStream?{duplex:"half"}:{})});
 return handleSnapshot(request,{DB:snapshotStorage},id,ipamOnly);
}
const priorInactiveSnapshot=snapshotState();
snapshotDb.exec("UPDATE erp_mikrotik_routers SET is_active=0 WHERE id=17");
assert.equal((await sendSnapshot()).status,401,"inactive router direct monitor cannot ingest");
assert.deepEqual(snapshotState(),priorInactiveSnapshot);
snapshotDb.exec("UPDATE erp_mikrotik_routers SET is_active=1 WHERE id=17");
const payloadDiagnostic=(code,error,fields=["body"])=>({message:"Router telemetry payload rejected",code,error,fields});
const envelopeDiagnostic=fields=>payloadDiagnostic("invalid_event_envelope","Invalid event_id, event_type, or timestamp.",fields);
async function rejectSnapshot(changes,status=400,diagnostic,options){
 const before=snapshotState(),writes=snapshotWrites.length,warnings=snapshotWarnings.length;
 const response=await sendSnapshot(changes,options);
 assert.equal(response.status,status);
 assert.deepEqual(snapshotState(),before,"Rejected telemetry cannot change stored observations or liveness");
 assert.equal(snapshotWrites.length,writes,"Rejection cannot write snapshot/liveness state");
 const body=await response.json();
 if(diagnostic){
  const expected=Array.isArray(diagnostic)?{message:"Router telemetry snapshot rejected",code:"invalid_router_snapshot_metadata",error:"router_snapshot contains invalid metadata.",fields:diagnostic}:diagnostic;
  assert.deepEqual(body,{success:false,error:expected.error,error_code:expected.code,invalid_fields:expected.fields});
  assert.equal(snapshotWarnings.length,warnings+1);
  assert.deepEqual(snapshotWarnings.at(-1),{message:expected.message,details:{routerId:7,code:expected.code,fields:expected.fields}});
 }else assert.equal(snapshotWarnings.length,warnings,"Auth, method, media, size and rate failures do not emit payload warnings");
 return body;
}
try{
 // A missing RouterOS callback value previously left an empty numeric literal.
 // Exercise that exact bad-body shape and the corrected typed traffic through
 // the real authenticated handler and isolated SQLite, without weakening 400s.
 const traffic={event_id:"traffic-fixture-typed",event_type:"traffic_sample",interface_name:"aggregate",rx_bps:123456,tx_bps:654321};
 const oldTraffic=JSON.stringify({...snapshotBase,...traffic,rx_bps:0}).replace('"rx_bps":0','"rx_bps":');
 await rejectSnapshot({},400,payloadDiagnostic("invalid_request_json","Invalid JSON."),{raw:oldTraffic});
 assert.deepEqual(await (await sendSnapshot(traffic,{token:agentToken})).json(),{success:true,accepted:true});
 const trafficRow=snapshotDb.prepare("SELECT interface_name,rx_bps,tx_bps FROM network_traffic_samples WHERE router_id=7 AND event_id=?").get(traffic.event_id);
 assert.deepEqual({...trafficRow},{interface_name:"aggregate",rx_bps:123456,tx_bps:654321});
 assert.deepEqual(await (await sendSnapshot(traffic,{token:agentToken})).json(),{success:true,duplicate:true},"A repeated traffic receipt cannot create another measurement");
 assert.equal((await sendSnapshot({...traffic,event_id:"traffic-fixture-zero",rx_bps:0,tx_bps:0})).status,200,"An actually measured zero pair remains valid");
 for(const rates of [{rx_bps:-1},{tx_bps:1000000000001},{rx_bps:undefined}])await rejectSnapshot({...traffic,...rates},400);
 for(const identity of ["Oracle-CHR","Oracle-CHR [Jupiter]","Oracle-CHR | Jupiter",'Oracle-CHR "Jupiter"',"জুপিটার-CHR 🌐",String.raw`CHR \\ path; <label> 'quoted'`]){
  assert.equal((await sendSnapshot({identity})).status,200);
  assert.equal(snapshotDb.prepare("SELECT identity FROM network_router_telemetry WHERE router_id=7").get().identity,identity,"Display metadata is preserved as bound text");
 }
 for(const [field,limit] of [["identity",64],["board_name",80],["routeros_version",40],["uptime",80]]){
  for(const value of ["x".repeat(limit),"ক".repeat(limit),"🌐".repeat(limit/2)]){
   assert.equal((await sendSnapshot({[field]:value})).status,200);
   assert.equal(snapshotDb.prepare("SELECT "+field+" AS value FROM network_router_telemetry WHERE router_id=7").get().value,value);
  }
  await rejectSnapshot({[field]:"x".repeat(limit+1)},400,[field]);
  for(const value of [42,false,{},[],"prefix\u0000suffix","prefix\u001fsuffix","prefix\u007fsuffix","prefix\u0085suffix","\r\nleading","trailing\t","line\u2028separator","line\u2029separator","unpaired\ud800","unpaired\udfff"]){
   await rejectSnapshot({[field]:value},400,[field]);
  }
 }
 assert.equal((await sendSnapshot({identity:undefined,board_name:null,routeros_version:"",uptime:" "})).status,200,"Absent optional metadata remains compatible");
 for(const [field,values] of [["cpu_load",[-1,101,"NaN"]],["free_memory",[-1,0.5,"800MiB",Number.MAX_SAFE_INTEGER+1]],["total_memory",[-1,0.5,"NaN",Number.MAX_SAFE_INTEGER+1]]]){
  for(const value of values){
   const fields=[field];
   if(field==="free_memory"&&Number(value)>snapshotBase.total_memory)fields.push("total_memory");
   if(field==="total_memory"&&snapshotBase.free_memory>Number(value))fields.unshift("free_memory");
   await rejectSnapshot({[field]:value},400,fields);
  }
 }
 await rejectSnapshot({free_memory:1024000001},400,["free_memory","total_memory"]);
 assert.equal((await sendSnapshot({cpu_load:0,free_memory:0,total_memory:0})).status,200,"Measured zero remains valid");
 assert.equal((await sendSnapshot({free_memory:"800000000",total_memory:"1024000000"})).status,200,"Existing numeric string compatibility is retained");
 for(const timestamp of ["not-a-date",123456,new Date(Date.now()-360000).toISOString(),new Date(Date.now()+360000).toISOString()])await rejectSnapshot({timestamp},400,envelopeDiagnostic(["timestamp"]));
 await rejectSnapshot({event_id:"bad event id"},400,envelopeDiagnostic(["event_id"]));
 const privateEnvelopeValue="envelope-value-never-logged";
 await rejectSnapshot({event_type:privateEnvelopeValue},400,envelopeDiagnostic(["event_type"]));
 await rejectSnapshot({event_id:null,event_type:null,timestamp:null},400,envelopeDiagnostic(["event_id","event_type","timestamp"]));
 for(const raw of ["null","[]",'"scalar"'])await rejectSnapshot({},400,envelopeDiagnostic(["event_id","event_type","timestamp"]),{raw});
 // Actual RouterOS probe output for unquoted event_id/event_type/cpu_load keys.
 // Valid JSON can still lack the event envelope and fail before metadata checks.
 await rejectSnapshot({},400,envelopeDiagnostic(["event_id","event_type","timestamp"]),{raw:"[false,false,false]"});
 // Keep all otherwise valid CHR resource values and timestamp: absent envelope
 // keys alone must reproduce the earlier rejection without storing a snapshot.
 await rejectSnapshot({event_id:undefined,event_type:undefined},400,envelopeDiagnostic(["event_id","event_type"]));
 const warningsBeforeQuotedFixture=snapshotWarnings.length;
 assert.deepEqual(await (await sendSnapshot()).json(),{success:true,accepted:true},"The correctly keyed scalar snapshot remains accepted");
 assert.equal(snapshotWarnings.length,warningsBeforeQuotedFixture);
 const scalarSnapshot=snapshotDb.prepare("SELECT * FROM network_router_telemetry WHERE router_id=7").get();
 for(const field of ["event_id","identity","board_name","routeros_version","uptime","cpu_load","free_memory","total_memory"])assert.equal(scalarSnapshot[field],snapshotBase[field]);
 await rejectSnapshot({},401,undefined,{token:null});
 await rejectSnapshot({},401,undefined,{token:"e".repeat(64)});
 await rejectSnapshot({},401,undefined,{token:agentToken,id:8});
 snapshotDb.exec("UPDATE network_ingest_routers SET is_active=0 WHERE id=7");
 await rejectSnapshot({},401);
 snapshotDb.exec("UPDATE network_ingest_routers SET is_active=1 WHERE id=7");
 assert.equal((await sendSnapshot({}, {token:agentToken})).status,200,"Correct inventory-to-telemetry linkage remains accepted");
 await rejectSnapshot({},405,undefined,{method:"GET"});
 await rejectSnapshot({},415,undefined,{headers:{"Content-Type":"text/plain"}});
 const privateBodyValue="body-value-never-logged",privateReadError="read-error-never-logged";
 await rejectSnapshot({},400,payloadDiagnostic("invalid_request_json","Invalid JSON."),{raw:"{"+privateBodyValue+agentToken});
 await rejectSnapshot({},400,payloadDiagnostic("invalid_request_utf8","Request body must be valid UTF-8."),{raw:new Uint8Array([...encoder.encode(privateBodyValue),0xff])});
 await rejectSnapshot({},400,payloadDiagnostic("missing_request_body","Request body is required."),{raw:null});
 await rejectSnapshot({},400,payloadDiagnostic("empty_request_body","Invalid JSON."),{raw:""});
 const unreadable=new ReadableStream({start(controller){controller.error(new Error(privateReadError+telemetryToken));}});
 await rejectSnapshot({},400,payloadDiagnostic("request_body_read_failed","Unable to read request body."),{raw:unreadable});
 await rejectSnapshot({},413,undefined,{headers:{"Content-Length":"8193"}});
 await rejectSnapshot({padding:"x".repeat(8192)},413);
 const warningsBeforeHeartbeat=snapshotWarnings.length;
 assert.equal((await sendSnapshot({event_id:"hb-diagnostics-fixture",event_type:"heartbeat"})).status,200,"Valid heartbeats retain their existing successful path");
 storageBytes=undefined;
 try {
   const now=new Date().toISOString();
   assert.equal((await sendSnapshot({event_id:"hb-ipam-unmeasured",event_type:"heartbeat",timestamp:now,ipam:{timestamp:now}})).status,503);
   assert.equal((await sendSnapshot({event_id:"ipam-unmeasured",event_type:"ipam",timestamp:now},{ipamOnly:true})).status,503);
 } finally { storageBytes=398_999_999; }
 assert.equal(snapshotWarnings.length,warningsBeforeHeartbeat);
 const before=snapshotState(),writes=snapshotWrites.length;
 snapshotsEnabled=false;
 assert.deepEqual(await (await sendSnapshot()).json(),{success:true,accepted:false,paused:true});
 assert.deepEqual(snapshotState(),before);assert.equal(snapshotWrites.length,writes,"A paused collector cannot publish a snapshot");
 snapshotsEnabled=true;
 const sensitive="metadata-value-never-logged";
 await rejectSnapshot({identity:sensitive+"\u0000",cpu_load:101},400,["identity","cpu_load"]);
 snapshotDb.exec("UPDATE network_ingest_rate_limits SET request_count=180,window_started_at=unixepoch() WHERE router_id=7");
 await rejectSnapshot({},429,undefined,{raw:"{"+privateBodyValue});
 const diagnostics=JSON.stringify(snapshotWarnings);
 for(const value of [sensitive,privateEnvelopeValue,privateBodyValue,privateReadError,telemetryToken,agentToken,"Oracle-CHR","CHR "]){assert.ok(!diagnostics.includes(value),"Diagnostics contain fixed field names, never payload values, read errors or credentials");}
}finally{snapshotDb.close();}
console.log("PASS: real RouterOS snapshot ingest accepts bounded printable metadata; fixed body/UTF-8/JSON/envelope diagnostics omit values and credentials; auth/linkage/method/size/rate gates, numeric checks, successful heartbeat and collection pause remain enforced");
console.log("PASS: real traffic ingest rejects the former empty numeric JSON literal with400, accepts authenticated typed rates and measured zeros with200, preserves numeric storage and deduplicates retries");

// Execute the actual ERP inventory lifecycle handler against isolated SQLite.
// The historical archive action remains protected; the explicit inactive action
// preserves all saved configuration while turning off the existing activity gate.
const lifecycleStart=workerSource.indexOf('if(op==="archive"||op==="restore"||op==="deactivate"||op==="activate")');
const lifecycleEnd=workerSource.indexOf('if(op!=="save-test")',lifecycleStart);
assert.ok(lifecycleStart>=0&&lifecycleEnd>lifecycleStart);
const lifecycleDb=new DatabaseSync(":memory:");
lifecycleDb.exec(`
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
 INSERT INTO reseller_wallet_installation VALUES(1,'fixture-tenant');
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,branch_id INTEGER,pop_id INTEGER,is_active INTEGER,updated_at TEXT,connection_config_at TEXT, password_ciphertext TEXT);
 INSERT INTO erp_mikrotik_routers VALUES(1,'fixture-router',10,20,1,NULL,NULL,'fixture-ciphertext'),(2,'foreign-router',10,20,1,NULL,NULL,'other-ciphertext');
 CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT,endpoints_json TEXT);
 INSERT INTO mikrotik_managed_routers VALUES(1,'fixture-tenant','["snmp","api","api_ssl","direct_rest","tunnel_rest","outbound_agent","vpn"]'),(2,'foreign-tenant','[]');
 CREATE TABLE packages(mikrotik_router_id INTEGER);
 CREATE TABLE customer_network_devices(router_id INTEGER,status TEXT);
 CREATE TABLE network_ingest_routers(id INTEGER,mikrotik_router_id INTEGER,is_active INTEGER);
 CREATE TABLE settings(key TEXT,value TEXT);
 CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER,token_hash TEXT);
 CREATE TABLE mikrotik_ppp_profiles(router_id INTEGER,profile_name TEXT);
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 INSERT INTO packages VALUES(1);
 INSERT INTO customer_network_devices VALUES(1,'active');
 INSERT INTO network_ingest_routers VALUES(5,1,1);
 INSERT INTO settings VALUES('network.mikrotik.collection.inventory.1','{"monitoring":true,"discovery":false,"ping":true,"graph":true}');
 INSERT INTO mikrotik_router_agent_tokens VALUES(1,'fixture-agent-token-hash');
 INSERT INTO mikrotik_ppp_profiles VALUES(1,'fixture-profile');
`);
const lifecycleStorage={
 prepare(sql){return {bind(...args){const stmt=lifecycleDb.prepare(sql);return{
  async first(){return stmt.get(...args)??null;},execute(){return {meta:{changes:Number(stmt.run(...args).changes)}}}
 };}};},
 async batch(stmts){lifecycleDb.exec("BEGIN");try{const result=stmts.map(s=>s.execute());lifecycleDb.exec("COMMIT");return result;}catch(e){lifecycleDb.exec("ROLLBACK");throw e;}}
};
const actualLifecycle=new Function("networkIsAdmin","hasPermission","isSameOrigin","tenantForWorkspace","networkBranchPopAllowed","routerConfigStamp",
 stripTypeScriptTypes("async function lifecycle(request,env,session,form,op){const db=env.DB;"+workerSource.slice(lifecycleStart,lifecycleEnd)+"}")+"\nreturn lifecycle;"
)(
 s=>s.role==="admin",s=>s.manage===true,()=>true,async e=>e.tenant,async(_db,s,branch,pop)=>s.branch===branch&&s.pop===pop,async()=>({update:",connection_config_at=datetime('now')",args:[]})
);
const actor={role:"admin",staffId:5,manage:true,branch:10,pop:20};
const lifecycle=(op,id=1,s=actor,tenant="fixture-tenant")=>actualLifecycle({}, {DB:lifecycleStorage,tenant},s,new Map([["id",id]]),op);
const preservedConfig=()=>JSON.stringify([
 ...["mikrotik_managed_routers","packages","customer_network_devices","network_ingest_routers","settings","mikrotik_router_agent_tokens","mikrotik_ppp_profiles"].map(table=>lifecycleDb.prepare("SELECT * FROM "+table).all()),
 lifecycleDb.prepare("SELECT password_ciphertext FROM erp_mikrotik_routers ORDER BY id").all()
]);
const lifecycleState=()=>lifecycleDb.prepare("SELECT is_active FROM erp_mikrotik_routers WHERE id=1").get().is_active;
const preservedBefore=preservedConfig();
assert.equal((await lifecycle("archive")).status,409,"legacy archive still protects referenced routers");
assert.equal((await lifecycle("deactivate",1,{...actor,role:"staff"})).status,403);
assert.equal((await lifecycle("deactivate",1,{...actor,manage:false})).status,403);
assert.equal((await lifecycle("deactivate",1,{...actor,pop:99})).status,403);
assert.equal((await lifecycle("deactivate",2)).status,404,"foreign managed router is never mutated");
assert.equal((await lifecycle("deactivate",1,actor,"wrong-tenant")).status,404);
assert.equal(lifecycleState(),1);
assert.equal((await lifecycle("deactivate")).status,200);
assert.equal(lifecycleState(),0);
assert.equal(preservedConfig(),preservedBefore);
assert.equal(lifecycleDb.prepare("SELECT action FROM erp_audit_logs").get().action,"mikrotik.router.deactivated");
assert.equal((await (await lifecycle("deactivate")).json()).unchanged,true);
assert.equal(lifecycleDb.prepare("SELECT count(*) n FROM erp_audit_logs").get().n,1);
lifecycleDb.exec("CREATE TRIGGER fixture_fail_audit BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(ABORT,'fixture audit unavailable'); END");
await assert.rejects(lifecycle("activate"),/fixture audit unavailable/);
assert.equal(lifecycleState(),0,"audit failure rolls back state atomically");
lifecycleDb.exec("DROP TRIGGER fixture_fail_audit");
assert.equal((await lifecycle("activate")).status,200);
assert.equal(lifecycleState(),1);
assert.equal(preservedConfig(),preservedBefore);
assert.equal(lifecycleDb.prepare("SELECT action FROM erp_audit_logs ORDER BY rowid DESC LIMIT 1").get().action,"mikrotik.router.activated");
lifecycleDb.close();
console.log("PASS real router lifecycle: RBAC/tenant boundary, protected legacy archive, inactive/reactivation, idempotent audit, rollback, all saved settings/credentials/history preserved");
