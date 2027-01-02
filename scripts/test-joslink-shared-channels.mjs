import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {runInNewContext} from "node:vm";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

// Synthetic ISPs and amounts only. No provider, payment or message call.
const require=createRequire(import.meta.url);
function load(file,imports={}){
 const code=ts.transpileModule(readFileSync(file,"utf8"),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,exports={};
 runInNewContext(code,{exports,Date,crypto,TextEncoder,Uint8Array,Promise,JSON,Map,Set,Array,Object,String,Number,Boolean,Math,Error,btoa,atob,require:k=>{if(k in imports)return imports[k];if(k.startsWith("."))throw Error("Unmapped "+k+" in "+file);return require(k);}});return exports;
}
const plain=v=>JSON.parse(JSON.stringify(v));
const sql=new DatabaseSync(":memory:");
const db={prepare(q){const stmt=sql.prepare(q);let args=[];return {bind(...v){args=v;return this},async first(){return stmt.get(...args)||null},async all(){return {results:stmt.all(...args)}},async run(){const meta=stmt.run(...args);return {meta:{changes:meta.changes},success:true}}}},
 async batch(items){sql.exec("BEGIN");try{const out=[];for(const s of items)out.push(await s.run());sql.exec("COMMIT");return out}catch(e){sql.exec("ROLLBACK");throw e}}};
sql.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)");
for(const f of ["migrations/2027-01-01-joslink-sms-wallet.sql","migrations/2027-01-02-joslink-shared-channels.sql"]){const m=readFileSync(f,"utf8");sql.exec(m);sql.exec(m);}

class HostError extends Error{constructor(code,status=400){super(code);this.code=code;this.status=status;}}
const hostEnabled=e=>e.JOSLINK_SMS_HOST==="on"&&e.PAYMENT_POLICY_MODE==="owner_standalone"&&!e.PAYMENT_POLICY_TENANT_ID&&!e.PAYMENT_POLICY_DB;
const lib=load("app/lib/joslink-shared-channels.server.ts",{"./joslink-sms-host.server":{hostEnabled,HostError}});
const env={DB:db,JOSLINK_SMS_HOST:"on",JOSLINK_SHARED_CHANNELS:"on",PAYMENT_POLICY_MODE:"owner_standalone"};
const add=(id,label,parent=null)=>sql.prepare("INSERT INTO joslink_sms_accounts(account_id,label,parent_account_id,token_digest,created_at_ms,updated_at_ms) VALUES(?,?,?,?,1,1)").run(id,label,parent,id.padEnd(64,"0").slice(0,64));
add("isp-alpha","Alpha ISP");add("isp-beta","Beta ISP");add("alpha-pop","Alpha POP","isp-alpha");
const change=(body)=>lib.sharedChange(env,body,7);
const owed=id=>sql.prepare("SELECT COALESCE(SUM(amount_paisa),0) n FROM joslink_collection_ledger WHERE account_id=?").get(id).n;

// Off unless both switches are on, and only on a standalone owner installation.
await assert.rejects(()=>lib.sharedOverview({...env,JOSLINK_SHARED_CHANNELS:undefined}),/SHARED_CHANNELS_OFF/);
await assert.rejects(()=>lib.sharedOverview({...env,JOSLINK_SMS_HOST:undefined}),/SHARED_CHANNELS_OFF/);
await assert.rejects(()=>lib.sharedOverview({...env,PAYMENT_POLICY_TENANT_ID:"x"}),/SHARED_CHANNELS_OFF/);

// Safe defaults: every option off, every ISP on its own setup, nothing owed.
let view=plain(await lib.sharedOverview(env));
assert.equal(view.channels.length,9);
assert.ok(view.channels.every(c=>!c.separate&&!c.single));
assert.deepEqual(view.isps.map(a=>a.account_id),["isp-alpha","isp-beta"],"branch and POP accounts are not ISPs");
assert.ok(view.isps.every(a=>Object.values(a.modes).every(m=>m==="own")&&a.payable_paisa===0&&a.payout.frequency==="manual"));
assert.equal(await lib.modeFor(env,"isp-alpha","bkash_paybill"),"own");

