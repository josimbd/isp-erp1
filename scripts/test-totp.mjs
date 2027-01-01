// Authenticator 2FA: RFC 6238 vectors and single-use codes over real SQLite.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
const mod={exports:{}};
new Function("exports","module",ts.transpileModule(readFileSync("app/lib/totp.server.ts","utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(mod.exports,mod);
const totp=mod.exports;
const db=new DatabaseSync(":memory:");
db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT)");
const statement=(sql,args=[])=>({bind:(...values)=>statement(sql,values),first:async()=>db.prepare(sql).get(...args)??null,run:async()=>({meta:{changes:Number(db.prepare(sql).run(...args).changes)}})});
const env={DB:{prepare:statement,batch:async list=>Promise.all(list.map(item=>item.run()))},SMS_VAULT_ROOT_KEY:"ab".repeat(32)};

// RFC 6238 appendix B, SHA-1, last six digits.
const secret=totp.base32(new TextEncoder().encode("12345678901234567890"));
for(const [seconds,code] of [[59,"287082"],[1111111109,"081804"],[2000000000,"279037"]])assert.equal(await totp.totpCode(secret,Math.floor(seconds/30)),code);

let now=1_900_000_000_000;Date.now=()=>now;
const step=()=>Math.floor(now/30000);
assert.equal(await totp.totpEnabled(env,1),false);
assert.equal(await totp.beginTotp({...env,SMS_VAULT_ROOT_KEY:undefined},1,"a"),null);
const setup=await totp.beginTotp(env,1,"admin@example.invalid");
assert.match(setup.uri,/^otpauth:\/\/totp\//);
assert.equal(await totp.totpEnabled(env,1),false,"not on before the first code is confirmed");
assert.ok(!db.prepare("SELECT value FROM settings").get().value.includes(setup.secret),"secret is encrypted");
assert.equal(await totp.confirmTotp(env,1,"000000"===await totp.totpCode(setup.secret,step())?"111111":"000000"),null);
const first=await totp.totpCode(setup.secret,step());
const codes=await totp.confirmTotp(env,1,first);
assert.equal(new Set(codes).size,8);
assert.equal(await totp.totpEnabled(env,1),true);
assert.equal(await totp.beginTotp(env,1,"a"),null,"cannot replace an active secret");
assert.equal(await totp.verifyTotp(env,1,first),false,"a used code is refused");
now+=30000;
const next=await totp.totpCode(setup.secret,step());
assert.deepEqual((await Promise.all([totp.verifyTotp(env,1,next),totp.verifyTotp(env,1,next)])).sort(),[false,true]);
assert.equal(await totp.verifyTotp(env,1,codes[0].toUpperCase()),true);
assert.equal(await totp.verifyTotp(env,1,codes[0]),false);
assert.equal(await totp.verifyTotp(env,2,codes[1]),false);
await totp.removeTotp(env,9,1);
assert.equal(await totp.totpEnabled(env,1),false);
assert.deepEqual(db.prepare("SELECT action FROM erp_audit_logs ORDER BY id").all().map(row=>row.action),["totp.enabled","totp.removed"]);
console.log("PASS authenticator codes match RFC 6238, work once, and stay encrypted");
