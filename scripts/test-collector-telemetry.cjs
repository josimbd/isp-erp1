const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

const source = fs.readFileSync("app/lib/collector-telemetry.server.ts", "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const mod = { exports: {} };
new Function("module", "exports", "require", compiled)(mod, mod.exports, name => {
  assert.equal(name, "./installation-identity.server");
  return { installationTenant: env => env.testTenant };
});

const env = {
  testTenant: "tenant-a",
  COLLECTOR_TELEMETRY_MODE: "receiver-v1",
  COLLECTOR_TELEMETRY_TENANT: "tenant-a",
  COLLECTOR_TELEMETRY_ORIGIN: "https://collector.example.test",
  COLLECTOR_TELEMETRY_WRITE_TOKEN: "w".repeat(40),
  COLLECTOR_TELEMETRY_READ_TOKEN: "r".repeat(40),
};
const { readCollectorTelemetry, storeRouterTelemetry } = mod.exports;
const realFetch = global.fetch;

(async () => {
  const requests = [];
  global.fetch = async (url, options) => {
    requests.push({ url, options });
    const headers = new Headers(options.headers);
    assert.equal(url.origin, "https://collector.example.test");
    assert.equal(url.pathname, "/telemetry");
    assert.equal(options.redirect, "error");
    assert.equal(headers.get("Authorization"), "Bearer " + (options.method === "POST"
      ? env.COLLECTOR_TELEMETRY_WRITE_TOKEN : env.COLLECTOR_TELEMETRY_READ_TOKEN));
    if (options.method === "POST") {
      assert.deepEqual(JSON.parse(options.body), {
        family: "ping", source: "router:5", event_id: "event-01", payload: { latency_ms: 4 },
      });
      return Response.json({ ack: true, event_id: "event-01", duplicate: false });
    }
    assert.equal(url.searchParams.get("family"), "ping");
    assert.equal(url.searchParams.get("format"), "csv");
    return new Response("source\r\nrouter:5\r\n", { headers: { "Content-Type": "text/csv" } });
  };

  assert.equal((await storeRouterTelemetry(env, "ping", 5, "event-01", { latency_ms: 4 })).meta.changes, 1);
  const query = new URLSearchParams("telemetry=ping&format=csv");
  const result = await readCollectorTelemetry(env, query);
  assert.equal(result.headers.get("Cache-Control"), "private, no-store");
  assert.equal(result.headers.get("Content-Disposition"), 'attachment; filename="collector-ping.csv"');
  assert.equal(await result.text(), "source\r\nrouter:5\r\n");

  assert.equal((await readCollectorTelemetry({ ...env, testTenant: "tenant-b" }, query)).status, 503);
  assert.equal((await readCollectorTelemetry(env, new URLSearchParams("telemetry=ping&limit=501"))).status, 400);
  await assert.rejects(storeRouterTelemetry({ ...env, COLLECTOR_TELEMETRY_ORIGIN: "http://collector.example.test" },
    "ping", 5, "event-01", { latency_ms: 4 }));
  assert.equal(requests.length, 2);

  global.fetch = async () => Response.json({ ack: true, event_id: "different", duplicate: false });
  await assert.rejects(storeRouterTelemetry(env, "ping", 5, "event-01", {}), /receipt mismatch/);
  assert.equal((await readCollectorTelemetry(env, query)).status, 503);
  global.fetch = async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer " + env.COLLECTOR_TELEMETRY_READ_TOKEN);
    if (url.pathname === "/pppoe-usage") {
      assert.deepEqual(Object.fromEntries(url.searchParams), {customer:"11",days:"7"});
      return Response.json({rows:[{date:"2026-12-11",upload_bytes:5,download_bytes:10,total_bytes:15}]});
    }
    assert.equal(url.searchParams.get("family"),"switch");
    assert.equal(url.searchParams.get("source"),"device:11");
    return Response.json({family:"switch",rows:[]});
  };
  const totals = await mod.exports.readCollectorUsage(env,11,7);
  assert.equal(totals[0].total_bytes,15);
  const switchReply = await readCollectorTelemetry(env,new URLSearchParams("telemetry=switch&format=json&download=1"),"device:11");
  assert.equal(switchReply.headers.get("Content-Disposition"),'attachment; filename="collector-switch.json"');
  assert.deepEqual(await switchReply.json(),{family:"switch",rows:[]});

  const standbyEnv = {
    ...env,
    COLLECTOR_TELEMETRY_STANDBY_ORIGIN: "https://standby.example.test",
    COLLECTOR_TELEMETRY_STANDBY_READ_TOKEN: "s".repeat(40),
  };
  let primaryFailure = "timeout";
  const historyOrigins = [];
  global.fetch = async (url, options) => {
    historyOrigins.push(url.hostname);
    const primary = url.origin === env.COLLECTOR_TELEMETRY_ORIGIN;
    assert.equal(options.redirect, "error");
    assert.equal(new Headers(options.headers).get("Authorization"), "Bearer " +
      (primary ? env.COLLECTOR_TELEMETRY_READ_TOKEN : standbyEnv.COLLECTOR_TELEMETRY_STANDBY_READ_TOKEN));
    if (primary && primaryFailure === "timeout") throw new Error("unreachable");
    if (primary && primaryFailure) return new Response(null, {status: primaryFailure});
    return new Response(primary ? "primary" : "standby", {headers: {"Content-Type": "text/csv"}});
  };
  assert.equal(await (await readCollectorTelemetry(standbyEnv, query)).text(), "standby");
  primaryFailure = 503;
  assert.equal(await (await readCollectorTelemetry(standbyEnv, query)).text(), "standby");
  primaryFailure = 403;
  assert.equal((await readCollectorTelemetry(standbyEnv, query)).status, 503);
  primaryFailure = null;
  assert.equal(await (await readCollectorTelemetry(standbyEnv, query)).text(), "primary");
  assert.deepEqual(historyOrigins, [
    "collector.example.test", "standby.example.test",
    "collector.example.test", "standby.example.test",
    "collector.example.test", "collector.example.test",
  ]);

  const attempts = historyOrigins.length;
  assert.equal((await readCollectorTelemetry({
    ...standbyEnv,
    COLLECTOR_TELEMETRY_STANDBY_READ_TOKEN: env.COLLECTOR_TELEMETRY_WRITE_TOKEN,
  }, query)).status, 503);
  assert.equal(historyOrigins.length, attempts, "standby may never receive the write credential");

  let selected = "";
  const pair = {id:"pop-a",primary:"https://primary-pair.example.test",standby:"https://standby-pair.example.test",
    readToken:"a".repeat(40),writeToken:"b".repeat(40),standbyReadToken:"c".repeat(40)};
  const pairEnv = {...env, COLLECTOR_TELEMETRY_RECEIVER_PAIRS: JSON.stringify([pair]), DB: {
    prepare(sql) {
      return {bind(key, value) {
        assert.equal(key, "collector.telemetry.receiver-pair.tenant-a");
        return {first: async () => ({value:selected}), run: async () => {
          assert.match(sql, /INSERT INTO settings/);
          selected = value;
        }};
      }};
    },
  }};
  const pairRequest = id => new Request("https://erp.example.test/api/collector/hosts?origins=receiver", {
    method:"POST",body:new URLSearchParams({pair:id}),
  });
  assert.equal((await mod.exports.collectorReceiverPairs(pairEnv, pairRequest("https://untrusted.example"))).status, 400);
  const configured = await mod.exports.collectorReceiverPairs(pairEnv, pairRequest(pair.id));
  assert.deepEqual(await configured.json(), {
    pairs:[{id:pair.id,primary:pair.primary,standby:pair.standby}],selected:pair.id,
  });
  global.fetch = async (url, options) => {
    const auth = new Headers(options.headers).get("Authorization");
    if (url.origin === pair.primary) {
      assert.equal(auth, "Bearer " + pair.readToken);
      return new Response(null, {status:503});
    }
    assert.equal(url.origin, pair.standby);
    assert.equal(auth, "Bearer " + pair.standbyReadToken);
    return new Response("selected standby", {headers:{"Content-Type":"text/csv"}});
  };
  assert.equal(await (await readCollectorTelemetry(pairEnv, query)).text(), "selected standby");

  const writeEnv = {...standbyEnv,COLLECTOR_TELEMETRY_STANDBY_WRITE_TOKEN:"t".repeat(40)};
  const writeOrigins = [];
  let ingestStatus = 503;
  global.fetch = async (url, options) => {
    const isPrimary = url.origin === env.COLLECTOR_TELEMETRY_ORIGIN;
    writeOrigins.push(url.hostname);
    assert.equal(new Headers(options.headers).get("Authorization"), "Bearer " +
      (isPrimary ? env.COLLECTOR_TELEMETRY_WRITE_TOKEN : writeEnv.COLLECTOR_TELEMETRY_STANDBY_WRITE_TOKEN));
    assert.equal(JSON.parse(options.body).event_id, "replay-1");
    if (isPrimary && ingestStatus !== 200) return new Response(null,{status:ingestStatus});
    return Response.json({ack:true,event_id:"replay-1",duplicate:false});
  };
  await storeRouterTelemetry(writeEnv,"ping",5,"replay-1",{});
  ingestStatus = 409;
  await assert.rejects(storeRouterTelemetry(writeEnv,"ping",5,"replay-1",{}), /ID conflict/);
  ingestStatus = 200;
  await storeRouterTelemetry(writeEnv,"ping",5,"replay-1",{});
  assert.deepEqual(writeOrigins, ["collector.example.test","standby.example.test","collector.example.test","collector.example.test"]);

  const monthlySource = fs.readFileSync("workers/lib/btrc-dis-monthly.ts", "utf8");
  const monthlyCompiled = ts.transpileModule(monthlySource, {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS},
  }).outputText;
  const monthlyModule = { exports: {} };
  new Function("module", "exports", "require", monthlyCompiled)(monthlyModule, monthlyModule.exports, name => {
    if(name==="../../app/lib/btrc-client-eligibility"){
      const source=fs.readFileSync("app/lib/btrc-client-eligibility.ts","utf8");
      const compiled=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
      const helpers={exports:{}};
      const helperSource=ts.transpileModule(fs.readFileSync("app/lib/customer-release-fields.ts","utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
      new Function("module","exports",helperSource)(helpers,helpers.exports);
      const result={exports:{}};new Function("module","exports","require",compiled)(result,result.exports,name=>{assert.equal(name,"./customer-release-fields");return helpers.exports;});return result.exports;
    }
    assert.equal(name, "../../app/lib/collector-telemetry.server");
    return mod.exports;
  });
  const {generateMonthlyBtrcDisReport} = monthlyModule.exports;
  const archived = [];
  let fiscalSchema=false;
  global.fetch = async (url, options) => {
    if (options.method === "POST") {
      const event = JSON.parse(options.body);
      assert.equal(event.family,"btrc");
      assert.equal(event.source,"dis-monthly");
      archived.push(event);
      return Response.json({ack:true,event_id:event.event_id,duplicate:false});
    }
    if(url.pathname==="/dis-participants"){
      assert.equal(url.searchParams.get("after"),"0");
      assert.equal(url.searchParams.get("start"),fiscalSchema?"2026-11-30T18:00:00.000Z":"2026-10-31T18:00:00.000Z");
      return Response.json({rows:[{customer_id:1,session_count:2}]});
    }
    assert.equal(url.searchParams.get("source"), "dis-monthly");
    const month = url.searchParams.get("event_id");
    return Response.json({rows:archived.filter(event => event.event_id === month)});
  };
  const reportDb = {prepare(sql) {
    if(sql.startsWith("SELECT report_month")) return {bind(){return {all:async()=>({results:[]})};}};
    if(sql==="SELECT count(*) AS n FROM pragma_table_info('invoices') WHERE name IN ('net_amount','net_tariff_verified')")return {all:async()=>({results:[{n:fiscalSchema?2:0}]})};
    if(sql==="SELECT count(*) AS n FROM pragma_table_info('invoices') WHERE name IN ('billing_period','amount','net_amount','vat_amount','vat_rate','net_tariff_verified','archived_at','status')")return {all:async()=>({results:[{n:fiscalSchema?8:0}]})};
    assert.match(sql,/JOIN json_each/);
    assert.doesNotMatch(sql,/network_pppoe_sessions/);
    if(fiscalSchema)assert.match(sql,/COUNT\(\*\) FROM invoices/);else assert.match(sql,/NULL AS verified_gross_price/);
    return {bind(...args) {
      assert.equal(args.length,fiscalSchema?6:2);
      return {all:async()=>({results:[{client_username:"subscriber-1",session_count:2,...(fiscalSchema?{selling_price_bdt_excluding_vat:50,verified_gross_price:55}:{})}]})};}};
  }};
  assert.equal((await generateMonthlyBtrcDisReport(reportDb,"2026-11",env)).created,true);
  assert.equal(archived[0].payload.rows[0].client_username,"subscriber-1");
  assert.equal((await generateMonthlyBtrcDisReport(reportDb,"2026-11",env)).reason,"already_exists");
  assert.equal(archived.length,1);
  assert.equal(archived[0].payload.rows[0].price_snapshot_source,undefined);
  fiscalSchema=true;
  assert.equal((await generateMonthlyBtrcDisReport(reportDb,"2026-12",env)).created,true);
  assert.equal(archived[1].payload.rows[0].selling_price_bdt_including_vat,55);
  assert.equal(archived[1].payload.rows[0].price_snapshot_source,"certified_invoice_vat_v1");
  assert.equal(archived.length,2);
  const delivered = [];
  const alert = {id:3,rule_id:9,device_id:4,severity:"critical",message:"temperature",detected_at:"2026-12-11T12:00:00Z"};
  let claimed = false;
  global.fetch = async (url, options) => {
    const body=JSON.parse(options.body);
    if(url.hostname==="collector.example.test"){
      assert.equal(url.pathname,"/nms-webhook-delivery");
      assert.equal(options.headers.Authorization,"Bearer "+env.COLLECTOR_TELEMETRY_WRITE_TOKEN);
      if(body.op==="list") return Response.json({rows:claimed?[]:[alert]});
      if(body.op==="claim"){assert.equal(claimed,false);claimed=true;return Response.json({changed:true});}
      assert.equal(body.op,"finish");
      assert.equal(body.state,"unknown");
      return Response.json({changed:true});
    }
    assert.equal(url.hostname,"hooks.example.org");
    assert.equal(options.redirect,"error");
    assert.equal(options.headers.Authorization,undefined);
    assert.equal(claimed,true);
    delivered.push(body);
    throw Error("Simulated transport timeout");
  };
  const deliveryEnv={...env,DB:{prepare(sql){
    assert.match(sql,/nms_alert_rules/);
    return {bind(device,rule){assert.equal(device,4);assert.equal(rule,9);return {
      first:async()=>({webhook_url:"https://hooks.example.org/alerts"}),
    };}};
  }}};
  await mod.exports.deliverReceiverNmsAlerts(deliveryEnv);
  await mod.exports.deliverReceiverNmsAlerts(deliveryEnv);
  assert.equal(delivered.length,1);
  const {DatabaseSync}=require("node:sqlite");
  const topologyDb=new DatabaseSync(":memory:");
  try{
    topologyDb.exec(`
      CREATE TABLE nms_olt_onus(id INTEGER,olt_device_id INTEGER,pon_port_key TEXT,onu_key TEXT);
      CREATE TABLE nms_onu_paths(onu_id INTEGER,leaf_splitter_id INTEGER);
      CREATE TABLE nms_splitters(id INTEGER,parent_splitter_id INTEGER);
      INSERT INTO nms_olt_onus VALUES(1,4,'1','a'),(2,4,'1','b'),(3,9,'3','c');
      INSERT INTO nms_splitters VALUES(10,20),(11,20),(20,NULL);
      INSERT INTO nms_onu_paths VALUES(1,10),(2,10),(3,11);
    `);
    const source=fs.readFileSync("app/routes/api.nms.ingest.tsx","utf8");
    const topology=source.match(/const topology=await env.DB.prepare\(`([\s\S]+?)`\)\.bind\(deviceId,deviceId\)/)?.[1];
    assert.ok(topology,"ERP topology query must remain executable");
    const rows=topologyDb.prepare(topology).all(4,4);
    assert.deepEqual(rows.map(row=>[row.group_id,row.pon,row.onu]),[[10,"1","a"],[10,"1","b"]]);
  }finally{topologyDb.close();}
  console.log("PASS collector telemetry tenant pinning, distinct credentials, receipt validation and streamed CSV");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => { global.fetch = realFetch; });
