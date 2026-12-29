// Regression coverage for saved ping target address normalization and metadata reporting.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {stripTypeScriptTypes} from "node:module";
import {runInNewContext} from "node:vm";
import {normalizePingTargetAddress} from "../app/lib/network-ping-target-address.ts";

const normalize=normalizePingTargetAddress;
assert.equal(normalize(" EXAMPLE.COM "),"example.com");
assert.equal(normalize("198.51.100.42"),"198.51.100.42");
assert.equal(normalize("2001:0DB8:0000:0000:0000:0000:0000:0001"),"2001:db8::1");
assert.equal(normalize("::ffff:192.0.2.1"),"::ffff:c000:201");
for(const invalid of ["","https://example.com","not a host","example-.com","256.1.1.1","2001:db8:::1","2001:db8::1/64","fe80::1%ether1","[2001:db8::1]"]){
  assert.equal(normalize(invalid),null,`must reject ${invalid}`);
}

// The URL parser alone accepts bracket escapes and strips embedded control characters.
for(const [input,expected] of [[" ::1 ","::1"],["::","::"],["2001:DB8::A","2001:db8::a"]]){
  assert.equal(normalize(input),expected);
}
for(const invalid of ["2001:db8::1]/foo","2001:db8::1]#frag","2001:db8::1]?q=1","2001:db8::1]:80/foo","2001:db8::1\t:2","2001:db8::1\n:2","2001:db8::1\r:2","2001:db8::1]\\foo","2001:db8::1]@example.com/path","2001:db8::1:xyz"]){
  assert.equal(normalize(invalid),null,`must reject nonliteral IPv6 input ${JSON.stringify(invalid)}`);
}

const route=readFileSync(new URL("../workers/app.ts",import.meta.url),"utf8");
const page=readFileSync(new URL("../app/routes/network.packet-loss.tsx",import.meta.url),"utf8");
assert.ok(route.includes("import { normalizePingTargetAddress } from \"../app/lib/network-ping-target-address\""));
assert.ok(route.includes("const address=normalizePingTargetAddress(body?.address)"));
assert.ok(route.includes("Valid domain, IPv4, or IPv6 address"));
assert.ok(route.includes("wan_interfaces:Number(coverage?.wan_interfaces||0)"));
assert.ok(page.includes("const normalized=normalizePingTargetAddress(address);return normalized&&(normalized.includes(\":\")"));
assert.ok(page.includes("Domain, IPv4, or IPv6 address"));
assert.ok(page.includes('sample.wan_interface||t("Not recorded")'));
assert.ok(page.includes('editingSiteId!==null?t("Edit Ping Site"):t("Add Ping Site")'));
assert.ok(page.includes('editingSiteId!==null?t("Save Changes"):t("Save Site")'));
assert.ok(page.includes('p.wan_interface||t("Not Recorded")'));
assert.ok(page.includes('p.wan_interface||"Not Recorded"'), "Keep CSV fallback in English");
assert.ok(page.includes("\"WAN interface\""));
// Failed saves must never look like a successful, router-synced target.
assert.ok(page.includes('[siteSaveError,setSiteSaveError]=useState(false)'));
assert.ok(page.includes('setSiteSaveError(true);setSiteMessage(e.message||"Save failed")'));
assert.ok(page.includes('role={siteSaveError?"alert":"status"}'));
assert.ok(page.includes('color:siteSaveError?"#b91c1c":"#14532d"'));
assert.ok(page.includes('Router sync is pending until acknowledged'));
// A successful POST/PATCH does not prove that the updated list can be read.
// Keep successful feedback visible only after the GET confirmation succeeds;
// if GET fails, retain its error and retry instruction instead of a false toast.
assert.ok(page.includes('setSavedSites(data.targets);if(!siteMutationFailed.current){setSiteSaveError(false);setSiteMessage("");}return true;'));
assert.ok(page.includes('setSiteMessage(error instanceof Error?error.message:"Unable to load saved sites");}return false;'));
const saveStart=page.indexOf("const addSite=async()=>");
const saveEnd=page.indexOf("// Recent built-in ping samples", saveStart);
const saveHandler=page.slice(saveStart,saveEnd);
assert.ok(saveHandler.includes("const reloaded=await loadSites();"));
assert.ok(saveHandler.includes('if(reloaded)setSiteMessage(isEdit?"Site updated.'));
assert.ok(saveHandler.indexOf("const reloaded=await loadSites();") < saveHandler.indexOf("if(reloaded)setSiteMessage("), "Show save confirmation only after successful list reload");

