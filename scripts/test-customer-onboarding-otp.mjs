import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";

const secret = "synthetic fixture only; never a production secret";
const sql = new DatabaseSync(":memory:");
sql.exec("CREATE TABLE staff(id INTEGER PRIMARY KEY); INSERT INTO staff VALUES(1),(2); CREATE TABLE customers(id INTEGER PRIMARY KEY); CREATE TABLE customer_onboarding_consents(id INTEGER PRIMARY KEY); CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);");
sql.exec(readFileSync("migrations/0141_customer_onboarding_otp_and_terms.sql","utf8"));
let rejectWrite = "", sent = [];
const db = {prepare(query) {
  let args = [];
  const stmt = sql.prepare(query);
  return {
    bind(...values) { args = values; return this; },
    async first() { return stmt.get(...args) ?? null; },
    async run() {
      if(rejectWrite && query.startsWith(rejectWrite)) return {success:false,meta:{changes:1}};
      return {success:true,meta:{changes:Number(stmt.run(...args).changes)}};
    }
  };
}};
globalThis.otpFixture = {sent, enabled:true};
globalThis.fetch = () => { throw Error("No network in OTP fixture"); };
const injected = {
  "../lib/auth.server": `export const getStaffSession=async(e,r)=>r.headers.get("x-staff")?{staffId:Number(r.headers.get("x-staff")),permissions:r.headers.get("x-permission")==="no"?[]:["customers.create"]}:null; export const hasPermission=(u,p)=>u.permissions.includes(p); export const isSameOrigin=r=>r.headers.get("origin")===new URL(r.url).origin;`,
  "../lib/sms": `export const isSmsModuleEnabled=async()=>globalThis.otpFixture.enabled; export const getSmsConfig=async()=>({apiUrl:"https://fixture.invalid/sms",apiKey:"synthetic"}); export const sendSms=async(db,phone,message)=>{globalThis.otpFixture.sent.push({phone,message});return {success:true}};`
};
const bundle = await build({
  stdin:{contents:`export {action} from "./app/routes/api.customer-onboarding-otp"; export {normalizeBangladeshMobile,reserveVerifiedCustomerOtp,customerOtpHmacHex} from "./app/lib/customer-onboarding-otp.server";`,resolveDir:process.cwd()},
  bundle:true,write:false,platform:"node",format:"esm",
  plugins:[{name:"otp-isolation",setup(b){
    b.onResolve({filter:/^\.\.\/lib\/(auth\.server|sms)$/},args=>({path:args.path,namespace:"fixture"}));
    b.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:injected[args.path],loader:"js"}));
  }}]
});
const {action,normalizeBangladeshMobile,reserveVerifiedCustomerOtp,customerOtpHmacHex} = await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
const env = {DB:db,CUSTOMER_OTP_SECRET:secret};
async function call(body,staff="1",permission="yes",origin="https://fixture.invalid",ip="192.0.2.10"){
  const response=await action({context:{cloudflare:{env}},request:new Request("https://fixture.invalid/api/otp",{method:"POST",headers:{"origin":origin,"x-staff":staff,"x-permission":permission,"CF-Connecting-IP":ip,"content-type":"application/json"},body:JSON.stringify(body)})});
  return {status:response.status,...await response.json()};
}
// Construct test-only numbers; no real subscriber records or transport.
const fixturePhone=prefix=>"01"+prefix+"0".repeat(7)+"1";
const phone=fixturePhone(7), send={intent:"send",phone};
const canonical="+880"+phone.slice(1);
assert.equal(normalizeBangladeshMobile(phone.slice(0,3)+" "+phone.slice(3,7)+"-"+phone.slice(7)),canonical);
assert.equal(normalizeBangladeshMobile(phone.slice(1)),canonical);
assert.equal(normalizeBangladeshMobile("bad"+phone),null);
assert.equal((await call(send,"")).status,401);
assert.equal((await call(send,"1","no")).status,403);
assert.equal((await call(send,"1","yes","https://other.invalid")).status,403);
globalThis.otpFixture.enabled=false;
assert.equal((await call(send)).status,403);
globalThis.otpFixture.enabled=true;
rejectWrite="INSERT INTO customer_onboarding_otp_challenges";
assert.equal((await call(send)).status,503);
assert.equal(sent.length,0);
rejectWrite="";
const admissions=await Promise.all(Array.from({length:8},()=>call(send)));
assert.equal(admissions.filter(r=>r.status===200).length,3);
assert.equal(admissions.filter(r=>r.status===429).length,5);
assert.equal(sent.length,3);
const ids=admissions.filter(r=>r.status===200).map(r=>r.challengeId);
async function codeFor(id){
  const row=sql.prepare("SELECT otp_hash FROM customer_onboarding_otp_challenges WHERE challenge_id=?").get(id);
  for(const {message} of sent){
    const code=message.match(/code: (\d{4})/)[1];
    if(await customerOtpHmacHex(secret,"code:"+id+":"+code)===row.otp_hash)return code;
  }
  throw Error("fixture code unavailable");
}
const code=await codeFor(ids[0]), wrong=code==="0000"?"1111":"0000";
const verify={intent:"verify",phone,challengeId:ids[0]};
assert.equal((await call({...verify,code},"2")).status,400);
assert.equal((await call({...verify,code,phone:fixturePhone(8)})).status,400);
const guesses=await Promise.all(Array.from({length:10},()=>call({...verify,code:wrong})));
assert.ok(guesses.every(r=>r.status!==200));
assert.deepEqual({...sql.prepare("SELECT attempt_count,status FROM customer_onboarding_otp_challenges WHERE challenge_id=?").get(ids[0])},{attempt_count:5,status:"failed"});
assert.equal((await call({...verify,code})).status,400);
const good=await codeFor(ids[1]), check={intent:"verify",phone,challengeId:ids[1]};
rejectWrite="UPDATE customer_onboarding_otp_challenges SET status='verified'";
assert.equal((await call({...check,code:good})).status,409);
rejectWrite="";
assert.equal((await call({...check,code:good})).status,200);
assert.equal((await call({...check,code:good})).status,200);
assert.equal((await call({...check,code:good==="0000"?"1111":"0000"})).status,400);
rejectWrite="UPDATE customer_onboarding_otp_challenges SET status='reserved'";
assert.equal(await reserveVerifiedCustomerOtp(db,ids[1],phone,1,secret),null);
rejectWrite="";
assert.ok(await reserveVerifiedCustomerOtp(db,ids[1],phone,1,secret));
assert.equal(await reserveVerifiedCustomerOtp(db,ids[1],phone,1,secret),null);
assert.equal(sent.length,3);
const seed=sql.prepare("INSERT INTO customer_onboarding_otp_challenges(challenge_id,phone_hash,ip_hash,staff_id,otp_hash,status,otp_expires_at,created_at) VALUES(?,?,?,?,?,'failed',datetime('now','-1 minute'),datetime('now',?))");
const ipHash=await customerOtpHmacHex(secret,"ip:192.0.2.20");
for(let i=0;i<15;i++)seed.run("ip-fixture-"+i,"other-phone-"+i,ipHash,2,"fixture","-10 minutes");
assert.equal((await call({intent:"send",phone:fixturePhone(8)},"1","yes","https://fixture.invalid","192.0.2.20")).status,429);
for(let i=0;i<15;i++)seed.run("staff-fixture-"+i,"another-phone-"+i,"other-ip-"+i,2,"fixture","-10 minutes");
assert.equal((await call({intent:"send",phone:fixturePhone(9)},"2","yes","https://fixture.invalid","192.0.2.21")).status,429);
for(let i=0;i<3;i++)seed.run("expired-fixture-"+i,await customerOtpHmacHex(secret,"phone:+880"+fixturePhone(6).slice(1)),"expired-ip-"+i,1,"fixture","-2 hours");
assert.equal((await call({intent:"send",phone:fixturePhone(6)},"1","yes","https://fixture.invalid","192.0.2.22")).status,200);
assert.equal(sent.length,4);
console.log("PASS OTP atomic admission, concurrent attempt limit, receipt validation, scope, single-use reservation and OFF; synthetic SQLite and inert transport only.");
