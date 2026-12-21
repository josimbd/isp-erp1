import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {spawnSync} from "node:child_process";
if(!process.execArgv.includes("--experimental-transform-types"))process.exit(spawnSync(process.execPath,["--experimental-transform-types",...process.execArgv,...process.argv.slice(1)],{stdio:"inherit"}).status??1);
registerHooks({resolve(spec,ctx,next){
 if(spec==="./payment-gateway-relay.server")return {url:"data:text/javascript,"+encodeURIComponent("export const gatewayRelayFetch=async(e,t,p,m,u,i)=>{if(p!=='sslcommerz'||t!=='tenant')throw Error('wrong route');return fetch(u,i)};"),shortCircuit:true};
 if(spec.startsWith("./")&&!/\.(ts|js|mjs)$/.test(spec))return next(spec+".ts",ctx);
 return next(spec,ctx);
}});
const {safeProviderMessage}=await import("../app/lib/payment-provider-transport.server.ts");
const {sslProbe,sslReference}=await import("../app/lib/sslcommerz-sandbox.server.ts");
const c={merchantId:"fixture-store",storePassword:"fixture-secret"};
assert.equal(safeProviderMessage("Invalid merchant ID or password."),"Invalid merchant ID or password.");
const sanitized=safeProviderMessage("Invalid fixture-secret; actual token=very-secret; ID 01712345678; auth bearer abcdefghijklmnopqrstuvwxyz",["fixture-secret"]);
assert(!sanitized.includes("fixture-secret")&&!sanitized.includes("very-secret")&&!sanitized.includes("01712345678")&&!sanitized.includes("abcdefghijklmnopqrstuvwxyz"));
let calls=0;
globalThis.fetch=async(url,init)=>{
 calls++;assert(url.startsWith("https://sandbox.sslcommerz.com/"));assert.equal(init.redirect,"manual");
 if(init.method==="POST"){const data=new URLSearchParams(init.body);assert.equal(data.get("total_amount"),"10.00");assert.equal(data.get("store_passwd"),c.storePassword);return Response.json({status:"SUCCESS",sessionkey:"private-session",GatewayPageURL:"https://sandbox.sslcommerz.com/checkout/demo",message:"Created for fixture-store"});}
 return Response.json({APIConnect:"DONE",no_of_trans_found:0,message:"Authenticated"});
};
const reference=sslReference(),start=await sslProbe({},"tenant","sandbox",c,reference,"create","https://erp.example.com");
assert.equal(start.report.status,"checkout_pending");assert(!JSON.stringify(start.report).includes("private-session"));assert(!JSON.stringify(start.report).includes(c.storePassword));assert(!JSON.stringify(start.report).includes(c.merchantId));
const query=await sslProbe({},"tenant","sandbox",c,reference,"query");assert.equal(query.report.status,"connection_verified");assert.equal(query.report.settlement,"none");
await assert.rejects(()=>sslProbe({},"tenant","live",c,reference,"create","https://erp.example.com"),/SANDBOX_ONLY/);assert.equal(calls,2);
globalThis.fetch=async()=>Response.json({status:"SUCCESS",sessionkey:"secret",GatewayPageURL:"https://evil.example.com/"});
assert.equal((await sslProbe({},"tenant","sandbox",c,reference,"create","https://erp.example.com")).report.status,"not_connected");
globalThis.fetch=async()=>Response.json({APIConnect:"FAILED",message:"Bad store password: fixture-secret"});
const failed=await sslProbe({},"tenant","sandbox",c,reference,"query");assert.equal(failed.report.status,"not_connected");assert(!JSON.stringify(failed.report).includes(c.storePassword));
console.log("PASS safe diagnostic message, exact official SSL sandbox session/query, relay selection, redacted secrets, redirect rejection, no live create or ERP settlement");