// Exercise the actual saved-site GET function with deliberately reversed responses.
{
  const begin=page.indexOf(" const loadSites=");
  const end=page.indexOf("\n useEffect(()=>{loadSites()",begin);
  assert.ok(begin>=0&&end>begin,"Saved-site loader must be extracted from actual page");
  assert.ok(page.includes("siteAppliedRevision.current=++siteLoadRevision.current;clearInterval(timer);"),"Cleanup invalidates outstanding reads");
  const queued=[],siteLoadRevision={current:0},siteAppliedRevision={current:0},siteMutationFailed={current:false};
  let sites=[],error=false,message="";
  const load=runInNewContext(stripTypeScriptTypes(page.slice(begin,end))+"\nloadSites;",{
    fetch:()=>new Promise(resolve=>queued.push(resolve)),siteLoadRevision,siteAppliedRevision,siteMutationFailed,
    setSavedSites:value=>{sites=value;},setSiteSaveError:value=>{error=value;},
    setSiteMessage:value=>{message=value;}
  });
  const success=targets=>({ok:true,json:async()=>({success:true,targets})});
  const failure=()=>({ok:false,json:async()=>({success:false,error:"Fixture unavailable"})});
  let older=load(),newer=load();
  queued[1](success([{id:2,sync_status:"pending"}]));
  assert.equal(await newer,true);
  queued[0](success([]));
  assert.equal(await older,false);
  assert.equal(sites[0].sync_status,"pending","Older poll must not erase newly saved target");
  older=load();newer=load();
  queued[3](success([{id:2,sync_status:"synced"}]));await newer;
  queued[2](failure());await older;
  assert.equal(error,false);assert.equal(sites[0].sync_status,"synced");
  older=load();newer=load();
  queued[5](failure());assert.equal(await newer,false);
  queued[4](success([]));await older;
  assert.equal(error,true);assert.equal(message,"Fixture unavailable");assert.equal(sites.length,1);
  older=load();siteAppliedRevision.current=++siteLoadRevision.current;
  queued[6](success([]));await older;
  assert.equal(sites.length,1);assert.equal(error,true);
  newer=load();queued[7](success([{id:2,sync_status:"pending"}]));
  assert.equal(await newer,true);assert.equal(error,false);
  assert.equal(sites[0].sync_status,"pending");

  // Slow polling must still show a valid settled response while a later GET is pending.
  older=load();newer=load();queued[8](success([{id:3,sync_status:"pending"}]));
  assert.equal(await older,true);assert.equal(sites[0].id,3);
  queued[9](success([{id:3,sync_status:"synced"}]));
  assert.equal(await newer,true);assert.equal(sites[0].sync_status,"synced");
  older=load();newer=load();queued[10](failure());assert.equal(await older,false);
  assert.equal(error,true);queued[11](success([{id:3,sync_status:"synced"}]));
  assert.equal(await newer,true);assert.equal(error,false);
  // A successful mutation fences every GET issued before the optimistic update.
  const fence="siteAppliedRevision.current=siteLoadRevision.current;";
  assert.ok(saveHandler.indexOf(fence)>=0);
  assert.ok(saveHandler.indexOf(fence)<saveHandler.indexOf("setSavedSites(prev=>"));
  older=load();siteAppliedRevision.current=siteLoadRevision.current;sites=[{id:4,sync_status:"pending"}];
  newer=load();queued[12](success([]));assert.equal(await older,false);assert.equal(sites[0].id,4);
  queued[13](success([{id:4,sync_status:"synced"}]));assert.equal(await newer,true);
  assert.equal(sites[0].sync_status,"synced");
  older=load();siteAppliedRevision.current=siteLoadRevision.current;newer=load();
  queued[14](failure());assert.equal(await older,false);assert.equal(error,false);
  queued[15](success([{id:4,sync_status:"synced"}]));assert.equal(await newer,true);
}

