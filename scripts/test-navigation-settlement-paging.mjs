import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {stripTypeScriptTypes} from "node:module";
import {buildSync} from "esbuild";
const scope={exports:{}};
vm.runInNewContext(buildSync({entryPoints:["app/lib/payment-review-scope.server.ts"],bundle:true,write:false,platform:"node",format:"cjs"}).outputFiles[0].text,{module:scope,exports:scope.exports});
const {PAYMENT_REVIEW_SCOPE_SQL,PAYMENT_GLOBAL_REVIEW_SQL,paymentReviewScopeArgs}=scope.exports;

let principal={staffId:7,role:"manager",permissions:["payments.settlement.view"]};
let reads=[];
const env={DB:{prepare(sql){
  return {bind(...args){
    reads.push({sql,args});
    return {async all(){
      assert.equal((sql.match(/\?/g)||[]).length,args.length);
      const [limit,offset]=args.slice(-2);
      const total=103;
      return {results:Array.from({length:Math.max(0,Math.min(limit,total-offset))},(_,index)=>({id:offset+index+1}))};
    }};
  }};
}}};
const context=vm.createContext({URL,Response,Request,PAYMENT_REVIEW_SCOPE_SQL,PAYMENT_GLOBAL_REVIEW_SQL,paymentReviewScopeArgs,
 getStaffSession:async()=>principal,hasPermission:(actor,permission)=>actor.permissions.includes(permission),canViewPaymentSettings:()=>false});
const source=fs.readFileSync("app/routes/payment-settlements.tsx","utf8");
const loader=source.slice(source.indexOf("const send="),source.indexOf("export async function action"));
vm.runInContext(stripTypeScriptTypes(loader,{mode:"strip"}).replace("export async function loader","async function loader")+"\nglobalThis.loader=loader;",context);
const get=query=>context.loader({context:{cloudflare:{env}},request:new Request("https://erp.example.invalid/billing/payment-settlements"+query)});
const first=await (await get("")).json(),second=await (await get("?tab=auto&page=2")).json(),last=await (await get("?page=3")).json();
assert.equal(first.page,1);assert.equal(first.rows.length,50);assert.equal(first.hasNext,true);
assert.equal(second.tab,"auto");assert.equal(second.rows[0].id,51);assert.equal(second.rows.length,50);assert.equal(second.hasNext,true);
assert.equal(last.rows.length,3);assert.equal(last.hasNext,false);
assert.equal((await (await get("?page=1.5")).json()).page,1);
assert.equal((await (await get("?page=-2")).json()).page,1);
assert.deepEqual(reads[1].args.slice(-2),[51,50]);
assert.ok(reads.every(read=>read.sql.includes(PAYMENT_REVIEW_SCOPE_SQL)&&read.sql.includes(PAYMENT_GLOBAL_REVIEW_SQL)&&read.sql.includes("ORDER BY p.created_at DESC,p.id DESC LIMIT ? OFFSET ?")));
const count=reads.length;principal.permissions=[];
assert.equal((await get("")).status,403);assert.equal(reads.length,count);
principal=null;assert.equal((await get("")).status,401);assert.equal(reads.length,count);
console.log("PASS settlement loader: bounded page, stable ordering, lookahead, scope predicates and no unauthorized query");
