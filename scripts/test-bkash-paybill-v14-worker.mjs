import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {readFileSync} from "node:fs";
registerHooks({resolve(id,ctx,next){
 return id==="cloudflare:sockets"?{url:"data:text/javascript,export function connect(){throw Error('Unexpected network')}",shortCircuit:true}:next(id,ctx);
}});
const {default:worker}=await import("../build/server/index.js");
const origin=JSON.parse(readFileSync(new URL("../app/config/license-authority.json",import.meta.url),"utf8")).authority;
const env={PAYMENT_POLICY_MODE:"owner_standalone",MASTER_INSTALLATION:"true",STAFF_WEBAUTHN_ORIGIN:origin,
  DB:{prepare(){throw Error("Disabled adapter must not access D1");}}};
for(const p of ["/api/queryBill","/api/payBill","/api/searchTransaction"]){
 const post=await worker.fetch(new Request(origin+p,{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}),env,{});
 assert.equal(post.status,503,p);
 assert.equal((await post.json()).ErrorCode,"503");
 assert.equal(post.headers.get("Location"),null);
 const get=await worker.fetch(new Request(origin+p),env,{});
 assert.equal(get.status,405,p);
 assert.equal(get.headers.get("Allow"),"POST");
 const lookalike=await worker.fetch(new Request(origin+p+"-other",{method:"POST"}),env,{});
 assert.notEqual((await lookalike.json()).ErrorCode,"503");
}
const privateSettings=await worker.fetch(new Request(origin+"/api/bkash-paybill-v14/settings"),env,{});
assert.equal(privateSettings.status,401);
console.log("PASS: compiled Worker exact v1.4 endpoints fail closed by default; wrong-method/near-path and staff-only settings boundaries.");