// A background GET must not erase or replace a failed POST/PATCH message.
{
  const begin=page.indexOf(" const loadSites=");
  const end=page.indexOf("\n useEffect(()=>{loadSites()",begin);
  const editBegin=page.indexOf(" const beginSiteEdit=");
  const saveEnd=page.indexOf(" // Recent built-in ping samples",editBegin);
  assert.ok(begin>=0&&end>begin&&editBegin>=0&&saveEnd>editBegin);
  for(const editingSiteId of [null,5]){
    const queued=[],siteLoadRevision={current:0},siteAppliedRevision={current:0},siteMutationFailed={current:false};
    let sites=[],error=false,message="";
    const {loadSites,addSite,beginSiteAdd}=runInNewContext(stripTypeScriptTypes(page.slice(begin,end)+"\n"+page.slice(editBegin,saveEnd))+"\n({loadSites,addSite,beginSiteAdd})",{
      fetch:()=>new Promise(resolve=>queued.push(resolve)),siteLoadRevision,siteAppliedRevision,siteMutationFailed,
      editingSiteId,siteName:"Fixture",siteAddress:"fixture.example.test",saving:false,
      setSavedSites:value=>{sites=typeof value==="function"?value(sites):value;},
      setSiteSaveError:value=>{error=value;},setSiteMessage:value=>{message=value;},
      setSaving:()=>{},setEditingSiteId:()=>{},setSiteName:()=>{},setSiteAddress:()=>{},setShowAdd:()=>{},setTarget:()=>{}
    });
    const success=targets=>({ok:true,json:async()=>({success:true,targets})});
    const fail=error=>({ok:false,json:async()=>({success:false,error})});
    const initial=loadSites();const save=addSite();
    queued[1](fail("Address already exists"));await save;
    assert.equal(error,true);assert.equal(message,"Address already exists");
    queued[0](success([{id:5}]));await initial;
    assert.equal(sites[0].id,5);assert.equal(error,true);assert.equal(message,"Address already exists");
    const poll=loadSites();queued[2](fail("Read unavailable"));await poll;
    assert.equal(error,true);assert.equal(message,"Address already exists");
    beginSiteAdd();assert.equal(error,false);assert.equal(message,"");
    const later=loadSites();queued[3](fail("Read unavailable"));await later;
    assert.equal(error,true);assert.equal(message,"Read unavailable");
  }
}

// Overlapping history and live-evidence refreshes must never replace newer
// evidence or errors with an older response from the same filter/effect.
{
  const liveBegin=page.indexOf(" useEffect(()=>{\n  let active=true",page.indexOf("const [liveLoaded,"));
  const liveEnd=page.indexOf("\n const [rows,",liveBegin);
  const historyBegin=page.indexOf("useEffect(()=>{let active=true");
  const historyEnd=page.indexOf("\n const toReceiptMs",historyBegin);
  assert.ok(liveBegin>=0&&liveEnd>liveBegin&&historyBegin>=0&&historyEnd>historyBegin);
  for(const [source,kind] of [[page.slice(historyBegin,historyEnd),"history"]]){
    const queued=[];let tick,cleanup,rows=[],error="",loaded=false;
    const setters={
      setLiveSamples:value=>{rows=value;},setLiveError:value=>{error=value;},setLiveLoaded:value=>{loaded=value;},
      setRows:value=>{rows=value;},setError:value=>{error=value;},setLoading:value=>{loaded=!value;},
      setSummary:()=>{},setHourly:()=>{},setHourlyPeriod:()=>{},setMetadata:()=>{},setTotal:()=>{},setHistoryResult:()=>{}
    };
    runInNewContext(stripTypeScriptTypes(source),{
      ...setters,offset:0,target:"",from:"",to:"",router:"7",currentHistoryScope:"fixture",URLSearchParams,
      useEffect:fn=>{cleanup=fn();},setInterval:fn=>{tick=fn;return 1;},clearInterval:()=>{},
      fetch:()=>new Promise(resolve=>queued.push(resolve))
    });
    const success=id=>({ok:true,json:async()=>({success:true,rows:[{id}],pingSamples:[{id}]})});
    const fail=()=>({ok:false,json:async()=>({success:false,error:"Fixture unavailable"})});
    const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
    let newer=tick();queued[1](success(2));await newer;queued[0](success(1));await flush();
    assert.equal(rows[0].id,2,kind+" older success must not replace newer rows");
    assert.equal(loaded,true);
    let older=tick();newer=tick();queued[3](success(4));await newer;queued[2](fail());await older;
    assert.equal(rows[0].id,4);assert.equal(error,"",kind+" stale failure must not replace newer success");
    older=tick();newer=tick();queued[5](fail());await newer;queued[4](success(5));await older;
    assert.equal(rows[0].id,4);assert.equal(error,"Fixture unavailable",kind+" stale success must not erase newer error");
    newer=tick();queued[6](success(7));await newer;
    assert.equal(rows[0].id,7);assert.equal(error,"");
    // A response taking longer than the polling interval is still usable
    // until a newer response settles. Otherwise every poll can starve.
    older=tick();newer=tick();queued[7](success(8));await older;
    assert.equal(rows[0].id,8,kind+" slow successful response must not starve while newer request is pending");
    queued[8](success(9));await newer;
    assert.equal(rows[0].id,9);
    older=tick();newer=tick();queued[9](fail());await older;
    assert.equal(error,"Fixture unavailable",kind+" slow failed response must surface while newer request is pending");
    queued[10](success(10));await newer;
    assert.equal(rows[0].id,10);assert.equal(error,"");
    older=tick();cleanup();queued[11](success(11));await older;
    assert.equal(rows[0].id,10,kind+" unmounted or changed filter must ignore pending response");
  }
}

