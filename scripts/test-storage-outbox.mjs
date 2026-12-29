// Synthetic-only regression. No remote SQLite paths, environment secrets or network.
import assert from "node:assert/strict";
import { DatabaseSync, backup } from "node:sqlite";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import { makeStorageRecord, openStorageRecord, sha256 } from "../app/lib/storage-provider-native.server.mjs";

// Resolve only the extensionless local TypeScript imports used by these modules.
const lib = new URL("../app/lib/", import.meta.url).href;
const hooks = registerHooks({ resolve(id, context, next) {
  return next(context.parentURL?.startsWith(lib) && /^\.\/[\w-]+\.server$/.test(id) ? id+".ts" : id, context);
}});
const {provisionArchive} = await import("./storage-outbox/provision.mjs");
const runtime = await import("../app/lib/storage-dynamic.server.ts");
const {D1_TELEMETRY_ADMISSION_BYTES: limit} = await import("../app/lib/storage-governance.server.ts");
hooks.deregister();

const read = p => readFileSync(new URL(p, import.meta.url), "utf8").replaceAll("\r\n","\n");
const baseSQL = read("../migrations/2026-12-18-dynamic-storage-outbox.sql");
const mirrorSQL = read("./storage-outbox/2026-12-22-dynamic-storage-mirror-targets.sql");
const binding = "STORAGE_DYNAMIC_OUTBOX";
const tenant = "archive-fixture";
const mirror = "storage_dynamic_mirror_targets_v1";
const health = "storage_dynamic_provider_health_v1";
const index = "storage_dynamic_mirror_provider_v1";
const additions = [mirror,index,health];
const catalog = db => db.prepare("SELECT name,type,sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' ORDER BY name").all();
function snapshot(db, omit=[]) {
  const schema = catalog(db).filter(o => !omit.includes(o.name));
  const rows = schema.filter(o => o.type==="table").map(({name}) => {
    assert.match(name,/^\w+$/);
    return db.prepare('SELECT * FROM "'+name+'" ORDER BY rowid').all();
  });
  return JSON.stringify({schema,rows});
}

function d1(db, opts={}) {
  function prepare(sql, args=[]) {
    return {
      bind(...params){return prepare(sql,params)},
      async first(key){const row=db.prepare(sql).get(...args);return key ? row?.[key]??null : row??null},
      async all(){return {success:true,results:db.prepare(sql).all(...args),
        meta:{size_after:Object.hasOwn(opts,"bytes")?opts.bytes:2_000_000}}},
      async run(){
        const s=db.prepare(sql);
        if(s.columns().length)return this.all();
        return {success:true,results:[],meta:{changes:s.run(...args).changes}};
      }
    };
  }
  return {prepare, async batch(statements){
    opts.batches=(opts.batches??0)+1;
    opts.before?.();
    db.exec("BEGIN");
    try{
      const results=[];
      for(const [i,s] of statements.entries()){
        if(opts.failAt===i)throw Error("injected batch failure");
        if(i===4)opts.afterDDL?.();
        results.push(await s.run());
      }
      db.exec("COMMIT");
      return opts.lostReply ? [] : results;
    }catch(error){db.exec("ROLLBACK");throw error}
  }};
}

// Real SQLite backup into an isolated temporary directory, then authenticated
// encryption, decryption, reopen and logical comparison of every table and index.
async function recover(box, id, owner, inspect=async()=>{}) {
  const dir=mkdtempSync(join(tmpdir(),"archive-check-"));
  try{
    const sourceDigest=await sha256(snapshot(box));
    const file=join(dir,"source.sqlite");
    await backup(box,file);
    const key=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
    const params={name:"AES-GCM",iv:randomBytes(12),additionalData:Buffer.from(JSON.stringify([binding,id,owner]))};
    const sealed=new Uint8Array(await crypto.subtle.encrypt(params,key,readFileSync(file)));
    const corrupted=sealed.slice();corrupted[0]^=1;
    await assert.rejects(crypto.subtle.decrypt(params,key,corrupted),{name:"OperationError"});
    const dest=join(dir,"restored.sqlite");
    writeFileSync(dest,new Uint8Array(await crypto.subtle.decrypt(params,key,sealed)),{flag:"wx",mode:0o600});
    const restored=new DatabaseSync(dest,{readOnly:true});
    try{
      const integrity=restored.prepare("PRAGMA integrity_check").get().integrity_check;
      assert.equal(integrity,"ok");
      assert.deepEqual(restored.prepare("PRAGMA foreign_key_check").all(),[]);
      const restoredDigest=await sha256(snapshot(restored));
      assert.equal(restoredDigest,sourceDigest);
      assert.deepEqual(restored.prepare("SELECT tenant_id FROM storage_dynamic_installation_v1").all().map(r=>r.tenant_id),[owner]);
      await inspect(restored);
      return {databaseId:id,binding,tenant:owner,encrypted:true,integrity,sourceDigest,restoredDigest};
    } finally {restored.close()}
  } finally {rmSync(dir,{recursive:true,force:true})}
}

