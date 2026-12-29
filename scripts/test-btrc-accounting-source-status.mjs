// Read-only regression checks for BTRC accounting source diagnostics.
// No router calls, D1 writes, permission bypass or sample data insertion.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import vm from "node:vm";
const read = path => readFileSync(new URL("../"+path,import.meta.url),"utf8");
const api=read("app/routes/api.network-accounting.tsx");
const page=read("app/routes/network-accounting.tsx");
assert.match(api,/getStaffSession/);
assert.match(api,/btrc\.accounting\.view/);
assert.match(api,/staff_branch_scopes/);
assert.match(api,/LEFT JOIN btrc_accounting_router_settings s ON s\.router_id=r\.id/);
for (const flag of ["accounting_enabled","session_enabled","usage_enabled","flow_enabled","nat_enabled","dns_enabled"]) {
  assert.ok(api.includes("AS "+flag),"Missing read-only collection flag: "+flag);
}
assert.match(page,/Source configuration/);
assert.match(page,/Saving ERP settings alone does not generate network logs/);
assert.match(page,/ERP collection is disabled for this source/);
assert.match(page,/newest update shown on this page/);
assert.match(page,/page===1&&noSearchOrDateFilter/);
assert.match(page,/Possible stale PPPoE history/);
assert.match(page,/Page refreshed/);
assert.match(page,/records on this page/);
assert.match(page,/Open BTRC Router Settings/);
assert.match(page,/canManage\?<Link/);
assert.match(page,/No matching records were found/);
assert.doesNotMatch(api+page,/DELETE FROM|TRUNCATE|DROP TABLE/i);
console.log("PASS: BTRC source diagnostics preserve branch scope, expose read-only flags, and explain stale or missing data");

// Exercise both actual loaders with a simulated session-store outage. No live
// queries: authorized API reads use a fixture D1 and verify the scope boundary.
const ts=createRequire(import.meta.url)("typescript");
let principal=null,outage=false,calls=[],queries=[];
const auth={
  async getStaffSession(_env,_request,touch,options){
    calls.push([touch,options?.throwOnError]);
    if(outage){if(options?.throwOnError)throw Error("private fixture store failure");return null;}
    return principal;
  },
  hasPermission:(session,key)=>session.permissions.includes("*")||session.permissions.includes(key)
};
function loadRoute(source){
  const exports={};
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  vm.runInNewContext(code,{
    exports,Response,URL,Date,
    require(name){
      if(name==="../lib/auth.server")return auth;
      if(["react","react/jsx-runtime","react-router","../components/UiText","../lib/use-network-label","../lib/use-ui-language"].includes(name))return {};
      throw Error("Unexpected import "+name);
    }
  });
  return exports.loader;
}
const pageLoader=loadRoute(page),apiLoader=loadRoute(api);
const DB={prepare(sql){
  const query={sql,args:[]};queries.push(query);
  return {bind(...args){query.args=args;return {all:async()=>({results:[]})};}};
}};
const request=new Request("https://erp.test/api/network-accounting?view=sessions");
const call=loader=>loader({request,context:{cloudflare:{env:{DB}}}});
async function checkStatus(loader,status){
  let output;
  try{output=await call(loader);}catch(error){output=error;}
  assert.ok(output instanceof Response);
  assert.equal(output.status,status);
  assert.deepEqual(calls.splice(0),[[false,true]]);
  assert.equal(queries.length,0);
  if(status===503){
    assert.match(output.headers.get("Cache-Control")||"",/no-store/);
    const body=await output.text();
    assert.doesNotMatch(body,/private fixture store failure/);
    if(loader===apiLoader)assert.equal(JSON.parse(body).retryable,true);
  }
}
for(const loader of [pageLoader,apiLoader]){
  principal={role:"staff",staffId:31,permissions:["btrc.accounting.view"]};
  outage=true;await checkStatus(loader,503);
  outage=false;principal=null;await checkStatus(loader,401);
  principal={role:"staff",staffId:31,permissions:[]};await checkStatus(loader,403);
}
for(const [role,permissions,canManage] of [
  ["staff",["btrc.accounting.view"],false],
  ["staff",["btrc.accounting.view","btrc.accounting.manage"],true],
  ["admin",[],true],
  ["super_admin",[],true]
]){
  principal={role,staffId:31,permissions};
  assert.equal((await call(pageLoader)).canManage,canManage);
  assert.equal(queries.length,0);
  const result=await call(apiLoader);
  assert.equal(result.status,200);
  assert.equal((await result.json()).success,true);
  assert.deepEqual(calls.splice(0),[[false,true],[false,true]]);
  assert.equal(queries.length,2);
  if(role==="staff"){
    assert.match(queries[0].sql,/staff_branch_scopes/);
    assert.deepEqual(queries[0].args,[31,50,0]);
  }else assert.deepEqual(queries[0].args,[50,0]);
  assert.match(queries[1].sql,/staff_branch_scopes/);
  assert.deepEqual(queries[1].args,[role==="staff"?0:1,31]);
  queries=[];
}
console.log("PASS: BTRC accounting page and API distinguish outage from expiry, preserve role permissions and scoped reads without refreshing idle TTL");