// Phase-2 live polling is deliberately single-flight per selected router.
{
  const begin=page.indexOf(" useEffect(()=>{\n  let active=true",page.indexOf("const [liveLoaded,"));
  const end=page.indexOf("\n const [rows,",begin);
  assert.ok(begin>=0&&end>begin);
  const queued=[],urls=[];let tick,cleanup,samples=[],routers=[],error="",loaded=false;
  runInNewContext(stripTypeScriptTypes(page.slice(begin,end)),{
    router:"7",URLSearchParams,
    useEffect:fn=>{cleanup=fn();},setInterval:fn=>{tick=fn;return 1;},clearInterval:()=>{},
    setLiveSamples:v=>{samples=v;},setRouters:v=>{routers=v;},setLiveError:v=>{error=v;},setLiveLoaded:v=>{loaded=v;},
    fetch:url=>{urls.push(url);return new Promise(resolve=>queued.push(resolve));}
  });
  const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
  const success=id=>({ok:true,json:async()=>({success:true,pingSamples:[{id}],erpRouters:[{id:7}]})});
  assert.equal(queued.length,1);assert.ok(urls[0].includes("view=ping")&&urls[0].includes("router_id=7"));
  await tick();assert.equal(queued.length,1,"Slow polling must not create a second concurrent live query");
  queued[0](success(1));await flush();assert.equal(samples[0].id,1);assert.equal(routers[0].id,7);assert.equal(loaded,true);
  let pending=tick();queued[1]({ok:false,json:async()=>({success:false,error:"Fixture unavailable"})});await pending;
  assert.equal(error,"Fixture unavailable");
  pending=tick();queued[2](success(2));await pending;assert.equal(error,"");assert.equal(samples[0].id,2);
  pending=tick();cleanup();queued[3](success(3));await pending;assert.equal(samples[0].id,2,"Previous router effect cannot overwrite current evidence");
}

// A report must never label rows from the previous filter/page with the new
// filter's metadata or include them in the new PDF's integrity hash.
{
  const scopeLine=page.split("\n").find(line=>line.includes("const currentHistoryScope="));
  const gateStart=page.indexOf(" const historyMatches=");
  const gateEnd=page.indexOf("\nuseEffect",gateStart);
  const effectEnd=page.indexOf("\n const toReceiptMs",gateEnd);
  assert.ok(scopeLine&&gateStart>=0&&gateEnd>gateStart&&effectEnd>gateEnd);
  const gates=(target,from,to,offset,router,historyResult,rows)=>runInNewContext(scopeLine+"\n"+page.slice(gateStart,gateEnd)+"\n({currentHistoryScope,historyMatches,canExportHistory})",{target,from,to,offset,router,historyResult,rows});
  const a=["google","","",0,"7"], b=["facebook","","",0,"7"], rows=[{id:1}];
  let result=null,storedRows=[],error="",cleanup;
  const queued=[],urls=[];
  const start=(filters)=>{
    const [target,from,to,offset,router]=filters;
    const {currentHistoryScope}=gates(...filters,result,storedRows);
    runInNewContext(stripTypeScriptTypes(page.slice(gateEnd,effectEnd)),{
      offset,target,from,to,router,currentHistoryScope,URLSearchParams,
      useEffect:fn=>{cleanup=fn();},setInterval:()=>1,clearInterval:()=>{},
      fetch:url=>{urls.push(url);return new Promise(resolve=>queued.push(resolve));},
      setRows:value=>{storedRows=value;},setError:value=>{error=value;},
      setHistoryResult:value=>{result=value;},setLoading:()=>{},setSummary:()=>{},
      setHourly:()=>{},setHourlyPeriod:()=>{},setMetadata:()=>{},setTotal:()=>{}
    });
  };
  const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
  const success=rows=>({ok:true,json:async()=>({success:true,canExport:true,rows})});
  const fail=()=>({ok:false,json:async()=>({success:false,error:"Fixture unavailable"})});
  assert.equal(gates(...a,result,rows).canExportHistory,false);
  start(a);assert.ok(urls[0].includes("router_id=7"));queued[0](success(rows));await flush();
  assert.equal(gates(...a,result,storedRows).historyMatches,true);
  assert.equal(gates(...a,result,storedRows).canExportHistory,true);
  assert.equal(gates(...a,{...result,allowed:false},storedRows).canExportHistory,false);
  for(const different of [b,["google","2026-11-01","",0,"7"],["google","","2026-11-02",0,"7"],["google","","",100,"7"],["google","","",0,"8"]]){
    assert.equal(gates(...different,result,storedRows).historyMatches,false);
    assert.equal(gates(...different,result,storedRows).canExportHistory,false);
  }
  cleanup();start(b);queued[1](fail());await flush();
  assert.equal(error,"Fixture unavailable");
  assert.equal(gates(...b,result,storedRows).historyMatches,true);
  assert.equal(gates(...b,result,storedRows).canExportHistory,false,"Failed read cannot authorize export of retained old rows");
  cleanup();start(b);queued[2](success([]));await flush();
  assert.equal(gates(...b,result,storedRows).canExportHistory,false,"Empty result cannot export");
  cleanup();start(b);queued[3](success([{id:2}]));await flush();
  assert.equal(gates(...b,result,storedRows).canExportHistory,true);
  assert.equal(storedRows[0].id,2);
  cleanup();start(a);cleanup();start(["facebook","","",0,"8"]);assert.ok(urls[5].includes("router_id=8"));queued[5](success([{id:3}]));await flush();queued[4](success(rows));await flush();
  assert.equal(storedRows[0].id,3);
  assert.equal(gates(...b,result,storedRows).canExportHistory,false);
  assert.equal(gates("facebook","","",0,"8",result,storedRows).canExportHistory,true);
  assert.ok(page.includes("onClick={exportPdf} disabled={!canExportHistory}"));
  assert.ok(page.includes("const exportPdf=async()=>{if(!canExportHistory)return;"));
  assert.ok(page.includes('{!historyMatches?<p role="status">'));
}

