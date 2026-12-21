// Real Sandbox controller with isolated D1/crypto/transport boundaries.
// No customer rows, live keys, real provider endpoints or network.
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";
const state={tenant:"tenant-a",staff:true,license:true,revision:"1",verifyStatus:"Success",sent:0,private:"PRIVATE_TEST_SECRET",n:0};
globalThis.__nagadFixture=state;
const db=new DatabaseSync(":memory:");
db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT); CREATE TABLE bkash_v2_transactions(tenant_id TEXT,environment TEXT,merchant_invoice_number TEXT,amount_minor INTEGER,status TEXT,trx_id TEXT,created_at_ms INTEGER); CREATE TABLE bkash_v2_sandbox_history_archive(tenant_id TEXT,kind TEXT,source_ref TEXT,record_json TEXT,created_at_ms INTEGER);");
const prepare=sql=>({bind(...args){const s=db.prepare(sql);return {async run(){return {meta:{changes:Number(s.run(...args).changes)}}},async all(){return {results:s.all(...args)}},async first(){return s.get(...args)??null}}}});
const stubs={
 "./auth.server":`const s=globalThis.__nagadFixture;export const getStaffSession=async()=>s.staff?{role:"admin",staffId:1}:null;export const hasPermission=()=>true;export const isSameOrigin=r=>r.headers.get("Origin")==="https://erp.test";`,
 "./commercial-license.server":`export const requireLicensedAction=async()=>globalThis.__nagadFixture.license?null:new Response("License",{status:403});`,
 "./payment-settings-access.server":`export const paymentBranchScope=async()=>null;`,
 "./payment-tenant-policy.server":`export const paymentPortalTenant=()=>globalThis.__nagadFixture.tenant;export const readPaymentPolicy=async()=>new Set();export const permitsFeature=()=>true;export const permitsGateway=()=>true;`,
 "./payment-global-profile.server":`const s=globalThis.__nagadFixture;export const loadGlobalProfile=async(e,t,id,p,m)=>{if(m!=="sandbox")throw Error("Live key");return {metadata:{updatedAt:s.revision},values:{secret:s.private}}};export const listGlobalProfiles=async()=>[{id:"11111111-1111-1111-1111-111111111111",environment:"sandbox",provider:"nagad",accountName:"Sandbox"}];`,
 "./nagad-checkout-provider.server":`const s=globalThis.__nagadFixture;export class NagadError extends Error{constructor(code){super(code);this.code=code}};export const nagadCredentials=(v,m)=>{if(m!=="sandbox")throw Error("Live mode");return v};export const nagadOrderId=()=>"NG"+String(++s.n).padStart(18,"0");export const nagadCheckoutUrl=u=>u;
 export const nagadInitialize=async(c,ip,id,trans)=>{await trans("x",{method:"POST",body:JSON.stringify({sensitiveData:s.private,signature:s.private,dateTime:"20261221093000"})});return {paymentReferenceId:"ABC12345678"}};
 export const nagadComplete=async(c,ip,id,a,init,cb,trans)=>{if(a!==1000||!cb.endsWith("/callback/sandbox"))throw Error("Wrong checkout");await trans("x",{method:"POST",body:JSON.stringify({merchantCallbackURL:cb,sensitiveData:s.private})});return "https://sandbox.mynagad.com/test-secret-link";};
 export const nagadVerify=async(c,ip,expected,trans)=>{await trans("x",{method:"GET"});if(s.verifyStatus!=="Success")throw new NagadError("NAGAD_PAYMENT_NOT_SUCCESS");return {transactionId:"TRX123456"};};`,
 "./nagad-proxy.server":`const s=globalThis.__nagadFixture;export const nagadProxyRoute=async(e,t,ip,m)=>{if(m!=="sandbox")throw Error("Not isolated");return {ip:"198.51.100.4",transport:async()=>{s.sent++;return Response.json({signature:s.private,merchantMobileNo:"01700000000",unknown:s.private,status:"Success",issuerPaymentRefNo:"TRX123456",callBackUrl:"https://sandbox.mynagad.com/test-secret-link"});}}};`
};
const {outputFiles}=await build({entryPoints:["app/lib/nagad-sandbox.server.ts"],bundle:true,platform:"node",format:"esm",write:false,plugins:[{name:"isolated-fixture",setup(b){b.onResolve({filter:/^\.\//},args=>Object.hasOwn(stubs,args.path)?{path:args.path,namespace:"fixture"}:null);b.onLoad({filter:/.*/,namespace:"fixture"},args=>({contents:stubs[args.path],loader:"js"}));}}]});
const m=await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
const call=async(op,body={},origin="https://erp.test")=>{const r=await m.nagadSandboxAction({DB:{prepare}},new Request("https://erp.test/api/payments/provider-profile/"+op,{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify(body)}),op);return [r.status,await r.json().catch(()=>null)];};
const id="11111111-1111-1111-1111-111111111111";
assert.equal((await call("sandbox-start",{profileId:id},"https://foreign.test"))[0],403);
state.staff=false;assert.equal((await call("sandbox-history"))[0],403);state.staff=true;
let [status,body]=await call("sandbox-start",{profileId:id});assert.equal(status,200);assert.equal(body.run.status,"checkout_ready");assert.equal(body.run.amount,"10.00");assert.equal(state.sent,2);
const orderId=body.run.orderId;
assert.equal(JSON.stringify(body.run.steps).includes(state.private),false);
assert.equal(JSON.stringify(body.run.steps).includes("01700000000"),false);
assert.equal(JSON.stringify(body.run.steps).includes("test-secret-link"),false);
assert.equal((await call("sandbox-start",{profileId:id}))[0],409);assert.equal(state.sent,2);
state.tenant="tenant-b";assert.equal((await call("sandbox-history"))[1].runs.length,0);assert.equal((await call("sandbox-verify",{orderId}))[0],409);state.tenant="tenant-a";
state.revision="2";assert.equal((await call("sandbox-verify",{orderId}))[0],409);state.revision="1";
[status,body]=await call("sandbox-verify",{orderId});assert.equal(status,200);assert.equal(body.run.status,"verified");assert.equal(body.run.trxId,"TRX123456");assert.equal(state.sent,3);
assert.equal((await call("sandbox-verify",{orderId}))[1].run.status,"verified");assert.equal(state.sent,3);
assert.equal((await call("sandbox-collection-history"))[1].nagad.length,1);
assert.equal(db.prepare("SELECT COUNT(*) n FROM settings").get().n,2);
console.log("PASS isolated Nagad Sandbox create/verify, sanitized persistent evidence, history, idempotency, tenant, revision, CSRF and RBAC");