// A mode needs its option on; one shared account is for payments only.
await assert.rejects(()=>change({op:"mode",account_id:"isp-alpha",channel:"bkash_paybill",mode:"single"}),/OPTION_OFF/);
await assert.rejects(()=>change({op:"option",channel:"sms",option:"single",enabled:true}),/SINGLE_IS_FOR_PAYMENTS/);
await assert.rejects(()=>change({op:"mode",account_id:"alpha-pop",channel:"sms",mode:"own"}),/ACCOUNT_NOT_FOUND/);
await assert.rejects(()=>change({op:"option",channel:"fax",option:"separate",enabled:true}),/INVALID_CHANNEL/);
assert.throws(()=>sql.prepare("INSERT INTO joslink_channel_modes(account_id,channel,mode,updated_at_ms) VALUES('isp-alpha','email','single',1)").run(),/CHECK/);
for(const [channel,option] of [["bkash_paybill","single"],["bkash_paybill","separate"],["nagad_checkout","separate"],["sms","separate"],["email","separate"]])await change({op:"option",channel,option,enabled:true});
await change({op:"mode",account_id:"isp-alpha",channel:"bkash_paybill",mode:"single"});
await change({op:"mode",account_id:"isp-beta",channel:"bkash_paybill",mode:"separate"});
await change({op:"mode",account_id:"isp-alpha",channel:"email",mode:"separate"});
assert.equal(await lib.modeFor(env,"isp-alpha","bkash_paybill"),"single");
assert.equal(await lib.modeFor(env,"isp-alpha","whatsapp"),"own");
// Switching an owner option off sends its ISPs back to their own setup.
await change({op:"option",channel:"email",option:"separate",enabled:false});
assert.equal(await lib.modeFor(env,"isp-alpha","email"),"own");
await change({op:"option",channel:"email",option:"separate",enabled:true});
assert.equal(await lib.modeFor(env,"isp-alpha","email"),"separate");

// One shared account routes a client code only to exactly one ISP.
assert.deepEqual(plain(lib.routeSingleCode([{account_id:"isp-alpha"}])),{ok:true,account_id:"isp-alpha"});
assert.deepEqual(plain(lib.routeSingleCode([{account_id:"isp-alpha"},{account_id:"isp-alpha"}])),{ok:true,account_id:"isp-alpha"});
assert.deepEqual(plain(lib.routeSingleCode([{account_id:"isp-alpha"},{account_id:"isp-beta"}])),{ok:false,reason:"AMBIGUOUS"});
assert.deepEqual(plain(lib.routeSingleCode([])),{ok:false,reason:"NOT_FOUND"});

// Charge: percent rounded half up plus fixed, never above the amount.
assert.equal(lib.chargeFor(10000,{percent_bp:150,fixed_paisa:0}),150);
assert.equal(lib.chargeFor(333,{percent_bp:150,fixed_paisa:0}),5);
assert.equal(lib.chargeFor(1000,{percent_bp:100,fixed_paisa:500}),510);
assert.equal(lib.chargeFor(100,{percent_bp:0,fixed_paisa:500}),100);
await assert.rejects(()=>change({op:"charge",account_id:"isp-alpha",channel:"sms",percent_bp:100,fixed_paisa:0,fee_bearer:"isp"}),/INVALID_CHANNEL/);
await assert.rejects(()=>change({op:"charge",account_id:"isp-alpha",channel:"bkash_paybill",percent_bp:10001,fixed_paisa:0,fee_bearer:"isp"}),/INVALID_PERCENT/);
await change({op:"charge",account_id:"isp-alpha",channel:"bkash_paybill",percent_bp:150,fixed_paisa:200,fee_bearer:"isp"});

// Collections: once per channel and provider transaction, with the charge in force.
const first=plain(await lib.recordCollection(env,{account_id:"isp-alpha",channel:"bkash_paybill",provider_reference:"TRX1001",amount_paisa:100000,provider_fee_paisa:1500}));
assert.deepEqual(first,{recorded:true,collection_key:"bkash_paybill:TRX1001",charge_paisa:1700});
assert.equal(owed("isp-alpha"),100000-1700-1500);
assert.equal(plain(await lib.recordCollection(env,{account_id:"isp-alpha",channel:"bkash_paybill",provider_reference:"TRX1001",amount_paisa:100000,provider_fee_paisa:1500})).recorded,false);
await assert.rejects(()=>lib.recordCollection(env,{account_id:"isp-beta",channel:"bkash_paybill",provider_reference:"TRX1001",amount_paisa:100000}),/COLLECTION_CONFLICT/);
await assert.rejects(()=>lib.recordCollection(env,{account_id:"isp-alpha",channel:"bkash_paybill",provider_reference:"TRX1002",amount_paisa:0}),/INVALID_AMOUNT/);
await assert.rejects(()=>lib.recordCollection(env,{account_id:"isp-alpha",channel:"sms",provider_reference:"TRX1003",amount_paisa:100}),/INVALID_CHANNEL/);
// A later charge change does not rewrite recorded rows.
await change({op:"charge",account_id:"isp-alpha",channel:"bkash_paybill",percent_bp:0,fixed_paisa:0,fee_bearer:"owner"});
assert.equal(sql.prepare("SELECT amount_paisa FROM joslink_collection_ledger WHERE collection_key='bkash_paybill:TRX1001' AND kind='charge'").get().amount_paisa,-1700);
await lib.recordCollection(env,{account_id:"isp-alpha",channel:"bkash_paybill",provider_reference:"TRX1004",amount_paisa:50000,provider_fee_paisa:750});
assert.equal(owed("isp-alpha"),96800+50000,"owner carries the fee and no charge now");
// Beta never sees Alpha's money.
assert.equal(owed("isp-beta"),0);
const beta=plain(await lib.ispStatement(env,"isp-beta"));
assert.equal(beta.payable_paisa,0);assert.equal(beta.entries.length,0);assert.equal(beta.modes.bkash_paybill,"separate");
assert.ok(!JSON.stringify(beta).includes("isp-alpha"));