// SQLite requires integer LIMIT/OFFSET even when the HTTP query supplies a fraction.
// Evaluate the exact pagination declaration in the actual history handler.
{
  const begin=route.indexOf("async function handlePacketLossHistory(");
  const declaration=route.slice(begin).split("\n").find(line=>line.includes("const url=new URL(request.url),limit="));
  assert.ok(begin>=0&&declaration,"History pagination must come from the real handler");
  const pagination=runInNewContext("(request)=>{"+declaration+"\nreturn {limit,offset};}",{URL});
  const db=new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE samples(id INTEGER PRIMARY KEY); INSERT INTO samples VALUES(1),(2),(3),(4)");
    const query=db.prepare("SELECT id FROM samples ORDER BY id LIMIT ? OFFSET ?");
    for(const [q,expectedLimit,expectedOffset,ids] of [
      ["",100,0,[1,2,3,4]],
      ["limit=2&offset=1",2,1,[2,3]],
      ["limit=2.5&offset=1.5",2,1,[2,3]],
      ["limit=0.5&offset=-1.5",1,0,[1]],
      ["limit=0&offset=0",100,0,[1,2,3,4]],
      ["limit=bad&offset=bad",100,0,[1,2,3,4]],
      ["limit=Infinity&offset=Infinity",200,100000,[]],
      ["limit=-Infinity&offset=-Infinity",1,0,[1]],
      ["limit=999&offset=999999",200,100000,[]],
      ["limit=-3&offset=-2",1,0,[1]]
    ]){
      const {limit,offset}=pagination(new Request("https://erp.example.test/api/network-ingest/packet-loss?"+q));
      assert.equal(limit,expectedLimit,q);
      assert.equal(offset,expectedOffset,q);
      assert.deepEqual(query.all(limit,offset).map(row=>row.id),ids,q);
    }
  } finally {db.close();}
}

