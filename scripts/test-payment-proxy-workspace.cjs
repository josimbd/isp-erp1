const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const ts=require("typescript");
const React=require("react");
const {renderToStaticMarkup}=require("react-dom/server");
const {matchRoutes}=require("react-router");
const repo=path.resolve(__dirname,"..");
function load(file,imports){
  const src=fs.readFileSync(path.join(repo,file),"utf8");
  const js=ts.transpileModule(src,{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const module={exports:{}};
  new Function("module","exports","require",js)(module,module.exports,(id)=>{
    if(id==="react/jsx-runtime")return require(id);
    assert.ok(Object.hasOwn(imports,id),"Unexpected dependency: "+id);
    return imports[id];
  });
  return module.exports;
}
const workspace="routes/settings.payments.workspace.tsx";
const old="routes/settings-payments.tsx";
const proxy="routes/settings.payments.static-ip-proxy.tsx";
test("pathless payment workspace preserves canonical existing action and new setup location",()=>{
  const shape={index:(file)=>({id:file,index:true}),route:(path,id,children)=>({path,id,...(Array.isArray(children)?{children}:{})}),layout:(id,children)=>({id,children})};
  const routes=load("app/routes.ts",{"@react-router/dev/routes":shape}).default;
  for(const [pathname,leaf] of [["/settings/payments",old],["/settings/payments?tab=mfs",old],["/settings/payments/static-ip-proxy",proxy]]){
    const matches=matchRoutes(routes,pathname);
    assert.deepEqual(matches.map(x=>x.route.id),[workspace,leaf]);
    assert.notEqual(matches.at(-1).route.index,true);
  }
  assert.deepEqual(matchRoutes(routes,"/api/payment-proxy/settings").map(x=>x.route.id),["routes/api.payment-proxy.settings.ts"]);
});
function fixture({role,scope="allow",pathname="/settings/payments",visible=false}){
  return load("app/"+workspace,{
    "react-router":{
      Link:({to,children})=>React.createElement("a",{href:to},children),
      Outlet:()=>React.createElement("div",null,"Original payment content"),
      useLoaderData:()=>({canConfigureProxy:visible}),useLocation:()=>({pathname}),
    },
    "../lib/auth.server":{getStaffSession:async()=>role?{role}:null},
    "../lib/payment-settings-access.server":{settingsTabAccess:async(_,s)=>{if(scope==="error")throw Error("Unavailable");return {mfs:scope==="allow"&&s.role==="admin"};}},
    "../lib/use-ui-language":{useUiLanguage:()=>({t:x=>x})},
    "../styles/payment-static-ip-proxy.css":{},
  });
}
test("optional setup link denies unscoped-ineligible or unavailable permissions without affecting the payment view",async()=>{
 const input={request:new Request("https://erp.example.test/settings/payments"),context:{cloudflare:{env:{}}}};
 for(const [role,scope,expected] of [["admin","allow",true],["staff","allow",false],["admin","scoped",false],["admin","error",false],[null,"allow",false]]){
   const r=await fixture({role,scope}).loader(input);
   assert.match(r.headers.get("cache-control"),/no-store/);
   assert.deepEqual(await r.json(),{canConfigureProxy:expected});
 }
 for(const [pathname,visible,expected] of [["/settings/payments",true,true],["/settings/payments/",true,true],["/settings/payments",false,false],["/settings/payments/static-ip-proxy",true,false]]){
   const markup=renderToStaticMarkup(React.createElement(fixture({pathname,visible}).default));
   assert.match(markup,/Original payment content/);
   assert.equal(markup.includes('href="/settings/payments/static-ip-proxy"'),expected);
 }
});