async function fixture(opts={},existing,owner=tenant) {
  const erp=new DatabaseSync(":memory:"), box=existing??new DatabaseSync(":memory:");
  erp.exec("CREATE TABLE tenant_installation_state(tenant_id TEXT); CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE customers(id INTEGER PRIMARY KEY); INSERT INTO customers VALUES(7)");
  erp.prepare("INSERT INTO tenant_installation_state VALUES(?)").run(owner);
  if(!existing){
    box.exec(baseSQL);
    box.prepare("INSERT INTO storage_dynamic_installation_v1 VALUES(?)").run(owner);
    box.prepare("INSERT INTO storage_dynamic_spend_v1 VALUES(?,?,?,?)").run(owner,"reserved",9,123);
    box.prepare("INSERT INTO storage_dynamic_outbox_v1(tenant_id,family,object_id,logical_digest,created_at_ms,next_ms,state,provider_id,verified_key) VALUES(?,'backup','old','digest',1,1,'verified','original','proof')").run(owner);
  }
  const env={DB:d1(erp),[binding]:d1(box,opts),PAYMENT_POLICY_DB:{},PAYMENT_POLICY_MODE:"central_managed",
    PAYMENT_POLICY_TENANT_ID:owner,STORAGE_DYNAMIC_ROUTING_ENABLED:"0",STORAGE_VAULT_ROOT_KEY:randomBytes(32).toString("hex")};
  const inventory=["DB",binding,"PAYMENT_POLICY_DB"].map(name=>({binding:name,database_id:crypto.randomUUID(),handle:env[name]}));
  const approvedId=inventory[1].database_id;
  const input={inventory,approvedId,baseSQL,mirrorSQL,recovery:await recover(box,approvedId,owner)};
  return {env,box,erp,input,opts,apply:()=>provisionArchive(env,input),close(){erp.close();if(!existing)box.close()}};
}

// Shared with the PR's original end-to-end synthetic provider fixture.
export async function provisionFixture(box,owner) {
  const f=await fixture({},box,owner);
  try{assert.deepEqual((await f.apply()).created,additions)}finally{f.close()}
}