// Isolated SQLite proof: a valid event from one router cannot mark a globally
// configured site as synced for every active router. Confirm the raw ping
// destination and receipt time, not a DB-side fallback or stale sample.
const bt=String.fromCharCode(96);
const ackStart="const allRouterPingConfigAcked = "+bt;
const ackPos=route.indexOf(ackStart);
const ackEnd=route.indexOf(bt+";",ackPos+ackStart.length);
assert.ok(ackPos>=0 && ackEnd>ackPos,"Shared per-router ACK predicate must exist");
const ackPredicate=route.slice(ackPos+ackStart.length,ackEnd);
assert.ok(route.includes("AND "+String.fromCharCode(36)+"{allRouterPingConfigAcked}"),"Update and GET must use the same verification rule");
assert.ok(route.includes("WHEN t.sync_status='failed' THEN 'failed' ELSE 'pending'"),"Unverified targets must remain pending");
assert.ok(!route.includes("SET sync_status='synced',updated_at=CURRENT_TIMESTAMP"),"ACK must not move config version timestamp");
const db=new DatabaseSync(":memory:");
try {
  db.exec(`
    CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,is_active INTEGER);
    CREATE TABLE network_ping_targets(id INTEGER PRIMARY KEY,target_key TEXT,address TEXT,is_enabled INTEGER,sync_status TEXT,updated_at TEXT);
    CREATE TABLE network_custom_ping_samples(id INTEGER PRIMARY KEY,router_id INTEGER,target_key TEXT,received_at TEXT,raw_payload TEXT);
    INSERT INTO network_ingest_routers VALUES(1,1),(2,1),(3,0);
    INSERT INTO network_ping_targets VALUES(1,'custom_aaaaaaaaaaaaaaaaaaaaaaaa','example.com',1,'pending','2026-11-21 10:00:00');
  `);
  const status=db.prepare("SELECT CASE WHEN t.is_enabled=1 AND "+ackPredicate+" THEN 'synced' ELSE 'pending' END AS state FROM network_ping_targets t");
  const mark=db.prepare("UPDATE network_ping_targets AS t SET sync_status='synced' WHERE t.target_key=? AND t.is_enabled=1 AND t.sync_status!='synced' AND "+ackPredicate);
  const add=db.prepare("INSERT INTO network_custom_ping_samples(router_id,target_key,received_at,raw_payload) VALUES (?,?,?,?)");
  const target="custom_aaaaaaaaaaaaaaaaaaaaaaaa";
  const sample=(router,received,address,configured)=>add.run(router,target,received,JSON.stringify({target_address:address,...(configured?{configured_address:configured}:{})}));
  sample(1,"2026-11-21 10:01:00","example.com");
  assert.equal(status.get().state,"pending","A single router cannot ACK a global config");
  assert.equal(mark.run(target).changes,0);
  sample(2,"2026-11-21 10:01:05","example.com","old.example.com");
  assert.equal(status.get().state,"pending","Conflicting configured address must not count as ACK");
  sample(2,"2026-11-21 10:01:10","example.com","example.com");
  assert.equal(status.get().state,"synced","Both active routers actually report current address");
  assert.equal(mark.run(target).changes,1);
  assert.equal(db.prepare("SELECT updated_at FROM network_ping_targets").get().updated_at,"2026-11-21 10:00:00","ACK must not reset config timestamp");
  db.exec("UPDATE network_ping_targets SET address='new.example.com',sync_status='pending',updated_at='2026-11-21 10:02:00'");
  assert.equal(status.get().state,"pending","Editing destination invalidates historical ACK");
  sample(1,"2026-11-21 10:02:05","new.example.com","new.example.com");
  assert.equal(status.get().state,"pending");
  sample(2,"2026-11-21 10:02:15","new.example.com","new.example.com");
  assert.equal(status.get().state,"synced");
  assert.equal(mark.run(target).changes,1);
} finally { db.close(); }

