import {spawnSync} from "node:child_process";
if(!process.execArgv.includes("--experimental-transform-types"))process.exit(spawnSync(process.execPath,["--experimental-transform-types",...process.execArgv,...process.argv.slice(1)],{stdio:"inherit"}).status??1);
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";

// Two independent module instances and SQLite connections share the same
// authoritative SQL store. No in-memory mutex can make this test pass.
const [workerA,workerB]=await Promise.all([
 import("../app/lib/bkash-v2-token.server.ts?isolate=A"),
 import("../app/lib/bkash-v2-token.server.ts?isolate=B")
]);
const dir=mkdtempSync(join(tmpdir(),"bkash-singleflight-"));
const a=new DatabaseSync(join(dir,"d1.sqlite")),b=new DatabaseSync(join(dir,"d1.sqlite"));
const origFetch=globalThis.fetch,realNow=Date.now;
let offset=0;
Date.now=()=>realNow()+offset;
const advance=ms=>{offset+=ms;};
try {
 a.exec(readFileSync(new URL("../migrations/2026-12-20-bkash-tokenized-v2.sql",import.meta.url),"utf8"));
 const adapt=db=>({prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null;},async run(){return {meta:db.prepare(sql).run(...args)};}};}};}});
 const env={DB:adapt(a),BKASH_V2_ENVIRONMENT:"sandbox",BKASH_V2_ENABLED:"true",BKASH_V2_BASE_URL:"https://sandbox.example.test/v2/",BKASH_V2_API_HOST:"sandbox.example.test",BKASH_V2_CHECKOUT_HOSTS:"checkout.sandbox.example.test",BKASH_V2_CALLBACK_ORIGIN:"https://erp.example.test",BKASH_V2_APP_KEY:"mock-app-key",BKASH_V2_APP_SECRET:"mock-secret",BKASH_V2_USERNAME:"mock-user",BKASH_V2_PASSWORD:"mock-password",BKASH_V2_TOKEN_ENCRYPTION_KEY:"a".repeat(64),BKASH_V2_AUTH_STYLE:"raw",BKASH_V2_EVIDENCE:"true"};
 const envB={...env,DB:adapt(b)};
 const client=(i,purpose="payment",override={})=>(i%2?workerA:workerB).getV2Token({...i%2?env:envB,...override},"test",undefined,purpose);
 const group=(purpose="payment",override={})=>Array.from({length:10},(_,i)=>client(i,purpose,override));
 const calls=[];
 let reject=false;
 let deadRefresh=false;
 globalThis.fetch=async(url,init)=>{
  const op=new URL(url).pathname.split("/").pop();
  assert.ok(["grant-token","refresh-token"].includes(op));
  calls.push(op); const n=calls.length;
  if(op==="refresh-token")assert.equal(JSON.parse(init.body).refresh_token,"fixture-refresh");
  await sleep(150); // force other independent workers to see the active lease
  if(reject)return Response.json({statusCode:"9999"},{status:429});
  if(deadRefresh&&op==="refresh-token")return Response.json({statusCode:"9999",statusMessage:"System Error"},{status:200});
  return Response.json({statusCode:"0000",expires_in:3600,id_token:"fixture-access-"+n,refresh_token:"fixture-refresh"});
 };
 assert.deepEqual(await Promise.all(group()),Array(10).fill("fixture-access-1"));
 assert.deepEqual(calls,["grant-token"]);
 assert.deepEqual(await Promise.all(group("connection")),Array(10).fill("fixture-access-1"));
 assert.equal(calls.length,1);
 const row=()=>a.prepare("SELECT * FROM bkash_v2_token WHERE scope=(SELECT scope FROM bkash_v2_token LIMIT 1)").get();
 assert.equal(row().lease_id,null);
 assert.ok(!row().ciphertext.includes("fixture-access-1"));
 advance(121000);
 a.prepare("UPDATE bkash_v2_token SET expires_at_ms=?").run(Date.now()-1);
 assert.deepEqual(await Promise.all(group()),Array(10).fill("fixture-access-2"));
 assert.deepEqual(calls,["grant-token","refresh-token"]);
 advance(121000);
 a.exec("UPDATE bkash_v2_token SET expires_at_ms=0");
 for(const r of await Promise.allSettled(group()))assert.equal(r.status,"rejected");
 assert.equal(calls.length,2); // both grant + refresh count in rolling hour
 console.log("PASS 10 parallel callers across two isolated module/DB instances share one Grant and one Refresh; cache reuse and two-call rolling-hour cap");
 const failed={BKASH_V2_USERNAME:"failure-fixture"};
 reject=true;
 for(const r of await Promise.allSettled(group("payment",failed)))assert.equal(r.status,"rejected");
 assert.equal(calls.length,3);
 advance(7000);
 await assert.rejects(()=>client(0,"connection",failed),/TOKEN_BUSY_OR_RATE_LIMIT/);
 assert.equal(calls.length,3);
 advance(114000);reject=false;
 assert.deepEqual(await Promise.all(group("payment",failed)),Array(10).fill("fixture-access-4"));
 assert.equal(calls.length,4);
 console.log("PASS failed leader does not trigger follower retries, seven-second retry blocked, later retry allowed, successful token shared");
 // Inject an expired lease from a crashed leader, without touching a real DB.
 const crashed={BKASH_V2_USERNAME:"crashed-fixture"};
 reject=true;await assert.rejects(()=>client(0,"payment",crashed));
 const scope=a.prepare("SELECT scope FROM bkash_v2_token ORDER BY call_newer_ms DESC LIMIT 1").get().scope;
 a.prepare("UPDATE bkash_v2_token SET lease_id=?,lease_until_ms=? WHERE scope=?").run("expired",Date.now()-1,scope);
 await assert.rejects(()=>client(1,"payment",crashed),/TOKEN_BUSY_OR_RATE_LIMIT/);
 assert.equal(calls.length,5);advance(121000);reject=false;
 assert.deepEqual(await Promise.all(group("payment",crashed)),Array(10).fill("fixture-access-6"));
 assert.equal(calls.length,6);
 assert.equal(a.prepare("SELECT lease_id FROM bkash_v2_token WHERE scope=?").get(scope).lease_id,null);
 assert.ok(!JSON.stringify(a.prepare("SELECT * FROM bkash_v2_api_logs").all()).includes("fixture-access-"));
 console.log("PASS expired lease recovery retains auth budget and encrypted token/audit redaction; no real provider calls");
 // A revoked refresh token (HTTP 200 + 9999) must fall back to one Grant in
 // the same reservation and never be sent again.
 const dead={BKASH_V2_USERNAME:"dead-refresh-fixture"};
 advance(3700000);
 assert.equal(await client(0,"payment",dead),"fixture-access-7");
 const deadScope=a.prepare("SELECT scope FROM bkash_v2_token ORDER BY call_newer_ms DESC LIMIT 1").get().scope;
 advance(121000);a.prepare("UPDATE bkash_v2_token SET expires_at_ms=? WHERE scope=?").run(Date.now()-1,deadScope);
 deadRefresh=true;const before=calls.length;
 assert.deepEqual(await Promise.all(group("connection",dead)),Array(10).fill("fixture-access-9"));
 assert.deepEqual(calls.slice(before),["refresh-token","grant-token"]);
 // Budget spent (two reservations this hour): a clear wait message, no call.
 advance(121000);a.prepare("UPDATE bkash_v2_token SET expires_at_ms=? WHERE scope=?").run(Date.now()-1,deadScope);
 const waited=await client(0,"connection",dead).catch(x=>x);
 assert.equal(waited.code,"TOKEN_BUSY_OR_RATE_LIMIT");assert.equal(waited.detail.externalCode,"TOKEN_BUDGET_WAIT");assert.match(waited.detail.errorMessageEn,/two token requests per hour.*\d+ minutes?/);
 assert.equal(calls.length,before+2);
 // The new Grant's refresh token is stored; once bKash accepts refresh again,
 // the next expiry refreshes instead of granting.
 deadRefresh=false;advance(3600000);
 assert.equal(await client(1,"payment",dead),"fixture-access-10");
 assert.deepEqual(calls.slice(before),["refresh-token","grant-token","refresh-token"]);
 console.log("PASS revoked refresh token falls back to one Grant, is never resent, and the hourly budget gives a clear wait time");
 // Admin token panel: state shows no token values; reset forgets tokens only.
 const shown=await workerA.v2TokenState({...env,...dead});
 assert.equal(shown.accessTokenValid,true);assert.equal(shown.refreshTokenSaved,true);assert.equal(shown.tokenCallsPerHour,2);
 assert.ok(!JSON.stringify(shown).includes("fixture-access")&&!JSON.stringify(shown).includes("fixture-refresh"));
 const budget=a.prepare("SELECT call_newer_ms,call_older_ms FROM bkash_v2_token WHERE scope=?").get(deadScope),beforeReset=calls.length;
 const cleared=await workerB.resetV2Token({...envB,...dead});
 assert.equal(cleared.accessTokenSaved,false);assert.equal(cleared.refreshTokenSaved,false);assert.equal(calls.length,beforeReset,"reset never calls bKash");
 assert.deepEqual(a.prepare("SELECT call_newer_ms,call_older_ms FROM bkash_v2_token WHERE scope=?").get(deadScope),budget,"reset keeps the hourly budget");
 // Next request takes one fresh Grant (not a refresh) when the budget allows.
 advance(121000);assert.equal(await client(0,"connection",dead),"fixture-access-"+(beforeReset+1));assert.equal(calls.at(-1),"grant-token");
 // A reset during an active token request is refused.
 a.prepare("UPDATE bkash_v2_token SET lease_id='x',lease_until_ms=? WHERE scope=?").run(Date.now()+60000,deadScope);
 await assert.rejects(()=>workerA.resetV2Token({...env,...dead}),/TOKEN_BUSY_OR_RATE_LIMIT/);
 a.prepare("UPDATE bkash_v2_token SET lease_id=NULL,lease_until_ms=0 WHERE scope=?").run(deadScope);
 console.log("PASS token panel shows state without values; reset makes no provider call, keeps the hourly budget, next test takes one Grant; busy reset refused");
}finally{
 globalThis.fetch=origFetch;Date.now=realNow;a.close();b.close();rmSync(dir,{recursive:true,force:true});
}
