// The forwarder and the ERP's check of it, together. Synthetic hosts only.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url),{build}=require("esbuild");
const out=await build({entryPoints:["app/lib/edge-forward.server.ts"],bundle:true,format:"esm",platform:"neutral",write:false,mainFields:["module","main"],external:["cloudflare:*"]});
const {fromEdge}=await import("data:text/javascript;base64,"+Buffer.from(out.outputFiles[0].text).toString("base64"));
const edge=(await import("../apps/joslink-edge/worker.mjs")).default;
const shared="synthetic-".repeat(4),env={JOSLINK_EDGE_SECRET:shared,JOSLINK_BASE_DOMAIN:"base.invalid"};
let passed;const real=globalThis.fetch;
globalThis.fetch=async request=>{passed=request;return new Response("ok");};
try{
 await edge.fetch(new Request("https://alpha.base.invalid/api/x?y=1",{method:"POST",body:"hello",headers:{"CF-Connecting-IP":"192.0.2.7",Origin:"https://alpha.base.invalid","x-joslink-host":"evil.invalid"}}),
  {BACKEND_ORIGIN:"https://backend.invalid",EDGE_SECRET:shared});
}finally{globalThis.fetch=real;}
assert.equal(passed.url,"https://backend.invalid/api/x?y=1");
assert.equal(passed.redirect,"manual");
const inbound=fromEdge(env,passed);
assert.equal(inbound.url,"https://alpha.base.invalid/api/x?y=1");
assert.equal(inbound.method,"POST");assert.equal(await inbound.text(),"hello");
assert.equal(inbound.headers.get("CF-Connecting-IP"),"192.0.2.7");
assert.equal(inbound.headers.get("Origin"),"https://alpha.base.invalid");
for(const name of ["x-joslink-edge","x-joslink-host","x-joslink-ip"])assert.equal(inbound.headers.get(name),null,name);
const direct=headers=>fromEdge(env,new Request("https://backend.invalid/login",{headers}));
assert.equal(direct({}).status,404,"the backend address alone is closed");
assert.equal(direct({"x-joslink-edge":"wrong".repeat(8),"x-joslink-host":"erp.base.invalid"}).status,404);
assert.equal(direct({"x-joslink-edge":shared,"x-joslink-host":"other.invalid"}).status,404);
assert.equal(direct({"x-joslink-edge":shared,"x-joslink-host":"evilbase.invalid"}).status,404);
const plain=new Request("https://erp.example.invalid/");
assert.equal(fromEdge({},plain),plain,"installations without a forwarder are unchanged");
console.log("PASS JOSLink forwarder: only the secret holder names the address, visitor and body preserved");