// Run the actual target handler and permission resolver. Only storage is faked:
// the real role, permission and origin helpers are evaluated with the route.
const auth=readFileSync(new URL("../app/lib/auth.server.ts",import.meta.url),"utf8");
const handlerStart=route.indexOf("async function handleNetworkPingTargets(");
const handlerEnd=route.indexOf("async function handlePacketLossHistory(",handlerStart);
const permissionsStart=route.indexOf("function requiredPermission(");
const permissionsEnd=route.indexOf("type InvoiceNoticeRow",permissionsStart);
assert.ok(handlerStart>=0&&handlerEnd>handlerStart&&permissionsStart>=0&&permissionsEnd>permissionsStart);
const helperLines=[
  route.split("\n").find(line=>line.startsWith("function networkIsAdmin(")),
  ...["hasPermission","isSameOrigin"].map(name=>auth.split("\n").find(line=>line.startsWith("export function "+name+"("))?.replace(/^export /,""))
];
assert.ok(helperLines.every(Boolean),"Authorization helpers must be loaded from real source");
const source=helperLines.join("\n")+"\n"+route.slice(handlerStart,handlerEnd)+"\n"+route.slice(permissionsStart,permissionsEnd)+"\n({handleNetworkPingTargets,requiredPermission})";
const runtime=runInNewContext(stripTypeScriptTypes(source),{
  Request,Response,URL,TextEncoder,crypto,normalizePingTargetAddress,allRouterPingConfigAcked:ackPredicate
});
const targetFixture={id:1,name:"Test site",address:"example.com",target_key:"custom_aaaaaaaaaaaaaaaaaaaaaaaa",is_enabled:1,sync_status:"pending"};
function storage(){
  const reads=[],writes=[];
  return {reads,writes,DB:{
    prepare(sql){
      reads.push(sql);
      const statement={sql,bind(){return statement;},
        async all(){return {results:[targetFixture]};},
        async first(){return sql.startsWith("SELECT id FROM")?null:targetFixture;}
      };
      return statement;
    },
    async batch(statements){writes.push(...statements);return statements.map(()=>({success:true}));}
  }};
}
const actor=(role,permissions)=>({staffId:101,role,permissions});
const request=(method,origin="https://erp.example.test")=>new Request("https://erp.example.test/api/network-ingest/ping-targets",{
  method,headers:{"Origin":origin,"Content-Type":"application/json"},
  ...(["GET","HEAD"].includes(method)?{}:{body:JSON.stringify({id:1,name:"Updated site",address:"example.com"})})
});
for(const role of ["manager","staff","reseller"]){
  for(const method of ["POST","PATCH"]){
    const env=storage();
    const response=await runtime.handleNetworkPingTargets(request(method),env,actor(role,["*"]));
    assert.equal(response.status,403,`${role} cannot change globally distributed targets, even with wildcard module permission`);
    assert.equal(env.reads.length,0,"A rejected global mutation must not access storage");
    assert.equal(env.writes.length,0);
  }
}
for(const method of ["GET","HEAD"]){
  const env=storage();
  assert.equal((await runtime.handleNetworkPingTargets(request(method),env,actor("staff",["network.mikrotik.view"]))).status,200);
  assert.equal(env.writes.length,0,"Read-only staff access must remain available");
}
assert.equal((await runtime.handleNetworkPingTargets(request("GET"),storage(),actor("staff",[]))).status,403);
for(const role of ["admin","super_admin"]){
  for(const method of ["POST","PATCH"]){
    const env=storage();
    const response=await runtime.handleNetworkPingTargets(request(method),env,actor(role,["*"]));
    assert.equal(response.status,method==="POST"?201:200,`${role} retains target management`);
    assert.equal(env.writes.length,2,"Target update and audit must both be included");
    const blocked=storage();
    assert.equal((await runtime.handleNetworkPingTargets(request(method,"https://untrusted.example"),blocked,actor(role,["*"]))).status,403);
    assert.equal(blocked.writes.length,0,"Administrator origin protection remains enforced");
  }
}
for(const method of ["GET","HEAD"])assert.equal(runtime.requiredPermission("/api/tickets",method),"customers.view");
for(const method of ["POST","PATCH","PUT","DELETE"])assert.equal(runtime.requiredPermission("/api/tickets",method),null,"Ticket writes retain the default administrator boundary");
assert.equal(runtime.requiredPermission("/api/tickets/1","GET"),null,"The ticket read exception must not expand to other routes");

