// Drive the actual Router form through the actual record handler and local D1.
// Only DOM form extraction is supplied by this browser-free event fixture.
module.exports=async function(db,call,parsed){
 const assert=require("node:assert/strict"),{harness,nodes,deferred}=require("./fixtures/phase1-api-ui.cjs");
 const {blankEndpoint}=require("../app/lib/mikrotik-router-form.ts");
 class FixtureFormData extends FormData{constructor(form){super();for(const [key,value]of Object.entries(form?.fields??{}))this.set(key,value);}}
 const saved=deferred(),responses=[],assertDefaultModes=routes=>assert.deepEqual(routes.map(({key,enabled})=>[key,enabled]).sort(([a],[b])=>a.localeCompare(b)),[["api",true],["api_ssl",true],["cf_direct",false],["direct_rest",true],["outbound_agent",true],["snmp",true],["tunnel_rest",true]],"Exactly six enabled legacy modes, with distinct CF Direct opt-in OFF");
 const ui=harness("router-form",{id:null,branches:[],pops:[],close(){},saved:(id,enrolled)=>saved.resolve({id,enrolled})},async({url,options})=>{
  assert.equal(url,"/api/mikrotik/routers");assert.equal(options.method,"POST");
  const body=JSON.parse(options.body);assertDefaultModes(body.policy.routes);
  const result=await call("POST",null,body);responses.push({status:result.status,body:await result.clone().json()});return result;
 },{formData:FixtureFormData});
 try{
  const input=predicate=>nodes(ui.tree).find(node=>node.type==="input"&&predicate(node.props));
  input(props=>props.maxLength===80).props.onChange({target:{value:"All-open UI fixture"}});await ui.settle();
  input(props=>props.type==="number"&&Number(props.max)===300).props.onChange({target:{value:"20"}});await ui.settle();
  input(props=>props.type==="number"&&Number(props.max)===86400).props.onChange({target:{value:"30"}});await ui.settle();
  input(props=>props.type==="number"&&Number(props.max)===50).props.onChange({target:{value:"2"}});await ui.settle();
  // A touched, then cleared endpoint is distinct from an absent endpoint draft.
  ui.named("router_api_host").props.onChange({target:{value:""}});await ui.settle();
  assert(!nodes(ui.tree).some(node=>node.type==="input"&&node.props.name?.startsWith("router_")&&node.props.required),"Unconfigured enabled modes never block the form");
  nodes(ui.tree).find(node=>node.type==="form").props.onSubmit({preventDefault(){},currentTarget:{fields:{branch_id:"",pop_id:""}}});
  const timeout=setTimeout(()=>saved.reject(Error("Actual all-open UI save did not complete: "+JSON.stringify(responses))),10000);
  let created;try{created=await saved.promise;}finally{clearTimeout(timeout);}
  await ui.settle();assert.equal(responses[0].status,201);assert.equal(created.enrolled,true);
  const loaded=await parsed(call("GET",created.id),200);assertDefaultModes(loaded.policy.routes);assert.deepEqual(loaded.endpoints,{});
  const stored=async()=>db.prepare("SELECT endpoints_json,created_operation FROM mikrotik_managed_routers WHERE router_id=?").bind(created.id).first();
  assert.deepEqual(JSON.parse((await stored()).endpoints_json),{},"Open modes never persist blank credentials or pretend they are configured");
  const fresh=async()=>({...await parsed(call("GET",created.id),200),requestId:crypto.randomUUID()});
  const blank=await fresh();blank.endpoints=Object.fromEntries(blank.policy.routes.filter(mode=>mode.key!=="outbound_agent").map(mode=>[mode.key,blankEndpoint()]));await parsed(call("PATCH",created.id,blank),200);
  const partial=await fresh();partial.endpoints.api={...blankEndpoint(),port:"8728"};await parsed(call("PATCH",created.id,partial),400);
  assert.deepEqual(JSON.parse((await stored()).endpoints_json),{},"Partially entered mode fails atomically without changing other modes");
  const configured=await fresh();configured.endpoints.api={...blankEndpoint(),host:"fixture-router.invalid",port:"8728",username:"fixture",password:"fixture-api-secret"};await parsed(call("PATCH",created.id,configured),200);
  const initial=await stored(),cipher=JSON.parse(initial.endpoints_json).api.cipher;assert.match(cipher,/^v2\./);assert(!initial.endpoints_json.includes("fixture-api-secret"));
  // Missing endpoint fields preserve saved credentials; an explicit blank cannot erase them.
  const omitted=await fresh();delete omitted.endpoints.api;omitted.policy.routes.find(mode=>mode.key==="snmp").enabled=false;await parsed(call("PATCH",created.id,omitted),200);
  assert.equal(JSON.parse((await stored()).endpoints_json).api.cipher,cipher);assert.equal((await fresh()).policy.routes.find(mode=>mode.key==="snmp").enabled,false,"Explicit OFF remains OFF after an all-open save");
  const cleared=await fresh();cleared.endpoints.api=blankEndpoint();await parsed(call("PATCH",created.id,cleared),400);assert.equal(JSON.parse((await stored()).endpoints_json).api.cipher,cipher);
  const reuse=await fresh();await parsed(call("PATCH",created.id,reuse),200);assert.equal(JSON.parse((await stored()).endpoints_json).api.cipher,cipher,"Unchanged configured form reuses the encrypted secret");
  const insecure=await fresh();insecure.endpoints.api_ssl={...blankEndpoint(),host:"fixture-router.invalid",port:"8729",username:"fixture",password:"fixture-tls-secret",tlsVerify:false};await parsed(call("PATCH",created.id,insecure),400);
  const wrongDestination=await fresh();wrongDestination.endpoints.api.host="different.fixture.invalid";await parsed(call("PATCH",created.id,wrongDestination),400);
  console.log("PASS actual Router form + local D1: six enabled blank legacy modes and opt-in CF Direct OFF create successfully; touched/empty endpoints save, partial endpoint rejected, configured AES secret preserved, explicit OFF retained, TLS and credential destination guards enforced.");
 }finally{ui.unmount();}
};