// The ledger is append-only.
assert.throws(()=>sql.prepare("UPDATE joslink_collection_ledger SET amount_paisa=1").run(),/append-only/);
assert.throws(()=>sql.prepare("DELETE FROM joslink_collection_ledger").run(),/append-only/);
assert.throws(()=>sql.prepare("INSERT INTO joslink_collection_ledger(account_id,channel,kind,amount_paisa,collection_key,created_at_ms) VALUES('isp-beta','bkash_paybill','charge',-5,'bkash_paybill:NOPE1',1)").run(),/matching collection/);

// A refund reverses the whole collection once and returns the owner's charge.
const before=owed("isp-alpha");
assert.equal(plain(await change({op:"reverse",collection_key:"bkash_paybill:TRX1001"})).reversed,true);
assert.equal(owed("isp-alpha"),before-100000+1700);
assert.equal(plain(await change({op:"reverse",collection_key:"bkash_paybill:TRX1001"})).reversed,false);

// Payouts: prepare, approve, pay; each step once and only forward.
await assert.rejects(()=>change({op:"payout-propose",account_id:"isp-beta"}),/NOTHING_TO_PAY/);
await assert.rejects(()=>change({op:"payout-settings",account_id:"isp-alpha",frequency:"weekly",method:"bank",destination_label:"Main"}),/INVALID_WEEKDAY/);
await assert.rejects(()=>change({op:"payout-settings",account_id:"isp-alpha",frequency:"daily",method:"bkash",destination_label:"Account 123456789"}),/NO_ACCOUNT_NUMBERS/);
await change({op:"payout-settings",account_id:"isp-alpha",frequency:"weekly",weekday:4,method:"bank",destination_label:"Main account"});
const amount=owed("isp-alpha");
assert.deepEqual(plain(await change({op:"payout-propose",account_id:"isp-alpha"})),{account_id:"isp-alpha",amount_paisa:amount});
await assert.rejects(()=>change({op:"payout-propose",account_id:"isp-alpha"}),/PAYOUT_ALREADY_OPEN/);
const batchId=sql.prepare("SELECT batch_id FROM joslink_payout_batches WHERE account_id='isp-alpha'").get().batch_id;
await assert.rejects(()=>change({op:"payout-paid",batch_id:batchId,paid_reference:"BANK-REF-1"}),/PAYOUT_NOT_APPROVED/);
assert.throws(()=>sql.prepare("INSERT INTO joslink_collection_ledger(account_id,kind,amount_paisa,batch_id,created_at_ms) VALUES('isp-alpha','payout',?,?,1)").run(-amount,batchId),/approved batch/);
await change({op:"payout-approve",batch_id:batchId});
await change({op:"payout-paid",batch_id:batchId,paid_reference:"BANK-REF-1"});
assert.equal(owed("isp-alpha"),0);
await assert.rejects(()=>change({op:"payout-cancel",batch_id:batchId}),/PAYOUT_CLOSED/);
assert.throws(()=>sql.prepare("UPDATE joslink_payout_batches SET status='proposed' WHERE batch_id=?").run(batchId),/forward only/);
assert.throws(()=>sql.prepare("DELETE FROM joslink_payout_batches").run(),/kept/);
// Money that moved after a proposal blocks its approval.
await lib.recordCollection(env,{account_id:"isp-alpha",channel:"bkash_paybill",provider_reference:"TRX1005",amount_paisa:20000});
await change({op:"payout-propose",account_id:"isp-alpha"});
await change({op:"reverse",collection_key:"bkash_paybill:TRX1005"});
const second=sql.prepare("SELECT batch_id FROM joslink_payout_batches WHERE status='proposed'").get().batch_id;
await assert.rejects(()=>change({op:"payout-approve",batch_id:second}),/PAYABLE_CHANGED/);
await change({op:"payout-cancel",batch_id:second});

// A turned-off ISP falls back to its own setup; money already received is still kept.
sql.prepare("UPDATE joslink_sms_accounts SET enabled=0 WHERE account_id='isp-beta'").run();
assert.equal(await lib.modeFor(env,"isp-beta","bkash_paybill"),"own");
assert.equal(plain(await lib.recordCollection(env,{account_id:"isp-beta",channel:"bkash_paybill",provider_reference:"TRX2001",amount_paisa:3000})).recorded,true);

view=plain(await lib.sharedOverview(env));
const alpha=view.isps.find(a=>a.account_id==="isp-alpha");
assert.equal(alpha.modes.bkash_paybill,"single");assert.equal(alpha.payout.weekday,4);assert.equal(alpha.payable_paisa,0);
assert.ok(!JSON.stringify(view).includes("token_digest"));
console.log("JOSLink shared channels: options, modes, charges, ledger, refunds, payouts and ISP isolation OK");