// Re-adding an address after a site edit must allocate a distinct key without
// changing the old site's key, historical foreign keys, or audit evidence.
{
  const sitesDb=new DatabaseSync(":memory:");
  try {
    sitesDb.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,is_active INTEGER);
      CREATE TABLE network_router_ping_samples(id INTEGER PRIMARY KEY);
      CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT);
      INSERT INTO network_ingest_routers VALUES(1,1);`);
    sitesDb.exec(readFileSync(new URL("../migrations/0062_packet_loss_sites.sql",import.meta.url),"utf8"));
    let beforeSiteBatch=null;
    const env={DB:{
      prepare(sql){
        const stmt={sql,args:[],bind(...args){stmt.args=args;return stmt;},
          async first(){return sitesDb.prepare(sql).get(...stmt.args)||null;},
          async all(){return {results:sitesDb.prepare(sql).all(...stmt.args)};}};
        return stmt;
      },
      async batch(stmts){const hook=beforeSiteBatch;beforeSiteBatch=null;hook?.(stmts);sitesDb.exec("BEGIN");try{
        for(const s of stmts)sitesDb.prepare(s.sql).run(...s.args);
        sitesDb.exec("COMMIT");return stmts.map(()=>({success:true}));
      }catch(error){sitesDb.exec("ROLLBACK");throw error;}}
    }};
    const siteRequest=(method,body)=>new Request("https://erp.example.test/api/network-ingest/ping-targets",{
      method,headers:{Origin:"https://erp.example.test","Content-Type":"application/json"},
      ...(body?{body:JSON.stringify(body)}:{})
    });
    const admin=actor("admin",["*"]);
    const invoke=(method,body)=>runtime.handleNetworkPingTargets(siteRequest(method,body),env,admin);
    const original=await invoke("POST",{name:"Original",address:"old.example.test"});
    assert.equal(original.status,201);
    const {target:first}=await original.json();
    sitesDb.prepare("INSERT INTO network_custom_ping_samples(router_id,event_id,target_key,target_label,target_address,status,source_timestamp) VALUES(?,?,?,?,?,'online',CURRENT_TIMESTAMP)").run(1,"old-event",first.target_key,"Original","old.example.test");
    const edited=await invoke("PATCH",{id:first.id,name:"Renamed",address:"new.example.test"});
    assert.equal(edited.status,200);
    assert.equal((await edited.json()).target.target_key,first.target_key);
    const recreated=await invoke("POST",{name:"Re-added",address:"old.example.test"});
    assert.equal(recreated.status,201,"Old address must be reusable after edit");
    const {target:second}=await recreated.json();
    assert.notEqual(second.target_key,first.target_key);
    assert.match(second.target_key,/^custom_[0-9a-f]{24}$/);
    assert.equal(second.sync_status,"pending");
    assert.equal(sitesDb.prepare("SELECT address FROM network_ping_targets WHERE target_key=?").get(first.target_key).address,"new.example.test");
    assert.equal(sitesDb.prepare("SELECT target_key FROM network_custom_ping_samples WHERE event_id='old-event'").get().target_key,first.target_key);
    assert.equal((await invoke("POST",{address:"OLD.EXAMPLE.TEST"})).status,409);
    assert.equal((await invoke("PATCH",{id:second.id,address:"new.example.test"})).status,409);
    const list=await invoke("GET");assert.equal(list.status,200);
    const {targets}=await list.json();assert.equal(targets.length,2);
    assert.equal(targets.find(t=>t.id===second.id).sync_status,"pending");
    assert.equal(sitesDb.prepare("SELECT COUNT(*) AS n FROM erp_audit_logs").get().n,3);
    assert.equal(sitesDb.prepare("SELECT action FROM erp_audit_logs WHERE entity_id=?").get(second.target_key).action,"network_ping_target_created");
    assert.equal(sitesDb.prepare("PRAGMA foreign_key_check").all().length,0);

    // Simulate another request committing between the friendly duplicate
    // lookup and the losing transactional batch. Only proven address conflicts
    // become 409; unrelated storage or key failures must still propagate.
    const countAudit=()=>sitesDb.prepare("SELECT COUNT(*) AS n FROM erp_audit_logs").get().n;
    const insertWinner=(name,address,key)=>sitesDb.prepare("INSERT INTO network_ping_targets(name,address,target_key) VALUES(?,?,?)").run(name,address,key);
    const beforeAudit=countAudit();
    beforeSiteBatch=stmts=>insertWinner("Concurrent create",stmts[0].args[1],stmts[0].args[2]);
    const createRace=await invoke("POST",{address:"race.example.test"});
    assert.equal(createRace.status,409);
    assert.equal((await createRace.json()).error,"Site already exists");
    assert.equal(sitesDb.prepare("SELECT COUNT(*) AS n FROM network_ping_targets WHERE address=?").get("race.example.test").n,1);
    assert.equal(countAudit(),beforeAudit,"Losing create must not insert an audit row");
    beforeSiteBatch=stmts=>insertWinner("Concurrent edit",stmts[0].args[1],"custom_"+"a".repeat(24));
    const editRace=await invoke("PATCH",{id:first.id,name:"Changed",address:"edit-race.example.test"});
    assert.equal(editRace.status,409);
    assert.equal((await editRace.json()).error,"Another site already uses that address");
    assert.equal(sitesDb.prepare("SELECT address FROM network_ping_targets WHERE id=?").get(first.id).address,"new.example.test");
    assert.equal(sitesDb.prepare("SELECT target_key FROM network_custom_ping_samples WHERE event_id='old-event'").get().target_key,first.target_key);
    assert.equal(countAudit(),beforeAudit,"Losing edit must not insert an audit row");
    beforeSiteBatch=()=>{throw Error("D1_ERROR: overloaded");};
    await assert.rejects(()=>invoke("POST",{address:"overload.example.test"}),/overloaded/);
    beforeSiteBatch=stmts=>insertWinner("Unrelated key holder","other-key.example.test",stmts[0].args[2]);
    await assert.rejects(()=>invoke("POST",{address:"key-race.example.test"}),/UNIQUE constraint failed: network_ping_targets.target_key/);
    assert.equal(countAudit(),beforeAudit);
    assert.equal(sitesDb.prepare("PRAGMA foreign_key_check").all().length,0);
  } finally {sitesDb.close();}
}

console.log("Packet loss target normalization, ACK, administrator mutation, read access and ticket boundary regressions passed");