async function run(){
  let total=0, outbound=0;
  const blocked=async()=>{outbound++;throw Error("external I/O forbidden")};
  globalThis.fetch=blocked;
  async function check(name,fn){
    const f=await fixture();
    try{
      await fn(f);
      assert.equal(outbound,0);
      console.log("PASS",++total,name);
    }finally{f.close()}
  }
  for(const [name,change] of [
    ["missing outbox",f=>{delete f.env[binding]}],
    ["DB object alias",f=>{f.env[binding]=f.env.DB}],
    ["policy DB alias",f=>{f.env[binding]=f.env.PAYMENT_POLICY_DB}],
    ["physical UUID alias behind separate handles",f=>{f.input.inventory[0].database_id=f.input.approvedId}],
    ["unapproved physical ID",f=>{f.input.inventory[1].database_id=crypto.randomUUID()}],
    ["unlisted D1 handle",f=>{f.env.extra=d1(f.box)}],
    ["mismatched inventory handle",f=>{f.input.inventory[1].handle=d1(f.box)}],
    ["duplicate inventory name",f=>{f.input.inventory.push(f.input.inventory[1])}],
    ["ERP behind distinct wrapper",f=>{f.input.inventory[1].handle=f.env[binding]=d1(f.erp)}],
    ["mixed ERP and archive schema",f=>f.box.exec("CREATE TABLE invoices(id INTEGER)")],
    ["wrong installation",f=>f.box.exec("UPDATE storage_dynamic_installation_v1 SET tenant_id='foreign'")],
    ["ambiguous installation",f=>f.box.exec("INSERT INTO storage_dynamic_installation_v1 VALUES('other')")],
    ["missing installation",f=>{const blank=new DatabaseSync(":memory:");blank.exec(baseSQL);
      f.env[binding]=f.input.inventory[1].handle=d1(blank,f.opts);f.blank=blank}],
    ["wrong health definition",f=>f.box.exec("CREATE TABLE storage_dynamic_provider_health_v1(tenant_id TEXT)")],
    ["index name collision",f=>f.box.exec("CREATE INDEX storage_dynamic_mirror_provider_v1 ON storage_dynamic_group_v1(receipt)")],
    ["routing still active",f=>{f.env.STORAGE_DYNAMIC_ROUTING_ENABLED="1"}],
    ["missing recovery evidence",f=>{delete f.input.recovery}],
    ["foreign recovery receipt",f=>{f.input.recovery.databaseId=crypto.randomUUID()}],
    ["unencrypted recovery",f=>{f.input.recovery.encrypted=false}],
    ["restore mismatch",f=>{f.input.recovery.restoredDigest="0".repeat(64)}],
    ["modified migration SQL",f=>{f.input.mirrorSQL+="\nSELECT 1;"}],
    ["modified base SQL",f=>{f.input.baseSQL+="\nSELECT 1;"}],
    ["unknown D1 usage",f=>{f.opts.bytes=null}],
    ["D1 reserve boundary",f=>{f.opts.bytes=limit-100_000}],
  ]){
    await check(name,async f=>{
      change(f);
      const erp=snapshot(f.erp),box=snapshot(f.box);
      await assert.rejects(f.apply);
      assert.equal(snapshot(f.erp),erp);
      assert.equal(snapshot(f.box),box);
      assert.equal(f.opts.batches,undefined);
      if(f.blank){assert.equal(catalog(f.blank).length,6);f.blank.close()}
    });
  }
  await check("raw SQL fails closed without prepared inputs",async({box,erp})=>{
    for(const db of [box,erp]){
      const before=snapshot(db);
      assert.throws(()=>db.exec(mirrorSQL));
      assert.equal(snapshot(db),before);
    }
  });
  await check("rollback on interrupted DDL",async f=>{
    const before=snapshot(f.box);
    f.opts.failAt=3;
    await assert.rejects(f.apply,/injected/);
    assert.equal(snapshot(f.box),before);
    delete f.opts.failAt;
    assert.deepEqual((await f.apply()).created,additions);
  });
  await check("tenant changes after read and before batch",async f=>{
    f.opts.before=()=>f.box.exec("UPDATE storage_dynamic_installation_v1 SET tenant_id='foreign'");
    await assert.rejects(f.apply,/malformed JSON/);
    assert.equal(catalog(f.box).length,6);
  });
  await check("postcondition failure rolls back DDL",async f=>{
    const before=snapshot(f.box);
    f.opts.afterDDL=()=>f.box.exec("CREATE TABLE unexpected(id TEXT)");
    await assert.rejects(f.apply,/malformed JSON/);
    assert.equal(snapshot(f.box),before);
  });
  await check("lost batch acknowledgement and verified no-op replay",async f=>{
    f.opts.lostReply=true;
    await assert.rejects(f.apply,/batch outcome/);
    assert.deepEqual((await f.apply()).created,[]);
    assert.equal(f.opts.batches,1);
  });
  await check("partial compatible schema repaired additively",async f=>{
    const create=mirrorSQL.match(/CREATE TABLE IF NOT EXISTS storage_dynamic_mirror_targets_v1[^;]+;/)[0];
    f.box.exec(create);
    f.box.prepare("INSERT INTO storage_dynamic_mirror_targets_v1 VALUES(?,?,?,?,?)").run(tenant,"media","part","source","target");
    f.input.recovery=await recover(f.box,f.input.approvedId,tenant);
    assert.deepEqual((await f.apply()).created,[index,health]);
    assert.equal(f.box.prepare("SELECT target_provider_id FROM storage_dynamic_mirror_targets_v1").get().target_provider_id,"target");
  });
  await check("only two tables and one index, constraints, replay and encrypted recovery",async f=>{
    const {box,erp,env}=f;
    const original=snapshot(box),erpBefore=snapshot(erp);
    assert.deepEqual(await f.apply(),{state:"verified",created:additions});
    assert.equal(snapshot(box,additions),original);
    assert.equal(snapshot(erp),erpBefore);
    assert.deepEqual(catalog(box).filter(x=>additions.includes(x.name)).map(x=>x.type),["index","table","table"]);
    const pin=box.prepare("INSERT INTO storage_dynamic_mirror_targets_v1 VALUES(?,?,?,?,?)");
    const observe=box.prepare("INSERT INTO storage_dynamic_provider_health_v1 VALUES(?,?,?,?,?)");
    pin.run(tenant,"backup","copy","logical","p");
    assert.throws(()=>pin.run(tenant,"backup","copy","changed","other"),/UNIQUE/);
    assert.throws(()=>pin.run(tenant,"telemetry","disallowed","logical","p"),/CHECK/);
    observe.run(tenant,"p","rev","quota_blocked",7);
    assert.throws(()=>observe.run(tenant,"p","rev","verified_read",8),/UNIQUE/);
    assert.throws(()=>observe.run(tenant,"x","rev","unknown",9),/CHECK/);
    const keyHex=env.STORAGE_VAULT_ROOT_KEY,payload="private synthetic archive body";
    const record=await makeStorageRecord({tenant,family:"backup",id:"copy",createdAt:42,payload,keyHex});
    box.prepare("INSERT INTO storage_dynamic_outbox_v1(tenant_id,family,object_id,logical_digest,record_json,created_at_ms,next_ms,state) VALUES(?,'backup','copy',?,?,42,42,'review_required')")
      .run(tenant,await sha256(payload),JSON.stringify(record));
    const before=snapshot(box);
    assert.ok(!before.includes(payload)&&!before.includes(keyHex));
    assert.deepEqual((await f.apply()).created,[]);
    assert.equal(snapshot(box),before);assert.equal(f.opts.batches,1);
    await recover(box,f.input.approvedId,tenant,async restored=>{
      const row=restored.prepare("SELECT * FROM storage_dynamic_outbox_v1 JOIN storage_dynamic_mirror_targets_v1 USING(tenant_id,family,object_id) WHERE tenant_id=? AND object_id='copy'").get(tenant);
      assert.equal(row.state,"review_required");assert.equal(row.target_provider_id,"p");
      const saved=JSON.parse(row.record_json);
      assert.equal(await openStorageRecord(saved,keyHex),payload);
      await assert.rejects(openStorageRecord(saved,randomBytes(32).toString("hex")));
      const body=JSON.parse(saved.wire);
      body.ciphertext=(body.ciphertext.startsWith("A")?"B":"A")+body.ciphertext.slice(1);
      const wire=JSON.stringify(body);
      await assert.rejects(openStorageRecord({...saved,wire,digest:await sha256(wire)},keyHex));
      const foreign=JSON.stringify({...JSON.parse(saved.wire),tenant:"other"});
      await assert.rejects(openStorageRecord({...saved,tenant:"other",wire:foreign,digest:await sha256(foreign)},keyHex));
    });
    assert.equal(snapshot(erp),erpBefore);
  });

  await check("global OFF, no key and wrong binding do not enqueue or drain",async f=>{
    await f.apply();
    const original=snapshot(f.box);
    const on={...f.env,STORAGE_DYNAMIC_ROUTING_ENABLED:"1"};
    for(const env of [f.env,{...on,STORAGE_VAULT_ROOT_KEY:undefined},{...on,[binding]:on.DB},{...on,[binding]:undefined}]){
      assert.equal(await runtime.enqueueDynamicStorage(env,"backup","off","synthetic"),"disabled");
      await runtime.enqueueDynamicBinary(env,"backup","off",new Uint8Array([1]),"binary");
      await runtime.drainDynamicStorage(env,blocked);
      assert.equal(snapshot(f.box),original);
    }
  });
  await check("Strict OFF excludes disabled rules and providers from all delivery calls",async()=>{
    const p={id:"first",kind:"cloudflare_r2",enabled:true};
    const rule={family:"backup",enabled:true,providerIds:[p.id]};
    for(const [r,profile] of [[{...rule,enabled:false},p],[rule,{...p,enabled:false}]]){
      const result=await runtime.deliverDynamic(r,[profile],{wire:"fixture"},{open:blocked,beforePut:blocked,observe:blocked});
      assert.ok(["disabled","pending"].includes(result.state));
    }
  });
  await check("fresh meter, projected 80 percent, stale, unknown and paid quota",async()=>{
    const now=Date.now(), meter={checkedAtMs:now,usedBytes:40,limitBytes:100,metrics:[],zeroOverage:true};
    const valid=runtime.validDynamicQuota(meter,now);
    assert.ok(runtime.canRouteDynamicQuota(valid,39));
    assert.equal(runtime.canRouteDynamicQuota(valid,40),false);
    assert.equal(runtime.canRouteDynamicQuota({...valid,metrics:[{used:79,limit:100}]},1),false);
    for(const invalid of [{checkedAtMs:now-120001},{checkedAtMs:now+1},{usedBytes:null},{limitBytes:0},{zeroOverage:false}])
      assert.equal(runtime.validDynamicQuota({...meter,...invalid},now),null);
    const p={id:"limited",kind:"cloudflare_r2",enabled:true};
    const result=await runtime.deliverDynamic({family:"backup",enabled:true,providerIds:[p.id]},[p],{wire:"x".repeat(40)},
      {open:async()=>({quota:valid,adapter:{test:blocked,put:blocked}}),beforePut:blocked});
    assert.equal(result.state,"pending");
  });
  await check("lost PUT acknowledgement holds for review without fallback",async()=>{
    const profiles=["primary","other"].map(id=>({id,kind:"cloudflare_r2",enabled:true}));
    const writes=[];
    const result=await runtime.deliverDynamic({family:"backup",enabled:true,providerIds:profiles.map(p=>p.id)},profiles,{wire:"x"},{
      open:async p=>({quota:{usedBytes:0,limitBytes:100,metrics:[]},adapter:{test:async()=>({state:"verified_read"}),
        put:async()=>{writes.push(p.id);throw Error("synthetic lost response")}}}),beforePut:async()=>true});
    assert.equal(result.state,"review_required");
    assert.deepEqual(writes,["primary"]);
  });

  const isMirrorBuild=true;
  await check("mirror admission rejects a partial deployment",async f=>{
    const create=mirrorSQL.match(/CREATE TABLE IF NOT EXISTS storage_dynamic_mirror_targets_v1[^;]+;/)[0];
    f.box.exec(create);
    const id=crypto.randomUUID();
    const providers=[{id,kind:"cloudflare_r2",enabled:true,revision:crypto.randomUUID()}];
    const rules=runtime.dynamicFamilies.map(family=>({family,enabled:family==="backup",providerIds:[id],
      revision:null,mode:family==="backup"?"mirror":"failover"}));
    f.erp.prepare("INSERT INTO settings VALUES(?,?)").run("storage.dynamic.v1."+tenant,JSON.stringify({rules,providers}));
    const before=snapshot(f.box);
    await assert.rejects(runtime.enqueueDynamicStorage({...f.env,STORAGE_DYNAMIC_ROUTING_ENABLED:"1"},
      "backup","partial","private"),e=>e.status===409);
    assert.equal(snapshot(f.box),before);
  });
  await check("real enqueue, duplicate conflict, capacity, encrypted fragments and restore",async f=>{
    await f.apply();
    const env={...f.env,STORAGE_DYNAMIC_ROUTING_ENABLED:"1"};
    const providers=[crypto.randomUUID(),crypto.randomUUID()].map(id=>({id,kind:"cloudflare_r2",enabled:true,revision:crypto.randomUUID()}));
    const rules=runtime.dynamicFamilies.map(family=>({family,enabled:family==="backup",providerIds:providers.map(p=>p.id),
      revision:null,mode:isMirrorBuild&&family==="backup"?"mirror":"failover"}));
    const settings=f.erp.prepare("INSERT INTO settings VALUES(?,?)");
    const key="storage.dynamic.v1."+tenant;
    settings.run(key,JSON.stringify({rules,providers}));
    const set=()=>f.erp.prepare("UPDATE settings SET value=? WHERE key=?").run(JSON.stringify({rules,providers}),key);
    const before=snapshot(f.box);
    f.opts.bytes=limit;
    await assert.rejects(runtime.enqueueDynamicStorage(env,"backup","sample","private"),/capacity/);
    assert.equal(snapshot(f.box),before);
    delete f.opts.bytes;
    assert.equal(await runtime.enqueueDynamicStorage(env,"backup","sample","private"),"queued");
    const once=snapshot(f.box);
    assert.equal(await runtime.enqueueDynamicStorage(env,"backup","sample","private"),"duplicate");
    await assert.rejects(runtime.enqueueDynamicStorage(env,"backup","sample","other"));
    assert.equal(snapshot(f.box),once);
    const bytes=randomBytes(32_001);
    const send=()=>runtime.enqueueDynamicBinary(env,"backup","fragment",bytes,"application/octet-stream");
    await send();const after=snapshot(f.box);await send();assert.equal(snapshot(f.box),after);
    await recover(f.box,f.input.approvedId,tenant,async restored=>{
      const rows=restored.prepare("SELECT q.*,m.target_provider_id AS dest FROM storage_dynamic_outbox_v1 q LEFT JOIN storage_dynamic_mirror_targets_v1 m USING(tenant_id,family,object_id) WHERE q.tenant_id=? AND q.state='pending'").all(tenant);
      assert.equal(rows.length,isMirrorBuild?6:3);
      for(const id of isMirrorBuild?providers.map(p=>p.id):[null]){
        const records=rows.filter(r=>r.dest===id).map(r=>JSON.parse(r.record_json));
        assert.equal(records.length,3);
        const decoded=await Promise.all(records.map(r=>openStorageRecord(r,env.STORAGE_VAULT_ROOT_KEY)));
        assert.equal(decoded.filter(x=>x==="private").length,1);
        const parts=decoded.filter(x=>x!=="private").map(x=>JSON.parse(x)).sort((a,b)=>a.index-b.index);
        assert.deepEqual(parts.map(p=>p.index),[0,1]);
        const data=Buffer.concat(parts.map(p=>Buffer.from(p.data,"base64")));
        assert.deepEqual(data,bytes);
        for(const p of parts){assert.equal(p.sha256,await sha256(data));assert.equal(p.total,2)}
      }
    });
    for(const p of providers)p.enabled=false;
    set();
    if(isMirrorBuild || process.argv.includes("--strict-off")){
      assert.equal(await runtime.enqueueDynamicStorage(env,"backup","inactive","no destination"),"disabled");
      await runtime.enqueueDynamicBinary(env,"backup","inactive",bytes,"binary");
      assert.equal(snapshot(f.box),after);
    }
    if(isMirrorBuild){
      f.box.prepare("INSERT INTO storage_dynamic_provider_health_v1 VALUES(?,?,?,?,?)").run(tenant,providers[0].id,providers[0].revision,"unavailable",1);
      const state=await runtime.loadDynamicStorage(env);
      assert.deepEqual(state.alerts,[]);
      assert.equal(state.rules.find(r=>r.family==="backup").enabled,false);
    }
    await runtime.drainDynamicStorage(env,blocked);
    assert.equal(f.box.prepare("SELECT count(*) n FROM storage_dynamic_outbox_v1 WHERE state='pending'").get().n,isMirrorBuild?6:3);
  });
  if(!isMirrorBuild && !process.argv.includes("--strict-off"))
    console.log("Main all-provider-OFF enqueue is a separate diagnostic. Run with --strict-off.");
  console.log("Runtime coverage:",isMirrorBuild?"PR mirror pins, OFF alerts and empty-route suppression":"Main failover only. PR mirror runtime absent.");
  console.log("PASS",total,"synthetic groups. External fetch attempts:",outbound);
}
if(import.meta.url===pathToFileURL(process.argv[1]??"").href)await run();
